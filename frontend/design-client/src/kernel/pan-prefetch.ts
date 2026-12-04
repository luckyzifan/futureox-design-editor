import type { CanvasCamera } from '../canvas-camera'
import { TILE_SIDE, type RasterTile } from './tile-cache'

/** Warm the edge a pan is approaching while its pixels are still offscreen.
 * Keep a small bounded set; zoom changes and directionless frames do not guess. */
export function panPrefetch(tiles: RasterTile[], previous: CanvasCamera | undefined, view: CanvasCamera,
  viewport: { x: number; y: number; width: number; height: number },
  budget = { tiles: 8, bytes: 8 * 514 * 514 * 4 }) {
  if(!Number.isSafeInteger(budget.tiles)||budget.tiles<0||!Number.isSafeInteger(budget.bytes)||budget.bytes<0)
    throw Error('Invalid pan prefetch budget')
  if (!previous || previous.zoom !== view.zoom) return []
  const dx = view.x - previous.x, dy = view.y - previous.y
  if (!dx && !dy) return []
  const right = viewport.x + viewport.width, bottom = viewport.y + viewport.height
  const candidates = tiles.filter(tile => {
    if(!tile.prefetch)return false
    const g = tile.gutter ?? 1, x = (tile.x + g - (tile.phaseX || 0)) / tile.zoom,
      y = (tile.y + g - (tile.phaseY || 0)) / tile.zoom,
      r = (tile.x + tile.width - g - (tile.phaseX || 0)) / tile.zoom,
      b = (tile.y + tile.height - g - (tile.phaseY || 0)) / tile.zoom
    const leadingX = dx > 0 ? r <= viewport.x + 1e-7 : dx < 0 && x >= right - 1e-7
    const leadingY = dy > 0 ? b <= viewport.y + 1e-7 : dy < 0 && y >= bottom - 1e-7
    return leadingX && b > viewport.y && y < bottom || leadingY && r > viewport.x && x < right || leadingX && leadingY
  })
  // One more world tile past the rim, on the same lattice. The key has to be
  // the address the viewport planner will request, or the warm pixels never hit.
  const addressStepX = dx > 0 ? -1 : dx < 0 ? 1 : 0
  const addressStepY = dy > 0 ? -1 : dy < 0 ? 1 : 0
  const seen = new Set(candidates.map(tile => `${tile.zoom}:${tile.x}:${tile.y}`))
  const stepped: RasterTile[] = []
  const step = (tile: RasterTile, stepX: number, stepY: number) => {
    if (!stepX && !stepY) return
    const ax = (tile.x + 1) / TILE_SIDE, ay = (tile.y + 1) / TILE_SIDE
    if (!Number.isInteger(ax) || !Number.isInteger(ay)) return
    const nx = ax + stepX, ny = ay + stepY
    const marker = `${tile.zoom}:${tile.phaseX ?? 0}:${tile.phaseY ?? 0}:${ax}:${ay}`
    if (tile.key !== marker && !tile.key.endsWith('/' + marker) && !tile.key.endsWith(marker)) return
    const suffix = `${tile.zoom}:${tile.phaseX ?? 0}:${tile.phaseY ?? 0}:${nx}:${ny}`
    const key = tile.key.slice(0, tile.key.length - marker.length) + suffix
    const x = nx * TILE_SIDE - 1, y = ny * TILE_SIDE - 1
    const id = `${tile.zoom}:${x}:${y}`
    if (seen.has(id)) return
    seen.add(id)
    stepped.push({ ...tile, key, x, y, prefetch: true })
  }
  for (const tile of candidates) {
    if (addressStepX) step(tile, addressStepX, 0)
    if (addressStepY) step(tile, 0, addressStepY)
    if (addressStepX && addressStepY) step(tile, addressStepX, addressStepY)
  }
  candidates.push(...stepped)
  // Predict priority inside the existing rim, never a display pose. Clamp the
  // two-sample lookahead to half a viewport and retain both count/byte budgets.
  const x=viewport.x+viewport.width/2-Math.max(-viewport.width/2,Math.min(viewport.width/2,dx*2/view.zoom))
  const y=viewport.y+viewport.height/2-Math.max(-viewport.height/2,Math.min(viewport.height/2,dy*2/view.zoom))
  const distance=(tile:RasterTile)=>Math.hypot((tile.x+tile.width/2-(tile.phaseX||0))/tile.zoom-x,
    (tile.y+tile.height/2-(tile.phaseY||0))/tile.zoom-y)
  candidates.sort((a,b)=>distance(a)-distance(b))
  const selected:RasterTile[]=[]
  let bytes=0
  for(const tile of candidates){
    const cost=tile.width*tile.height*4
    if(selected.length>=Math.min(8,budget.tiles))break
    if(bytes+cost>budget.bytes)continue
    selected.push(tile);bytes+=cost
  }
  return selected
}
