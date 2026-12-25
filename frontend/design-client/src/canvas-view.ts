import { hasSketchSmartLayout } from './page-edit-scope'
import type { Bounds, DesignDocument, DesignNode, Matrix, Point } from './model'
import { allParents, apply, around, inverse, multiply, rotate, boxPoints, bounds, unionBounds, worldMatrix, type ParentMap } from './geometry'
import { identity } from './model'
import { kernelSnapPoint, kernelBounds, kernelTextInkBounds } from './kernel/picking'
import { pixelGridVisible } from './pixel-grid'
import { decomposeLayerMatrix, figmaRotationDegrees, preferredNodeFlipAxis, rememberNodeFlipAxis } from './rotation-field'
import { normalizeDegrees } from './selection-handles'
export { zoomAt } from './canvas-camera'

export function localBounds(n: DesignNode): Bounds {
  return ((n.network || n.vectorGeometry || n.textPath || n.pathOffset || n.dynamicStroke) ? kernelBounds(n) : null) || { x: 0, y: 0, width: n.width, height: n.height }
}
/** A group's authored width can be stale after editing its descendants. Measure
 * children in the group's own axes instead of rotating a world AABB twice.
 * Boolean groups resolve their own `vectorGeometry`, not the unclipped operand union. */
export function selectionLocalBounds(doc: DesignDocument, id: string): Bounds {
  const n = doc.nodes[id]
  if (n.kind !== 'group' || n.booleanOperation || hasSketchSmartLayout(doc, n)) return localBounds(n)
  return selectionGroupLocalBounds(doc, n)
}
/** Allocation-free scalar corner accumulation over visible descendants. Each
 * child's local box is mapped through its transform in the exact corner and
 * arithmetic order of boxPoints().map(apply) + bounds(), without allocating
 * corner points or filter/flatMap arrays. */
function selectionGroupLocalBounds(doc: DesignDocument, n: DesignNode): Bounds {
  const children = n.children
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  let hasVisibleChild = false
  for (let i = 0; i < children.length; i++) {
    const child = doc.nodes[children[i]]
    if (!child?.visible) continue
    let bx: number, by: number, bw: number, bh: number
    if (child.kind === 'group' && !child.booleanOperation && !hasSketchSmartLayout(doc, child)) {
      const b = selectionGroupLocalBounds(doc, child)
      bx = b.x; by = b.y; bw = b.width; bh = b.height
    } else {
      const kernel = (child.network || child.vectorGeometry || child.textPath || child.pathOffset || child.dynamicStroke)
        ? kernelBounds(child) : null
      if (kernel) {
        bx = kernel.x; by = kernel.y; bw = kernel.width; bh = kernel.height
      } else {
        bx = 0; by = 0; bw = child.width; bh = child.height
      }
    }
    const m = child.transform
    let px = m[0] * bx + m[2] * by + m[4], py = m[1] * bx + m[3] * by + m[5]
    x = Math.min(x, px); y = Math.min(y, py); right = Math.max(right, px); bottom = Math.max(bottom, py)
    const x1 = bx + bw, y1 = by + bh
    px = m[0] * x1 + m[2] * by + m[4]; py = m[1] * x1 + m[3] * by + m[5]
    x = Math.min(x, px); y = Math.min(y, py); right = Math.max(right, px); bottom = Math.max(bottom, py)
    px = m[0] * x1 + m[2] * y1 + m[4]; py = m[1] * x1 + m[3] * y1 + m[5]
    x = Math.min(x, px); y = Math.min(y, py); right = Math.max(right, px); bottom = Math.max(bottom, py)
    px = m[0] * bx + m[2] * y1 + m[4]; py = m[1] * bx + m[3] * y1 + m[5]
    x = Math.min(x, px); y = Math.min(y, py); right = Math.max(right, px); bottom = Math.max(bottom, py)
    hasVisibleChild = true
  }
  return hasVisibleChild ? { x, y, width: right - x, height: bottom - y } : localBounds(n)
}
/** Selection chrome box (outline, transform handles, hit targets and size-chip
 * anchor). Text can paint outside its authored box when a substituted font lays
 * out wider than the source width (or centered/end-aligned text overflows it).
 * Unioning the exact kernel ink bounds encloses every glyph and keeps GPU
 * handle vertices aligned with interactive handle hit areas, without altering
 * the authored width/height, size badge readout, inspector or export. Fails
 * closed to the authored box while the layout engine or glyph outlines are
 * unavailable. */
