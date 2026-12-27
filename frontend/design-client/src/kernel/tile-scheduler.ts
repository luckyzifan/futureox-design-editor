import type { RasterTile } from './tile-cache'


/** Default scheduling window per frame, in milliseconds. */
export const DEFAULT_TILE_FRAME_TIME_BUDGET_MS = 16
/** Visible tiles consume this allowance first and may exceed it. */
export const DEFAULT_TILE_FRAME_TILE_RENDER_BUDGET = 2

export type ViewportRect = { x: number; y: number; width: number; height: number }

export type TileBudgetCutoffReason =
  | 'offscreenHitBudget_'
  | 'offscreenHitCacheLimit_'
  | 'completedScreenTiles_'

function validViewportRect(viewport: ViewportRect): boolean {
  return (
    Number.isFinite(viewport.x) &&
    Number.isFinite(viewport.y) &&
    Number.isFinite(viewport.width) &&
    Number.isFinite(viewport.height) &&
    viewport.width > 0 &&
    viewport.height > 0
  )
}

function validTileGeometry(tile: RasterTile): { scale: number; g: number; phaseX: number; phaseY: number; coreW: number; coreH: number } | undefined {
  const scale = tile.zoom
  if (!Number.isFinite(scale) || !(scale > 0)) return undefined
  const g = tile.gutter ?? 1
  if (!Number.isFinite(g) || g < 0) return undefined
  const phaseX = tile.phaseX ?? 0
  const phaseY = tile.phaseY ?? 0
  if (!Number.isFinite(phaseX) || !Number.isFinite(phaseY)) return undefined
  if (!Number.isFinite(tile.x) || !Number.isFinite(tile.y) || !Number.isFinite(tile.width) || !Number.isFinite(tile.height)) {
    return undefined
  }
  const coreW = tile.width - 2 * g
  const coreH = tile.height - 2 * g
  if (!(coreW > 0 && coreH > 0)) return undefined
  return { scale, g, phaseX, phaseY, coreW, coreH }
}

export function tileViewportDistance(tile: RasterTile, viewport: ViewportRect): number {
  const geom = validTileGeometry(tile)
  if (!geom || !validViewportRect(viewport)) return Number.MAX_SAFE_INTEGER
  const { scale, g, phaseX, phaseY, coreW, coreH } = geom
  const left = (tile.x + g - phaseX) / scale
  const top = (tile.y + g - phaseY) / scale
  const right = left + coreW / scale
  const bottom = top + coreH / scale
  const distance = Math.hypot(Math.max(viewport.x - right, left - viewport.x - viewport.width, 0),
    Math.max(viewport.y - bottom, top - viewport.y - viewport.height, 0))
  return Number.isFinite(distance) ? distance : Number.MAX_SAFE_INTEGER
}

/** Visible content overlap; gutters cannot buy the on-screen exemption. */
export function tileOverlapsViewport(tile: RasterTile, viewport: ViewportRect): boolean {
  const geom = validTileGeometry(tile)
  if (!geom || !validViewportRect(viewport)) return false
  const { scale, g, phaseX, phaseY, coreW, coreH } = geom
  const left = viewport.x * scale,
    top = viewport.y * scale,
    right = left + viewport.width * scale,
    bottom = top + viewport.height * scale
  const x = tile.x + g - phaseX, y = tile.y + g - phaseY
  return x < right && x + coreW > left && y < bottom && y + coreH > top
}

export type PrioritizedTileFill = { onScreen: RasterTile[]; offScreen: RasterTile[] }

/** Ranking scratch for one fill set. The partition runs once per plan, so the
 * distance keys and the index order are kept in reusable buffers instead of
 * one wrapper object per tile plus two projection passes. Both key buffers are
 * indexed by the tile's input index, which is what the comparators receive. */
let fillCapacity = 0
let visibleDistance = new Float64Array(0)
let prefetchDistance = new Float64Array(0)
const visibleOrder: number[] = []
const prefetchOrder: number[] = []
const NO_TILES: RasterTile[] = []
let fillTiles: readonly RasterTile[] = NO_TILES

