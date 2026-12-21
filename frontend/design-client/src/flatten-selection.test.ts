import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { geometry_json } from './generated/design-kernel/design_kernel'
import { blank, node, paint, stroke } from './model'
import { apply, bounds, boxPoints, contours, inverse, pointInContours, worldMatrix } from './geometry'
import { createShapeSeed, resolveShapeCreation } from './shape-creation'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

function editorWithGeometry(nodes: ReturnType<typeof node>[], roots = nodes.map(item => item.id)) {
  const doc = blank('flatten')
  doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = roots
  const editor = new Editor(doc)
  editors.push(editor)
  Object.assign(editor, {
    runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
  })
  return editor
}

test('flatten unions two rectangles into one vector and undoes once', async () => {
  const a = node('rectangle', 0, 0, 40, 30), b = node('rectangle', 20, 10, 40, 30)
  a.name = 'Back'; b.name = 'Front'
  const editor = editorWithGeometry([a, b])
  editor.select([a.id, b.id])
  const before = editor.state.doc
  await editor.flattenSelection()
  const id = editor.state.selection[0], vector = editor.state.doc.nodes[id]
  expect(editor.state.doc.pages[0].children).toEqual([id])
  expect(vector.kind).toBe('vector')
  expect(vector.name).toBe('Front')
  expect(vector.network?.vertices.length).toBeGreaterThan(2)
  expect(editor.state.doc.nodes[a.id]).toBeUndefined()
  expect(editor.state.doc.nodes[b.id]).toBeUndefined()
  const box = worldMatrix(editor.state.doc, id)
  expect(box[4]).toBeCloseTo(0, 3)
  expect(box[5]).toBeCloseTo(0, 3)
  editor.undo(); expect(editor.state.doc).toEqual(before); expect(editor.canUndo).toBe(false)
})

test('flatten bakes one boolean with its own operation into a vector', async () => {
  const a = node('rectangle', 0, 0, 80, 80), b = node('rectangle', 20, 20, 20, 20)
  const editor = editorWithGeometry([a, b])
  editor.select([a.id, b.id])
  editor.group(false, 'subtract')
  const booleanId = editor.state.selection[0]
  expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('subtract')
  const before = editor.state.doc
  await editor.flattenSelection()
  const id = editor.state.selection[0], vector = editor.state.doc.nodes[id]
  expect(vector.kind).toBe('vector')
  expect(vector.booleanOperation).toBeUndefined()
  expect(vector.children).toEqual([])
  expect(editor.state.doc.nodes[booleanId]).toBeUndefined()
  expect(editor.state.doc.nodes[a.id]).toBeUndefined()
  editor.undo(); expect(editor.state.doc).toEqual(before)
})

test('flatten unions a boolean union with another rectangle into one vector', async () => {
  const a = node('rectangle', 0, 0, 80, 50), b = node('rectangle', 40, 20, 80, 50), side = node('rectangle', 160, 0, 30, 30)
  const editor = editorWithGeometry([a, b, side])
  editor.select([a.id, b.id])
  editor.group(false, 'union')
  const booleanId = editor.state.selection[0]
  editor.select([booleanId, side.id])
  const before = editor.state.doc
  await editor.flattenSelection()
  expect(editor.state.message).not.toContain('请单独展平')
  const id = editor.state.selection[0], vector = editor.state.doc.nodes[id]
  expect(vector.kind).toBe('vector')
  expect(editor.state.doc.pages[0].children).toEqual([id])
  expect(editor.state.doc.nodes[booleanId]).toBeUndefined()
  expect(editor.state.doc.nodes[side.id]).toBeUndefined()
  const m = inverse(vector.transform)
  const local = (x: number, y: number) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] })
  const rings = contours(vector)
  expect(pointInContours(local(20, 10), rings)).toBe(true)
  expect(pointInContours(local(60, 30), rings)).toBe(true)
  expect(pointInContours(local(170, 10), rings)).toBe(true)
  editor.undo(); expect(editor.state.doc).toEqual(before)
})

