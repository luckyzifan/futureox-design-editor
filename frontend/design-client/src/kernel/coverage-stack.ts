import type { CanvasCamera } from '../canvas-camera'
import { tilesCoverBounds, type RasterTile } from './tile-cache'
import { ORDINARY_SOURCE_TILE } from './source-display-band'
import { MAX_PREVIEW_SCALE_RATIO, previewCameraScaleWithinLimit, tileIntersectsView } from './tile-preview'

/** World rectangle of a tile's owned core that actually intersects the viewport.
 *  Gutters are not content. Undefined when the core misses the view. */
export function tileVisibleWorld(tile: RasterTile, view: CanvasCamera, size: { width: number; height: number }) {
  const out = { x: 0, y: 0, width: 0, height: 0 }
  return tileVisibleWorldInto(tile, view, size, out) ? out : undefined
}

/** Same geometry without the per-call rectangle, for sweeps that probe one
 *  tile many times. The single source of truth for the visible-core maths. */
function tileVisibleWorldInto(tile: RasterTile, view: CanvasCamera, size: { width: number; height: number },
  out: { x: number; y: number; width: number; height: number }) {
  const g = tile.gutter ?? 1
  const x0 = (tile.x + g - (tile.phaseX ?? 0)) / tile.zoom
  const y0 = (tile.y + g - (tile.phaseY ?? 0)) / tile.zoom
  const x1 = (tile.x + tile.width - g - (tile.phaseX ?? 0)) / tile.zoom
  const y1 = (tile.y + tile.height - g - (tile.phaseY ?? 0)) / tile.zoom
  const left = Math.max(x0, -view.x / view.zoom)
  const top = Math.max(y0, -view.y / view.zoom)
  const right = Math.min(x1, (size.width - view.x) / view.zoom)
  const bottom = Math.min(y1, (size.height - view.y) / view.zoom)
  if (!(right > left) || !(bottom > top)) return false
  out.x = left
  out.y = top
  out.width = right - left
  out.height = bottom - top
  return true
}

/** True when this tile would paint a viewport pixel that `resident` does not
 *  already paint at any density. Scale ratio is not a reason to ignore it. */
export function coversUnpaintedViewport(tile: RasterTile, view: CanvasCamera, size: { width: number; height: number },
  resident: readonly RasterTile[]) {
  const rect = tileVisibleWorld(tile, view, size)
  if (!rect) return false
  return !tilesCoverBounds(resident, rect)
}

/** Finer than every resident that already paints this rect. Same predicate as
 *  sourceTileBringsDetail, kept here so coverage selection does not import the
 *  viewport planner (and its kernel address binding) at module load. */
function bringsSamplingDetail(tile: RasterTile, view: CanvasCamera, size: { width: number; height: number },
  resident: readonly RasterTile[]) {
  const rect = tileVisibleWorld(tile, view, size)
  if (!rect) return false
  return !tilesCoverBounds(resident, rect, tile.zoom)
}

/** Coarsest first, then address order. Tiles of one density never reorder. */
const byCoverageOrder = <T extends RasterTile>(a: T, b: T) => a.zoom - b.zoom || a.x - b.x || a.y - b.y
const byCoverageDetail = <T extends RasterTile>(a: T, b: T) => b.zoom - a.zoom || a.x - b.x || a.y - b.y

/** Coarsest residents that still paint a hole in `shown`. Drawn underneath the
 * sharper set. A bitmap more than 2× away is not a certified frame, but a
 *  finer one is still the picture when nothing closer paints that viewport.
 *  A coarse thumbnail is not stretched up to fill a zoom-in. One wide overview
 *  beats a stack of fragments that cover less. The previous picture stays up
 *  until this stack covers. */
