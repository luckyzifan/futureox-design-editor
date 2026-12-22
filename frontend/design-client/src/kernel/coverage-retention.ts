import type { Bounds } from '../model'
import type { CanvasCamera } from '../canvas-camera'
import type { RasterTile } from './tile-cache'
import { tileHasNativePhase } from './tile-preview'

type Viewport = { view: CanvasCamera; width: number; height: number; dpr: number }
type Frame = { revision: number; bounds: Bounds; keys: ReadonlySet<string>; bytes: number; native?: Viewport }
type ViewportSamples = Pick<Viewport, 'view' | 'dpr'> & {
  rasterScale: number
  samplingMode: 'native' | 'density-cache'
}

/** A completed density-cache plan can already own the exact screen lattice. */
export function hasNativeViewportSamples(plan: ViewportSamples,
  tiles: readonly (RasterTile & { viewportPreview?: boolean })[], allowExactDensityCache: boolean) {
  if (!tiles.length || plan.rasterScale !== plan.view.zoom * plan.dpr || tiles.some(tile => tile.viewportPreview)) return false
  if (plan.samplingMode === 'native') return true
  return allowExactDensityCache && tiles.every(tile => tileHasNativePhase(tile, plan.view, plan.dpr))
}

const sameViewport = (a: Viewport | undefined, view: CanvasCamera, width: number, height: number, dpr: number) =>
  a?.width === width && a.height === height && a.dpr === dpr &&
  a.view.x === view.x && a.view.y === view.y && a.view.zoom === view.zoom

const area = (frame: Frame) => frame.bounds.width * frame.bounds.height
const matches = (frame: Frame, native: Viewport) =>
  sameViewport(frame.native, native.view, native.width, native.height, native.dpr)

/** Keep the widest completed view for cross-density coverage. Use spare
 * space in the same third of the display budget for distinct native levels.
 * Keys are hints only. Presentation checks the live device, phase and owner. */
export class CoverageRetention {
  private widest?: Frame
  private recent: Frame[] = []
  private levels: Frame[] = []

  retain(next: Frame, budget: number) {
    this.trim(next.revision, budget)
    if (!next.keys.size || !Number.isSafeInteger(next.bytes) || next.bytes < 0 ||
        !(next.bytes <= budget / 3) || !Number.isFinite(area(next)) || area(next) <= 0) return
    const wider = !this.widest || area(this.widest) < area(next)
    if (!wider && !next.native) return
    const stored = { ...next, keys: new Set(next.keys) }
    if (wider) this.widest = stored
    const camera = next.native
    if (camera) {
      // Keep the original pinned partition when a repair splits the view.
      const pinned = this.levels.find(old => matches(old, camera))
      this.recent = [pinned ?? stored, ...this.recent.filter(old => !matches(old, camera))].slice(0, 6)
    }
    this.reserve(budget)
  }

  private reserve(budget: number) {
    this.levels = []
    const wide = this.widest
    if (!wide?.native) return
    let remaining = Math.floor(budget / 3) - wide.bytes
    // At most one camera per density. A pan cannot evict every zoom level.
    // Charge the full frame even if some of its textures are shared.
    const densities = new Set([wide.native.view.zoom])
    for (const candidate of [...this.recent].sort((a, b) => area(b) - area(a))) {
      if (!candidate.native || candidate.bytes > remaining || densities.has(candidate.native.view.zoom)) continue
      this.levels.push(candidate)
      remaining -= candidate.bytes
      densities.add(candidate.native.view.zoom)
      if (this.levels.length === 3) break
    }
  }

  trim(revision: number, budget: number, resident?: ReadonlyMap<string, unknown>) {
    const usable = (frame: Frame) => {
      if (frame.revision !== revision || !(frame.bytes <= budget / 3)) return false
      if (resident) for (const key of frame.keys) if (!resident.has(key)) return false
      return true
    }
    if (this.widest && !usable(this.widest)) this.widest = undefined
    this.recent = this.recent.filter(usable)
    if (!this.widest) this.widest = this.recent.reduce<Frame | undefined>(
      (best, frame) => !best || area(frame) > area(best) ? frame : best, undefined)
    this.reserve(budget)
  }

  has(key: string) {
    if (this.widest?.keys.has(key)) return true
    for (const frame of this.levels) if (frame.keys.has(key)) return true
    return false
  }
  nativeKeys(revision: number, view: CanvasCamera, width: number, height: number, dpr: number) {
    if (this.widest?.revision === revision && sameViewport(this.widest.native, view, width, height, dpr))
      return this.widest.keys
    for (const frame of this.recent)
      if (frame.revision === revision && sameViewport(frame.native, view, width, height, dpr)) return frame.keys
  }
  clear() { this.widest = undefined; this.recent = []; this.levels = [] }
}
