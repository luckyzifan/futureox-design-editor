import type { CanvasCamera } from '../../canvas-camera'
import type { Point, Matrix } from '../../model'
import type { UiMode } from '../../interface-preference'
import { apply, bounds, multiply } from '../../geometry'
import { selectionSizePillLayout } from '../../selection-size-label'
import { measurementTicks, SPACING_RED, type MeasurementAxis } from '../../canvas-measurements'
import { COMPONENT_PURPLE, SELECTION_BLUE, SKETCH_SELECTION, SKETCH_HANDLE_BORDER, SELECTION_UNION_STROKE_PX, selectionHandleBorder, selectionHandleSize, srgbUnit } from '../../selection-blue'
import { MASK_OUTLINE_GREEN } from '../../page-frame-chrome'
import { CanvasLabels, type CanvasLabel } from './canvas-labels'

/** Move alignment guide. The DOM path and the GPU overlay both use this hex. */
export const ALIGNMENT_GUIDE = '#ed6996'

export type CanvasGuide = { axis:'x'|'y'; position:number; start:number; end:number }
export type SelectionMemberOverlay = { corners: Point[]; reference?: boolean }
export type CanvasOverlay = { selection?: { corners: Point[]; handles: boolean; owners?: string[]; uiMode?: UiMode; chrome?: 'component-set' | 'mask'; accent?: 'component'; graphic?: boolean; members?: SelectionMemberOverlay[] }; pixelGrid: boolean
  guides?: readonly CanvasGuide[]; crispMeasurements?: boolean; measureColor?: string
  labels?: CanvasLabel[]; measurements?: {from:Point;to:Point;axis?:MeasurementAxis;tick?:boolean;dash?:boolean;normal?:Point}[]; transforms?:Record<string,Matrix> }
const blue = srgbUnit(SELECTION_BLUE), sketchAccent = srgbUnit(SKETCH_SELECTION), handleBorder = srgbUnit(SKETCH_HANDLE_BORDER), white = [1, 1, 1, 1], spacingRed = srgbUnit(SPACING_RED),
  alignmentGuide = srgbUnit(ALIGNMENT_GUIDE), componentPurple = srgbUnit(COMPONENT_PURPLE), maskGreen = srgbUnit(MASK_OUTLINE_GREEN)
const parsedOverlayColors = new Map<string, readonly [number, number, number, number] | null>()
/** Resolve a settings color (opaque/alpha hex, rgb/rgba, color(srgb …)) for the
 * premultiplied overlay vertex blend (`one`, `one-minus-src-alpha`). */
function parseOverlayColor(value: string | undefined): readonly [number, number, number, number] | undefined {
  if (!value) return undefined
  const cached = parsedOverlayColors.get(value)
  if (cached !== undefined) return cached ?? undefined
  const text = value.trim().toLowerCase()
  let parsed: readonly [number, number, number, number] | null = null
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(text)
  const shortHex = hex ? null : /^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])?$/.exec(text)
  const premultiplied = (r: number, g: number, b: number, alpha: number): readonly [number, number, number, number] =>
    [r * alpha, g * alpha, b * alpha, alpha]
  if (hex) {
    const channel = (at: number) => Number.parseInt(hex[1].slice(at, at + 2), 16) / 255
    parsed = premultiplied(channel(0), channel(2), channel(4), hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1)
  } else if (shortHex) {
    const expand = (digit: string) => Number.parseInt(digit + digit, 16) / 255
    parsed = premultiplied(expand(shortHex[1]), expand(shortHex[2]), expand(shortHex[3]), shortHex[4] ? expand(shortHex[4]) : 1)
  } else {
    const rgba = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0(?:\.\d+)?|1(?:\.0+)?|\.\d+))?\s*\)$/.exec(text)
    const srgb = /^color\(\s*srgb\s+([^\s/]+)\s+([^\s/]+)\s+([^\s/)]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/.exec(text)
    if (rgba) {
      const channels = [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])]
      const alpha = rgba[4] === undefined ? 1 : Number(rgba[4])
      if (channels.every(channel => channel >= 0 && channel <= 255) && alpha >= 0 && alpha <= 1)
        parsed = premultiplied(channels[0] / 255, channels[1] / 255, channels[2] / 255, alpha)
    } else if (srgb) {
      const channels = [Number(srgb[1]), Number(srgb[2]), Number(srgb[3])]
      const alpha = srgb[4] === undefined ? 1 : Number(srgb[4])
      if (channels.every(Number.isFinite) && Number.isFinite(alpha))
        parsed = premultiplied(
          Math.max(0, Math.min(1, channels[0])), Math.max(0, Math.min(1, channels[1])),
          Math.max(0, Math.min(1, channels[2])), Math.max(0, Math.min(1, alpha)),
        )
    }
  }
  if (parsedOverlayColors.size >= 16) parsedOverlayColors.delete(parsedOverlayColors.keys().next().value!)
  parsedOverlayColors.set(value, parsed)
  return parsed ?? undefined
}

