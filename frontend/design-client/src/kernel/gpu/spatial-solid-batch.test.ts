import { expect, test } from 'vitest'
import {
  analyticSolidsOverlap, expandAnalyticSolid, planAnalyticSolidBatches,
  planSpatialSolidBatches, type AnalyticSolid,
} from './analytic-solid-batch'

function leaf(x: number, y = 0, side = 3): AnalyticSolid {
  const write = { x, y, w: side, h: side }
  return { path: write, write, program: { kind: 'area', first: 1, count: 2 },
    rgb: [.25, .5, 1], alpha: .5, opacity: 1 }
}

test('spatial batches merge alternating islands but respect all expanded painter dependencies', () => {
  const islands = [leaf(0), leaf(0), leaf(10), leaf(10), leaf(20), leaf(20)]
  expect(planAnalyticSolidBatches(islands, 1024)).toHaveLength(4)
  expect(planSpatialSolidBatches(islands, 1024).map(b => b.items)).toEqual([
    [islands[0], islands[2], islands[4]], [islands[1], islands[3], islands[5]],
  ])
  const items = Array.from({ length: 420 }, (_, i) => leaf(i * 71 % 65, i * 37 % 23))
  const batches = planSpatialSolidBatches(items, 2048)
  const position = new Map<AnalyticSolid, number>()
  batches.forEach((batch, i) => {
    expect(batch.items.length).toBeLessThanOrEqual(48)
    batch.items.forEach(item => position.set(item, i))
  })
  expect(position.size).toBe(items.length)
  const boxes = items.map(i => expandAnalyticSolid(i.write))
  for (let i = 0; i < items.length; i++) for (let j = 0; j < i; j++) {
    if (analyticSolidsOverlap(boxes[i], boxes[j])) expect(position.get(items[i])!).toBeGreaterThan(position.get(items[j])!)
  }
})

test('full target barriers and multi-brush groups retain original order', () => {
  const items = [leaf(0), leaf(200, 0, 25), leaf(64)]
  expect(planSpatialSolidBatches(items, 1024)).toEqual(planAnalyticSolidBatches(items, 1024))
  const group = [leaf(0), leaf(0), leaf(10), leaf(10)].map((item, i) => ({ ...item, group: 1 + (i >> 1) }))
  expect(planSpatialSolidBatches(group, 1024)).toEqual(planAnalyticSolidBatches(group, 1024))
})
