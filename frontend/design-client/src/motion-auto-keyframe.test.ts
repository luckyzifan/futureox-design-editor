import { afterEach, expect, test } from 'vitest'
import { createClip, recordPropertyKeyframe } from './animation'
import { Editor } from './engine'
import { blank, node } from './model'
import { armAutoKeyframe } from './motion-auto-keyframe'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))
function fixture() {
  const doc = blank()
  const shape = node('rectangle', 10, 30, 50, 50)
  const other = node('ellipse', 60, 20, 40, 40)
  const id = shape.id
  doc.nodes[id] = shape
  doc.nodes[other.id] = other
  doc.pages[0].children = [id, other.id]
  const clip = createClip(doc, doc.pages[0].id, doc.pages[0].children)
  doc.animations = [clip]
  recordPropertyKeyframe(doc, clip, [id], 'opacity', 200, { kind: 'linear' })
  const editor = new Editor(doc)
  editors.push(editor)
  editor.set({ selection: [id] })
  const arm = () => armAutoKeyframe(editor, clip.id, 400, { kind: 'hold' })
  const row = (nodeId = id) => editor.state.doc.animations![0].tracks.find(t => t.nodeId === nodeId)!
  return { editor, arm, id, other: other.id, row }
}

test('auto-key records only the final drag sample in the same history entry as geometry', () => {
  const { editor, arm, id, row } = fixture()
  const before = structuredClone(row())
  const disarm = arm()
  const drag = (x: number) => editor.preview({ [id]: { transform: [1, 0, 0, 1, x, 30] } })
  editor.begin('move')
  drag(20)
  drag(50)
  expect(row().properties?.position).toBeUndefined()
  editor.cancel()
  expect(row()).toEqual(before)
  editor.begin('move')
  drag(20)
  drag(60)
  editor.commit()
  expect(row().properties?.position?.map(k => [k.timeMs, k.value.x])).toEqual([[0, 10], [400, 60], [1000, 10]])
  expect(row().properties?.opacity).toEqual(before.properties?.opacity)
  editor.undo()
  expect(editor.state.doc.nodes[id].transform[4]).toBe(10)
  expect(row()).toEqual(before)
  editor.redo()
  expect(row().properties?.position?.[1].value.x).toBe(60)
  disarm()
  editor.change('move again', d => { d.nodes[id].transform[4] = 75 })
  expect(row().properties?.position?.[1].value.x).toBe(60)
})

test('only selected user edits record, repeated edits replace a key and keep the other channels', () => {
  const { editor, arm, id, other, row } = fixture()
  editor.change('off', d => { d.nodes[id].opacity = 0.8 })
  arm()
  editor.change('automation', d => { d.nodes[id].opacity = 0.7 }, undefined, undefined, 'automation')
  editor.change('admitted', d => { d.nodes[id].opacity = 0.6 }, undefined, undefined, 'user', 'other', () => {})
  editor.change('rename', d => { d.nodes[id].name = 'renamed' })
  expect(row().properties?.opacity).toHaveLength(1)
  editor.change('opacity', d => { d.nodes[id].opacity = 0.3; d.nodes[other].opacity = 0.4 })
  editor.change('opacity', d => { d.nodes[id].opacity = 0.5 })
  expect(row().properties?.opacity?.map(k => [k.timeMs, k.value])).toEqual([[200, 1], [400, 0.5]])
  expect(row(other).properties).toBeUndefined()
  editor.undo()
  expect(row().properties?.opacity?.[1].value).toBe(0.3)
  editor.undo()
  expect(row().properties?.opacity).toHaveLength(1)
})
