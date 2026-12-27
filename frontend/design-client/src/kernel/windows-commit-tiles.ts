import type { RasterTile } from './tile-cache'
import { paintDamageIntersects, type PaintDamage } from './paint-damage'

type View = { x: number; y: number; zoom: number }

export function validRepairPlan(tiles: RasterTile[] | undefined, zoom: number, side: number): tiles is RasterTile[] {
  return Array.isArray(tiles) && tiles.length > 0 && tiles.length <= 64 && tiles.every(t =>
    !!t && [t.x, t.y, t.width, t.height].every(Number.isSafeInteger) &&
    t.width >= 1 && t.height >= 1 && t.width <= side && t.height <= side &&
    Number.isFinite(t.zoom) && t.zoom === zoom &&
    [t.phaseX ?? 0, t.phaseY ?? 0].every(p => Number.isFinite(p) && p >= 0 && p < 1) &&
    typeof t.key === 'string' && t.key.length <= 256)
}

/** Begin a small visible repair on the sync turn. These tiles enter the
 * ordinary renderer, with the same gutters, crop, budget and cancellation
 * checks. Omitted tiles still need the normal resident or raster proof. */
export function visibleCommitTiles(plan: RasterTile[], damage: PaintDamage, view: View, width: number, height: number) {
  if (damage.full || !(view.zoom >= .5 && view.zoom <= 64) ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width <= 0 || height <= 0 || width * height > 4_194_304) return
  const native = damage.nativeDisplay
  if (native && (native.zoom !== view.zoom || native.x !== view.x || native.y !== view.y)) return
  const affected = native ? { full: false, rects: native.rects } : damage
  const dx = Math.floor(view.x), dy = Math.floor(view.y)
  const selected: RasterTile[] = [], keys = new Set<string>()
  for (const tile of plan) {
    if (tile.prefetch || tile.viewportPreview || tile.committedViewport || tile.nativeCapture || tile.viewportBand ||
        tile.viewportReplay || (tile.gutter ?? 1) !== 1 || tile.zoom !== view.zoom ||
        (tile.phaseX ?? 0) !== view.x - dx || (tile.phaseY ?? 0) !== view.y - dy || keys.has(tile.key)) return
    keys.add(tile.key)
    const x = tile.x + dx, y = tile.y + dy
    if (x + tile.width <= 1 || x + 1 >= width || y + tile.height <= 1 || y + 1 >= height) continue
    if (paintDamageIntersects(affected, [(tile.x - (tile.phaseX ?? 0)) / tile.zoom, (tile.y - (tile.phaseY ?? 0)) / tile.zoom,
      tile.width / tile.zoom, tile.height / tile.zoom])) selected.push(tile)
    if (selected.length > 12) return
  }
  return selected.length ? selected : undefined
}
