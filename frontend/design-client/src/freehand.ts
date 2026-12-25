import { dragThresholdPassed } from './canvas-pointer-intent'
import { validColor } from './color'
import * as kernelModule from './generated/design-kernel/design_kernel'
import { applyDrawBrushStyle, isDrawBrushStyle, type DrawBrushStyle } from './draw-brush-style'
import type { BrushDirection, BrushTiltSample } from './vector-brush'
import {
  node,
  paint,
  stroke,
  effect,
  uid,
  type DesignNode,
  type Network,
  type Point,
  type WidthPoint,
} from './model'
export type FreehandSample = Point & { pressure: number; tiltX?: number; tiltY?: number }
export type FreehandTool = 'pencil' | 'brush' | 'marker' | 'washi-tape'
export type PencilCap = 'butt' | 'round' | 'square'
export type { DrawBrushStyle, BrushDirection }
export type PencilSettings = {
  width: number
  color: string
  smoothing: number
  pressure: boolean
  /** 0–1 layer opacity for new strokes. */
  opacity?: number
  /** Use the layout defaults until the user chooses or samples an appearance. */
  cap?: PencilCap
  join?: 'miter' | 'round' | 'bevel'
  style?: DrawBrushStyle
  direction?: BrushDirection
}
/** Stable operation summary for committed freehand edits and canvas status. */
export function freehandToolActionLabel(tool?: FreehandTool): string {
  switch (tool) {
    case 'brush': return '绘制画笔路径'
    case 'marker': return '绘制马克笔路径'
    case 'washi-tape': return '绘制和纸胶带'
    default: return '绘制铅笔路径'
  }
}
export const LIGHT_PENCIL_COLOR = '#000000'
export const DARK_PENCIL_COLOR = '#ffffff'
export const defaultPencil = (dark = false): PencilSettings => ({
  width: 1,
  color: dark ? DARK_PENCIL_COLOR : LIGHT_PENCIL_COLOR,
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
export const defaultMarker = (): PencilSettings => ({ width: 24, color: '#f6c944', smoothing: 0.8, pressure: false, opacity: 0.4 })
export const defaultTape = ():PencilSettings=>({width:32,color:'#9d8bd9',smoothing:.8,pressure:false})

const FREEHAND_HEX6 = /^#[0-9a-f]{6}$/i
const FREEHAND_HEX8 = /^#([0-9a-f]{6})([0-9a-f]{2})$/i

/** Pencil/brush colors accept opaque sRGB hex, `#rrggbbaa` alpha hex, and
 * authored CSS `color(srgb|display-p3 …)` values. Documents store canonical
 * colors, so alpha hex folds into a canonical `color(srgb … / a)` string. */
export function normalizeFreehandColor(color: string): string | null {
  if (typeof color !== 'string') return null
  const trimmed = color.trim()
  if (FREEHAND_HEX6.test(trimmed)) return trimmed
  const alphaHex = FREEHAND_HEX8.exec(trimmed)
  if (alphaHex) {
    const channel = (offset: number) => {
      const value = Number.parseInt(alphaHex[1].slice(offset, offset + 2), 16) / 255
      return String(Number(value.toFixed(8)))
    }
    const alpha = Number(parseInt(alphaHex[2], 16) / 255).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
    return `color(srgb ${channel(0)} ${channel(2)} ${channel(4)} / ${alpha})`
  }
  return validColor(trimmed, true) ? trimmed : null
}

export function isFreehandColor(color: string): boolean {
  return normalizeFreehandColor(color) !== null
}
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

/** Match the kernel's pixel dedup at the normalized arc-length resolution its
 * width-profile validator requires. Long strokes can otherwise hold distinct
 * pixel samples that collapse below 1e-6 normalized arc length and fail the
 * whole fit. */
function mergeNearbySamples(samples: FreehandSample[]): FreehandSample[] {
  if (samples.length < 3) return samples
  let total = 0
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.pressure)) return samples
    if (i > 0) total += Math.hypot(s.x - samples[i - 1].x, s.y - samples[i - 1].y)
  }
  if (!(total > 0)) return samples
  const minimum = total * 1.000001e-6
  const merged: FreehandSample[] = []
  for (const sample of samples) {
    const previous = merged.at(-1)
    if (previous && Math.hypot(sample.x - previous.x, sample.y - previous.y) < minimum) {
      previous.pressure = Math.max(previous.pressure, sample.pressure)
    } else {
      merged.push({ ...sample })
    }
  }
  return merged
}
export function fitFreehand(samples: FreehandSample[], tolerance: number): FittedStroke {
  const packedFn = (kernelModule as { freehand_packed?: (triples: Float64Array, tolerance: number, pressureTolerance: number) => Float64Array }).freehand_packed
  const prepared = mergeNearbySamples(samples)
  if (typeof packedFn === 'function') {
    if (!prepared.length) throw new Error('Invalid freehand samples or fitting tolerance')
    const needed = prepared.length * 3
    if (scratchSamples.length < needed) {
      scratchSamples = new Float64Array(Math.max(needed, scratchSamples.length * 2))
    }
    const view = scratchSamples.subarray(0, needed)
    for (let i = 0; i < prepared.length; i++) {
      const s = prepared[i], base = i * 3
      view[base] = s.x
      view[base + 1] = s.y
      view[base + 2] = s.pressure
    }
    const fitted = unpackFittedStroke(packedFn(view, tolerance, 0.015))
    fitted.inputSamples = samples.length
    return fitted
  }
  const fitted = JSON.parse(kernelModule.freehand_json(JSON.stringify({ samples: prepared, tolerance, pressureTolerance: 0.015 }))) as FittedStroke
  fitted.inputSamples = samples.length
  return fitted
}
/** A closed stroke samples both endpoints at the same seam point. Keep the
 * fitted widths identical there so a pressure profile remains valid and the
 * brush does not pop or reject on release. */
