import { emptySystem } from './design-system'
import { snapshotParent, snapshotParents } from './page-edit-scope'
import { scene, worldMatrix, apply, bounds, boxPoints, intersectBounds, type SceneEntry } from './geometry'
import { stablePixelEdge } from './commands/affine'
import { kernelSpatialDocument, kernelTextLayout } from './kernel/picking'
import { defaultLayerExportSetting, maskChild, uid, type DesignDocument, type DesignNode, type Bounds, type ExportSetting, type Matrix } from './model'
import {
  assetPathSegments,
  filename,
  MAX_ASSET_PATH_LENGTH,
  MAX_EXPORT_FILENAME_LENGTH,
  MAX_EXPORT_STEM_LENGTH,
  stripExportExtension,
  truncateExportStem,
  truncateUtf8,
  utf8ByteLength,
} from './export-names'
import type { ColorOutput } from './color'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { rectangularGradientBorder } from './stroke-profile'
import { figReceipt } from './fig-document'
import { immutableDocument } from './immutable-document'
import { resourceLimits } from './resource-budget'
import {
  readSliceIncludedLayerIds,
  readSliceLayerMode,
  resolveSliceIncludedNodeIds,
  setSliceIncludedLayerIds,
  setSliceLayerMode,
  type SketchSliceLayerMode,
} from './slice-export-layers'

export { defaultLayerExportSetting } from './model'
export {
  readSliceIncludedLayerIds,
  readSliceLayerMode,
  resolveSliceIncludedNodeIds,
  setSliceIncludedLayerIds,
  setSliceLayerMode,
  type SketchSliceLayerMode,
} from './slice-export-layers'
export type SketchExportSize = { unit: 'x' | 'w' | 'h'; value: number }
export type FitTrimmed = { axis: 'width' | 'height'; remainingPixels: number }

export type ExportTarget = (
  | { kind: 'page'; padding?: number; includePageBackground?: boolean }
  | { kind: 'selection'; nodeIds: string[]; bounds?: Bounds; boundsMode?: 'layer-box' | 'text-ink'; localAxes?: boolean; trimTransparentPixels?: boolean; clipAncestors?: boolean }
  | {
      kind: 'slice'
      bounds: Bounds
      transform?: Matrix
      trimTransparentPixels?: boolean
      includePageBackground?: boolean
      exportGroupContentsOnly?: boolean
      groupNodeId?: string
      includedLayerIds?: string[]
      backgroundColor?: string
    }
) & { fitTrimmed?: FitTrimmed; transparentBackground?: boolean }

export type ExportAffixMode = 'suffix' | 'prefix'
export type SketchExportPresetId = 'ios' | 'android' | 'web'

type SketchExportFormatEntry = {
  index: number
  fields: Record<string, unknown>
}

export const SKETCH_EXPORT_PRESETS: Record<
  SketchExportPresetId,
  readonly { scale: number; format: ExportSetting['format']; suffix: string; mode: ExportAffixMode }[]
> = {
  ios: [
    { scale: 1, format: 'png', suffix: '', mode: 'suffix' },
    { scale: 2, format: 'png', suffix: '@2x', mode: 'suffix' },
    { scale: 3, format: 'png', suffix: '@3x', mode: 'suffix' },
  ],
  android: [
    { scale: 1, format: 'png', suffix: 'mdpi/', mode: 'prefix' },
    { scale: 1.5, format: 'png', suffix: 'hdpi/', mode: 'prefix' },
    { scale: 2, format: 'png', suffix: 'xhdpi/', mode: 'prefix' },
    { scale: 3, format: 'png', suffix: 'xxhdpi/', mode: 'prefix' },
    { scale: 4, format: 'png', suffix: 'xxxhdpi/', mode: 'prefix' },
  ],
  web: [
    { scale: 1, format: 'png', suffix: '', mode: 'suffix' },
    { scale: 2, format: 'png', suffix: '@2x', mode: 'suffix' },
  ],
}

function readNodeMetadataBindings(doc: DesignDocument, nodeId: string): Record<string, unknown> | undefined {
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, unknown> }> | undefined
  return metadata?.[nodeId]?.bindings
}

function parseSketchExportFormatEntries(doc: DesignDocument, node: DesignNode): SketchExportFormatEntry[] {
  const raw = node.bindings?.sketchExportFormatFields ?? readNodeMetadataBindings(doc, node.id)?.sketchExportFormatFields
  if (typeof raw !== 'string') return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap(entry => {
      if (!entry || typeof entry !== 'object') return []
      const record = entry as { index?: unknown; fields?: unknown }
      if (typeof record.index !== 'number' || !Number.isInteger(record.index) || record.index < 0) return []
      if (!record.fields || typeof record.fields !== 'object' || Array.isArray(record.fields)) return []
      return [{ index: record.index, fields: { ...(record.fields as Record<string, unknown>) } }]
    })
  } catch {
    return []
  }
}

function writeNodeMetadataBinding(doc: DesignDocument, node: DesignNode, key: string, value: string | undefined) {
  if (node.bindings) {
    delete node.bindings[key]
    if (!Object.keys(node.bindings).length) delete node.bindings
  }
  if (value === undefined) {
    const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
      Record<string, { bindings?: Record<string, unknown> }> | undefined
    if (metadata?.[node.id]?.bindings) {
      delete metadata[node.id].bindings![key]
      if (!Object.keys(metadata[node.id].bindings!).length) delete metadata[node.id].bindings
      if (!Object.keys(metadata[node.id]).length) delete metadata[node.id]
    }
    return
  }
  const system = (doc.designSystem ??= emptySystem())
  const containers = (system.sketchContainers ??= {})
  const nodeMetadata = (containers.nodeMetadata ??= {}) as Record<string, { bindings?: Record<string, string> }>
  const entry = (nodeMetadata[node.id] ??= {})
  entry.bindings = { ...entry.bindings, [key]: value }
  if (doc.schemaVersion < 4) doc.schemaVersion = 4
}

function commitSketchExportFormatEntries(doc: DesignDocument, node: DesignNode, entries: SketchExportFormatEntry[]) {
  const cleaned = entries
    .filter(entry => Object.keys(entry.fields).length > 0)
    .sort((a, b) => a.index - b.index)
  writeNodeMetadataBinding(doc, node, 'sketchExportFormatFields', cleaned.length > 0 ? JSON.stringify(cleaned) : undefined)
}

export function readSketchExportSize(doc: DesignDocument, node: DesignNode, index: number): SketchExportSize {
  const scale = node.exportSettings?.[index]?.scale ?? 1
  if (scale === 0) {
    const fields = parseSketchExportFormatEntries(doc, node).find(entry => entry.index === index)?.fields
    const unit = fields?.visibleScaleType === 1 ? 'w' : fields?.visibleScaleType === 2 ? 'h' : undefined
    const value = fields?.absoluteSize
    if (unit && typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= resourceLimits().maxExportSide)
      return { unit, value }
  }
  return { unit: 'x', value: scale }
}

export function setSketchExportSize(doc: DesignDocument, node: DesignNode, index: number, size: SketchExportSize) {
  const setting = node.exportSettings?.[index]
  if (!setting) return
  if (size.unit !== 'x' && size.unit !== 'w' && size.unit !== 'h') {
    throw new Error('不支持的导出尺寸单位')
  }
  const maxSide = resourceLimits().maxExportSide
  if (typeof size.value !== 'number' || !Number.isFinite(size.value) || size.value <= 0) {
    throw new Error('导出尺寸必须为大于 0 的有限数值')
  }
  if (size.unit === 'x') {
    if (size.value > 128) throw new Error('导出倍率不能超过 128')
  } else if (!Number.isInteger(size.value) || size.value > maxSide) {
    throw new Error(`绝对导出尺寸必须为 1–${maxSide} 之间的整数`)
  }
  if (size.unit === 'x' && setting.scale > 0) {
    setting.scale = size.value
    return
  }
  const entries = parseSketchExportFormatEntries(doc, node)
  let entry = entries.find(item => item.index === index)
  if (!entry) {
    entry = { index, fields: {} }
    entries.push(entry)
  }
  entry.fields.absoluteSize = size.unit === 'x' ? 0 : size.value
  entry.fields.visibleScaleType = size.unit === 'x' ? 0 : size.unit === 'w' ? 1 : 2
  setting.scale = size.unit === 'x' ? size.value : 0
  commitSketchExportFormatEntries(doc, node, entries)
}

export function sketchExportScale(size: SketchExportSize, box: Bounds): number {
  if (typeof size.value !== 'number' || !Number.isFinite(size.value) || size.value <= 0) {
    throw new Error('导出尺寸必须为大于 0 的有限数值')
  }
  if (size.unit === 'x') return size.value
  const extent = size.unit === 'w' ? box.width : box.height
  if (typeof extent !== 'number' || !Number.isFinite(extent) || extent <= 0) {
    throw new Error('目标导出边界尺寸无效，无法按宽高计算倍率')
  }
  const scale = size.value / extent
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error('无法计算有效的导出倍率')
  }
  return scale
}

export function fitSketchExport(target: ExportTarget, size: SketchExportSize | undefined, remainingPixels: number): ExportTarget {
  return !size || size.unit === 'x' ? target
    : { ...target, fitTrimmed: { axis: size.unit === 'w' ? 'width' : 'height', remainingPixels } }
}

