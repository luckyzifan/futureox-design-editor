import type { DesignDocument } from '../model'
import type { ExportTarget } from '../export-metadata'
import { sliceExportTarget } from '../export-metadata'
import { scene } from '../geometry'
import { kernelExportLayout, ensureKernelLayoutEngine, kernelExportPlan } from '../kernel/picking'
import { createProtectedNodeScope, protectedNodeReason, protectedPageIds } from '../protected-node'
import { AutomationError, type AutomationMethod } from './types'
import { resourceLimits } from '../resource-budget'

function hiddenOrProtectedPageIds(document: DesignDocument): Set<string> {
  const hidden = protectedPageIds(document)
  const directInternal = (document as { internalPages?: unknown }).internalPages
  if (Array.isArray(directInternal)) {
    for (const id of directInternal) {
      if (typeof id === 'string') hidden.add(id)
    }
  }
  for (const page of document.pages) {
    if ((page as { internalOnly?: unknown }).internalOnly === true) hidden.add(page.id)
  }
  return hidden
}

const rasterResourceLimits = resourceLimits()
export const RASTER_LIMITS = Object.freeze({ pixels: rasterResourceLimits.maxExportPixels, maxSide: rasterResourceLimits.maxExportSide, scales: rasterResourceLimits.maxExportScales, nodeIds: rasterResourceLimits.maxSmartSelectionLayers, bytes: rasterResourceLimits.maxExportFileBytes, artifacts: rasterResourceLimits.maxExportPresets, chunkBytes: 64 * 1024, lifetimeMs: 5 * 60_000 })
const idSchema = { type: 'string', minLength: 1, maxLength: 512 }
export const rasterMethods: AutomationMethod[] = [
  { name: 'raster.export', mutates: false, description: `Export exact product CPU PNG/JPEG/WebP pixels at 1x/2x/3x or custom scales. Page padding defaults to zero; selection and authored slice targets share the UI exporter. Returns immutable session-local artifact handles; use raster.read in bounded chunks, then raster.release. Up to ${RASTER_LIMITS.pixels} total pixels; never silently reduces scale. PNG preserves transparency; CPU export is not GPU screenshot equivalence.`, inputSchema: { type: 'object', additionalProperties: false, properties: {
    pageId: idSchema, nodeIds: { type: 'array', minItems: 1, maxItems: RASTER_LIMITS.nodeIds, uniqueItems: true, items: idSchema }, sliceId: idSchema,
    padding: { type: 'number', minimum: 0, maximum: 1000000 }, format: { type: 'string', enum: ['png', 'jpeg', 'webp'] },
    scales: { type: 'array', minItems: 1, maxItems: RASTER_LIMITS.scales, uniqueItems: true, items: { type: 'number', minimum: 0.001, maximum: 128 } },
  } } },
  { name: 'raster.read', mutates: false, description: 'Read at most 64 KiB of an immutable raster artifact as base64. Offset is in bytes; repeat until nextOffset equals totalBytes. Handles belong to the authorized session and expire after five minutes.', inputSchema: { type: 'object', additionalProperties: false, required: ['artifactId'], properties: { artifactId: idSchema, offset: { type: 'integer', minimum: 0 }, length: { type: 'integer', minimum: 1, maximum: RASTER_LIMITS.chunkBytes } } } },
  { name: 'raster.release', mutates: false, description: 'Release one session-local raster artifact after saving its bytes.', inputSchema: { type: 'object', additionalProperties: false, required: ['artifactId'], properties: { artifactId: idSchema } } },
]
export function rasterParams(input: Record<string, unknown>) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['pageId', 'nodeIds', 'sliceId', 'padding', 'format', 'scales'].includes(k))) throw new AutomationError('invalid_params', 'Unknown raster export option')
  for (const key of ['pageId', 'sliceId']) if (input[key] !== undefined && (typeof input[key] !== 'string' || !(input[key] as string).length || (input[key] as string).length > 512)) throw new AutomationError('invalid_params', `Invalid ${key}`)
  const nodeIds = input.nodeIds as string[] | undefined
  if (nodeIds !== undefined && (!Array.isArray(nodeIds) || !nodeIds.length || nodeIds.length > RASTER_LIMITS.nodeIds || nodeIds.some(id => typeof id !== 'string' || !id.length || id.length > 512) || new Set(nodeIds).size !== nodeIds.length)) throw new AutomationError('invalid_params', 'Invalid raster selection')
  if (nodeIds && input.sliceId !== undefined || input.padding !== undefined && (nodeIds || input.sliceId !== undefined)) throw new AutomationError('invalid_params', 'Choose page, nodeIds or sliceId; padding is page-only')
  if (input.padding !== undefined && (typeof input.padding !== 'number' || !Number.isFinite(input.padding) || input.padding < 0 || input.padding > 1e6)) throw new AutomationError('invalid_params', 'Invalid page padding')
  const format = input.format ?? 'png', scales = input.scales ?? [1]
  if (!['png', 'jpeg', 'webp'].includes(format as string)) throw new AutomationError('invalid_params', 'Unsupported raster format')
  if (!Array.isArray(scales) || !scales.length || scales.length > RASTER_LIMITS.scales || new Set(scales).size !== scales.length || scales.some(s => typeof s !== 'number' || !Number.isFinite(s) || s < 0.001 || s > 128)) throw new AutomationError('invalid_params', `Provide 1–${RASTER_LIMITS.scales} distinct scales between 0.001 and 128`)
  return { pageId: input.pageId as string | undefined, nodeIds, sliceId: input.sliceId as string | undefined, padding: input.padding as number | undefined, format: format as 'png' | 'jpeg' | 'webp', scales: scales as number[] }
}
export async function captureRaster(document: DesignDocument, input: Record<string, unknown>, signal: AbortSignal) {
  const options = rasterParams(input)
  signal.throwIfAborted()
  const hiddenPages = hiddenOrProtectedPageIds(document)
  const requestedPageId = options.pageId ?? document.pages.find(p => !hiddenPages.has(p.id))?.id
  if (!requestedPageId || !document.pages.some(p => p.id === requestedPageId)) {
    if (options.pageId === undefined && document.pages.length > 0) {
      throw new AutomationError('protected_page', 'Cannot export raster from a protected, internal, or read-only library page')
    }
    throw new AutomationError('invalid_params', 'Raster page does not exist')
  }
  if (hiddenPages.has(requestedPageId)) {
    throw new AutomationError('protected_page', 'Cannot export raster from a protected, internal, or read-only library page')
  }
  const protectedScope = { ...createProtectedNodeScope(document), protectedPages: hiddenPages }
  if (options.sliceId && protectedNodeReason(document, options.sliceId, protectedScope) !== null) {
    throw new AutomationError('protected_page', 'Cannot export raster from a protected, internal, or read-only library layer')
  }
  if (options.nodeIds?.some(id => protectedNodeReason(document, id, protectedScope) !== null)) {
    throw new AutomationError('protected_page', 'Cannot export raster from a protected, internal, or read-only library layer')
  }
  await ensureKernelLayoutEngine()
  signal.throwIfAborted()
  const doc = kernelExportLayout(document, requestedPageId), pageId = requestedPageId
  if (!doc.pages.some(p => p.id === pageId)) throw new AutomationError('invalid_params', 'Raster page does not exist')
  if (hiddenOrProtectedPageIds(doc).has(pageId)) {
    throw new AutomationError('protected_page', 'Cannot export raster from a protected, internal, or read-only library page')
  }
  if (options.sliceId && !scene(doc, pageId).some(e => e.id === options.sliceId)) throw new AutomationError('invalid_params', 'Slice is not on the selected page')
  const target: ExportTarget = options.sliceId ? sliceExportTarget(doc, options.sliceId) : options.nodeIds ? { kind: 'selection', nodeIds: options.nodeIds } : { kind: 'page', padding: options.padding ?? 0 }
  const { rasterExportBounds, exportRasterBatch } = await import('../export')
  signal.throwIfAborted()
  const bounds = rasterExportBounds(doc, pageId, target, options.format)
  const plans = options.scales.map(scale => {
    const width = Math.ceil(bounds.width * scale), height = Math.ceil(bounds.height * scale)
    if (![width, height].every(n => Number.isSafeInteger(n) && n >= 1 && n <= RASTER_LIMITS.maxSide) || width * height > RASTER_LIMITS.pixels) throw new AutomationError('raster_limit', `Raster dimensions exceed ${RASTER_LIMITS.maxSide} per side or ${RASTER_LIMITS.pixels} pixels`)
    return kernelExportPlan(bounds, scale)
  })
  if (plans.reduce((sum, p) => sum + p.width * p.height, 0) > RASTER_LIMITS.pixels) throw new AutomationError('raster_limit', `Raster batch exceeds ${RASTER_LIMITS.pixels} pixels`)
  if (typeof Worker !== 'function') throw new AutomationError('renderer_unavailable', 'Product CPU raster export requires a renderer Worker')
  const assets = await exportRasterBatch(doc, pageId, options.scales, target, undefined, signal, options.format)
  signal.throwIfAborted()
  if (assets.length !== plans.length || assets.some((asset, i) => asset.backend !== 'cpu' || asset.blob.type !== `image/${options.format}` || !asset.blob.size || asset.width !== plans[i].width || asset.height !== plans[i].height)) throw new AutomationError('invalid_raster', 'Raster renderer returned inconsistent dimensions or format')
  if (assets.reduce((sum, a) => sum + a.blob.size, 0) > RASTER_LIMITS.bytes) throw new AutomationError('response_limit', `Encoded raster batch exceeds ${Math.round(RASTER_LIMITS.bytes / 1024 / 1024)} MiB`)
  return { assets, pageId, target: target.kind, bounds, nodeIds: options.nodeIds ?? [], sliceId: options.sliceId, renderer: 'product-cpu-export', screenshot: false }
}
