import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { blank, node, paint, stroke, validateDocument, type DesignDocument } from './model'
import { emptySystem, installLibrary } from './design-system'
import { insertInstance, stampKeys } from './components'
import { materializeRasterReferences, rasterUri, shareImportedRasters } from './raster-assets'
import { VectorEngine, export_fig_report_json, export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { importFig } from './import-fig'

const key = 'fd-raster:513c51c0-c660-42d4-886b-cfa6397fefff'
const options = (pageId: string) => JSON.stringify({
  pageId, width: 8, height: 8, view: { x: 0, y: 0, zoom: 1 }, transparent: true, rasterProfile: 'analytic',
})

function source() {
  const doc = blank()
  doc.schemaVersion = 28
  const box = node('rectangle', 0, 0, 8, 8)
  doc.nodes[box.id] = box
  doc.pages[0].children = [box.id]
  box.fills = [paint('#f82030')]
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    const uri = 'data:image/png;base64,' + Buffer.from(engine.render_png(options(doc.pages[0].id))).toString('base64')
    box.fills = [{ ...paint('#ffffff', 'image'), image: key }]
    doc.designSystem = { ...emptySystem(), rasterAssets: { [key]: uri } }
    return { doc, box, uri }
  } finally { engine.free() }
}

test('local raster table survives FD and supplies identical pixels across pages and foreign archives', () => {
  const { doc, box, uri } = source()
  const other = node('rectangle', 0, 0, 8, 8)
  other.fills = [paint('#20c030')]
  doc.nodes[other.id] = other
  doc.pages.push({ ...doc.pages[0], id: '0bf13f2c-65a4-4bbc-a80b-8d5615694f2f', name: 'second', children: [other.id] })
  const restored = decodeDocumentBinary(encodeDocumentBinary(validateDocument(doc))) as DesignDocument
  expect(rasterUri(restored, restored.nodes[box.id].fills[0].image!)).toBe(uri)
  const reference = structuredClone(doc)
  reference.nodes[box.id].fills[0].image = uri
  delete reference.designSystem!.rasterAssets
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(reference))
    const expected = engine.render_rgba(options(doc.pages[0].id))
    expect(expected[0]).toBeGreaterThan(220)
    engine.load_document(JSON.stringify(restored))
    expect(engine.render_rgba(options(doc.pages[0].id))).toEqual(expected)
    expect(engine.render_rgba(options('0bf13f2c-65a4-4bbc-a80b-8d5615694f2f'))).not.toEqual(expected)
    expect(engine.render_rgba(options(doc.pages[0].id))).toEqual(expected)
    const [fig] = export_fig_report_json(JSON.stringify(restored))
    const sketch = export_sketch_json(JSON.stringify(restored))
    for (const archive of [importFig(fig).document, parseDocumentJson(import_sketch_json(sketch)).document]) {
      engine.load_document(JSON.stringify(archive))
      expect(engine.render_rgba(options(archive.pages[0].id))).toEqual(expected)
    }
  } finally { engine.free() }
})

test.each(['missing', 'remote', 'alias'])('rejects %s image data in both readers', kind => {
  const { doc } = source()
  doc.designSystem!.rasterAssets = kind === 'missing' ? {} : { [key]: kind === 'remote' ? 'https://invalid.example/img' : key }
  expect(() => validateDocument(doc)).toThrow()
  const engine = new VectorEngine()
  try { expect(() => engine.load_document(JSON.stringify(doc))).toThrow() } finally { engine.free() }
})

test('repeated images share just the URI and keep per-paint settings', () => {
  const { doc, box } = source()
  delete doc.designSystem
  const data = 'data:image/png;base64,' + 'a'.repeat(4 * 1024 * 1024)
  box.fills = [1, .5, .25].map(opacity => ({ ...paint('#ffffff','image'), image: data, opacity }))
  shareImportedRasters(doc, emptySystem)
  expect(new Set(box.fills.map(p => p.image)).size).toBe(1)
  expect(box.fills[0].image).toMatch(/^fd-raster:/)
  expect(rasterUri(doc,box.fills[1].image!)).toBe(data)
  expect(box.fills.map(p=>p.opacity)).toEqual([1, .5, .25])
})

test('#8066 count serialized occurrences of a paint shared by multiple layer objects', () => {
  const doc = blank()
  const uri = 'data:image/png;base64,' + 'a'.repeat(4 * 1024 * 1024)
  const shared = { ...paint('#ffffff', 'image'), image: uri }
  for (let i = 0; i < 3; i++) {
    const layer = node('rectangle')
    layer.fills = [shared]
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
  }
  shareImportedRasters(doc, emptySystem)
  expect(shared.image.startsWith('fd-raster:')).toBe(true)
  expect(rasterUri(doc, shared.image) === uri).toBe(true)
  expect(Object.keys(doc.designSystem?.rasterAssets ?? {})).toHaveLength(1)
})

