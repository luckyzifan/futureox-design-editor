import type { ImageAdjust, Paint, PatternTile } from './model'
import { resourceLimits } from './resource-budget'

const figImageLimits = resourceLimits()
export const MAX_FIG_IMAGE_URI_BYTES = figImageLimits.maxFigImageBytes
/** The dimension ceiling this process pinned, exported for boundary fixtures
 * that must assert the exact admit/reject edge of the trusted startup budget. */
export const MAX_FIG_IMAGE_DIM = figImageLimits.maxFigImageDimension
const MAX_FIG_IMAGE_PIXELS = figImageLimits.maxFigImagePixels

// Import marks the solid placeholder that replaces a missing or undecodable
// FIG image fill so callers (instance overrides) can tell it apart from an
// authored solid fill without changing the persisted paint shape.
const figImagePlaceholders = new WeakSet<Paint>()

/** Marks `paint` as the neutral placeholder standing in for an unusable image. */
export function markFigImagePlaceholder(paint: Paint): void {
  figImagePlaceholders.add(paint)
}

/** True only for paints this import replaced an unusable FIG image fill with. */
export function isFigImagePlaceholder(paint: unknown): boolean {
  return typeof paint === 'object' && paint !== null && figImagePlaceholders.has(paint as Paint)
}

export interface ValidatedFigImage {
  mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'image/tiff'
  width: number
  height: number
}

// Missing assets, unreadable image headers, and per-image feature/resource
// limits are recoverable as a placeholder on that layer. The reason is kept
// for the per-layer warning while the error message stays stable for callers.
export class UnreadableFigImage extends Error {
  readonly reason?: string
  constructor(message: string, reason?: string) {
    super(message)
    this.name = 'UnreadableFigImage'
    this.reason = reason
  }
}

function assertDimensions(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > MAX_FIG_IMAGE_DIM || height > MAX_FIG_IMAGE_DIM) {
    const message = `FIG 嵌入图片尺寸无效或超过 ${MAX_FIG_IMAGE_DIM}×${MAX_FIG_IMAGE_DIM} 上限`
    throw new UnreadableFigImage(message, message)
  }
  if (width * height > MAX_FIG_IMAGE_PIXELS) {
    const message = `FIG 嵌入图片像素总数超过 ${Math.round(MAX_FIG_IMAGE_PIXELS / 1_000_000)}M 上限`
    throw new UnreadableFigImage(message, message)
  }
}

/** Fail-closed header inspection for embedded `.fig` images (PNG/JPEG/WebP/GIF/single-page TIFF).
 * Rejects unsupported containers (SVG/AVIF/fake RIFF), >12 MiB encoded data URIs,
 * corrupt/truncated headers, oversized dimensions, BigTIFF/multi-page TIFF, and
 * 16-bit/float bitmaps in unmanaged sRGB documents BEFORE publishing to the document.
 * Per-image failures throw UnreadableFigImage so callers can degrade that layer to
 * a placeholder with a warning instead of rejecting the whole file. */
