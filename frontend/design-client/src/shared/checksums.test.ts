import { expect, test } from 'vitest'
import { adler32, crc32, crc32Update } from './checksums'

test('shared checksums match the standard CRC-32/Adler-32 vectors and incremental CRC chaining', () => {
  const bytes = new TextEncoder().encode('123456789')
  expect(crc32(bytes)).toBe(0xcbf43926)
  expect(adler32(bytes)).toBe(0x091e01de)
  expect(crc32Update(crc32(bytes.subarray(0, 4)), bytes.subarray(4))).toBe(0xcbf43926)
})

test('slicing-by-8 CRC and block Adler match scalar references across all lengths and chunk splits', () => {
  const scalarCrc = (bytes: Uint8Array) => {
    let c = 0xffffffff
    for (const byte of bytes) {
      c ^= byte
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    return (c ^ 0xffffffff) >>> 0
  }
  const scalarAdler = (bytes: Uint8Array) => {
    let a = 1
    let b = 0
    for (const byte of bytes) {
      a = (a + byte) % 65521
      b = (b + a) % 65521
    }
    return ((b << 16) | a) >>> 0
  }
  const arena = new Uint8Array(12_000)
  let seed = 0x9e3779b9
  for (let i = 0; i < arena.length; i++) {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    arena[i] = seed & 0xff
  }
  for (let len = 0; len <= 130; len++) {
    const slice = arena.subarray(0, len)
    expect(crc32(slice)).toBe(scalarCrc(slice))
    expect(adler32(slice)).toBe(scalarAdler(slice))
  }
  // Cross zlib NMAX=5552 boundary and verify every chunk split chains exactly.
  for (const len of [5551, 5552, 5553, 11_111, 12_000]) {
    const slice = arena.subarray(0, len)
    const expected = scalarCrc(slice)
    const expectedAdler = scalarAdler(slice)
    expect(crc32(slice)).toBe(expected)
    expect(adler32(slice)).toBe(expectedAdler)
    let crc = 0
    for (let at = 0; at < len; at += 97) crc = crc32Update(crc, slice.subarray(at, Math.min(at + 97, len)))
    expect(crc).toBe(expected)
    expect(scalarAdler(slice)).toBe(expectedAdler)
  }
})
