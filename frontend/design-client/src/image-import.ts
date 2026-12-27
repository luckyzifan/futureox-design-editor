import {
  EMBEDDED_RASTER_PREFIXES,
  GIF_FIRST_FRAME_RULE,
  RASTER_FILE_ACCEPT,
  RASTER_IMPORT_EXTENSION,
  RASTER_MIME_ACCEPT,
  WEBP_FIRST_FRAME_RULE,
  isGifImportFile,
} from './embedded-raster'
import { base64ToBytes } from './shared/encoding'
import { flattenPsdToPngDataUrl } from './psd-flatten'
export {
  EMBEDDED_RASTER_PREFIXES,
  GIF_FIRST_FRAME_RULE,
  RASTER_FILE_ACCEPT,
  RASTER_IMPORT_EXTENSION,
  RASTER_MIME_ACCEPT,
  WEBP_FIRST_FRAME_RULE,
  isGifImportFile,
}

const PSD_MIME = 'image/vnd.adobe.photoshop'
const AI_MIME = 'application/illustrator'
const STILL_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/avif', AI_MIME])
const TRUSTED_MIME = new Set(['image/gif', 'image/tiff', 'image/heic'])
const EXTENSION_MIME: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heic',
  avif: 'image/avif',
  psd: PSD_MIME,
  ai: AI_MIME,
}

export function rasterMimeFromName(name: string): string | null {
  if (typeof name !== 'string' || !name) return null
  const extension = /\.([^.]+)$/.exec(name)?.[1].toLowerCase()
  return extension ? EXTENSION_MIME[extension] ?? null : null
}

export type RasterAdmissionColorSettings = {
  readonly documentSpace: string
  readonly compositingSpace?: string | null
  readonly referenceWhiteNits?: number
  readonly peakLuminanceNits?: number
}

/** Preserve the original encoded asset. Import admission must never silently
 * resize, canvas-reencode, remove color metadata or introduce a lossy format.
 * Real PNG, JPEG, WebP, GIF and TIFF containers are validated through the
 * Rust/WASM kernel decoder so unsupported ICC profiles, bit depths, or EXIF
 * headers fail closed before committing to the document. The original data URI
 * is retained byte-for-byte. Resource limits are explicit errors, not quality
 * modes. */
