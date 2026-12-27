import { emptySystem } from './design-system'
import { documentCapacity } from './document-capacity'
import { cloneValue } from './draft'
import { isEmbeddedRasterUri } from './embedded-raster'
import { MAX_FIG_IMAGE_URI_BYTES } from './import-fig-image'
import { uid, type DesignDocument, type DesignNode, type Effect, type Paint, type Stroke } from './model'
import { isValidPatternSourceInDoc } from './pattern-source-picker'
import { isRasterReference, RASTER_REF } from './raster-assets'
import { resourceLimits } from './resource-budget'
import {
  bumpEffectSchemaVersion,
  bumpPaintSchemaVersion,
  bumpStrokeSchemaVersion,
  supportsIndividualStrokes,
} from './schema-features'
import { supportsStrokeAlignment } from './stroke-profile'
import { clearWholeTextRunColor } from './text'
import {
  sanitizeEffectValueForUnmanaged,
  sanitizePaintValueForUnmanaged,
  sanitizeStrokeValueForUnmanaged,
} from './unmanaged-colors'

/** Single-row editing for the inspector Fill/Stroke/Effect stacks. The clipboard
 * is app-local and only ever carries one authored row (including gradients,
 * image/video payloads, variable bindings, and Sketch color receipts), so
 * pasting cannot replace a whole layer stack. */
export type PaintRowField = 'fills' | 'strokes'
export type StyleRowField = PaintRowField | 'effects'
export type CopyPaintRowContext = { node?: DesignNode; index?: number; document?: DesignDocument }
const styleLimits = resourceLimits()
const MAX_PAINT_ROWS = styleLimits.maxFillsPerLayer
const MAX_STROKE_ROWS = styleLimits.maxStrokesPerLayer
const MAX_EFFECT_ROWS = styleLimits.maxEffectsPerLayer
const metadataReceiptPrefixes = ['sketchSwatchID.', 'sketchAdaptableColor.', 'sketchColorModel.'] as const
type ReceiptPrefix = (typeof metadataReceiptPrefixes)[number]
type CapturedReceipt = { receipt: ReceiptPrefix; suffix: string; value: string }
type CopiedRow = {
  field: StyleRowField
  value: Paint | Stroke | Effect
  sourceDocumentId?: string
  rasterAsset?: { key: string; uri: string }
  bindings?: Array<[string, string]>
  nodeReceipts?: CapturedReceipt[]
  metadataReceipts?: CapturedReceipt[]
}

let copied: CopiedRow | null = null

function nodeMetadataEntry(
  document: DesignDocument | undefined,
  nodeId: string,
): { bindings?: Record<string, string> } | undefined {
  const metadata = document?.designSystem?.sketchContainers?.nodeMetadata as
    | Record<string, { bindings?: Record<string, string> }>
    | undefined
  return metadata?.[nodeId]
}

function captureRowReceipts(
  bindings: Record<string, string> | undefined,
  field: StyleRowField,
  index: number,
): CapturedReceipt[] {
  if (!bindings || (field !== 'fills' && field !== 'strokes')) return []
  const slotPrefix = field === 'fills' ? 'fill.' : 'border.'
  const captured: CapturedReceipt[] = []
  for (const [path, value] of Object.entries(bindings)) {
    for (const receipt of metadataReceiptPrefixes) {
      if (!path.startsWith(receipt + slotPrefix)) continue
      const rest = path.slice((receipt + slotPrefix).length)
      const dot = rest.indexOf('.')
      const raw = dot < 0 ? rest : rest.slice(0, dot)
      if (!/^\d+$/.test(raw) || Number(raw) !== index) continue
      captured.push({ receipt, suffix: dot < 0 ? '' : rest.slice(dot), value })
      break
    }
  }
  return captured
}

export function copyPaintRow(
  field: StyleRowField,
  source: Paint | Stroke | Effect,
  context?: CopyPaintRowContext,
) {
  const index = context?.index
  const node = context?.node
  const sourceDocumentId = context?.document?.id
  const validIndex = typeof index === 'number' && Number.isInteger(index) && index >= 0
  const prefix = `${field}.`
  const bindings: Array<[string, string]> = []
  if (sourceDocumentId && node?.bindings && validIndex) {
    for (const [path, varId] of Object.entries(node.bindings)) {
      const parsed = indexedBinding(path, prefix)
      if (parsed && parsed.index === index) bindings.push([parsed.suffix, varId])
    }
  }
  const nodeReceipts = sourceDocumentId && node?.bindings && validIndex
    ? captureRowReceipts(node.bindings, field, index)
    : []
  const metaEntry = sourceDocumentId && node ? nodeMetadataEntry(context?.document, node.id) : undefined
  const metadataReceipts = metaEntry?.bindings && validIndex
    ? captureRowReceipts(metaEntry.bindings, field, index)
    : []
  const sourcePaint = field === 'fills'
    ? (source as Paint)
    : field === 'strokes'
      ? (source as Stroke).paint
      : undefined
  let rasterAsset: { key: string; uri: string } | undefined
  if (
    sourcePaint?.kind === 'image' &&
    typeof sourcePaint.image === 'string' &&
    isRasterReference(sourcePaint.image)
  ) {
    const table = context?.document?.designSystem?.rasterAssets
    if (table && Object.hasOwn(table, sourcePaint.image)) {
      const uri = table[sourcePaint.image]
      if (typeof uri === 'string' && isEmbeddedRasterUri(uri)) {
        rasterAsset = { key: sourcePaint.image, uri }
      }
    }
  }
  copied = {
    field,
    value: cloneValue(source),
    ...(sourceDocumentId ? { sourceDocumentId } : {}),
    ...(rasterAsset ? { rasterAsset } : {}),
    ...(bindings.length ? { bindings } : {}),
    ...(nodeReceipts.length ? { nodeReceipts } : {}),
    ...(metadataReceipts.length ? { metadataReceipts } : {}),
  }
}