type OverlayOffsetMap = ReadonlyMap<string, Point> | Readonly<Record<string, Point>>
type OverlayMatrixMap = ReadonlyMap<string, Matrix> | Readonly<Record<string, Matrix>>

function lookupOwner<T>(map: ReadonlyMap<string, T> | Readonly<Record<string, T>>, owners?: string[]): T | undefined {
  if (!owners?.length) return undefined
  if (map instanceof Map) {
    for (const id of owners) {
      const hit = map.get(id)
      if (hit) return hit
    }
    return undefined
  }
  const record = map as Readonly<Record<string, T>>
  for (const id of owners) {
    if (Object.prototype.hasOwnProperty.call(record, id)) {
      const hit = record[id]
      if (hit) return hit
    }
  }
  return undefined
}

export function translateOverlay(overlay: CanvasOverlay, offsets: OverlayOffsetMap): CanvasOverlay {
  const offset = (owners?: string[]) => lookupOwner(offsets, owners) || {x:0,y:0}
  const delta=offset(overlay.selection?.owners)
  return { ...overlay, selection:overlay.selection?{...overlay.selection,
    corners:overlay.selection.corners.map(p=>({x:p.x+delta.x,y:p.y+delta.y})),
    ...(overlay.selection.members ? { members: overlay.selection.members.map(m => ({ ...m, corners: m.corners.map(p => ({ x: p.x + delta.x, y: p.y + delta.y })) })) } : {}),
  }:undefined,
    labels:overlay.labels?.map(label=>{const d=offset(label.owners);return{...label,anchor:{x:label.anchor.x+d.x,y:label.anchor.y+d.y}}}) }
}

/** Apply only chrome geometry to a completed native pose. Document textures
 * are re-rasterized, never warped to imitate affine sample quality. */
export function transformOverlay(overlay: CanvasOverlay, matrices: OverlayMatrixMap): CanvasOverlay {
  const matrix = (owners?: string[]) => lookupOwner(matrices, owners)
  const selection = matrix(overlay.selection?.owners)
  const nextCorners = overlay.selection && selection
    ? overlay.selection.corners.map(point => apply(selection, point))
    : undefined
  const figmaSizePill = nextCorners && overlay.selection?.uiMode !== 'sketch'
    ? selectionSizePillLayout(nextCorners, bounds(nextCorners))
    : undefined
  return { ...overlay, selection: overlay.selection && nextCorners ? { ...overlay.selection,
    corners: nextCorners,
    ...(overlay.selection.members ? { members: overlay.selection.members.map(m => ({ ...m, corners: m.corners.map(point => apply(selection!, point)) })) } : {}),
  } : overlay.selection,
    labels: overlay.labels?.map(label => {
      const pose = matrix(label.owners)
      if (!pose) return label
      if (label.kind === 'selection-size' && figmaSizePill) {
        const { basis: _oldBasis, ...rest } = label
        return {
          ...rest,
          anchor: figmaSizePill.anchor,
          offset: { x: 0, y: figmaSizePill.offsetY },
          ...(figmaSizePill.angle !== 0 ? { basis: figmaSizePill.basis } : {}),
        }
      }
      return { ...label, anchor: apply(pose, label.anchor),
        ...(label.basis ? { basis: multiply(pose, [...label.basis, 0, 0]).slice(0, 4) as [number, number, number, number] } : {}) }
    }) }
}

