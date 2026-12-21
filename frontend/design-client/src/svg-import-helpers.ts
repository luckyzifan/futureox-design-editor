import { SVGPathData } from 'svg-pathdata'
import { apply } from './geometry'
import { uid, type Matrix, type Network, type Point, type VectorGeometry } from './model'
import { parseSvgPathCommands } from './path-network'

type VectorCurve = VectorGeometry['fill'][number]

export type SvgPaintLayer = 'fill' | 'stroke' | 'markers'

export type SvgSubpathSegment =
  | { kind: 'line'; to: Point }
  | { kind: 'cubic'; c1: Point; c2: Point; to: Point }

export type SvgSubpath = {
  start: Point
  segments: SvgSubpathSegment[]
  closed: boolean
}

export type MarkerPlacement = {
  slot: 'start' | 'mid' | 'end'
  x: number
  y: number
  angleRad: number
}

export type MarkerOrient =
  | { mode: 'auto' }
  | { mode: 'auto-start-reverse' }
  | { mode: 'angle'; deg: number }

const DEFAULT_PAINT_ORDER: readonly SvgPaintLayer[] = ['fill', 'stroke', 'markers']
const KAPPA = 0.5522847498307936

export function parseSvgPaintOrder(raw: string | undefined): SvgPaintLayer[] {
  const trimmed = (raw || '').trim().toLowerCase()
  if (!trimmed || trimmed === 'normal' || trimmed === 'inherit') {
    return ['fill', 'stroke', 'markers']
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  const out: SvgPaintLayer[] = []
  for (const token of tokens) {
    if ((token === 'fill' || token === 'stroke' || token === 'markers') && !out.includes(token)) {
      out.push(token)
    } else {
      return ['fill', 'stroke', 'markers']
    }
  }
  for (const fallback of DEFAULT_PAINT_ORDER) {
    if (!out.includes(fallback)) out.push(fallback)
  }
  return out
}

export function uniformScaleOf(m: Matrix): number | null {
  const [a, b, c, d] = m
  const det = a * d - b * c
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const sx = Math.hypot(a, b)
  const sy = Math.hypot(c, d)
  if (sx < 1e-9 || sy < 1e-9) return null
  const dot = a * c + b * d
  if (Math.abs(dot) <= 1e-6 * sx * sy && Math.abs(sx - sy) <= 1e-4 * Math.max(sx, sy)) {
    return (sx + sy) * 0.5
  }
  return null
}

export function parseSvgPathSubpaths(data: string): SvgSubpath[] {
  return subpathsFromCommands(parseSvgPathCommands(data))
}

export function subpathsFromCommands(
  commands: ReturnType<typeof parseSvgPathCommands>,
): SvgSubpath[] {
  const subpaths: SvgSubpath[] = []
  let current: SvgSubpath | null = null
  let pen: Point | null = null
  for (const c of commands) {
    if (c.type === SVGPathData.CLOSE_PATH) {
      if (current) {
        current.closed = true
        pen = { ...current.start }
      }
      continue
    }
    if (!('x' in c) || !('y' in c)) throw new Error('不支持的 SVG 路径命令')
    const pt: Point = { x: c.x, y: c.y }
    if (c.type === SVGPathData.MOVE_TO) {
      current = { start: pt, segments: [], closed: false }
      subpaths.push(current)
      pen = pt
      continue
    }
    if (!pen) throw new Error('SVG 路径缺少起点')
    if (!current || current.closed) {
      current = { start: { ...pen }, segments: [], closed: false }
      subpaths.push(current)
    }
    if (c.type === SVGPathData.CURVE_TO) {
      current.segments.push({
        kind: 'cubic',
        c1: { x: c.x1, y: c.y1 },
        c2: { x: c.x2, y: c.y2 },
        to: pt,
      })
    } else {
      current.segments.push({ kind: 'line', to: pt })
    }
    pen = pt
  }
  return subpaths
}

export function hasOpenFillableSubpath(subpaths: readonly SvgSubpath[]): boolean {
  for (const sp of subpaths) {
    if (sp.closed || sp.segments.length === 0) continue
    if (sp.segments.length === 1 && sp.segments[0].kind === 'line') continue
    const last = sp.segments[sp.segments.length - 1].to
    const meetsStart = Math.abs(last.x - sp.start.x) <= 1e-9 && Math.abs(last.y - sp.start.y) <= 1e-9
    if (!meetsStart) return true
  }
  return false
}

export function subpathsToVectorGeometry(
  subpaths: readonly SvgSubpath[],
  fillRule: 'evenodd' | 'nonzero',
  dx = 0,
  dy = 0,
  includeFill = true,
): VectorGeometry {
  const fill: VectorCurve[] = []
  const stroke: VectorCurve[] = []
  for (const sp of subpaths) {
    if (sp.segments.length === 0) continue
    const sx = sp.start.x - dx
    const sy = sp.start.y - dy
    if (includeFill) fill.push({ move: [sx, sy] })
    stroke.push({ move: [sx, sy] })
    for (const seg of sp.segments) {
      const curve: VectorCurve =
        seg.kind === 'cubic'
          ? {
              cubic: [
                seg.c1.x - dx,
                seg.c1.y - dy,
                seg.c2.x - dx,
                seg.c2.y - dy,
                seg.to.x - dx,
                seg.to.y - dy,
              ],
            }
          : { line: [seg.to.x - dx, seg.to.y - dy] }
      if (includeFill) fill.push(curve)
      stroke.push(curve)
    }
    if (includeFill) fill.push('close')
    if (sp.closed) stroke.push('close')
  }
  if (fill.length + stroke.length > 131072) {
    throw new Error('SVG 路径超过 20000 段')
  }
  return { fillRule, fill, stroke }
}

export function transformSubpaths(subpaths: readonly SvgSubpath[], m: Matrix): SvgSubpath[] {
  return subpaths.map(sp => ({
    start: apply(m, sp.start),
    closed: sp.closed,
    segments: sp.segments.map(seg =>
      seg.kind === 'cubic'
        ? {
            kind: 'cubic',
            c1: apply(m, seg.c1),
            c2: apply(m, seg.c2),
            to: apply(m, seg.to),
          }
        : { kind: 'line', to: apply(m, seg.to) },
    ),
  }))
}

export function rectSubpath(x: number, y: number, width: number, height: number, r = 0): SvgSubpath {
  const rx = Math.max(0, Math.min(r, width / 2, height / 2))
  if (rx <= 1e-9) {
    return {
      start: { x, y },
      segments: [
        { kind: 'line', to: { x: x + width, y } },
        { kind: 'line', to: { x: x + width, y: y + height } },
        { kind: 'line', to: { x, y: y + height } },
      ],
      closed: true,
    }
  }
  const k = rx * KAPPA
  const x0 = x, y0 = y, x1 = x + width, y1 = y + height
  return {
    start: { x: x0 + rx, y: y0 },
    segments: [
      { kind: 'line', to: { x: x1 - rx, y: y0 } },
      { kind: 'cubic', c1: { x: x1 - rx + k, y: y0 }, c2: { x: x1, y: y0 + rx - k }, to: { x: x1, y: y0 + rx } },
      { kind: 'line', to: { x: x1, y: y1 - rx } },
      { kind: 'cubic', c1: { x: x1, y: y1 - rx + k }, c2: { x: x1 - rx + k, y: y1 }, to: { x: x1 - rx, y: y1 } },
      { kind: 'line', to: { x: x0 + rx, y: y1 } },
      { kind: 'cubic', c1: { x: x0 + rx - k, y: y1 }, c2: { x: x0, y: y1 - rx + k }, to: { x: x0, y: y1 - rx } },
      { kind: 'line', to: { x: x0, y: y0 + rx } },
      { kind: 'cubic', c1: { x: x0, y: y0 + rx - k }, c2: { x: x0 + rx - k, y: y0 }, to: { x: x0 + rx, y: y0 } },
    ],
    closed: true,
  }
}

export function ellipseSubpath(cx: number, cy: number, rx: number, ry: number): SvgSubpath {
  const kx = rx * KAPPA
  const ky = ry * KAPPA
  return {
    start: { x: cx + rx, y: cy },
    segments: [
      { kind: 'cubic', c1: { x: cx + rx, y: cy + ky }, c2: { x: cx + kx, y: cy + ry }, to: { x: cx, y: cy + ry } },
      { kind: 'cubic', c1: { x: cx - kx, y: cy + ry }, c2: { x: cx - rx, y: cy + ky }, to: { x: cx - rx, y: cy } },
      { kind: 'cubic', c1: { x: cx - rx, y: cy - ky }, c2: { x: cx - kx, y: cy - ry }, to: { x: cx, y: cy - ry } },
      { kind: 'cubic', c1: { x: cx + kx, y: cy - ry }, c2: { x: cx + rx, y: cy - ky }, to: { x: cx + rx, y: cy } },
    ],
    closed: true,
  }
}

function segmentStartTangent(p0: Point, seg: SvgSubpathSegment): Point | null {
  const candidates =
    seg.kind === 'cubic'
      ? [
          { x: seg.c1.x - p0.x, y: seg.c1.y - p0.y },
          { x: seg.c2.x - p0.x, y: seg.c2.y - p0.y },
          { x: seg.to.x - p0.x, y: seg.to.y - p0.y },
        ]
      : [{ x: seg.to.x - p0.x, y: seg.to.y - p0.y }]
  for (const v of candidates) {
    const len = Math.hypot(v.x, v.y)
    if (len > 1e-9) return { x: v.x / len, y: v.y / len }
  }
  return null
}

function segmentEndTangent(p0: Point, seg: SvgSubpathSegment): Point | null {
  const candidates =
    seg.kind === 'cubic'
      ? [
          { x: seg.to.x - seg.c2.x, y: seg.to.y - seg.c2.y },
          { x: seg.to.x - seg.c1.x, y: seg.to.y - seg.c1.y },
          { x: seg.to.x - p0.x, y: seg.to.y - p0.y },
        ]
      : [{ x: seg.to.x - p0.x, y: seg.to.y - p0.y }]
  for (const v of candidates) {
    const len = Math.hypot(v.x, v.y)
    if (len > 1e-9) return { x: v.x / len, y: v.y / len }
  }
  return null
}

function bisectDirection(inVec: Point | null, outVec: Point | null): number {
  if (inVec && outVec) {
    const bx = inVec.x + outVec.x
    const by = inVec.y + outVec.y
    if (Math.hypot(bx, by) > 1e-9) return Math.atan2(by, bx)
    return Math.atan2(inVec.y, inVec.x) + Math.PI / 2
  }
  const vec = outVec ?? inVec
  return vec ? Math.atan2(vec.y, vec.x) : 0
}

export function svgPathMarkerPlacements(subpaths: readonly SvgSubpath[]): MarkerPlacement[] {
  type VertexInfo = { x: number; y: number; inVec: Point | null; outVec: Point | null }
  const allVerts: VertexInfo[] = []
  for (const sp of subpaths) {
    if (sp.segments.length === 0) continue
    const segs: Array<{ from: Point; seg: SvgSubpathSegment }> = []
    let prev = sp.start
    for (const seg of sp.segments) {
      segs.push({ from: prev, seg })
      prev = seg.to
    }
    if (sp.closed && (Math.abs(prev.x - sp.start.x) > 1e-9 || Math.abs(prev.y - sp.start.y) > 1e-9)) {
      segs.push({ from: prev, seg: { kind: 'line', to: sp.start } })
    }
    const startIdx = allVerts.length
    allVerts.push({
      x: sp.start.x,
      y: sp.start.y,
      inVec: null,
      outVec: segmentStartTangent(segs[0].from, segs[0].seg),
    })
    for (let i = 0; i < segs.length; i++) {
      const inVec = segmentEndTangent(segs[i].from, segs[i].seg)
      const nextSeg = i + 1 < segs.length ? segs[i + 1] : null
      const outVec = nextSeg ? segmentStartTangent(nextSeg.from, nextSeg.seg) : null
      const pt = segs[i].seg.to
      allVerts.push({ x: pt.x, y: pt.y, inVec, outVec })
    }
    if (sp.closed && allVerts.length > startIdx + 1) {
      // SVG 2 §11.6.4: closing vertex joins incoming last segment with outgoing first segment.
      const lastVert = allVerts[allVerts.length - 1]
      const firstVert = allVerts[startIdx]
      if (!lastVert.outVec && firstVert.outVec) lastVert.outVec = firstVert.outVec
      if (!firstVert.inVec && lastVert.inVec) firstVert.inVec = lastVert.inVec
    }
  }
  if (allVerts.length === 0) return []
  return allVerts.map((v, idx) => {
    const slot: MarkerPlacement['slot'] =
      idx === 0 ? 'start' : idx === allVerts.length - 1 ? 'end' : 'mid'
    const angleRad =
      slot === 'start'
        ? bisectDirection(null, v.outVec)
        : slot === 'end'
          ? bisectDirection(v.inVec, null)
          : bisectDirection(v.inVec, v.outVec)
    return { slot, x: v.x, y: v.y, angleRad }
  })
}

export function parseSvgMarkerOrient(raw: string | null): MarkerOrient {
  const trimmed = (raw || '').trim().toLowerCase()
  if (!trimmed) return { mode: 'angle', deg: 0 }
  if (trimmed === 'auto') return { mode: 'auto' }
  if (trimmed === 'auto-start-reverse') return { mode: 'auto-start-reverse' }
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i.exec(trimmed)
  if (!match) return { mode: 'angle', deg: 0 }
  const value = Number(match[1])
  if (!Number.isFinite(value)) return { mode: 'angle', deg: 0 }
  const unit = (match[2] || 'deg').toLowerCase()
  if (unit === 'rad') return { mode: 'angle', deg: (value * 180) / Math.PI }
  if (unit === 'grad') return { mode: 'angle', deg: value * 0.9 }
  if (unit === 'turn') return { mode: 'angle', deg: value * 360 }
  return { mode: 'angle', deg: value }
}

export function subpathArcLength(sp: SvgSubpath): number {
  let total = 0
  let prev = sp.start
  const addLine = (a: Point, b: Point) => {
    total += Math.hypot(b.x - a.x, b.y - a.y)
  }
  for (const seg of sp.segments) {
    if (seg.kind === 'line') {
      addLine(prev, seg.to)
    } else {
      const steps = 32
      let p = prev
      for (let i = 1; i <= steps; i++) {
        const t = i / steps
        const mt = 1 - t
        const q: Point = {
          x: mt * mt * mt * prev.x + 3 * mt * mt * t * seg.c1.x + 3 * mt * t * t * seg.c2.x + t * t * t * seg.to.x,
          y: mt * mt * mt * prev.y + 3 * mt * mt * t * seg.c1.y + 3 * mt * t * t * seg.c2.y + t * t * t * seg.to.y,
        }
        addLine(p, q)
        p = q
      }
    }
    prev = seg.to
  }
  if (sp.closed && (Math.abs(prev.x - sp.start.x) > 1e-9 || Math.abs(prev.y - sp.start.y) > 1e-9)) {
    addLine(prev, sp.start)
  }
  return total
}

export function singleSubpathToNetwork(sp: SvgSubpath): Network {
  const g: Network = { vertices: [], edges: [], fillRule: 'nonzero' }
  const startId = uid()
  g.vertices.push({ id: startId, x: sp.start.x, y: sp.start.y })
  let prevId = startId
  let prevPt = sp.start
  for (let i = 0; i < sp.segments.length; i++) {
    const seg = sp.segments[i]
    const isZeroLine =
      seg.kind === 'line' &&
      Math.abs(seg.to.x - prevPt.x) <= 1e-9 &&
      Math.abs(seg.to.y - prevPt.y) <= 1e-9
    if (isZeroLine) continue
    const closesBack =
      sp.closed &&
      i === sp.segments.length - 1 &&
      Math.abs(seg.to.x - sp.start.x) <= 1e-9 &&
      Math.abs(seg.to.y - sp.start.y) <= 1e-9
    const toId = closesBack ? startId : uid()
    if (!closesBack) {
      g.vertices.push({ id: toId, x: seg.to.x, y: seg.to.y })
    }
    g.edges.push({
      id: uid(),
      from: prevId,
      to: toId,
      ...(seg.kind === 'cubic' ? { c1: { ...seg.c1 }, c2: { ...seg.c2 } } : {}),
    })
    prevId = toId
    prevPt = seg.to
  }
  if (sp.closed && prevId !== startId) {
    g.edges.push({ id: uid(), from: prevId, to: startId })
  }
  return g
}