export function hasCopiedPaintRow(field: StyleRowField) {
  return copied?.field === field
}

export function readCopiedPaintRow(field: 'fills'): Paint | undefined
export function readCopiedPaintRow(field: 'strokes'): Stroke | undefined
export function readCopiedPaintRow(field: 'effects'): Effect | undefined
export function readCopiedPaintRow(field: StyleRowField): Paint | Stroke | Effect | undefined
export function readCopiedPaintRow(field: StyleRowField): Paint | Stroke | Effect | undefined {
  return copied?.field === field ? cloneValue(copied.value) : undefined
}

export function resetPaintRowClipboard() {
  copied = null
}

type ManagedContext = boolean | { colorManagement?: unknown }
function managedDocument(value: ManagedContext): boolean {
  return typeof value === 'boolean' ? value : !!value.colorManagement
}

function freshPaint(source: Paint, managed: ManagedContext = true): Paint {
  const next = { ...cloneValue(source), id: uid() }
  sanitizePaintValueForUnmanaged(next, managedDocument(managed))
  return next
}

function freshStroke(source: Stroke, managed: ManagedContext = true): Stroke {
  const copiedStroke = cloneValue(source)
  const next = { ...copiedStroke, id: uid(), paint: { ...copiedStroke.paint, id: uid() } }
  sanitizeStrokeValueForUnmanaged(next, managedDocument(managed))
  return next
}

function freshEffect(source: Effect, managed: ManagedContext = true): Effect {
  const next = { ...cloneValue(source), id: uid() }
  sanitizeEffectValueForUnmanaged(next, managedDocument(managed))
  return next
}

