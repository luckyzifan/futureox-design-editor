import { reconcilePaintRowBindings } from './paint-row-clipboard'
import type { Editor } from './engine'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument } from './model'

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
 * on an unlocked writable target it owns the key as a safe no-op so the event
 * can never fall through to deleting the whole layer. */
export function tryDeleteActiveGradientStop(editor: {
  sessionGeneration: number
  readOnly?: boolean
  parentMap?: (doc?: DesignDocument) => ReturnType<Editor['parentMap']>
  state: { page: string; version?: number; doc: { pages?: unknown; nodes: Record<string, { locked?: boolean; fills: { id: string; stops?: unknown[] }[]; strokes: { paint: { id: string; stops?: unknown[] } }[] }> } }
  update?: (ids: string[], mutate: (n: any, document: any) => void, label?: string) => void
  updateProperties: (ids: string[], mutate: (n: any, document: any) => void, label?: string) => void
}): boolean {
  const gEdit = gradientCanvasEdit()
  if (!gEdit || gEdit.session !== editor.sessionGeneration || gEdit.page !== editor.state.page || gEdit.selectedStop === undefined) return false
  if (editor.readOnly) return false
  const target = editor.state.doc.nodes[gEdit.nodeId]
  if (!target) return false
  const locked = editor.state.doc.pages
    ? isEffectivelyLocked(editor.state.doc as DesignDocument, gEdit.nodeId, editor.parentMap?.(editor.state.doc as DesignDocument))
    : !!target.locked
  if (locked) return false
  const paint = target.fills.find(f => f.id === gEdit.paintId) ?? target.strokes.find(s => s.paint.id === gEdit.paintId)?.paint
  if (!paint || !paint.stops || paint.stops.length <= 2 || gEdit.selectedStop >= paint.stops.length) return true
  const dropIndex = gEdit.selectedStop
  const versionBefore = editor.state.version
  const apply = editor.update ?? editor.updateProperties
  apply.call(editor, [gEdit.nodeId], (draftNode: any, document: any) => {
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
  if (versionBefore !== undefined && editor.state.version === versionBefore) return false
  selectGradientCanvasStop(Math.max(0, dropIndex - 1))
  return true
}

/** Handle canvas-focused gradient stop keys: Tab cycles, arrows nudge, and
 * Shift+arrows use a coarse step. Returns true when the key was consumed. */
export function handleGradientCanvasKey(editor: Editor, event: { key: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey) return false
  const edit = gradientCanvasEdit()
  if (!edit || edit.session !== editor.sessionGeneration || edit.page !== editor.state.page) return false
  if (editor.state.selection.length !== 1 || editor.state.selection[0] !== edit.nodeId) return false
  const node = editor.state.doc.nodes[edit.nodeId]
  if (!node || isEffectivelyLocked(editor.state.doc, edit.nodeId, editor.parentMap(editor.state.doc))) return false
  const isStroke = node.strokes.some(stroke => stroke.paint.id === edit.paintId)
  const field = isStroke ? 'strokes' : 'fills'
  const paintIndex = isStroke
    ? node.strokes.findIndex(stroke => stroke.paint.id === edit.paintId)
    : node.fills.findIndex(fill => fill.id === edit.paintId)
  const target = isStroke ? node.strokes[paintIndex]?.paint : node.fills[paintIndex]
  if (paintIndex < 0 || !target?.stops?.length) return false
  const count = target.stops.length
  const selected = Math.max(0, Math.min(count - 1, edit.selectedStop ?? 0))
  if (event.key === 'Tab') {
    const next = (selected + (event.shiftKey ? count - 1 : 1)) % count
    selectGradientCanvasStop(next)
    return true
  }
  if (editor.readOnly) return false
  if (event.key === 'Backspace' || event.key === 'Delete') {
    if (count <= 2) return true
    const dropIndex = selected
    const versionBefore = editor.state.version
    editor.update([edit.nodeId], (draftNode, document) => {
      const fieldIndex = field === 'strokes'
        ? draftNode.strokes.findIndex(stroke => stroke.paint.id === edit.paintId)
        : draftNode.fills.findIndex(fill => fill.id === edit.paintId)
      const paint = field === 'strokes' ? draftNode.strokes[fieldIndex]?.paint : draftNode.fills[fieldIndex]
      if (!paint?.stops || paint.stops.length <= 2 || dropIndex >= paint.stops.length) return
      const previous = paint.stops
      paint.stops = paint.stops.filter((_, index) => index !== dropIndex)
      reconcilePaintRowBindings(draftNode, field, fieldIndex, previous, document)
    }, '删除渐变色标')
    if (editor.state.version === versionBefore) return false
    selectGradientCanvasStop(Math.max(0, dropIndex - 1))
    return true
  }
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return false
  const delta = (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 0.1 : 0.01)
  const ordered = [...target.stops].sort((a, b) => a.offset - b.offset)
  const position = ordered.indexOf(target.stops[selected])
  const current = ordered[position]
  if (!current) return true
  const lower = ordered[position - 1]?.offset ?? 0
  const upper = ordered[position + 1]?.offset ?? 1
  const offset = Math.max(lower, Math.min(upper, Math.round((current.offset + delta) * 10000) / 10000))
  if (offset === current.offset) return true
  let nextIndex = selected
  const versionBefore = editor.state.version
  editor.update([edit.nodeId], (draftNode, document) => {
    const fieldIndex = field === 'strokes'
      ? draftNode.strokes.findIndex(stroke => stroke.paint.id === edit.paintId)
      : draftNode.fills.findIndex(fill => fill.id === edit.paintId)
    const paint = field === 'strokes' ? draftNode.strokes[fieldIndex]?.paint : draftNode.fills[fieldIndex]
    const stop = paint?.stops?.[selected]
    if (!paint || fieldIndex < 0 || !stop) return
    const previous = paint.stops
    stop.offset = offset
    paint.stops.sort((a, b) => a.offset - b.offset)
    nextIndex = Math.max(0, paint.stops.indexOf(stop))
    reconcilePaintRowBindings(draftNode, field, fieldIndex, previous, document)
  }, '调整渐变色标位置')
  if (editor.state.version === versionBefore) return false
  selectGradientCanvasStop(nextIndex)
  return true
}
