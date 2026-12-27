import { apply, multiply } from './commands/affine'
import { tryInverse } from './geometry'
import type { DesignDocument, DesignNode, Matrix, Network, Paint, Point } from './model'
import { pathNetwork } from './path-network'

export type BrushDirection = 'forward' | 'backward'

export type VectorBrushLayer = {
  source: Network
  color: string
  opacity: number
}

export type BrushTiltSample = {
  position: number
  tiltX: number
  tiltY: number
}

export type VectorBrush = {
  source: Network
  mode: 'stretch' | 'scatter'
  direction?: BrushDirection
  width: number
  spacing: number
  seed: number
  rotation: number
  rotationVariance: number
  scaleVariance: number
  scatter: number
  followTangent: boolean
  sourceBounds?: [number, number, number, number]
  layers?: VectorBrushLayer[]
  tiltAngle?: number
  tiltScale?: number
  tiltSamples?: BrushTiltSample[]
}

export function defaultVectorBrush(source: Network): VectorBrush {
  return {
    source: structuredClone(source),
    mode: 'scatter',
    width: 16,
    spacing: 24,
    seed: 1,
    rotation: 0,
    rotationVariance: 0,
    scaleVariance: 0,
    scatter: 0,
    followTangent: true,
  }
}

function validateClosedNetwork(network: Network, requireClosed: boolean) {
  if (
    !network ||
    !Array.isArray(network.vertices) ||
    !Array.isArray(network.edges) ||
    network.vertices.length > 4096 ||
    network.edges.length > 4096 ||
    !['nonzero', 'evenodd'].includes(network.fillRule)
  ) {
    throw new Error('矢量笔刷网络超出范围')
  }
  const vertices = new Set<string>()
  const edges = new Set<string>()
  for (const p of network.vertices) {
    if (
      !p ||
      typeof p.id !== 'string' ||
      !p.id ||
      vertices.has(p.id) ||
      ![p.x, p.y].every(v => Number.isFinite(v) && Math.abs(v) <= 1e7)
    ) {
      throw new Error('矢量笔刷顶点无效')
    }
    vertices.add(p.id)
  }
  for (const e of network.edges) {
    if (
      !e ||
      typeof e.id !== 'string' ||
      !e.id ||
      edges.has(e.id) ||
      !vertices.has(e.from) ||
      !vertices.has(e.to) ||
      [e.c1, e.c2].some(p => p != null && ![p.x, p.y].every(v => Number.isFinite(v) && Math.abs(v) <= 1e7))
    ) {
      throw new Error('矢量笔刷边无效')
    }
    edges.add(e.id)
  }
  if (
    network.filledFaces !== undefined &&
    (!Array.isArray(network.filledFaces) ||
      network.filledFaces.length > 4096 ||
      network.filledFaces.some(f => !Array.isArray(f) || f.length > 4096 || f.some(e => !edges.has(e))))
  ) {
    throw new Error('矢量笔刷填充区域无效')
  }
  if (requireClosed) {
    if (!network.edges.length) throw new Error('矢量笔刷源图形必须为闭合轮廓')
    const degree = new Map<string, number>()
    for (const e of network.edges) {
      degree.set(e.from, (degree.get(e.from) ?? 0) + 1)
      degree.set(e.to, (degree.get(e.to) ?? 0) + 1)
    }
    if ([...degree.values()].some(d => d < 2 || d % 2 !== 0)) {
      throw new Error('矢量笔刷源图形必须为闭合轮廓')
    }
  }
}

const ALLOWED_BRUSH_KEYS = new Set([
  'source',
  'mode',
  'direction',
  'width',
  'spacing',
  'seed',
  'rotation',
  'rotationVariance',
  'scaleVariance',
  'scatter',
  'followTangent',
  'sourceBounds',
  'layers',
  'tiltAngle',
  'tiltScale',
  'tiltSamples',
])

