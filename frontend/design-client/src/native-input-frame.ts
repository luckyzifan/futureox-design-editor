import type { CanvasCamera } from './canvas-camera'
import { releasedWheelZoom } from './wheel-camera-gesture'

type Pair = { first: CanvasCamera; expires: number; covered: () => boolean }
const offers = new WeakMap<CanvasCamera, Pair>()
const parked = new WeakMap<CanvasCamera, Pair>()

/** Only a currently projected input can take the paint immediately ahead
 * of us. Keep the newest logical view authoritative for wheel integration,
 * release, commands and reads. No interpolation or old camera is replayed. */
export function offerNativeInputFrame(base: CanvasCamera, first: CanvasCamera, latest: CanvasCamera,
  hz: number | undefined, covered: () => boolean) {
  if (!hz || !Number.isFinite(hz) || hz <= 60 || hz > 1000 || first === base || parked.has(first)) return
  const from = first.zoom - base.zoom, to = latest.zoom - first.zoom
  if (from || to) {
    if (!(from * to > 0) || Math.abs(to) > first.zoom / 16) return
  } else {
    const dx = latest.x - first.x, dy = latest.y - first.y
    if (!((first.x - base.x)*dx + (first.y - base.y)*dy > 0) || Math.max(Math.abs(dx),Math.abs(dy)) > 16) return
  }
  if (covered()) offers.set(latest, {first, expires: performance.now() + 1000 / hz, covered})
}

/** Consume a one-use offer only across the editor's exact normalization.
 * New packets replace the parked endpoint. Never form a chain. */
export function parkNativeInputFrame(next: CanvasCamera, previous: CanvasCamera | null, accepted: CanvasCamera) {
  const pair = offers.get(next)
  if (!pair) return false
  offers.delete(next)
  if (pair.first !== previous || next.x !== accepted.x || next.y !== accepted.y || next.zoom !== accepted.zoom ||
      releasedWheelZoom(next)) return false
  parked.set(accepted, pair)
  return true
}

export function paintNativeInputFrame(latest: CanvasCamera) {
  const pair = parked.get(latest)
  if (!pair) return false
  parked.delete(latest)
  return performance.now() <= pair.expires && !releasedWheelZoom(latest) && pair.covered()
}
