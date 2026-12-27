import type { Bounds, DesignDocument, Matrix, Point } from './model'
import { apply, inverse, multiply, worldMatrix, type ParentMap } from './geometry'
import { interfacePreference } from './interface-preference'
import { selectionMemberCorners, sharedRotationFrame } from './selection-outline'
import { selectionScaleFrame } from './selection-scale'
import type { Editor } from './engine'

function pivotTopSelection(editor: Editor) {
  return editor.topSelection(interfacePreference.getSnapshot().uiMode === 'sketch')
}

/** Custom rotation origin for the current selection. `point` is normalized
 * against the selection rotation frame, so it survives moves and resizes. */
export type SelectionPivot = { point: Point; visible: boolean }

export function cloneSelectionPivot(pivot: SelectionPivot | null | undefined): SelectionPivot | null {
  return pivot ? { point: { x: pivot.point.x, y: pivot.point.y }, visible: pivot.visible } : null
}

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

/** Whether a transform matrix is a pure rotation (no scale, skew or mirror). */
export function isPureRotation(matrix: Matrix): boolean {
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  return Math.abs(det - 1) < 1e-6 &&
    Math.abs(matrix[0] - matrix[3]) < 1e-6 &&
    Math.abs(matrix[1] + matrix[2]) < 1e-6 &&
    Math.abs(matrix[0] * matrix[0] + matrix[1] * matrix[1] - 1) < 1e-6
}

/** Re-anchor a visible custom pivot to the same world point after a rotation
 * reoriented or re-bounded the selection frame. */
export function repinSelectionPivot(editor: Editor, world: Point, syncHistoryAfter = false): void {
  if (!editor.selectionPivot?.visible || ![world.x, world.y].every(Number.isFinite)) return
  const ids = pivotTopSelection(editor)
  if (!ids.length) return
  const frame = selectionRotationFrame(editor.state.doc, editor.state.page, ids, editor.parentMap())
  if (![frame.box.x, frame.box.y, frame.box.width, frame.box.height].every(Number.isFinite)) return
  editor.setSelectionPivot({ point: normalizedPivotPoint(frame, world), visible: true }, syncHistoryAfter)
}

/** World point of the active custom pivot, or null when it is hidden or the
 * selection cannot be measured. */
export function selectionPivotWorld(editor: Editor): Point | null {
  const pivot = editor.selectionPivot
  if (!pivot?.visible) return null
  const ids = pivotTopSelection(editor)
  if (!ids.length) return null
  const frame = selectionRotationFrame(editor.state.doc, editor.state.page, ids, editor.parentMap())
  if (![frame.box.x, frame.box.y, frame.box.width, frame.box.height].every(Number.isFinite)) return null
  return apply(frame.basis, {
    x: frame.box.x + frame.box.width * pivot.point.x,
    y: frame.box.y + frame.box.height * pivot.point.y,
  })
}

/** Re-anchor the visible custom pivot to its unchanged world point when a
 * document publication rotates the current selection (commands, inspector,
 * canvas preview/drag and undo/redo all pass through this transition). */
export function selectionPivotForRotation(
  editor: Editor,
  nextDoc: DesignDocument,
  nextPage: string,
  nextSelection: readonly string[],
): SelectionPivot | null {
  const pivot = editor.selectionPivot
  if (!pivot?.visible || nextPage !== editor.state.page || nextDoc.id !== editor.state.doc.id) return null
  const beforeSelection = editor.state.selection
  if (beforeSelection.length !== nextSelection.length || beforeSelection.some((id, index) => id !== nextSelection[index])) return null
  const ids = pivotTopSelection(editor)
  if (!ids.length) return null
  const beforeDoc = editor.state.doc
  const beforeParents = editor.parentMap(beforeDoc)
  const afterParents = editor.parentMap(nextDoc)
  try {
    let rotated = false
    for (const id of ids) {
      if (!beforeDoc.nodes[id] || !nextDoc.nodes[id]) return null
      const delta = multiply(worldMatrix(nextDoc, id, afterParents), inverse(worldMatrix(beforeDoc, id, beforeParents)))
      if (!isPureRotation(delta)) return null
      if (Math.abs(Math.atan2(delta[1], delta[0])) > 1e-6) rotated = true
      else if (Math.hypot(delta[4], delta[5]) > 1e-6) return null
    }
    if (!rotated) return null
  } catch {
    return null
  }
  const beforeFrame = selectionRotationFrame(beforeDoc, editor.state.page, ids, beforeParents)
  if (![beforeFrame.box.x, beforeFrame.box.y, beforeFrame.box.width, beforeFrame.box.height].every(Number.isFinite)) return null
  const world = apply(beforeFrame.basis, {
    x: beforeFrame.box.x + beforeFrame.box.width * pivot.point.x,
    y: beforeFrame.box.y + beforeFrame.box.height * pivot.point.y,
  })
  const afterFrame = selectionRotationFrame(nextDoc, nextPage, ids, afterParents)
  if (![afterFrame.box.x, afterFrame.box.y, afterFrame.box.width, afterFrame.box.height].every(Number.isFinite)) return null
  return { point: normalizedPivotPoint(afterFrame, world), visible: true }
}

/** Resolve the next selection pivot for an Editor.setState transition:
 * explicit history/session restores win verbatim; document/page/selection
 * changes reset the pivot; in-place rotations re-pin a visible custom pivot
 * to its unchanged world point (#5378, #5833). */
export function nextSelectionPivotForTransition(
  editor: Editor,
  nextDoc: DesignDocument,
  nextPage: string,
  nextSelection: readonly string[],
  explicitPivot?: SelectionPivot | null,
): { update: boolean; pivot: SelectionPivot | null } {
  if (explicitPivot !== undefined) return { update: true, pivot: cloneSelectionPivot(explicitPivot) }
  const before = editor.state
  const selectionChanged =
    nextDoc.id !== before.doc.id ||
    nextPage !== before.page ||
    nextSelection.length !== before.selection.length ||
    nextSelection.some((id, index) => id !== before.selection[index])
  if (selectionChanged) {
    return editor.selectionPivot !== null ? { update: true, pivot: null } : { update: false, pivot: null }
  }
  const rotated = nextDoc !== before.doc ? selectionPivotForRotation(editor, nextDoc, nextPage, nextSelection) : null
  return rotated ? { update: true, pivot: rotated } : { update: false, pivot: editor.selectionPivot }
}

/** Center of the same rotation frame the canvas origin and drag use. Unlike a
 * world AABB center this is the rotated layer's local center, matching Sketch's
 * unrotated frame x/y anchor and the visible origin crosshair. */
export function selectionRotationCenterWorld(editor: Editor): Point | null {
  const ids = pivotTopSelection(editor)
  if (!ids.length) return null
  const frame = selectionRotationFrame(editor.state.doc, editor.state.page, ids, editor.parentMap())
  if (![frame.box.x, frame.box.y, frame.box.width, frame.box.height].every(Number.isFinite)) return null
  return apply(frame.basis, {
    x: frame.box.x + frame.box.width / 2,
    y: frame.box.y + frame.box.height / 2,
  })
}
