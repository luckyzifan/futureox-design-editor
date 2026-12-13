import {
  EMBEDDED_RASTER_PREFIXES,
  GIF_FIRST_FRAME_RULE,
  RASTER_FILE_ACCEPT,
  RASTER_IMPORT_EXTENSION,
  RASTER_MIME_ACCEPT,
} from './embedded-raster'
export {
  EMBEDDED_RASTER_PREFIXES,
  GIF_FIRST_FRAME_RULE,
  RASTER_FILE_ACCEPT,
  RASTER_IMPORT_EXTENSION,
  RASTER_MIME_ACCEPT,
}

const STILL_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])
const TRUSTED_MIME = new Set(['image/gif', 'image/tiff'])
const EXTENSION_MIME: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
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
    throw new Error('仅支持 PNG、JPEG、WebP、GIF 或 TIFF 图片格式')
  if (file.size > 8 * 1024 * 1024)
    throw new Error('请使用不超过 8 MB 的 PNG、JPEG、WebP、GIF 或 TIFF 图片')
  const raw = await readDataUrl(file)
  if (raw.length > 12 * 1024 * 1024) throw new Error('图片数据超过 12 MB 上限；未修改原图')
  const data = canonicalDataUrl(raw, mime)
  if (data.length > 12 * 1024 * 1024) throw new Error('图片数据超过 12 MB 上限；未修改原图')
  let size: { width: number; height: number }
  if (TRUSTED_MIME.has(mime)) {
    size = await trustedRasterSize(data, colorManagement)
  } else {
    size = await browserSize(data)
    if (hasKnownStillRasterMagic(data)) {
      size = await trustedRasterSize(data, colorManagement)
    }
  }
  const { width, height } = size
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
    throw new Error('图片尺寸无效')
  if (width * height > maxPixels)
    throw new Error('图片超过像素预算；为保持原图精度，未自动缩小或重新编码')
  return mime === 'image/gif'
    ? { data, width, height, animation: 'first-frame' }
    : { data, width, height }
}

/** True when the base64 payload begins with a real PNG, JPEG, or WebP file signature. */
export function hasKnownStillRasterMagic(data: string): boolean {
  const comma = data.indexOf(',')
  if (comma < 0) return false
  const head = data.slice(comma + 1, comma + 25).replace(/\s+/g, '')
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

function declaredMime(file: File): string | null {
  if (file.type === 'image/x-tiff') return 'image/tiff'
  if (file.type === 'image/x-png') return 'image/png'
  if (file.type === 'image/jpg') return 'image/jpeg'
  if (STILL_MIME.has(file.type) || TRUSTED_MIME.has(file.type)) return file.type
  if (file.type && file.type !== 'application/octet-stream') return null
  return rasterMimeFromName(file.name)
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
  if (mime === 'image/gif' || mime === 'image/tiff') return prefix + data.slice(comma + 1)
  if (!EMBEDDED_RASTER_PREFIXES.some(known => data.startsWith(known))) return prefix + data.slice(comma + 1)
  return data
}

async function browserSize(data: string): Promise<{ width: number; height: number }> {
  const image = new Image()
  image.src = data
  await image.decode()
  return { width: image.naturalWidth, height: image.naturalHeight }
}

async function trustedRasterSize(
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
