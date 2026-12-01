import { expect, test } from 'vitest'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { blank, node, paint } from './model'

function render(engine: VectorEngine, pageId: string, width: number, height: number) {
  return engine.render_rgba(JSON.stringify({
    pageId, width, height, view: { x: 0, y: 0, zoom: 1 },
    transparent: true, rasterProfile: 'analytic',
  }))
}

function expectCacheHit(engine: VectorEngine) {
  expect(JSON.parse(engine.stats())).toMatchObject({
    allocatedLayerPixels: 0, peakLayerPixels: 0, peakCompositingBytes: 0,
    nodes: 0, culled: 0, shadedPixels: 0, pathSegments: 0, effectLayers: 0, backdropReads: 0,
  })
}

test('blank frames count physical painter allocations and exact byte replays do no new compositing', () => {
  const engine = new VectorEngine()
  try {
    const doc = blank('Memory accounting')
    engine.load_document(JSON.stringify(doc))
    const page = doc.pages[0].id
    for (const [width, height] of [[3, 2], [1, 1]]) {
      expect([...render(engine, page, width, height)]).toEqual(Array(width * height * 4).fill(0))
      expect(JSON.parse(engine.stats())).toMatchObject({
        allocatedLayerPixels: width * height,
        peakLayerPixels: width * height,
        peakCompositingBytes: width * height * 16,
      })
    }
    expect([...render(engine, page, 3, 2)]).toEqual(Array(24).fill(0))
    expectCacheHit(engine)
  } finally {
    engine.free()
  }
})

test('replaying a painted viewport clears the previous frame’s work and the next cold frame records new work', () => {
  const engine = new VectorEngine()
  try {
    const doc = blank('Painted cache accounting')
    const shape = node('rectangle', 0, 0, 2, 2)
    shape.fills = [paint('#ff0000')]
    doc.nodes[shape.id] = shape
    const page = doc.pages[0]
    page.children = [shape.id]
    engine.load_document(JSON.stringify(doc))

    const painted = render(engine, page.id, 3, 2)
    expect([...painted.slice(0, 4)]).toEqual([255, 0, 0, 255])
    render(engine, page.id, 1, 7)
    const previous = JSON.parse(engine.stats())
    expect(previous.nodes).toBeGreaterThan(0)
    expect(previous.allocatedLayerPixels).toBeGreaterThanOrEqual(7)
    expect(previous.peakCompositingBytes).toBeGreaterThanOrEqual(7 * 16)
    const scenePeak = JSON.parse(engine.compositing_ledger()).scenePeakBytes
    expect(scenePeak).toBeGreaterThan(0)

    expect(render(engine, page.id, 3, 2)).toEqual(painted)
    expectCacheHit(engine)
    expect(JSON.parse(engine.compositing_ledger()).scenePeakBytes).toBe(scenePeak)
    expect(render(engine, page.id, 3, 2)).toEqual(painted)
    expectCacheHit(engine)

    render(engine, page.id, 4, 5)
    const coldAgain = JSON.parse(engine.stats())
    expect(coldAgain.nodes).toBeGreaterThan(0)
    expect(coldAgain.allocatedLayerPixels).toBeGreaterThanOrEqual(20)
    expect(coldAgain.peakCompositingBytes).toBeGreaterThanOrEqual(20 * 16)
  } finally {
    engine.free()
  }
})
