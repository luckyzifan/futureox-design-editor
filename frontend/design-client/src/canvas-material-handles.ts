import { apply, around, inverse, multiply, rotate } from './commands/affine'
import { MAX_GRADIENT_STOPS, type DesignNode, type Matrix, type Paint, type Point } from './model'

/** Same object-bounding-box line as Renderer.gradientLine and the kernel angle projection. */
function gradientLine(angle: number) {
  const radians = (angle * Math.PI) / 180
  const x = Math.cos(radians)
  const y = Math.sin(radians)
  const half = (Math.abs(x) + Math.abs(y)) / 2
  return { x1: 0.5 - x * half, y1: 0.5 - y * half, x2: 0.5 + x * half, y2: 0.5 + y * half }
}

/** TL, TR, BR, BL. Matches FIG import and the kernel rectangle. */
export type CornerIndex = 0 | 1 | 2 | 3

/** Radius consumed by each corner before smoothing. Same limit as design-kernel `fitted_radii`. */
export function fittedCornerRadii(width: number, height: number, radii: readonly number[]): [number, number, number, number] {
  const source = [0, 1, 2, 3].map((i) => {
    const value = radii[i] ?? 0
    return Number.isFinite(value) ? Math.max(0, value) : 0
  })
  return source.map((radius, index) => {
    if (radius === 0) return 0
    const horizontal = index === 0 ? 1 : index === 1 ? 0 : index === 2 ? 3 : 2
    const vertical = 3 - index
    const limit = Math.min(
      width * radius / (radius + source[horizontal]),
      height * radius / (radius + source[vertical]),
    )
    return Math.min(radius, limit)
  }) as [number, number, number, number]
}

export function rectangleCornerTarget(node: Pick<DesignNode, 'kind' | 'network' | 'vectorGeometry'>): boolean {
  return (node.kind === 'rectangle' || node.kind === 'frame' || node.kind === 'section') && !node.network && !node.vectorGeometry
}

export function cornerHandlePoint(width: number, height: number, radii: readonly number[], index: CornerIndex, minInset: number): Point {
  const fitted = fittedCornerRadii(width, height, radii)[index]
  const corner = [
    { x: 0, y: 0, ix: 1, iy: 1 },
    { x: width, y: 0, ix: -1, iy: 1 },
    { x: width, y: height, ix: -1, iy: -1 },
    { x: 0, y: height, ix: 1, iy: -1 },
  ][index]
  const inset = Math.max(fitted, Math.max(0, minInset) / Math.SQRT2)
  return {
    x: Math.max(0, Math.min(width, corner.x + corner.ix * inset)),
    y: Math.max(0, Math.min(height, corner.y + corner.iy * inset)),
  }
}

/** A corner radius never exceeds half the shorter side, matching Figma and
 * Sketch. The authored maximum is independent of the fitted shared-edge limit. */
export function maxCornerRadius(width: number, height: number): number {
  if (!(width > 0) || !(height > 0)) return 0
  return Math.min(width, height) / 2
}

/** Authored radius from the pointer, before the kernel fits it against the neighbouring corners. */
export function cornerRadiusAtPointer(width: number, height: number, index: CornerIndex, local: Point): number {
  const inset = index === 0 ? Math.min(local.x, local.y)
    : index === 1 ? Math.min(width - local.x, local.y)
      : index === 2 ? Math.min(width - local.x, height - local.y)
        : Math.min(local.x, height - local.y)
  if (!Number.isFinite(inset)) return 0
  return Math.max(0, Math.min(inset, maxCornerRadius(width, height)))
}

