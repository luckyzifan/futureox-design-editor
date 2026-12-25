import { around, inverse, multiply, rotate } from './geometry'
import { projectedIds, projectedNode } from './immutable-document'
import type { UiMode } from './interface-preference'
import type { DesignDocument, Matrix, Point } from './model'
import { formatAngleDegrees, normalizeDegrees } from './selection-handles'
import { projectedIds, projectedNode } from './immutable-document'

/** Mirror flags and the pure rotation of a layer matrix. A reflection turns
 * the local x axis by a half turn, so the flip axis that leaves the rotation
 * closest to zero is the one the design panel stores. */
export type ReflectionState = { rotation: number; flipH: boolean; flipV: boolean }

// Bounded UI preference cache remembering which flip axis a reflected node
// owns across rotations past ±90°, preventing repeated commits from folding
// flipH into flipV and flipping the layer 180° (#4943, #4949).
const MAX_FLIP_AXIS_CACHE = 1024
const rememberedFlipAxis = new Map<string, 'h' | 'v'>()

export function rememberNodeFlipAxis(nodeId: string, axis: 'h' | 'v' | null): void {
  if (!axis) {
    rememberedFlipAxis.delete(nodeId)
    return
  }
  rememberedFlipAxis.delete(nodeId)
  rememberedFlipAxis.set(nodeId, axis)
  if (rememberedFlipAxis.size > MAX_FLIP_AXIS_CACHE) {
    const oldest = rememberedFlipAxis.keys().next().value
    if (oldest !== undefined) rememberedFlipAxis.delete(oldest)
  }
}

function matrixDeterminant(matrix: Matrix): number {
  return matrix[0] * matrix[3] - matrix[1] * matrix[2]
}

function defaultFlipAxis(matrix: Matrix): 'h' | 'v' | undefined {
  if (!(matrixDeterminant(matrix) < 0)) return undefined
  const state = decomposeLayerMatrix(matrix)
  return state.flipH ? 'h' : state.flipV ? 'v' : undefined
}

/** Keep the remembered flip axis continuous across rotation and clear it once
 * a node stops being reflected, or replace it when a new reflection lands. */
export function syncRememberedFlipAxis(nodeId: string, before: Matrix | undefined, after: Matrix | undefined): void {
  if (!after) {
    rememberNodeFlipAxis(nodeId, null)
    return
  }
  if (!(matrixDeterminant(after) < 0)) {
    rememberNodeFlipAxis(nodeId, null)
    return
  }
  if (!before) {
    rememberNodeFlipAxis(nodeId, defaultFlipAxis(after) ?? null)
    return
  }
  if (!(matrixDeterminant(before) < 0)) {
    rememberNodeFlipAxis(nodeId, defaultFlipAxis(after) ?? null)
    return
  }
  if (!rememberedFlipAxis.has(nodeId)) {
    rememberNodeFlipAxis(nodeId, defaultFlipAxis(before) ?? defaultFlipAxis(after) ?? null)
  }
}

/** Synchronize the flip-axis cache for every document snapshot transition
 * (commands, canvas rotations, previews, undo/redo, load). `ids` may be the
 * witnessed changed-node set; otherwise both node tables are compared. */
export function syncRememberedFlipAxes(
  before: DesignDocument,
  after: DesignDocument,
  ids?: Iterable<string>,
): void {
  if (before === after) return
  if (before.id !== after.id) {
    rememberedFlipAxis.clear()
    return
  }
  if (ids) {
    for (const id of ids) syncRememberedFlipAxis(id, projectedNode(before, id)?.transform, projectedNode(after, id)?.transform)
    return
  }
  // A complete table scan is still required without a transition witness,
  // but neither enumeration nor keyed reads should materialize a paged table.
  const seen = new Set<string>(projectedIds(before))
  for (const id of projectedIds(after)) seen.add(id)
  for (const id of seen) syncRememberedFlipAxis(id, projectedNode(before, id)?.transform, projectedNode(after, id)?.transform)
}

export function preferredNodeFlipAxis(nodeId: string | undefined, matrix: Matrix): 'h' | 'v' | undefined {
  if (!nodeId) return undefined
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  if (!(det < 0)) {
    rememberedFlipAxis.delete(nodeId)
    return undefined
  }
  return rememberedFlipAxis.get(nodeId)
}

