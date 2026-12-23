import { expect, test } from 'vitest'
import { pointInContours, segmentDistance } from './geometry'
import type { Point } from './model'

function referenceContours(p: Point, contours: Point[][], rule: 'evenodd' | 'nonzero'): boolean {
  let winding = 0
  const sub = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y })
  for (const ps of contours) {
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i], b = ps[(i + 1) % ps.length]
      const cross = (u: Point, v: Point) => u.x * v.y - u.y * v.x
      if (a.y <= p.y && b.y > p.y && cross(sub(b, a), sub(p, a)) > 0) winding++
      else if (a.y > p.y && b.y <= p.y && cross(sub(b, a), sub(p, a)) < 0) winding--
    }
  }
  return rule === 'evenodd' ? Math.abs(winding) % 2 === 1 : winding !== 0
}

function referenceSegmentDistance(p: Point, a: Point, b: Point): number {
  const sub = (u: Point, v: Point) => ({ x: u.x - v.x, y: u.y - v.y })
  const v = sub(b, a)
  const dot = (u: Point, v: Point) => u.x * v.x + u.y * v.y
  const t = Math.max(0, Math.min(1, dot(sub(p, a), v) / (dot(v, v) || 1)))
  const q = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
  return Math.hypot(p.x - q.x, p.y - q.y)
}

test('allocation-free contour and segment helpers match the reference bit-for-bit', () => {
  let seed = 0x9e3779b9
  const next = () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5
    return (seed >>> 0) / 4294967296
  }
  const points = () => Array.from({ length: 12 }, () => ({ x: (next() - 0.5) * 200, y: (next() - 0.5) * 200 }))
  for (let round = 0; round < 200; round++) {
    const contours = [points(), points().slice(0, 5)]
    for (let sample = 0; sample < 20; sample++) {
      const p = { x: (next() - 0.5) * 220, y: (next() - 0.5) * 220 }
      for (const rule of ['evenodd', 'nonzero'] as const)
        expect(pointInContours(p, contours, rule)).toBe(referenceContours(p, contours, rule))
      const a = { x: (next() - 0.5) * 200, y: (next() - 0.5) * 200 }
      const b = { x: (next() - 0.5) * 200, y: (next() - 0.5) * 200 }
      expect(Object.is(segmentDistance(p, a, b), referenceSegmentDistance(p, a, b))).toBe(true)
    }
  }
  const degenerate = [{ x: 4, y: -3 }, { x: 4, y: -3 }]
  expect(Object.is(segmentDistance({ x: 4, y: 5 }, degenerate[0], degenerate[1]), 8)).toBe(true)
  expect(pointInContours({ x: 0, y: 0 }, [[{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }]])).toBe(true)
})
