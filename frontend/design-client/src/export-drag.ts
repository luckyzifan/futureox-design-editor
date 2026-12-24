import { desktopBridge } from './desktop'
import type { Editor } from './engine'
import {
  fitSketchExport,
  formatLayerExportStem,
  layerExportColorOutput,
  layerPresetTarget,
  pdfVectorIssues,
  readLayerExportOptions,
  exportPdfQualityScale,
  readSketchExportAffixMode,
  readSketchExportSize,
  sketchExportScale,
  type ExportTarget,
} from './export-metadata'
import {
  needsCustomJpegTranscode,
  needsCustomPngTranscode,
  needsLossyWebpTranscode,
  transcodePngBlob,
} from './export-transcode'
import { exportFileName, uniqueExportPath } from './export-names'
import { exportPresetsPreference } from './export-presets'
import { layerExportEncoder, layerExportNamingSetting } from './layer-export-choices'
import { bytesToDataUrl, readBlobBytes } from './shared/encoding'
import type { DesignDocument, ExportSetting } from './model'

export type DragExportFile = {
  filename: string
  bytes: Uint8Array
  mime: string
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  svgz: 'image/svg+xml',
  pdf: 'application/pdf',
  eps: 'application/postscript',
  tiff: 'image/tiff',
  heic: 'image/heic',
}

function uniqueFilename(base: string, ext: string, used: Set<string>): string {
  return uniqueExportPath(exportFileName(base || 'layer', ext || 'png'), used)
}

/** Generate export files for dragging one or more layers from the Layer List
 * to Finder/Desktop/another app (#3145):
 * - When `pdf` is true (⌥ Option drag): exports each layer as PDF.
 * - Otherwise: exports each layer using its configured export presets (honoring
 *   Save for the web, Interlace PNG, Progressive JPG, Quality), or defaults to 1× PNG. */
