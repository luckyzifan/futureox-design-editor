import * as zlib from 'node:zlib'

const { deflateSync, inflateSync } = zlib
// zlib.crc32 arrived in Node 22.2. Keep Node 22.0/22.1 able to load the
// Figma CLI, and only allocate the 1 KiB IEEE table on the fallback path.
const crc32 = zlib.crc32 ?? (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < table.length; i += 1) {
    let crc = i
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    table[i] = crc
  }
  return (bytes, previous = 0) => {
    // The seed is a finalized CRC from the preceding chunk segment.
    let crc = previous ^ 0xffffffff
    for (let i = 0; i < bytes.length; i += 1) crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 0xff]
    return (crc ^ 0xffffffff) >>> 0
  }
})()

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const IHDR_TAG = Buffer.from('IHDR', 'ascii')
const IDAT_TAG = Buffer.from('IDAT', 'ascii')
const IEND_TAG = Buffer.from('IEND', 'ascii')
const EMPTY_CHUNK_DATA = Buffer.alloc(0)
export const MAX_DIMENSION = 4096

const PNG_DEPTHS = new Map([
  [0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]],
])

const PNG_CHUNK_TYPE_RE = /^[A-Za-z]{4}$/
const KNOWN_CRITICAL_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND'])

function asPngBuffer(input) {
  if (Buffer.isBuffer(input)) return input
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  return null
}

/** Check complete PNG chunk boundaries and IHDR without imposing the local pixel decoder's format limits. */
export function validPngHeader(input) {
  const bytes = asPngBuffer(input)
  if (!bytes || bytes.length < 57 || !bytes.subarray(0, 8).equals(PNG_MAGIC) ||
      bytes.readUInt32BE(8) !== 13 || !bytes.subarray(12, 16).equals(IHDR_TAG)) return false
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  const bitDepth = bytes[24]
  const colorType = bytes[25]
  if (!(width > 0 && width <= 0x7fffffff && height > 0 && height <= 0x7fffffff &&
      PNG_DEPTHS.get(colorType)?.includes(bitDepth) === true && bytes[26] === 0 && bytes[27] === 0 &&
      bytes[28] <= 1 && (crc32(bytes.subarray(12, 29)) >>> 0) === bytes.readUInt32BE(29))) {
    return false
  }
  let offset = 33
  let hasPlte = false
  let hasIdat = false
  let idatBytes = 0
  let idatEnded = false
  let ended = false
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    if (length > 0x7fffffff || offset + 12 + length > bytes.length) return false
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    if (!PNG_CHUNK_TYPE_RE.test(type) || type === 'IHDR') return false
    const expectedCrc = bytes.readUInt32BE(offset + 8 + length)
    const actualCrc = crc32(bytes.subarray(offset + 4, offset + 8 + length)) >>> 0
    if (actualCrc !== expectedCrc) return false
    const isCritical = (bytes[offset + 4] & 0x20) === 0
    if (isCritical && !KNOWN_CRITICAL_CHUNKS.has(type)) return false
    if (hasIdat && type !== 'IDAT') idatEnded = true
    if (type === 'PLTE') {
      if (hasPlte || hasIdat || colorType === 0 || colorType === 4) return false
      if (length < 3 || length > 768 || length % 3 !== 0) return false
      if (colorType === 3 && length / 3 > (1 << bitDepth)) return false
      hasPlte = true
    } else if (type === 'IDAT') {
      if (idatEnded) return false
      hasIdat = true
      idatBytes += length
    } else if (type === 'IEND') {
      if (length !== 0 || offset + 12 !== bytes.length) return false
      ended = true
      break
    }
    offset += 12 + length
  }
  return ended && hasIdat && idatBytes > 0 && (colorType !== 3 || hasPlte)
}

/** Write one PNG chunk in place and return the offset just past it. */
function writePngChunk(out, offset, tag, data) {
  out.writeUInt32BE(data.length, offset)
  tag.copy(out, offset + 4)
  data.copy(out, offset + 8)
  out.writeUInt32BE(crc32(data, crc32(tag)) >>> 0, offset + 8 + data.length)
  return offset + 12 + data.length
}