function closedWidthProfile(profile: WidthPoint[]): WidthPoint[] {
  if (profile.length < 2) return profile
  const first = profile[0]
  const last = profile[profile.length - 1]
  if (first.left === last.left && first.right === last.right) return profile
  return [...profile.slice(0, -1), { ...last, left: first.left, right: first.right }]
}

function shouldCloseFreehandLoop(network: Network, width: number, zoom: number): boolean {
  const { vertices, edges } = network
  if (edges.length < 3 || vertices.length < 4) return false
  const first = vertices[0]
  const last = vertices[vertices.length - 1]
  const endDist = Math.hypot(first.x - last.x, first.y - last.y)
  if (endDist > Math.max(width * 1.5, 4 / zoom)) return false
  // A closed loop must travel substantially farther than its remaining endpoint
  // gap and span real 2D extent; short open strokes and collinear foldbacks stay open.
  let pathLength = 0
  let maxDist = 0
  let farthest = first
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i]
    if (i > 0) pathLength += Math.hypot(v.x - vertices[i - 1].x, v.y - vertices[i - 1].y)
    const dist = Math.hypot(v.x - first.x, v.y - first.y)
    if (dist > maxDist) {
      maxDist = dist
      farthest = v
    }
  }
  if (!(maxDist > 0) || !(pathLength > endDist * 3)) return false
  const ax = farthest.x - first.x
  const ay = farthest.y - first.y
  const perp = (p: Point) => Math.abs((p.x - first.x) * ay - (p.y - first.y) * ax) / maxDist
  let maxPerp = 0
  for (const v of vertices) maxPerp = Math.max(maxPerp, perp(v))
  for (const e of edges) {
    if (e.c1) maxPerp = Math.max(maxPerp, perp(e.c1))
    if (e.c2) maxPerp = Math.max(maxPerp, perp(e.c2))
  }
  return maxPerp > maxDist * 0.01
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
const FREEHAND_DOT_NAMES = {
  en: { pencil: 'Pencil dot', brush: 'Brush dot', marker: 'Marker dot', 'washi-tape': 'Washi tape dot' },
  'zh-CN': { pencil: '铅笔点', brush: '画笔点', marker: '马克笔点', 'washi-tape': '和纸胶带点' },
} as const

