import { estimatedTileResidencyBytes, TileResidencyLedger, type ResidentTile } from './page-memory-policy'
import type { RasterTile } from './tile-cache'
import { prioritizeTileFill, type ViewportRect } from './tile-scheduler'

/** Authored revision/resource/font/color identity is the immutable document
 * object passed to synchronize. Camera, viewport, density and phase remain in
 * each RasterTile's exact key/geometry; they are not collapsed to this scope. */
export type PageResidencyScope = Readonly<{
  documentId: string; sessionEpoch: number; backend: string; grid: boolean;
  checkerboard: boolean; pixelPreview: number; rasterProfile: string;
  displayCapability: unknown; hdrCompositing: boolean
}>
export function pageResidencyScope(scope: PageResidencyScope): string {
  return JSON.stringify([scope.documentId, scope.sessionEpoch, scope.backend, scope.grid,
    scope.checkerboard, scope.pixelPreview, scope.rasterProfile, scope.displayCapability, scope.hdrCompositing])
}

/** Inactive completed pixels only. Activation transfers ownership to the
 * surface, so active/in-flight resources are never LRU candidates. Immutable
 * document identity covers nodes, resources, fonts and color configuration;
 * scope covers session/device and raster options. Tile coordinates carry the
 * exact camera/density witness. A hit is reuse, not certification of a new frame.
 * The surface/compositor owns GPU retirement, not this cache. */
