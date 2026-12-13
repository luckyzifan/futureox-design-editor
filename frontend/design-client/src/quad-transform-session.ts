import type { Editor } from './engine'
import { inverse, worldMatrix } from './geometry'
import type { Matrix, Point } from './model'
import { movedQuad, quadTransformPatch, type Quad } from './quad-transform'

export type QuadTransformState = {
  id: string
  session: number
  document: string
  page: string
  parentMatrix: Matrix
  toParent: Matrix
  corners: Quad
  error?: string
}

type Listener = () => void
const listeners = new Set<Listener>()
let state: QuadTransformState | null = null
let dragging = false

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

export function quadTransformActive(editor: Editor) {
  return !!state && state.session === editor.sessionGeneration &&
    state.document === editor.state.doc.id && state.page === editor.state.page
}

function live(editor: Editor) {
  if (!state || state.session !== editor.sessionGeneration || state.document !== editor.state.doc.id || state.page !== editor.state.page) {
    state = null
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
  if (!node || !node.visible || node.kind === 'slice') return false
  const parents = editor.parentMap(editor.state.doc)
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
    parentMatrix, toParent, corners,
  }
  dragging = false
  emit()
  return true
}

export function moveQuadCorner(editor: Editor, index: number, parentPoint: Point) {
  const current = live(editor)
  if (!current || index < 0 || index > 3 || !Number.isFinite(parentPoint.x) || !Number.isFinite(parentPoint.y)) return
  const node = editor.state.doc.nodes[current.id]
  if (!node) return
  const corners = movedQuad(current.corners, index, parentPoint)
  const source = editor.authoredDocument.nodes[current.id] ?? node
  let patch
  try {
    patch = quadTransformPatch(source, corners)
  } catch (error) {
    state = { ...current, error: error instanceof Error ? error.message : String(error) }
    emit()
    return
  }
  if (!dragging) {
    if (editor.interactionActive || editor.state.busy) return
    editor.begin('四角变换')
    dragging = editor.interactionActive
    if (!dragging) return
  }
  if (!editor.preview({ [current.id]: patch })) {
    state = { ...current, error: editor.state.busy ? '当前无法预览变换' : undefined }
    emit()
    return
  }
  state = { ...current, corners, error: undefined }
  emit()
}

export function finishQuadDrag(editor: Editor) {
  if (!dragging) return
  dragging = false
  if (editor.interactionActive) editor.commit()
  emit()
}

export function cancelQuadTransform(editor: Editor) {
  dragging = false
  if (editor.interactionActive) editor.cancel()
  state = null
  emit()
}

/** Finish the visible session. Each drag already committed its own frame; an
 * in-progress drag is committed once here. */
export function endQuadTransform(editor: Editor) {
  if (dragging) {
    dragging = false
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

