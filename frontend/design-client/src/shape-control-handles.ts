import type { InterfaceLocale } from './interface-preference'
import { apply, inverse, multiply } from './commands/affine'
import type { DesignNode, EllipseArc, Matrix, Network, Point } from './model'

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

/** Closed ellipses expose one sweep point inset along the right radius (inside
 * the contour and clear of the right bounding-box resize edge). An open arc or
 * ring keeps start, sweep, and inner points, moved apart when those angles
 * would stack. */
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
  if (closed) return [{ field: 'arcSweep', point: onEllipse(width, height, start + sweep, 0.75) }]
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

/** Polygon/star corner handle: the point moves down as the radius grows, so a
 * downward screen drag must increase it. */
export function cornerRadiusAfterScreenDrag(radius: number, screenDeltaY: number, zoom: number): number {
  if (!Number.isFinite(radius) || !Number.isFinite(screenDeltaY) || !Number.isFinite(zoom) || zoom <= 0) return radius
  return Math.max(0, Math.min(1e7, radius + screenDeltaY / zoom))
}

function ellipsePointerAngle(width: number, height: number, point: Point): number {
  const rx = width / 2, ry = height / 2
  const x = rx > 1e-9 ? (point.x - rx) / rx : 0
  const y = ry > 1e-9 ? (point.y - ry) / ry : 0
  return Math.atan2(y, x)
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
  let accumulated = state.accumulated + step
  if (shift) accumulated = Math.round(accumulated / (Math.PI / 12)) * (Math.PI / 12)
  const arc = { ...state.arc }
  if (field === 'arcStart') arc.startAngle = state.baseStart + accumulated
  else if (Math.abs(Math.abs(state.baseSweep) - TAU) <= 1e-3) {
    const delta = Math.max(-TAU, Math.min(TAU, accumulated))
    arc.sweepAngle = Math.abs(delta) >= TAU - 1e-9 ? 0 : (delta >= 0 ? -1 : 1) * (TAU - Math.abs(delta))
  } else arc.sweepAngle = Math.max(-TAU, Math.min(TAU, state.baseSweep + accumulated))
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

/** Local start/end coordinates for a 1D straight line or arrow layer so Select
 * mode exposes two direct endpoint handles instead of an 8-handle 2D box. */
export function lineEndpointLocalPoints(node: Pick<DesignNode, 'kind' | 'width' | 'connector' | 'network'> | undefined): [Point, Point] | null {
  if (!node || node.kind !== 'line' || node.connector) return null
  if (!node.network) {
    if (!Number.isFinite(node.width)) return null
    return [{ x: 0, y: 0 }, { x: node.width, y: 0 }]
  }
  const { vertices, edges } = node.network
  if (vertices.length !== 2 || edges.length !== 1) return null
  const edge = edges[0]
  if (edge.c1 || edge.c2) return null
  const start = vertices.find(v => v.id === edge.from)
  const end = vertices.find(v => v.id === edge.to)
  if (!start || !end) return null
  return [{ x: start.x, y: start.y }, { x: end.x, y: end.y }]
}

/** Rebuild a straight line/arrow node patch when dragging one of its two
 * endpoints freely in 360° (with optional 15° Shift snap), avoiding 2D
 * bounding-box collapse on horizontal/vertical lines and negative flips. */
export function linePatchAfterEndpointDrag(
  node: DesignNode,
  parentMatrix: Matrix,
  endpointIndex: 0 | 1,
  targetWorld: Point,
  shift: boolean,
  snapPixels: boolean,
): Partial<DesignNode> | null {
  const localEnds = lineEndpointLocalPoints(node)
  if (!localEnds) return null
  const det = parentMatrix[0] * parentMatrix[3] - parentMatrix[1] * parentMatrix[2]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const invParent = inverse(parentMatrix)
  const world = multiply(parentMatrix, node.transform)
  const fixedWorld = apply(world, localEnds[endpointIndex === 0 ? 1 : 0])
  let movedWorld = targetWorld
  if (shift) {
    const dx = movedWorld.x - fixedWorld.x
    const dy = movedWorld.y - fixedWorld.y
    const dist = Math.hypot(dx, dy)
    if (dist > 1e-9) {
      const step = Math.PI / 12
      const angle = Math.round(Math.atan2(dy, dx) / step) * step
      movedWorld = {
        x: fixedWorld.x + Math.cos(angle) * dist,
        y: fixedWorld.y + Math.sin(angle) * dist,
      }
    }
  }
  if (snapPixels) {
    movedWorld = { x: Math.round(movedWorld.x), y: Math.round(movedWorld.y) }
  }
  const fixedParent = apply(invParent, fixedWorld)
  const movedParent = apply(invParent, movedWorld)
  if (![fixedParent.x, fixedParent.y, movedParent.x, movedParent.y].every(Number.isFinite)) return null
  const startParent = endpointIndex === 0 ? movedParent : fixedParent
  const endParent = endpointIndex === 0 ? fixedParent : movedParent
  const minX = Math.min(startParent.x, endParent.x)
  const minY = Math.min(startParent.y, endParent.y)
  const rawWidth = Math.abs(endParent.x - startParent.x)
  const rawHeight = Math.abs(endParent.y - startParent.y)
  const width = Math.max(rawWidth === 0 ? 1 : 0.01, rawWidth)
  const height = Math.max(rawHeight === 0 ? 1 : 0.01, rawHeight)
  const existingEdge = node.network?.edges[0]
  const startId = existingEdge?.from ?? `${node.id}:start`
  const endId = existingEdge?.to ?? `${node.id}:end`
  const edgeId = existingEdge?.id ?? `${node.id}:edge`
  const network: Network = {
    vertices: [
      { id: startId, x: startParent.x - minX, y: startParent.y - minY },
      { id: endId, x: endParent.x - minX, y: endParent.y - minY },
    ],
    edges: [{ id: edgeId, from: startId, to: endId }],
    fillRule: node.network?.fillRule ?? 'evenodd',
  }
  return {
    transform: [1, 0, 0, 1, minX, minY],
    width,
    height,
    network,
  }
}