export function validateVectorBrush(node: DesignNode) {
  const b = node.vectorBrush
  if (!b) throw new Error('矢量笔刷数据无效')
  if (node.kind !== 'vector' || !node.network || node.pathOffset || node.booleanOperation || node.children.length) {
    throw new Error('矢量笔刷需要独立矢量路径，不支持偏移或布尔结果')
  }
  if (
    Object.keys(b).some(k => !ALLOWED_BRUSH_KEYS.has(k)) ||
    !['stretch', 'scatter'].includes(b.mode) ||
    (b.direction !== undefined && b.direction !== 'forward' && b.direction !== 'backward') ||
    typeof b.followTangent !== 'boolean' ||
    !Number.isInteger(b.seed) ||
    b.seed < 0 ||
    b.seed > 4294967295
  ) {
    throw new Error('矢量笔刷模式或随机种子无效')
  }
  if (!['nonzero', 'evenodd'].includes(node.network.fillRule) || !['nonzero', 'evenodd'].includes(b.source?.fillRule ?? '')) {
    throw new Error('矢量笔刷填充规则无效')
  }
  const bounds: [number, number, number][] = [
    [b.width, 0.001, 10000],
    [b.spacing, 0.001, 1e7],
    [b.rotation, -Math.PI * 2, Math.PI * 2],
    [b.rotationVariance, 0, Math.PI * 2],
    [b.scaleVariance, 0, 0.99],
    [b.scatter, 0, 10000],
    [b.tiltAngle ?? 0, -Math.PI * 2, Math.PI * 2],
    [b.tiltScale ?? 0, -0.95, 2],
  ]
  if (bounds.some(([v, min, max]) => !Number.isFinite(v) || v < min || v > max)) {
    throw new Error('矢量笔刷参数超出范围')
  }
  if (b.sourceBounds !== undefined) {
    if (
      !Array.isArray(b.sourceBounds) ||
      b.sourceBounds.length !== 4 ||
      b.sourceBounds.some(v => !Number.isFinite(v) || Math.abs(v) > 1e7) ||
      b.sourceBounds[2] - b.sourceBounds[0] <= 1e-6 ||
      b.sourceBounds[3] - b.sourceBounds[1] <= 1e-6
    ) {
      throw new Error('矢量笔刷源边界无效')
    }
  }
  if (b.tiltSamples !== undefined) {
    if (!Array.isArray(b.tiltSamples) || b.tiltSamples.length > 512) {
      throw new Error('矢量笔刷倾角采样超出范围')
    }
    for (let i = 0; i < b.tiltSamples.length; i++) {
      const s = b.tiltSamples[i]
      if (
        !s ||
        typeof s !== 'object' ||
        Object.keys(s).some(k => !['position', 'tiltX', 'tiltY'].includes(k)) ||
        !Number.isFinite(s.position) ||
        s.position < 0 ||
        s.position > 1 ||
        !Number.isFinite(s.tiltX) ||
        Math.abs(s.tiltX) > 90 ||
        !Number.isFinite(s.tiltY) ||
        Math.abs(s.tiltY) > 90 ||
        (i > 0 && s.position - b.tiltSamples[i - 1].position < 1e-6)
      ) {
        throw new Error('矢量笔刷倾角采样无效')
      }
    }
  }
  if (b.layers !== undefined) {
    if (!Array.isArray(b.layers) || b.layers.length > 16) {
      throw new Error('矢量笔刷复合图层超出上限（最多 16 层）')
    }
    for (const layer of b.layers) {
      if (
        !layer ||
        typeof layer !== 'object' ||
        Object.keys(layer).some(k => !['source', 'color', 'opacity'].includes(k)) ||
        typeof layer.color !== 'string' ||
        !layer.color.trim() ||
        !Number.isFinite(layer.opacity) ||
        layer.opacity < 0 ||
        layer.opacity > 1
      ) {
        throw new Error('矢量笔刷复合图层属性无效')
      }
      validateClosedNetwork(layer.source, true)
    }
  }
  validateClosedNetwork(node.network, false)
  validateClosedNetwork(b.source, true)
}

function transformNetwork(net: Network, m: Matrix, prefix: string): Network {
  return {
    fillRule: net.fillRule,
    vertices: net.vertices.map(v => {
      const p = apply(m, { x: v.x, y: v.y })
      return { id: `${prefix}_${v.id}`, x: p.x, y: p.y }
    }),
    edges: net.edges.map(e => ({
      id: `${prefix}_${e.id}`,
      from: `${prefix}_${e.from}`,
      to: `${prefix}_${e.to}`,
      ...(e.c1 ? { c1: apply(m, e.c1) } : {}),
      ...(e.c2 ? { c2: apply(m, e.c2) } : {}),
    })),
    ...(net.filledFaces
      ? { filledFaces: net.filledFaces.map(f => f.map(eid => `${prefix}_${eid}`)) }
      : {}),
  }
}

