import type { PointerEvent } from 'react'
import type { SpatialPivotPlane } from './kernel/picking'
import type { InterfaceLocale } from './interface-preference'
import type { Matrix, Point, SpatialPerspective, SpatialPose } from './model'
import { SELECTION_BLUE } from './selection-blue'

export type SpatialHandle = 'origin' | 'rotateX' | 'rotateY' | 'rotateZ' | 'depth' | 'vanishingPoint'

export function perspectiveOriginWorldPoint(
  matrix: Matrix,
  width: number,
  height: number,
  origin: SpatialPerspective['origin'] = [0.5, 0.5],
): Point {
  const [ox, oy] = origin
  const lx = width * ox
  const ly = height * oy
  return {
    x: matrix[0] * lx + matrix[2] * ly + matrix[4],
    y: matrix[1] * lx + matrix[3] * ly + matrix[5],
  }
}

/** Update a frame's perspective vanishing point from a local-space pointer drag.
 * Clamps within the admitted [-2, 3] fraction range and optionally snaps to 5% steps / 50% center. */
export function perspectiveOriginAfterDrag(
  origin: SpatialPerspective['origin'],
  startLocal: Point,
  pointerLocal: Point,
  width: number,
  height: number,
  snap: boolean,
): [number, number] | null {
  if (!(width > 0) || !(height > 0)) return null
  const [ox, oy] = origin ?? [0.5, 0.5]
  let nx = ox + (pointerLocal.x - startLocal.x) / width
  let ny = oy + (pointerLocal.y - startLocal.y) / height
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null
  if (snap) {
    nx = Math.round(nx * 20) / 20
    ny = Math.round(ny * 20) / 20
  } else {
    if (Math.abs(nx - 0.5) < 0.015) nx = 0.5
    if (Math.abs(ny - 0.5) < 0.015) ny = 0.5
    nx = Math.round(nx * 10000) / 10000
    ny = Math.round(ny * 10000) / 10000
  }
  return [Math.max(-2, Math.min(3, nx)), Math.max(-2, Math.min(3, ny))]
}

export function spatialPivotPoint([origin, x, y]: SpatialPivotPlane, [u, v]: SpatialPose['origin']): Point | null {
  const at = (i: number) => origin[i] + u * (x[i] - origin[i]) + v * (y[i] - origin[i])
  const w = at(2)
  if (!(w > 0)) return null
  const point = { x: at(0) / w, y: at(1) / w }
  return Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null
}

/** Solve the pointer location in the same homogeneous plane provided by Rust. */
function spatialPivotOrigin([origin, x, y]: SpatialPivotPlane, point: Point): SpatialPose['origin'] | null {
  const ax = x[0] - origin[0] - point.x * (x[2] - origin[2])
  const ay = x[1] - origin[1] - point.y * (x[2] - origin[2])
  const bx = y[0] - origin[0] - point.x * (y[2] - origin[2])
  const by = y[1] - origin[1] - point.y * (y[2] - origin[2])
  const px = point.x * origin[2] - origin[0], py = point.y * origin[2] - origin[1]
  const determinant = ax * by - ay * bx
  const scale = Math.max(Math.abs(ax), Math.abs(ay), Math.abs(bx), Math.abs(by))
  if (!Number.isFinite(determinant) || Math.abs(determinant) <= scale * scale * 1e-12) return null
  const u = (px * by - py * bx) / determinant, v = (ax * py - ay * px) / determinant
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null
  return [Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v))]
}

export type SpatialZRotationDrag = { lastAngle: number | undefined; delta: number }
function spatialPointerAngle(pivot: Point, point: Point, zoom: number) {
  const x = point.x - pivot.x, y = point.y - pivot.y
  // At the pivot the angle is undefined. Do not manufacture a turn from
  // a sub-pixel movement across the singular point.
  return Math.hypot(x, y) * zoom >= 1 ? Math.atan2(y, x) : undefined
}
export function beginSpatialZRotation(pivot: Point, start: Point, zoom: number): SpatialZRotationDrag {
  return { lastAngle: spatialPointerAngle(pivot, start, zoom), delta: 0 }
}

export function spatialPoseAfterDrag(
  pose: SpatialPose,
  handle: SpatialHandle,
  plane: SpatialPivotPlane,
  pivot: Point,
  start: Point,
  pointer: Point,
  zoom: number,
  snap: boolean,
  zRotation?: SpatialZRotationDrag,
): SpatialPose | null {
  if (handle === 'origin') {
    const origin = spatialPivotOrigin(plane, { x: pointer.x - start.x + pivot.x, y: pointer.y - start.y + pivot.y })
    return origin ? { ...pose, origin } : null
  }
  if (handle === 'depth') {
    const delta = -(pointer.y - start.y) * zoom
    const next = pose.depth + delta
    const rounded = snap ? Math.round(next / 10) * 10 : Math.round(next * 100) / 100
    return { ...pose, depth: Math.max(-1e5, Math.min(1e5, rounded)) }
  }
  if (handle === 'vanishingPoint') {
    return null
  }
  let delta = handle === 'rotateX' ? (pointer.y - start.y) * zoom : (pointer.x - start.x) * zoom
  if (handle === 'rotateZ') {
    const before = zRotation ? zRotation.lastAngle : spatialPointerAngle(pivot, start, zoom)
    const after = spatialPointerAngle(pivot, pointer, zoom)
    const step = before !== undefined && after !== undefined
      ? Math.atan2(Math.sin(after - before), Math.cos(after - before)) * 180 / Math.PI : 0
    if (zRotation) {
      if (after !== undefined) { zRotation.delta += step; zRotation.lastAngle = after }
      delta = zRotation.delta
    } else delta = step
  }
  const next = pose[handle] + delta
  const rounded = snap ? Math.round(next / 15) * 15 : next
  return { ...pose, [handle]: Math.max(-36000, Math.min(36000, rounded)) }
}