function freehandDotName(tool: FreehandTool | undefined, locale: 'zh-CN' | 'en'): string {
  return FREEHAND_DOT_NAMES[locale][tool ?? 'pencil']
}

export function freehandNode(
  id: string,
  samples: FreehandSample[],
  settings: PencilSettings,
  zoom: number,
  tool?: FreehandTool,
  uiMode?: 'figma' | 'sketch',
  locale: 'zh-CN' | 'en' = 'zh-CN',
): DesignNode {
  const cap = settings.cap
  // Persisted pencil settings survive document switches. Clamp old tools that
  // still hold 0.25 or 250 into the kernel's supported stroke range instead of
  // rejecting every subsequent stroke with no visible feedback.
  const width = Number.isFinite(settings.width) ? Math.max(0.5, Math.min(200, settings.width)) : 1
  const color = normalizeFreehandColor(settings.color)
  if (
    !color ||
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
  const defaultOpacity = tool === 'marker' ? 0.4 : 1
  const rawOpacity = typeof settings.opacity === 'number' && Number.isFinite(settings.opacity) ? settings.opacity : defaultOpacity
  const opacity = Math.max(0, Math.min(1, rawOpacity))
  if (fitted.dotPressure !== null) {
    const size = Math.max(0.01, width * fitted.dotPressure * 2)
    if (tool === 'brush' && uiMode !== 'sketch' && isDrawBrushStyle(settings.style)) {
      const span = Math.max(1, size)
      const n = node('vector', fitted.origin.x - span / 2, fitted.origin.y - span / 2, span, span)
      n.id = id
      n.network = {
        vertices: [
          { id: 'v0', x: 0, y: span / 2 },
          { id: 'v1', x: span, y: span / 2 },
        ],
        edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
        fillRule: 'nonzero',
      }
      n.opacity = fitted.dotPressure === 0 ? 0 : opacity
      n.strokes = [
        {
          ...stroke(color, size),
          ...(pressure ? { widthProfile: [{ position: 0, left: 1, right: 1 }, { position: 1, left: 1, right: 1 }] } : {}),
        },
      ]
      applyDrawBrushStyle(n, { ...settings, color, width: size })
      return n
    }
    const n = node('ellipse', fitted.origin.x - size / 2, fitted.origin.y - size / 2, size, size)
    n.id = id
    n.name = freehandDotName(tool, locale)
    n.fills = [paint(color)]
    n.opacity = fitted.dotPressure === 0 ? 0 : opacity
    if (tool === 'washi-tape') n.effects = [{ ...effect('noise'), opacity: 0.12, amount: 0.45 }]
    n.strokes = []
    return n
  }
  const n = node('vector', fitted.origin.x, fitted.origin.y, fitted.width, fitted.height)
  n.id = id
  n.name = locale === 'en' ? (tool === 'pencil' ? 'Pencil path' : pressure ? 'Pressure path' : 'Freehand path') : tool === 'pencil' ? '铅笔路径' : pressure ? '压感手绘' : '手绘路径'
  n.network = fitted.network
  n.fills = []
  // A stroke that returns to its first sample closes into a loop. Pencil paths
  // stay stroke-only, matching the Pen fix in #3041; Marker and Washi Tape keep
  // their existing closed-loop paint. A fill appears only when the user adds one.
  // The tolerance follows the brush width in world units and never affects the
  // fitted curve geometry itself.
  const first = fitted.network.vertices[0]
  const lastVertex = fitted.network.vertices[fitted.network.vertices.length - 1]
  const closesLoop = !!first && !!lastVertex && shouldCloseFreehandLoop(fitted.network, width, zoom)
  if (closesLoop) {
    fitted.network.edges.push({ id: uid(), from: lastVertex.id, to: first.id })
    if (tool === 'marker' || tool === 'washi-tape') n.fills = [paint(color)]
  }
  const widthProfile = closesLoop && pressure ? closedWidthProfile(fitted.widthProfile) : fitted.widthProfile
  n.opacity = opacity
  if (tool === 'marker') n.name = locale === 'en' ? 'Marker path' : '马克笔路径'
  if (tool === 'washi-tape') { n.name = locale === 'en' ? 'Washi tape' : '和纸胶带'; n.effects = [{ ...effect('noise'), opacity: 0.12, amount: 0.45 }] }
  const ends = pencilEnds(tool, settings, uiMode)
  n.strokes = [{ ...stroke(color, width), ...(ends ?? {}), ...(pressure ? { widthProfile } : {}) }]
  if (tool === 'brush' && uiMode !== 'sketch') {
    applyDrawBrushStyle(n, { ...settings, color })
    if (n.vectorBrush && samples.some(s => clampTiltAxis(s.tiltX) !== 0 || clampTiltAxis(s.tiltY) !== 0)) {
      const tiltSamples = buildBrushTiltSamples(samples)
      if (tiltSamples.length >= 2) {
        n.vectorBrush.tiltSamples = tiltSamples
        n.vectorBrush.tiltScale = 0.35
        n.vectorBrush.tiltAngle = 0.25
      }
    }
  }
  return n
}

function clampTiltAxis(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(-90, Math.min(90, value))
    : 0
}
function buildBrushTiltSamples(samples: readonly FreehandSample[]): BrushTiltSample[] {
  if (samples.length < 2) return []
  const cum: number[] = [0]
  for (let i = 1; i < samples.length; i++) {
    const dx = samples[i].x - samples[i - 1].x
    const dy = samples[i].y - samples[i - 1].y
    cum.push(cum[i - 1] + Math.hypot(dx, dy))
  }
  const total = cum[cum.length - 1]
  if (total <= 1e-6) return []
  const maxStations = 64
  const stride = Math.max(1, Math.ceil(samples.length / maxStations))
  const out: BrushTiltSample[] = []
  for (let i = 0; i < samples.length; i += stride) {
    const pos = Math.round(Math.max(0, Math.min(1, cum[i] / total)) * 100000) / 100000
    if (out.length && pos - out[out.length - 1].position < 1e-4) continue
    out.push({
      position: pos,
      tiltX: clampTiltAxis(samples[i].tiltX),
      tiltY: clampTiltAxis(samples[i].tiltY),
    })
  }
  const last = samples[samples.length - 1]
  if (out.length && 1 - out[out.length - 1].position >= 1e-4) {
    out.push({
      position: 1,
      tiltX: clampTiltAxis(last.tiltX),
      tiltY: clampTiltAxis(last.tiltY),
    })
  } else if (out.length >= 2) {
    out[out.length - 1] = {
      position: 1,
      tiltX: clampTiltAxis(last.tiltX),
      tiltY: clampTiltAxis(last.tiltY),
    }
  }
  return out
}
/** One pointer owns a stroke. Release events do not append a synthetic zero pressure. */
export class PencilInput {
  samples: FreehandSample[] = []
  /** Screen-space movement latch used to separate deliberate drags from clicks. */
  moved = false
  private startClient: Point | null = null
  private straightPrefix: number | null = null
  private straightSamples: FreehandSample[] = []
  private penPressure = 0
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
      tiltX?: number
      tiltY?: number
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
      const client = { x: event.clientX, y: event.clientY }
      if (!this.startClient && Number.isFinite(client.x) && Number.isFinite(client.y)) this.startClient = client
      else if (this.startClient) this.moved = dragThresholdPassed(this.startClient, client, this.moved)
      const point = map(event)
      const target = this.straightPrefix === null ? this.samples : this.straightSamples
      const previous = target.at(-1)
      const reported =
        release && previous
          ? previous.pressure
          : this.pressure && ['pen', 'touch'].includes(event.pointerType)
            ? event.pressure
            : 0.5
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(reported))
        throw new Error('无效的指针采样')
      // A pen can report pressure exactly 0 while it is still touching the
      // surface. Zero is already reserved here for "no pressure data" (release
      // events keep the last measured value, a zero-pressure dab is dropped),
      // so passing it through would collapse that station to a zero-width
      // segment in the fitted profile. Keep the last measured pen pressure, or
      // the neutral width when the stroke has not reported any yet. Scoped to
      // pen: mouse and touch samples are unchanged.
      const missing = !release && event.pointerType === 'pen' && reported === 0
      const samplePressure = Math.max(0, Math.min(1, missing ? this.penPressure || 0.5 : reported))
      if (event.pointerType === 'pen' && samplePressure > 0) this.penPressure = samplePressure
      if (previous && point.x === previous.x && point.y === previous.y) {
        if (!release) previous.pressure = Math.max(previous.pressure, samplePressure)
      } else {
        if (target.length + (this.straightPrefix ?? 0) >= 8192) throw new Error('单笔超过 8192 个采样点，请分段绘制')
        const tiltX = clampTiltAxis(event.tiltX), tiltY = clampTiltAxis(event.tiltY)
        const hasTilt = event.pointerType === 'pen' && (tiltX !== 0 || tiltY !== 0)
        target.push({
          ...point,
          pressure: samplePressure,
          ...(hasTilt ? { tiltX, tiltY } : {}),
        })
      }
    }
    if (this.straightPrefix !== null && this.straightSamples.length) {
      const first = this.straightSamples[0], last = this.straightSamples[this.straightSamples.length - 1]
      const dx = last.x - first.x, dy = last.y - first.y, length2 = dx * dx + dy * dy
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(length2))
        throw new Error('直线采样超出有效坐标范围')
      const projected: { t: number; sample: FreehandSample }[] = []
      const lastIndex = this.straightSamples.length - 1
      for (let index = 0; index <= lastIndex; index++) {
        const sample = this.straightSamples[index]
        const rawT = index === 0 ? 0 : index === lastIndex ? (length2 > 0 ? 1 : 0) : length2 > 0
          ? ((sample.x - first.x) * dx + (sample.y - first.y) * dy) / length2 : 0
        if (!Number.isFinite(rawT)) throw new Error('直线采样超出有效坐标范围')
        if (length2 > 0 && index > 0 && index < lastIndex && rawT > 1) continue
        // Retract passed or overshot samples when pulling back along the Shift
        // line so projected parameter t stays monotonically increasing 0 -> 1.
        while (projected.length > 1 && projected[projected.length - 1].t > rawT) projected.pop()
        if (length2 > 0 && index > 0 && index < lastIndex && rawT < 0) continue
        const t = index === lastIndex && length2 > 0 ? 1 : Math.max(0, Math.min(1, rawT))
        const next: FreehandSample = {
          x: index === lastIndex ? last.x : first.x + dx * t,
          y: index === lastIndex ? last.y : first.y + dy * t,
          pressure: sample.pressure,
          ...(sample.tiltX !== undefined ? { tiltX: sample.tiltX } : {}),
          ...(sample.tiltY !== undefined ? { tiltY: sample.tiltY } : {}),
        }
        if (!Number.isFinite(next.x) || !Number.isFinite(next.y)) throw new Error('直线采样超出有效坐标范围')
        const previous = projected[projected.length - 1]
        if (previous && previous.sample.x === next.x && previous.sample.y === next.y) {
          previous.sample.pressure = Math.max(previous.sample.pressure, next.pressure)
        } else {
          projected.push({ t, sample: next })
        }
      }
      this.samples = [...this.samples.slice(0, this.straightPrefix), ...projected.map(entry => entry.sample)]
    }
  }
}