function networkBounds(net: Network): [number, number, number, number] {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  const visit = (x: number, y: number) => {
    if (x < x0) x0 = x
    if (y < y0) y0 = y
    if (x > x1) x1 = x
    if (y > y1) y1 = y
  }
  for (const v of net.vertices) visit(v.x, v.y)
  for (const e of net.edges) {
    if (e.c1) visit(e.c1.x, e.c1.y)
    if (e.c2) visit(e.c2.x, e.c2.y)
  }
  return [x0, y0, x1, y1]
}

function hasValidBrushBounds(b: readonly [number, number, number, number]): boolean {
  return (
    b.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7) &&
    b[2] - b[0] > 1e-6 &&
    b[3] - b[1] > 1e-6
  )
}

function brushPolygonArea(poly: readonly Point[]): number {
  if (poly.length < 3) return 0
  let sum = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum) * 0.5
}

function clipBrushHalfPlane(
  polygon: readonly Point[],
  inside: (p: Point) => boolean,
  intersect: (a: Point, b: Point) => Point,
): Point[] {
  if (polygon.length === 0) return []
  const output: Point[] = []
  let prev = polygon[polygon.length - 1]
  let prevIn = inside(prev)
  for (const curr of polygon) {
    const currIn = inside(curr)
    if (currIn) {
      if (!prevIn) output.push(intersect(prev, curr))
      output.push(curr)
    } else if (prevIn) {
      output.push(intersect(prev, curr))
    }
    prev = curr
    prevIn = currIn
  }
  return output
}

function clipBrushPolygonToRect(
  polygon: readonly Point[],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Point[] {
  let poly = clipBrushHalfPlane(
    polygon,
    p => p.x >= x0,
    (a, b) => {
      const dx = b.x - a.x
      const t = Math.abs(dx) > 1e-12 ? (x0 - a.x) / dx : 0
      return { x: x0, y: a.y + (b.y - a.y) * t }
    },
  )
  poly = clipBrushHalfPlane(
    poly,
    p => p.x <= x1,
    (a, b) => {
      const dx = b.x - a.x
      const t = Math.abs(dx) > 1e-12 ? (x1 - a.x) / dx : 0
      return { x: x1, y: a.y + (b.y - a.y) * t }
    },
  )
  poly = clipBrushHalfPlane(
    poly,
    p => p.y >= y0,
    (a, b) => {
      const dy = b.y - a.y
      const t = Math.abs(dy) > 1e-12 ? (y0 - a.y) / dy : 0
      return { x: a.x + (b.x - a.x) * t, y: y0 }
    },
  )
  return clipBrushHalfPlane(
    poly,
    p => p.y <= y1,
    (a, b) => {
      const dy = b.y - a.y
      const t = Math.abs(dy) > 1e-12 ? (y1 - a.y) / dy : 0
      return { x: a.x + (b.x - a.x) * t, y: y1 }
    },
  )
}

function sampleCubicEdge(a: Point, c1: Point, c2: Point, d: Point, steps = 16): Point[] {
  const pts: Point[] = []
  for (let s = 1; s <= steps; s++) {
    const t = s / steps
    const u = 1 - t
    const u2 = u * u
    const t2 = t * t
    pts.push({
      x: u2 * u * a.x + 3 * u2 * t * c1.x + 3 * u * t2 * c2.x + t2 * t * d.x,
      y: u2 * u * a.y + 3 * u2 * t * c1.y + 3 * u * t2 * c2.y + t2 * t * d.y,
    })
  }
  return pts
}

function extractNetworkPolygons(net: Network): Point[][] {
  const vertexById = new Map(net.vertices.map(v => [v.id, v]))
  const incident = new Map<string, Array<{ edgeIndex: number; to: string; reverse: boolean }>>()
  for (const v of net.vertices) incident.set(v.id, [])
  for (let i = 0; i < net.edges.length; i++) {
    const e = net.edges[i]
    incident.get(e.from)?.push({ edgeIndex: i, to: e.to, reverse: false })
    if (e.to !== e.from) {
      incident.get(e.to)?.push({ edgeIndex: i, to: e.from, reverse: true })
    }
  }
  const used = new Uint8Array(net.edges.length)
  const polys: Point[][] = []
  for (let start = 0; start < net.edges.length; start++) {
    if (used[start]) continue
    const firstEdge = net.edges[start]
    const startId = firstEdge.from
    const poly: Point[] = []
    let curId = startId
    let nextChoice: { edgeIndex: number; to: string; reverse: boolean } | undefined = {
      edgeIndex: start,
      to: firstEdge.to,
      reverse: false,
    }
    let guard = 0
    while (nextChoice && guard++ <= net.edges.length) {
      used[nextChoice.edgeIndex] = 1
      const e = net.edges[nextChoice.edgeIndex]
      const pFrom = vertexById.get(curId)
      const pTo = vertexById.get(nextChoice.to)
      if (!pFrom || !pTo) break
      if (e.c1 || e.c2) {
        const c1 = nextChoice.reverse ? (e.c2 ?? pFrom) : (e.c1 ?? pFrom)
        const c2 = nextChoice.reverse ? (e.c1 ?? pTo) : (e.c2 ?? pTo)
        poly.push(...sampleCubicEdge(pFrom, c1, c2, pTo))
      } else {
        poly.push({ x: pTo.x, y: pTo.y })
      }
      curId = nextChoice.to
      if (curId === startId) break
      const list = incident.get(curId)
      nextChoice = list?.find(item => !used[item.edgeIndex])
    }
    if (poly.length >= 3) polys.push(poly)
  }
  return polys
}

type BrushClipRect = { rel: Matrix; inv: Matrix; width: number; height: number }

function networkInsideClipRects(net: Network, clipStack: readonly BrushClipRect[]): boolean {
  const insideOne = (p: Point, clip: BrushClipRect): boolean => {
    const local = apply(clip.inv, p)
    return local.x >= -1e-6 && local.y >= -1e-6 && local.x <= clip.width + 1e-6 && local.y <= clip.height + 1e-6
  }
  for (const clip of clipStack) {
    for (const v of net.vertices) {
      if (!insideOne(v, clip)) return false
    }
    for (const e of net.edges) {
      if (e.c1 && !insideOne(e.c1, clip)) return false
      if (e.c2 && !insideOne(e.c2, clip)) return false
    }
  }
  return true
}

function polygonsToNetwork(
  polys: readonly (readonly Point[])[],
  fillRule: Network['fillRule'],
  prefix: string,
): Network | undefined {
  const vertices: Network['vertices'] = []
  const edges: Network['edges'] = []
  let contourIndex = 0
  for (const raw of polys) {
    const deduped: Point[] = []
    for (const pt of raw) {
      const prev = deduped[deduped.length - 1]
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1e-6) {
        deduped.push(pt)
      }
    }
    if (deduped.length > 1) {
      const first = deduped[0]
      const last = deduped[deduped.length - 1]
      if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-6) deduped.pop()
    }
    if (deduped.length < 3 || brushPolygonArea(deduped) <= 1e-6) continue
    const base = `${prefix}_c${contourIndex++}`
    const startIdx = vertices.length
    for (let i = 0; i < deduped.length; i++) {
      vertices.push({ id: `${base}_v${i}`, x: deduped[i].x, y: deduped[i].y })
    }
    for (let i = 0; i < deduped.length; i++) {
      const from = vertices[startIdx + i].id
      const to = vertices[startIdx + ((i + 1) % deduped.length)].id
      edges.push({ id: `${base}_e${i}`, from, to })
    }
  }
  if (!vertices.length || !edges.length) return undefined
  return { vertices, edges, fillRule }
}

