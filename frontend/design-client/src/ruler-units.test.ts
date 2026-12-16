import { expect, test } from 'vitest'
import { formatDevNumber, pxToRulerUnit, RULER_UNITS, rulerPxPerUnit, rulerUnitToPx } from './ruler-units'

const expectedFactor: Record<string, number> = {
  px: 1,
  pt: 96 / 72,
  pc: 96 / 6,
  mm: 96 / 25.4,
  cm: 96 / 2.54,
  in: 96,
}

test('cached ruler factors preserve exact 96-DPI conversion arithmetic', () => {
  for (const unit of RULER_UNITS) {
    const factor = rulerPxPerUnit(unit)
    expect(factor).toBe(expectedFactor[unit])
    expect(rulerPxPerUnit(unit)).toBe(factor)
    expect(rulerUnitToPx(3.5, unit)).toBe(unit === 'px' ? 3.5 : 3.5 * factor)
    expect(pxToRulerUnit(96, unit)).toBe(unit === 'px' ? 96 : 96 / factor)
  }
})

test('formatDevNumber matches locale formatting with cached formatters', () => {
  for (const locale of ['en', 'zh-CN']) {
    for (const value of [0, 1.5, 12.34567, -3.14159, 1000000]) {
      expect(formatDevNumber(value, locale)).toBe(value.toLocaleString(locale, { maximumFractionDigits: 3 }))
    }
    expect(formatDevNumber(Number.NaN, locale)).toBe('0')
  }
})
