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

/** Delete the currently selected on-canvas gradient stop when >= 3 stops remain. */
export function tryDeleteActiveGradientStop(editor: {
  sessionGeneration: number
  state: { page: string; doc: { nodes: Record<string, { locked?: boolean; fills: { id: string; stops?: unknown[] }[]; strokes: { paint: { id: string; stops?: unknown[] } }[] }> } }
  updateProperties: (ids: string[], mutate: (n: any) => void, label?: string) => void
}): boolean {
  const gEdit = gradientCanvasEdit()
  if (!gEdit || gEdit.session !== editor.sessionGeneration || gEdit.page !== editor.state.page || gEdit.selectedStop === undefined) return false
  const target = editor.state.doc.nodes[gEdit.nodeId]
  if (!target || target.locked) return false
  const paint = target.fills.find(f => f.id === gEdit.paintId) ?? target.strokes.find(s => s.paint.id === gEdit.paintId)?.paint
  if (!paint || !paint.stops || paint.stops.length <= 2 || gEdit.selectedStop >= paint.stops.length) return false
  const dropIndex = gEdit.selectedStop
  editor.updateProperties([gEdit.nodeId], draftNode => {
    const fp = draftNode.fills.find((f: { id: string }) => f.id === gEdit.paintId) ?? draftNode.strokes.find((s: { paint: { id: string } }) => s.paint.id === gEdit.paintId)?.paint
    if (fp?.stops && fp.stops.length > 2 && dropIndex < fp.stops.length) {
      fp.stops = fp.stops.filter((_: unknown, idx: number) => idx !== dropIndex)
    }
  }, '删除渐变色标')
  selectGradientCanvasStop(Math.max(0, dropIndex - 1))
  return true
}
