import { unzlibSync, zlibSync } from 'fflate'
import { bytesToDataUrl } from './shared/encoding'

const PSD_SIGNATURE = '8BPS'
const MAX_PSD_DIMENSION = 32768
const MAX_PSD_BYTES = 8 * 1024 * 1024

type PsdDecoded = { width: number; height: number; rgba: Uint8Array }

function fail(message: string): never {
  throw new Error(message)
}

function readSectionEnd(bytes: Uint8Array, view: DataView, offset: number, label: string): number {
  if (offset + 4 > bytes.length) fail(`PSD ${label}段截断`)
  const length = view.getUint32(offset, false)
  const end = offset + 4 + length
  if (end > bytes.length || end < offset + 4) fail(`PSD ${label}段长度无效`)
  return end
}

function decodePackBits(bytes: Uint8Array, offset: number, target: Uint8Array, targetOffset: number, expected: number): number {
  let at = offset
  let written = 0
  while (written < expected) {
    if (at >= bytes.length) fail('PSD RLE 数据截断')
    const header = bytes[at++]
    if (header <= 127) {
      const count = header + 1
      if (at + count > bytes.length || written + count > expected) fail('PSD RLE 行数据无效')
      target.set(bytes.subarray(at, at + count), targetOffset + written)
      at += count
      written += count
    } else if (header >= 129) {
      const count = 257 - header
      if (at >= bytes.length || written + count > expected) fail('PSD RLE 重复行无效')
      target.fill(bytes[at++], targetOffset + written, targetOffset + written + count)
      written += count
    }
  }
  return at
}

