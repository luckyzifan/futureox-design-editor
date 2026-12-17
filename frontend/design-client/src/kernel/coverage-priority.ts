import type { Bounds } from '../model'
import { tilesCoverBounds, type RasterTile, type TileFillPriority } from './tile-cache'

/** Resident world boxes for one repair pass. Every candidate tile walks the
 * whole resident history, so the boxes live in reusable numeric buffers rather
 * than one wrapper object per resident per pass. */
let residentCapacity = 0
let residentX = new Float64Array(0)
let residentY = new Float64Array(0)
let residentRight = new Float64Array(0)
let residentBottom = new Float64Array(0)

function reserveResidentBounds(required: number) {
  const capacity = Math.max(required, residentCapacity * 2, 64)
  residentX = new Float64Array(capacity)
  residentY = new Float64Array(capacity)
  residentRight = new Float64Array(capacity)
  residentBottom = new Float64Array(capacity)
  residentCapacity = capacity
}

/** Repair holes first, then visibly undersampled regions, then already-sharp
 * regions needing a new exact key. A whole-page overview supplies continuity,
 * not sharpness. Preserve distance order within each tier and retain every
 * original tile, density, and preparation/filter guard. */
export function prioritizeUncoveredTiles(tiles: RasterTile[], residents: RasterTile[], viewport: Bounds,
  priorities?: Map<RasterTile, TileFillPriority>) {
  if (!residents.length) {
    if (priorities) for (const tile of tiles) priorities.set(tile, 0)
    return tiles
  }
  const residentCount = residents.length
  if (residentCount > residentCapacity) reserveResidentBounds(residentCount)
  for (let i = 0; i < residentCount; i++) {
    const tile = residents[i]
    const g = tile.gutter ?? 1, phaseX = tile.phaseX || 0, phaseY = tile.phaseY || 0
    residentX[i] = (tile.x + g - phaseX) / tile.zoom
    residentY[i] = (tile.y + g - phaseY) / tile.zoom
    residentRight[i] = (tile.x + tile.width - g - phaseX) / tile.zoom
    residentBottom[i] = (tile.y + tile.height - g - phaseY) / tile.zoom
  }
  const uncovered: RasterTile[] = [], coarse: RasterTile[] = [], sharp: RasterTile[] = []
  const local: RasterTile[] = []
  for (let index = 0; index < tiles.length; index++) {
    const tile = tiles[index]
    const gutter = tile.gutter ?? 1
    const x = Math.max(viewport.x, (tile.x + gutter - (tile.phaseX || 0)) / tile.zoom)
    const y = Math.max(viewport.y, (tile.y + gutter - (tile.phaseY || 0)) / tile.zoom)
    const right = Math.min(viewport.x + viewport.width, (tile.x + tile.width - gutter - (tile.phaseX || 0)) / tile.zoom)
    const bottom = Math.min(viewport.y + viewport.height, (tile.y + tile.height - gutter - (tile.phaseY || 0)) / tile.zoom)
    const bounds = { x, y, width: right - x, height: bottom - y }
    if (right <= x || bottom <= y) { sharp.push(tile); priorities?.set(tile, 2); continue }
    // Reject off-region residents before the union walk. The bounded history
    // can contain many tiles elsewhere on a large page; they cannot help this
    // candidate and must not multiply its coverage-sweep cost.
    local.length = 0
    for (let i = 0; i < residentCount; i++) {
      if (residentX[i] < right && residentRight[i] > x && residentY[i] < bottom && residentBottom[i] > y) {
        local.push(residents[i])
      }
    }
    // For normal-sized visible bounds an empty resident set cannot cover any
    // slab; tiny degenerate bounds retain the exact sweep semantics.
    if (!local.length && right - x > 1e-9 && bottom - y > 1e-7) {
      uncovered.push(tile); priorities?.set(tile, 0); continue
    }
    if (!tilesCoverBounds(local, bounds)) { uncovered.push(tile); priorities?.set(tile, 0) }
    else if (!tilesCoverBounds(local, bounds, tile.zoom)) { coarse.push(tile); priorities?.set(tile, 1) }
    else { sharp.push(tile); priorities?.set(tile, 2) }
  }
  // Keep the allocation-free, original-order path when all work has one tier.
  if (uncovered.length === tiles.length || coarse.length === tiles.length || sharp.length === tiles.length) return tiles
  return [...uncovered, ...coarse, ...sharp]
}
