import type { Bounds } from '../model'
import type { RasterTile, TileFillPriority } from './tile-cache'
import { PreparedCoverage } from './coverage-stack'

/** Resident boxes and candidate bounds for one repair pass are reused across
 *  every candidate instead of being rebuilt per tile. */
const residentCoverage = new PreparedCoverage()
const candidateBounds = { x: 0, y: 0, width: 0, height: 0 }
const localIndices: number[] = []

// Per-plan 2D broad phase. Each axis has eight buckets of resident
// ordinals. Intersecting the column/row masks preserves the original order
// and includes boundary neighbours; the exact test below owns all decisions.
let masks = new Uint32Array(0)
function residentGrid(view: Bounds, coverage: PreparedCoverage, candidates: number) {
  const count = coverage.size
  if (count < 64 || candidates < 8 || count > 32768 ||
      ![view.x, view.y, view.width, view.height].every(Number.isFinite) ||
      !(view.width > 0 && view.height > 0)) return
  const words = Math.ceil(count / 32)
  if (masks.length < words * 16) masks = new Uint32Array(words * 16)
  else masks.fill(0, 0, words * 16)
  const bucket = (value: number) => Math.min(7, Math.max(0, Math.floor(value * 8)))
  const column = (x: number) => bucket((x - view.x) / view.width)
  const row = (y: number) => 8 + bucket((y - view.y) / view.height)
  const xs = coverage.xs, ys = coverage.ys, rights = coverage.rights, bottoms = coverage.bottoms
  for (let i = 0; i < count; i++) {
    const left = column(xs[i]), right = column(rights[i])
    const top = row(ys[i]), bottom = row(bottoms[i])
    if (!(left <= right && top <= bottom)) return
    const word = i >>> 5, bit = 1 << (i & 31)
    for (let j = left; j <= right; j++) masks[j * words + word] |= bit
    for (let j = top; j <= bottom; j++) masks[j * words + word] |= bit
  }
  return {words, column, row}
}

function outsideViewport(tile: RasterTile, viewport: Bounds) {
  const g = tile.gutter ?? 1, x = tile.x - (tile.phaseX || 0), y = tile.y - (tile.phaseY || 0)
  return (x + tile.width - g) / tile.zoom <= viewport.x || (y + tile.height - g) / tile.zoom <= viewport.y ||
    (x + g) / tile.zoom >= viewport.x + viewport.width || (y + g) / tile.zoom >= viewport.y + viewport.height
}

/** Repair holes first, then visibly undersampled regions, then already-sharp
 * regions needing a new exact key. A whole-page overview supplies continuity,
 * not sharpness. Preserve distance order within each tier and retain every
 * original tile, density, and preparation/filter guard. */
export function prioritizeUncoveredTiles(tiles: RasterTile[], residents: RasterTile[], viewport: Bounds,
  priorities?: Map<RasterTile, TileFillPriority>) {
  if (!residents.length && !tiles.some(tile => outsideViewport(tile, viewport))) {
    if (priorities) for (const tile of tiles) priorities.set(tile, 0)
    return tiles
  }
  const coverage = residentCoverage.reset(residents)
  const residentCount = coverage.size
  const xs = coverage.xs, ys = coverage.ys, rights = coverage.rights, bottoms = coverage.bottoms
  const uncovered: RasterTile[] = [], coarse: RasterTile[] = [], sharp: RasterTile[] = []
  const outside: RasterTile[] = []
  const grid = residentGrid(viewport, coverage, tiles.length)
  for (let index = 0; index < tiles.length; index++) {
    const tile = tiles[index]
    const gutter = tile.gutter ?? 1
    const x = Math.max(viewport.x, (tile.x + gutter - (tile.phaseX || 0)) / tile.zoom)
    const y = Math.max(viewport.y, (tile.y + gutter - (tile.phaseY || 0)) / tile.zoom)
    const right = Math.min(viewport.x + viewport.width, (tile.x + tile.width - gutter - (tile.phaseX || 0)) / tile.zoom)
    const bottom = Math.min(viewport.y + viewport.height, (tile.y + tile.height - gutter - (tile.phaseY || 0)) / tile.zoom)
    candidateBounds.x = x
    candidateBounds.y = y
    candidateBounds.width = right - x
    candidateBounds.height = bottom - y
    if (right <= x || bottom <= y) { outside.push(tile); priorities?.set(tile, 2); continue }
    // Reject off-region residents before the union walk. The bounded history
    // can contain many tiles elsewhere on a large page; they cannot help this
    // candidate and must not multiply its coverage-sweep cost.
    localIndices.length = 0
    let sameDensity = tile.zoom >= 0
    const collect = (i: number) => {
      if (xs[i] < right && rights[i] > x && ys[i] < bottom && bottoms[i] > y) {
        localIndices.push(i)
        sameDensity &&= residents[i].zoom >= tile.zoom
      }
    }
    if (grid) {
      const x0 = grid.column(x), x1 = grid.column(right), y0 = grid.row(y), y1 = grid.row(bottom)
      for (let w = 0; w < grid.words; w++) {
        let cols = 0, rows = 0
        for (let j = x0; j <= x1; j++) cols |= masks[j * grid.words + w]
        if (!cols) continue
        for (let j = y0; j <= y1; j++) rows |= masks[j * grid.words + w]
        for (let bits = cols & rows; bits; bits &= bits - 1) collect(w * 32 + 31 - Math.clz32(bits & -bits))
      }
    } else {
      for (let i = 0; i < residentCount; i++) collect(i)
    }
    // For normal-sized visible bounds an empty resident set cannot cover any
    // slab; tiny degenerate bounds retain the exact sweep semantics.
    if (!localIndices.length && right - x > 1e-9 && bottom - y > 1e-7) {
      uncovered.push(tile); priorities?.set(tile, 0); continue
    }
    if (!coverage.coversIndices(localIndices, candidateBounds)) {
      uncovered.push(tile); priorities?.set(tile, 0)
    } else if (!sameDensity && !coverage.coversIndices(localIndices, candidateBounds, tile.zoom)) {
      coarse.push(tile); priorities?.set(tile, 1)
    } else {
      sharp.push(tile); priorities?.set(tile, 2)
    }
  }
  // Keep the allocation-free, original-order path when all work has one tier.
  if (uncovered.length === tiles.length || coarse.length === tiles.length || sharp.length === tiles.length) return tiles
  return [...uncovered, ...coarse, ...sharp, ...outside]
}