export async function imageData(
  file: File,
  maxPixels = 16_777_216,
  colorManagement?: RasterAdmissionColorSettings | null,
): Promise<{ data: string; width: number; height: number; resized?: boolean; animation?: 'first-frame' }> {
  if (!Number.isSafeInteger(maxPixels) || maxPixels < 1 || maxPixels > 16_777_216)
    throw new Error('无效的图片像素预算')
  const mime = declaredMime(file)
  if (!mime)
    throw new Error('仅支持 PNG、JPEG、WebP、GIF、TIFF 或 HEIC 图片格式')
  if (file.size > 8 * 1024 * 1024)
    throw new Error('请使用不超过 8 MB 的 PNG、JPEG、WebP、GIF、TIFF 或 HEIC 图片')
  if (mime === PSD_MIME) {
    if (typeof (file as Blob).arrayBuffer === 'function') {
      const bytes = new Uint8Array(await file.arrayBuffer())
      return flattenPsdToPngDataUrl(bytes, maxPixels)
    }
    const raw = await readDataUrl(file)
    const comma = raw.indexOf(',')
    const bytes = comma >= 0 ? base64ToBytes(raw.slice(comma + 1)) : new Uint8Array()
    if (bytes.length >= 4 && bytes[0] === 0x38 && bytes[1] === 0x42 && bytes[2] === 0x50 && bytes[3] === 0x53)
      return flattenPsdToPngDataUrl(bytes, maxPixels)
    const data = canonicalDataUrl(raw, mime)
    if (data.length > 12 * 1024 * 1024) throw new Error('图片数据超过 12 MB 上限；未修改原图')
    const size = await browserSize(data)
    if (!Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height) || size.width < 1 || size.height < 1)
      throw new Error('图片尺寸无效')
    if (size.width * size.height > maxPixels)
      throw new Error('图片超过像素预算；为保持原图精度，未自动缩小或重新编码')
    return { data, width: size.width, height: size.height }
  }
  if (mime === 'image/avif') {
    const raw = await readDataUrl(file)
    const data = canonicalDataUrl(raw, mime)
    if (data.length > 12 * 1024 * 1024) throw new Error('图片数据超过 12 MB 上限；未修改原图')
    const image = await loadImage(data)
    const pixelWidth = image.naturalWidth, pixelHeight = image.naturalHeight
    if (!Number.isSafeInteger(pixelWidth) || !Number.isSafeInteger(pixelHeight) || pixelWidth < 1 || pixelHeight < 1)
      throw new Error('图片尺寸无效')
    if (pixelWidth * pixelHeight > maxPixels)
      throw new Error('图片超过像素预算；为保持原图精度，未自动缩小或重新编码')
    const png = await avifToPngDataUrl(image, pixelWidth, pixelHeight)
    return { data: png ?? data, width: pixelWidth, height: pixelHeight }
  }
  const raw = await readDataUrl(file)
  if (raw.length > 12 * 1024 * 1024) throw new Error('图片数据超过 12 MB 上限；未修改原图')
  const data = canonicalDataUrl(raw, mime)
  if (data.length > 12 * 1024 * 1024) throw new Error('图片数据超过 12 MB 上限；未修改原图')
  let size: { width: number; height: number }
  if (TRUSTED_MIME.has(mime) || hasKnownStillRasterMagic(data)) {
    size = await trustedRasterSize(data, colorManagement)
  } else {
    size = await browserSize(data)
  }
  const { width: pixelWidth, height: pixelHeight } = size
  if (!Number.isSafeInteger(pixelWidth) || !Number.isSafeInteger(pixelHeight) || pixelWidth < 1 || pixelHeight < 1)
    throw new Error('图片尺寸无效')
  if (pixelWidth * pixelHeight > maxPixels)
    throw new Error('图片超过像素预算；为保持原图精度，未自动缩小或重新编码')
  const density = mime === 'image/png' ? readPngDensityScaleFromDataUrl(data) : null
  const width = density && density.x > 1 ? Math.max(1, pixelWidth / density.x) : pixelWidth
  const height = density && density.y > 1 ? Math.max(1, pixelHeight / density.y) : pixelHeight
  const animated = mime === 'image/gif' || (mime === 'image/webp' && animatedWebpFrameCount(data) > 1)
  return animated
    ? { data, width, height, animation: 'first-frame' }
    : { data, width, height }
}

/** Count ANMF frame chunks in a WebP data URL without decoding pixels.
 * Returns 0 for non-WebP or malformed/truncated containers so admission keeps
 * failing closed in its existing decoder path. */
export function animatedWebpFrameCount(data: string): number {
  const comma = data.indexOf(',')
  if (comma < 0 || !data.slice(0, comma).includes('base64')) return 0
  const payload = data.slice(comma + 1)
  // 32 base64 characters decode to the 24-byte RIFF header + first chunk header.
  // Simple VP8/VP8L files and VP8X without the animation flag cannot carry ANMF.
  const head = decodeBase64Bytes(payload.slice(0, 32))
  if (!head || head.length < 12) return 0
  if (
    head[0] !== 0x52 || head[1] !== 0x49 || head[2] !== 0x46 || head[3] !== 0x46 ||
    head[8] !== 0x57 || head[9] !== 0x45 || head[10] !== 0x42 || head[11] !== 0x50
  ) return 0
  if (head.length >= 24) {
    const extended = head[12] === 0x56 && head[13] === 0x50 && head[14] === 0x38 && head[15] === 0x58
    if (!extended || (head[20] & 0x02) === 0) return 0
  }
  const bytes = decodeBase64Bytes(payload)
  if (!bytes || bytes.length < 12) return 0
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 12
  let frames = 0
  while (offset + 8 <= bytes.length) {
    const start = offset
    const size = view.getUint32(start + 4, true)
    const payload = start + 8
    if (payload + size > bytes.length) break
    if (
      bytes[start] === 0x41 && bytes[start + 1] === 0x4e &&
      bytes[start + 2] === 0x4d && bytes[start + 3] === 0x46
    ) {
      frames++
      if (frames > 1) return frames
    }
    offset = payload + size + (size & 1)
  }
  return frames
}

