import type { Editor } from './engine'

type Listener = () => void
const listeners = new WeakMap<Editor, Listener>()

export function bindExportSelectedRequest(editor: Editor, listener: Listener) {
  listeners.set(editor, listener)
  return () => {
    if (listeners.get(editor) === listener) listeners.delete(editor)
  }
}

export function requestExportSelected(editor: Editor) {
  listeners.get(editor)?.()
}
