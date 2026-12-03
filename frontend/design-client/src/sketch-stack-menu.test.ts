import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand, resolveDesktopEditorCommand, type EditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node } from './model'
import { setSketchReservesSpace, sketchReservesSpace } from './sketch-container-sizing'
import { sketchStackArrowPlan } from './sketch-stack-commands'
import { resolveShortcut } from './shortcut-profiles'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function sample() {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Stack menu')
  const frame = node('frame', 10, 20, 120, 90)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', justify: 'start', align: 'start', gap: 0, padding: [0, 0, 0, 0] }
  const first = node('rectangle', 0, 0, 10, 10)
  const second = node('rectangle', 20, 10, 10, 10)
  frame.children = [first.id, second.id]
  doc.pages[0].children = [frame.id]
  doc.nodes = Object.fromEntries([frame, first, second].map(layer => [layer.id, layer]))
  const editor = new Editor(doc)
  editor.select([frame.id])
  editors.push(editor)
  return { editor, frame, first, second }
}

async function run(editor: Editor, id: EditorCommand) {
  expect(resolveDesktopEditorCommand(id)).toBe(id)
  await dispatchEditorCommand(editor, id)
}

test('Sketch Stack menu direction and both axes update the active stack without wrapping its children', async () => {
  const { editor, frame, first, second } = sample()
  const before = editor.authoredDocument
  await run(editor, 'sketch-stack-vertical')
  expect(editor.state.doc.nodes[frame.id].layout?.mode).toBe('vertical')
  expect(editor.state.doc.nodes[frame.id].children).toEqual([first.id, second.id])
  expect(editor.state.doc.nodes[second.id].transform.slice(4)).toEqual([0, 10])
  await run(editor, 'sketch-stack-main-between')
  await run(editor, 'sketch-stack-cross-end')
  expect(editor.state.doc.nodes[second.id].transform.slice(4)).toEqual([110, 80])
  const after = editor.authoredDocument
  editor.undo()
  editor.undo()
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.canUndo).toBe(false)
  editor.redo()
  editor.redo()
  editor.redo()
  expect(editor.authoredDocument).toEqual(after)

  for (const [name, expected] of [
    ['start', 'start'], ['center', 'center'], ['end', 'end'], ['around', 'space-around'], ['evenly', 'space-evenly'],
  ] as const) {
    await run(editor, `sketch-stack-main-${name}`)
    expect(editor.state.doc.nodes[frame.id].layout?.justify).toBe(expected)
  }
  for (const alignment of ['start', 'center'] as const) {
    await run(editor, `sketch-stack-cross-${alignment}`)
    expect(editor.state.doc.nodes[frame.id].layout?.align).toBe(alignment)
  }
  await run(editor, 'sketch-stack-horizontal')
  expect(editor.state.doc.nodes[frame.id].layout?.mode).toBe('horizontal')
})

test('Ignore Stack toggles membership in place and ignores a selection outside a stack', async () => {
  const { editor, frame, first, second } = sample()
  const shortcut = resolveShortcut({
    key: 'I', code: 'KeyI', metaKey: true, shiftKey: true, altKey: false, ctrlKey: false,
    repeat: false, isComposing: false, defaultPrevented: false,
  }, { uiMode: 'sketch', profile: 'sketch-like', platform: 'mac', desktop: true })
  expect(shortcut?.command).toBe('sketch-ignore-stack')
  editor.select([first.id])
  const before = editor.authoredDocument
  await run(editor, 'sketch-ignore-stack')
  expect(editor.state.doc.nodes[first.id].sizing?.absolute).toBe(true)
  expect(editor.state.doc.nodes[second.id].transform.slice(4)).toEqual([0, 0])
  expect(editor.state.doc.nodes[frame.id].children).toEqual([first.id, second.id])
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  editor.redo()
  await run(editor, 'sketch-ignore-stack')
  expect(editor.state.doc.nodes[first.id].sizing?.absolute).toBe(false)
  expect(editor.state.doc.nodes[second.id].transform.slice(4)).toEqual([10, 0])

  editor.select([frame.id])
  const current = editor.authoredDocument
  await run(editor, 'sketch-ignore-stack')
  expect(editor.authoredDocument).toBe(current)
  editor.select([first.id])
  await run(editor, 'sketch-stack-vertical')
  expect(editor.authoredDocument).toBe(current)
})

test('a hidden Sketch stack item can keep its slot, including when navigating in reversed flow', () => {
  const { editor, frame, first, second } = sample()
  editor.change('hide', d => { d.nodes[first.id].visible = false })
  expect(editor.state.doc.nodes[second.id].transform[4]).toBe(0)
  editor.change('keep', d => setSketchReservesSpace(d, d.nodes[first.id], true))
  expect(sketchReservesSpace(editor.state.doc, editor.state.doc.nodes[first.id])).toBe(true)
  expect(editor.state.doc.nodes[second.id].transform[4]).toBe(10)
  editor.select([second.id])
  expect(sketchStackArrowPlan(editor, 'ArrowLeft', false)?.get(frame.id)).toEqual([second.id,first.id])
  editor.change('reverse', d => { d.nodes[frame.id].layout!.stackingOrder = 'first-on-top' })
  expect(sketchStackArrowPlan(editor, 'ArrowRight', true)?.get(frame.id)).toEqual([second.id,first.id])
  expect(sketchStackArrowPlan(editor, 'ArrowDown', true)?.size).toBe(0)
  editor.undo()
  editor.undo()
  expect(editor.state.doc.nodes[second.id].transform[4]).toBe(0)
})
