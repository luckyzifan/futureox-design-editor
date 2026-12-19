import { expect, test } from 'vitest'
import { ResidentVertices } from './resident-vertices'

test.each([false, true])('vertex banks use only spare capacity, opt-in=%s', enabled => {
  const banks = new ResidentVertices()
  const gpu = new Uint32Array(4096)
  const a = new Float32Array(1024).fill(1)
  const b = new Float32Array(2048).fill(2)
  const upload = (v: Float32Array, admitted = enabled) => {
    const bytes = banks.upload(v, gpu.byteLength, admitted, false, (offset, words) => gpu.set(words, offset / 4))
    expect(gpu.slice(banks.offset / 4, banks.offset / 4 + v.length))
      .toEqual(new Uint32Array(v.buffer, v.byteOffset, v.length))
    expect(banks.bytes).toBeLessThanOrEqual(gpu.byteLength)
    return bytes
  }
  expect(upload(a)).toBe(a.byteLength)
  expect(upload(b)).toBe(b.byteLength)
  expect(upload(a.slice())).toBe(enabled ? 0 : a.byteLength)
  expect(upload(a)).toBe(0)
  new Uint32Array(a.buffer)[5] = 0x80000000
  expect(upload(a)).toBeGreaterThan(0)
  upload(new Float32Array(3000).fill(3))
  expect(banks.offset).toBe(0)
  upload(b)
  upload(a, false)
  expect(banks.offset).toBe(0)
  banks.reset()
  expect(upload(a)).toBe(a.byteLength)
})

test('a failed write invalidates both vertex slots', () => {
  const banks = new ResidentVertices()
  const a = new Float32Array(1024)
  banks.upload(a, 8192, true, false, () => {})
  a[0] = -0
  expect(() => banks.upload(a, 8192, true, false, () => { throw Error('write') })).toThrow('write')
  expect(banks.bytes).toBe(0)
  expect(banks.upload(a, 8192, true, false, () => {})).toBe(a.byteLength)
})
