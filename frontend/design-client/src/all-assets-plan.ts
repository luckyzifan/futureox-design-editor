import { layerExportTarget, rasterExportBounds, type ExportSceneCache } from './export'
import { assetPathSegments, filename, safeAssetRelativePath } from './export-names'
import { kernelExportPlan } from './kernel/picking'
import { SKETCH_EPS_REASON, formatLayerExportStem, layerPresetTarget, readLayerExportOptions, readSketchExportAffixMode, readSketchExportSize, sketchExportScale, type ExportAffixMode, type SketchExportSize } from './export-metadata'
import type { DesignDocument, DesignNode, ExportSetting } from './model'

/** Sketch lists every exportable preset from File → Export → All Assets.
 * Figma exports each layer with its own export settings instead of one merged
 * selection. This plan only reads those presets. Pixel sizes come from the
 * existing export bounds, not from an official template. */
export const ALL_ASSETS_PIXEL_BUDGET = 64_000_000
export const ALL_ASSETS_MAX_FILES = 2000
export const ALL_ASSETS_ROUND_TRIP_REASON = '包含仅用于 Sketch 往返的格式或零倍率设置；请改用可执行格式和正倍率'
export const ALL_ASSETS_HIDDEN_REASON = '请选择当前页面的 1–1000 个可见图层'
export const ALL_ASSETS_CONFLICT_REASON = '与其他所选预设的文件名冲突，未写入'
export const ALL_ASSETS_BUDGET_REASON = '批量导出总尺寸超过 6400 万像素，请拆分批次'
export const ALL_ASSETS_FILE_LIMIT_REASON = '批量导出文件数超过 2000 个上限，请拆分批次'
export const ALL_ASSETS_CANCEL_REASON = '已取消导出'
export const ALL_ASSETS_PATH_REASON = '导出路径无效或超过 200 个字符'

export type AllAssetScope = 'page' | 'document' | 'selection'
export type AllAssetTask = {
  id: string
  documentId: string
  revision: number
  pageId: string
  pageName: string
  nodeId: string
  nodeName: string
  settingId: string
  format: ExportSetting['format']
  scale: number
  absoluteSize?: SketchExportSize
  includeBoundingBox?: boolean
  figmaMode?: boolean
  suffix: string
  path: string
  hidden: boolean
  executable: boolean
  blockReason?: string
  pixelCount: number
  width?: number
  height?: number
}
export type AllAssetPlan = {
  documentId: string
  revision: number
  scope: AllAssetScope
  pageId: string
  tasks: AllAssetTask[]
}

const RASTER = new Set<ExportSetting['format']>(['png', 'jpeg', 'jpg', 'webp', 'avif', 'pdf', 'tiff', 'heic'])
const RUNNABLE = new Set<ExportSetting['format']>([...RASTER, 'svg', 'pdf-vector'])

/** Same stem as the single-layer preset download: authored suffix, or `@scale x` when the suffix is empty and the scale is not 1. */
export function allAssetPath(
  nodeName: string,
  setting: Pick<ExportSetting, 'format' | 'scale' | 'suffix'>,
  mode: ExportAffixMode = 'suffix',
): string {
  const extension = setting.format === 'jpeg' || setting.format === 'jpg' ? 'jpg' : setting.format === 'pdf-vector' ? 'pdf' : setting.format
  const segments = assetPathSegments(nodeName)
  const leaf = segments.pop() ?? 'design'
  if (mode === 'prefix' && setting.suffix.includes('/')) {
    const lastSlash = setting.suffix.lastIndexOf('/')
    const prefixDirs = assetPathSegments(setting.suffix.slice(0, lastSlash))
    const leafPrefix = setting.suffix.slice(lastSlash + 1)
    const leafStem = leafPrefix
      ? formatLayerExportStem(leaf, { scale: setting.scale, suffix: leafPrefix }, 'prefix')
      : leaf
    return [...prefixDirs, ...segments, `${filename(leafStem)}.${extension}`].join('/')
  }
  segments.push(`${filename(formatLayerExportStem(leaf, setting, mode))}.${extension}`)
  return segments.join('/')
}

function classify(doc: DesignDocument, pageId: string, node: DesignNode, setting: ExportSetting, index: number, size: SketchExportSize, hidden: boolean, figmaMode: boolean, sessionScenes?: ExportSceneCache): Pick<AllAssetTask, 'executable' | 'blockReason' | 'pixelCount' | 'width' | 'height'> & { scale?: number } {
  if (hidden) return { executable: false, blockReason: ALL_ASSETS_HIDDEN_REASON, pixelCount: 0 }
  if (setting.format === 'eps') return { executable: false, blockReason: SKETCH_EPS_REASON, pixelCount: 0 }
  if (size.value === 0) return { executable: false, blockReason: ALL_ASSETS_ROUND_TRIP_REASON, pixelCount: 0 }
  if (!RUNNABLE.has(setting.format)) return { executable: false, blockReason: `不支持的导出格式 ${setting.format}`, pixelCount: 0 }
  try {
    const rowOpts = readLayerExportOptions(doc, node, index)
    const target = (!rowOpts.contentsOnly || rowOpts.useAbsoluteBounds)
      ? layerExportTarget(doc, pageId, node, index)
      : layerPresetTarget(doc, node, setting, figmaMode)
    const bounds = rasterExportBounds(doc, pageId, target, setting.format, sessionScenes)
    const scale = sketchExportScale(size, bounds)
    if (!Number.isFinite(scale) || scale < 0.001 || scale > 128) throw new Error('导出倍率必须在 0.001–128 之间')
    const raster = RASTER.has(setting.format) ? kernelExportPlan(bounds, scale) : undefined
    const pixelCount = raster ? raster.width * raster.height : 0
    if (!Number.isFinite(pixelCount) || pixelCount < 0) throw new Error('导出尺寸无效')
    const width = raster ? raster.width : Math.max(1, Math.round(bounds.width * scale))
    const height = raster ? raster.height : Math.max(1, Math.round(bounds.height * scale))
    return { executable: true, pixelCount, scale, width, height }
  } catch (error) {
    return { executable: false, blockReason: error instanceof Error ? error.message : String(error), pixelCount: 0 }
  }
}

