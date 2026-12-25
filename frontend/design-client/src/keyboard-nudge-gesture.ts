import { beginEditorAction } from './editor-action-route'
import { CanvasAction, ActionSource, ActionOutcome, ActionReason } from './canvas-action-diagnostics'
import type { CommittedEditReceipt, Editor } from './engine'
import { isEffectivelyLocked } from './layer-lock'
import { commitPendingEdits, pendingEditsChanged, registerPendingEdit } from './pending-edits'

const owners = new WeakMap<Editor, { active: boolean }>()
export function keyboardNudgeActive(editor: Editor) { return !!owners.get(editor)?.active }
/** Let the App capture boundary preserve this already-owned held-key edit.
 * The caller must use the same editable/modal guard as Canvas keyboard routing. */
export function keyboardNudgeOwnsKey(editor: Editor, event: Pick<KeyboardEvent, 'key'>) {
  return keyboardNudgeActive(editor) && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape', 'Shift', 'Control', 'Meta', 'Alt'].includes(event.key)
}

/** Taps of the same nudge inside this window amend the previous undo entry
 * instead of opening a new one, matching Figma's burst behaviour (#4722). */
const NUDGE_UNDO_COALESCE_MS = 400

/** Owns only keyboard-nudge transactions. Pointer gestures and unrelated taps
 * are never coalesced. No idle timer can silently split a held key. */
export function createKeyboardNudgeGesture(editor: Editor) {
  const owner = { active: false }; owners.set(editor, owner)
  let active: { key: string; identity: string; amend: CommittedEditReceipt | false; session: number; document: string; context: string; trace: ReturnType<typeof beginEditorAction> } | null = null
  // The last coalescable nudge commit: its identity, commit time and the
  // receipt whose guarded amend the next same-identity nudge may offer. The
  // push-side guards (latest entry, document, session, revision) stay
  // authoritative, so a stale tail can only fall back to a new entry.
  let tail: { identity: string; at: number; receipt: CommittedEditReceipt } | null = null
  const context = () => JSON.stringify([editor.state.page, editor.state.selection, editor.state.tool, editor.state.editingVertex, editor.state.editingVertices])
  // Direction changes stay one gesture; a modifier change (Shift 10px, Alt
  // fine nudge) or a different nudge kind starts a new undo step.
  const identity = (event: Pick<KeyboardEvent, 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>, label: string) =>
    JSON.stringify([context(), label, event.shiftKey, event.altKey, event.metaKey, event.ctrlKey])
  const finish = (cancel = false) => {
    const previous = active
    if (!previous) return false
    active = null; owner.active = false
    if (previous.session === editor.sessionGeneration && previous.document === editor.state.doc.id && editor.interactionActive) {
      if (cancel) editor.cancel()
      else {
        const receipt = editor.committedEditReceipt(editor.commit(previous.amend))
        if (receipt) tail = { identity: previous.identity, at: Date.now(), receipt }
      }
    }
    if (cancel) previous.trace.result(ActionOutcome.cancelled, ActionReason.escape)
    previous.trace.finish()
    pendingEditsChanged(editor)
    return true
  }
  const stopPending = registerPendingEdit(editor, { dirty: () => !!active, commit: () => { finish(); return true } })
  const stopEditor = editor.subscribe(() => {
    if (!active) return
    if (!editor.interactionActive || active.session !== editor.sessionGeneration || active.document !== editor.state.doc.id) { const previous = active; active = null; owner.active = false; previous.trace.result(ActionOutcome.cancelled, ActionReason.superseded); previous.trace.finish(); pendingEditsChanged(editor) }
    else if (active.context !== context() || editor.state.busy) finish()
  })
  return {
    get active() { return !!active },
    step(event: Pick<KeyboardEvent, 'key' | 'repeat' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>, label: string, mutate: () => void) {
      if (editor.readOnly) { finish(true); return }
      const id = identity(event, label)
      if (active && (event.repeat ? active.key !== event.key : active.identity !== id)) finish()
      if (active) active.key = event.key
      if (!active) {
        if (event.repeat) return
        if (editor.readOnly || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
        const parents = editor.parentMap(editor.state.doc)
        if (editor.state.selection.length > 0 && editor.state.selection.every(nodeId => isEffectivelyLocked(editor.state.doc, nodeId, parents))) return
        if (!editor.begin(label)) return
        const amend = tail && tail.identity === id && Date.now() - tail.at <= NUDGE_UNDO_COALESCE_MS ? tail.receipt : false
        active = { key: event.key, identity: id, amend, session: editor.sessionGeneration, document: editor.state.doc.id, context: context(), trace: beginEditorAction(editor, CanvasAction.move, ActionSource.keyboard, 320) }
        owner.active = true
        pendingEditsChanged(editor)
      }
      mutate()
    },
    // macOS suppresses the arrow keyup after Cmd+Arrow, so modifier release
    // must commit the held edit instead of leaving interactionActive stuck.
    release(key: string) { if (active && (active.key === key || key === 'Meta' || key === 'Control')) finish() },
    finish,
    dispose() { finish(); stopEditor(); stopPending(); if (owners.get(editor) === owner) owners.delete(editor) },
  }
}
