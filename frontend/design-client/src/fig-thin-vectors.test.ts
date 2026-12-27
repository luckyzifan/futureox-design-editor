import { expect, test } from 'vitest'
import { export_fig_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { decodeFig, importFig } from './import-fig'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'

test.each([[16, 0.005], [0.002, 32], [10, 1e-6]])(
  'FIG keeps a positive %s × %s vector box and its editable endpoints',
  (width, height) => {
    const doc = blank('Thin vectors')
    const layer = node('vector', 5, 7, width, height)
    layer.network = {
      vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: width, y: height }],
      edges: [{ id: 'ab', from: 'a', to: 'b' }], fillRule: 'nonzero',
    }
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
    const bytes = export_fig_json(JSON.stringify(doc))
    const record = decodeFig(bytes).data.nodeChanges.find((n: { type: string }) => n.type === 'VECTOR')
    const size = { x: Math.fround(width), y: Math.fround(height) }
    expect(record.size).toEqual(size)
    expect(record.vectorData.normalizedSize).toEqual(size)
    const reopened = importFig(bytes).document
    validateDocument(reopened)
    const n = reopened.nodes[reopened.pages[0].children[0]]
    expect([n.width, n.height]).toEqual([size.x, size.y])
    expect(n.network?.vertices.map(v => [v.x, v.y])).toEqual([[0, 0], [size.x, size.y]])
  },
)

function pixels(d: DesignDocument, zoom: number) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(d))
    return engine.render_rgba(JSON.stringify({
      pageId: d.pages[0].id, width: 32, height: 32, transparent: true,
      view: { x: 8, y: 8, zoom }, rasterProfile: 'analytic',
    })).slice()
  } finally { engine.free() }
}

test('FIG preserves the round cap of a single-point path alongside a baked fill', () => {
  const doc = blank('Dot')
  doc.schemaVersion = 44
  const dot = node('vector', 0, 0, 2, 2)
  dot.strokes[0].cap = 'round'
  dot.strokes[0].width = 2
  dot.vectorGeometry = { fillRule: 'nonzero', fill: [], stroke: [{ move: [1, 1] }] }
  doc.nodes[dot.id] = dot
  doc.pages[0].children.push(dot.id)
  const reopened = importFig(export_fig_json(JSON.stringify(doc))).document
  const expected = pixels(doc, 8)
  expect(expected.some((v, i) => i % 4 === 3 && v > 0)).toBe(true)
  expect(pixels(reopened, 8)).toEqual(expected)
})

test('an open FIG mask region does not become an implicitly closed fill on reopen', () => {
  const doc = blank('Open region')
  doc.schemaVersion = 44
  const mask = node('vector', 0, 0, 16, 16)
  mask.mask = true
  mask.maskType = 'outline'
  mask.fills = [paint('#ffffff')]
  mask.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 16, y: 0 }, { id: 'c', x: 16, y: 16 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }],
    fillRule: 'evenodd', filledFaces: [['ab', 'bc']],
  }
  const content = node('rectangle', 0, 0, 16, 16)
  doc.nodes[mask.id] = mask
  doc.nodes[content.id] = content
  doc.pages[0].children.push(mask.id, content.id)
  const reopened = importFig(export_fig_json(JSON.stringify(doc))).document
  const restored = Object.values(reopened.nodes).find(n => n.kind === 'vector')?.network
  expect(restored?.filledFaces).toEqual([restored?.edges.map(e => e.id)])
  expect(restored?.fillRule).toBe('evenodd')
  expect(pixels(reopened, 1)).toEqual(pixels(doc, 1))
})