export function selectCoverageUnderlay<T extends RasterTile>(candidates: readonly T[], view: CanvasCamera,
  size: { width: number; height: number; dpr?: number }, shown: readonly RasterTile[], limit = 24, coarseHoles = false): T[] {
  if (!Number.isSafeInteger(limit) || limit < 1) return []
  const shownSet = new Set(shown)
  // Tile zoom is physical pixel density (zoom * dpr) when dpr is supplied;
  // fall back to CSS zoom when callers operate in unit-DPR space.
  const targetZoom = size.dpr && Number.isFinite(size.dpr) && size.dpr > 0 ? view.zoom * size.dpr : view.zoom
  // One pass classifies every candidate: visible, near-enough and finer.
  const visible: T[] = [], near: T[] = [], finer: T[] = []
  const finerBound = targetZoom * MAX_PREVIEW_SCALE_RATIO
  for (let i = 0; i < candidates.length; i++) {
    const tile = candidates[i]
    if (shownSet.has(tile) || !tileIntersectsView(tile, view, size)) continue
    visible.push(tile)
    if (previewCameraScaleWithinLimit(tile.zoom, targetZoom)) near.push(tile)
    if (tile.zoom > finerBound) finer.push(tile)
  }
  near.sort(byCoverageOrder)
  finer.sort(byCoverageOrder)
  const pool: T[] = []
  for (let i = 0; i < near.length && pool.length < 64; i++) pool.push(near[i])
  for (let i = 0; i < finer.length && pool.length < 64; i++) pool.push(finer[i])
  const chosen: T[] = []
  // Every acceptance test runs against the same growing resident list, so the
  // residents are built once instead of rebuilt per candidate.
  const residents = shown.slice()
  for (const tile of pool) {
    if (chosen.length >= limit) break
    if (!coversUnpaintedViewport(tile, view, size, residents)) continue
    chosen.push(tile)
    residents.push(tile)
  }
  // A zoom-out crop leaves world the 2× near set does not own. The closest
  // coarser resident may fill only that hole. It is not a certified frame and
  // is never the picture for a zoom-in that has no finer resident.
  if (coarseHoles && !tilesCoverBounds(residents, backingWorld(view, size))) {
    const coarse = visible.filter(tile => tile.zoom * MAX_PREVIEW_SCALE_RATIO < targetZoom).sort(byCoverageDetail)
    for (const tile of coarse) {
      if (chosen.length >= limit) break
      if (!coversUnpaintedViewport(tile, view, size, residents)) continue
      chosen.push(tile)
      residents.push(tile)
    }
  }
  return chosen
}

/** Underlay plus every finer resident that actually raises detail, but only
 *  when the union covers the viewport. Otherwise the caller keeps the previous
 *  image instead of publishing a holed frame. */
export function selectCoverageStack<T extends RasterTile>(candidates: readonly T[], view: CanvasCamera,
  size: { width: number; height: number }, limit = 48, coarseHoles = false): T[] | undefined {
  if (![view.x, view.y, view.zoom, size.width, size.height].every(Number.isFinite) || view.zoom <= 0) return
  const under = selectCoverageUnderlay(candidates, view, size, [], limit, coarseHoles)
  const underSet = new Set(under)
  const rest: T[] = []
  for (let i = 0; i < candidates.length; i++) {
    const tile = candidates[i]
    if (!underSet.has(tile) && tileIntersectsView(tile, view, size)) rest.push(tile)
  }
  rest.sort(byCoverageDetail)
  // `stack` grows as the detail set does; it is the resident list every
  // acceptance test reads and the exact array the caller receives.
  const stack = under.slice()
  for (const tile of rest) {
    if (stack.length >= limit) break
    if (!bringsSamplingDetail(tile, view, size, stack)) continue
    stack.push(tile)
  }
  const world = { x: -view.x / view.zoom, y: -view.y / view.zoom, width: size.width / view.zoom, height: size.height / view.zoom }
  return tilesCoverBounds(stack, world) ? stack : undefined
}

/** World rectangle of a viewport bitmap. Pan and zoom-out expose area outside it. */
export function backingWorld(view: CanvasCamera, size: { width: number; height: number }) {
  return { x: -view.x / view.zoom, y: -view.y / view.zoom, width: size.width / view.zoom, height: size.height / view.zoom }
}

/** Stack for a camera that has moved outside the displayed bitmap. It must
 *  cover the new viewport and paint world the previous bitmap does not contain.
 *  A zoom-in that stays inside the old bitmap returns undefined: CSS already
 *  shows those pixels, and publishing again would only resample them. */
export function coverageBeyondBacking<T extends RasterTile>(candidates: readonly T[], view: CanvasCamera,
  size: { width: number; height: number }, previous: { view: CanvasCamera; width: number; height: number }, limit = 48,
  coarseHoles = false): T[] | undefined {
  if (!(previous.view.zoom > 0) || !(previous.width > 0) || !(previous.height > 0)) return
  const stack = selectCoverageStack(candidates, view, size, limit, coarseHoles)
  if (!stack) return
  const old = backingWorld(previous.view, previous)
  const tol = 1 / Math.max(view.zoom, 1e-6)
  const spills = stack.some(tile => {
    const rect = tileVisibleWorld(tile, view, size)
    if (!rect) return false
    return rect.x < old.x - tol || rect.y < old.y - tol ||
      rect.x + rect.width > old.x + old.width + tol || rect.y + rect.height > old.y + old.height + tol
  })
  return spills ? stack : undefined
}

/** A current or nearly current sample can replace a stretched region while
 * input is moving. For a late tile, require that it cut the missing
 * sampling density in half compared with the pixels already shown. */
