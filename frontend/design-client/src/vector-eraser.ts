import { editableNetwork, materializeEditableNetwork } from './editable-network'
import {
  allParents,
  apply,
  bounds,
  contoursToNetwork,
  distance,
  edgePoints,
  inverse,
  pointInContours,
  strokeWalks,
  vertexIndex,
  worldMatrix,
} from './geometry'
import { uid, type DesignDocument, type DesignNode, type Network, type Point } from './model'
import { booleanContours } from './vector'

export const ERASER_SCREEN_PX = 12

const ERASABLE = new Set<DesignNode['kind']>(['line', 'vector', 'rectangle', 'ellipse', 'polygon', 'star'])

export type EraserCircle = Point & { r: number }
export type EraserEdit =
  | { id: string; kind: 'delete' }
  | { id: string; kind: 'update'; node: DesignNode }

type Circle = { c: Point; r: number }
type Cubic = [Point, Point, Point, Point]

function pointAt(c: Cubic, t: number): Point {
  const s = 1 - t
  return {
    x: s * s * s * c[0].x + 3 * s * s * t * c[1].x + 3 * s * t * t * c[2].x + t * t * t * c[3].x,
    y: s * s * s * c[0].y + 3 * s * s * t * c[1].y + 3 * s * t * t * c[2].y + t * t * t * c[3].y,
  }
}

function splitCubic(c: Cubic, t: number): [Cubic, Cubic] {
  const [a, b, c1, d] = c
  const ab = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
  const bc = { x: b.x + (c1.x - b.x) * t, y: b.y + (c1.y - b.y) * t }
  const cd = { x: c1.x + (d.x - c1.x) * t, y: c1.y + (d.y - c1.y) * t }
  const abc = { x: ab.x + (bc.x - ab.x) * t, y: ab.y + (bc.y - ab.y) * t }
  const bcd = { x: bc.x + (cd.x - bc.x) * t, y: bc.y + (cd.y - bc.y) * t }
  const mid = { x: abc.x + (bcd.x - abc.x) * t, y: abc.y + (bcd.y - abc.y) * t }
  return [[a, ab, abc, mid], [mid, bcd, cd, d]]
}

function sliceCubic(c: Cubic, t0: number, t1: number): Cubic {
  let right = c
  if (t0 > 1e-6) right = splitCubic(c, t0)[1]
  const u = t0 >= 1 - 1e-6 ? 0 : (t1 - t0) / (1 - t0)
  if (u >= 1 - 1e-6) return right
  return splitCubic(right, Math.min(1, Math.max(0, u)))[0]
}

const MAX_ERASER_POINTS = 2048
const FILLED_CAPSULE_BATCH = 24

function segmentDistance(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 1e-12) return distance(point, a)
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq))
  return Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t))
}

function insidePoint(point: Point, circles: Circle[]) {
  if (circles.length === 1) return distance(point, circles[0].c) <= circles[0].r + 1e-6
  for (let i = 0; i < circles.length - 1; i++) {
    const a = circles[i], b = circles[i + 1]
    if (segmentDistance(point, a.c, b.c) <= Math.max(a.r, b.r) + 1e-6) return true
  }
  return false
}

function circlesBounds(circles: Circle[]): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const circle of circles) {
    if (circle.c.x - circle.r < minX) minX = circle.c.x - circle.r
    if (circle.c.y - circle.r < minY) minY = circle.c.y - circle.r
    if (circle.c.x + circle.r > maxX) maxX = circle.c.x + circle.r
    if (circle.c.y + circle.r > maxY) maxY = circle.c.y + circle.r
  }
  return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) }
}

function boxesOverlap(a: Box, b: Box): boolean {
  return a.x <= b.x + b.width + 1e-6 && a.x + a.width + 1e-6 >= b.x &&
    a.y <= b.y + b.height + 1e-6 && a.y + a.height + 1e-6 >= b.y
}

