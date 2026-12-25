import type { Editor } from './engine'
import { apply, inverse, worldMatrix } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignNode, Matrix, Point } from './model'
import {
  movedQuad, movedQuadCorner, movedQuadEdge, projectUnit, quadAffine, quadTransformPatch,
  unitQuadHomography, type Quad,
} from './quad-transform'

export type QuadTransformEntry = {
  id: string
  initialNode: DesignNode
  /** This node's authored corners in the session reference space. */
  corners: Quad
  /** Session reference space -> this node's parent coordinates. */
  fromSession: Matrix
}

export type QuadTransformState = {
  id: string
  session: number
  document: string
  page: string
  parentMatrix: Matrix
  toParent: Matrix
  corners: Quad
  initialCorners: Quad
  entries: QuadTransformEntry[]
  initialNode: DesignNode
  error?: string
}

export type QuadTransformCornerOptions =
  | boolean
  | { singleCorner?: boolean; metaKey?: boolean; ctrlKey?: boolean }

type Listener = () => void
const listeners = new Set<Listener>()
let state: QuadTransformState | null = null
let dragging = false
// A Transform session owns one history transaction until Enter/Esc, so a
// pointer release alone never commits a transaction Esc can no longer roll back.
let started = false
let editorUnsub: (() => void) | null = null

function detachEditor() {
  editorUnsub?.()
  editorUnsub = null
}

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
    detachEditor()
    return null
  }
  return state
}

export function isQuadTransformActive(editor: Editor): boolean {
  return live(editor) !== null
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

function nodeCorners(doc: Editor['state']['doc'], id: string, toParent: Matrix, parents: ReturnType<Editor['parentMap']>): Quad {
  const node = doc.nodes[id]
  const matrix = worldMatrix(doc, id, parents)
  const point = (x: number, y: number): Point => ({
    x: matrix[0] * x + matrix[2] * y + matrix[4],
    y: matrix[1] * x + matrix[3] * y + matrix[5],
  })
  return [
    point(0, 0), point(node.width, 0), point(node.width, node.height), point(0, node.height),
  ].map(corner => ({
    x: toParent[0] * corner.x + toParent[2] * corner.y + toParent[4],
    y: toParent[1] * corner.x + toParent[3] * corner.y + toParent[5],
  })) as unknown as Quad
}

function unionQuad(entries: readonly QuadTransformEntry[]): Quad {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const entry of entries) {
    for (const corner of entry.corners) {
      if (corner.x < minX) minX = corner.x
      if (corner.y < minY) minY = corner.y
      if (corner.x > maxX) maxX = corner.x
      if (corner.y > maxY) maxY = corner.y
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }]
  }
  return [
    { x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY },
  ] as unknown as Quad
}

/** Sketch `Layer > Transform` (⌃⌘T). The handles start at the selected
 * layer(s) authored corners; the first drag begins one isolated history transaction. */
