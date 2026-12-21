import { allParents, inverse, multiply, worldMatrix, type ParentMap } from './geometry'
import { identity, type DesignDocument, type Matrix } from './model'

export type WorldTransformTarget = { id: string; world: Matrix }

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

/** Compute local transform patches for transformed roots and their text
 * descendants. Non-text geometry keeps the ordinary affine reflection; any
 * text leaf that would receive a negative world determinant is rebased inside
 * the same world box so its glyphs remain upright and readable. */
export function uprightTransformPatches(
  doc: DesignDocument,
  targets: readonly WorldTransformTarget[],
  parents: ParentMap = allParents(doc),
): Record<string, Matrix> {
  const patches: Record<string, Matrix> = {}
  const visit = (nodeId: string, parentWorldAfter: Matrix, localBefore: Matrix) => {
    const node = doc.nodes[nodeId]
    if (!node) return
    let worldAfter = multiply(parentWorldAfter, localBefore)
    if (node.kind === 'text') {
      const upright = uprightTextMatrix(worldAfter, node.width, node.height)
      if (!sameMatrix(upright, worldAfter)) {
        worldAfter = upright
        const localAfter = multiply(inverse(parentWorldAfter), upright)
        if (!sameMatrix(localAfter, node.transform)) patches[nodeId] = localAfter
      }
    }
    for (const childId of node.children) {
      const child = doc.nodes[childId]
      if (child) visit(childId, worldAfter, child.transform)
    }
  }
  for (const { id, world } of targets) {
    const node = doc.nodes[id]
    if (!node) continue
    const parentId = parents.get(id)
    const parentWorld = parentId && doc.nodes[parentId] ? worldMatrix(doc, parentId, parents) : identity()
    let worldAfter = world
    if (node.kind === 'text') {
      worldAfter = uprightTextMatrix(worldAfter, node.width, node.height)
    }
    const localAfter = multiply(inverse(parentWorld), worldAfter)
    if (node.kind !== 'text' || !sameMatrix(localAfter, node.transform)) patches[id] = localAfter
    for (const childId of node.children) {
      const child = doc.nodes[childId]
      if (child) visit(childId, worldAfter, child.transform)
    }
  }
  return patches
}