export function validateFigImageBytes(
  bytes: Uint8Array,
  colorManaged: boolean,
  maxEncodedBytes = MAX_FIG_IMAGE_URI_BYTES,
): ValidatedFigImage {
  if (!bytes || bytes.length < 12) {
    throw new UnreadableFigImage('FIG 嵌入图片数据损坏或截断')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let mime: ValidatedFigImage['mime'] | undefined
  let width = 0
  let height = 0

  // 1. PNG (8-byte signature + IHDR chunk)
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    if (bytes.length < 33 || view.getUint32(8, false) !== 13 ||
        bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
      throw new UnreadableFigImage('FIG 嵌入 PNG 图片头损坏')
    }
    width = view.getUint32(16, false)
    height = view.getUint32(20, false)
    const bitDepth = bytes[24]
    const colorType = bytes[25]
    const validDepths: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
    if (!validDepths[colorType]?.includes(bitDepth) || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] > 1) {
      throw new UnreadableFigImage('FIG 嵌入 PNG IHDR 参数无效')
    }
    if (bitDepth === 16 && !colorManaged) {
      throw new UnreadableFigImage(
        'High-precision bitmap requires a color-managed document; source bytes retained',
        '16-bit PNG: High-precision bitmap requires a color-managed document',
      )
    }
    mime = 'image/png'
  }
  // 2. JPEG (FF D8 FF + SOF marker)
  else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let at = 2
    let found = false
    while (at + 4 <= bytes.length) {
      while (at < bytes.length && bytes[at] !== 0xff) at++
      while (at < bytes.length && bytes[at] === 0xff) at++
      if (at >= bytes.length) break
      const marker = bytes[at++]
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
      if (at + 2 > bytes.length) break
      const segLen = view.getUint16(at, false)
      if (segLen < 2 || at + segLen > bytes.length) break
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        if (segLen < 7) throw new UnreadableFigImage('FIG 嵌入 JPEG SOF 段截断')
        const precision = bytes[at + 2]
        if (precision > 8 && !colorManaged) {
          throw new UnreadableFigImage(
            'High-precision bitmap requires a color-managed document; source bytes retained',
            'High-precision JPEG bitmap requires a color-managed document',
          )
        }
        height = view.getUint16(at + 3, false)
        width = view.getUint16(at + 5, false)
        found = true
        break
      }
      at += segLen
    }
    if (!found) throw new UnreadableFigImage('FIG 嵌入 JPEG 缺少有效帧头')
    mime = 'image/jpeg'
  }
  // 3. GIF87a / GIF89a
  else if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
      (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    if (bytes.length < 13) throw new UnreadableFigImage('FIG 嵌入 GIF 图片头损坏')
    width = view.getUint16(6, true)
    height = view.getUint16(8, true)
    mime = 'image/gif'
  }
  // 4. WebP (strict RIFF....WEBP)
  else if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    if (bytes.length < 24) throw new UnreadableFigImage('FIG 嵌入 WebP 图片头损坏')
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15])
    if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      width = view.getUint16(26, true) & 0x3fff
      height = view.getUint16(28, true) & 0x3fff
    } else if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true)
      width = (bits & 0x3fff) + 1
      height = ((bits >>> 14) & 0x3fff) + 1
    } else if (chunk === 'VP8X' && bytes.length >= 30) {
      width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16))
      height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16))
    } else {
      throw new UnreadableFigImage('FIG 嵌入 WebP 块头无效')
    }
    mime = 'image/webp'
  }
  // 5. Classic single-page TIFF (II*\0 or MM\0*; rejects BigTIFF & multi-page TIFF)
  else if ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)) {
    const le = bytes[0] === 0x49
    const ifdOffset = view.getUint32(4, le)
    if (ifdOffset < 8 || ifdOffset + 2 > bytes.length) throw new UnreadableFigImage('FIG 嵌入 TIFF IFD 偏移无效')
    const entryCount = view.getUint16(ifdOffset, le)
    const nextIfdPos = ifdOffset + 2 + entryCount * 12
    if (entryCount === 0 || nextIfdPos + 4 > bytes.length) throw new UnreadableFigImage('FIG 嵌入 TIFF IFD 截断')
    const nextIfd = view.getUint32(nextIfdPos, le)
    if (nextIfd !== 0) throw new UnreadableFigImage('FIG 嵌入多页 TIFF 暂不支持', 'FIG 嵌入多页 TIFF 暂不支持')
    const readTagValue = (type: number, count: number, valuePos: number): number | undefined => {
      if (type === 3 && count === 1) return view.getUint16(valuePos, le)
      if (type === 4 && count === 1) return view.getUint32(valuePos, le)
      return undefined
    }
    let maxBitsPerSample = 8
    let sampleFormat = 1
    for (let i = 0; i < entryCount; i++) {
      const e = ifdOffset + 2 + i * 12
      const tag = view.getUint16(e, le)
      const type = view.getUint16(e + 2, le)
      const count = view.getUint32(e + 4, le)
      if (tag === 256) width = readTagValue(type, count, e + 8) ?? width
      else if (tag === 257) height = readTagValue(type, count, e + 8) ?? height
      else if (tag === 258) {
        if (type === 3 && count <= 2) {
          for (let j = 0; j < count; j++) maxBitsPerSample = Math.max(maxBitsPerSample, view.getUint16(e + 8 + j * 2, le))
        } else if (type === 3 && count > 2) {
          const off = view.getUint32(e + 8, le)
          if (off + count * 2 <= bytes.length) {
            for (let j = 0; j < count; j++) maxBitsPerSample = Math.max(maxBitsPerSample, view.getUint16(off + j * 2, le))
          }
        }
      } else if (tag === 339) {
        sampleFormat = readTagValue(type, count, e + 8) ?? sampleFormat
      }
    }
    if ((maxBitsPerSample > 8 || sampleFormat === 3) && !colorManaged) {
      throw new UnreadableFigImage(
        'High-precision bitmap requires a color-managed document; source bytes retained',
        'High-precision TIFF bitmap requires a color-managed document',
      )
    }
    mime = 'image/tiff'
  } else {
    throw new UnreadableFigImage('FIG 图片格式暂不支持')
  }

  assertDimensions(width, height)
  const encodedLen = 5 + mime.length + 8 + Math.ceil(bytes.length / 3) * 4
  if (encodedLen > maxEncodedBytes) {
    throw new UnreadableFigImage('Image exceeds 12 MB encoded limit', 'Image exceeds 12 MB encoded limit')
  }
  return { mime, width, height }
}

