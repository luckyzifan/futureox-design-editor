import { expect, test } from 'vitest'
import { planAdaptivePanTiles } from './adaptive-pan-tiles'
import { tilesCoverBounds, type RasterTile } from './tile-cache'

const phase = { x: .5, y: .125 }
const zoom = .5
const target = { x: -128, y: 0, w: 1000, h: 744 }
const prior: RasterTile = { key: 'viewport', x: -.5, y: -.125, width: 1000, height: 744, zoom, gutter: 0 }
const budget = 16 * 1024 * 1024
const coverage = (tiles: RasterTile[], x: number) => tilesCoverBounds(tiles, {
  x: (x - phase.x) / zoom, y: -phase.y / zoom, width: target.w / zoom, height: target.h / zoom,
})

test('a fractional-origin exact frame only renders the newly exposed device-pixel strip', () => {
  const pan = planAdaptivePanTiles(target, [prior], zoom, phase, 32, budget)!
  expect(pan.retained[0]).toBe(prior)
  expect(pan.exposed).toHaveLength(2)
  expect(pan.exposed.every(tile => tile.gutter === 1 && tile.x === -129 && tile.width === 130)).toBe(true)
  expect(coverage([...pan.retained, ...pan.exposed], target.x)).toBe(true)

  const next = planAdaptivePanTiles({ ...target, x: -256 }, [...pan.retained, ...pan.exposed], zoom, phase, 32, budget)!
  expect(next.retained).toHaveLength(3)
  expect(next.exposed.reduce((area, tile) => area + (tile.width - 2) * (tile.height - 2), 0)).toBe(128 * 744)
  expect(coverage([...next.retained, ...next.exposed], -256)).toBe(true)
  const back = planAdaptivePanTiles(target, [...next.retained, ...next.exposed], zoom, phase, 32, budget)!
  expect(back.exposed).toEqual([])
})

test('discontinuous, overlapping, over-budget and mostly new coverage uses the regular fill', () => {
  expect(planAdaptivePanTiles(target, [{ ...prior, y: -.25 }], zoom, phase, 32, budget)).toBeUndefined()
  expect(planAdaptivePanTiles(target, [prior, { ...prior, key: 'overlap', x: -32.5 }], zoom, phase, 32, budget)).toBeUndefined()
  expect(planAdaptivePanTiles(target, [prior], zoom, phase, 2, budget)).toBeUndefined()
  expect(planAdaptivePanTiles(target, [prior], zoom, phase, 32, prior.width * prior.height * 4)).toBeUndefined()
  expect(planAdaptivePanTiles({ ...target, x: -768 }, [prior], zoom, phase, 32, budget)).toBeUndefined()
})

test('diagonal strips cover the requested rectangle without drawing the corner twice', () => {
  const bounds = { ...target, y: -64 }
  const pan = planAdaptivePanTiles(bounds, [prior], zoom, phase, 32, budget)!
  const area = pan.exposed.reduce((sum, tile) => sum + (tile.width - 2) * (tile.height - 2), 0)
  expect(area).toBe(1000 * 64 + 128 * (744 - 64))
  expect(tilesCoverBounds([...pan.retained, ...pan.exposed], {
    x: (bounds.x - phase.x) / zoom, y: (bounds.y - phase.y) / zoom,
    width: bounds.w / zoom, height: bounds.h / zoom,
  })).toBe(true)
})

test('a narrow edge crossing a canonical grid line keeps one column of repairs', () => {
  const source = { ...prior, x: 1032 - .5, width: 1024 }
  const shifted = { x: 1016, y: 0, w: 1024, h: 744 }
  const result = planAdaptivePanTiles(shifted, [source], zoom, phase, 32, budget)!
  expect(result.exposed).toHaveLength(2)
  expect(result.exposed.every(tile => tile.width === 18)).toBe(true)
})