export function selectionChromeLocalBounds(doc: DesignDocument, id: string): Bounds {
  const local = selectionLocalBounds(doc, id), n = doc.nodes[id]
  if (!n || n.kind !== 'text' || n.textPath || !n.text) return local
  const ink = kernelTextInkBounds(n)
  if (!ink || !('bounds' in ink)) return local
  const b = ink.bounds
  if (![b.x, b.y, b.width, b.height].every(Number.isFinite)) return local
  return unionBounds([local, b])
}
/** Inspector/scale bounds only. An empty group falls back to its authored box.
 * Optional transform lets an edit use its draft transform with snapshot children. */
export function selectionParentBounds(doc: DesignDocument, id: string, transform: Matrix = doc.nodes[id].transform): Bounds {
  return bounds(boxPoints(selectionLocalBounds(doc, id)).map(point => apply(transform, point)))
}
/** Pointer-sampled drag geometry while a move/resize/scale transaction holds
 * the panel snapshot. Panels overlay these patches on the last authored tree;
 * nothing here is an edit, a commit or a history entry. */
export type LiveGeometryPatch = { transform?: Matrix; width?: number; height?: number }
export type LiveGeometry = {
  session: number
  page: string
  documentId: string
  patches: Readonly<Record<string, LiveGeometryPatch>>
  /** Live K-tool multiplier sampled from the gesture, before any baked box. */
  factor?: number
}
export function sameLiveGeometry(a: LiveGeometry | null, b: LiveGeometry | null) {
  if (a === b) return true
  if (!a || !b) return false
  if (a.session !== b.session || a.page !== b.page || a.documentId !== b.documentId || a.factor !== b.factor) return false
  const keys = Object.keys(a.patches)
  if (keys.length !== Object.keys(b.patches).length) return false
  return keys.every(id => {
    const x = a.patches[id], y = b.patches[id]
    if (!x || !y) return false
    return (x.transform === y.transform ||
        (!!x.transform && !!y.transform && x.transform.every((value, index) => value === y.transform![index]))) &&
      x.width === y.width && x.height === y.height
  })
}
export function parentBounds(n: DesignNode): Bounds {
  return bounds(boxPoints(localBounds(n)).map((p) => apply(n.transform, p)))
}
/** Clockwise degrees of an affine x-axis. This is the inspector "Rotation °" value.
 * Positive is clockwise on the y-down canvas, matching Mac Figma and
 * `figma_rotation::clockwise_degrees`. */