function removeBindingsWhere(node: DesignNode, drop: (path: string) => boolean) {
  if (!node.bindings) return
  const next: Record<string, string> = {}
  let changed = false
  for (const [path, id] of Object.entries(node.bindings)) {
    if (drop(path)) changed = true
    else next[path] = id
  }
  if (!changed) return
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

function indexedBinding(path: string, prefix: string) {
  if (!path.startsWith(prefix)) return undefined
  const rest = path.slice(prefix.length)
  const dot = rest.indexOf('.')
  const raw = dot < 0 ? rest : rest.slice(0, dot)
  if (!/^\d+$/.test(raw)) return undefined
  const index = Number(raw)
  if (!Number.isSafeInteger(index)) return undefined
  return { index, suffix: dot < 0 ? '' : rest.slice(dot) }
}

/** Native color receipts address paints by row slot (`fill.N` / `border.N`) and
 * optional gradient stop (`stop.M`). They must follow their paint row when it
 * moves, is deleted or is duplicated, or a stale payload can be pasted onto a
 * different fill on export. */
function indexedReceiptBinding(path: string, field: 'fills' | 'strokes' | 'effects') {
  if (field !== 'fills' && field !== 'strokes') return undefined
  const slotPrefix = field === 'fills' ? 'fill.' : 'border.'
  for (const receipt of metadataReceiptPrefixes) {
    if (!path.startsWith(receipt)) continue
    const slot = path.slice(receipt.length)
    if (!slot.startsWith(slotPrefix)) return undefined
    const rest = slot.slice(slotPrefix.length)
    const dot = rest.indexOf('.')
    const raw = dot < 0 ? rest : rest.slice(0, dot)
    if (!/^\d+$/.test(raw)) return undefined
    const index = Number(raw)
    if (!Number.isSafeInteger(index)) return undefined
    return {
      prefix: `${receipt}${slotPrefix}`,
      index,
      suffix: dot < 0 ? '' : rest.slice(dot),
    }
  }
  return undefined
}

/** Paint/stroke/effect bindings are index-addressed. Deleting or moving a row
 * must move the binding with that row instead of silently retargeting its
 * peer (`fills.0.color` would otherwise become the color of the next fill). */
function remapIndexedBindings(
  node: DesignNode,
  field: 'fills' | 'strokes' | 'effects',
  index: (at: number) => number | undefined,
) {
  if (!node.bindings) return
  const prefix = `${field}.`
  const next: Record<string, string> = {}
  let changed = false
  for (const [path, id] of Object.entries(node.bindings)) {
    const parsed = indexedBinding(path, prefix)
    if (parsed) {
      const target = index(parsed.index)
      if (target === undefined) {
        changed = true
        continue
      }
      const mapped = `${prefix}${target}${parsed.suffix}`
      if (mapped !== path || target !== parsed.index) changed = true
      next[mapped] = id
      continue
    }
    const receipt = indexedReceiptBinding(path, field)
    if (receipt) {
      const target = index(receipt.index)
      if (target === undefined) {
        changed = true
        continue
      }
      const mapped = `${receipt.prefix}${target}${receipt.suffix}`
      if (mapped !== path || target !== receipt.index) changed = true
      next[mapped] = id
      continue
    }
    next[path] = id
  }
  if (!changed && Object.keys(next).length === Object.keys(node.bindings).length) return
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

function remapMetadataReceiptBindings(
  document: DesignDocument | undefined,
  nodeId: string,
  field: StyleRowField,
  index: (at: number) => number | undefined,
) {
  const owner = nodeMetadataEntry(document, nodeId)
  const bindings = owner?.bindings
  if (!owner || !bindings) return
  const next: Record<string, string> = {}
  let changed = false
  for (const [path, value] of Object.entries(bindings)) {
    const receipt = indexedReceiptBinding(path, field)
    if (receipt) {
      const target = index(receipt.index)
      if (target === undefined) {
        changed = true
        continue
      }
      const mapped = `${receipt.prefix}${target}${receipt.suffix}`
      if (mapped !== path || target !== receipt.index) changed = true
      next[mapped] = value
      continue
    }
    next[path] = value
  }
  if (!changed && Object.keys(next).length === Object.keys(bindings).length) return
  if (Object.keys(next).length) owner.bindings = next
  else delete owner.bindings
}

function duplicateMetadataReceiptBindings(
  document: DesignDocument | undefined,
  nodeId: string,
  field: StyleRowField,
  index: number,
) {
  const owner = nodeMetadataEntry(document, nodeId)
  const bindings = owner?.bindings
  if (!owner || !bindings) return
  const next: Record<string, string> = {}
  const duplicated: Array<[string, string]> = []
  let changed = false
  for (const [path, value] of Object.entries(bindings)) {
    const receipt = indexedReceiptBinding(path, field)
    if (receipt) {
      if (receipt.index === index) {
        next[path] = value
        duplicated.push([`${receipt.prefix}${index + 1}${receipt.suffix}`, value])
      } else if (receipt.index > index) {
        next[`${receipt.prefix}${receipt.index + 1}${receipt.suffix}`] = value
        changed = true
      } else next[path] = value
      continue
    }
    next[path] = value
  }
  if (duplicated.length) changed = true
  for (const [path, value] of duplicated) next[path] = value
  if (!changed) return
  if (Object.keys(next).length) owner.bindings = next
  else delete owner.bindings
}

function rangeMove(from: number, to: number) {
  return (at: number) => {
    if (at === from) return to
    if (from < to) return at > from && at <= to ? at - 1 : at
    return at >= to && at < from ? at + 1 : at
  }
}

function duplicateIndexedBindings(
  node: DesignNode,
  field: 'fills' | 'strokes' | 'effects',
  index: number,
) {
  if (!node.bindings) return
  const prefix = `${field}.`
  const next: Record<string, string> = {}
  const copied: Array<[string, string]> = []
  let changed = false
  for (const [path, id] of Object.entries(node.bindings)) {
    const parsed = indexedBinding(path, prefix)
    if (parsed) {
      if (parsed.index === index) {
        next[path] = id
        copied.push([`${prefix}${index + 1}${parsed.suffix}`, id])
      } else if (parsed.index > index) {
        next[`${prefix}${parsed.index + 1}${parsed.suffix}`] = id
        changed = true
      } else next[path] = id
      continue
    }
    const receipt = indexedReceiptBinding(path, field)
    if (receipt) {
      if (receipt.index === index) {
        next[path] = id
        copied.push([`${receipt.prefix}${index + 1}${receipt.suffix}`, id])
      } else if (receipt.index > index) {
        next[`${receipt.prefix}${receipt.index + 1}${receipt.suffix}`] = id
        changed = true
      } else next[path] = id
      continue
    }
    next[path] = id
  }
  if (copied.length) changed = true
  for (const [path, id] of copied) next[path] = id
  if (!changed) return
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

function paintStopPrefix(field: PaintRowField, index: number) {
  return field === 'fills' ? `fills.${index}.stops.` : `strokes.${index}.paint.stops.`
}

/** Identity-preserving old→new stop index mapping for stop binding edits.
 * Reference equality covers unchanged stops after sort/delete/append, flip is
 * detected by the mirrored offset/color sequence, and the remaining ordered
 * matches cover in-place color/position edits without moving a binding onto a
 * new or deleted stop. */
function stopMoveMap(
  previous: Paint['stops'],
  next: Paint['stops'],
): Map<number, number> {
  const map = new Map<number, number>()
  const used = new Set<number>()
  const reversed = previous.length > 0 && previous.length === next.length &&
    previous.every((stop, i) => {
      const candidate = next[previous.length - 1 - i]
      const mirrored = Math.max(0, Math.min(1, Number((1 - stop.offset).toFixed(6))))
      return candidate?.color === stop.color && Math.abs(candidate.offset - mirrored) <= 1e-6
    })
  if (reversed) {
    previous.forEach((_, i) => map.set(i, previous.length - 1 - i))
    return map
  }
  const take = (oldIndex: number, newIndex: number) => {
    map.set(oldIndex, newIndex)
    used.add(newIndex)
  }
  previous.forEach((stop, i) => {
    const j = next.findIndex((candidate, k) => !used.has(k) && candidate === stop)
    if (j >= 0) take(i, j)
  })
  previous.forEach((stop, i) => {
    if (map.has(i)) return
    const j = next.findIndex((candidate, k) =>
      !used.has(k) && candidate.color === stop.color && Math.abs(candidate.offset - stop.offset) <= 1e-9)
    if (j >= 0) take(i, j)
  })
  previous.forEach((stop, i) => {
    if (map.has(i)) return
    const candidates = next
      .map((candidate, k) => ({ candidate, k }))
      .filter(({ candidate, k }) => !used.has(k) && candidate.color === stop.color)
    if (candidates.length === 1) take(i, candidates[0].k)
  })
  const unmatchedOld = previous.map((_, i) => i).filter(i => !map.has(i))
  const unmatchedNew = next.map((_, i) => i).filter(i => !used.has(i))
  if (unmatchedOld.length === 1 && unmatchedNew.length === 1 && previous.length === next.length) {
    take(unmatchedOld[0], unmatchedNew[0])
    return map
  }
  for (const i of unmatchedOld) {
    if (!used.has(i) && next[i] && !used.has(i) &&
        (next[i].color === previous[i].color || Math.abs(next[i].offset - previous[i].offset) <= 1e-9)) {
      take(i, i)
    }
  }
  return map
}

function remapMetadataStopBindings(
  bindings: Record<string, unknown>,
  field: PaintRowField,
  paintIndex: number,
  mapping: Map<number, number>,
  previousStops?: Paint['stops'],
  stops?: Paint['stops'],
): boolean {
  const slotPrefix = field === 'fills'
    ? `fill.${paintIndex}.stop.`
    : `border.${paintIndex}.stop.`
  const receiptPrefixes = ['sketchSwatchID.', 'sketchAdaptableColor.', 'sketchColorModel.']
  const next: Record<string, unknown> = {}
  let changed = false
  for (const [key, value] of Object.entries(bindings)) {
    let matched = false
    for (const receipt of receiptPrefixes) {
      if (!key.startsWith(receipt + slotPrefix)) continue
      matched = true
      const raw = key.slice((receipt + slotPrefix).length)
      const old = Number(raw)
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(old)) {
        changed = true
        break
      }
      const target = mapping.get(old)
      if (target === undefined || (stops && target >= stops.length)) {
        changed = true
        break
      }
      if (previousStops && stops && stops[target]?.color !== previousStops[old]?.color) {
        changed = true
        break
      }
      const mapped = `${receipt}${slotPrefix}${target}`
      if (mapped !== key) changed = true
      next[mapped] = value
      break
    }
    if (!matched) next[key] = value
  }
  if (changed) {
    for (const key of Object.keys(bindings)) delete bindings[key]
    Object.assign(bindings, next)
  }
  return changed
}

function isGradientPaintKind(kind: Paint['kind']): boolean {
  return kind === 'linear' || kind === 'radial' || kind === 'angular' || kind === 'diamond'
}

function stripPaintReceiptBindings(
  bindings: Record<string, unknown>,
  field: PaintRowField,
  paintIndex: number,
  options: { dropSolid: boolean; dropStops: boolean },
): boolean {
  if (!options.dropSolid && !options.dropStops) return false
  const slotPrefix = field === 'fills' ? `fill.${paintIndex}` : `border.${paintIndex}`
  let changed = false
  for (const key of Object.keys(bindings)) {
    for (const receipt of metadataReceiptPrefixes) {
      if (!key.startsWith(receipt + slotPrefix)) continue
      const tail = key.slice((receipt + slotPrefix).length)
      if ((options.dropSolid && tail === '') || (options.dropStops && tail.startsWith('.stop.'))) {
        delete bindings[key]
        changed = true
      }
      break
    }
  }
  return changed
}

/** Remove gradient stop bindings that no longer address a live stop when a
 * paint changes kind, loses stops, or a row is removed, and clear solid-only
 * `.color` bindings (plus solid Sketch receipts) when a paint leaves `solid`.
 * When `previousStops` is supplied, surviving stop bindings follow their stop's
 * identity across reorder, flip, delete and insertion instead of remaining on a
 * raw index. */
export function reconcilePaintRowBindings(
  node: DesignNode,
  field: PaintRowField,
  index: number,
  previousStops?: Paint['stops'],
  document?: import('./model').DesignDocument,
) {
  if (!Number.isInteger(index) || index < 0) return
  const paint = field === 'fills' ? node.fills[index] : node.strokes[index]?.paint
  if (!paint) return
  const prefix = paintStopPrefix(field, index)
  const solidColorPath = field === 'fills' ? `fills.${index}.color` : `strokes.${index}.paint.color`
  const isSolid = paint.kind === 'solid'
  const gradient = isGradientPaintKind(paint.kind)
  const stops = gradient ? (paint.stops ?? []) : []
  const stopLimit = stops.length
  const mapping = previousStops ? stopMoveMap(previousStops, stops) : undefined
  const previousLimit = mapping ? previousStops?.length ?? 0 : stopLimit
  if (node.bindings) {
    const next: Record<string, string> = {}
    let changed = false
    for (const [path, id] of Object.entries(node.bindings)) {
      if (!isSolid && path === solidColorPath) {
        changed = true
        continue
      }
      if (!path.startsWith(prefix)) {
        next[path] = id
        continue
      }
      const rest = path.slice(prefix.length)
      const dot = rest.indexOf('.')
      const raw = dot < 0 ? rest : rest.slice(0, dot)
      const suffix = dot < 0 ? '' : rest.slice(dot)
      const old = Number(raw)
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(old) || old >= previousLimit) {
        changed = true
        continue
      }
      const target = mapping ? mapping.get(old) : old
      if (target === undefined || target >= stopLimit) {
        changed = true
        continue
      }
      if (previousStops && suffix === '.color' && stops[target]?.color !== previousStops[old]?.color) {
        changed = true
        continue
      }
      const mapped = `${prefix}${target}${suffix}`
      if (mapped !== path) changed = true
      next[mapped] = id
    }
    if (changed) {
      if (Object.keys(next).length) node.bindings = next
      else delete node.bindings
    }
  }
  if (node.bindings) {
    if (mapping) remapMetadataStopBindings(node.bindings, field, index, mapping, previousStops, stops)
    stripPaintReceiptBindings(node.bindings, field, index, { dropSolid: !isSolid, dropStops: !gradient })
    if (!Object.keys(node.bindings).length) delete node.bindings
  }
  if (document) {
    const metadata = document.designSystem?.sketchContainers?.nodeMetadata as
      Record<string, { bindings?: Record<string, string> }> | undefined
    const metaOwner = metadata?.[node.id]
    const entry = metaOwner?.bindings
    if (entry && metaOwner) {
      if (mapping) remapMetadataStopBindings(entry, field, index, mapping, previousStops, stops)
      stripPaintReceiptBindings(entry, field, index, { dropSolid: !isSolid, dropStops: !gradient })
      if (!Object.keys(entry).length) delete metaOwner.bindings
    }
  }
}

/** Attach stop-binding remapping to a previewed paint patch without mutating
 * the source node, so committing a drag preserves gradient variable links. */
export function reconcileStopPreviewPatch(
  node: DesignNode,
  field: PaintRowField,
  index: number,
  patch: Partial<DesignNode>,
): Partial<DesignNode> {
  const previousStops = field === 'fills' ? node.fills[index]?.stops : node.strokes[index]?.paint.stops
  const paints = field === 'fills' ? patch.fills : patch.strokes
  if (!paints || !previousStops || !node.bindings) return patch
  const preview: DesignNode = { ...node, ...patch, bindings: { ...node.bindings } }
  reconcilePaintRowBindings(preview, field, index, previousStops)
  return { ...patch, bindings: preview.bindings }
}

/** Drop bindings whose indexed row/stop no longer exists after structural edits,
 * or whose solid-color / stop slot no longer matches the paint kind. */
export function pruneInvalidIndexedBindings(node: DesignNode) {
  removeBindingsWhere(node, path => {
    const parts = path.split('.')
    if (parts[0] === 'fills') {
      const index = Number(parts[1])
      const paint = /^\d+$/.test(parts[1] ?? '') ? node.fills[index] : undefined
      if (!paint) return true
      if (parts[2] === 'color' && parts.length === 3) return paint.kind !== 'solid'
      if (parts[2] === 'stops') {
        if (!isGradientPaintKind(paint.kind)) return true
        const stop = Number(parts[3])
        return !/^\d+$/.test(parts[3] ?? '') || !Number.isSafeInteger(stop) ||
          stop >= (paint.stops?.length ?? 0)
      }
      return false
    }
    if (parts[0] === 'strokes') {
      const index = Number(parts[1])
      const paint = /^\d+$/.test(parts[1] ?? '') ? node.strokes[index]?.paint : undefined
      if (!paint) return true
      if (parts[2] === 'paint' && parts[3] === 'color' && parts.length === 4) return paint.kind !== 'solid'
      if (parts[2] === 'paint' && parts[3] === 'stops') {
        if (!isGradientPaintKind(paint.kind)) return true
        const stop = Number(parts[4])
        return !/^\d+$/.test(parts[4] ?? '') || !Number.isSafeInteger(stop) ||
          stop >= (paint.stops?.length ?? 0)
      }
      return false
    }
    if (parts[0] === 'effects') {
      const index = Number(parts[1])
      return !/^\d+$/.test(parts[1] ?? '') || !node.effects[index]
    }
    if (parts[0] === 'layoutGrids') {
      const index = Number(parts[1])
      const grids = node.layoutGrids ?? (node.layoutGrid ? [node.layoutGrid] : [])
      return !/^\d+$/.test(parts[1] ?? '') || !grids[index]
    }
    for (const field of ['fills', 'strokes'] as const) {
      const receipt = indexedReceiptBinding(path, field)
      if (!receipt) continue
      const paint = field === 'fills' ? node.fills[receipt.index] : node.strokes[receipt.index]?.paint
      if (!paint) return true
      if (receipt.suffix === '') return paint.kind !== 'solid'
      if (receipt.suffix.startsWith('.stop.')) {
        if (!isGradientPaintKind(paint.kind)) return true
        const rawStop = receipt.suffix.slice('.stop.'.length)
        const stop = Number(rawStop)
        return !/^\d+$/.test(rawStop) || !Number.isSafeInteger(stop) || stop >= (paint.stops?.length ?? 0)
      }
    }
    return false
  })
}

function nextRasterAssetKey(table: Record<string, string>): string {
  for (;;) {
    const candidate = `${RASTER_REF}${crypto.randomUUID()}`
    if (!Object.hasOwn(table, candidate)) return candidate
  }
}

function attachCopiedRasterAsset(paint: Paint, source: CopiedRow, doc?: DesignDocument): void {
  if (paint.kind !== 'image' || typeof paint.image !== 'string' || !paint.image.startsWith(RASTER_REF)) return
  if (!isRasterReference(paint.image)) throw new Error('无效的内嵌图片')
  const snapshot = source.rasterAsset && source.rasterAsset.key === paint.image ? source.rasterAsset : undefined
  if (!doc) {
    if (snapshot) paint.image = snapshot.uri
    return
  }
  const existingTable = doc.designSystem?.rasterAssets
  if (existingTable && Object.hasOwn(existingTable, paint.image)) {
    if (!snapshot || existingTable[paint.image] === snapshot.uri) return
  }
  if (!snapshot) throw new Error('缺少文档内嵌图片')
  const uri = snapshot.uri
  if (!isEmbeddedRasterUri(uri)) throw new Error('无效的内嵌图片')
  const policy = documentCapacity()
  const maxEmbeddedPngUriBytes = Math.max(
    MAX_FIG_IMAGE_URI_BYTES,
    23 + Math.ceil(Math.max(4 * 1024 * 1024, policy.documentBytes) / 3) * 4,
  )
  const maxUriBytes = uri.startsWith('data:image/png;base64,') ? maxEmbeddedPngUriBytes : MAX_FIG_IMAGE_URI_BYTES
  let existingRasterBytes = 0
  if (existingTable) {
    for (const value of Object.values(existingTable)) existingRasterBytes += value.length
  }
  if (uri.length > maxUriBytes || existingRasterBytes + uri.length > policy.documentBytes) {
    throw new Error('内嵌图片超出文档配额限制')
  }
  if (doc.schemaVersion < 4) doc.schemaVersion = 4
  const system = (doc.designSystem ??= emptySystem())
  const table = (system.rasterAssets ??= {})
  const key = Object.hasOwn(table, paint.image) ? nextRasterAssetKey(table) : paint.image
  table[key] = uri
  paint.image = key
}

function sanitizePastedPattern(paint: Paint, ownerNodeId: string, doc?: DesignDocument) {
  if (paint.kind !== 'pattern' || !paint.sourceNodeId) return
  if (paint.sourceNodeId === ownerNodeId || (doc && !isValidPatternSourceInDoc(doc, ownerNodeId, paint.sourceNodeId))) {
    delete paint.sourceNodeId
  }
}

function restoreCopiedRowBindings(
  node: DesignNode,
  field: StyleRowField,
  targetIndex: number,
  source: CopiedRow,
  doc?: DesignDocument,
) {
  const sameDoc = Boolean(source.sourceDocumentId && doc && doc.id === source.sourceDocumentId)
  if (!sameDoc || !doc) return
  if (source.bindings?.length) {
    const variables = doc.designSystem?.variables
    for (const [suffix, varId] of source.bindings) {
      if (!variables || !Object.hasOwn(variables, varId)) continue
      node.bindings ??= {}
      node.bindings[`${field}.${targetIndex}${suffix}`] = varId
    }
  }
  if (field === 'fills' || field === 'strokes') {
    const slotPrefix = field === 'fills' ? 'fill.' : 'border.'
    if (source.nodeReceipts?.length) {
      for (const item of source.nodeReceipts) {
        node.bindings ??= {}
        node.bindings[`${item.receipt}${slotPrefix}${targetIndex}${item.suffix}`] = item.value
      }
    }
    if (source.metadataReceipts?.length) {
      const containers = doc.designSystem?.sketchContainers as
        | { nodeMetadata?: Record<string, { bindings?: Record<string, string> }> }
        | undefined
      if (containers) {
        const metaMap = (containers.nodeMetadata ??= {})
        const owner = (metaMap[node.id] ??= {})
        const targetBindings = (owner.bindings ??= {})
        for (const item of source.metadataReceipts) {
          targetBindings[`${item.receipt}${slotPrefix}${targetIndex}${item.suffix}`] = item.value
        }
      }
    }
  }
}

/** Append the copied paint/stroke/effect as one authored change. Returns the new index. */
export function appendCopiedPaintRow(
  node: DesignNode,
  field: StyleRowField,
  managed: ManagedContext = true,
  doc?: DesignDocument,
): number | null {
  if (!copied || copied.field !== field) return null
  if (node.kind === 'slice') return null
  if (field === 'fills') {
    if (node.kind === 'line' || node.connector || node.fills.length >= MAX_PAINT_ROWS) return null
    const next = freshPaint(copied.value as Paint, managed)
    sanitizePastedPattern(next, node.id, doc)
    attachCopiedRasterAsset(next, copied, doc)
    node.fills.push(next)
    const index = node.fills.length - 1
    restoreCopiedRowBindings(node, field, index, copied, doc)
    if (doc) {
      bumpPaintSchemaVersion(doc, next)
      if (node.bindings && Object.keys(node.bindings).length && doc.schemaVersion < 4) doc.schemaVersion = 4
    }
    return index
  }
  if (field === 'strokes') {
    if (node.strokes.length >= MAX_STROKE_ROWS) return null
    const next = freshStroke(copied.value as Stroke, managed)
    if (!supportsStrokeAlignment(node)) next.align = 'center'
    if (!supportsIndividualStrokes(node)) {
      delete next.sideWeights
      delete next.strokeSide
    }
    sanitizePastedPattern(next.paint, node.id, doc)
    attachCopiedRasterAsset(next.paint, copied, doc)
    node.strokes.push(next)
    const index = node.strokes.length - 1
    restoreCopiedRowBindings(node, field, index, copied, doc)
    if (doc) {
      bumpStrokeSchemaVersion(doc, next)
      if (node.bindings && Object.keys(node.bindings).length && doc.schemaVersion < 4) doc.schemaVersion = 4
    }
    return index
  }
  if (node.effects.length >= MAX_EFFECT_ROWS) return null
  const next = freshEffect(copied.value as Effect, managed)
  node.effects.push(next)
  const index = node.effects.length - 1
  restoreCopiedRowBindings(node, field, index, copied, doc)
  if (doc) {
    bumpEffectSchemaVersion(doc, next)
    if (node.bindings && Object.keys(node.bindings).length && doc.schemaVersion < 4) doc.schemaVersion = 4
  }
  return index
}

/** ⌘D: duplicate the focused row in place, keeping a unique identity. */
export function duplicatePaintRow(
  node: DesignNode,
  field: PaintRowField,
  index: number,
  document?: DesignDocument,
): number | null {
  if (!Number.isInteger(index) || index < 0) return null
  if (field === 'fills') {
    const source = node.fills[index]
    if (!source || node.fills.length >= MAX_PAINT_ROWS) return null
    node.fills.splice(index + 1, 0, freshPaint(source))
    duplicateIndexedBindings(node, field, index)
    duplicateMetadataReceiptBindings(document, node.id, field, index)
    return index + 1
  }
  const source = node.strokes[index]
  if (!source || node.strokes.length >= MAX_STROKE_ROWS) return null
  node.strokes.splice(index + 1, 0, freshStroke(source))
  duplicateIndexedBindings(node, field, index)
  duplicateMetadataReceiptBindings(document, node.id, field, index)
  return index + 1
}

export function movePaintRow(
  node: DesignNode,
  field: PaintRowField,
  from: number,
  to: number,
  document?: DesignDocument,
): boolean {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from === to) return false
  const mapIndex = rangeMove(from, to)
  if (field === 'fills') {
    const list = node.fills
    if (from < 0 || from >= list.length || to < 0 || to >= list.length) return false
    const [item] = list.splice(from, 1)
    list.splice(to, 0, item)
    remapIndexedBindings(node, field, mapIndex)
    remapMetadataReceiptBindings(document, node.id, field, mapIndex)
    return true
  }
  const list = node.strokes
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return false
  const [item] = list.splice(from, 1)
  list.splice(to, 0, item)
  remapIndexedBindings(node, field, mapIndex)
  remapMetadataReceiptBindings(document, node.id, field, mapIndex)
  return true
}

