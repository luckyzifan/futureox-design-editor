import { projectedIds, projectedNode } from './immutable-document'
import { pathNetwork } from './path-network'
import { multiply, apply, boxPoints, bounds, unionBounds } from './commands/affine'
import { maximumStrokeWidth } from './stroke-profile'
import { kernelBounds, kernelGeometryNetwork, kernelHit, kernelSpatialDocument, kernelSvgPaths } from './kernel/picking'
import { documentTransition } from './document-patch'
import { hasSketchSmartLayout } from './page-edit-scope'
import { isActiveSiblingMask } from './mask-crop'
import {
  type Point,
  type Matrix,
  type Bounds,
  type DesignDocument,
  type DesignNode,
  type Network,
  type Edge,
  identity,
  uid,
} from './model'
export const EPS = 1e-7
export const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y })
export const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
export const scale = (a: Point, k: number): Point => ({ x: a.x * k, y: a.y * k })
export const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x
export const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
export const lerp = (a: Point, b: Point, t: number) => add(a, scale(sub(b, a), t))
export { multiply, inverse, tryInverse, apply, translate, rotate, around, matrixString, boxPoints, bounds, unionBounds } from './commands/affine'
/** Keep connector endpoint writeback inside the kernel's admitted world range. */
export function clampConnectorPoint(point: Point): Point | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  return {
    x: Math.max(-1e7, Math.min(1e7, point.x)),
    y: Math.max(-1e7, Math.min(1e7, point.y)),
  }
}
export const intersects = (a: Bounds, b: Bounds) =>
  a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y
export function intersectBounds(a: Bounds, b: Bounds): Bounds | null {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (!(right > x) || !(bottom > y)) return null
  return { x, y, width: right - x, height: bottom - y }
}
export function cubicAt(a: Point, b: Point, c: Point, d: Point, t: number): Point {
  const s = 1 - t
  return {
    x: s * s * s * a.x + 3 * s * s * t * b.x + 3 * s * t * t * c.x + t * t * t * d.x,
    y: s * s * s * a.y + 3 * s * s * t * b.y + 3 * s * t * t * c.y + t * t * t * d.y,
  }
}
export const contains = (b: Bounds, p: Point) =>
  p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height
export const polygonD = (points: Point[], closed = true) =>
  points.length ? `M${points.map((p) => `${p.x},${p.y}`).join(' L')}${closed ? ' Z' : ''}` : ''
export const area = (ps: Point[]) =>
  ps.reduce((s, p, i) => s + cross(p, ps[(i + 1) % ps.length]), 0) / 2
export function pointInContours(
  p: Point,
  contours: Point[][],
  rule: 'evenodd' | 'nonzero' = 'evenodd',
): boolean {
  let winding = 0
  for (const ps of contours)
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i],
        b = ps[(i + 1) % ps.length]
      if (a.y <= p.y && b.y > p.y &&
          (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) winding++
      else if (a.y > p.y && b.y <= p.y &&
          (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) < 0) winding--
    }
  return rule === 'evenodd' ? Math.abs(winding) % 2 === 1 : winding !== 0
}
export function segmentDistance(p: Point, a: Point, b: Point): number {
  const vx = b.x - a.x, vy = b.y - a.y
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / (vx * vx + vy * vy || 1)))
  const lx = a.x + vx * t, ly = a.y + vy * t
  return Math.hypot(p.x - lx, p.y - ly)
}
export function flattenCubic(
  a: Point,
  b: Point,
  c: Point,
  d: Point,
  tolerance = 0.2,
  depth = 0,
): Point[] {
  if (depth >= 14 || Math.max(segmentDistance(b, a, d), segmentDistance(c, a, d)) <= tolerance)
    return [a, d]
  const ab = lerp(a, b, 0.5),
    bc = lerp(b, c, 0.5),
    cd = lerp(c, d, 0.5),
    abc = lerp(ab, bc, 0.5),
    bcd = lerp(bc, cd, 0.5),
    mid = lerp(abc, bcd, 0.5)
  return [
    ...flattenCubic(a, ab, abc, mid, tolerance, depth + 1).slice(0, -1),
    ...flattenCubic(mid, bcd, cd, d, tolerance, depth + 1),
  ]
}
export type Walk = { edges: { edge: Edge; reverse: boolean }[]; closed: boolean }
export function networkWalks(g: Network): Walk[] {
  const vertices = new Map(g.vertices.map((v) => [v.id, v]))
  const incident = new Map<string, { edge: Edge; reverse: boolean }[]>()
  for (const e of g.edges) {
    if (!vertices.has(e.from) || !vertices.has(e.to)) continue
    for (const [id, reverse] of [
      [e.from, false],
      [e.to, true],
    ] as const) {
      const list = incident.get(id) || []
      list.push({ edge: e, reverse })
      incident.set(id, list)
    }
  }
  const angle = (h: { edge: Edge; reverse: boolean }) => {
    const e = h.edge
    const a = vertices.get(h.reverse ? e.to : e.from)!
    const b = (h.reverse ? e.c2 : e.c1) || vertices.get(h.reverse ? e.from : e.to)!
    return Math.atan2(b.y - a.y, b.x - a.x)
  }
  for (const list of incident.values()) list.sort((a, b) => angle(a) - angle(b))
  const visited = new Set<string>()
  const result: Walk[] = []
  for (const edge of g.edges)
    for (const reverse of [false, true]) {
      let h = { edge, reverse }
      const first = `${edge.id}:${reverse}`
      if (visited.has(first)) continue
      const walk: Walk = { edges: [], closed: false }
      for (let count = 0; count <= g.edges.length * 2; count++) {
        const key = `${h.edge.id}:${h.reverse}`
        if (visited.has(key)) {
          walk.closed = key === first
          break
        }
        visited.add(key)
        walk.edges.push(h)
        const end = h.reverse ? h.edge.from : h.edge.to
        const next = incident.get(end)!
        const i = next.findIndex((v) => v.edge.id === h.edge.id && v.reverse !== h.reverse)
        h = next[(i - 1 + next.length) % next.length]
      }
      if (walk.closed) {
        const ps = walkPoints(g, walk)
        const degree2 = walk.edges.every(
          (h) => incident.get(h.edge.from)?.length === 2 && incident.get(h.edge.to)?.length === 2,
        )
        if (
          area(ps) > EPS ||
          (degree2 &&
            Math.abs(area(ps)) <= EPS &&
            !result.some((w) => w.edges.some((h) => h.edge.id === edge.id)))
        )
          result.push(walk)
      }
    }
  return result
}
/** One id-to-vertex map per network traversal; callers that only have the
 * network can omit it for a single edge. */
