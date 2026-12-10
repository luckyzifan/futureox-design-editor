import type { CanvasCamera } from '../../canvas-camera'
import type { Point, Matrix } from '../../model'
import type { UiMode } from '../../interface-preference'
import { apply, multiply } from '../../geometry'
import { measurementTicks, SPACING_RED, type MeasurementAxis } from '../../canvas-measurements'
import { SELECTION_BLUE, SKETCH_SELECTION, SKETCH_HANDLE_BORDER, SELECTION_HANDLE_PX, SELECTION_UNION_STROKE_PX, srgbUnit } from '../../selection-blue'
import { COMPONENT_SET_PURPLE, MASK_OUTLINE_GREEN } from '../../page-frame-chrome'
import { CanvasLabels, type CanvasLabel } from './canvas-labels'

/** Move alignment guide. The DOM path and the GPU overlay both use this hex. */
export const ALIGNMENT_GUIDE = '#ed6996'

export type CanvasGuide = { axis:'x'|'y'; position:number; start:number; end:number }
export type CanvasOverlay = { selection?: { corners: Point[]; handles: boolean; owners?: string[]; uiMode?: UiMode; chrome?: 'component-set' | 'mask' }; pixelGrid: boolean
  guides?: readonly CanvasGuide[]; crispMeasurements?: boolean
  labels?: CanvasLabel[]; measurements?: {from:Point;to:Point;axis?:MeasurementAxis;tick?:boolean;dash?:boolean}[]; transforms?:Record<string,Matrix> }
const blue = srgbUnit(SELECTION_BLUE), sketchAccent = srgbUnit(SKETCH_SELECTION), handleBorder = srgbUnit(SKETCH_HANDLE_BORDER), white = [1, 1, 1, 1], spacingRed = srgbUnit(SPACING_RED),
  alignmentGuide = srgbUnit(ALIGNMENT_GUIDE), componentPurple = srgbUnit(COMPONENT_SET_PURPLE), maskGreen = srgbUnit(MASK_OUTLINE_GREEN)

export function translateOverlay(overlay: CanvasOverlay, offsets: Map<string, Point>): CanvasOverlay {
  const offset = (owners?: string[]) => owners?.map(id=>offsets.get(id)).find(Boolean) || {x:0,y:0}
  const delta=offset(overlay.selection?.owners)
  return { ...overlay, selection:overlay.selection?{...overlay.selection,corners:overlay.selection.corners.map(p=>({x:p.x+delta.x,y:p.y+delta.y}))}:undefined,
    labels:overlay.labels?.map(label=>{const d=offset(label.owners);return{...label,anchor:{x:label.anchor.x+d.x,y:label.anchor.y+d.y}}}) }
}

/** Apply only chrome geometry to a completed native pose. Document textures
 * are re-rasterized, never warped to imitate affine sample quality. */
export function transformOverlay(overlay: CanvasOverlay, matrices: ReadonlyMap<string, Matrix>): CanvasOverlay {
  const matrix = (owners?: string[]) => owners?.map(id => matrices.get(id)).find(Boolean)
  const selection = matrix(overlay.selection?.owners)
  return { ...overlay, selection: overlay.selection && selection ? { ...overlay.selection,
    corners: overlay.selection.corners.map(point => apply(selection, point)) } : overlay.selection,
    labels: overlay.labels?.map(label => {
      const pose = matrix(label.owners)
      return !pose ? label : { ...label, anchor: apply(pose, label.anchor),
        ...(label.basis ? { basis: multiply(pose, [...label.basis, 0, 0]).slice(0, 4) as [number, number, number, number] } : {}) }
    }) }
}

const AXIS_SNAP_TOLERANCE_PX = 1e-3

/** Float64 Liang-Barsky segment clipping against [minX, maxX] x [minY, maxY].
 * Returns clipped endpoints plus normalized [t0, t1] along the original segment
 * so dashed strokes preserve exact phase across viewport edges. */