/** True when the base64 payload begins with a real PNG, JPEG, or WebP file signature. */
export function hasKnownStillRasterMagic(data: string): boolean {
  const comma = data.indexOf(',')
  if (comma < 0) return false
  let head = ''
  for (let i = comma + 1; i < data.length && head.length < 24; i++) {
    const ch = data[i]
    if (!/\s/.test(ch)) head += ch
  }
  const usable = head.length - (head.length % 4)
  if (usable < 4) return false
  try {
    const raw = atob(head.slice(0, usable))
    if (raw.length >= 2 && raw.charCodeAt(0) === 0xff && raw.charCodeAt(1) === 0xd8) return true
    if (
      raw.length >= 8 &&
      raw.charCodeAt(0) === 0x89 &&
      raw.charCodeAt(1) === 0x50 &&
      raw.charCodeAt(2) === 0x4e &&
      raw.charCodeAt(3) === 0x47 &&
      raw.charCodeAt(4) === 0x0d &&
      raw.charCodeAt(5) === 0x0a &&
      raw.charCodeAt(6) === 0x1a &&
      raw.charCodeAt(7) === 0x0a
    ) {
      return true
    }
    if (
      raw.length >= 12 &&
      raw.slice(0, 4) === 'RIFF' &&
      raw.slice(8, 12) === 'WEBP'
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}

export async function admitRasterDataUrl(
  data: string,
  colorManagement?: RasterAdmissionColorSettings | null,
): Promise<{ width: number; height: number }> {
  return trustedRasterSize(data, colorManagement)
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const PNG_PHYS_MAX_DPI = 72 * 128
const PNG_HEADER_PREFIX_BASE64_CHARS = 349_524 // ~256 KiB decoded prefix, always multiple of 4

function pngPpuToScale(ppu: number): number {
  if (!Number.isFinite(ppu) || ppu <= 0) return 1
  const dpi = Math.round(ppu * 0.0254)
  // 72 DPI (1x) and 96 DPI (standard desktop/web 1x) keep 1:1 placement;
  // high-DPI exports (e.g. 108/144/216/288 DPI -> 1.5x/2x/3x/4x) scale to
  // logical design dimensions while retaining full bitmap sampling (#2769).
  if (!Number.isFinite(dpi) || dpi <= 96 || dpi > PNG_PHYS_MAX_DPI) return 1
  return dpi / 72
}

function scanPngPhysChunk(bytes: Uint8Array): { found: true; scale: { x: number; y: number } | null } | { found: false; truncated: boolean } {
  if (bytes.length < 8) return { found: false, truncated: false }
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIGNATURE[i]) return { found: false, truncated: false }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  for (let chunks = 0; chunks < 256 && offset + 12 <= bytes.length; chunks++) {
    const length = view.getUint32(offset, false)
    const c0 = bytes[offset + 4], c1 = bytes[offset + 5], c2 = bytes[offset + 6], c3 = bytes[offset + 7]
    const next = offset + 12 + length
    // IDAT / IEND end the pre-image-data metadata section where pHYs may appear.
    if (
      (c0 === 0x49 && c1 === 0x44 && c2 === 0x41 && c3 === 0x54) ||
      (c0 === 0x49 && c1 === 0x45 && c2 === 0x4e && c3 === 0x44)
    ) {
      return { found: false, truncated: false }
    }
    if (next > bytes.length) return { found: false, truncated: true }
    // pHYs = 0x70 0x48 0x59 0x73, always 9 bytes: ppuX (u32 BE), ppuY (u32 BE), unit (u8)
    if (c0 === 0x70 && c1 === 0x48 && c2 === 0x59 && c3 === 0x73) {
      if (length !== 9) return { found: true, scale: null }
      const unit = bytes[offset + 16]
      if (unit !== 1) return { found: true, scale: null }
      const x = pngPpuToScale(view.getUint32(offset + 8, false))
      const y = pngPpuToScale(view.getUint32(offset + 12, false))
      // Ignore asymmetric/non-square pHYs density so anomalous metadata never
      // distorts the image's natural pixel aspect ratio on import.
      return { found: true, scale: x > 1 && x === y ? { x, y } : null }
    }
    offset = next
  }
  return { found: false, truncated: offset + 12 > bytes.length }
}

/** Parse PNG `pHYs` physical pixel density (meters) into logical placement scale.
 * Returns null when absent, unknown unit, non-square density, or baseline 72/96 DPI. */
export function readPngDensityScale(bytes: Uint8Array): { x: number; y: number } | null {
  const result = scanPngPhysChunk(bytes)
  return result.found ? result.scale : null
}

function decodeBase64Bytes(base64: string): Uint8Array | null {
  try {
    return base64ToBytes(base64)
  } catch {
    return null
  }
}

export function readPngDensityScaleFromDataUrl(dataUrl: string): { x: number; y: number } | null {
  if (!dataUrl.startsWith('data:image/png;base64,')) return null
  const base64 = dataUrl.slice('data:image/png;base64,'.length)
  if (!base64) return null
  const prefixLength = base64.length > PNG_HEADER_PREFIX_BASE64_CHARS
    ? PNG_HEADER_PREFIX_BASE64_CHARS - (PNG_HEADER_PREFIX_BASE64_CHARS % 4)
    : base64.length
  const prefixBytes = decodeBase64Bytes(base64.slice(0, prefixLength))
  if (!prefixBytes) return null
  const first = scanPngPhysChunk(prefixBytes)
  if (first.found) return first.scale
  if (!first.truncated || prefixLength === base64.length) return null
  const fullBytes = decodeBase64Bytes(base64)
  return fullBytes ? readPngDensityScale(fullBytes) : null
}

function declaredMime(file: File): string | null {
  if (file.type === 'image/x-tiff') return 'image/tiff'
  if (file.type === 'image/x-png') return 'image/png'
  if (file.type === 'image/jpg') return 'image/jpeg'
  if (file.type === 'image/heif') return 'image/heic'
  if (file.type === PSD_MIME || file.type === 'image/x-psd') return PSD_MIME
  if (file.type === 'application/pdf') return AI_MIME
  if (file.type === 'application/postscript') return AI_MIME
  if (STILL_MIME.has(file.type) || TRUSTED_MIME.has(file.type)) return file.type
  if (file.type && file.type !== 'application/octet-stream') return null
  return rasterMimeFromName(file.name)
}

async function avifToPngDataUrl(image: HTMLImageElement, width: number, height: number): Promise<string | null> {
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return null
  try {
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(width, height)
      const context = canvas.getContext('2d')
      if (context) {
        context.drawImage(image, 0, 0)
        const blob = await canvas.convertToBlob({ type: 'image/png' })
        const buffer = new Uint8Array(await blob.arrayBuffer())
        let binary = ''
        for (let index = 0; index < buffer.length; index += 32768)
          binary += String.fromCharCode(...buffer.subarray(index, index + 32768))
        return `data:image/png;base64,${btoa(binary)}`
      }
    }
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) return null
      context.drawImage(image, 0, 0)
      const converted = canvas.toDataURL('image/png')
      return converted.startsWith('data:image/png;base64,') ? converted : null
    }
  } catch {
    return null
  }
  return null
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string'
      ? resolve(reader.result) : reject(new Error('图片读取结果无效'))
    reader.onerror = () => reject(reader.error || new Error('图片读取失败'))
    reader.onabort = () => reject(new Error('图片读取已取消'))
    reader.readAsDataURL(file)
  })
}

