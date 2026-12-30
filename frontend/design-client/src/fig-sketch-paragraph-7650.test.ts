import { readFileSync } from 'node:fs'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { parseDocumentJson } from './document-compact-json'
import { export_fig_json, export_fig_report_json, forma_decode_json, forma_encode_json, import_sketch_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { decodeFig, importFig } from './import-fig'
import { type DesignDocument, validateDocument } from './model'

function sketchWithParagraphs(lineHeightMultiple?: number) {
  const page = '10000000-0000-4000-8000-000000000001'
  const lines = ['First\n', 'Second\n', 'Third\n', 'Fourth\n', 'Last']
  let location = 0
  const attributes = [[12, 19], [0, 3], [7, 0], [0, 0], [6, 2]].map(([paragraphSpacing, firstLineHeadIndent], i) => {
    const length = lines[i].length
    const run = {
      _class: 'stringAttribute', location, length, attributes: {
        MSAttributedStringFontAttribute: { _class: 'fontDescriptor', attributes: { name: 'Helvetica', size: 18 } },
        paragraphStyle: { _class: 'paragraphStyle', alignment: 0, lineHeightMultiple, paragraphSpacing, firstLineHeadIndent },
      },
    }
    location += length
    return run
  })
  const layer = {
    _class: 'text', do_objectID: '10000000-0000-4000-8000-000000000002', name: 'Paragraphs',
    frame: { x: 0, y: 0, width: 200, height: 200 }, textBehaviour: 2,
    style: { _class: 'style', fills: [{
      _class: 'fill', isEnabled: true, fillType: 0, color: { _class: 'color', red: 1, green: 0, blue: 0, alpha: 1 },
    }] },
    attributedString: { _class: 'attributedString', string: lines.join(''), attributes },
  }
  const encode = (value: unknown) => strToU8(JSON.stringify(value))
  return zipSync({
    'meta.json': encode({ version: 143, appVersion: '89' }),
    'document.json': encode({
      _class: 'document', do_objectID: '9c6f4c89-9e2a-4ea3-bd26-86d72d41cf66', pages: [{ _ref: 'pages/' + page }],
    }),
    ['pages/' + page + '.json']: encode({ _class: 'page', do_objectID: page, name: 'Page', layers: [layer] }),
  })
}

function readSketch(lineHeightMultiple?: number) {
  return validateDocument(parseDocumentJson(import_sketch_json(sketchWithParagraphs(lineHeightMultiple))).document)
}

function render(doc: DesignDocument, rasterProfile?: 'analytic' | 'figma') {
  const engine = new VectorEngine()
  try {
    engine.load_font(readFileSync(new URL('../public/fonts/inter/Inter-Regular.ttf', import.meta.url)))
    engine.load_document(JSON.stringify(doc))
    const options = JSON.stringify({
      pageId: doc.pages[0].id, width: 440, height: 440, view: { x: 10, y: 10, zoom: 2 },
      transparent: true, grid: false, rasterProfile: 'analytic',
    })
    const rgba = engine.render_rgba(options)
    expect(rgba.some((value, i) => i % 4 === 3 && value > 0)).toBe(true)
    // Use the actual page export path. A forced profile masks changes in automatic sampling.
    const png = engine.render_region_png(JSON.stringify({
      pageId: doc.pages[0].id, bounds: { x: -10, y: -10, width: 220, height: 220 }, scale: 2, rasterProfile,
    }))
    return { rgba: Buffer.from(rgba), png: Buffer.from(png) }
  } finally {
    engine.free()
  }
}

function overrides(archive: Uint8Array) {
  const text = decodeFig(archive).data.nodeChanges.find((row: { type: string }) => row.type === 'TEXT')
  return text.textData.styleOverrideTable
}

test.each([undefined, 1.25])('Sketch spacing and indent resets survive FD and FIG at 2× (line ratio %s)', ratio => {
  const source = readSketch(ratio)
  const fd = validateDocument(parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(source)))))
  const layer = fd.nodes[fd.pages[0].children[0]]
  expect(layer.textStyle).toMatchObject({ paragraphSpacing: 12, paragraphIndent: 19 })
  const archive = export_fig_json(JSON.stringify(fd))
  const reopened = validateDocument(importFig(archive).document)
  const text = reopened.nodes[reopened.pages[0].children[0]]
  const before = render(source)
  for (const doc of [fd, reopened]) {
    const after = render(doc)
    expect.soft(after.rgba.equals(before.rgba)).toBe(true)
    expect.soft(after.png.equals(before.png)).toBe(true)
  }
  expect.soft(text.textStyle?.lineBoxBaseline).toBeFalsy()
  expect.soft(text.textRuns?.map(run => run.paragraph)).toEqual(layer.textRuns?.map(run => run.paragraph))
  expect(overrides(archive)).toMatchObject([
    { paragraphSpacing: 12, paragraphIndent: 19 },
    { paragraphSpacing: 0, paragraphIndent: 3 },
    { paragraphSpacing: 7, paragraphIndent: 0 },
    { paragraphSpacing: 0, paragraphIndent: 0 },
    { paragraphSpacing: 6, paragraphIndent: 2 },
  ])
}, 30000)

