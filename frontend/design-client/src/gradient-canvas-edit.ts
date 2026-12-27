import { cloneValue } from './draft'
import { allParents } from './geometry'
import { applyGradientStops } from './gradient-paint-editing'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { reconcilePaintRowBindings } from './paint-row-clipboard'
import type { Editor } from './engine'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode, Paint } from './model'
import { isPaintOverrideDisabled } from './node-edit-guards'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { detachSharedStyleFieldInDraft } from './shared-style-apply'

const DELETE_GRADIENT_STOP_LABEL: Record<InterfaceLocale, string> = {
  'zh-CN': '删除渐变色标',
  en: 'Delete gradient stop',
}

const MOVE_GRADIENT_STOP_LABEL: Record<InterfaceLocale, string> = {
  'zh-CN': '调整渐变色标位置',
  en: 'Adjust gradient stop position',
}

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

type EditorSlice = {
  sessionGeneration: number
  readOnly?: boolean
  interactionActive?: boolean
  parentMap?: (doc?: DesignDocument) => ReturnType<Editor['parentMap']>
  state: { page: string; busy?: boolean; doc?: { pages?: unknown; nodes: Record<string, unknown> } }
}

const STOP_GRADIENT_KINDS = new Set(['linear', 'radial', 'angular', 'diamond'])

function isStopGradientPaint(paint: { kind?: string; stops?: unknown[] } | undefined): paint is { kind?: string; stops: unknown[] } {
  return !!paint && Array.isArray(paint.stops) && paint.stops.length > 0 &&
    (paint.kind === undefined || STOP_GRADIENT_KINDS.has(paint.kind))
}

function isProtectedGradientTarget(
  editor: {
    parentMap?: (doc?: DesignDocument) => ReturnType<Editor['parentMap']>
    state: { page: string; doc?: { pages?: unknown } }
  },
  nodeId: string,
): boolean {
  const doc = editor.state.doc
  if (!doc || !Array.isArray(doc.pages)) return false
  const full = doc as DesignDocument
  if (isProtectedPage(full, editor.state.page)) return true
  const parents = editor.parentMap?.(full)
  return protectedNodeReason(full, nodeId, createProtectedNodeScope(full, parents)) !== null
}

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

function isGradientTargetBlocked(
  editor: EditorSlice,
  nodeId: string,
  paintId: string,
): boolean {
  if (editor.readOnly || editor.interactionActive || editor.state.busy) return true
  if (isProtectedGradientTarget(editor, nodeId)) return true
  const doc = editor.state.doc
  if (!doc) return false
  const rawNode = doc.nodes[nodeId] as
    | {
        visible?: boolean
        locked?: boolean
        fills?: { id: string }[]
        strokes?: { paint: { id: string } }[]
      }
    | undefined
  if (!rawNode) return true
  if (Array.isArray(doc.pages)) {
    const full = doc as DesignDocument
    const parents = editor.parentMap?.(full) ?? allParents(full)
    if (isEffectivelyLocked(full, nodeId, parents) || isEffectivelyHidden(full, nodeId, parents)) return true
    const target = full.nodes[nodeId]
    if (!target) return true
    const isStroke = !target.fills.some(f => f.id === paintId) && target.strokes.some(s => s.paint.id === paintId)
    if (isPaintOverrideDisabled(full, nodeId, parents, isStroke ? 'strokes' : 'fills')) return true
    return false
  }
  return !!rawNode.locked || rawNode.visible === false
}