function clipNetworkToFrames(
  net: Network,
  clipStack: readonly BrushClipRect[],
  prefix: string,
): Network | undefined {
  if (!clipStack.length || networkInsideClipRects(net, clipStack)) {
    return isClosedBrushNetwork(net) ? net : undefined
  }
  let polys = extractNetworkPolygons(net)
  for (const clip of clipStack) {
    const nextPolys: Point[][] = []
    for (const poly of polys) {
      const localPoly = poly.map(p => apply(clip.inv, p))
      const clipped = clipBrushPolygonToRect(localPoly, 0, 0, clip.width, clip.height)
      if (clipped.length >= 3 && brushPolygonArea(clipped) > 1e-6) {
        nextPolys.push(clipped.map(p => apply(clip.rel, p)))
      }
    }
    polys = nextPolys
    if (!polys.length) return undefined
  }
  const rebuilt = polygonsToNetwork(polys, net.fillRule, prefix)
  return isClosedBrushNetwork(rebuilt) ? rebuilt : undefined
}

export function isClosedBrushNetwork(network: Network | undefined): boolean {
  if (!network) return false
  try {
    validateClosedNetwork(network, true)
  } catch {
    return false
  }
  if (!hasValidBrushBounds(networkBounds(network))) return false
  const hasCurves = network.edges.some(e => e.c1 != null || e.c2 != null)
  if (!hasCurves) {
    const polys = extractNetworkPolygons(network)
    if (!polys.some(poly => brushPolygonArea(poly) > 1e-9)) return false
  }
  return true
}

