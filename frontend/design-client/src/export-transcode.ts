import { readBlobBytes } from './shared/encoding'
import {
  kernelTranscodeExportPng,
  kernelTranscodeExportPngFull,
  kernelTranscodeExportPngWithOptions,
  kernelTranscodeExportPngWithQuality,
} from './kernel/picking'

export const DEFAULT_JPEG_MATTE = '#ffffff'

export type ExportRasterColorSpace = 'srgb' | 'display-p3'
export type RasterEncodeOptions = {
  jpegQuality?: number
  jpegMatteColor?: string
  webpLossless?: boolean
  webpQuality?: number
  saveForWeb?: boolean
  interlacePng?: boolean
  progressiveJpeg?: boolean
  /** The rendered PNG's declared output color space. Transcode still inspects
   * the PNG cICP chunk and fails closed on any Display P3 signal, so a stale
   * caller declaration cannot route P3 through an sRGB browser canvas path. */
  colorSpace?: ExportRasterColorSpace
}

export const LOSSY_WEBP_P3_UNSUPPORTED =
  '有损 WebP 编码使用浏览器 Canvas，会丢失 Display P3 色域与 ICC；请选择无损 WebP、PNG、JPEG 或 sRGB。'
export const AVIF_P3_UNSUPPORTED =
  'AVIF 编码使用浏览器 Canvas，无法保留 Display P3 色域与 ICC；请选择 PNG、无损 WebP、JPEG 或 sRGB。'
export const SAVE_FOR_WEB_P3_UNSUPPORTED =
  '“保存为 Web”会移除色彩描述文件，不能用于 Display P3；请关闭该选项或选择 sRGB。'

/** Read the PNG cICP tag emitted by the CPU export renderer. */
export function detectPngColorSpaceTag(bytes: Uint8Array): ExportRasterColorSpace | undefined {
  if (bytes.byteLength < 8 ||
      bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47 ||
      bytes[4] !== 0x0d || bytes[5] !== 0x0a || bytes[6] !== 0x1a || bytes[7] !== 0x0a) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false)
    const end = offset + 12 + length
    if (end > bytes.byteLength) return undefined
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7])
    if (type === 'cICP' && length >= 2) {
      const primaries = bytes[offset + 8], transfer = bytes[offset + 9]
      if (primaries === 12 && transfer === 13) return 'display-p3'
      if (primaries === 1 && transfer === 13) return 'srgb'
      return undefined
    }
    if (type === 'IDAT' || type === 'IEND') break
    offset = end
  }
  return undefined
}