function walkPage(doc: DesignDocument, pageId: string, pageName: string, revision: number, into: AllAssetTask[], figmaMode: boolean, sessionScenes: ExportSceneCache, selected?: ReadonlySet<string>) {
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return
  const visit = (id: string, hidden: boolean) => {
    const node = doc.nodes[id]
    if (!node) return
    const nextHidden = hidden || node.visible === false
    if (!selected || selected.has(id)) node.exportSettings?.forEach((setting, index) => {
      const size = readSketchExportSize(doc, node, index)
      const absoluteSize = size.unit === 'x' ? undefined : size
      // Figma presets without a suffix still need distinct files for 512w and
      // 256w; use the width/height token as the suffix instead of colliding.
      const pathSetting = absoluteSize
        ? { ...setting, scale: 1, suffix: figmaMode ? setting.suffix || `@${size.value}${size.unit}` : setting.suffix }
        : setting
      const path = allAssetPath(node.name, pathSetting, readSketchExportAffixMode(doc, node, index))
      const classified = nextHidden || safeAssetRelativePath(path)
        ? classify(doc, pageId, node, setting, index, size, nextHidden, figmaMode, sessionScenes)
        : { executable: false, blockReason: ALL_ASSETS_PATH_REASON, pixelCount: 0 }
      into.push({
        id: `${pageId}:${node.id}:${index}:${setting.id}`,
        documentId: doc.id,
        figmaMode,
        revision,
        pageId,
        pageName,
        nodeId: node.id,
        nodeName: node.name,
        settingId: setting.id,
        format: setting.format,
        scale: setting.scale,
        suffix: setting.suffix,
        ...(absoluteSize ? { absoluteSize } : {}),
        ...(setting.includeBoundingBox ? { includeBoundingBox: true } : {}),
        path,
        hidden: nextHidden,
        ...classified,
      })
    })
    for (const child of node.children) visit(child, nextHidden)
  }
  for (const id of page.children) visit(id, false)
}

/** A document-scope batch writes into one flat ZIP. Identical layer names on
 * different pages are grouped by page name and, only when that still collides,
 * numbered deterministically. Collisions within one page remain conflicts. */
function disambiguateDocumentPaths(tasks: AllAssetTask[]) {
  const key = (path: string) => path.normalize('NFC').toLocaleLowerCase('en-US')
  const groups = new Map<string, AllAssetTask[]>()
  for (const task of tasks) {
    const groupKey = key(task.path)
    const group = groups.get(groupKey)
    if (group) group.push(task)
    else groups.set(groupKey, [task])
  }
  const used = new Set<string>()
  for (const group of groups.values()) if (new Set(group.map(task => task.pageId)).size <= 1) used.add(key(group[0].path))
  for (const group of groups.values()) {
    if (new Set(group.map(task => task.pageId)).size <= 1) continue
    for (const task of group) {
      const base = `${filename(task.pageName)}-${task.path}`
      let candidate = base
      const extension = /\.[^./]+$/.exec(base)?.[0] ?? ''
      const stem = extension ? base.slice(0, -extension.length) : base
      for (let number = 2; used.has(key(candidate)); number++) candidate = `${stem} (${number})${extension}`
      used.add(key(candidate))
      task.path = candidate
    }
  }
}

export function planAllAssets(doc: DesignDocument, input: {
  scope: AllAssetScope; pageId: string; revision: number; nodeIds?: readonly string[]; figmaMode?: boolean
}): AllAssetPlan {
  const tasks: AllAssetTask[] = []
  const pages = input.scope === 'document' ? doc.pages : doc.pages.filter(page => page.id === input.pageId)
  const selected = input.scope === 'selection' ? new Set(input.nodeIds) : undefined
  const figmaMode = input.figmaMode === true
  const sessionScenes: ExportSceneCache = new WeakMap()
  for (const page of pages) walkPage(doc, page.id, page.name, input.revision, tasks, figmaMode, sessionScenes, selected)
  if (input.scope === 'document') disambiguateDocumentPaths(tasks)
  return { documentId: doc.id, revision: input.revision, scope: input.scope, pageId: input.pageId, tasks }
}
