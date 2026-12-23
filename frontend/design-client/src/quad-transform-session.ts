import type { Editor } from './engine'
import { inverse, worldMatrix } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignNode, Matrix, Point } from './model'
import { movedQuad, quadTransformPatch, type Quad } from './quad-transform'

export type QuadTransformState = {
  id: string
  session: number
  document: string
  page: string
  parentMatrix: Matrix
  toParent: Matrix
  corners: Quad
  initialNode: DesignNode
  error?: string
}

type Listener = () => void
const listeners = new Set<Listener>()
let state: QuadTransformState | null = null
let dragging = false
// A Transform session owns one history transaction until Enter/Esc, so a
// pointer release alone never commits a transaction Esc can no longer roll back.
let started = false

function emit() {
  for (const listener of [...listeners]) listener()
}

export function subscribeQuadTransform(listener: Listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function quadTransformSnapshot() {
  return state
}

function live(editor: Editor) {
  if (!state || state.session !== editor.sessionGeneration || state.document !== editor.state.doc.id || state.page !== editor.state.page) {
    state = null
    dragging = false
    started = false
    return null
  }
  return state
}

/** Sketch `Layer > Transform` (⌃⌘T). The four handles start at the selection's
 * authored corners; the first drag begins one isolated history transaction. */
export function requestQuadTransform(editor: Editor): boolean {
  if (editor.state.busy || editor.interactionActive || editor.state.selection.length !== 1) return false
  const id = editor.state.selection[0]
  const node = editor.state.doc.nodes[id]
  if (!node || !node.visible || node.kind === 'slice' || node.kind === 'section' ||
      node.instanceOrigin || node.locked) return false
  const parents = editor.parentMap(editor.state.doc)
  if (isEffectivelyLocked(editor.state.doc, id, parents)) return false
  const parent = parents.get(id)
  let parentMatrix: Matrix
  let toParent: Matrix
  let matrix: Matrix
  try {
    parentMatrix = parent && editor.state.doc.nodes[parent]
      ? worldMatrix(editor.state.doc, parent, parents) : ([1, 0, 0, 1, 0, 0] as Matrix)
    toParent = inverse(parentMatrix)
    matrix = worldMatrix(editor.state.doc, id, parents)
  } catch {
    return false
  }
  const point = (x: number, y: number): Point => ({
    x: matrix[0] * x + matrix[2] * y + matrix[4],
    y: matrix[1] * x + matrix[3] * y + matrix[5],
  })
  const corners = [
    point(0, 0), point(node.width, 0), point(node.width, node.height), point(0, node.height),
  ].map(corner => ({
    x: toParent[0] * corner.x + toParent[2] * corner.y + toParent[4],
    y: toParent[1] * corner.x + toParent[3] * corner.y + toParent[5],
  })) as unknown as Quad
  state = {
    id, session: editor.sessionGeneration, document: editor.state.doc.id, page: editor.state.page,
    parentMatrix, toParent, corners, initialNode: structuredClone(node),
  }
  dragging = false
  started = false
  emit()
  return true
}

export function moveQuadCorner(editor: Editor, index: number, parentPoint: Point) {
  const current = live(editor)
  if (!current || index < 0 || index > 3 || !Number.isFinite(parentPoint.x) || !Number.isFinite(parentPoint.y)) return
  const node = editor.state.doc.nodes[current.id]
  if (!node) return
  const corners = movedQuad(current.corners, index, parentPoint)
  // Always recompute homography from the session's initial undistorted geometry
  // so subsequent corner drags never compound distortion (#4944).
  const source = current.initialNode
  let patch
  try {
    patch = quadTransformPatch(source, corners)
  } catch (error) {
    state = { ...current, error: error instanceof Error ? error.message : String(error) }
    emit()
    return
  }
  if (!dragging) {
    if (editor.state.busy) return
    if (!started) {
      if (editor.interactionActive) return
      editor.begin('四角变换')
      started = editor.interactionActive
      if (!started) return
    } else if (!editor.interactionActive) {
      // The transaction disappeared (cancel/undo/session change); never
      // preview a ghost transform against an unowned draft.
      state = null
      started = false
      emit()
      return
    }
    dragging = true
  }
  if (!editor.preview({ [current.id]: patch })) {
    state = { ...current, error: editor.state.busy ? '当前无法预览变换' : undefined }
    emit()
    return
  }
  state = { ...current, corners, error: undefined }
  emit()
}

/** Pointer release ends one drag, but the session transaction stays open so
 * Enter can commit and Esc can roll every drag back. */
export function finishQuadDrag(editor: Editor) {
  if (!dragging) return
  dragging = false
  emit()
}

export function cancelQuadTransform(editor: Editor) {
  dragging = false
  const owns = started && editor.interactionActive
  started = false
  if (owns) editor.cancel()
  state = null
  emit()
}

/** Finish the visible session on Enter: commit the owned transaction once. */
export function endQuadTransform(editor: Editor) {
  dragging = false
  const owns = started && editor.interactionActive
  started = false
  if (owns) editor.commit()
  state = null
  emit()
}

export function quadTransformWorldPoint(editor: Editor, point: Point): Point {
  const current = live(editor)
  if (!current) return point
  return {
    x: current.parentMatrix[0] * point.x + current.parentMatrix[2] * point.y + current.parentMatrix[4],
    y: current.parentMatrix[1] * point.x + current.parentMatrix[3] * point.y + current.parentMatrix[5],
  }
}

