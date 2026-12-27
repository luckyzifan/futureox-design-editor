import { rebaseNodeAnimations, rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { cloneValue } from './draft'
import type { CommittedEditReceipt, Editor } from './engine'
import { apply, inverse, multiply, tryInverse, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode, Matrix, Point } from './model'
import { translateProfessional } from './professional-dialog-messages'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import {
  movedQuad, movedQuadCorner, movedQuadEdge, projectUnit, quadAffine, quadTransformPatch,
  unitQuadHomography, type Quad,
} from './quad-transform'
import { repeatAfterLocalTransform } from './repeat-transforms'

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
  initialAnimations?: DesignDocument['animations']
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
let committedReceipt: CommittedEditReceipt | null = null
let applyingSessionChange = false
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
    committedReceipt = null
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

function hasLockedDescendant(doc: DesignDocument, rootId: string): boolean {
  const root = doc.nodes[rootId]
  if (!root?.children.length || root.instance) return false
  const seen = new Set<string>([rootId])
  const stack = [...root.children]
  while (stack.length) {
    const id = stack.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const child = doc.nodes[id]
    if (!child) continue
    if (child.locked) return true
    if (child.children.length) stack.push(...child.children)
  }
  return false
}

function applyNodePatch(node: DesignNode, patch: Partial<DesignNode>): void {
  const record = node as unknown as Record<string, unknown>
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete record[key]
    else record[key] = cloneValue(value)
  }
}

function hasTrackedAnimation(doc: DesignDocument, nodeId: string): boolean {
  return !!doc.animations?.some(clip => clip.tracks.some(track => track.nodeId === nodeId))
}

function normalizePerspectiveAnimationOrientation(
  draft: DesignDocument,
  previous: DesignNode,
  next: DesignNode,
): void {
  if (!draft.animations?.length) return
  const [a, b, c, d] = previous.transform
  const hasLinearTransform =
    Math.abs(a - 1) > 1e-9 || Math.abs(b) > 1e-9 || Math.abs(c) > 1e-9 || Math.abs(d - 1) > 1e-9
  const invLinear = hasLinearTransform ? tryInverse([a, b, c, d, 0, 0]) : null
  for (const clip of draft.animations) {
    for (const track of clip.tracks) {
      if (track.nodeId !== next.id) continue
      const adjust = (keyframes: typeof track.keyframes | undefined) => {
        if (!keyframes?.length || !invLinear) return
        for (const kf of keyframes) {
          const normalized = multiply(kf.value.transform, invLinear)
          if (normalized.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7)) {
            kf.value.transform = normalized
          }
        }
      }
      adjust(track.keyframes)
      adjust(track.authoredKeyframes)
    }
  }
}

/** Sketch `Layer > Transform` (⌃⌘T). The handles start at the selected
 * layer(s) authored corners; the first drag begins one isolated history transaction. */