export function cornerRadiiAfterDrag(
  width: number, height: number, radii: readonly number[], index: CornerIndex, local: Point, uniform: boolean, start?: Point,
): [number, number, number, number] {
  const limit = maxCornerRadius(width, height)
  let next = cornerRadiusAtPointer(width, height, index, local)
  if (start) {
    const dx = (local.x - start.x) * (index === 0 || index === 3 ? 1 : -1)
    const dy = (local.y - start.y) * (index < 2 ? 1 : -1)
    const change = Math.abs(dx) >= Math.abs(dy) ? dx : dy
    next = Number.isFinite(change) ? Math.max(0, Math.min(limit, radii[index] + change)) : radii[index]
  }
  if (uniform) return [next, next, next, next]
  const copy: [number, number, number, number] = [
    radii[0] ?? 0, radii[1] ?? 0, radii[2] ?? 0, radii[3] ?? 0,
  ]
  copy[index] = next
  return copy
}

/** Keep Max responsive to resizing through the existing fitted-radii rule.
 * This is the largest authored radius supported by the editor. */
export const MAX_SKETCH_RADIUS = 1e7

export function toggleSketchMaxRadius(n: DesignNode, index?: number) {
  delete n.autoCorners
  if (index === undefined) {
    const next = n.radii.every(r => r === MAX_SKETCH_RADIUS) ? 0 : MAX_SKETCH_RADIUS
    n.radii = [next, next, next, next]
  } else {
    n.radii[index] = n.radii[index] === MAX_SKETCH_RADIUS ? 0 : MAX_SKETCH_RADIUS
  }
}

export function sketchRadiiAfterDrag(
  n: DesignNode, index: CornerIndex, local: Point, start: Point, single: boolean, all: boolean,
): DesignNode['radii'] {
  const base = n.radii[index] === MAX_SKETCH_RADIUS ? fittedCornerRadii(n.width, n.height, n.radii) : n.radii
  const next = cornerRadiiAfterDrag(n.width, n.height, base, index, local, false, start)[index]
  return n.radii.map((r, i) =>
    i === index || (!single && (all || r === n.radii[index])) ? next : r) as DesignNode['radii']
}

/** Direction of the analytic glass light for an unrotated node. Angle 0 points down. */
export function glassLightDirection(angleDeg: number): Point {
  const angle = (angleDeg * Math.PI) / 180 + Math.PI / 2
  return { x: Math.cos(angle), y: Math.sin(angle) }
}

export function glassLightAngle(dx: number, dy: number, snap: boolean, fallback: number): number {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return fallback
  let angle = Math.atan2(-dx, dy) * 180 / Math.PI
  if (snap) angle = Math.round(angle / 15) * 15
  angle = ((angle + 180) % 360 + 360) % 360 - 180
  return angle === -180 ? 180 : angle
}

export function glassHandleLocal(width: number, height: number, angleDeg: number, reach: number): Point {
  const direction = glassLightDirection(angleDeg)
  return { x: width / 2 + direction.x * reach, y: height / 2 + direction.y * reach }
}

/** World-space glass light origin and handle, keeping light direction world-consistent
 * across layer rotations to match the Rust kernel (`optics.rs`). */
export function glassHandleWorld(
  matrix: Matrix, width: number, height: number, angleDeg: number, extraReachWorld: number,
): { origin: Point; handle: Point } {
  const origin = apply(matrix, { x: width / 2, y: height / 2 })
  const sx = Math.hypot(matrix[0], matrix[1]) || 1
  const sy = Math.hypot(matrix[2], matrix[3]) || 1
  const reach = Math.hypot(width * sx, height * sy) / 2 + extraReachWorld
  const direction = glassLightDirection(angleDeg)
  return {
    origin,
    handle: { x: origin.x + direction.x * reach, y: origin.y + direction.y * reach },
  }
}

export function firstGlass(node: Pick<DesignNode, 'effects'>): { index: number; angle: number } | null {
  const index = node.effects.findIndex((effect) => effect.visible && effect.kind === 'glass' && effect.glass)
  if (index < 0) return null
  return { index, angle: node.effects[index].glass!.lightAngle }
}

export function gradientEndpoints(width: number, height: number, angle: number): { start: Point; end: Point } {
  const line = gradientLine(angle)
  return {
    start: { x: line.x1 * width, y: line.y1 * height },
    end: { x: line.x2 * width, y: line.y2 * height },
  }
}

