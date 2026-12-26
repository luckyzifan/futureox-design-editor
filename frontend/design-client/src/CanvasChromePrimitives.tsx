import React, { useSyncExternalStore } from 'react'
import { nativeWheelSubscription } from './native-wheel-subscription'
import type { CanvasCamera } from './canvas-camera'
import {
  diagramFromLines,
  DISTANCE_PILL_BASELINE_LEAD,
  DISTANCE_PILL_EXTRA_HEIGHT,
  DISTANCE_PILL_PAD_X,
  DISTANCE_PILL_RADIUS,
  measurementTicks,
  SPACING_RED,
  type Measurement,
  type SpacingPill,
} from './canvas-measurements'
import { selectionChromeChipWidth } from './canvas-overlay-commands'
import type { SmartSnapResult, SnapDistanceLine } from './canvas-smart-guides'
import type { ResizeDimensionMatch } from './canvas-view'
import type { Editor, View } from './engine'
import type { Bounds, Point } from './model'
import { ALIGNMENT_GUIDE } from './kernel/gpu/canvas-overlay'
import { SELECTION_BLUE, selectionStroke, SKETCH_HANDLE_BORDER } from './selection-blue'

/** Sketch Option/Alt measurement redline accent, distinct from Figma's SPACING_RED while keeping white pill text legible. */
export const SKETCH_MEASURE_RED = ALIGNMENT_GUIDE
import type { selectionHandles } from './selection-handles'

const noopCameraSubscribe = () => () => {}
const noopCameraSnapshot = () => null

/** A camera-following canvas child. It subscribes to the committed camera
 * (and optional presented frame signal), so under VITE_DESIGN_CANVAS_CAMERA_FREE
 * the Canvas shell can stay unrendered while this child still receives every
 * view write and presented-camera update in lockstep. */
export function CanvasCameraLeaf({ editor, display, presented, children, readView, wheelStage }: {
  wheelStage?: { current: SVGSVGElement | null }
  readView?: () => View
  editor: Editor
  display: (live: View) => CanvasCamera
  presented?: { subscribe(listener: () => void): () => void; getSnapshot(): unknown }
  children: (view: View, displayView: CanvasCamera) => React.ReactNode
}) {
  const subscribe = React.useMemo(() => wheelStage ? nativeWheelSubscription(editor, wheelStage)
    : editor.subscribe, [editor, wheelStage])
  const view = useSyncExternalStore(subscribe, readView ?? editor.viewSnapshot)
  useSyncExternalStore(
    presented ? presented.subscribe : noopCameraSubscribe,
    presented ? presented.getSnapshot : noopCameraSnapshot,
  )
  return <>{children(view, display(view))}</>
}

export function SelectionChromeChip({ testId, x, y, text, size, zoom, fill, opacity, centered = false, tone = 'paper', chipFill, rotateOrigin, rotateDeg }: {
  testId: string; x: number; y: number; text: string; size: number; zoom: number; fill: string; opacity: number; centered?: boolean
  tone?: 'paper' | 'accent' | 'component' | 'measure'
  chipFill?: string
  rotateOrigin?: Point
  rotateDeg?: number
}) {
  const width = selectionChromeChipWidth(text, size), pad = tone === 'measure' ? DISTANCE_PILL_PAD_X : 6
  const boxW = (width + pad * 2) / zoom, boxH = (size + (tone === 'measure' ? DISTANCE_PILL_EXTRA_HEIGHT : 8)) / zoom
  const textFill = tone === 'paper' ? fill : '#ffffff'
  const frame = tone === 'component' ? 'selection-chrome-frame selection-size-pill selection-size-pill-component'
    : tone === 'accent' ? 'selection-chrome-frame selection-size-pill'
    : tone === 'measure' ? 'selection-chrome-frame measurement-distance-pill'
    : 'selection-chrome-frame'
  const pillFill = (tone === 'accent' || tone === 'component' || tone === 'measure') && chipFill ? { fill: chipFill } : undefined
  const roundedAngle = rotateDeg && Math.abs(rotateDeg) >= 1e-4 ? Math.round(rotateDeg * 100) / 100 : 0
  const transform = rotateOrigin && roundedAngle !== 0 ? `rotate(${rotateDeg} ${rotateOrigin.x} ${rotateOrigin.y})` : undefined
  return <g data-testid={testId} data-pill={tone} data-pill-angle={roundedAngle !== 0 ? roundedAngle : undefined}
    transform={transform} opacity={opacity} pointerEvents="none">
    <rect className={frame} vectorEffect="non-scaling-stroke" style={pillFill}
      x={centered ? x - boxW / 2 : x - pad / zoom} y={y - (size + (tone === 'measure' ? DISTANCE_PILL_BASELINE_LEAD : 3)) / zoom}
      width={boxW} height={boxH} rx={(tone === 'measure' ? DISTANCE_PILL_RADIUS : 4) / zoom} />
    <text x={x} y={y} textAnchor={centered ? 'middle' : 'start'} fontSize={size / zoom} fill={textFill}>{text}</text>
  </g>
}

