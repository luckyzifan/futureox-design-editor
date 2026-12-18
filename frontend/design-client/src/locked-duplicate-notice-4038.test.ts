// Real Editor admission in Node with the interface locale preference. Not a Linux, Electron or real-window run.
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

const LOCKED = 'Selection or an affected ancestor/child is locked'

/** The reported layer list: a locked top-level group with an unlocked child. */
function fixture() {
  const doc = blank('Locked duplicate 4038'), group = node('group', 0, 0, 240, 160)
  group.name = '编组'
  group.locked = true
  const child = node('rectangle', 16, 22, 80, 60)
  group.children = [child.id]
  doc.nodes = { [group.id]: group, [child.id]: child }
  doc.pages[0].children = [group.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, group, child }
}

test('Sketch refuses to duplicate a locked layer with the Chinese notice', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { editor, group } = fixture()
  editor.select([group.id])
  const before = editor.state.doc
  expect(editor.duplicate()).toMatchObject({ status: 'rejected', code: 'locked_node' })
  expect(editor.state.message).toBe('选区或父级已锁定')
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

test('the unlocked child of a locked group is refused with the same notice', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { editor, child } = fixture()
  editor.select([child.id])
  const before = editor.state.doc
  expect(editor.duplicate()).toMatchObject({ status: 'rejected', code: 'locked_node' })
  expect(editor.state.message).toBe('选区或父级已锁定')
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

test('the English interface keeps the English refusal', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { editor, group, child } = fixture()
  for (const id of [group.id, child.id]) {
    editor.select([id])
    expect(editor.duplicate()).toMatchObject({ status: 'rejected', code: 'locked_node' })
    expect(editor.state.message).toBe(LOCKED)
  }
})

test('group, ungroup and align report the locked refusal in the interface locale', () => {
  const { editor, child } = fixture()
  editor.select([child.id])
  const commands = [() => editor.group(), () => editor.ungroup(), () => editor.align('x', 'start')]
  for (const [locale, message] of [['zh-CN', '选区或父级已锁定'], ['en', LOCKED]] as const) {
    interfacePreference.set({ uiMode: 'sketch', locale })
    for (const command of commands) {
      const before = editor.state.doc
      expect(command()).toMatchObject({ status: 'rejected', code: 'locked_node' })
      expect(editor.state.message).toBe(message)
      expect(editor.state.doc).toBe(before)
    }
  }
})

test('a refusal the engine already words for the locale stays verbatim', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Align 4038'), a = node('rectangle', 0, 0, 40, 30), b = node('rectangle', 80, 0, 40, 30)
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([a.id, b.id])
  expect(editor.align('x', 'start', true)).toMatchObject({ status: 'rejected', code: 'missing_top_level_frame' })
  expect(editor.state.message).toBe('选区不在同一个顶层画框内。')
})
