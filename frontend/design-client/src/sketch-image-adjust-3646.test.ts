import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import {
  VectorEngine,
  encode_png_rgba,
  export_sketch_image_appearance_json,
  export_sketch_json,
  import_sketch_json,
} from './generated/design-kernel/design_kernel'
import { blank, defaultImageAdjust, node, paint, type DesignDocument, type DesignNode } from './model'

function fixture(): DesignDocument {
  const rgba = new Uint8Array(4 * 4 * 4)
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    rgba.set([32 + x * 48, 24 + y * 56, 80 + (x + y) * 16, 255], (y * 4 + x) * 4)
  }
  const png = encode_png_rgba(4, 4, rgba)
  const image = `data:image/png;base64,${Buffer.from(png).toString('base64')}`
  const doc = blank('WASM image appearance 3646')
  doc.schemaVersion = 13
  doc.pages[0].background = '#ffffff'
  const layer = node('rectangle', 0, 0, 64, 52)
  layer.name = 'Synthetic exposure'
  layer.fills = [{ ...paint('#000000', 'image'), image, fit: 'cover',
    adjust: { ...defaultImageAdjust(), exposure: 0.23 } }]
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  return doc
}

function render(doc: DesignDocument): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({ pageId: doc.pages[0].id, width: 64, height: 52,
      view: { x: 0, y: 0, zoom: 1 }, transparent: false }))
  } finally { engine.free() }
}

function differentPixels(a: Uint8Array, b: Uint8Array): number {
  expect(a.length).toBe(b.length)
  let count = 0
  for (let index = 0; index < a.length; index += 4) {
    if (a[index] !== b[index] || a[index + 1] !== b[index + 1] ||
        a[index + 2] !== b[index + 2] || a[index + 3] !== b[index + 3]) count++
  }
  return count
}

function reopenedLayer(bytes: Uint8Array, source: DesignDocument): { document: DesignDocument; layer: DesignNode } {
  const report = parseDocumentJson(import_sketch_json(bytes))
  const sourceLayer = Object.values(source.nodes)[0]
  const imported = report.document.nodes[sourceLayer.id] ?? Object.values(report.document.nodes)
    .find((item: any) => item.name === sourceLayer.name)
  expect(imported).toBeTruthy()
  const document = blank('reopened image appearance')
  document.schemaVersion = 13
  document.pages[0].background = '#ffffff'
  const layer = node('rectangle', 0, 0, 64, 52)
  layer.id = sourceLayer.id
  layer.name = sourceLayer.name
  layer.fills = imported.fills
  document.nodes = { [layer.id]: layer }
  document.pages[0].children = [layer.id]
  return { document, layer }
}

test('real WASM explicit appearance export is pixel exact and leaves the authored document unchanged', () => {
  const doc = fixture()
  const before = JSON.stringify(doc)
  const expected = render(doc)
  expect(() => export_sketch_json(before)).toThrow(/Sketch cannot preserve image transform\/adjust/)

  const plainDoc = structuredClone(doc)
  delete Object.values(plainDoc.nodes)[0].fills[0].adjust
  const plain = reopenedLayer(export_sketch_json(JSON.stringify(plainDoc)), plainDoc)
  expect(differentPixels(expected, render(plain.document))).toBe(3328)

  const [archive, diagnosticsJson] = export_sketch_image_appearance_json(before) as [Uint8Array, string]
  const diagnostics = JSON.parse(diagnosticsJson)
  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0]).toMatchObject({ layerName: 'Synthetic exposure', size: [64, 52] })
  const reopened = reopenedLayer(archive, doc)
  expect(reopened.layer.fills[0].adjust).toBeUndefined()
  expect(reopened.layer.fills[0].fit).toBe('stretch')
  expect(differentPixels(expected, render(reopened.document))).toBe(0)
  expect(JSON.stringify(doc)).toBe(before)
})