export class PageResidencyCache<T> {
  private entries = new Map<string, { values: T[]; bytes: number }>()
  private document: object | undefined
  private scope = ''
  private readonly estimated: boolean
  private cachedValues: readonly T[] | undefined
  private cachedBytes: number | undefined
  private revision = 0
  hits = 0
  misses = 0
  evictions = 0
  constructor(public limit = 32 * 1024 * 1024, public maxPages = 3,
    private readonly retire: (value: T) => void = () => {},
    private readonly measure?: (values: Iterable<T>) => number) {
    this.estimated = this.measure === (estimatedTileResidencyBytes as unknown)
    this.validate(limit, maxPages)
  }
  private validate(limit: number, maxPages: number) {
    if (!Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(maxPages) || maxPages < 0)
      throw new Error('Invalid page residency budget')
  }
  configure(limit: number, maxPages: number) {
    this.validate(limit, maxPages); this.limit = limit; this.maxPages = maxPages
    this.invalidate()
    return this.trim(limit)
  }
  synchronize(document: object, scope: string, affectedPage?: string) {
    if (this.document === document && this.scope === scope) return false
    if (affectedPage !== undefined && this.scope === scope) this.remove(affectedPage)
    else this.clear()
    this.document = document; this.scope = scope
    return true
  }
  store(page: string, values: T[], bytes: number) {
    const unique = [...new Set(values)]
    if (!unique.length || !Number.isSafeInteger(bytes) || bytes < 0 || !this.maxPages || this.limit <= 0) {
      if (this.entries.has(page)) this.remove(page, new Set(unique))
      return false
    }
    let kept = unique
    let keptBytes = bytes
    if (!this.measure) {
      if (bytes > this.limit) {
        if (this.entries.has(page)) this.remove(page, new Set(unique))
        return false
      }
    } else {
      const measured = this.measure(unique)
      if (measured <= this.limit) {
        keptBytes = measured
      } else if (this.estimated) {
        const ledger = new TileResidencyLedger([])
        kept = []
        for (const value of unique) {
          const tile = value as unknown as ResidentTile
          ledger.add(tile)
          if (ledger.bytes <= this.limit) kept.push(value)
          else ledger.remove(tile)
        }
        keptBytes = ledger.bytes
      } else {
        kept = []
        keptBytes = 0
        for (const value of unique) {
          const next = [...kept, value]
          const cost = this.measure(next)
          if (cost <= this.limit) {
            kept = next
            keptBytes = cost
          }
        }
      }
      if (!kept.length) {
        if (this.entries.has(page)) this.remove(page, new Set(unique))
        return false
      }
    }
    const preserve = new Set(kept), pendingRetire = new Set<T>()
    // Moving an object between pages moves its ownership, rather than leaving
    // two inactive owners able to dispose each other's live resource.
    for (const [key, entry] of this.entries) {
      let shared = key === page
      if (!shared) for (const value of entry.values) if (preserve.has(value)) { shared = true; break }
      if (!shared) continue
      this.entries.delete(key)
      for (const value of entry.values) if (!preserve.has(value)) pendingRetire.add(value)
    }
    for (const value of unique) if (!preserve.has(value)) pendingRetire.add(value)
    // Publish kept residents before retiring trimmed/replaced entries so
    // liveCacheValues() protects any shared bitmap or handle still owned by kept.
    this.entries.set(page, { values: kept, bytes: keptBytes })
    this.invalidate()
    if (pendingRetire.size) {
      const liveAcrossCache = this.liveCacheValues()
      for (const value of pendingRetire)
        if (!liveAcrossCache.has(value)) this.retire(value)
    }
    this.trim(this.limit)
    return this.entries.has(page)
  }
  take(page: string, countHit = true): T[] | undefined {
    const entry = this.entries.get(page)
    if (!entry) { if (countHit) this.misses++; return }
    this.entries.delete(page)
    this.invalidate()
    if (countHit) this.hits++
    return entry.values
  }
  // The optional pressure predicate measures the current union with externally
  // pinned resources after every eviction. Shared inactive bytes can fall
  // without reducing that union, so a precomputed allowance is insufficient.
  trim(available: number, overBudget?: (values: readonly T[]) => boolean) {
    const before = this.entries.size
    // Invalid pressure signals fail closed, never silently disable eviction.
    const budget = Number.isFinite(available) ? Math.max(0, Math.min(this.limit, available)) : 0
    if (!this.estimated) {
      while (this.entries.size && (this.bytes > budget || this.entries.size > this.maxPages || overBudget?.(this.values()))) {
        this.remove(this.entries.keys().next().value!); this.evictions++
      }
      return before !== this.entries.size
    }
    // Most inserts are already within both limits. Measure the live union
    // once on that path. Allocation tickets only pay off during eviction.
    if (!overBudget && this.measure && this.entries.size <= this.maxPages) {
      const bytes = this.measure(this.values())
      this.cachedBytes = bytes
      if (bytes <= budget) return false
    }
    // The built-in estimator is incremental: build the transaction ledger once,
    // then charge each victim's allocations back at O(allocations) per tile.
    let revision = this.revision, ledger = this.buildLedger()
    while (this.entries.size) {
      // Retirement and pressure predicates can re-enter the cache. Rebuild if
      // any mutation other than this loop's victim removal happened.
      if (this.revision !== revision) { ledger = this.buildLedger(); revision = this.revision }
      if (!(ledger.bytes > budget || this.entries.size > this.maxPages || overBudget?.(this.values()))) break
      if (this.revision !== revision) continue
      const victim = this.entries.keys().next().value
      if (victim === undefined) break
      const victimValues = [...(this.entries.get(victim)?.values ?? [])]
      this.remove(victim); this.evictions++
      const removed = this.revision
      for (const value of victimValues) ledger.remove(value as unknown as ResidentTile)
      if (removed !== revision + 1) ledger = this.buildLedger()
      revision = this.revision
    }
    return before !== this.entries.size
  }
  private liveCacheValues() {
    const seen = new Set<T>()
    for (const entry of this.entries.values())
      for (const value of entry.values) seen.add(value)
    return seen
  }
  values(): readonly T[] {
    if (!this.estimated) return [...this.liveCacheValues()]
    return this.cachedValues ??= [...this.liveCacheValues()]
  }
  private remove(page: string, preserve = new Set<T>()) {
    for (const value of this.take(page, false) || []) if (!preserve.has(value)) this.retire(value)
  }
  clear() { for (const page of this.entries.keys()) this.remove(page) }
  private invalidate() {
    this.cachedValues = undefined
    this.cachedBytes = undefined
    this.revision++
  }
  private buildLedger() {
    const ledger = new TileResidencyLedger([])
    // Keep every page occurrence as its own ticket so duplicate residents keep
    // shared allocations charged until their last owner leaves, in union order.
    for (const entry of this.entries.values())
      for (const value of entry.values) ledger.add(value as unknown as ResidentTile)
    return ledger
  }
  get bytes() {
    const measure = this.measure
    if (!measure) return [...this.entries.values()].reduce((sum, entry) => sum + entry.bytes, 0)
    if (!this.estimated) return measure(this.values())
    if (this.cachedBytes === undefined) this.cachedBytes = measure(this.values())
    return this.cachedBytes
  }
  get size() { return this.entries.size }
}

/** Select a deterministic subset of ready page residents within `byteLimit`,
 * preserving priority groups (displayed viewport, active plan, overview,
 * current-scale world tiles, then MRU history) instead of dropping the entire
 * outgoing page when historical navigation tiles exceed the inactive budget. */