const ELLIPSE_BRUSH_KAPPA = (4 / 3) * Math.tan(Math.PI / 8)

function isBrushPrimitiveKind(kind: DesignNode['kind']): kind is 'rectangle' | 'ellipse' | 'polygon' | 'star' {
  return kind === 'rectangle' || kind === 'ellipse' || kind === 'polygon' || kind === 'star'
}

function isTransparentBrushColor(color: string): boolean {
  const c = color.trim().toLowerCase()
  if (!c || c === 'transparent') return true
  if (/^#[0-9a-f]{8}$/.test(c) && c.endsWith('00')) return true
  if (/^#[0-9a-f]{4}$/.test(c) && c.endsWith('0')) return true
  const fnAlpha = /(?:rgba|hsla)\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)$/.exec(c)
  if (fnAlpha && Number(fnAlpha[1]) <= 0) return true
  const slashAlpha = /\/\s*([0-9.]+)(%?)\s*\)$/.exec(c)
  if (slashAlpha && Number(slashAlpha[1]) <= 0) return true
  return false
}

/** Extract a representative solid CSS color from any visible fill paint,
 * preserving primary gradient/mesh stop colors instead of falling back to the
 * stale solid `fill.color` field (often `#ffffff`). */
export function extractBrushFillColor(fill: Paint): string {
  if (
    (fill.kind === 'linear' || fill.kind === 'radial' || fill.kind === 'angular' || fill.kind === 'diamond') &&
    Array.isArray(fill.stops) &&
    fill.stops.length > 0
  ) {
    const ordered = fill.stops
      .map((stop, index) => ({ stop, index }))
      .filter(({ stop }) => typeof stop?.color === 'string' && stop.color.trim().length > 0)
      .sort((a, b) => {
        const oa = Number.isFinite(a.stop.offset) ? a.stop.offset : 0
        const ob = Number.isFinite(b.stop.offset) ? b.stop.offset : 0
        return oa !== ob ? oa - ob : a.index - b.index
      })
    const opaque = ordered.find(({ stop }) => !isTransparentBrushColor(stop.color))
    if (opaque) return opaque.stop.color.trim()
    if (ordered[0]) return ordered[0].stop.color.trim()
  }
  if (fill.kind === 'mesh' && Array.isArray(fill.mesh?.points) && fill.mesh.points.length > 0) {
    const valid = fill.mesh.points.filter(pt => typeof pt?.color === 'string' && pt.color.trim().length > 0)
    const opaque = valid.find(pt => !isTransparentBrushColor(pt.color))
    if (opaque) return opaque.color.trim()
    if (valid[0]) return valid[0].color.trim()
  }
  return fill.color?.trim() || '#000000'
}

function closedPolygonNetwork(points: readonly { x: number; y: number }[], prefix: string): Network | undefined {
  if (points.length < 3) return undefined
  const vertices = points.map((pt, i) => ({ id: `${prefix}v${i}`, x: pt.x, y: pt.y }))
  const edges = vertices.map((v, i) => ({
    id: `${prefix}e${i}`,
    from: v.id,
    to: vertices[(i + 1) % vertices.length].id,
  }))
  return { vertices, edges, fillRule: 'nonzero' }
}

function trySvgPathFill(
  n: DesignNode,
  nodeSvgPaths: (n: DesignNode) => { fill: string } | null,
): Network | undefined {
  try {
    const paths = nodeSvgPaths(n)
    if (!paths?.fill) return undefined
    const net = pathNetwork(paths.fill)
    if (n.vectorGeometry?.fillRule === 'evenodd') net.fillRule = 'evenodd'
    return isClosedBrushNetwork(net) ? net : undefined
  } catch {
    return undefined
  }
}

function vectorGeometryBrushNetwork(n: DesignNode): Network | undefined {
  const geom = n.vectorGeometry
  if (!geom || !Array.isArray(geom.fill) || !geom.fill.length) return undefined
  const parts: string[] = []
  for (const cmd of geom.fill) {
    if (cmd === 'close') parts.push('Z')
    else if ('move' in cmd) parts.push(`M${cmd.move[0]} ${cmd.move[1]}`)
    else if ('line' in cmd) parts.push(`L${cmd.line[0]} ${cmd.line[1]}`)
    else if ('quad' in cmd) parts.push(`Q${cmd.quad[0]} ${cmd.quad[1]} ${cmd.quad[2]} ${cmd.quad[3]}`)
    else if ('cubic' in cmd) parts.push(`C${cmd.cubic[0]} ${cmd.cubic[1]} ${cmd.cubic[2]} ${cmd.cubic[3]} ${cmd.cubic[4]} ${cmd.cubic[5]}`)
  }
  if (!parts.length) return undefined
  try {
    const net = pathNetwork(parts.join(' '))
    net.fillRule = geom.fillRule === 'evenodd' ? 'evenodd' : 'nonzero'
    return isClosedBrushNetwork(net) ? net : undefined
  } catch {
    return undefined
  }
}

