import { allParents, inverse, multiply, worldMatrix, type ParentMap } from './geometry'
import { identity, type DesignDocument, type DesignNode, type Matrix } from './model'
import { flipAxisFromLocalDelta, type FlipAxis } from './figma-flip'

export type WorldTransformTarget = { id: string; world: Matrix }
export type UprightTransformOptions = { keepFramesUpright?: boolean; layoutFlips?: Map<string, FlipAxis> }

function shouldKeepUpright(node: DesignNode, keepFramesUpright: boolean): boolean {
  if (node.kind === 'text') return true
  return keepFramesUpright && node.kind === 'frame' && !node.instance && !node.instanceOrigin
}

/** Rotation magnitude in degrees, used to choose the upright equivalent of a
 * reflected text box. The two candidates differ by a half turn. */
function rotationMagnitude(matrix: Matrix): number {
  const raw = Math.atan2(matrix[1], matrix[0]) * 180 / Math.PI
  const normalized = ((raw + 180) % 360 + 360) % 360 - 180
  return Math.abs(normalized)
}

function sameMatrix(a: Matrix, b: Matrix): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] &&
    a[3] === b[3] && a[4] === b[4] && a[5] === b[5]
}

/** Remove a negative determinant from a text box transform while keeping the
 * exact same world quadrilateral: reverse one local axis and shift the origin
 * to the matching box edge. Text glyphs stay upright instead of mirrored. */
export function uprightTextMatrix(matrix: Matrix, width: number, height: number): Matrix {
  const determinant = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  if (!(determinant < 0)) return matrix
  const flipX: Matrix = [
    -matrix[0], -matrix[1], matrix[2], matrix[3],
    matrix[4] + matrix[0] * width, matrix[5] + matrix[1] * width,
  ]
  const flipY: Matrix = [
    matrix[0], matrix[1], -matrix[2], -matrix[3],
    matrix[4] + matrix[2] * height, matrix[5] + matrix[3] * height,
  ]
  return rotationMagnitude(flipX) < rotationMagnitude(flipY) ? flipX : flipY
}

/** Actual authored world matrix after uprighting a text box or upright frame. */
export function uprightNodeWorld(node: DesignNode, world: Matrix, keepFramesUpright: boolean): Matrix {
  return shouldKeepUpright(node, keepFramesUpright) ? uprightTextMatrix(world, node.width, node.height) : world
}

/** Compute local transform patches for transformed roots and their descendants.
 * Non-text geometry keeps the ordinary affine reflection; any text leaf (and
 * regular frames when `keepFramesUpright` is enabled in Figma mode) that would
 * receive a negative world determinant is rebased inside the same world box so
 * glyphs and frame coordinates stay upright while children mirror inside. */
export function uprightTransformPatches(
  doc: DesignDocument,
  targets: readonly WorldTransformTarget[],
  parents: ParentMap = allParents(doc),
  options?: UprightTransformOptions,
): Record<string, Matrix> {
  const keepFramesUpright = Boolean(options?.keepFramesUpright)
  const patches: Record<string, Matrix> = {}
  const recordLayoutFlip = (node: DesignNode, raw: Matrix, actual: Matrix) => {
    if (!options?.layoutFlips || !keepFramesUpright || node.kind !== 'frame' || node.instance || node.instanceOrigin ||
        !node.layout || node.layout.mode === 'none' || sameMatrix(raw, actual)) return
    const axis = flipAxisFromLocalDelta(multiply(inverse(actual), raw))
    if (axis) options.layoutFlips.set(node.id, axis)
  }
  const visit = (nodeId: string, parentWorldRaw: Matrix, parentWorldActual: Matrix) => {
    const node = doc.nodes[nodeId]
    if (!node) return
    const worldRaw = multiply(parentWorldRaw, node.transform)
    const keepUpright = shouldKeepUpright(node, keepFramesUpright)
    const worldActual = keepUpright ? uprightTextMatrix(worldRaw, node.width, node.height) : worldRaw
    recordLayoutFlip(node, worldRaw, worldActual)
    if (!sameMatrix(parentWorldRaw, parentWorldActual) || !sameMatrix(worldRaw, worldActual)) {
      const localAfter = multiply(inverse(parentWorldActual), worldActual)
      if (!sameMatrix(localAfter, node.transform)) patches[nodeId] = localAfter
    }
    for (const childId of node.children) {
      if (doc.nodes[childId]) visit(childId, worldRaw, worldActual)
    }
  }
  for (const { id, world } of targets) {
    const node = doc.nodes[id]
    if (!node) continue
    const parentId = parents.get(id)
    const parentWorld = parentId && doc.nodes[parentId] ? worldMatrix(doc, parentId, parents) : identity()
    const worldRaw = world
    const keepUpright = shouldKeepUpright(node, keepFramesUpright)
    const worldActual = keepUpright ? uprightTextMatrix(worldRaw, node.width, node.height) : worldRaw
    recordLayoutFlip(node, worldRaw, worldActual)
    const localAfter = multiply(inverse(parentWorld), worldActual)
    if (!keepUpright || !sameMatrix(localAfter, node.transform)) patches[id] = localAfter
    for (const childId of node.children) {
      if (doc.nodes[childId]) visit(childId, worldRaw, worldActual)
    }
  }
  return patches
}