export function clockwiseDegrees(matrix: Matrix) {
  const degrees = (Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI
  if (!Number.isFinite(degrees) || Object.is(degrees, -0)) return 0
  return degrees
}
export function rotationDegrees(n: DesignNode) {
  // The panel angle is decoupled from the mirror state: a flipped layer keeps
  // its authored rotation instead of reading a half turn.
  return figmaRotationDegrees(n.transform, n.id)
}
/** Local clockwise angle after `delta` is applied in world space. Null when
 * the parent cannot be inverted. The canvas hint and the inspector both use it.
 * `nodeId` keeps a reflected layer on its remembered flip axis, like the inspector. */
export function localClockwiseAfter(parent: Matrix, worldStart: Matrix, delta: Matrix, nodeId?: string) {
  try { return figmaRotationDegrees(multiply(inverse(parent), multiply(delta, worldStart)), nodeId) }
  catch { return null }
}
/** Shift-snap that local angle onto 15° steps. A reflected parent conjugates
 * the correction so the number the inspector stores still lands on the step. */
export function snapLocalClockwise(parent: Matrix, worldStart: Matrix, delta: Matrix, center: Point, nodeId?: string): Matrix {
  const angle = localClockwiseAfter(parent, worldStart, delta, nodeId)
  if (angle === null) return delta
  const snapped = Math.round(angle / 15) * 15
  const correction = snapped - angle
  if (Math.abs(correction) < 1e-6) return delta
  const det = parent[0] * parent[3] - parent[1] * parent[2]
  const worldTurn = det < 0 ? -correction : correction
  return multiply(around(center, rotate(worldTurn)), delta)
}
export function rotateNode(n: DesignNode, degrees: number, b = localBounds(n)) {
  const current = decomposeLayerMatrix(n.transform, preferredNodeFlipAxis(n.id, n.transform))
  if (current.flipH || current.flipV) rememberNodeFlipAxis(n.id, current.flipH ? 'h' : 'v')
  else rememberNodeFlipAxis(n.id, null)
  const delta = normalizeDegrees(degrees - current.rotation)
  if (Math.abs(delta) < 1e-9) return
  const center = apply(n.transform, { x: b.x + b.width / 2, y: b.y + b.height / 2 })
  n.transform = multiply(around(center, rotate(delta)), n.transform)
}
/** Set the panel angle while turning around a pivot in parent coordinates. */
export function rotateNodeAround(n: DesignNode, degrees: number, pivot: Point) {
  const current = decomposeLayerMatrix(n.transform, preferredNodeFlipAxis(n.id, n.transform))
  if (current.flipH || current.flipV) rememberNodeFlipAxis(n.id, current.flipH ? 'h' : 'v')
  else rememberNodeFlipAxis(n.id, null)
  const delta = normalizeDegrees(degrees - current.rotation)
  if (Math.abs(delta) < 1e-9) return
  n.transform = multiply(around(pivot, rotate(delta)), n.transform)
}

/** The inspector pivot is a world point; node transforms live in parent space. */
export function rotateNodeAroundWorld(doc: DesignDocument, n: DesignNode, degrees: number, worldPivot: Point, parents: ParentMap = allParents(doc)) {
  const parent = parents.get(n.id)
  const parentWorld = parent && doc.nodes[parent] ? worldMatrix(doc, parent, parents) : identity()
  rotateNodeAround(n, degrees, apply(inverse(parentWorld), worldPivot))
}

/** Ordered as the Sketch inspector buttons and Option+1 through Option+4. */
export const SKETCH_POINT_SNAP_STEPS = [0, 1, 0.5, 0.25] as const
/** Pixel-grid snap for a vector point. Control suspends it only once the
 * pixel grid is drawn at this zoom. Layer move and resize keep their own rule
 * and do not use this vector exception. */
export const vectorPointSnaps = (snapPixels: boolean, ctrlKey: boolean, zoom: number) =>
  snapPixels && !(ctrlKey && pixelGridVisible(zoom))
/** Use a power-of-two subdivision at high magnification so the grid step is
 * at most one CSS pixel. At 25600%, integer snapping has a 128px dead zone. */
const EXTREME_ZOOM_PIXEL_SNAP_THRESHOLD = 16
export function pixelSnapStep(zoom?: number): number {
  if (zoom === undefined || !Number.isFinite(zoom) || zoom < EXTREME_ZOOM_PIXEL_SNAP_THRESHOLD) return 1
  return 1 / 2 ** Math.min(20, Math.ceil(Math.log2(zoom)))
}
function snapPointToStep(p: Point, step: number): Point {
  if (step === 1) return kernelSnapPoint(p)
  const inv = 1 / step
  return { x: Math.floor(p.x * inv + 0.5) * step, y: Math.floor(p.y * inv + 0.5) * step }
}
export function snapMove(
  box: Bounds,
  delta: Point,
  enabled: boolean,
  axes = { x: true, y: true },
  zoom?: number,
): Point {
  if (!enabled) return delta
  const p = snapPointToStep({ x: box.x + delta.x, y: box.y + delta.y }, pixelSnapStep(zoom))
  return { x: axes.x ? p.x - box.x : delta.x, y: axes.y ? p.y - box.y : delta.y }
}
export function createBox(a: Point, b: Point, snap: boolean): Bounds {
  if (snap) {
    a = kernelSnapPoint(a)
    b = kernelSnapPoint(b)
  }
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  }
}
export function resizeAnchorPoint(box: Bounds, corner: number, center: boolean): Point {
  const corners = [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height },
    { x: box.x, y: box.y + box.height },
  ]
  const edge = corner >= 4 ? corner - 4 : -1
  if (center) return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  if (edge >= 0) {
    const opposite = (edge + 2) % 4
    return { x: (corners[opposite].x + corners[(opposite + 1) % 4].x) / 2, y: (corners[opposite].y + corners[(opposite + 1) % 4].y) / 2 }
  }
  return corners[(corner + 2) % 4]
}
export function resizeInBasis(
  basis: Matrix,
  box: Bounds,
  start: Point,
  end: Point,
  corner: number,
  aspect: boolean,
  center: boolean,
  snap: boolean,
  pixelAxes?: { x: boolean; y: boolean },
  zoom?: number,
  allowFlip = true,
): Matrix {
  const inv = inverse(basis),
    a = apply(inv, start),
    b = apply(inv, end)
  const edge = corner >= 4 ? corner - 4 : -1
  const anchor = resizeAnchorPoint(box, corner, center)
  const horizontal = edge < 0 || edge % 2 === 1, vertical = edge < 0 || edge % 2 === 0
  let sx = horizontal && box.width > 1e-10 ? (b.x - anchor.x) / (a.x - anchor.x || 1) : 1,
    sy = vertical && box.height > 1e-10 ? (b.y - anchor.y) / (a.y - anchor.y || 1) : 1
  // A 1% magnitude floor keeps the matrix invertible. When flipping is
  // allowed, the sign stays so dragging across the opposite edge mirrors.
  sx = allowFlip && sx < 0 ? Math.min(-0.01, sx) : Math.max(0.01, sx)
  sy = allowFlip && sy < 0 ? Math.min(-0.01, sy) : Math.max(0.01, sy)
  if (aspect) {
    const hasW = box.width > 1e-10, hasH = box.height > 1e-10
    if (edge >= 0) {
      const primary = horizontal ? sx : sy
      if (primary >= 0) sx = sy = primary
      else {
        const magnitude = Math.abs(primary)
        sx = horizontal ? primary : magnitude
        sy = vertical ? primary : magnitude
      }
    } else if (hasW !== hasH) {
      // Degenerate zero-height or zero-width line: derive uniform scale from
      // the non-zero axis so aspect lock never pins scale >= 1 (#4949).
      const primary = hasW ? sx : sy
      const magnitude = Math.abs(primary)
      sx = hasW ? primary : magnitude
      sy = hasH ? primary : magnitude
    } else if (sx < 0 || sy < 0) {
      const magnitude = Math.max(Math.abs(sx), Math.abs(sy))
      sx = (sx < 0 ? -1 : 1) * magnitude
      sy = (sy < 0 ? -1 : 1) * magnitude
    } else sx = sy = Math.max(sx, sy)
  }
  if (snap) {
    const allowX = pixelAxes?.x !== false
    const allowY = pixelAxes?.y !== false
    const signOf = (scale: number) => scale < 0 ? -1 : 1
    const step = pixelSnapStep(zoom)
    const size = snapPointToStep({ x: Math.abs(box.width * sx), y: Math.abs(box.height * sy) }, step)
    if (aspect) {
      if (allowX && allowY && Math.max(box.width, box.height) > 1e-10) {
        const factor =
          box.width >= box.height
            ? Math.max(step, size.x) / Math.max(box.width, 1e-10)
            : Math.max(step, size.y) / Math.max(box.height, 1e-10)
        sx = signOf(sx) * factor
        sy = signOf(sy) * factor
      }
    } else {
      if (allowX && horizontal && box.width > 1e-10) sx = signOf(sx) * Math.max(step, size.x) / box.width
      if (allowY && vertical && box.height > 1e-10) sy = signOf(sy) * Math.max(step, size.y) / box.height
    }
  }
  return multiply(basis, multiply(around(anchor, [sx, 0, 0, sy, 0, 0]), inv))
}

