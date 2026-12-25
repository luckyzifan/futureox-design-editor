import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { applyBatchRename, pageRenameLayerIds, planBatchRename, type BatchRenameOptions } from './batch-rename'
import { allowSketchLayerRename } from './sketch-variants'

export type BatchRenameSession = Readonly<{
  id: number; document: Editor['state']['doc']; pageId: string; selection: readonly string[]
  scope: 'selection' | 'page'; sourceSelection?: readonly string[]
  version: number; generation: number; stale: boolean
}>
type Store = { session: BatchRenameSession | null; listeners: Set<() => void>; stop?: () => void }
const stores = new WeakMap<Editor, Store>()
let sequence = 0
function store(editor: Editor) {
  let value = stores.get(editor)
  if (!value) { value = { session: null, listeners: new Set() }; stores.set(editor, value) }
  return value
}
function publish(value: Store) { value.listeners.forEach(listener => listener()) }
export function subscribeBatchRename(editor: Editor, listener: () => void) {
  const value = store(editor); value.listeners.add(listener)
  return () => { value.listeners.delete(listener) }
}
export function batchRenameSnapshot(editor: Editor) { return store(editor).session }
export function batchRenameIsCurrent(editor: Editor, session: BatchRenameSession) {
  const source = session.sourceSelection ?? session.selection
  return store(editor).session === session && !session.stale && !editor.readOnly && editor.state.doc === session.document && editor.state.page === session.pageId && editor.state.version === session.version &&
    editor.sessionGeneration === session.generation && !editor.state.busy && !editor.interactionActive &&
    editor.state.selection.length === source.length && editor.state.selection.every((id, index) => id === source[index])
}
export function closeBatchRename(editor: Editor) {
  const value = store(editor)
  value.stop?.(); value.stop = undefined
  if (value.session) { value.session = null; publish(value) }
}
export function requestBatchRename(editor: Editor, scope: 'selection' | 'page' = 'selection') {
  if (editor.readOnly || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
  const { doc: document, page: pageId, version, selection } = editor.state
  const sketchMode = interfacePreference.getSnapshot().uiMode === 'sketch'
  if (scope === 'selection' && sketchMode && !allowSketchLayerRename(editor, selection)) return
  const targets = scope === 'page'
    ? pageRenameLayerIds(document, pageId, { excludeSketchVariants: sketchMode })
    : selection
  if (!targets.length) return
  planBatchRename(document, pageId, targets, sketchMode ? { tokenSyntax: 'sketch' } : {})
  closeBatchRename(editor)
  const value = store(editor)
  value.session = Object.freeze({ id: ++sequence, document, pageId, version, selection: Object.freeze([...targets]), scope,
    ...(scope === 'page' ? { sourceSelection: Object.freeze([...selection]) } : {}), generation: editor.sessionGeneration, stale: false })
  value.stop = editor.subscribe(() => {
    if (value.session && !value.session.stale && !batchRenameIsCurrent(editor, value.session)) {
      value.session = Object.freeze({ ...value.session, stale: true }); publish(value)
    }
  })
  publish(value)
}

/** The last template committed from the batch dialog, replayed atomically. */
const lastFormats = new WeakMap<Editor, BatchRenameOptions>()
const formatListeners = new Set<() => void>()
let formatRevision = 0
export function recordBatchRenameFormat(editor: Editor, options: BatchRenameOptions) {
  lastFormats.set(editor, Object.freeze({ ...options }))
  formatRevision += 1
  formatListeners.forEach(listener => listener())
}
export function lastBatchRenameFormat(editor: Editor) {
  return lastFormats.get(editor)
}
export function subscribeBatchRenameFormat(listener: () => void) {
  formatListeners.add(listener)
  return () => { formatListeners.delete(listener) }
}
export function batchRenameFormatRevision() {
  return formatRevision
}
/** Sketch's Rename with Last Format: a single Editor transaction, no dialog.
 * Missing history, stale selection or invalid rules fail closed without a
 * partial rename. */
export function applyLastBatchRename(editor: Editor) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return false
  const options = lastBatchRenameFormat(editor)
  const { doc: document, page: pageId, selection } = editor.state
  if (!options || !selection.length) return false
  const sketchMode = interfacePreference.getSnapshot().uiMode === 'sketch'
  if (sketchMode && !allowSketchLayerRename(editor, selection)) return false
  try {
    const plan = planBatchRename(document, pageId, selection, sketchMode ? { ...options, excludeSketchVariants: true } : options)
    if (!plan.entries.some(entry => entry.from !== entry.to)) return false
    const result = editor.change('批量重命名', draft => applyBatchRename(draft, plan), undefined, plan.entries.map(entry => entry.id))
    return result.status === 'committed' || result.status === 'unchanged'
  } catch (error) {
    editor.notify(error instanceof Error ? error.message : String(error))
    return false
  }
}
