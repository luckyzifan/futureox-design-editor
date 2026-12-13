import { expect, test } from 'vitest'
import {
  ANALYTIC_SOLID_LIMIT, analyticSolidsOverlap, expandAnalyticSolid, planAnalyticSolidBatches,
  planSpatialSolidBatches, type AnalyticSolid,
} from './analytic-solid-batch'

function leaf(x: number, y = 0, side = 3): AnalyticSolid {
  const write = { x, y, w: side, h: side }
  return { path: write, write, program: { kind: 'rect', edges: [0, 0, side, side] },
    rgb: [.25, .5, 1], alpha: .5, opacity: 1 }
}

test('independent pairs share two draws while keeping each pair in painter order', () => {
  const items = [leaf(0), leaf(0), leaf(10), leaf(10), leaf(20), leaf(20)]
  expect(planAnalyticSolidBatches(items, 1024)).toHaveLength(4)
  expect(planSpatialSolidBatches(items, 1024).map(batch => batch.items)).toEqual([
    [items[0], items[2], items[4]], [items[1], items[3], items[5]],
  ])
  const leading = leaf(30)
  expect(planSpatialSolidBatches([leading, ...items], 1024).map(batch => batch.items)).toEqual([
    [leading, items[0], items[2], items[4]], [items[1], items[3], items[5]],
  ])
})

test('packing honors expanded footprint dependencies and the per-draw limit across pairs', () => {
  const items = Array.from({ length: 2 * (ANALYTIC_SOLID_LIMIT + 21) }, (_, index) => {
    const pair = index >> 1
    return leaf(pair % 48 * 8 + (pair >= 48 ? 3 : 0))
  })
  const plan = planSpatialSolidBatches(items, 1024)
  expect(plan.length).toBeLessThan(planAnalyticSolidBatches(items, 1024).length)
  const positions = new Map(plan.flatMap((batch, index) => batch.items.map(item => [item, index] as const)))
  expect(positions.size).toBe(items.length)
  expect(plan.every(batch => batch.items.length <= ANALYTIC_SOLID_LIMIT)).toBe(true)
  const footprints = items.map(item => expandAnalyticSolid(item.write))
  for (let i = 0; i < items.length; i++) for (let j = 0; j < i; j++) {
    if (analyticSolidsOverlap(footprints[i], footprints[j])) {
      expect(positions.get(items[i])!).toBeGreaterThan(positions.get(items[j])!)
    }
  }
})

test('disjoint, coincident, full-pass and grouped runs use the sequential plan', () => {
  const islands = [leaf(0), leaf(0), leaf(10), leaf(10)]
  for (const items of [
    Array.from({ length: 1024 }, (_, i) => leaf(i % 32 * 8, (i >> 5) * 8)),
    Array.from({ length: 64 }, () => leaf(0)),
    [...islands, leaf(100, 0, 25), leaf(100, 0, 25)],
    [...islands, { ...leaf(20), group: 1 }, { ...leaf(20), group: 1 }],
    [...islands, { ...leaf(20), role: 2 as const }, leaf(20)],
    [...islands, { ...leaf(20), clip: 2 as const }, leaf(20)],
  ]) {
    const expected = planAnalyticSolidBatches(items, 1024)
    expect(planSpatialSolidBatches(items, 1024)).toEqual(expected)
  }
})