export function readSketchExportAffixMode(doc: DesignDocument, node: DesignNode, index: number): ExportAffixMode {
  const entry = parseSketchExportFormatEntries(doc, node).find(item => item.index === index)
  return entry?.fields.namingScheme === 1 ? 'prefix' : 'suffix'
}

export function setSketchExportAffixMode(doc: DesignDocument, node: DesignNode, index: number, mode: ExportAffixMode) {
  const entries = parseSketchExportFormatEntries(doc, node)
  const existing = entries.find(item => item.index === index)
  if (mode === 'prefix') {
    if (existing) existing.fields.namingScheme = 1
    else entries.push({ index, fields: { namingScheme: 1 } })
  } else if (existing) {
    delete existing.fields.namingScheme
  }
  commitSketchExportFormatEntries(doc, node, entries)
}

export type LayerExportColorProfile = 'DOCUMENT' | 'SRGB' | 'DISPLAY_P3'
export type ExportPdfQuality = 'low' | 'medium' | 'high'

/** Raster fallback resolution for vector PDF rows (1× preserves the legacy
 * exact bitmap output when vector PDF falls back). */
export function exportPdfQualityScale(quality: ExportPdfQuality): number {
  return quality === 'high' ? 2 : quality === 'medium' ? 1.5 : 1
}

export function supportsLayerRasterRegion(format: string) {
  return format === 'png' || format === 'jpeg' || format === 'jpg' ||
    format === 'webp' || format === 'avif' || format === 'tiff' || format === 'heic' ||
    format === 'pdf' || format === 'pdf-vector' || format === 'svg' || format === 'eps'
}

export type LayerExportFormatOptions = {
  contentsOnly: boolean
  /** Figma slice per-row option: include page background behind overlapping layers. Default true. */
  includePageBackground: boolean
  useAbsoluteBounds: boolean
  colorProfile: LayerExportColorProfile
  svgIncludeId: boolean
  svgOutlineText: boolean
  svgSimplifyStroke: boolean
  svgCompression: 'none' | 'gzip'
  /** Figma PDF row raster-fallback resolution. Default low (1×). */
  pdfQuality: ExportPdfQuality
  jpegQuality: number
  /** Sketch per-preset WebP lossless encoding. Default true. */
  webpLossless: boolean
  /** Sketch per-preset lossy WebP quality (1-99). Default 90. */
  webpQuality: number
  /** Sketch per-preset Save for the web (strip EXIF/ICC/metadata). Default false. */
  saveForWeb: boolean
  /** Sketch per-preset Interlace PNG (Adam7). Default false. */
  interlacePng: boolean
  /** Sketch per-preset Progressive JPG (SOF2). Default false. */
  progressiveJpeg: boolean
}

function layerExportRegionFlags(fields: Record<string, unknown> | undefined, legacyBounds = false) {
  return {
    contentsOnly: fields?.contentsOnly !== false,
    useAbsoluteBounds: typeof fields?.useAbsoluteBounds === 'boolean' ? fields.useAbsoluteBounds : legacyBounds,
  }
}

/** Snapshot all preset region flags without reparsing the same metadata per row. */
export function readLayerExportRegionFlags(doc: DesignDocument, node: DesignNode) {
  const fieldsByIndex = new Map<number, Record<string, unknown>>()
  for (const entry of parseSketchExportFormatEntries(doc, node)) {
    if (!fieldsByIndex.has(entry.index)) fieldsByIndex.set(entry.index, entry.fields)
  }
  return (node.exportSettings ?? []).map((row, index) =>
    layerExportRegionFlags(fieldsByIndex.get(index), row?.includeBoundingBox === true))
}

export function readLayerExportOptions(doc: DesignDocument, node: DesignNode, index: number): LayerExportFormatOptions {
  const fields = parseSketchExportFormatEntries(doc, node).find(entry => entry.index === index)?.fields
  const profile = fields?.colorProfile === 'SRGB' || fields?.colorProfile === 'DISPLAY_P3' ? fields.colorProfile : 'DOCUMENT'
  const rawCompression = typeof fields?.compression === 'number' && Number.isFinite(fields.compression)
    ? fields.compression : undefined
  const jpegQuality = rawCompression !== undefined
    ? Math.max(1, Math.min(100, Math.round(rawCompression <= 1 ? rawCompression * 100 : rawCompression)))
    : 100
  const rawWebpQuality = typeof fields?.webpQuality === 'number' && Number.isFinite(fields.webpQuality)
    ? fields.webpQuality : 90
  const webpQuality = Math.max(1, Math.min(99, Math.round(rawWebpQuality)))
  return {
    ...layerExportRegionFlags(fields, node.exportSettings?.[index]?.includeBoundingBox === true),
    includePageBackground: fields?.includePageBackground !== false,
    colorProfile: profile,
    svgIncludeId: fields?.svgIncludeId === true,
    svgOutlineText: fields?.svgOutlineText !== false,
    svgSimplifyStroke: fields?.svgSimplifyStroke !== false,
    svgCompression: fields?.svgCompression === 'gzip' ? 'gzip' : 'none',
    pdfQuality: fields?.pdfQuality === 'medium' || fields?.pdfQuality === 'high' ? fields.pdfQuality : 'low',
    jpegQuality,
    webpLossless: fields?.webpLossless !== false,
    webpQuality,
    saveForWeb: fields?.saveForWeb === true,
    interlacePng: fields?.interlaced === true,
    progressiveJpeg: fields?.progressive === true,
  }
}

export function setLayerExportOptions(
  doc: DesignDocument,
  node: DesignNode,
  index: number,
  patch: Partial<LayerExportFormatOptions>,
) {
  const entries = parseSketchExportFormatEntries(doc, node)
  let entry = entries.find(item => item.index === index)
  if (!entry) {
    entry = { index, fields: {} }
    entries.push(entry)
  }
  if (patch.contentsOnly !== undefined) {
    if (patch.contentsOnly) delete entry.fields.contentsOnly
    else entry.fields.contentsOnly = false
  }
  if (patch.includePageBackground !== undefined) {
    if (patch.includePageBackground) delete entry.fields.includePageBackground
    else entry.fields.includePageBackground = false
  }
  if (patch.useAbsoluteBounds !== undefined) {
    if (patch.useAbsoluteBounds) entry.fields.useAbsoluteBounds = true
    else delete entry.fields.useAbsoluteBounds
  }
  if (patch.colorProfile !== undefined) {
    if (patch.colorProfile === 'DOCUMENT') delete entry.fields.colorProfile
    else entry.fields.colorProfile = patch.colorProfile
  }
  if (patch.svgIncludeId !== undefined) {
    if (patch.svgIncludeId) entry.fields.svgIncludeId = true
    else delete entry.fields.svgIncludeId
  }
  if (patch.svgOutlineText !== undefined) {
    if (patch.svgOutlineText) delete entry.fields.svgOutlineText
    else entry.fields.svgOutlineText = false
  }
  if (patch.svgSimplifyStroke !== undefined) {
    if (patch.svgSimplifyStroke) delete entry.fields.svgSimplifyStroke
    else entry.fields.svgSimplifyStroke = false
  }
  if (patch.svgCompression !== undefined) {
    if (patch.svgCompression === 'gzip') entry.fields.svgCompression = 'gzip'
    else delete entry.fields.svgCompression
  }
  if (patch.pdfQuality !== undefined) {
    if (patch.pdfQuality === 'low') delete entry.fields.pdfQuality
    else entry.fields.pdfQuality = patch.pdfQuality
  }
  if (patch.jpegQuality !== undefined && Number.isFinite(patch.jpegQuality)) {
    const clamped = Math.max(1, Math.min(100, Math.round(patch.jpegQuality)))
    if (clamped >= 100) delete entry.fields.compression
    else entry.fields.compression = clamped / 100
  }
  if (patch.webpLossless !== undefined) {
    if (patch.webpLossless) delete entry.fields.webpLossless
    else entry.fields.webpLossless = false
  }
  if (patch.webpQuality !== undefined && Number.isFinite(patch.webpQuality)) {
    const clamped = Math.max(1, Math.min(99, Math.round(patch.webpQuality)))
    if (clamped === 90) delete entry.fields.webpQuality
    else entry.fields.webpQuality = clamped
  }
  if (patch.saveForWeb !== undefined) {
    if (patch.saveForWeb) entry.fields.saveForWeb = true
    else delete entry.fields.saveForWeb
  }
  if (patch.interlacePng !== undefined) {
    if (patch.interlacePng) entry.fields.interlaced = true
    else delete entry.fields.interlaced
  }
  if (patch.progressiveJpeg !== undefined) {
    if (patch.progressiveJpeg) entry.fields.progressive = true
    else delete entry.fields.progressive
  }
  commitSketchExportFormatEntries(doc, node, entries)
}

export function removeSketchExportFormatIndex(doc: DesignDocument, node: DesignNode, removedIndex: number) {
  const entries = parseSketchExportFormatEntries(doc, node)
    .filter(item => item.index !== removedIndex)
    .map(item => item.index > removedIndex ? { ...item, index: item.index - 1 } : item)
  commitSketchExportFormatEntries(doc, node, entries)
}

