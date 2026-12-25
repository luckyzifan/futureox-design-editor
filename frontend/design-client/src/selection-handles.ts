import type { Point, Matrix } from './model'
import { around, rotate, pointInContours } from './geometry'
import { SELECTION_HANDLE_PX, selectionHandleBorder, selectionHandleSize } from './selection-blue'

/** At overview zoom the fixed-size handles can cover the whole object. Keep
 * its interior available for moving; the exterior still resizes/rotates. */
export function smallSelectionInterior(corners: Point[], zoom: number, point: Point) {
  return corners.length === 4 && corners.some((p, i) => {
    const q = corners[(i + 1) % 4]
    return Math.hypot(q.x - p.x, q.y - p.y) * zoom < 16
  }) && pointInContours(point, [corners])
}

/** A line has no quad interior. Its painted body can be grabbed while its
 * endpoints keep the ordinary handle targets. */
export function lineSelectionBody(corners: readonly Point[], zoom: number, point: Point): boolean {
  if (corners.length !== 4 || !Number.isFinite(zoom) || zoom <= 0) return false
  const [origin, right, , bottom] = corners
  const width = Math.hypot(right.x - origin.x, right.y - origin.y)
  const height = Math.hypot(bottom.x - origin.x, bottom.y - origin.y)
  const length = Math.max(width, height)
  if (Math.min(width, height) * zoom > 1e-7 || !(length * zoom > SELECTION_HANDLE_PX)) return false
  const end = width > height ? right : bottom
  const along = ((point.x - origin.x) * (end.x - origin.x) + (point.y - origin.y) * (end.y - origin.y)) / length * zoom
  const inset = SELECTION_HANDLE_PX / 2
  return along > inset && along < length * zoom - inset
}