/** Native FIG paintFilter values are shader inputs, not plugin slider values.
 * In the verified native round trip, plugin contrast -0.31 is stored as -0.093;
 * applying the UI conversion again here would change the imported pixels. */
export function figImageAdjust(paint: Record<string, any>): ImageAdjust | undefined {
  const source=paint.paintFilter ?? paint.filterColorAdjust
  if (source === undefined) return
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw Error('FIG 图片调整参数无效')
  const allowed=['exposure','contrast','vibrance','temperature','tint','highlights','shadows','detail','vignette','brightness']
  for (const [key,value] of Object.entries(source)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value)>1) throw Error(`FIG 图片调整 ${key} 无效`)
    if (!allowed.includes(key) && value !== 0) throw Error(`FIG 图片调整 ${key} 尚不支持无损导入`)
  }
  const value=(key:string)=>source[key] ?? 0
  const result:ImageAdjust={
    exposure:value('exposure'),contrast:value('contrast'),color:value('vibrance'),
    temperature:value('temperature'),tint:value('tint'),highlights:value('highlights'),shadows:value('shadows'),
    highlightShadowThreshold:.5,
    ...(value('detail')!==0?{detail:value('detail')}:{}),
    ...(value('vignette')!==0?{vignette:value('vignette')}:{}),
    ...(value('brightness')!==0?{brightness:value('brightness')}:{}),
  }
  return allowed.some(key=>value(key)!==0)?result:undefined
}

const tileModes = { RECTANGULAR: 'grid', HORIZONTAL_HEXAGONAL: 'stagger_horizontal', VERTICAL_HEXAGONAL: 'stagger_vertical' } as const

function tileNumber(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined
}

/** FIG image TILE parameters. The scaled image is pinned to the fill; a
 * present `patternSpacing` vector replaces scalar `spacing`, and a missing
 * vector component is zero. Out-of-range or non-numeric values throw so the
 * caller can keep the original file. */
export function figImageTile(paint: Record<string, any>): PatternTile {
  const mode = paint.patternTileType ?? 'RECTANGULAR'
  if (!Object.hasOwn(tileModes, mode)) throw new Error(`FIG 平铺模式 ${mode} 暂不支持`)
  const align = (value: unknown, field: string) => {
    if (value === undefined || value === 'START') return 'start' as const
    if (value === 'CENTER') return 'center' as const
    if (value === 'END') return 'end' as const
    throw new Error(`FIG 平铺对齐 ${field}=${String(value)} 暂不支持；原文件未修改`)
  }
  let spacingX = 0
  let spacingY = 0
  if (paint.patternSpacing !== undefined) {
    const spacing = paint.patternSpacing
    if (!spacing || typeof spacing !== 'object' || Array.isArray(spacing))
      throw new Error('FIG 平铺间距无效；原文件未修改')
    const x = tileNumber(spacing.x ?? 0, 0, 1e7)
    const y = tileNumber(spacing.y ?? 0, 0, 1e7)
    if (x === undefined || y === undefined) throw new Error('FIG 平铺参数无效；原文件未修改')
    spacingX = x
    spacingY = y
  } else if (paint.spacing !== undefined) {
    const gap = tileNumber(paint.spacing, 0, 1e7)
    if (gap === undefined) throw new Error('FIG 平铺参数无效；原文件未修改')
    spacingX = gap
    spacingY = gap
  }
  const scale = tileNumber(paint.scale ?? 1, Number.MIN_VALUE, 1e6)
  const rotation = tileNumber(paint.rotation ?? 0, -1e6, 1e6)
  if (scale === undefined || rotation === undefined) throw new Error('FIG 平铺参数无效；原文件未修改')
  return {
    mode: tileModes[mode as keyof typeof tileModes],
    size: [0, 0],
    offset: [0, 0],
    alignment: [align(paint.horizontalAlignment, 'horizontalAlignment'), align(paint.verticalAlignment, 'verticalAlignment')],
    ...(scale !== 1 ? { scale } : {}),
    ...(rotation !== 0 ? { rotation } : {}),
    ...(spacingX !== 0 || spacingY !== 0 ? { spacing: [spacingX, spacingY] } : {}),
  }
}
