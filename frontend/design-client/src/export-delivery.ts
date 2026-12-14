import { desktopBridge } from './desktop'
import { download } from './persistence'

export type ExportFileFilter = { name: string; extensions: string[] }

export type SingleExportDelivery =
  | { status: 'ok'; saved: true; displayName: string; usedNativeDialog: boolean; revealToken?: string }
  | { status: 'cancelled'; saved: false; cancelled: true }
  | { status: 'error'; saved: false; message: string }

export type MultiExportDelivery =
  | { status: 'ok'; saved: true; savedCount: number; directoryName: string; files: string[]; revealToken?: string }
  | { status: 'cancelled'; saved: false; cancelled: true }
  | { status: 'error'; saved: false; message: string }

export type SaveExportOptions = { title?: string; locale?: 'zh-CN' | 'en'; objectUrl?: string } | 'zh-CN' | 'en'

const FILTER_LABELS: Record<string, readonly [string, string]> = {
  png: ['PNG 图像', 'PNG Image'],
  jpg: ['JPEG 图像', 'JPEG Image'],
  jpeg: ['JPEG 图像', 'JPEG Image'],
  webp: ['WebP 图像', 'WebP Image'],
  svg: ['SVG 矢量图', 'SVG Vector'],
  svgz: ['SVGZ 压缩矢量图', 'SVGZ Compressed Vector'],
  pdf: ['PDF 文档', 'PDF Document'],
  tiff: ['TIFF 图像', 'TIFF Image'],
  tif: ['TIFF 图像', 'TIFF Image'],
  heic: ['HEIC 图像', 'HEIC Image'],
  fig: ['Figma 文件', 'Figma File'],
  sketch: ['Sketch 文件', 'Sketch File'],
  html: ['HTML 文件', 'HTML File'],
  css: ['CSS 样式表', 'CSS Stylesheet'],
  zip: ['ZIP 压缩包', 'ZIP Archive'],
}

export function exportFiltersForFilename(name: string, locale: 'zh-CN' | 'en' = 'zh-CN'): ExportFileFilter[] {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : 'png'
  const pair = FILTER_LABELS[ext]
  const label = pair ? pair[locale === 'en' ? 1 : 0] : (locale === 'en' ? 'Design Export' : '设计导出文件')
  if (ext === 'jpg' || ext === 'jpeg') return [{ name: label, extensions: ['jpg', 'jpeg'] }]
  if (ext === 'tif' || ext === 'tiff') return [{ name: label, extensions: ['tiff', 'tif'] }]
  return [{ name: label, extensions: [ext] }]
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

/** Saves one exported file. On Electron desktop this always invokes the host-validated
 * native Save dialog and atomic writer — never silently dropping into Downloads.
 * On the web it falls back cleanly to browser `<a download>`. */
export async function saveSingleExport(
  defaultName: string,
  blob: Blob,
  options?: SaveExportOptions,
): Promise<SingleExportDelivery> {
  const locale = typeof options === 'string' ? options : (options?.locale ?? 'zh-CN')
  const desktop = desktopBridge()
  if (desktop?.saveExportFile) {
    try {
      const bytes = await readBlobBytes(blob)
      const result = await desktop.saveExportFile({
        defaultName,
        bytes,
        filters: exportFiltersForFilename(defaultName, locale),
      })
      if (result.status === 'cancelled') return { status: 'cancelled', saved: false, cancelled: true }
      if (result.status !== 'ok') return { status: 'error', saved: false, message: result.message }
      return {
        status: 'ok',
        saved: true,
        displayName: result.displayName,
        usedNativeDialog: true,
        revealToken: result.revealToken,
      }
    } catch (error) {
      return { status: 'error', saved: false, message: error instanceof Error ? error.message : String(error) }
    }
  }
  const existingUrl = typeof options === 'object' ? options?.objectUrl : undefined
  if (existingUrl && typeof document !== 'undefined') {
    const a = document.createElement('a')
    a.href = existingUrl
    a.download = defaultName
    a.click()
  } else {
    download(defaultName, blob)
  }
  return { status: 'ok', saved: true, displayName: defaultName, usedNativeDialog: false }
}

/** Saves multiple exported files. On Electron desktop this opens one native folder
 * picker and writes every file atomically after host path validation. On the web it
 * downloads each file cleanly. */
export async function saveMultipleExports(
  files: ReadonlyArray<{ relativeName?: string; name?: string; blob: Blob }>,
  options: { title?: string; locale?: 'zh-CN' | 'en' } = {},
): Promise<MultiExportDelivery> {
  if (!files.length) {
    return {
      status: 'error',
      saved: false,
      message: options.locale === 'en' ? 'No files to export.' : '没有可保存的文件。',
    }
  }
  const normalized = files.map(item => ({
    relativeName: item.relativeName ?? item.name ?? 'export.png',
    blob: item.blob,
  }))
  const desktop = desktopBridge()
  if (desktop?.saveExportFolder) {
    try {
      const payload = await Promise.all(
        normalized.map(async item => ({
          relativeName: item.relativeName,
          bytes: await readBlobBytes(item.blob),
        })),
      )
      const result = await desktop.saveExportFolder({
        files: payload,
        title: options.title,
      })
      if (result.status === 'cancelled') return { status: 'cancelled', saved: false, cancelled: true }
      if (result.status !== 'ok') return { status: 'error', saved: false, message: result.message }
      return {
        status: 'ok',
        saved: true,
        savedCount: result.count,
        directoryName: result.directoryName,
        files: result.files,
        revealToken: result.revealToken,
      }
    } catch (error) {
      return { status: 'error', saved: false, message: error instanceof Error ? error.message : String(error) }
    }
  }
  for (const item of normalized) download(item.relativeName, item.blob)
  return {
    status: 'ok',
    saved: true,
    savedCount: normalized.length,
    directoryName: '',
    files: normalized.map(item => item.relativeName),
  }
}

export async function revealSavedExport(token: string): Promise<boolean> {
  const desktop = desktopBridge()
  if (!desktop?.revealExport || !token) return false
  const result = await desktop.revealExport({ token })
  return result.status === 'ok'
}
