import type { Editor } from './engine'

export type ImportWarningReport = { documentId: string; warnings: string[]; droppedOccurrences?: number }

const listeners = new WeakMap<Editor, (report: ImportWarningReport) => void>()

export function bindImportWarnings(editor: Editor, listener: (report: ImportWarningReport) => void) {
  listeners.set(editor, listener)
  return () => {
    if (listeners.get(editor) === listener) listeners.delete(editor)
  }
}

export function reportImportWarnings(editor: Editor, warnings: readonly string[], droppedOccurrences?: number) {
  if (!warnings.length) return
  const listener = listeners.get(editor)
  if (!listener) return
  listener({ documentId: editor.state.doc.id, warnings: [...warnings], ...(droppedOccurrences !== undefined ? { droppedOccurrences } : {}) })
}
