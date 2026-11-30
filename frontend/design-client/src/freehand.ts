import * as kernelModule from './generated/design-kernel/design_kernel'
import { applyDrawBrushStyle, type DrawBrushStyle } from './draw-brush-style'
import {
  node,
  paint,
  stroke,
  effect,
  type DesignNode,
  type Network,
  type Point,
  type WidthPoint,
} from './model'
export type FreehandSample = Point & { pressure: number }
export type FreehandTool = 'pencil' | 'brush' | 'marker' | 'washi-tape'
export type PencilCap = 'butt' | 'round' | 'square'
export type { DrawBrushStyle }
export type PencilSettings = {
  width: number
  color: string
  smoothing: number
  pressure: boolean
  /** Use the layout defaults until the user chooses or samples an appearance. */
  cap?: PencilCap
  join?: 'miter' | 'round' | 'bevel'
  style?: DrawBrushStyle
}
export const defaultPencil = (): PencilSettings => ({
  width: 1,
  color: '#000000',
  smoothing: 0.8,
  pressure: false,
})
/** Sketch 2026.3.1 clean-prefs pencil border color. Width stays 1. */
export const SKETCH_PENCIL_COLOR = '#979797'
export const defaultBrush = (): PencilSettings => ({
  width: 12,
  color: '#7451ca',
  smoothing: 0.8,
  pressure: true,
})
export const defaultMarker = ():PencilSettings=>({width:24,color:'#f6c944',smoothing:.8,pressure:false})
export const defaultTape = ():PencilSettings=>({width:32,color:'#9d8bd9',smoothing:.8,pressure:false})
export type FittedStroke = {
  network: Network
  widthProfile: WidthPoint[]
  origin: Point
  width: number
  height: number
  dotPressure: number | null
  inputSamples: number
}
let scratchSamples = new Float64Array(768)

function unpackFittedStroke(words: Float64Array): FittedStroke {
  const origin = { x: words[0], y: words[1] }
  const width = words[2]
  const height = words[3]
  const dotPressure = Number.isNaN(words[4]) ? null : words[4]
  const inputSamples = words[5]
  const edgeCount = words[6]
  const wpCount = words[7]
  if (edgeCount === 0) {
    return {
      network: { vertices: [], edges: [], fillRule: 'nonzero' },
      widthProfile: [],
      origin,
      width,
      height,
      dotPressure,
      inputSamples,
    }
  }
  const vertices: Network['vertices'] = new Array(edgeCount + 1)
  const edges: Network['edges'] = new Array(edgeCount)
  vertices[0] = { id: 'v0', x: words[8], y: words[9] }
  let at = 10
  for (let i = 0; i < edgeCount; i++) {
    const toId = `v${i + 1}`
    const c1 = { x: words[at], y: words[at + 1] }
    const c2 = { x: words[at + 2], y: words[at + 3] }
    vertices[i + 1] = { id: toId, x: words[at + 4], y: words[at + 5] }
    edges[i] = { id: `e${i}`, from: `v${i}`, to: toId, c1, c2 }
    at += 6
  }
  const widthProfile: WidthPoint[] = new Array(wpCount)
  for (let i = 0; i < wpCount; i++) {
    widthProfile[i] = { position: words[at], left: words[at + 1], right: words[at + 2] }
    at += 3
  }
  return {
    network: { vertices, edges, fillRule: 'nonzero' },
    widthProfile,
    origin,
    width,
    height,
    dotPressure,
    inputSamples,
  }
}

