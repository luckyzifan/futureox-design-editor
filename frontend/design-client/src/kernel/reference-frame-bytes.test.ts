import { expect, test } from 'vitest'
import { referenceFrameBytes } from './reference-frame-bytes'

test('an exact SDR frame borrows just its original byte range without conversion', () => {
  const source = Uint8Array.from({ length: 258 }, (_, i) => (i - 1) & 255)
  const bytes = source.subarray(1, 257)
  const view = referenceFrameBytes(bytes, 8, 8)!
  expect(view).toBeInstanceOf(Uint8ClampedArray)
  expect(view.buffer).toBe(source.buffer)
  expect(view.byteOffset).toBe(1)
  expect(view).toEqual(new Uint8ClampedArray(bytes))
})

test('partial frames and shared storage do not qualify for a full overwrite', () => {
  expect(referenceFrameBytes(new Uint8Array(15), 2, 2)).toBeUndefined()
  expect(referenceFrameBytes(new Uint8Array(17), 2, 2)).toBeUndefined()
  expect(referenceFrameBytes(new Uint8Array(0), 0, 2)).toBeUndefined()
  expect(referenceFrameBytes(new Uint8Array(16), 0.5, 8)).toBeUndefined()
  expect(referenceFrameBytes(new Uint8Array(new SharedArrayBuffer(16)), 2, 2)).toBeUndefined()
})
