import { expect, test } from 'vitest'
import { validGridTrack } from './model'
import { cachedFigGridTracks } from './fig-grid-import'

type Bound = { type: string; value?: unknown }
type TrackSize = { minSizing: Bound; maxSizing: Bound; futureoxFlexWeight?: unknown }

const guid = (localID: number) => ({ sessionID: 1, localID })
const fixed = (value: number): Bound => ({ type: 'FIXED', value })
const flex = (value: number): Bound => ({ type: 'FLEX', value })
const hug = (): Bound => ({ type: 'HUG', value: 0 })
const track = (minSizing: Bound, maxSizing: Bound, futureoxFlexWeight?: unknown): TrackSize => {
  const size: TrackSize = { minSizing, maxSizing }
  if (futureoxFlexWeight !== undefined) size.futureoxFlexWeight = futureoxFlexWeight
  return size
}
const hugRow = () => track(hug(), hug())
const flexRow = (value = 1) => track(flex(value), flex(value))

function figRecord(columns: TrackSize[], rows: TrackSize[]) {
  return {
    gridColumns: { entries: columns.map((_, index) => ({ id: guid(index + 1), position: String(index) })) },
    gridRows: { entries: rows.map((_, index) => ({ id: guid(100 + index), position: String(index) })) },
    gridColumnsSizing: { entries: columns.map((size, index) => ({ id: guid(index + 1), trackSize: size })) },
    gridRowsSizing: { entries: rows.map((size, index) => ({ id: guid(100 + index), trackSize: size })) },
  }
}

function decodeGrid(columns: TrackSize[], rows: TrackSize[] = [hugRow()]) {
  const parsed = cachedFigGridTracks(figRecord(columns, rows))
  if (typeof parsed !== 'object') throw new Error(`expected decoded grid tracks, got ${parsed}`)
  return parsed
}

test('FIG FIXED/FIXED futureoxFlexWeight decodes to a flex minmax track before equal-fixed', () => {
  const unequal = decodeGrid([track(fixed(100), fixed(300), 2.5)])
  expect(unequal).toMatchObject({
    columns: 1,
    fillRows: false,
    gridColumns: [{ mode: 'flex', value: 2.5, min: 100, max: 300 }],
  })
  expect(unequal.gridRows).toBeUndefined()
  expect(unequal.gridColumns?.every(validGridTrack)).toBe(true)

  const equal = decodeGrid([track(fixed(120), fixed(120), 3)])
  expect(equal).toMatchObject({
    columns: 1,
    fillRows: false,
    gridColumns: [{ mode: 'flex', value: 3, min: 120, max: 120 }],
  })
  expect(equal.gridColumns?.every(validGridTrack)).toBe(true)

  for (const weight of [0.01, 1e5]) {
    const boundary = decodeGrid([track(fixed(50), fixed(150), weight)])
    expect(boundary).toMatchObject({ gridColumns: [{ mode: 'flex', value: weight, min: 50, max: 150 }] })
    expect(boundary.gridColumns?.every(validGridTrack)).toBe(true)
  }
})

test('FIG FLEX/FIXED tracks decode with flex min value and fixed max while ignoring futureoxFlexWeight', () => {
  const parsed = decodeGrid(
    [track(flex(2), fixed(80), 9)],
    [track(flex(2.5), fixed(40))],
  )
  expect(parsed).toMatchObject({
    columns: 1,
    fillRows: false,
    hasFlexRow: true,
    gridColumns: [{ mode: 'flex', value: 2, max: 80 }],
    gridRows: [{ mode: 'flex', value: 2.5, max: 40 }],
  })
  expect(parsed.gridColumns?.every(validGridTrack)).toBe(true)
  expect(parsed.gridRows?.every(validGridTrack)).toBe(true)
})

test('FIG uniform FLEX rows keep explicit gridRows only when there is more than one row', () => {
  const two = decodeGrid([track(hug(), hug())], [flexRow(), flexRow()])
  expect(two).toMatchObject({
    columns: 1,
    fillRows: true,
    hasFlexRow: true,
    gridRows: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
  })
  expect(two.rowIds).toHaveLength(2)
  expect(two.gridRows?.every(validGridTrack)).toBe(true)

  const three = decodeGrid([track(hug(), hug())], [flexRow(), flexRow(), flexRow()])
  expect(three).toMatchObject({
    columns: 1,
    fillRows: true,
    hasFlexRow: true,
    gridRows: [
      { mode: 'flex', value: 1 },
      { mode: 'flex', value: 1 },
      { mode: 'flex', value: 1 },
    ],
  })
  expect(three.rowIds).toHaveLength(3)
  expect(three.gridRows?.every(validGridTrack)).toBe(true)

  const single = decodeGrid([track(hug(), hug())], [flexRow()])
  expect(single).toMatchObject({ columns: 1, fillRows: true, hasFlexRow: true })
  expect(single).not.toHaveProperty('gridRows')
  expect(single.rowIds).toHaveLength(1)
})

test('FIG grid tracks fail closed for unsupported FLEX combinations and equal FLEX/FLEX ignores weight', () => {
  expect(cachedFigGridTracks(figRecord([track(flex(1), flex(2))], [hugRow()]))).toBe('unsupported')
  expect(cachedFigGridTracks(figRecord([track(flex(1), flex(2), 4)], [hugRow()]))).toBe('unsupported')
  expect(cachedFigGridTracks(figRecord([track(flex(1), hug())], [hugRow()]))).toBe('unsupported')
  const equalFlex = decodeGrid([track(flex(1), flex(1), 4), track(fixed(40), fixed(40))])
  expect(equalFlex).toMatchObject({
    columns: 2,
    gridColumns: [{ mode: 'flex', value: 1 }, { mode: 'fixed', value: 40 }],
  })
  expect(equalFlex.gridColumns?.every(validGridTrack)).toBe(true)
})

test('FIG grid tracks ignore invalid futureoxFlexWeight and reject invalid bounds and ordering', () => {
  for (const weight of [0, 0.009, 1e5 + 0.001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '1', null, true]) {
    const equal = decodeGrid([track(fixed(120), fixed(120), weight)])
    expect(equal).toMatchObject({ columns: 1, gridColumns: [{ mode: 'fixed', value: 120 }] })
    expect(equal.gridColumns?.every(validGridTrack)).toBe(true)
    const unequal = decodeGrid([track(fixed(100), fixed(300), weight)])
    expect(unequal).toMatchObject({ columns: 1, gridColumns: [{ mode: 'hug', min: 100, max: 300 }] })
    expect(unequal.gridColumns?.every(validGridTrack)).toBe(true)
  }
  expect(cachedFigGridTracks(figRecord([track(fixed(300), fixed(100), 0)], [hugRow()]))).toBe('unsupported')
  expect(cachedFigGridTracks(figRecord([track(fixed(300), fixed(100), 1)], [hugRow()]))).toBe('unsupported')
  expect(cachedFigGridTracks(figRecord([track(flex(0), flex(1))], [hugRow()]))).toBe('invalid')
  expect(cachedFigGridTracks(figRecord([track({ type: 'PERCENT', value: 1 }, fixed(100))], [hugRow()]))).toBe('invalid')
  expect(cachedFigGridTracks(figRecord([track(fixed(Number.NaN), fixed(100))], [hugRow()]))).toBe('invalid')
  expect(cachedFigGridTracks({ gridColumns: { entries: [] } })).toBe('invalid')
})