export function clearSketchExportFormatFields(doc: DesignDocument, node: DesignNode) {
  commitSketchExportFormatEntries(doc, node, [])
}

export function clearSketchExportFormats(doc: DesignDocument, node: DesignNode) {
  if (!node.exportSettings?.length) {
    clearSketchExportFormatFields(doc, node)
    return
  }
  node.exportSettings = []
  clearSketchExportFormatFields(doc, node)
}

export function applySketchExportPreset(doc: DesignDocument, node: DesignNode, presetId: SketchExportPresetId) {
  if (!Object.hasOwn(SKETCH_EXPORT_PRESETS, presetId)) {
    throw new Error('未知的 Sketch 导出预设')
  }
  const specs = SKETCH_EXPORT_PRESETS[presetId]
  node.exportSettings = specs.map(spec => ({
    id: uid(),
    format: spec.format,
    scale: spec.scale,
    suffix: spec.suffix,
  }))
  const entries: SketchExportFormatEntry[] = specs.flatMap((spec, index) =>
    spec.mode === 'prefix' ? [{ index, fields: { namingScheme: 1 } }] : [])
  commitSketchExportFormatEntries(doc, node, entries)
  if (doc.schemaVersion < 8) doc.schemaVersion = 8
}

export function isSketchFrameFillIncludedInExport(doc: DesignDocument, node: DesignNode): boolean {
  const raw = node.bindings?.sketchOmitFrameFillInExport ?? readNodeMetadataBindings(doc, node.id)?.sketchOmitFrameFillInExport
  if (raw === 'true') return false
  if (raw === 'false') return true
  return !node.graphic
}

export function setSketchFrameFillIncludedInExport(doc: DesignDocument, node: DesignNode, included: boolean) {
  writeNodeMetadataBinding(doc, node, 'sketchOmitFrameFillInExport',
    included ? (node.graphic ? 'false' : undefined) : 'true')
}

export function normalizePrefixSuffix(suffix: string): string {
  const auto = /^@(\d+(?:\.\d+)?[xwh])$/.exec(suffix.trim())
  return auto ? `${auto[1]}_` : suffix
}

export function formatLayerExportStem(
  nodeName: string,
  setting: Pick<ExportSetting, 'scale' | 'suffix'>,
  mode: ExportAffixMode = 'suffix',
): string {
  const suffix = mode === 'prefix' ? normalizePrefixSuffix(setting.suffix) : setting.suffix
  const affix = suffix || (setting.scale === 1 ? '' :
    mode === 'prefix' ? `${setting.scale}x_` : `@${setting.scale}x`)
  const name = truncateUtf8(nodeName, Math.max(0, MAX_EXPORT_STEM_LENGTH - utf8ByteLength(affix)))
    .replace(/[\ud800-\udbff]$/, '')
  return mode === 'prefix' ? `${affix}${name}` : `${name}${affix}`
}

const SCALE_DIRECTORY_SEGMENT_RE = /(?:^|[-_])(?:ldpi|mdpi|tvdpi|hdpi|xhdpi|xxhdpi|xxxhdpi)(?:$|[-_])|(?:^|[-_@])\d+(?:\.\d+)?[xwh](?:$|[-_])/i

function directoryPrefixEncodesScale(directories: readonly string[]): boolean {
  return directories.some(segment => SCALE_DIRECTORY_SEGMENT_RE.test(segment))
}

function sanitizeExportExtension(raw: string, fallback: string): string {
  const trimmed = raw.trim().replace(/^\.+/, '')
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(trimmed) ? trimmed : fallback
}

/** Structured relative export path preserving authored sketch prefix folders
 * and slash-separated layer names. Each leaf stays within the host basename
 * limit and every path stays within the host relative path limit. */
export function formatLayerExportPath(
  nodeName: string,
  setting: Pick<ExportSetting, 'format' | 'scale' | 'suffix'>,
  mode: ExportAffixMode = 'suffix',
  extensionOverride?: string,
): string {
  const defaultExtension = setting.format === 'jpeg' || setting.format === 'jpg'
    ? 'jpg' : setting.format === 'pdf-vector' ? 'pdf' : setting.format
  const extension = extensionOverride !== undefined
    ? sanitizeExportExtension(extensionOverride, defaultExtension)
    : defaultExtension
  const segments = assetPathSegments(nodeName)
  const leaf = segments.pop() ?? 'design'
  let directories = segments
  let rawLeafStem: string
  if (mode === 'prefix' && setting.suffix.includes('/')) {
    const lastSlash = setting.suffix.lastIndexOf('/')
    const leafPrefix = setting.suffix.slice(lastSlash + 1)
    const prefixDirs = assetPathSegments(setting.suffix.slice(0, lastSlash))
    directories = [...prefixDirs, ...segments]
    if (leafPrefix) {
      rawLeafStem = formatLayerExportStem(leaf, { scale: setting.scale, suffix: leafPrefix }, 'prefix')
    } else if (!directoryPrefixEncodesScale(prefixDirs) && Number.isFinite(setting.scale) && setting.scale > 0 && setting.scale !== 1) {
      rawLeafStem = formatLayerExportStem(leaf, { scale: setting.scale, suffix: '' }, 'prefix')
    } else {
      rawLeafStem = leaf
    }
  } else {
    rawLeafStem = formatLayerExportStem(leaf, setting, mode)
  }
  const directoryPrefix = directories.length ? `${directories.join('/')}/` : ''
  const leafBudget = Math.max(1, Math.min(
    MAX_EXPORT_FILENAME_LENGTH,
    MAX_ASSET_PATH_LENGTH - utf8ByteLength(directoryPrefix),
  ))
  const stemBudget = Math.max(1, leafBudget - utf8ByteLength(extension) - 1)
  const cleanStem = stripExportExtension(rawLeafStem, extension)
  const leafName = `${truncateExportStem(cleanStem, stemBudget)}.${extension}`
  return `${directoryPrefix}${leafName}`
}

export function nextLayerExportSetting(doc: DesignDocument, node: DesignNode): ExportSetting {
  const next = defaultLayerExportSetting()
  const existingScales = new Set<number>()
  const names = new Set<string>()
  for (const [index, setting] of (node.exportSettings ?? []).entries()) {
    if (setting.format !== 'png') continue
    const size = readSketchExportSize(doc, node, index)
    if (size.unit === 'x' && Number.isFinite(size.value) && size.value > 0) existingScales.add(size.value)
    const naming = size.unit === 'x' && Number.isFinite(setting.scale) ? setting : { ...setting, scale: 1 }
    names.add(filename(formatLayerExportStem(node.name, naming, readSketchExportAffixMode(doc, node, index))).normalize('NFC').toLowerCase())
  }
  let maxScale = 0
  for (const scale of existingScales) {
    if (scale <= 128 && scale > maxScale) maxScale = Math.floor(scale)
  }
  for (let offset = 0; offset < 128; offset++) {
    const scale = (maxScale + offset) % 128 + 1
    if (existingScales.has(scale)) continue
    const candidate = { ...next, scale, suffix: scale === 1 ? '' : `@${scale}x` }
    if (!names.has(filename(formatLayerExportStem(node.name, candidate)).normalize('NFC').toLowerCase()))
      return candidate
  }
  throw new Error('无法为画层生成唯一的 PNG 导出预设')
}

const DOCUMENT_POINT_SLOP = 1e-8

/** Sketch flags off-grid exportable layers, including fractional positions
 * inherited from the layer's ancestors. Use the PNG edge tolerance below. */
export function hasSubpixelExportBounds(doc: DesignDocument, node: DesignNode): boolean {
  const matrix = worldMatrix(doc, node.id, snapshotParents(doc))
  const points = boxPoints({ x: 0, y: 0, width: node.width, height: node.height })
  const b = bounds(points.map(point => apply(matrix, point)))
  return [b.x, b.y, b.width, b.height].some(n => Math.abs(n - Math.round(n)) > DOCUMENT_POINT_SLOP)
}

export function sketchTrimsExport(doc: DesignDocument, node: DesignNode): boolean {
  return (node.bindings?.sketchTrimTransparentPixels ?? readNodeMetadataBindings(doc, node.id)?.sketchTrimTransparentPixels) === 'true'
}

export function setSketchExportTrim(doc: DesignDocument, node: DesignNode, trim: boolean) {
  writeNodeMetadataBinding(doc, node, 'sketchTrimTransparentPixels', trim ? 'true' : undefined)
}

export function sliceParentContainerId(doc: DesignDocument, sliceId: string): string | undefined {
  const parentId = snapshotParent(doc, sliceId)
  return parentId && doc.nodes[parentId] ? parentId : undefined
}

export function readSliceExportGroupContentsOnly(doc: DesignDocument, node: DesignNode): boolean {
  return (node.bindings?.exportGroupContentsOnly ?? readNodeMetadataBindings(doc, node.id)?.exportGroupContentsOnly) === 'true'
}

export function setSliceExportGroupContentsOnly(doc: DesignDocument, node: DesignNode, enabled: boolean) {
  const existingLayerOptions = node.bindings?.sketchExportLayerOptions ?? readNodeMetadataBindings(doc, node.id)?.sketchExportLayerOptions
  writeNodeMetadataBinding(doc, node, 'exportGroupContentsOnly', enabled ? 'true' : undefined)
  if (enabled ? existingLayerOptions !== undefined : existingLayerOptions === '1') {
    writeNodeMetadataBinding(doc, node, 'sketchExportLayerOptions', undefined)
  }
}