function frameIncludesBackgroundFill(doc: DesignDocument, n: DesignNode): boolean {
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    | Record<string, { bindings?: Record<string, unknown> }>
    | undefined
  const raw = n.bindings?.sketchOmitFrameFillInExport ?? metadata?.[n.id]?.bindings?.sketchOmitFrameFillInExport
  if (raw === 'true') return false
  if (raw === 'false') return true
  return !n.graphic
}

function frameBackgroundFills(doc: DesignDocument, n: DesignNode): Paint[] {
  if (n.kind !== 'frame' || !n.visible || !(n.opacity > 0)) return []
  if (!Number.isFinite(n.width) || !Number.isFinite(n.height) || n.width <= 0 || n.height <= 0) return []
  if (!frameIncludesBackgroundFill(doc, n)) return []
  return n.fills.filter(f => f.visible !== false && f.opacity > 0)
}

function frameBackgroundBrushNetwork(
  n: DesignNode,
  nodeSvgPaths?: (n: DesignNode) => { fill: string } | null,
): Network | undefined {
  const w = n.width
  const h = n.height
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return undefined
  const hasCorners = !!n.autoCorners || !!n.cornerRadius || (Array.isArray(n.radii) && n.radii.some(r => r > 0))
  if (hasCorners && nodeSvgPaths) {
    const fromSvg = trySvgPathFill(n, nodeSvgPaths)
    if (fromSvg) return fromSvg
  }
  return closedPolygonNetwork(
    [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }],
    'f_',
  )
}

function primitiveBrushNetwork(
  n: DesignNode,
  nodeSvgPaths?: (n: DesignNode) => { fill: string } | null,
): Network | undefined {
  if (n.network) return structuredClone(n.network)
  if (nodeSvgPaths) {
    const fromSvg = trySvgPathFill(n, nodeSvgPaths)
    if (fromSvg) return fromSvg
  }
  if (n.vectorGeometry) {
    const fromGeom = vectorGeometryBrushNetwork(n)
    if (fromGeom) return fromGeom
  }
  if (!isBrushPrimitiveKind(n.kind)) return undefined
  const w = n.width, h = n.height
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return undefined
  if (n.kind === 'rectangle') {
    return closedPolygonNetwork(
      [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }],
      'r_',
    )
  }
  if (n.kind === 'ellipse') {
    const rx = w / 2, ry = h / 2
    const kx = rx * ELLIPSE_BRUSH_KAPPA, ky = ry * ELLIPSE_BRUSH_KAPPA
    return {
      fillRule: 'nonzero',
      vertices: [
        { id: 'e_v0', x: w, y: ry },
        { id: 'e_v1', x: rx, y: h },
        { id: 'e_v2', x: 0, y: ry },
        { id: 'e_v3', x: rx, y: 0 },
      ],
      edges: [
        { id: 'e_e0', from: 'e_v0', to: 'e_v1', c1: { x: w, y: ry + ky }, c2: { x: rx + kx, y: h } },
        { id: 'e_e1', from: 'e_v1', to: 'e_v2', c1: { x: rx - kx, y: h }, c2: { x: 0, y: ry + ky } },
        { id: 'e_e2', from: 'e_v2', to: 'e_v3', c1: { x: 0, y: ry - ky }, c2: { x: rx - kx, y: 0 } },
        { id: 'e_e3', from: 'e_v3', to: 'e_v0', c1: { x: rx + kx, y: 0 }, c2: { x: w, y: ry - ky } },
      ],
    }
  }
  const sides = Math.max(3, Math.round(Number.isFinite(n.points) ? n.points : n.kind === 'star' ? 5 : 3))
  const innerRadius = n.kind === 'star'
    ? (Number.isFinite(n.innerRadius) ? Math.max(0.01, Math.min(0.99, n.innerRadius)) : (3 - Math.sqrt(5)) / 2)
    : undefined
  const vertexCount = innerRadius === undefined ? sides : sides * 2
  const pts = Array.from({ length: vertexCount }, (_, index) => {
    const radius = index % 2 ? (innerRadius ?? 1) : 1
    const angle = (index * Math.PI * 2) / vertexCount - Math.PI / 2
    return {
      x: w / 2 + Math.cos(angle) * (w / 2) * radius,
      y: h / 2 + Math.sin(angle) * (h / 2) * radius,
    }
  })
  return closedPolygonNetwork(pts, n.kind === 'star' ? 's_' : 'p_')
}

