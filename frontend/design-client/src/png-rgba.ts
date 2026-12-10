/** Pure-TS PNG RGBA codec & exact pixel helpers (no Node/Electron imports). */
import { unzlibSync, zlibSync } from 'fflate'

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
}

function writeU32BE(target: Uint8Array, offset: number, value: number) {
  target[offset] = (value >>> 24) & 0xff
  target[offset + 1] = (value >>> 16) & 0xff
  target[offset + 2] = (value >>> 8) & 0xff
  target[offset + 3] = value & 0xff
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  }
  return btoa(binary)
}

export function dataUriByteLength(uri: string): number {
  const comma = uri.indexOf(',')
  if (comma < 0) return uri.length
  const b64 = uri.slice(comma + 1)
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding)
}

export type DecodedRgba = { width: number; height: number; rgba: Uint8Array }

/** Exact lossless 8-bit PNG decoder supporting RGBA, RGB, Gray, Gray+Alpha, and Palette+tRNS. */
export function decodePngBytes(bytes: Uint8Array): DecodedRgba | null {
  if (bytes.length < 33) return null
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) return null

  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  let palette: Uint8Array | null = null
  let trns: Uint8Array | null = null
  const idatChunks: Uint8Array[] = []

  let pos = 8
  while (pos + 12 <= bytes.length) {
    const len = readU32BE(bytes, pos)
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7])
    const dataStart = pos + 8
    const dataEnd = dataStart + len
    if (dataEnd + 4 > bytes.length) return null
    const chunk = bytes.subarray(dataStart, dataEnd)
    if (type === 'IHDR') {
      if (len < 13) return null
      width = readU32BE(chunk, 0)
      height = readU32BE(chunk, 4)
      bitDepth = chunk[8]
      colorType = chunk[9]
      interlace = chunk[12]
    } else if (type === 'PLTE') {
      palette = chunk
    } else if (type === 'tRNS') {
      trns = chunk
    } else if (type === 'IDAT') {
      idatChunks.push(chunk)
    } else if (type === 'IEND') {
      break
    }
    pos = dataEnd + 4
  }

  if (!width || !height || width * height > 16_777_216 || bitDepth !== 8 || interlace !== 0 || !idatChunks.length) {
    return null
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : (colorType === 0 || colorType === 3) ? 1 : 0
  if (!bpp) return null

  const totalIdat = idatChunks.reduce((sum, c) => sum + c.length, 0)
  const compressed = new Uint8Array(totalIdat)
  let offset = 0
  for (const c of idatChunks) {
    compressed.set(c, offset)
    offset += c.length
  }

  let raw: Uint8Array
  try {
    raw = unzlibSync(compressed)
  } catch {
    return null
  }

  const stride = width * bpp
  if (raw.length < height * (stride + 1)) return null

  const prev = new Uint8Array(stride)
  const curr = new Uint8Array(stride)
  const rgba = new Uint8Array(width * height * 4)

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1)
    const filter = raw[rowStart]
    for (let x = 0; x < stride; x++) {
      const value = raw[rowStart + 1 + x]
      const a = x >= bpp ? curr[x - bpp] : 0
      const b = prev[x]
      const c = x >= bpp ? prev[x - bpp] : 0
      let recon = value
      if (filter === 1) recon = (value + a) & 0xff
      else if (filter === 2) recon = (value + b) & 0xff
      else if (filter === 3) recon = (value + ((a + b) >>> 1)) & 0xff
      else if (filter === 4) recon = (value + paethPredictor(a, b, c)) & 0xff
      else if (filter !== 0) return null
      curr[x] = recon
    }

    const rowOut = y * width * 4
    if (colorType === 6) {
      rgba.set(curr, rowOut)
    } else if (colorType === 2) {
      for (let x = 0; x < width; x++) {
        const si = x * 3
        const di = rowOut + x * 4
        rgba[di] = curr[si]
        rgba[di + 1] = curr[si + 1]
        rgba[di + 2] = curr[si + 2]
        rgba[di + 3] = 255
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
      for (let x = 0; x < width; x++) {
        const g = curr[x]
        const di = rowOut + x * 4
        rgba[di] = g
        rgba[di + 1] = g
        rgba[di + 2] = g
        rgba[di + 3] = 255
      }
    } else if (colorType === 3) {
      if (!palette) return null
      for (let x = 0; x < width; x++) {
        const idx = curr[x]
        const pi = idx * 3
        const di = rowOut + x * 4
        rgba[di] = palette[pi] ?? 0
        rgba[di + 1] = palette[pi + 1] ?? 0
        rgba[di + 2] = palette[pi + 2] ?? 0
        rgba[di + 3] = trns && idx < trns.length ? trns[idx] : 255
      }
    }
    prev.set(curr)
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
  const out = new Uint8Array(dstW * dstH * 4)
  const scaleX = srcW / dstW
  const scaleY = srcH / dstH
  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = dy * scaleY
    const sy1 = Math.min(srcH, (dy + 1) * scaleY)
    const iy0 = Math.floor(sy0)
    const iy1 = Math.min(srcH - 1, Math.ceil(sy1) - 1)
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = dx * scaleX
      const sx1 = Math.min(srcW, (dx + 1) * scaleX)
      const ix0 = Math.floor(sx0)
      const ix1 = Math.min(srcW - 1, Math.ceil(sx1) - 1)
      let rSum = 0
      let gSum = 0
      let bSum = 0
      let aSum = 0
      let wSum = 0
      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0)
        if (wy <= 0) continue
        const row = sy * srcW * 4
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0)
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
