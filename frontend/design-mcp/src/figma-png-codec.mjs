import { deflateSync, inflateSync } from 'node:zlib'

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
export const MAX_DIMENSION = 4096

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const tag = Buffer.from(type, 'ascii')
  const check = Buffer.alloc(4)
  check.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0)
  return Buffer.concat([length, tag, data, check])
}

export function encodeRgbaPng(width, height, rgba) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new RangeError('PNG dimensions must be integers from 1 to 4096')
  }
  if (!Buffer.isBuffer(rgba) || rgba.length !== width * height * 4) {
    throw new RangeError('RGBA byte length does not match width * height * 4')
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = width * 4 + 1
  const raw = Buffer.alloc(stride * height)
  for (let row = 0; row < height; row += 1) {
    raw[row * stride] = 0
    rgba.copy(raw, row * stride + 1, row * width * 4, (row + 1) * width * 4)
  }
  return Buffer.concat([PNG_MAGIC, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}

function paethPredictor(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

export function decodeRgbaPng(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error('Input is not a valid PNG buffer')
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat = []
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.subarray(offset + 4, offset + 8).toString('ascii')
    if (offset + 12 + length > bytes.length) throw new Error('Truncated PNG chunk')
    const data = bytes.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + length
  }
  if (!width || !height || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new Error('PNG dimensions are missing or exceed local 4096 px limit')
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2) || interlace !== 0) {
    throw new Error('Local PNG processor supports non-interlaced 8-bit RGB/RGBA PNG')
  }
  const channels = colorType === 6 ? 4 : 3
  const rowBytes = width * channels
  const stride = rowBytes + 1
  const inflated = inflateSync(Buffer.concat(idat), { maxOutputLength: stride * height + 64 })
  if (inflated.length !== stride * height) throw new Error('Decompressed PNG scanline length mismatch')
  const unpacked = Buffer.alloc(rowBytes * height)
  for (let row = 0; row < height; row += 1) {
    const filter = inflated[row * stride]
    const srcOffset = row * stride + 1
    const dstOffset = row * rowBytes
    for (let i = 0; i < rowBytes; i += 1) {
      const raw = inflated[srcOffset + i]
      const left = i >= channels ? unpacked[dstOffset + i - channels] : 0
      const up = row > 0 ? unpacked[dstOffset - rowBytes + i] : 0
      const upLeft = row > 0 && i >= channels ? unpacked[dstOffset - rowBytes + i - channels] : 0
      let recon = raw
      if (filter === 1) recon = (raw + left) & 0xff
      else if (filter === 2) recon = (raw + up) & 0xff
      else if (filter === 3) recon = (raw + ((left + up) >> 1)) & 0xff
      else if (filter === 4) recon = (raw + paethPredictor(left, up, upLeft)) & 0xff
      else if (filter !== 0) throw new Error(`Unsupported PNG scanline filter ${filter}`)
      unpacked[dstOffset + i] = recon
    }
  }
  if (channels === 4) return { width, height, rgba: unpacked }
  const rgba = Buffer.alloc(width * height * 4)
  for (let px = 0; px < width * height; px += 1) {
    rgba[px * 4] = unpacked[px * 3]
    rgba[px * 4 + 1] = unpacked[px * 3 + 1]
    rgba[px * 4 + 2] = unpacked[px * 3 + 2]
    rgba[px * 4 + 3] = 255
  }
  return { width, height, rgba }
}

export function resizeRgba(source, targetWidth, targetHeight) {
  const out = Buffer.alloc(targetWidth * targetHeight * 4)
  for (let y = 0; y < targetHeight; y += 1) {
    const srcY = Math.min(source.height - 1, Math.floor((y + 0.5) * source.height / targetHeight))
    for (let x = 0; x < targetWidth; x += 1) {
      const srcX = Math.min(source.width - 1, Math.floor((x + 0.5) * source.width / targetWidth))
      const srcIdx = (srcY * source.width + srcX) * 4
      const dstIdx = (y * targetWidth + x) * 4
      out[dstIdx] = source.rgba[srcIdx]
      out[dstIdx + 1] = source.rgba[srcIdx + 1]
      out[dstIdx + 2] = source.rgba[srcIdx + 2]
      out[dstIdx + 3] = source.rgba[srcIdx + 3]
    }
  }
  return out
}

export function cropRgba(source, x, y, width, height) {
  if (x < 0 || y < 0 || width < 1 || height < 1 || x + width > source.width || y + height > source.height) {
    throw new RangeError(`Crop box (${x},${y},${width},${height}) exceeds image (${source.width}x${source.height})`)
  }
  const out = Buffer.alloc(width * height * 4)
  for (let row = 0; row < height; row += 1) {
    const start = ((y + row) * source.width + x) * 4
    source.rgba.copy(out, row * width * 4, start, start + width * 4)
  }
  return out
}
