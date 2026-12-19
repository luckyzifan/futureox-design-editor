import { expect, test } from 'vitest'
import { VectorEngine, export_fig_report_json } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
type Operation = 'compoundNonzero' | 'union'
function square(id: string, x: number, y: number, size: number, reverse = false) {
  const corners = [[0, 0], [size, 0], [size, size], [0, size]]
  if (reverse) corners.reverse()
  return {
    id, name: id, kind: 'vector', width: size, height: size, transform: [1, 0, 0, 1, x, y],
    network: {
      fillRule: 'nonzero',
      vertices: corners.map(([x, y], i) => ({ id: `p${i}`, x, y })),
      edges: corners.map((_, i) => ({ id: `e${i}`, from: `p${i}`, to: `p${(i + 1) % 4}` })),
    },
  }
}
function render(document: { pages: { id: string }[] }) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    return engine.render_rgba(JSON.stringify({
      pageId: document.pages[0].id, width: 44, height: 44, transparent: true,
      rasterProfile: 'analytic', view: { x: 0, y: 0, zoom: 1 },
    }))
  } finally { engine.free() }
}

test.each([
  ['compoundNonzero', true, 0, 16],
  ['compoundNonzero', false, 255, 16],
  ['union', true, 255, 10],
] as const)('local FIG reopens %s, reverse winding %s', (operation: Operation, reverse, centerAlpha, schema) => {
  const original = {
    schemaVersion: 19, id: 'doc', name: 'Contours',
    pages: [{ id: 'p', name: 'Page', background: '#ffffff', children: ['compound'] }],
    nodes: {
      compound: { id: 'compound', name: 'compound', kind: 'vector', width: 44, height: 44,
        booleanOperation: operation, fills: [{ kind: 'solid', color: '#1133aa' }], children: ['outer', 'inner'] },
      outer: square('outer', 2, 2, 40),
      inner: square('inner', 12, 12, 20, reverse),
    },
  }
  const source = render(original)
  expect(source[(20 * 44 + 20) * 4 + 3]).toBe(centerAlpha)
  const [bytes] = export_fig_report_json(JSON.stringify(original))
  const { document } = importFig(bytes)
  expect(document.schemaVersion).toBe(schema)
  expect(Object.values(document.nodes).find(node => node.name === 'compound')?.booleanOperation).toBe(operation)
  expect(render(document)).toEqual(source)
})
