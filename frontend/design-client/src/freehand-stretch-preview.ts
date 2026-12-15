import { edgePoints, strokeWalks, vertexIndex } from './geometry'
import type { DesignNode, Point, WidthPoint } from './model'

/** Interpolate the captured pressure samples in normalized guide distance. */
function halfWidths(profile: WidthPoint[] | undefined, position: number) {
  if (!profile?.length) return { left: 1, right: 1 }
  let lo = 0, hi = profile.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (profile[mid].position < position) lo = mid + 1
    else hi = mid
  }
  const b = profile[lo], a = profile[lo - 1]
  if (!a || position >= b.position || b.position === a.position) return b
  const t = (position - a.position) / (b.position - a.position)
  return { left: a.left + t * (b.left - a.left), right: a.right + t * (b.right - a.right) }
}

/** A moving preset can be sampled in screen space. Its editable network and
 * exact fitted curves still belong to the kernel on release. Only the transient
 * ink overlay calls this function. Never read these points back for document edits. */
export function liveStretchOutline(n: DesignNode, zoom: number) {
  const brush = n.vectorBrush, guide = n.network
  if (!guide || brush?.mode !== 'stretch' || brush.layers?.length || brush.sourceBounds ||
      brush.tiltSamples?.length || !guide.edges.length) return
  const points = vertexIndex(guide)
  const axis: Array<{ a: Point; dx: number; dy: number; start: number; end: number }> = []
  let length = 0
  for (const edge of guide.edges) {
    const samples = edgePoints(guide, edge, false, Math.max(.01, .25 / zoom), points)
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1], b = samples[i]
      const dx = b.x - a.x, dy = b.y - a.y, span = Math.hypot(dx, dy)
      if (!span) continue
      axis.push({ a, dx: dx / span, dy: dy / span, start: length, end: length + span })
      length += span
    }
  }
  if (!length) return

  const source = brush.source, index = vertexIndex(source)
  const contours = strokeWalks(source).map(walk => walk.edges.flatMap(({ edge, reverse }) =>
    edgePoints(source, edge, reverse, .05, index).slice(0, -1)))
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const contour of contours) for (const p of contour) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y)
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y)
  }
  if (!(x1 > x0 && y1 > y0)) return
  const reverse = brush.direction === 'backward'
  const map = (x: number, y: number) => {
    const u = (reverse ? x1 - x : x - x0) / (x1 - x0)
    const distance = u * length
    let lo = 0, hi = axis.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (axis[mid].end < distance) lo = mid + 1
      else hi = mid
    }
    const { a, dx, dy, start } = axis[lo]
    const { left, right } = halfWidths(n.strokes[0]?.widthProfile, u)
    const height = (reverse ? y1 - y : y - y0) / (y1 - y0) - .5
    const offset = brush.width * ((left - right) / 4 + height * (left + right) / 2)
    return `${a.x + dx * (distance - start) - dy * offset},${a.y + dy * (distance - start) + dx * offset}`
  }

  // Long straight edges of the source still bend with the guide.
  const resolution = Math.min(512, Math.ceil(length * zoom / 3))
  const result: string[] = []
  for (const contour of contours) {
    if (!contour.length) continue
    result.push('M')
    for (let i = 0; i < contour.length; i++) {
      const p = contour[i], q = contour[(i + 1) % contour.length]
      const steps = Math.max(1, Math.ceil(Math.abs(q.x - p.x) / (x1 - x0) * resolution))
      for (let j = 0; j < steps; j++) {
        result.push(map(p.x + (q.x - p.x) * j / steps, p.y + (q.y - p.y) * j / steps))
      }
    }
    result.push('Z')
  }
  return result.join(' ')
}