/** Float64 Liang–Barsky segment clip against `[-pad, width+pad] × [-pad, height+pad]`.
 * Prevents huge high-zoom coordinates from overflowing Float32/GPU guard bands or
 * exhausting the 65,536-vertex overlay buffer in dashed loops. */
export function clipSegmentToViewport(
  a: Point,
  b: Point,
  width: number,
  height: number,
  pad = 16,
): { a: Point; b: Point; t0: number; t1: number } | null {
  if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return null
  if (!Number.isFinite(width) || !(width > 0) || !Number.isFinite(height) || !(height > 0)) return null
  const safePad = Number.isFinite(pad) && pad >= 0 ? pad : 0
  const minX = -safePad, maxX = width + safePad, minY = -safePad, maxY = height + safePad
  const dx = b.x - a.x, dy = b.y - a.y
  let t0 = 0, t1 = 1
  const clipEdge = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0
    const r = q / p
    if (p < 0) {
      if (r > t1) return false
      if (r > t0) t0 = r
    } else {
      if (r < t0) return false
      if (r < t1) t1 = r
    }
    return true
  }
  if (!clipEdge(-dx, a.x - minX)) return null
  if (!clipEdge(dx, maxX - a.x)) return null
  if (!clipEdge(-dy, a.y - minY)) return null
  if (!clipEdge(dy, maxY - a.y)) return null
  return {
    a: t0 === 0 ? a : { x: a.x + dx * t0, y: a.y + dy * t0 },
    b: t1 === 1 ? b : { x: a.x + dx * t1, y: a.y + dy * t1 },
    t0,
    t1,
  }
}

export function crispStrokeQuad(a: Point, b: Point, stroke: number): [Point, Point, Point, Point] | null {
  if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y) ||
    !Number.isFinite(stroke) || !(stroke > 0)) return null
  const dx = b.x - a.x, dy = b.y - a.y
  const length = Math.hypot(dx, dy)
  if (!(length > 1e-6)) return null
  // Constant screen-pixel tolerance (1e-4 CSS px), never proportional to length,
  // so slightly rotated edges at 6400%–25600% zoom are never snapped flat off their corners.
  const horizontal = Math.abs(dy) <= 1e-4
  const vertical = Math.abs(dx) <= 1e-4
  if (horizontal) {
    const y0 = Math.floor(a.y)
    const x0 = Math.floor(Math.min(a.x, b.x))
    const x1 = Math.floor(Math.max(a.x, b.x)) + stroke
    return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y0 + stroke }, { x: x0, y: y0 + stroke }]
  }
  if (vertical) {
    const x0 = Math.floor(a.x)
    const y0 = Math.floor(Math.min(a.y, b.y))
    const y1 = Math.floor(Math.max(a.y, b.y)) + stroke
    return [{ x: x0, y: y0 }, { x: x0 + stroke, y: y0 }, { x: x0 + stroke, y: y1 }, { x: x0, y: y1 }]
  }
  const nx = -dy / length * (stroke / 2), ny = dx / length * (stroke / 2)
  return [
    { x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny },
    { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny },
  ]
}

export function crispClosedStroke(points: readonly Point[], stroke: number): Point[][] {
  const quads: Point[][] = []
  for (let i = 0; i < points.length; i++) {
    const quad = crispStrokeQuad(points[i], points[(i + 1) % points.length], stroke)
    if (quad) quads.push(quad)
  }
  return quads
}

/** Viewport-clipped screen-space SVG path (CSS pixels) for high-zoom chrome.
 * Projects in JS float64 and clips before emitting SVG so Blink/Skia float32
 * never collapses 1px strokes at 1600%–25600% zoom or large world coordinates. */