test('flatten bakes a boolean mixed with another shape and keeps the hole', async () => {
  const base = node('rectangle', 0, 0, 80, 80), hole = node('rectangle', 20, 20, 20, 20), side = node('rectangle', 100, 0, 40, 40)
  base.name = 'Base'; hole.name = 'Hole'; side.name = 'Side'
  const editor = editorWithGeometry([base, hole, side])
  editor.select([base.id, hole.id])
  editor.group(false, 'subtract')
  const booleanId = editor.state.selection[0]
  expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('subtract')
  editor.select([booleanId, side.id])
  const before = editor.state.doc
  await editor.flattenSelection()
  expect(editor.state.message).not.toContain('请单独展平')
  const id = editor.state.selection[0], vector = editor.state.doc.nodes[id]
  expect(vector.kind).toBe('vector')
  expect(vector.booleanOperation).toBeUndefined()
  expect(editor.state.doc.nodes[booleanId]).toBeUndefined()
  expect(editor.state.doc.nodes[side.id]).toBeUndefined()
  expect(editor.state.doc.pages[0].children).toEqual([id])
  const m = inverse(vector.transform)
  const local = (x: number, y: number) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] })
  const rings = contours(vector)
  expect(pointInContours(local(10, 10), rings)).toBe(true)
  expect(pointInContours(local(30, 30), rings)).toBe(false)
  expect(pointInContours(local(110, 10), rings)).toBe(true)
  expect(pointInContours(local(90, 10), rings)).toBe(false)
  editor.undo(); expect(editor.state.doc).toEqual(before)
})

test('flatten resolves a nested boolean before unioning the rest of the selection', async () => {
  const base = node('rectangle', 0, 0, 80, 80), hole = node('rectangle', 20, 20, 20, 20), extra = node('rectangle', 0, 90, 30, 20)
  const editor = editorWithGeometry([base, hole, extra])
  editor.select([base.id, hole.id])
  editor.group(false, 'subtract')
  const inner = editor.state.selection[0]
  editor.select([inner, extra.id])
  editor.group(false, 'union')
  const outer = editor.state.selection[0]
  const side = node('rectangle', 120, 0, 20, 20)
  editor.change('side', d => { d.nodes[side.id] = side; d.pages[0].children.push(side.id) })
  editor.select([outer, side.id])
  const before = editor.state.doc
  await editor.flattenSelection()
  const vector = editor.state.doc.nodes[editor.state.selection[0]]
  expect(vector.kind).toBe('vector')
  expect(editor.state.doc.nodes[outer]).toBeUndefined()
  const m = inverse(vector.transform)
  const local = (x: number, y: number) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] })
  const rings = contours(vector)
  expect(pointInContours(local(10, 10), rings)).toBe(true)
  expect(pointInContours(local(30, 30), rings)).toBe(false)
  expect(pointInContours(local(10, 100), rings)).toBe(true)
  expect(pointInContours(local(125, 5), rings)).toBe(true)
  editor.undo(); expect(editor.state.doc).toEqual(before)
})

test('flatten bakes a nested boolean with its own operation before the outer one', async () => {
  const corner = node('rectangle', 0, 0, 20, 20)
  const big = node('rectangle', 0, 0, 80, 80)
  const hole = node('rectangle', 30, 30, 20, 20)
  const editor = editorWithGeometry([corner, big, hole])
  editor.select([big.id, hole.id])
  editor.group(false, 'subtract')
  const inner = editor.state.selection[0]
  editor.select([corner.id, inner])
  editor.group(false, 'union')
  const outer = editor.state.selection[0]
  expect(editor.state.doc.nodes[outer].booleanOperation).toBe('union')
  expect(editor.state.doc.nodes[inner].booleanOperation).toBe('subtract')
  await editor.flattenSelection()
  const vector = editor.state.doc.nodes[editor.state.selection[0]]
  const m = inverse(vector.transform)
  const local = (x: number, y: number) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] })
  const rings = contours(vector)
  expect(pointInContours(local(10, 10), rings)).toBe(true)
  expect(pointInContours(local(60, 60), rings)).toBe(true)
  expect(pointInContours(local(40, 40), rings)).toBe(false)
})

