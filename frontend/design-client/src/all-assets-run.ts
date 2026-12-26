import { strToU8, zipSync } from 'fflate'
import { digestToHex, readBlobBytes } from './shared/encoding'
import { assetPathKey, conflictingAssetPaths, safeAssetRelativePath } from './export-names'
import {
  ALL_ASSETS_BUDGET_REASON,
  ALL_ASSETS_CANCEL_REASON,
  ALL_ASSETS_CONFLICT_REASON,
  ALL_ASSETS_FILE_LIMIT_REASON,
  ALL_ASSETS_MAX_FILES,
  ALL_ASSETS_PIXEL_BUDGET,
  type AllAssetPlan,
  type AllAssetScope,
  type AllAssetTask,
} from './all-assets-plan'
import { createExportSession, exportImage, layerExportTarget, type ExportSession } from './export'
import { exportPdfQualityScale, fitSketchExport, layerExportColorOutput, layerPresetTarget, readLayerExportOptions } from './export-metadata'
import { layerExportEncoder } from './layer-export-choices'
import {
  needsCustomJpegTranscode,
  needsCustomPngTranscode,
  needsLossyWebpTranscode,
  transcodePngBlob,
  type RasterEncodeOptions,
} from './export-transcode'
import type { DesignDocument } from './model'

export type AllAssetEncoded = { bytes: Uint8Array; width?: number; height?: number }
export type AllAssetEncoder = (
  task: AllAssetTask,
  document: DesignDocument,
  signal: AbortSignal,
  encoding: 'srgb' | 'display-p3' | '',
  rasterOptions?: RasterEncodeOptions,
) => Promise<AllAssetEncoded>
export type AllAssetStatus = 'delivered' | 'failed' | 'cancelled' | 'conflict' | 'blocked'
export type AllAssetItem = {
  task: AllAssetTask
  status: AllAssetStatus
  message?: string
  bytes?: Uint8Array
  sha256?: string
  width?: number
  height?: number
}
export type AllAssetCounts = { selected: number; delivered: number; failed: number; cancelled: number; conflict: number; blocked: number }
export type AllAssetRun = {
  documentId: string
  revision: number
  scope: AllAssetScope
  pageId: string
  items: AllAssetItem[]
  counts: AllAssetCounts
  complete: boolean
}
export type AllAssetManifest = {
  kind: 'futureox-all-assets'
  version: 1
  documentId: string
  revision: number
  scope: AllAssetScope
  pageId: string
  complete: boolean
  counts: AllAssetCounts
  items: {
    id: string
    nodeId: string
    settingId: string
    pageId: string
    revision: number
    format: AllAssetTask['format']
    scale: number
    suffix: string
    path: string
    status: AllAssetStatus
    message?: string
    bytes?: number
    sha256?: string
    width?: number
    height?: number
  }[]
}

const idle = new AbortController().signal

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(copy).set(bytes)
  return copy
}

export function bytesBlob(bytes: Uint8Array, type?: string): Blob {
  return new Blob([arrayBuffer(bytes)], type ? { type } : undefined)
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return digestToHex(await crypto.subtle.digest('SHA-256', arrayBuffer(bytes)))
}