const BRUSH_IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

function collectCompoundBrushLayers(
  doc: DesignDocument,
  root: DesignNode,
  nodeSvgPaths: ((n: DesignNode) => { fill: string } | null) | undefined,
  selfId: string | undefined,
  maxLayers: number,
): VectorBrushLayer[] {
  const rootOpacity = Math.max(0, Math.min(1, Number.isFinite(root.opacity) ? root.opacity : 0))
  if (!root.visible || !(rootOpacity > 0) || root.id === selfId) return []
  const layers: VectorBrushLayer[] = []
  const seen = new Set<string>([root.id])

  const pushPaints = (
    localNet: Network,
    relMatrix: Matrix,
    fills: readonly Paint[],
    effectiveOpacity: number,
    clipStack: readonly BrushClipRect[],
  ) => {
    let baseClipped: Network | undefined
    for (const fill of fills) {
      if (layers.length >= maxLayers) break
      const layerOpacity = Math.max(0, Math.min(1, fill.opacity * effectiveOpacity))
      if (!(layerOpacity > 0)) continue
      const prefix = `l${layers.length}`
      if (!baseClipped) {
        const mapped = transformNetwork(localNet, relMatrix, prefix)
        baseClipped = clipNetworkToFrames(mapped, clipStack, prefix)
        if (!baseClipped) return
        layers.push({
          source: baseClipped,
          color: extractBrushFillColor(fill),
          opacity: layerOpacity,
        })
      } else {
        layers.push({
          source: transformNetwork(baseClipped, BRUSH_IDENTITY, prefix),
          color: extractBrushFillColor(fill),
          opacity: layerOpacity,
        })
      }
    }
  }

  const pushFrameBackground = (
    frame: DesignNode,
    relMatrix: Matrix,
    effectiveOpacity: number,
    clipStack: readonly BrushClipRect[],
  ) => {
    if (layers.length >= maxLayers) return
    const bgFills = frameBackgroundFills(doc, frame)
    if (!bgFills.length) return
    const localNet = frameBackgroundBrushNetwork(frame, nodeSvgPaths)
    if (!isClosedBrushNetwork(localNet) || !localNet) return
    pushPaints(localNet, relMatrix, bgFills, effectiveOpacity, clipStack)
  }

  const collect = (
    id: string,
    depth: number,
    parentRel: Matrix,
    parentOpacity: number,
    clipStack: readonly BrushClipRect[],
  ) => {
    if (depth > 16 || layers.length >= maxLayers || id === selfId || seen.has(id)) return
    seen.add(id)
    const n = doc.nodes[id]
    if (!n || !n.visible) return
    const effectiveOpacity = parentOpacity * Math.max(0, Math.min(1, Number.isFinite(n.opacity) ? n.opacity : 0))
    if (!(effectiveOpacity > 0)) return
    const relMatrix = multiply(parentRel, n.transform)
    if (n.kind === 'group' || n.kind === 'frame') {
      if (n.kind === 'frame') {
        pushFrameBackground(n, relMatrix, effectiveOpacity, clipStack)
        let nextClips = clipStack
        if (n.clip) {
          if (!Number.isFinite(n.width) || !Number.isFinite(n.height) || n.width <= 0 || n.height <= 0) return
          const inv = tryInverse(relMatrix)
          if (!inv) return
          nextClips = [...clipStack, { rel: relMatrix, inv, width: n.width, height: n.height }]
        }
        for (const cid of n.children) collect(cid, depth + 1, relMatrix, effectiveOpacity, nextClips)
      } else {
        for (const cid of n.children) collect(cid, depth + 1, relMatrix, effectiveOpacity, clipStack)
      }
      return
    }
    if (n.kind === 'vector' && n.vectorBrush) return
    const visibleFills = n.fills.filter(f => f.visible !== false && f.opacity > 0)
    if (!visibleFills.length) return
    const localNet = primitiveBrushNetwork(n, nodeSvgPaths)
    if (!isClosedBrushNetwork(localNet) || !localNet) return
    pushPaints(localNet, relMatrix, visibleFills, effectiveOpacity, clipStack)
  }

  let rootClips: readonly BrushClipRect[] = []
  if (root.kind === 'frame') {
    pushFrameBackground(root, BRUSH_IDENTITY, rootOpacity, [])
    if (root.clip) {
      if (!Number.isFinite(root.width) || !Number.isFinite(root.height) || root.width <= 0 || root.height <= 0) {
        return layers
      }
      rootClips = [{ rel: BRUSH_IDENTITY, inv: BRUSH_IDENTITY, width: root.width, height: root.height }]
    }
  }
  for (const cid of root.children) collect(cid, 0, BRUSH_IDENTITY, rootOpacity, rootClips)
  return layers
}