test('flatten outlines non-empty text into vector paths while refusing slices (#4643)', async () => {
  const text = node('text', 0, 0, 80, 24)
  text.text = 'Hi'
  const slice = node('slice', 100, 0, 40, 40)
  const editor = editorWithGeometry([text, slice])
  editor.select([text.id])
  const before = editor.state.doc
  await editor.flattenSelection()
  const flattened = editor.state.doc.nodes[editor.state.selection[0]]
  expect(flattened.kind).toBe('vector')
  expect(flattened.network?.vertices.length).toBeGreaterThan(0)
  editor.undo()
  expect(editor.state.doc).toEqual(before)

  editor.select([slice.id])
  const beforeSlice = editor.state.doc
  await editor.flattenSelection()
  expect(editor.state.doc).toBe(beforeSlice)
  expect(editor.state.message).toContain('不能展平')
})

test('#2618 flattening a subtract boolean keeps the group fill instead of the subtracted hole', async () => {
  const base = node('rectangle', 0, 0, 80, 80)
  base.fills = [paint('#ef4444')]
  const hole = node('ellipse', 20, 10, 30, 30)
  hole.fills = [paint('#3b82f6')]
  const editor = editorWithGeometry([base, hole])
  editor.select([base.id, hole.id])
  editor.group(false, 'subtract')
  const booleanId = editor.state.selection[0]
  expect(editor.state.doc.nodes[booleanId].fills[0].color).toBe('#ef4444')
  await editor.flattenSelection()
  const vector = editor.state.doc.nodes[editor.state.selection[0]]
  expect(vector.kind).toBe('vector')
  expect(vector.fills.map(fill => fill.color)).toEqual(['#ef4444'])
  expect(vector.strokes).toEqual([])
})