export function crispScreenOutlinePath(
  points: readonly Point[],
  view: { x: number; y: number; zoom: number },
  width: number,
  height: number,
  stroke: number,
  pad = 0,
): string {
  if (!Number.isFinite(view.zoom) || !(view.zoom > 0) || !Number.isFinite(view.x) || !Number.isFinite(view.y) ||
    !Number.isFinite(stroke) || !(stroke > 0)) return ''
  const screen = points.map(point => ({ x: point.x * view.zoom + view.x, y: point.y * view.zoom + view.y }))
  const clipPad = Math.max(8, stroke * 4, Number.isFinite(pad) && pad > 0 ? pad : 0)
  let path = ''
  for (let i = 0; i < screen.length; i++) {
    const clipped = clipSegmentToViewport(screen[i], screen[(i + 1) % screen.length], width, height, clipPad)
    if (!clipped) continue
    const quad = crispStrokeQuad(clipped.a, clipped.b, stroke)
    if (!quad) continue
    path += `M${quad[0].x} ${quad[0].y} L${quad[1].x} ${quad[1].y} L${quad[2].x} ${quad[2].y} L${quad[3].x} ${quad[3].y} Z`
  }
  return path
}

/** Viewport-clipped open screen-space SVG edges (CSS pixels) for dashed high-zoom chrome.
 * Clips each polygon edge independently so off-screen boxes never emit fake viewport border edges. */
export function clippedScreenEdgesPath(
  points: readonly Point[],
  view: { x: number; y: number; zoom: number },
  width: number,
  height: number,
  pad = 32,
): string {
  if (!Number.isFinite(view.zoom) || !(view.zoom > 0) || !Number.isFinite(view.x) || !Number.isFinite(view.y)) return ''
  const screen = points.map(point => ({ x: point.x * view.zoom + view.x, y: point.y * view.zoom + view.y }))
  let path = ''
  for (let i = 0; i < screen.length; i++) {
    const clipped = clipSegmentToViewport(screen[i], screen[(i + 1) % screen.length], width, height, pad)
    if (!clipped) continue
    path += `M${clipped.a.x} ${clipped.a.y} L${clipped.b.x} ${clipped.b.y}`
  }
  return path
}

/** SVG path in the camera group's user space (`translate(view) scale(zoom)`).
 * The quads are the same CSS-pixel fills as the selection stroke. */
export function crispOutlinePath(points: readonly Point[], view: { x: number; y: number; zoom: number }, stroke: number): string {
  if (!Number.isFinite(view.zoom) || !(view.zoom > 0) || !Number.isFinite(view.x) || !Number.isFinite(view.y) ||
    !Number.isFinite(stroke) || !(stroke > 0)) return ''
  const screen = points.map(point => ({ x: point.x * view.zoom + view.x, y: point.y * view.zoom + view.y }))
  return crispClosedStroke(screen, stroke).map(quad => {
    const local = quad.map(point => ({ x: (point.x - view.x) / view.zoom, y: (point.y - view.y) / view.zoom }))
    return `M${local[0].x} ${local[0].y} L${local[1].x} ${local[1].y} L${local[2].x} ${local[2].y} L${local[3].x} ${local[3].y} Z`
  }).join('')
}

/** One open alignment segment, snapped onto the same CSS-pixel grid as the selection hairline. */
export function crispSegmentPath(a: Point, b: Point, view: { x: number; y: number; zoom: number }, stroke: number): string {
  if (!Number.isFinite(view.zoom) || !(view.zoom > 0) || !Number.isFinite(view.x) || !Number.isFinite(view.y) ||
    !Number.isFinite(stroke) || !(stroke > 0)) return ''
  const quad = crispStrokeQuad(
    { x: a.x * view.zoom + view.x, y: a.y * view.zoom + view.y },
    { x: b.x * view.zoom + view.x, y: b.y * view.zoom + view.y },
    stroke,
  )
  if (!quad) return ''
  const local = quad.map(point => ({ x: (point.x - view.x) / view.zoom, y: (point.y - view.y) / view.zoom }))
  return `M${local[0].x} ${local[0].y} L${local[1].x} ${local[1].y} L${local[2].x} ${local[2].y} L${local[3].x} ${local[3].y} Z`
}

const QUAD_INDICES = [0, 1, 2, 0, 2, 3] as const

