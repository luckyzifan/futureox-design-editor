import type { Bounds, DesignDocument, Matrix, Point } from './model'
import { apply, inverse, worldMatrix, type ParentMap } from './geometry'
import { selectionMemberCorners, sharedRotationFrame } from './selection-outline'
import { selectionScaleFrame } from './selection-scale'
import type { Editor } from './engine'

/** Custom rotation origin for the current selection. `point` is normalized
 * against the selection rotation frame, so it survives moves and resizes. */
export type SelectionPivot = { point: Point; visible: boolean }

export function sameSelectionPivot(a: SelectionPivot | null, b: SelectionPivot | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.visible === b.visible && a.point.x === b.point.x && a.point.y === b.point.y
}

/** The frame a pivot is normalized against: the shared rotation frame when the
 * selection shares one orientation, else the selection scale frame. The canvas
 * origin and the panel angle commands must agree on this frame. */
export function selectionRotationFrame(
  doc: DesignDocument, page: string, ids: readonly string[], parents?: ParentMap,
): { basis: Matrix; box: Bounds } {
  if (ids.length > 1) {
    const members: { matrix: Matrix; corners: Point[] }[] = []
    let complete = true
    for (const id of ids) {
      if (!doc.nodes[id]) { complete = false; break }
      const matrix = worldMatrix(doc, id, parents)
      const corners = selectionMemberCorners(doc, id, matrix)
      if (!corners) { complete = false; break }
      members.push({ matrix, corners })
    }
    const shared = complete ? sharedRotationFrame(members) : null
    if (shared) return { basis: shared.basis, box: shared.box }
  }
  return selectionScaleFrame(doc, page, [...ids], parents)
}

/** Normalize a world pivot against the supplied selection rotation frame. */
export function normalizedPivotPoint(frame: { basis: Matrix; box: Bounds }, world: Point): Point {
  const local = apply(inverse(frame.basis), world)
  return {
    x: (local.x - frame.box.x) / Math.max(frame.box.width, 1e-10),
    y: (local.y - frame.box.y) / Math.max(frame.box.height, 1e-10),
  }
}

/** World point of the active custom pivot, or null when it is hidden or the
 * selection cannot be measured. */
export function selectionPivotWorld(editor: Editor): Point | null {
  const pivot = editor.selectionPivot
  if (!pivot?.visible) return null
  const ids = editor.topSelection()
  if (!ids.length) return null
  const frame = selectionRotationFrame(editor.state.doc, editor.state.page, ids, editor.parentMap())
  if (![frame.box.x, frame.box.y, frame.box.width, frame.box.height].every(Number.isFinite)) return null
  return apply(frame.basis, {
    x: frame.box.x + frame.box.width * pivot.point.x,
    y: frame.box.y + frame.box.height * pivot.point.y,
  })
}

/** Center of the same rotation frame the canvas origin and drag use. Unlike a
 * world AABB center this is the rotated layer's local center, matching Sketch's
 * unrotated frame x/y anchor and the visible origin crosshair. */
export function selectionRotationCenterWorld(editor: Editor): Point | null {
  const ids = editor.topSelection()
  if (!ids.length) return null
  const frame = selectionRotationFrame(editor.state.doc, editor.state.page, ids, editor.parentMap())
  if (![frame.box.x, frame.box.y, frame.box.width, frame.box.height].every(Number.isFinite)) return null
  return apply(frame.basis, {
    x: frame.box.x + frame.box.width / 2,
    y: frame.box.y + frame.box.height / 2,
  })
}