/** One preset, one target. JPG is the existing JPEG encoder. A zero scale never reaches it. */
export async function encodeAllAssetTask(
  task: AllAssetTask,
  document: DesignDocument,
  signal: AbortSignal,
  encoding: 'srgb' | 'display-p3' | '',
  session?: ExportSession,
  remainingPixels = ALL_ASSETS_PIXEL_BUDGET,
  rasterOptions?: RasterEncodeOptions,
): Promise<AllAssetEncoded> {
  if (signal.aborted) throw new Error(ALL_ASSETS_CANCEL_REASON)
  const node = document.nodes[task.nodeId]
  if (!node) throw new Error('图层不存在')
  if (task.scale === 0) throw new Error(task.blockReason || '该预设不能导出')
  const format = layerExportEncoder(task.format, task.figmaMode === true) as 'png' | 'svg' | 'eps' | 'jpeg' | 'webp' | 'avif' | 'pdf' | 'pdf-vector' | 'tiff' | 'heic'
  const isVector = format === 'svg' || format === 'eps' || format === 'pdf-vector'
  const exportScale = task.scale
  const settingIndex = node.exportSettings?.findIndex(s => s.id === task.settingId) ?? -1
  const rowOptions = settingIndex >= 0 ? readLayerExportOptions(document, node, settingIndex) : undefined
  const presetTarget = settingIndex >= 0 && rowOptions
    && (node.kind === 'slice' || !rowOptions.contentsOnly || rowOptions.useAbsoluteBounds)
    ? layerExportTarget(document, task.pageId, node, settingIndex, task.figmaMode === true)
    : layerPresetTarget(document, node, task, task.figmaMode === true)
  const target = isVector
    ? presetTarget
    : fitSketchExport(presetTarget, task.absoluteSize, remainingPixels)
  const effectiveJpegQuality = rasterOptions?.jpegQuality !== undefined
    ? rasterOptions.jpegQuality
    : rowOptions?.jpegQuality
  const effectiveWebpLossless = rasterOptions?.webpLossless !== undefined
    ? rasterOptions.webpLossless
    : rowOptions?.webpLossless
  const effectiveWebpQuality = rasterOptions?.webpQuality !== undefined
    ? rasterOptions.webpQuality
    : rowOptions?.webpQuality
  const runOptions = rowOptions || (format === 'jpeg' && effectiveJpegQuality !== undefined) ? {
    jpegQuality: format === 'jpeg' ? effectiveJpegQuality : undefined,
    svgIncludeId: format === 'svg' ? rowOptions?.svgIncludeId : undefined,
    svgOutlineText: format === 'svg' ? rowOptions?.svgOutlineText : undefined,
    svgSimplifyStroke: format === 'svg' ? rowOptions?.svgSimplifyStroke : undefined,
    svgCompression: format === 'svg' ? rowOptions?.svgCompression : undefined,
    pdfRasterScale: format === 'pdf-vector' && rowOptions ? exportPdfQualityScale(rowOptions.pdfQuality) : undefined,
  } : undefined
  const effectiveEncoding = rowOptions?.colorProfile === 'DISPLAY_P3' ? 'display-p3'
    : rowOptions?.colorProfile === 'SRGB' ? 'srgb' : encoding
  const colorOutput = layerExportColorOutput(document, node.id, effectiveEncoding)
  const mergedRasterOptions: RasterEncodeOptions = {
    ...rasterOptions,
    ...(effectiveJpegQuality !== undefined ? { jpegQuality: effectiveJpegQuality } : {}),
    ...(format === 'webp' && effectiveWebpLossless !== undefined ? { webpLossless: effectiveWebpLossless } : {}),
    ...(format === 'webp' && effectiveWebpQuality !== undefined ? { webpQuality: effectiveWebpQuality } : {}),
    ...(rowOptions && {
      saveForWeb: rasterOptions?.saveForWeb ?? rowOptions.saveForWeb,
      interlacePng: rasterOptions?.interlacePng ?? rowOptions.interlacePng,
      progressiveJpeg: rasterOptions?.progressiveJpeg ?? rowOptions.progressiveJpeg,
    }),
  }
  const customPng = format === 'png' && needsCustomPngTranscode(mergedRasterOptions)
  const customJpeg = format === 'jpeg' && needsCustomJpegTranscode(mergedRasterOptions)
  const lossyWebp = format === 'webp' && needsLossyWebpTranscode(mergedRasterOptions)
  const renderFormat = customJpeg || lossyWebp ? 'png' : format
  const asset = session
    ? await session.exportImage(task.pageId, renderFormat, exportScale, colorOutput, target, runOptions)
    : await exportImage(document, task.pageId, renderFormat, exportScale, colorOutput, signal, target, runOptions)
  if (signal.aborted) throw new Error(ALL_ASSETS_CANCEL_REASON)
  const transcodeOptions = {
    ...mergedRasterOptions,
    ...(colorOutput?.space === 'display-p3' ? { colorSpace: 'display-p3' as const } : {}),
  }
  const finalBlob = customPng
    ? (await transcodePngBlob(asset.blob, 'png', task.scale, transcodeOptions)).blob
    : customJpeg
      ? (await transcodePngBlob(asset.blob, 'jpeg', task.scale, transcodeOptions)).blob
      : lossyWebp
        ? (await transcodePngBlob(asset.blob, 'webp', task.scale, transcodeOptions)).blob
        : asset.blob
  if (signal.aborted) throw new Error(ALL_ASSETS_CANCEL_REASON)
  const bytes = await readBlobBytes(finalBlob)
  return { bytes, width: asset.width, height: asset.height }
}

