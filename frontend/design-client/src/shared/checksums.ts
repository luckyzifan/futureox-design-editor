/** IEEE CRC-32 and Adler-32 shared by PNG, ZIP, FIG and Sketch byte streams. */
// Slicing-by-8 CRC-32 tables: the same reflected polynomial and bit-exact
// result as the byte-at-a-time loop, consuming eight input bytes per
// recurrence (Intel "Slicing-by-8" / zlib crc32.c table construction).
const CRC32_TABLES = (() => {
  const tables: Uint32Array[] = []
  const first = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    first[n] = c >>> 0
  }
  tables.push(first)
  for (let k = 1; k < 8; k++) {
    const previous = tables[k - 1]
    const next = new Uint32Array(256)
    for (let n = 0; n < 256; n++) next[n] = (previous[n] >>> 8) ^ first[previous[n] & 0xff]
    tables.push(next)
  }
  return tables
})()

/** Continue a finalized CRC-32 over one more chunk. */
export function crc32Update(crc: number, chunk: Uint8Array): number {
  const t0 = CRC32_TABLES[0]
  const t1 = CRC32_TABLES[1]
  const t2 = CRC32_TABLES[2]
  const t3 = CRC32_TABLES[3]
  const t4 = CRC32_TABLES[4]
  const t5 = CRC32_TABLES[5]
  const t6 = CRC32_TABLES[6]
  const t7 = CRC32_TABLES[7]
  let c = (crc ^ 0xffffffff) >>> 0
  const length = chunk.length
  let at = 0
  while (at + 8 <= length) {
    const one = (c ^ (chunk[at] | (chunk[at + 1] << 8) | (chunk[at + 2] << 16) | (chunk[at + 3] << 24))) >>> 0
    const two = (chunk[at + 4] | (chunk[at + 5] << 8) | (chunk[at + 6] << 16) | (chunk[at + 7] << 24)) >>> 0
    c = (t7[one & 255] ^ t6[(one >>> 8) & 255] ^ t5[(one >>> 16) & 255] ^ t4[one >>> 24] ^
      t3[two & 255] ^ t2[(two >>> 8) & 255] ^ t1[(two >>> 16) & 255] ^ t0[two >>> 24]) >>> 0
    at += 8
  }
  while (at < length) {
    c = (t0[(c ^ chunk[at]) & 255] ^ (c >>> 8)) >>> 0
    at++
  }
  return (c ^ 0xffffffff) >>> 0
}

export function crc32(bytes: Uint8Array): number {
  return crc32Update(0, bytes)
}

// zlib's NMAX=5552 deferred-modulus blocks: every running sum stays below
// 2^53 for any 5552-byte block, so the modulo runs once per block instead of
// twice per byte (zlib adler32.c algorithm).
const ADLER32_NMAX = 5552
const ADLER32_BASE = 65521

export function adler32Update(adler: number, bytes: Uint8Array): number {
  let a = adler & 0xffff
  let b = adler >>> 16
  let at = 0
  const length = bytes.length
  while (at < length) {
    const end = Math.min(at + ADLER32_NMAX, length)
    for (; at < end; at++) {
      a += bytes[at]
      b += a
    }
    a %= ADLER32_BASE
    b %= ADLER32_BASE
  }
  return ((b << 16) | a) >>> 0
}

export function adler32(bytes: Uint8Array): number {
  return adler32Update(1, bytes)
}