function insideIntervals(c: Cubic, circles: Circle[], brushBox?: Box): [number, number][] {
  if (brushBox) {
    const cubicBox = bounds(c)
    if (!boxesOverlap(cubicBox, brushBox)) return []
  }
  const length = distance(c[0], c[1]) + distance(c[1], c[2]) + distance(c[2], c[3])
  const radius = Math.max(1e-3, Math.min(...circles.map(circle => circle.r)))
  const steps = Math.max(8, Math.min(512, Math.ceil(length / (radius * 0.5))))
  const flags: boolean[] = []
  for (let i = 0; i <= steps; i++) flags.push(insidePoint(pointAt(c, i / steps), circles))
  const refine = (lo: number, hi: number, wantInside: boolean) => {
    let a = lo, b = hi
    for (let i = 0; i < 18; i++) {
      const mid = (a + b) / 2
      if (insidePoint(pointAt(c, mid), circles) === wantInside) b = mid
      else a = mid
    }
    return (a + b) / 2
  }
  const cuts: [number, number][] = []
  let i = 0
  while (i <= steps) {
    if (!flags[i]) { i++; continue }
    const start = i
    while (i <= steps && flags[i]) i++
    const t0 = start === 0 ? 0 : refine((start - 1) / steps, start / steps, true)
    const t1 = i > steps ? 1 : refine((i - 1) / steps, Math.min(1, i / steps), false)
    if (t1 - t0 > 1e-4) cuts.push([Math.max(0, t0), Math.min(1, t1)])
  }
  return cuts
}

function edgeCubic(network: Network, edge: Network['edges'][number]): Cubic | null {
  const a = network.vertices.find(vertex => vertex.id === edge.from)
  const d = network.vertices.find(vertex => vertex.id === edge.to)
  if (!a || !d) return null
  return [a, edge.c1 || a, edge.c2 || d, d]
}

/** Open strokes keep untouched cubics. The span under the brush is removed and
 * new points sit on the original curve at the brush boundary. */
export function eraseStrokeNetwork(network: Network, circles: Circle[]): Network | null | 'unchanged' {
  if (!circles.length || !network.edges.length) return 'unchanged'
  const brushBox = circlesBounds(circles)
  const next: Network = { vertices: [], edges: [], fillRule: network.fillRule }
  const keep = new Map<string, string>()
  const faceEdges = new Map<string, string[]>()
  let changed = false
  const reuse = (id: string, at: Point) => {
    const existing = keep.get(id)
    if (existing) return existing
    const copy = uid()
    keep.set(id, copy)
    next.vertices.push({ id: copy, x: at.x, y: at.y })
    return copy
  }
  for (const edge of network.edges) {
    const cubic = edgeCubic(network, edge)
    if (!cubic) { changed = true; continue }
    const cuts = insideIntervals(cubic, circles, brushBox)
    if (!cuts.length) {
      const from = reuse(edge.from, cubic[0])
      const to = reuse(edge.to, cubic[3])
      const id = uid()
      next.edges.push({ id, from, to, ...(edge.c1 ? { c1: { ...edge.c1 } } : {}), ...(edge.c2 ? { c2: { ...edge.c2 } } : {}) })
      faceEdges.set(edge.id, [id])
      continue
    }
    changed = true
    const outside: [number, number][] = []
    let cursor = 0
    for (const [a, b] of cuts) {
      if (a - cursor > 1e-4) outside.push([cursor, a])
      cursor = b
    }
    if (1 - cursor > 1e-4) outside.push([cursor, 1])
    const curved = !!(edge.c1 || edge.c2)
    const pieces: string[] = []
    for (const [a, b] of outside) {
      const piece = sliceCubic(cubic, a, b)
      const from = a <= 1e-4 ? reuse(edge.from, piece[0]) : (() => { const id = uid(); next.vertices.push({ id, x: piece[0].x, y: piece[0].y }); return id })()
      const to = b >= 1 - 1e-4 ? reuse(edge.to, piece[3]) : (() => { const id = uid(); next.vertices.push({ id, x: piece[3].x, y: piece[3].y }); return id })()
      if (from === to) continue
      const id = uid()
      next.edges.push({
        id, from, to,
        ...(curved ? { c1: { x: piece[1].x, y: piece[1].y }, c2: { x: piece[2].x, y: piece[2].y } } : {}),
      })
      pieces.push(id)
    }
    if (pieces.length) faceEdges.set(edge.id, pieces)
  }
  if (!changed) return 'unchanged'
  if (!next.edges.length) return null
  if (network.filledFaces) {
    // Keep paint-bucket regions whose edges survived. A cut edge contributes
    // both halves in order; a fully erased edge drops the face instead of
    // clearing every region on the layer.
    next.filledFaces = network.filledFaces.flatMap(face => {
      const mapped: string[] = []
      for (const id of face) {
        const edges = faceEdges.get(id)
        if (!edges) return []
        mapped.push(...edges)
      }
      return mapped.length ? [mapped] : []
    })
  }
  return next
}