/** Delete one indexed paint row, including any bindings that addressed it. */
export function removePaintRow(
  node: DesignNode,
  field: PaintRowField,
  index: number,
  document?: DesignDocument,
): boolean {
  if (!Number.isInteger(index)) return false
  const list = node[field]
  if (index < 0 || index >= list.length) return false
  list.splice(index, 1)
  const mapIndex = (at: number) => (at === index ? undefined : at > index ? at - 1 : at)
  remapIndexedBindings(node, field, mapIndex)
  remapMetadataReceiptBindings(document, node.id, field, mapIndex)
  if (field === 'fills' && !node.fills.length) clearWholeTextRunColor(node)
  return true
}

export function removePaintRowById(
  node: DesignNode,
  field: PaintRowField,
  id: string,
  document?: DesignDocument,
): boolean {
  const index = node[field].findIndex(item => item.id === id)
  return index >= 0 ? removePaintRow(node, field, index, document) : false
}

export function duplicateEffectRow(node: DesignNode, index: number): number | null {
  if (!Number.isInteger(index) || index < 0) return null
  const source = node.effects[index]
  if (!source || node.effects.length >= MAX_EFFECT_ROWS) return null
  node.effects.splice(index + 1, 0, { ...cloneValue(source), id: uid() })
  duplicateIndexedBindings(node, 'effects', index)
  return index + 1
}

