import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { import_sketch_json, export_sketch_json } from './generated/design-kernel/design_kernel'
import { uid, validateDocument, type DesignDocument } from './model'
import { Editor } from './engine'
import { worldGuides } from './ruler-guides'
import { matchingOverrideFixture, variantId } from '../scripts/ghent-variant-fixture'

function archive() {
  const page = '10000000-0000-0000-0000-000000000001'
  const path = '10000000-0000-0000-0000-000000000002'
  const text = '10000000-0000-0000-0000-000000000003'
  const style = { _class: 'style', fills: [{ _class: 'fill', isEnabled: true, fillType: 0,
    color: { _class: 'color', red: 1, green: 0, blue: 0, alpha: 1 } }] }
  const layer = (id: string, kind: string, extra: Record<string, unknown>) => ({
    _class: kind, do_objectID: id, name: kind, frame: { x: 10, y: 20, width: 100, height: 30 }, style, ...extra,
  })
  return zipSync({
    'meta.json': strToU8(JSON.stringify({ version: 144, appVersion: '93' })),
    'document.json': strToU8(JSON.stringify({ _class: 'document', pages: [{ _ref: `pages/${page}` }] })),
    [`pages/${page}.json`]: strToU8(JSON.stringify({ _class: 'page', do_objectID: page, name: 'Page', layers: [
      layer(path, 'shapePath', { frame: { x: 10, y: 20, width: 100, height: 0 }, isClosed: false,
        points: [{ point: '{0, 0}', curveFrom: '{0, 0}', curveTo: '{0, 0}', curveMode: 1 },
          { point: '{1, 0}', curveFrom: '{1, 0}', curveTo: '{1, 0}', curveMode: 1 }] }),
      layer(text, 'text', { attributedString: { _class: 'attributedString', string: 'Local text', attributes: [] } }),
    ] })),
  })
}

test('the actual shared Sketch codec admits plain paints, text defaults and zero-extent paths in the frontend', () => {
  const report = parseDocumentJson(import_sketch_json(archive()))
  report.document.id = uid()
  const document = validateDocument(report.document)
  expect(document.pages).toHaveLength(1)
  expect(Object.values(document.nodes)).toHaveLength(2)
  expect(Object.values(document.nodes).find(node => node.kind === 'text')?.text).toBe('Local text')
  expect(Object.values(document.nodes).find(node => node.kind === 'vector')?.height).toBe(1e-6)
  expect(document.nodes[document.pages[0].children[0]].fills[0].stops).toEqual([])
})

test('a shared Sketch compatibility archive reopens as the same editable layer count', () => {
  const report = parseDocumentJson(import_sketch_json(archive()))
  const bytes = export_sketch_json(JSON.stringify(report.document))
  const reopened = parseDocumentJson(import_sketch_json(bytes))
  reopened.document.id = uid()
  const document = validateDocument(reopened.document)
  expect(Object.keys(document.nodes)).toHaveLength(2)
  expect(Object.values(document.nodes).find(node => node.kind === 'text')?.text).toBe('Local text')
})

test('Sketch symbol text without authored font attributes uses 12 pt and retains its instance and overrides', () => {
  const source = matchingOverrideFixture(true)
  const document = parseDocumentJson(import_sketch_json(source)).document as DesignDocument
  const texts = Object.values(document.nodes).filter(node => node.kind === 'text')
  expect(texts.length).toBeGreaterThan(0)
  expect(texts.map(node => node.fontSize)).toEqual(texts.map(() => 12))

  const saved = export_sketch_json(JSON.stringify(document))
  const output = unzipSync(saved)
  const reopened = parseDocumentJson(import_sketch_json(saved)).document as DesignDocument
  const reopenedTexts = Object.values(reopened.nodes).filter(node => node.kind === 'text')
  expect(reopenedTexts.map(node => node.fontSize)).toEqual(reopenedTexts.map(() => 12))
  const path = `pages/${variantId(2)}.json`
  const sourcePage = JSON.parse(strFromU8(unzipSync(source)[path]))
  const page = JSON.parse(strFromU8(output[path]))
  const instance = page.layers.find((layer: { do_objectID: string }) => layer.do_objectID === variantId(8))
  const sourceInstance = sourcePage.layers.find((layer: { do_objectID: string }) => layer.do_objectID === variantId(8))
  expect(instance.frame).toMatchObject({ width: 48, height: 36 })
  expect(instance.overrideValues).toHaveLength(4)
  expect(instance.overrideValues).toEqual(expect.arrayContaining(sourceInstance.overrideValues))
  type ArchivedLayer = { _class: string; do_objectID: string; verticalSizing?: number; layers?: ArchivedLayer[]; attributedString?: {
    attributes: { attributes: { MSAttributedStringFontAttribute: { attributes: { name: string; size: number } } } }[]
  } }
  const visit = (layer: ArchivedLayer): ArchivedLayer[] => [
    ...(layer._class === 'text' ? [layer] : []),
    ...(layer.layers ?? []).flatMap(visit),
  ]
  const archivedTexts = page.layers.flatMap(visit) as ArchivedLayer[]
  expect(archivedTexts.map(layer => layer.attributedString!.attributes[0]
    .attributes.MSAttributedStringFontAttribute.attributes)).toEqual(texts.map(() => ({ name: 'Helvetica', size: 12 })))
  expect(archivedTexts.map(layer => layer.verticalSizing)).toEqual(texts.map(() => undefined))

  const edited = structuredClone(document)
  edited.nodes[variantId(172)].sizing!.height = 'fixed'
  const editedPage = JSON.parse(strFromU8(unzipSync(export_sketch_json(JSON.stringify(edited)))[path]))
  expect((editedPage.layers.flatMap(visit) as ArchivedLayer[])
    .find(layer => layer.do_objectID === variantId(172))?.verticalSizing).toBe(0)
})