function circlePoly(center: Point, radius: number): Point[] {
  const steps = 16
  return Array.from({ length: steps }, (_, i) => ({
    x: center.x + Math.cos((i / steps) * Math.PI * 2) * radius,
    y: center.y + Math.sin((i / steps) * Math.PI * 2) * radius,
  }))
}

function networkContours(network: Network): Point[][] {
  const vertices = vertexIndex(network)
  return strokeWalks(network).flatMap(walk => {
    if (!walk.closed) return []
    const points = walk.edges.flatMap((step, index) => edgePoints(network, step.edge, step.reverse, 0.5, vertices).slice(index ? 1 : 0))
    return points.length >= 3 ? [points] : []
  })
}

function capsulePoly(a: Point, b: Point, radius: number): Point[] {
  if (distance(a, b) <= 1e-6) return circlePoly(a, radius)
  const angle = Math.atan2(b.y - a.y, b.x - a.x)
  const halfSteps = 8
  const points: Point[] = []
  for (let i = 0; i <= halfSteps; i++) {
    const theta = angle - Math.PI / 2 + (i / halfSteps) * Math.PI
    points.push({ x: b.x + Math.cos(theta) * radius, y: b.y + Math.sin(theta) * radius })
  }
  for (let i = 0; i <= halfSteps; i++) {
    const theta = angle + Math.PI / 2 + (i / halfSteps) * Math.PI
    points.push({ x: a.x + Math.cos(theta) * radius, y: a.y + Math.sin(theta) * radius })
  }
  return points
}

function simplifyPolyline(circles: Circle[], tolerance: number): Circle[] {
  if (circles.length <= 2) return circles
  const keep = new Uint8Array(circles.length)
  keep[0] = 1
  keep[circles.length - 1] = 1
  const stack: [number, number][] = [[0, circles.length - 1]]
  while (stack.length) {
    const [start, end] = stack.pop()!
    let bestIndex = -1
    let bestDistance = tolerance
    const a = circles[start].c, b = circles[end].c
    for (let i = start + 1; i < end; i++) {
      const delta = segmentDistance(circles[i].c, a, b)
      if (delta > bestDistance) {
        bestDistance = delta
        bestIndex = i
      }
    }
    if (bestIndex >= 0) {
      keep[bestIndex] = 1
      stack.push([start, bestIndex], [bestIndex, end])
    }
  }
  return circles.filter((_, index) => keep[index] === 1)
}

function capsuleShapesForBox(circles: Circle[], targetBox: Box): Point[][][] {
  if (!circles.length) return []
  const radius = Math.max(1e-3, Math.min(...circles.map(circle => circle.r)))
  const simplified = simplifyPolyline(circles, Math.max(radius * 0.05, 1e-3))
  if (simplified.length === 1) {
    const only = simplified[0]
    const box = { x: only.c.x - only.r, y: only.c.y - only.r, width: only.r * 2, height: only.r * 2 }
    return boxesOverlap(box, targetBox) ? [[circlePoly(only.c, only.r)]] : []
  }
  const shapes: Point[][][] = []
  for (let i = 0; i < simplified.length - 1; i++) {
    const a = simplified[i], b = simplified[i + 1]
    const r = Math.max(a.r, b.r)
    const box = {
      x: Math.min(a.c.x, b.c.x) - r,
      y: Math.min(a.c.y, b.c.y) - r,
      width: Math.abs(b.c.x - a.c.x) + r * 2,
      height: Math.abs(b.c.y - a.c.y) + r * 2,
    }
    if (boxesOverlap(box, targetBox)) shapes.push([capsulePoly(a.c, b.c, r)])
  }
  return shapes
}

