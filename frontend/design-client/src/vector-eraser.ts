import { pruneAnimations } from './animation'
import { rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { rebasePaintGeometry } from './commands/paint-bake'
import { releaseSlotRoot } from './component-slots'
import { pruneDevMeasures } from './dev-measures'
import { cloneValue } from './draft'
import { editableNetwork, materializeEditableNetwork } from './editable-network'
import { unbindNodeBindings } from './node-binding-unbind'
import {
  allParents,
  apply,
  bounds,
  clampConnectorPoint,
  contoursToNetwork,
  distance,
  edgePoints,
  inverse,
  pointInContours,
  strokeWalks,
  vertexIndex,
  worldMatrix,
} from './geometry'
import { uid, type DesignDocument, type DesignNode, type Matrix, type Network, type Point } from './model'
import { cleanupDeletedNodeMetadata, cleanupDeletedPatternSources } from './pattern-source-cleanup'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { prunePrototypeReferences } from './prototype'
import { isSketchHotspot } from './sketch-hotspot'
import { pruneDeletedSliceIncludedLayerIds } from './slice-ref-maintenance'
import { clearTextPathSource, linkedTextPathSourceId, TEXT_PATH_SOURCE_BINDING } from './text-path-link'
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

type BrushProbe = (local: Point) => boolean
type EraseProgress = { removed: [number, number][] }

function insideIntervals(c: Cubic, circles: Circle[], brushBox?: Box, probe?: BrushProbe): [number, number][] {
  if (brushBox) {
    const cubicBox = bounds(c)
    if (!boxesOverlap(cubicBox, brushBox)) return []
  }
  const inside = probe ?? ((point: Point) => insidePoint(point, circles))
  const length = distance(c[0], c[1]) + distance(c[1], c[2]) + distance(c[2], c[3])
  let minRadius = Infinity
  for (const circle of circles) if (circle.r < minRadius) minRadius = circle.r
  const radius = Math.max(1e-3, minRadius)
  const steps = Math.max(8, Math.min(512, Math.ceil(length / (radius * 0.5))))
  const flags: boolean[] = []
  for (let i = 0; i <= steps; i++) flags.push(inside(pointAt(c, i / steps)))
  const refine = (lo: number, hi: number, wantInside: boolean) => {
    let a = lo, b = hi
    for (let i = 0; i < 18; i++) {
      const mid = (a + b) / 2
      if (inside(pointAt(c, mid)) === wantInside) b = mid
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

function vertexLookup(network: Network): Map<string, Network['vertices'][number]> {
  const vertices = new Map<string, Network['vertices'][number]>()
  for (const vertex of network.vertices) {
    if (!vertices.has(vertex.id)) vertices.set(vertex.id, vertex)
  }
  return vertices
}

function edgeCubic(
  vertices: Map<string, Network['vertices'][number]>,
  edge: Network['edges'][number],
): Cubic | null {
  const a = vertices.get(edge.from)
  const d = vertices.get(edge.to)
  if (!a || !d) return null
  return [a, edge.c1 || a, edge.c2 || d, d]
}

function cubicLength(c: Cubic): number {
  const steps = 24
  let length = 0
  let last = pointAt(c, 0)
  for (let i = 1; i <= steps; i++) {
    const next = pointAt(c, i / steps)
    length += distance(last, next)
    last = next
  }
  return length
}

/** A paint-bucket face only paints while its edges form one closed cycle. After
 * an eraser cut its pieces are open, and keeping them makes the kernel drop the
 * whole region. */
function faceRemainsClosed(edges: Network['edges'][number][], ids: string[]): boolean {
  const byId = new Map(edges.map(edge => [edge.id, edge]))
  const degree = new Map<string, number>()
  const neighbors = new Map<string, string[]>()
  for (const id of ids) {
    const edge = byId.get(id)
    if (!edge) return false
    for (const vertex of [edge.from, edge.to]) {
      degree.set(vertex, (degree.get(vertex) ?? 0) + 1)
      const list = neighbors.get(vertex)
      if (list) list.push(edge.from === vertex ? edge.to : edge.from)
      else neighbors.set(vertex, [edge.from === vertex ? edge.to : edge.from])
    }
  }
  if ([...degree.values()].some(value => value !== 2)) return false
  const seen = new Set<string>()
  const start = ids.length ? byId.get(ids[0])!.from : ''
  const pending = [start]
  while (pending.length) {
    const vertex = pending.pop()!
    if (seen.has(vertex)) continue
    seen.add(vertex)
    for (const next of neighbors.get(vertex) ?? []) pending.push(next)
  }
  return seen.size === degree.size
}

/** Open strokes keep untouched cubics. The span under the brush is removed and
 * new points sit on the original curve at the brush boundary. */
export function eraseStrokeNetwork(
  network: Network,
  circles: Circle[],
  progress?: EraseProgress,
  probe?: BrushProbe,
): Network | null | 'unchanged' {
  if (!circles.length || !network.edges.length) return 'unchanged'
  const brushBox = circlesBounds(circles)
  const vertices = vertexLookup(network)
  const next: Network = { vertices: [], edges: [], fillRule: network.fillRule }
  const keep = new Map<string, string>()
  const faceEdges = new Map<string, string[]>()
  // Width profiles and tilt samples are normalized over the whole guide path.
  // Record removed spans as global guide fractions so a split stroke can remap
  // them onto the surviving pieces instead of keeping stale positions.
  const edges = network.edges.map(edge => {
    const cubic = edgeCubic(vertices, edge)
    return { edge, cubic, length: progress && cubic ? cubicLength(cubic) : 0 }
  })
  const total = progress ? edges.reduce((sum, item) => sum + item.length, 0) : 0
  let traversed = 0
  let changed = false
  const reuse = (id: string, at: Point) => {
    const existing = keep.get(id)
    if (existing) return existing
    const copy = uid()
    keep.set(id, copy)
    const modes = network.curveModes
    if (modes && Object.hasOwn(modes,id)) (next.curveModes ??= {})[copy] = modes[id]
    next.vertices.push({ id: copy, x: at.x, y: at.y })
    return copy
  }
  for (const { edge, cubic, length } of edges) {
    if (!cubic) { changed = true; continue }
    const cuts = insideIntervals(cubic, circles, brushBox, probe)
    if (progress && total > 0 && cuts.length) {
      const base = traversed / total
      const share = length / total
      for (const [a, b] of cuts) progress.removed.push([base + a * share, base + b * share])
    }
    traversed += length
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
    // Keep paint-bucket regions whose edges survived as a closed cycle. A cut
    // edge contributes both halves in order; when every explicit face opens,
    // retain `filledFaces: []` instead of deleting it so remaining or re-closed
    // contours never flip to implicit fill-all (#7239).
    next.filledFaces = network.filledFaces.flatMap(face => {
      const mapped: string[] = []
      for (const id of face) {
        const edges = faceEdges.get(id)
        if (!edges) return []
        mapped.push(...edges)
      }
      return mapped.length && faceRemainsClosed(next.edges, mapped) ? [mapped] : []
    })
  }
  return next
}

function circlePoly(center: Point, radius: number, map?: (point: Point) => Point): Point[] {
  const steps = 16
  return Array.from({ length: steps }, (_, i) => {
    const point = {
      x: center.x + Math.cos((i / steps) * Math.PI * 2) * radius,
      y: center.y + Math.sin((i / steps) * Math.PI * 2) * radius,
    }
    return map ? map(point) : point
  })
}

function networkContours(network: Network): Point[][] {
  const vertices = vertexIndex(network)
  return strokeWalks(network).flatMap(walk => {
    if (!walk.closed) return []
    const points = walk.edges.flatMap((step, index) => edgePoints(network, step.edge, step.reverse, 0.5, vertices).slice(index ? 1 : 0))
    return points.length >= 3 ? [points] : []
  })
}

type FlattenedSample = { point: Point; t: number }
type CurveProvenance = { edge: Network['edges'][number]; t: number }

/** Same adaptive recursion as `flattenCubic`, keeping each output endpoint's
 * source parameter so a boolean result can restore untouched cubic spans. */
function flattenCubicWithT(a: Point, b: Point, c: Point, d: Point, tolerance: number, depth = 0, t0 = 0, t1 = 1): FlattenedSample[] {
  if (depth >= 14 || Math.max(segmentDistance(b, a, d), segmentDistance(c, a, d)) <= tolerance) {
    return [{ point: a, t: t0 }, { point: d, t: t1 }]
  }
  const midT = (t0 + t1) / 2
  const ab = { x: a.x + (b.x - a.x) / 2, y: a.y + (b.y - a.y) / 2 }
  const bc = { x: b.x + (c.x - b.x) / 2, y: b.y + (c.y - b.y) / 2 }
  const cd = { x: c.x + (d.x - c.x) / 2, y: c.y + (d.y - c.y) / 2 }
  const abc = { x: ab.x + (bc.x - ab.x) / 2, y: ab.y + (bc.y - ab.y) / 2 }
  const bcd = { x: bc.x + (cd.x - bc.x) / 2, y: bc.y + (cd.y - bc.y) / 2 }
  const mid = { x: abc.x + (bcd.x - abc.x) / 2, y: abc.y + (bcd.y - abc.y) / 2 }
  return [
    ...flattenCubicWithT(a, ab, abc, mid, tolerance, depth + 1, t0, midT).slice(0, -1),
    ...flattenCubicWithT(mid, bcd, cd, d, tolerance, depth + 1, midT, t1),
  ]
}

/** Index every sampled contour point back to its source edge and parameter. */
function curveProvenance(network: Network): Map<string, CurveProvenance[]> {
  const vertices = vertexIndex(network)
  const map = new Map<string, CurveProvenance[]>()
  const key = (point: Point) => `${Math.round(point.x * 1e4)},${Math.round(point.y * 1e4)}`
  for (const walk of strokeWalks(network)) {
    if (!walk.closed) continue
    for (const step of walk.edges) {
      const edge = step.edge
      const a = vertices.get(edge.from), d = vertices.get(edge.to)
      if (!a || !d) continue
      const c1 = step.reverse ? (edge.c2 || d) : (edge.c1 || a)
      const c2 = step.reverse ? (edge.c1 || a) : (edge.c2 || d)
      const samples = flattenCubicWithT(a, c1, c2, d, 0.5)
      for (const sample of samples) {
        const k = key(sample.point)
        const provenance = { edge, t: step.reverse ? 1 - sample.t : sample.t }
        const existing = map.get(k)
        if (existing) existing.push(provenance)
        else map.set(k, [provenance])
      }
    }
  }
  return map
}

function reverseCubic(c: Cubic): Cubic {
  return [c[3], c[2], c[1], c[0]]
}

/** Rebuild a boolean contour list while restoring cubic edges whose surviving
 * points still sit on the original curve. The erased notch stays a polyline;
 * untouched ellipse/path spans remain real Beziers. */
function curvesPreservingNetwork(contours: Point[][], provenance: Map<string, CurveProvenance[]>, network: Network): Network {
  const key = (point: Point) => `${Math.round(point.x * 1e4)},${Math.round(point.y * 1e4)}`
  const vertices = vertexIndex(network)
  const result: Network = { vertices: [], edges: [], fillRule: 'evenodd' }
  const vertexFor = new Map<string, string>()
  const idFor = (point: Point) => {
    const k = key(point)
    const existing = vertexFor.get(k)
    if (existing) return existing
    const id = uid()
    vertexFor.set(k, id)
    result.vertices.push({ id, x: point.x, y: point.y })
    return id
  }
  for (const loop of contours) {
    if (loop.length < 2) continue
    for (let i = 0; i < loop.length; i++) {
      const from = loop[i], to = loop[(i + 1) % loop.length]
      if (distance(from, to) <= 1e-9) continue
      const starts = provenance.get(key(from)) ?? []
      const ends = provenance.get(key(to)) ?? []
      const fromId = idFor(from), toId = idFor(to)
      let restored = false
      for (const start of starts) {
        for (const end of ends) {
          if (start.edge.id !== end.edge.id || Math.abs(start.t - end.t) <= 1e-9) continue
          const edge = start.edge
          const a = vertices.get(edge.from), d = vertices.get(edge.to)
          const c1 = edge.c1 || a, c2 = edge.c2 || d
          if (!a || !d || !c1 || !c2) continue
          const forward = start.t < end.t
          const cubic: Cubic = forward
            ? [a, c1, c2, d]
            : reverseCubic([a, c1, c2, d])
          const t0 = forward ? start.t : 1 - start.t
          const t1 = forward ? end.t : 1 - end.t
          const piece = sliceCubic(cubic, Math.min(t0, t1), Math.max(t0, t1))
          result.edges.push({
            id: uid(), from: fromId, to: toId,
            c1: { x: piece[1].x, y: piece[1].y },
            c2: { x: piece[2].x, y: piece[2].y },
          })
          restored = true
          break
        }
        if (restored) break
      }
      if (!restored) result.edges.push({ id: uid(), from: fromId, to: toId })
    }
  }
  return result
}

function capsulePoly(a: Point, b: Point, radius: number, map?: (point: Point) => Point): Point[] {
  if (distance(a, b) <= 1e-6) return circlePoly(a, radius, map)
  const angle = Math.atan2(b.y - a.y, b.x - a.x)
  const halfSteps = 8
  const raw: Point[] = []
  for (let i = 0; i <= halfSteps; i++) {
    const theta = angle - Math.PI / 2 + (i / halfSteps) * Math.PI
    raw.push({ x: b.x + Math.cos(theta) * radius, y: b.y + Math.sin(theta) * radius })
  }
  for (let i = 0; i <= halfSteps; i++) {
    const theta = angle + Math.PI / 2 + (i / halfSteps) * Math.PI
    raw.push({ x: a.x + Math.cos(theta) * radius, y: a.y + Math.sin(theta) * radius })
  }
  return map ? raw.map(map) : raw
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

function capsuleShapesForBox(circles: Circle[], targetBox: Box, toLocal?: (point: Point) => Point): Point[][][] {
  if (!circles.length) return []
  const radius = Math.max(1e-3, Math.min(...circles.map(circle => circle.r)))
  const simplified = simplifyPolyline(circles, Math.max(radius * 0.05, 1e-3))
  if (simplified.length === 1) {
    const only = simplified[0]
    const box = { x: only.c.x - only.r, y: only.c.y - only.r, width: only.r * 2, height: only.r * 2 }
    return boxesOverlap(box, targetBox) ? [[circlePoly(only.c, only.r, toLocal)]] : []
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
    if (boxesOverlap(box, targetBox)) shapes.push([capsulePoly(a.c, b.c, r, toLocal)])
  }
  return shapes
}

/** Filled shapes lose the brush region and stay one layer. Untouched cubics are
 * rebuilt from the flattened outline, which is the subtraction boundary. */
export function eraseFilledNetwork(
  network: Network,
  circles: Circle[],
  space?: { toLocal: (point: Point) => Point; toWorld: (point: Point) => Point },
): Network | null | 'unchanged' {
  const contours = networkContours(network)
  if (!contours.length) {
    if (!space) return eraseStrokeNetwork(network, circles)
    const local = circles.map(circle => {
      const center = space.toLocal(circle.c)
      const rx = distance(center, space.toLocal({ x: circle.c.x + circle.r, y: circle.c.y }))
      const ry = distance(center, space.toLocal({ x: circle.c.x, y: circle.c.y + circle.r }))
      return { c: center, r: Math.max(1e-3, rx, ry) }
    })
    return eraseStrokeNetwork(network, local, undefined, point => insidePoint(space.toWorld(point), circles))
  }
  const brushBox = circlesBounds(circles)
  const vertices = vertexLookup(network)
  const probe = space ? (local: Point) => insidePoint(space.toWorld(local), circles) : undefined
  const hitsOutline = network.edges.some(edge => {
    const cubic = edgeCubic(vertices, edge)
    return !!cubic && insideIntervals(cubic, circles, space ? undefined : brushBox, probe).length > 0
  })
  const hitsInterior = circles.some(circle => {
    const center = space ? space.toLocal(circle.c) : circle.c
    return pointInContours(center, contours, network.fillRule)
  })
  if (!hitsOutline && !hitsInterior) return 'unchanged'
  try {
    const shapeBox = bounds(contours.flat())
    const targetBox = space
      ? bounds(contours.flat().map(point => space.toWorld(point)))
      : shapeBox
    const shapes = capsuleShapesForBox(circles, targetBox, space?.toLocal)
    if (!shapes.length) return 'unchanged'
    let current = contours
    for (let offset = 0; offset < shapes.length; offset += FILLED_CAPSULE_BATCH) {
      const batch = shapes.slice(offset, offset + FILLED_CAPSULE_BATCH)
      const footprint = batch.length === 1 ? batch[0] : booleanContours(batch, 'union')
      current = booleanContours([current, footprint], 'subtract')
      if (!current.length) return null
    }
    const rebuilt = curvesPreservingNetwork(current, curveProvenance(network), network)
    rebuilt.fillRule = 'evenodd'
    return restoreCurveModes(network, rebuilt.edges.length ? rebuilt : contoursToNetwork(current))
  } catch {
    if (!space) return eraseStrokeNetwork(network, circles)
    const local = circles.map(circle => {
      const center = space.toLocal(circle.c)
      const edge = space.toLocal({ x: circle.c.x + circle.r, y: circle.c.y })
      return { c: center, r: Math.max(1e-3, distance(center, edge)) }
    })
    return eraseStrokeNetwork(network, local, undefined,
      point => insidePoint(space.toWorld(point), circles))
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
 * user; the eraser must never rewrite them silently. User-authored nodes
 * assigned inside component `slotContents` remain erasable while the instance
 * and intermediate slot host chain stay visible and unmasked (#7430). */
function pageNodeIds(doc: DesignDocument, pageId: string) {
  if (isProtectedPage(doc, pageId)) return []
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return []
  const parents = allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const ids: string[] = []
  const seen = new Set<string>()
  const slotChainVisible = (rootId: string, ownerId: string): boolean => {
    let at = parents.get(rootId)
    const visited = new Set<string>()
    while (at && at !== ownerId && doc.nodes[at]) {
      if (visited.has(at)) return false
      visited.add(at)
      const ancestor = doc.nodes[at]
      if (!ancestor.visible || ancestor.mask) return false
      at = parents.get(at)
    }
    return at === ownerId
  }
  const visit = (id: string, ancestorsVisible: boolean) => {
    if (seen.has(id)) return
    seen.add(id)
    const node = doc.nodes[id]
    if (!node || node.mask) return
    if (protectedNodeReason(doc, id, protectedScope) !== null) return
    const visible = ancestorsVisible && node.visible
    if (node.instance) {
      if (visible && node.instance.slotContents) {
        for (const roots of Object.values(node.instance.slotContents)) {
          for (const rootId of roots) {
            const rootNode = doc.nodes[rootId]
            if (!rootNode || rootNode.instanceOrigin) continue
            if (slotChainVisible(rootId, node.id)) visit(rootId, true)
          }
        }
      }
      return
    }
    if (node.instanceOrigin || node.booleanOperation) return
    if (visible) ids.push(id)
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
  // The painted band extends beyond the centerline; include the widest local
  // stroke/brush in world units so edge hits reach the candidate index.
  const ink = inkHalfWidth(node) * Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]))
  const reach = radius + ink
  const box = bounds(points.map(point => apply(matrix, point)))
  return { x: box.x - reach, y: box.y - reach, width: box.width + reach * 2, height: box.height + reach * 2 }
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

function subNetworkForEdges(source: Network, edgeIds: ReadonlySet<string>): Network {
  const edges = source.edges.filter(edge => edgeIds.has(edge.id))
  const used = new Set<string>()
  for (const edge of edges) {
    used.add(edge.from)
    used.add(edge.to)
  }
  return {
    vertices: source.vertices.filter(vertex => used.has(vertex.id)),
    edges,
    fillRule: source.fillRule,
  }
}

function closedLoopEdgeLists(network: Network): string[][] {
  return strokeWalks(network)
    .filter(walk => walk.closed && walk.edges.length > 0)
    .map(walk => walk.edges.map(step => step.edge.id))
}

// Boolean reconstruction and selective face welding allocate fresh ids.
// Only unambiguous surviving anchors inherit modes. Never assign a new cut
// point the smoothing mode of a nearby, removed vertex.
function restoreCurveModes(source: Network, result: Network): Network {
  const modes = source.curveModes
  if (!modes) return result
  const original = new Map<string, string | undefined>()
  for (const vertex of source.vertices) {
    const key = pointWeldKey(vertex)
    original.set(key, original.has(key) ? undefined : vertex.id)
  }
  for (const vertex of result.vertices) {
    const id = original.get(pointWeldKey(vertex))
    if (id && Object.hasOwn(modes,id)) (result.curveModes ??= {})[vertex.id] = modes[id]
  }
  return result
}

function pointWeldKey(point: Point): string {
  return `${Math.round(point.x * 1e4)},${Math.round(point.y * 1e4)}`
}

function mergeSelectiveNetworks(
  parts: ReadonlyArray<{ network: Network; filledFaces?: string[][] }>,
  fillRule: Network['fillRule'],
): Network | null {
  const out: Network = { vertices: [], edges: [], fillRule, filledFaces: [] }
  const vertexByKey = new Map<string, string>()
  const edgeBySig = new Map<string, string>()
  const seenFaces = new Set<string>()

  const getVertex = (pt: Point): string => {
    const key = pointWeldKey(pt)
    const existing = vertexByKey.get(key)
    if (existing) return existing
    const id = uid()
    vertexByKey.set(key, id)
    out.vertices.push({ id, x: pt.x, y: pt.y })
    return id
  }

  for (const part of parts) {
    const byId = vertexLookup(part.network)
    const edgeRemap = new Map<string, string>()
    for (const edge of part.network.edges) {
      const a = byId.get(edge.from)
      const b = byId.get(edge.to)
      if (!a || !b) continue
      const from = getVertex(a)
      const to = getVertex(b)
      if (from === to && !edge.c1 && !edge.c2) continue
      const sig = (() => {
        if (!edge.c1 && !edge.c2) {
          return from <= to ? `${from}|${to}|S` : `${to}|${from}|S`
        }
        const c1Key = edge.c1 ? pointWeldKey(edge.c1) : 'N'
        const c2Key = edge.c2 ? pointWeldKey(edge.c2) : 'N'
        const fwd = `${from}|${to}|C|${c1Key}|${c2Key}`
        const rev = `${to}|${from}|C|${c2Key}|${c1Key}`
        return fwd <= rev ? fwd : rev
      })()
      const existingEdge = edgeBySig.get(sig)
      if (existingEdge) {
        edgeRemap.set(edge.id, existingEdge)
        continue
      }
      const id = uid()
      edgeBySig.set(sig, id)
      edgeRemap.set(edge.id, id)
      out.edges.push({
        id,
        from,
        to,
        ...(edge.c1 ? { c1: { ...edge.c1 } } : {}),
        ...(edge.c2 ? { c2: { ...edge.c2 } } : {}),
      })
    }
    for (const face of part.filledFaces ?? []) {
      const mapped: string[] = []
      let complete = true
      for (const id of face) {
        const nextId = edgeRemap.get(id)
        if (!nextId) {
          complete = false
          break
        }
        mapped.push(nextId)
      }
      if (!complete || !mapped.length || !faceRemainsClosed(out.edges, mapped)) continue
      const faceKey = [...new Set(mapped)].sort().join(',')
      if (!seenFaces.has(faceKey)) {
        seenFaces.add(faceKey)
        out.filledFaces?.push(mapped)
      }
    }
  }
  return out.edges.length ? out : null
}

/** Selectively erase a paint-bucket vector network that explicitly lists
 * `filledFaces`: boolean-subtract only the filled faces and stroke-erase any
 * unfilled edges, preserving hollow faces and explicit `filledFaces` semantics. */
function eraseSelectiveFilledNetwork(
  source: Network,
  worldBrushCircles: Circle[],
  space: { toLocal: (point: Point) => Point; toWorld: (point: Point) => Point },
  localStrokeCircles: Circle[],
  worldStrokeProbe: BrushProbe,
): Network | null | 'unchanged' {
  const faces = source.filledFaces ?? []
  const filledEdgeIds = new Set<string>()
  for (const face of faces) {
    for (const edgeId of face) filledEdgeIds.add(edgeId)
  }
  const unfilledEdgeIds = new Set<string>()
  for (const edge of source.edges) {
    if (!filledEdgeIds.has(edge.id)) unfilledEdgeIds.add(edge.id)
  }

  let changed = false
  const parts: Array<{ network: Network; filledFaces?: string[][] }> = []

  for (const face of faces) {
    const faceSet = new Set(face)
    const sub = subNetworkForEdges(source, faceSet)
    if (!sub.edges.length) continue
    const erased = eraseFilledNetwork(sub, worldBrushCircles, space)
    if (erased === 'unchanged') {
      parts.push({ network: sub, filledFaces: [face] })
    } else if (erased === null) {
      changed = true
    } else {
      changed = true
      parts.push({ network: erased, filledFaces: closedLoopEdgeLists(erased) })
    }
  }

  if (unfilledEdgeIds.size > 0) {
    const unfilledSub = subNetworkForEdges(source, unfilledEdgeIds)
    const erased = eraseStrokeNetwork(unfilledSub, localStrokeCircles, undefined, worldStrokeProbe)
    if (erased === 'unchanged') {
      parts.push({ network: unfilledSub })
    } else if (erased === null) {
      changed = true
    } else {
      changed = true
      parts.push({ network: erased })
    }
  }

  if (!changed) return 'unchanged'
  if (!parts.length) return null
  const merged = mergeSelectiveNetworks(parts, source.fillRule)
  return merged && restoreCurveModes(source, merged)
}

function isErasableNode(doc: DesignDocument, node: DesignNode | undefined): node is DesignNode {
  return !!node && node.visible && !node.mask && ERASABLE.has(node.kind) &&
    !node.instance && !node.instanceOrigin && !node.component && !node.componentSet &&
    !node.connector && !node.board && !isSketchHotspot(doc, node)
}

export function createEraserPlanCache(doc: DesignDocument, pageId: string, radius: number): EraserPlanCache {
  if (!Number.isFinite(radius) || radius <= 0) {
    throw new Error('Eraser plan cache requires a positive finite radius')
  }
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
    if (!isErasableNode(doc, node)) return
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
): EraserEdit | 'unchanged' | 'rejected' {
  const node = doc.nodes[id]
  if (!isErasableNode(doc, node)) return 'unchanged'
  if (lockedNode(doc, id, parents)) return 'rejected'
  let source: Network
  try { source = editableNetwork(node) } catch { return 'unchanged' }
  const matrix = worldMatrix(doc, id, parents)
  const determinant = matrix[0]*matrix[3] - matrix[1]*matrix[2]
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) return 'rejected'
  const inverseMatrix = inverse(matrix)
  if (!inverseMatrix.every(Number.isFinite)) return 'rejected'
  // A vector brush owns its painted body. Its guide network is the editable
  // stroke even when the brush fill is visible, so route it through the stroke
  // cut instead of subtracting the guide contour from its own fill. Open paths,
  // zero-opacity fills, and explicitly hollow `filledFaces: []` loops have no
  // painted interior to boolean-subtract, so route them through stroke cuts
  // (#7011, #7239). Selective `filledFaces` boolean-subtracts only filled faces.
  const ref = node.styleRefs?.fills
  const shared = ref && !node.sketchLayerStyleOverridden ? doc.designSystem?.styles[ref] : undefined
  const fills = shared?.kind === 'paint' && Array.isArray(shared.value) ? shared.value as DesignNode['fills'] : node.fills
  const hasVisibleFill = fills.some(paint => paint.visible && paint.opacity > 0)
  const selectiveFilled = !node.vectorBrush && hasVisibleFill && (source.filledFaces?.length ?? 0) > 0
  const filled = !node.vectorBrush && hasVisibleFill && source.filledFaces === undefined && networkContours(source).length > 0
  const remapsProfile = node.strokes.some(stroke => stroke.widthProfile?.length) ||
    !!node.vectorBrush?.tiltSamples?.length
  const progress: EraseProgress | undefined = remapsProfile ? { removed: [] } : undefined
  const ink = inkHalfWidth(node)
  const worldInk = ink * Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]))
  const worldCircles = circles.map(circle => ({ c: circle, r: circle.r + worldInk }))
  const worldSpace = {
    toLocal: (point: Point) => apply(inverseMatrix, point),
    toWorld: (point: Point) => apply(matrix, point),
  }
  const worldBrushCircles = circles.map(circle => ({ c: circle, r: circle.r }))
  const worldStrokeProbe: BrushProbe = point => insidePoint(apply(matrix, point), worldCircles)
  const erased = selectiveFilled
    ? eraseSelectiveFilledNetwork(source, worldBrushCircles, worldSpace, localCircles(matrix, inverseMatrix, circles, ink), worldStrokeProbe)
    : filled
      ? eraseFilledNetwork(source, worldBrushCircles, worldSpace)
      : eraseStrokeNetwork(source, localCircles(matrix, inverseMatrix, circles, ink), progress, worldStrokeProbe)
  if (erased === 'unchanged') return 'unchanged'
  if (!erased) return { id, kind: 'delete' }
  const next = materializeEditableNetwork(node, erased)
  if (progress?.removed.length) remapErasureProfiles(next, progress.removed)
  const parentId = parents.get(id)
  compactNetworkBounds(next, parentId ? doc.nodes[parentId] : undefined)
  return { id, kind: 'update', node: next }
}

/** Local half-width of the painted band: eraser hits must include the stroke
 * and brush body, including outside-aligned strokes and variable width profiles,
 * not only the centerline (#7011). */
function inkHalfWidth(node: DesignNode) {
  const sideMax = node.strokeWeights
    ? node.strokeWeights.reduce((max, weight) => (Number.isFinite(weight) ? Math.max(max, weight) : max), 0)
    : 0
  const stroke = node.strokes
    .filter(stroke => stroke.visible && Number.isFinite(stroke.width) && stroke.width > 0)
    .reduce((widest, stroke) => {
      const width = Math.max(stroke.width, sideMax)
      const profileScale = stroke.widthProfile?.length
        ? stroke.widthProfile.reduce(
            (max, pt) => Math.max(max, Number.isFinite(pt.left) ? pt.left : 0, Number.isFinite(pt.right) ? pt.right : 0),
            0,
          )
        : 1
      const half = (width / 2) * Math.max(1, profileScale)
      const reach = stroke.align === 'outside' ? Math.max(width, half * 2) : half
      return Math.max(widest, reach)
    }, 0)
  const brush = node.vectorBrush && Number.isFinite(node.vectorBrush.width) && node.vectorBrush.width > 0
    ? node.vectorBrush.width / 2
    : 0
  return Math.max(stroke, brush)
}

function keptIntervals(removed: [number, number][]) {
  const merged = [...removed]
    .filter(([a, b]) => b > a)
    .sort((left, right) => left[0] - right[0])
    .reduce<[number, number][]>((out, [a, b]) => {
      const last = out.at(-1)
      if (last && a <= last[1] + 1e-9) last[1] = Math.max(last[1], b)
      else out.push([a, b])
      return out
    }, [])
  const kept: [number, number][] = []
  let cursor = 0
  for (const [a, b] of merged) {
    if (a - cursor > 1e-6) kept.push([cursor, a])
    cursor = Math.max(cursor, b)
  }
  if (1 - cursor > 1e-6) kept.push([cursor, 1])
  return kept
}

/** Re-map normalized width-profile/tilt samples over the surviving pieces.
 * Values at each new boundary are interpolated from the authored curve. */
function remapProfile<T extends { position: number }>(
  points: T[],
  kept: [number, number][],
  blend: (a: T, b: T, t: number) => Omit<T, 'position'>,
  limit: number,
): T[] {
  if (!points.length || !kept.length) return []
  const sorted = [...points].sort((a, b) => a.position - b.position)
  const at = (position: number): Omit<T, 'position'> => {
    if (position <= sorted[0].position) return blend(sorted[0], sorted[0], 0)
    if (position >= sorted[sorted.length - 1].position)
      return blend(sorted[sorted.length - 1], sorted[sorted.length - 1], 0)
    for (let i = 1; i < sorted.length; i++) {
      if (position <= sorted[i].position) {
        const a = sorted[i - 1], b = sorted[i]
        const span = b.position - a.position
        const t = span <= 1e-9 ? 0 : (position - a.position) / span
        return blend(a, b, t)
      }
    }
    return blend(sorted[0], sorted[0], 0)
  }
  const total = kept.reduce((sum, [a, b]) => sum + (b - a), 0)
  if (total <= 1e-9) return []
  const out: T[] = []
  let before = 0
  for (const [a, b] of kept) {
    const length = b - a
    const push = (position: number, values: Omit<T, 'position'>) => {
      const value = { ...values, position: (before + position - a) / total } as T
      const last = out.at(-1)
      if (!last) { out.push(value); return }
      const gap = value.position - last.position
      if (gap >= 2e-6) { out.push(value); return }
      if (value.position > 2e-6 && value.position < 1 - 2e-6) {
        // Both sides of a cut meet at one normalized position. Keep both
        // boundary values so each surviving piece keeps its own width/tilt.
        // Two microseconds of separation also survives floating-point
        // rounding: admission requires adjacent positions to differ by >= 1e-6.
        last.position = value.position - 2e-6
        out.push(value)
      } else {
        out[out.length - 1] = value
      }
    }
    push(a, at(a))
    for (const point of sorted) {
      if (point.position > a + 1e-9 && point.position < b - 1e-9) {
        const { position, ...values } = point
        push(position, values as Omit<T, 'position'>)
      }
    }
    push(b, at(b))
    before += length
  }
  for (const sample of out) sample.position = Math.max(0, Math.min(1, sample.position))
  if (out.length <= limit) return out
  return Array.from({ length: limit }, (_, index) =>
    out[Math.round(index * (out.length - 1) / (limit - 1))])
}

function remapErasureProfiles(node: DesignNode, removed: [number, number][]) {
  const kept = keptIntervals(removed)
  if (!kept.length) return
  for (const stroke of node.strokes) {
    if (!stroke.widthProfile?.length) continue
    const mapped = remapProfile(stroke.widthProfile, kept, (a, b, t) => ({
      left: a.left + (b.left - a.left) * t,
      right: a.right + (b.right - a.right) * t,
    }), 512)
    if (mapped.length) stroke.widthProfile = mapped
  }
  const samples = node.vectorBrush?.tiltSamples
  if (samples?.length) {
    const mapped = remapProfile(samples, kept, (a, b, t) => ({
      tiltX: a.tiltX + (b.tiltX - a.tiltX) * t,
      tiltY: a.tiltY + (b.tiltY - a.tiltY) * t,
    }), 512)
    if (mapped.length && node.vectorBrush) node.vectorBrush.tiltSamples = mapped
  }
}

/** The eraser can remove an entire side of a shape. Rebase the remaining
 * geometry onto a tight local origin so the layer box no longer contains a
 * strip of empty space (and child-relative transforms stay meaningful). */
function compactNetworkBounds(node: DesignNode, parentNode?: DesignNode) {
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
  const oldWidth = node.width
  const oldHeight = node.height
  const originMoved = Math.abs(minX) > 1e-9 || Math.abs(minY) > 1e-9
  const widthChanged = Math.abs(width - oldWidth) > 1e-9
  const heightChanged = Math.abs(height - oldHeight) > 1e-9
  if (originMoved || widthChanged || heightChanged) {
    const targetToSource: Matrix = [1, 0, 0, 1, minX, minY]
    const sourceSize = { width: oldWidth, height: oldHeight }
    const targetSize = { width, height }
    node.fills = node.fills.map(fill => rebasePaintGeometry(fill, sourceSize, targetSize, targetToSource))
    node.strokes = node.strokes.map(stroke => ({
      ...stroke,
      paint: rebasePaintGeometry(stroke.paint, sourceSize, targetSize, targetToSource),
    }))
  }
  const [a, b, c, d] = node.transform
  node.transform[4] += a * minX + c * minY
  node.transform[5] += b * minX + d * minY
  for (const vertex of network.vertices) { vertex.x -= minX; vertex.y -= minY }
  for (const edge of network.edges) {
    if (edge.c1) { edge.c1.x -= minX; edge.c1.y -= minY }
    if (edge.c2) { edge.c2.x -= minX; edge.c2.y -= minY }
  }
  const changedAxes: ('width' | 'height')[] = []
  if (Math.abs(width - oldWidth) > 1e-6) changedAxes.push('width')
  if (Math.abs(height - oldHeight) > 1e-6) changedAxes.push('height')
  if (changedAxes.length) {
    unbindNodeBindings(node, changedAxes)
    if (node.sizing && !node.sizing.absolute) {
      const parentMode = parentNode?.layout?.mode
      const inLayout = !!parentMode && parentMode !== 'none'
      for (const axis of changedAxes) {
        const mode = node.sizing[axis]
        if ((mode === 'fill' && inLayout) || mode === 'relative') {
          node.sizing[axis] = 'fixed'
          if (axis === 'width') delete node.sizing.widthRatio
          else delete node.sizing.heightRatio
        }
      }
      if (
        inLayout &&
        node.sizing.alignSelf === 'stretch' &&
        ((parentMode === 'horizontal' && changedAxes.includes('height')) ||
          (parentMode === 'vertical' && changedAxes.includes('width')) ||
          parentMode === 'grid')
      ) {
        // Preserve the sparse wire shape used by hydrateSizing (#6089).
        const sizing: Partial<typeof node.sizing> = node.sizing
        delete sizing.alignSelf
      }
      if (parentMode === 'grid' && changedAxes.includes('width') && node.sizing.justifySelf === 'stretch') {
        delete node.sizing.justifySelf
      }
    }
  }
  node.width = width
  node.height = height
}

function localCircles(matrix: Matrix, inverseMatrix: Matrix, circles: EraserCircle[], ink = 0): Circle[] {
  const sx = Math.hypot(matrix[0], matrix[1]) || 1
  const sy = Math.hypot(matrix[2], matrix[3]) || 1
  // A world circle maps to an ellipse under nonuniform scale. The smallest
  // axis is the conservative local radius for rejection and sampling; the
  // exact hit test runs in world space through `eraseOne`'s probe.
  const scale = 1 / Math.min(sx, sy)
  return circles.map(circle => ({ c: apply(inverseMatrix, circle), r: circle.r * scale + ink }))
}

export function planVectorEraser(
  doc: DesignDocument,
  pageId: string,
  points: Point[],
  radius: number,
  cache?: EraserPlanCache,
): { edits: EraserEdit[]; rejected: number } {
  if (isProtectedPage(doc, pageId)) return { edits: [], rejected: 0 }
  const samples = downsampleEraserPoints(points, radius)
  const circles = samples.map(point => ({ ...point, r: radius }))
  if (cache && cache.source === doc && cache.pageId === pageId && cache.radius === radius)
    return planWithCache(doc, cache, circles)
  const parents = allParents(doc)
  const edits: EraserEdit[] = []
  let rejected = 0
  for (const id of pageNodeIds(doc, pageId)) {
    const node = doc.nodes[id]
    if (!isErasableNode(doc, node)) continue
    if (!hitsBox(expandedBounds(doc, id, radius), circles)) continue
    const outcome = eraseOne(doc, id, circles, parents)
    if (outcome === 'rejected') { rejected++; continue }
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
    else if (outcome === 'rejected') {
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
  if (!edits.length) return
  const parents = allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const eligible = edits.filter(edit => {
    const previous = doc.nodes[edit.id]
    if (!previous) return false
    if (protectedNodeReason(doc, edit.id, protectedScope) !== null) return false
    if (lockedNode(doc, edit.id, parents)) return false
    return true
  })
  if (!eligible.length) return
  const hasDeletes = eligible.some(edit => edit.kind === 'delete')
  const beforeDoc = hasDeletes ? cloneValue(doc) : undefined
  const removed = new Set<string>()
  const deleteSubtree = (id: string) => {
    const target = doc.nodes[id]
    if (target) {
      for (const childId of [...target.children]) deleteSubtree(childId)
    }
    removed.add(id)
    delete doc.nodes[id]
  }
  for (const edit of eligible) {
    const previous = doc.nodes[edit.id]
    if (!previous) continue
    if (edit.kind === 'delete') {
      releaseSlotRoot(doc, edit.id)
      const parent = parents.get(edit.id)
      const list = doc.nodes[parent || '']?.children || doc.pages.find(page => page.id === parent)?.children
      if (list) {
        const index = list.indexOf(edit.id)
        if (index >= 0) list.splice(index, 1)
      }
      deleteSubtree(edit.id)
    } else {
      if (
        (edit.node.fills.some(fill => fill.transform != null) ||
          edit.node.strokes.some(stroke => stroke.paint.transform != null)) &&
        doc.schemaVersion < 4
      ) {
        doc.schemaVersion = 4
      }
      if (edit.node.network?.filledFaces !== undefined && doc.schemaVersion < 10) {
        doc.schemaVersion = 10
      }
      doc.nodes[edit.id] = edit.node
      rebaseNodeLocalGeometryAnimations(doc, previous, edit.node)
    }
  }
  if (removed.size > 0 && beforeDoc) {
    for (const candidate of Object.values(doc.nodes)) {
      const textSource = linkedTextPathSourceId(candidate)
      if (textSource && removed.has(textSource)) clearTextPathSource(candidate)
      if (candidate.instance?.overrides) {
        for (const [overrideKey, fields] of Object.entries(candidate.instance.overrides)) {
          const bindings = fields.bindings as Record<string, unknown> | undefined
          if (
            bindings &&
            typeof bindings === 'object' &&
            !Array.isArray(bindings) &&
            typeof bindings[TEXT_PATH_SOURCE_BINDING] === 'string' &&
            removed.has(bindings[TEXT_PATH_SOURCE_BINDING])
          ) {
            delete bindings[TEXT_PATH_SOURCE_BINDING]
            if (!Object.keys(bindings).length) delete fields.bindings
            if (!Object.keys(fields).length) delete candidate.instance.overrides[overrideKey]
          }
        }
      }
      const conn = candidate.connector
      if (!conn) continue
      for (const side of ['from', 'to'] as const) {
        const ep = conn[side]
        if (!ep.nodeId || !removed.has(ep.nodeId)) continue
        const old = beforeDoc.nodes[ep.nodeId]
        if (old && ep.anchor) {
          const pt = clampConnectorPoint(apply(worldMatrix(beforeDoc, ep.nodeId, parents), {
            x: old.width * ep.anchor.x,
            y: old.height * ep.anchor.y,
          }))
          if (pt) ep.point = pt
        }
        delete ep.nodeId
        delete ep.anchor
      }
    }
    if (doc.reviews?.length) {
      doc.reviews = doc.reviews.filter(
        review => !(review.kind === 'annotation' && review.nodeId && removed.has(review.nodeId)),
      )
      for (const review of doc.reviews) {
        if (!review.nodeId || !removed.has(review.nodeId)) continue
        if (beforeDoc.nodes[review.nodeId]) {
          review.position = apply(worldMatrix(beforeDoc, review.nodeId, parents), review.position)
        }
        delete review.nodeId
      }
    }
    pruneAnimations(doc)
    cleanupDeletedPatternSources(doc, removed)
    cleanupDeletedNodeMetadata(doc, removed)
    pruneDevMeasures(doc)
    prunePrototypeReferences(beforeDoc, doc)
    pruneDeletedSliceIncludedLayerIds(doc, removed, beforeDoc)
  }
}