test('Sketch text distinguishes the native default from explicit run, layer and shared font sizes', () => {
  const page = '30000000-0000-0000-0000-000000000001'
  const shared = '30000000-0000-0000-0000-000000000010'
  const font = (size: number) => ({ _class: 'fontDescriptor', attributes: { name: 'HelveticaNeue', size } })
  const run = (size?: number) => ({ _class: 'stringAttribute', location: 0, length: 4,
    attributes: size === undefined ? {} : { MSAttributedStringFontAttribute: font(size) } })
  const layer = (suffix: number, attributes: unknown[], encodedSize?: number, sharedStyle = false) => ({
    _class: 'text', do_objectID: `30000000-0000-0000-0000-${String(suffix).padStart(12, '0')}`,
    frame: { x: 0, y: suffix * 30, width: 100, height: 24 },
    attributedString: { _class: 'attributedString', string: 'Text', attributes },
    style: { _class: 'style', ...(sharedStyle ? { sharedStyleID: shared } : {}),
      ...(encodedSize === undefined ? {} : { textStyle: { encodedAttributes: { MSAttributedStringFontAttribute: font(encodedSize) } } }) },
  })
  const layers = [
    layer(2, [run(12)]), layer(3, [run(20)]), layer(4, [run(28)]),
    layer(5, [], 20), layer(6, [run()], undefined, true), layer(7, [run()]),
  ]
  const input = zipSync({
    'meta.json': strToU8(JSON.stringify({ version: 197, app: 'com.bohemiancoding.sketch3', appVersion: '2026.4.2' })),
    'document.json': strToU8(JSON.stringify({ _class: 'document', pages: [{ _ref: `pages/${page}` }],
      layerTextStyles: { _class: 'sharedTextStyleContainer', objects: [{ _class: 'sharedStyle', do_objectID: shared, name: 'Explicit 28',
        value: { _class: 'style', textStyle: { encodedAttributes: { MSAttributedStringFontAttribute: font(28) } } } }] } })),
    [`pages/${page}.json`]: strToU8(JSON.stringify({ _class: 'page', do_objectID: page, name: 'Page', layers })),
  })
  const expected = [12, 20, 28, 20, 28, 12]
  const document = parseDocumentJson(import_sketch_json(input)).document
  expect(layers.map(item => document.nodes[item.do_objectID].fontSize)).toEqual(expected)
  const saved = JSON.parse(strFromU8(unzipSync(export_sketch_json(JSON.stringify(document)))[`pages/${page}.json`]))
  expect(saved.layers.map((item: { attributedString: { attributes: { attributes: { MSAttributedStringFontAttribute: { attributes: { name: string; size: number } } } }[] } }) =>
    item.attributedString.attributes[0].attributes.MSAttributedStringFontAttribute.attributes))
    .toEqual(expected.map((size, index) => ({ name: index === 5 ? 'Helvetica' : 'HelveticaNeue', size })))
})

