import { useEffect, useMemo, useState } from 'react'
import { canvasDropFrame } from './canvas-drop'
import type { CanvasHandleTap, Pen } from './canvas-types'
import type { Editor, EditorState } from './engine'
import { canEnterOutlineEdit } from './figma-basic-ops'
import { interfacePreference, type UiMode } from './interface-preference'
import { apply, bounds, inverse, multiply, translate, worldMatrix } from './geometry'
import { identity, node, type DesignDocument, type DesignNode, type Matrix, type Point } from './model'
import { constrainToAngles, penAffordance, penHitsNetwork, PEN_HIT_PX } from './pen-geometry'
import { applyNewPenStyle, breakOpenPageMaskChain, creationToolStaysArmed } from './shape-creation'
import { sketchResumePath, reverseResumedPath, retainResumedPointRadii } from './sketch-path-commands'
import { kernelBounds } from './kernel/picking'

/** Invert a 2D affine matrix only when finite and non-singular; singular
 * transforms return null instead of throwing during render or pointer hit-tests (#6570). */
export function safeInverseMatrix(matrix: Matrix): Matrix | null {
  if (!matrix.every(Number.isFinite)) return null
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const inv = inverse(matrix)
  return inv.every(Number.isFinite) ? inv : null
}

/** The first plain endpoint tap is an offer, not an authored pen edit.
 * Selection, keyboard edits, drag and layout changes retain their own routes. */
export function useSketchPenResume(editor: Editor, state: Omit<EditorState, 'view'>, uiMode: UiMode) {
  const [tap, setTap] = useState<CanvasHandleTap | null>(null)
  const matches = (current: Omit<EditorState, 'view'>) => !!tap && current.tool === 'vector' &&
    current.selection.length === 1 && current.selection[0] === tap.id &&
    current.editingVertex === tap.handle && (current.editingVertices?.length ?? 0) <= 1 &&
    editor.sessionGeneration === tap.session && current.page === tap.page && current.version === tap.revision
  const draft = useMemo<Pen | null>(() => {
    if (uiMode !== 'sketch' || !tap || tap.kind !== 'vertex' || typeof tap.handle !== 'string' || !matches(state)) return null
    const path = sketchResumePath(state.doc.nodes[tap.id], tap.handle)
    return path ? { ...path, id: tap.id, session: tap.session, page: tap.page, resumeExisting: true } : null
  }, [uiMode, tap, state.tool, state.selection, state.editingVertex, state.editingVertices, state.version, state.doc, state.page, editor.sessionGeneration])
  useEffect(() => setTap(null), [uiMode, state.page, editor.sessionGeneration])
  return {
    draft,
    clear: () => setTap(null),
    arm: (next: CanvasHandleTap) => {
      if (uiMode !== 'sketch' || next.kind !== 'vertex' || typeof next.handle !== 'string' || next.alt || next.paired ||
          editor.state.editingVertex !== next.handle) return false
      setTap(next)
      return true
    },
    take: (event: { button: number; altKey: boolean; metaKey: boolean; ctrlKey: boolean }, background: boolean) => {
      setTap(null)
      return background && event.button === 0 && !event.altKey && !event.metaKey && !event.ctrlKey &&
        matches(editor.state) ? draft : null
    },
  }
}

export function resumePenAtBlank(draft: Pen | null, state: EditorState, point: Point, zoom: number): Pen | null {
  if (!draft?.id || state.tool !== 'vector') return null
  const target = state.doc.nodes[draft.id]
  if (!canEnterOutlineEdit(target, state.doc)) return null
  const matrix = worldMatrix(state.doc, draft.id)
  const inv = safeInverseMatrix(matrix)
  if (!inv) return null
  return penHitsNetwork(draft.network, apply(inv, point), PEN_HIT_PX / zoom, matrix) ? null : draft
}

/** Grow or shift the authored local box without moving existing world geometry. */
export function prepareCommittedPenNetwork(pen: Pen, document: DesignDocument, target: DesignNode, original: DesignNode) {
  const network = structuredClone(pen.network)
  if (pen.resumeReversed) reverseResumedPath(network)
  if (pen.resumeExisting) retainResumedPointRadii(document, target, original, network)
  const probe = node('vector', 0, 0, 1, 1)
  probe.network = structuredClone(network)
  const boundsNow = kernelBounds(probe) || bounds(network.vertices)
  const minX = Math.min(0, boundsNow.x), minY = Math.min(0, boundsNow.y)
  const maxX = Math.max(target.width, boundsNow.x + boundsNow.width), maxY = Math.max(target.height, boundsNow.y + boundsNow.height)
  const eps = 1e-6
  if (minX < -eps || minY < -eps || maxX > target.width + eps || maxY > target.height + eps) {
    const shift = { x: -minX, y: -minY }
    for (const vertex of network.vertices) { vertex.x += shift.x; vertex.y += shift.y }
    for (const edge of network.edges) for (const control of [edge.c1, edge.c2])
      if (control) { control.x += shift.x; control.y += shift.y }
    target.transform = multiply(target.transform, translate(minX, minY))
    target.width = Math.max(0.01, maxX - minX)
    target.height = Math.max(0.01, maxY - minY)
  }
  return network
}