function reserveFillScratch(required: number) {
  const capacity = Math.max(required, fillCapacity * 2, 64)
  visibleDistance = new Float64Array(capacity)
  prefetchDistance = new Float64Array(capacity)
  fillCapacity = capacity
}

const byVisibleDistance = (a: number, b: number) => visibleDistance[a] - visibleDistance[b] || a - b
function prefetchCompare(a: number, b: number, tiles: readonly RasterTile[]) {
  const distance = prefetchDistance[a] - prefetchDistance[b]
  if (Math.abs(distance) > 1e-6) return distance
  const left = tiles[a], right = tiles[b]
  return left.y - right.y || left.x - right.x || a - b
}
const byPrefetchOrder = (a: number, b: number) => prefetchCompare(a, b, fillTiles)

export type TileFocusPoint = Readonly<{ x: number; y: number }>

/** Partition a fill set into on-screen (viewport-intersecting) and off-screen
 * tiles. Visible tiles sort outward from the clamped focus point (or viewport
 * center when omitted), with input order breaking equal distances. Off-screen
 * tiles retain viewport-distance / row order.
 * Tiles planned with `prefetch` (the rim around the viewport set) are always
 * off-screen: their one-pixel overlap gutters can touch the viewport edge,
 * but gutter pixels alone must never buy the on-screen budget exemption. */
export function prioritizeTileFill(
  tiles: RasterTile[],
  viewport: ViewportRect,
  focus?: TileFocusPoint,
): PrioritizedTileFill {
  const hasViewport = validViewportRect(viewport)
  const centerX = hasViewport && focus && Number.isFinite(focus.x)
    ? Math.max(viewport.x, Math.min(viewport.x + viewport.width, focus.x))
    : viewport.x + viewport.width / 2
  const centerY = hasViewport && focus && Number.isFinite(focus.y)
    ? Math.max(viewport.y, Math.min(viewport.y + viewport.height, focus.y))
    : viewport.y + viewport.height / 2
  const count = tiles.length
  if (count > fillCapacity) reserveFillScratch(count)
  let visibleCount = 0, prefetchCount = 0
  let visibleSorted = true, prefetchSorted = true
  // Each partition uses a different metric. Only compute the one it sorts by.
  for (let index = 0; index < count; index++) {
    const tile = tiles[index]
    const geom = validTileGeometry(tile)
    if (!geom) continue
    if (tile.prefetch !== true && tileOverlapsViewport(tile, viewport)) {
      const dx = (tile.x + tile.width / 2 - geom.phaseX) / geom.scale - centerX
      const dy = (tile.y + tile.height / 2 - geom.phaseY) / geom.scale - centerY
      const distance = dx * dx + dy * dy
      visibleDistance[index] = distance
      if (visibleCount > 0 && !(visibleDistance[visibleOrder[visibleCount - 1]] <= distance)) visibleSorted = false
      visibleOrder[visibleCount++] = index
    } else {
      const distance = tileViewportDistance(tile, viewport)
      prefetchDistance[index] = distance
      if (prefetchCount > 0) {
        const previous = prefetchOrder[prefetchCount - 1]
        if (!(prefetchDistance[previous] <= distance) || prefetchCompare(previous, index, tiles) > 0)
          prefetchSorted = false
      }
      prefetchOrder[prefetchCount++] = index
    }
  }
  visibleOrder.length = visibleCount
  prefetchOrder.length = prefetchCount
  // A non-decreasing finite key sequence with increasing input indices (and
  // the exact prefetch tie order) is already in comparator order: sorting it
  // would return the same permutation. Non-finite keys keep the comparator
  // path because its ordering depends on subtraction.
  if (visibleCount > 1 && !(visibleSorted && Number.isFinite(visibleDistance[visibleOrder[visibleCount - 1]])))
    visibleOrder.sort(byVisibleDistance)
  if (prefetchCount > 1) {
    fillTiles = tiles
    if (!(prefetchSorted && Number.isFinite(prefetchDistance[prefetchOrder[prefetchCount - 1]])))
      prefetchOrder.sort(byPrefetchOrder)
    fillTiles = NO_TILES
  }
  const onScreen: RasterTile[] = [], offScreen: RasterTile[] = []
  for (let i = 0; i < visibleCount; i++) onScreen.push(tiles[visibleOrder[i]])
  for (let i = 0; i < prefetchCount; i++) offScreen.push(tiles[prefetchOrder[i]])
  return { onScreen, offScreen }
}

