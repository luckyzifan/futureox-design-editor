import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { allParents } from './geometry'
import { interfacePreference } from './interface-preference'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function fixture() {
  const doc = blank('Duplicate 2443'), frame = node('frame', 0, 0, 240, 260)
  const panel = node('rectangle', 16, 22, 208, 190)
  panel.name = 'Panel'
  const nestedFrame = node('frame', 16, 240, 80, 60)
  frame.children = [panel.id, nestedFrame.id]
  doc.nodes = Object.fromEntries([frame, panel, nestedFrame].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, frame, panel, nestedFrame }
}

function sketch() {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
}

test('a nested ordinary layer duplicates in place above its source with the Sketch backup suffix', () => {
  sketch()
  const { editor, frame, panel } = fixture()
  const before = editor.state.doc
  editor.select([panel.id])
  const result = editor.duplicate()
  expect(result?.status, editor.state.message).toBe('committed')
  expect(editor.state.selection).toHaveLength(1)
  const copyId = editor.state.selection[0]
  expect(copyId).not.toBe(panel.id)
  const copy = editor.state.doc.nodes[copyId]
  expect(copy.name).toBe('Panel备份')
  expect(copy.transform).toEqual(before.nodes[panel.id].transform)
  expect([copy.width, copy.height]).toEqual([panel.width, panel.height])
  expect(allParents(editor.state.doc).get(copyId)).toBe(frame.id)
  expect(editor.state.doc.nodes[frame.id].children).toEqual([panel.id, copyId, editor.state.doc.nodes[frame.id].children[2]])

  // Undo restores the source layer's selection, exactly like ordinary undo;
  // redo selects the restored copy again.
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.selection).toEqual([panel.id])
  editor.redo()
  expect(editor.state.selection).toEqual([copyId])
  expect(editor.state.doc.nodes[copyId].name).toBe('Panel备份')
})

test('consecutive Sketch duplicates keep coordinates and advance the backup number', () => {
  sketch()
  const { editor, panel } = fixture()
  editor.select([panel.id])
  editor.duplicate()
  const first = editor.state.selection[0]
  editor.duplicate()
  const second = editor.state.selection[0]
  expect(editor.state.doc.nodes[first].name).toBe('Panel备份')
  expect(editor.state.doc.nodes[second].name).toBe('Panel备份 2')
  expect(editor.state.doc.nodes[second].transform).toEqual(editor.state.doc.nodes[first].transform)
  expect(editor.state.doc.nodes[second].transform).toEqual(editor.state.doc.nodes[panel.id].transform)
  editor.duplicate()
  expect(editor.state.doc.nodes[editor.state.selection[0]].name).toBe('Panel备份 3')
})

test('Sketch keeps +10,+10 for nested frames while first ⌘D on top-level ordinary layers duplicates in place', () => {
  sketch()
  const { editor, panel, nestedFrame } = fixture()
  editor.select([nestedFrame.id])
  const nestedBefore = [...editor.state.doc.nodes[nestedFrame.id].transform]
  editor.duplicate()
  const nestedCopy = editor.state.doc.nodes[editor.state.selection[0]]
  expect(nestedCopy.name).toBe('画板 2')
  expect(nestedCopy.transform[4] - nestedBefore[4]).toBeCloseTo(10, 8)
  expect(nestedCopy.transform[5] - nestedBefore[5]).toBeCloseTo(10, 8)
  editor.undo()

  const top = node('rectangle', 300, 20, 40, 30)
  top.name = 'Shape'
  editor.change('add top layer', doc => {
    doc.nodes[top.id] = structuredClone(top)
    doc.pages[0].children.push(top.id)
  })
  editor.select([top.id])
  editor.duplicate()
  const topCopy = editor.state.doc.nodes[editor.state.selection[0]]
  expect(topCopy.name).toBe('Shape备份')
  expect(topCopy.transform[4]).toBe(top.transform[4])
  expect(topCopy.transform[5]).toBe(top.transform[5])
  // The panel is still untouched by the rule change.
  expect(panel.transform[4]).toBe(16)
})

test('duplicate behind keeps the in-place nested copy and its native name', () => {
  sketch()
  const { editor, frame, panel } = fixture()
  editor.select([panel.id])
  editor.duplicate(true)
  const copyId = editor.state.selection[0]
  expect(editor.state.doc.nodes[copyId].name).toBe('Panel备份')
  expect(editor.state.doc.nodes[copyId].transform).toEqual(editor.state.doc.nodes[panel.id].transform)
  expect(editor.state.doc.nodes[frame.id].children.indexOf(copyId)).toBe(editor.state.doc.nodes[frame.id].children.indexOf(panel.id) - 1)
  editor.undo()
  expect(editor.state.selection).toEqual([panel.id])
  expect(editor.state.doc.nodes[copyId]).toBeUndefined()
  editor.redo()
  expect(editor.state.selection).toEqual([copyId])
})

test('English Sketch copies use the localized Copy suffix and Figma keeps its own rule', () => {
  sketch()
  const { editor, panel } = fixture()
  interfacePreference.set({ locale: 'en' })
  editor.select([panel.id])
  editor.duplicate()
  expect(editor.state.doc.nodes[editor.state.selection[0]].name).toBe('Panel Copy')
  editor.duplicate()
  expect(editor.state.doc.nodes[editor.state.selection[0]].name).toBe('Panel Copy 2')

  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor.undo(); editor.undo()
  const before = editor.state.doc
  editor.select([panel.id])
  editor.duplicate()
  const copy = editor.state.doc.nodes[editor.state.selection[0]]
  expect(copy.name).toBe('Panel')
  expect(copy.transform[4]).toBe(before.nodes[panel.id].transform[4] + 10)
  expect(copy.transform[5]).toBe(before.nodes[panel.id].transform[5] + 10)
  editor.undo()
  expect(editor.state.selection).toEqual([panel.id])
})