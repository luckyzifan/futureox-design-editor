import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { allParents, worldMatrix } from './geometry'
import { blank, defaultLayout, defaultSizing, node, type DesignDocument, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})
function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
function layoutFrame(name: string, x: number, width: number, height: number, layout = true) {
  const frame = node('frame', x, 0, width, height)
  frame.name = name
  if (layout) frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0] }
  return frame
}
function flowFixture() {
  const doc = blank('flow sizing')
  const source = layoutFrame('Source', 0, 200, 120)
  const target = layoutFrame('Target', 320, 140, 100)
  const clipped = layoutFrame('Clipped', 320, 50, 50, false)
  clipped.clip = true
  const child = node('rectangle', 0, 0, 80, 40)
  child.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
  source.children = [child.id]
  const nodes: DesignNode[] = [source, target, clipped, child]
  doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = [source.id, target.id, clipped.id]
  return { doc, source, target, clipped, child }
}

test('multi-frame alignment from Editor.align keeps every child inside its own frame', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('multi-frame align')
  const left = node('frame', 0, 0, 200, 100)
  const right = node('frame', 400, 0, 200, 100)
  const a = node('rectangle', 30, 20, 60, 30)
  const b = node('rectangle', 500, 50, 40, 20)
  left.children = [a.id]
  right.children = [b.id]
  doc.nodes = Object.fromEntries([left, right, a, b].map(item => [item.id, item]))
  doc.pages[0].children = [left.id, right.id]
  const editor = editorFor(doc)
  editor.select([a.id, b.id])

  const preview = editor.selectionAlignmentPlan('x', 'end')
  expect(preview.patches).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: a.id }),
    expect.objectContaining({ id: b.id }),
  ]))
  const previewB = preview.patches.find(patch => patch.id === b.id)!
  expect(previewB.transform[4]).toBeCloseTo(160, 8)

  editor.align('x', 'end')
  expect(editor.state.doc.nodes[left.id].children).toEqual([a.id])
  expect(editor.state.doc.nodes[right.id].children).toEqual([b.id])
  expect(editor.state.doc.nodes[a.id].transform[4]).toBeCloseTo(140, 8)
  expect(editor.state.doc.nodes[b.id].transform[4]).toBeCloseTo(160, 8)
  expect(worldMatrix(editor.state.doc, a.id)[4]).toBeCloseTo(140, 8)
  expect(worldMatrix(editor.state.doc, b.id)[4]).toBeCloseTo(560, 8)

  editor.undo()
  editor.align('y', 'center')
  expect(editor.state.doc.nodes[a.id].transform[5]).toBeCloseTo(35, 8)
  expect(editor.state.doc.nodes[b.id].transform[5]).toBeCloseTo(40, 8)
})

test('Alt-drag duplicated flow Fill child to free canvas normalizes sizing to fixed', () => {
  const { doc, source, child } = flowFixture()
  const editor = editorFor(doc)
  const page = editor.state.page
  editor.select([child.id])
  editor.begin('拖动复制')
  const [copy] = editor.moveDuplication(true, [child.id])
  expect(editor.state.doc.nodes[copy].sizing).toMatchObject({ absolute: true, width: 'fixed', height: 'fixed' })
  const point = { x: 100, y: 300 }
  expect(editor.preview({ [copy]: { transform: [1, 0, 0, 1, 100, 300] } },
    { ids: [copy], point, force: false, preserveParent: false, allowOversize: true })).toBe(true)
  editor.finishCanvasMove(point, false, false, false, true)
  editor.commit()
  expect(allParents(editor.state.doc).get(copy)).toBe(page)
  expect(editor.state.doc.nodes[copy].sizing).toMatchObject({ width: 'fixed', height: 'fixed', absolute: false })
  expect(editor.state.doc.nodes[copy].sizing?.width).not.toBe('fill')
  expect(editor.state.doc.nodes[source.id].children).toContain(child.id)
})

test('Alt-drag duplication into another auto layout frame keeps absolute drop fixed and absolute', () => {
  const { doc, target, child } = flowFixture()
  const editor = editorFor(doc)
  editor.select([child.id])
  editor.begin('拖动复制')
  const [copy] = editor.moveDuplication(true, [child.id])
  const point = { x: 420, y: 70 }
  expect(editor.preview({ [copy]: { transform: [1, 0, 0, 1, 420, 70] } },
    { ids: [copy], point, force: false, preserveParent: false, allowOversize: true })).toBe(true)
  editor.finishCanvasMove(point, false, true, false, true)
  editor.commit()
  expect(allParents(editor.state.doc).get(copy)).toBe(target.id)
  expect(editor.state.doc.nodes[copy].sizing).toMatchObject({ width: 'fixed', height: 'fixed', absolute: true })
})

test('oversize duplicated child stays inside a clipped frame when oversize drops are allowed', () => {
  const { doc, clipped, child } = flowFixture()
  const editor = editorFor(doc)
  editor.select([child.id])
  editor.begin('拖动复制')
  const [copy] = editor.moveDuplication(true, [child.id])
  const point = { x: 340, y: 20 }
  expect(editor.preview({ [copy]: { transform: [1, 0, 0, 1, 340, 20] } },
    { ids: [copy], point, force: false, preserveParent: false, allowOversize: true })).toBe(true)
  editor.finishCanvasMove(point, false, false, false, true)
  editor.commit()
  expect(allParents(editor.state.doc).get(copy)).toBe(clipped.id)
  expect(editor.state.doc.pages[0].children).not.toContain(copy)
  expect(editor.state.doc.nodes[copy].sizing).toMatchObject({ width: 'fixed', height: 'fixed', absolute: false })
})

test('dragging a Fill flow child out of auto layout normalizes restored sizing for the free parent', () => {
  const { doc, child } = flowFixture()
  const editor = editorFor(doc)
  const page = editor.state.page
  editor.select([child.id])
  editor.begin('拖动')
  editor.previewFreeMove([child.id], true)
  const point = { x: 80, y: 240 }
  expect(editor.preview({ [child.id]: { transform: [1, 0, 0, 1, 80, 240] } },
    { ids: [child.id], point, force: false, preserveParent: false, allowOversize: true })).toBe(true)
  editor.finishCanvasMove(point, false, false, false, true)
  editor.commit()
  expect(allParents(editor.state.doc).get(child.id)).toBe(page)
  expect(editor.state.doc.nodes[child.id].sizing).toMatchObject({ width: 'fixed', height: 'fixed', absolute: false })
})

test('finishMoveDuplication normalizes flow sizing against the destination parent', () => {
  const { doc, child } = flowFixture()
  const editor = editorFor(doc)
  const page = editor.state.page
  editor.select([child.id])
  editor.begin('拖动复制')
  const [copy] = editor.moveDuplication(true, [child.id])
  const point = { x: 80, y: 260 }
  expect(editor.preview({ [copy]: { transform: [1, 0, 0, 1, 80, 260] } },
    { ids: [copy], point, force: false, preserveParent: false, allowOversize: true })).toBe(true)
  editor.finishMoveDuplication(point)
  editor.commit()
  expect(allParents(editor.state.doc).get(copy)).toBe(page)
  expect(editor.state.doc.nodes[copy].sizing).toMatchObject({ width: 'fixed', height: 'fixed', absolute: false })
})