export type VertexIndex = ReadonlyMap<string, { id: string; x: number; y: number }>
export function vertexIndex(g: Network): VertexIndex {
  return new Map(g.vertices.map((v) => [v.id, v]))
}
export function edgePoints(g: Network, e: Edge, reverse = false, tolerance = 0.2, vertices?: VertexIndex): Point[] {
  const a = vertices ? vertices.get(e.from) : g.vertices.find(v => v.id === e.from)
  const d = vertices ? vertices.get(e.to) : g.vertices.find(v => v.id === e.to)
  if (!a || !d) return []
  const ps = e.c1 || e.c2 ? flattenCubic(a, e.c1 || a, e.c2 || d, d, tolerance) : [a, d]
  return reverse ? ps.reverse() : ps
}
export function walkPoints(g: Network, w: Walk, vertices?: VertexIndex): Point[] {
  const index = vertices ?? vertexIndex(g)
  return w.edges.flatMap((h) => edgePoints(g, h.edge, h.reverse, 0.2, index).slice(0, -1))
}
export function edgeD(g: Network, e: Edge, reverse = false, move = true, vertices?: VertexIndex): string {
  const from = reverse ? e.to : e.from, to = reverse ? e.from : e.to
  const a = vertices ? vertices.get(from) : g.vertices.find(v => v.id === from)
  const d = vertices ? vertices.get(to) : g.vertices.find(v => v.id === to)
  if (!a || !d) return ''
  const c1 = (reverse ? e.c2 : e.c1) || a,
    c2 = (reverse ? e.c1 : e.c2) || d
  return `${move ? `M${a.x},${a.y} ` : ''}${e.c1 || e.c2 ? `C${c1.x},${c1.y} ${c2.x},${c2.y} ${d.x},${d.y}` : `L${d.x},${d.y}`} `
}
export function strokeWalks(g: Network): Walk[] {
  const incident = new Map<string, Edge[]>()
  for (const edge of g.edges)
    for (const id of [edge.from, edge.to]) {
      const es = incident.get(id) || []
      es.push(edge)
      incident.set(id, es)
    }
  const used = new Set<string>(),
    result: Walk[] = []
  const walk = (edge: Edge, start: string) => {
    const edges: Walk['edges'] = []
    let current = edge,
      at = start
    while (!used.has(current.id)) {
      used.add(current.id)
      const reverse = current.to === at
      edges.push({ edge: current, reverse })
      at = reverse ? current.from : current.to
      const next = (incident.get(at) || []).filter((e) => !used.has(e.id))
      if (at === start || incident.get(at)?.length !== 2 || !next.length) break
      current = next[0]
    }
    result.push({ edges, closed: at === start })
  }
  for (const [id, es] of incident)
    if (es.length !== 2) for (const edge of es) if (!used.has(edge.id)) walk(edge, id)
  for (const edge of g.edges) if (!used.has(edge.id)) walk(edge, edge.from)
  return result
}
function filledWalks(g:Network) {
  if (g.filledFaces === undefined) return networkWalks(g)
  const faces = g.filledFaces.map(face => new Set(face))
  return networkWalks(g).filter(w => {
    const ids = new Set(w.edges.map(h => h.edge.id))
    return faces.some(face => face.size === ids.size && [...ids].every(id => face.has(id)))
  })
}
export function networkD(g: Network, fill = false): string {
  const vertices = vertexIndex(g)
  return fill
    ? filledWalks(g)
        .map((w) => w.edges.map((h, i) => edgeD(g, h.edge, h.reverse, i === 0, vertices)).join('') + 'Z')
        .join(' ')
    : strokeWalks(g)
        .map(
          (w) =>
            w.edges.map((h, i) => edgeD(g, h.edge, h.reverse, i === 0, vertices)).join('') +
            (w.closed ? 'Z' : ''),
        )
        .join(' ')
}
export function regularShapePoints(width: number, height: number, points: number, innerRadius?: number): Point[] {
  const vertexCount = innerRadius === undefined ? points : points * 2
  return Array.from({ length: vertexCount }, (_, index) => {
    const radius = index % 2 ? innerRadius ?? 1 : 1
    const angle = index * Math.PI * 2 / vertexCount - Math.PI / 2
    return { x: width / 2 + Math.cos(angle) * width / 2 * radius,
      y: height / 2 + Math.sin(angle) * height / 2 * radius }
  })
}

