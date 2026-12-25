import type { CanvasCamera } from './canvas-camera'
import type { Bounds, Matrix, Point } from './model'

export type LargeCameraRebase = {
  ox: number
  oy: number
  viewX: number
  viewY: number
  zoom: number
}

/** Rebase large world coordinates in JS f64 before entering Skia f32 SVG
 * `<g transform>` matrices so overlays at 500k+ coords @ 25600% stay aligned (#4948, #6749). */
export function largeCameraRebase(view: CanvasCamera): LargeCameraRebase {
  const { x, y, zoom } = view
  if (zoom > 0 && (Math.abs(x) > 1e5 || Math.abs(y) > 1e5)) {
    const ox = Math.floor(-x / zoom)
    const oy = Math.floor(-y / zoom)
    return { ox, oy, viewX: x + ox * zoom, viewY: y + oy * zoom, zoom }
  }
  return { ox: 0, oy: 0, viewX: x, viewY: y, zoom }
}

export function rebaseMatrix(m: Matrix, ox: number, oy: number): Matrix {
  return ox || oy ? [m[0], m[1], m[2], m[3], m[4] - ox, m[5] - oy] : m
}

export function rebasePoint(p: Point, ox: number, oy: number): Point {
  return ox || oy ? { x: p.x - ox, y: p.y - oy } : p
}

export function rebaseBounds(b: Bounds, ox: number, oy: number): Bounds {
  return ox || oy ? { x: b.x - ox, y: b.y - oy, width: b.width, height: b.height } : b
}