export type TileFrameBudgetOptions = {
  /** Per-frame scheduling window in milliseconds. Default 16. */
  timeBudgetMs?: number
  /** Tile rasterizations permitted per frame. Default 2. */
  tileRenderBudget?: number
  /** Injectable clock for deterministic tests. */
  now?: () => number
}

const wallClock =
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? () => performance.now()
    : () => Date.now()

export class TileFrameBudget {
  readonly timeBudgetMs: number
  readonly tileRenderBudget: number
  private readonly now: () => number
  private readonly adaptive = import.meta.env?.VITE_DESIGN_ADAPTIVE_TILE_BUDGET !== '0'
  private requiredPredictedMs = 0
  private prefetchPredictedMs = 0
  private prefetchObserved = false
  private batchStartMs = 0
  private batchCount = 0
  private batchIsPrefetch = false
  private frameStartMs = 0
  private tileRendersRemaining = 0

  constructor(options: TileFrameBudgetOptions = {}) {
    this.timeBudgetMs = options.timeBudgetMs ?? DEFAULT_TILE_FRAME_TIME_BUDGET_MS
    this.tileRenderBudget = options.tileRenderBudget ?? DEFAULT_TILE_FRAME_TILE_RENDER_BUDGET
    this.now = options.now ?? wallClock
    if (!Number.isFinite(this.timeBudgetMs) || this.timeBudgetMs <= 0)
      throw new Error('Invalid tile frame time budget')
    if (!Number.isSafeInteger(this.tileRenderBudget) || this.tileRenderBudget <= 0)
      throw new Error('Invalid tile frame render budget')
  }

  beginFrame() {
    this.frameStartMs = this.now()
    this.tileRendersRemaining = this.tileRenderBudget
  }

  permitsMoreWork(nextTile?: RasterTile) {
    // An estimate can only *narrow* the host window. Always allow the
    // first eligible job in a fresh frame, even after one expensive tile.
    if (this.tileRendersRemaining <= 0) return false
    const predicted = nextTile?.prefetch && this.prefetchObserved
      ? this.prefetchPredictedMs
      : this.requiredPredictedMs
    const reserve = this.tileRendersRemaining === this.tileRenderBudget ? 0 : predicted
    return this.now() - this.frameStartMs + reserve < this.timeBudgetMs
  }

  /** Online predicted cost (ms/tile) for diagnostics or scheduling tests. */
  predictedTileCostMs(isPrefetch = false) {
    return isPrefetch && this.prefetchObserved ? this.prefetchPredictedMs : this.requiredPredictedMs
  }

  recordBatch(tiles: readonly RasterTile[]) {
    this.tileRendersRemaining -= tiles.length
    if (this.adaptive) {
      this.batchStartMs = this.now()
      this.batchCount = tiles.length
      this.batchIsPrefetch = tiles.length > 0 && tiles.every(tile => tile.prefetch === true)
    }
  }

