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

/** Large-document source overview is read-only; only its active editing
 * canvas may open print surfaces. */
export function printSurfaceUnavailable(source: { editingCanvas?: boolean } | undefined): boolean {
  return !!source && !source.editingCanvas
}

export function isPrintSurfaceCommand(name: string): boolean {
  return name === 'export-frames-pdf' || name === 'page-setup' || name === 'print-document'
}

export function printDialogOpen(): boolean {
  return typeof document !== 'undefined' && !!document.querySelector('[data-testid="print-dialog"]')
}