export async function buildLayerDragExportFiles(
  doc: DesignDocument,
  pageId: string,
  nodeIds: readonly string[],
  options: { pdf?: boolean; figmaMode?: boolean; signal?: AbortSignal } = {},
): Promise<{ files: DragExportFile[]; iconPng?: Uint8Array }> {
  const { exportImage, layerExportTarget, rasterExportBounds } = await import('./export')
  const pdf = !!options.pdf
  const figmaMode = !!options.figmaMode
  const files: DragExportFile[] = []
  const usedNames = new Set<string>()
  let iconPng: Uint8Array | undefined
  let remaining = 64_000_000

  for (const id of nodeIds) {
    if (files.length >= 16) break
    const layer = doc.nodes[id]
    if (!layer) continue
    if (pdf) {
      const target = layerPresetTarget(doc, layer, {}, figmaMode)
      const issues = pdfVectorIssues(doc, pageId, target, figmaMode)
      const fmt = issues.length ? 'pdf' : 'pdf-vector'
      const colorOutput = layerExportColorOutput(doc, layer.id, 'srgb')
      const asset = await exportImage(doc, pageId, fmt, 1, colorOutput, options.signal, target)
      const bytes = await readBlobBytes(asset.blob)
      files.push({
        filename: uniqueFilename(layer.name || 'layer', 'pdf', usedNames),
        bytes,
        mime: 'application/pdf',
      })
      continue
    }
    const defaultPreset = layer.exportSettings?.length ? undefined : exportPresetsPreference.getDefaultPreset()
    const presets: ExportSetting[] = layer.exportSettings?.length
      ? layer.exportSettings
      : defaultPreset
        ? defaultPreset.items.map((item, index) => ({
            id: `drag-default-${index}`, format: item.format as ExportSetting['format'], scale: item.scale, suffix: item.suffix,
          }))
        : [{ id: 'drag-default', format: 'png', scale: 1, suffix: '' }]
    for (let i = 0; i < presets.length; i++) {
      if (files.length >= 16) break
      const setting = presets[i]
      const settingIndex = layer.exportSettings?.findIndex(s => s.id === setting.id) ?? -1
      const format = layerExportEncoder(setting.format, figmaMode)
      const rowOpts = settingIndex >= 0 ? readLayerExportOptions(doc, layer, settingIndex) : undefined
      const target = settingIndex >= 0 && rowOpts && (layer.kind === 'slice' || !rowOpts.contentsOnly || rowOpts.useAbsoluteBounds)
        ? layerExportTarget(doc, pageId, layer, settingIndex, figmaMode)
        : layerPresetTarget(doc, layer, setting, figmaMode)
      const size = settingIndex >= 0 ? readSketchExportSize(doc, layer, settingIndex) : { unit: 'x' as const, value: setting.scale }
      if (size.value === 0) continue
      const box = rasterExportBounds(doc, pageId, target, format)
      const isVector = format === 'svg' || format === 'eps' || format === 'pdf-vector'
      const scale = sketchExportScale(size, box)
      const fitted = isVector ? target : fitSketchExport(target, size, remaining)
      const rowEnc = rowOpts?.colorProfile === 'DISPLAY_P3' ? 'display-p3' : 'srgb'
      const colorOutput = layerExportColorOutput(doc, layer.id, rowEnc)
      const rasterOpts = rowOpts ? {
        jpegQuality: rowOpts.jpegQuality,
        webpLossless: rowOpts.webpLossless,
        webpQuality: rowOpts.webpQuality,
        saveForWeb: rowOpts.saveForWeb,
        interlacePng: rowOpts.interlacePng,
        progressiveJpeg: rowOpts.progressiveJpeg,
      } : undefined
      const customPng = format === 'png' && needsCustomPngTranscode(rasterOpts)
      const customJpeg = format === 'jpeg' && needsCustomJpegTranscode(rasterOpts)
      const customWebp = format === 'webp' && needsLossyWebpTranscode(rasterOpts)
      const renderFormat = customJpeg || customWebp ? 'png' : format
      const asset = await exportImage(doc, pageId, renderFormat, scale, colorOutput, options.signal, fitted, rowOpts ? {
        jpegQuality: format === 'jpeg' ? rowOpts.jpegQuality : undefined,
        svgIncludeId: format === 'svg' ? rowOpts.svgIncludeId : undefined,
        svgOutlineText: format === 'svg' ? rowOpts.svgOutlineText : undefined,
        svgSimplifyStroke: format === 'svg' ? rowOpts.svgSimplifyStroke : undefined,
        svgCompression: format === 'svg' ? rowOpts.svgCompression : undefined,
        pdfRasterScale: format === 'pdf-vector' ? exportPdfQualityScale(rowOpts.pdfQuality) : undefined,
      } : undefined)
      let blob = asset.blob
      const svgGzip = format === 'svg' && rowOpts?.svgCompression === 'gzip'
      if (customPng || customJpeg || customWebp) {
        const transcoded = await transcodePngBlob(asset.blob, format as 'png' | 'jpeg' | 'webp', scale, {
          ...rasterOpts,
          ...(colorOutput?.space === 'display-p3' ? { colorSpace: 'display-p3' as const } : {}),
        })
        blob = transcoded.blob
      }
      const bytes = await readBlobBytes(blob)
      if (!iconPng && format === 'png') iconPng = bytes
      const ext = setting.format === 'jpeg' ? 'jpg' : setting.format === 'pdf-vector' ? 'pdf' : svgGzip ? 'svgz' : setting.format
      const affixMode = settingIndex >= 0 ? readSketchExportAffixMode(doc, layer, settingIndex) : 'suffix'
      const naming = layerExportNamingSetting(setting, size, figmaMode, format, affixMode)
      const stem = formatLayerExportStem(layer.name || 'layer', naming, affixMode)
      files.push({
        filename: uniqueFilename(stem, ext, usedNames),
        bytes,
        mime: MIME_BY_EXT[ext] ?? 'application/octet-stream',
      })
      if (asset.width && asset.height) remaining = Math.max(0, remaining - asset.width * asset.height)
    }
  }
  return { files, iconPng }
}

