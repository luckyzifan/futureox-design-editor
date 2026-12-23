import { selectionLocalBounds } from './canvas-view'
import { textMeasurementBounds } from './canvas-measurements'
import { apply, bounds, boxPoints, inverse, multiply, unionBounds, worldMatrix } from './geometry'
import type { TextVerticalMeasurement } from './kernel/picking'
import type { Bounds, DesignDocument, DesignNode, Matrix } from './model'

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
  const node = doc.nodes[id]
  if (textMetrics && node?.kind === 'text') {
    const metrics = textMetrics(node)
    if (metrics) box = textMeasurementBounds(box, node.width, relative, metrics)
  }
  return box
}

/** Figma measures a child and its rotated frame in the frame's own axes. A
 * world-axis-aligned bounding box inflates distances by up to 100%+ at 45°.
 * This returns null whenever world AABB measurement is already exact: page
 * roots, unrelated layers, or an unrotated shared owner. */
export function clippedEntryBounds(
  doc: DesignDocument | undefined,
  entry: { bounds: Bounds; ancestors: readonly string[] } | undefined,
  lookup: (id: string) => { bounds: Bounds } | undefined,
): Bounds | null {
  if (!entry) return null
  let box = entry.bounds
  for (const ancestor of entry.ancestors) {
    if (!doc?.nodes[ancestor]?.clip) continue
    const clip = lookup(ancestor)?.bounds
    if (!clip) continue
    const x = Math.max(box.x, clip.x), y = Math.max(box.y, clip.y)
    const right = Math.min(box.x + box.width, clip.x + clip.width)
    const bottom = Math.min(box.y + box.height, clip.y + clip.height)
    if (right <= x || bottom <= y) return null
    box = { x, y, width: right - x, height: bottom - y }
  }
  return box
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
