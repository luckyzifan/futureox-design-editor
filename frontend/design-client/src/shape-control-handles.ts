import type { InterfaceLocale } from './interface-preference'
import type { Point } from './model'

/** Full turn. A closed ellipse is this sweep with no inner hole. */
const TAU = Math.PI * 2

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
  if (closed) return [{ field: 'arcSweep', point: onEllipse(width, height, start + sweep, 1) }]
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
