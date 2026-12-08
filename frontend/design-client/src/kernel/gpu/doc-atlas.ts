/** Persistent 1:1 document-space overview atlas (`DocAtlas`, Penpot pattern).
 *
 * Incrementally accumulates rendered tiles into a host-bounded overview texture
 * (`<= 2048x2048` by default) mapped over the observed document world rectangle.
 * During rapid pan or zoom-out camera previews where sharp tiles have not yet
 * landed, `TileCompositor` paints this overview underneath available sharp tiles
 * so uncovered strips show real document context instead of flashing blank white.
 *
 * Strictly a transient preview fallback: exact full-coverage frames and exports
 * never substitute overview pixels for sharp tiles. */

import type { CanvasCamera } from '../../canvas-camera'

export const DEFAULT_DOC_ATLAS_MAX_SIDE = 2048

export interface WorldRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface OverviewDrawRect {
  /** Destination CSS-space box `[left, top, width, height]` on screen. */
  readonly box: readonly [number, number, number, number]
  /** Source UV box `[u0, v0, uSpan, vSpan]` inside the DocAtlas texture. */
  readonly uv: readonly [number, number, number, number]
}

/** Pure geometry & coordinate mapper for a persistent world-space DocAtlas. */
export class DocAtlasLayout {
  private bounds: WorldRect | null = null
  private dirtyTiles = 0

  constructor(readonly maxSide = DEFAULT_DOC_ATLAS_MAX_SIDE) {}

  get worldBounds(): WorldRect | null {
    return this.bounds
  }

  get tileCount(): number {
    return this.dirtyTiles
  }

  /** Ensure `tileWorld` fits inside the overview world rectangle.
   * Returns `{ resized, bounds }` — when the atlas first initializes or grows
   * to accommodate a newly visited region, `resized` is true. */
  ensureCovers(tileWorld: WorldRect): { resized: boolean; bounds: WorldRect } {
    if (!this.bounds) {
      // Seed with 2x padded envelope around the first tile so short pans avoid resizing.
      const padX = Math.max(tileWorld.width, 512)
      const padY = Math.max(tileWorld.height, 512)
      this.bounds = {
        x: tileWorld.x - padX,
        y: tileWorld.y - padY,
        width: tileWorld.width + padX * 2,
        height: tileWorld.height + padY * 2,
      }
      this.dirtyTiles = 0
      return { resized: true, bounds: this.bounds }
    }
    const b = this.bounds
    const inside =
      tileWorld.x >= b.x &&
      tileWorld.y >= b.y &&
      tileWorld.x + tileWorld.width <= b.x + b.width &&
      tileWorld.y + tileWorld.height <= b.y + b.height
    if (inside) return { resized: false, bounds: b }

    const minX = Math.min(b.x, tileWorld.x)
    const minY = Math.min(b.y, tileWorld.y)
    const maxX = Math.max(b.x + b.width, tileWorld.x + tileWorld.width)
    const maxY = Math.max(b.y + b.height, tileWorld.y + tileWorld.height)
    const spanW = maxX - minX
    const spanH = maxY - minY
    this.bounds = {
      x: minX - spanW * 0.25,
      y: minY - spanH * 0.25,
      width: spanW * 1.5,
      height: spanH * 1.5,
    }
    return { resized: true, bounds: this.bounds }
  }

  /** Compute destination pixel rect inside the `maxSide x maxSide` atlas for a tile. */
  tileAtlasBox(tileWorld: WorldRect): readonly [number, number, number, number] | null {
    const b = this.bounds
    if (!b || b.width <= 0 || b.height <= 0) return null
    const scale = this.maxSide / Math.max(b.width, b.height)
    const x = (tileWorld.x - b.x) * scale
    const y = (tileWorld.y - b.y) * scale
    const w = tileWorld.width * scale
    const h = tileWorld.height * scale
    if (w <= 0 || h <= 0) return null
    this.dirtyTiles++
    return [x, y, w, h]
  }

  /** Compute screen-space placement & UV box for drawing the overview under
   * the current camera viewport (`screen = world * view.zoom + view.xy`,
   * matching `compositePlacement`). Returns `null` when the atlas has no pixels
   * or does not intersect the current viewport. */
  computeOverviewDraw(view: CanvasCamera, viewportW: number, viewportH: number): OverviewDrawRect | null {
    const b = this.bounds
    if (!b || this.dirtyTiles === 0 || b.width <= 0 || b.height <= 0 || view.zoom <= 0) {
      return null
    }
    const left = b.x * view.zoom + view.x
    const top = b.y * view.zoom + view.y
    const w = b.width * view.zoom
    const h = b.height * view.zoom
    if (left + w <= 0 || top + h <= 0 || left >= viewportW || top >= viewportH) {
      return null
    }
    const maxSpan = Math.max(b.width, b.height)
    const uSpan = b.width / maxSpan
    const vSpan = b.height / maxSpan
    return {
      box: [left, top, w, h],
      uv: [0, 0, uSpan, vSpan],
    }
  }

  clear() {
    this.bounds = null
    this.dirtyTiles = 0
  }
}
