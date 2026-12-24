import { expect, test } from 'vitest'
import { navigationOverview, retainPannedTile } from './navigation-overview'

test('a large pan yields a viewport tile and a tiny cell, and keeps a neighbour that still covers the view', () => {
  const size = { width: 1000, height: 800 }
  const view = { x: -600, y: 0, zoom: 1 }
  const shifted = { x: 0, y: 0, width: 1000, height: 800, zoom: 1, gutter: 0 }
  expect(retainPannedTile(shifted, view, size)).toBe(false)
  // Fully on screen, but only 5% of the viewport. It must not keep the raster
  // owner ahead of the coarse strip.
  const cell = { x: 600, y: 0, width: 200, height: 200, zoom: 1, gutter: 0 }
  expect(retainPannedTile(cell, view, size)).toBe(false)
  const neighbour = { x: 512, y: 0, width: 514, height: 514, zoom: 1, gutter: 1 }
  expect(retainPannedTile(neighbour, { x: -600, y: 0, zoom: 1 }, { width: 800, height: 700 })).toBe(true)
  const page = { x: 0, y: 0, width: 4000, height: 3000, zoom: 1, gutter: 0 }
  expect(retainPannedTile(page, { x: 0, y: 0, zoom: 1 }, size)).toBe(true)
  expect(retainPannedTile(shifted, view, size, Number.NaN)).toBe(true)
  expect(retainPannedTile({ ...shifted, zoom: 0 }, view, size)).toBe(false)
})

test('overview tiles keep half-open phases even at boundary page coordinates', () => {
  for (const [bounds, maxScale, nodes] of [
    [{ x: -1e-17, y: -1e-17, width: 512, height: 512 }, 1, 4000],
    [{ x: 1, y: 1, width: 2047, height: 2047 }, 1, 4000],
    [{ x: -410.25, y: 358.125, width: 1922, height: 1080 }, 2, 751],
  ] as const) {
    const plan = navigationOverview(bounds, maxScale, nodes)!
    expect(plan.tiles.length).toBeGreaterThan(0)
    for (const tile of plan.tiles) {
      expect(tile.phaseX ?? 0).toBeGreaterThanOrEqual(0)
      expect(tile.phaseX ?? 0).toBeLessThan(1)
      expect(tile.phaseY ?? 0).toBeGreaterThanOrEqual(0)
      expect(tile.phaseY ?? 0).toBeLessThan(1)
    }
  }
})
