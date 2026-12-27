/** Byte-bounded retention policy for inactive per-tab WASM editing histories.
 * Small tabs keep fast undo/redo restore across tab switches, while huge
 * documents (e.g. 85–252 MiB FIG/Sketch/FD) free their outgoing WASM Graph
 * immediately instead of pinning two full documents in 32-bit WASM memory. */
import { documentNodeValues, projectedNodeCount } from './immutable-document'
import type { DesignDocument } from './model'
import { currentPreparedDocumentJson } from './prepared-document'

export const TAB_HISTORY_MAX_ENTRIES = 8
export const TAB_HISTORY_MAX_BYTES = 32 * 1024 * 1024

const ESTIMATED_BYTES_PER_NODE = 1500
const estimatedBytesCache = new WeakMap<DesignDocument, number>()

export interface TabHistoryCoreLike {
  free(): void
}

export interface TabHistoryEntry<THistory, TCore extends TabHistoryCoreLike> {
  undo: THistory[]
  redo: THistory[]
  core: TCore
  bytes: number
}

/** Fast bounded lower-bound memory estimate for an outgoing document's WASM
 * Graph + undo timeline. Stops scanning early once `stopAbove` is exceeded. */
export function estimateTabHistoryBytes(
  doc: DesignDocument,
  stopAbove = TAB_HISTORY_MAX_BYTES,
): number {
  const prepared = currentPreparedDocumentJson(doc)
  if (prepared !== undefined) return prepared.length
  const cached = estimatedBytesCache.get(doc)
  if (cached !== undefined) return cached
  let total = projectedNodeCount(doc) * ESTIMATED_BYTES_PER_NODE
  const rasterAssets = doc.designSystem?.rasterAssets
  if (rasterAssets) {
    for (const uri of Object.values(rasterAssets)) {
      if (typeof uri === 'string') total += uri.length
      if (total > stopAbove) {
        estimatedBytesCache.set(doc, total)
        return total
      }
    }
  }
  if (doc.fonts) {
    for (const font of Object.values(doc.fonts)) {
      if (typeof font?.data === 'string') total += font.data.length
      if (total > stopAbove) {
        estimatedBytesCache.set(doc, total)
        return total
      }
    }
  }
  for (const layer of documentNodeValues(doc)) {
    if (Array.isArray(layer.fills)) {
      for (const fill of layer.fills) {
        if (fill.kind === 'image' && typeof fill.image === 'string' && fill.image.startsWith('data:')) {
          total += fill.image.length
          if (total > stopAbove) {
            estimatedBytesCache.set(doc, total)
            return total
          }
        }
      }
    }
    if (Array.isArray(layer.strokes)) {
      for (const stroke of layer.strokes) {
        if (stroke.paint?.kind === 'image' && typeof stroke.paint.image === 'string' && stroke.paint.image.startsWith('data:')) {
          total += stroke.paint.image.length
          if (total > stopAbove) {
            estimatedBytesCache.set(doc, total)
            return total
          }
        }
      }
    }
  }
  estimatedBytesCache.set(doc, total)
  return total
}

/** Park an outgoing tab's WASM history if it fits within both entry-count and
 * cumulative byte budgets; otherwise free its WASM core immediately. */
export function parkTabHistory<THistory, TCore extends TabHistoryCoreLike>(
  tabHistories: Map<string, TabHistoryEntry<THistory, TCore>>,
  previousId: string,
  entry: { undo: THistory[]; redo: THistory[]; core: TCore },
  previousDoc: DesignDocument,
  options?: { maxEntries?: number; maxBytes?: number },
): TCore | undefined {
  const maxEntries = options?.maxEntries ?? TAB_HISTORY_MAX_ENTRIES
  const maxBytes = options?.maxBytes ?? TAB_HISTORY_MAX_BYTES
  const bytes = estimateTabHistoryBytes(previousDoc, maxBytes)
  const existing = tabHistories.get(previousId)
  if (existing) {
    tabHistories.delete(previousId)
    if (existing.core !== entry.core) existing.core.free()
  }
  if (bytes > maxBytes || maxEntries <= 0) {
    entry.core.free()
    return undefined
  }
  let retainedBytes = 0
  for (const item of tabHistories.values()) retainedBytes += item.bytes
  while (tabHistories.size >= maxEntries || (tabHistories.size > 0 && retainedBytes + bytes > maxBytes)) {
    const oldest = tabHistories.keys().next().value
    if (oldest === undefined) break
    const evicted = tabHistories.get(oldest)
    tabHistories.delete(oldest)
    if (evicted) {
      retainedBytes = Math.max(0, retainedBytes - evicted.bytes)
      if (evicted.core !== entry.core) evicted.core.free()
    }
  }
  tabHistories.set(previousId, { undo: entry.undo, redo: entry.redo, core: entry.core, bytes })
  return entry.core
}