function countsOf(items: AllAssetItem[]): AllAssetCounts {
  return {
    selected: items.length,
    delivered: items.filter(item => item.status === 'delivered').length,
    failed: items.filter(item => item.status === 'failed').length,
    cancelled: items.filter(item => item.status === 'cancelled').length,
    conflict: items.filter(item => item.status === 'conflict').length,
    blocked: items.filter(item => item.status === 'blocked').length,
  }
}

function finish(meta: Pick<AllAssetRun, 'documentId' | 'revision' | 'scope' | 'pageId'>, items: AllAssetItem[]): AllAssetRun {
  const counts = countsOf(items)
  return { ...meta, items, counts, complete: items.length > 0 && counts.delivered === items.length }
}

function cancelled(message: string, signal: AbortSignal): boolean {
  return signal.aborted || message.includes('已取消导出') || message.includes('导出已取消')
}

export async function runAllAssets(input: {
  document: DesignDocument
  plan: AllAssetPlan
  selectedIds: ReadonlySet<string>
  encoding: 'srgb' | 'display-p3' | ''
  signal?: AbortSignal
  encode?: AllAssetEncoder
  onItem?: (item: AllAssetItem) => void
  rasterOptions?: RasterEncodeOptions
}): Promise<AllAssetRun> {
  const customEncode = input.encode
  const signal = input.signal ?? idle
  const selected = input.plan.tasks.filter(task => input.selectedIds.has(task.id))
  const conflicts = conflictingAssetPaths(selected.filter(task => task.executable).map(task => task.path))
  let pixels = 0
  for (const task of selected) {
    if (!task.executable || conflicts.has(assetPathKey(task.path))) continue
    pixels += task.pixelCount
  }
  const overFileLimit = selected.length > ALL_ASSETS_MAX_FILES
  const overBudget = pixels > ALL_ASSETS_PIXEL_BUDGET
  const session = customEncode || overBudget || overFileLimit ? undefined : createExportSession(input.document, signal)
  const items: AllAssetItem[] = []
  try {
    for (const task of selected) {
      let item: AllAssetItem
      const collision = task.executable && conflicts.has(assetPathKey(task.path))
      if (!task.executable) item = { task, status: 'blocked', message: task.blockReason || '该预设不能导出' }
      else if (collision) item = { task, status: 'conflict', message: ALL_ASSETS_CONFLICT_REASON }
      else if (overFileLimit) item = { task, status: 'blocked', message: ALL_ASSETS_FILE_LIMIT_REASON }
      else if (overBudget) item = { task, status: 'blocked', message: ALL_ASSETS_BUDGET_REASON }
      else if (signal.aborted) item = { task, status: 'cancelled', message: ALL_ASSETS_CANCEL_REASON }
      else {
        try {
          const encoded = customEncode
            ? await customEncode(task, input.document, signal, input.encoding, input.rasterOptions)
            : await encodeAllAssetTask(task, input.document, signal, input.encoding, session,
              ALL_ASSETS_PIXEL_BUDGET - pixels + task.pixelCount, input.rasterOptions)
          if (task.absoluteSize && task.pixelCount && encoded.width && encoded.height)
            pixels += encoded.width * encoded.height - task.pixelCount
          if (signal.aborted) throw new Error(ALL_ASSETS_CANCEL_REASON)
          if (!encoded.bytes.byteLength) throw new Error('导出结果为空')
          const sha256 = await sha256Hex(encoded.bytes)
          if (signal.aborted) throw new Error(ALL_ASSETS_CANCEL_REASON)
          item = { task, status: 'delivered', bytes: encoded.bytes, sha256, width: encoded.width, height: encoded.height }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          item = { task, status: cancelled(message, signal) ? 'cancelled' : 'failed', message }
        }
      }
      items.push(item)
      input.onItem?.(item)
    }
    return finish(input.plan, items)
  } finally {
    session?.dispose()
  }
}