interface VertexSink {
  buf: Float32Array<ArrayBuffer>
  len: number
}

function appendVertex(sink: VertexSink, x: number, y: number, r: number, g: number, b: number, a: number, e0: number, e1: number) {
  const at = sink.len
  if (at + 8 > sink.buf.length) {
    const next = new Float32Array(Math.max(sink.buf.length * 2, 1024))
    next.set(sink.buf)
    sink.buf = next
  }
  const out = sink.buf
  out[at] = x
  out[at + 1] = y
  out[at + 2] = r
  out[at + 3] = g
  out[at + 4] = b
  out[at + 5] = a
  out[at + 6] = e0
  out[at + 7] = e1
  sink.len = at + 8
}

function writeOverlayVertices(sink: VertexSink, overlay: CanvasOverlay, view: CanvasCamera, width: number, height: number) {
  sink.len = 0
  if (!Number.isFinite(width) || !(width > 0) || !Number.isFinite(height) || !(height > 0) ||
    !Number.isFinite(view.zoom) || !(view.zoom > 0) || !Number.isFinite(view.x) || !Number.isFinite(view.y)) {
    return
  }
  const quad = (points: readonly Point[], color: readonly number[], dist = 0, halfWidth = -1) => {
    const r = color[0], g = color[1], b = color[2], a = color[3]
    for (let k = 0; k < 6; k++) {
      const index = QUAD_INDICES[k]
      const pt = points[index]
      appendVertex(sink, pt.x, pt.y, r, g, b, a, halfWidth >= 0 ? (index < 2 ? dist : -dist) : 0, halfWidth)
    }
  }
  const line = (a: Point, b: Point, stroke: number, color: readonly number[]) => {
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (!length) return
    const distance = stroke / 2 + 1
    const nx = (a.y - b.y) / length * distance, ny = (b.x - a.x) / length * distance
    const x0 = a.x + nx, y0 = a.y + ny
    const x1 = b.x + nx, y1 = b.y + ny
    const x2 = b.x - nx, y2 = b.y - ny
    const x3 = a.x - nx, y3 = a.y - ny
    const r = color[0], g = color[1], bl = color[2], al = color[3], hw = stroke / 2
    appendVertex(sink, x0, y0, r, g, bl, al, distance, hw)
    appendVertex(sink, x1, y1, r, g, bl, al, distance, hw)
    appendVertex(sink, x2, y2, r, g, bl, al, -distance, hw)
    appendVertex(sink, x0, y0, r, g, bl, al, distance, hw)
    appendVertex(sink, x2, y2, r, g, bl, al, -distance, hw)
    appendVertex(sink, x3, y3, r, g, bl, al, -distance, hw)
  }
  const solidLine = (a: Point, b: Point, stroke: number, color: readonly number[]) => {
    const clipped = clipSegmentToViewport(a, b, width, height, Math.max(16, stroke * 4))
    if (!clipped) return
    const points = crispStrokeQuad(clipped.a, clipped.b, stroke)
    if (points) quad(points, color)
  }
  const clippedLine = (a: Point, b: Point, stroke: number, color: readonly number[]) => {
    const clipped = clipSegmentToViewport(a, b, width, height, Math.max(16, stroke * 4))
    if (!clipped) return
    line(clipped.a, clipped.b, stroke, color)
  }
  const dashedSegment = (a: Point, b: Point, period: number, dash: number, stroke: number, color: readonly number[], solid: boolean) => {
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (!(length > 1e-6)) return
    const clipped = clipSegmentToViewport(a, b, width, height, Math.max(16, period * 2))
    if (!clipped) return
    const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length
    const minT = clipped.t0 * length
    const maxT = clipped.t1 * length
    const first = Math.floor(minT / period) * period
    const draw = solid ? solidLine : line
    for (let t = first; t < maxT; t += period) {
      const segStart = Math.max(minT, t)
      const segEnd = Math.min(maxT, t + dash)
      if (!(segEnd > segStart + 1e-6)) continue
      draw(
        { x: a.x + ux * segStart, y: a.y + uy * segStart },
        { x: a.x + ux * segEnd, y: a.y + uy * segEnd },
        stroke,
        color,
      )
    }
  }
  const disc = (center: Point, radius: number, color: readonly number[]) => {
    if (!(radius > 0)) return
    const steps = 16
    const r = color[0], g = color[1], bl = color[2], al = color[3]
    for (let i = 0; i < steps; i++) {
      const a0 = (i / steps) * Math.PI * 2, a1 = ((i + 1) / steps) * Math.PI * 2
      appendVertex(sink, center.x, center.y, r, g, bl, al, 0, -1)
      appendVertex(sink, center.x + Math.cos(a0) * radius, center.y + Math.sin(a0) * radius, r, g, bl, al, 0, -1)
      appendVertex(sink, center.x + Math.cos(a1) * radius, center.y + Math.sin(a1) * radius, r, g, bl, al, 0, -1)
    }
  }
  if (overlay.pixelGrid && view.zoom >= 4) {
    const color = [91 / 255 * .16, 88 / 255 * .16, 114 / 255 * .16, .16]
    const pA = { x: 0, y: 0 }, pB = { x: 0, y: 0 }
    for (let x = view.x - Math.floor(view.x / view.zoom) * view.zoom; x <= width; x += view.zoom) {
      pA.x = x; pA.y = 0; pB.x = x; pB.y = height
      line(pA, pB, 1, color)
    }
    for (let y = view.y - Math.floor(view.y / view.zoom) * view.zoom; y <= height; y += view.zoom) {
      pA.x = 0; pA.y = y; pB.x = width; pB.y = y
      line(pA, pB, 1, color)
    }
  }
  if (overlay.selection) {
    const points = overlay.selection.corners.map(p => ({ x: p.x * view.zoom + view.x, y: p.y * view.zoom + view.y }))
    let smallerEdge = Infinity
    for (let i = 0; i < points.length && points.length > 1; i++) {
      const a = points[i], b = points[(i + 1) % points.length]
      const edge = Math.hypot(b.x - a.x, b.y - a.y)
      if (Number.isFinite(edge)) smallerEdge = Math.min(smallerEdge, edge)
    }
    const handleSize = selectionHandleSize(smallerEdge)
    const handleHalf = handleSize / 2
    const innerHalf = Math.max(0, handleHalf - selectionHandleBorder(handleHalf))
    const sketch = overlay.selection.uiMode === 'sketch'
    const chrome = overlay.selection.chrome
    const component = overlay.selection.accent === 'component'
    const memberColor = component ? componentPurple : sketch ? sketchAccent : blue
    const handleAccent = component ? componentPurple : sketchAccent
    const stroke = component || chrome === 'component-set' ? componentPurple : chrome === 'mask' ? maskGreen : memberColor
    const handleStroke = sketch ? handleBorder : stroke
    if (overlay.selection.members?.length) {
      for (const member of overlay.selection.members) {
        const mPoints = member.corners.map(p => ({ x: p.x * view.zoom + view.x, y: p.y * view.zoom + view.y }))
        const memberStroke = member.reference ? 2 * SELECTION_UNION_STROKE_PX : SELECTION_UNION_STROKE_PX
        for (let i = 0; i < mPoints.length; i++) solidLine(mPoints[i], mPoints[(i + 1) % mPoints.length], memberStroke, memberColor)
      }
    }
    const strokeEdge = (a: Point, b: Point) => {
      if (!chrome) { solidLine(a, b, SELECTION_UNION_STROKE_PX, stroke); return }
      dashedSegment(a, b, 10, 6, SELECTION_UNION_STROKE_PX, stroke, true)
    }
    for (let i = 0; i < points.length; i++) strokeEdge(points[i], points[(i + 1) % points.length])
    if (overlay.selection.handles && handleHalf > 0 && sketch) {
      const inView = (p: Point) => !(width > 0 && height > 0) || (p.x >= -handleHalf - 8 && p.x <= width + handleHalf + 8 && p.y >= -handleHalf - 8 && p.y <= height + handleHalf + 8)
      const hollow = overlay.selection.graphic === true
      const paint = (point: Point) => {
        if (!inView(point)) return
        disc(point, handleHalf, hollow ? handleAccent : white)
        if (innerHalf > 0) disc(point, innerHalf, hollow ? white : handleAccent)
      }
      for (let i = 0; i < points.length; i++) paint(points[i])
      if (points.length === 4) for (let i = 0; i < points.length; i++) {
        const next = points[(i + 1) % points.length]
        paint({ x: (points[i].x + next.x) / 2, y: (points[i].y + next.y) / 2 })
      }
    } else if (overlay.selection.handles && handleHalf > 0) for (let i = 0; i < points.length; i++) {
      const point = points[i], next = points[(i + 1) % points.length], previous = points[(i + points.length - 1) % points.length]
      if (width > 0 && height > 0 && (point.x < -handleHalf - 8 || point.x > width + handleHalf + 8 || point.y < -handleHalf - 8 || point.y > height + handleHalf + 8)) continue
      const unit = (p: Point) => { const length = Math.hypot(p.x-point.x,p.y-point.y); return length > 1e-10 ? {x:(p.x-point.x)/length,y:(p.y-point.y)/length} : undefined }
      const u = unit(next) || {x:1,y:0}, v = unit(previous) || {x:-u.y,y:u.x}
      const square = (r: number) => [
        { x: point.x - u.x * r - v.x * r, y: point.y - u.y * r - v.y * r },
        { x: point.x + u.x * r - v.x * r, y: point.y + u.y * r - v.y * r },
        { x: point.x + u.x * r + v.x * r, y: point.y + u.y * r + v.y * r },
        { x: point.x - u.x * r + v.x * r, y: point.y - u.y * r + v.y * r },
      ]
      quad(square(handleHalf), handleStroke)
      if (innerHalf > 0) quad(square(innerHalf), white)
    }
  }
  const project = (point: Point) => ({ x: point.x * view.zoom + view.x, y: point.y * view.zoom + view.y })
  const customMeasureColor = parseOverlayColor(overlay.measureColor)
  const measurementColor = customMeasureColor ?? spacingRed
  const guideColor = customMeasureColor ?? alignmentGuide
  const measurementLine = overlay.crispMeasurements ? solidLine : clippedLine
  for (const measurement of overlay.measurements || []) {
    const a = project(measurement.from), b = project(measurement.to)
    if (measurement.dash) {
      dashedSegment(a, b, 7, 4, 1, measurementColor, false)
    } else {
      measurementLine(a, b, 1, measurementColor)
      if (measurement.tick !== false && (measurement.axis || measurement.normal)) for (const [start, end] of measurementTicks({ from: measurement.from, to: measurement.to, axis: measurement.axis ?? 'horizontal', normal: measurement.normal }, view.zoom))
        measurementLine(project(start), project(end), 1, measurementColor)
    }
  }
  for (const guide of overlay.guides || []) {
    const a = guide.axis === 'x' ? { x:guide.position, y:guide.start } : { x:guide.start, y:guide.position }
    const b = guide.axis === 'x' ? { x:guide.position, y:guide.end } : { x:guide.end, y:guide.position }
    // Same 1 CSS px solid row as the selection edge. A centered coverage stroke
    // splits an integer coordinate across two half-alpha pixels.
    solidLine({x:a.x*view.zoom+view.x,y:a.y*view.zoom+view.y},
      {x:b.x*view.zoom+view.x,y:b.y*view.zoom+view.y},1,guideColor)
  }
}