const unit = (p: Point, q: Point) => {
  const length = Math.hypot(q.x - p.x, q.y - p.y)
  return length > 1e-10 ? { x: (q.x - p.x) / length, y: (q.y - p.y) / length } : null
}
const pointCornerDirections: readonly Point[] = [
  { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 },
]
const cursorCache = new Map<string, string>()
/** CSS cursors use screen-space directions, including reflected/rotated parents. */
export function transformCursor(kind: 'resize' | 'rotate', angle: number) {
  const degrees = ((Math.round(angle / 5) * 5) % 360 + 360) % 360
  const key = `${kind}:${degrees}`
  if (cursorCache.has(key)) return cursorCache.get(key)!
  const d = kind === 'resize'
    ? 'M5 12H19 M9 8L5 12L9 16 M15 8L19 12L15 16'
    : 'M5 16A8 8 0 0 1 19 16 M5 16L4 10 M5 16L11 14 M19 16L20 10 M19 16L13 14'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><g transform="rotate(${degrees} 12 12)" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${d}" stroke="white" stroke-width="3.5"/><path d="${d}" stroke="#181818" stroke-width="1.5"/></g></svg>`
  const result = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, crosshair`
  cursorCache.set(key, result)
  return result
}

/** Resolve the exterior rotation hotspot from pointer geometry when the canvas
 * surface (not the SVG hotspot) receives the press. */
export function selectionRotateHandleAtPoint(
  handles: ReturnType<typeof selectionHandles>,
  point: Point,
  canRotate: boolean,
  tool: string,
): number | null {
  if (!canRotate || tool === 'scale') return null
  for (const handle of handles) {
    if (pointInContours(point, [handle.rotatePoints], 'nonzero')) return handle.index
  }
  return null
}

/** Smaller screen-space edge of an oriented selection quad. */
export function smallerSelectionEdge(corners: readonly Point[], zoom: number): number {
  if (corners.length < 2 || !(zoom > 0) || !Number.isFinite(zoom)) return 0
  let smaller = Infinity
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i], b = corners[(i + 1) % corners.length]
    const edge = Math.hypot(b.x - a.x, b.y - a.y) * zoom
    if (Number.isFinite(edge)) smaller = Math.min(smaller, edge)
  }
  return Number.isFinite(smaller) ? smaller : 0
}

/** Exterior L regions leave the object interior and resize handles untouched.
 * Sizes are CSS pixels regardless of zoom or nonuniform parent transforms. */
export function selectionHandles(corners: Point[], zoom: number) {
  const sizePx = selectionHandleSize(smallerSelectionEdge(corners, zoom))
  const halfPx = sizePx / 2
  const borderPx = selectionHandleBorder(halfPx)
  const innerHalfPx = Math.max(0, halfPx - borderPx)
  return corners.map((p, index) => {
    const next = corners[(index + 1) % 4], prev = corners[(index + 3) % 4]
    const nextDir = unit(p, next), prevDir = unit(p, prev)
    // A collapsed edge derives its direction from the surviving edge.
    // For a point, retain four distinct outward quadrants in corner order.
    const fallback = pointCornerDirections[index % 4]
    const u = nextDir ?? (prevDir ? { x: prevDir.y, y: -prevDir.x } : fallback)
    const v = prevDir ?? { x: -u.y, y: u.x }
    const at = (x: number, y: number) => ({ x: p.x + (u.x * x + v.x * y) / zoom, y: p.y + (u.y * x + v.y * y) / zoom })
    const square = (half: number) => [at(-half, -half), at(half, -half), at(half, half), at(-half, half)]
    // Keep a stable exterior rotation target; the inner notch follows the
    // adaptive resize square so there is never a corner dead band.
    const half = Math.max(halfPx, 1)
    const outward = Math.atan2(-u.y - v.y, -u.x - v.x) * 180 / Math.PI
    // Frame, section and component-set titles start at the top-left corner
    // and extend right above the top edge. Keep the two top-corner rotate
    // hotspots from covering that canvas chrome so its hover, drag and
    // double-click rename targets win (#6238).
    const rotateLocal = index === 0
      ? [[-32,-32],[0,-32],[0,-half],[-half,-half],[-half,14],[-32,14]]
      : index === 1
        ? [[-32,-32],[14,-32],[14,-half],[-half,-half],[-half,0],[-32,0]]
        : [[-32,-32],[14,-32],[14,-half],[-half,-half],[-half,14],[-32,14]]
    return {
      index, point: p, next, sizePx, halfPx, innerHalfPx,
      // Outside the corner and clear of the resize square. The grab is about
      // 32 CSS px, so a second drag still hits the handle after the box turns.
      // The inner notch abuts the ±half resize square with no dead band: Figma
      // switches to the rotation cursor as soon as the pointer leaves the
      // corner handle on the outside.
      rotatePoints: rotateLocal.map(([x,y]) => at(x,y)),
      rotateAnchor: at(-20,-20),
      resizePoints: square(halfPx),
      resizeInsetPoints: square(innerHalfPx),
      resizeCursor: transformCursor('resize', outward),
      rotateCursor: transformCursor('rotate', outward + 90),
      edgeCursor: transformCursor('resize', Math.atan2(u.y,u.x) * 180 / Math.PI + 90),
    }
  })
}

/** Wrap into (−180, 180]. Exactly 180° lands on −180°. Same rule as the kernel. */
export function normalizeDegrees(degrees: number): number {
  if (!Number.isFinite(degrees)) return 0
  const wrapped = ((degrees + 180) % 360 + 360) % 360 - 180
  return Object.is(wrapped, -0) ? 0 : wrapped
}

/** Canvas and the right-hand angle field share this text. Two decimals at
 * most, trailing zeros omitted, and a half turn reads as positive 180. */
export function formatAngleDegrees(degrees: number): string {
  if (!Number.isFinite(degrees)) return '0'
  let value = Math.round(normalizeDegrees(degrees) * 100) / 100
  if (value === -180) value = 180
  if (value === 0) return '0'
  return String(value)
}

export function selectionRotation(center: Point, start: Point, end: Point, initialDegrees: number, snap: boolean): { matrix: Matrix; degrees: number } {
  const raw = normalizeDegrees((Math.atan2(end.y - center.y, end.x - center.x) - Math.atan2(start.y - center.y, start.x - center.x)) * 180 / Math.PI)
  const absolute = initialDegrees + raw
  const snapped = snap ? Math.round(absolute / 15) * 15 : absolute
  const delta = snapped - initialDegrees
  return { matrix: around(center, rotate(delta)), degrees: normalizeDegrees(snapped) }
}