export function normalizeMatteHex(value: string | undefined): string {
  if (typeof value !== 'string') return DEFAULT_JPEG_MATTE
  const trimmed = value.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`
  }
  return DEFAULT_JPEG_MATTE
}

export function parseHexRgb(value: string | undefined): [number, number, number] {
  const hex = normalizeMatteHex(value)
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ]
}

export function clampExportQuality(value: number | undefined, fallback = 100): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(1, Math.min(100, Math.round(value)))
}

export function needsCustomPngTranscode(options?: RasterEncodeOptions): boolean {
  if (!options) return false
  return options.saveForWeb === true || options.interlacePng === true
}

export function needsCustomJpegTranscode(options?: RasterEncodeOptions): boolean {
  if (!options) return false
  const quality = clampExportQuality(options.jpegQuality, 100)
  const matte = normalizeMatteHex(options.jpegMatteColor)
  return quality < 100 || matte !== DEFAULT_JPEG_MATTE || options.saveForWeb === true || options.progressiveJpeg === true
}

export function needsLossyWebpTranscode(options?: RasterEncodeOptions): boolean {
  if (!options) return false
  return (options.webpLossless === false && clampExportQuality(options.webpQuality, 90) < 100) || options.saveForWeb === true
}

function hasWebpMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  )
}

/** Browser-backed lossy WebP encoding from the exact CPU PNG. Never alters the
 * default lossless Rust WebP path; returns null cleanly when headless/unavailable.
 * Display P3 cannot survive the sRGB Canvas path and fails closed instead. */
export async function encodeLossyWebpFromPng(
  pngBlob: Blob,
  quality: number,
  colorSpace?: ExportRasterColorSpace,
): Promise<Blob | null> {
  const detected = detectPngColorSpaceTag(await readBlobBytes(pngBlob))
  const space = detected === 'display-p3' || colorSpace === 'display-p3' ? 'display-p3' : detected ?? colorSpace
  if (space === 'display-p3') throw new Error(LOSSY_WEBP_P3_UNSUPPORTED)
  const clamped = clampExportQuality(quality, 90)
  if (typeof createImageBitmap !== 'function') return null
  let bitmap: ImageBitmap | undefined
  try {
    bitmap = await createImageBitmap(pngBlob)
    let encoded: Blob | null = null
    if (typeof OffscreenCanvas === 'function') {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0)
        if (typeof canvas.convertToBlob === 'function') {
          encoded = await canvas.convertToBlob({ type: 'image/webp', quality: clamped / 100 })
        }
      }
    } else if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const ctx = canvas.getContext('2d')
      if (ctx && typeof canvas.toBlob === 'function') {
        ctx.drawImage(bitmap, 0, 0)
        encoded = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', clamped / 100))
      }
    }
    if (!encoded || encoded.type !== 'image/webp' || !encoded.size) return null
    const header = new Uint8Array(await encoded.slice(0, 12).arrayBuffer())
    return hasWebpMagic(header) ? encoded : null
  } catch {
    return null
  } finally {
    bitmap?.close?.()
  }
}

export async function transcodePngBlob(
  pngBlob: Blob,
  format: 'png' | 'jpeg' | 'webp',
  scale: number,
  options: RasterEncodeOptions = {},
): Promise<{ blob: Blob; lossyApplied: boolean; usedLosslessFallback: boolean }> {
  let cachedPngBytes: Uint8Array | undefined
  const getPngBytes = async () => (cachedPngBytes ??= await readBlobBytes(pngBlob))
  const getColorSpace = async () => {
    const detected = detectPngColorSpaceTag(await getPngBytes())
    return detected === 'display-p3' || options.colorSpace === 'display-p3'
      ? 'display-p3'
      : detected ?? options.colorSpace
  }
  if (options.saveForWeb && (format === 'png' || format === 'jpeg' || format === 'webp')) {
    if ((await getColorSpace()) === 'display-p3') throw new Error(SAVE_FOR_WEB_P3_UNSUPPORTED)
  }
  if (format === 'png') {
    if (!needsCustomPngTranscode(options)) {
      return { blob: pngBlob, lossyApplied: false, usedLosslessFallback: false }
    }
    const pngBytes = await getPngBytes()
    const bytes = kernelTranscodeExportPngFull(pngBytes, 'png', scale, {
      saveForWeb: options.saveForWeb,
      interlacePng: options.interlacePng,
    })
    return {
      blob: new Blob([bytes], { type: 'image/png' }),
      lossyApplied: false,
      usedLosslessFallback: false,
    }
  }
  if (format === 'jpeg') {
    const pngBytes = await getPngBytes()
    const quality = clampExportQuality(options.jpegQuality, 100)
    const matte = parseHexRgb(options.jpegMatteColor)
    const isWhiteMatte = matte[0] === 255 && matte[1] === 255 && matte[2] === 255
    const bytes = options.saveForWeb || options.progressiveJpeg
      ? kernelTranscodeExportPngFull(pngBytes, 'jpeg', scale, {
          quality,
          matte,
          saveForWeb: options.saveForWeb,
          progressiveJpeg: options.progressiveJpeg,
        })
      : isWhiteMatte
        ? kernelTranscodeExportPngWithQuality(pngBytes, 'jpeg', scale, quality)
        : kernelTranscodeExportPngWithOptions(pngBytes, 'jpeg', scale, quality, matte)
    return {
      blob: new Blob([bytes], { type: 'image/jpeg' }),
      lossyApplied: true,
      usedLosslessFallback: false,
    }
  }
  const wantsLossy = options.webpLossless === false && clampExportQuality(options.webpQuality, 90) < 100
  if (wantsLossy) {
    const colorSpace = await getColorSpace()
    if (colorSpace === 'display-p3') throw new Error(LOSSY_WEBP_P3_UNSUPPORTED)
    const quality = clampExportQuality(options.webpQuality, 90)
    const lossy = await encodeLossyWebpFromPng(pngBlob, quality, colorSpace)
    if (lossy) return { blob: lossy, lossyApplied: true, usedLosslessFallback: false }
  }
  const pngBytes = await getPngBytes()
  const losslessBytes = options.saveForWeb
    ? kernelTranscodeExportPngFull(pngBytes, 'webp', scale, { saveForWeb: true })
    : kernelTranscodeExportPng(pngBytes, 'webp', scale)
  return {
    blob: new Blob([losslessBytes], { type: 'image/webp' }),
    lossyApplied: false,
    usedLosslessFallback: wantsLossy,
  }
}
