import type { TextEditEntry } from './canvas-types'
import type { Editor } from './engine'

export function ownsCanvasTextEntry(editor: Editor, entry: TextEditEntry | null, owner: TextEditEntry | null) {
  if (!entry || owner !== entry ||
    entry.session !== editor.sessionGeneration || entry.page !== editor.state.page ||
    !editor.state.doc.nodes[entry.id]) return false
  const { selection, doc } = editor.state
  if (selection.includes(entry.id)) return true
  if (!selection.length) return false
  // Whiteboard objects keep their root selected while editing body text.
  const boardRoots = selection.filter(id => !!doc.nodes[id]?.board)
  if (!boardRoots.length) return false
  const parents = editor.parentMap(doc)
  for (let at = parents.get(entry.id); at; at = parents.get(at))
    if (boardRoots.includes(at)) return true
  return false
}