export function SelectionResizeHandle({ handle, figma, opacity, onPointerDown, project, origin, accent }: {
  handle: ReturnType<typeof selectionHandles>[number]; zoom: number; figma: boolean; opacity?: number
  onPointerDown?: React.PointerEventHandler<SVGPolygonElement>
  project?: (p: Point) => Point
  origin?: Point
  accent?: string
}) {
  if (!(handle.sizePx > 0)) return null
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const points = (corners: readonly Point[]) => corners.map(point => {
    const p = project ? project(point) : (ox || oy ? { x: point.x - ox, y: point.y - oy } : point)
    return `${p.x},${p.y}`
  }).join(' ')
  return <g opacity={opacity}>
    <polygon data-testid={`resize-${handle.index}`} points={points(handle.resizePoints)}
      fill={figma ? (accent ?? SELECTION_BLUE) : SKETCH_HANDLE_BORDER} stroke="none"
      shapeRendering={figma || onPointerDown ? 'crispEdges' : undefined}
      pointerEvents={onPointerDown ? 'all' : 'none'} style={onPointerDown ? { cursor: handle.resizeCursor } : undefined}
      onPointerDown={onPointerDown} />
    <polygon data-selection-resize-inset={handle.index} points={points(handle.resizeInsetPoints)}
      fill={figma ? 'white' : selectionStroke('sketch')} shapeRendering="crispEdges" pointerEvents="none" />
  </g>
}

export function SelectionScaleHandles({ handles, figma, zoom, opacity, onResize, project, origin, accent, graphic = false }: {
  handles: ReturnType<typeof selectionHandles>
  figma: boolean
  zoom: number
  opacity?: number
  project?: (point: Point) => Point
  origin?: Point
  accent?: string
  /** Sketch Graphics use hollow circular handles instead of solid dots. */
  graphic?: boolean
  onResize: (event: React.PointerEvent<SVGCircleElement | SVGPolygonElement>, index: number) => void
}) {
  if (figma) return handles.map(handle =>
    <SelectionResizeHandle key={handle.index} handle={handle} zoom={zoom} figma opacity={opacity} project={project} origin={origin} accent={accent}
      onPointerDown={event => onResize(event, handle.index)} />)
  const screen = !!project
  const hollow = graphic && !figma
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const place = (point: Point) => project ? project(point) : (ox || oy ? { x: point.x - ox, y: point.y - oy } : point)
  const knob = (handle: ReturnType<typeof selectionHandles>[number], index: number, point: Point, cursor: string) => {
    if (!(handle.sizePx > 0)) return null
    const outer = screen ? handle.halfPx : handle.halfPx / zoom
    const inner = screen ? handle.innerHalfPx : handle.innerHalfPx / zoom
    const at = place(point)
    return <g key={index} opacity={opacity} data-selection-handle={hollow ? 'graphic' : undefined}>
      <circle data-testid={`resize-${index}`} cx={at.x} cy={at.y} r={outer}
        fill={hollow ? selectionStroke('sketch') : '#ffffff'} stroke="none" pointerEvents="all" style={{ cursor }}
        onPointerDown={event => onResize(event, index)} />
      {inner > 0 && <circle data-selection-resize-inset={index} cx={at.x} cy={at.y} r={inner}
        fill={hollow ? '#ffffff' : (accent ?? selectionStroke('sketch'))} pointerEvents="none" />}
    </g>
  }
  return handles.map(handle => {
    const mid = { x: (handle.point.x + handle.next.x) / 2, y: (handle.point.y + handle.next.y) / 2 }
    return <g key={handle.index}>
      {knob(handle, handle.index, handle.point, handle.resizeCursor)}
      {knob(handle, handle.index + 4, mid, handle.edgeCursor)}
    </g>
  })
}

