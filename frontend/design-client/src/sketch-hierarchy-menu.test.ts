import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand, resolveDesktopEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { resolveEditorShortcut } from './editor-shortcuts'
import { worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); interfacePreference.reset() })

function sample() {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Move Up')
  const frame = node('frame', 0, 0, 360, 240), outside = node('group', 500, 0, 100, 90)
  const a = node('group', 45, 40, 175, 140), b = node('group', 30, 30, 90, 70)
  const target = node('rectangle', 55, 32, 30, 30), bs = node('rectangle', 0, 0, 28, 32)
  const as = node('rectangle', 135, 77, 25, 25)
  doc.pages[0].children = [frame.id, outside.id]
  frame.children = [a.id]; a.children = [b.id, as.id]; b.children = [bs.id, target.id]
  doc.nodes = Object.fromEntries([frame, outside, a, b, target, as, bs].map(layer => [layer.id, layer]))
  const editor = new Editor(doc)
  editor.select([target.id])
  editors.push(editor)
  return { editor, frame, outside, a, b, target, bs, as }
}

test.each(['sketch-move-up', 'sketch-move-to-top'] as const)('%s preserves the native target, stacking and world position', async command => {
  const { editor, frame, outside, a, b, target, as, bs } = sample()
  const before = editor.authoredDocument
  expect(resolveDesktopEditorCommand(command)).toBe(command)
  await dispatchEditorCommand(editor, command)
  const after = editor.authoredDocument
  expect(after.nodes[b.id].children).toEqual([bs.id])
  expect(after.nodes[a.id].children).toEqual(command === 'sketch-move-up' ? [b.id, target.id, as.id] : [b.id, as.id])
  expect(after.pages[0].children).toEqual(command === 'sketch-move-up' ? [frame.id, outside.id] : [frame.id, outside.id, target.id])
  expect(after.nodes[target.id].transform.slice(4)).toEqual(command === 'sketch-move-up' ? [85, 62] : [130, 102])
  expect(worldMatrix(after, target.id)).toEqual(worldMatrix(before, target.id))
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  editor.redo()
  expect(editor.authoredDocument).toEqual(after)
})

test('simultaneous layer promotions preserve painter order, transformed parents and one undo boundary', async () => {
  const { editor, frame, a, b, target, as, bs } = sample()
  editor.update([b.id], n => { n.transform = [0, 1, -1, 0, 30, 30] })
  editor.select([as.id, target.id])
  const before = editor.authoredDocument
  await dispatchEditorCommand(editor, 'sketch-move-up')
  const after = editor.authoredDocument
  expect(after.nodes[frame.id].children).toEqual([a.id, as.id])
  expect(after.nodes[a.id].children).toEqual([b.id, target.id])
  expect(after.nodes[b.id].children).toEqual([bs.id])
  for (const id of [as.id, target.id]) expect(worldMatrix(after, id)).toEqual(worldMatrix(before, id))
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test('the native Move Up chord keeps the large crop chord on an editable frame', () => {
  const { editor, frame } = sample()
  const event = { key: 'ArrowUp', code: 'ArrowUp', metaKey: true, altKey: true, shiftKey: true,
    ctrlKey: false, repeat: false, isComposing: false, defaultPrevented: false }
  const context = { uiMode: 'sketch', profile: 'sketch-like', platform: 'mac', desktop: true } as const
  expect(resolveEditorShortcut(editor, event, context)?.command).toBe('sketch-move-up')
  editor.select([frame.id])
  expect(resolveEditorShortcut(editor, event, context)).toMatchObject({ command: 'resize-height-decrease-large', preserveFrameContents: true })
})
