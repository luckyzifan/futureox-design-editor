import { intersect, type Rect } from './gpu/types'
import { TILE_SIDE, type RasterTile } from './tile-cache'

const hasArea = (r: Rect) => r.w > 0 && r.h > 0
const integerRect = ({ x, y, w, h }: Rect) =>
  [x, y, w, h, x + w, y + h].every(Number.isSafeInteger) && w > 0 && h > 0

/** Bounds are on the current integer device-pixel lattice. Ownership and the
 * common phase have already been certified by the surface. Keep the actual
 * texture objects and render the uncovered rectangles with normal gutters. */
export function planAdaptivePanTiles<T extends RasterTile>(
  target: Rect, tiles: Iterable<T>, zoom: number, phase: { x: number; y: number },
  limit: number, budget: number,
): { retained: T[]; exposed: RasterTile[] } | undefined {
  if (!integerRect(target) || !Number.isSafeInteger(limit) || limit < 1) return
  const retained: T[] = []
  const covered: Rect[] = []
  let holes = [target]
  let bytes = 0
  for (const tile of tiles) {
    const gutter = tile.gutter ?? 1
    const interior = {
      x: tile.x + gutter - (tile.phaseX ?? 0) + phase.x,
      y: tile.y + gutter - (tile.phaseY ?? 0) + phase.y,
      w: tile.width - 2 * gutter,
      h: tile.height - 2 * gutter,
    }
    if (tile.zoom !== zoom || !integerRect(interior)) return
    const overlap = intersect(interior, target)
    if (!hasArea(overlap)) continue
    // Compositing the same translucent pixels twice would change the output.
    if (covered.some(rect => hasArea(intersect(rect, overlap)))) return
    retained.push(tile)
    covered.push(overlap)
    bytes += tile.width * tile.height * 4

    holes = holes.flatMap(rect => {
      const used = intersect(rect, overlap)
      if (!hasArea(used)) return [rect]
      const right = used.x + used.w, bottom = used.y + used.h
      return [
        { x: rect.x, y: rect.y, w: rect.w, h: used.y - rect.y },
        { x: rect.x, y: bottom, w: rect.w, h: rect.y + rect.h - bottom },
        { x: rect.x, y: used.y, w: used.x - rect.x, h: used.h },
        { x: right, y: used.y, w: rect.x + rect.w - right, h: used.h },
      ].filter(hasArea)
    })
    if (retained.length + holes.length > limit || bytes > budget) return
    if (!holes.length) break
  }
  // A jump with little reuse belongs on the ordinary exact fill path.
  const missingArea = holes.reduce((area, hole) => area + hole.w * hole.h, 0)
  if (!retained.length || missingArea > target.w * target.h / 2) return
  const exposed: RasterTile[] = []
  for (const { x, y, w, h } of holes) {
    // Pack each exposed rectangle into ordinary bounded textures. Their
    // origins stay on the native lattice, even across a canonical tile edge.
    for (let top = y; top < y + h; top += TILE_SIDE) {
      const bottom = Math.min(y + h, top + TILE_SIDE)
      for (let left = x; left < x + w; left += TILE_SIDE) {
        const right = Math.min(x + w, left + TILE_SIDE)
        const width = right - left + 2, height = bottom - top + 2
        bytes += width * height * 4
        if (retained.length + exposed.length >= limit || bytes > budget) return
        exposed.push({
          key: ['adaptive-pan', zoom, phase.x, phase.y, left, top, width, height].join(':'),
          x: left - 1, y: top - 1, zoom, width, height, gutter: 1, phaseX: phase.x, phaseY: phase.y,
        })
      }
    }
  }
  return { retained, exposed }
}
