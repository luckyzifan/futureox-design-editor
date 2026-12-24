import { afterEach, expect, test } from 'vitest'
import { autoLayoutDropPreview } from './auto-layout-drop'
import { Editor } from './engine'
import { allParents } from './geometry'
import { blank, defaultLayout, node, type Matrix } from './model'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

function horizontalFixture() {
  const doc = blank('Auto layout drop')
  const frame = node('frame', 0, 0, 260, 80)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [16, 16, 16, 16] }
  const a = node('rectangle', 0, 0, 60, 40), b = node('rectangle', 0, 0, 60, 40), c = node('rectangle', 0, 0, 60, 40)
  frame.children = [a.id, b.id, c.id]
  doc.nodes = Object.fromEntries([frame, a, b, c].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, frameId: frame.id, aId: a.id, bId: b.id, cId: c.id }
}

function verticalFixture() {
  const doc = blank('Vertical drop')
  const frame = node('frame', 0, 0, 140, 220)
  frame.layout = { ...defaultLayout(), mode: 'vertical', gap: 10, padding: [16, 16, 16, 16] }
  const a = node('rectangle', 0, 0, 60, 40), b = node('rectangle', 0, 0, 60, 40)
  frame.children = [a.id, b.id]
  doc.nodes = Object.fromEntries([frame, a, b].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, frameId: frame.id, aId: a.id, bId: b.id }
}

test('horizontal reorder exposes a vertical blue drop slot matching the previewed order and panel snapshot', () => {
  const { editor, frameId, aId, bId, cId } = horizontalFixture()
  const start = editor.state.doc.nodes[bId]
  expect(start.transform[4]).toBeCloseTo(86, 8)
  editor.select([bId])
  editor.panelSnapshot()
  editor.begin('Move')
  expect(editor.previewLayoutOrder(bId, { x: 20, y: 24 })).toBe(true)
  expect(editor.state.doc.nodes[frameId].children).toEqual([bId, aId, cId])
  expect(editor.panelSnapshot().doc).toBe(editor.state.doc)
  const drop = autoLayoutDropPreview(editor.state.doc, bId, { x: 20, y: 24 })
  expect(drop).toMatchObject({
    containerId: frameId, mode: 'horizontal', orientation: 'vertical',
    insertionIndex: 0, order: [bId, aId, cId],
  })
  expect(drop).not.toBeNull()
  if (drop) {
    expect(drop.line.x1).toBeCloseTo(drop.line.x2, 8)
    expect(drop.line.y2).toBeGreaterThan(drop.line.y1)
    const box = editor.state.doc.nodes[bId]
    expect(drop.line.x1).toBeCloseTo(box.transform[4] - 5, 8)
  }
  expect(editor.previewLayoutOrder(bId, { x: 230, y: 24 })).toBe(true)
  expect(editor.state.doc.nodes[frameId].children).toEqual([aId, cId, bId])
  const endDrop = autoLayoutDropPreview(editor.state.doc, bId, { x: 230, y: 24 })
  expect(endDrop).toMatchObject({ orientation: 'vertical', insertionIndex: 2, order: [aId, cId, bId] })
  expect(endDrop?.line.x1).toBeCloseTo(editor.state.doc.nodes[bId].transform[4] - 5, 8)
  editor.commit()
  expect(editor.state.doc.nodes[frameId].children).toEqual([aId, cId, bId])
  expect(editor.panelSnapshot().doc).toBe(editor.state.doc)
})

test('vertical reorder exposes a horizontal drop line across the inner width', () => {
  const { editor, frameId, aId, bId } = verticalFixture()
  editor.select([bId])
  editor.begin('Move')
  expect(editor.previewLayoutOrder(bId, { x: 24, y: 20 })).toBe(true)
  expect(editor.state.doc.nodes[frameId].children).toEqual([bId, aId])
  const drop = autoLayoutDropPreview(editor.state.doc, bId, { x: 24, y: 20 })
  expect(drop).toMatchObject({ containerId: frameId, mode: 'vertical', orientation: 'horizontal', insertionIndex: 0, order: [bId, aId] })
  expect(drop).not.toBeNull()
  if (drop) {
    expect(drop.line.y1).toBeCloseTo(drop.line.y2, 8)
    expect(drop.line.x2).toBeGreaterThan(drop.line.x1)
    expect(drop.line.x1).toBeCloseTo(16, 8)
    expect(drop.line.x2).toBeCloseTo(124, 8)
    expect(drop.line.y1).toBeCloseTo(editor.state.doc.nodes[bId].transform[5] - 5, 8)
  }
  editor.cancel()
})

test('page drop previews the exact auto-layout insertion gap and release lands on it', () => {
  const { editor, frameId, aId, bId, cId } = horizontalFixture()
  const free = node('rectangle', 500, 120, 60, 40)
  editor.change('Add free rectangle', draft => {
    draft.nodes[free.id] = free
    draft.pages[0].children.push(free.id)
  })
  const freeId = free.id
  editor.select([freeId])
  editor.begin('Move')
  const point = { x: 80, y: 44 }
  const patches = { [freeId]: { transform: [1, 0, 0, 1, 70, 24] as Matrix } }
  expect(editor.preview(patches, { ids: [freeId], point, force: false, preserveParent: false, allowOversize: true })).toBe(true)
  expect(allParents(editor.state.doc).get(freeId)).toBe(frameId)
  expect(editor.panelSnapshot().doc).toBe(editor.state.doc)
  const drop = autoLayoutDropPreview(editor.state.doc, freeId, point)
  expect(drop).toMatchObject({
    containerId: frameId, mode: 'horizontal', orientation: 'vertical',
    insertionIndex: 1, beforeId: bId, order: [aId, freeId, bId, cId],
  })
  expect(drop).not.toBeNull()
  if (drop) expect(drop.line.x1).toBeCloseTo(81, 8)
  editor.finishCanvasMove(point, false, false, false, true)
  editor.commit()
  expect(editor.state.doc.nodes[frameId].children).toEqual([aId, freeId, bId, cId])
  const placed = editor.state.doc.nodes[freeId]
  expect(placed.sizing?.absolute).not.toBe(true)
  expect(placed.transform[4]).toBeCloseTo(86, 8)
  expect(drop?.line.x1).toBeCloseTo(placed.transform[4] - 5, 8)
})

test('empty auto-layout frame previews the start padding gap', () => {
  const doc = blank('Empty drop')
  const frame = node('frame', 100, 100, 180, 100)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [16, 16, 16, 16] }
  const free = node('rectangle', 400, 120, 60, 40)
  doc.nodes = { [frame.id]: frame, [free.id]: free }
  doc.pages[0].children = [frame.id, free.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([free.id])
  editor.begin('Move')
  const point = { x: 180, y: 140 }
  expect(editor.preview({ [free.id]: { transform: [1, 0, 0, 1, 400, 120] } },
    { ids: [free.id], point, force: false, preserveParent: false, allowOversize: true })).toBe(true)
  const drop = autoLayoutDropPreview(editor.state.doc, free.id, point)
  expect(drop).toMatchObject({ containerId: frame.id, orientation: 'vertical', insertionIndex: 0, order: [free.id] })
  expect(drop?.line.x1).toBeCloseTo(116, 8)
  editor.cancel()
})
