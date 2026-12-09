import { afterEach, expect, test } from 'vitest'
import { appendDroppedFiles } from './append-drop-files'
import { Editor } from './engine'
import { blank, node, paint } from './model'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

const PNG = 'data:image/png;base64,AA=='
const decode = async () => ({ uri: PNG, width: 20, height: 10 })

function svg(name: string, size: number) {
  return new File([`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="#ff0000"/></svg>`], name, { type: 'image/svg+xml' })
}

test('dropped SVGs join the frame at the drop point as named vector layers without replacing the document', async () => {
  const doc = blank('drop-target')
  const frame = node('frame', 100, 340, 300, 240)
  frame.fills = [{ ...paint('#ffffff') }]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const docId = editor.state.doc.id
  const before = editor.state.doc
  const result = await appendDroppedFiles(editor, [svg('icon-a.svg', 48), svg('icon-b.svg', 40)], { x: 180, y: 420 }, decode)
  expect(result).toEqual({ count: 2, status: 'committed' })
  expect(editor.state.doc.id).toBe(docId)
  expect(editor.state.doc.pages[0].children).toEqual([frame.id])
  const children = editor.state.doc.nodes[frame.id].children
  expect(children).toHaveLength(2)
  const first = editor.state.doc.nodes[children[0]]
  expect(first.name).toBe('icon-a')
  expect(first.transform[4]).toBeCloseTo(80, 6)
  expect(first.transform[5]).toBeCloseTo(80, 6)
  const viewport = editor.state.doc.nodes[first.children[0]]
  expect(viewport.kind).toBe('frame')
  expect(viewport.children).toHaveLength(1)
  expect(editor.state.doc.nodes[viewport.children[0]].kind).toBe('rectangle')
  const second = editor.state.doc.nodes[children[1]]
  expect(second.name).toBe('icon-b')
  expect(second.transform[5]).toBeCloseTo(148, 6)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('dropped raster images keep the source file name and drop point on the page', async () => {
  const editor = new Editor(blank('drop-images'))
  editors.push(editor)
  const before = editor.state.doc
  const result = await appendDroppedFiles(editor, [new File(['x'], 'hero-photo.png', { type: 'image/png' })], { x: 40, y: 40 }, decode)
  expect(result).toEqual({ count: 1, status: 'committed' })
  const created = editor.state.doc.pages[0].children.map(id => editor.state.doc.nodes[id])
  expect(created).toHaveLength(1)
  expect(created[0].name).toBe('hero-photo')
  expect(created[0].transform[4]).toBe(40)
  expect(created[0].transform[5]).toBe(40)
  expect(created[0].width).toBe(20)
  expect(created[0].height).toBe(10)
  expect(created[0].fills[0]).toMatchObject({ kind: 'image', image: PNG })
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})