export function requestQuadTransform(editor: Editor): boolean {
  const rawSelected = [...new Set(editor.state.selection)]
  if (!rawSelected.length || editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  // Reject missing or locked explicit targets atomically before deduplicating
  // so mixed locked+unlocked selections never silently drop the locked layer.
  for (const id of rawSelected) {
    const node = doc.nodes[id]
    if (!node || node.locked || isEffectivelyLocked(doc, id, parents)) return false
  }
  // Deduplicate descendants covered by a selected ancestor so parent+child dual
  // selection transforms only the top ancestor instead of compounding M^2 (#7300).
  const selected = [...new Set(editor.topSelection(true))]
  if (!selected.length) return false
  for (const id of selected) {
    const node = doc.nodes[id]
    if (!node || !node.visible || node.kind === 'slice' || node.kind === 'section' ||
        node.instanceOrigin || node.locked) return false
    if (isEffectivelyLocked(doc, id, parents)) return false
    const parentId = parents.get(id)
    const parent = parentId ? doc.nodes[parentId] : undefined
    // Auto-layout / Stack flow children are positioned by layout, not arbitrary skew matrices.
    if (parent?.layout && parent.layout.mode !== 'none' && !node.sizing?.absolute) return false
  }
  try {
    if (selected.length === 1) {
      const id = selected[0]
      const parent = parents.get(id)
      const parentMatrix = parent && doc.nodes[parent] ? worldMatrix(doc, parent, parents) : IDENTITY
      const toParent = inverse(parentMatrix)
      const corners = nodeCorners(doc, id, toParent, parents)
      const initialNode = structuredClone(doc.nodes[id])
      state = {
        id, session: editor.sessionGeneration, document: doc.id, page: editor.state.page,
        parentMatrix, toParent, corners, initialCorners: corners,
        entries: [{ id, initialNode, corners, fromSession: IDENTITY }],
        initialNode,
      }
    } else {
      const parentKeys = selected.map(id => {
        const parent = parents.get(id)
        return parent && doc.nodes[parent] ? parent : ''
      })
      const sameParent = parentKeys.every(key => key === parentKeys[0])
      const parentMatrix = sameParent && parentKeys[0] ? worldMatrix(doc, parentKeys[0], parents) : IDENTITY
      const toParent = sameParent ? inverse(parentMatrix) : IDENTITY
      const entries: QuadTransformEntry[] = selected.map((id, index) => {
        const entryParent = parentKeys[index]
        const fromSession = sameParent || !entryParent ? IDENTITY : inverse(worldMatrix(doc, entryParent, parents))
        return {
          id,
          initialNode: structuredClone(doc.nodes[id]),
          corners: nodeCorners(doc, id, toParent, parents),
          fromSession,
        }
      })
      const initialCorners = unionQuad(entries)
      state = {
        id: selected[0], session: editor.sessionGeneration, document: doc.id, page: editor.state.page,
        parentMatrix, toParent, corners: initialCorners, initialCorners, entries,
        initialNode: entries[0].initialNode,
      }
    }
  } catch (error) {
    void error
    return false
  }
  dragging = false
  started = false
  detachEditor()
  editorUnsub = editor.subscribe(() => {
    if (!state) { detachEditor(); return }
    const stale = state.session !== editor.sessionGeneration ||
      state.document !== editor.state.doc.id ||
      state.page !== editor.state.page ||
      !state.entries.every(entry => !!editor.state.doc.nodes[entry.id])
    if (stale || (started && !editor.interactionActive)) {
      cancelQuadTransform(editor)
    }
  })
  emit()
  return true
}

function quadTransformPatches(current: QuadTransformState, corners: Quad): Record<string, Partial<DesignNode>> {
  if (current.entries.length === 1) {
    const entry = current.entries[0]
    return { [entry.id]: quadTransformPatch(entry.initialNode, corners) }
  }
  const origin = current.initialCorners[0]
  const width = current.initialCorners[1].x - origin.x
  const height = current.initialCorners[2].y - origin.y
  if (!(width > 0) || !(height > 0)) {
    throw new Error('变换角点无效')
  }
  const affine = quadAffine(width, height, corners)
  const homography = affine ? null : unitQuadHomography(corners)
  if (!affine && !homography) {
    throw new Error('此图层无法保留四角透视变换；请展开为纯色直边矢量，或使用仿射变换')
  }
  const mapPoint = (point: Point): Point => {
    const local = { x: point.x - origin.x, y: point.y - origin.y }
    if (affine) return apply(affine, local)
    if (!homography) throw new Error('此图层无法保留四角透视变换；请展开为纯色直边矢量，或使用仿射变换')
    return projectUnit(homography, local.x / width, local.y / height)
  }
  const patches: Record<string, Partial<DesignNode>> = {}
  for (const entry of current.entries) {
    const mapped = entry.corners.map(point => apply(entry.fromSession, mapPoint(point))) as unknown as Quad
    patches[entry.id] = quadTransformPatch(entry.initialNode, mapped)
  }
  return patches
}

function applyQuadCorners(editor: Editor, current: QuadTransformState, corners: Quad) {
  if (!current.entries.every(entry => !!editor.state.doc.nodes[entry.id])) return
  // Always recompute homography from the session's initial undistorted geometry
  // so subsequent corner drags never compound distortion (#4944).
  let patches: Record<string, Partial<DesignNode>>
  try {
    patches = quadTransformPatches(current, corners)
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
      detachEditor()
      emit()
      return
    }
    dragging = true
  }
  if (!editor.preview(patches)) {
    state = { ...current, error: editor.state.busy ? '当前无法预览变换' : undefined }
    emit()
    return
  }
  state = { ...current, corners, error: undefined }
  emit()
}

export function moveQuadCorner(
  editor: Editor,
  index: number,
  parentPoint: Point,
  options?: QuadTransformCornerOptions,
) {
  const current = live(editor)
  if (!current || index < 0 || index > 3 || !Number.isFinite(parentPoint.x) || !Number.isFinite(parentPoint.y)) return
  const singleCorner = typeof options === 'boolean'
    ? options
    : !!(options?.singleCorner || options?.metaKey || options?.ctrlKey)
  const corners = singleCorner
    ? movedQuadCorner(current.corners, index, parentPoint)
    : movedQuad(current.corners, index, parentPoint)
  applyQuadCorners(editor, current, corners)
}

export function moveQuadEdge(editor: Editor, index: number, parentPoint: Point) {
  const current = live(editor)
  if (!current || index < 0 || index > 3 || !Number.isFinite(parentPoint.x) || !Number.isFinite(parentPoint.y)) return
  const corners = movedQuadEdge(current.corners, index, parentPoint)
  applyQuadCorners(editor, current, corners)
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
  state = null
  detachEditor()
  if (owns) editor.cancel()
  emit()
}

/** Finish the visible session on Enter: commit the owned transaction once. */
export function endQuadTransform(editor: Editor) {
  dragging = false
  const owns = started && editor.interactionActive
  started = false
  state = null
  detachEditor()
  if (owns) editor.commit()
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
