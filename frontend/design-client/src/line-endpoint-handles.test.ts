import { expect, test } from 'vitest'
import { node } from './model'
import { apply } from './geometry'
import { lineEndpointDragPatch, lineEndpointHit, lineEndpointVertices } from './line-endpoint-handles'

function horizontalLine() {
  const line = node('line', 200, 220, 220, 1)
  line.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 220, y: 0 }],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
    fillRule: 'nonzero',
  }
  return line
}

test('#3103 a horizontal line endpoint accepts a diagonal world drag', () => {
  const line = horizontalLine()
  const patch = lineEndpointDragPatch(line, line.transform, 'end', { x: 360, y: 340 })!
  expect(patch.width).toBe(160)
  expect(patch.height).toBe(120)
  expect(patch.transform).toEqual([1, 0, 0, 1, 200, 220])
  expect(patch.network!.vertices).toEqual([{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 160, y: 120 }])
  // A diagonal drag must not mirror the line box.
  const [a, b, c, d] = patch.transform!
  expect(a * d - b * c).toBeGreaterThan(0)
})

test('#3103 dragging an endpoint past its opposite end grows and shifts the box without a mirror', () => {
  const line = horizontalLine()
  const patch = lineEndpointDragPatch(line, line.transform, 'end', { x: 180, y: 200 })!
  expect(patch.transform).toEqual([1, 0, 0, 1, 180, 200])
  expect(patch.width).toBe(20)
  expect(patch.height).toBe(20)
  expect(apply(patch.transform!, patch.network!.vertices[0])).toEqual({ x: 200, y: 220 })
  expect(apply(patch.transform!, patch.network!.vertices[1])).toEqual({ x: 180, y: 200 })
  const [a, b, c, d] = patch.transform!
  expect(a * d - b * c).toBeGreaterThan(0)
})

test('#3103 Shift preserves the authored line angle instead of snapping to 45 degrees', () => {
  const line = horizontalLine()
  const patch = lineEndpointDragPatch(line, line.transform, 'end', { x: 420, y: 300 }, true)!
  const target = apply(patch.transform!, patch.network!.vertices[1])
  expect(target.x).toBeCloseTo(420, 6)
  expect(target.y).toBeCloseTo(220, 6)
})

test('#3103 Shift preserves the authored angle inside a rotated line parent', () => {
  const line = horizontalLine()
  // Quarter turn: local (x, y) -> world (200 - y, 220 + x); the authored end is
  // world (200, 440), so the constrained world ray is vertical at x = 200.
  line.transform = [0, 1, -1, 0, 200, 220]
  const patch = lineEndpointDragPatch(line, line.transform, 'end', { x: 320, y: 560 }, true)!
  const target = apply(patch.transform!, patch.network!.vertices[1])
  expect(target.x).toBeCloseTo(200, 6)
  expect(target.y).toBeCloseTo(560, 6)
  const [a, b, c, d] = patch.transform!
  expect(a * d - b * c).toBeGreaterThan(0)
})

test('#3103 Shift on a zero-length authored line keeps a finite free pointer', () => {
  const line = horizontalLine()
  line.network!.vertices = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 0, y: 0 }]
  const patch = lineEndpointDragPatch(line, line.transform, 'end', { x: 270, y: 260 }, true)!
  const target = apply(patch.transform!, patch.network!.vertices[1])
  expect(target.x).toBeCloseTo(270, 6)
  expect(target.y).toBeCloseTo(260, 6)
  expect(patch.transform!.every(Number.isFinite)).toBe(true)
})

test('#5884 Shift preserves an arbitrary 30-degree authored angle for both endpoints', () => {
  const line = horizontalLine()
  line.width = 200
  line.height = 100
  line.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 200, y: 100 }],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
    fillRule: 'nonzero',
  }
  const dragEnd = lineEndpointDragPatch(line, line.transform, 'end', { x: 500, y: 300 }, true)!
  const end = apply(dragEnd.transform!, dragEnd.network!.vertices[1])
  expect(Math.atan2(end.y - 220, end.x - 200)).toBeCloseTo(Math.atan2(100, 200), 8)
  expect(Math.hypot(end.x - 200, end.y - 220)).toBeGreaterThan(200)

  const dragStart = lineEndpointDragPatch(line, line.transform, 'start', { x: 100, y: 250 }, true)!
  const start = apply(dragStart.transform!, dragStart.network!.vertices[0])
  expect(Math.atan2(start.y - 320, start.x - 400)).toBeCloseTo(Math.atan2(-100, -200), 8)
})

test('#3103 a rotated line maps the world drag through the node matrix exactly', () => {
  const line = horizontalLine()
  // Quarter turn: local (x, y) -> world (200 - y, 220 + x).
  line.transform = [0, 1, -1, 0, 200, 220]
  const patch = lineEndpointDragPatch(line, line.transform, 'end', { x: 300, y: 440 })!
  expect(apply(patch.transform!, patch.network!.vertices[0])).toEqual({ x: 200, y: 220 })
  expect(apply(patch.transform!, patch.network!.vertices[1])).toEqual({ x: 300, y: 440 })
  const [a, b, c, d] = patch.transform!
  expect(a * d - b * c).toBeGreaterThan(0)
})

test('#3103 only a two-point authored line owns endpoint controls', () => {
  const line = horizontalLine()
  expect(lineEndpointVertices(line)?.start.id).toBe('a')
  expect(lineEndpointVertices(node('rectangle', 0, 0, 20, 20))).toBeNull()
  const polyline = horizontalLine()
  polyline.network!.vertices.push({ id: 'c', x: 300, y: 0 })
  expect(lineEndpointVertices(polyline)).toBeNull()
  expect(lineEndpointVertices(node('line', 0, 0, 20, 20))).toBeNull()
  expect(lineEndpointHit(line, { x: 220, y: 0 }, 11)).toBe(true)
  expect(lineEndpointHit(line, { x: 110, y: 0 }, 11)).toBe(false)
})
