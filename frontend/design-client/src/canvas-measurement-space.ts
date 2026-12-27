import { selectionLocalBounds } from './canvas-view'
import { textMeasurementBounds } from './canvas-measurements'
import { apply, bounds, boxPoints, inverse, multiply, tryInverse, unionBounds, worldMatrix } from './geometry'
import type { TextVerticalMeasurement } from './kernel/picking'
import type { Bounds, DesignDocument, DesignNode, Matrix, Point } from './model'

export type LocalMeasurementSpace = {
  ownerId: string
  /** Owner world matrix; measurement points are authored in its local space. */
  transform: Matrix
  selection: Bounds
  target: Bounds
}

const SKEW_EPS = 1e-9
const rotated = (matrix: Matrix) => Math.abs(matrix[1]) > SKEW_EPS || Math.abs(matrix[2]) > SKEW_EPS

function ownerOf(doc: DesignDocument, parents: ReadonlyMap<string, string>, selectionIds: readonly string[], targetId: string) {
  if (!selectionIds.length || selectionIds.includes(targetId)) return null
  // Lowest common ancestor (LCA) inside the node tree so siblings in nested
  // groups inside a rotated frame still measure in the frame's local space (#4947).
  let common: string[] | null = null
  for (const selectionId of selectionIds) {
    const chain = new Set<string>()
    for (let at: string | undefined = selectionId; at; at = parents.get(at)) {
      chain.add(at)
      if (!doc.nodes[at]) break
    }
    common = common ? common.filter(at => chain.has(at)) : [...chain]
  }
  for (let at: string | undefined = targetId; at; at = parents.get(at)) {
    if (common?.includes(at)) return doc.nodes[at] ? at : null
    if (!doc.nodes[at]) break
  }
  return null
}

export type MeasurementTextMetrics = (node: DesignNode) => TextVerticalMeasurement | null

function boxInOwner(
  doc: DesignDocument,
  parents: ReadonlyMap<string, string>,
  ownerId: string,
  id: string,
  textMetrics?: MeasurementTextMetrics,
): Bounds | null {
  const ownerMatrix = worldMatrix(doc, ownerId, parents)
  const relative = id === ownerId ? [1, 0, 0, 1, 0, 0] as Matrix : multiply(inverse(ownerMatrix), worldMatrix(doc, id, parents))
  let box = bounds(boxPoints(selectionLocalBounds(doc, id)).map(point => apply(relative, point)))
  const node = doc.nodes[id]
  if (textMetrics && node?.kind === 'text') {
    const metrics = textMetrics(node)
    if (metrics) box = textMeasurementBounds(box, node.width, relative, metrics)
  }
  for (let at = parents.get(id); at; at = parents.get(at)) {
    const clip = doc.nodes[at]
    if (clip?.clip) {
      const clipBox = at === ownerId
        ? { x: 0, y: 0, width: clip.width, height: clip.height }
        : bounds(boxPoints({ x: 0, y: 0, width: clip.width, height: clip.height })
          .map(point => apply(multiply(inverse(ownerMatrix), worldMatrix(doc, at, parents)), point)))
      const x = Math.max(box.x, clipBox.x), y = Math.max(box.y, clipBox.y)
      const right = Math.min(box.x + box.width, clipBox.x + clipBox.width)
      const bottom = Math.min(box.y + box.height, clipBox.y + clipBox.height)
      if (right <= x || bottom <= y) return null
      box = { x, y, width: right - x, height: bottom - y }
    }
    if (at === ownerId) break
  }
  return box
}

const CLIP_EPS = 1e-9

function clipPolygonHalfPlane(
  poly: readonly Point[],
  inside: (p: Point) => boolean,
  intersect: (a: Point, b: Point) => Point,
): Point[] {
  if (!poly.length) return []
  const out: Point[] = []
  let prev = poly[poly.length - 1]
  let prevIn = inside(prev)
  for (let i = 0; i < poly.length; i++) {
    const curr = poly[i]
    const currIn = inside(curr)
    if (currIn) {
      if (!prevIn) out.push(intersect(prev, curr))
      out.push(curr)
    } else if (prevIn) {
      out.push(intersect(prev, curr))
    }
    prev = curr
    prevIn = currIn
  }
  return out
}

function clipPolygonToRect(poly: readonly Point[], rect: Bounds): Point[] {
  const minX = rect.x, maxX = rect.x + rect.width
  const minY = rect.y, maxY = rect.y + rect.height
  let p: Point[] = [...poly]
  p = clipPolygonHalfPlane(
    p,
    pt => pt.x >= minX - CLIP_EPS,
    (a, b) => {
      const dx = b.x - a.x
      const t = Math.abs(dx) <= 1e-12 ? 0 : (minX - a.x) / dx
      return { x: minX, y: a.y + (b.y - a.y) * t }
    },
  )
  p = clipPolygonHalfPlane(
    p,
    pt => pt.x <= maxX + CLIP_EPS,
    (a, b) => {
      const dx = b.x - a.x
      const t = Math.abs(dx) <= 1e-12 ? 0 : (maxX - a.x) / dx
      return { x: maxX, y: a.y + (b.y - a.y) * t }
    },
  )
  p = clipPolygonHalfPlane(
    p,
    pt => pt.y >= minY - CLIP_EPS,
    (a, b) => {
      const dy = b.y - a.y
      const t = Math.abs(dy) <= 1e-12 ? 0 : (minY - a.y) / dy
      return { x: a.x + (b.x - a.x) * t, y: minY }
    },
  )
  p = clipPolygonHalfPlane(
    p,
    pt => pt.y <= maxY + CLIP_EPS,
    (a, b) => {
      const dy = b.y - a.y
      const t = Math.abs(dy) <= 1e-12 ? 0 : (maxY - a.y) / dy
      return { x: a.x + (b.x - a.x) * t, y: maxY }
    },
  )
  return p
}

