import { DISPLAY_TEXTURE_BUDGET } from './gpu/display-budget'
/** World-aligned geometric tiles. Raster owners additionally key their exact
 * computation camera, document revision and render contract; algebraically
 * translating an old float computation is not a proof of bitwise equivalence. */
/** Submit-time coverage tiers. A scheduling hint never changes tile pixels. */
export type TileFillPriority = 0 | 1 | 2
export type RasterTile = {
  key: string
  x: number
  y: number
  width: number
  height: number
  zoom: number
  /** Fractional device-pixel camera origin; zero is the legacy integer phase. */
  phaseX?: number
  phaseY?: number
  /** Planned prefetch-rim tile (outside the viewport set). Forces the tile
   * into the scheduler's off-screen budget branch; the one-pixel overlap
   * gutters alone can never promote it to the on-screen exemption. */
  prefetch?: true
  /** Regular 514px tiles have a 1px filtering gutter (also the legacy default).
   * Whole-viewport transient samples explicitly set 0. */
  gutter?: number
  viewportPreview?: true
  nativeCapture?: true
  /** Immutable snapshot of a validated final native-density interaction. */
  committedViewport?: true
  /** Last worker capture proved a bounded flat replay. Scheduling hint only. */
  viewportReplay?: true
  viewportBand?: { group:string; count:number; offset:number; top:number }
}
export const TILE_SIDE = 512
export const MIN_DISPLAY_TILE_BYTES = 128 * 1024 * 1024
// Bound speculative density with the same per-surface ceiling as the presenter.
export const MAX_DISPLAY_TILE_BYTES = DISPLAY_TEXTURE_BUDGET

/** Display residency is distinct from the renderer working pool.
 * Reserve a complete old frame, a complete incoming frame and its payloads.
 * Include gutters and the extra row/column exposed by any sub-tile pan. */
export function displayTileBudget(width: number, height: number, dpr: number, hdr: boolean): number {
  if (![width, height, dpr].every(Number.isFinite) || width < 0 || height < 0 || dpr <= 0)
    throw new Error('Invalid display tile viewport')
  const columns = Math.ceil(width * dpr / TILE_SIDE) + 1
  const rows = Math.ceil(height * dpr / TILE_SIDE) + 1
  const resident = hdr ? 8 : 4, payload = hdr ? 20 : 4
  const bytes = columns * rows * (TILE_SIDE + 2) ** 2 * (2 * resident + payload)
  if (columns * rows > 1024 || bytes > MAX_DISPLAY_TILE_BYTES)
    throw new Error('Display viewport exceeds supported tile memory budget')
  return Math.max(MIN_DISPLAY_TILE_BYTES, Math.ceil(bytes / 1048576) * 1048576)
}
/** Worst-case resident bytes per planned tile. SDR keeps the CPU payload plus
 * an RGBA8 canvas (8 B/px); the managed float path additionally retains the
 * linear HDR payload and an rgba16float canvas (28 B/px). Deriving the plan
 * limit from the ProgressiveSurface resident budget keeps a full plan from
 * structurally exceeding it — previously a 256-tile HDR plan (~133 MiB) hit
 * the 128 MiB resident eviction and threw after the paint work was done.
 * With 512² tiles the byte-derived limit itself is small (SDR 64 / HDR 18
 * at 128 MiB), so the floor only guards degenerate tiny budgets; it must
 * never lift a plan past the resident budget. */
export function budgetTileLimit(residentBudgetBytes: number, floatCompositing: boolean): number {
  if (!Number.isFinite(residentBudgetBytes) || residentBudgetBytes < 0)
    throw new RangeError('Invalid display tile budget')
  const bytesPerPixel = floatCompositing ? 28 : 8
  return Math.min(256, Math.floor(residentBudgetBytes / (TILE_SIDE * TILE_SIDE * bytesPerPixel)))
}
export function tileLevel(zoom: number) {
  if (!Number.isFinite(zoom) || zoom <= 0)
    throw new RangeError('Invalid tile zoom')
  return Math.max(1 / 512, Math.min(512, 2 ** (Math.ceil(Math.log2(zoom) * 4) / 4)))
}
export function calculateDynamicDensity(
  requestedDensity: number,
  viewport: { width: number; height: number },
  maxTiles = 256,
  tileSize = TILE_SIDE,
): number {
  if (
    !viewport ||
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    throw new Error('Invalid display tile viewport')
  }
  if (!Number.isSafeInteger(maxTiles) || maxTiles < 1 || !Number.isFinite(tileSize) || tileSize <= 0) {
    throw new Error('Invalid display tile budget')
  }
  if (!Number.isFinite(requestedDensity) || requestedDensity <= 0) return requestedDensity

  // Calculate required tiles at requested density
  const columns = Math.ceil(viewport.width * requestedDensity / tileSize)
  const rows = Math.ceil(viewport.height * requestedDensity / tileSize)
  const required = columns * rows

  if (!Number.isFinite(required)) throw new Error('Invalid display tile budget')
  if (required <= maxTiles) return requestedDensity  // Budget sufficient

  const ratio = required / maxTiles
  const log4Factor = Math.ceil(Math.log2(ratio) / 2)
  let density = requestedDensity / (2 ** log4Factor)

  // A strip one tile tall only halves its cost at each level. The area
  // estimate above can still overshoot by many levels on ultrawide views.
  while (Math.ceil(viewport.width * density / tileSize) *
         Math.ceil(viewport.height * density / tileSize) > maxTiles) density /= 2

  return density
}

