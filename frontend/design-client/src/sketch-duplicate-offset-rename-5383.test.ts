import { afterEach, expect, test } from 'vitest'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { sketchLayerPreference } from './sketch-layer-preference'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  sketchLayerPreference.reset()
  interfacePreference.reset()
})

/** A nested ordinary layer, which duplicates in place while the offset is off. */
function fixture() {
  const doc = blank('Duplicate offset rename 5383')
  const frame = node('frame', 0, 0, 240, 260)
  const rectangle = node('rectangle', 16, 22, 208, 190)
  rectangle.name = 'Rectangle'
  frame.children = [rectangle.id]
  doc.nodes = { [frame.id]: frame, [rectangle.id]: rectangle }
  doc.pages[0].children = [frame.id]
  return { doc, frame, rectangle }
}

const pressCmdD = (editor: Editor) => dispatchEditorShortcut(editor, {
  key: 'd', code: 'KeyD', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false,
  repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {},
}, { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch' })

test('#5383 Sketch offset and rename preferences name and step every consecutive Cmd+D copy alike', async () => {
  const { doc, frame, rectangle } = fixture()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  sketchLayerPreference.set({ duplicateOffset: true, renameDuplicates: true })
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([rectangle.id])
  const before = editor.state.doc, origin = before.nodes[rectangle.id].transform

  expect(await pressCmdD(editor)).toBe(true)
  const firstId = editor.state.selection[0]
  expect(editor.state.doc.nodes[firstId]).toMatchObject({
    name: 'Rectangle备份', transform: [1, 0, 0, 1, origin[4] + 10, origin[5] + 10],
  })
  expect(editor.state.doc.nodes[frame.id].children).toEqual([rectangle.id, firstId])

  expect(await pressCmdD(editor)).toBe(true)
  const secondId = editor.state.selection[0]
  expect(editor.state.doc.nodes[secondId]).toMatchObject({
    name: 'Rectangle备份 2', transform: [1, 0, 0, 1, origin[4] + 20, origin[5] + 20],
  })
  expect(editor.state.doc.nodes[firstId].name).toBe('Rectangle备份')
  expect(editor.state.doc.nodes[rectangle.id]).toEqual(before.nodes[rectangle.id])

  // Each Cmd+D remains one history action and redo restores the renamed copy.
  editor.undo()
  expect(editor.state.doc.nodes[secondId]).toBeUndefined()
  expect(editor.state.selection).toEqual([firstId])
  editor.redo()
  expect(editor.state.selection).toEqual([secondId])
  expect(editor.state.doc.nodes[secondId].name).toBe('Rectangle备份 2')
})

test('#5383 the backup suffix still needs the rename preference and Figma layout ignores both Sketch preferences', () => {
  const { doc, rectangle } = fixture()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  sketchLayerPreference.set({ duplicateOffset: true, renameDuplicates: false })
  const sketch = new Editor(doc)
  editors.push(sketch)
  sketch.select([rectangle.id])
  sketch.duplicate()
  expect(sketch.state.doc.nodes[sketch.state.selection[0]]).toMatchObject({
    name: 'Rectangle', transform: [1, 0, 0, 1, 26, 32],
  })

  // Figma's duplicate is the same authored graph whether the Sketch preferences are off or on.
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  sketchLayerPreference.reset()
  const plain = new Editor(doc), preferred = new Editor(doc)
  editors.push(plain, preferred)
  plain.select([rectangle.id])
  plain.duplicate()
  const normalized = (editor: Editor) =>
    JSON.parse(JSON.stringify(editor.state.doc).replaceAll(editor.state.selection[0], 'copy'))
  const expected = normalized(plain)
  expect(expected.nodes.copy.name).toBe('Rectangle')
  sketchLayerPreference.set({ duplicateOffset: true, renameDuplicates: true })
  preferred.select([rectangle.id])
  preferred.duplicate()
  expect(normalized(preferred)).toEqual(expected)
})
