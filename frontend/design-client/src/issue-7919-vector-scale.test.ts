import { afterEach, expect, test, vi } from 'vitest'
import { editablePointNetwork } from './editable-network'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { registerPendingEdit } from './pending-edits'
import { authorSketchHotspot } from './sketch-hotspot'
import { scaleNetworkVertices, scaleSelectedVectorVertices, selectedVectorScaleFrame, vectorScaleAnchorPoint } from './vector-vertex-scale'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})
function arch() {
  const doc = blank()
  const arc = node('vector', 30, 40, 100, 75)
  arc.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }],
    edges: [{ id: 'e', from: 'a', to: 'b', c1: { x: 0, y: 100 }, c2: { x: 100, y: 100 } }],
    fillRule: 'nonzero',
  }
  doc.nodes[arc.id] = arc
  doc.pages[0].children = [arc.id]
  return { doc, arc }
}
function editing() {
  const { doc, arc } = arch()
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([arc.id])
  editor.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a', 'b'] })
  editor.set({ tool: 'scale' })
  return { editor, id: arc.id }
}
test('selected cubic bounds use transformed extrema, excluding a handle on a partially selected edge', () => {
  const { doc, arc } = arch()
  arc.transform = [0, 1, -1, 0, 30, 40]
  expect(selectedVectorScaleFrame(doc, [arc.id], ['a', 'b'], 'a')?.box).toEqual({ x: -45, y: 40, width: 75, height: 100 })
  expect(selectedVectorScaleFrame(doc, [arc.id], ['a'], 'a')?.box).toEqual({ x: 30, y: 40, width: 0, height: 0 })
})
test('bottom anchor stays fixed on the visible curve and undo restores the original arch', () => {
  const { editor, id } = editing()
  interfacePreference.set({ locale: 'en' })
  const initial = editor.state.doc
  expect(scaleSelectedVectorVertices(editor, 2, 7)).toBe(true)
  expect(editor.undoLabel).toMatch(/scale/i)
  const frame = selectedVectorScaleFrame(editor.state.doc, [id], ['a', 'b'], 'a')
  if (!frame) throw Error('Expected a scale frame')
  expect(frame.height).toBeCloseTo(150)
  expect(vectorScaleAnchorPoint(frame, 7)).toEqual({ x: 80, y: 115 })
  editor.undo()
  expect(editor.state.doc.nodes[id]).toEqual(initial.nodes[id])
})
test('blocked pending edits leave the scale operation uncommitted', () => {
  const { editor } = editing()
  const commit = vi.fn(() => false)
  registerPendingEdit(editor, { dirty: () => true, commit })
  const before = editor.state.doc
  expect(scaleSelectedVectorVertices(editor, 2)).toBe(false)
  expect(commit).toHaveBeenCalledOnce()
  expect(editor.state.doc).toBe(before)
})
test.each(['hotspot', 'connector', 'hidden parent'])('protects %s from outline edits', kind => {
  const doc = blank()
  const shape = node(kind === 'connector' ? 'line' : 'rectangle', 5, 5, 80, 30)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  if (kind === 'hotspot') authorSketchHotspot(doc, shape)
  if (kind === 'connector') shape.connector = { from: { point: { x: 5, y: 5 } }, to: { point: { x: 85, y: 35 } }, style: 'straight' }
  if (kind === 'hidden parent') {
    const group = node('group')
    group.visible = false
    group.children = [shape.id]
    doc.nodes[group.id] = group
    doc.pages[0].children = [group.id]
  }
  const ids = editablePointNetwork(shape).vertices.map(vertex => vertex.id)
  expect(selectedVectorScaleFrame(doc, [shape.id], ids, ids[0])).toBeNull()
})
test('primitive conversion removes path offset and reports invalid scale inputs in English', () => {
  interfacePreference.set({ locale: 'en' })
  const doc = blank()
  const rect = node('rectangle', 10, 10, 60, 40)
  rect.pathOffset = 4
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const network = editablePointNetwork(rect)
  const ids = network.vertices.map(vertex => vertex.id)
  editor.select([rect.id])
  editor.set({ tool: 'vector', editingVertices: ids, editingVertex: ids[0] })
  expect(scaleSelectedVectorVertices(editor, 2)).toBe(true)
  expect(editor.state.doc.nodes[rect.id].kind).toBe('vector')
  expect(editor.state.doc.nodes[rect.id].pathOffset).toBeUndefined()
  expect(() => scaleNetworkVertices(network, new Set(ids), 0, { x: 0, y: 0 })).toThrow(/scale/i)
  expect(() => scaleNetworkVertices(network, new Set(ids), 2, { x: NaN, y: 0 })).toThrow(/anchor/i)
})
