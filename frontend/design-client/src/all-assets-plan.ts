import { componentLibraryOwners } from './design-system'
import { layerExportTarget, rasterExportBounds, type ExportSceneCache } from './export'
import { filename, safeAssetRelativePath } from './export-names'
import { internalPageIds, pageDivider } from './fig-document'
import { allParents, type ParentMap } from './geometry'
import { kernelExportPlan } from './kernel/picking'
import { formatLayerExportPath, layerPresetTarget, readLayerExportOptions, readSketchExportAffixMode, readSketchExportSize, sketchExportScale, type ExportAffixMode, type SketchExportSize } from './export-metadata'
import { layerExportEncoder } from './layer-export-choices'
import type { DesignDocument, DesignNode, ExportSetting } from './model'
import { resourceLimits } from './resource-budget'

/** Sketch lists every exportable preset from File → Export → All Assets.
 * Figma exports each layer with its own export settings instead of one merged
 * selection. This plan only reads those presets. Pixel sizes come from the
 * existing export bounds, not from an official template. */
const allAssetsLimits = resourceLimits()
export const ALL_ASSETS_PIXEL_BUDGET = allAssetsLimits.maxRasterBatchPixels
export const ALL_ASSETS_MAX_FILES = allAssetsLimits.maxAssetZipEntries - 1
export const ALL_ASSETS_ROUND_TRIP_REASON = '包含仅用于 Sketch 往返的格式或零倍率设置；请改用可执行格式和正倍率'
export const ALL_ASSETS_HIDDEN_REASON = '请选择当前页面的 1–1000 个可见图层'
export const ALL_ASSETS_CONFLICT_REASON = '与其他所选预设的文件名冲突，未写入'
export const ALL_ASSETS_BUDGET_REASON = `批量导出总尺寸超过 ${ALL_ASSETS_PIXEL_BUDGET} 像素，请拆分批次`
export const ALL_ASSETS_FILE_LIMIT_REASON = `批量导出文件数超过 ${ALL_ASSETS_MAX_FILES} 个上限，请拆分批次`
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
const RUNNABLE = new Set<ExportSetting['format']>([...RASTER, 'svg', 'eps', 'pdf-vector'])

/** Same stem as the single-layer preset download: authored suffix, or `@scale x` when the suffix is empty and the scale is not 1. */
export function allAssetPath(
  nodeName: string,
  setting: Pick<ExportSetting, 'format' | 'scale' | 'suffix'>,
  mode: ExportAffixMode = 'suffix',
): string {
  return formatLayerExportPath(nodeName, setting, mode)
}

/** Human-readable scale token for an All Assets task. Width/height presets
 * keep their semantic `512w`/`512h` labels; multipliers are rounded to at most
 * two decimals so raw IEEE-754 values never leak into the filter UI (#5192). */
export function allAssetScaleLabel(task: Pick<AllAssetTask, 'absoluteSize' | 'scale'>): string {
  if (task.absoluteSize) return `${task.absoluteSize.value}${task.absoluteSize.unit}`
  if (!Number.isFinite(task.scale)) return `${task.scale}x`
  const rounded = Math.round(task.scale * 100) / 100
  return `${Object.is(rounded, -0) ? 0 : rounded}x`
}

/** Stable filter key matching either the semantic width/height token or the
 * exact multiplier, so filtering never relies on the display rounding. */
export function allAssetScaleFilterValue(task: Pick<AllAssetTask, 'absoluteSize' | 'scale'>): string {
  return task.absoluteSize ? `${task.absoluteSize.value}${task.absoluteSize.unit}` : String(task.scale)
}

