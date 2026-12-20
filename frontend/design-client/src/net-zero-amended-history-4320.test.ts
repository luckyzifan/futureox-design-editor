import { expect, it } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'

it.each([false, true])('does not add undo or redo for an exactly reversed trusted amendment (prior edit=%s)', (prior) => {
  const doc = blank('Amended history')
  const edited = node('rectangle')
  const transient = node('ellipse')
  doc.nodes[edited.id] = edited
  doc.pages[0].children = [edited.id]
  const editor = new Editor(doc)
  try {
    if (prior) editor.change('Human edit', draft => { draft.nodes[edited.id].name = 'Edited' })
    const added = editor.change('Create temporary layer', draft => {
      draft.nodes[transient.id] = transient
      draft.pages[0].children.push(transient.id)
    })
    const stamp = editor.committedEditReceipt(added)
    expect(stamp).toBeDefined()
    const removed = editor.change('Remove temporary layer', draft => {
      delete draft.nodes[transient.id]
      draft.pages[0].children = [edited.id]
    }, undefined, undefined, 'user', 'other', undefined, stamp)
    expect(removed.status).toBe('committed')
    expect(editor.authoredDocument.nodes[transient.id]).toBeUndefined()
    expect(editor.canUndo).toBe(prior)
    expect(editor.canRedo).toBe(false)
    if (prior) {
      expect(editor.undoLabel).toBe('Human edit')
      editor.undo()
      expect(editor.authoredDocument.nodes[edited.id].name).toBe(edited.name)
      expect(editor.canUndo).toBe(false)
      editor.redo()
      expect(editor.authoredDocument.nodes[edited.id].name).toBe('Edited')
      expect(editor.authoredDocument.nodes[transient.id]).toBeUndefined()
      expect(editor.canRedo).toBe(false)
    }
  } finally {
    editor.dispose()
  }
})
