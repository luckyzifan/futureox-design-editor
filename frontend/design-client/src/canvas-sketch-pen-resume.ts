import { useEffect, useMemo, useState } from 'react'
import type { CanvasHandleTap, Pen } from './canvas-types'
import type { Editor, EditorState } from './engine'
import type { UiMode } from './interface-preference'
import { apply, bounds, inverse, multiply, translate, worldMatrix } from './geometry'
import { identity, node, type DesignDocument, type DesignNode, type Point } from './model'
import { constrainToAngles, penAffordance, penHitsNetwork, PEN_HIT_PX } from './pen-geometry'
import { sketchResumePath, reverseResumedPath, retainResumedPointRadii } from './sketch-path-commands'
import { kernelBounds } from './kernel/picking'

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
  if (!draft?.id || state.tool !== 'vector' || !state.doc.nodes[draft.id]) return null
  const matrix = worldMatrix(state.doc, draft.id)
  if (Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]) < 1e-12) return null
  return penHitsNetwork(draft.network, apply(inverse(matrix), point), PEN_HIT_PX / zoom) ? null : draft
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
  const penLocalCursor = pen && cursor ? (pen.id ? apply(inverse(penMatrix), cursor) : cursor) : null
  const affordance = pen && penLocalCursor ? penAffordance(pen, shift && pen.last ? (() => {
    const from = pen.network.vertices.find(vertex => vertex.id === pen.last)
    return from ? apply(inverse(penMatrix), constrainToAngles(apply(penMatrix, from), cursor!)) : penLocalCursor
  })() : penLocalCursor, PEN_HIT_PX / zoom, alt) : null
  return { penMatrix, penLocalCursor, affordance }
}
