import {
  apply,
  authoredContours,
  contours,
  pointInContours,
  segmentDistance,
  strokeWalks,
  vertexIndex,
  walkPoints,
  worldMatrix,
  type ParentMap,
  type SceneEntry,
} from './geometry'
import { kernelGeometryNetwork } from './kernel/picking'
import { owningSiblingMask } from './mask-chain'
import { isEmptyLeafAlphaMask } from './mask-coverage'
import { selectionLocalBounds } from './canvas-view'
import { type Bounds, type CurveCommand, type DesignDocument, type DesignNode, type Matrix, type Network, type Point, type VectorGeometry } from './model'

export type SelectionFillRule = 'evenodd' | 'nonzero'
export type SelectionLoop = { points: Point[]; closed: boolean }
export type SelectionOutline = { loops: SelectionLoop[]; filled: boolean; fillRule: SelectionFillRule }
export type SelectionConstraint = { loops: Point[][]; fillRule: SelectionFillRule }

const EDGE_EPSILON = 1e-9

function segmentIntersection(a: Point, b: Point, c: Point, d: Point): Point | null {
  const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y
  const denominator = rx * sy - ry * sx
  if (Math.abs(denominator) < 1e-12) return null
  const qx = c.x - a.x, qy = c.y - a.y
  const t = (qx * sy - qy * sx) / denominator
  const u = (qx * ry - qy * rx) / denominator
  if (t < -EDGE_EPSILON || t > 1 + EDGE_EPSILON || u < -EDGE_EPSILON || u > 1 + EDGE_EPSILON) return null
  return { x: a.x + rx * t, y: a.y + ry * t }
}

function loopEdges(loop: SelectionLoop): [Point, Point][] {
  const points = loop.points
  if (points.length < 2) return []
  const edges = points.length === 2 ? 1 : loop.closed ? points.length : points.length - 1
  return Array.from({ length: edges }, (_, index) => [points[index], points[(index + 1) % points.length]])
}

function onLoopEdges(point: Point, loops: readonly SelectionLoop[]): boolean {
  for (const loop of loops) {
    for (const [a, b] of loopEdges(loop))
      if (segmentDistance(point, a, b) <= EDGE_EPSILON) return true
  }
  return false
}

function pointOnLoops(point: Point, loops: readonly (readonly Point[])[]): boolean {
  for (const points of loops) {
    if (points.length < 2) continue
    const edges = points.length === 2 ? 1 : points.length
    for (let index = 0; index < edges; index++)
      if (segmentDistance(point, points[index], points[(index + 1) % points.length]) <= EDGE_EPSILON) return true
  }
  return false
}

function pointInLoops(point: Point, loops: Point[][], rule: SelectionFillRule): boolean {
  if (!loops.length) return false
  return pointInContours(point, loops, rule) || pointOnLoops(point, loops)
}

function closedLoops(outline: SelectionOutline): Point[][] {
  if (!outline.filled) return []
  return outline.loops
    .filter(loop => loop.closed && loop.points.length >= 3)
    .map(loop => loop.points)
}

function outlineContainsPoint(outline: SelectionOutline, point: Point): boolean {
  const filled = closedLoops(outline)
  if (filled.length && pointInContours(point, filled, outline.fillRule)) return true
  return onLoopEdges(point, outline.loops)
}

