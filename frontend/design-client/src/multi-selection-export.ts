import {
  fitSketchExport,
  formatLayerExportPath,
  layerExportColorOutput,
  layerPresetTarget,
  readLayerExportOptions,
  exportPdfQualityScale,
  readSketchExportAffixMode,
  readSketchExportSize,
  sketchExportScale,
  type ExportTarget,
  type SketchExportSize,
} from './export-metadata'
import { layerExportEncoder, layerExportNamingSetting } from './layer-export-choices'
import { conflictingAssetPaths } from './export-names'
import { uniqueExportPath } from './export-names'
import {
  needsCustomJpegTranscode,
  needsCustomPngTranscode,
  needsLossyWebpTranscode,
  transcodePngBlob,
} from './export-transcode'
import type { DesignDocument, ExportSetting } from './model'
import { resourceLimits } from './resource-budget'

export type MultiSelectionExportFile = { name: string; blob: Blob }

type ExportFormat = 'png' | 'svg' | 'eps' | 'jpeg' | 'webp' | 'avif' | 'pdf' | 'pdf-vector' | 'tiff' | 'heic'

type Row = {
  nodeId: string
  name: string
  setting: ExportSetting
  index: number
  encoded: ExportFormat
  target: ExportTarget
  size: SketchExportSize
  scale: number
  pixels: number
  isVector: boolean
  exportName: string
}

const MAX_BATCH_PIXELS = resourceLimits().maxRasterBatchPixels

/** Build every export file for the selected layers' presets, honoring each
 * row's format, scale, suffix, and raster options. All validation happens
 * before delivery so a partial batch never silently writes files. */
