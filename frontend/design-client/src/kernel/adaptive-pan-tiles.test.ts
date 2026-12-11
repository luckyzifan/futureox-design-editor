import { expect, test } from 'vitest'
import { AdaptivePanTiles } from './adaptive-pan-tiles'

test('only expensive prior captures on the same native sampling lattice influence a new pan', () => {
  const plan = new AdaptivePanTiles(), contract = {}
  const previous = { width: 800, height: 600, view: { x: .25, y: 0, zoom: .25 },
    dpr: 2, rasterScale: .5, samplingMode: 'native' }
  const next = { ...previous, view: { ...previous.view, x: 64.25 } }
  for (const ms of [0, 149, Infinity, NaN]) {
    plan.committed(contract, previous, ms)
    expect(plan.prefer(contract, next, previous, .5)).toBe(false)
  }
  plan.committed(contract, previous, 150)
  expect(plan.prefer(contract, next, previous, .5)).toBe(true)
  expect(plan.prefer({}, next, previous, .5)).toBe(false)
  expect(plan.prefer(contract, previous, previous, .5)).toBe(false)
  expect(plan.prefer(contract, { ...next, width: 799 }, previous, .5)).toBe(false)
  expect(plan.prefer(contract, { ...next, dpr: 1 }, previous, .5)).toBe(false)
  expect(plan.prefer(contract, { ...next, view: { ...next.view, x: 64.5 } }, previous, .5)).toBe(false)
  expect(plan.prefer(contract, next, undefined, .5)).toBe(false)
  expect(plan.prefer(contract, next, previous, .51)).toBe(false)
  plan.committed(contract, next, 5)
  expect(plan.prefer(contract, next, previous, .5)).toBe(false)
})