export function gradientAngleFromLocal(width: number, height: number, local: Point, snap: boolean, fallback: number): number {
  const dx = local.x - width / 2
  const dy = local.y - height / 2
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return fallback
  let angle = Math.atan2(dy, dx) * 180 / Math.PI
  if (snap) angle = Math.round(angle / 15) * 15
  return angle
}

export function gradientAngleHandle(width: number, height: number, angle: number, extra: number): Point {
  const ends = gradientEndpoints(width, height, angle)
  const dx = ends.end.x - ends.start.x
  const dy = ends.end.y - ends.start.y
  const length = Math.hypot(dx, dy) || 1
  return { x: ends.end.x + (dx / length) * extra, y: ends.end.y + (dy / length) * extra }
}

export function gradientStopPoint(width: number, height: number, angle: number, offset: number): Point {
  const ends = gradientEndpoints(width, height, angle)
  return {
    x: ends.start.x + (ends.end.x - ends.start.x) * offset,
    y: ends.start.y + (ends.end.y - ends.start.y) * offset,
  }
}

export function gradientStopOffset(start: Point, end: Point, local: Point): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const length = dx * dx + dy * dy
  if (length <= 1e-12) return 0
  return Math.max(0, Math.min(1, ((local.x - start.x) * dx + (local.y - start.y) * dy) / length))
}

export function sketchGradientStopOffset(stops: Paint['stops'], index: number, key: string): number | undefined {
  if (!stops[index]) return
  const lower = stops[index - 1]?.offset, upper = stops[index + 1]?.offset
  if (key === '=') return lower !== undefined && upper !== undefined ? (lower + upper) / 2 : undefined
  if (!/^\d$/.test(key)) return
  return Math.max(lower ?? 0, Math.min(upper ?? 1, Number(key) / 10))
}

/** The topmost visible fill, when it is an untransformed gradient the kernel evaluates from `angle`. */
export function editableGradient(node: Pick<DesignNode, 'fills'>): { index: number; paint: Paint } | null {
  for (let index = node.fills.length - 1; index >= 0; index -= 1) {
    const paint = node.fills[index]
    if (!paint.visible) continue
    if (!['linear', 'radial', 'angular', 'diamond'].includes(paint.kind) || paint.transform || paint.stops.length < 2) return null
    return { index, paint }
  }
  return null
}

const lineGradientKinds = new Set(['linear', 'radial', 'angular', 'diamond'])

export function gradientSupportsCrossAxis(kind: string) {
  return kind === 'radial' || kind === 'angular' || kind === 'diamond'
}

/** Unit vectors in normalized object space. The kernel samples gradients there. */
function crossBasis(width: number, height: number, angle: number) {
  const radians = (angle * Math.PI) / 180
  const rawX = Math.cos(radians) / Math.max(width, 1e-6)
  const rawY = Math.sin(radians) / Math.max(height, 1e-6)
  const length = Math.hypot(rawX, rawY) || 1
  const primary = { x: rawX / length, y: rawY / length }
  return { primary, normal: { x: -primary.y, y: primary.x } }
}

/** UV length of the perpendicular radius. 0.5 is the kernel's untransformed circle. */
export function readGradientCrossRadius(width: number, height: number, angle: number, transform?: Matrix): number {
  if (!transform) return 0.5
  const { normal } = crossBasis(width, height, angle)
  let mapped: Point
  try { mapped = apply(inverse(transform), { x: 0.5 + normal.x, y: 0.5 + normal.y }) }
  catch { return 0.5 }
  const length = Math.hypot(mapped.x - 0.5, mapped.y - 0.5)
  if (!Number.isFinite(length) || length < 1e-6) return 0.5
  return Math.max(0.05, Math.min(3, 0.5 / length))
}

/** Paint transform that places t=1 on the cross-axis handle.
 * The default radius writes no transform, so existing pixels stay on the angle path. */