export async function buildMultiSelectionExportFiles(
  doc: DesignDocument,
  pageId: string,
  nodeIds: readonly string[],
  options: { figmaMode: boolean; encoding: 'srgb' | 'display-p3' | ''; signal?: AbortSignal },
): Promise<MultiSelectionExportFile[]> {
  if (options.signal?.aborted) throw new Error('导出已取消')
  const exportModule = await import('./export') as unknown as Record<string, unknown>
  const optionalExport = (name: string) => {
    try {
      const value = exportModule[name]
      return typeof value === 'function' ? value : undefined
    } catch { return undefined }
  }
  const exportImage = optionalExport('exportImage') as typeof import('./export').exportImage | undefined
  if (!exportImage) throw new Error('导出引擎不可用')
  const layerExportTarget = optionalExport('layerExportTarget') as typeof import('./export').layerExportTarget | undefined
  const rasterExportBounds = optionalExport('rasterExportBounds') as typeof import('./export').rasterExportBounds | undefined
  const rows: Row[] = []
  const names = new Set<string>()
  for (const nodeId of nodeIds) {
    const node = doc.nodes[nodeId]
    if (!node) throw new Error('图层不存在')
    const settings = node.exportSettings ?? []
    for (let index = 0; index < settings.length; index++) {
      const setting = settings[index]
      const encoded = layerExportEncoder(setting.format, options.figmaMode) as ExportFormat
      const size = readSketchExportSize(doc, node, index)
      if (size.value === 0) throw new Error('包含仅用于 Sketch 往返的格式或零倍率设置；请改用可执行格式和正倍率')
      const rowOpts = readLayerExportOptions(doc, node, index)
      const target = (node.kind === 'slice' || !rowOpts.contentsOnly || rowOpts.useAbsoluteBounds) && layerExportTarget
        ? layerExportTarget(doc, pageId, node, index, options.figmaMode)
        : layerPresetTarget(doc, node, setting, options.figmaMode)
      const box = rasterExportBounds
        ? rasterExportBounds(doc, pageId, target, encoded)
        : { x: 0, y: 0, width: Math.max(1, node.width), height: Math.max(1, node.height) }
      const isVector = encoded === 'svg' || encoded === 'eps' || encoded === 'pdf-vector'
      const scale = sketchExportScale(size, box)
      if (!Number.isFinite(scale) || scale <= 0) throw new Error('导出倍率必须为有效的正数')
      const pixels = isVector ? 0 : Math.ceil(Math.max(0, box.width) * scale) * Math.ceil(Math.max(0, box.height) * scale)
      if (!Number.isFinite(pixels) || pixels < 0) throw new Error('导出尺寸无效')
      const affixMode = readSketchExportAffixMode(doc, node, index)
      const naming = layerExportNamingSetting(setting, size, options.figmaMode, encoded, affixMode)
      const path = formatLayerExportPath(node.name, naming, affixMode, encoded === 'svg' && rowOpts.svgCompression === 'gzip' ? 'svgz' : undefined)
      // Figma automatically suffixes duplicate filenames. Preserve Sketch's
      // strict preset collision check before starting any raster work.
      const exportName = options.figmaMode ? uniqueExportPath(path, names) : path
      rows.push({ nodeId, name: node.name, setting, index, encoded, target, size, scale, pixels, isVector, exportName })
    }
  }
  if (!rows.length) throw new Error('所选图层没有导出预设')
  if (conflictingAssetPaths(rows.map(row => row.exportName)).size) {
    throw new Error('导出设置生成了同名文件，请填写不同后缀')
  }
  const totalPixels = rows.reduce((total, row) => total + row.pixels, 0)
  if (totalPixels > MAX_BATCH_PIXELS) throw new Error('批量导出总尺寸超过 6400 万像素，请拆分设置')
  let remaining = MAX_BATCH_PIXELS - totalPixels
  const files: MultiSelectionExportFile[] = []
  for (const row of rows) {
    if (options.signal?.aborted) throw new Error('导出已取消')
    const node = doc.nodes[row.nodeId]
    if (!node) throw new Error('图层不存在')
    const rowOpts = readLayerExportOptions(doc, node, row.index)
    const rowEncoding: 'srgb' | 'display-p3' | '' = rowOpts.colorProfile === 'DISPLAY_P3'
      ? 'display-p3' : rowOpts.colorProfile === 'SRGB' ? 'srgb' : options.encoding
    const colorOutput = layerExportColorOutput(doc, row.nodeId, rowEncoding)
    const fitted = row.isVector ? row.target : fitSketchExport(row.target, row.size, remaining + row.pixels)
    const rasterOpts = {
      jpegQuality: rowOpts.jpegQuality,
      webpLossless: rowOpts.webpLossless,
      webpQuality: rowOpts.webpQuality,
      saveForWeb: rowOpts.saveForWeb,
      interlacePng: rowOpts.interlacePng,
      progressiveJpeg: rowOpts.progressiveJpeg,
    }
    const customPng = row.encoded === 'png' && needsCustomPngTranscode(rasterOpts)
    const customJpeg = row.encoded === 'jpeg' && needsCustomJpegTranscode(rasterOpts)
    const customWebp = row.encoded === 'webp' && needsLossyWebpTranscode(rasterOpts)
    const renderFormat = (customJpeg || customWebp ? 'png' : row.encoded) as
      'svg' | 'eps' | 'png' | 'jpeg' | 'webp' | 'avif' | 'pdf' | 'pdf-vector' | 'tiff' | 'heic'
    const runOptions = {
      jpegQuality: row.encoded === 'jpeg' ? rowOpts.jpegQuality : undefined,
      svgIncludeId: row.encoded === 'svg' ? rowOpts.svgIncludeId : undefined,
      svgOutlineText: row.encoded === 'svg' ? rowOpts.svgOutlineText : undefined,
      svgSimplifyStroke: row.encoded === 'svg' ? rowOpts.svgSimplifyStroke : undefined,
      svgCompression: row.encoded === 'svg' ? rowOpts.svgCompression : undefined,
      pdfRasterScale: row.encoded === 'pdf-vector' ? exportPdfQualityScale(rowOpts.pdfQuality) : undefined,
    }
    const asset = await exportImage(doc, pageId, renderFormat, row.scale, colorOutput, options.signal, fitted, runOptions)
    let blob = asset.blob
    if (customPng || customJpeg || customWebp) {
      blob = (await transcodePngBlob(blob, row.encoded as 'png' | 'jpeg' | 'webp', row.scale, {
        ...rasterOpts,
        ...(colorOutput?.space === 'display-p3' ? { colorSpace: 'display-p3' as const } : {}),
      })).blob
    }
    if (asset.width && asset.height) remaining = Math.max(0, remaining + row.pixels - asset.width * asset.height)
    files.push({ name: row.exportName, blob })
  }
  return files
}
