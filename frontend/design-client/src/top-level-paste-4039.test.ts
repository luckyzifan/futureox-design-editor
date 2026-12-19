import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

test('#4039 pasting a copied top-level Sketch rectangle inserts only its copy', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const frame = node('frame', 400, 40, 500, 400); frame.name = '117'
  const boardChild = node('rectangle', 20, 20, 40, 40); frame.children = [boardChild.id]
  const rect = node('rectangle', 100, 100, 80, 60); rect.name = '矩形'
  const backup = node('rectangle', 200, 100, 80, 60); backup.name = '矩形备份'
  const group = node('group', 10, 10, 60, 60); group.name = '编组'
  const groupChild = node('rectangle', 0, 0, 20, 20); group.children = [groupChild.id]
  const doc = blank('117')
  doc.nodes = Object.fromEntries([frame, boardChild, rect, backup, group, groupChild].map(n => [n.id, n]))
  doc.pages[0].children = [rect.id, backup.id, group.id, frame.id]
  const editor = new Editor(doc); editors.push(editor)
  editor.select([backup.id])
  editor.copy()
  editor.pasteToSelection(false)
  const page = editor.state.doc.pages[0]
  expect(editor.state.message).toBe('粘贴图层')
  expect(page.children).toHaveLength(5)
  expect(page.children.filter(id => editor.state.doc.nodes[id].kind === 'group')).toEqual([group.id])
  const pastedId = editor.state.selection[0]
  expect(pastedId).not.toBe(backup.id)
  const pasted = editor.state.doc.nodes[pastedId]
  expect(pasted).toMatchObject({ kind: 'rectangle', name: '矩形备份', locked: false })
  expect(editor.state.doc.nodes[backup.id]).toMatchObject({ transform: backup.transform, locked: false })
  expect(editor.state.doc.nodes[frame.id].children).toEqual(frame.children)
  expect(editor.state.doc.nodes[group.id].children).toEqual(group.children)
})

test('#4039 a locked unrelated group never wraps the page during paste', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const frame = node('frame', 400, 40, 500, 400); frame.name = '117'
  const group = node('group', 10, 10, 60, 60); group.locked = true
  const child = node('rectangle', 0, 0, 20, 20); group.children = [child.id]
  const backup = node('rectangle', 200, 100, 80, 60); backup.name = '矩形备份'
  const doc = blank('117')
  doc.nodes = { [frame.id]: frame, [group.id]: group, [child.id]: child, [backup.id]: backup }
  doc.pages[0].children = [backup.id, group.id, frame.id]
  const editor = new Editor(doc); editors.push(editor)
  editor.select([backup.id])
  editor.copy()
  editor.pasteToSelection(false)
  expect(editor.state.doc.pages[0].children).toHaveLength(4)
  expect(editor.state.doc.pages[0].children.filter(id => editor.state.doc.nodes[id].kind === 'group')).toEqual([group.id])
  expect(editor.state.doc.nodes[group.id].locked).toBe(true)
  expect(editor.state.doc.nodes[group.id].children).toEqual([child.id])
  expect(editor.state.doc.nodes[backup.id].locked).toBe(false)
})