export function gradientEllipseTransform(width: number, height: number, angle: number, uvRadius: number): Matrix | undefined {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined
  if (!Number.isFinite(angle) || !Number.isFinite(uvRadius)) return undefined
  const radius = Math.max(0.05, Math.min(3, uvRadius))
  if (Math.abs(radius - 0.5) <= 1e-4) return undefined
  const { primary, normal } = crossBasis(width, height, angle)
  const basis: Matrix = [primary.x, primary.y, normal.x, normal.y, 0, 0]
  const scale: Matrix = [1, 0, 0, radius / 0.5, 0, 0]
  return around({ x: 0.5, y: 0.5 }, multiply(basis, multiply(scale, inverse(basis))))
}

export function gradientCrossHandle(width: number, height: number, angle: number, uvRadius = 0.5): Point {
  const { normal } = crossBasis(width, height, angle)
  const radius = Number.isFinite(uvRadius) ? uvRadius : 0.5
  return { x: width * (0.5 + normal.x * radius), y: height * (0.5 + normal.y * radius) }
}

export function gradientCrossRadiusFromLocal(width: number, height: number, angle: number, local: Point): number {
  if (!(width > 0) || !(height > 0)) return 0.5
  const { normal } = crossBasis(width, height, angle)
  const along = (local.x / width - 0.5) * normal.x + (local.y / height - 0.5) * normal.y
  return Math.max(0.05, Math.min(3, Math.abs(along)))
}

function nearMatrix(a: Matrix, b: Matrix) {
  return a.length === b.length && a.every((value, index) => Math.abs(value - b[index]) <= 1e-5)
}

export function ellipseTransformMatches(width: number, height: number, paint: Pick<Paint, 'kind' | 'angle' | 'transform'>): boolean {
  if (!paint.transform) return true
  if (!gradientSupportsCrossAxis(paint.kind)) return false
  const radius = readGradientCrossRadius(width, height, paint.angle, paint.transform)
  const rebuilt = gradientEllipseTransform(width, height, paint.angle, radius)
  return rebuilt ? nearMatrix(paint.transform, rebuilt) : nearMatrix(paint.transform, [1, 0, 0, 1, 0, 0])
}

/** Update a gradient paint's angle while keeping any `paint.transform` synchronized
 * so `.fig`/`.sketch` transformed linear/radial gradients rotate accurately and
 * canvas-authored ellipse transforms preserve their cross-axis handles. */
export function setGradientAngle(
  source: Paint, nextAngle: number, size?: { width: number; height: number },
): Paint {
  if (!Number.isFinite(nextAngle)) return source
  const oldAngle = Number.isFinite(source.angle) ? source.angle : 0
  const delta = nextAngle - oldAngle
  if (!source.transform) {
    return nextAngle === source.angle ? source : { ...source, angle: nextAngle }
  }
  if (size && size.width > 0 && size.height > 0 && gradientSupportsCrossAxis(source.kind) &&
      ellipseTransformMatches(size.width, size.height, source)) {
    const radius = readGradientCrossRadius(size.width, size.height, oldAngle, source.transform)
    const transform = gradientEllipseTransform(size.width, size.height, nextAngle, radius)
    const next: Paint = { ...source, angle: nextAngle }
    if (transform) next.transform = transform
    else delete next.transform
    return next
  }
  if (Math.abs(delta) <= 1e-9) return { ...source, angle: nextAngle }
  const rot = around({ x: 0.5, y: 0.5 }, rotate(delta))
  const nextTransform = source.kind === 'angular' || source.kind === 'diamond'
    ? multiply(multiply(rot, source.transform), around({ x: 0.5, y: 0.5 }, rotate(-delta)))
    : multiply(rot, source.transform)
  return { ...source, angle: nextAngle, transform: nextTransform }
}

/** Rotate a gradient paint clockwise by `deltaDeg` (typically 90°), updating both
 * `angle` (normalized to `[0, 360)`) and any `paint.transform`. */
