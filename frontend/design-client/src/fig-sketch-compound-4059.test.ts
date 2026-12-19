import { parseDocumentJson } from './document-compact-json'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { VectorEngine, export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
import type { DesignDocument } from './model'

test('Sketch round-trip keeps the open strokes of the FIG compound without adding closing chords', () => {
  const file = new URL('../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/vector.fig', import.meta.url)
  const source = importFig(readFileSync(file), 'vector').document
  const font = readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))
  const reopened: DesignDocument = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(source)))).document
  const render = (doc: DesignDocument) => {
    const engine = new VectorEngine()
    try {
      engine.load_font(font)
      engine.load_document(JSON.stringify(doc))
      return Buffer.from(engine.render_rgba(JSON.stringify({
        pageId: doc.pages[0].id, width: 224, height: 168, transparent: true, grid: false,
        rasterProfile: 'analytic', view: { x: 213.70634920634922, y: 156.46031746031747, zoom: 0.873015873015873 },
      })))
    } finally { engine.free() }
  }
  const before = render(source)
  expect(before.some((byte, index) => index % 4 === 3 && byte > 0)).toBe(true)
  expect(render(reopened).equals(before)).toBe(true)
})