export function requestQuadTransform(editor: Editor): boolean {
  const rawSelected = [...new Set(editor.state.selection)]
  if (!rawSelected.length || editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return false
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  // Reject missing, protected, or locked explicit targets atomically before deduplicating
  // so mixed locked+unlocked selections never silently drop the locked layer.
  for (const id of rawSelected) {
    const node = doc.nodes[id]
    if (!node || node.locked || isEffectivelyLocked(doc, id, parents) ||
        protectedNodeReason(doc, id, protectedScope) !== null) return false
  }
  // Deduplicate descendants covered by a selected ancestor so parent+child dual
  // selection transforms only the top ancestor instead of compounding M^2 (#7300).
  const selected = [...new Set(editor.topSelection(true))]
  if (!selected.length) return false
  for (const id of selected) {
    const node = doc.nodes[id]
    if (!node || !node.visible || node.kind === 'slice' || node.kind === 'section' ||
        node.instanceOrigin || node.locked) return false
    if (isEffectivelyLocked(doc, id, parents) || protectedNodeReason(doc, id, protectedScope) !== null) return false
    if (hasLockedDescendant(doc, id)) return false
    const parentId = parents.get(id)
    const parent = parentId ? doc.nodes[parentId] : undefined
    // Auto-layout / Stack flow children are positioned by layout, not arbitrary skew matrices.
    if (parent?.layout && parent.layout.mode !== 'none' && !node.sizing?.absolute) return false
  }
  const initialAnimations = selected.some(id => hasTrackedAnimation(doc, id))
    ? cloneValue(doc.animations)
    : undefined
  try {
    if (selected.length === 1) {
      const id = selected[0]
      const parent = parents.get(id)
      const parentMatrix = parent && doc.nodes[parent] ? worldMatrix(doc, parent, parents) : IDENTITY
      const toParent = inverse(parentMatrix)
      const corners = nodeCorners(doc, id, toParent, parents)
      const e1x = corners[1].x - corners[0].x, e1y = corners[1].y - corners[0].y
      const e2x = corners[3].x - corners[0].x, e2y = corners[3].y - corners[0].y
      if (![e1x, e1y, e2x, e2y].every(Number.isFinite) || Math.abs(e1x * e2y - e1y * e2x) <= 1e-7) {
        return false
      }
      const initialNode = structuredClone(doc.nodes[id])
      state = {
        id, session: editor.sessionGeneration, document: doc.id, page: editor.state.page,
        parentMatrix, toParent, corners, initialCorners: corners,
        entries: [{ id, initialNode, corners, fromSession: IDENTITY }],
        initialNode,
        ...(initialAnimations ? { initialAnimations } : {}),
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
      const unionWidth = initialCorners[1].x - initialCorners[0].x
      const unionHeight = initialCorners[2].y - initialCorners[0].y
      if (!Number.isFinite(unionWidth) || !Number.isFinite(unionHeight) || !(unionWidth > 1e-6) || !(unionHeight > 1e-6)) {
        return false
      }
      state = {
        id: selected[0], session: editor.sessionGeneration, document: doc.id, page: editor.state.page,
        parentMatrix, toParent, corners: initialCorners, initialCorners, entries,
        initialNode: entries[0].initialNode,
        ...(initialAnimations ? { initialAnimations } : {}),
      }
    }
  } catch (error) {
    void error
    return false
  }
  dragging = false
  started = false
  committedReceipt = null
  detachEditor()
  editorUnsub = editor.subscribe(() => {
    if (!state || applyingSessionChange) { if (!state) detachEditor(); return }
    const stale = state.session !== editor.sessionGeneration ||
      state.document !== editor.state.doc.id ||
      state.page !== editor.state.page ||
      !state.entries.every(entry => !!editor.state.doc.nodes[entry.id]) ||
      (committedReceipt !== null && editor.state.version !== committedReceipt.revision)
    if (stale || (started && !committedReceipt && !editor.interactionActive)) {
      cancelQuadTransform(editor)
    }
  })
  emit()
  return true
}

// Both preview and commit start from the session's original pivot, even
// when the perspective path re-anchors a newly converted vector.
function entryPatch(node: DesignNode, corners: Quad) {
  const patch = quadTransformPatch(node, corners)
  if (node.repeat && patch.transform) {
    patch.repeat = repeatAfterLocalTransform(node.transform, patch.transform, node.repeat)
  }
  return patch
}

function quadTransformPatches(current: QuadTransformState, corners: Quad): Record<string, Partial<DesignNode>> {
  if (current.entries.length === 1) {
    const entry = current.entries[0]
    return { [entry.id]: entryPatch(entry.initialNode, corners) }
  }
  const origin = current.initialCorners[0]
  const width = current.initialCorners[1].x - origin.x
  const height = current.initialCorners[2].y - origin.y
  if (!(width > 0) || !(height > 0)) {
    throw new Error(translateProfessional('变换角点无效', interfacePreference.getSnapshot().locale))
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
    patches[entry.id] = entryPatch(entry.initialNode, mapped)
  }
  return patches
}

function applyQuadDraft(
  draft: DesignDocument,
  current: QuadTransformState,
  patches: Record<string, Partial<DesignNode>>,
  resetFromInitial: boolean,
): void {
  if (resetFromInitial && current.initialAnimations) {
    draft.animations = cloneValue(current.initialAnimations)
  }
  for (const entry of current.entries) {
    const patch = patches[entry.id]
    if (!draft.nodes[entry.id] || !patch) continue
    if (resetFromInitial) draft.nodes[entry.id] = cloneValue(entry.initialNode)
    const node = draft.nodes[entry.id]
    applyNodePatch(node, patch)
    if (patch.kind === 'vector') {
      rebaseNodeLocalGeometryAnimations(draft, entry.initialNode, node)
      normalizePerspectiveAnimationOrientation(draft, entry.initialNode, node)
    } else {
      const invBefore = tryInverse(entry.initialNode.transform)
      const rebase: Matrix = invBefore
        ? multiply(node.transform, invBefore)
        : [1, 0, 0, 1, node.transform[4] - entry.initialNode.transform[4], node.transform[5] - entry.initialNode.transform[5]]
      rebaseNodeAnimations(draft, [entry.id], rebase)
    }
  }
}

function editableSession(editor: Editor) {
  const current = live(editor)
  if (current && (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page))) {
    cancelQuadTransform(editor)
    return null
  }
  return current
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
  // When perspective changes a tracked animated primitive's `kind` to `'vector'`,
  // `editor.preview` cannot update `doc.animations` simultaneously. Use an
  // amendable single history receipt so live preview and Enter commit stay 100%
  // consistent while Esc rolls back atomically via `rollbackCommittedEdit` (#7490).
  const needsAnimatedDocumentEdit =
    committedReceipt !== null ||
    current.entries.some(entry => {
      const nextKind = patches[entry.id]?.kind
      return nextKind !== undefined &&
        nextKind !== entry.initialNode.kind &&
        hasTrackedAnimation(editor.state.doc, entry.id)
    })
  if (needsAnimatedDocumentEdit) {
    if (editor.state.busy) return
    applyingSessionChange = true
    try {
      if (started && !committedReceipt && editor.interactionActive) {
        const commitRes = editor.commit()
        if (commitRes?.status === 'rejected') {
          state = { ...current, error: commitRes.message || editor.state.message || '当前无法预览变换' }
          emit()
          return
        }
        const nextCommitReceipt = commitRes ? editor.committedEditReceipt(commitRes) : null
        if (nextCommitReceipt) committedReceipt = nextCommitReceipt
      }
      if (editor.interactionActive) return
      const res = editor.change(
        '四角变换',
        draft => applyQuadDraft(draft, current, patches, true),
        undefined,
        undefined,
        'user',
        'other',
        undefined,
        committedReceipt ?? false,
      )
      if (!res || res.status === 'rejected') {
        state = { ...current, error: (res && typeof res === 'object' ? res.message : undefined) || editor.state.message || '当前无法预览变换' }
        emit()
        return
      }
      const nextReceipt = editor.committedEditReceipt(res)
      if (nextReceipt) committedReceipt = nextReceipt
      started = true
      dragging = true
      state = { ...current, corners, error: undefined }
      emit()
    } finally {
      applyingSessionChange = false
    }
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
      committedReceipt = null
      detachEditor()
      emit()
      return
    }
    dragging = true
  }
  if (!editor.preview(patches)) {
    state = { ...current, error: editor.state.busy ? '当前无法预览变换' : (editor.state.message || '当前无法预览变换') }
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
  const current = editableSession(editor)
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
  const current = editableSession(editor)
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
  const receipt = committedReceipt
  const ownsPreview = started && !receipt && editor.interactionActive
  started = false
  committedReceipt = null
  state = null
  detachEditor()
  if (receipt) editor.rollbackCommittedEdit(receipt)
  else if (ownsPreview) editor.cancel()
  emit()
}

/** Finish the visible session on Enter: commit the owned transaction once. */
export function endQuadTransform(editor: Editor) {
  const current = editableSession(editor)
  if (!current) return
  if (editor.state.busy) {
    state = { ...current, error: translateProfessional('当前无法预览变换', interfacePreference.getSnapshot().locale) }
    emit()
    return
  }
  dragging = false
  const receipt = committedReceipt
  const ownsPreview = started && !receipt && editor.interactionActive
  if (ownsPreview) {
    const needsPostRebase = current.entries.some(entry => hasTrackedAnimation(editor.state.doc, entry.id))
    if (needsPostRebase) {
      let patches: Record<string, Partial<DesignNode>> | undefined
      try {
        patches = quadTransformPatches(current, current.corners)
      } catch {
        patches = undefined
      }
      if (patches) {
        const finalPatches = patches
        applyingSessionChange = true
        let commitRes: ReturnType<Editor['commit']>
        let commitReceipt: CommittedEditReceipt | null = null
        try {
          commitRes = editor.commit()
          commitReceipt = (commitRes ? editor.committedEditReceipt(commitRes) : null) ?? null
        } finally {
          applyingSessionChange = false
        }
        if (commitRes?.status === 'rejected') {
          state = { ...current, error: commitRes.message || editor.state.message || '当前无法预览变换' }
          emit()
          return
        }
        if (commitRes?.status === 'committed') {
          applyingSessionChange = true
          try {
            editor.change(
              '四角变换',
              draft => applyQuadDraft(draft, current, finalPatches, true),
              undefined,
              undefined,
              'user',
              'other',
              undefined,
              commitReceipt ?? true,
            )
          } finally {
            applyingSessionChange = false
          }
        }
        started = false
        committedReceipt = null
        state = null
        detachEditor()
        emit()
        return
      }
    }
    started = false
    committedReceipt = null
    state = null
    detachEditor()
    editor.commit()
    emit()
    return
  }
  started = false
  committedReceipt = null
  state = null
  detachEditor()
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
