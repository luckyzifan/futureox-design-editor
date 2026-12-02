import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand, resolveDesktopEditorCommand, type EditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function fixture() {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Arrange')
  const frame = node('frame', 100, 80, 220, 160)
  const inner = node('frame', 32, 24, 90, 80)
  const first = node('rectangle', 21, 18, 20, 14)
  const second = node('rectangle', 140, 65, 30, 22)
  const outside = node('rectangle', 440, 205, 10, 10)
  frame.children = [inner.id, second.id]
  inner.children = [first.id]
  doc.pages[0].children = [frame.id, outside.id]
  doc.nodes = Object.fromEntries([frame, inner, first, second, outside].map(n => [n.id, n]))
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([first.id, second.id])
  return { editor, frame, inner, first, second, outside }
}

async function menu(editor: Editor, id: EditorCommand) {
  const command = resolveDesktopEditorCommand(id)
  expect(command).toBe(id)
  await dispatchEditorCommand(editor, command!)
}

test.each([
  ['align-left-in-frame', 4, -32, 0],
  ['align-horizontal-center-in-frame', 4, 68, 95],
  ['align-right-in-frame', 4, 168, 190],
  ['align-top-in-frame', 5, -24, 0],
  ['align-vertical-center-in-frame', 5, 49, 69],
  ['align-bottom-in-frame', 5, 122, 138],
] as const)('%s aligns nested layers to the outer frame in one undo step', async (command, axis, expectedFirst, expectedSecond) => {
  const { editor, frame, inner, first, second } = fixture()
  const before = editor.authoredDocument
  await menu(editor, command)
  const after = editor.authoredDocument
  expect(after.nodes[first.id].transform[axis]).toBe(expectedFirst)
  expect(after.nodes[second.id].transform[axis]).toBe(expectedSecond)
  expect(after.nodes[frame.id].children).toEqual([inner.id, second.id])
  expect(after.nodes[inner.id].children).toEqual([first.id])
  expect(editor.state.selection).toEqual([first.id, second.id])
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.canUndo).toBe(false)
  editor.redo()
  expect(editor.authoredDocument).toEqual(after)
})

test('an unavailable frame alignment preserves document and history', async () => {
  const { editor, first, outside } = fixture()
  editor.select([first.id, outside.id])
  const before = editor.authoredDocument
  await menu(editor, 'align-left-in-frame')
  expect(editor.authoredDocument).toBe(before)
  expect(editor.canUndo).toBe(false)
})

test('Arrange toggles visibility and locking and groups siblings as an editable graphic', async () => {
  const { editor, frame, inner, second } = fixture()
  editor.select([inner.id, second.id])
  const before = editor.authoredDocument
  for (const [command, property, initial] of [
    ['toggle-visibility', 'visible', true],
    ['toggle-lock', 'locked', false],
  ] as const) {
    await menu(editor, command)
    expect([inner, second].map(n => editor.state.doc.nodes[n.id][property])).toEqual([!initial, !initial])
    await menu(editor, command)
    expect([inner, second].map(n => editor.state.doc.nodes[n.id][property])).toEqual([initial, initial])
  }
  await menu(editor, 'graphic-selection')
  const [graphic] = editor.state.selection
  const grouped = editor.authoredDocument
  expect(grouped.nodes[frame.id].children).toEqual([graphic])
  expect(grouped.nodes[graphic].graphic).toBe(true)
  expect(grouped.nodes[graphic].children).toEqual([inner.id, second.id])
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  editor.redo()
  expect(editor.authoredDocument).toEqual(grouped)
})