/** Count handle anchor for a polygon or star: the first authored point
 * clockwise from the top. The top point belongs to the corner-radius handle,
 * so the count handle never shares it. Both anchors sit on the contour, which
 * keeps the selected layer hovered while the pointer walks to them. */
export function regularShapeCountHandlePoint(
  width: number, height: number, points: number, kind: 'polygon' | 'star', innerRadius = 0,
): Point {
  const vertices = regularShapePoints(width, height, points, kind === 'star' ? innerRadius : undefined)
  const index = Math.min(vertices.length - 1, kind === 'star' ? 2 : 1)
  return vertices[index] ?? { x: width / 2, y: 0 }
}

/** Largest authored polygon/star corner radius that still changes at least one
 * vertex in `authoring_shapes::rounded_polygon_with`: each vertex's fillet
 * tangent runs `radius * (1 + smoothing) / tan(halfAngle)` along each incident
 * edge, capped independently at half its shorter incident edge. On non-uniform
 * shapes (e.g., a 240×65 triangle), sharper corners saturate earlier while
 * wider corners keep rounding up to the largest vertex limit; past that maximum
 * every vertex is saturated and further drag would create a dead zone. */
export function regularShapeCornerRadiusLimit(
  width: number, height: number, points: number, kind: 'polygon' | 'star', innerRadius = 0, smoothing = 0,
): number {
  const vertices = regularShapePoints(width, height, points, kind === 'star' ? innerRadius : undefined)
  if (vertices.length < 3) return 0
  const spread = 1 + Math.max(0, Math.min(1, Number.isFinite(smoothing) ? smoothing : 0))
  let limit = 0
  for (let index = 0; index < vertices.length; index++) {
    const at = vertices[index]
    const before = vertices[(index + vertices.length - 1) % vertices.length]
    const after = vertices[(index + 1) % vertices.length]
    const l1 = Math.hypot(before.x - at.x, before.y - at.y)
    const l2 = Math.hypot(after.x - at.x, after.y - at.y)
    if (!(l1 > 1e-12) || !(l2 > 1e-12)) continue
    const u = { x: (before.x - at.x) / l1, y: (before.y - at.y) / l1 }
    const v = { x: (after.x - at.x) / l2, y: (after.y - at.y) / l2 }
    const cosine = Math.max(-1, Math.min(1, u.x * v.x + u.y * v.y))
    const half = Math.acos(cosine) / 2
    const tangent = Math.tan(half)
    if (!(half > 1e-9) || !Number.isFinite(tangent) || !(tangent > 1e-12)) continue
    const reach = tangent * Math.min(l1, l2) / 2 / spread
    if (Number.isFinite(reach) && reach > limit) limit = reach
  }
  return limit
}
function ellipseArcPoints(n: DesignNode): Point[] | undefined {
  const arc = n.arc
  if (!arc) return undefined
  const w = n.width, h = n.height, cx = w / 2, cy = h / 2
  const full = Math.abs(arc.sweepAngle) >= Math.PI * 2 - 1e-9
  if (full && arc.innerRadius <= 0)
    return Array.from({ length: 96 }, (_, i) => ({
      x: cx + Math.cos((i * Math.PI) / 48) * cx,
      y: cy + Math.sin((i * Math.PI) / 48) * cy,
    }))
  const steps = Math.max(4, Math.ceil(Math.abs(arc.sweepAngle) / (Math.PI / 48)))
  const at = (angle: number, scale: number) => ({
    x: cx + Math.cos(angle) * cx * scale,
    y: cy + Math.sin(angle) * cy * scale,
  })
  const points: Point[] = []
  for (let i = 0; i <= steps; i++) points.push(at(arc.startAngle + arc.sweepAngle * i / steps, 1))
  if (arc.innerRadius > 0) {
    for (let i = 0; i <= steps; i++)
      points.push(at(arc.startAngle + arc.sweepAngle * (1 - i / steps), arc.innerRadius))
  } else if (!full) {
    points.push({ x: cx, y: cy })
  }
  return points
}