function canonicalDataUrl(data: string, mime: string): string {
  const comma = data.indexOf(',')
  const header = comma >= 0 ? data.slice(0, comma) : ''
  if (comma < 0 || !header.includes('base64')) throw new Error('图片读取结果无效')
  const prefix = `data:${mime};base64,`
  if (data.startsWith(prefix)) return data
  if (mime === 'image/gif' || mime === 'image/tiff' || mime === 'image/heic' || mime === 'image/avif' || mime === PSD_MIME || mime === AI_MIME) return prefix + data.slice(comma + 1)
  if (!EMBEDDED_RASTER_PREFIXES.some(known => data.startsWith(known))) return prefix + data.slice(comma + 1)
  return data
}

async function loadImage(data: string): Promise<HTMLImageElement> {
  const image = new Image()
  image.src = data
  await image.decode()
  return image
}

async function browserSize(data: string): Promise<{ width: number; height: number }> {
  const image = await loadImage(data)
  return { width: image.naturalWidth, height: image.naturalHeight }
}

export type TiffPageInfo = { index: number; width: number; height: number }
export type ExtractedTiffPage = { index: number; width: number; height: number; data: string }

const MAX_MULTIPAGE_TIFF_FILE_BYTES = 24 * 1024 * 1024
const MAX_MULTIPAGE_TIFF_DATA_CHARS = 32 * 1024 * 1024