  finishBatch() {
    if (!this.adaptive || !this.batchCount) return
    const cost = (this.now() - this.batchStartMs) / this.batchCount
    const isPrefetch = this.batchIsPrefetch
    this.batchCount = 0
    if (!Number.isFinite(cost) || cost < 0) return
    // Separate online EWMA cost models for required vs. speculative prefetch
    // tiles prevent one heavy visible composite from starving subsequent
    // lightweight rim tiles while still reacting immediately to overload.
    const clampedCost = Math.min(this.timeBudgetMs, cost)
    if (isPrefetch) {
      const prior = this.prefetchObserved ? this.prefetchPredictedMs : clampedCost
      this.prefetchPredictedMs = Math.min(
        this.timeBudgetMs,
        clampedCost > prior ? clampedCost : prior * 0.65 + clampedCost * 0.35,
      )
      this.prefetchObserved = true
    } else {
      const prior = this.requiredPredictedMs
      this.requiredPredictedMs = Math.min(
        this.timeBudgetMs,
        clampedCost > prior ? clampedCost : prior * 0.75 + clampedCost * 0.25,
      )
    }
  }

  pastTimeBudgetMs() {
    return this.now() - this.frameStartMs - this.timeBudgetMs
  }

  tileRendersRemainingInFrame() {
    return this.tileRendersRemaining
  }
}

/** Frame-cadence driver. requestAnimationFrame in browser hosts; an immediate
 * timeout keeps workers and non-DOM test hosts functional. */
export type TileFrameDriver = { scheduleFrame(callback: () => void): () => void }

export const rafTileFrameDriver: TileFrameDriver = {
  scheduleFrame(callback) {
    if (typeof requestAnimationFrame === 'function') {
      const handle = requestAnimationFrame(() => callback())
      return () => cancelAnimationFrame(handle)
    }
    const timer = setTimeout(callback, 0)
    return () => clearTimeout(timer)
  },
}

export type TileFillCounters = {
  frames: number
  onScreenSubmitted: number
  offScreenSubmitted: number
  /** Cumulative tile deferrals (tiles waiting at a frame cut). */
  deferredTiles: number
  /** Cumulative prefetch tiles dropped by the plan's cache allowance. */
  cacheSkippedTiles: number
  cutoffs: {
    offscreenHitBudget: number
    offscreenHitCacheLimit: number
    completedScreenTiles: number
  }
}

export type TileFillSchedulerConfig = {
  /** Submit one frame's rasterization requests. The scheduler awaits each
   * chunk before pacing the next frame; rejections abort the fill. */
  submit: (tiles: RasterTile[]) => Promise<void> | void
  viewport: ViewportRect
  focus?: TileFocusPoint
  driver?: TileFrameDriver
  budget?: TileFrameBudgetOptions
  /** Sample at dispatch, including when a stroke starts during a visible batch.
   * Only optional rim jobs are eligible. Required offscreen tiles still render. */
  suppressPrefetch?: () => boolean
  /** Interactive navigation only. Order the entire visible queue before
   * cutting it so a covered central tile cannot displace an exposed edge. */
  rankInteractive?: (tiles: RasterTile[]) => RasterTile[]
  /** Interruption-reason accounting hook (stats/telemetry surface). */
  onCutoff?: (reason: TileBudgetCutoffReason, counters: TileFillCounters) => void
}

export class TileFillScheduler {
  readonly counters: TileFillCounters = {
    frames: 0,
    onScreenSubmitted: 0,
    offScreenSubmitted: 0,
    deferredTiles: 0,
    cacheSkippedTiles: 0,
    cutoffs: { offscreenHitBudget: 0, offscreenHitCacheLimit: 0, completedScreenTiles: 0 },
  }
  private readonly config: TileFillSchedulerConfig
  private readonly budget: TileFrameBudget
  private onScreen: RasterTile[] = []
  private offScreen: RasterTile[] = []
  private visibleIndex = 0
  private offScreenIndex = 0
  private cancelled = false
  private fillGeneration = 0
  private cancelFrame: (() => void) | undefined
  private settle: (() => void) | undefined
  private abort: ((error: unknown) => void) | undefined

  constructor(config: TileFillSchedulerConfig) {
    this.config = config
    this.budget = new TileFrameBudget(config.budget)
  }

