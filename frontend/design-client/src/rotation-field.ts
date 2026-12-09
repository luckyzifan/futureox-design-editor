import { around, inverse, multiply, rotate } from './geometry'
import type { Matrix, Point } from './model'
import { formatAngleDegrees, normalizeDegrees } from './selection-handles'

/** Mirror flags and the pure rotation of a layer matrix. A reflection turns
 * the local x axis by a half turn, so the flip axis that leaves the rotation
 * closest to zero is the one the design panel stores. */
export type ReflectionState = { rotation: number; flipH: boolean; flipV: boolean }

export function decomposeLayerMatrix(matrix: Matrix): ReflectionState {
  const xLength = Math.hypot(matrix[0], matrix[1])
  if (!(xLength > 1e-12)) return { rotation: 0, flipH: false, flipV: false }
  const angle = (Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  if (!(det < 0)) return { rotation: normalizeDegrees(angle), flipH: false, flipV: false }
  const flipHRotation = normalizeDegrees(angle + 180)
  const flipVRotation = normalizeDegrees(angle)
  const horizontal = Math.abs(flipHRotation) <= Math.abs(flipVRotation)
  return { rotation: horizontal ? flipHRotation : flipVRotation, flipH: horizontal, flipV: !horizontal }
}

/** Mac Figma Design panel angle. Positive is clockwise.
 * In this y-down canvas that is atan2 of the local x axis, in [-180, 180],
 * decoupled from the mirror state: flipping a layer keeps its angle. */
export function figmaRotationDegrees(matrix: Matrix) {
  return decomposeLayerMatrix(matrix).rotation
}

/** rotateNode stores the same clockwise-positive angle the Design panel shows. */
export function nodeDegreesForFigmaAngle(fieldDegrees: number) {
  return fieldDegrees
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
  // A positive correction is more clockwise, and rotate(+) is clockwise in y-down.
  return multiply(around(center, rotate(correction)), delta)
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