async function tiffFileToDataUrl(fileOrData: File | string): Promise<string> {
  if (typeof fileOrData === 'string') {
    if (fileOrData.length > MAX_MULTIPAGE_TIFF_DATA_CHARS) throw new Error('多页 TIFF 数据超过 32 MB 上限')
    if (!fileOrData.startsWith('data:image/tiff;base64,')) throw new Error('请选择 TIFF 图片文件')
    return fileOrData
  }
  if (declaredMime(fileOrData) !== 'image/tiff') {
    throw new Error('请选择 TIFF 图片文件')
  }
  if (fileOrData.size > MAX_MULTIPAGE_TIFF_FILE_BYTES) {
    throw new Error('多页 TIFF 文件超过 24 MB 上限')
  }
  const raw = await readDataUrl(fileOrData)
  const data = canonicalDataUrl(raw, 'image/tiff')
  if (data.length > MAX_MULTIPAGE_TIFF_DATA_CHARS) {
    throw new Error('多页 TIFF 数据超过 32 MB 上限')
  }
  return data
}

/** Inspect all pages of a classic (single- or multi-page) TIFF without decoding pixels (#3150). */
export async function inspectTiffPages(fileOrData: File | string): Promise<TiffPageInfo[]> {
  const data = await tiffFileToDataUrl(fileOrData)
  const { inspect_tiff_pages_json } = await import('./generated/design-kernel/design_kernel.js')
  try {
    const parsed = JSON.parse(inspect_tiff_pages_json(data)) as unknown
    if (!Array.isArray(parsed) || !parsed.length) throw new Error('TIFF 不包含可读页面')
    return parsed as TiffPageInfo[]
  } catch (error) {
    const message = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error)
    throw new Error(message || 'TIFF 页面解析失败')
  }
}

/** Preserve the first row's center and allocate each subsequent row below
 * the full previous page envelope, even when TIFF files differ in height. */
export function createTiffRowCascade() {
  let bottom: number | undefined
  return (anchor: { x: number; y: number }, height: number) => {
    if (!Number.isFinite(height) || height < 0) {
      throw new Error('无效的 TIFF 页面高度')
    }
    if (!Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) {
      throw new Error('无效的 TIFF 布局坐标')
    }
    const y = bottom === undefined ? anchor.y : bottom + 24 + height / 2
    const nextBottom = y + height / 2
    if (!Number.isFinite(y) || !Number.isFinite(nextBottom)) {
      throw new Error('无效的 TIFF 布局坐标')
    }
    bottom = nextBottom
    return { x: anchor.x, y }
  }
}

