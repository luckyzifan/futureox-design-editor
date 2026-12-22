import type { InterfaceLocale } from './interface-preference'
import { regularShapeCornerRadiusLimit } from './geometry'
import type { EllipseArc, Point } from './model'

/** Full turn. A closed ellipse is this sweep with no inner hole. */
const TAU = Math.PI * 2

/** Figma keeps a closed ellipse's arc point at 75% of the right radius. The
 * old outer-edge point overlapped the `x = width` resize handle and sat on the
 * contour, so entering the handle cleared hover and unmounted it mid-approach. */
const CLOSED_ARC_HANDLE_RADIUS = 0.75

export type EllipseHandleField = 'arcStart' | 'arcSweep' | 'arcInner'

export type EllipseHandle = { field: EllipseHandleField; point: Point }

/** A plain ellipse, not a pie or ring. Missing arc data is a full disk. */
export function ellipseArcClosed(arc?: { sweepAngle?: number; innerRadius?: number } | null): boolean {
  const sweep = arc?.sweepAngle ?? TAU
  const inner = arc?.innerRadius ?? 0
  return Number.isFinite(sweep) && Number.isFinite(inner) &&
    Math.abs(Math.abs(sweep) - TAU) <= 1e-3 && Math.abs(inner) <= 1e-3
}

function onEllipse(width: number, height: number, angle: number, radius: number): Point {
  return {
    x: width / 2 + Math.cos(angle) * (width / 2) * radius,
    y: height / 2 + Math.sin(angle) * (height / 2) * radius,
  }
}

function apart(a: Point, b: Point, gap: number) {
  return Math.hypot(a.x - b.x, a.y - b.y) >= gap
}

/** Closed ellipses expose one sweep point on the arc's end (the right edge
 * when the arc still starts at 0). An open arc or ring keeps start, sweep,
 * and inner points, moved apart when those angles would stack. */
export function ellipseHandlePoints(
  width: number,
  height: number,
  arc: { startAngle: number; sweepAngle: number; innerRadius: number } | undefined,
  closed: boolean,
  minGap = 14,
): EllipseHandle[] {
  const start = arc?.startAngle ?? 0
  const sweep = arc?.sweepAngle ?? TAU
  const inner = arc?.innerRadius ?? 0
  const gap = Number.isFinite(minGap) && minGap > 0 ? minGap : 14
  if (closed) return [{ field: 'arcSweep', point: onEllipse(width, height, start + sweep, CLOSED_ARC_HANDLE_RADIUS) }]
  const sweepPoint = onEllipse(width, height, start + sweep, 1)
  let startPoint = onEllipse(width, height, start, 1)
  for (const radius of [1, 0.72, 0.48]) {
    startPoint = onEllipse(width, height, start, radius)
    if (apart(startPoint, sweepPoint, gap)) break
  }
  const mid = start + sweep / 2
  let innerPoint = onEllipse(width, height, mid, Math.max(0.15, inner))
  for (const radius of [Math.max(0.15, inner), 0.42, 0.68]) {
    innerPoint = onEllipse(width, height, mid, radius)
    if (apart(innerPoint, startPoint, gap) && apart(innerPoint, sweepPoint, gap)) break
  }
  return [
    { field: 'arcStart', point: startPoint },
    { field: 'arcSweep', point: sweepPoint },
    { field: 'arcInner', point: innerPoint },
  ]
}

/** Direct hit test for the visible ellipse controls. Hover routing uses it so
 * the closed sweep point survives the approach even when the ellipse has no
 * fill and the contour hit test would otherwise clear the selected layer. */
export function ellipseHandleHit(
  width: number,
  height: number,
  arc: { startAngle: number; sweepAngle: number; innerRadius: number } | undefined,
  closed: boolean,
  local: Point,
  radius: number,
  minGap = 14,
): boolean {
  if (!Number.isFinite(local.x) || !Number.isFinite(local.y) || !(radius > 0)) return false
  return ellipseHandlePoints(width, height, arc, closed, minGap)
    .some(handle => Math.hypot(local.x - handle.point.x, local.y - handle.point.y) <= radius)
}

/** Polygon/star corner handle: the handle moves along the node's local +Y as
 * the radius grows, so a local downward drag must increase it. The caller
 * converts the pointer delta through the node matrix first, which keeps a
 * rotate or flip from reversing the gesture, and passes the geometric limit
 * so an authored value can never overshoot the drawable range. */