export function penPresentation(pen: Pen | null, doc: DesignDocument, cursor: Point | null, shift: boolean, alt: boolean, zoom: number) {
  const penMatrix = pen?.id ? worldMatrix(doc, pen.id) : identity()
  const inv = pen?.id ? safeInverseMatrix(penMatrix) : identity()
  if (!inv) return { penMatrix, penLocalCursor: null, affordance: null }
  const penLocalCursor = pen && cursor ? (pen.id ? apply(inv, cursor) : cursor) : null
  const affordance = pen && penLocalCursor ? penAffordance(pen, shift && pen.last && cursor ? (() => {
    const from = pen.network.vertices.find(vertex => vertex.id === pen.last)
    return from ? apply(inv, constrainToAngles(apply(penMatrix, from), cursor)) : penLocalCursor
  })() : penLocalCursor, PEN_HIT_PX / zoom, alt, pen.id ? penMatrix : undefined) : null
  return { penMatrix, penLocalCursor, affordance }
}

/** Commit a pen draft atomically. Callers must clear the draft only inside
 * `onCommitted` so validation rejections (such as closing/branching a vector
 * with a stroke `widthProfile`) retain the full draft and notify the user (#6570). */
export function commitPenDraft(
  editor: Editor,
  p: Pen,
  mode: 'select' | 'deselect',
  uiMode: UiMode,
  onCommitted: () => void,
): 'committed' | 'rejected' | 'stale' {
  if (p.session !== editor.sessionGeneration || p.page !== editor.state.page) {
    onCommitted()
    return 'stale'
  }
  let created: string | undefined
  if (p.network.edges.length) {
    if (p.id) {
      const source = editor.state.doc.nodes[p.id]
      if (!source || !canEnterOutlineEdit(source, editor.state.doc)) {
        onCommitted()
        return 'stale'
      }
      if (!p.resumeExisting || p.undo?.length) {
        const result = editor.update([p.id], (n, document) => {
          n.kind = 'vector'
          n.network = prepareCommittedPenNetwork(p, document, n, source)
          delete n.vectorGeometry
          delete n.arc
          delete n.cornerRadius
        }, '编辑矢量网络')
        if (result?.status === 'rejected') {
          editor.notify(result.message, { key: 'operationFailedCanvasRetained', error: result.message })
          return 'rejected'
        }
      }
      created = p.id
    } else {
      const temp = node('vector', 0, 0, 1, 1)
      temp.network = p.network
      const b = kernelBounds(temp) || bounds(p.network.vertices)
      const g = structuredClone(p.network)
      g.vertices.forEach((v) => { v.x -= b.x; v.y -= b.y })
      g.edges.forEach((e) => {
        for (const c of [e.c1, e.c2]) if (c) { c.x -= b.x; c.y -= b.y }
      })
      const createdNode = node('vector', b.x, b.y, Math.max(b.width, 1), Math.max(b.height, 1))
      createdNode.network = g
      applyNewPenStyle(createdNode, !!p.closed, interfacePreference.getSnapshot().uiMode)
      const result = editor.change(`创建${createdNode.name}`, (document) => {
        document.nodes[createdNode.id] = createdNode
        const page = document.pages.find(page => page.id === editor.state.page)
        if (!page) return
        page.children.push(createdNode.id)
        const center = apply(createdNode.transform, { x: createdNode.width / 2, y: createdNode.height / 2 })
        const parent = canvasDropFrame(document, page.id, [createdNode.id], center)
        if (parent) {
          const parentInv = safeInverseMatrix(worldMatrix(document, parent))
          if (parentInv) {
            page.children.splice(page.children.indexOf(createdNode.id), 1)
            document.nodes[parent].children.push(createdNode.id)
            document.nodes[createdNode.id].transform = multiply(parentInv, createdNode.transform)
          } else {
            breakOpenPageMaskChain(document, page.children, createdNode)
          }
        } else breakOpenPageMaskChain(document, page.children, createdNode)
      }, [createdNode.id])
      if (result.status === 'rejected') {
        editor.notify(result.message, { key: 'operationFailedCanvasRetained', error: result.message })
        return 'rejected'
      }
      created = createdNode.id
    }
  }
  onCommitted()
  if (mode === 'deselect') editor.set({ tool: 'pen', selection: created && editor.state.doc.nodes[created] ? [created] : [], editingVertex: null, editingVertices: [], vectorEditLatched: !!(created && editor.state.doc.nodes[created]) })
  else if (creationToolStaysArmed('pen', uiMode)) editor.set({ tool: 'pen', ...(created ? {} : { editingVertex: null }) })
  else if (uiMode === 'figma' && p.closed && created) editor.set({ tool: 'vector', editingVertex: null, editingVertices: [] })
  else editor.set({ tool: 'select', ...(created ? {} : { editingVertex: null }) })
  return 'committed'
}
