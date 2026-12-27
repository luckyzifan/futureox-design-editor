/** Pure-TS PNG RGBA codec & exact pixel helpers (no Node/Electron imports). */
import { Unzlib, zlibSync } from 'fflate'
import { crc32 } from './shared/checksums'
import { base64ToBytes, bytesToBase64 } from './shared/encoding'

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const MAX_PNG_PIXELS = 16_777_216
const UNZLIB_SLICE_BYTES = 65_536

function readU32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
}

function writeU32BE(target: Uint8Array, offset: number, value: number) {
  target[offset] = (value >>> 24) & 0xff
  target[offset + 1] = (value >>> 16) & 0xff
  target[offset + 2] = (value >>> 8) & 0xff
  target[offset + 3] = value & 0xff
}

export function dataUriByteLength(uri: string): number {
  const comma = uri.indexOf(',')
  if (comma < 0) return uri.length
  const b64 = uri.slice(comma + 1)
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding)
}

export type DecodedRgba = { width: number; height: number; rgba: Uint8Array }

/** True when every pixel is fully opaque (alpha 255). */
export function isOpaqueRgba(rgba: Uint8Array): boolean {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return false
  return true
}

/** Exact lossless 8-bit PNG decoder supporting RGBA, RGB, Gray, Gray+Alpha, and Palette+tRNS. */
export function decodePngBytes(bytes: Uint8Array): DecodedRgba | null {
  if (bytes.length < 33) return null
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) return null

  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let compression = -1
  let filterMethod = -1
  let interlace = -1
  let seenIhdr = false
  let seenIend = false
  let palette: Uint8Array | null = null
  let trns: Uint8Array | null = null
  const idatChunks: Uint8Array[] = []

  let pos = 8
  while (pos + 12 <= bytes.length) {
    const len = readU32BE(bytes, pos)
    const dataStart = pos + 8
    const dataEnd = dataStart + len
    if (len > 0x7fffffff || dataEnd + 4 > bytes.length) return null
    const expectedCrc = readU32BE(bytes, dataEnd)
    if (crc32(bytes.subarray(pos + 4, dataEnd)) !== expectedCrc) return null
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7])
    const chunk = bytes.subarray(dataStart, dataEnd)
    if (type === 'IHDR') {
      if (pos !== 8 || seenIhdr || len !== 13) return null
      seenIhdr = true
      width = readU32BE(chunk, 0)
      height = readU32BE(chunk, 4)
      bitDepth = chunk[8]
      colorType = chunk[9]
      compression = chunk[10]
      filterMethod = chunk[11]
      interlace = chunk[12]
    } else if (type === 'PLTE') {
      if (!seenIhdr || len === 0 || len % 3 !== 0 || len > 768) return null
      palette = chunk
    } else if (type === 'tRNS') {
      if (!seenIhdr) return null
      trns = chunk
    } else if (type === 'IDAT') {
      if (!seenIhdr) return null
      idatChunks.push(chunk)
    } else if (type === 'IEND') {
      if (!seenIhdr || len !== 0) return null
      seenIend = true
      break
    }
    pos = dataEnd + 4
  }

  if (
    !seenIhdr || !seenIend ||
    !width || !height || width > 0x7fffffff || height > 0x7fffffff || width * height > MAX_PNG_PIXELS ||
    bitDepth !== 8 || compression !== 0 || filterMethod !== 0 || interlace !== 0 || !idatChunks.length
  ) {
    return null
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : (colorType === 0 || colorType === 3) ? 1 : 0
  if (!bpp) return null
  if (colorType === 3 && !palette) return null

  const stride = width * bpp
  const expectedRawBytes = height * (stride + 1)
  const raw = new Uint8Array(expectedRawBytes)
  let rawOffset = 0
  let overflow = false
  let completed = false
  try {
    const inflater = new Unzlib((chunk, final) => {
      if (overflow) return
      if (rawOffset + chunk.length > expectedRawBytes) {
        overflow = true
        throw new Error('PNG decompressed payload exceeds expected size')
      }
      raw.set(chunk, rawOffset)
      rawOffset += chunk.length
      if (final) completed = true
    })
    for (let i = 0; i < idatChunks.length; i++) {
      const idat = idatChunks[i]
      const isLastIdat = i === idatChunks.length - 1
      if (idat.length === 0) {
        inflater.push(idat, isLastIdat)
        continue
      }
      for (let off = 0; off < idat.length; off += UNZLIB_SLICE_BYTES) {
        const end = Math.min(idat.length, off + UNZLIB_SLICE_BYTES)
        inflater.push(idat.subarray(off, end), isLastIdat && end === idat.length)
      }
    }
  } catch (error) {
    void error
    return null
  }

  if (overflow || !completed || rawOffset !== expectedRawBytes) return null

  const rgba = new Uint8Array(width * height * 4)
  if (colorType === 6) {
    // RGBA rows can be reconstructed directly into the output buffer: the
    // previous decoded row is already the preceding 4*width bytes of `rgba`,
    // so no per-row staging buffer or copies are needed.
    const zeros = new Uint8Array(stride)
    for (let y = 0; y < height; y++) {
      const rowStart = y * (stride + 1)
      const filter = raw[rowStart]
      const src = rowStart + 1
      const rowOut = y * stride
      const previous = y === 0 ? zeros : rgba.subarray(rowOut - stride, rowOut)
      if (filter === 0) {
        rgba.set(raw.subarray(src, src + stride), rowOut)
      } else if (filter === 1) {
        for (let x = 0; x < bpp; x++) rgba[rowOut + x] = raw[src + x]
        for (let x = bpp; x < stride; x++) {
          rgba[rowOut + x] = (raw[src + x] + rgba[rowOut + x - bpp]) & 0xff
        }
      } else if (filter === 2) {
        for (let x = 0; x < stride; x++) {
          rgba[rowOut + x] = (raw[src + x] + previous[x]) & 0xff
        }
      } else if (filter === 3) {
        for (let x = 0; x < bpp; x++) {
          rgba[rowOut + x] = (raw[src + x] + (previous[x] >>> 1)) & 0xff
        }
        for (let x = bpp; x < stride; x++) {
          const a = rgba[rowOut + x - bpp]
          const b = previous[x]
          rgba[rowOut + x] = (raw[src + x] + ((a + b) >>> 1)) & 0xff
        }
      } else if (filter === 4) {
        for (let x = 0; x < bpp; x++) {
          rgba[rowOut + x] = (raw[src + x] + previous[x]) & 0xff
        }
        for (let x = bpp; x < stride; x++) {
          const a = rgba[rowOut + x - bpp]
          const b = previous[x]
          const c = previous[x - bpp]
          const p = a + b - c
          const pa = Math.abs(p - a)
          const pb = Math.abs(p - b)
          const pc = Math.abs(p - c)
          let pred: number
          if (pa <= pb) pred = pa <= pc ? a : c
          else pred = pb <= pc ? b : c
          rgba[rowOut + x] = (raw[src + x] + pred) & 0xff
        }
      } else {
        return null
      }
    }
    return { width, height, rgba }
  }

  let prev = new Uint8Array(stride)
  let curr = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1)
    const filter = raw[rowStart]
    const src = rowStart + 1
    if (filter === 0) {
      curr.set(raw.subarray(src, src + stride))
    } else if (filter === 1) {
      for (let x = 0; x < bpp; x++) curr[x] = raw[src + x]
      for (let x = bpp; x < stride; x++) curr[x] = (raw[src + x] + curr[x - bpp]) & 0xff
    } else if (filter === 2) {
      for (let x = 0; x < stride; x++) curr[x] = (raw[src + x] + prev[x]) & 0xff
    } else if (filter === 3) {
      for (let x = 0; x < bpp; x++) curr[x] = (raw[src + x] + (prev[x] >>> 1)) & 0xff
      for (let x = bpp; x < stride; x++) {
        const a = curr[x - bpp]
        const b = prev[x]
        curr[x] = (raw[src + x] + ((a + b) >>> 1)) & 0xff
      }
    } else if (filter === 4) {
      for (let x = 0; x < bpp; x++) curr[x] = (raw[src + x] + prev[x]) & 0xff
      for (let x = bpp; x < stride; x++) {
        const a = curr[x - bpp]
        const b = prev[x]
        const c = prev[x - bpp]
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        let pred: number
        if (pa <= pb) pred = pa <= pc ? a : c
        else pred = pb <= pc ? b : c
        curr[x] = (raw[src + x] + pred) & 0xff
      }
    } else {
      return null
    }

    const rowOut = y * width * 4
    if (colorType === 2) {
      const trnsR = trns && trns.length >= 6 ? trns[1] : -1
      const trnsG = trns && trns.length >= 6 ? trns[3] : -1
      const trnsB = trns && trns.length >= 6 ? trns[5] : -1
      const hasTrns = trnsR >= 0
      for (let x = 0; x < width; x++) {
        const si = x * 3
        const di = rowOut + x * 4
        const r = curr[si], g = curr[si + 1], b = curr[si + 2]
        rgba[di] = r
        rgba[di + 1] = g
        rgba[di + 2] = b
        rgba[di + 3] = hasTrns && r === trnsR && g === trnsG && b === trnsB ? 0 : 255
      }
    } else if (colorType === 4) {
      for (let x = 0; x < width; x++) {
        const si = x * 2
        const di = rowOut + x * 4
        const g = curr[si]
        rgba[di] = g
        rgba[di + 1] = g
        rgba[di + 2] = g
        rgba[di + 3] = curr[si + 1]
      }
    } else if (colorType === 0) {
      const trnsGray = trns && trns.length >= 2 ? trns[1] : -1
      const hasTrns = trnsGray >= 0
      for (let x = 0; x < width; x++) {
        const g = curr[x]
        const di = rowOut + x * 4
        rgba[di] = g
        rgba[di + 1] = g
        rgba[di + 2] = g
        rgba[di + 3] = hasTrns && g === trnsGray ? 0 : 255
      }
    } else {
      if (!palette) return null
      const paletteEntries = Math.floor(palette.length / 3)
      for (let x = 0; x < width; x++) {
        const idx = curr[x]
        if (idx >= paletteEntries) return null
        const pi = idx * 3
        const di = rowOut + x * 4
        rgba[di] = palette[pi]
        rgba[di + 1] = palette[pi + 1]
        rgba[di + 2] = palette[pi + 2]
        rgba[di + 3] = trns && idx < trns.length ? trns[idx] : 255
      }
    }
    const swap = prev
    prev = curr
    curr = swap
  }

  return { width, height, rgba }
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  writeU32BE(out, 0, data.length)
  out[4] = type.charCodeAt(0)
  out[5] = type.charCodeAt(1)
  out[6] = type.charCodeAt(2)
  out[7] = type.charCodeAt(3)
  out.set(data, 8)
  writeU32BE(out, 8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

/** Exact lossless 8-bit RGBA PNG encoder. */
export function encodePngBytes(width: number, height: number, rgba: Uint8Array): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width * height > MAX_PNG_PIXELS) {
    throw new RangeError(`Invalid PNG dimensions: ${width}x${height}`)
  }
  const expectedBytes = width * height * 4
  if (!(rgba instanceof Uint8Array) || rgba.length !== expectedBytes) {
    throw new RangeError(`Invalid RGBA buffer length: expected ${expectedBytes}, got ${rgba?.length ?? 0}`)
  }
  const stride = width * 4
  const scanlines = new Uint8Array(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    const outStart = y * (stride + 1)
    scanlines[outStart] = 0 // Filter: None
    scanlines.set(rgba.subarray(y * stride, (y + 1) * stride), outStart + 1)
  }
  const compressed = zlibSync(scanlines, { level: 6 })
  const ihdr = new Uint8Array(13)
  writeU32BE(ihdr, 0, width)
  writeU32BE(ihdr, 4, height)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const ihdrChunk = makePngChunk('IHDR', ihdr)
  const idatChunk = makePngChunk('IDAT', compressed)
  const iendChunk = makePngChunk('IEND', new Uint8Array(0))
  const total = new Uint8Array(PNG_SIG.length + ihdrChunk.length + idatChunk.length + iendChunk.length)
  let pos = 0
  for (const part of [PNG_SIG, ihdrChunk, idatChunk, iendChunk]) {
    total.set(part, pos)
    pos += part.length
  }
  return total
}

