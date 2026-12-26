import type { Editor } from './engine'
import type { DesignDocument } from './model'
import { isProtectedPage } from './fig-document'

export function motionReadOnly(editor: Editor, pageId: string, doc = editor.state.doc) {
  return editor.readOnly || editor.state.page !== pageId || isProtectedPage(doc, pageId)
}

// Recheck the owning page inside the transaction. Pointer drags, pending inputs
// and audio imports can all outlive the selection that started them.
export function changeMotion(editor: Editor, pageId: string, label: string, edit: (doc: DesignDocument) => void, amendLast = false) {
  return editor.change(label, draft => {
    if (motionReadOnly(editor, pageId, draft)) throw new Error('动画页面只读或已切换')
    edit(draft)
  }, undefined, undefined, 'user', 'other', undefined, amendLast)
}