export function rotateGradientPaint(
  source: Paint, deltaDeg: number, size?: { width: number; height: number },
): Paint {
  const base = Number.isFinite(source.angle) ? source.angle : 0
  const nextAngle = ((base + deltaDeg) % 360 + 360) % 360
  if (!source.transform) return { ...source, angle: nextAngle }
  if (size && size.width > 0 && size.height > 0 && gradientSupportsCrossAxis(source.kind) &&
      ellipseTransformMatches(size.width, size.height, source)) {
    const radius = readGradientCrossRadius(size.width, size.height, base, source.transform)
    const transform = gradientEllipseTransform(size.width, size.height, nextAngle, radius)
    const next: Paint = { ...source, angle: nextAngle }
    if (transform) next.transform = transform
    else delete next.transform
    return next
  }
  const rot = around({ x: 0.5, y: 0.5 }, rotate(deltaDeg))
  const nextTransform = source.kind === 'angular' || source.kind === 'diamond'
    ? multiply(multiply(rot, source.transform), around({ x: 0.5, y: 0.5 }, rotate(-deltaDeg)))
    : multiply(rot, source.transform)
  return { ...source, angle: nextAngle, transform: nextTransform }
}

/** The fill or stroke paint currently being edited, including mesh and an ellipse transform this canvas authored. */
export function canvasGradientEdit(
  node: Pick<DesignNode, 'fills' | 'width' | 'height'> & Partial<Pick<DesignNode, 'strokes'>>, paintId: string,
): { index: number; paint: Paint; channel: 'fill' | 'stroke' } | null {
  const admit = (paint: Paint): boolean => {
    if (!paint.visible) return false
    if (paint.kind === 'mesh') return !!paint.mesh
    if (!lineGradientKinds.has(paint.kind) || paint.stops.length < 2) return false
    if (paint.transform && !ellipseTransformMatches(node.width, node.height, paint)) return false
    return true
  }
  const fillIndex = node.fills.findIndex(fill => fill.id === paintId)
  if (fillIndex >= 0) {
    const paint = node.fills[fillIndex]
    return admit(paint) ? { index: fillIndex, paint, channel: 'fill' } : null
  }
  const strokes = node.strokes ?? []
  const strokeIndex = strokes.findIndex(stroke => stroke.visible && stroke.paint.id === paintId)
  if (strokeIndex >= 0) {
    const paint = strokes[strokeIndex].paint
    return admit(paint) ? { index: strokeIndex, paint, channel: 'stroke' } : null
  }
  return null
}

function hexChannels(color: string): [number, number, number] | null {
  const match = /^#([\da-f]{6})$/i.exec(color.trim())
  if (!match) return null
  const value = match[1]
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)]
}

export function gradientStopColor(stops: readonly { offset: number; color: string }[], offset: number): string {
  const ordered = [...stops].sort((a, b) => a.offset - b.offset)
  const next = ordered.findIndex(stop => stop.offset >= offset)
  const right = next < 0 ? ordered[ordered.length - 1] : ordered[next]
  const left = next <= 0 ? ordered[0] : ordered[next - 1]
  if (!left || !right) return '#000000'
  if (left === right || right.offset === left.offset) return left.color
  const t = (offset - left.offset) / (right.offset - left.offset)
  const start = hexChannels(left.color)
  const end = hexChannels(right.color)
  if (!start || !end) return t < 0.5 ? left.color : right.color
  const mixed = start.map((channel, index) => Math.max(0, Math.min(255, Math.round(channel + (end[index] - channel) * t))))
  return '#' + mixed.map(channel => channel.toString(16).padStart(2, '0')).join('')
}

export function insertGradientStop(stops: Paint['stops'], offset: number): Paint['stops'] | null {
  if (!Number.isFinite(offset) || stops.length >= MAX_GRADIENT_STOPS) return null
  const clamped = Math.max(0, Math.min(1, offset))
  if (stops.some(stop => Math.abs(stop.offset - clamped) <= 0.01)) return null
  return [...stops, { offset: clamped, color: gradientStopColor(stops, clamped) }].sort((a, b) => a.offset - b.offset)
}