export function selectBoundedPageResidents<T extends ResidentTile>(
  candidates: Iterable<T>,
  priorityGroups: readonly Iterable<T>[],
  byteLimit: number,
): T[] {
  if (!Number.isSafeInteger(byteLimit) || byteLimit <= 0) return []
  const allowed = new Set(candidates)
  if (!allowed.size) return []
  const all = [...allowed]
  if (estimatedTileResidencyBytes(all) <= byteLimit) return all
  const ordered: T[] = []
  const seen = new Set<T>()
  const push = (value: T) => {
    if (allowed.has(value) && !seen.has(value)) {
      seen.add(value)
      ordered.push(value)
    }
  }
  for (const group of priorityGroups) for (const value of group) push(value)
  for (let i = all.length - 1; i >= 0; i--) push(all[i])
  const ledger = new TileResidencyLedger([])
  const selected: T[] = []
  for (const value of ordered) {
    ledger.add(value)
    if (ledger.bytes <= byteLimit) selected.push(value)
    else ledger.remove(value)
  }
  return selected
}

export type PageResidentCandidate = ResidentTile & RasterTile & {
  overview?: boolean
  lod?: boolean
  viewportPreview?: boolean
}

export type PageResidentPriorityOptions<T extends PageResidentCandidate> = {
  candidates: Iterable<T>
  displayed?: Iterable<T>
  activePlan?: Iterable<T>
  viewport?: ViewportRect
  scale?: number
  byteLimit: number
}

/** Order and trim outgoing page residents within `byteLimit` using strict visual
 * priority:
 * 1) Currently displayed visible frame residents (`displayed`)
 * 2) Same-zoom onscreen and near-viewport tiles (`activePlan`, onscreen center-out,
 *    then prefetch/offscreen nearest-to-viewport first)
 * 3) Overview and coarse fallback tiles
 * 4) Remaining non-preview world tiles in MRU order */
export function prioritizePageResidents<T extends PageResidentCandidate>(
  options: PageResidentPriorityOptions<T>,
): T[] {
  if (!Number.isSafeInteger(options.byteLimit) || options.byteLimit <= 0) return []
  const allowed = new Set(options.candidates)
  if (!allowed.size) return []
  const all = [...allowed]
  const scale = options.scale
  const sameZoom = scale !== undefined && Number.isFinite(scale) && scale > 0
    ? all.filter(tile => !tile.viewportPreview && !tile.lod && Math.abs(tile.zoom - scale) <= 1e-6)
    : []
  const viewport = options.viewport
  const rankedSameZoom = sameZoom.length && viewport && viewport.width > 0 && viewport.height > 0
    ? prioritizeTileFill(sameZoom, viewport)
    : undefined
  const sameZoomGroups: Iterable<T>[] = []
  if (options.activePlan) sameZoomGroups.push(options.activePlan)
  if (rankedSameZoom) {
    sameZoomGroups.push(rankedSameZoom.onScreen as T[], rankedSameZoom.offScreen as T[])
  } else if (sameZoom.length) {
    sameZoomGroups.push([...sameZoom].reverse())
  }
  const overviewTiles = all.filter(tile => tile.overview && !tile.viewportPreview)
  const coarseFallbackTiles = [...all].reverse().filter(tile =>
    !tile.viewportPreview && !tile.overview &&
    (tile.lod === true || (scale !== undefined && Number.isFinite(scale) && tile.zoom < scale - 1e-6)))
  const mruWorldTiles = [...all].reverse().filter(tile => !tile.viewportPreview)
  const ordered: T[] = []
  const seen = new Set<T>()
  const push = (value: T) => {
    if (allowed.has(value) && !seen.has(value)) {
      seen.add(value)
      ordered.push(value)
    }
  }
  for (const group of [options.displayed ?? [], ...sameZoomGroups, overviewTiles, coarseFallbackTiles, mruWorldTiles])
    for (const value of group) push(value)
  for (let i = all.length - 1; i >= 0; i--) push(all[i])
  if (estimatedTileResidencyBytes(ordered) <= options.byteLimit) return ordered
  const ledger = new TileResidencyLedger([])
  const selected: T[] = []
  for (const value of ordered) {
    ledger.add(value)
    if (ledger.bytes <= options.byteLimit) selected.push(value)
    else ledger.remove(value)
  }
  return selected
}
