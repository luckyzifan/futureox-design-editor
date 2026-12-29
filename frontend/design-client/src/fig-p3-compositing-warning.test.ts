import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { defaultColorSettings } from './color'
import { blank, node, paint, type DesignDocument } from './model'
import { importFig } from './import-fig'
import { figExportReviewMessage } from './FigExportReview'
import {
  VectorEngine, export_fig_json, export_fig_relaxed_report_json, export_fig_report_json,
  export_sketch_report_json, forma_decode_json, forma_encode_json, import_sketch_json,
} from './generated/design-kernel/design_kernel'

const warning = 'display-p3-compositing-space-not-expressible-in-fig'
function fixture() {
  const doc = blank('Display P3 overlapping fills')
  doc.schemaVersion = 3
  doc.rasterProfile = 'figma'
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
  for (const [x, color] of [[4, 'color(display-p3 .79 .34 .26 / .66)'], [24, 'color(display-p3 .33 .52 .78 / .58)']] as const) {
    const shape = node('rectangle', x, 3, 36, 10)
    shape.fills = [paint(color)]
    doc.nodes[shape.id] = shape
    doc.pages[0].children.push(shape.id)
  }
  return doc
}

function render(doc: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_color_png(JSON.stringify({
      pageId: doc.pages[0].id, width: 64, height: 16, transparent: true, grid: false,
      view: { x: 0, y: 0, zoom: 1 }, rasterProfile: 'figma',
    }), JSON.stringify({ space: 'srgb', toneMap: 'clip' }))
  } finally { engine.free() }
}

test('strict FIG refuses encoded Display P3 and the explicit compatible copy reports it', () => {
  const doc = fixture(), source = JSON.stringify(doc)
  expect(() => export_fig_report_json(source)).toThrow(/Display P3/)
  expect(() => export_fig_json(source)).toThrow(/Display P3/)
  expect(() => export_fig_report_json(source, doc.pages[0].id)).toThrow(/Display P3/)
  const [relaxed, omitted, relaxedNotes, discarded] = export_fig_relaxed_report_json(source)
  expect(omitted).toEqual([])
  expect(relaxedNotes).toEqual([warning])
  expect(discarded).toEqual(['discarded-display-p3-compositing-space'])
  // #7685: this is the pre-write review for the actual relaxed encoder result.
  expect(figExportReviewMessage(discarded[0], false)).toContain('合成内存')
  expect(figExportReviewMessage(discarded[0], true)).toContain('compositing memory')
  expect(figExportReviewMessage('discarded-text-path', true)).not.toContain('compositing memory')
  expect(export_fig_relaxed_report_json(source, doc.pages[0].id)[2]).toEqual([warning])

  const implicit = structuredClone(doc)
  delete implicit.colorManagement!.compositingSpace
  expect(export_fig_report_json(JSON.stringify(implicit))[2]).toEqual([])
  const defaultSrgb = blank('Default sRGB')
  expect(export_fig_report_json(JSON.stringify(defaultSrgb))[2]).toEqual([])
  defaultSrgb.schemaVersion = 3
  defaultSrgb.rasterProfile = 'figma'
  defaultSrgb.colorManagement = defaultColorSettings()
  expect(export_fig_report_json(JSON.stringify(defaultSrgb))[2]).toEqual([])

  const reopened = importFig(relaxed).document
  expect(reopened.colorManagement?.documentSpace).toBe('display-p3')
  expect(reopened.colorManagement?.compositingSpace).toBeUndefined()
  const original = render(doc)
  expect(render(reopened)).not.toEqual(original)
  expect(render(reopened)).toEqual(render(implicit))
  const restored = structuredClone(reopened)
  restored.colorManagement!.compositingSpace = 'display-p3'
  expect(render(restored)).toEqual(original)

  const fd = parseDocumentJson(forma_decode_json(forma_encode_json(source))) as DesignDocument
  const [sketch, sketchNotes] = export_sketch_report_json(source)
  expect(sketchNotes).toEqual([])
  const sketchDoc = parseDocumentJson(import_sketch_json(sketch)).document as DesignDocument
  for (const retained of [fd, sketchDoc]) {
    expect(retained.colorManagement?.compositingSpace).toBe('display-p3')
    expect(render(retained)).toEqual(original)
  }
})