export function readSliceBackgroundColor(doc: DesignDocument, node: DesignNode): string | undefined {
  const raw = node.bindings?.sliceBackgroundColor ?? readNodeMetadataBindings(doc, node.id)?.sliceBackgroundColor
  return typeof raw === 'string' && /^#[0-9a-f]{6}$/i.test(raw) ? raw.toLowerCase() : undefined
}

export function setSliceBackgroundColor(doc: DesignDocument, node: DesignNode, color: string | undefined) {
  const normalized = typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color.trim())
    ? color.trim().toLowerCase()
    : undefined
  writeNodeMetadataBinding(doc, node, 'sliceBackgroundColor', normalized)
}

/** Pull a document edge out to an integer point. A value already within
 * 1e-8 of an integer is that integer: real Sketch frames carry binary dust
 * such as 819.9999999999999, and flooring the dust adds a full empty point. */
export function outwardDocumentEdge(value: number, direction: 'floor' | 'ceil') {
  const nearest = Math.round(value)
  const aligned = Math.abs(value - nearest) <= DOCUMENT_POINT_SLOP ? nearest : value
  const edge = direction === 'floor' ? Math.floor(aligned) : Math.ceil(aligned)
  return edge === 0 ? 0 : edge
}

/** Is this layer clipped by a shape whose opacity ramp belongs to the
 * combined interval? Its own independent preset receives only the clip. */
function fadedSiblingMask(doc: DesignDocument, id: string): DesignNode | undefined {
  const layer = doc.nodes[id]
  if (!layer || layer.mask || layer.maskChain === 'break') return
  const parentId = snapshotParent(doc, id)
  const parent = parentId && (doc.nodes[parentId] ?? doc.pages.find(p => p.id === parentId))
  if (!parent) return
  for (let i = parent.children.indexOf(id) - 1; i >= 0; i--) {
    const mask = doc.nodes[parent.children[i]]
    if (!mask) return
    if (mask.mask) return mask.maskType === 'shape' && mask.sketchFade?.enabled ? mask : undefined
    if (mask.maskChain === 'break') return
  }
}

/** A vector viewport can preserve a single axis-aligned rectangular
 * clip. For other silhouettes or distinct scopes, only the raster
 * renderer can retain their coverage during selection isolation. */
export function sketchSiblingClip(doc: DesignDocument, target: ExportTarget): Bounds | 'complex' | undefined {
  if (doc.schemaVersion < 38 || target.kind !== 'selection') return
  let clip: Bounds | undefined
  for (const id of target.nodeIds) {
    // A child inside a clipped group retains that group's mask, too.
    let branch: string | undefined = id
    for (let depth = 0; branch && doc.nodes[branch] && depth <= 64; depth++) {
      const mask = fadedSiblingMask(doc, branch)
      branch = snapshotParent(doc, branch)
      if (!mask) continue
      if (target.nodeIds.length !== 1 || mask.kind !== 'rectangle' || mask.network ||
          mask.vectorGeometry || mask.radii.some(r => r !== 0)) return 'complex'
      const matrix = worldMatrix(doc, mask.id, snapshotParents(doc))
      if (matrix[1] !== 0 || matrix[2] !== 0) return 'complex'
      const rect = bounds(boxPoints({x: 0, y: 0, width: mask.width, height: mask.height}).map(p => apply(matrix, p)))
      clip = clip ? clippedSiblingBounds(clip, rect) : rect
    }
  }
  return clip
}

export function clippedSiblingBounds(box: Bounds, clip: Bounds): Bounds {
  const x = Math.max(box.x, clip.x), y = Math.max(box.y, clip.y)
  const width = Math.max(0, Math.min(box.x + box.width, clip.x + clip.width) - x)
  const height = Math.max(0, Math.min(box.y + box.height, clip.y + clip.height) - y)
  return { x, y, width, height }
}

/** Sketch snaps the document bounds of a group out to whole points before
 * applying the PNG scale. Preserve the fractional position of its contents. */
export function sketchGroupPngBounds(doc: DesignDocument, target: ExportTarget, bounds: Bounds): Bounds {
  if ((doc.rasterProfile ?? 'analytic') !== 'analytic' || doc.colorManagement || target.kind !== 'selection' ||
      target.nodeIds.length !== 1) return bounds
  const id = target.nodeIds[0]
  const clip = sketchSiblingClip(doc, target)
  if (clip && clip !== 'complex') {
    const cropped = clippedSiblingBounds(bounds, clip)
    if (cropped.width && cropped.height) return cropped
  }
  if (doc.nodes[id]?.kind !== 'group') return bounds
  const sources = doc.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, string> }> | undefined
  if (sources?.[id]?.bindings?.sketchSourceGroup !== 'true') return bounds
  const x = outwardDocumentEdge(bounds.x, 'floor')
  const y = outwardDocumentEdge(bounds.y, 'floor')
  const width = outwardDocumentEdge(bounds.x + bounds.width, 'ceil') - x
  const height = outwardDocumentEdge(bounds.y + bounds.height, 'ceil') - y
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) return bounds
  return { x, y, width, height }
}

/** An authored slice exports in its own axes; an AABB would change its
 * dimensions and include unwanted pixels after rotation. Reflected slices
 * normalize to a positive-determinant frame over the identical region so
 * exported canvas pixels are never mirrored. */
export function sliceExportTarget(
  doc: DesignDocument,
  id: string,
  options: boolean | { figmaMode?: boolean } = false,
): Extract<ExportTarget, { kind: 'slice' }> {
  const figmaMode = typeof options === 'boolean' ? options : options?.figmaMode === true
  const n = doc.nodes[id]
  if (!n || n.kind !== 'slice') throw new Error('切片不存在')
  const m = worldMatrix(doc, id, snapshotParents(doc))
  const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3])
  if (!sx || !sy) throw new Error('切片变换不可逆')
  let ux = m[0] / sx, uy = m[1] / sx, vx = m[2] / sy, vy = m[3] / sy
  const det = ux * vy - uy * vx
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-12) throw new Error('切片变换不可逆')
  const width = n.width * sx, height = n.height * sy
  let ox = m[4], oy = m[5]
  if (det < 0) {
    if (ux > vy) {
      ox += vx * height; oy += vy * height
      vx = -vx; vy = -vy
    } else {
      ox += ux * width; oy += uy * width
      ux = -ux; uy = -uy
    }
  }
  ux = ux || 0; uy = uy || 0; vx = vx || 0; vy = vy || 0; ox = ox || 0; oy = oy || 0
  const trim = sketchTrimsExport(doc, n) ? { trimTransparentPixels: true } : {}
  const includePageBackground = figmaSliceIncludesPageBackground(doc, n, figmaMode)
    ? { includePageBackground: true as const }
    : {}
  const layerMode = readSliceLayerMode(doc, n)
  const groupNodeId = layerMode === 1 ? sliceParentContainerId(doc, id) : undefined
  const groupOnly = groupNodeId ? { exportGroupContentsOnly: true, groupNodeId } : {}
  const includedOnly = layerMode === 2
    ? { includedLayerIds: resolveSliceIncludedNodeIds(doc, pageIdForNode(doc, id), readSliceIncludedLayerIds(doc, n)) }
    : {}
  const sliceBg = readSliceBackgroundColor(doc, n)
  const bg = sliceBg ? { backgroundColor: sliceBg } : {}
  if (uy === 0 && vx === 0 && ux > 0 && vy > 0)
    return { kind: 'slice', ...trim, ...includePageBackground, ...groupOnly, ...includedOnly, ...bg, bounds: { x: ox, y: oy, width, height } }
  return { kind: 'slice', ...trim, ...includePageBackground, ...groupOnly, ...includedOnly, ...bg, bounds: { x: 0, y: 0, width, height }, transform: [ux, uy, vx, vy, ox, oy] }
}

/** Build the slice target from the dialog's editable region fields. Canvas
 * slices keep their authored rotation/scale transform so preview, preflight
 * and export all sample the same rotated viewport instead of the page origin. */
export function sliceRegionTarget(
  doc: DesignDocument,
  bounds: Bounds,
  options: {
    transform?: Matrix
    selectedSliceId?: string
    hasGroup?: boolean
    groupOnly?: boolean
    includedLayerIds?: readonly string[]
    backgroundColor?: string
    format?: string
    figmaMode?: boolean
  } = {},
): Extract<ExportTarget, { kind: 'slice' }> {
  const sliceNode = options.selectedSliceId ? doc.nodes[options.selectedSliceId] : undefined
  const groupNodeId = options.selectedSliceId && options.groupOnly && options.hasGroup
    ? sliceParentContainerId(doc, options.selectedSliceId)
    : undefined
  const slicePageId = sliceNode ? pageIdForNode(doc, sliceNode.id) : undefined
  const includedLayerIds = !groupNodeId && options.includedLayerIds !== undefined
    ? resolveSliceIncludedNodeIds(doc, slicePageId, options.includedLayerIds)
    : !groupNodeId && sliceNode && readSliceLayerMode(doc, sliceNode) === 2
      ? resolveSliceIncludedNodeIds(doc, slicePageId, readSliceIncludedLayerIds(doc, sliceNode))
      : undefined
  const trim = sliceNode && sketchTrimsExport(doc, sliceNode) ? { trimTransparentPixels: true as const } : {}
  const includePageBackground = sliceNode && figmaSliceIncludesPageBackground(doc, sliceNode, options.figmaMode)
    ? { includePageBackground: true as const }
    : {}
  return {
    kind: 'slice',
    bounds,
    ...trim,
    ...includePageBackground,
    ...(options.transform ? { transform: [...options.transform] } : {}),
    ...(groupNodeId ? { exportGroupContentsOnly: true, groupNodeId } : {}),
    ...(includedLayerIds !== undefined ? { includedLayerIds } : {}),
    ...(options.backgroundColor ? { backgroundColor: options.backgroundColor } : {}),
  }
}