function polygonAreaAbs(poly: readonly Point[]): number {
  if (poly.length < 3) return 0
  let sum = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum) / 2
}

function clipWorldPolygonByRectTransform(
  poly: readonly Point[],
  clipMatrix: Matrix,
  width: number,
  height: number,
  preserveHairline: boolean,
): Point[] | null {
  if (!clipMatrix.every(Number.isFinite) || !(width > 0) || !(height > 0)) return null
  const inv = tryInverse(clipMatrix)
  if (!inv) return null
  const local = poly.map(pt => apply(inv, pt))
  if (local.some(pt => !Number.isFinite(pt.x) || !Number.isFinite(pt.y))) return null
  const clippedLocal = clipPolygonToRect(local, { x: 0, y: 0, width, height })
  if (!clippedLocal.length) return null
  if (preserveHairline) {
    const lb = bounds(clippedLocal)
    if (lb.width <= CLIP_EPS && lb.height <= CLIP_EPS) return null
  } else if (polygonAreaAbs(clippedLocal) <= CLIP_EPS) {
    return null
  }
  return clippedLocal.map(pt => apply(clipMatrix, pt))
}

/** Figma measures a child and its rotated frame in the frame's own axes. A
 * world-axis-aligned bounding box inflates distances by up to 100%+ at 45°.
 * This returns null whenever world AABB measurement is already exact: page
 * roots, unrelated layers, or an unrotated shared owner. */
export function clippedEntryBounds(
  doc: DesignDocument | undefined,
  entry: { id?: string; bounds: Bounds; ancestors: readonly string[]; matrix?: Matrix } | undefined,
  lookup: (id: string) => { bounds: Bounds; matrix?: Matrix } | undefined,
): Bounds | null {
  if (!entry) return null
  const clipAncestors: { id: string; node: DesignNode; entry: { bounds: Bounds; matrix?: Matrix } | undefined; matrix?: Matrix }[] = []
  let hasRotatedClip = false
  for (const ancestorId of entry.ancestors) {
    const node = doc?.nodes[ancestorId]
    if (!node?.clip) continue
    const ancestorEntry = lookup(ancestorId)
    let matrix = ancestorEntry?.matrix
    if (!matrix && doc) {
      const computed = worldMatrix(doc, ancestorId)
      if (computed.every(Number.isFinite) && rotated(computed)) matrix = computed
    }
    if (matrix && rotated(matrix)) hasRotatedClip = true
    clipAncestors.push({ id: ancestorId, node, entry: ancestorEntry, matrix })
  }
  if (!clipAncestors.length) return entry.bounds
  if (!hasRotatedClip) {
    let box = entry.bounds
    for (const { entry: ancestorEntry } of clipAncestors) {
      const clip = ancestorEntry?.bounds
      if (!clip) continue
      const x = Math.max(box.x, clip.x), y = Math.max(box.y, clip.y)
      const right = Math.min(box.x + box.width, clip.x + clip.width)
      const bottom = Math.min(box.y + box.height, clip.y + clip.height)
      if (right <= x || bottom <= y) return null
      box = { x, y, width: right - x, height: bottom - y }
    }
    return box
  }
  let poly: Point[]
  if (doc && entry.id && doc.nodes[entry.id] && entry.matrix && entry.matrix.every(Number.isFinite)) {
    const local = selectionLocalBounds(doc, entry.id)
    poly = boxPoints(local).map(pt => apply(entry.matrix as Matrix, pt))
    poly = clipPolygonToRect(poly, entry.bounds)
  } else {
    poly = boxPoints(entry.bounds)
  }
  if (!poly.length) return null
  const preserveHairline = polygonAreaAbs(poly) <= CLIP_EPS
  for (const { node, entry: ancestorEntry, matrix } of clipAncestors) {
    if (matrix) {
      const next = clipWorldPolygonByRectTransform(poly, matrix, node.width, node.height, preserveHairline)
      if (!next) return null
      poly = next
    } else if (ancestorEntry?.bounds) {
      poly = clipPolygonToRect(poly, ancestorEntry.bounds)
      if (!poly.length) return null
      if (!preserveHairline && polygonAreaAbs(poly) <= CLIP_EPS) return null
    }
  }
  const result = bounds(poly)
  if (![result.x, result.y, result.width, result.height].every(Number.isFinite)) return null
  if (!preserveHairline && (result.width <= CLIP_EPS || result.height <= CLIP_EPS)) return null
  if (preserveHairline && result.width <= CLIP_EPS && result.height <= CLIP_EPS) return null
  return result
}

export function localMeasurementSpace(
  doc: DesignDocument,
  parents: ReadonlyMap<string, string>,
  selection: string | readonly string[],
  targetId: string,
  textMetrics?: MeasurementTextMetrics,
): LocalMeasurementSpace | null {
  const selectionIds = typeof selection === 'string' ? [selection] : selection
  const ownerId = ownerOf(doc, parents, selectionIds, targetId)
  const owner = ownerId ? doc.nodes[ownerId] : undefined
  if (!ownerId || !owner) return null
  try {
    const transform = worldMatrix(doc, ownerId, parents)
    if (!rotated(transform)) return null
    const selectionBoxes = selectionIds
      .map(id => boxInOwner(doc, parents, ownerId, id, selectionIds.length === 1 ? textMetrics : undefined))
      .filter((box): box is Bounds => box !== null)
    const target = boxInOwner(doc, parents, ownerId, targetId, textMetrics)
    if (!selectionBoxes.length || !target) return null
    const selectionBounds = unionBounds(selectionBoxes)
    return { ownerId, transform, selection: selectionBounds, target }
  } catch {
    return null
  }
}
