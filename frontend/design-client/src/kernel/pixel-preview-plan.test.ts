import { expect, test } from 'vitest'
import { pixelPreviewNeedsCpuTiles, pixelPreviewSourcePlan } from './pixel-preview-plan'

test('common 2x and 1x pixel preview zoom levels use the tiled CPU source', () => {
  for (const [density, zoom, dpr] of [
    [2, 0.5, 1], [2, 0.5, 2], [2, 0.67, 1], [1, 0.25, 1],
  ] as const) {
    expect(pixelPreviewNeedsCpuTiles(1280, 800, { x: 0, y: 0, zoom }, dpr, density)).toBe(true)
  }
  expect(pixelPreviewNeedsCpuTiles(1280, 800, { x: 0, y: 0, zoom: 1 }, 1, 1)).toBe(false)
  expect(pixelPreviewNeedsCpuTiles(1280, 800, { x: 0, y: 0, zoom: 1 }, 1, 2)).toBe(false)
  const plan = pixelPreviewSourcePlan(1280, 800, { x: 0, y: 0, zoom: 0.5 }, 1, 2)
  expect(plan?.sourceWidth).toBe(5120)
  expect(plan?.sourceHeight).toBe(3200)
  expect(plan?.needsCpuTiles).toBe(true)
  const oneX = pixelPreviewSourcePlan(1280, 800, { x: 0, y: 0, zoom: 0.25 }, 1, 1)
  expect(oneX?.sourceWidth).toBe(5120)
  expect(oneX?.sourceHeight).toBe(3200)
  expect(oneX?.needsCpuTiles).toBe(true)
  expect(pixelPreviewSourcePlan(1280, 800, { x: 0, y: 0, zoom: 0.5 }, 1, 3)).toBeUndefined()
})