/** Check whether a File is a multi-page classic TIFF (> 1 page). Returns null for non-TIFF or single-page TIFFs. */
export async function inspectMultiPageTiffFile(
  file: File,
): Promise<{ data: string; pages: TiffPageInfo[] } | null> {
  if (declaredMime(file) !== 'image/tiff') return null
  const data = await tiffFileToDataUrl(file)
  const pages = await inspectTiffPages(data)
  return pages.length > 1 ? { data, pages } : null
}

/** Extract selected pages from a classic TIFF into lossless standalone PNG data URIs (#3150). */
export async function extractTiffPages(
  fileOrData: File | string,
  pageIndices: readonly number[],
  maxPixels = 16_777_216,
  colorManagement?: RasterAdmissionColorSettings | null,
): Promise<ExtractedTiffPage[]> {
  if (!Number.isSafeInteger(maxPixels) || maxPixels < 1 || maxPixels > 16_777_216) {
    throw new Error('无效的图片像素预算')
  }
  if (!Array.isArray(pageIndices) || !pageIndices.length) {
    throw new Error('请至少选择一个 TIFF 页面')
  }
  for (const idx of pageIndices) {
    if (!Number.isSafeInteger(idx) || idx < 0 || idx > 0xffff_ffff) {
      throw new Error('无效的 TIFF 页面索引')
    }
  }
  const unique = [...new Set(pageIndices)]
  const data = await tiffFileToDataUrl(fileOrData)
  const { extract_tiff_page_json } = await import('./generated/design-kernel/design_kernel.js')
  const cmJson = colorManagement ? JSON.stringify(colorManagement) : undefined
  const extracted: ExtractedTiffPage[] = []
  for (const pageIndex of unique) {
    try {
      const page = JSON.parse(extract_tiff_page_json(data, pageIndex, cmJson)) as ExtractedTiffPage
      if (!Number.isSafeInteger(page.width) || !Number.isSafeInteger(page.height) || page.width < 1 || page.height < 1) {
        throw new Error('TIFF 页面尺寸无效')
      }
      if (page.width * page.height > maxPixels) {
        throw new Error('图片超过像素预算；为保持原图精度，未自动缩小或重新编码')
      }
      extracted.push(page)
    } catch (error) {
      const message = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error)
      if (message.includes('Decoded image budget exceeded') || message.includes('without loss')) {
        throw new Error('图片超过像素预算；为保持原图精度，未自动缩小或重新编码')
      }
      throw new Error(message || `TIFF 第 ${pageIndex + 1} 页解码失败`)
    }
  }
  return extracted
}

export async function trustedRasterSize(
  data: string,
  colorManagement?: RasterAdmissionColorSettings | null,
): Promise<{ width: number; height: number }> {
  const { VectorEngine } = await import('./generated/design-kernel/design_kernel.js')
  const engine = new VectorEngine()
  try {
    if (colorManagement) {
      engine.load_document(
        JSON.stringify({
          schemaVersion: 4,
          id: 'raster-admission',
          name: 'raster-admission',
          colorManagement,
          pages: [{ id: 'p', name: 'p', background: '#ffffff', children: [] }],
          nodes: {},
        }),
      )
    }
    const info = JSON.parse(engine.image_info(data)) as unknown
    if (!Array.isArray(info) || info.length < 2) throw new Error('图片尺寸无效')
    const width = info[0], height = info[1]
    if (typeof width !== 'number' || typeof height !== 'number') throw new Error('图片尺寸无效')
    return { width, height }
  } catch (error) {
    const message = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error)
    if (message.includes('Decoded image budget exceeded') || message.includes('without loss'))
      throw new Error('图片超过像素预算；为保持原图精度，未自动缩小或重新编码')
    throw new Error(message || '图片解码失败')
  } finally {
    engine.free()
  }
}