  fill(tiles: RasterTile[]): Promise<void> {
    if (this.cancelled) return Promise.resolve()
    // Supersede any prior in-flight fill: cancel its pending frame callback and
    // settle its Promise before installing the replacement queues.
    const previousCancelFrame = this.cancelFrame
    this.cancelFrame = undefined
    previousCancelFrame?.()
    const previousSettle = this.settle
    this.settle = undefined
    this.abort = undefined
    const generation = ++this.fillGeneration
    previousSettle?.()

    const prioritized = prioritizeTileFill(tiles, this.config.viewport, this.config.focus)
    this.visibleIndex = 0
    this.onScreen = this.config.rankInteractive && prioritized.onScreen.length > 1
      ? this.config.rankInteractive(prioritized.onScreen) : prioritized.onScreen
    if (import.meta.env?.VITE_DESIGN_ADAPTIVE_TILE_BUDGET !== '0' && prioritized.offScreen.length > 1) {
      // O(N) stable partition: required work before speculative rim tiles,
      // preserving viewport distance and deterministic ties in each group.
      const required: RasterTile[] = []
      const speculative: RasterTile[] = []
      for (let i = 0; i < prioritized.offScreen.length; i++) {
        const tile = prioritized.offScreen[i]
        if (tile.prefetch) speculative.push(tile)
        else required.push(tile)
      }
      this.offScreen = required.length && speculative.length ? [...required, ...speculative] : prioritized.offScreen
    } else {
      this.offScreen = prioritized.offScreen
    }
    this.offScreenIndex = 0
    return new Promise<void>((resolve, reject) => {
      this.settle = resolve
      this.abort = reject
      void this.tick(generation)
    })
  }

  /** Abandons the remaining queues (a superseding plan). Budget deferral never
   * drops tiles; cancellation is a staleness axis owned by the caller, whose
   * in-flight requests are cancelled separately (KernelClient.cancelPreview). */
  cancel() {
    if (this.cancelled) return
    this.cancelled = true
    this.fillGeneration++
    this.onScreen = []
    this.offScreen = []
    this.visibleIndex = 0
    this.offScreenIndex = 0
    this.cancelFrame?.()
    this.cancelFrame = undefined
    const settle = this.settle
    this.settle = undefined
    this.abort = undefined
    settle?.()
  }

  recordOffscreenCacheLimitSkips(count: number) {
    if (this.cancelled || !Number.isSafeInteger(count) || count <= 0) return
    this.counters.cutoffs.offscreenHitCacheLimit++
    this.counters.cacheSkippedTiles += count
    this.config.onCutoff?.('offscreenHitCacheLimit_', this.counters)
  }

  private scheduleNextFrame(generation: number) {
    if (this.cancelled || generation !== this.fillGeneration) return
    const driver = this.config.driver ?? rafTileFrameDriver
    this.cancelFrame = driver.scheduleFrame(() => {
      this.cancelFrame = undefined
      void this.tick(generation)
    })
  }

  private finishFill(generation: number) {
    if (generation !== this.fillGeneration) return
    const settle = this.settle
    this.settle = undefined
    this.abort = undefined
    settle?.()
  }

