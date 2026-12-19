/** IEEE CRC-32 and Adler-32 shared by PNG, ZIP, FIG and Sketch byte streams. */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

/** Continue a finalized CRC-32 over one more chunk. */
export function crc32Update(crc: number, chunk: Uint8Array): number {
  let c = crc ^ 0xffffffff
  for (let i = 0; i < chunk.length; i++) c = CRC32_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export function crc32(bytes: Uint8Array): number {
  return crc32Update(0, bytes)
}

export function adler32(bytes: Uint8Array): number {
  let a = 1
  let b = 0
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}
