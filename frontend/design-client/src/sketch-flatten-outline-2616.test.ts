// Real Editor/kernel outline conversion; no Electron or GPU claim.
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultTextStyle, node, paint, validateDocument, type Network } from './model'
import { sketchConvertToOutlines } from './sketch-flatten-bitmap'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()) })

function textEditor(text: string) {
  const doc = blank('Outlines')
  const layer = node('text', 0, 0, 240, 60)
  layer.text = text
  layer.fontSize = 32
  layer.textStyle = defaultTextStyle()
  layer.fills = [paint('#000000')]
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([layer.id])
  return { editor, layer, doc }
}

test('converting path text deletes its text binding instead of failing kernel validation', async () => {
  const { editor, layer, doc } = textEditor('Path')
  doc.schemaVersion = 10
  const network: Network = {
    vertices: [{ id: 'v0', x: 0, y: 40 }, { id: 'v1', x: 200, y: 40 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
    fillRule: 'nonzero',
  }
  editor.change('path fixture', draft => {
    draft.nodes[layer.id].textPath = { network, offset: 0, normal: 0, reverse: false }
  })
  await expect(sketchConvertToOutlines(editor)).resolves.toBeUndefined()
  const converted = editor.state.doc.nodes[layer.id]
  expect(converted.kind).toBe('vector')
  expect(converted.textPath).toBeUndefined()
  expect(converted.text).toBe('')
  expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()
})

test('multicolor rich text keeps one vector fill per authored color segment', async () => {
  const { editor, layer } = textEditor('Hello World')
  editor.change('rich color fixture', draft => {
    const text = draft.nodes[layer.id]
    text.textRuns = [{ start: 6, end: 11, color: '#ff0000' }]
  })
  await sketchConvertToOutlines(editor)
  const { nodes } = editor.state.doc
  const group = nodes[layer.id]
  expect(group.kind).toBe('group')
  const vectors = group.children.map(id => nodes[id])
  expect(vectors.map(n => n.kind)).toEqual(['vector', 'vector'])
  expect(vectors.map(n => n.fills[0]?.color)).toEqual(['#000000', '#ff0000'])
  expect(editor.state.selection).toEqual([layer.id])
})

test('outline spans keep paint order, source opacity and the original slot in auto layout', async () => {
  const { editor, layer } = textEditor('AVA')
  const frame = node('frame', 15, 20, 400, 200)
  const sibling = node('rectangle', 0, 0, 20, 20)
  frame.layout = { ...defaultLayout(), mode: 'horizontal' }
  frame.children = [layer.id, sibling.id]
  const gradient = {
    ...paint('#000000'), kind: 'linear' as const,
    stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff' }],
  }
  editor.change('rich text in layout', draft => {
    draft.pages[0].children = [frame.id]
    draft.nodes[frame.id] = frame
    draft.nodes[sibling.id] = sibling
    const text = draft.nodes[layer.id]
    text.opacity = 0.6
    text.fills = [gradient]
    text.textRuns = [{ start: 1, end: 2, color: '#ff0000' }]
  })
  const before = editor.state.doc
  await sketchConvertToOutlines(editor)
  const after = editor.state.doc
  const group = after.nodes[layer.id]
  expect(group).toMatchObject({ kind: 'group', opacity: 0.6 })
  const childrenBox = group.children.map(id => after.nodes[id]).reduce((box, child) => {
    const x = child.transform[4], y = child.transform[5]
    return { minX: Math.min(box.minX, x), minY: Math.min(box.minY, y), maxX: Math.max(box.maxX, x + child.width), maxY: Math.max(box.maxY, y + child.height) }
  }, { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity })
  expect(group.width).toBeCloseTo(childrenBox.maxX - childrenBox.minX, 6)
  expect(group.height).toBeCloseTo(childrenBox.maxY - childrenBox.minY, 6)
  expect(group.width).not.toBe(before.nodes[layer.id].width)
  const spans = group.children.map(id => after.nodes[id])
  expect(spans.map(n => n.opacity)).toEqual([1, 1, 1])
  expect(spans.map(n => n.fills[0])).toEqual([gradient, expect.objectContaining({ color: '#ff0000' }), gradient])
  expect(after.nodes[frame.id].children).toEqual([layer.id, sibling.id])
  expect(after.nodes[sibling.id].width).toBe(before.nodes[sibling.id].width)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})