test('#4414 flattening a frame child keeps parent-local coordinates and world placement', async () => {
  const frame = node('frame', 180, 182, 400, 320), child = node('rectangle', 40, 40, 80, 60)
  frame.children = [child.id]
  const editor = editorWithGeometry([frame, child], [frame.id])
  editor.select([child.id])
  const before = editor.state.doc, worldBefore = worldMatrix(before, child.id)
  await editor.flattenSelection()
  const id = editor.state.selection[0], vector = editor.state.doc.nodes[id]
  expect(editor.state.message).not.toContain('展平没有产生轮廓')
  expect(vector.kind).toBe('vector')
  expect(vector.transform).toEqual([1, 0, 0, 1, 40, 40])
  expect(editor.state.doc.nodes[frame.id].children).toEqual([id])
  worldMatrix(editor.state.doc, id).forEach((value, index) => expect(value).toBeCloseTo(worldBefore[index], 8))
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('#4414 flattening a group child keeps parent-local coordinates and world placement', async () => {
  const group = node('group', 120, 80, 200, 160), child = node('ellipse', 25, 30, 50, 40)
  group.children = [child.id]
  const editor = editorWithGeometry([group, child], [group.id])
  editor.select([child.id])
  const before = editor.state.doc, worldBefore = worldMatrix(before, child.id)
  await editor.flattenSelection()
  const id = editor.state.selection[0], vector = editor.state.doc.nodes[id]
  expect(editor.state.message).not.toContain('展平没有产生轮廓')
  expect(vector.kind).toBe('vector')
  expect(vector.transform[4]).toBeCloseTo(25, 8)
  expect(vector.transform[5]).toBeCloseTo(30, 8)
  expect(editor.state.doc.nodes[group.id].children).toEqual([id])
  worldMatrix(editor.state.doc, id).forEach((value, index) => expect(value).toBeCloseTo(worldBefore[index], 8))
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('#4414 flattening a child inside a rotated and scaled frame keeps parent-local geometry', async () => {
  const frame = node('frame', 140, 60, 400, 320)
  frame.transform = [1.4, 0.8, -0.3, 1.1, 140, 60]
  const child = node('rectangle', 30, 25, 50, 40)
  child.transform = [0.9, 0.2, -0.2, 0.9, 30, 25]
  frame.children = [child.id]
  const editor = editorWithGeometry([frame, child], [frame.id])
  editor.select([child.id])
  const before = editor.state.doc, worldBefore = worldMatrix(before, child.id)
  const expectedCorners = boxPoints({ x: 0, y: 0, width: child.width, height: child.height }).map(point => apply(child.transform, point))
  const expected = bounds(expectedCorners)
  await editor.flattenSelection()
  const id = editor.state.selection[0], vector = editor.state.doc.nodes[id]
  expect(editor.state.message).not.toContain('展平没有产生轮廓')
  expect(vector.kind).toBe('vector')
  expect(vector.transform[0]).toBe(1); expect(vector.transform[1]).toBe(0)
  expect(vector.transform[2]).toBe(0); expect(vector.transform[3]).toBe(1)
  expect(vector.transform[4]).toBeCloseTo(expected.x, 8)
  expect(vector.transform[5]).toBeCloseTo(expected.y, 8)
  expect(vector.transform[4]).not.toBeCloseTo(-140, 3)
  const worldAfter = worldMatrix(editor.state.doc, id)
  const worldCorners = (vector.network?.vertices ?? []).map(vertex => apply(worldAfter, vertex))
  const actual = bounds(worldCorners)
  const expectedWorld = bounds(boxPoints({ x: 0, y: 0, width: child.width, height: child.height }).map(point => apply(worldBefore, point)))
  expect(actual.x).toBeCloseTo(expectedWorld.x, 6)
  expect(actual.y).toBeCloseTo(expectedWorld.y, 6)
  expect(actual.width).toBeCloseTo(expectedWorld.width, 6)
  expect(actual.height).toBeCloseTo(expectedWorld.height, 6)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

const lineCases = [
  { name: 'horizontal', start: { x: 10, y: 20 }, pointer: { x: 110, y: 20 } },
  { name: 'vertical', start: { x: 30, y: 10 }, pointer: { x: 30, y: 110 } },
  { name: 'diagonal', start: { x: 10, y: 10 }, pointer: { x: 110, y: 60 } },
] as const
test.each(lineCases)('#4414 flattening a $name open line keeps its endpoint vector without error', async ({ start, pointer }) => {
  const resolved = resolveShapeCreation(createShapeSeed('line'), { anchor: start, pointer, screenDistance: 20 })
  const line = resolved.node
  const editor = editorWithGeometry([line])
  editor.select([line.id])
  const before = editor.state.doc
  const worldBefore = worldMatrix(before, line.id)
  const endpointsBefore = (line.network?.vertices ?? []).map(vertex => apply(worldBefore, vertex))
  await editor.flattenSelection()
  expect(editor.state.message).not.toContain('展平没有产生轮廓')
  const id = editor.state.selection[0], vector = editor.state.doc.nodes[id]
  expect(vector.kind).toBe('vector')
  expect(vector.network?.vertices).toHaveLength(2)
  expect(vector.network?.edges).toHaveLength(1)
  expect(vector.fills).toEqual([])
  expect(vector.strokes.map(item => item.paint.color)).toEqual(line.strokes.map(item => item.paint.color))
  const worldAfter = worldMatrix(editor.state.doc, id)
  const endpointsAfter = (vector.network?.vertices ?? []).map(vertex => apply(worldAfter, vertex))
  expect(endpointsAfter).toHaveLength(endpointsBefore.length)
  for (const endpoint of endpointsBefore) {
    expect(endpointsAfter.some(other => Math.hypot(other.x - endpoint.x, other.y - endpoint.y) < 1e-6)).toBe(true)
  }
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('#2618 flattening one open stroked vector keeps the editable open stroke', async () => {
  const line = node('vector', 10, 10, 100, 40)
  line.fills = []
  line.strokes = [{ ...stroke('#2563eb', 4), cap: 'round', join: 'round' }]
  line.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 50, y: 40 }, { id: 'c', x: 100, y: 0 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }],
  }
  const editor = editorWithGeometry([line])
  editor.select([line.id])
  await editor.flattenSelection()
  expect(editor.state.message).not.toContain('展平没有产生轮廓')
  const vector = editor.state.doc.nodes[editor.state.selection[0]]
  expect(vector.kind).toBe('vector')
  expect(vector.network!.vertices.length).toBeGreaterThan(2)
  // Flatten preserves open editable strokes; only Outline Stroke may convert
  // them to a filled contour.
  expect(vector.fills).toEqual([])
  expect(vector.strokes.map(item => item.paint.color)).toEqual(['#2563eb'])
})
