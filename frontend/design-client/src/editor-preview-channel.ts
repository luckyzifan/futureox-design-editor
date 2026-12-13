import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import type { DesignDocument } from './model'

export type EditorTargetSnapshot = {
  document: DesignDocument
  revision: number
  session: number
  page: string
  selection: readonly string[]
}

export function sketchTargetIsCurrent(editor: Editor, target: EditorTargetSnapshot): boolean {
  const state = editor.state
  return interfacePreference.getSnapshot().uiMode === 'sketch' &&
    !state.busy &&
    !editor.interactionActive &&
    state.doc === target.document &&
    state.version === target.revision &&
    editor.sessionGeneration === target.session &&
    state.page === target.page &&
    state.selection.length === target.selection.length &&
    state.selection.every((id, index) => id === target.selection[index])
}

type PreviewSlot<T> = {
  state: T | null
  listeners: Set<() => void>
}

export type EditorPreviewChannel<T> = {
  get: (editor: Editor) => T | null
  set: (editor: Editor, next: T | null) => void
  clear: (editor: Editor) => void
  subscribe: (editor: Editor, listener: () => void) => () => void
}

export function createEditorPreviewChannel<T>(
  same: (a: T | null, b: T | null) => boolean,
): EditorPreviewChannel<T> {
  const channels = new WeakMap<Editor, PreviewSlot<T>>()
  const slotOf = (editor: Editor): PreviewSlot<T> => {
    let slot = channels.get(editor)
    if (!slot) {
      slot = { state: null, listeners: new Set() }
      channels.set(editor, slot)
    }
    return slot
  }
  const publish = (editor: Editor, next: T | null) => {
    const slot = slotOf(editor)
    if (same(slot.state, next)) return
    slot.state = next
    for (const listener of slot.listeners) listener()
  }
  return {
    get: editor => channels.get(editor)?.state ?? null,
    set: publish,
    clear: editor => publish(editor, null),
    subscribe(editor, listener) {
      const slot = slotOf(editor)
      slot.listeners.add(listener)
      return () => { slot.listeners.delete(listener) }
    },
  }
}
