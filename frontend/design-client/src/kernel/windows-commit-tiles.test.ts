import { expect, test } from 'vitest'
import { validRepairPlan, visibleCommitTiles } from './windows-commit-tiles'
import type { RasterTile } from './tile-cache'
import type { PaintDamage } from './paint-damage'

const view = { x: -1.25, y: .5, zoom: 2 }
const tile = (i: number): RasterTile => ({
  key: String(i), x: i * 512 - 1, y: -1, width: 514, height: 514, phaseX: .75, phaseY: .5, zoom: 2, gutter: 1,
})
const plan = [tile(0), tile(1), tile(2), tile(3)]
const damage: PaintDamage = { full: false, bounds: [0, 0, 1024, 512],
  nativeDisplay: { ...view, rects: [[40, 20, 22, 30], [600, 12, 32, 16]] } }

test('the sync turn uses the original visible crops and the two ink footprints independently', () => {
  expect(validRepairPlan(plan, 2, 514)).toBe(true)
  const selected = visibleCommitTiles(plan, damage, view, 1400, 512)!
  expect(selected).toEqual([plan[0], plan[2]])
  expect(selected[1]).toBe(plan[2])
  expect(visibleCommitTiles(plan, { ...damage, nativeDisplay: undefined }, view, 1400, 512)).toEqual(plan.slice(0, 3))
  expect(visibleCommitTiles(plan, { full: false, rects: [[255.6, 1, 3, 8]] }, view, 1400, 512)).toEqual(plan.slice(0, 2))
  expect(plan).toHaveLength(4)
})

test('other cameras, unknown plans, large damage and transient tiles keep the regular scheduling turn', () => {
  for (const patch of [{ x: .5 }, { zoom: 1 }, { width: 515 }, { height: 0 }, { phaseY: 1 }, { key: 'x'.repeat(257) }])
    expect(validRepairPlan([{ ...plan[0], ...patch }], 2, 514)).toBe(false)
  for (const patch of [{ prefetch: true }, { viewportPreview: true }, { nativeCapture: true }, { committedViewport: true },
    { key: '1' }, { phaseX: 0 }, { gutter: 0 }] as Partial<RasterTile>[])
    expect(visibleCommitTiles([{ ...plan[0], ...patch }, plan[1]], damage, view, 900, 512)).toBeUndefined()
  expect(visibleCommitTiles(plan, { full: true }, view, 900, 512)).toBeUndefined()
  expect(visibleCommitTiles(plan, damage, { ...view, y: 1.5 }, 900, 512)).toBeUndefined()
  expect(visibleCommitTiles(plan, damage, view, 4096, 2160)).toBeUndefined()
  expect(visibleCommitTiles(Array.from({ length: 13 }, (_, i) => tile(i)),
    { full: false, bounds: [0, 0, 4000, 512] }, view, 7000, 512)).toBeUndefined()
})
