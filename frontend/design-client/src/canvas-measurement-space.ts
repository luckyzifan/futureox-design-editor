import { selectionLocalBounds } from './canvas-view'
import { apply, bounds, boxPoints, inverse, multiply, worldMatrix } from './geometry'
import type { Bounds, DesignDocument, Matrix } from './model'

export type LocalMeasurementSpace = {
  ownerId: string
  /** Owner world matrix; measurement points are authored in its local space. */
  transform: Matrix
  selection: Bounds
  target: Bounds
}

const SKEW_EPS = 1e-9
const rotated = (matrix: Matrix) => Math.abs(matrix[1]) > SKEW_EPS || Math.abs(matrix[2]) > SKEW_EPS

function ownerOf(doc: DesignDocument, parents: ReadonlyMap<string, string>, selectionId: string, targetId: string) {
  if (selectionId === targetId) return null
  for (let at = parents.get(selectionId); at; at = parents.get(at))
    if (at === targetId) return targetId
  for (let at = parents.get(targetId); at; at = parents.get(at))
    if (at === selectionId) return selectionId
  const selectionParent = parents.get(selectionId)
  return selectionParent && selectionParent === parents.get(targetId) ? selectionParent : null
}

function boxInOwner(doc: DesignDocument, parents: ReadonlyMap<string, string>, ownerId: string, id: string): Bounds | null {
  const ownerMatrix = worldMatrix(doc, ownerId, parents)
  const relative = id === ownerId ? [1, 0, 0, 1, 0, 0] as Matrix : multiply(inverse(ownerMatrix), worldMatrix(doc, id, parents))
  let box = bounds(boxPoints(selectionLocalBounds(doc, id)).map(point => apply(relative, point)))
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

/** Figma measures a child and its rotated frame in the frame's own axes. A
 * world-axis-aligned bounding box inflates distances by up to 100%+ at 45°.
 * This returns null whenever world AABB measurement is already exact: page
 * roots, unrelated layers, or an unrotated shared owner. */
export function localMeasurementSpace(
  doc: DesignDocument,
  parents: ReadonlyMap<string, string>,
  selectionId: string,
  targetId: string,
): LocalMeasurementSpace | null {
  const ownerId = ownerOf(doc, parents, selectionId, targetId)
  const owner = ownerId ? doc.nodes[ownerId] : undefined
  if (!ownerId || !owner) return null
  try {
    const transform = worldMatrix(doc, ownerId, parents)
    if (!rotated(transform)) return null
    const selection = boxInOwner(doc, parents, ownerId, selectionId)
    const target = boxInOwner(doc, parents, ownerId, targetId)
    if (!selection || !target) return null
    return { ownerId, transform, selection, target }
  } catch {
    return null
  }
}
