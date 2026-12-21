import { expect, test } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, uid } from './model'

function crossPageFixture() {
  const doc = blank('cross-page history')
  const rect = node('rectangle', 40, 30, 80, 60)
  rect.name = 'Moved rect'
  doc.nodes[rect.id] = rect
  const source = doc.pages[0]
  source.children = [rect.id]
  const target = { id: uid(), name: 'Page 2', children: [] as string[], background: '#ffffff' }
  doc.pages.push(target)
  return { doc, rect, source, target }
}

test('#4416 moveLayersToPage undo and redo restore the active page and selection', () => {
  const { doc, rect, source, target } = crossPageFixture()
  const editor = new Editor(doc)
  try {
    editor.select([rect.id])
    const before = editor.state.doc
    expect(editor.moveLayersToPage(target.id, [rect.id])).toBe(true)
    expect(editor.state.page).toBe(target.id)
    expect(editor.state.selection).toEqual([rect.id])
    expect(editor.state.doc.pages.find(page => page.id === target.id)?.children).toEqual([rect.id])
    const moved = editor.state.doc

    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.state.page).toBe(source.id)
    expect(editor.state.selection).toEqual([rect.id])

    editor.redo()
    expect(editor.state.doc).toEqual(moved)
    expect(editor.state.page).toBe(target.id)
    expect(editor.state.selection).toEqual([rect.id])

    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.state.page).toBe(source.id)
    expect(editor.state.selection).toEqual([rect.id])
  } finally {
    editor.dispose()
  }
})

test('#4416 Figma move-to-page undo and redo keep an empty selection without cross-page ghost selection', async () => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { doc, rect, source, target } = crossPageFixture()
  const editor = new Editor(doc)
  try {
    editor.select([rect.id])
    const before = editor.state.doc
    await dispatchEditorCommand(editor, 'move-to-page', { pageId: target.id })
    expect(editor.state.page).toBe(source.id)
    expect(editor.state.selection).toEqual([])
    expect(editor.state.doc.pages.find(page => page.id === target.id)?.children).toEqual([rect.id])
    const moved = editor.state.doc

    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.state.page).toBe(source.id)
    expect(editor.state.selection).toEqual([rect.id])

    editor.redo()
    expect(editor.state.doc).toEqual(moved)
    expect(editor.state.page).toBe(source.id)
    expect(editor.state.selection).toEqual([])
    expect(editor.state.doc.pages.find(page => page.id === source.id)?.children).toEqual([])
    expect(editor.state.doc.pages.find(page => page.id === target.id)?.children).toEqual([rect.id])

    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.state.selection).toEqual([rect.id])
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})