/** Filled shapes lose the brush region and stay one layer. Untouched cubics are
 * rebuilt from the flattened outline, which is the subtraction boundary. */
export function eraseFilledNetwork(network: Network, circles: Circle[]): Network | null | 'unchanged' {
  const contours = networkContours(network)
  if (!contours.length) return eraseStrokeNetwork(network, circles)
  const brushBox = circlesBounds(circles)
  const hitsOutline = network.edges.some(edge => {
    const cubic = edgeCubic(network, edge)
    return !!cubic && insideIntervals(cubic, circles, brushBox).length > 0
  })
  const hitsInterior = circles.some(circle => pointInContours(circle.c, contours, network.fillRule))
  if (!hitsOutline && !hitsInterior) return 'unchanged'
  try {
    const shapeBox = bounds(contours.flat())
    const shapes = capsuleShapesForBox(circles, shapeBox)
    if (!shapes.length) return 'unchanged'
    let current = contours
    for (let offset = 0; offset < shapes.length; offset += FILLED_CAPSULE_BATCH) {
      const batch = shapes.slice(offset, offset + FILLED_CAPSULE_BATCH)
      const footprint = batch.length === 1 ? batch[0] : booleanContours(batch, 'union')
      current = booleanContours([current, footprint], 'subtract')
      if (!current.length) return null
    }
    const rebuilt = contoursToNetwork(current)
    rebuilt.fillRule = 'evenodd'
    return rebuilt
  } catch {
    return eraseStrokeNetwork(network, circles)
  }
}

export function downsampleEraserPoints(points: Point[], radius: number): Point[] {
  const min = Math.max(radius * 0.45, 1e-3)
  const kept: Point[] = []
  for (const point of points) {
    const last = kept.at(-1)
    if (!last || distance(last, point) >= min) kept.push(point)
  }
  const tail = points.at(-1)
  if (tail && (!kept.length || distance(kept.at(-1)!, tail) > 1e-6)) kept.push(tail)
  if (kept.length <= MAX_ERASER_POINTS) return kept
  return Array.from({ length: MAX_ERASER_POINTS }, (_, index) => kept[Math.round(index * (kept.length - 1) / (MAX_ERASER_POINTS - 1))])
}

function lockedNode(doc: DesignDocument, id: string, parents: ReturnType<typeof allParents>) {
  let current: string | undefined = id
  while (current && doc.nodes[current]) {
    if (doc.nodes[current].locked) return true
    current = parents.get(current)
  }
  return false
}

/** Visible, independently authored geometry only. Hidden subtrees, component
 * instance internals and live boolean operands are derived or invisible to the
 * user; the eraser must never rewrite them silently. */
function pageNodeIds(doc: DesignDocument, pageId: string) {
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return []
  const ids: string[] = []
  const visit = (id: string, ancestorsVisible: boolean) => {
    const node = doc.nodes[id]
    if (!node) return
    const visible = ancestorsVisible && node.visible
    if (!node.booleanOperation && visible) ids.push(id)
    if (node.instance || node.instanceOrigin || node.booleanOperation) return
    node.children.forEach(child => visit(child, visible))
  }
  page.children.forEach(id => visit(id, true))
  return ids
}

function expandedBounds(doc: DesignDocument, id: string, radius: number) {
  const node = doc.nodes[id]
  const matrix = worldMatrix(doc, id)
  const points: Point[] = []
  if (node.network?.vertices.length) {
    for (const vertex of node.network.vertices) points.push(vertex)
    for (const edge of node.network.edges) {
      if (edge.c1) points.push(edge.c1)
      if (edge.c2) points.push(edge.c2)
    }
  } else points.push({ x: 0, y: 0 }, { x: node.width, y: 0 }, { x: node.width, y: node.height }, { x: 0, y: node.height })
  const box = bounds(points.map(point => apply(matrix, point)))
  return { x: box.x - radius, y: box.y - radius, width: box.width + radius * 2, height: box.height + radius * 2 }
}