export function LockedSelectionChrome({ mode, corners, zoom, project, origin, label, onUnlock }: {
  mode: 'figma' | 'sketch'
  corners: readonly Point[]
  zoom: number
  project?: (point: Point) => Point
  origin?: Point
  label: string
  onUnlock: () => void
}) {
  if (!corners.length) return null
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const place = (point: Point) => project ? project(point) : (ox || oy ? { x: point.x - ox, y: point.y - oy } : point)
  if (mode === 'sketch') {
    return <g data-testid="sketch-lock-handles" pointerEvents="none">
      {corners.map((corner, index) => {
        const at = place(corner)
        const r = project ? 3.5 : 3.5 / zoom
        return <rect key={index} data-testid="sketch-lock-handle" x={at.x - r} y={at.y - r} width={r * 2} height={r * 2}
          fill="none" stroke={selectionStroke('sketch')} strokeWidth={project ? 1.25 : 1.25 / zoom} />
      })}
    </g>
  }
  let x = -Infinity, y = Infinity
  for (const corner of corners) {
    if (corner.x > x) x = corner.x
    if (corner.y < y) y = corner.y
  }
  const at = place({ x, y })
  const s = project ? 16 : 16 / zoom
  const pad = project ? 2 : 2 / zoom
  return <g data-testid="canvas-lock-badge" transform={`translate(${at.x + pad} ${at.y - s - pad})`} style={{ cursor: 'pointer' }}
    onPointerDown={event => { event.stopPropagation(); event.preventDefault(); onUnlock() }}>
    <title>{label}</title>
    <rect width={s} height={s} rx={project ? 3 : 3 / zoom} fill="#ffffff" stroke={SELECTION_BLUE} strokeWidth={project ? 1 : 1 / zoom} />
    <path fill="none" stroke={SELECTION_BLUE} strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"
      transform={`translate(${s * 0.18} ${s * 0.12}) scale(${s / 16})`}
      d="M5 7.2V5.4a3 3 0 0 1 6 0v1.8M3.6 7.2h8.8V13H3.6z" />
  </g>
}

export function MeasurementGuides({ measurements, labels, zoom, hidden, crisp, color = SPACING_RED, testId = 'canvas-measurement', pillPrefix = 'canvas-distance-pill', origin }: {
  measurements: readonly Measurement[]
  labels: readonly { anchor: Point; offset: Point; text: string; size: number }[]
  zoom: number
  hidden: boolean
  crisp?: boolean
  color?: string
  testId?: string
  pillPrefix?: string
  origin?: Point
}) {
  if (!measurements.length && !labels.length) return null
  const customColor = color !== SPACING_RED ? color : undefined
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  return <g data-testid={testId} data-measure-color={color} pointerEvents="none" opacity={hidden ? 0 : 1}>
    {measurements.map((m, i) => <g key={`line-${i}`}>
      <line data-measure={m.role || 'gap'} data-distance={m.distance} data-dashed={m.dash || undefined} x1={m.from.x - ox} y1={m.from.y - oy} x2={m.to.x - ox} y2={m.to.y - oy}
        stroke={color} strokeWidth={1 / zoom} strokeDasharray={m.dash ? `${4 / zoom} ${3 / zoom}` : undefined}
        shapeRendering={crisp && !m.dash ? 'crispEdges' : undefined} />
      {m.tick !== false && measurementTicks(m, zoom).map(([from, to], tick) => <line data-measure="edge" key={tick} x1={from.x - ox} y1={from.y - oy} x2={to.x - ox} y2={to.y - oy}
        stroke={color} strokeWidth={1 / zoom} shapeRendering={crisp ? 'crispEdges' : undefined} />)}
    </g>)}
    {labels.map((label, i) =>
      <SelectionChromeChip key={`pill-${i}`} testId={`${pillPrefix}-${i}`} tone="measure" chipFill={customColor} centered opacity={1}
        x={label.anchor.x - ox + label.offset.x / zoom} y={label.anchor.y - oy + label.offset.y / zoom}
        text={label.text} size={label.size} zoom={zoom} fill="#ffffff" />)}
  </g>
}

