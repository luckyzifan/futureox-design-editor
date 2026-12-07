import { expect, test } from 'vitest'
import { blank, node, paint } from './model'
import { pointInContours } from './geometry'
import { applyEraserEdits, createEraserPlanCache, eraseStrokeNetwork, planVectorEraser } from './vector-eraser'
import type { Network } from './model'

test('a brush across an open stroke removes only the covered span and keeps both ends', () => {
  const network: Network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }],
  }
  const cut = eraseStrokeNetwork(network, [{ c: { x: 50, y: 0 }, r: 10 }])
  expect(cut).not.toBe('unchanged')
  expect(cut).not.toBeNull()
  if (cut === 'unchanged' || !cut) return
  expect(cut.edges).toHaveLength(2)
  const points = cut.vertices.map(vertex => ({ x: vertex.x, y: vertex.y }))
  expect(points).toContainEqual({ x: 0, y: 0 })
  expect(points).toContainEqual({ x: 100, y: 0 })
  const xs = points.map(point => point.x).sort((a, b) => a - b)
  expect(xs[1]).toBeGreaterThan(39)
  expect(xs[1]).toBeLessThan(42)
  expect(xs[2]).toBeGreaterThan(58)
  expect(xs[2]).toBeLessThan(61)
})

test('covering a whole stroke deletes it, and a miss leaves the network untouched', () => {
  const network: Network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 8, y: 0 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }],
  }
  expect(eraseStrokeNetwork(network, [{ c: { x: 4, y: 0 }, r: 12 }])).toBeNull()
  expect(eraseStrokeNetwork(network, [{ c: { x: 80, y: 80 }, r: 4 }])).toBe('unchanged')
})

test('a filled rectangle loses a hole under the brush and stays one layer', () => {
  const doc = blank('eraser')
  const shape = node('rectangle', 0, 0, 160, 120)
  shape.fills = [paint('#ff0000')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 40, y: 40 }], 12)
  expect(plan.rejected).toBe(0)
  expect(plan.edits).toHaveLength(1)
  expect(plan.edits[0].kind).toBe('update')
  if (plan.edits[0].kind !== 'update') return
  const network = plan.edits[0].node.network!
  expect(plan.edits[0].node.kind).toBe('vector')
  expect(plan.edits[0].node.fills[0].color).toBe('#ff0000')
  expect(network.vertices.length).toBeGreaterThan(4)
  const contours = walks(network)
  expect(contours.length).toBeGreaterThan(1)
  expect(pointInContours({ x: 40, y: 40 }, contours, 'evenodd')).toBe(false)
  expect(pointInContours({ x: 10, y: 10 }, contours, 'evenodd')).toBe(true)
  applyEraserEdits(doc, plan.edits)
  expect(doc.nodes[shape.id].kind).toBe('vector')
})

test('locked geometry is rejected and a stroked line is cut in document space', () => {
  const doc = blank('eraser')
  const line = node('line', 10, 10, 100, 100)
  line.fills = []
  const locked = node('line', 200, 10, 40, 0)
  locked.fills = []
  locked.locked = true
  doc.nodes[line.id] = line
  doc.nodes[locked.id] = locked
  doc.pages[0].children = [line.id, locked.id]
  const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 40, y: 40 }, { x: 220, y: 10 }], 12)
  expect(plan.rejected).toBe(1)
  expect(plan.edits.map(edit => edit.id)).toEqual([line.id])
  expect(plan.edits[0].kind).toBe('update')
})

function walks(network: Network) {
  const vertices = new Map(network.vertices.map(vertex => [vertex.id, vertex]))
  const used = new Set<string>()
  const contours: { x: number; y: number }[][] = []
  for (const start of network.edges) {
    if (used.has(start.id)) continue
    const points = []
    let edge = start
    let guard = 0
    while (edge && !used.has(edge.id) && guard++ < network.edges.length + 1) {
      used.add(edge.id)
      const from = vertices.get(edge.from)
      if (from) points.push({ x: from.x, y: from.y })
      edge = network.edges.find(item => item.from === edge.to && !used.has(item.id))!
    }
    if (points.length >= 3) contours.push(points)
  }
  return contours
}

/** Edits must match a from-scratch plan on every frame of a growing gesture. */
test('cached eraser plans match a full recompute as samples accumulate', () => {
  const doc = blank('eraser cache')
  const rect = node('rectangle', 0, 0, 160, 120)
  rect.fills = [paint('#ff0000')]
  const ellipse = node('ellipse', 120, 70, 120, 80)
  ellipse.fills = [paint('#00ff00')]
  const star = node('star', 240, 10, 90, 90)
  const line = node('line', 0, 96, 260, 0)
  line.fills = []
  const far = node('line', 900, 900, 120, 0)
  far.fills = []
  const locked = node('rectangle', 40, 30, 40, 40)
  locked.locked = true
  for (const shape of [rect, ellipse, star, line, far, locked]) doc.nodes[shape.id] = shape
  doc.pages[0].children = [rect.id, ellipse.id, star.id, line.id, far.id, locked.id]

  const path = Array.from({ length: 40 }, (_, index) => ({ x: 10 + index * 6, y: 20 + (index % 7) * 14 }))
  const radius = 9
  const cache = createEraserPlanCache(doc, doc.pages[0].id, radius)
  const touched = new Set<string>()
  let sawRejection = false
  for (let count = 1; count <= path.length; count++) {
    const samples = path.slice(0, count)
    const full = planVectorEraser(doc, doc.pages[0].id, samples, radius)
    const cached = planVectorEraser(doc, doc.pages[0].id, samples, radius, cache)
    expect(cached.rejected).toBe(full.rejected)
    expect(cached.edits.map(shape)).toEqual(full.edits.map(shape))
    for (const edit of full.edits) touched.add(edit.id)
    sawRejection ||= full.rejected > 0
  }
  // The gesture must really cross both shapes and the locked layer, and reach
  // enough samples that the 24-point resample rewrites earlier brush circles.
  expect([...touched]).toContain(rect.id)
  expect([...touched]).toContain(ellipse.id)
  expect([...touched]).toContain(line.id)
  expect(sawRejection).toBe(true)
  expect(cache.prev.length).toBe(24)
})

function shape(edit: { id: string; kind: 'delete' } | { id: string; kind: 'update'; node: { network?: Network; kind: string; name: string } }) {
  if (edit.kind === 'delete') return { id: edit.id, kind: 'delete' }
  const network = edit.node.network
  const vertices = network?.vertices.map(vertex => `${Number(vertex.x.toFixed(6))},${Number(vertex.y.toFixed(6))}`) ?? []
  const points = new Map(network?.vertices.map(vertex => [vertex.id, `${Number(vertex.x.toFixed(6))},${Number(vertex.y.toFixed(6))}`]) ?? [])
  return {
    id: edit.id,
    kind: 'update',
    node: { kind: edit.node.kind, name: edit.node.name },
    vertices,
    edges: network?.edges.map(edge => `${points.get(edge.from)}->${points.get(edge.to)}`) ?? [],
  }
}