export function encodePngDataUri(width: number, height: number, rgba: Uint8Array): string {
  return `data:image/png;base64,${bytesToBase64(encodePngBytes(width, height, rgba))}`
}

/** Decode an embedded raster data URI to exact native RGBA pixels.
 * Uses pure-TS PNG decode for PNGs (bit-exact, no display premultiply loss)
 * and falls back to browser canvas for JPEG/WebP/GIF when available. */
export async function decodeEmbeddedRasterRgba(uri: string): Promise<DecodedRgba | null> {
  const pngPrefix = 'data:image/png;base64,'
  if (uri.startsWith(pngPrefix)) {
    const decoded = decodePngBytes(base64ToBytes(uri.slice(pngPrefix.length)))
    if (decoded) return decoded
  }
  if (typeof Image === 'undefined' || typeof document === 'undefined') return null
  try {
    const img = new Image()
    img.src = uri
    await img.decode()
    const width = img.naturalWidth
    const height = img.naturalHeight
    if (!width || !height || width * height > 16_777_216) return null
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0)
    const data = ctx.getImageData(0, 0, width, height)
    return { width, height, rgba: new Uint8Array(data.data.buffer, data.data.byteOffset, data.data.byteLength) }
  } catch {
    return null
  }
}

export type TrimRgbaResult =
  | { status: 'empty' }
  | { status: 'optimal' }
  | { status: 'trimmed'; x: number; y: number; width: number; height: number; rgba: Uint8Array }

