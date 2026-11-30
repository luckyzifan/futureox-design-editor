import type { Editor } from './engine'
import type { DesignDocument } from './model'

const documentEditors = new WeakMap<DesignDocument, Editor>()

/** Associates authored and live DesignDocument snapshots with their owning Editor
 * so Sketch views mounted with `document` alone can still run undoable transactions. */
export function rememberDocumentEditor(editor: Editor): void {
  documentEditors.set(editor.state.doc, editor)
  documentEditors.set(editor.authoredDocument, editor)
}

export function lookupDocumentEditor(document: DesignDocument): Editor | undefined {
  return documentEditors.get(document)
}