export function primitivePoints(n: DesignNode): Point[] {
  const w = n.width,
    h = n.height
  if (n.kind === 'ellipse')
    return ellipseArcPoints(n) ?? Array.from({ length: 96 }, (_, i) => ({
      x: w / 2 + (Math.cos((i * Math.PI) / 48) * w) / 2,
      y: h / 2 + (Math.sin((i * Math.PI) / 48) * h) / 2,
    }))
  if (n.kind === 'polygon' || n.kind === 'star') {
    return regularShapePoints(w, h, n.points, n.kind === 'star' ? n.innerRadius : undefined)
  }
  if (n.kind === 'line')
    return [
      { x: 0, y: 0 },
      { x: w, y: h },
    ]
  const rawRadii = n.radii.map((v) => Math.max(0, v))
  const smoothing = Math.max(0, Math.min(1, n.smoothing ?? 0))
  const out: Point[] = []
  const sampleCubic = (p0: Point, p1: Point, p2: Point, p3: Point, steps: number) => {
    for (let k = 1; k <= steps; k++) {
      const t = k / steps, u = 1 - t
      out.push({
        x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
        y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
      })
    }
  }
  // Match Rust design-geometry/src/rounded.rs proportional corner fitting and
  // Apple/Figma continuous corner shoulder curve (TL -> TR -> BR -> BL).
  for (let i = 0; i < 4; i++) {
    const raw = rawRadii[i]
    const orient = (px: number, py: number): Point =>
      i === 0 ? { x: px, y: py }
        : i === 1 ? { x: w - py, y: px }
          : i === 2 ? { x: w - px, y: h - py }
            : { x: py, y: h - px }
    if (raw === 0) {
      out.push(orient(0, 0))
      continue
    }
    const horizontal = i === 0 ? 1 : i === 1 ? 0 : i === 2 ? 3 : 2
    const vertical = 3 - i
    const limit = Math.min((w * raw) / (raw + rawRadii[horizontal]), (h * raw) / (raw + rawRadii[vertical]))
    const r = Math.min(raw, limit)
    if (!(r > 0)) {
      out.push(orient(0, 0))
      continue
    }
    if (smoothing === 0) {
      const cx = i === 0 || i === 3 ? r : w - r
      const cy = i === 0 || i === 1 ? r : h - r
      const start = Math.PI + i * (Math.PI / 2)
      for (let j = 0; j <= 12; j++) {
        const a = start + (j / 12) * (Math.PI / 2)
        out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) })
      }
      continue
    }
    const s = Math.min(smoothing, Math.max(0, limit / r - 1))
    const consumed = (1 + s) * r
    const theta = s * (Math.PI / 4)
    const sin = Math.sin(theta), cos = Math.cos(theta)
    const d = (r * sin * sin) / (1 + cos)
    const c = (r * sin * cos) / (1 + cos)
    const end = r * (1 - sin)
    const b = (consumed - end - c) / 3
    const a = 2 * b
    const k = (4 / 3) * Math.tan((Math.PI / 2 - 2 * theta) / 4) * r
    const p = [
      orient(0, consumed),
      orient(0, consumed - a),
      orient(0, end + c),
      orient(d, end),
      orient(d + k * sin, end - k * cos),
      orient(end - k * cos, d + k * sin),
      orient(end, d),
      orient(end + c, 0),
      orient(consumed - a, 0),
      orient(consumed, 0),
    ]
    out.push(p[0])
    if (s > 0) sampleCubic(p[0], p[1], p[2], p[3], 6)
    if (s < 1) sampleCubic(p[3], p[4], p[5], p[6], 8)
    if (s > 0) sampleCubic(p[6], p[7], p[8], p[9], 6)
  }
  return out
}
export function shapeD(n: DesignNode, fill = false): string {
  if (n.vectorGeometry || n.cornerStyle || n.cornerStyles) {
    const paths = kernelSvgPaths(n)
    if (!paths) throw Error('矢量内核尚未就绪')
    return fill ? paths.fill : paths.stroke
  }
  return n.network ? networkD(n.network, fill) : polygonD(primitivePoints(n), n.kind !== 'line')
}
export function contours(n: DesignNode): Point[][] {
  if (n.vectorGeometry) {
    try {
      const network = kernelGeometryNetwork(n.vectorGeometry)
      return filledWalks(network).map((w) => walkPoints(network, w))
    } catch {
      // A geometry-only snapshot before the kernel is ready falls back to the
      // parametric primitive; the projected path is only available with WASM.
    }
  }
  if (!n.network) return n.kind === 'line' ? [] : [primitivePoints(n)]
  const network = n.network, vertices = vertexIndex(network)
  return filledWalks(network).map((w) => walkPoints(network, w, vertices))
}
/** Authored silhouette for hover chrome. Rounded rectangles, booleans and
 * corner-styled vectors use their authored contour; plain rectangles keep the
 * crisp pixel box because the outline renderer snaps those edges. */
