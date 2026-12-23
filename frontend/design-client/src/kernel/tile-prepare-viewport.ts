import type { RasterTile } from './tile-cache'
import type { Rect } from './gpu/types'

/** Scratch union for the batch guard. Bounded batches are submitted every
 * frame, so the visible/rim/batch sets are measured in place instead of being
 * concatenated into one throwaway array first. */
const batchUnion = { x: 0, y: 0, right: 0, bottom: 0 }

function accumulateUnion(tiles: readonly RasterTile[], dx: number, dy: number) {
  for (let i = 0; i < tiles.length; i++) {
    const left = tiles[i].x + dx, top = tiles[i].y + dy
    batchUnion.x = Math.min(batchUnion.x, left)
    batchUnion.y = Math.min(batchUnion.y, top)
    batchUnion.right = Math.max(batchUnion.right, left + tiles[i].width)
    batchUnion.bottom = Math.max(batchUnion.bottom, top + tiles[i].height)
  }
}

/** Visible work must not prepare the offscreen rim before the first pixels.
 * Include the actual batch too: callers may mix visible and prefetch tiles. */
export function tileBatchPrepareViewport(visible: readonly RasterTile[], rim: readonly RasterTile[], batch: readonly RasterTile[], view: { x: number; y: number }) {
  const prefetchOnly = batch.length > 0 && batch.every(tile => tile.prefetch === true)
  if (!visible.length && !batch.length && !(prefetchOnly && rim.length)) return
  const dx = Math.floor(view.x), dy = Math.floor(view.y)
  batchUnion.x = Infinity
  batchUnion.y = Infinity
  batchUnion.right = -Infinity
  batchUnion.bottom = -Infinity
  accumulateUnion(visible, dx, dy)
  if (prefetchOnly) accumulateUnion(rim, dx, dy)
  accumulateUnion(batch, dx, dy)
  return { x: batchUnion.x, y: batchUnion.y, w: batchUnion.right - batchUnion.x, h: batchUnion.bottom - batchUnion.y }
}

/** Validate a caller-supplied crop guard against the requested tile bounds. */
function validatePrepareViewport(requested: Rect, x: number, y: number, right: number, bottom: number) {
  if (!Number.isSafeInteger(requested.x) || !Number.isSafeInteger(requested.y) ||
      !Number.isSafeInteger(requested.w) || !Number.isSafeInteger(requested.h) ||
      requested.w <= 0 || requested.h <= 0 || requested.w > 1e7 || requested.h > 1e7 ||
      Math.abs(requested.x) > 1e8 || Math.abs(requested.y) > 1e8 ||
      requested.x > x || requested.y > y || requested.x + requested.w < right || requested.y + requested.h < bottom)
    throw Error('Invalid tile prepare viewport: it must cover every requested tile')
  return requested
}

/** A camera-wide geometry guard shared by bounded raster batches. Every
 * requested crop must fit; a smaller stale guard would silently omit paths. */
export function tilePrepareViewport(tiles: readonly RasterTile[], view: { x: number; y: number }, requested?: Rect): Rect | undefined {
  if (!tiles.length) return
  const dx = Math.floor(view.x), dy = Math.floor(view.y)
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const tile of tiles) {
    const left = tile.x + dx, top = tile.y + dy
    x = Math.min(x, left)
    y = Math.min(y, top)
    right = Math.max(right, left + tile.width)
    bottom = Math.max(bottom, top + tile.height)
  }
  if (requested) return validatePrepareViewport(requested, x, y, right, bottom)
  return { x, y, w: right - x, h: bottom - y }
}

/** A small density tile can contain thousands of world-space objects. Keep
 * the optional preparation window local for large minified display scenes.
 * A wider retained window must not change the published tile: the kernel
 * emits from this tile's own guard. A single visible tile also has no batch
 * across which to amortize a larger prepare window. This changes no output
 * crop, sample phase, halo or admission limit. */
export function localDisplayPrepareScope(nodes:number,scale:number,display:boolean,singleVisibleTile=false) {
  return import.meta.env.VITE_DESIGN_LOCAL_PREPARE_SCOPE!=='0'&&display&&nodes>=3000&&Number.isFinite(scale)&&scale>0&&
    (scale<=.5||singleVisibleTile||import.meta.env.VITE_DESIGN_LOCAL_PREPARE_SCOPE==='1')
}
export function tileLocalPrepareViewport(tile:RasterTile,view:{x:number;y:number},shared:Rect|undefined,local:boolean) {
  if(!shared||!local)return shared
  // Validate the original request before selecting the current crop. A local
  // optimization must not turn a malformed or incomplete guard into success.
  const dx=Math.floor(view.x),dy=Math.floor(view.y)
  const left=tile.x+dx,top=tile.y+dy,right=left+tile.width,bottom=top+tile.height
  validatePrepareViewport(shared,left,top,right,bottom)
  return {x:left,y:top,w:right-left,h:bottom-top}
}