function segmentHitsBox(box: Box, a: EraserCircle, b: EraserCircle): boolean {
  const r = Math.max(a.r, b.r)
  const segBox: Box = {
    x: Math.min(a.x, b.x) - r,
    y: Math.min(a.y, b.y) - r,
    width: Math.abs(b.x - a.x) + r * 2,
    height: Math.abs(b.y - a.y) + r * 2,
  }
  if (!boxesOverlap(box, segBox)) return false
  if (distance(a, b) <= 1e-6) {
    const x = Math.max(box.x, Math.min(a.x, box.x + box.width))
    const y = Math.max(box.y, Math.min(a.y, box.y + box.height))
    return Math.hypot(a.x - x, a.y - y) <= r
  }
  // Check endpoints and box corners against the capsule segment (exact for AABB vs capsule).
  const minX = box.x, maxX = box.x + box.width, minY = box.y, maxY = box.y + box.height
  const clampPoint = (p: Point) => ({ x: Math.max(minX, Math.min(p.x, maxX)), y: Math.max(minY, Math.min(p.y, maxY)) })
  if (distance(a, clampPoint(a)) <= r || distance(b, clampPoint(b)) <= r) return true
  const corners: Point[] = [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ]
  for (const corner of corners) if (segmentDistance(corner, a, b) <= r) return true
  // Also test if the segment crosses the AABB interior via Liang-Barsky.
  let t0 = 0, t1 = 1
  const dx = b.x - a.x, dy = b.y - a.y
  const clip = (p: number, q: number) => {
    if (Math.abs(p) <= 1e-12) return q >= 0
    const t = q / p
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t }
    else { if (t < t0) return false; if (t < t1) t1 = t }
    return true
  }
  return clip(-dx, a.x - minX) && clip(dx, maxX - a.x) && clip(-dy, a.y - minY) && clip(dy, maxY - a.y)
}

function hitsBox(box: Box, circles: EraserCircle[]) {
  if (!circles.length) return false
  if (circles.length === 1) return segmentHitsBox(box, circles[0], circles[0])
  for (let i = 0; i < circles.length - 1; i++) {
    if (segmentHitsBox(box, circles[i], circles[i + 1])) return true
  }
  return false
}
/** A box more than this many cells wide is kept out of the grid; those nodes
 * are box-tested directly, which stays cheap because there are few of them. */
const MAX_GRID_CELLS = 64

type Box = { x: number; y: number; width: number; height: number }

/** World-space boxes, a uniform grid over them, and the edits already planned.
 * Each frame only nodes whose box meets a newly added brush sample are
 * re-planned; the rest keep their previous answer. */
export type EraserPlanCache = {
  source: DesignDocument
  pageId: string
  radius: number
  cell: number
  parents: ReturnType<typeof allParents>
  order: Map<string, number>
  boxes: Map<string, Box>
  grid: Map<string, string[]>
  overflow: string[]
  edits: Map<string, EraserEdit>
  rejected: Set<string>
  prev: EraserCircle[]
}

function cellKey(gx: number, gy: number) {
  return `${gx},${gy}`
}

export function createEraserPlanCache(doc: DesignDocument, pageId: string, radius: number): EraserPlanCache {
  const cell = Math.max(128, radius * 2)
  const cache: EraserPlanCache = {
    source: doc,
    pageId,
    radius,
    cell,
    parents: allParents(doc),
    order: new Map(),
    boxes: new Map(),
    grid: new Map(),
    overflow: [],
    edits: new Map(),
    rejected: new Set(),
    prev: [],
  }
  pageNodeIds(doc, pageId).forEach((id, index) => {
    cache.order.set(id, index)
    const node = doc.nodes[id]
    if (!node?.visible || !ERASABLE.has(node.kind)) return
    const box = expandedBounds(doc, id, radius)
    cache.boxes.set(id, box)
    const gx0 = Math.floor(box.x / cell), gx1 = Math.floor((box.x + box.width) / cell)
    const gy0 = Math.floor(box.y / cell), gy1 = Math.floor((box.y + box.height) / cell)
    if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > MAX_GRID_CELLS) {
      cache.overflow.push(id)
      return
    }
    for (let gx = gx0; gx <= gx1; gx++)
      for (let gy = gy0; gy <= gy1; gy++) {
        const key = cellKey(gx, gy)
        const ids = cache.grid.get(key)
        if (ids) ids.push(id)
        else cache.grid.set(key, [id])
      }
  })
  return cache
}