export function authoredContours(n: DesignNode): Point[][] {
  if (n.kind === 'line') return []
  if (n.network) {
    const network = n.network
    const vertices = vertexIndex(network)
    return filledWalks(network).map(w => walkPoints(network, w, vertices))
  }
  if (n.vectorGeometry || n.cornerStyle || n.cornerStyles) {
    try {
      const network = toNetwork(n)
      const vertices = vertexIndex(network)
      return filledWalks(network).map(w => walkPoints(network, w, vertices))
    } catch {
      // The kernel may not be ready; the caller falls back to the box outline.
      return []
    }
  }
  return [primitivePoints(n)]
}
/** Clone a plain vector network without structuredClone overhead. */
export function cloneNetwork(network: Network): Network {
  const copy: Network = { ...network }
  copy.vertices = network.vertices.map(vertex => ({ ...vertex }))
  copy.edges = network.edges.map(edge => {
    const next = { ...edge }
    if (edge.c1) next.c1 = { ...edge.c1 }
    if (edge.c2) next.c2 = { ...edge.c2 }
    return next
  })
  if (network.filledFaces) copy.filledFaces = network.filledFaces.map(face => face.slice())
  if (network.curveModes) copy.curveModes = { ...network.curveModes }
  return copy
}
export function toNetwork(n: DesignNode): Network {
  if (n.network) return cloneNetwork(n.network)
  if (n.vectorGeometry) return kernelGeometryNetwork(n.vectorGeometry)
  if (n.cornerStyle || n.cornerStyles) return pathNetwork(shapeD(n))
  const ps = primitivePoints(n),
    vertices = ps.map((p) => ({ ...p, id: uid() }))
  return {
    vertices,
    edges: vertices
      .slice(0, n.kind === 'line' ? -1 : undefined)
      .map((v, i) => ({ id: uid(), from: v.id, to: vertices[(i + 1) % vertices.length].id })),
    fillRule: 'evenodd',
  }
}
export function contoursToNetwork(cs: Point[][]): Network {
  const g: Network = { vertices: [], edges: [], fillRule: 'evenodd' }
  for (const ps of cs) {
    const vs = ps.map((p) => ({ ...p, id: uid() }))
    g.vertices.push(...vs)
    g.edges.push(...vs.map((v, i) => ({ id: uid(), from: v.id, to: vs[(i + 1) % vs.length].id })))
  }
  return g
}
export type SceneEntry = {
  id: string
  parent: string
  matrix: Matrix
  bounds: Bounds
  hitBounds?: Bounds
  depth: number
  ancestors: string[]
  rootId?: string
  locked: boolean
  hidden?: boolean
}

type SceneLineage = { id: string; parent: SceneLineage | undefined; depth: number; rootId: string }

export function sceneRootId(entry: SceneEntry): string {
  return entry.rootId ?? entry.ancestors[0] ?? entry.id
}

/** Ids of every entry strictly inside the moving ids' subtrees, collected once
 * over parent links. Guide indexing used to walk each snapshot entry's full
 * ancestor chain, so drag prep cost grew with tree depth; this walk only pays
 * for the moved subtrees themselves. A scene traversal prunes hidden groups
 * whole, so every ancestor in an entry's chain is an entry with a parent link. */
export function movingSubtreeIds(entries: ReadonlyArray<{ id: string; parent: string }>, movingIds: ReadonlySet<string>): Set<string> {
  const children = new Map<string, string[]>()
  for (const entry of entries) {
    const parent = entry.parent
    const list = children.get(parent)
    if (list) list.push(entry.id)
    else children.set(parent, [entry.id])
  }
  const inside = new Set<string>()
  const frontier = [...movingIds]
  for (let id = frontier.pop(); id !== undefined; id = frontier.pop()) {
    for (const child of children.get(id) ?? []) if (!inside.has(child)) { inside.add(child); frontier.push(child) }
  }
  return inside
}

// Keep the lazy getter in its own scope. Shared entries must not retain the
// document or the array being assembled by a previous scene traversal.
function sceneEntry(id: string, parent: string, wm: Matrix, lineage: SceneLineage | undefined,
  b: Bounds, padding: number, locked: boolean, hidden: boolean): SceneEntry {
  const depth = lineage?.depth ?? 0
  const rootId = lineage?.rootId ?? id
  let ancestorIds: string[] | undefined
  return {
    hitBounds: {
      x: b.x - padding,
      y: b.y - padding,
      width: b.width + 2 * padding,
      height: b.height + 2 * padding,
    },
    id,
    parent,
    matrix: wm,
    bounds: b,
    depth,
    rootId,
    get ancestors() {
      if (!ancestorIds) {
        ancestorIds = new Array<string>(depth)
        let index = depth
        for (let link = lineage; link; link = link.parent) ancestorIds[--index] = link.id
      }
      return ancestorIds
    },
    locked,
    ...(hidden && { hidden: true }),
  }
}

