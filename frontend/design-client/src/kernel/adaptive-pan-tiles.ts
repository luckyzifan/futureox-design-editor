import type { CanvasCamera } from '../canvas-camera'
import { preservesNativePanPhase } from './canvas-raster-plan'

type Camera = { view: CanvasCamera; dpr: number; width: number; height: number }
type Previous = Camera & { rasterScale: number; samplingMode: string }

/** One successfully published expensive capture can teach this surface to
 * retain world tiles for subsequent same-lattice pans. No doc IDs, cost logs,
 * or changes to memory policy. The caller verifies document and GPU ownership. */
export class AdaptivePanTiles {
  private sample?: Camera & { contract: object }

  committed(contract: object, camera: Camera, milliseconds: number) {
    this.sample = Number.isFinite(milliseconds) && milliseconds >= 150
      ? { contract, view: { ...camera.view }, dpr: camera.dpr, width: camera.width, height: camera.height }
      : undefined
  }

  prefer(contract: object, camera: Camera, previous: Previous | undefined, scale: number) {
    const sample = this.sample
    if (!sample || sample.contract !== contract || !previous || scale > 1 ||
        sample.width !== camera.width || sample.height !== camera.height || sample.dpr !== camera.dpr ||
        sample.view.zoom !== camera.view.zoom || previous.width !== camera.width || previous.height !== camera.height ||
        previous.view.x === camera.view.x && previous.view.y === camera.view.y) return false
    return preservesNativePanPhase(camera.view, camera.dpr, scale, false, previous) &&
      preservesNativePanPhase(camera.view, camera.dpr, scale, false,
        { ...sample, rasterScale: scale, samplingMode: 'native' })
  }
}