test('FIG omits redundant zero metrics and leaves character-only runs inheriting the layer', () => {
  const source = readSketch()
  const layer = source.nodes[source.pages[0].children[0]]
  delete layer.textRuns![1].paragraph
  const inherited = overrides(export_fig_json(JSON.stringify(source)))[1]
  layer.textStyle!.paragraphSpacing = 0
  layer.textStyle!.paragraphIndent = 0
  const redundant = overrides(export_fig_json(JSON.stringify(source)))[3]
  for (const run of [inherited, redundant]) {
    expect(run).not.toHaveProperty('paragraphSpacing')
    expect(run).not.toHaveProperty('paragraphIndent')
  }
})

test('retained Sketch sampling survives a second FIG, explicit profiles and foreign FIG keep their defaults', () => {
  const original = readSketch(1.25)
  const copy = validateDocument(importFig(export_fig_json(JSON.stringify(original))).document)
  const second = export_fig_json(JSON.stringify(copy))
  const reopened = validateDocument(importFig(second).document)
  const before = render(original).png
  expect(render(reopened).png.equals(before)).toBe(true)
  expect(render(reopened, 'figma').png.equals(before)).toBe(false)
  const files = unzipSync(second)
  const meta = JSON.parse(strFromU8(files['meta.json']))
  expect(meta.futureox_sketch_analytic_png).toBe(true)
  for (const fields of [{ generator: 'foreign' }, { futureox_sketch_analytic_png: 'true' }]) {
    files['meta.json'] = strToU8(JSON.stringify({ ...meta, ...fields }))
    const external = validateDocument(importFig(zipSync(files)).document)
    const png = render(external).png
    expect(png.equals(render(external, 'figma').png)).toBe(true)
    expect(png.equals(render(external, 'analytic').png)).toBe(false)
  }
}, 30000)

test('FIG reports the loss of automatic Sketch sampling when metadata exceeds the reader limit', () => {
  const source = readSketch()
  if (source.schemaVersion < 43) source.schemaVersion = 43
  const layer = source.nodes[source.pages[0].children[0]]
  layer.text = 'a'.repeat(4096)
  layer.textRuns = Array.from({ length: 4096 }, (_, start) => ({
    start, end: start + 1, baselineOffset: start % 2 ? Math.PI : -Math.PI,
  }))
  const [archive, , notes] = export_fig_report_json(JSON.stringify(validateDocument(source)))
  const meta = unzipSync(archive)['meta.json']
  expect(meta.length).toBeGreaterThan(64 * 1024)
  expect(JSON.parse(strFromU8(meta))).not.toHaveProperty('futureox_sketch_analytic_png')
  expect(notes).toContain('sketch-png-sampling-retention-truncated')
}, 30000)