  private async tick(generation: number): Promise<void> {
    if (generation !== this.fillGeneration) return
    if (this.cancelled) {
      this.finishFill(generation)
      return
    }
    this.budget.beginFrame()
    this.counters.frames++
    try {
      // Exact, atomic and startup plans retain a single visible admission.
      // For covered motion, start with one tile, then use the measured cost
      // and remaining time. Always make progress after a slow first tile.
      const paced = !!this.config.rankInteractive
      while (this.visibleIndex < this.onScreen.length) {
        const start = this.visibleIndex
        const cost = this.budget.predictedTileCostMs()
        const available = -this.budget.pastTimeBudgetMs()
        const fit = cost > 0 ? Math.floor(available / cost) : 1
        const count = paced ? Math.max(1, Math.min(this.budget.tileRendersRemainingInFrame(), fit)) : this.onScreen.length
        const chunk = start === 0 && count >= this.onScreen.length ? this.onScreen : this.onScreen.slice(start, start + count)
        this.visibleIndex += chunk.length
        this.budget.recordBatch(chunk)
        this.counters.onScreenSubmitted += chunk.length
        await this.config.submit(chunk)
        if (generation !== this.fillGeneration) return
        this.budget.finishBatch()
        if (this.cancelled) { this.finishFill(generation); return }
        if (this.visibleIndex < this.onScreen.length && !this.budget.permitsMoreWork(this.onScreen[this.visibleIndex])) {
          this.counters.deferredTiles += this.onScreen.length - this.visibleIndex + this.offScreen.length - this.offScreenIndex
          this.scheduleNextFrame(generation)
          return
        }
      }
      this.onScreen = []
      while (!this.cancelled && generation === this.fillGeneration && this.offScreenIndex < this.offScreen.length &&
          this.budget.permitsMoreWork(this.offScreen[this.offScreenIndex])) {
        const next = this.offScreen[this.offScreenIndex++]
        if (next.prefetch && this.config.suppressPrefetch?.()) continue
        const chunk = [next]
        this.budget.recordBatch(chunk)
        this.counters.offScreenSubmitted++
        await this.config.submit(chunk)
        if (generation !== this.fillGeneration) return
        this.budget.finishBatch()
      }
      if (generation !== this.fillGeneration) return
      if (this.cancelled) {
        this.finishFill(generation)
        return
      }
      if (this.offScreenIndex < this.offScreen.length) {
        // Budget cut: record the Figma interruption reason and defer.
        this.counters.deferredTiles += this.offScreen.length - this.offScreenIndex
        this.counters.cutoffs.offscreenHitBudget++
        this.config.onCutoff?.('offscreenHitBudget_', this.counters)
        this.scheduleNextFrame(generation)
      } else {
        this.offScreen = []
        this.offScreenIndex = 0
        this.counters.cutoffs.completedScreenTiles++
        this.config.onCutoff?.('completedScreenTiles_', this.counters)
        this.finishFill(generation)
      }
    } catch (error) {
      if (generation !== this.fillGeneration) return
      // Abort only this failed fill generation so a transient submit rejection
      // never permanently locks out subsequent fills; only cancel() closes it.
      this.fillGeneration++
      this.onScreen = []
      this.offScreen = []
      this.visibleIndex = 0
      this.offScreenIndex = 0
      this.cancelFrame?.()
      this.cancelFrame = undefined
      const abort = this.abort
      this.settle = undefined
      this.abort = undefined
      abort?.(error)
    }
  }
}

/** Upper clamp for the host prefetch-rim width: the plan limit (<= 256 tiles)
 * already bounds how much of a wider rim can ever be scheduled; the clamp only
 * keeps address enumeration bounded. */
export const MAX_TILE_PREFETCH_RINGS = 4

/** Tile schedule budgets are execution policy: they come only from trusted
 * host configuration (desktop launch arguments and the host's validated
 * display-frequency push). Renderer storage, documents and callers can never
 * supply or widen one, and web hosts without a bridge keep the exact product
 * defaults. */
export type TileSchedulePolicy = Readonly<{
  /** Refresh rate (Hz) of the display owning the editor window, as reported
   * by the desktop host. Bounded decimals such as 59.94 or 119.88 Hz are
   * accepted; absent keeps the product default. */
  displayFrequencyHz?: number
  /** Host launch pin fixing the derived frame time budget (A/B measurement
   * only). The host bounds it to a whole number of milliseconds. */
  tileFrameBudgetMs?: number
  /** Whole prefetch-rim rings per plan (0 = the exact pre-rim plan). Absent
   * keeps the viewport-height Figma default; no host supplies it yet. */
  tilePrefetchRings?: number
}>

export const MIN_DISPLAY_FREQUENCY_HZ = 1
export const MAX_DISPLAY_FREQUENCY_HZ = 1000

