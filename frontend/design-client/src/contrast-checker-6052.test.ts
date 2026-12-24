import { expect, test } from 'vitest'
import {
  apcaContrast,
  contrastBoundary,
  contrastThreshold,
  fixContrastColor,
  measureContrast,
  parsePickerColor,
} from './color-field'

test('#6052 APCA and WCAG 2.1 thresholds switch by level and category', () => {
  expect(contrastThreshold('wcag', 'AA', 'normal')).toBe(4.5)
  expect(contrastThreshold('wcag', 'AAA', 'normal')).toBe(7)
  expect(contrastThreshold('wcag', 'AA', 'large')).toBe(3)
  expect(contrastThreshold('wcag', 'AAA', 'large')).toBe(4.5)
  expect(contrastThreshold('wcag', 'AA', 'graphics')).toBe(3)
  expect(contrastThreshold('apca', 'AA', 'normal')).toBe(60)
  expect(contrastThreshold('apca', 'AAA', 'large')).toBe(60)
  expect(Math.abs(apcaContrast([0, 0, 0], [1, 1, 1]))).toBeGreaterThan(100)
  expect(apcaContrast([0, 0, 0], [1, 1, 1])).toBeGreaterThan(0)
  expect(apcaContrast([1, 1, 1], [0, 0, 0])).toBeLessThan(0)
})

test('#6052 contrast measurement reports pass/fail and auto-fix reaches the chosen threshold', () => {
  const white = parsePickerColor('#ffffff')!
  const page = [1, 1, 1] as const
  const wcag = measureContrast(white, page, 'wcag', 'AA', 'normal')
  expect(wcag.ratio).toBeCloseTo(1, 5)
  expect(wcag.passes).toBe(false)
  const fixed = fixContrastColor(white, page, 'wcag', 'AA', 'normal')!
  expect(fixed).not.toBeNull()
  expect(measureContrast(fixed, page, 'wcag', 'AA', 'normal').passes).toBe(true)
  expect(measureContrast(fixed, page, 'wcag', 'AA', 'normal').ratio).toBeGreaterThanOrEqual(4.499)
  const apcaFixed = fixContrastColor(white, page, 'apca', 'AAA', 'normal')!
  expect(measureContrast(apcaFixed, page, 'apca', 'AAA', 'normal').passes).toBe(true)
  const boundary = contrastBoundary(0, 'srgb', page, 'wcag', 'AA', 'normal')
  expect(boundary.length).toBeGreaterThan(0)
  expect(contrastBoundary(0, 'srgb', page, 'apca', 'AA', 'normal').length).toBeGreaterThan(0)
})