/** Generate a single drag-out export file for an Export Preview target (#3145). */
export async function buildPreviewDragExportFile(
  doc: DesignDocument,
  pageId: string,
  target: ExportTarget,
  options: {
    name: string
    format: 'png' | 'jpeg' | 'webp' | 'avif' | 'svg' | 'eps' | 'pdf' | 'pdf-vector' | 'tiff' | 'heic'
    scale: number
    colorOutput?: import('./color').ColorOutput
    quality?: number
    jpegMatteColor?: string
    webpLossless?: boolean
    webpQuality?: number
    saveForWeb?: boolean
    interlacePng?: boolean
    progressiveJpeg?: boolean
  },
): Promise<{ file: DragExportFile; iconPng?: Uint8Array }> {
  const { exportImage } = await import('./export')
  const format = options.format
  const rasterOpts = {
    jpegQuality: options.quality,
    jpegMatteColor: options.jpegMatteColor,
    webpLossless: options.webpLossless,
    webpQuality: options.webpQuality,
    saveForWeb: options.saveForWeb,
    interlacePng: options.interlacePng,
    progressiveJpeg: options.progressiveJpeg,
  }
  const customPng = format === 'png' && needsCustomPngTranscode(rasterOpts)
  const customJpeg = format === 'jpeg' && needsCustomJpegTranscode(rasterOpts)
  const customWebp = format === 'webp' && needsLossyWebpTranscode(rasterOpts)
  const renderFormat = customJpeg || customWebp ? 'png' : format
  const asset = await exportImage(doc, pageId, renderFormat, options.scale, options.colorOutput, undefined, target)
  let blob = asset.blob
  if (customPng || customJpeg || customWebp) {
    blob = (await transcodePngBlob(asset.blob, format as 'png' | 'jpeg' | 'webp', options.scale, {
      ...rasterOpts,
      ...(options.colorOutput?.space === 'display-p3' ? { colorSpace: 'display-p3' as const } : {}),
    })).blob
  }
  const bytes = await readBlobBytes(blob)
  const ext = format === 'jpeg' ? 'jpg' : format === 'pdf-vector' ? 'pdf' : format
  const safeName = uniqueFilename(options.name || 'export', ext, new Set())
  return {
    file: { filename: safeName, bytes, mime: MIME_BY_EXT[ext] ?? 'application/octet-stream' },
    iconPng: format === 'png' ? bytes : undefined,
  }
}

/** Deliver staged files to the Electron host's `webContents.startDrag` bridge,
 * or populate `DownloadURL` / `text/uri-list` on the HTML5 DataTransfer when
 * no desktop host bridge is available. */
export async function deliverExportDrag(
  files: readonly DragExportFile[],
  options: { iconPng?: Uint8Array; dataTransfer?: DataTransfer | null } = {},
): Promise<{ started: boolean; via: 'desktop' | 'datatransfer' | 'none'; fileCount: number }> {
  if (!files.length) return { started: false, via: 'none', fileCount: 0 }
  const desktop = desktopBridge()
  if (desktop?.startExportDrag) {
    const result = await desktop.startExportDrag({
      files: files.map(f => ({ filename: f.filename, bytes: f.bytes })),
      ...(options.iconPng ? { iconPng: options.iconPng } : {}),
    })
    if (result.status === 'ok') {
      return { started: true, via: 'desktop', fileCount: result.fileCount }
    }
    throw new Error(result.status === 'cancelled' ? '拖出导出已取消' : result.message)
  }
  if (options.dataTransfer) {
    const first = files[0]
    const dataUrl = bytesToDataUrl(first.bytes, first.mime)
    try {
      options.dataTransfer.setData('DownloadURL', `${first.mime}:${first.filename}:${dataUrl}`)
      options.dataTransfer.setData('text/uri-list', dataUrl)
      options.dataTransfer.effectAllowed = 'copy'
      return { started: true, via: 'datatransfer', fileCount: 1 }
    } catch {
      return { started: false, via: 'none', fileCount: 0 }
    }
  }
  return { started: false, via: 'none', fileCount: 0 }
}

/** High-level helper used by Layer List drag-out handlers (#3145). */
export async function startLayerDragOut(
  editor: Editor,
  nodeIds: readonly string[],
  options: { pdf?: boolean; figmaMode?: boolean; dataTransfer?: DataTransfer | null } = {},
) {
  const { files, iconPng } = await buildLayerDragExportFiles(
    editor.state.doc,
    editor.state.page,
    nodeIds,
    { pdf: options.pdf, figmaMode: options.figmaMode },
  )
  return await deliverExportDrag(files, { iconPng, dataTransfer: options.dataTransfer })
}