// Exact scalar equivalent of bounds(boxPoints({ x: 0, y: 0, width, height }).map(p => apply(m, p))).
// The arithmetic and Math.min/Math.max evaluation order match the boxPoints, apply and
// bounds helpers so every transformed corner and resulting bound is bit-identical.
function transformedBoxBounds(m: Matrix, width: number, height: number): Bounds {
  const x0 = 0, y0 = 0
  const x1 = width, y1 = height
  const p0x = m[0] * x0 + m[2] * y0 + m[4], p0y = m[1] * x0 + m[3] * y0 + m[5]
  const p1x = m[0] * x1 + m[2] * y0 + m[4], p1y = m[1] * x1 + m[3] * y0 + m[5]
  const p2x = m[0] * x1 + m[2] * y1 + m[4], p2y = m[1] * x1 + m[3] * y1 + m[5]
  const p3x = m[0] * x0 + m[2] * y1 + m[4], p3y = m[1] * x0 + m[3] * y1 + m[5]
  const x = Math.min(p0x, p1x, p2x, p3x)
  const y = Math.min(p0y, p1y, p2y, p3y)
  // Compute span directly from the linear terms to avoid catastrophic
  // cancellation in (x + width) - x at large world coordinates (#4942).
  const spanX = Math.abs(m[0] * width) + Math.abs(m[2] * height)
  const spanY = Math.abs(m[1] * width) + Math.abs(m[3] * height)
  return { x, y, width: spanX, height: spanY }
}

function sceneVisitor(d: DesignDocument, result: SceneEntry[], includeHidden: boolean) {
  const visit = (id: string, parent: string, m: Matrix, lineage: SceneLineage | undefined, locked: boolean, ancestorHidden = false) => {
    const n = projectedNode(d,id)
    if (!n || !n.visible && !includeHidden) return
    const hidden = includeHidden && (ancestorHidden || !n.visible)
    const wm = multiply(m, n.transform)
    let b: Bounds | null
    if (n.network || n.vectorGeometry || n.textPath || n.pathOffset) {
      b = kernelBounds(n, wm)
      if (!b) {
        const localPoints = n.network
          ? [...n.network.vertices, ...n.network.edges.flatMap(e => [e.c1, e.c2].filter((p): p is Point => !!p))]
          : boxPoints({ x: 0, y: 0, width: n.width, height: n.height })
        b = bounds((localPoints.length ? localPoints : [{ x: 0, y: 0 }]).map(p => apply(wm, p)))
      }
    } else {
      b = transformedBoxBounds(wm, n.width, n.height)
    }
    // Math.max(0, ...visible strokes) without the filter/map arrays, including
    // for the common zero-stroke node.
    const strokes = n.strokes
    let maxStroke = 0
    if (strokes.length) {
      const supportsIndividual = (n.kind === 'rectangle' || n.kind === 'frame' || n.kind === 'section') && !n.network
      for (let i = 0; i < strokes.length; i++) {
        const s = strokes[i]
        if (!s.visible) continue
        const weights = supportsIndividual ? s.sideWeights ?? n.strokeWeights : undefined
        maxStroke = Math.max(maxStroke, weights ? Math.max(...weights) : maximumStrokeWidth(s))
      }
    }
    const padding = maxStroke * 4 * Math.hypot(wm[0], wm[1], wm[2], wm[3])
    const entry = sceneEntry(id, parent, wm, lineage, b, padding, locked || n.locked, hidden)
    result.push(entry)
    if (!n.children.length) return
    const childLineage = { id, parent: lineage, depth: entry.depth + 1, rootId: entry.rootId! }
    const childLocked = locked || n.locked
    if (n.kind === 'group' && !n.booleanOperation && !hasSketchSmartLayout(d, n)) {
      let childBounds: Bounds[] | undefined
      for (let i = 0; i < n.children.length; i++) {
        const start = result.length
        visit(n.children[i], id, wm, childLineage, childLocked, hidden)
        if (result.length > start) (childBounds ??= []).push(result[start].bounds)
      }
      if (childBounds?.length) {
        entry.bounds = unionBounds(childBounds)
        entry.hitBounds = {
          x: entry.bounds.x - padding,
          y: entry.bounds.y - padding,
          width: entry.bounds.width + 2 * padding,
          height: entry.bounds.height + 2 * padding,
        }
      }
    } else {
      for (let i = 0; i < n.children.length; i++) visit(n.children[i], id, wm, childLineage, childLocked, hidden)
    }
  }
  return visit
}

function hiddenActiveMaskPath(doc: DesignDocument, page: string, id: string, parents: ParentMap): string[] | undefined {
  const node = projectedNode(doc, id)
  if (!node || node.visible || !isActiveSiblingMask(node)) return
  const path: string[] = [], seen = new Set<string>()
  let at: string | undefined = id
  while (at && at !== page) {
    if (seen.has(at)) return
    const current = projectedNode(doc, at)
    if (!current || (at !== id && !current.visible)) return
    seen.add(at)
    path.unshift(at)
    at = parents.get(at)
  }
  if (at !== page || !path.length) return
  return path
}

/** A hidden Sketch shape mask still clips its siblings and remains locatable
 * from the layer tree even though the regular scene omits hidden layers. */
export function isHiddenActiveMaskSelection(doc: DesignDocument, page: string, id: string, parents: ParentMap = allParents(doc)): boolean {
  return hiddenActiveMaskPath(doc, page, id, parents) !== undefined
}

