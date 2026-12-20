import { expect, test } from 'vitest'
import { displayTiming } from './display-timing'

test('host timing keeps invalid and ordinary rates on the default budget', () => {
  const defaults = { releaseMs: 12, poseWaitMs: 17, encodeSliceMs: 4 }
  for (const hz of [undefined, NaN, Infinity, 0, -5, 1001]) {
    expect(displayTiming(hz)).toEqual({ ...defaults, hz: undefined })
  }
  for (const hz of [24, 59.94, 60]) expect(displayTiming(hz)).toEqual({ ...defaults, hz })
})
test('high refresh scheduling keeps bounded release and encode slices', () => {
  expect(displayTiming(120)).toEqual({ hz: 120, releaseMs: 7, poseWaitMs: 10, encodeSliceMs: 3.5 })
  expect(displayTiming(1000)).toEqual({ hz: 1000, releaseMs: 4, poseWaitMs: 5, encodeSliceMs: 1.5 })
})
