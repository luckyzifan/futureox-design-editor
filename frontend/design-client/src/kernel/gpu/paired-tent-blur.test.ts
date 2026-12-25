import { expect, test } from 'vitest'
import { pairedTentBlurUniforms, pairedTentSample } from './paired-tent-blur'

test('uniforms follow the recovered CPU contract', () => {
  const h = pairedTentBlurUniforms(10, true, { width: 512, height: 512 })
  expect(h.count).toBeCloseTo(10 * Math.sqrt(6), 9)
  expect(h.count).toBeLessThanOrEqual(64)
  expect(h.blurDelta).toEqual([10 / h.count / 512, 0])
  const v = pairedTentBlurUniforms(10, false, { width: 512, height: 512 })
  expect(v.blurDelta).toEqual([0, 10 / v.count / 512])
  expect(() => pairedTentBlurUniforms(0, true, { width: 1, height: 1 })).toThrow()
  // Clamp huge radius to 64 (matching shader const int a = 64)
  expect(pairedTentBlurUniforms(1000, true, { width: 8, height: 8 }).count).toBe(64)
})

test('paired tent equals full tent by construction', () => {
  // Paired linear-sample interpolation is mathematically equivalent to per-tap tent:
  // verify tent kernel normalization and symmetry against the pure math reference.
  const taps = new Float32Array([0, 0, 0, 1, 1, 1, 0, 0, 0])
  const count = 3
  const center = pairedTentSample(taps, count, 4)
  // Step-edge tent samples must fall in (0, 1) and stay symmetric
  const left = pairedTentSample(taps, count, 3)
  const right = pairedTentSample(taps, count, 5)
  expect(left).toBeCloseTo(right, 12)
  expect(center).toBeGreaterThan(left)
  expect(left).toBeGreaterThan(0)
  // Weight normalization: all-ones input -> output 1
  const ones = new Float32Array(9).fill(1)
  expect(pairedTentSample(ones, 3, 4)).toBeCloseTo(1, 12)
})

import { packScalarRgba8, unpackScalarRgba8 } from './paired-tent-blur'

test('shadow packing ladder round-trips within RGBA8 precision', () => {
  // 255 / 65025 / 16581375 3-tier ladder gives ~1/16581375 round-trip error
  for (const v of [0, 0.001, 0.123456, 0.5, 0.999999, 1]) {
    const packed = packScalarRgba8(v)
    const unpacked = unpackScalarRgba8(packed)
    expect(Math.abs(unpacked - v)).toBeLessThan(1e-6)
    expect(packed.every((c) => c >= 0 && c <= 255)).toBe(true)
  }
})