const axes = [
  { axis: 'X', handle: 'rotateX', x: 36, y: 0, cursor: 'ns-resize' },
  { axis: 'Y', handle: 'rotateY', x: 0, y: 36, cursor: 'ew-resize' },
  { axis: 'Z', handle: 'rotateZ', x: -26, y: -26, cursor: 'grab' },
  { axis: 'D', handle: 'depth', x: 26, y: -26, cursor: 'ns-resize' },
] as const

export type VanishingPointControlProps = {
  origin: [number, number]
  screen: Point
  locale: InterfaceLocale
  onStart: (event: PointerEvent<SVGGElement>) => void
}

export function PerspectiveVanishingPointHandle({ origin, screen, locale, onStart }: VanishingPointControlProps) {
  const title = locale === 'en' ? 'Move perspective vanishing point' : '移动透视灭点'
  const ratio = globalThis.devicePixelRatio || 1
  const x = Math.round(screen.x * ratio) / ratio
  const y = Math.round(screen.y * ratio) / ratio
  const badge = `${Math.round(origin[0] * 100)}%, ${Math.round(origin[1] * 100)}%`
  return <g data-testid="spatial-vanishing-point" data-origin-x={origin[0]} data-origin-y={origin[1]}
    shapeRendering="crispEdges" transform={`translate(${x} ${y})`}
    aria-label={title} style={{ cursor: 'crosshair' }} onPointerDown={onStart}>
    <circle r={12} fill="transparent" pointerEvents="all" />
    <circle r={7} fill="white" fillOpacity={0.9} stroke="#9747ff" strokeWidth={1.5} strokeDasharray="2 1.5" pointerEvents="none" />
    <path d="M-11 0H-4 M4 0H11 M0 -11V-4 M0 4V11" stroke="#9747ff" strokeWidth={1.5} pointerEvents="none" />
    <circle r={2} fill="#9747ff" pointerEvents="none" />
    <text x={12} y={-8} fontSize={10} fill="#9747ff" pointerEvents="none" data-testid="spatial-vanishing-point-readout">{badge}</text>
    <title>{title}</title>
  </g>
}

export function SpatialCanvasControls({ pivot, screen, zoom, locale, onStart, vanishingPoint }: {
  pivot?: Point
  screen?: Point
  zoom: number
  locale: InterfaceLocale
  onStart: (event: PointerEvent<SVGGElement>, handle: SpatialHandle) => void
  vanishingPoint?: Omit<VanishingPointControlProps, 'locale'>
}) {
  const origin = locale === 'en' ? 'Move 3D origin' : '移动 3D 原点'
  const anchor = (dx: number, dy: number) => pivot ? { 'data-anchor-x': pivot.x + dx / zoom, 'data-anchor-y': pivot.y + dy / zoom } : {}
  // The controls are CSS-sized. Match the device grid while keeping the
  // authored pivot and drag calculations on the precise projected plane.
  const ratio = globalThis.devicePixelRatio || 1
  const x = pivot && screen ? Math.round(screen.x * ratio) / ratio : 0
  const y = pivot && screen ? Math.round(screen.y * ratio) / ratio : 0
  return <>
    {pivot && screen && <g data-testid="spatial-transform-handles" shapeRendering="crispEdges" transform={`translate(${x} ${y})`}>
      {axes.map(({ axis, handle, x, y, cursor }) => {
        const label = handle === 'depth'
          ? (locale === 'en' ? 'Adjust Z depth' : '调整 Z 轴深度')
          : (locale === 'en' ? `Rotate about ${axis}` : `绕 ${axis} 轴旋转`)
        const testId = handle === 'depth' ? 'spatial-depth' : `spatial-rotate-${axis.toLowerCase()}`
        return <g key={axis}>
          <line x2={x} y2={y} stroke={SELECTION_BLUE} strokeWidth={1} pointerEvents="none" />
          <g data-testid={testId} {...anchor(x, y)} transform={`translate(${x} ${y})`}
            aria-label={label} style={{ cursor }} onPointerDown={event => onStart(event, handle)}>
            <circle r={10.5} fill={SELECTION_BLUE} pointerEvents="all" />
            <circle r={9.5} fill="white" pointerEvents="none" />
            <text textAnchor="middle" dy=".35em" fontSize={11} fill={SELECTION_BLUE} pointerEvents="none">{axis}</text>
            <title>{label}</title>
          </g>
        </g>
      })}
      <g data-testid="spatial-origin" {...anchor(0, 0)} aria-label={origin} style={{ cursor: 'move' }}
        onPointerDown={event => onStart(event, 'origin')}>
        <circle r={10} fill="transparent" pointerEvents="all" />
        <circle r={5} fill="white" stroke={SELECTION_BLUE} pointerEvents="none" />
        <path d="M-8 0H8 M0 -8V8" stroke={SELECTION_BLUE} pointerEvents="none" />
        <title>{origin}</title>
      </g>
    </g>}
    {vanishingPoint && <PerspectiveVanishingPointHandle {...vanishingPoint} locale={locale} />}
  </>
}
