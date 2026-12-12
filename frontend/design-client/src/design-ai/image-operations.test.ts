import { expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank, node, paint } from '../model'
import { vectorizeBitmap } from './bitmap-vectorize'
import { commitExpandedImage, commitTracedImage, expandedSize } from './image-operations'

function fixture() {
  const width = 10, height = 10
  const data = new Uint8ClampedArray(width * height * 4)
  const set = (x: number, y: number, color: [number, number, number]) => {
    const offset = (y * width + x) * 4
    data[offset] = color[0]; data[offset + 1] = color[1]; data[offset + 2] = color[2]; data[offset + 3] = 255
  }
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) set(x, y, [255, 255, 255])
  for (let y = 1; y <= 4; y += 1) for (let x = 1; x <= 3; x += 1) set(x, y, [255, 0, 0])
  for (let y = 5; y <= 8; y += 1) for (let x = 6; x <= 8; x += 1) set(x, y, [0, 0, 255])
  return { width, height, data }
}

test('bitmap tracing returns one editable contour per solid region and all three mappings', () => {
  const image = fixture()
  const color = vectorizeBitmap(image, { mode: 'color', maxColors: 3 })
  expect(color.palette.length).toBe(3)
  expect(color.groups.length).toBe(3)
  expect(color.pathCount).toBe(5)
  expect(color.svg).toContain('#ff0000')
  expect(color.svg).toContain('#0000ff')
  expect(color.palette.map(entry => entry.color)).toEqual(expect.arrayContaining(['#ff0000', '#0000ff']))

  const grayscale = vectorizeBitmap(image, { mode: 'grayscale', maxColors: 3 })
  expect(grayscale.palette.length).toBe(3)
  expect(grayscale.palette.every(entry => entry.color.slice(1, 3) === entry.color.slice(3, 5) && entry.color.slice(3, 5) === entry.color.slice(5, 7))).toBe(true)
  expect(grayscale.groups.length).toBeGreaterThanOrEqual(2)

  const mono = vectorizeBitmap(image, { mode: 'mono' })
  expect(mono.palette.length).toBe(2)
  expect(mono.palette.map(entry => entry.color)).toEqual(expect.arrayContaining(['#000000', '#ffffff']))
  expect(mono.pathCount).toBeGreaterThanOrEqual(2)
})

test('a traced frame commits editable vector paths in one undo entry without changing the source', () => {
  const doc = blank('Trace QA')
  const image = node('rectangle', 20, 30, 100, 80)
  image.name = 'Source image'
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,AAAA', fit: 'cover' }]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const editor = new Editor(doc)
  const sourceBefore = structuredClone(editor.state.doc.nodes[image.id])
  const result = vectorizeBitmap(fixture(), { mode: 'color', maxColors: 3 })
  const committed = commitTracedImage(editor, image, result)
  expect(committed.groupCount).toBe(3)
  const frame = editor.state.doc.nodes[committed.frameId]
  expect(frame.kind).toBe('frame')
  expect(frame.children).toHaveLength(3)
  for (const id of frame.children) {
    const path = editor.state.doc.nodes[id]
    expect(path.kind).toBe('vector')
    expect(path.network?.edges.length).toBeGreaterThan(2)
  }
  expect(editor.state.doc.nodes[image.id]).toEqual(sourceBefore)
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc.nodes[committed.frameId]).toBeUndefined()
  expect(editor.state.doc.nodes[image.id]).toEqual(sourceBefore)
  editor.dispose()
})

test('expand keeps the source pixels and changes only the image canvas once', () => {
  const doc = blank('Expand QA')
  const image = node('rectangle', 10, 10, 160, 100)
  image.name = 'Poster'
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,AAAA', fit: 'cover' }]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  const editor = new Editor(doc)
  expect(expandedSize(160, 100, '1:1')).toEqual({ width: 160, height: 160 })
  expect(expandedSize(160, 100, '16:9')).toEqual({ width: 177.77777777777777, height: 100 })
  const committed = commitExpandedImage(editor, image, '16:9')
  const next = editor.state.doc.nodes[image.id]
  expect(next.width).toBe(177.78)
  expect(next.height).toBe(100)
  expect(next.fills[0]).toMatchObject({ kind: 'image', fit: 'contain', image: 'data:image/png;base64,AAAA' })
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc.nodes[image.id]).toMatchObject({ width: 160, height: 100 })
  expect(editor.state.doc.nodes[image.id].fills[0].fit).toBe('cover')
  expect(committed.width).toBe(177.78)
  editor.dispose()
})