export function isCompoundBrushCandidate(
  doc: DesignDocument,
  n: DesignNode,
  selfId: string,
  nodeSvgPaths?: (n: DesignNode) => { fill: string } | null,
): boolean {
  if (n.id === selfId || !n.visible || !(n.opacity > 0)) return false
  if (
    n.kind === 'vector' &&
    !n.vectorBrush &&
    n.fills.some(f => f.visible !== false && f.opacity > 0) &&
    isClosedBrushNetwork(primitiveBrushNetwork(n, nodeSvgPaths))
  ) {
    return true
  }
  if (
    isBrushPrimitiveKind(n.kind) &&
    n.width > 0 &&
    n.height > 0 &&
    n.fills.some(f => f.visible !== false && f.opacity > 0) &&
    isClosedBrushNetwork(primitiveBrushNetwork(n, nodeSvgPaths))
  ) {
    return true
  }
  if (n.kind === 'group' || n.kind === 'frame') {
    return collectCompoundBrushLayers(doc, n, nodeSvgPaths, selfId, 1).length > 0
  }
  return false
}

export function extractBrushSourcePayload(
  doc: DesignDocument,
  sourceNodeId: string,
  nodeSvgPaths?: (n: DesignNode) => { fill: string } | null,
  selfId?: string,
): { source: Network; sourceBounds?: [number, number, number, number]; layers?: VectorBrushLayer[] } {
  const root = doc.nodes[sourceNodeId]
  if (!root) throw new Error('源图形已不存在')
  if (selfId !== undefined && root.id === selfId) {
    throw new Error('矢量笔刷源图形不能引用自身')
  }
  if (root.kind === 'vector') {
    if (root.vectorBrush) throw new Error('矢量笔刷源图形不能引用已有矢量笔刷')
    if (!root.visible || !(root.opacity > 0)) throw new Error('矢量笔刷源图形不可见')
    const vectorNet = primitiveBrushNetwork(root, nodeSvgPaths)
    if (!vectorNet) throw new Error('矢量笔刷源图形必须为闭合轮廓')
    validateClosedNetwork(vectorNet, true)
    if (!isClosedBrushNetwork(vectorNet)) throw new Error('矢量笔刷源边界无效')
    return { source: vectorNet }
  }
  if (isBrushPrimitiveKind(root.kind)) {
    if (!root.visible || !(root.opacity > 0)) throw new Error('矢量笔刷源图形不可见')
    const primitiveNet = primitiveBrushNetwork(root, nodeSvgPaths)
    if (!primitiveNet) throw new Error('矢量笔刷源图形必须为闭合轮廓')
    validateClosedNetwork(primitiveNet, true)
    if (!isClosedBrushNetwork(primitiveNet)) throw new Error('矢量笔刷源边界无效')
    return { source: primitiveNet }
  }
  if (root.kind !== 'group' && root.kind !== 'frame') {
    throw new Error('请选择闭合矢量、基础图形或包含多色子图层的编组/画板作为笔刷源')
  }

  const layers = collectCompoundBrushLayers(doc, root, nodeSvgPaths, selfId, 16)
  if (!layers.length) {
    throw new Error('编组内未找到闭合填充图形子图层')
  }
  let ux0 = Infinity
  let uy0 = Infinity
  let ux1 = -Infinity
  let uy1 = -Infinity
  for (const layer of layers) {
    const [x0, y0, x1, y1] = networkBounds(layer.source)
    ux0 = Math.min(ux0, x0)
    uy0 = Math.min(uy0, y0)
    ux1 = Math.max(ux1, x1)
    uy1 = Math.max(uy1, y1)
  }
  const sourceBounds: [number, number, number, number] = [ux0, uy0, ux1, uy1]
  if (!hasValidBrushBounds(sourceBounds)) {
    throw new Error('矢量笔刷源边界无效')
  }
  return {
    source: structuredClone(layers[0].source),
    sourceBounds,
    layers,
  }
}