function gridCandidatesForSegment(cache: EraserPlanCache, a: EraserCircle, b: EraserCircle, out: Set<string>) {
  const r = Math.max(a.r, b.r)
  const gx0 = Math.floor((Math.min(a.x, b.x) - r) / cache.cell)
  const gx1 = Math.floor((Math.max(a.x, b.x) + r) / cache.cell)
  const gy0 = Math.floor((Math.min(a.y, b.y) - r) / cache.cell)
  const gy1 = Math.floor((Math.max(a.y, b.y) + r) / cache.cell)
  for (let gx = gx0; gx <= gx1; gx++)
    for (let gy = gy0; gy <= gy1; gy++)
      for (const id of cache.grid.get(cellKey(gx, gy)) ?? []) out.add(id)
}

/** Brush samples the cache has not seen. Downsampling is prefix-stable up to
 * MAX_ERASER_POINTS, and a rewritten prefix invalidates every cached edit. */
function addedCircles(cache: EraserPlanCache, circles: EraserCircle[]) {
  const prev = cache.prev
  const same = prev.length <= circles.length &&
    prev.every((circle, index) => circle.x === circles[index].x && circle.y === circles[index].y && circle.r === circles[index].r)
  if (same) {
    const fresh = circles.slice(prev.length)
    // Include the trailing previous sample so the swept capsule from prev.at(-1)
    // to fresh[0] also gathers candidates in intermediate grid cells.
    const swept = fresh.length && prev.length ? [prev[prev.length - 1], ...fresh] : fresh
    return { fresh: swept, reset: false }
  }
  cache.edits.clear()
  cache.rejected.clear()
  return { fresh: circles, reset: true }
}

function eraseOne(
  doc: DesignDocument,
  id: string,
  circles: EraserCircle[],
  parents: ReturnType<typeof allParents>,
): EraserEdit | 'unchanged' | 'locked' {
  const node = doc.nodes[id]
  if (!node?.visible || !ERASABLE.has(node.kind)) return 'unchanged'
  if (lockedNode(doc, id, parents)) return 'locked'
  let source: Network
  try { source = editableNetwork(node) } catch { return 'unchanged' }
  const local = localCircles(doc, id, circles)
  const filled = node.fills.some(paint => paint.visible)
  const erased = filled ? eraseFilledNetwork(source, local) : eraseStrokeNetwork(source, local)
  if (erased === 'unchanged') return 'unchanged'
  if (!erased) return { id, kind: 'delete' }
  const next = materializeEditableNetwork(node, erased)
  compactNetworkBounds(next)
  return { id, kind: 'update', node: next }
}

/** The eraser can remove an entire side of a shape. Rebase the remaining
 * geometry onto a tight local origin so the layer box no longer contains a
 * strip of empty space (and child-relative transforms stay meaningful). */
function compactNetworkBounds(node: DesignNode) {
  const network = node.network
  if (!network?.vertices.length) return
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  const include = (point: { x: number; y: number } | undefined) => {
    if (!point) return
    minX = Math.min(minX, point.x); minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y)
  }
  for (const vertex of network.vertices) include(vertex)
  for (const edge of network.edges) { include(edge.c1); include(edge.c2) }
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return
  const width = Math.max(0.01, maxX - minX), height = Math.max(0.01, maxY - minY)
  const [a, b, c, d] = node.transform
  node.transform[4] += a * minX + c * minY
  node.transform[5] += b * minX + d * minY
  for (const vertex of network.vertices) { vertex.x -= minX; vertex.y -= minY }
  for (const edge of network.edges) {
    if (edge.c1) { edge.c1.x -= minX; edge.c1.y -= minY }
    if (edge.c2) { edge.c2.x -= minX; edge.c2.y -= minY }
  }
  node.width = width
  node.height = height
}