function classify(doc: DesignDocument, pageId: string, node: DesignNode, setting: ExportSetting, index: number, size: SketchExportSize, hidden: boolean, figmaMode: boolean, sessionScenes?: ExportSceneCache): Pick<AllAssetTask, 'executable' | 'blockReason' | 'pixelCount' | 'width' | 'height'> & { scale?: number } {
  if (hidden) return { executable: false, blockReason: ALL_ASSETS_HIDDEN_REASON, pixelCount: 0 }
  if (size.value === 0) return { executable: false, blockReason: ALL_ASSETS_ROUND_TRIP_REASON, pixelCount: 0 }
  if (!RUNNABLE.has(setting.format)) return { executable: false, blockReason: `不支持的导出格式 ${setting.format}`, pixelCount: 0 }
  try {
    const encoded = layerExportEncoder(setting.format, figmaMode)
    const rowOpts = readLayerExportOptions(doc, node, index)
    const target = (node.kind === 'slice' || !rowOpts.contentsOnly || rowOpts.useAbsoluteBounds)
      ? layerExportTarget(doc, pageId, node, index, figmaMode)
      : layerPresetTarget(doc, node, setting, figmaMode)
    const baseBounds = rasterExportBounds(doc, pageId, target, encoded, sessionScenes)
    const scale = sketchExportScale(size, baseBounds)
    if (!Number.isFinite(scale) || scale < 0.001 || scale > 128) throw new Error('导出倍率必须在 0.001–128 之间')
    const bounds = RASTER.has(encoded) && scale !== 1
      ? rasterExportBounds(doc, pageId, target, encoded, sessionScenes, scale)
      : baseBounds
    const raster = RASTER.has(encoded) ? kernelExportPlan(bounds, scale) : undefined
    const pixelCount = raster ? raster.width * raster.height : 0
    if (!Number.isFinite(pixelCount) || pixelCount < 0) throw new Error('导出尺寸无效')
    const width = raster ? raster.width : Math.max(1, Math.round(bounds.width * scale))
    const height = raster ? raster.height : Math.max(1, Math.round(bounds.height * scale))
    return { executable: true, pixelCount, scale, width, height }
  } catch (error) {
    return { executable: false, blockReason: error instanceof Error ? error.message : String(error), pixelCount: 0 }
  }
}

function excludedDocumentPageIds(doc: DesignDocument): Set<string> {
  const excluded = new Set(internalPageIds(doc))
  for (const library of Object.values(doc.designSystem?.libraries ?? {})) {
    if (library.pageId) excluded.add(library.pageId)
  }
  const auxiliary = doc.designSystem?.sketchContainers?.sketchAuxiliaryPages
  if (auxiliary && typeof auxiliary === 'object' && !Array.isArray(auxiliary)) {
    for (const id of Object.keys(auxiliary)) excluded.add(id)
  }
  for (const page of doc.pages) {
    if ((page as { internalOnly?: unknown }).internalOnly === true || pageDivider(page)) {
      excluded.add(page.id)
    }
  }
  return excluded
}

function owningPageId(doc: DesignDocument, nodeId: string, parents: ParentMap): string | undefined {
  let at: string | undefined = nodeId
  const seen = new Set<string>()
  while (at) {
    if (seen.has(at)) return undefined
    seen.add(at)
    const parent = parents.get(at)
    if (!parent) break
    at = parent
  }
  return at && doc.pages.some(page => page.id === at) ? at : undefined
}

function exportableDocumentPages(doc: DesignDocument, excluded = excludedDocumentPageIds(doc)) {
  return doc.pages.filter(page => !excluded.has(page.id))
}

type ExportEligibilityContext = {
  excludedPages: ReadonlySet<string>
  libraryOwners: ReadonlyMap<string, string>
  parents: ParentMap
}

function hasUserAuthoredExportSettings(
  doc: DesignDocument,
  node: DesignNode,
  context: ExportEligibilityContext,
): boolean {
  if (!node.exportSettings?.length) return false
  if (node.instanceOrigin) {
    const owner = doc.nodes[node.instanceOrigin.owner]
    const override = owner?.instance?.overrides?.[node.instanceOrigin.key]
    return !!override && Object.hasOwn(override, 'exportSettings')
  }
  if (!node.instance) return true
  const rootOverrides = node.instance.overrides?.$root
  if (rootOverrides && Object.hasOwn(rootOverrides, 'exportSettings')) return true
  const masterId = node.instance.componentId
  const master = doc.nodes[masterId]
  if (!master?.exportSettings?.length) return true
  if (context.libraryOwners.has(masterId)) return false
  const masterPageId = owningPageId(doc, masterId, context.parents)
  if (masterPageId && context.excludedPages.has(masterPageId)) return false
  return true
}

