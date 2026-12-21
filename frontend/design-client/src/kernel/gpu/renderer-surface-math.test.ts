import { expect, test } from 'vitest'
import {
  anyOutOfUnitRange, finiteUnitAlpha, finiteUnitRgb, isAreaSampleHeader, isGradientKind,
  isRadialGradientKind, isSourceFilterFactor, rgb, sceneRgb,
} from './renderer-surface-math'
import { selectionHas } from './scene-index'

test('sceneRgb reuses RGB triples while observing in-place and replaced palette entries', () => {
  const entry = [0, 1, 0, 1]
  const colors: Record<string, readonly number[]> = { '#00ff00': entry }
  const first = sceneRgb(colors, '#00ff00')
  expect(first).toEqual([0, 1, 0])
  expect(sceneRgb(colors, '#00ff00')).toBe(first)
  entry[1] = 0.75
  const updated = sceneRgb(colors, '#00ff00')
  expect(updated).toEqual([0, 0.75, 0])
  expect(updated).not.toBe(first)
  expect(sceneRgb(colors, '#00ff00')).toBe(updated)
  colors['#00ff00'] = [1, 0, 0, 0.5]
  expect(sceneRgb(colors, '#00ff00')).toEqual([1, 0, 0])
  expect(sceneRgb(undefined, '#010203')).toEqual(rgb('#010203'))
  expect(sceneRgb(undefined, '#010203')).toBe(sceneRgb(undefined, '#010203'))
  expect(() => sceneRgb(undefined, 'bad')).toThrow('无效颜色')
})

test('unit-range helpers match the previous spread-and-map checks', () => {
  const colors = [[0, 0, 0], [1, 1, 1], [0, 0.5, 0.25], [-0, 1, 0]]
  const scalars = [0, 1, 0.5, -0, -0.001, 1.001, NaN, Infinity, -Infinity, Math.fround(1 + 1e-8)]
  for (const color of colors) for (const alpha of scalars) for (const opacity of scalars) {
    const reference = [...color, alpha, opacity].some(value => value < 0 || value > 1)
    expect(anyOutOfUnitRange(color, alpha, opacity)).toBe(reference)
    const alphaOk = [Math.fround(alpha)].every(value => Number.isFinite(value) && value >= 0 && value <= 1)
    expect(finiteUnitAlpha(alpha)).toBe(alphaOk)
    const rgbOk = color.map(Math.fround).every(value => Number.isFinite(value) && value >= 0 && value <= 1)
    expect(finiteUnitRgb(color)).toBe(rgbOk)
  }
  expect(finiteUnitRgb([NaN, 0, 0])).toBe(false)
  expect(finiteUnitRgb([Infinity, 0, 0])).toBe(false)
})

test('constant kind checks cover every previous array literal', () => {
  for (const kind of ['linear', 'radial', 'angular', 'diamond']) {
    expect(isGradientKind(kind)).toBe(true)
    expect(isRadialGradientKind(kind)).toBe(kind !== 'linear')
  }
  for (const kind of ['solid', 'image', 'other']) {
    expect(isGradientKind(kind)).toBe(false)
    expect(isRadialGradientKind(kind)).toBe(false)
  }
  for (let factor = 0; factor <= 512; factor++) {
    expect(isSourceFilterFactor(factor)).toBe([2, 4, 8, 16, 32, 64, 128, 256].includes(factor))
  }
  expect(isAreaSampleHeader(3)).toBe(true)
  expect(isAreaSampleHeader(4)).toBe(true)
  expect(isAreaSampleHeader(0)).toBe(false)
  expect(isAreaSampleHeader(undefined)).toBe(false)
})

test('selectionHas preserves membership for small and cached large selections', () => {
  const small = ['a', 'b']
  expect(selectionHas(undefined, 'a')).toBe(false)
  expect(selectionHas([], 'a')).toBe(false)
  expect(selectionHas(small, 'b')).toBe(true)
  expect(selectionHas(small, 'c')).toBe(false)
  const large = Array.from({ length: 40 }, (_, i) => `n${i}`)
  expect(selectionHas(large, 'n39')).toBe(true)
  expect(selectionHas(large, 'n40')).toBe(false)
  expect(selectionHas(large, 'n0')).toBe(true)
})