export function cornerRadiusAfterDrag(radius: number, localDeltaY: number, limit: number): number {
  if (!Number.isFinite(radius) || !Number.isFinite(localDeltaY) || !Number.isFinite(limit) || limit < 0) return radius
  return Math.max(0, Math.min(limit, radius + localDeltaY))
}

/** Polygon/star corner-radius handle point. Scales the base inset and travel
 * proportionally on small shapes (<=36px) so the handle moves with
 * `cornerRadius` instead of remaining frozen at `height / 3` (#5024). */
export function polygonCornerRadiusHandlePoint(
  width: number,
  height: number,
  points: number,
  kind: 'polygon' | 'star',
  innerRadius = 0,
  cornerRadius = 0,
  smoothing = 0,
): Point {
  const safeW = Number.isFinite(width) && width > 0 ? width : 0
  const safeH = Number.isFinite(height) && height > 0 ? height : 0
  const r = Number.isFinite(cornerRadius) && cornerRadius > 0 ? cornerRadius : 0
  const base = Math.min(12, safeH * 0.15)
  const maxY = Math.max(base, safeH * 0.45)
  const span = Math.max(0, maxY - base)
  const limit = regularShapeCornerRadiusLimit(safeW, safeH, points, kind, innerRadius, smoothing)
  const clamped = limit > 1e-6 ? Math.min(r, limit) : r
  const offset = limit > 1e-6 && limit > span ? (clamped / limit) * span : Math.min(span, clamped)
  return { x: safeW / 2, y: base + offset }
}

/** Star inner-radius drag: signed projection along the authored inner-vertex
 * radial axis (`Math.PI / points - Math.PI / 2`) in normalized ellipse space,
 * so dragging past the center clamps monotonically at 0 instead of bouncing
 * back upward (#5024). */
export function starInnerRadiusAfterDrag(
  width: number,
  height: number,
  points: number,
  local: Point,
): number {
  const rx = Math.max(1e-6, width / 2)
  const ry = Math.max(1e-6, height / 2)
  const count = Number.isFinite(points) && points >= 3 ? points : 5
  const angle = Math.PI / count - Math.PI / 2
  const dx = (local.x - rx) / rx
  const dy = (local.y - ry) / ry
  const proj = dx * Math.cos(angle) + dy * Math.sin(angle)
  return Number.isFinite(proj) ? Math.max(0, Math.min(1, proj)) : 0
}

function ellipsePointerAngle(width: number, height: number, point: Point): number {
  const rx = width / 2, ry = height / 2
  const x = rx > 1e-9 ? (point.x - rx) / rx : 0
  const y = ry > 1e-9 ? (point.y - ry) / ry : 0
  return Math.atan2(y, x)
}

/** Signed elliptical radius on the inner handle's radial line. Projecting on
 * the mid-angle axis instead of measuring distance from the center keeps the
 * drag monotonic through the center and reaches both 0 and 1 exactly even when
 * the visible handle was offset to avoid overlapping the arc endpoints. */
