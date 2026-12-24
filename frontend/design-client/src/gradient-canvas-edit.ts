import { reconcilePaintRowBindings } from './paint-row-clipboard'

/** Canvas gradient handles follow an explicit fill-edit session.
 * Selecting a layer does not open the session. */
export type GradientCanvasEdit = {
  nodeId: string
  paintId: string
  session: number
  page: string
  selectedStop?: number
  selectedMeshPoint?: number
}

type EditorSlice = { sessionGeneration: number; state: { page: string } }

let current: GradientCanvasEdit | null = null
const listeners = new Set<() => void>()

export function gradientCanvasEdit(): GradientCanvasEdit | null {
  return current
}

export function subscribeGradientCanvasEdit(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function emit() {
  for (const listener of listeners) listener()
}

export function beginGradientCanvasEdit(editor: EditorSlice, nodeId: string, paintId: string, selectedStop?: number) {
  if (!nodeId || !paintId) return
  const same = current && current.nodeId === nodeId && current.paintId === paintId &&
    current.session === editor.sessionGeneration && current.page === editor.state.page
  const nextStop = selectedStop ?? (same ? current?.selectedStop : undefined)
  const nextMeshPoint = same ? current?.selectedMeshPoint : undefined
  if (same && current?.selectedStop === nextStop && current?.selectedMeshPoint === nextMeshPoint) return
  current = {
    nodeId, paintId, session: editor.sessionGeneration, page: editor.state.page,
    selectedStop: nextStop, selectedMeshPoint: nextMeshPoint,
  }
  emit()
}

export function selectGradientCanvasStop(index: number) {
  if (!current || !Number.isInteger(index) || index < 0 || current.selectedStop === index) return
  current = { ...current, selectedStop: index }
  emit()
}

export function selectGradientCanvasMeshPoint(index: number) {
  if (!current || !Number.isInteger(index) || index < 0 || current.selectedMeshPoint === index) return
  current = { ...current, selectedMeshPoint: index }
  emit()
}

export function endGradientCanvasEdit() {
  if (!current) return
  current = null
  emit()
}

export function gradientCanvasEditing(
  edit: GradientCanvasEdit | null, nodeId: string, paintId: string, session: number, page: string,
) {
  return !!edit && edit.nodeId === nodeId && edit.paintId === paintId && edit.session === session && edit.page === page
}

/** Consume Backspace/Delete while a canvas gradient stop is selected.
 * Deletes the active stop only when >= 3 stops remain; at the 2-stop minimum
 * (or for a stale/locked target) it owns the key as a safe no-op so the event
 * can never fall through to deleting the whole layer. */
export function tryDeleteActiveGradientStop(editor: {
  sessionGeneration: number
  state: { page: string; doc: { nodes: Record<string, { locked?: boolean; fills: { id: string; stops?: unknown[] }[]; strokes: { paint: { id: string; stops?: unknown[] } }[] }> } }
  updateProperties: (ids: string[], mutate: (n: any, document: any) => void, label?: string) => void
}): boolean {
  const gEdit = gradientCanvasEdit()
  if (!gEdit || gEdit.session !== editor.sessionGeneration || gEdit.page !== editor.state.page || gEdit.selectedStop === undefined) return false
  const target = editor.state.doc.nodes[gEdit.nodeId]
  if (!target || target.locked) return true
  const paint = target.fills.find(f => f.id === gEdit.paintId) ?? target.strokes.find(s => s.paint.id === gEdit.paintId)?.paint
  if (!paint || !paint.stops || paint.stops.length <= 2 || gEdit.selectedStop >= paint.stops.length) return true
  const dropIndex = gEdit.selectedStop
  editor.updateProperties([gEdit.nodeId], (draftNode: any, document: any) => {
    const fillIndex = draftNode.fills.findIndex((f: { id: string }) => f.id === gEdit.paintId)
    const field = fillIndex >= 0 ? 'fills' : 'strokes'
    const index = fillIndex >= 0 ? fillIndex : draftNode.strokes.findIndex((s: { paint: { id: string } }) => s.paint.id === gEdit.paintId)
    const fp = fillIndex >= 0 ? draftNode.fills[fillIndex] : draftNode.strokes[index]?.paint
    if (fp?.stops && fp.stops.length > 2 && dropIndex < fp.stops.length) {
      const previousStops = fp.stops
      fp.stops = fp.stops.filter((_: unknown, idx: number) => idx !== dropIndex)
      // Keep index-addressed stop bindings attached to their surviving stop.
      reconcilePaintRowBindings(draftNode, field, index, previousStops, document)
    }
  }, '删除渐变色标')
  selectGradientCanvasStop(Math.max(0, dropIndex - 1))
  return true
}