/** A rotated frame still owns a rectangular clipping viewport. Keep its scale
 * and dimensions while expressing the output raster or vector in its axes. */
export function rotatedFrameViewport(frame: DesignNode, matrix: Matrix): { bounds: Bounds; transform: Matrix } | undefined {
  if (frame.kind !== 'frame' || (matrix[1] === 0 && matrix[2] === 0 && matrix[0] > 0 && matrix[3] > 0)) return
  const sx = Math.hypot(matrix[0], matrix[1])
  const sy = Math.hypot(matrix[2], matrix[3])
  if (!sx || !sy || !Number.isFinite(sx) || !Number.isFinite(sy)) throw new Error('画框变换不可逆')
  let topM = 0, rightM = 0, bottomM = 0, leftM = 0
  for (const s of frame.strokes) {
    if (!s.visible || !s.paint.visible) continue
    const factor = s.align === 'inside' ? 0 : s.align === 'outside' ? 1 : 0.5
    if (factor === 0) continue
    const sides = s.sideWeights ?? frame.strokeWeights
    if (sides) {
      topM = Math.max(topM, sides[0] * factor * sy)
      rightM = Math.max(rightM, sides[1] * factor * sx)
      bottomM = Math.max(bottomM, sides[2] * factor * sy)
      leftM = Math.max(leftM, sides[3] * factor * sx)
    } else if (s.width > 0) {
      topM = Math.max(topM, s.width * factor * sy)
      rightM = Math.max(rightM, s.width * factor * sx)
      bottomM = Math.max(bottomM, s.width * factor * sy)
      leftM = Math.max(leftM, s.width * factor * sx)
    }
  }
  let ux = matrix[0] / sx, uy = matrix[1] / sx
  let vx = matrix[2] / sy, vy = matrix[3] / sy
  const det = ux * vy - uy * vx
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-12) throw new Error('画框变换不可逆')
  const width = stablePixelEdge(frame.width * sx + leftM + rightM)
  const height = stablePixelEdge(frame.height * sy + topM + bottomM)
  let ox = matrix[4] - ux * leftM - vx * topM
  let oy = matrix[5] - uy * leftM - vy * topM
  if (det < 0) {
    if (ux > vy) {
      ox += vx * height; oy += vy * height
      vx = -vx; vy = -vy
    } else {
      ox += ux * width; oy += uy * width
      ux = -ux; uy = -uy
    }
  }
  ux = ux || 0; uy = uy || 0; vx = vx || 0; vy = vy || 0; ox = ox || 0; oy = oy || 0
  return {
    bounds: { x: 0, y: 0, width, height },
    transform: [ux, uy, vx, vy, ox, oy],
  }
}

/** Whether a Figma page includes its canvas background color in exports
 * ("Show in exports" in the Page inspector). Defaults to `true` when unset. */
export function pageShowsBackgroundInExports(doc: DesignDocument, pageId: string | undefined): boolean {
  if (!pageId) return true
  const pages = doc.designSystem?.sketchContainers?.sketchPageMetadata as
    Record<string, { showInExports?: unknown }> | undefined
  return pages?.[pageId]?.showInExports !== false
}

export function setPageShowsBackgroundInExports(doc: DesignDocument, pageId: string, show: boolean): void {
  if (!doc.pages.some(page => page.id === pageId)) return
  if (show) {
    const containers = doc.designSystem?.sketchContainers
    const pages = containers?.sketchPageMetadata as Record<string, Record<string, unknown>> | undefined
    const existing = pages?.[pageId]
    if (!containers || !existing || !Object.hasOwn(existing, 'showInExports')) return
    const nextPage = { ...existing }
    delete nextPage.showInExports
    const nextPages = { ...pages }
    if (Object.keys(nextPage).length) nextPages[pageId] = nextPage
    else delete nextPages[pageId]
    if (Object.keys(nextPages).length) containers.sketchPageMetadata = nextPages
    else delete containers.sketchPageMetadata
    return
  }
  const system = (doc.designSystem ??= emptySystem())
  const containers = (system.sketchContainers ??= {})
  const pages = containers.sketchPageMetadata as Record<string, Record<string, unknown>> | undefined
  containers.sketchPageMetadata = { ...pages, [pageId]: { ...pages?.[pageId], showInExports: false } }
  if (doc.schemaVersion < 4) doc.schemaVersion = 4
}

function pageIdForNode(doc: DesignDocument, nodeId: string): string | undefined {
  const parents = snapshotParents(doc)
  const pageIds = new Set(doc.pages.map(page => page.id))
  let current = nodeId
  const seen = new Set<string>()
  while (!seen.has(current)) {
    if (pageIds.has(current)) return current
    seen.add(current)
    const parent = parents.get(current)
    if (!parent) break
    current = parent
  }
  return doc.pages.find(page => page.children.includes(current))?.id
}

/** Figma slices capture the page canvas fill behind overlapping layers when the
 * page background is visible (hidden page backgrounds carry alpha 0 and stay
 * transparent) and the page's "Show in exports" toggle is enabled. Sketch
 * slices remain transparent unless explicitly filled (#2770). */
export function figmaSliceIncludesPageBackground(
  doc: DesignDocument,
  node: DesignNode,
  figmaMode = false,
): boolean {
  if (node.kind !== 'slice' || sketchTrimsExport(doc, node)) return false
  if (!pageShowsBackgroundInExports(doc, pageIdForNode(doc, node.id))) return false
  return figmaMode || figReceipt(doc)?.source === 'figma'
}

/** Resolve a user selection to one exact export target. A lone slice keeps its
 * authored crop/background semantics; every other selection isolates its roots. */
export function selectionExportTarget(
  doc: DesignDocument, selection: readonly string[], figmaMode = false,
): ExportTarget {
  if (selection.length === 1 && doc.nodes[selection[0]]?.kind === 'slice') {
    return sliceExportTarget(doc, selection[0], figmaMode)
  }
  return { kind: 'selection', nodeIds: [...selection] }
}

export function layerPresetTarget(
  doc: DesignDocument, node: DesignNode, setting: Pick<ExportSetting, 'includeBoundingBox'>, figmaMode = false,
): ExportTarget {
  if (node.kind === 'slice') {
    return sliceExportTarget(doc, node.id, figmaMode)
  }
  const boundsMode = setting.includeBoundingBox ? 'layer-box' : figmaMode && node.kind === 'text' ? 'text-ink' : undefined
  return { kind: 'selection', nodeIds: [node.id], ...(boundsMode ? { boundsMode } : {}) }
}

export function selectionViewport(
  node: DesignNode, entry: SceneEntry, mode?: Extract<ExportTarget, { kind: 'selection' }>['boundsMode'],
): Bounds | undefined {
  if (mode === 'layer-box')
    return bounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map(point => apply(entry.matrix, point)))
  if (mode === 'text-ink' && node.kind === 'text') {
    const ink = kernelTextLayout(node).bounds
    if (ink && ink.width > 0 && ink.height > 0)
      return bounds(boxPoints(ink).map(point => apply(entry.matrix, point)))
  }
  const hasOutwardInk = !node.clip ||
    node.strokes.some(s => s.visible && s.paint.visible && s.align !== 'inside') ||
    node.effects.some(e => e.visible && !['background-blur', 'inner-shadow', 'glass', 'noise'].includes(e.kind))
  if (hasOutwardInk) return undefined
  return rotatedFrameViewport(node, entry.matrix)?.bounds
}
export function orderedSketchMask(n: DesignNode) {
  return n.mask && (
    n.maskType === 'shape' ||
    (n.maskType === 'outline' && !n.children.length && !n.sketchFade?.enabled) ||
    ((n.maskType === 'alpha' || n.maskType === 'luminance' || (n.maskType === 'outline' && !n.children.length)) && !!n.maskChain)
  )
}

const sketchMaskCoverage = new WeakMap<DesignDocument, DesignDocument>()

/** Sketch progressive fade ramps still sample an alpha mask when hidden;
 * ordinary hidden Figma/non-shape masks remain inactive. */
export function withSketchMaskCoverage(doc: DesignDocument) {
  const cacheable = immutableDocument(doc)
  if (cacheable) {
    const cached = sketchMaskCoverage.get(doc)
    if (cached) return cached
  }
  let nodes: Record<string, DesignNode> | undefined
  for (const id in doc.nodes) {
    const n = doc.nodes[id]
    if (n.visible || !n.sketchFade?.enabled || n.maskType !== 'alpha' || !orderedSketchMask(n)) continue
    nodes ??= {...doc.nodes}
    nodes[id] = {...n, visible:true}
  }
  if (!nodes) {
    if (cacheable) sketchMaskCoverage.set(doc, doc)
    return doc
  }
  const wrapped = {...doc, nodes}
  if (cacheable) sketchMaskCoverage.set(doc, wrapped)
  return wrapped
}

