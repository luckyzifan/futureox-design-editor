/** Deterministic PNG to straight RGBA8 decoding shared by CPU reference gates. */
import { crc32, inflateSync } from 'node:zlib'

export type PngSize = { width: number; height: number }

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function paeth(left: number, up: number, upLeft: number) {
  const p = left + up - upLeft
  const pa = Math.abs(p - left)
  const pb = Math.abs(p - up)
  const pc = Math.abs(p - upLeft)
  if (pa <= pb && pa <= pc) return left
  return pb <= pc ? up : upLeft
}

export function decodePngRgba8(png: Buffer, expectedSize: PngSize): Buffer {
  const { width: pinnedW, height: pinnedH } = expectedSize ?? {}
  if (
    !Number.isSafeInteger(pinnedW) ||
    !Number.isSafeInteger(pinnedH) ||
    pinnedW <= 0 ||
    pinnedH <= 0 ||
    pinnedW > 16384 ||
    pinnedH > 16384 ||
    pinnedW * pinnedH > 64_000_000
  ) {
    throw new Error('Invalid pinned dimensions')
  }
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG header')
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let seenIhdr = false
  let seenIend = false
  const idat: Buffer[] = []
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset)
    const chunkEnd = offset + 12 + length
    if (chunkEnd > png.length) throw new Error('Truncated PNG chunk')
    const type = png.toString('ascii', offset + 4, offset + 8)
    const data = png.subarray(offset + 8, offset + 8 + length)
    const expectedCrc = png.readUInt32BE(offset + 8 + length)
    const actualCrc = crc32(png.subarray(offset + 4, offset + 8 + length)) >>> 0
    if (actualCrc !== expectedCrc) throw new Error(`PNG chunk CRC mismatch in ${type}`)
    if (!seenIhdr && type !== 'IHDR') throw new Error('Invalid PNG header')
    if (type === 'IHDR') {
      if (seenIhdr || length !== 13) throw new Error('Invalid PNG IHDR')
      seenIhdr = true
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      if (data[10] !== 0 || data[11] !== 0 || data[12] !== 0) {
        throw new Error('Unsupported PNG compression, filter, or interlace mode')
      }
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      seenIend = true
      offset = chunkEnd
      break
    }
    offset = chunkEnd
  }
  if (!seenIhdr || !seenIend || !idat.length) throw new Error('Incomplete PNG stream')
  if (width !== pinnedW || height !== pinnedH) {
    throw new Error(`PNG dimensions ${width}x${height} differ from pinned ${pinnedW}x${pinnedH}`)
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0
  if (!channels || bitDepth !== 8) {
    throw new Error(`Unsupported PNG colorType=${colorType} bitDepth=${bitDepth}`)
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  if (raw.length !== height * (stride + 1)) {
    throw new Error('Decompressed PNG scanline length mismatch')
  }
  const rgba = Buffer.alloc(width * height * 4)
  let previous = Buffer.alloc(stride)
  let src = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[src++]
    const row = Buffer.from(raw.subarray(src, src + stride))
    src += stride
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? row[i - channels] : 0
      const up = previous[i]
      const upLeft = i >= channels ? previous[i - channels] : 0
      if (filter === 1) row[i] = (row[i] + left) & 255
      else if (filter === 2) row[i] = (row[i] + up) & 255
      else if (filter === 3) row[i] = (row[i] + ((left + up) >> 1)) & 255
      else if (filter === 4) row[i] = (row[i] + paeth(left, up, upLeft)) & 255
      else if (filter !== 0) throw new Error(`Invalid PNG row filter ${filter}`)
    }
    for (let x = 0; x < width; x++) {
      const p = x * channels
      const out = (y * width + x) * 4
      if (channels === 1) {
        rgba[out] = row[p]
        rgba[out + 1] = row[p]
        rgba[out + 2] = row[p]
        rgba[out + 3] = 255
      } else {
        rgba[out] = row[p]
        rgba[out + 1] = row[p + 1]
        rgba[out + 2] = row[p + 2]
        rgba[out + 3] = channels === 4 ? row[p + 3] : 255
      }
    }
    previous = row
  }
  return rgba
}