export type ResizeSnapGuide = { axis: 'x' | 'y'; position: number; start: number; end: number }
export type ResizeDimensionMatch = { axis: 'width' | 'height'; value: number; target: Bounds }
export type ResizeSnapQuery = (moving: Bounds, threshold: number) => {
  dx: number
  dy: number
  guides: [ResizeSnapGuide | null, ResizeSnapGuide | null]
  targetSpans?: [readonly [number, number] | null, readonly [number, number] | null]
}
export type ResizeSnapEnd = {
  end: Point
  guides: [ResizeSnapGuide | null, ResizeSnapGuide | null]
  targetSpans: [readonly [number, number] | null, readonly [number, number] | null]
  snapped: { x: boolean; y: boolean }
  dimensions?: readonly ResizeDimensionMatch[]
}

export function resizeBasisIsAxisAligned(basis: Matrix): boolean {
  return Math.abs(basis[1]) <= 1e-8 && Math.abs(basis[2]) <= 1e-8
}

function resizeHandlePoint(box: Bounds, corner: number): Point {
  const right = box.x + box.width, bottom = box.y + box.height
  const corners = [
    { x: box.x, y: box.y },
    { x: right, y: box.y },
    { x: right, y: bottom },
    { x: box.x, y: bottom },
  ]
  if (corner < 4) return corners[corner] ?? corners[2]
  const edge = corner - 4
  const a = corners[edge] ?? corners[0], b = corners[(edge + 1) % 4]
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

function queryResizeLine(query: ResizeSnapQuery, axis: 'x' | 'y', position: number, proposed: Bounds, threshold: number) {
  const moving = axis === 'x'
    ? { x: position, y: proposed.y, width: 0, height: proposed.height }
    : { x: proposed.x, y: position, width: proposed.width, height: 0 }
  const hit = query(moving, threshold)
  const slot = axis === 'x' ? 0 : 1
  const guide = hit.guides[slot]
  const delta = axis === 'x' ? hit.dx : hit.dy
  if (!guide || guide.axis !== axis || !Number.isFinite(delta)) return null
  return { delta, guide, span: hit.targetSpans?.[slot] ?? null }
}

/** Find a world guide by correcting the pointer within the existing resize
 * transform. This leaves the opposite edge or the center at its anchor. */
function rotatedResizeSnapEnd(
  proposed: Bounds, end: Point, threshold: number, query: ResizeSnapQuery,
  measure: (at: Point) => Bounds, proportionalDirection?: Point,
): ResizeSnapEnd | undefined {
  type Axis = 'x' | 'y'
  const coordinate = (rect: Bounds, axis: Axis, fraction: number) =>
    axis === 'x' ? rect.x + rect.width * fraction : rect.y + rect.height * fraction
  const move = (dx: number, dy: number) => ({ x: end.x + dx, y: end.y + dy })
  const step = Math.min(0.25, threshold / 8)
  const magnitude = proportionalDirection ? Math.hypot(proportionalDirection.x, proportionalDirection.y) : 1
  if (magnitude < 1e-8) return
  const directions = proportionalDirection
    ? [{ x: proportionalDirection.x / magnitude, y: proportionalDirection.y / magnitude }]
    : [{ x: 1, y: 0 }, { x: 0, y: 1 }]
  const probes = directions.map(({ x, y }) => ({
    x, y,
    before: measure(move(-step * x, -step * y)),
    after: measure(move(step * x, step * y)),
  }))
  const landed = (pose: Bounds, axis: Axis, fraction: number, guide: ResizeSnapGuide) =>
    Math.abs(coordinate(pose, axis, fraction) - guide.position) <= 1e-4
  const pick = (axis: Axis) => {
    type Hit = NonNullable<ReturnType<typeof queryResizeLine>> & {
      gradient: Point; fraction: number; pointer: Point; pose: Bounds; distance: number; limit: number
    }
    let best: Hit | undefined
    for (const fraction of [0, 1]) {
      const gradient = { x: 0, y: 0 }
      for (const { x, y, before, after } of probes) {
        const slope = (coordinate(after, axis, fraction) - coordinate(before, axis, fraction)) / (2 * step)
        gradient.x += x * slope
        gradient.y += y * slope
      }
      const scale = gradient.x ** 2 + gradient.y ** 2
      if (!(scale > 1e-12)) continue
      const hit = queryResizeLine(query, axis, coordinate(proposed, axis, fraction), proposed, threshold)
      if (!hit) continue
      const dx = hit.delta * gradient.x / scale, dy = hit.delta * gradient.y / scale
      const distance = Math.hypot(dx, dy)
      // A nearly perpendicular target must not pull the handle a long way.
      // A center moves half as far as a resize edge.
      const limit = threshold * (fraction === 0.5 ? 2 : 1)
      if (!(distance <= limit) || (best && best.distance <= distance)) continue
      const pointer = move(dx, dy), pose = measure(pointer)
      if (landed(pose, axis, fraction, hit.guide)) best = { ...hit, gradient, fraction, pointer, pose, distance, limit }
    }
    return best
  }
  const x = pick('x'), y = pick('y')
  if (!x && !y) return
  const pack = (pointer: Point, pose: Bounds): ResizeSnapEnd => {
    const gx = x && landed(pose, 'x', x.fraction, x.guide) ? x : undefined
    const gy = y && landed(pose, 'y', y.fraction, y.guide) ? y : undefined
    return {
      end: pointer, guides: [gx?.guide ?? null, gy?.guide ?? null],
      targetSpans: [gx?.span ?? null, gy?.span ?? null], snapped: { x: !!gx, y: !!gy },
    }
  }
  if (x && y) {
    // A free corner can satisfy two independent guides. An edge or a
    // proportional resize has only one usable direction.
    const a = x.gradient, b = y.gradient
    const determinant = a.x * b.y - a.y * b.x
    if (Math.abs(determinant) > 1e-8) {
      const dx = (x.delta * b.y - a.y * y.delta) / determinant
      const dy = (a.x * y.delta - x.delta * b.x) / determinant
      if (Math.hypot(dx, dy) <= Math.hypot(x.limit, y.limit)) {
        const pointer = move(dx, dy)
        const combined = pack(pointer, measure(pointer))
        if (combined.snapped.x && combined.snapped.y) return combined
      }
    }
  }
  const nearest = x && (!y || x.distance <= y.distance) ? x : y!
  return pack(nearest.pointer, nearest.pose)
}

/** Aspect lock on an edge also moves the other axis. The dragged handle does
 * not lie on those edges, so handle snapping never sees them. */
function aspectEdgePassiveSnap(
  basis: Matrix,
  box: Bounds,
  start: Point,
  end: Point,
  corner: number,
  center: boolean,
  threshold: number,
  query: ResizeSnapQuery,
  proposed: Bounds,
  preliminary: Matrix,
): { pointerDelta: number; axis: 'x' | 'y'; guide: ResizeSnapGuide; span: readonly [number, number] | null } | null {
  const edge = corner - 4
  if (edge < 0 || edge > 3) return null
  const primary: 'x' | 'y' = edge % 2 === 1 ? 'x' : 'y'
  const passive: 'x' | 'y' = primary === 'x' ? 'y' : 'x'
  const anchorLocal = center
    ? { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    : resizeHandlePoint(box, ((edge + 2) % 4) + 4)
  const anchorOf = (matrix: Matrix) => apply(matrix, apply(basis, anchorLocal))
  let anchorBefore: Point
  try { anchorBefore = anchorOf(preliminary) }
  catch { return null }
  const poseOf = (matrix: Matrix) => bounds(boxPoints(box).map(point => apply(matrix, apply(basis, point))))
  const edgeValue = (rect: Bounds, side: 'low' | 'high') => passive === 'x'
    ? side === 'low' ? rect.x : rect.x + rect.width
    : side === 'low' ? rect.y : rect.y + rect.height
  type Candidate = {
    pointerDelta: number
    guide: ResizeSnapGuide
    span: readonly [number, number] | null
    feature: number
    rank: number
  }
  const candidates: Candidate[] = []
  const consider = (side: 'low' | 'high', rank: number) => {
    const before = edgeValue(proposed, side)
    const hit = queryResizeLine(query, passive, before, proposed, threshold)
    if (!hit) return
    const step = Math.min(1, Math.max(1e-4, threshold * 0.25))
    const nudged = primary === 'x' ? { x: end.x + step, y: end.y } : { x: end.x, y: end.y + step }
    let slope = 0
    try {
      slope = (edgeValue(poseOf(resizeInBasis(basis, box, start, nudged, corner, true, center, false)), side) - before) / step
    } catch { return }
    if (!Number.isFinite(slope) || Math.abs(slope) < 1e-6) return
    const pointerDelta = hit.delta / slope
    if (!Number.isFinite(pointerDelta) || Math.abs(pointerDelta) > 1e4) return
    const next = primary === 'x' ? { x: end.x + pointerDelta, y: end.y } : { x: end.x, y: end.y + pointerDelta }
    try {
      const matrix = resizeInBasis(basis, box, start, next, corner, true, center, false)
      if (Math.abs(edgeValue(poseOf(matrix), side) - hit.guide.position) > 1e-4) return
      const anchor = anchorOf(matrix)
      if (Math.hypot(anchor.x - anchorBefore.x, anchor.y - anchorBefore.y) > 1e-4) return
      candidates.push({ pointerDelta, guide: hit.guide, span: hit.span, feature: Math.abs(hit.delta), rank })
    } catch { return }
  }
  consider('low', 0)
  consider('high', 1)
  candidates.sort((a, b) => Math.abs(a.pointerDelta) - Math.abs(b.pointerDelta) || a.feature - b.feature || a.rank - b.rank)
  const best = candidates[0]
  return best ? { pointerDelta: best.pointerDelta, axis: passive, guide: best.guide, span: best.span } : null
}

export function resizeSnapEnd(
  basis: Matrix,
  box: Bounds,
  start: Point,
  end: Point,
  corner: number,
  aspect: boolean,
  center: boolean,
  threshold: number,
  query: ResizeSnapQuery,
  dimensionTargets?: readonly Bounds[],
): ResizeSnapEnd {
  const none = (): ResizeSnapEnd => ({
    end, guides: [null, null], targetSpans: [null, null], snapped: { x: false, y: false },
  })
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1e4) return none()
  let preliminary: Matrix
  try { preliminary = resizeInBasis(basis, box, start, end, corner, aspect, center, false) }
  catch { return none() }
  const worldCorners = boxPoints(box).map(point => apply(basis, point))
  const outerBounds = (matrix: Matrix) => bounds(worldCorners.map(point => apply(matrix, point)))
  const proposed = outerBounds(preliminary)
  if (!resizeBasisIsAxisAligned(basis)) {
    const measure = (at: Point) => outerBounds(resizeInBasis(basis, box, start, at, corner, aspect, center, false))
    let proportionalDirection: Point | undefined
    if (aspect && corner < 4) {
      const anchor = apply(basis, center
        ? { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        : resizeHandlePoint(box, (corner + 2) % 4))
      proportionalDirection = { x: end.x - anchor.x, y: end.y - anchor.y }
    }
    return rotatedResizeSnapEnd(proposed, end, threshold, query, measure, proportionalDirection) ?? none()
  }
  const local = resizeHandlePoint(box, corner)
  const at = (matrix: Matrix) => apply(matrix, apply(basis, local))
  const worldHandle = at(preliminary)
  const edge = corner >= 4 ? corner - 4 : -1
  const horizontal = edge < 0 || edge % 2 === 1
  const vertical = edge < 0 || edge % 2 === 0
  const mode = (active: boolean): 'move' | 'both' | 'none' => !active ? 'none' : center ? 'both' : 'move'
  type Pick = {
    pointerDelta: number
    guide: ResizeSnapGuide | null
    span: readonly [number, number] | null
    align: 'handle' | 'opposite' | 'dimension'
    dimension?: ResizeDimensionMatch
  }
  const choose = (axis: 'x' | 'y', kind: 'move' | 'both' | 'none'): Pick | null => {
    if (kind === 'none') return null
    const low = axis === 'x' ? proposed.x : proposed.y
    const size = axis === 'x' ? proposed.width : proposed.height
    const high = low + size
    const handle = axis === 'x' ? worldHandle.x : worldHandle.y
    const picks: (Pick & { feature: number; rank: number })[] = []
    const push = (position: number, scale: number, rank: number, align: 'handle' | 'opposite') => {
      const hit = queryResizeLine(query, axis, position, proposed, threshold)
      if (!hit || !Number.isFinite(hit.delta * scale)) return
      picks.push({
        pointerDelta: hit.delta * scale, guide: hit.guide, span: hit.span, align,
        feature: Math.abs(hit.delta), rank,
      })
    }
    if (kind === 'both') {
      const pointerLow = Math.abs(handle - low) <= Math.abs(handle - high)
      push(pointerLow ? low : high, 1, 0, 'handle')
      push(pointerLow ? high : low, -1, 1, 'opposite')
    } else {
      push(handle, 1, 0, 'handle')
    }
    if (dimensionTargets?.length) {
      const dimAxis = axis === 'x' ? 'width' : 'height'
      const outward = handle >= low + size / 2 ? 1 : -1
      const scale = kind === 'both' ? 0.5 : 1
      const proposedCx = proposed.x + proposed.width / 2, proposedCy = proposed.y + proposed.height / 2
      let best: { diff: number; absDiff: number; distance: number; target: Bounds; value: number } | undefined
      for (const target of dimensionTargets) {
        const value = dimAxis === 'width' ? target.width : target.height
        if (!Number.isFinite(value) || value <= 0) continue
        const diff = value - size
        const absDiff = Math.abs(diff)
        if (!(absDiff < threshold)) continue
        const distance = Math.hypot(target.x + target.width / 2 - proposedCx, target.y + target.height / 2 - proposedCy)
        if (!best || absDiff < best.absDiff - 1e-9 || (Math.abs(absDiff - best.absDiff) <= 1e-9 && distance < best.distance)) {
          best = { diff, absDiff, distance, target, value }
        }
      }
      if (best) {
        const pointerDelta = outward * best.diff * scale
        if (Number.isFinite(pointerDelta)) {
          picks.push({
            pointerDelta, guide: null, span: null, align: 'dimension',
            dimension: { axis: dimAxis, value: best.value, target: best.target },
            feature: best.absDiff, rank: 2,
          })
        }
      }
    }
    picks.sort((a, b) => Math.abs(a.pointerDelta) - Math.abs(b.pointerDelta) || a.feature - b.feature || a.rank - b.rank)
    return picks[0] ?? null
  }
  const picked = { x: choose('x', mode(horizontal)), y: choose('y', mode(vertical)) }
  const passive = aspect && edge >= 0
    ? aspectEdgePassiveSnap(basis, box, start, end, corner, center, threshold, query, proposed, preliminary)
    : null
  if (!picked.x && !picked.y && !passive) return none()
  const slope = (axis: 'x' | 'y') => {
    const step = Math.min(1, Math.max(1e-4, threshold * 0.25))
    const nudged = axis === 'x' ? { x: end.x + step, y: end.y } : { x: end.x, y: end.y + step }
    try {
      const moved = at(resizeInBasis(basis, box, start, nudged, corner, aspect, center, false))
      return (axis === 'x' ? moved.x - worldHandle.x : moved.y - worldHandle.y) / step
    } catch { return 0 }
  }
  const shift = (axis: 'x' | 'y', pick: Pick) => {
    const scale = slope(axis)
    if (!Number.isFinite(scale) || Math.abs(scale) < 1e-6) return null
    const delta = pick.pointerDelta / scale
    return Number.isFinite(delta) ? delta : null
  }
  const placed = (next: Point, axis: 'x' | 'y', pick: Pick) => {
    try {
      const matrix = resizeInBasis(basis, box, start, next, corner, aspect, center, false)
      const handle = at(matrix)
      const rect = outerBounds(matrix)
      const low = axis === 'x' ? rect.x : rect.y
      const size = axis === 'x' ? rect.width : rect.height
      if (pick.align === 'dimension') return !!pick.dimension && Math.abs(size - pick.dimension.value) <= 1e-4
      if (!pick.guide) return false
      const high = low + size
      const handleCoord = axis === 'x' ? handle.x : handle.y
      const value = pick.align === 'handle' ? handleCoord
        : Math.abs(handleCoord - low) <= Math.abs(handleCoord - high) ? high : low
      return Math.abs(value - pick.guide.position) <= 1e-4
    } catch { return false }
  }
  const from = (dx: number, dy: number): Point => ({ x: end.x + dx, y: end.y + dy })
  const pack = (next: Point, x: Pick | null, y: Pick | null): ResizeSnapEnd => {
    const dimensions = [x?.dimension, y?.dimension].filter((item): item is ResizeDimensionMatch => !!item)
    return {
      end: next,
      guides: [x?.guide ?? null, y?.guide ?? null],
      targetSpans: [x?.span ?? null, y?.span ?? null],
      snapped: { x: !!x, y: !!y },
      ...(dimensions.length ? { dimensions } : {}),
    }
  }
  const passiveSnap = (): ResizeSnapEnd | null => {
    if (!passive) return null
    const next = from(horizontal ? passive.pointerDelta : 0, horizontal ? 0 : passive.pointerDelta)
    const pick: Pick = { pointerDelta: passive.pointerDelta, guide: passive.guide, span: passive.span, align: 'handle' }
    return pack(next, passive.axis === 'x' ? pick : null, passive.axis === 'y' ? pick : null)
  }
  if (passive) {
    const primaryPick = horizontal ? picked.x : picked.y
    const primaryPointer = primaryPick ? shift(horizontal ? 'x' : 'y', primaryPick) : null
    // The dragged edge wins a tie. The coupled axis is used only when it
    // moves the pointer less, or the dragged edge has no snap.
    if (primaryPointer === null || Math.abs(passive.pointerDelta) + 1e-6 < Math.abs(primaryPointer)) {
      const snapped = passiveSnap()
      if (snapped) return snapped
    }
  }
  if (!picked.x && !picked.y) return none()
  let useX = picked.x, useY = picked.y
  if (aspect && useX && useY) {
    const options = (['x', 'y'] as const).flatMap(axis => {
      const pick = axis === 'x' ? useX : useY
      if (!pick) return []
      const delta = shift(axis, pick)
      if (delta === null) return []
      const next = from(axis === 'x' ? delta : 0, axis === 'y' ? delta : 0)
      return placed(next, axis, pick) ? [{ axis, delta, next }] : []
    }).sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta))
    const best = options[0]
    if (!best) return none()
    return pack(best.next, best.axis === 'x' ? useX : null, best.axis === 'y' ? useY : null)
  }
  const dx = useX ? shift('x', useX) : 0
  const dy = useY ? shift('y', useY) : 0
  if (dx === null) useX = null
  if (dy === null) useY = null
  const accept = (x: Pick | null, y: Pick | null) => {
    if (!x && !y) return null
    const next = from(x ? dx ?? 0 : 0, y ? dy ?? 0 : 0)
    if (x && !placed(next, 'x', x)) return null
    if (y && !placed(next, 'y', y)) return null
    return pack(next, x, y)
  }
  return accept(useX, useY) ?? accept(useX, null) ?? accept(null, useY) ?? passiveSnap() ?? none()
}