function walkPage(doc: DesignDocument, pageId: string, pageName: string, revision: number, into: AllAssetTask[], figmaMode: boolean, sessionScenes: ExportSceneCache, eligibility: ExportEligibilityContext, selected?: ReadonlySet<string>) {
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return
  const visit = (id: string, hidden: boolean) => {
    const node = doc.nodes[id]
    if (!node) return
    const nextHidden = hidden || node.visible === false
    const includeNode = selected ? selected.has(id) : hasUserAuthoredExportSettings(doc, node, eligibility)
    if (includeNode) node.exportSettings?.forEach((setting, index) => {
      const size = readSketchExportSize(doc, node, index)
      const absoluteSize = size.unit === 'x' ? undefined : size
      // Figma presets without a suffix still need distinct files for 512w and
      // 256w; use the width/height token as the suffix instead of colliding.
      const pathSetting = absoluteSize
        ? { ...setting, scale: 1, suffix: figmaMode ? setting.suffix || `@${size.value}${size.unit}` : setting.suffix }
        : setting
      const rowOptions = readLayerExportOptions(doc, node, index)
      const path = formatLayerExportPath(node.name, pathSetting, readSketchExportAffixMode(doc, node, index),
        setting.format === 'svg' && rowOptions.svgCompression === 'gzip' ? 'svgz' : undefined)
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
    const byPage = new Map<string, AllAssetTask[]>()
    for (const task of group) {
      const pageTasks = byPage.get(task.pageId)
      if (pageTasks) pageTasks.push(task)
      else byPage.set(task.pageId, [task])
    }
    if (byPage.size <= 1) continue
    for (const pageTasks of byPage.values()) {
      const sample = pageTasks[0]
      const base = sample.path.includes('/')
        ? `${filename(sample.pageName)}/${sample.path}`
        : `${filename(sample.pageName)}-${sample.path}`
      let candidate = base
      const extension = /\.[^./]+$/.exec(base)?.[0] ?? ''
      const stem = extension ? base.slice(0, -extension.length) : base
      for (let number = 2; used.has(key(candidate)); number++) candidate = `${stem} (${number})${extension}`
      used.add(key(candidate))
      for (const task of pageTasks) {
        task.path = candidate
        if (!task.hidden && !safeAssetRelativePath(candidate)) {
          task.executable = false
          task.blockReason = ALL_ASSETS_PATH_REASON
          task.pixelCount = 0
        }
      }
    }
  }
}

export function planAllAssets(doc: DesignDocument, input: {
  scope: AllAssetScope; pageId: string; revision: number; nodeIds?: readonly string[]; figmaMode?: boolean
}): AllAssetPlan {
  const tasks: AllAssetTask[] = []
  const excludedPages = excludedDocumentPageIds(doc)
  const pages = input.scope === 'document'
    ? exportableDocumentPages(doc, excludedPages)
    : doc.pages.filter(page => page.id === input.pageId)
  const selected = input.scope === 'selection' ? new Set(input.nodeIds) : undefined
  const figmaMode = input.figmaMode === true
  const sessionScenes: ExportSceneCache = new WeakMap()
  const eligibility: ExportEligibilityContext = {
    excludedPages,
    libraryOwners: doc.designSystem ? componentLibraryOwners(doc.designSystem) : new Map(),
    parents: allParents(doc),
  }
  for (const page of pages) walkPage(doc, page.id, page.name, input.revision, tasks, figmaMode, sessionScenes, eligibility, selected)
  if (input.scope === 'document') disambiguateDocumentPaths(tasks)
  return { documentId: doc.id, revision: input.revision, scope: input.scope, pageId: input.pageId, tasks }
}