/** Swap two actual slots, preserving non-adjacent effects between them. */
export function swapEffectRows(node: DesignNode, left: number, right: number): boolean {
  if (!Number.isInteger(left) || !Number.isInteger(right) || left === right || !node.effects[left] || !node.effects[right]) return false
  ;[node.effects[left], node.effects[right]] = [node.effects[right], node.effects[left]]
  remapIndexedBindings(node, 'effects', at => at === left ? right : at === right ? left : at)
  return true
}
/** Color adjustments precede the existing effect stack. Bindings follow the
 * original effect rows when their index shifts by one. */
export function prependEffectRow(node: DesignNode, item: DesignNode['effects'][number]): boolean {
  if (node.effects.length >= MAX_EFFECT_ROWS) return false
  node.effects.unshift(item)
  remapIndexedBindings(node, 'effects', at => at + 1)
  return true
}

export function moveEffectRow(node: DesignNode, from: number, to: number): boolean {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from === to) return false
  if (from < 0 || from >= node.effects.length || to < 0 || to >= node.effects.length) return false
  const [item] = node.effects.splice(from, 1)
  node.effects.splice(to, 0, item)
  remapIndexedBindings(node, 'effects', rangeMove(from, to))
  return true
}

/** Reorder one effect among a subset of stack slots (for example the Sketch
 * Shadows or Blur section) while retaining index-addressed effect bindings. */