test.each([false, true])('the editor keeps the archived Sketch page through reorder with a legacy index %s', legacy => {
  const pages = ['20000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002']
  const source = zipSync({
    'meta.json': strToU8(JSON.stringify({ version: 146 })),
    'document.json': strToU8(JSON.stringify({ _class: 'document', currentPageIndex: 1, pages: pages.map(id => ({ _ref: `pages/${id}` })) })),
    ...Object.fromEntries(pages.map(id => [`pages/${id}.json`, strToU8(JSON.stringify({ _class: 'page', name: id, layers: [] }))])),
  })
  const imported = parseDocumentJson(import_sketch_json(source)).document
  imported.id = uid()
  if (legacy) delete imported.designSystem.sketchContainers.sketchCurrentPageId
  const editor = new Editor()
  try {
    expect(editor.load(imported)).toBe(true)
    expect(editor.state.page).toBe(pages[1])
    editor.reorderPage(pages[1], pages[0])
    expect(editor.state.page).toBe(pages[1])
    const bytes = export_sketch_json(JSON.stringify(editor.authoredDocument))
    const exported = JSON.parse(strFromU8(unzipSync(bytes)['document.json']))
    expect(exported.currentPageIndex).toBe(0)
    const reopened = parseDocumentJson(import_sketch_json(bytes)).document
    expect(reopened.pages[0].id).toBe(pages[1])
  } finally { editor.dispose() }
})

test('native page and frame rulers reach canvas geometry and stay editable through Sketch save', () => {
  const page = '20000000-0000-0000-0000-000000000101'
  const frame = '20000000-0000-0000-0000-000000000102'
  const ruler = (guides: number[]) => ({ _class: 'rulerData', base: 0, guides })
  const bytes = zipSync({
    'meta.json': strToU8(JSON.stringify({ version: 168, appVersion: '2025.1.3' })),
    'document.json': strToU8(JSON.stringify({ do_objectID: '20000000-0000-0000-0000-000000000100', pages: [{ _ref: `pages/${page}` }] })),
    [`pages/${page}.json`]: strToU8(JSON.stringify({ _class: 'page', do_objectID: page,
      horizontalRulerData: ruler([-16, 24.5]), layers: [{
        _class: 'group', groupBehavior: 1, name: 'Frame', do_objectID: frame,
        frame: { x: 40, y: 25, width: 60, height: 80 }, verticalRulerData: ruler([-3]), layers: [],
      }] })),
  })
  const { document } = parseDocumentJson(import_sketch_json(bytes))
  const editor = new Editor()
  try {
    expect(editor.load(document)).toBe(true)
    expect(worldGuides(editor.state.doc, page).map(g => [g.owner, g.from])).toEqual([
      [page, { x: -16, y: 0 }], [page, { x: 24.5, y: 0 }], [frame, { x: 40, y: 22 }],
    ])
    editor.change('Move frame guide', doc => { doc.nodes[frame].guides![0].position = 5.5 })
    editor.undo()
    expect(editor.state.doc.nodes[frame].guides![0].position).toBe(-3)
    editor.redo()
    const saved = export_sketch_json(JSON.stringify(editor.authoredDocument))
    const reopened = validateDocument(parseDocumentJson(import_sketch_json(saved)).document)
    const guide = worldGuides(reopened, page).find(g => g.owner === frame)!
    expect([guide.from, guide.to]).toEqual([{ x: 40, y: 30.5 }, { x: 100, y: 30.5 }])
  } finally { editor.dispose() }
})

function official(path: string) {
  return readFileSync(new URL(`../../../testing/fixtures/sketch-official/${path}`, import.meta.url))
}

test('the official complete archive crosses the actual frontend codec and model contract', () => {
  const report = parseDocumentJson(import_sketch_json(official('file-format-series/color-library.sketch')))
  report.document.id = uid()
  const document = validateDocument(report.document)
  const exported = export_sketch_json(JSON.stringify(document))
  const reopened = parseDocumentJson(import_sketch_json(exported))
  reopened.document.id = uid()
  expect(validateDocument(reopened.document).pages).toHaveLength(1)
})

test('official export settings and their source metadata cross the actual frontend contract', () => {
  const root = 'reference-files/files/118/export-formats'
  const page = '5722AFCC-60DF-4DCD-81F9-8BE4BE4D4B58'
  const input = zipSync({
    'meta.json': official(`${root}/meta.json`),
    'document.json': official(`${root}/document.json`),
    'user.json': official(`${root}/user.json`),
    [`pages/${page}.json`]: official(`${root}/pages/${page}.json`),
  })
  const report = parseDocumentJson(import_sketch_json(input))
  report.document.id = uid()
  const document = validateDocument(report.document)
  const settings = Object.values(document.nodes).flatMap(node => node.exportSettings || [])
  expect(settings).toHaveLength(12)
  expect(settings.map(setting => setting.format)).toEqual(expect.arrayContaining(['jpg', 'tiff', 'eps']))
  expect(settings.some(setting => setting.scale === 0)).toBe(true)
  expect(JSON.stringify(document)).toContain('namingScheme')
  const exported = export_sketch_json(JSON.stringify(document))
  const reopened = parseDocumentJson(import_sketch_json(exported))
  reopened.document.id = uid()
  expect(validateDocument(reopened.document).nodes).toBeTruthy()
})