export function hiddenActiveMaskSelectionEntry(doc: DesignDocument, page: string, id: string, parents: ParentMap = allParents(doc)): SceneEntry | undefined {
  const path = hiddenActiveMaskPath(doc, page, id, parents)
  if (!path) return
  const node = projectedNode(doc, id)!
  const wm = worldMatrix(doc, id, parents)
  let b: Bounds | null
  if (node.network || node.vectorGeometry || node.textPath || node.pathOffset) {
    b = kernelBounds(node, wm)
    if (!b) {
      const localPoints = node.network
        ? [...node.network.vertices, ...node.network.edges.flatMap(edge => [edge.c1, edge.c2].filter((point): point is Point => !!point))]
        : boxPoints({ x: 0, y: 0, width: node.width, height: node.height })
      b = bounds((localPoints.length ? localPoints : [{ x: 0, y: 0 }]).map(point => apply(wm, point)))
    }
  } else {
    b = transformedBoxBounds(wm, node.width, node.height)
  }
  let maxStroke = 0
  if (node.strokes.length) {
    const supportsIndividual = (node.kind === 'rectangle' || node.kind === 'frame' || node.kind === 'section') && !node.network
    for (const stroke of node.strokes) {
      if (!stroke.visible) continue
      const weights = supportsIndividual ? stroke.sideWeights ?? node.strokeWeights : undefined
      maxStroke = Math.max(maxStroke, weights ? Math.max(...weights) : maximumStrokeWidth(stroke))
    }
  }
  const padding = maxStroke * 4 * Math.hypot(wm[0], wm[1], wm[2], wm[3])
  let lineage: SceneLineage | undefined
  for (let i = 0; i < path.length - 1; i++)
    lineage = { id: path[i], parent: lineage, depth: i + 1, rootId: path[0] }
  const locked = path.some(parentId => !!projectedNode(doc, parentId)?.locked)
  return sceneEntry(id, parents.get(id) ?? page, wm, lineage, b, padding, locked, true)
}

export function scene(d: DesignDocument, pageId: string, roots?: ReadonlySet<string>, includeHidden = false): SceneEntry[] {
  d = kernelSpatialDocument(d)
  const result: SceneEntry[] = []
  const page = d.pages.find((p) => p.id === pageId)
  if (!page) return result
  const visit = sceneVisitor(d, result, includeHidden)
  page.children.forEach((id) => { if (!roots || roots.has(id)) visit(id, page.id, identity(), undefined, false) })
  return result
}

/** Canvas supplies visible IDs from a private transform-only witness and the
 * previous scene in the same geometry epoch. Spatial projections can change
 * siblings too, so leave those on the original root rebuild path. */
export function scenePoseChanges(before: DesignDocument, after: DesignDocument, ids: ReadonlySet<string>,
  previous: (id: string) => SceneEntry | undefined): SceneEntry[] | undefined {
  if (kernelSpatialDocument(before) !== before || kernelSpatialDocument(after) !== after) return
  const changes: SceneEntry[] = []
  const visit = sceneVisitor(after, changes, false)
  const groups = new Set<SceneEntry>()
  const bounds = new Map<string, Bounds>()
  for (const id of ids) {
    const entry = previous(id)
    if (!entry) return
    const path = entry.ancestors
    if (path.some(parent => ids.has(parent))) continue
    // Start with the actual parent matrix. Applying a delta to previous world
    // matrices or bounds would change rounding and transformed curve extrema.
    let lineage: SceneLineage | undefined
    for (let i = 0; i < path.length; i++)
      lineage = { id: path[i], parent: lineage, depth: i + 1, rootId: path[0] }
    let parent = entry.depth ? previous(entry.parent) : undefined
    const start = changes.length
    visit(id, entry.parent, parent?.matrix ?? identity(), lineage, parent?.locked ?? false)
    if (start === changes.length) return
    bounds.set(id, changes[start].bounds)
    while (parent && !groups.has(parent)) {
      const node = projectedNode(after,parent.id)
      if (node.kind !== 'group' || node.booleanOperation || hasSketchSmartLayout(after, node)) break
      groups.add(parent)
      parent = parent.depth ? previous(parent.parent) : undefined
    }
  }
  for (const group of [...groups].sort((a, b) => b.depth - a.depth)) {
    const children: Bounds[] = []
    for (const id of projectedNode(after,group.id).children) {
      const child = bounds.get(id) ?? previous(id)?.bounds
      if (child) children.push(child)
    }
    const padX = group.hitBounds ? Math.max(0, group.bounds.x - group.hitBounds.x) : 0
    const padY = group.hitBounds ? Math.max(0, group.bounds.y - group.hitBounds.y) : 0
    const next = unionBounds(children)
    const updated = { ...group, bounds: next, hitBounds: {
      x: next.x - padX, y: next.y - padY,
      width: next.width + 2 * padX, height: next.height + 2 * padY,
    } }
    changes.push(updated)
    bounds.set(group.id, updated.bounds)
  }
  return changes
}
/** Read-only topology shared within an immutable snapshot or one operation.
 * allParents deliberately stays fresh for callers working on mutable drafts. */