export function MoveGapGuides({ gaps, zoom, crisp, color = SPACING_RED, origin }: {
  gaps: NonNullable<SmartSnapResult['gaps']>; zoom: number; crisp: boolean; color?: string; origin?: Point
}) {
  const measurements: Measurement[] = []
  const labels: (SpacingPill & { size: number })[] = []
  gaps.forEach((pair, slot) => {
    if (!pair) return
    const lines: Measurement[] = pair.map(({ start, end, cross }) => ({
      from: slot === 0 ? { x: start, y: cross } : { x: cross, y: start },
      to: slot === 0 ? { x: end, y: cross } : { x: cross, y: end },
      distance: end - start,
      axis: slot === 0 ? 'horizontal' : 'vertical',
      role: 'gap',
    }))
    measurements.push(...lines)
    labels.push(...diagramFromLines([lines[1]], zoom).pills.map(label => ({ ...label, size: 11 })))
  })
  return <MeasurementGuides measurements={measurements} labels={labels} zoom={zoom} hidden={false} crisp={crisp} color={color}
    testId="canvas-gap-snap" pillPrefix="canvas-gap-pill" origin={origin} />
}

export function MoveDistanceGuides({ distances, zoom, crisp, color, origin }: {
  distances: readonly SnapDistanceLine[]; zoom: number; crisp: boolean; color: string; origin?: Point
}) {
  const measurements: Measurement[] = distances.map(({ axis, start, end, cross }) => ({
    from: axis === 'horizontal' ? { x: start, y: cross } : { x: cross, y: start },
    to: axis === 'horizontal' ? { x: end, y: cross } : { x: cross, y: end },
    distance: end - start,
    axis,
    role: 'gap',
  }))
  const labels = diagramFromLines(measurements, zoom).pills.map(label => ({ ...label, size: 11 }))
  return <MeasurementGuides measurements={measurements} labels={labels} zoom={zoom} hidden={false} crisp={crisp} color={color}
    testId="canvas-distance-snap" pillPrefix="canvas-distance-snap-pill" origin={origin} />
}

export function ResizeDimensionGuides({ dimensions, zoom, crisp, color, origin }: {
  dimensions: readonly (ResizeDimensionMatch & { box: Bounds })[]; zoom: number; crisp: boolean; color: string; origin?: Point
}) {
  const measurements: Measurement[] = []
  const spanOf = (rect: Bounds, axis: 'width' | 'height', value: number): Measurement => axis === 'width'
    ? { from: { x: rect.x, y: rect.y + rect.height / 2 }, to: { x: rect.x + rect.width, y: rect.y + rect.height / 2 }, distance: value, axis: 'horizontal', role: 'span' }
    : { from: { x: rect.x + rect.width / 2, y: rect.y }, to: { x: rect.x + rect.width / 2, y: rect.y + rect.height }, distance: value, axis: 'vertical', role: 'span' }
  for (const item of dimensions) {
    measurements.push(spanOf(item.box, item.axis, item.value))
    measurements.push(spanOf(item.target, item.axis, item.value))
  }
  const labels = diagramFromLines(measurements, zoom).pills.map(label => ({ ...label, size: 11 }))
  return <MeasurementGuides measurements={measurements} labels={labels} zoom={zoom} hidden={false} crisp={crisp} color={color}
    testId="canvas-dimension-snap" pillPrefix="canvas-dimension-pill" origin={origin} />
}