test('#8066 shared styles and instance stroke overrides contribute to the same image threshold', () => {
  const doc = blank()
  const layer = node('rectangle')
  const uri = 'data:image/png;base64,' + 'b'.repeat(4 * 1024 * 1024)
  const image = (opacity: number) => ({ ...paint('#ffffff', 'image'), image: uri, opacity })
  const styleFill = image(1)
  const styleStroke = { ...stroke('#000000', 2), paint: image(.75) }
  const overrideStroke = { ...stroke('#000000', 3), paint: image(.5) }
  const poster = { ...image(.25), video: 'data:video/mp4;base64,AAAA' }
  layer.fills = [poster]
  layer.instance = { componentId: 'master', propertyValues: {}, overrides: { child: { strokes: [overrideStroke] } } }
  doc.nodes[layer.id] = layer
  doc.designSystem = { ...emptySystem(), styles: {
    border: { kind: 'paint', name: 'Border', value: [styleFill], strokes: [styleStroke] },
  } }
  shareImportedRasters(doc, emptySystem)
  const paints = [styleFill, styleStroke.paint, overrideStroke.paint]
  expect(paints.every(p => p.image?.startsWith('fd-raster:'))).toBe(true)
  expect(new Set(paints.map(p => p.image)).size).toBe(1)
  expect(rasterUri(doc, styleFill.image) === uri).toBe(true)
  expect(paints.map(p => p.opacity)).toEqual([1, .75, .5])
  expect([styleStroke.width, overrideStroke.width]).toEqual([2, 3])
  expect(poster.image === uri).toBe(true)
  const restored = materializeRasterReferences(doc)
  const props = restored.nodes[layer.id].instance!.overrides.child
  expect((props.strokes as typeof overrideStroke[])[0].paint.image === uri).toBe(true)
  expect(restored.designSystem?.styles.border.strokes?.[0].paint.image === uri).toBe(true)
})

test('#8066 a single large image and video posters do not trigger sharing', () => {
  const doc = blank()
  const layer = node('rectangle')
  const uri = 'data:image/png;base64,' + 'c'.repeat(9 * 1024 * 1024)
  layer.strokes = [{ ...stroke(), paint: { ...paint('#ffffff', 'image'), image: uri } }]
  layer.fills = [{ ...paint('#ffffff', 'image'), image: uri, video: 'data:video/mp4;base64,AAAA' }]
  doc.nodes[layer.id] = layer
  shareImportedRasters(doc, emptySystem)
  expect(doc.designSystem).toBeUndefined()
  expect(layer.strokes[0].paint.image === uri).toBe(true)
})

test('library install copies only referenced fd-raster assets from fills, strokes, overrides, style refs and paint styles', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const keyFill = 'fd-raster:11111111-1111-4111-8111-111111111111'
  const keyStroke = 'fd-raster:22222222-2222-4222-8222-222222222222'
  const keyOverride = 'fd-raster:33333333-3333-4333-8333-333333333333'
  const keyStyleRef = 'fd-raster:44444444-4444-4444-8444-444444444444'
  const keyStyle = 'fd-raster:55555555-5555-4555-8555-555555555555'
  const keyUnused = 'fd-raster:66666666-6666-4666-8666-666666666666'
  const lib = blank('Raster library')
  lib.schemaVersion = 4
  lib.designSystem = {
    ...emptySystem(),
    rasterAssets: { [keyFill]: png, [keyStroke]: png, [keyOverride]: png, [keyStyleRef]: png, [keyStyle]: png, [keyUnused]: png },
    styles: {
      linked: { name: 'Linked', kind: 'paint', value: [{ ...paint('#ffffff', 'image'), image: keyStyleRef }], strokes: [] },
      installed: { name: 'Installed', kind: 'paint', value: [{ ...paint('#ffffff', 'image'), image: keyStyle }], strokes: [] },
    },
  }
  const master = node('frame', 0, 0, 80, 80)
  master.name = 'Card'
  master.component = { variants: {}, properties: {} }
  const child = node('rectangle', 0, 0, 20, 20)
  child.componentKey = 'fill'
  child.fills = [{ ...paint('#ffffff', 'image'), image: keyFill }]
  child.strokes = [{ ...stroke('#000000', 1), paint: { ...paint('#ffffff', 'image'), image: keyStroke } }]
  child.styleRefs = { fills: 'linked' }
  master.children = [child.id]
  lib.nodes = { [master.id]: master, [child.id]: child }
  lib.pages[0].children = [master.id]
  stampKeys(lib, master.id)
  const instanceId = insertInstance(lib, master.id, lib.pages[0].id, { x: 120, y: 0 })
  lib.nodes[instanceId].instance!.overrides = {
    [child.componentKey!]: { fills: [{ ...paint('#ffffff', 'image'), image: keyOverride }] },
  }
  const target = blank('Consumer')
  target.schemaVersion = 4
  installLibrary(target, {
    format: 'forma-library',
    id: lib.id,
    name: lib.name,
    version: 1,
    digest: 'raster-v1',
    document: lib,
  })
  expect(() => validateDocument(target)).not.toThrow()
  const table = target.designSystem!.rasterAssets!
  expect(Object.keys(table).sort()).toEqual([keyFill, keyOverride, keyStroke, keyStyle, keyStyleRef].sort())
  expect(table[keyUnused]).toBeUndefined()
  const library = target.designSystem!.libraries[lib.id]
  const installedChild = target.nodes[library.nodeMap[child.id]]
  expect(installedChild.fills[0].image).toBe(keyFill)
  expect(installedChild.strokes[0].paint.image).toBe(keyStroke)
  expect(rasterUri(target, installedChild.fills[0].image!)).toBe(png)
  expect((target.designSystem!.styles[`${lib.id}/linked`].value as { image?: string }[])[0].image).toBe(keyStyleRef)
  expect((target.designSystem!.styles[`${lib.id}/installed`].value as { image?: string }[])[0].image).toBe(keyStyle)
  const installedInstance = target.nodes[library.nodeMap[instanceId]]
  const installedOverride = installedInstance.instance!.overrides[child.componentKey!] as { fills: { image?: string }[] }
  expect(installedOverride.fills[0].image).toBe(keyOverride)
})
