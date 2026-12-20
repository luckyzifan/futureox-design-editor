import type { RasterTile } from './tile-cache'
import type { CanvasCamera } from '../canvas-camera'

/** Only a replayable viewport-solid capture retires unrelated navigation
 * preview cache entries. Ordinary whole-viewport fallbacks (for example a
 * multiply-blend scene) still keep those previews for a later return zoom. */
export function retiresNavigationPreview(tiles: Iterable<Pick<RasterTile, 'committedViewport' | 'viewportReplay'>>) {
  if (import.meta.env?.VITE_DESIGN_VIEWPORT_SOLIDS !== '1') return false
  for (const tile of tiles)
    if (tile.committedViewport === true && tile.viewportReplay === true) return true
  return false
}

/** An exact viewport capture can consist of several disjoint horizontal
 * bands. Reuse a complete, contiguous, ready cohort only. The caller fences
 * document revision, client and device exactly as for an unbanded result. */
export function committedViewport<T extends RasterTile>(tiles: Iterable<T>, admitted:(tile:T)=>boolean,
  camera: CanvasCamera, width:number, height:number): T[] | undefined {
  let cohorts: Map<string, T[]> | undefined
  for (const tile of tiles) {
    if (!tile.committedViewport || tile.zoom!==camera.zoom || tile.gutter!==0 ||
        tile.width!==width || tile.x!==-camera.x || !admitted(tile)) continue
    const band=tile.viewportBand
    if (!band) {
      if (tile.y===-camera.y && tile.height===height) return [tile]
      continue
    }
    if (import.meta.env.VITE_DESIGN_VIEWPORT_SOLIDS !== '1' || band.top!==-camera.y ||
        !Number.isSafeInteger(band.offset) || band.offset<0 || !Number.isSafeInteger(tile.height) || tile.height<=0 ||
        !Number.isSafeInteger(band.count) || band.count<2 || band.count>8 ||
        band.offset+tile.height>height || tile.y!==band.top+band.offset) continue
    cohorts ??= new Map()
    const rows=cohorts.get(band.group) ?? []
    if (!rows.length) cohorts.set(band.group,rows)
    if (rows.length<9) rows.push(tile)
  }
  if (!cohorts) return
  for (const rows of cohorts.values()) {
    rows.sort((a,b)=>a.y-b.y)
    let y=0
    if (rows.every(row=>{
      if (row.viewportBand?.offset!==y || row.viewportBand.count!==rows.length) return false
      y+=row.height
      return true
    }) && y===height) return rows
  }
}
