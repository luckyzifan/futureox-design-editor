import type { Editor } from './engine'
import { inverse, worldMatrix } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignNode, Matrix, Point } from './model'
import {
  canPerspectiveQuad,
  movedAffineQuad,
  movedQuad,
  movedQuadEdge,
  quadTransformPatch,
  type Quad,
} from './quad-transform'

export type QuadTransformState = {
  id: string
  session: number
  document: string
  page: string
  parentMatrix: Matrix
  toParent: Matrix
  corners: Quad
  initialNode: DesignNode
  affineOnly: boolean
  error?: string
}

type Listener = () => void
const listeners = new Set<Listener>()
let state: QuadTransformState | null = null
let sessionActive = false
let dragAxis: 'horizontal' | 'vertical' | null = null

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
    sessionActive = false
    dragAxis = null
    return null
  }
  return state
}

/** Sketch `Layer > Transform` (⌃⌘T). The four handles start at the selection's
 * authored corners; all drags stay inside one uncommitted session transaction
 * until Enter applies or Esc cancels (#5151). */
export function requestQuadTransform(editor: Editor): boolean {
  if (editor.state.busy || editor.interactionActive || editor.state.selection.length !== 1) return false
  const id = editor.state.selection[0]
  const node = editor.state.doc.nodes[id]
  if (!node || !node.visible || node.kind === 'slice' || node.kind === 'section' ||
      node.locked || node.instanceOrigin || !(node.width > 0) || !(node.height > 0)) return false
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
    affineOnly: !canPerspectiveQuad(node),
  }
  sessionActive = false
  dragAxis = null
  emit()
  return true
}

function applyQuadPreview(editor: Editor, current: QuadTransformState, corners: Quad) {
  // Always recompute transform/homography from the session's initial undistorted
  // geometry so subsequent corner/edge drags never compound distortion (#4944).
  const source = current.initialNode
  let patch
  try {
    patch = quadTransformPatch(source, corners)
  } catch (error) {
    state = { ...current, error: error instanceof Error ? error.message : String(error) }
    emit()
    return
  }
  if (!sessionActive) {
    if (editor.interactionActive || editor.state.busy) return
    editor.begin('四角变换')
    sessionActive = editor.interactionActive
    if (!sessionActive) return
  }
  if (!editor.preview({ [current.id]: patch })) {
    state = { ...current, error: editor.state.busy ? '当前无法预览变换' : undefined }
    emit()
    return
  }
  state = { ...current, corners, error: undefined }
  emit()
}

export function moveQuadCorner(editor: Editor, index: number, parentPoint: Point) {
  const current = live(editor)
  if (!current || index < 0 || index > 3 || !Number.isFinite(parentPoint.x) || !Number.isFinite(parentPoint.y)) return
  if (!editor.state.doc.nodes[current.id]) return
  let corners: Quad
  if (current.affineOnly) {
    if (!dragAxis) {
      const origin = current.corners[index]
      dragAxis = Math.abs(parentPoint.x - origin.x) >= Math.abs(parentPoint.y - origin.y) ? 'horizontal' : 'vertical'
    }
    corners = movedAffineQuad(current.corners, index, parentPoint, dragAxis)
  } else {
    corners = movedQuad(current.corners, index, parentPoint)
  }
  applyQuadPreview(editor, current, corners)
}

export function moveQuadEdge(editor: Editor, edgeIndex: number, parentPoint: Point) {
  const current = live(editor)
  if (!current || edgeIndex < 0 || edgeIndex > 3 || !Number.isFinite(parentPoint.x) || !Number.isFinite(parentPoint.y)) return
  if (!editor.state.doc.nodes[current.id]) return
  const corners = movedQuadEdge(current.corners, edgeIndex, parentPoint)
  applyQuadPreview(editor, current, corners)
}

/** End one pointer drag while keeping the session transaction uncommitted so
 * pressing Esc still rolls back every drag made during the session (#5151). */
export function finishQuadDrag(_editor: Editor) {
  dragAxis = null
  emit()
}

export function cancelQuadTransform(editor: Editor) {
  dragAxis = null
  sessionActive = false
  if (editor.interactionActive) editor.cancel()
  state = null
  emit()
}

/** Commit the entire Transform session as one atomic history entry. */
export function endQuadTransform(editor: Editor) {
  dragAxis = null
  if (sessionActive) {
    sessionActive = false
    if (editor.interactionActive) editor.commit()
  }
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