export function lodBucketScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('Invalid tile zoom')
  if (scale > 2) return scale
  if (scale > 1) return 1
  if (scale > 0.5) return 0.5
  if (scale > 0.25) return 0.25
  let bucket = 0.1
  while (bucket > scale) bucket *= 0.5
  return bucket
}
export function exactBucketScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('Invalid tile zoom')
  if (scale <= 0.1) return 0.1
  let bucket = 0.25
  while (bucket < scale) {
    const next = bucket * 2
    if (!Number.isFinite(next)) return scale
    bucket = next
  }
  return bucket
}
export function sortTilesByDistance<T>(tiles: readonly T[], distance: (tile: T) => number): T[] {
  const count = tiles.length
  if (count === 0) return []
  if (count === 1) { distance(tiles[0]); return [tiles[0]] }
  const distances = new Float64Array(count)
  let ordered = true
  for (let index = 0; index < count; index++) {
    const value = distance(tiles[index])
    if (ordered && index && !(value >= distances[index - 1])) ordered = false
    distances[index] = value
  }
  // Preserve the planner's stable ties and never alias its mutable queue.
  if (ordered) return tiles.slice()
  const order = new Array<number>(count)
  for (let index = 0; index < count; index++) order[index] = index
  order.sort((a, b) => distances[a] - distances[b] || a - b)
  const sorted = new Array<T>(count)
  for (let index = 0; index < count; index++) sorted[index] = tiles[order[index]]
  return sorted
}

/** Split a device-space coordinate into its integer tile origin and fractional
 * phase in [0, 1). Floating subtraction can round a tiny negative coordinate's
 * fraction to exactly 1 while its floor is still the previous integer; carry
 * that into the integer origin so strict tile consumers never receive an
 * out-of-range phase. Every other coordinate keeps its exact original bits. */
export function normalizeRasterPhase(value: number) {
  const origin = Math.floor(value)
  const phase = value - origin
  return phase >= 1
    ? { value: origin + 1, origin: origin + 1, phase: 0 }
    : { value, origin, phase }
}

/** Mirror of the kernel's `raster_addresses`. Whole-pixel pans retain the
 * sampling phase and reuse world addresses. Fractional phases shift the grid
 * and remain in the key; edge tiles must cover that shifted footprint. */