// Matches the operator set in the Rust mask projection. Mask materials
// can blend the complete interval. A lone sibling can instead blend its
// clipped result with the shape underpaint.
const intervalBlends = new Set(['darken','multiply','lighten','screen','overlay','hard-light',
  'difference','exclusion','hue','saturation','color','luminosity'])

export function vectorFadeIssue(n: DesignNode) {
  return n.sketchFade?.enabled && (n.mask && !orderedSketchMask(n) ||
    n.blend !== 'normal' && !intervalBlends.has(n.blend) ||
    n.spatial || n.repeat || n.vectorBrush || n.width <= 0 || n.height <= 0)
}

export function unsupportedMaskBlend(doc: DesignDocument, n: DesignNode) {
  if (n.fills.some(p => p.visible && p.blend !== 'normal') ||
      n.strokes.some(s => s.visible && s.paint.visible && s.paint.blend !== 'normal')) return true
  if (n.blend === 'normal' || n.blend === 'pass-through') return false
  if (!intervalBlends.has(n.blend)) return true
  if (n.sketchFade?.enabled) return false
  const mask = fadedSiblingMask(doc, n.id)
  if (!mask?.visible || mask.blend !== 'normal') return true
  const owner = snapshotParent(doc, n.id)
  const siblings = owner && (doc.nodes[owner] ?? doc.pages.find(p => p.id === owner))?.children
  if (!siblings) return true
  const offset = siblings.indexOf(n.id)
  const next = doc.nodes[siblings[offset + 1]]
  return siblings[offset - 1] !== mask.id || !!next && !next.mask && next.maskChain !== 'break'
}

function parseCssStopAlpha(raw: string | undefined): number {
  if (raw === undefined) return 1
  const trimmed = raw.trim()
  const value = trimmed.endsWith('%') ? Number(trimmed.slice(0, -1)) / 100 : Number(trimmed)
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1
}

function parseHueDegrees(token: string): number {
  const lower = token.trim().toLowerCase()
  if (lower.endsWith('deg')) return Number(lower.slice(0, -3))
  if (lower.endsWith('rad')) return (Number(lower.slice(0, -3)) * 180) / Math.PI
  if (lower.endsWith('grad')) return Number(lower.slice(0, -4)) * 0.9
  if (lower.endsWith('turn')) return Number(lower.slice(0, -4)) * 360
  return Number(lower)
}

function hslToSrgb(hDeg: number, s: number, l: number): [number, number, number] {
  const h = ((hDeg % 360) + 360) % 360
  const sat = Math.max(0, Math.min(1, s))
  const lit = Math.max(0, Math.min(1, l))
  const c = (1 - Math.abs(2 * lit - 1)) * sat
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = lit - c / 2
  const [r1, g1, b1] =
    h < 60 ? [c, x, 0] :
    h < 120 ? [x, c, 0] :
    h < 180 ? [0, c, x] :
    h < 240 ? [0, x, c] :
    h < 300 ? [x, 0, c] : [c, 0, x]
  return [r1 + m, g1 + m, b1 + m]
}

function parseStopColor(value: string, encodedP3: boolean): { channels: string; alpha: number } {
  const trimmed = value.trim()
  const srgbSpace = encodedP3 ? 'display-p3' : 'srgb'
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    const channels = [1, 3, 5].map(i => Math.fround(parseInt(trimmed.slice(i, i + 2), 16) / 255))
    return { channels: [srgbSpace, ...channels].join(' '), alpha: 1 }
  }
  if (/^#[0-9a-f]{8}$/i.test(trimmed)) {
    const channels = [1, 3, 5].map(i => Math.fround(parseInt(trimmed.slice(i, i + 2), 16) / 255))
    return {
      channels: [srgbSpace, ...channels].join(' '),
      alpha: parseInt(trimmed.slice(7, 9), 16) / 255,
    }
  }
  if (/^#[0-9a-f]{3,4}$/i.test(trimmed)) {
    const expand = (index: number) => parseInt(trimmed[index] + trimmed[index], 16) / 255
    const channels = [1, 2, 3].map(i => Math.fround(expand(i)))
    return {
      channels: [srgbSpace, ...channels].join(' '),
      alpha: trimmed.length === 5 ? expand(4) : 1,
    }
  }
  const rgbMatch = /^rgba?\(\s*([^)]+)\)$/i.exec(trimmed)
  if (rgbMatch) {
    const [rgbPart, slashAlpha] = rgbMatch[1].split('/')
    const parts = rgbPart.trim().split(/[\s,]+/).filter(Boolean)
    const channels = parts.slice(0, 3).map(c => Math.fround(c.endsWith('%') ? Number(c.slice(0, -1)) / 100 : Number(c) / 255))
    const rawAlpha = slashAlpha !== undefined ? slashAlpha : parts[3]
    return {
      channels: [srgbSpace, ...channels].join(' '),
      alpha: parseCssStopAlpha(rawAlpha),
    }
  }
  const hslMatch = /^hsla?\(\s*([^)]+)\)$/i.exec(trimmed)
  if (hslMatch) {
    const [hslPart, slashAlpha] = hslMatch[1].split('/')
    const parts = hslPart.trim().split(/[\s,]+/).filter(Boolean)
    if (parts.length >= 3) {
      const h = parseHueDegrees(parts[0])
      const s = parts[1].endsWith('%') ? Number(parts[1].slice(0, -1)) / 100 : Number(parts[1])
      const l = parts[2].endsWith('%') ? Number(parts[2].slice(0, -1)) / 100 : Number(parts[2])
      const rawAlpha = slashAlpha !== undefined ? slashAlpha : parts[3]
      if (Number.isFinite(h) && Number.isFinite(s) && Number.isFinite(l)) {
        const [r, g, b] = hslToSrgb(h, s, l)
        return {
          channels: [srgbSpace, Math.fround(r), Math.fround(g), Math.fround(b)].join(' '),
          alpha: parseCssStopAlpha(rawAlpha),
        }
      }
    }
  }
  const colorMatch = /^color\(\s*([^)]+)\)$/i.exec(trimmed)
  if (colorMatch) {
    const [rgbPart, slashAlpha] = colorMatch[1].split('/')
    const [space, ...channels] = rgbPart.trim().split(/\s+/)
    return {
      channels: [space.toLowerCase(), ...channels.map(c => Math.fround(Number(c)))].join(' '),
      alpha: parseCssStopAlpha(slashAlpha),
    }
  }
  const fnMatch = /^([a-z][a-z0-9-]*)\(\s*([^)]+)\)$/i.exec(trimmed)
  if (fnMatch) {
    const [body, slashAlpha] = fnMatch[2].split('/')
    return {
      channels: `${fnMatch[1].toLowerCase()} ${body.trim().replace(/\s+/g, ' ')}`,
      alpha: parseCssStopAlpha(slashAlpha),
    }
  }
  return { channels: trimmed.toLowerCase(), alpha: 1 }
}

const pdfSupportedBlends = new Set([
  'normal', 'pass-through', 'darken', 'multiply', 'color-burn', 'lighten', 'screen',
  'color-dodge', 'overlay', 'soft-light', 'hard-light', 'difference', 'exclusion',
  'hue', 'saturation', 'color', 'luminosity',
])

/** Page-root-first path from a selected node to the active page. Uses the
 * snapshot parent index, never a full scene or spatial projection. */
function selectionParentChain(
  doc: DesignDocument,
  pageId: string,
  id: string,
  parents: ReadonlyMap<string, string>,
): string[] | undefined {
  if (!doc.nodes[id]) return
  const chain = [id]
  const seen = new Set(chain)
  let current = id
  for (let depth = 0; depth < 512; depth++) {
    const parent = parents.get(current)
    if (!parent) return
    if (parent === pageId) return chain
    if (!doc.nodes[parent] || seen.has(parent)) return
    seen.add(parent)
    chain.push(parent)
    current = parent
  }
}