export function clipSegmentToViewport(
  a: Point,
  b: Point,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): { a: Point; b: Point; t0: number; t1: number } | null {
  const dx = b.x - a.x
  const dy = b.y - a.y
  let t0 = 0
  let t1 = 1
  const edges: readonly [number, number][] = [
    [-dx, a.x - minX],
    [dx, maxX - a.x],
    [-dy, a.y - minY],
    [dy, maxY - a.y],
  ]
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null
    } else {
      const r = q / p
      if (p < 0) {
        if (r > t1) return null
        if (r > t0) t0 = r
      } else {
        if (r < t0) return null
        if (r < t1) t1 = r
      }
    }
  }
  if (!(t0 <= t1)) return null
  return {
    a: { x: a.x + t0 * dx, y: a.y + t0 * dy },
    b: { x: a.x + t1 * dx, y: a.y + t1 * dy },
    t0,
    t1,
  }
}

export function crispStrokeQuad(a: Point, b: Point, stroke: number, dpr = 1): [Point, Point, Point, Point] | null {
  const dx = b.x - a.x, dy = b.y - a.y
  const length = Math.hypot(dx, dy)
  if (!(length > 1e-6)) return null
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  const snap = (value: number) => scale === 1 ? Math.floor(value) : Math.floor(value * scale) / scale
  const alignedStroke = scale === 1 ? stroke : Math.max(1, Math.round(stroke * scale)) / scale
  const horizontal = Math.abs(dy) <= AXIS_SNAP_TOLERANCE_PX
  const vertical = Math.abs(dx) <= AXIS_SNAP_TOLERANCE_PX
  if (horizontal) {
    const y0 = snap((a.y + b.y) * 0.5)
    const x0 = snap(Math.min(a.x, b.x))
    const x1 = snap(Math.max(a.x, b.x)) + alignedStroke
    return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y0 + alignedStroke }, { x: x0, y: y0 + alignedStroke }]
  }
  if (vertical) {
    const x0 = snap((a.x + b.x) * 0.5)
    const y0 = snap(Math.min(a.y, b.y))
    const y1 = snap(Math.max(a.y, b.y)) + alignedStroke
    return [{ x: x0, y: y0 }, { x: x0 + alignedStroke, y: y0 }, { x: x0 + alignedStroke, y: y1 }, { x: x0, y: y1 }]
  }
  const nx = -dy / length * (stroke / 2), ny = dx / length * (stroke / 2)
  return [
    { x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny },
    { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny },
  ]
}

export function crispClosedStroke(points: readonly Point[], stroke: number, dpr = 1): Point[][] {
  const quads: Point[][] = []
  for (let i = 0; i < points.length; i++) {
    const quad = crispStrokeQuad(points[i], points[(i + 1) % points.length], stroke, dpr)
    if (quad) quads.push(quad)
  }
  return quads
}

/** SVG path in screen CSS pixel coordinates (no /zoom round-trip, avoiding float32 collapse at high zoom). */
export function crispScreenOutlinePath(
  points: readonly Point[],
  view: { x: number; y: number; zoom: number },
  stroke: number,
  viewport?: { width: number; height: number },
  dpr = 1,
): string {
  if (!(view.zoom > 0) || !Number.isFinite(view.x) || !Number.isFinite(view.y) || points.length < 2) return ''
  const screen = points.map(point => ({ x: point.x * view.zoom + view.x, y: point.y * view.zoom + view.y }))
  const hasViewport = !!viewport && viewport.width > 0 && viewport.height > 0
  const margin = Math.max(stroke, 2) + 2
  const parts: string[] = []
  for (let i = 0; i < screen.length; i++) {
    let a = screen[i], b = screen[(i + 1) % screen.length]
    if (hasViewport) {
      const clipped = clipSegmentToViewport(a, b, -margin, -margin, viewport.width + margin, viewport.height + margin)
      if (!clipped) continue
      a = clipped.a
      b = clipped.b
    }
    const quad = crispStrokeQuad(a, b, stroke, dpr)
    if (quad) parts.push(`M${quad[0].x} ${quad[0].y} L${quad[1].x} ${quad[1].y} L${quad[2].x} ${quad[2].y} L${quad[3].x} ${quad[3].y} Z`)
  }
  return parts.join('')
}

