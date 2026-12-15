import {
  kernelTranscodeExportPng,
  kernelTranscodeExportPngFull,
  kernelTranscodeExportPngWithOptions,
  kernelTranscodeExportPngWithQuality,
} from './kernel/picking'

export const DEFAULT_JPEG_MATTE = '#ffffff'

export type RasterEncodeOptions = {
  jpegQuality?: number
  jpegMatteColor?: string
  webpLossless?: boolean
  webpQuality?: number
  saveForWeb?: boolean
  interlacePng?: boolean
  progressiveJpeg?: boolean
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
 * default lossless Rust WebP path; returns null cleanly when headless/unavailable. */
export async function encodeLossyWebpFromPng(pngBlob: Blob, quality: number): Promise<Blob | null> {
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

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer())
  }
  if (typeof FileReader === 'function') {
    return await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'))
      reader.readAsArrayBuffer(blob)
    })
  }
  return new Uint8Array(await new Response(blob).arrayBuffer())
}

export async function transcodePngBlob(
  pngBlob: Blob,
  format: 'png' | 'jpeg' | 'webp',
  scale: number,
  options: RasterEncodeOptions = {},
): Promise<{ blob: Blob; lossyApplied: boolean; usedLosslessFallback: boolean }> {
  const pngBytes = await readBlobBytes(pngBlob)
  if (format === 'png') {
    if (!needsCustomPngTranscode(options)) {
      return { blob: pngBlob, lossyApplied: false, usedLosslessFallback: false }
    }
    const bytes = kernelTranscodeExportPngFull(pngBytes, 'png', scale, {
      saveForWeb: options.saveForWeb,
      interlacePng: options.interlacePng,
    })
    return {
      blob: new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
      lossyApplied: false,
      usedLosslessFallback: false,
    }
  }
  if (format === 'jpeg') {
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
      blob: new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }),
      lossyApplied: true,
      usedLosslessFallback: false,
    }
  }
  const wantsLossy = options.webpLossless === false && clampExportQuality(options.webpQuality, 90) < 100
  if (wantsLossy) {
    const quality = clampExportQuality(options.webpQuality, 90)
    const lossy = await encodeLossyWebpFromPng(pngBlob, quality)
    if (lossy) return { blob: lossy, lossyApplied: true, usedLosslessFallback: false }
  }
  const losslessBytes = options.saveForWeb
    ? kernelTranscodeExportPngFull(pngBytes, 'webp', scale, { saveForWeb: true })
    : kernelTranscodeExportPng(pngBytes, 'webp', scale)
  return {
    blob: new Blob([new Uint8Array(losslessBytes)], { type: 'image/webp' }),
    lossyApplied: false,
    usedLosslessFallback: wantsLossy,
  }
}