export function ellipseArcInnerRadius(
  width: number, height: number, arc: EllipseArc, point: Point,
): number {
  const rx = width / 2, ry = height / 2
  if (!(rx > 1e-9) || !(ry > 1e-9) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return arc.innerRadius
  const x = (point.x - rx) / rx, y = (point.y - ry) / ry
  const mid = arc.startAngle + arc.sweepAngle / 2
  const radial = x * Math.cos(mid) + y * Math.sin(mid)
  return Number.isFinite(radial) ? Math.max(0, Math.min(1, radial)) : arc.innerRadius
}

/** Unwrapped drag state. Comparing each sample with the previous angle avoids
 * the ±π `atan2` fold that used to snap a sweep past 180° back to a full ring. */
export type ArcDragState = {
  arc: EllipseArc
  baseStart: number
  baseSweep: number
  lastAngle: number
  accumulated: number
}

export function beginArcDrag(arc: EllipseArc, width: number, height: number, at: Point): ArcDragState {
  return { arc: { ...arc }, baseStart: arc.startAngle, baseSweep: arc.sweepAngle,
    lastAngle: ellipsePointerAngle(width, height, at), accumulated: 0 }
}

/** A closed ellipse starts from ±2π. Dragging clockwise opens the gap from the
 * start edge with a negative sweep; counter-clockwise keeps a positive sweep. */
export function dragEllipseArc(state: ArcDragState, width: number, height: number, at: Point,
  field: 'arcStart' | 'arcSweep', shift: boolean): ArcDragState {
  const angle = ellipsePointerAngle(width, height, at)
  let step = angle - state.lastAngle
  step = Math.atan2(Math.sin(step), Math.cos(step))
  // Keep the raw unwrapped travel across frames. Snapping only the applied
  // angle lets small per-frame moves accumulate instead of rounding each move
  // back to zero before the next sample arrives.
  const accumulated = state.accumulated + step
  const snap = Math.PI / 12
  const arc = { ...state.arc }
  if (field === 'arcStart') {
    const rawStart = state.baseStart + accumulated
    arc.startAngle = shift ? Math.round(rawStart / snap) * snap : rawStart
  } else if (Math.abs(Math.abs(state.baseSweep) - TAU) <= 1e-3) {
    const applied = shift ? Math.round(accumulated / snap) * snap : accumulated
    const delta = Math.max(-TAU, Math.min(TAU, applied))
    arc.sweepAngle = Math.abs(delta) >= TAU - 1e-9 ? 0 : (delta >= 0 ? -1 : 1) * (TAU - Math.abs(delta))
  } else {
    const rawSweep = Math.max(-TAU, Math.min(TAU, state.baseSweep + accumulated))
    arc.sweepAngle = shift ? Math.max(-TAU, Math.min(TAU, Math.round(rawSweep / snap) * snap)) : rawSweep
  }
  return { ...state, arc, lastAngle: angle, accumulated }
}


/** Closed arc chrome waits for hover or an in-progress drag. An opened arc
 * keeps its three points so they can be grabbed again. */
export function showEllipseHandles(closed: boolean, hovered: boolean, dragging: boolean): boolean {
  return dragging || hovered || !closed
}

/** Polygon and star counts, corners, and ratios appear on hover or while dragging. */
export function showPolygonStarHandles(hovered: boolean, dragging: boolean): boolean {
  return hovered || dragging
}

/** Equal Figma corners stay hidden until the pointer is on the shape or a
 * corner drag is underway. Unequal corners, and Sketch, keep all four. */
export function rectangleCornerIndices(
  uiMode: 'figma' | 'sketch',
  radii: readonly number[],
  hovered: boolean,
  dragging: boolean,
): readonly (0 | 1 | 2 | 3)[] {
  const uniform = radii.length === 4 && radii.every(radius => radius === radii[0])
  if (uiMode === 'figma' && uniform && !hovered && !dragging) return []
  return [0, 1, 2, 3]
}

function compact(value: number): string {
  if (!Number.isFinite(value)) return '0'
  const rounded = Math.round((value + Number.EPSILON) * 10) / 10
  if (Object.is(rounded, -0) || rounded === 0) return '0'
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

export type ParameterCaptionNode = {
  points?: number
  innerRadius?: number
  cornerRadius?: number
  radii?: readonly number[]
  arc?: { startAngle: number; sweepAngle: number; innerRadius: number }
}

/** Live capsule while a shape handle is dragged. Geometry stays on the node. */
export function shapeParameterCaption(
  field: string | undefined,
  node: ParameterCaptionNode,
  handle: number | undefined,
  locale: InterfaceLocale,
): string | null {
  const en = locale === 'en'
  if (field === 'points') return en ? `Count: ${Math.round(node.points ?? 0)}` : `数量 ${Math.round(node.points ?? 0)}`
  if (field === 'innerRadius') {
    const text = `${compact((node.innerRadius ?? 0) * 100)}%`
    return en ? `Ratio: ${text}` : `比例 ${text}`
  }
  if (field === 'cornerRadius') {
    const text = compact(node.cornerRadius ?? 0)
    return en ? `Radius: ${text}` : `圆角 ${text}`
  }
  if (field === 'rectangleCorner') {
    const radii = node.radii ?? [0, 0, 0, 0]
    const value = handle !== undefined && handle >= 0 && handle < radii.length ? radii[handle] : radii[0]
    const text = compact(value ?? 0)
    return en ? `Radius: ${text}` : `圆角 ${text}`
  }
  if (field === 'arcStart' || field === 'arcSweep') {
    const arc = node.arc ?? { startAngle: 0, sweepAngle: TAU, innerRadius: 0 }
    const degrees = compact(((field === 'arcStart' ? arc.startAngle : arc.sweepAngle) * 180) / Math.PI)
    if (field === 'arcStart') return en ? `Start: ${degrees}°` : `起始 ${degrees}°`
    return en ? `Sweep: ${degrees}°` : `扫过 ${degrees}°`
  }
  if (field === 'arcInner') {
    const text = `${compact((node.arc?.innerRadius ?? 0) * 100)}%`
    return en ? `Ratio: ${text}` : `内径 ${text}`
  }
  return null
}
