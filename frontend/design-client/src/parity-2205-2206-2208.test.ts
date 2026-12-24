import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { commandSearchEntries } from './command-search'
import { dispatchEditorCommand, resolveDesktopEditorCommand } from './editor-commands'
import { kernelPrepareVectorOffset } from './kernel/picking'
import { export_sketch_json } from './generated/design-kernel/design_kernel'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); interfacePreference.reset() })
function editorWith(nodes: ReturnType<typeof node>[] = [node('rectangle', 0, 0, 100, 100)]) {
  const doc = blank('parity 2205-2206-2208')
  doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = nodes.map(item => item.id)
  const editor = new Editor(doc); editors.push(editor)
  interfacePreference.set({ uiMode: 'sketch' })
  return { editor, nodes, doc }
}
const sketch = { profile: 'sketch-like' as const, platform: 'mac' as const, uiMode: 'sketch' as const, desktop: true }

test('native menu ids for the new layer style and frame conversion items resolve', () => {
  for (const id of ['style-add-tint', 'style-add-fill', 'style-add-border', 'style-add-shadow',
    'style-add-inner-shadow', 'sketch-remove-unused-styles', 'convert-groups-to-frames', 'set-tool-offset-path',
    'style-move-fills-to-tints', 'style-copy-fills-to-tints', 'style-set-default-style', 'sketch-clip-content',
    'pin-left', 'pin-right', 'pin-top', 'pin-bottom', 'pin-all', 'pin-none', 'reset-pins',
    'sketch-width-fixed', 'sketch-width-fit', 'sketch-width-fill', 'sketch-width-relative',
    'sketch-height-fixed', 'sketch-height-fit', 'sketch-height-fill', 'sketch-height-relative'])
    expect(resolveDesktopEditorCommand(id)).toBe(id)
})

test('command bar exposes the new sketch style and conversion rows', () => {
  const { editor } = editorWith()
  const entries = commandSearchEntries(editor, sketch, 'en')
  for (const id of ['style-add-tint', 'sketch-remove-unused-styles', 'convert-groups-to-frames', 'set-tool-offset-path'])
    expect(entries.some(entry => entry.id === id)).toBe(true)
})

test('add fill, border and shadow mutate the style stacks and remove unused styles clears only hidden entries', async () => {
  const { editor, nodes: [rect] } = editorWith()
  editor.select([rect.id])
  editor.update([rect.id], target => { target.fills = []; target.strokes = [] }, 'test setup')
  await dispatchEditorCommand(editor, 'style-add-fill')
  await dispatchEditorCommand(editor, 'style-add-border')
  await dispatchEditorCommand(editor, 'style-add-inner-shadow')
  let current = editor.state.doc.nodes[rect.id]
  expect(current.fills).toHaveLength(1)
  expect(current.strokes).toHaveLength(1)
  expect(current.effects.map(entry => entry.kind)).toEqual(['inner-shadow'])
  editor.update([rect.id], target => {
    target.fills.push({ ...target.fills[0], id: 'hidden-fill', visible: false })
    target.strokes.push({ ...target.strokes[0], id: 'hidden-stroke', visible: false })
  }, 'test setup')
  await dispatchEditorCommand(editor, 'sketch-remove-unused-styles')
  current = editor.state.doc.nodes[rect.id]
  expect(current.fills.map(entry => entry.id)).not.toContain('hidden-fill')
  expect(current.strokes.map(entry => entry.id)).not.toContain('hidden-stroke')
  expect(current.fills).toHaveLength(1)
  expect(current.strokes).toHaveLength(1)
})

function editorWithGrouped(child = node('rectangle', 10, 10, 40, 40)) {
  const group = node('group', 0, 0, 100, 100)
  group.children = [child.id]
  const doc = blank('parity grouped')
  doc.nodes = { [child.id]: child, [group.id]: group }
  doc.pages[0].children = [group.id]
  const editor = new Editor(doc); editors.push(editor)
  interfacePreference.set({ uiMode: 'sketch' })
  return { editor, group, child, doc }
}

test('add tint stays on containers: a rectangle ignores it, a group accepts it', async () => {
  const { editor, group, child } = editorWithGrouped()
  editor.select([child.id])
  const before = editor.state.doc.nodes[child.id].fills.length
  await dispatchEditorCommand(editor, 'style-add-tint')
  expect(editor.state.doc.nodes[child.id].fills).toHaveLength(before)
  editor.select([group.id])
  await dispatchEditorCommand(editor, 'style-add-tint')
  expect(editor.state.doc.nodes[group.id].fills).toHaveLength(1)
})

test('convert groups to frames converts page groups in one undo step', async () => {
  const { editor, group } = editorWithGrouped()
  const before = editor.state.doc
  await dispatchEditorCommand(editor, 'convert-groups-to-frames')
  expect(editor.state.doc.nodes[group.id].kind).toBe('frame')
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('baking a zero offset drops the live field so .sketch export stays valid', async () => {
  const rect = node('rectangle', 0, 0, 100, 100)
  rect.pathOffset = 4
  const { editor } = editorWith([rect])
  editor.select([rect.id])
  expect(await editor.bakePathOffset(rect.id, 0, false)).toBe(true)
  expect(editor.state.doc.nodes[rect.id]?.pathOffset).toBeUndefined()
})

test('baking an offset keeps the kernel outline and commits one editable change', () => {
  const rect = node('rectangle', 16, 24, 100, 90)
  rect.pathOffset = 5
  const { editor } = editorWith([rect])
  editor.select([rect.id])
  const before = editor.state.doc
  const expected = kernelPrepareVectorOffset(before.nodes[rect.id], 5, false)
  expect(editor.bakePathOffset(rect.id, 5, false)).toBe(true)
  const result = editor.state.doc.nodes[rect.id]
  expect(result.pathOffset).toBeUndefined()
  // #5833: the bake keeps the exact kernel outline and adds the derived
  // contour as an editable corner source; rendering is unchanged.
  expect(result.vectorGeometry!.fill).toEqual(expected.geometry.fill)
  expect(result.vectorGeometry!.fillRule).toEqual(expected.geometry.fillRule)
  expect(result.vectorGeometry!.cornerSource).toBeDefined()
  expect(result.vectorGeometry!.cornerSource!.network.edges.length)
    .toBe(result.vectorGeometry!.cornerSource!.network.vertices.length)
  expect(result.transform.slice(4)).toEqual([11, 19])
  expect(editor.state.busy).toBe(false)
  expect(() => export_sketch_json(JSON.stringify(editor.authoredDocument))).not.toThrow()
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})
