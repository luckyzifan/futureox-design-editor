import { expect, it } from 'vitest'
import { createSketchDateFormat } from './sketch-date-format'

const epoch = Date.UTC(2010, 8, 7, 19, 13, 21)
const time = { kind: 'time', epoch, offset: 0, options: { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false } }

it('uses the guest-local offset, including the preceding or following day', () => {
  const format = createSketchDateFormat('en-US')
  expect(format(time)).toBe('19:13:21')
  expect(format({ ...time, offset: -330 })).toBe('00:43:21')
  const style = { weekday: undefined, year: 'numeric', month: 'long', day: 'numeric' }
  const { weekday: _, ...options } = style
  expect(format({ ...time, kind: 'date', offset: -330, options })).toBe('September 8, 2010')
  expect(format({ ...time, kind: 'date', epoch: Date.UTC(2010, 8, 7, 3), offset: 480, options })).toBe('September 6, 2010')
})

it('rejects invalid dates, offsets, locale and options without keeping any invalid format', () => {
  const format = createSketchDateFormat('en-US')
  for (const o of [
    { epoch: Infinity }, { epoch: 8_640_000_000_000_000, offset: -1 }, { offset: -1441 },
    { locale: 'x'.repeat(65) }, { locale: '6-not-valid' }, { options: ['hour'] },
    { options: { hour12: 'false' } }, { options: { weekday: 'long' } }, { options: { year: 'numeric' } },
  ]) expect(() => format({ ...time, ...o })).toThrow()
  expect(format(time)).toBe('19:13:21')
})

it('limits distinct formatter cache entries without invalidating existing entries', () => {
  const format = createSketchDateFormat('en-US')
  const localeAt = (i: number) => 'en-' + String.fromCharCode(65 + Math.floor(i / 26), 65 + i % 26)
  for (let i = 0; i < 32; i++) expect(format({ ...time, locale: localeAt(i) })).toMatch(/19:13:21/)
  expect(() => format({ ...time, locale: localeAt(32) })).toThrow('Sketch date format cache limit reached')
  expect(format({ ...time, locale: localeAt(0) })).toBe('19:13:21')
})

it('enforces the per-session call budget and starts each session with a fresh budget', () => {
  const format = createSketchDateFormat('en-US')
  for (let i = 0; i < 8192; i++) format(time)
  expect(() => format(time)).toThrow('Sketch date formatting limit reached')
  expect(createSketchDateFormat('en-US')(time)).toBe('19:13:21')
})