export function pdfVectorIssues(doc: DesignDocument, pageId: string, target: ExportTarget = { kind: 'page' }, scopePageRoots = false) {
  if (target.kind === 'selection' && target.nodeIds.length === 0) return []
  const topology = doc
  doc = withSketchMaskCoverage(doc)
  const issues = new Set<string>()
  const selected = target.kind === 'selection' ? new Set(target.nodeIds) : undefined
  const slice = target.kind === 'slice'
    ? target.transform
      ? bounds(boxPoints(target.bounds).map(point => apply(target.transform!, point)))
      : target.bounds
    : undefined
  const sliceGroup = target.kind === 'slice' && target.exportGroupContentsOnly && target.groupNodeId
    ? target.groupNodeId
    : undefined
  const sliceIncluded = target.kind === 'slice' && target.includedLayerIds !== undefined
    ? new Set(target.includedLayerIds)
    : undefined
  const inSlice = (bounds: Bounds) => !slice || intersectBounds(bounds, slice) !== null
  if (sketchSiblingClip(doc, target) === 'complex') issues.add('蒙版')
  const page = scopePageRoots ? doc.pages.find(page => page.id === pageId) : undefined
  const roots = page && selected && [...selected].every(id => page.children.includes(id)) ? selected : undefined
  const encodedP3 = doc.colorManagement?.compositingSpace === 'display-p3'
  const displayP3 = encodedP3 || doc.colorManagement?.documentSpace === 'display-p3'
  let opacityGroup = false, dependentBlend = false, transparentRamp = false, premultipliedTransparentRamp = false, gradientStroke = false
  let rectangularBorder = false, maskOrFade = false
  const inspect = (n: DesignNode) => {
    if (!n.visible) return
    if (hasExtendedSketchPreview(doc,n)) issues.add('扩展 sRGB 预览')
    if (vectorFadeIssue(n)) issues.add('Sketch Fade')
    if (orderedSketchMask(n) || n.sketchFade?.enabled || n.children.some(id => orderedSketchMask(doc.nodes[id])))
      maskOrFade = opacityGroup = true
    if (n.opacity <= 0 && !n.sketchFade?.enabled) return
    if (n.effects.some(e => e.visible)) issues.add('滤镜效果')
    if (!pdfSupportedBlends.has(n.blend)) issues.add('混合模式')
    // Tints composite a whole subtree; the flat PDF writer cannot encode it.
    if ((n.kind === 'group' && n.fills.some(p => p.visible && p.opacity > 0)) ||
        n.fills.some(p => p.id === 'sketch-instance-tint' && p.visible))
      issues.add('Sketch Tint')
    // Vector PDF cannot encode image colour adjustments or custom tiling. Do
    // not emit a silently different picture; report the unsupported material.
    const unsupportedImagePaint = (p: DesignNode['fills'][number]) => p.visible && p.kind === 'image' &&
      (!!p.adjust || (!!p.tile && p.tile.mode !== 'none'))
    if (n.fills.some(unsupportedImagePaint) ||
        n.strokes.some(s => s.visible && unsupportedImagePaint(s.paint)))
      issues.add('图片调色/平铺')
    // Figma pattern fills and WGSL shader fills have no vector PDF form.
    if (n.fills.some(p => p.visible && p.kind === 'pattern') ||
        n.strokes.some(s => s.visible && s.paint.visible && s.paint.kind === 'pattern'))
      issues.add('图案填充')
    if (n.fills.some(p => p.visible && p.kind === 'shader') ||
        n.strokes.some(s => s.visible && s.paint.visible && s.paint.kind === 'shader'))
      issues.add('着色器填充')
    const mask = maskChild(doc, n)
    if (mask?.visible && !orderedSketchMask(mask)) issues.add('蒙版')
    if (n.mask && !orderedSketchMask(n) && (n.sketchFade?.enabled || (n.maskType === 'outline' && n.children.length > 0))) issues.add('蒙版')
    if (displayP3 && !boundedVectorColors(n))
      issues.add('线性光广色域/HDR 合成')
    const strokes = n.strokes.filter(s => s.visible)
    const paints = [...n.fills, ...strokes.map(s => s.paint)]
    if (paints.some(p => p.visible && p.opacity > 0 && !pdfSupportedBlends.has(p.blend))) issues.add('混合模式')
    if (paints.some(p => p.visible && p.opacity > 0 && p.kind === 'pattern')) issues.add('图案填充')
    for (const [i,p] of paints.entries()) {
      if (!p.visible || (p.kind !== 'linear' && p.kind !== 'radial')) continue
      if (p.spreadMethod && p.spreadMethod !== 'pad') issues.add('渐变扩展模式')
      const stroke = strokes[i - n.fills.length]
      if (!scopePageRoots && stroke && p.colorInterpolation && p.blend === 'normal' &&
          p.stops.length >= 2 && p.stops.length <= 64 && n.opacity === 1 && n.blend === 'normal' &&
          n.fills.every(f => !f.visible || f.kind === 'solid' && f.blend === 'normal') &&
          rectangularGradientBorder(n,stroke)) {
        // Rust rechecks the contour, material and inherited opacity before
        // it writes either the color shading or the soft mask.
        rectangularBorder = opacityGroup = true
        continue
      }
      if (stroke) gradientStroke = true
      if (p.colorInterpolation) {
        if (stroke) issues.add('Sketch gradient interpolation')
        else opacityGroup = true
      }
      if (n.width <= 0 || n.height <= 0) transparentRamp = true
      // Sketch's three explicit interpolation modes use independent alpha.
      if (p.colorInterpolation) continue
      // Premultiplied interpolation agrees with PDF straight RGB + /SMask when
      // either color or alpha is constant on a segment, or when one stop has
      // zero alpha (so the premultiplied ratio keeps the non-zero stop color).
      const parsed = p.stops
        .map(s => ({ offset: s.offset, ...parseStopColor(s.color, encodedP3) }))
        .sort((a, b) => a.offset - b.offset)
      for (let s = 0; s + 1 < parsed.length; s++) {
        const lo = parsed[s], hi = parsed[s + 1]
        if (lo.offset === hi.offset) continue
        if (lo.alpha > 0 && hi.alpha > 0 && Math.abs(lo.alpha - hi.alpha) > 1e-5 && lo.channels !== hi.channels) {
          premultipliedTransparentRamp = true
          transparentRamp = true
          break
        }
      }
    }
    if (unsupportedMaskBlend(doc,n) || paints.some(p => p.visible && p.kind === 'mesh')) dependentBlend = true
    if (paints.some(p => p.visible && (p.kind === 'angular' || p.kind === 'diamond')))
      issues.add('角向/菱形渐变')
  }
  const baseIssues = new Set(issues)
  const resetInspection = () => {
    issues.clear()
    for (const issue of baseIssues) issues.add(issue)
    opacityGroup = dependentBlend = transparentRamp = premultipliedTransparentRamp = gradientStroke = false
    rectangularBorder = maskOrFade = false
  }
  // Whole-page and slice checks still need the complete scene. Selection
  // checks walk only the selected subtrees (and their ancestor path), so a
  // small layer in a large page never serializes or projects the document.
  const legacyScene = () => {
    for (const entry of scene(doc, pageId)) {
      if (selected && !selected.has(entry.id) && !entry.ancestors.some(id => selected.has(id))) continue
      if (sliceGroup && entry.id !== sliceGroup && !entry.ancestors.includes(sliceGroup)) continue
      if (sliceIncluded && !sliceIncluded.has(entry.id) && !entry.ancestors.some(id => sliceIncluded.has(id))) continue
      // A slice only owns the pixels inside its bounds; unrelated page layers
      // must not force it to fall back to a raster PDF.
      if (slice && !inSlice(entry.bounds)) continue
      const n = doc.nodes[entry.id]
      if (n.strokes.some(s=>s.visible && s.paint.visible && s.paint.colorInterpolation)) {
        // Selection export drops ancestors above the selected root.
        const start = selected ? entry.ancestors.findIndex(id=>selected.has(id)) : 0
        if (start >= 0 && entry.ancestors.slice(start).some(id=>doc.nodes[id].opacity < 1))
          issues.add('渐变描边')
      }
      inspect(n)
    }
  }
  const legacyRoots = (selectedRoots: ReadonlySet<string>) => {
    // The Figma inspector only asks about visible authored effects. Walk
    // the same kernel-resolved branches in scene order without building bounds.
    const spatial = kernelSpatialDocument(doc)
    const visit = (id: string) => {
      const node = spatial.nodes[id]
      if (!node?.visible) return
      inspect(doc.nodes[id])
      node.children.forEach(visit)
    }
    spatial.pages.find(page => page.id === pageId)?.children.forEach(id => { if (selectedRoots.has(id)) visit(id) })
  }
  if (roots) {
    let spatialNeeded = false
    const visit = (id: string) => {
      if (spatialNeeded) return
      const n = doc.nodes[id]
      if (!n) return
      if (n.spatial !== undefined) { spatialNeeded = true; return }
      if (!n.visible) return
      inspect(n)
      for (const child of n.children) visit(child)
    }
    const page = doc.pages.find(entry => entry.id === pageId)
    if (page) for (const id of page.children) if (roots.has(id)) visit(id)
    if (spatialNeeded) {
      resetInspection()
      legacyRoots(roots)
    }
  } else if (selected) {
    const activePage = doc.pages.find(entry => entry.id === pageId)
    const parents = activePage ? snapshotParents(topology) : undefined
    const marked = new Set<string>()
    if (parents) for (const id of selected) {
      const chain = selectionParentChain(doc, pageId, id, parents)
      if (chain) for (const nodeId of chain) marked.add(nodeId)
    }
    let spatialNeeded = false
    const path: string[] = []
    const visitSelected = (id: string) => {
      if (spatialNeeded) return
      const n = doc.nodes[id]
      if (!n) return
      if (n.spatial !== undefined) { spatialNeeded = true; return }
      if (!n.visible) return
      if (n.strokes.some(s => s.visible && s.paint.visible && s.paint.colorInterpolation)) {
        const start = path.findIndex(entry => selected.has(entry))
        if (start >= 0 && path.slice(start).some(entry => doc.nodes[entry].opacity < 1))
          issues.add('渐变描边')
      }
      inspect(n)
      path.push(id)
      for (const child of n.children) visitSelected(child)
      path.pop()
    }
    const walkToSelected = (id: string) => {
      if (spatialNeeded || !marked.has(id)) return
      const n = doc.nodes[id]
      if (!n) return
      if (n.spatial !== undefined) { spatialNeeded = true; return }
      if (!n.visible) return
      if (selected.has(id)) {
        visitSelected(id)
        return
      }
      path.push(id)
      for (const child of n.children) walkToSelected(child)
      path.pop()
    }
    if (activePage) for (const id of activePage.children) walkToSelected(id)
    if (spatialNeeded) {
      resetInspection()
      legacyScene()
    }
  } else {
    legacyScene()
  }
  if (((opacityGroup || encodedP3) && gradientStroke) || (rectangularBorder && maskOrFade)) issues.add('渐变描边')
  if (premultipliedTransparentRamp || ((opacityGroup || encodedP3) && transparentRamp)) issues.add('透明渐变')
  if (opacityGroup && dependentBlend) issues.add('蒙版混合效果')
  if (opacityGroup && doc.colorManagement && !encodedP3) issues.add('线性光广色域/HDR 合成')
  return [...issues]
}