export function planTiles(
  bounds: { x: number; y: number; width: number; height: number },
  zoom: number,
  limit = 256,
  phase = { x: 0, y: 0 },
): RasterTile[] {
  if (
    ![bounds.x, bounds.y, bounds.width, bounds.height, zoom, phase.x, phase.y].every(Number.isFinite) ||
    bounds.width < 0 ||
    bounds.height < 0 ||
    zoom <= 0 || phase.x < 0 || phase.x >= 1 || phase.y < 0 || phase.y >= 1 ||
    !Number.isSafeInteger(limit) || limit < 0
  )
    throw new Error('Invalid tile bounds')
  const x0 = Math.floor((bounds.x * zoom + phase.x) / TILE_SIDE),
    y0 = Math.floor((bounds.y * zoom + phase.y) / TILE_SIDE)
  const x1 = Math.ceil(((bounds.x + bounds.width) * zoom + phase.x) / TILE_SIDE),
    y1 = Math.ceil(((bounds.y + bounds.height) * zoom + phase.y) / TILE_SIDE)
  // Match the production Rust planner's exact-coordinate domain. Finite
  // inputs can overflow during multiplication; above 2^53, x++ can also stop
  // progressing even when the apparent tile count is within the budget.
  if (![x0, y0, x1, y1].every(n => Number.isFinite(n) && Math.abs(n) <= 0x7fffffff / TILE_SIDE))
    throw new Error('Tile address exceeds exact coordinate range')
  if (bounds.width === 0 || bounds.height === 0) return []
  if ((x1 - x0) * (y1 - y0) > Math.min(limit, 65536)) throw new Error('Visible tile budget exceeded')
  const tiles: RasterTile[] = []
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      // Match the Rust-backed production planner: the worker renders the
      // requested 514px viewport, including one sample beyond each core edge.
      // The compositor owns the 512px core and filters using these neighbours.
      tiles.push({
        key: `${zoom}:${phase.x}:${phase.y}:${x}:${y}`,
        x: x * TILE_SIDE - 1,
        y: y * TILE_SIDE - 1,
        width: TILE_SIDE + 2,
        height: TILE_SIDE + 2,
        gutter: 1,
        zoom,
        phaseX: phase.x,
        phaseY: phase.y,
      })
    }
  const cx = (bounds.x + bounds.width / 2) * zoom,
    cy = (bounds.y + bounds.height / 2) * zoom
  const half = TILE_SIDE / 2
  return sortTilesByDistance(tiles, tile => Math.hypot(tile.x + half - cx, tile.y + half - cy))
}
export class TileCache<T> {
  private values = new Map<string, { value: T; bytes: number }>()
  bytes = 0
  constructor(readonly maxBytes = 128 * 1024 * 1024) {
    if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes < 0) {
      throw new RangeError('Invalid tile cache maxBytes')
    }
  }
  get(key: string) {
    const item = this.values.get(key)
    if (!item) return
    this.values.delete(key)
    this.values.set(key, item)
    return item.value
  }
  set(key: string, value: T, bytes: number) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
      throw new RangeError('Invalid tile cache entry bytes')
    }
    const old = this.values.get(key)
    if (old) {
      this.bytes -= old.bytes
      this.values.delete(key)
    }
    if (bytes > this.maxBytes) return
    while (this.bytes + bytes > this.maxBytes && this.values.size) {
      const oldest = this.values.entries().next().value
      if (!oldest) break
      const [evictedKey, item] = oldest
      this.values.delete(evictedKey)
      this.bytes -= item.bytes
    }
    this.values.set(key, { value, bytes })
    this.bytes += bytes
  }
  clear() {
    this.values.clear()
    this.bytes = 0
  }
  get size() {
    return this.values.size
  }
}

/** Reusable sweep scratch. The sweep runs several times per frame from every
 * coverage decision, so it keeps its boxes in parallel numeric buffers instead
 * of allocating an object per tile plus a Set, a spread copy and two sorted
 * arrays on every call. Nothing here escapes the call. */
const INITIAL_SWEEP_CAPACITY = 64
let sweepCapacity = 0
let sweepX = new Float64Array(0)
let sweepY = new Float64Array(0)
let sweepRight = new Float64Array(0)
let sweepBottom = new Float64Array(0)
let sweepEdges = new Float64Array(0)
let sweepSorted = new Float64Array(0)
const sweepOrder: number[] = []
const sweepSlab: number[] = []
const bySweepY = (a: number, b: number) => sweepY[a] - sweepY[b]

function reserveSweep(required: number, used: number) {
  const capacity = Math.max(required, sweepCapacity * 2, INITIAL_SWEEP_CAPACITY)
  const x = new Float64Array(capacity)
  const y = new Float64Array(capacity)
  const right = new Float64Array(capacity)
  const bottom = new Float64Array(capacity)
  // Growth happens mid-collection, so the boxes already swept must move over.
  x.set(sweepX.subarray(0, used))
  y.set(sweepY.subarray(0, used))
  right.set(sweepRight.subarray(0, used))
  bottom.set(sweepBottom.subarray(0, used))
  sweepX = x
  sweepY = y
  sweepRight = right
  sweepBottom = bottom
  sweepEdges = new Float64Array(capacity * 2 + 2)
  sweepSorted = new Float64Array(capacity * 2 + 2)
  sweepCapacity = capacity
}