export type ParentMap = ReadonlyMap<string, string>
const parentMaps = new WeakMap<DesignDocument, Map<string, string>>()
function buildParents(d: DesignDocument): Map<string, string> {
  const map = new Map<string, string>()
  for (const page of d.pages) for (const child of page.children) map.set(child, page.id)
  for (const id of projectedIds(d)) {
    const node = projectedNode(d, id)
    for (const child of node.children) map.set(child, node.id)
  }
  return map
}
function parentRoot(d: DesignDocument): DesignDocument {
  let cursor = d
  for (let hop = 0; hop < 32; hop++) {
    const link = documentTransition(cursor)
    if (!link || link.structural) return cursor
    cursor = link.before
  }
  return cursor
}
/** Seed the parent index for a plugin draft document. The draft executor
 * updates the same map after structural mutations so extensions avoid a full
 * proxy traversal of the whole document on every structural draft operation. */
export function seedDraftParentMap(d: DesignDocument, parents: Map<string, string>): void {
  parentMaps.set(d, parents)
}
export function allParents(d: DesignDocument): Map<string, string> {
  const cached = parentMaps.get(d)
  if (cached) return cached
  const root = parentRoot(d)
  // Only witnessed immutable snapshots share a map. A draft mutated between
  // calls must observe the latest children arrays, so it never enters this cache.
  if (root !== d || documentTransition(d)) {
    let map = parentMaps.get(root)
    if (!map) {
      map = buildParents(root)
      parentMaps.set(root, map)
    }
    if (root !== d) parentMaps.set(d, map)
    return map
  }
  return buildParents(d)
}
export function lockedInHierarchy(doc: DesignDocument, id: string, parents: ParentMap): boolean {
  const visited = new Set<string>()
  let current: string | undefined = id
  while (current) {
    const node = projectedNode(doc, current)
    if (!node) break
    if (node.locked || visited.has(current)) return true
    visited.add(current)
    current = parents.get(current)
  }
  return false
}
export function corners(d: DesignDocument, id: string, parents?: ParentMap): Point[] {
  const n = projectedNode(d,id)
  if (!n) return []
  const m = worldMatrix(d, id, parents)
  return boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(p => apply(m, p))
}
function worldMatrixFrom(d: DesignDocument, id: string, parents: ParentMap, depth: number): Matrix {
  const node = projectedNode(d,id)
  const parent = parents.get(id)
  if (!parent || !projectedNode(d,parent)) return node.transform
  if (depth === 64) throw new Error('Node hierarchy exceeds maximum depth')
  return multiply(worldMatrixFrom(d, parent, parents, depth + 1), node.transform)
}
export function worldMatrix(d: DesignDocument, id: string, parents: ParentMap = allParents(d)): Matrix {
  if (!projectedNode(d,id)) return identity()
  return worldMatrixFrom(d, id, parents, 0)
}
export function preciseHit(n: DesignNode, p: Point, tolerance: number): boolean {
  if (n.cornerStyle || n.cornerStyles || n.vectorGeometry || (n.kind === 'rectangle' && !n.network && (n.strokeWeights || n.strokes.some(s => s.sideWeights)))) return kernelHit(n, p, tolerance)
  if (n.kind === 'text' || n.kind === 'frame' || n.kind === 'section')
    return contains({ x: 0, y: 0, width: n.width, height: n.height }, p)
  if (n.fills.some((f) => f.visible) && pointInContours(p, contours(n), n.network?.fillRule))
    return true
  let paths: Point[][]
  if (n.network) {
    const network = n.network, index = vertexIndex(network)
    paths = network.edges.map((e) => edgePoints(network, e, false, 0.2, index))
  } else {
    const pts = primitivePoints(n)
    paths = [n.kind === 'line' ? pts : [...pts, pts[0]]]
  }
  const width = Math.max(0, ...n.strokes.filter((s) => s.visible).map((s) => s.width))
  if (!width) return false
  return paths.some((ps) =>
    ps.some(
      (a, i) => i < ps.length - 1 && segmentDistance(p, a, ps[i + 1]) <= width / 2 + tolerance,
    ),
  )
}
export { SpatialIndex } from './spatial-index'

/** World bounds of one layer's subtree, optionally expressed in `basis`.
 * Plain Sketch groups derive their rendered box from their children at draw
 * time, so the stored width/height can be stale after child edits;
 * container-sensitive math must measure the subtree instead (#5833). */
export function subtreeWorldBox(doc: DesignDocument, id: string, parents: ParentMap = allParents(doc), basis?: Matrix): Bounds | undefined {
  const isPlainGroup = (node: DesignNode) =>
    node.kind === 'group' && !node.booleanOperation && !hasSketchSmartLayout(doc, node)
  const leafBox = (nodeId: string): Bounds | undefined => {
    const node = projectedNode(doc, nodeId)
    if (!node) return undefined
    if (isPlainGroup(node) && node.children.length) {
      const nested = node.children.map(leafBox).filter((box): box is Bounds => box !== undefined)
      return nested.length ? unionBounds(nested) : undefined
    }
    return bounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height })
      .map(corner => apply(worldMatrix(doc, nodeId, parents), corner)))
  }
  const box = leafBox(id)
  if (!box || !basis) return box
  return bounds(boxPoints(box).map(corner => apply(basis, corner)))
}