export function encodeRgbaPng(width, height, rgba) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new RangeError('PNG dimensions must be integers from 1 to 4096')
  }
  if (!(rgba instanceof Uint8Array) || rgba.length !== width * height * 4) {
    throw new RangeError('RGBA byte length does not match width * height * 4')
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const rowBytes = width * 4
  const stride = rowBytes + 1
  const raw = Buffer.allocUnsafe(stride * height)
  for (let row = 0; row < height; row += 1) {
    raw[row * stride] = 0
    raw.set(rgba.subarray(row * rowBytes, (row + 1) * rowBytes), row * stride + 1)
  }
  const compressed = deflateSync(raw)
  // Assemble signature and chunks straight into the final buffer: the deflated
  // image is the bulk of the file and must not be copied once per chunk plus
  // once more by a concatenation.
  const out = Buffer.allocUnsafe(PNG_MAGIC.length + (12 + ihdr.length) + (12 + compressed.length) + 12)
  PNG_MAGIC.copy(out, 0)
  let offset = writePngChunk(out, PNG_MAGIC.length, IHDR_TAG, ihdr)
  offset = writePngChunk(out, offset, IDAT_TAG, compressed)
  writePngChunk(out, offset, IEND_TAG, EMPTY_CHUNK_DATA)
  return out
}

function paethPredictor(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

export function decodeRgbaPng(input) {
  const bytes = asPngBuffer(input)
  if (!bytes || bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error('Input is not a valid PNG buffer')
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  let hasPlte = false
  let idatBytes = 0
  let ended = false
  let idatEnded = false
  const idat = []
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    if (offset + 12 + length > bytes.length) throw new Error('Truncated PNG chunk')
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    if (!PNG_CHUNK_TYPE_RE.test(type)) throw new Error('Invalid PNG chunk type')
    const data = bytes.subarray(offset + 8, offset + 8 + length)
    const expectedCrc = bytes.readUInt32BE(offset + 8 + length)
    const actualCrc = crc32(bytes.subarray(offset + 4, offset + 8 + length)) >>> 0
    if (actualCrc !== expectedCrc) {
      throw new Error(`Invalid PNG chunk CRC32 for ${type}`)
    }
    if ((offset === 8) !== (type === 'IHDR')) throw new Error('PNG must start with a single IHDR')
    if (idat.length && type !== 'IDAT') idatEnded = true
    if (type === 'tRNS') throw new Error('Unsupported PNG tRNS transparency')
    const isCritical = (bytes[offset + 4] & 0x20) === 0
    if (isCritical && !KNOWN_CRITICAL_CHUNKS.has(type)) {
      throw new Error(`Unsupported critical PNG chunk ${type}`)
    }
    if (type === 'IHDR') {
      if (length !== 13) throw new Error('Invalid PNG IHDR chunk length')
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      if (data[10] !== 0 || data[11] !== 0) throw new Error('Unsupported PNG compression or filter method')
      interlace = data[12]
    } else if (type === 'PLTE') {
      if (hasPlte) throw new Error('Duplicate PNG PLTE chunk')
      if (idat.length > 0) throw new Error('PNG PLTE chunk must precede IDAT')
      if (colorType === 0 || colorType === 4) throw new Error('PNG PLTE chunk is invalid for grayscale images')
      if (length < 3 || length > 768 || length % 3 !== 0) throw new Error('Invalid PNG PLTE chunk length')
      if (colorType === 3 && length / 3 > (1 << bitDepth)) throw new Error('PNG PLTE chunk exceeds bit depth')
      hasPlte = true
    } else if (type === 'IDAT') {
      if (idatEnded) throw new Error('PNG IDAT chunks must be consecutive')
      idat.push(data)
      idatBytes += length
    } else if (type === 'IEND') {
      if (length !== 0 || offset + 12 !== bytes.length) throw new Error('Invalid PNG end chunk')
      ended = true
      break
    }
    offset += 12 + length
  }
  if (!ended || !idat.length || idatBytes === 0) throw new Error('Incomplete PNG image data')
  if (!width || !height || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new Error('PNG dimensions are missing or exceed local 4096 px limit')
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2) || interlace !== 0) {
    throw new Error('Local PNG processor supports non-interlaced 8-bit RGB/RGBA PNG')
  }
  const channels = colorType === 6 ? 4 : 3
  const rowBytes = width * channels
  const stride = rowBytes + 1
  // A single IDAT chunk is the common case and needs no concatenation copy.
  const compressed = idat.length === 1 ? idat[0] : Buffer.concat(idat)
  const inflated = inflateSync(compressed, { maxOutputLength: stride * height + 64 })
  if (inflated.length !== stride * height) throw new Error('Decompressed PNG scanline length mismatch')
  const unpacked = Buffer.allocUnsafe(rowBytes * height)
  for (let row = 0; row < height; row += 1) {
    const filter = inflated[row * stride]
    const srcOffset = row * stride + 1
    const dstOffset = row * rowBytes
    if (filter === 0) {
      inflated.copy(unpacked, dstOffset, srcOffset, srcOffset + rowBytes)
      continue
    }
    if (filter === 1) {
      for (let i = 0; i < rowBytes; i += 1) {
        const left = i >= channels ? unpacked[dstOffset + i - channels] : 0
        unpacked[dstOffset + i] = (inflated[srcOffset + i] + left) & 0xff
      }
      continue
    }
    if (filter === 2) {
      if (row === 0) {
        inflated.copy(unpacked, dstOffset, srcOffset, srcOffset + rowBytes)
        continue
      }
      const priorOffset = dstOffset - rowBytes
      for (let i = 0; i < rowBytes; i += 1) {
        unpacked[dstOffset + i] = (inflated[srcOffset + i] + unpacked[priorOffset + i]) & 0xff
      }
      continue
    }
    if (filter === 3) {
      for (let i = 0; i < rowBytes; i += 1) {
        const left = i >= channels ? unpacked[dstOffset + i - channels] : 0
        const up = row > 0 ? unpacked[dstOffset - rowBytes + i] : 0
        unpacked[dstOffset + i] = (inflated[srcOffset + i] + ((left + up) >> 1)) & 0xff
      }
      continue
    }
    if (filter === 4) {
      for (let i = 0; i < rowBytes; i += 1) {
        const left = i >= channels ? unpacked[dstOffset + i - channels] : 0
        const up = row > 0 ? unpacked[dstOffset - rowBytes + i] : 0
        const upLeft = row > 0 && i >= channels ? unpacked[dstOffset - rowBytes + i - channels] : 0
        unpacked[dstOffset + i] = (inflated[srcOffset + i] + paethPredictor(left, up, upLeft)) & 0xff
      }
      continue
    }
    throw new Error(`Unsupported PNG scanline filter ${filter}`)
  }
  if (channels === 4) return { width, height, rgba: unpacked }
  const rgba = Buffer.allocUnsafe(width * height * 4)
  for (let px = 0; px < width * height; px += 1) {
    rgba[px * 4] = unpacked[px * 3]
    rgba[px * 4 + 1] = unpacked[px * 3 + 1]
    rgba[px * 4 + 2] = unpacked[px * 3 + 2]
    rgba[px * 4 + 3] = 255
  }
  return { width, height, rgba }
}

