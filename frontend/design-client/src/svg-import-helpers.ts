import { SVGPathData } from 'svg-pathdata'
import { apply, multiply } from './geometry'
import { uid, type DesignDocument, type DesignNode, type Matrix, type Network, type Point, type VectorGeometry } from './model'
import { parseSvgPathCommands } from './path-network'
import { svgAbsoluteLength } from './svg-values'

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
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    throw new Error('SVG 路径包含无效坐标')
  }
  const finiteCoord = (value: number): number => {
    if (!Number.isFinite(value)) throw new Error('SVG 路径包含无效坐标')
    return value
  }
  const fill: VectorCurve[] = []
  const stroke: VectorCurve[] = []
  for (const sp of subpaths) {
    if (sp.segments.length === 0) continue
    const sx = finiteCoord(sp.start.x - dx)
    const sy = finiteCoord(sp.start.y - dy)
    if (includeFill) fill.push({ move: [sx, sy] })
    stroke.push({ move: [sx, sy] })
    for (const seg of sp.segments) {
      const curve: VectorCurve =
        seg.kind === 'cubic'
          ? {
              cubic: [
                finiteCoord(seg.c1.x - dx),
                finiteCoord(seg.c1.y - dy),
                finiteCoord(seg.c2.x - dx),
                finiteCoord(seg.c2.y - dy),
                finiteCoord(seg.to.x - dx),
                finiteCoord(seg.to.y - dy),
              ],
            }
          : { line: [finiteCoord(seg.to.x - dx), finiteCoord(seg.to.y - dy)] }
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

export function rectSubpath(x: number, y: number, width: number, height: number, rxParam = 0, ryParam = rxParam): SvgSubpath {
  const sx = Number.isFinite(x) ? x : 0
  const sy = Number.isFinite(y) ? y : 0
  const w = Number.isFinite(width) ? Math.max(0, width) : 0
  const h = Number.isFinite(height) ? Math.max(0, height) : 0
  const safeRx = Number.isFinite(rxParam) ? rxParam : 0
  const safeRy = Number.isFinite(ryParam) ? ryParam : 0
  const rx = Math.max(0, Math.min(safeRx, w / 2))
  const ry = Math.max(0, Math.min(safeRy, h / 2))
  if (rx <= 1e-9 || ry <= 1e-9) {
    return {
      start: { x: sx, y: sy },
      segments: [
        { kind: 'line', to: { x: sx + w, y: sy } },
        { kind: 'line', to: { x: sx + w, y: sy + h } },
        { kind: 'line', to: { x: sx, y: sy + h } },
      ],
      closed: true,
    }
  }
  const kx = rx * KAPPA
  const ky = ry * KAPPA
  const x0 = sx, y0 = sy, x1 = sx + w, y1 = sy + h
  const segments: SvgSubpathSegment[] = []
  if (x1 - rx > x0 + rx + 1e-9) segments.push({ kind: 'line', to: { x: x1 - rx, y: y0 } })
  segments.push({ kind: 'cubic', c1: { x: x1 - rx + kx, y: y0 }, c2: { x: x1, y: y0 + ry - ky }, to: { x: x1, y: y0 + ry } })
  if (y1 - ry > y0 + ry + 1e-9) segments.push({ kind: 'line', to: { x: x1, y: y1 - ry } })
  segments.push({ kind: 'cubic', c1: { x: x1, y: y1 - ry + ky }, c2: { x: x1 - rx + kx, y: y1 }, to: { x: x1 - rx, y: y1 } })
  if (x1 - rx > x0 + rx + 1e-9) segments.push({ kind: 'line', to: { x: x0 + rx, y: y1 } })
  segments.push({ kind: 'cubic', c1: { x: x0 + rx - kx, y: y1 }, c2: { x: x0, y: y1 - ry + ky }, to: { x: x0, y: y1 - ry } })
  if (y1 - ry > y0 + ry + 1e-9) segments.push({ kind: 'line', to: { x: x0, y: y0 + ry } })
  segments.push({ kind: 'cubic', c1: { x: x0, y: y0 + ry - ky }, c2: { x: x0 + rx - kx, y: y0 }, to: { x: x0 + rx, y: y0 } })
  return {
    start: { x: x0 + rx, y: y0 },
    segments,
    closed: true,
  }
}

export function ellipseSubpath(cx: number, cy: number, rx: number, ry: number): SvgSubpath {
  const scx = Number.isFinite(cx) ? cx : 0
  const scy = Number.isFinite(cy) ? cy : 0
  const srx = Number.isFinite(rx) ? Math.max(0, rx) : 0
  const sry = Number.isFinite(ry) ? Math.max(0, ry) : 0
  const kx = srx * KAPPA
  const ky = sry * KAPPA
  return {
    start: { x: scx + srx, y: scy },
    segments: [
      { kind: 'cubic', c1: { x: scx + srx, y: scy + ky }, c2: { x: scx + kx, y: scy + sry }, to: { x: scx, y: scy + sry } },
      { kind: 'cubic', c1: { x: scx - kx, y: scy + sry }, c2: { x: scx - srx, y: scy + ky }, to: { x: scx - srx, y: scy } },
      { kind: 'cubic', c1: { x: scx - srx, y: scy - ky }, c2: { x: scx - kx, y: scy - sry }, to: { x: scx, y: scy - sry } },
      { kind: 'cubic', c1: { x: scx + kx, y: scy - sry }, c2: { x: scx + srx, y: scy - ky }, to: { x: scx + srx, y: scy } },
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
    const startTangents = segs.map(({ from, seg }) => segmentStartTangent(from, seg))
    const endTangents = segs.map(({ from, seg }) => segmentEndTangent(from, seg))
    const nextNonZeroStartTangent = (fromIndex: number): Point | null => {
      for (let j = fromIndex; j < startTangents.length; j++) {
        if (startTangents[j]) return startTangents[j]
      }
      return null
    }
    const prevNonZeroEndTangent = (fromIndex: number): Point | null => {
      for (let j = fromIndex; j >= 0; j--) {
        if (endTangents[j]) return endTangents[j]
      }
      return null
    }
    const startIdx = allVerts.length
    allVerts.push({
      x: sp.start.x,
      y: sp.start.y,
      inVec: null,
      outVec: nextNonZeroStartTangent(0),
    })
    for (let i = 0; i < segs.length; i++) {
      const inVec = prevNonZeroEndTangent(i)
      const outVec = i + 1 < segs.length ? nextNonZeroStartTangent(i + 1) : null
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
    const angleRad = bisectDirection(v.inVec, v.outVec)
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

/** Convert an SVG local-space filter offset `(dx, dy)` under `ctm` into the
 * canvas-space shadow offset expected by Futureox's `Transform::shadow_offset`
 * (matching both `shadow` and `inner-shadow` on rotated/flipped layers). */
export function svgShadowOffsetForCtm(ctm: Matrix, dx: number, dy: number): Point {
  const safeDx = Number.isFinite(dx) ? dx : 0
  const safeDy = Number.isFinite(dy) ? dy : 0
  const [a, b, c, d] = ctm
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d)) {
    return { x: 0, y: 0 }
  }
  // Exact inverse of Rust `Transform::shadow_offset` (`design-foundation/src/math.rs`):
  // positive axis-aligned transforms scale `(x, y)` by `(a, d)` directly, whereas
  // rotated/flipped/skewed transforms scale uniformly by `sqrt(|det|)`.
  if (b === 0 && c === 0 && a > 0 && d > 0) {
    return { x: Math.abs(safeDx) < 1e-12 ? 0 : safeDx, y: Math.abs(safeDy) < 1e-12 ? 0 : safeDy }
  }
  const det = a * d - b * c
  const scale = Number.isFinite(det) ? Math.sqrt(Math.abs(det)) : 0
  if (!Number.isFinite(scale) || scale < 1e-12) return { x: 0, y: 0 }
  const x = (a * safeDx + c * safeDy) / scale
  const y = (b * safeDx + d * safeDy) / scale
  return {
    x: !Number.isFinite(x) || Math.abs(x) < 1e-12 ? 0 : x,
    y: !Number.isFinite(y) || Math.abs(y) < 1e-12 ? 0 : y,
  }
}

/** Collapse XML whitespace across a `<text>` chunk according to SVG
 * `xml:space="default"` / CSS `white-space: normal` rules while leaving
 * `preserveSpace` segments verbatim. */
export function collapseTextChunkWhitespace<T extends { text: string; preserveSpace: boolean }>(segments: T[]): T[] {
  const out: T[] = []
  let prevEndedWithSpace = true
  for (const seg of segments) {
    let text = seg.text
    if (!seg.preserveSpace) {
      text = text.replace(/[\r\n\t ]+/g, ' ')
      if (prevEndedWithSpace && text.startsWith(' ')) text = text.slice(1)
      if (!text.length) continue
      prevEndedWithSpace = text.endsWith(' ')
    } else {
      if (!text.length) continue
      prevEndedWithSpace = /[\r\n\t ]$/.test(text)
    }
    out.push(text === seg.text ? seg : { ...seg, text })
  }
  while (out.length > 0) {
    const last = out[out.length - 1]
    if (!last.preserveSpace && last.text.endsWith(' ')) {
      const trimmed = last.text.slice(0, -1)
      if (!trimmed.length) {
        out.pop()
        continue
      }
      out[out.length - 1] = { ...last, text: trimmed }
    }
    break
  }
  return out
}

const FUTUREOX_INTERNAL_WRAPPER_ID_RE = /^(?:visual|surface|surface-strokes)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const GENERIC_SVG_LAYER_NAMES = new Set(['g', '编组', 'path', 'rect', 'circle', 'ellipse', 'line', 'polygon', 'polyline', 'text', 'image'])

export function isInternalFutureoxSvgWrapper(
  el: Element,
  internalEditIds: ReadonlySet<string>,
): boolean {
  if (el.hasAttribute('data-edit-node')) return true
  const id = el.getAttribute('id')
  if (!id) return false
  if (FUTUREOX_INTERNAL_WRAPPER_ID_RE.test(id)) return true
  for (const prefix of ['visual-', 'surface-', 'surface-strokes-']) {
    if (id.startsWith(prefix) && internalEditIds.has(id.slice(prefix.length))) return true
  }
  return false
}

function isPureTranslation(m: Matrix): boolean {
  return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1
}

/** Collapse anonymous and Futureox-internal wrapper groups after SVG import
 * without changing rendered pixels, user-authored IDs, or mask scopes. */
export function collapseSvgWrappers(
  doc: DesignDocument,
  rootFrameId: string,
  collapsibleWrappers: ReadonlySet<string>,
  namedInternalUseWrappers: ReadonlySet<string>,
): void {
  const seen = new Set<string>()
  const visit = (parentId: string) => {
    if (seen.has(parentId)) return
    seen.add(parentId)
    const parent = doc.nodes[parentId]
    if (!parent || !parent.children.length) return
    for (const childId of parent.children) visit(childId)
    const nextChildren: string[] = []
    const parentIsIsolatedRoot = parentId === rootFrameId && parent.blend === 'normal'
    const parentHadSingleChild = parent.children.length === 1
    for (const childId of parent.children) {
      if (childId === parentId) continue
      const g = doc.nodes[childId]
      if (!g) continue
      const isNamedInternalUse = namedInternalUseWrappers.has(childId)
      const isCollapsible = collapsibleWrappers.has(childId)
      if (!isCollapsible && !isNamedInternalUse) {
        nextChildren.push(childId)
        continue
      }
      const canInspectGroup =
        g.kind === 'group' &&
        !g.mask &&
        !g.clip &&
        g.fills.length === 0 &&
        g.strokes.length === 0 &&
        !g.children.some(cid => doc.nodes[cid]?.mask)
      if (!canInspectGroup) {
        nextChildren.push(childId)
        continue
      }
      if (isNamedInternalUse) {
        if (
          g.visible &&
          g.opacity === 1 &&
          g.effects.length === 0 &&
          g.blend === 'pass-through' &&
          g.children.length === 1
        ) {
          const only = doc.nodes[g.children[0]]
          if (only && !only.mask) {
            only.transform = multiply(g.transform, only.transform)
            if (GENERIC_SVG_LAYER_NAMES.has(only.name) || only.name.endsWith(' / 裁剪') || only.name.endsWith(' / 蒙版')) {
              only.name = g.name
            }
            delete doc.nodes[childId]
            nextChildren.push(only.id)
            continue
          }
        }
        nextChildren.push(childId)
        continue
      }
      if (g.children.length === 0) {
        delete doc.nodes[childId]
        continue
      }
      if (g.visible && g.opacity === 1 && g.effects.length === 0 && g.blend === 'pass-through') {
        for (const grandId of g.children) {
          const grand = doc.nodes[grandId]
          if (!grand) continue
          grand.transform = multiply(g.transform, grand.transform)
          nextChildren.push(grandId)
        }
        delete doc.nodes[childId]
        continue
      }
      if (
        g.visible &&
        g.opacity === 1 &&
        g.effects.length === 0 &&
        g.blend === 'normal' &&
        parentIsIsolatedRoot &&
        parentHadSingleChild
      ) {
        for (const grandId of g.children) {
          const grand = doc.nodes[grandId]
          if (!grand) continue
          grand.transform = multiply(g.transform, grand.transform)
          nextChildren.push(grandId)
        }
        delete doc.nodes[childId]
        continue
      }
      if (g.visible && g.children.length === 1) {
        const only: DesignNode | undefined = doc.nodes[g.children[0]]
        if (only && !only.mask && only.visible) {
          if (g.opacity === 1 && g.effects.length === 0 && g.blend === 'normal' && only.blend === 'normal') {
            only.transform = multiply(g.transform, only.transform)
            delete doc.nodes[childId]
            nextChildren.push(only.id)
            continue
          }
          if (
            g.opacity === 1 &&
            g.blend === 'normal' &&
            g.effects.length > 0 &&
            only.effects.length === 0 &&
            only.opacity === 1 &&
            (only.blend === 'normal' || only.blend === 'pass-through') &&
            isPureTranslation(only.transform)
          ) {
            only.effects = g.effects
            only.blend = 'normal'
            only.transform = multiply(g.transform, only.transform)
            delete doc.nodes[childId]
            nextChildren.push(only.id)
            continue
          }
          if (
            g.effects.length === 0 &&
            only.opacity === 1 &&
            (only.blend === 'normal' || only.blend === 'pass-through') &&
            (g.blend !== 'pass-through' || g.opacity === 1) &&
            (only.effects.length === 0 || (g.opacity === 1 && (g.blend === 'normal' || g.blend === 'pass-through')))
          ) {
            only.opacity = g.opacity
            only.blend = g.blend
            only.transform = multiply(g.transform, only.transform)
            delete doc.nodes[childId]
            nextChildren.push(only.id)
            continue
          }
        }
      }
      nextChildren.push(childId)
    }
    parent.children = nextChildren
  }
  visit(rootFrameId)
}

const GENERIC_FONT_FAMILIES = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
  'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math',
  'fangsong', 'inherit', 'initial', 'unset',
])

export function parseSvgFontFamily(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const tokens: string[] = []
  let current = '', quote: '"' | "'" | '' = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (quote) {
      if (ch === '\\' && i + 1 < raw.length) { current += raw[++i]; continue }
      if (ch === quote) { quote = ''; continue }
      current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === ',') {
      tokens.push(current.trim()); current = ''
    } else {
      current += ch
    }
  }
  tokens.push(current.trim())
  for (const token of tokens) {
    const clean = token
      .replace(/^['"]+|['"]+$/g, '')
      .replace(/[\u0000-\u001f\u007f-\u009f]+/g, '')
      .trim()
    if (!clean || GENERIC_FONT_FAMILIES.has(clean.toLowerCase())) continue
    return clean.slice(0, 200)
  }
  return undefined
}

export function parseSvgFontWeight(raw: string | undefined, inherited = 400): number {
  const base = Number.isFinite(inherited) ? Math.min(1000, Math.max(1, inherited)) : 400
  const token = (raw || '').trim().toLowerCase()
  if (!token) return base
  if (token === 'normal') return 400
  if (token === 'bold') return 700
  if (token === 'bolder') return base < 350 ? 400 : base < 550 ? 700 : 900
  if (token === 'lighter') return base < 550 ? 100 : base < 750 ? 400 : 700
  if (/^[+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)) {
    const numeric = Number(token)
    if (Number.isFinite(numeric) && numeric >= 1 && numeric <= 1000) return numeric
  }
  return base
}

export function isSvgItalic(raw: string | undefined): boolean {
  return /^(?:italic|oblique)\b/i.test((raw || '').trim())
}

export function parseSvgLetterSpacing(raw: string | undefined, fontSize: number): number {
  const token = (raw || '').trim().toLowerCase()
  if (!token || token === 'normal') return 0
  const em = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)em$/i.exec(token)
  if (em) {
    if (!Number.isFinite(fontSize) || fontSize <= 0) return 0
    const value = Number(em[1]) * fontSize
    return Number.isFinite(value) ? Math.max(-1000, Math.min(1000, value)) : 0
  }
  try {
    const value = svgAbsoluteLength(token, 'letter-spacing')
    return Number.isFinite(value) ? Math.max(-1000, Math.min(1000, value)) : 0
  } catch {
    return 0
  }
}

export function parseSvgTextAnchor(raw: string | undefined): 'start' | 'center' | 'end' {
  const token = (raw || '').trim().toLowerCase()
  if (token === 'middle') return 'center'
  if (token === 'end') return 'end'
  return 'start'
}

export function parseSvgTextDecoration(raw: string | undefined): { underline: boolean; strikethrough: boolean } {
  const tokens = (raw || '').trim().toLowerCase().split(/\s+/)
  return { underline: tokens.includes('underline'), strikethrough: tokens.includes('line-through') }
}

function pngCrc32(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0xffffffff
  for (let i = start; i < end; i++) {
    crc ^= bytes[i]
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) ? ((crc >>> 1) ^ 0xedb88320) : (crc >>> 1)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function isValidPngColorBitDepth(colorType: number, bitDepth: number): boolean {
  if (colorType === 0) return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8 || bitDepth === 16
  if (colorType === 2 || colorType === 4 || colorType === 6) return bitDepth === 8 || bitDepth === 16
  if (colorType === 3) return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8
  return false
}

const PNG_IEND_CHUNK = [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82] as const

export function hasValidEmbeddedRasterHeader(mime: 'png' | 'jpeg' | 'webp' | 'gif', b64: string): boolean {
  if (b64.length < 4 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return false
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  const totalBytes = (b64.length / 4) * 3 - padding
  const headChars = Math.min(b64.length, 48) - (Math.min(b64.length, 48) % 4)
  if (headChars < 4) return false
  let raw: string
  try {
    raw = atob(b64.slice(0, headChars))
  } catch {
    return false
  }
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  if (mime === 'png') {
    // 8-byte signature + 25-byte IHDR + >=12-byte IDAT + 12-byte IEND = 57 bytes minimum.
    if (bytes.length < 33 || totalBytes < 57) return false
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) return false
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (view.getUint32(8, false) !== 13) return false
    if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return false
    const w = view.getUint32(16, false), h = view.getUint32(20, false)
    if (!(w >= 1 && h >= 1 && w <= 65536 && h <= 65536)) return false
    const bitDepth = bytes[24], colorType = bytes[25], compression = bytes[26], filter = bytes[27], interlace = bytes[28]
    if (!isValidPngColorBitDepth(colorType, bitDepth) || compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1)) {
      return false
    }
    if (view.getUint32(29, false) !== pngCrc32(bytes, 12, 29)) return false
    const tailChars = Math.min(b64.length, 20)
    const tailStart = b64.length - (tailChars - (tailChars % 4))
    let tailRaw: string
    try {
      tailRaw = atob(b64.slice(tailStart))
    } catch {
      return false
    }
    if (tailRaw.length < PNG_IEND_CHUNK.length) return false
    const iendOffset = tailRaw.length - PNG_IEND_CHUNK.length
    for (let i = 0; i < PNG_IEND_CHUNK.length; i++) {
      if (tailRaw.charCodeAt(iendOffset + i) !== PNG_IEND_CHUNK[i]) return false
    }
    return true
  }
  if (mime === 'jpeg') {
    if (bytes.length < 6 || totalBytes < 12) return false
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return false
    const marker = bytes[3]
    // Reject empty/invalid standalone markers (0x00, TEM 0x01, RST0-7/SOI/EOI 0xD0-0xD9, fill 0xFF).
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9) || marker === 0xff) return false
    const segLen = (bytes[4] << 8) | bytes[5]
    return segLen >= 2 && 4 + segLen < totalBytes
  }
  if (mime === 'webp') {
    if (bytes.length < 20 || totalBytes < 20) return false
    if (
      bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
      bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50
    ) {
      return false
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const riffSize = view.getUint32(4, true)
    if (riffSize < 12 || 8 + riffSize > totalBytes) return false
    const fourCC = raw.slice(12, 16)
    const chunkSize = view.getUint32(16, true)
    if (12 + chunkSize > riffSize || 20 + chunkSize > totalBytes) return false
    if (fourCC === 'VP8X') {
      if (chunkSize !== 10 || bytes.length < 30 || bytes[21] !== 0 || bytes[22] !== 0 || bytes[23] !== 0) return false
      const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16))
      const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16))
      return w >= 1 && h >= 1 && w <= 65536 && h <= 65536
    }
    if (fourCC === 'VP8 ') {
      if (chunkSize < 10 || bytes.length < 30) return false
      return bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a
    }
    if (fourCC === 'VP8L') {
      return chunkSize >= 5 && bytes.length >= 25 && bytes[20] === 0x2f
    }
    return false
  }
  if (mime === 'gif') {
    // 6-byte header + 7-byte Logical Screen Descriptor = 13 bytes minimum, plus >= 1 trailer/block byte.
    if (bytes.length < 13 || totalBytes < 14) return false
    const header = raw.slice(0, 6)
    if (header !== 'GIF87a' && header !== 'GIF89a') return false
    const w = bytes[6] | (bytes[7] << 8)
    const h = bytes[8] | (bytes[9] << 8)
    if (w < 1 || h < 1) return false
    const packed = bytes[10]
    const gctBytes = (packed & 0x80) ? 3 * (1 << ((packed & 0x07) + 1)) : 0
    return 13 + gctBytes < totalBytes
  }
  return false
}

export function estimateSvgTextWidth(text: string, fontSize: number, letterSpacing: number): number {
  const safeFontSize = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 16
  const safeLetterSpacing = Number.isFinite(letterSpacing) ? letterSpacing : 0
  let units = 0, chars = 0
  for (const ch of text) {
    chars++
    const code = ch.codePointAt(0) || 0
    units += code > 0x2e7f ? 1 : ch === ' ' ? 0.35 : 0.62
  }
  const width = units * safeFontSize + Math.max(0, chars - 1) * safeLetterSpacing
  return Number.isFinite(width) ? Math.max(1, width) : 1
}
