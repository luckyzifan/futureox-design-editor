import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); interfacePreference.reset() })

const localRect = (doc: DesignDocument, id: string) => {
  const target = doc.nodes[id]
  return [target.transform[4], target.transform[5], target.width, target.height]
}
function artPanel() {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const art = node('frame', 0, 0, 280, 260)
  art.name = 'Art'
  const panel = node('rectangle', 16, 22, 208, 190)
  panel.name = 'Panel'
  const chip = node('rectangle', 240, 30, 20, 20)
  chip.name = 'Chip'
  art.children = [panel.id, chip.id]
  const doc = blank('Stack single shape')
  doc.nodes = { [art.id]: art, [panel.id]: panel, [chip.id]: chip }
  doc.pages[0].children = [art.id]
  return { doc, art, panel, chip }
}
const context = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }

test('a single Sketch rectangle becomes a new Stack container without replacing the rectangle (#2450)', () => {
  const { doc, art, panel, chip } = artPanel()
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([panel.id])
  const before = editor.state.doc
  editor.autoLayout()

  const wrapperId = editor.state.selection[0]
  const wrapper = editor.state.doc.nodes[wrapperId]
  expect(wrapperId).not.toBe(panel.id)
  expect(wrapper).toMatchObject({
    kind: 'frame', name: '层叠', width: 208, height: 190,
    layout: { mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0] },
    sizing: { width: 'hug', height: 'hug' },
  })
  expect(localRect(editor.state.doc, wrapperId)).toEqual([16, 22, 208, 190])
  expect(wrapper.children).toEqual([panel.id])
  const retained = editor.state.doc.nodes[panel.id]
  expect(retained.kind).toBe('rectangle')
  expect(retained.name).toBe('Panel')
  expect(localRect(editor.state.doc, panel.id)).toEqual([0, 0, 208, 190])
  expect(editor.state.doc.nodes[art.id].children).toEqual([wrapperId, chip.id])
  expect(editor.state.doc.nodes[chip.id]).toEqual(before.nodes[chip.id])
  expect(localRect(editor.state.doc, chip.id)).toEqual([240, 30, 20, 20])

  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.selection).toEqual([panel.id])
})

test('the menu command, Command+L and an explicit direction all create the same preserved Stack', async () => {
  for (const action of ['menu', 'shortcut', 'vertical'] as const) {
    const { doc, panel } = artPanel()
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([panel.id])
    const before = editor.state.doc
    if (action === 'menu') await dispatchEditorCommand(editor, 'auto-layout')
    else if (action === 'shortcut') {
      await dispatchEditorShortcut(editor, {
        key: 'l', code: 'KeyL', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
        repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {},
      }, context)
    } else editor.autoLayout('vertical')

    const wrapperId = editor.state.selection[0]
    const wrapper = editor.state.doc.nodes[wrapperId]
    expect(wrapperId).not.toBe(panel.id)
    expect(wrapper).toMatchObject({
      kind: 'frame', name: '层叠', width: 208, height: 190,
      layout: { mode: action === 'vertical' ? 'vertical' : 'horizontal', gap: 0, padding: [0, 0, 0, 0] },
    })
    expect(wrapper.children).toEqual([panel.id])
    expect(editor.state.doc.nodes[panel.id]).toMatchObject({ kind: 'rectangle', width: 208, height: 190 })
    expect(localRect(editor.state.doc, panel.id)).toEqual([0, 0, 208, 190])
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  }
})

test('cross-parent multi-selection keeps both source layers and one undo', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const art = node('frame', 20, 30, 300, 220)
  const inside = node('rectangle', 10, 10, 80, 60)
  const outside = node('rectangle', 420, 60, 90, 70)
  art.children = [inside.id]
  const doc = blank('Cross parent stack')
  doc.nodes = { [art.id]: art, [inside.id]: inside, [outside.id]: outside }
  doc.pages[0].children = [art.id, outside.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([inside.id, outside.id])
  const before = editor.state.doc
  editor.autoLayout()
  const wrapper = editor.state.doc.nodes[editor.state.selection[0]]
  expect(wrapper).toMatchObject({ kind: 'frame', name: '层叠' })
  expect([...wrapper.children].sort()).toEqual([inside.id, outside.id].sort())
  expect(editor.state.doc.nodes[inside.id]).toMatchObject({ kind: 'rectangle', width: 80, height: 60 })
  expect(editor.state.doc.nodes[outside.id]).toMatchObject({ kind: 'rectangle', width: 90, height: 70 })
  for (const id of [inside.id, outside.id]) {
    const layer = before.nodes[id]
    const now = editor.state.doc.nodes[id]
    expect([now.width, now.height]).toEqual([layer.width, layer.height])
  }
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('existing containers and stacks are edited in place without a wrapper', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const frame = node('frame', 20, 30, 300, 220)
  const first = node('rectangle', 10, 10, 80, 60)
  const second = node('rectangle', 110, 10, 90, 60)
  frame.children = [first.id, second.id]
  const doc = blank('Existing stack')
  doc.nodes = { [frame.id]: frame, [first.id]: first, [second.id]: second }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([frame.id])
  const before = editor.state.doc
  editor.autoLayout()
  expect(editor.state.selection).toEqual([frame.id])
  expect(editor.state.doc.nodes[frame.id].kind).toBe('frame')
  expect(editor.state.doc.nodes[frame.id].layout?.mode).toBe('horizontal')
  expect(Object.keys(editor.state.doc.nodes)).toEqual(Object.keys(before.nodes))
  editor.autoLayout('vertical')
  expect(editor.state.doc.nodes[frame.id].layout?.mode).toBe('vertical')
  expect(Object.keys(editor.state.doc.nodes)).toEqual(Object.keys(before.nodes))
  editor.undo(); editor.undo()
  expect(editor.state.doc).toEqual(before)
})