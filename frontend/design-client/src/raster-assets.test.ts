import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { rasterUri, shareImportedRasters } from './raster-assets'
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