export function mergeAllAssetRuns(previous: AllAssetRun, next: AllAssetRun): AllAssetRun {
  if (previous.documentId !== next.documentId || previous.revision !== next.revision ||
      previous.scope !== next.scope || previous.pageId !== next.pageId) return next
  const replaced = new Map(next.items.map(item => [item.task.id, item]))
  const items = previous.items.map(item => replaced.get(item.task.id) ?? item)
  for (const item of next.items) if (!previous.items.some(current => current.task.id === item.task.id)) items.push(item)
  return finish({ ...next, revision: next.revision }, items)
}

export function allAssetsStatusText(run: AllAssetRun, english: boolean): string {
  if (run.complete && run.counts.delivered === 1) {
    const path = run.items[0]?.task.path ?? ''
    return english ? `Exported ${path}` : `已导出 ${path}`
  }
  if (run.complete) return english ? `Exported ${run.counts.delivered} files` : `已导出 ${run.counts.delivered} 个文件`
  const pending = run.counts.failed + run.counts.cancelled + run.counts.conflict + run.counts.blocked
  const head = english ? `Delivered ${run.counts.delivered}, not delivered ${pending}` : `已交付 ${run.counts.delivered} 个，未交付 ${pending} 个`
  const parts = [
    run.counts.failed ? (english ? `failed ${run.counts.failed}` : `失败 ${run.counts.failed}`) : '',
    run.counts.cancelled ? (english ? `cancelled ${run.counts.cancelled}` : `取消 ${run.counts.cancelled}`) : '',
    run.counts.conflict ? (english ? `name conflicts ${run.counts.conflict}` : `同名冲突 ${run.counts.conflict}`) : '',
    run.counts.blocked ? (english ? `blocked ${run.counts.blocked}` : `未导出 ${run.counts.blocked}`) : '',
  ].filter(Boolean)
  return parts.length ? `${head} (${parts.join(english ? ', ' : '，')})` : head
}

export function allAssetsManifest(run: AllAssetRun): AllAssetManifest {
  return {
    kind: 'futureox-all-assets',
    version: 1,
    documentId: run.documentId,
    revision: run.revision,
    scope: run.scope,
    pageId: run.pageId,
    complete: run.complete,
    counts: run.counts,
    items: run.items.map(item => ({
      id: item.task.id,
      nodeId: item.task.nodeId,
      settingId: item.task.settingId,
      pageId: item.task.pageId,
      revision: item.task.revision,
      format: item.task.format,
      scale: item.task.scale,
      suffix: item.task.suffix,
      path: item.task.path,
      status: item.status,
      message: item.message,
      bytes: item.bytes?.byteLength,
      sha256: item.sha256,
      width: item.width,
      height: item.height,
    })),
  }
}

/** ZIP entries are the delivered bytes plus a manifest. A partial run stays partial in `complete`. */
export function allAssetsZip(run: AllAssetRun): Uint8Array {
  const delivered = run.items.filter(item => item.status === 'delivered' && item.bytes)
  if (delivered.length > ALL_ASSETS_MAX_FILES || run.items.length > ALL_ASSETS_MAX_FILES)
    throw new Error(ALL_ASSETS_FILE_LIMIT_REASON)
  const paths = delivered.map(item => item.task.path)
  if (!paths.every(safeAssetRelativePath) || conflictingAssetPaths(paths).size)
    throw new Error('导出路径无效或重复，未打包')
  const files = Object.fromEntries(delivered.map(item => [item.task.path, item.bytes!]))
  files['manifest.json'] = strToU8(`${JSON.stringify(allAssetsManifest(run))}\n`)
  // ZIP stores a DOS local timestamp without a time zone. fflate extracts
  // local date fields, so construct its fixed lower bound in local time.
  return zipSync(files, { level: 0, mtime: new Date(1980, 0, 1) })
}