export function selectSharperCoverage<T extends RasterTile>(candidates: readonly T[], view: CanvasCamera,
  size: { width: number; height: number; dpr?: number }, shown: readonly RasterTile[], limit = 24): T[] {
  if (!shown.length || !Number.isSafeInteger(limit) || limit < 1) return []
  if (![view.x, view.y, view.zoom, size.width, size.height].every(Number.isFinite) || view.zoom <= 0) return []
  const dpr = size.dpr ?? 0
  const screenDensity = Number.isFinite(dpr) && dpr > 0 ? view.zoom * dpr : Infinity
  const shownSet = new Set(shown)
  const pool: T[] = []
  for (let i = 0; i < candidates.length; i++) {
    const tile = candidates[i]
    if (!shownSet.has(tile) && tile.zoom > 0 && tileIntersectsView(tile, view, size)) pool.push(tile)
  }
  pool.sort(byCoverageDetail)
  const chosen: T[] = []
  // The shown set plus the accepted tiles is rebuilt for every candidate
  // otherwise; keep one list and let it grow with the selection.
  const residents = shown.slice()
  for (const tile of pool) {
    if (chosen.length >= limit) break
    const rect = tileVisibleWorld(tile, view, size)
    if (!rect) continue
    const requiredDensity = tile.zoom >= screenDensity ? tile.zoom : tile.zoom / MAX_PREVIEW_SCALE_RATIO * (1 + 1e-9)
    if (tilesCoverBounds(residents, rect, requiredDensity)) {
      // A tile may finish one wheel step late. A backing already at least
      // halfway to native density does not need a marginal update.
      const halfwayToNative = 2 * tile.zoom - screenDensity
      const acceptableBacking = Math.min(halfwayToNative,
        screenDensity * (1 - 1 / (2 * MAX_PREVIEW_SCALE_RATIO)))
      if (acceptableBacking <= requiredDensity || tilesCoverBounds(residents, rect, acceptableBacking)) continue
    }
    chosen.push(tile)
    residents.push(tile)
  }
  return chosen
}

/** A finished motion lattice is still the stretched picture when a finer
 * resident is already cached. The union has to cover: a partial sharper
 * region stays with the backing, and a covering finer set can stand alone
 * after that backing texture has been released. Undefined keeps the lattice. */
export function zoomInFramePastPlan<T extends RasterTile>(cached: Iterable<T>, backing: readonly RasterTile[],
  view: CanvasCamera, size: { width: number; height: number }, planScale: number): T[] | undefined {
  if (!(planScale > 0) || !Number.isFinite(planScale)) return
  const available = [...cached]
  const finerThanPlan = (tile: T) => tile.zoom > planScale * (1 + 1e-9)
  const frame = sharperCoverageFrame(available, backing, view, size)
  if (frame?.some(finerThanPlan)) return frame
  return selectCoverageStack(available.filter(finerThanPlan), view, size)
}

/** Backing residents plus every ready tile that replaces a stretched region,
 * when that union still covers the viewport. Undefined leaves the previous
 * image up; a partial set is not published as a hole. */
export function sharperCoverageFrame<T extends RasterTile>(cached: Iterable<T>, backing: readonly RasterTile[],
  view: CanvasCamera, size: { width: number; height: number }): T[] | undefined {
  if (![view.x, view.y, view.zoom, size.width, size.height].every(Number.isFinite) || view.zoom <= 0) return
  const byKey = new Map<string, T>()
  for (const tile of cached) byKey.set(tile.key, tile)
  const base: T[] = []
  for (let i = 0; i < backing.length; i++) {
    const live = byKey.get(backing[i].key)
    if (live && tileIntersectsView(live, view, size)) base.push(live)
  }
  const extra = selectSharperCoverage(Array.from(byKey.values()), view, size, base)
  if (!extra.length) return
  const seen = new Set<string>()
  for (let i = 0; i < base.length; i++) seen.add(base[i].key)
  const stack = base.slice()
  for (let i = 0; i < extra.length; i++) {
    if (!seen.has(extra[i].key)) stack.push(extra[i])
  }
  return tilesCoverBounds(stack, backingWorld(view, size)) ? stack : undefined
}

/** Five interior probes as flat [x, y] pairs; a probe with no tile is a hole. */
const DOMINANT_UPSCALE_PROBES = [.5, .5, .2, .2, .8, .2, .2, .8, .8, .8]
const dominantUpscaleBest = new Float64Array(DOMINANT_UPSCALE_PROBES.length / 2)
const dominantUpscaleRect = { x: 0, y: 0, width: 0, height: 0 }

/** Largest view/sample ratio among five interior probes. A probe with no tile
 * does not count: missing coverage is a hole, not an upscale. */