/** Chrome is projected with the exact camera used to composite document
 * pixels. It never enters the retained document backbuffer or export data. */
export function overlayVertices(overlay: CanvasOverlay, view: CanvasCamera, width: number, height: number) {
  const sink: VertexSink = { buf: new Float32Array(256), len: 0 }
  writeOverlayVertices(sink, overlay, view, width, height)
  return sink.buf.slice(0, sink.len)
}

export class CanvasOverlayRenderer {
  private labels?: CanvasLabels
  private pipeline: GPURenderPipeline
  private uniform: GPUBuffer
  private uniformData = new Float32Array(4)
  private lastWidth = -1
  private lastHeight = -1
  private vertexSink: VertexSink = { buf: new Float32Array(1024), len: 0 }
  private vertices: GPUBuffer
  private bind: GPUBindGroup
  constructor(private device: GPUDevice, private format: GPUTextureFormat) {
    const module = device.createShaderModule({ code: `struct U { size: vec2<f32> }
@group(0) @binding(0) var<uniform> u: U;
struct V { @builtin(position) position: vec4<f32>, @location(0) color: vec4<f32>, @location(1) edge: vec2<f32> }
@vertex fn vertex(@location(0) p: vec2<f32>, @location(1) color: vec4<f32>, @location(2) edge: vec2<f32>) -> V {
 return V(vec4(p.x/u.size.x*2.-1., 1.-p.y/u.size.y*2., 0., 1.), color, edge);
}
@fragment fn fragment(v: V) -> @location(0) vec4<f32> {
 let coverage = clamp((v.edge.y-abs(v.edge.x))/max(fwidth(v.edge.x), 0.00001)+0.5, 0., 1.);
 return v.color * select(coverage, 1., v.edge.y < 0.);
}` })
    this.uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    this.vertices = device.createBuffer({ size: 65536 * 32, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST })
    this.pipeline = device.createRenderPipeline({ layout: 'auto',
      vertex: { module, entryPoint: 'vertex', buffers: [{ arrayStride: 32, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x2' }, { shaderLocation: 1, offset: 8, format: 'float32x4' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' }] }] },
      fragment: { module, entryPoint: 'fragment', targets: [{ format, blend: {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } }] },
      primitive: { topology: 'triangle-list' } })
    this.bind = device.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.uniform } }] })
  }
  draw(encoder: GPUCommandEncoder, target: GPUTexture, overlay: CanvasOverlay, view: CanvasCamera, width: number, height: number, dpr: number) {
    writeOverlayVertices(this.vertexSink, overlay, view, width, height)
    const vertexCount = this.vertexSink.len
    const vertices = vertexCount ? this.vertexSink.buf.subarray(0, vertexCount) : undefined
    let labelDraws = 0
    if (overlay.labels?.length) {
      this.labels ??= new CanvasLabels(this.device, this.format)
      labelDraws = this.labels.prepare(overlay.labels, view, width, height, dpr)
    }
    if (!vertices && !labelDraws) return
    if (vertices) {
      if (vertices.byteLength > this.vertices.size) {
        let next = Math.max(this.vertices.size * 2, 65536 * 32)
        while (next < vertices.byteLength) next *= 2
        const limit = this.device.limits?.maxBufferSize
        if (typeof limit === 'number' && limit > 0 && next > limit) {
          if (vertices.byteLength > limit) throw Error('Canvas overlay geometry budget exceeded')
          next = Math.ceil(vertices.byteLength / 32) * 32
        }
        this.vertices.destroy()
        this.vertices = this.device.createBuffer({ size: next, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST })
      }
      this.device.queue.writeBuffer(this.vertices, 0, vertices)
      if (width !== this.lastWidth || height !== this.lastHeight) {
        this.uniformData[0] = width
        this.uniformData[1] = height
        this.lastWidth = width
        this.lastHeight = height
        this.device.queue.writeBuffer(this.uniform, 0, this.uniformData)
      }
    }
    // Single TBDR render pass for both overlay geometry and labels: avoids a
    // second full-screen loadOp:'load'/storeOp:'store' tile-memory round-trip.
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'load', storeOp: 'store' }] })
    if (vertices) {
      pass.setPipeline(this.pipeline); pass.setBindGroup(0, this.bind); pass.setVertexBuffer(0, this.vertices)
      pass.draw(vertexCount / 8)
    }
    if (labelDraws && this.labels) this.labels.encode(pass)
    pass.end()
  }
  dispose() { this.uniform.destroy(); this.vertices.destroy(); this.labels?.dispose() }
  get residentBytes(){return this.uniform.size+this.vertices.size+(this.labels?.residentBytes||0)}
}