export function decodePsdComposite(bytes: Uint8Array, maxPixels = 16_777_216): PsdDecoded {
  if (bytes.length > MAX_PSD_BYTES) fail('PSD 文件超过 8 MB 上限')
  if (bytes.length < 26) fail('PSD 文件头截断')
  const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])
  if (signature !== PSD_SIGNATURE) fail('PSD 文件签名无效')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = view.getUint16(4, false)
  if (version !== 1) fail('仅支持 PSD v1 文件')
  const channels = view.getUint16(12, false)
  const height = view.getUint32(14, false)
  const width = view.getUint32(18, false)
  const depth = view.getUint16(22, false)
  const colorMode = view.getUint16(24, false)
  if (channels < 1 || channels > 56) fail('PSD 通道数量无效')
  if (width < 1 || height < 1 || width > MAX_PSD_DIMENSION || height > MAX_PSD_DIMENSION) fail('PSD 尺寸无效')
  if (width * height > maxPixels) fail('图片超过像素预算；为保持原图精度，未自动缩小或重新编码')
  if (depth !== 8 && depth !== 16) fail('仅支持 8 位或 16 位 PSD 文件')
  if (![1, 2, 3, 4].includes(colorMode)) fail('仅支持灰度、索引、RGB 或 CMYK PSD 文件')

  let offset = 26
  const colorModeLength = view.getUint32(offset, false)
  offset += 4
  if (offset + colorModeLength > bytes.length) fail('PSD 颜色模式数据截断')
  const colorModeData = bytes.subarray(offset, offset + colorModeLength)
  offset += colorModeLength
  const resourcesEnd = readSectionEnd(bytes, view, offset, '图像资源')
  offset = resourcesEnd
  const layerMaskEnd = readSectionEnd(bytes, view, offset, '图层')
  offset = layerMaskEnd
  if (offset + 2 > bytes.length) fail('PSD 图像数据截断')
  const compression = view.getUint16(offset, false)
  offset += 2

  const bytesPerSample = depth === 16 ? 2 : 1
  const planeBytes = width * height * bytesPerSample
  const totalPlaneBytes = planeBytes * channels
  let planes: Uint8Array
  if (compression === 0) {
    if (offset + totalPlaneBytes > bytes.length) fail('PSD 原始图像数据截断')
    planes = bytes.subarray(offset, offset + totalPlaneBytes)
  } else if (compression === 1) {
    const rowBytes = width * bytesPerSample
    const rowCount = channels * height
    if (offset + rowCount * 2 > bytes.length) fail('PSD RLE 表截断')
    let dataAt = offset + rowCount * 2
    planes = new Uint8Array(totalPlaneBytes)
    for (let row = 0; row < rowCount; row++) {
      const targetOffset = row * rowBytes
      dataAt = decodePackBits(bytes, dataAt, planes, targetOffset, rowBytes)
    }
  } else if (compression === 2 || compression === 3) {
    let inflated: Uint8Array | undefined
    try {
      inflated = unzlibSync(bytes.subarray(offset))
    } catch {
      fail('PSD ZIP 图像数据损坏')
    }
    if (!inflated || inflated.length < totalPlaneBytes) fail('PSD ZIP 图像数据截断')
    planes = inflated.subarray(0, totalPlaneBytes)
    if (compression === 3) {
      const rowBytes = width * bytesPerSample
      for (let channel = 0; channel < channels; channel++) {
        for (let row = 0; row < height; row++) {
          const start = channel * planeBytes + row * rowBytes
          if (bytesPerSample === 2) {
            // 16-bit ZIP-with-prediction stores big-endian 16-bit horizontal deltas;
            // accumulate in 16-bit arithmetic so low-byte carries propagate into the high byte.
            let acc = (planes[start] << 8) | planes[start + 1]
            for (let index = 2; index < rowBytes; index += 2) {
              const delta = (planes[start + index] << 8) | planes[start + index + 1]
              acc = (acc + delta) & 0xffff
              planes[start + index] = acc >>> 8
              planes[start + index + 1] = acc & 0xff
            }
          } else {
            for (let index = 1; index < rowBytes; index++) {
              planes[start + index] = (planes[start + index] + planes[start + index - 1]) & 0xff
            }
          }
        }
      }
    }
  } else fail(`不支持 PSD 压缩方式 ${compression}`)

  const sample = (channel: number, pixel: number): number => {
    if (channel < 0 || channel >= channels) return 255
    const at = channel * planeBytes + pixel * bytesPerSample
    return bytesPerSample === 2 ? planes[at] : planes[at]
  }
  const rgba = new Uint8Array(width * height * 4)
  const palette = colorMode === 2 && colorModeData.length >= 768 ? colorModeData : undefined
  if (colorMode === 2 && !palette) fail('PSD 索引调色板缺失')
  for (let pixel = 0; pixel < width * height; pixel++) {
    let r: number, g: number, b: number, a = 255
    if (colorMode === 3) {
      if (channels < 3) fail('PSD RGB 通道不足')
      r = sample(0, pixel); g = sample(1, pixel); b = sample(2, pixel)
      if (channels >= 4) a = sample(3, pixel)
    } else if (colorMode === 4) {
      if (channels < 4) fail('PSD CMYK 通道不足')
      // Adobe PSD encodes CMYK channels inverted: 255 = 0% ink (white), 0 = 100% ink.
      const c = sample(0, pixel), m = sample(1, pixel), y = sample(2, pixel), k = sample(3, pixel)
      r = Math.round((c * k) / 255)
      g = Math.round((m * k) / 255)
      b = Math.round((y * k) / 255)
      if (channels >= 5) a = sample(4, pixel)
    } else if (colorMode === 1) {
      r = g = b = sample(0, pixel)
      if (channels >= 2) a = sample(1, pixel)
    } else {
      const index = sample(0, pixel)
      if (!palette) fail('PSD 索引调色板缺失')
      // Adobe PSD stores the 768-byte indexed color table in non-interleaved planar order
      // (256 R bytes, 256 G bytes, 256 B bytes).
      r = palette[index]; g = palette[256 + index]; b = palette[512 + index]
      if (channels >= 2) a = sample(1, pixel)
    }
    const at = pixel * 4
    rgba[at] = r; rgba[at + 1] = g; rgba[at + 2] = b; rgba[at + 3] = a
  }
  return { width, height, rgba }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

export function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const stride = width * 4
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    raw.set(rgba.subarray(y * stride, y * stride + stride), y * (stride + 1) + 1)
  }
  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, width, false)
  ihdrView.setUint32(4, height, false)
  ihdr[8] = 8
  ihdr[9] = 6
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const chunks = [
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlibSync(raw, { level: 6 })),
    pngChunk('IEND', new Uint8Array(0)),
  ]
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const png = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    png.set(chunk, offset)
    offset += chunk.length
  }
  return png
}

export function flattenPsdToPngDataUrl(bytes: Uint8Array, maxPixels = 16_777_216): { data: string; width: number; height: number } {
  const decoded = decodePsdComposite(bytes, maxPixels)
  const png = encodeRgbaPng(decoded.width, decoded.height, decoded.rgba)
  const data = bytesToDataUrl(png, 'image/png')
  if (data.length > 12 * 1024 * 1024) fail('PSD 转换后的图像数据超过 12 MB 上限；未导入')
  return { data, width: decoded.width, height: decoded.height }
}
