import { container } from './model'
import type { Editor } from './engine'

type Listener = (editor: Editor, frameId: string) => void
const listeners = new Set<Listener>()

/** Layout panel owns the preview. The menu only asks it to open. */
export function bindLayoutSuggestionRequest(listener: Listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function requestLayoutSuggestion(editor: Editor) {
  const id = editor.topSelection()[0]
  const node = id ? editor.state.doc.nodes[id] : undefined
  if (!id || !node || !container(node) || node.locked) return
  for (const listener of listeners) listener(editor, id)
}