/** One open alignment segment directly in screen CSS pixel coordinates, clipped in float64 to the viewport. */
export function crispScreenSegmentPath(
  a: Point,
  b: Point,
  view: { x: number; y: number; zoom: number },
  stroke: number,
  viewport?: { width: number; height: number },
  dpr = 1,
): string {
  if (!(view.zoom > 0) || !Number.isFinite(view.x) || !Number.isFinite(view.y)) return ''
  let sa: Point = { x: a.x * view.zoom + view.x, y: a.y * view.zoom + view.y }
  let sb: Point = { x: b.x * view.zoom + view.x, y: b.y * view.zoom + view.y }
  if (viewport && viewport.width > 0 && viewport.height > 0) {
    const margin = Math.max(stroke, 2) + 2
    const clipped = clipSegmentToViewport(sa, sb, -margin, -margin, viewport.width + margin, viewport.height + margin)
    if (!clipped) return ''
    sa = clipped.a
    sb = clipped.b
  }
  const quad = crispStrokeQuad(sa, sb, stroke, dpr)
  if (!quad) return ''
  return `M${quad[0].x} ${quad[0].y} L${quad[1].x} ${quad[1].y} L${quad[2].x} ${quad[2].y} L${quad[3].x} ${quad[3].y} Z`
}

/** Clipped screen-space edge path for high-zoom SVG outlines so huge off-screen
 * boxes never exceed Blink LayoutUnit bounds or emit artificial border edges. */
export function clippedScreenEdgesPath(
  points: readonly Point[],
  view: { x: number; y: number; zoom: number },
  viewport: { width: number; height: number },
): string {
  if (!(view.zoom > 0) || !Number.isFinite(view.x) || !Number.isFinite(view.y) || points.length < 2) return ''
  const screen = points.map(point => ({ x: point.x * view.zoom + view.x, y: point.y * view.zoom + view.y }))
  const margin = 8
  const parts: string[] = []
  for (let i = 0; i < screen.length; i++) {
    const clipped = clipSegmentToViewport(
      screen[i],
      screen[(i + 1) % screen.length],
      -margin,
      -margin,
      viewport.width + margin,
      viewport.height + margin,
    )
    if (clipped) parts.push(`M${clipped.a.x} ${clipped.a.y} L${clipped.b.x} ${clipped.b.y}`)
  }
  return parts.join(' ')
}

/** SVG path in the camera group's user space (`translate(view) scale(zoom)`).
 * The quads are the same CSS-pixel fills as the selection stroke. */
export function crispOutlinePath(points: readonly Point[], view: { x: number; y: number; zoom: number }, stroke: number, dpr = 1): string {
  if (!(view.zoom > 0) || !Number.isFinite(view.x) || !Number.isFinite(view.y)) return ''
  const screen = points.map(point => ({ x: point.x * view.zoom + view.x, y: point.y * view.zoom + view.y }))
  return crispClosedStroke(screen, stroke, dpr).map(quad => {
    const local = quad.map(point => ({ x: (point.x - view.x) / view.zoom, y: (point.y - view.y) / view.zoom }))
    return `M${local[0].x} ${local[0].y} L${local[1].x} ${local[1].y} L${local[2].x} ${local[2].y} L${local[3].x} ${local[3].y} Z`
  }).join('')
}

/** One open alignment segment, snapped onto the same CSS-pixel grid as the selection hairline. */
export function crispSegmentPath(a: Point, b: Point, view: { x: number; y: number; zoom: number }, stroke: number, dpr = 1): string {
  if (!(view.zoom > 0) || !Number.isFinite(view.x) || !Number.isFinite(view.y)) return ''
  const quad = crispStrokeQuad(
    { x: a.x * view.zoom + view.x, y: a.y * view.zoom + view.y },
    { x: b.x * view.zoom + view.x, y: b.y * view.zoom + view.y },
    stroke,
    dpr,
  )
  if (!quad) return ''
  const local = quad.map(point => ({ x: (point.x - view.x) / view.zoom, y: (point.y - view.y) / view.zoom }))
  return `M${local[0].x} ${local[0].y} L${local[1].x} ${local[1].y} L${local[2].x} ${local[2].y} L${local[3].x} ${local[3].y} Z`
}

/** Chrome is projected with the exact camera used to composite document
 * pixels. It never enters the retained document backbuffer or export data. */