export function fitFreehand(samples: FreehandSample[], tolerance: number): FittedStroke {
  const packedFn = (kernelModule as { freehand_packed?: (triples: Float64Array, tolerance: number, pressureTolerance: number) => Float64Array }).freehand_packed
  if (typeof packedFn === 'function') {
    if (!samples.length) throw new Error('Invalid freehand samples or fitting tolerance')
    const needed = samples.length * 3
    if (scratchSamples.length < needed) {
      scratchSamples = new Float64Array(Math.max(needed, scratchSamples.length * 2))
    }
    const view = scratchSamples.subarray(0, needed)
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i], base = i * 3
      view[base] = s.x
      view[base + 1] = s.y
      view[base + 2] = s.pressure
    }
    return unpackFittedStroke(packedFn(view, tolerance, 0.015))
  }
  return JSON.parse(kernelModule.freehand_json(JSON.stringify({ samples, tolerance, pressureTolerance: 0.015 })))
}
function pencilEnds(
  tool: FreehandTool | undefined,
  settings: PencilSettings,
  uiMode?: 'figma' | 'sketch',
): { cap: 'butt' | 'round' | 'square'; join: 'miter' | 'round' | 'bevel' } | undefined {
  if (tool === 'washi-tape') return { cap: 'square', join: 'bevel' }
  if (tool !== 'pencil') return undefined
  const sketch = uiMode === 'sketch'
  return { cap: settings.cap ?? (sketch ? 'butt' : 'round'), join: settings.join ?? (sketch ? 'miter' : 'round') }
}
export function freehandNode(
  id: string,
  samples: FreehandSample[],
  settings: PencilSettings,
  zoom: number,
  tool?: FreehandTool,
  uiMode?: 'figma' | 'sketch',
): DesignNode {
  const cap = settings.cap
  if (
    !Number.isFinite(settings.width) ||
    settings.width < 0.5 ||
    settings.width > 200 ||
    !/^#[0-9a-f]{6}$/i.test(settings.color) ||
    !Number.isFinite(settings.smoothing) || settings.smoothing <= 0 ||
    !Number.isFinite(zoom) || zoom <= 0 ||
    (tool === 'pencil' && cap !== undefined && cap !== 'butt' && cap !== 'round' && cap !== 'square')
  )
    throw new Error('无效的画笔设置')
  const pressure = (tool === undefined || tool === 'brush') && settings.pressure
  const fitted = fitFreehand(
    pressure ? samples : samples.map((s) => ({ ...s, pressure: 0.5 })),
    Math.max(0.01, Math.min(20, settings.smoothing / zoom)),
  )
  if (fitted.dotPressure !== null) {
    const size = Math.max(0.01, settings.width * fitted.dotPressure * 2)
    const n = node('ellipse', fitted.origin.x - size / 2, fitted.origin.y - size / 2, size, size)
    n.id = id
    n.name = tool === 'brush' ? '画笔点' : '铅笔点'
    n.fills = [paint(settings.color)]
    if(tool==='marker')n.opacity=.4
    if(tool==='washi-tape')n.effects=[{...effect('noise'),opacity:.12,amount:.45}]
    n.strokes = []
    if (fitted.dotPressure === 0) n.opacity = 0
    return n
  }
  const n = node('vector', fitted.origin.x, fitted.origin.y, fitted.width, fitted.height)
  n.id = id
  n.name = tool === 'pencil' ? '铅笔路径' : pressure ? '压感手绘' : '手绘路径'
  n.network = fitted.network
  n.fills = []
  if(tool==='marker'){n.name='马克笔路径';n.opacity=.4}
  if(tool==='washi-tape'){n.name='和纸胶带';n.effects=[{...effect('noise'),opacity:.12,amount:.45}]}
  const ends = pencilEnds(tool, settings, uiMode)
  n.strokes = [{ ...stroke(settings.color, settings.width), ...(ends ?? {}), ...(pressure ? { widthProfile: fitted.widthProfile } : {}) }]
  if (tool === 'brush') applyDrawBrushStyle(n, settings)
  return n
}
/** One pointer owns a stroke. Release events do not append a synthetic zero pressure. */
export class PencilInput {
  samples: FreehandSample[] = []
  private straightPrefix: number | null = null
  private straightSamples: FreehandSample[] = []
  constructor(
    readonly pointerId: number,
    readonly pressure: boolean,
  ) {}
  append(
    events: readonly {
      clientX: number
      clientY: number
      pressure: number
      pointerId: number
      pointerType: string
    }[],
    map: (p: { clientX: number; clientY: number }) => Point,
    release = false,
    straight = false,
  ) {
    if (!events.some(event => event.pointerId === this.pointerId)) return
    // Shift starts a straight segment at the current endpoint. Releasing Shift
    // freezes that segment and resumes freehand drawing. Original pressure
    // samples are retained and projected onto the segment, not reduced to two
    // endpoint pressures, so fitting still preserves pressure extrema.
    if (straight && this.straightPrefix === null) {
      this.straightPrefix = Math.max(0, this.samples.length - 1)
      this.straightSamples = this.samples.length ? [{ ...this.samples.at(-1)! }] : []
    } else if (!straight) { this.straightPrefix = null; this.straightSamples = [] }
    for (const event of events) {
      if (event.pointerId !== this.pointerId) continue
      const point = map(event)
      const target = this.straightPrefix === null ? this.samples : this.straightSamples
      const previous = target.at(-1)
      const pressure =
        release && previous
          ? previous.pressure
          : this.pressure && ['pen', 'touch'].includes(event.pointerType)
            ? event.pressure
            : 0.5
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(pressure))
        throw new Error('无效的指针采样')
      const samplePressure = Math.max(0, Math.min(1, pressure))
      if (previous && point.x === previous.x && point.y === previous.y) {
        if (!release) previous.pressure = Math.max(previous.pressure, samplePressure)
      } else {
        if (target.length + (this.straightPrefix ?? 0) >= 8192) throw new Error('单笔超过 8192 个采样点，请分段绘制')
        target.push({ ...point, pressure: samplePressure })
      }
    }
    if (this.straightPrefix !== null && this.straightSamples.length) {
      const first = this.straightSamples[0], last = this.straightSamples.at(-1)!
      const dx = last.x - first.x, dy = last.y - first.y, length2 = dx * dx + dy * dy
      const projected: FreehandSample[] = []
      for (let index = 0; index < this.straightSamples.length; index++) {
        const sample = this.straightSamples[index]
        const t = index === this.straightSamples.length - 1 ? 1 : length2 > 0
          ? Math.max(0, Math.min(1, ((sample.x - first.x) * dx + (sample.y - first.y) * dy) / length2)) : 0
        const next = { x: first.x + dx * t, y: first.y + dy * t, pressure: sample.pressure }
        if (!Number.isFinite(next.x) || !Number.isFinite(next.y)) throw new Error('直线采样超出有效坐标范围')
        const previous = projected.at(-1)
        if (previous && previous.x === next.x && previous.y === next.y) previous.pressure = Math.max(previous.pressure, next.pressure)
        else projected.push(next)
      }
      this.samples = [...this.samples.slice(0, this.straightPrefix), ...projected]
    }
  }
}
