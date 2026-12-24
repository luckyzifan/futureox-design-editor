import { expect, test } from 'vitest'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { VectorEngine } from './generated/design-kernel/design_kernel'
function scene(grouped: boolean, opacity = 1) {
  const doc = blank('Pattern dependency chain')
  doc.schemaVersion = 42
  const source = node('rectangle', 20, 20, 64, 64)
  const middle = node('rectangle', 95, 20, 64, 64)
  const target = node('rectangle', 180, 20, 100, 100)
  source.fills = [{ ...paint('#ff0000'), opacity }]
  middle.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: source.id }]
  target.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: middle.id }]
  doc.nodes = { [source.id]: source, [middle.id]: middle, [target.id]: target }
  doc.pages[0].children = [source.id, middle.id, target.id]
  if (grouped) {
    const parent = node('group', 12, 6, 80, 80)
    parent.children = [source.id]
    doc.nodes[parent.id] = parent
    doc.pages[0].children = [parent.id, middle.id, target.id]
  }
  return { doc, source, middle, target }
}
function render(doc: DesignDocument) {
  validateDocument(doc)
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id, width: 100, height: 100,
      view: { x: -180, y: -20, zoom: 1 }, transparent: true,
      grid: false, rasterProfile: 'analytic',
    }))
  } finally { engine.free() }
}
const center = (bytes: Uint8Array) => Array.from(bytes.slice((50 * 100 + 50) * 4, (50 * 100 + 50) * 4 + 4))
test.each([false, true])('#6114 two-level dynamic source matches single-level pixels, grouped=%s', grouped => {
  const { doc, source, target } = scene(grouped)
  const chained = render(doc)
  target.fills[0].sourceNodeId = source.id
  const direct = render(doc)
  expect(center(direct)).toEqual([255, 0, 0, 255])
  expect(chained).toEqual(direct)
})
test('#6114 source dependency page does not composite unrelated overlapping pixels into the tile', () => {
  const { doc, source, middle, target } = scene(false, .5)
  source.transform = [1, 0, 0, 1, 0, 0]
  middle.transform = [1, 0, 0, 1, 0, 0]
  const chained = render(doc)
  target.fills[0].sourceNodeId = source.id
  const direct = render(doc)
  expect(center(direct)).toEqual([255, 0, 0, 128])
  expect(chained).toEqual(direct)
})
test.each(['missing', 'hidden', 'cycle'] as const)('#6114 %s dependency is transparent, not a render error', state => {
  const { doc, source, middle } = scene(false)
  if (state === 'missing') middle.fills[0].sourceNodeId = 'missing-source'
  if (state === 'hidden') source.visible = false
  if (state === 'cycle') source.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: middle.id }]
  expect(render(doc).every(v => v === 0)).toBe(true)
})
