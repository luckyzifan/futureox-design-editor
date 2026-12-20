import { expect, test, vi } from 'vitest'
import { tilesCoverBounds, type RasterTile } from './tile-cache'

test('retained viewport coverage requires the full core at the requested density', () => {
  const bounds = { x: -.25, y: -.125, width: 256, height: 128 }
  const tile = { key: 'a', x: -1, y: -1, width: 514, height: 258, zoom: 2, phaseX: .5, phaseY: .25 }
  expect(tilesCoverBounds([tile], bounds, 2)).toBe(true)
  expect(tilesCoverBounds([tile], bounds, 2.01)).toBe(false)
  expect(tilesCoverBounds([tile], { ...bounds, width: 0 })).toBe(false)
  expect(tilesCoverBounds([tile], { ...bounds, width: 256.001 })).toBe(false)
  expect(tilesCoverBounds([tile], { ...bounds, y: -.126 })).toBe(false)
})

test('rectangular coverage agrees with an independent integer-cell oracle', () => {
  let seed = 17321
  const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n }
  for (let trial = 0; trial < 300; trial++) {
    const bounds = { x: -8, y: -6, width: 16, height: 12 }
    const tiles: RasterTile[] = Array.from({ length: random(35) }, (_, i) => ({ key: String(i),
      x: random(40) - 20, y: random(32) - 16, width: random(25) + 1, height: random(21) + 1, zoom: 1, gutter: 0 }))
    let oracle = true
    for (let y = bounds.y; y < bounds.y + bounds.height; y++) for (let x = bounds.x; x < bounds.x + bounds.width; x++)
      oracle &&= tiles.some(t => t.x <= x && t.x + t.width >= x + 1 && t.y <= y && t.y + t.height >= y + 1)
    expect(tilesCoverBounds(tiles, bounds)).toBe(oracle)
  }
})
test('many shared-X fragments sort once, preserving fractional phases and the existing edge tolerance', () => {
  const bounds = { x: -.375, y: -.125, width: 512, height: 512 }
  const tiles: RasterTile[] = [{ key: 'full', x: -1, y: -1, width: 514, height: 514, zoom: 1, phaseX: .375, phaseY: .125 },
    ...Array.from({ length: 1000 }, (_, i) => ({ key: String(i), x: i / 2, y: i % 31, width: 20, height: 20, zoom: 1, gutter: 0 }))]
  const sort = vi.spyOn(Array.prototype, 'sort')
  try { expect(tilesCoverBounds(tiles, bounds)).toBe(true); expect(sort.mock.calls.length).toBeLessThanOrEqual(2) }
  finally { sort.mockRestore() }
  const rows = (gap: number): RasterTile[] => [{ key: 'a', x: 0, y: 0, width: 10, height: 5, zoom: 1, gutter: 0 },
    { key: 'b', x: 0, y: 5 + gap, width: 10, height: 5, zoom: 1, gutter: 0 }]
  expect(tilesCoverBounds(rows(5e-8), { x: 0, y: 0, width: 10, height: 10 })).toBe(true)
  expect(tilesCoverBounds(rows(2e-7), { x: 0, y: 0, width: 10, height: 10 })).toBe(false)
})

test('non-power-of-two zoom ULP rounding on X edge is accepted while real X gaps are still rejected', () => {
  const view = { x: -166.25, y: -170.5, zoom: 1.5 }, dpr = 2, width = 905, height = 922
  const bounds = { x: -view.x / view.zoom, y: -view.y / view.zoom, width: width / view.zoom, height: height / view.zoom }
  const whole: RasterTile = {
    key: 'whole-150', x: -view.x * dpr, y: -view.y * dpr,
    width: Math.ceil(width * dpr), height: Math.ceil(height * dpr), zoom: view.zoom * dpr, gutter: 0,
  }
  expect(tilesCoverBounds([whole], bounds)).toBe(true)
  const cols = (gap: number): RasterTile[] => [
    { key: 'l', x: 0, y: 0, width: 5, height: 10, zoom: 1, gutter: 0 },
    { key: 'r', x: 5 + gap, y: 0, width: 5 - gap, height: 10, zoom: 1, gutter: 0 },
  ]
  expect(tilesCoverBounds(cols(2e-7), { x: 0, y: 0, width: 10, height: 10 })).toBe(false)
})

test('small and large sweeps retain shared edges, exact phases and one-cell holes across reuse', () => {
  // Alternate across both the insertion-sort limit and the scratch growth size.
  for (const columns of [8, 9, 7, 24, 8]) {
    const tiles: RasterTile[] = Array.from({ length: columns * 4 }, (_, i) => ({
      key: String(i), x: (i % columns) * 128 - 1, y: Math.floor(i / columns) * 128 - 1,
      phaseX: .375, phaseY: .125, width: 130, height: 130, zoom: 1.625,
    }))
    const bounds = { x: -.375 / 1.625, y: -.125 / 1.625, width: columns * 128 / 1.625, height: 512 / 1.625 }
    for (const grid of [tiles, [...tiles].reverse()]) {
      expect(tilesCoverBounds(grid, bounds, 1.625)).toBe(true)
      const hole = grid.map((tile, i) => i === columns + 1 ? { ...tile, width: 129 } : tile)
      expect(tilesCoverBounds(hole, bounds, 1.625)).toBe(false)
      expect(tilesCoverBounds(grid, bounds, 1.626)).toBe(false)
    }
  }
})