function boundsLoops(bounds: Bounds): Point[][] {
  return [[
    { x: bounds.x, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
    { x: bounds.x, y: bounds.y + bounds.height },
  ]]
}

export function areaConstraint(area: Bounds): SelectionConstraint {
  return { loops: boundsLoops(area), fillRule: 'evenodd' }
}

export function polygonConstraint(points: readonly Point[]): SelectionConstraint {
  return { loops: [points.map(point => ({ x: point.x, y: point.y }))], fillRule: 'evenodd' }
}

export function entryBoundsOutline(entry: SceneEntry): SelectionOutline {
  return { loops: boundsLoops(entry.bounds).map(points => ({ points, closed: true })), filled: true, fillRule: 'evenodd' }
}

function hasVisibleFill(node: DesignNode): boolean {
  return node.fills.some(paint => paint.visible !== false && (paint.opacity ?? 1) > 0)
}

function networkLoops(network: Network, matrix: Matrix): SelectionLoop[] {
  const vertices = vertexIndex(network)
  return strokeWalks(network).map(walk => ({
    points: walkPoints(network, walk, vertices).map(point => apply(matrix, point)),
    closed: walk.closed,
  })).filter(loop => loop.points.length >= 2)
}

function sampleCurveCommandLoops(commands: readonly CurveCommand[] | undefined, matrix: Matrix): SelectionLoop[] {
  if (!commands?.length) return []
  const loops: SelectionLoop[] = []
  let current: Point[] = []
  const flush = (closed: boolean) => {
    if (current.length >= 2) loops.push({ points: current.map(point => apply(matrix, point)), closed })
    current = []
  }
  for (const command of commands) {
    if (command === 'close') {
      flush(true)
      continue
    }
    if ('move' in command) {
      flush(false)
      current = [{ x: command.move[0], y: command.move[1] }]
    } else if ('line' in command) {
      current.push({ x: command.line[0], y: command.line[1] })
    } else if ('quad' in command) {
      const start = current.at(-1)
      if (!start) continue
      const [cx, cy, ex, ey] = command.quad
      for (let i = 1; i <= 12; i++) {
        const t = i / 12, u = 1 - t
        current.push({
          x: u * u * start.x + 2 * u * t * cx + t * t * ex,
          y: u * u * start.y + 2 * u * t * cy + t * t * ey,
        })
      }
    } else if ('cubic' in command) {
      const start = current.at(-1)
      if (!start) continue
      const [x1, y1, x2, y2, ex, ey] = command.cubic
      for (let i = 1; i <= 16; i++) {
        const t = i / 16, u = 1 - t
        current.push({
          x: u * u * u * start.x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * ex,
          y: u * u * u * start.y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * ey,
        })
      }
    }
  }
  flush(false)
  return loops
}

function vectorGeometryLoops(geometry: VectorGeometry, matrix: Matrix): SelectionLoop[] {
  try {
    const network = kernelGeometryNetwork(geometry)
    const loops = networkLoops(network, matrix)
    if (loops.length) return loops
  } catch (error) {
    void error
  }
  const strokeLoops = sampleCurveCommandLoops(geometry.stroke, matrix)
  const fillLoops = sampleCurveCommandLoops(geometry.fill, matrix)
  if (strokeLoops.length && fillLoops.length) return [...fillLoops, ...strokeLoops]
  return strokeLoops.length ? strokeLoops : fillLoops
}

/** A marquee outline is a list of independent subpaths. Open paths must not be
 * treated as a closed filled contour, and separate subpaths must not be bridged
 * into one polygon. Containers contribute their transformed oriented box so a
 * rotated frame is hit by its actual rectangle, not its larger AABB. */
export function entryOutline(document: DesignDocument, entry: SceneEntry): SelectionOutline | null {
  const node = document.nodes[entry.id]
  if (!node) return null
  const fillRule: SelectionFillRule = (node.network?.fillRule ?? node.vectorGeometry?.fillRule) === 'nonzero' ? 'nonzero' : 'evenodd'
  if (node.booleanOperation) {
    const loops = contours(node).map(points => ({ points: points.map(point => apply(entry.matrix, point)), closed: true }))
    if (!loops.length) return null
    return { loops, filled: hasVisibleFill(node), fillRule }
  }
  const container = node.kind === 'group' || node.kind === 'frame' || node.kind === 'section' ||
    node.component || node.instance || node.componentSet
  if (container) {
    // Unrotated containers keep the cheaper axis-aligned bounds path.
    if (entry.matrix[1] === 0 && entry.matrix[2] === 0) return null
    const filled = node.kind === 'group' ? true : hasVisibleFill(node)
    const hasStyledCorners = node.kind !== 'group' && (
      node.radii.some(radius => radius > 0) ||
      node.cornerStyle !== undefined ||
      node.cornerStyles !== undefined
    )
    if (hasStyledCorners) {
      const sourceContours = node.cornerStyle || node.cornerStyles ? authoredContours(node) : contours(node)
      const resolvedContours = sourceContours.length ? sourceContours : contours(node)
      const loops = resolvedContours
        .filter(points => points.length >= 2)
        .map(points => ({ points: points.map(point => apply(entry.matrix, point)), closed: true }))
      if (loops.length) return { loops, filled, fillRule }
    }
    const box = node.kind === 'group' ? selectionLocalBounds(document, entry.id) : { x: 0, y: 0, width: node.width, height: node.height }
    const corners = [
      { x: box.x, y: box.y }, { x: box.x + box.width, y: box.y },
      { x: box.x + box.width, y: box.y + box.height }, { x: box.x, y: box.y + box.height },
    ].map(point => apply(entry.matrix, point))
    return { loops: [{ points: corners, closed: true }], filled, fillRule }
  }
  if (node.kind === 'line' && !node.network)
    return {
      loops: [{ points: [{ x: 0, y: 0 }, { x: node.width, y: node.height }].map(point => apply(entry.matrix, point)), closed: false }],
      filled: false,
      fillRule,
    }
  if (node.network) {
    const loops = networkLoops(node.network, entry.matrix)
    if (loops.length) {
      return {
        loops,
        filled: hasVisibleFill(node),
        fillRule,
      }
    }
  }
  if (node.vectorGeometry) {
    const loops = vectorGeometryLoops(node.vectorGeometry, entry.matrix)
    if (loops.length) {
      return {
        loops,
        filled: hasVisibleFill(node),
        fillRule,
      }
    }
  }
  const loops = contours(node).map(points => ({ points: points.map(point => apply(entry.matrix, point)), closed: true }))
  if (!loops.length) return null
  return { loops, filled: hasVisibleFill(node), fillRule }
}

/** Clip regions are the filling geometry of every `clip: true` ancestor AND
 * the sibling mask chain clipping the entry or its ancestors in world space.
 * The owning mask resolves like engine click picking (#5834): the nearest
 * active sibling mask below the layer (a hidden `shape` mask still clips),
 * honouring `maskChain: 'break'`, page-level masks included. Paint visibility
 * never disables a `clip: true` frame clip, while an alpha mask with
 * opacity <= 0 clips to an empty region (#4968). */
export function entryClipConstraints(document: DesignDocument, entry: SceneEntry, parents: ParentMap,
  cache?: Map<string, SelectionConstraint>): SelectionConstraint[] {
  const constraints: SelectionConstraint[] = []
  const nodeConstraint = (id: string, cacheKey: string, empty = false): SelectionConstraint => {
    const existing = cache?.get(cacheKey)
    if (existing) return existing
    const node = document.nodes[id]
    const constraint: SelectionConstraint = !node || empty ? { loops: [], fillRule: 'evenodd' } : (() => {
      const matrix = worldMatrix(document, id, parents)
      const loops = contours(node)
        .filter(points => points.length >= 2)
        .map(points => points.map(point => apply(matrix, point)))
      return {
        loops,
        fillRule: (node.network?.fillRule ?? node.vectorGeometry?.fillRule) === 'nonzero' ? 'nonzero' : 'evenodd',
      }
    })()
    cache?.set(cacheKey, constraint)
    return constraint
  }
  for (const id of entry.ancestors) {
    const node = document.nodes[id]
    if (!node?.clip) continue
    constraints.push(nodeConstraint(id, id))
  }
  const chain = [...entry.ancestors, entry.id]
  for (const id of chain) {
    const node = document.nodes[id]
    if (!node || node.maskChain === 'break') continue
    const owner = owningSiblingMask(document, parents.get(id), id)
    if (!owner || owner.self) continue
    const mask = owner.mask
    const outlineMask = mask.maskType === 'outline' || mask.maskType === 'shape'
    const emptyAlpha = !outlineMask && (mask.opacity <= 0 || isEmptyLeafAlphaMask(mask))
    constraints.push(nodeConstraint(mask.id, `mask:${mask.id}:${emptyAlpha ? 'empty' : 'solid'}`, emptyAlpha))
  }
  return constraints
}

/** Whether an entry's geometry intersects the intersection of all constraints.
 * Each constraint is a closed region; the outline may be filled or a bare
 * open/closed path (an unfilled shape only intersects through its path). */
export function outlineIntersectsConstraints(outline: SelectionOutline, constraints: readonly SelectionConstraint[]): boolean {
  if (!constraints.length) return false
  if (constraints.some(constraint => !constraint.loops.some(loop => loop.length >= 2))) return false
  const insideAll = (point: Point) =>
    constraints.every(constraint => pointInLoops(point, constraint.loops, constraint.fillRule))
  for (const loop of outline.loops) {
    for (const point of loop.points) if (insideAll(point)) return true
  }
  for (const loop of outline.loops) {
    for (const [a, b] of loopEdges(loop)) {
      for (const constraint of constraints) {
        for (const points of constraint.loops) {
          const edges = points.length === 2 ? 1 : points.length
          for (let index = 0; index < edges; index++) {
            const intersection = segmentIntersection(a, b, points[index], points[(index + 1) % points.length])
            if (intersection && insideAll(intersection)) return true
          }
        }
      }
    }
  }
  for (const constraint of constraints) {
    for (const points of constraint.loops) {
      for (const point of points) {
        if (insideAll(point) && outlineContainsPoint(outline, point)) return true
      }
    }
  }
  for (let first = 0; first < constraints.length; first++) {
    for (let second = first + 1; second < constraints.length; second++) {
      for (const firstLoop of constraints[first].loops) {
        const firstEdges = firstLoop.length === 2 ? 1 : firstLoop.length
        for (let firstEdge = 0; firstEdge < firstEdges; firstEdge++) {
          const a = firstLoop[firstEdge], b = firstLoop[(firstEdge + 1) % firstLoop.length]
          for (const secondLoop of constraints[second].loops) {
            const secondEdges = secondLoop.length === 2 ? 1 : secondLoop.length
            for (let secondEdge = 0; secondEdge < secondEdges; secondEdge++) {
              const intersection = segmentIntersection(a, b, secondLoop[secondEdge], secondLoop[(secondEdge + 1) % secondLoop.length])
              if (intersection && insideAll(intersection) && outlineContainsPoint(outline, intersection)) return true
            }
          }
        }
      }
    }
  }
  return false
}

const OUTSIDE_EPSILON = 1e-6

function pointInsideBounds(point: Point, area: Bounds): boolean {
  return point.x >= area.x && point.y >= area.y &&
    point.x <= area.x + area.width && point.y <= area.y + area.height
}

/** Whether the visible clipped geometry `outline ∩ clips` is non-empty and
 * lies entirely within `area`. Clipped-away overflow outside `clips` never
 * disqualifies a fully visible child from contained marquee selection (#6708). */
export function outlineContainedInArea(
  outline: SelectionOutline,
  area: Bounds,
  clips: readonly SelectionConstraint[],
): boolean {
  const allPointsInside = outline.loops.length > 0 &&
    outline.loops.every(loop => loop.points.every(point => pointInsideBounds(point, area)))
  if (allPointsInside) {
    return !clips.length || outlineIntersectsConstraints(outline, clips)
  }
  if (!clips.length) return false
  if (clips.some(constraint => !constraint.loops.some(loop => loop.length >= 2))) return false
  if (!outlineIntersectsConstraints(outline, clips)) return false
  // Fast path: if any active clip constraint lies wholly inside the marquee,
  // the non-empty visible intersection is guaranteed to lie inside it as well.
  if (clips.some(constraint =>
    constraint.loops.every(loop => loop.every(point => pointInsideBounds(point, area))),
  )) return true
  if (!outlineIntersectsConstraints(outline, [areaConstraint(area), ...clips])) return false
  // General case: check whether any part of `outline ∩ clips` leaks strictly
  // outside `area` into any of the four open half-planes around `area`.
  let minX = area.x, minY = area.y, maxX = area.x + area.width, maxY = area.y + area.height
  const include = (point: Point) => {
    if (point.x < minX) minX = point.x
    if (point.y < minY) minY = point.y
    if (point.x > maxX) maxX = point.x
    if (point.y > maxY) maxY = point.y
  }
  for (const loop of outline.loops) for (const point of loop.points) include(point)
  for (const clip of clips) for (const loop of clip.loops) for (const point of loop) include(point)
  const pad = Math.max(1024, (maxX - minX) + (maxY - minY))
  const extMinX = minX - pad, extMaxX = maxX + pad, extMinY = minY - pad, extMaxY = maxY + pad
  const rightEdge = area.x + area.width, bottomEdge = area.y + area.height
  const outsideStrips: SelectionConstraint[] = [
    areaConstraint({ x: extMinX, y: extMinY, width: (area.x - OUTSIDE_EPSILON) - extMinX, height: extMaxY - extMinY }),
    areaConstraint({ x: rightEdge + OUTSIDE_EPSILON, y: extMinY, width: extMaxX - (rightEdge + OUTSIDE_EPSILON), height: extMaxY - extMinY }),
    areaConstraint({ x: extMinX, y: extMinY, width: extMaxX - extMinX, height: (area.y - OUTSIDE_EPSILON) - extMinY }),
    areaConstraint({ x: extMinX, y: bottomEdge + OUTSIDE_EPSILON, width: extMaxX - extMinX, height: extMaxY - (bottomEdge + OUTSIDE_EPSILON) }),
  ]
  for (const strip of outsideStrips) {
    if (outlineIntersectsConstraints(outline, [...clips, strip])) return false
  }
  return true
}
