import { estimatedTileResidencyBytes, type ResidentTile } from './page-memory-policy'

/** Cross-document raster scope: identical to `PageResidencyScope` except it
 * omits `documentId` and `sessionEpoch` (which increments on every `Editor.load`
 * tab switch) so recently visited open projects can share the existing inactive
 * tile budget while still failing closed on any backend, raster option, GPU
 * device, or immutable document identity change. */
export type DocumentResidencyScope = Readonly<{
  backend: string
  grid: boolean
  checkerboard: boolean
  pixelPreview: number
  rasterProfile: string
  displayCapability: unknown
  hdrCompositing: boolean
}>

export function documentResidencyScope(scope: DocumentResidencyScope): string {
  return JSON.stringify([
    scope.backend,
    scope.grid,
    scope.checkerboard,
    scope.pixelPreview,
    scope.rasterProfile,
    scope.displayCapability,
    scope.hdrCompositing,
  ])
}

type ParkedEntry<T> = {
  documentId: string
  pageId: string
  document: object
  deviceKey: string | undefined
  values: T[]
  bytes: number
}

function entryKey(documentId: string, pageId: string): string {
  return JSON.stringify([documentId, pageId])
}

/** Bounded LRU cache of completed inactive GPU/bitmap tiles for OTHER open
 * documents (projects). Strictly shares the host-owned `memoryPolicy.inactiveBytes`
 * and `residencyBudget` with `PageResidencyCache`, and is always trimmed FIRST
 * before active or same-document pages.
 *
 * Fail-closed guarantees:
 * - A hit requires exact immutable `document` object identity, exact `scope`,
 *   and exact GPU `deviceKey` (if any).
 * - Editing a document (`same documentId`, new `document` reference) evicts
 *   every entry belonging to that `documentId` immediately.
 * - Changing `scope` (backend, epoch, grid, HDR, profile) or triggering
 *   `reclaim-memory` clears all entries and retires every resident once. */
export class DocumentResidencyCache<T extends ResidentTile> {
  private entries = new Map<string, ParkedEntry<T>>()
  private scope = ''
  private cachedValues: readonly T[] | undefined
  private cachedBytes: number | undefined
  hits = 0
  misses = 0
  evictions = 0

  constructor(
    public limit = 32 * 1024 * 1024,
    public maxEntries = 4,
    private readonly retire: (value: T) => void = () => {},
  ) {
    this.validate(limit, maxEntries)
  }

  private validate(limit: number, maxEntries: number) {
    if (!Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(maxEntries) || maxEntries < 0) {
      throw new Error('Invalid document residency budget')
    }
  }

  configure(limit: number, maxEntries: number): boolean {
    this.validate(limit, maxEntries)
    this.limit = limit
    this.maxEntries = maxEntries
    this.invalidate()
    return this.trim(limit)
  }

  /** Enforce raster scope and evict stale entries for `documentId` whenever
   * that document's immutable object identity advances (e.g. after an edit). */
  synchronize(documentId: string, document: object, scope: string): boolean {
    if (this.scope !== scope) {
      const had = this.entries.size > 0
      this.clear()
      this.scope = scope
      return had
    }
    let evicted = false
    for (const [key, entry] of [...this.entries]) {
      if (entry.documentId === documentId && entry.document !== document) {
        this.removeKey(key)
        evicted = true
      }
    }
    return evicted
  }

  store(
    documentId: string,
    pageId: string,
    document: object,
    scope: string,
    deviceKey: string | undefined,
    values: readonly T[],
    availableBytes = this.limit,
  ): boolean {
    if (this.scope !== scope) {
      this.clear()
      this.scope = scope
    }
    const budget = Number.isFinite(availableBytes) ? Math.max(0, Math.min(this.limit, availableBytes)) : 0
    const unique = [...new Set(values)]
    const key = entryKey(documentId, pageId)
    if (!unique.length || !this.maxEntries || budget <= 0) {
      if (this.entries.has(key)) this.removeKey(key, new Set(unique))
      return false
    }
    const bytes = estimatedTileResidencyBytes(unique)
    if (bytes <= 0 || bytes > budget) {
      if (this.entries.has(key)) this.removeKey(key, new Set(unique))
      return false
    }
    const preserve = new Set(unique)
    const pendingRetire = new Set<T>()
    for (const [existingKey, existing] of [...this.entries]) {
      if (existingKey === key || existing.values.some(v => preserve.has(v))) {
        this.entries.delete(existingKey)
        for (const v of existing.values) {
          if (!preserve.has(v)) pendingRetire.add(v)
        }
      }
    }
    this.entries.set(key, { documentId, pageId, document, deviceKey, values: unique, bytes })
    this.invalidate()
    const live = new Set(this.values())
    for (const v of pendingRetire) {
      if (!live.has(v)) this.retire(v)
    }
    this.trim(budget)
    return this.entries.has(key)
  }

  take(
    documentId: string,
    pageId: string,
    document: object,
    scope: string,
    deviceKey: string | undefined,
  ): T[] | undefined {
    if (this.scope !== scope) {
      this.clear()
      this.scope = scope
      this.misses++
      return undefined
    }
    const key = entryKey(documentId, pageId)
    const entry = this.entries.get(key)
    if (!entry) {
      this.misses++
      return undefined
    }
    this.entries.delete(key)
    this.invalidate()
    if (entry.document !== document || entry.deviceKey !== deviceKey) {
      const live = new Set(this.values())
      for (const v of entry.values) {
        if (!live.has(v)) this.retire(v)
      }
      this.misses++
      return undefined
    }
    this.hits++
    return entry.values
  }

  trim(availableBytes: number, overBudget?: (values: readonly T[]) => boolean): boolean {
    const before = this.entries.size
    const budget = Number.isFinite(availableBytes) ? Math.max(0, Math.min(this.limit, availableBytes)) : 0
    while (
      this.entries.size > 0 &&
      (this.bytes > budget || this.entries.size > this.maxEntries || overBudget?.(this.values()))
    ) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.removeKey(oldest)
      this.evictions++
    }
    return before !== this.entries.size
  }

  evictDocument(documentId: string): boolean {
    let removed = false
    for (const [key, entry] of [...this.entries]) {
      if (entry.documentId === documentId) {
        this.removeKey(key)
        removed = true
      }
    }
    return removed
  }

  clear(): void {
    for (const key of [...this.entries.keys()]) {
      this.removeKey(key)
    }
  }

  values(): readonly T[] {
    return (this.cachedValues ??= [...new Set([...this.entries.values()].flatMap(entry => entry.values))])
  }

  get bytes(): number {
    return (this.cachedBytes ??= estimatedTileResidencyBytes(this.values()))
  }

  get size(): number {
    return this.entries.size
  }

  private removeKey(key: string, preserve = new Set<T>()) {
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.delete(key)
    this.invalidate()
    const live = new Set(this.values())
    for (const v of entry.values) {
      if (!preserve.has(v) && !live.has(v)) this.retire(v)
    }
  }

  private invalidate() {
    this.cachedValues = undefined
    this.cachedBytes = undefined
  }
}