/** Compute exact tight bounding box of pixels with alpha > 0 (never drops faint semi-transparent pixels). */
export function trimRgbaTransparency(width: number, height: number, rgba: Uint8Array): TrimRgbaResult {
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < height; y++) {
    const row = y * width * 4
    for (let x = 0; x < width; x++) {
      if (rgba[row + x * 4 + 3] > 0) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < minX || maxY < minY) return { status: 'empty' }
  if (minX === 0 && minY === 0 && maxX === width - 1 && maxY === height - 1) return { status: 'optimal' }

  const outW = maxX - minX + 1
  const outH = maxY - minY + 1
  const cropped = new Uint8Array(outW * outH * 4)
  for (let y = 0; y < outH; y++) {
    const srcStart = ((minY + y) * width + minX) * 4
    cropped.set(rgba.subarray(srcStart, srcStart + outW * 4), y * outW * 4)
  }
  return { status: 'trimmed', x: minX, y: minY, width: outW, height: outH, rgba: cropped }
}

/** Exact premultiplied-alpha area-box downsampler (avoids dark fringing around transparent edges). */
export function downsampleRgba(rgba: Uint8Array, srcW: number, srcH: number, dstW: number, dstH: number): Uint8Array {
  if (!Number.isInteger(srcW) || !Number.isInteger(srcH) || srcW <= 0 || srcH <= 0 || srcW * srcH > MAX_PNG_PIXELS) {
    throw new RangeError(`Invalid source RGBA dimensions: ${srcW}x${srcH}`)
  }
  if (!Number.isInteger(dstW) || !Number.isInteger(dstH) || dstW <= 0 || dstH <= 0 || dstW * dstH > MAX_PNG_PIXELS) {
    throw new RangeError(`Invalid target RGBA dimensions: ${dstW}x${dstH}`)
  }
  const expectedBytes = srcW * srcH * 4
  if (!(rgba instanceof Uint8Array) || rgba.length !== expectedBytes) {
    throw new RangeError(`Invalid source RGBA buffer length: expected ${expectedBytes}, got ${rgba?.length ?? 0}`)
  }
  const out = new Uint8Array(dstW * dstH * 4)
  const scaleX = srcW / dstW
  const scaleY = srcH / dstH
  const columns: { ix0: number; ix1: number; weights: number[] }[] = new Array(dstW)
  for (let dx = 0; dx < dstW; dx++) {
    const sx0 = dx * scaleX
    const sx1 = Math.min(srcW, (dx + 1) * scaleX)
    const ix0 = Math.floor(sx0)
    const ix1 = Math.min(srcW - 1, Math.ceil(sx1) - 1)
    const weights = new Array<number>(Math.max(0, ix1 - ix0 + 1))
    for (let sx = ix0; sx <= ix1; sx++) {
      weights[sx - ix0] = Math.min(sx + 1, sx1) - Math.max(sx, sx0)
    }
    columns[dx] = { ix0, ix1, weights }
  }
  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = dy * scaleY
    const sy1 = Math.min(srcH, (dy + 1) * scaleY)
    const iy0 = Math.floor(sy0)
    const iy1 = Math.min(srcH - 1, Math.ceil(sy1) - 1)
    const rowWeights = new Array<number>(Math.max(0, iy1 - iy0 + 1))
    for (let sy = iy0; sy <= iy1; sy++) {
      rowWeights[sy - iy0] = Math.min(sy + 1, sy1) - Math.max(sy, sy0)
    }
    for (let dx = 0; dx < dstW; dx++) {
      const { ix0, ix1, weights } = columns[dx]!
      let rSum = 0
      let gSum = 0
      let bSum = 0
      let aSum = 0
      let wSum = 0
      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = rowWeights[sy - iy0]!
        if (wy <= 0) continue
        const row = sy * srcW * 4
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = weights[sx - ix0]!
          if (wx <= 0) continue
          const w = wx * wy
          const idx = row + sx * 4
          const a = rgba[idx + 3] / 255
          rSum += rgba[idx] * a * w
          gSum += rgba[idx + 1] * a * w
          bSum += rgba[idx + 2] * a * w
          aSum += a * w
          wSum += w
        }
      }
      const di = (dy * dstW + dx) * 4
      if (wSum > 0 && aSum > 1e-6) {
        out[di] = Math.min(255, Math.max(0, Math.round(rSum / aSum)))
        out[di + 1] = Math.min(255, Math.max(0, Math.round(gSum / aSum)))
        out[di + 2] = Math.min(255, Math.max(0, Math.round(bSum / aSum)))
        out[di + 3] = Math.min(255, Math.max(0, Math.round((aSum / wSum) * 255)))
      }
    }
  }
  return out
}
