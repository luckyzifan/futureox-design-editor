import type { Point, SketchFade } from './model'

export type FadeHandle = 'fade-from' | 'fade-to' | 'fade-stop' | 'fade-aspect'
type Size = { width: number; height: number }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export function fadeGeometry(fade: SketchFade, { width, height }: Size) {
  const start = { x: fade.from[0] * width, y: fade.from[1] * height }
  const dx = (fade.to[0] - fade.from[0]) * width
  const dy = (fade.to[1] - fade.from[1]) * height
  const length2 = dx * dx + dy * dy
  const point = (t: number): Point => ({ x: start.x + t * dx, y: start.y + t * dy })
  const normal = (scale: number): Point => ({ x: start.x - dy * scale, y: start.y + dx * scale })
  const project = (x: number, y: number) => !length2 ? 0 : (x * dx + y * dy) / length2
  return { start, point, normal, project }
}

export function insertFadeStop(fade: SketchFade, t: number): number {
  t = clamp(t, 0, 1)
  const { stops } = fade
  const exact = stops.findIndex(s => Math.abs(s.position - t) < 1e-7)
  if (exact >= 0) return exact
  if (stops.length >= 64 || !Number.isFinite(t)) return -1
  const after = stops.findIndex(s => s.position > t)
  const index = after < 0 ? stops.length : after
  const before = stops[index - 1], next = stops[index]
  const alpha = !before ? next.alpha : !next ? before.alpha :
    before.alpha + (next.alpha - before.alpha) * (t - before.position) / (next.position - before.position)
  stops.splice(index, 0, {position:t, alpha})
  return index
}

/** Work in the layer's space. Offsetting the grab point avoids jumps on
 * endpoint stops, whose small knobs sit next to the endpoint handle. */
export function dragFade(original: SketchFade, size: Size, handle: FadeHandle, index: number, delta: Point): SketchFade {
  const fade = structuredClone(original)
  const { width, height } = size
  if (!(width > 0 && height > 0) || !Number.isFinite(delta.x + delta.y)) return original
  const { project } = fadeGeometry(fade, size)
  if (handle === 'fade-stop') {
    const stop = fade.stops[index]
    if (stop) stop.position = clamp(stop.position + project(delta.x, delta.y),
      fade.stops[index - 1]?.position ?? 0, fade.stops[index + 1]?.position ?? 1)
  } else if (handle === 'fade-aspect') {
    fade.ellipse = clamp((fade.ellipse || 1) + project(delta.y, -delta.x), .0001, 10000)
  } else {
    const move = (point: [number,number]) => {
      point[0] += delta.x / width
      point[1] += delta.y / height
    }
    if (handle === 'fade-from') move(fade.from)
    if (handle === 'fade-to' || fade.radial) move(fade.to)
    if ([...fade.from,...fade.to].some(v => Math.abs(v) > 1000) ||
        Math.hypot(fade.to[0]-fade.from[0], fade.to[1]-fade.from[1]) <= 1e-6) return original
  }
  return fade
}