export function decomposeLayerMatrix(matrix: Matrix, preferredFlip?: 'h' | 'v'): ReflectionState {
  const xLength = Math.hypot(matrix[0], matrix[1])
  if (!(xLength > 1e-12)) return { rotation: 0, flipH: false, flipV: false }
  const angle = (Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  if (!(det < 0)) return { rotation: normalizeDegrees(angle), flipH: false, flipV: false }
  const flipHRotation = normalizeDegrees(angle + 180)
  const flipVRotation = normalizeDegrees(angle)
  const horizontal = preferredFlip ? preferredFlip === 'h' : Math.abs(flipHRotation) <= Math.abs(flipVRotation)
  return { rotation: horizontal ? flipHRotation : flipVRotation, flipH: horizontal, flipV: !horizontal }
}

/** Clockwise-positive pure layer rotation in [-180, 180], decoupled from mirror
 * state: flipping a layer keeps its authored angle. Internal geometry helpers
 * (`rotateNode`, `selectionMetric`, `snapLocalClockwise`) use this convention. */
export function figmaRotationDegrees(matrix: Matrix, nodeId?: string) {
  return decomposeLayerMatrix(matrix, preferredNodeFlipAxis(nodeId, matrix)).rotation
}

/** Convert an internal clockwise-positive angle into the active layout's panel
 * display sign. Figma Desktop 126.13.5 uses clockwise-negative / CCW-positive;
 * Sketch 2026.4.2 uses clockwise-positive. A vertically mirrored layer keeps
 * its clockwise-signed angle in Figma too, matching Sketch for the same
 * authored matrix (#6054). */
export function panelRotationFromClockwise(
  clockwiseDegrees: number,
  uiMode: UiMode,
  reflection?: 'h' | 'v',
): number {
  if (!Number.isFinite(clockwiseDegrees)) return 0
  if (uiMode !== 'figma' || reflection === 'v') return normalizeDegrees(clockwiseDegrees)
  return normalizeDegrees(-clockwiseDegrees)
}

/** Clockwise and panel readouts for one rotated layer in a live drag. The
 * remembered flip axis is synchronized from the drag's start matrix first,
 * matching the inspector and live preview. A singular parent returns null. */
export function panelRotationDragSample(
  nodeId: string,
  owner: Matrix,
  worldStart: Matrix,
  delta: Matrix,
  uiMode: UiMode,
): { clockwise: number; panel: number } | null {
  try {
    const inverseOwner = inverse(owner)
    const startLocal = multiply(inverseOwner, worldStart)
    const local = multiply(inverseOwner, multiply(delta, worldStart))
    syncRememberedFlipAxis(nodeId, startLocal, startLocal)
    syncRememberedFlipAxis(nodeId, startLocal, local)
    return { clockwise: figmaRotationDegrees(local, nodeId), panel: panelRotationDegrees(local, uiMode, nodeId) }
  } catch {
    return null
  }
}

/** Panel angle for a live rotation drag, accounting for a vertical mirror in
 * the layer's parent-local start matrix while ignoring a singular parent. */
export function panelRotationAfterDrag(
  clockwiseDegrees: number,
  uiMode: UiMode,
  worldMatrix: Matrix,
  parentMatrix?: Matrix,
  worldStart?: Matrix,
  nodeId?: string,
): number {
  let reflection: 'h' | 'v' | undefined
  if (parentMatrix && worldStart) {
    try {
      const local = multiply(inverse(parentMatrix), multiply(worldMatrix, worldStart))
      if (nodeFlipVertical(local, nodeId)) reflection = 'v'
    } catch (error) {
      if (!(error instanceof Error)) throw error
    }
  }
  return panelRotationFromClockwise(clockwiseDegrees, uiMode, reflection)
}

/** Layer angle in the active layout's panel sign convention. */
export function panelRotationDegrees(matrix: Matrix, uiMode: UiMode, nodeId?: string): number {
  const state = decomposeLayerMatrix(matrix, preferredNodeFlipAxis(nodeId, matrix))
  return panelRotationFromClockwise(state.rotation, uiMode, state.flipV ? 'v' : state.flipH ? 'h' : undefined)
}

/** Whether a layer's local matrix is vertically mirrored, for panel sign IO. */
export function nodeFlipVertical(matrix: Matrix, nodeId?: string): boolean {
  return decomposeLayerMatrix(matrix, preferredNodeFlipAxis(nodeId, matrix)).flipV
}

/** Convert a panel-entered angle back into the clockwise-positive degrees
 * expected by `rotateNode` / `rotateNodeAroundWorld`. */
export function nodeDegreesForPanelAngle(fieldDegrees: number, uiMode: UiMode, flipV = false): number {
  if (!Number.isFinite(fieldDegrees)) return 0
  const degrees = uiMode === 'figma' && !flipV ? -fieldDegrees : fieldDegrees
  return Object.is(degrees, -0) ? 0 : degrees
}

/** At most two decimal places with trailing zeros omitted. The static field
 * and the live drag readout share this text. */
export function formatFigmaAngle(degrees: number): string {
  return formatAngleDegrees(degrees)
}

/** Shift-snap the layer's own Figma angle to 15°. `delta` is the unsnapped
 * world rotation already applied around `center`. */
export function snapRotationDelta(parent: Matrix, worldStart: Matrix, delta: Matrix, center: Point): Matrix {
  let local: Matrix
  try { local = multiply(inverse(parent), multiply(delta, worldStart)) }
  catch { return delta }
  const angle = figmaRotationDegrees(local)
  const snapped = Math.round(angle / 15) * 15
  const correction = snapped - angle
  if (Math.abs(correction) < 1e-6) return delta
  // A positive correction is more clockwise in parent space. A reflected
  // parent reverses the sense of world rotation, so conjugate the correction
  // to make the stored local angle land on the snapped step.
  const det = parent[0] * parent[3] - parent[1] * parent[2]
  const worldTurn = det < 0 ? -correction : correction
  return multiply(around(center, rotate(worldTurn)), delta)
}

export type LiveRotation = {
  session: number
  page: string
  documentId: string
  textById: Readonly<Record<string, string>>
}

export function sameLiveRotation(a: LiveRotation | null, b: LiveRotation | null) {
  if (a === b) return true
  if (!a || !b) return false
  if (a.session !== b.session || a.page !== b.page || a.documentId !== b.documentId) return false
  const keys = Object.keys(a.textById)
  return keys.length === Object.keys(b.textById).length && keys.every(id => a.textById[id] === b.textById[id])
}