// A typical viewport has only a few rows and columns. Duplicate edges
// dominate, so keep a sorted prefix instead of sorting 2N + 2 values.
// This uses exact equality, leaving the slab tolerances below unchanged.
const SMALL_SWEEP = 32
function insertSweepEdge(edge: number, count: number) {
  let at = count
  while (at && sweepSorted[at - 1] > edge) at--
  if (at && sweepSorted[at - 1] === edge) return count
  for (let j = count; j > at; j--) sweepSorted[j] = sweepSorted[j - 1]
  sweepSorted[at] = edge
  return count + 1
}

function finishSweep(
  count: number,
  finiteY: boolean,
  bounds: { x: number; y: number; width: number; height: number },
  right: number,
  bottom: number,
) {
  if (
    !(bounds.width > 0 && bounds.height > 0) ||
    !(right > bounds.x && bottom > bounds.y) ||
    !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) ||
    !Number.isFinite(right) || !Number.isFinite(bottom)
  ) {
    return false
  }
  // Filtering one sorted list preserves the original per-slab stable Y order.
  // Unknown/nonfinite inputs retain the old comparator path.
  const ordered = finiteY
  if (ordered) {
    if (count <= SMALL_SWEEP) {
      for (let i = 0; i < count; i++) {
        let at = i
        while (at && sweepY[sweepOrder[at - 1]] > sweepY[i]) {
          sweepOrder[at] = sweepOrder[at - 1]
          at--
        }
        sweepOrder[at] = i
      }
    } else {
      sweepOrder.length = count
      let sorted = true
      for (let i = 0; i < count; i++) {
        sweepOrder[i] = i
        if (i && sweepY[i] < sweepY[i - 1]) sorted = false
      }
      if (!sorted) sweepOrder.sort(bySweepY)
    }
  }
  let edgeCount = 0
  if (bounds.x >= bounds.x && bounds.x <= right) sweepEdges[edgeCount++] = bounds.x
  if (right >= bounds.x && right <= right) sweepEdges[edgeCount++] = right
  for (let i = 0; i < count; i++) {
    const low = Math.max(bounds.x, sweepX[i])
    const high = Math.min(right, sweepRight[i])
    if (low >= bounds.x && low <= right) sweepEdges[edgeCount++] = low
    if (high >= bounds.x && high <= right) sweepEdges[edgeCount++] = high
  }
  let uniqueCount = 0
  if (count <= SMALL_SWEEP) {
    for (let i = 0; i < edgeCount; i++) uniqueCount = insertSweepEdge(sweepEdges[i], uniqueCount)
  } else {
    const sorted = sweepEdges.subarray(0, edgeCount).sort()
    for (let i = 0; i < sorted.length; i++) {
      if (i > 0 && sorted[i] === sorted[i - 1]) continue
      sweepSorted[uniqueCount++] = sorted[i]
    }
  }
  for (let i = 0; i + 1 < uniqueCount; i++) {
    // Match the Y-axis edge tolerance against IEEE-754 rounding when a tile
    // spans the full viewport at non-power-of-two zoom densities (e.g. zoom=1.5, dpr=2 -> /3).
    if (sweepSorted[i + 1] - sweepSorted[i] <= 1e-9 && right - bounds.x > 1e-9) continue
    const x = (sweepSorted[i] + sweepSorted[i + 1]) / 2
    let y = bounds.y
    if (ordered) {
      for (let k = 0; k < count; k++) {
        const index = sweepOrder[k]
        if (!(sweepX[index] <= x && sweepRight[index] >= x)) continue
        if (sweepY[index] > y + 1e-7) break
        y = Math.max(y, sweepBottom[index])
        if (y >= bottom - 1e-7) break
      }
    } else {
      sweepSlab.length = 0
      for (let index = 0; index < count; index++) {
        if (sweepX[index] <= x && sweepRight[index] >= x) sweepSlab.push(index)
      }
      sweepSlab.sort(bySweepY)
      for (let k = 0; k < sweepSlab.length; k++) {
        const index = sweepSlab[k]
        if (sweepY[index] > y + 1e-7) break
        y = Math.max(y, sweepBottom[index])
        if (y >= bottom - 1e-7) break
      }
    }
    if (y < bottom - 1e-7) return false
  }
  return uniqueCount >= 2
}

/** Exact rectangular coverage, used to reuse a previous zoom level while idle
 * refinement fills a sharper one. Gutters are excluded from ownership. */
