import { expect, test } from 'vitest'
import { decodeFrameValue } from './frame-wire'
import { frameValue } from './frame-wire.test-helper'

test('frame metadata preserves binary64 values and nested mixed types at nonzero offsets', () => {
  const input = [-0, 0, Number.MIN_VALUE, Number.MAX_VALUE, [3.25, false, null], { label: '画板' }]
  const bytes = frameValue(input), padded = new Uint8Array(bytes.length + 3)
  padded.set(bytes, 3)
  expect(decodeFrameValue(padded.subarray(3))).toEqual(input)
  expect(Object.is(decodeFrameValue(bytes)[0], -0)).toBe(true)
  for (const last of [2, 7, bytes.length - 1]) expect(() => decodeFrameValue(bytes.subarray(0, last))).toThrow()
  for (const n of [NaN, Infinity, -Infinity]) expect(() => decodeFrameValue(frameValue([n]))).toThrow()
})

test('repeated frame keys obey the same duplicate and string-table checks', () => {
  const ref = [5, 0, 0, 0, 0]
  const key = frameValue('key')
  const records = new Uint8Array([7, 8, ...key, 2, 0, 8, ...ref, 3, 0, 0])
  expect(decodeFrameValue(records)).toEqual([{ key: false }, { key: true }])
  expect(() => decodeFrameValue(new Uint8Array([8, ...key, 2, ...ref, 3, 0]))).toThrow()
  expect(() => decodeFrameValue(new Uint8Array([8, ...ref, 2, 0]))).toThrow()
  expect(() => decodeFrameValue(new Uint8Array([8, 5, 0]))).toThrow()
})