/** `#rrggbb` and in-range `color(srgb …)` are ordinary SDR. Any other authored
 * color, or a non-sRGB document space, needs an explicit output encoding. */
export function colorNeedsExplicitEncoding(value: string): boolean {
  return !boundedSdr(value, false)
}

function boundedSdr(value: string, allowP3: boolean) {
  if (/^#[0-9a-f]{6}$/i.test(value)) return true
  const m = /^color\(\s*([a-z0-9-]+)\s+([^\s/]+)\s+([^\s/]+)\s+([^\s/)]+)/i.exec(value.trim())
  if (!m) return false
  const space = m[1].toLowerCase()
  if (space !== 'srgb' && !(allowP3 && space === 'display-p3')) return false
  return m.slice(2, 5).every(part => {
    const channel = Number(part)
    return Number.isFinite(channel) && channel >= 0 && channel <= 1
  })
}

function pushPaintColors(colors: string[], paint: DesignNode['fills'][number]): void {
  if (!paint.visible) return
  colors.push(paint.color)
  for (const stop of paint.stops) colors.push(stop.color)
  if (paint.mesh?.points) {
    for (const point of paint.mesh.points) colors.push(point.color)
  }
}

function nodeColors(node: DesignNode): string[] {
  const colors: string[] = []
  for (const paint of node.fills) pushPaintColors(colors, paint)
  for (const stroke of node.strokes) {
    if (stroke.visible) pushPaintColors(colors, stroke.paint)
  }
  for (const effect of node.effects) {
    if (!effect.visible) continue
    colors.push(effect.color)
    if (effect.glass?.tintColor) colors.push(effect.glass.tintColor)
    if (effect.noise?.secondaryColor) colors.push(effect.noise.secondaryColor)
  }
  for (const grid of node.layoutGrids || []) {
    if (grid.visible) colors.push(grid.color)
  }
  if (node.layoutGrid?.visible) colors.push(node.layoutGrid.color)
  for (const run of node.textRuns || []) if (run.color) colors.push(run.color)
  return colors
}

export function boundedVectorColors(node: DesignNode) {
  return nodeColors(node).every(color=>boundedSdr(color,true))
}

/** True when any layer participating in `selected` carries HDR, extended sRGB,
 * or non-sRGB/P3 channels. Slices inspect every visible intersecting layer on
 * `pageId` (respecting group-contents-only scope) instead of only the empty
 * slice marker node itself. */
export function selectionHasUnboundedColor(
  doc: DesignDocument,
  pageId: string,
  selected: readonly string[],
  includeHidden = false,
): boolean {
  const seen = new Set<string>()
  const pending = [...selected]
  let pageEntries: SceneEntry[] | undefined
  while (pending.length) {
    const id = pending.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const node = doc.nodes[id]
    if (!node || (!includeHidden && !node.visible)) continue
    if (node.kind === 'slice') {
      let slice: Extract<ExportTarget, { kind: 'slice' }>
      try {
        slice = sliceExportTarget(doc, id)
      } catch {
        return true
      }
      const sliceTransform = slice.transform
      const sliceBounds = sliceTransform
        ? bounds(boxPoints(slice.bounds).map(point => apply(sliceTransform, point)))
        : slice.bounds
      const groupId = slice.exportGroupContentsOnly && slice.groupNodeId ? slice.groupNodeId : undefined
      const includedSet = slice.includedLayerIds !== undefined ? new Set(slice.includedLayerIds) : undefined
      pageEntries ??= scene(doc, pageId)
      for (const entry of pageEntries) {
        const candidate = doc.nodes[entry.id]
        if (!candidate || candidate.kind === 'slice') continue
        if (groupId && entry.id !== groupId && !entry.ancestors.includes(groupId)) continue
        if (includedSet && !includedSet.has(entry.id) && !entry.ancestors.some(a => includedSet.has(a))) continue
        const base = entry.hitBounds || entry.bounds
        const scale = Math.max(Math.hypot(entry.matrix[0], entry.matrix[1]), Math.hypot(entry.matrix[2], entry.matrix[3]))
        const effectPad = candidate.effects.reduce((sum, fx) =>
          fx.visible && fx.kind !== 'background-blur' && fx.kind !== 'inner-shadow' && fx.kind !== 'glass' && fx.kind !== 'noise'
            ? sum + fx.radius * 3 + Math.abs(fx.spread) + Math.abs(fx.x) + Math.abs(fx.y) + 2 : sum, 0) * scale
        const ink = effectPad > 0
          ? { x: base.x - effectPad, y: base.y - effectPad, width: base.width + effectPad * 2, height: base.height + effectPad * 2 }
          : base
        if (intersectBounds(ink, sliceBounds) === null) continue
        if (!boundedVectorColors(candidate) || hasExtendedSketchPreview(doc, candidate)) return true
        for (const ancestorId of entry.ancestors) {
          const ancestor = doc.nodes[ancestorId]
          if (ancestor && (!boundedVectorColors(ancestor) || hasExtendedSketchPreview(doc, ancestor))) return true
        }
      }
      continue
    }
    if (!boundedVectorColors(node) || hasExtendedSketchPreview(doc, node)) return true
    for (const child of node.children) pending.push(child)
  }
  return false
}

/** The native source keeps extended channels separately from a bounded
 * sRGB preview. A replacement RGB or paint ID makes that record inactive. */
export function hasExtendedSketchPreview(doc:DesignDocument,node:DesignNode) {
  return node.fills.some(p=>{
    if (!p.visible || !p.id || p.kind!=='solid' || !p.color.startsWith('color(srgb ')) return false
    const raw=readSketchNodeBinding(doc,node,'sketchExtendedFill.'+p.id)
    if (!raw) return false
    try {
      const {space,channels}=JSON.parse(raw)
      if (space!=='srgb') return false
      const model=/^color\(srgb (\S+) (\S+) (\S+) \/ 1\)$/.exec(p.color)
      return !!model && Array.isArray(channels) && channels.length===3 &&
        channels.every((value,i)=>Number.isFinite(value) && Number(model[i+1])===Math.max(0,Math.min(1,value)))
    } catch { return true }
  })
}

/** True when this subtree cannot reuse the top bar's ordinary sRGB encoding
 * without an explicit wide-gamut / HDR choice. */
export function subtreeNeedsExplicitColorEncoding(doc: DesignDocument, rootId: string): boolean {
  if (!doc.colorManagement) return false
  if (doc.colorManagement.documentSpace !== 'srgb') return true
  const seen = new Set<string>()
  const stack = [rootId]
  while (stack.length) {
    const id = stack.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const node = doc.nodes[id]
    if (!node) continue
    if (nodeColors(node).some(colorNeedsExplicitEncoding)) return true
    stack.push(...node.children)
  }
  return false
}

/** The layer preset and the top bar share this encoding. Ordinary sRGB is
 * explicit clip. A missing kernel color output is that same sRGB clip default.
 * HDR, wide-gamut, and negative channels stay unset until the user chooses. */
export function layerExportColorOutput(
  doc: DesignDocument,
  rootId: string,
  encoding: 'srgb' | 'display-p3' | '',
): ColorOutput | undefined {
  if (!doc.colorManagement) {
    // Unmanaged documents render ordinary sRGB samples. An explicit Display P3
    // layer preset still converts and tags those samples exactly like the top
    // export dialog; an unset encoding keeps the legacy implicit sRGB default.
    if (encoding === 'display-p3') return { space: 'display-p3', toneMap: 'clip' }
    return undefined
  }
  if (subtreeNeedsExplicitColorEncoding(doc, rootId) && encoding !== 'srgb' && encoding !== 'display-p3') {
    throw new Error('广色域 / HDR 或负值分量需要先明确选择输出编码；图层预设不会静默裁成 8 位')
  }
  return { space: encoding === 'display-p3' ? 'display-p3' : 'srgb', toneMap: 'clip' }
}

/** Sketch 238420 preserves EPS presets but exports PNG for that format. */
export const SKETCH_EPS_REASON = 'Sketch 2026 无法生成 EPS。预设已保留，请选择 SVG 或 PDF。'