export function dominantUpscale(tiles: readonly RasterTile[], view: CanvasCamera, size: { width: number; height: number }) {
  if (!(view.zoom > 0)) return Number.POSITIVE_INFINITY
  const probes = DOMINANT_UPSCALE_PROBES.length / 2
  dominantUpscaleBest.fill(0)
  // Each tile's visible core is probed against all five samples, so it is
  // measured once per tile instead of once per probe.
  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i]
    if (!tileVisibleWorldInto(tile, view, size, dominantUpscaleRect)) continue
    const rect = dominantUpscaleRect
    for (let probe = 0; probe < probes; probe++) {
      const x = -view.x / view.zoom + size.width / view.zoom * DOMINANT_UPSCALE_PROBES[probe * 2]
      const y = -view.y / view.zoom + size.height / view.zoom * DOMINANT_UPSCALE_PROBES[probe * 2 + 1]
      if (x < rect.x || y < rect.y || x >= rect.x + rect.width || y >= rect.y + rect.height) continue
      if (tile.zoom > dominantUpscaleBest[probe]) dominantUpscaleBest[probe] = tile.zoom
    }
  }
  let worst = 0
  let seen = 0
  for (let probe = 0; probe < probes; probe++) {
    const best = dominantUpscaleBest[probe]
    if (!(best > 0)) continue
    seen++
    worst = Math.max(worst, view.zoom / best)
  }
  return seen ? worst : Number.POSITIVE_INFINITY
}

/** A coverage frame may arrive after the pointer has already panned. Accept it
 *  when it is the frame we submitted, at the live zoom and pixel size, even
 *  if x/y have since moved. A zoom change is a different frame. */
export function acceptTranslatedCoverage(input: {
  outward: boolean; preview: boolean; idsMatch: boolean; tileCount: number; shownCount: number
  sentZoom: number; liveZoom: number; samePixels: boolean; matchesSubmission: boolean
}) {
  // idsMatch is this submission's own tiles, not whichever frame is newest.
  // A later pan must not drop the bitmap that already paints the previous strip.
  return input.outward && !input.preview && input.idsMatch && input.tileCount > 0 &&
    input.tileCount === input.shownCount && input.sentZoom === input.liveZoom &&
    input.samePixels && input.matchesSubmission
}

/** The current exact lattice owns the raster slot. A wider same-density
 * capture, or one more than 8× finer than a demand that is still missing
 * tiles, is not that lattice. An in-plan key stays. Exactly 8× stays too:
 * a fast zoom-out still keeps the hole filler at that bound. */
export function releaseInFlightForDemand(tile: Pick<RasterTile, 'key' | 'width' | 'height' | 'zoom'>, demand: {
  scale: number
  keys: ReadonlySet<string>
  tiles: readonly Pick<RasterTile, 'width' | 'height'>[]
  missing: boolean
}) {
  if (demand.keys.has(tile.key)) return false
  const ordinary = demand.tiles.length > 0 && demand.tiles.every(item => item.width <= ORDINARY_SOURCE_TILE && item.height <= ORDINARY_SOURCE_TILE)
  if (ordinary && (tile.width > ORDINARY_SOURCE_TILE || tile.height > ORDINARY_SOURCE_TILE)) return true
  return demand.missing && demand.scale > 0 && tile.zoom > demand.scale * 8
}

/** Whether an in-flight tile still belongs to the current camera.
 *  A scale change is not staleness. The tile is stale once resident pixels
 *  already paint its viewport rect and it is neither the requested key nor a
 *  nearby density the exact phase may still need. Zoom-out holes stay in
 *  flight even when the new lattice is many times coarser. */
export function retainInFlightTile(tile: RasterTile, view: CanvasCamera, size: { width: number; height: number },
  resident: Iterable<RasterTile>, wanted: ReadonlySet<string>, prefetch: ReadonlySet<string>,
  continuousZoomIn: boolean, targetScale: number, settling = false) {
  if (tile.prefetch) return wanted.has(tile.key) || prefetch.has(tile.key)
  if (!tileIntersectsView(tile, view, size) || !(targetScale > 0) || !(tile.zoom > 0)) return false
  if (wanted.has(tile.key)) return true
  const painted = [...resident]
  const hole = coversUnpaintedViewport(tile, view, size, painted)
  // A speculative full-viewport capture that does not fill a hole only delays
  // the tile that would. Coverage tiles are kept at any size.
  if ((tile.width > 514 || tile.height > 514) && continuousZoomIn && !hole) return false
  if (hole) return true
  // The gesture can keep a nearby density. Once it stops, a covered viewport
  // must release the single raster owner for the exact phase.
  if (settling) return false
  const relative = targetScale / tile.zoom
  if (relative <= 2 && relative >= 0.5) return true
  return continuousZoomIn && relative > 2 && relative <= 8 && bringsSamplingDetail(tile, view, size, painted)
}