export function moveEffectRowInSlots(
  node: DesignNode,
  slots: readonly number[],
  from: number,
  to: number,
): boolean {
  if (!Number.isInteger(from) || !Number.isInteger(to)) return false
  const indexes = [...new Set(slots)].filter(index =>
    Number.isInteger(index) && index >= 0 && index < node.effects.length).sort((a, b) => a - b)
  if (from === to || from < 0 || to < 0 || from >= indexes.length || to >= indexes.length) return false
  const original = indexes.map(index => node.effects[index])
  const ordered = [...original]
  const [moved] = ordered.splice(from, 1)
  ordered.splice(to, 0, moved)
  indexes.forEach((slot, position) => { node.effects[slot] = ordered[position] })
  const positionMove = rangeMove(from, to)
  const remap = new Map<number, number>()
  indexes.forEach((slot, oldPosition) => {
    remap.set(slot, indexes[positionMove(oldPosition)])
  })
  remapIndexedBindings(node, 'effects', at => remap.get(at) ?? at)
  return true
}

export function removeEffectRow(node: DesignNode, index: number): boolean {
  if (!Number.isInteger(index) || index < 0 || index >= node.effects.length) return false
  node.effects.splice(index, 1)
  remapIndexedBindings(node, 'effects', at => at === index ? undefined : at > index ? at - 1 : at)
  return true
}

export function removeEffectRowById(node: DesignNode, id: string): boolean {
  const index = node.effects.findIndex(item => item.id === id)
  return index >= 0 ? removeEffectRow(node, index) : false
}

/** Replace the effect stack with a filtered view while moving indexed bindings
 * to the surviving rows' new indices. */
export function filterEffectRows(node: DesignNode, keep: (effect: NonNullable<DesignNode['effects'][number]>) => boolean) {
  const mapping = new Map<number, number | undefined>()
  let nextIndex = 0
  const kept = node.effects.filter((effect, index) => {
    const keepIt = keep(effect)
    mapping.set(index, keepIt ? nextIndex++ : undefined)
    return keepIt
  })
  node.effects = kept
  remapIndexedBindings(node, 'effects', at => mapping.get(at))
}