export function overlayVertices(overlay: CanvasOverlay, view: CanvasCamera, width: number, height: number, dpr = 1) {
  const values: number[] = []
  const clipMargin = 4
  const clipSegment = (a: Point, b: Point, margin = clipMargin) =>
    width > 0 && height > 0 ? clipSegmentToViewport(a, b, -margin, -margin, width + margin, height + margin) : { a, b, t0: 0, t1: 1 }
  const pointInViewport = (p: Point, margin: number) =>
    !(width > 0 && height > 0) || (p.x >= -margin && p.x <= width + margin && p.y >= -margin && p.y <= height + margin)
  const quad = (points: Point[], color: number[], edge?: { distance: number; halfWidth: number }) => {
    for (const index of [0, 1, 2, 0, 2, 3]) values.push(points[index].x, points[index].y, ...color,
      edge ? (index < 2 ? edge.distance : -edge.distance) : 0, edge?.halfWidth ?? -1)
  }
  const line = (a: Point, b: Point, stroke: number, color: number[]) => {
    const clipped = clipSegment(a, b, Math.max(clipMargin, stroke + 2))
    if (!clipped) return
    const ca = clipped.a, cb = clipped.b
    const length = Math.hypot(cb.x - ca.x, cb.y - ca.y)
    if (!length) return
    const distance = stroke / 2 + 1
    const x = (ca.y - cb.y) / length * distance, y = (cb.x - ca.x) / length * distance
    quad([{ x: ca.x + x, y: ca.y + y }, { x: cb.x + x, y: cb.y + y }, { x: cb.x - x, y: cb.y - y }, { x: ca.x - x, y: ca.y - y }], color, { distance, halfWidth: stroke / 2 })
  }
  const solidLine = (a: Point, b: Point, stroke: number, color: number[]) => {
    const clipped = clipSegment(a, b, Math.max(clipMargin, stroke + 2))
    if (!clipped) return
    const points = crispStrokeQuad(clipped.a, clipped.b, stroke, dpr)
    if (points) quad(points, color)
  }
  const dashedLine = (
    a: Point,
    b: Point,
    dashLen: number,
    period: number,
    strokeWidth: number,
    color: number[],
    emit: (start: Point, end: Point, width: number, rgba: number[]) => void,
  ) => {
    const fullLength = Math.hypot(b.x - a.x, b.y - a.y)
    if (!(fullLength > 1e-6)) return
    const clipped = clipSegment(a, b, Math.max(clipMargin, strokeWidth + 2))
    if (!clipped) return
    const ux = (b.x - a.x) / fullLength, uy = (b.y - a.y) / fullLength
    const sStart = clipped.t0 * fullLength
    const sEnd = clipped.t1 * fullLength
    const firstDash = Math.floor(sStart / period) * period
    for (let t = firstDash; t < sEnd; t += period) {
      const d0 = Math.max(sStart, t)
      const d1 = Math.min(sEnd, t + dashLen)
      if (d1 > d0) {
        emit({ x: a.x + ux * d0, y: a.y + uy * d0 }, { x: a.x + ux * d1, y: a.y + uy * d1 }, strokeWidth, color)
      }
    }
  }
  const disc = (center: Point, radius: number, color: number[]) => {
    if (!(radius > 0) || !pointInViewport(center, radius + 2)) return
    const steps = 16
    for (let i = 0; i < steps; i++) {
      const a0 = (i / steps) * Math.PI * 2, a1 = ((i + 1) / steps) * Math.PI * 2
      const p0 = { x: center.x + Math.cos(a0) * radius, y: center.y + Math.sin(a0) * radius }
      const p1 = { x: center.x + Math.cos(a1) * radius, y: center.y + Math.sin(a1) * radius }
      for (const point of [center, p0, p1]) values.push(point.x, point.y, color[0], color[1], color[2], color[3], 0, -1)
    }
  }
  if (overlay.pixelGrid && view.zoom >= 4) {
    const color = [91 / 255 * .16, 88 / 255 * .16, 114 / 255 * .16, .16]
    for (let x = view.x - Math.floor(view.x / view.zoom) * view.zoom; x <= width; x += view.zoom)
      line({ x, y: 0 }, { x, y: height }, 1, color)
    for (let y = view.y - Math.floor(view.y / view.zoom) * view.zoom; y <= height; y += view.zoom)
      line({ x: 0, y }, { x: width, y }, 1, color)
  }
  if (overlay.selection) {
    const points = overlay.selection.corners.map(p => ({ x: p.x * view.zoom + view.x, y: p.y * view.zoom + view.y }))
    const sketch = overlay.selection.uiMode === 'sketch'
    const chrome = overlay.selection.chrome
    const stroke = chrome === 'component-set' ? componentPurple : chrome === 'mask' ? maskGreen : sketch ? sketchAccent : blue
    const handleStroke = sketch ? handleBorder : stroke
    const strokeEdge = (a: Point, b: Point) => {
      if (!chrome) { solidLine(a, b, SELECTION_UNION_STROKE_PX, stroke); return }
      dashedLine(a, b, 6, 10, SELECTION_UNION_STROKE_PX, stroke, solidLine)
    }
    for (let i = 0; i < points.length; i++) strokeEdge(points[i], points[(i + 1) % points.length])
    if (overlay.selection.handles && sketch) {
      const half = SELECTION_HANDLE_PX / 2
      const paint = (point: Point) => { disc(point, half, white); disc(point, half - 1, sketchAccent) }
      for (let i = 0; i < points.length; i++) paint(points[i])
      if (points.length === 4) for (let i = 0; i < points.length; i++) {
        const next = points[(i + 1) % points.length]
        paint({ x: (points[i].x + next.x) / 2, y: (points[i].y + next.y) / 2 })
      }
    } else if (overlay.selection.handles) for (let i = 0; i < points.length; i++) {
      const point = points[i]
      const half = SELECTION_HANDLE_PX / 2
      if (!pointInViewport(point, half * Math.SQRT2 + 2)) continue
      const next = points[(i + 1) % points.length], previous = points[(i + points.length - 1) % points.length]
      const unit = (p: Point) => { const length = Math.hypot(p.x-point.x,p.y-point.y); return length > 1e-10 ? {x:(p.x-point.x)/length,y:(p.y-point.y)/length} : undefined }
      const u = unit(next) || {x:1,y:0}, v = unit(previous) || {x:-u.y,y:u.x}
      const square = (r: number) => [[-r,-r],[r,-r],[r,r],[-r,r]].map(([x,y]) => ({
        x: point.x + u.x * x + v.x * y,
        y: point.y + u.y * x + v.y * y }))
      quad(square(half), handleStroke); quad(square(half - 1), white)
    }
  }
  const project = (point: Point) => ({ x: point.x * view.zoom + view.x, y: point.y * view.zoom + view.y })
  const measurementLine = overlay.crispMeasurements ? solidLine : line
  for (const measurement of overlay.measurements || []) {
    const a = project(measurement.from), b = project(measurement.to)
    if (measurement.dash) {
      dashedLine(a, b, 4, 7, 1, spacingRed, line)
    } else {
      measurementLine(a, b, 1, spacingRed)
      if (measurement.axis && measurement.tick !== false) for (const [start, end] of measurementTicks({ from: measurement.from, to: measurement.to, axis: measurement.axis }, view.zoom))
        measurementLine(project(start), project(end), 1, spacingRed)
    }
  }
  for (const guide of overlay.guides || []) {
    const a = guide.axis === 'x' ? { x:guide.position, y:guide.start } : { x:guide.start, y:guide.position }
    const b = guide.axis === 'x' ? { x:guide.position, y:guide.end } : { x:guide.end, y:guide.position }
    // Same 1 CSS px solid row as the selection edge. A centered coverage stroke
    // splits an integer coordinate across two half-alpha pixels.
    solidLine({x:a.x*view.zoom+view.x,y:a.y*view.zoom+view.y},
      {x:b.x*view.zoom+view.x,y:b.y*view.zoom+view.y},1,alignmentGuide)
  }
  return new Float32Array(values)
}

export class CanvasOverlayRenderer {
  private labels?: CanvasLabels
  private pipeline: GPURenderPipeline
  private uniform: GPUBuffer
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
    const vertices = overlayVertices(overlay, view, width, height, dpr)
    if (vertices.length) {
    if (vertices.byteLength > this.vertices.size) throw Error('Canvas overlay geometry budget exceeded')
    this.device.queue.writeBuffer(this.vertices, 0, vertices as Float32Array<ArrayBuffer>)
    this.device.queue.writeBuffer(this.uniform, 0, new Float32Array([width, height, 0, 0]))
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'load', storeOp: 'store' }] })
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, this.bind); pass.setVertexBuffer(0, this.vertices)
    pass.draw(vertices.length / 8); pass.end()
    }
    if (overlay.labels?.length) { this.labels ??= new CanvasLabels(this.device,this.format); this.labels.draw(encoder,target,overlay.labels,view,width,height,dpr) }
  }
  dispose() { this.uniform.destroy(); this.vertices.destroy(); this.labels?.dispose() }
  get residentBytes(){return this.uniform.size+this.vertices.size+(this.labels?.residentBytes||0)}
}