export function tilesCoverBounds(
  tiles: readonly RasterTile[],
  bounds: { x: number; y: number; width: number; height: number },
  minZoom = 0,
) {
  if (!Number.isFinite(minZoom) || minZoom < 0) return false
  const right = bounds.x + bounds.width,
    bottom = bounds.y + bounds.height
  if (
    !(bounds.width > 0 && bounds.height > 0) ||
    !(right > bounds.x && bottom > bounds.y) ||
    !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) ||
    !Number.isFinite(right) || !Number.isFinite(bottom)
  ) return false
  if (sweepCapacity === 0) reserveSweep(INITIAL_SWEEP_CAPACITY, 0)
  let count = 0
  let finiteY = true
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i]
    if (!Number.isFinite(t.zoom) || !(t.zoom > 0) || !(t.zoom >= minZoom)) continue
    const gutter = t.gutter ?? 1, phaseX = t.phaseX ?? 0, phaseY = t.phaseY ?? 0
    if (!Number.isFinite(gutter) || gutter < 0 || !Number.isFinite(phaseX) || !Number.isFinite(phaseY)) continue
    if (!Number.isFinite(t.x) || !Number.isFinite(t.y) || !Number.isFinite(t.width) || !Number.isFinite(t.height)) continue
    if (!(t.width - 2 * gutter > 0 && t.height - 2 * gutter > 0)) continue
    const x = (t.x + gutter - phaseX) / t.zoom
    const xEnd = (t.x + t.width - gutter - phaseX) / t.zoom
    const y = (t.y + gutter - phaseY) / t.zoom
    const yEnd = (t.y + t.height - gutter - phaseY) / t.zoom
    if (!Number.isFinite(x) || !Number.isFinite(xEnd) || !Number.isFinite(y) || !Number.isFinite(yEnd)) continue
    // Touching edges still participate in midpoint rounding in the sweep.
    if (xEnd < bounds.x || x > right) continue
    // A retained viewport can cover the new zoom by itself. Require its core
    // to contain the entire rectangle before skipping the multi-tile sweep.
    if (x <= bounds.x && xEnd >= right && y <= bounds.y && yEnd >= bottom &&
        right > bounds.x && bottom > bounds.y &&
        Number.isFinite(right * 2) && Number.isFinite(bounds.x * 2) &&
        Number.isFinite(bottom) && Number.isFinite(bounds.y)) return true
    if (count === sweepCapacity) reserveSweep(count + 1, count)
    sweepX[count] = x
    sweepY[count] = y
    sweepRight[count] = xEnd
    sweepBottom[count] = yEnd
    if (!Number.isFinite(y)) finiteY = false
    count++
  }
  return finishSweep(count, finiteY, bounds, right, bottom)
}

/** Pixel-rectangle coverage without per-frame tile-object/String-key churn. */
export function rectsCoverBounds(
  rows: readonly { x: number; y: number; width: number; height: number; blend?: boolean; native?: boolean }[],
  width: number,
  height: number,
  nativeOnly = false,
) {
  const bounds = { x: 0, y: 0, width, height }
  const right = width
  const bottom = height
  if (sweepCapacity === 0) reserveSweep(INITIAL_SWEEP_CAPACITY, 0)
  let count = 0
  let finiteY = true
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    if (r.blend || (nativeOnly && !r.native)) continue
    const x = r.x, xEnd = x + r.width
    if (xEnd < 0 || x > right) continue
    const y = r.y, yEnd = y + r.height
    if (x <= 0 && xEnd >= right && y <= 0 && yEnd >= bottom &&
        right > 0 && bottom > 0 &&
        Number.isFinite(right * 2) && Number.isFinite(bottom)) return true
    if (count === sweepCapacity) reserveSweep(count + 1, count)
    sweepX[count] = x
    sweepY[count] = y
    sweepRight[count] = xEnd
    sweepBottom[count] = yEnd
    if (!Number.isFinite(y)) finiteY = false
    count++
  }
  return finishSweep(count, finiteY, bounds, right, bottom)
}

/** Preserve the exact double remainder. Rounding phase would change edge samples. */
export function devicePixelPhase(position: number, dpr: number) {
  const device = position * dpr
  if (!Number.isFinite(device) || !Number.isFinite(dpr) || dpr <= 0)
    throw new Error('Invalid device pixel phase')
  return normalizeRasterPhase(device).phase
}

/** Dynamic tile density by zoom scale:
 * - zoomed out (scale < 0.5): 0.5 to reduce GPU work
 * - normal view (0.5 <= scale <= 2): 1.0
 * - zoomed in (scale > 2): 2.0 for supersampled sharpness
 */
export function densityForScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1.0
  if (scale < 0.5) return 0.5
  if (scale > 2) return 2.0
  return 1.0
}
