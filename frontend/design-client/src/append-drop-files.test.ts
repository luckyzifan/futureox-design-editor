import { gzipSync } from 'fflate'
import { afterEach, expect, test } from 'vitest'
import { appendDroppedFiles } from './append-drop-files'
import { Editor } from './engine'
import { blank, node, paint } from './model'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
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

test('dropped SVGs outside any frame land once each as page-root groups', async () => {
  const editor = new Editor(blank('drop-page-root'))
  editors.push(editor)
  const before = editor.state.doc
  const result = await appendDroppedFiles(editor, [svg('icon-a.svg', 48), svg('icon-b.svg', 40)], { x: 40, y: 40 }, decode)
  expect(result).toEqual({ count: 2, status: 'committed' })
  const roots = editor.state.doc.pages[0].children
  expect(new Set(roots).size).toBe(roots.length)
  expect(roots.map(id => editor.state.doc.nodes[id].name)).toEqual(['icon-a', 'icon-b'])
  expect(editor.state.doc.nodes[roots[0]].transform[4]).toBeCloseTo(40, 6)
  expect(editor.state.doc.nodes[roots[0]].transform[5]).toBeCloseTo(40, 6)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('a mixed raster and SVG drop outside a frame commits both layers in one transaction', async () => {
  const editor = new Editor(blank('drop-mixed'))
  editors.push(editor)
  const before = editor.state.doc
  const files = [new File(['x'], 'hero-photo.png', { type: 'image/png' }), svg('icon-a.svg', 48)]
  const result = await appendDroppedFiles(editor, files, { x: 40, y: 40 }, decode)
  expect(result).toEqual({ count: 2, status: 'committed' })
  const roots = editor.state.doc.pages[0].children
  expect(roots.map(id => editor.state.doc.nodes[id].name)).toEqual(['hero-photo', 'icon-a'])
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('a dropped SVGZ is decompressed by the shared SVG admission', async () => {
  const editor = new Editor(blank('drop-svgz'))
  editors.push(editor)
  const before = editor.state.doc
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#ff0000"/></svg>'
  const file = new File([gzipSync(new TextEncoder().encode(source))], 'icon-a.svgz', { type: 'application/gzip' })
  const result = await appendDroppedFiles(editor, [file], { x: 40, y: 40 }, decode)
  expect(result).toEqual({ count: 1, status: 'committed' })
  const [root] = editor.state.doc.pages[0].children
  const group = editor.state.doc.nodes[root]
  expect(group.name).toBe('icon-a')
  expect(group.transform[4]).toBeCloseTo(40, 6)
  expect(group.transform[5]).toBeCloseTo(40, 6)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('a large SVG keeps the shared admission MIME rule instead of a raw parse', async () => {
  const editor = new Editor(blank('drop-large-svg'))
  editors.push(editor)
  const before = editor.state.doc
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><desc>${'a'.repeat(9 * 1024 * 1024)}</desc></svg>`
  const file = new File([source], 'huge.svg', { type: 'text/plain' })
  await expect(appendDroppedFiles(editor, [file], { x: 40, y: 40 }, decode)).rejects.toThrow('大型 SVG 文件 MIME 类型无效')
  expect(editor.state.doc).toBe(before)
})

test('dropped images in rotated and flipped frames keep local axes without inverse rotation or negative scale (#5361)', async () => {
  for (const transform of [[0, 1, -1, 0, 200, 0], [-1, 0, 0, 1, 200, 0]] as const) {
    const doc = blank('drop-rotated-frame')
    const frame = node('frame', 0, 0, 100, 100)
    frame.transform = [...transform]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    editors.push(editor)
    const result = await appendDroppedFiles(editor, [new File(['x'], 'photo.png', { type: 'image/png' })], { x: 150, y: 50 }, decode)
    expect(result).toEqual({ count: 1, status: 'committed' })
    const childId = editor.state.doc.nodes[frame.id].children[0]
    const child = editor.state.doc.nodes[childId]
    expect(child.transform.slice(0, 4)).toEqual([1, 0, 0, 1])
    const worldX = transform[0] * child.transform[4] + transform[2] * child.transform[5] + transform[4]
    const worldY = transform[1] * child.transform[4] + transform[3] * child.transform[5] + transform[5]
    expect(worldX).toBeCloseTo(150, 6)
    expect(worldY).toBeCloseTo(50, 6)
    editor.undo()
  }
})