function localCircles(doc: DesignDocument, id: string, circles: EraserCircle[]): Circle[] {
  const matrix = worldMatrix(doc, id)
  const inverseMatrix = inverse(matrix)
  const sx = Math.hypot(matrix[0], matrix[1]) || 1
  const sy = Math.hypot(matrix[2], matrix[3]) || 1
  const scale = 2 / (sx + sy)
  return circles.map(circle => ({ c: apply(inverseMatrix, circle), r: circle.r * scale }))
}

export function planVectorEraser(
  doc: DesignDocument,
  pageId: string,
  points: Point[],
  radius: number,
  cache?: EraserPlanCache,
): { edits: EraserEdit[]; rejected: number } {
  const samples = downsampleEraserPoints(points, radius)
  const circles = samples.map(point => ({ ...point, r: radius }))
  if (cache && cache.source === doc && cache.pageId === pageId && cache.radius === radius)
    return planWithCache(doc, cache, circles)
  const parents = allParents(doc)
  const edits: EraserEdit[] = []
  let rejected = 0
  for (const id of pageNodeIds(doc, pageId)) {
    const node = doc.nodes[id]
    if (!node?.visible || !ERASABLE.has(node.kind)) continue
    if (!hitsBox(expandedBounds(doc, id, radius), circles)) continue
    const outcome = eraseOne(doc, id, circles, parents)
    if (outcome === 'locked') { rejected++; continue }
    if (outcome === 'unchanged') continue
    edits.push(outcome)
  }
  return { edits, rejected }
}

function planWithCache(doc: DesignDocument, cache: EraserPlanCache, circles: EraserCircle[]) {
  const { fresh, reset } = addedCircles(cache, circles)
  if (reset) cache.prev.length = 0
  const candidates = new Set<string>()
  if (fresh.length === 1) gridCandidatesForSegment(cache, fresh[0], fresh[0], candidates)
  else for (let i = 0; i < fresh.length - 1; i++) gridCandidatesForSegment(cache, fresh[i], fresh[i + 1], candidates)
  for (const id of cache.overflow) if (hitsBox(cache.boxes.get(id)!, fresh)) candidates.add(id)
  const ids = [...candidates]
    .filter(id => hitsBox(cache.boxes.get(id)!, fresh))
    .sort((a, b) => cache.order.get(a)! - cache.order.get(b)!)
  for (const id of ids) {
    const outcome = eraseOne(doc, id, circles, cache.parents)
    if (outcome === 'unchanged') cache.edits.delete(id)
    else if (outcome === 'locked') {
      cache.edits.delete(id)
      cache.rejected.add(id)
    } else {
      cache.edits.set(id, outcome)
      cache.rejected.delete(id)
    }
  }
  cache.prev = circles.slice()
  const edits = [...cache.edits.values()].sort((a, b) => cache.order.get(a.id)! - cache.order.get(b.id)!)
  return { edits, rejected: cache.rejected.size }
}

export function eraserPreviewPatches(edits: EraserEdit[]): Record<string, Partial<DesignNode>> {
  const patches: Record<string, Partial<DesignNode>> = {}
  for (const edit of edits) {
    if (edit.kind === 'delete') patches[edit.id] = { visible: false }
    else {
      const { id: _id, ...rest } = edit.node
      patches[edit.id] = rest
    }
  }
  return patches
}

export function applyEraserEdits(doc: DesignDocument, edits: EraserEdit[]) {
  const parents = allParents(doc)
  for (const edit of edits) {
    if (!doc.nodes[edit.id]) continue
    if (edit.kind === 'delete') {
      const parent = parents.get(edit.id)
      const list = doc.nodes[parent || '']?.children || doc.pages.find(page => page.id === parent)?.children
      if (list) {
        const index = list.indexOf(edit.id)
        if (index >= 0) list.splice(index, 1)
      }
      delete doc.nodes[edit.id]
    } else doc.nodes[edit.id] = edit.node
  }
}
