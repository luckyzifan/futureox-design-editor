import type { Editor } from './engine'
import type { PrintDialogMode } from './PrintDialog'

type Listener = (mode: PrintDialogMode) => void
const listeners = new WeakMap<Editor, Listener>()

export function bindPrintDialogRequest(editor: Editor, listener: Listener) {
  listeners.set(editor, listener)
  return () => {
    if (listeners.get(editor) === listener) listeners.delete(editor)
  }
}

export function requestPrintDialog(editor: Editor, mode: PrintDialogMode = 'print') {
  listeners.get(editor)?.(mode)
}
