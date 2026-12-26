import { afterEach, expect, test } from 'vitest'
import { scaleClipDuration } from './animation'
import { Editor } from './engine'
import { blank, node } from './model'
import { motionForSelection } from './motion-menu'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

function fixture() {
  const doc = blank()
  const parent = node('frame', 0, 0, 400, 400)
  const child = node('rectangle', 30, 60, 75, 60)
  const sibling = node('ellipse', 220, 40, 64, 64)
  for (const n of [parent, child, sibling]) doc.nodes[n.id] = n
  doc.pages[0].children = [parent.id]
  parent.children = [child.id, sibling.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, parent, child, sibling }
}

test('Add motion uses selected children only and reopens matching tracks without another edit', () => {
  const { editor, child, sibling } = fixture()
  editor.set({ selection: [child.id, sibling.id] })
  const id = motionForSelection(editor, 'en')
  expect(id).toBeTruthy()
  const created = editor.state.doc
  expect(created.animations?.[0].durationMs).toBe(2000)
  expect(created.animations?.[0].tracks.map(t => t.keyframes.map(k => k.timeMs))).toEqual([[0, 2000], [0, 2000]])
  expect(created.animations?.[0].tracks.map(t => t.nodeId).sort()).toEqual([child.id, sibling.id].sort())
  editor.set({ selection: [child.id] })
  expect(motionForSelection(editor, 'en')).toBe(id)
  expect(editor.state.doc).toBe(created)
  editor.undo()
  expect(editor.state.doc.animations ?? []).toEqual([])
  editor.redo()
  expect(editor.state.doc.animations?.[0].id).toBe(id)
})

test('reopening a custom duration does not retime existing poses or add undo entries', () => {
  const { editor, child } = fixture()
  editor.set({ selection: [child.id] })
  const id = motionForSelection(editor, 'en')
  editor.change('retime', draft => { scaleClipDuration(draft.animations![0], 3750, draft) })
  expect(motionForSelection(editor, 'en')).toBe(id)
  expect(editor.state.doc.animations?.[0].tracks[0].keyframes.at(-1)?.timeMs).toBe(3750)
  editor.undo()
  expect(editor.state.doc.animations?.[0].durationMs).toBe(2000)
})

test('empty, readonly, busy, locked ancestor and active pointer block animation creation', () => {
  const { editor, parent, child } = fixture()
  const add = () => motionForSelection(editor, 'zh-CN')
  expect(add()).toBeUndefined()
  editor.set({ selection: [child.id], busy: true })
  expect(add()).toBeUndefined()
  editor.set({ busy: false })
  editor.setMutationRestriction('read-only')
  expect(add()).toBeUndefined()
  editor.setMutationRestriction()
  editor.begin('move')
  expect(add()).toBeUndefined()
  editor.cancel()
  editor.change('lock', d => { d.nodes[parent.id].locked = true })
  expect(add()).toBeUndefined()
  expect(editor.state.doc.animations ?? []).toEqual([])
})
