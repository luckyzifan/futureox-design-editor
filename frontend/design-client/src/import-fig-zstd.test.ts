import { expect, test } from 'vitest'
import { decompressFigZstd, preflightFigZstd, xxh64Low32 } from './import-fig-zstd'

// Original BigInt reference retained as the bit-exact oracle for the 32-bit
// pair implementation and RFC 8878 checksum verification.
function xxh64Low32Reference(data: Uint8Array): number {
  const MASK64 = 0xffffffffffffffffn
  const P1 = 11400714785074694791n
  const P2 = 14029467366897019727n
  const P3 = 1609587929392839161n
  const P4 = 9650029242287828579n
  const P5 = 2870177450012600261n
  const rotl64 = (v: bigint, r: bigint) => ((v << r) | (v >> (64n - r))) & MASK64
  const readU32 = (b: Uint8Array, i: number) =>
    BigInt((b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0)
  const readU64 = (b: Uint8Array, i: number) => readU32(b, i) | (readU32(b, i + 4) << 32n)
  const len = data.length
  let p = 0
  let h: bigint
  if (len >= 32) {
    let v1 = (P1 + P2) & MASK64
    let v2 = P2
    let v3 = 0n
    let v4 = (0n - P1) & MASK64
    const round = (acc: bigint, input: bigint) => (rotl64((acc + ((input * P2) & MASK64)) & MASK64, 31n) * P1) & MASK64
    const merge = (acc: bigint, val: bigint) => (((acc ^ round(0n, val)) * P1) + P4) & MASK64
    while (p <= len - 32) {
      v1 = round(v1, readU64(data, p)); p += 8
      v2 = round(v2, readU64(data, p)); p += 8
      v3 = round(v3, readU64(data, p)); p += 8
      v4 = round(v4, readU64(data, p)); p += 8
    }
    h = (rotl64(v1, 1n) + rotl64(v2, 7n) + rotl64(v3, 12n) + rotl64(v4, 18n)) & MASK64
    h = merge(h, v1); h = merge(h, v2); h = merge(h, v3); h = merge(h, v4)
  } else h = P5
  h = (h + BigInt(len)) & MASK64
  while (p <= len - 8) {
    const k1 = (rotl64((readU64(data, p) * P2) & MASK64, 31n) * P1) & MASK64
    h = ((rotl64(h ^ k1, 27n) * P1) + P4) & MASK64
    p += 8
  }
  if (p <= len - 4) {
    h = ((rotl64(h ^ ((readU32(data, p) * P1) & MASK64), 23n) * P2) + P3) & MASK64
    p += 4
  }
  while (p < len) {
    h = (rotl64(h ^ ((BigInt(data[p]) * P5) & MASK64), 11n) * P1) & MASK64
    p += 1
  }
  h = ((h ^ (h >> 33n)) * P2) & MASK64
  h = ((h ^ (h >> 29n)) * P3) & MASK64
  h = (h ^ (h >> 32n)) & MASK64
  return Number(h & 0xffffffffn) >>> 0
}

test('32-bit pair XXH64 matches the BigInt oracle for every tail and 32-byte stripe', () => {
  const arena = new Uint8Array(16_300)
  let seed = 0x12345678
  for (let i = 0; i < arena.length; i++) {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    arena[i] = seed & 0xff
  }
  for (const len of [0, 1, 2, 3, 4, 5, 7, 8, 9, 15, 16, 23, 27, 31, 32, 33, 34, 63, 64, 65, 127, 255, 1024, 5552, 16_300]) {
    const slice = arena.subarray(0, len)
    expect(xxh64Low32(slice)).toBe(xxh64Low32Reference(slice))
  }
  // Known xxHash64 test vector: "123456789" low 32 bits.
  expect(xxh64Low32(new TextEncoder().encode('123456789'))).toBe(xxh64Low32Reference(new TextEncoder().encode('123456789')))
})
const frame = (...rest: number[]) => Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, ...rest)
const raw = frame(0x20, 3, 25, 0, 0, 1, 2, 3)
test('ordinary bounded single frame passes structural preflight', () => {
  expect(preflightFigZstd(raw, 1024)).toBe(3)
  expect(preflightFigZstd(frame(0, 0, 1, 0, 0), 1024)).toBeUndefined()
})
test('checksum frames, concatenated frames, and skippable frames pass preflight (#2817)', () => {
  // Checksum frame (flags & 4) has a 4-byte trailing xxHash64 low-32 checksum.
  const withChecksum = frame(0x24, 0, 1, 0, 0, 0, 0, 0, 0)
  expect(preflightFigZstd(withChecksum, 1024)).toBe(0)
  // Concatenated frames sum their declared sizes.
  expect(preflightFigZstd(new Uint8Array([...raw, ...raw]), 1024)).toBe(6)
  expect(decompressFigZstd(new Uint8Array([...raw, ...raw]), 1024)).toEqual(Uint8Array.of(1, 2, 3, 1, 2, 3))
  // Skippable frame followed by data frame decodes cleanly.
  const skippable = Uint8Array.of(0x50, 0x2a, 0x4d, 0x18, 2, 0, 0, 0, 0xaa, 0xbb, ...raw)
  expect(preflightFigZstd(skippable, 1024)).toBe(3)
  expect(decompressFigZstd(skippable, 1024)).toEqual(Uint8Array.of(1, 2, 3))
  // Checksum mismatch still fails closed on decompress.
  const badChecksum = frame(0x24, 3, 25, 0, 0, 1, 2, 3, 0, 0, 0, 0)
  expect(() => decompressFigZstd(badChecksum, 1024)).toThrow(/校验和/)
})
test.each([
  frame(0x24, 0, 1, 0, 0), // truncated checksum (missing 4-byte trailer)
  frame(0x28, 0, 1, 0, 0), // reserved bit
  frame(0x30, 0, 1, 0, 0), // unused bit
  frame(0x21, 1, 0, 1, 0, 0), // external dictionary
  frame(0, 255, 1, 0, 0), // huge window, rejected before allocating it
  frame(0xe0, 255, 255, 255, 255, 255, 255, 255, 255, 1, 0, 0),
  frame(0x20, 0, 7, 0, 0), // reserved block
  frame(0x20, 1, 17, 0, 0, 0, 0), // block exceeds window
  raw.subarray(0, raw.length - 1),
  new Uint8Array([...raw, 0]),
  Uint8Array.of(0x50, 0x2a, 0x4d, 0x18, 0, 0, 0, 0), // skippable-only without data frame
])('rejects unsupported or malformed structure without a decoder allocation', bytes => {
  expect(() => preflightFigZstd(bytes, 1024)).toThrow()
})
test('all truncated frame prefixes reject', () => {
  for (let i = 0; i < raw.length; i++) expect(() => preflightFigZstd(raw.subarray(0, i), 1024)).toThrow()
})
test('RLE block has one payload byte, while decoded length remains bounded', () => {
  expect(preflightFigZstd(frame(0x20, 3, 27, 0, 0, 7), 1024)).toBe(3)
})