export function beginGradientCanvasEdit(editor: EditorSlice, nodeId: string, paintId: string, selectedStop?: number) {
  if (!nodeId || !paintId) return
  if (isGradientTargetBlocked(editor, nodeId, paintId)) return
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

type GradientStyleField = 'fills' | 'strokes'

function prepareGradientStyleForEdit(
  draftNode: DesignNode,
  field: GradientStyleField,
  paintId: string,
  document: DesignDocument | undefined,
): void {
  const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
  if (!sketch || draftNode.instance || draftNode.instanceOrigin || (field === 'strokes' && draftNode.styleRefs?.strokes)) {
    if (draftNode.styleRefs?.[field]) detachSharedStyleFieldInDraft(draftNode, field, document)
    return
  }
  const fillStyleId = draftNode.styleRefs?.fills
  if (!fillStyleId || draftNode.sketchLayerStyleOverridden) return
  const hasPaint = field === 'strokes'
    ? draftNode.strokes.some(stroke => stroke.paint.id === paintId)
    : draftNode.fills.some(fill => fill.id === paintId)
  if (hasPaint) return
  const style = document?.designSystem?.styles[fillStyleId]
  if (style?.kind !== 'paint') return
  if (Array.isArray(style.value)) draftNode.fills = cloneValue(style.value as Paint[])
  if (style.strokes?.length && !draftNode.styleRefs?.strokes) draftNode.strokes = cloneValue(style.strokes)
  if (style.effects?.length && !draftNode.styleRefs?.effects) draftNode.effects = cloneValue(style.effects)
}

function markSketchGradientOverride(
  draftNode: DesignNode,
  field: GradientStyleField,
  document: DesignDocument | undefined,
): void {
  if (interfacePreference.getSnapshot().uiMode !== 'sketch') return
  if (draftNode.instance || draftNode.instanceOrigin || !draftNode.styleRefs?.fills) return
  if (field === 'strokes' && draftNode.styleRefs.strokes) return
  draftNode.sketchLayerStyleOverridden = true
  if (document && document.schemaVersion < 26) document.schemaVersion = 26
}

function writeGradientStops(
  draftNode: DesignNode,
  field: GradientStyleField,
  fieldIndex: number,
  nextStops: Paint['stops'],
  document: DesignDocument | undefined,
): void {
  const currentPaint = field === 'strokes' ? draftNode.strokes[fieldIndex].paint : draftNode.fills[fieldIndex]
  const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
  const updated = applyGradientStops(currentPaint, nextStops, sketch || currentPaint.colorInterpolation === 'rgb')
  if (updated.colorInterpolation === undefined) delete updated.colorInterpolation
  else if (document && document.schemaVersion < 38) document.schemaVersion = 38
  if (updated.color === undefined) delete (updated as Partial<Paint>).color
  if (field === 'strokes') draftNode.strokes[fieldIndex].paint = updated
  else draftNode.fills[fieldIndex] = updated
}

/** Consume Backspace/Delete while a canvas gradient stop is selected.
 * Deletes the active stop only when >= 3 stops remain; at the 2-stop minimum
 * on an unlocked writable target it owns the key as a safe no-op so the event
 * can never fall through to deleting the whole layer. */
export function tryDeleteActiveGradientStop(editor: {
  sessionGeneration: number
  readOnly?: boolean
  interactionActive?: boolean
  parentMap?: (doc?: DesignDocument) => ReturnType<Editor['parentMap']>
  state: {
    page: string
    version?: number
    busy?: boolean
    selection?: readonly string[]
    doc: {
      pages?: unknown
      nodes: Record<
        string,
        {
          visible?: boolean
          locked?: boolean
          fills: { id: string; kind?: string; stops?: unknown[] }[]
          strokes: { paint: { id: string; kind?: string; stops?: unknown[] } }[]
        }
      >
    }
  }
  update?: (ids: string[], mutate: (n: any, document: any) => void, label?: string) => void
  updateProperties: (ids: string[], mutate: (n: any, document: any) => void, label?: string) => void
}): boolean {
  const gEdit = gradientCanvasEdit()
  if (!gEdit || gEdit.session !== editor.sessionGeneration || gEdit.page !== editor.state.page || gEdit.selectedStop === undefined) return false
  if (editor.readOnly || editor.interactionActive || editor.state.busy) return false
  if (editor.state.selection && (editor.state.selection.length !== 1 || editor.state.selection[0] !== gEdit.nodeId)) return false
  const target = editor.state.doc.nodes[gEdit.nodeId]
  if (!target) {
    endGradientCanvasEdit()
    return false
  }
  if (isProtectedGradientTarget(editor, gEdit.nodeId)) {
    endGradientCanvasEdit()
    return false
  }
  const hasPages = Array.isArray(editor.state.doc.pages)
  const fullDoc = hasPages ? (editor.state.doc as DesignDocument) : undefined
  const parents = fullDoc ? (editor.parentMap?.(fullDoc) ?? allParents(fullDoc)) : undefined
  const hidden = fullDoc && parents
    ? isEffectivelyHidden(fullDoc, gEdit.nodeId, parents)
    : target.visible === false
  if (hidden) {
    endGradientCanvasEdit()
    return false
  }
  const locked = fullDoc && parents
    ? isEffectivelyLocked(fullDoc, gEdit.nodeId, parents)
    : !!target.locked
  if (locked) return false
  const isStroke = !target.fills.some(f => f.id === gEdit.paintId) && target.strokes.some(s => s.paint.id === gEdit.paintId)
  const resolvedField: GradientStyleField = isStroke ? 'strokes' : 'fills'
  if (fullDoc && parents && isPaintOverrideDisabled(fullDoc, gEdit.nodeId, parents, resolvedField)) {
    return false
  }
  const paint = isStroke
    ? target.strokes.find(s => s.paint.id === gEdit.paintId)?.paint
    : target.fills.find(f => f.id === gEdit.paintId)
  if (!isStopGradientPaint(paint)) {
    endGradientCanvasEdit()
    return false
  }
  if (paint.stops.length <= 2 || gEdit.selectedStop >= paint.stops.length) return true
  const dropIndex = gEdit.selectedStop
  const versionBefore = editor.state.version
  const apply = editor.update ?? editor.updateProperties
  const locale = interfacePreference.getSnapshot().locale
  apply.call(editor, [gEdit.nodeId], (draftNode: DesignNode, document: DesignDocument | undefined) => {
    prepareGradientStyleForEdit(draftNode, resolvedField, gEdit.paintId, document)
    const index = resolvedField === 'strokes'
      ? draftNode.strokes.findIndex(s => s.paint.id === gEdit.paintId)
      : draftNode.fills.findIndex(f => f.id === gEdit.paintId)
    const fp = resolvedField === 'strokes' ? draftNode.strokes[index]?.paint : draftNode.fills[index]
    if (index >= 0 && fp?.stops && fp.stops.length > 2 && dropIndex < fp.stops.length) {
      const previousStops = [...fp.stops]
      const nextStops = fp.stops.filter((_, idx) => idx !== dropIndex)
      writeGradientStops(draftNode, resolvedField, index, nextStops, document)
      // Keep index-addressed stop bindings attached to their surviving stop.
      reconcilePaintRowBindings(draftNode, resolvedField, index, previousStops, document)
      markSketchGradientOverride(draftNode, resolvedField, document)
    }
  }, DELETE_GRADIENT_STOP_LABEL[locale])
  if (versionBefore !== undefined && editor.state.version === versionBefore) return false
  selectGradientCanvasStop(Math.max(0, dropIndex - 1))
  return true
}

/** Handle canvas-focused gradient stop keys: Tab cycles, arrows nudge, and
 * Shift+arrows use a coarse step. Returns true when the key was consumed. */
export function handleGradientCanvasKey(editor: Editor, event: { key: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey) return false
  if (editor.readOnly || editor.interactionActive || editor.state.busy) return false
  const edit = gradientCanvasEdit()
  if (!edit || edit.session !== editor.sessionGeneration || edit.page !== editor.state.page) return false
  if (editor.state.selection.length !== 1 || editor.state.selection[0] !== edit.nodeId) return false
  const node = editor.state.doc.nodes[edit.nodeId]
  if (!node) {
    endGradientCanvasEdit()
    return false
  }
  if (isProtectedGradientTarget(editor, edit.nodeId)) {
    endGradientCanvasEdit()
    return false
  }
  const parents = editor.parentMap(editor.state.doc)
  if (isEffectivelyHidden(editor.state.doc, edit.nodeId, parents)) {
    endGradientCanvasEdit()
    return false
  }
  if (isEffectivelyLocked(editor.state.doc, edit.nodeId, parents)) return false
  const isStroke = !node.fills.some(fill => fill.id === edit.paintId) && node.strokes.some(stroke => stroke.paint.id === edit.paintId)
  const field: GradientStyleField = isStroke ? 'strokes' : 'fills'
  if (isPaintOverrideDisabled(editor.state.doc, edit.nodeId, parents, field)) return false
  const paintIndex = isStroke
    ? node.strokes.findIndex(stroke => stroke.paint.id === edit.paintId)
    : node.fills.findIndex(fill => fill.id === edit.paintId)
  const target = isStroke ? node.strokes[paintIndex]?.paint : node.fills[paintIndex]
  if (paintIndex < 0 || !isStopGradientPaint(target)) {
    if (paintIndex < 0 || (target?.kind !== 'mesh' && target?.kind !== 'image' && target?.kind !== 'pattern')) {
      endGradientCanvasEdit()
    }
    return false
  }
  const count = target.stops.length
  const selected = Math.max(0, Math.min(count - 1, edit.selectedStop ?? 0))
  if (event.key === 'Tab') {
    const next = (selected + (event.shiftKey ? count - 1 : 1)) % count
    selectGradientCanvasStop(next)
    return true
  }
  const locale = interfacePreference.getSnapshot().locale
  if (event.key === 'Backspace' || event.key === 'Delete') {
    if (count <= 2) return true
    const dropIndex = selected
    const versionBefore = editor.state.version
    editor.update([edit.nodeId], (draftNode, document) => {
      prepareGradientStyleForEdit(draftNode, field, edit.paintId, document)
      const fieldIndex = field === 'strokes'
        ? draftNode.strokes.findIndex(stroke => stroke.paint.id === edit.paintId)
        : draftNode.fills.findIndex(fill => fill.id === edit.paintId)
      const paint = field === 'strokes' ? draftNode.strokes[fieldIndex]?.paint : draftNode.fills[fieldIndex]
      if (fieldIndex < 0 || !paint?.stops || paint.stops.length <= 2 || dropIndex >= paint.stops.length) return
      const previous = [...paint.stops]
      const nextStops = paint.stops.filter((_, index) => index !== dropIndex)
      writeGradientStops(draftNode, field, fieldIndex, nextStops, document)
      reconcilePaintRowBindings(draftNode, field, fieldIndex, previous, document)
      markSketchGradientOverride(draftNode, field, document)
    }, DELETE_GRADIENT_STOP_LABEL[locale])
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
    prepareGradientStyleForEdit(draftNode, field, edit.paintId, document)
    const fieldIndex = field === 'strokes'
      ? draftNode.strokes.findIndex(stroke => stroke.paint.id === edit.paintId)
      : draftNode.fills.findIndex(fill => fill.id === edit.paintId)
    const paint = field === 'strokes' ? draftNode.strokes[fieldIndex]?.paint : draftNode.fills[fieldIndex]
    const stop = paint?.stops?.[selected]
    if (!paint || fieldIndex < 0 || !stop) return
    const previous = [...paint.stops]
    const movedStop = { ...stop, offset }
    const nextStops = paint.stops.map((item, idx) => (idx === selected ? movedStop : item))
    nextStops.sort((a, b) => a.offset - b.offset)
    nextIndex = Math.max(0, nextStops.indexOf(movedStop))
    writeGradientStops(draftNode, field, fieldIndex, nextStops, document)
    reconcilePaintRowBindings(draftNode, field, fieldIndex, previous, document)
    markSketchGradientOverride(draftNode, field, document)
  }, MOVE_GRADIENT_STOP_LABEL[locale])
  if (editor.state.version === versionBefore) return false
  selectGradientCanvasStop(nextIndex)
  return true
}
