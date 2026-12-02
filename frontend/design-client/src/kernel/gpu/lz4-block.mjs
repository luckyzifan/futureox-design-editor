// Lossless LZ4 block decoder for FGSZ scene packets.
// Matches lz4_flex::compress_prepend_size: little-endian uncompressed size,
// then one independent LZ4 block. Overlapping matches are copied in bounded
// bulk chunks so long matches do not run a byte loop.
export const FGSZ = 0x5a534746
const SCENE_PACKET_LIMIT = 128 * 1024 * 1024

export function inflateScenePacket(input) {
  if (input.byteLength < 8 || input[0] !== 0x46 || input[1] !== 0x47 || input[2] !== 0x53 || input[3] !== 0x5a) return input
  const version = input[4] | (input[5] << 8) | (input[6] << 16) | (input[7] << 24)
  if (version !== 1) throw Error('Unsupported GPU scene packet')
  return decompressLz4Prepended(input.subarray(8))
}

function decompressLz4Prepended(src) {
  if (src.byteLength < 4) throw Error('Truncated GPU scene packet')
  const size = new DataView(src.buffer, src.byteOffset, 4).getUint32(0, true)
  if (size < 24 || size > SCENE_PACKET_LIMIT) throw Error('Invalid GPU scene packet length')
  const out = new Uint8Array(size)
  decompressLz4Block(src.subarray(4), out)
  return out
}

function decompressLz4Block(src, dst) {
  const words = new DataView(dst.buffer, dst.byteOffset, dst.byteLength)
  const limit = src.length, output = dst.length
  let read = 0, written = 0
  while (written < output) {
    if (read >= limit) throw Error('Truncated GPU scene packet')
    const token = src[read++]
    let literals = token >>> 4
    if (literals === 15) {
      let extra = 255
      while (extra === 255) {
        if (read >= limit) throw Error('Truncated GPU scene packet')
        extra = src[read++]
        literals += extra
        if (literals > output - written) throw Error('Invalid GPU scene packet length')
      }
    }
    if (literals > output - written || literals > limit - read) throw Error('Invalid GPU scene packet length')
    if (literals < 16) {
      for (let index = 0; index < literals; index++) dst[written + index] = src[read + index]
    } else {
      dst.set(src.subarray(read, read + literals), written)
    }
    read += literals
    written += literals
    if (written === output) {
      if (read !== limit) throw Error('Invalid GPU scene packet length')
      return
    }
    if (limit - read < 2) throw Error('Truncated GPU scene packet')
    const offset = src[read] | (src[read + 1] << 8)
    read += 2
    if (offset === 0 || offset > written) throw Error('Invalid GPU scene packet length')
    let match = (token & 15) + 4
    if ((token & 15) === 15) {
      let extra = 255
      while (extra === 255) {
        if (read >= limit) throw Error('Truncated GPU scene packet')
        extra = src[read++]
        match += extra
        if (match > output - written) throw Error('Invalid GPU scene packet length')
      }
    }
    if (match > output - written) throw Error('Invalid GPU scene packet length')
    const from = written - offset
    if (match < 32) {
      let index = 0
      // Four source bytes already exist even in an overlapping match. Later
      // reads may then consume the word just written, as required by LZ4.
      if (offset >= 4) {
        for (; index + 4 <= match; index += 4)
          words.setUint32(written + index, words.getUint32(from + index, true), true)
      }
      for (; index < match; index++) dst[written + index] = dst[from + index]
    } else if (offset === 1) {
      dst.fill(dst[from], written, written + match)
    } else {
      let copied = Math.min(offset, match)
      dst.copyWithin(written, from, from + copied)
      while (copied < match) {
        const count = Math.min(copied, match - copied)
        dst.copyWithin(written + copied, written, written + count)
        copied += count
      }
    }
    written += match
  }
  if (read !== limit) throw Error('Invalid GPU scene packet length')
}