export function resizeRgba(source, targetWidth, targetHeight) {
  if (
    !Number.isSafeInteger(targetWidth) ||
    !Number.isSafeInteger(targetHeight) ||
    targetWidth < 1 ||
    targetHeight < 1 ||
    targetWidth > MAX_DIMENSION ||
    targetHeight > MAX_DIMENSION
  ) {
    throw new RangeError(`Resize target dimensions must be integers from 1 to ${MAX_DIMENSION}`)
  }
  validateRgba(source)
  const out = Buffer.allocUnsafe(targetWidth * targetHeight * 4)
  const columns = new Uint32Array(targetWidth)
  for (let x = 0; x < targetWidth; x += 1) {
    columns[x] = Math.min(source.width - 1, Math.floor((x + 0.5) * source.width / targetWidth)) * 4
  }
  const sourceRowBytes = source.width * 4
  for (let y = 0; y < targetHeight; y += 1) {
    const srcY = Math.min(source.height - 1, Math.floor((y + 0.5) * source.height / targetHeight))
    const srcRow = srcY * sourceRowBytes
    const dstRow = y * targetWidth * 4
    for (let x = 0; x < targetWidth; x += 1) {
      const srcIdx = srcRow + columns[x]
      const dstIdx = dstRow + x * 4
      out[dstIdx] = source.rgba[srcIdx]
      out[dstIdx + 1] = source.rgba[srcIdx + 1]
      out[dstIdx + 2] = source.rgba[srcIdx + 2]
      out[dstIdx + 3] = source.rgba[srcIdx + 3]
    }
  }
  return out
}

function validateRgba(source) {
  if (
    !source ||
    !Number.isSafeInteger(source.width) ||
    !Number.isSafeInteger(source.height) ||
    source.width < 1 ||
    source.height < 1 ||
    source.width > MAX_DIMENSION ||
    source.height > MAX_DIMENSION ||
    !(source.rgba instanceof Uint8Array) ||
    source.rgba.length !== source.width * source.height * 4
  ) {
    throw new RangeError('Invalid source RGBA image buffer')
  }
}

export function cropRgba(source, x, y, width, height) {
  validateRgba(source)
  if (![x, y, width, height].every(Number.isSafeInteger)) throw new RangeError('Crop coordinates and dimensions must be safe integers')
  if (x < 0 || y < 0 || width < 1 || height < 1 || x + width > source.width || y + height > source.height) {
    throw new RangeError(`Crop box (${x},${y},${width},${height}) exceeds image (${source.width}x${source.height})`)
  }
  const out = Buffer.alloc(width * height * 4)
  for (let row = 0; row < height; row += 1) {
    const start = ((y + row) * source.width + x) * 4
    out.set(source.rgba.subarray(start, start + width * 4), row * width * 4)
  }
  return out
}