export function validDisplayFrequencyHz(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) &&
    value >= MIN_DISPLAY_FREQUENCY_HZ && value <= MAX_DISPLAY_FREQUENCY_HZ &&
    Number(value.toFixed(3)) === value
}

export const MIN_TILE_FRAME_BUDGET_MS = 1
export const MAX_TILE_FRAME_BUDGET_MS = 34

/** Fail-closed policy construction: a malformed host value rejects the launch
 * policy instead of silently degrading to defaults (mirrors
 * createRenderPolicy's GPU budget admission). */
export function createTileSchedulePolicy(values: {
  displayFrequencyHz?: unknown
  tileFrameBudgetMs?: unknown
  tilePrefetchRings?: unknown
} = {}): TileSchedulePolicy {
  // Bridge payloads are unknown until admitted; each field narrows to number
  // or is rejected below (null fails the undefined shortcut into the checks).
  const displayFrequencyHz = values.displayFrequencyHz as number | undefined
  const tileFrameBudgetMs = values.tileFrameBudgetMs as number | undefined
  const tilePrefetchRings = values.tilePrefetchRings as number | undefined
  if (displayFrequencyHz !== undefined && !validDisplayFrequencyHz(displayFrequencyHz))
    throw new Error('Invalid display frequency; expected a decimal number from 1 to 1000 Hz with at most 3 decimal places')
  if (tileFrameBudgetMs !== undefined && (!Number.isSafeInteger(tileFrameBudgetMs) ||
      tileFrameBudgetMs < MIN_TILE_FRAME_BUDGET_MS || tileFrameBudgetMs > MAX_TILE_FRAME_BUDGET_MS))
    throw new Error('Invalid tile frame budget; expected an integer from 1 to 34 ms')
  if (tilePrefetchRings !== undefined && (!Number.isSafeInteger(tilePrefetchRings) ||
      tilePrefetchRings < 0 || tilePrefetchRings > MAX_TILE_PREFETCH_RINGS))
    throw new Error(`Invalid tile prefetch rings; expected an integer from 0 to ${MAX_TILE_PREFETCH_RINGS}`)
  return Object.freeze({
    ...(displayFrequencyHz === undefined ? {} : { displayFrequencyHz }),
    ...(tileFrameBudgetMs === undefined ? {} : { tileFrameBudgetMs }),
    ...(tilePrefetchRings === undefined ? {} : { tilePrefetchRings }),
  })
}

/** Pure execution of the host-owned frame time budget: at most one display
 * frame of the host-reported refresh rate, never above the 16 ms product
 * default. 60 Hz and unknown hosts keep the product default exactly, and a
 * host launch pin wins over the derivation for A/B measurement. */
export function tileFrameTimeBudgetMs(policy?: TileSchedulePolicy): number {
  const fixed = policy?.tileFrameBudgetMs
  if (fixed !== undefined) {
    if (!Number.isSafeInteger(fixed) || fixed < MIN_TILE_FRAME_BUDGET_MS || fixed > MAX_TILE_FRAME_BUDGET_MS) {
      throw new Error('Invalid tile frame budget; expected an integer from 1 to 34 ms')
    }
    return fixed
  }
  const hz = policy?.displayFrequencyHz
  return hz === undefined || !validDisplayFrequencyHz(hz) || hz <= 60
    ? DEFAULT_TILE_FRAME_TIME_BUDGET_MS
    : Math.min(DEFAULT_TILE_FRAME_TIME_BUDGET_MS, 1000 / hz)
}

/** Scheduler budget options from the host policy alone. The off-screen
 * rasterization count has no runtime source any more and stays at the product
 * default; passing no policy reproduces the exact prior behavior. */
export function tileFrameBudgetOptions(policy?: TileSchedulePolicy): TileFrameBudgetOptions {
  return { timeBudgetMs: tileFrameTimeBudgetMs(policy) }
}
