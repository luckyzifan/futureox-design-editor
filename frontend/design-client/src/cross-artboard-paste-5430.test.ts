import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { allParents } from './geometry'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

function twoFrames() {
  const doc = blank('cross-artboard paste #5430')
  const frame1 = node('frame', 0, 0, 200, 200)
  const frame2 = node('frame', 300, 0, 200, 200)
  const itemA = node('rectangle', 30, 30, 20, 20)
  const itemB = node('rectangle', 110, 110, 30, 30)
  frame1.name = 'Frame1'
  frame2.name = 'Frame2'
  itemA.name = 'ItemA'
  itemB.name = 'ItemB'
  frame1.children = [itemA.id]
  frame2.children = [itemB.id]
  doc.nodes = Object.fromEntries([frame1, frame2, itemA, itemB].map(n => [n.id, n]))
  doc.pages[0].children = [frame1.id, frame2.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, frame1, frame2, itemA, itemB }
}

test('#5430 repeated paste of cross-artboard multi-selection keeps one matching copy per source frame', () => {
  const { editor, frame1, frame2, itemA, itemB } = twoFrames()
  const before = editor.state.doc
  editor.select([itemA.id, itemB.id])
  editor.copy()
  editor.pasteToSelection()
  const first = editor.state.selection
  expect(first).toHaveLength(2)
  expect(editor.state.doc.nodes[frame1.id].children).toHaveLength(2)
  expect(editor.state.doc.nodes[frame2.id].children).toHaveLength(2)
  expect(editor.state.doc.nodes[frame1.id].children.every(id => editor.state.doc.nodes[id].name === 'ItemA')).toBe(true)
  expect(editor.state.doc.nodes[frame2.id].children.every(id => editor.state.doc.nodes[id].name === 'ItemB')).toBe(true)

  editor.pasteToSelection()
  const second = editor.state.selection
  expect(second).toHaveLength(2)
  expect(new Set(second).size).toBe(2)
  const children1 = editor.state.doc.nodes[frame1.id].children
  const children2 = editor.state.doc.nodes[frame2.id].children
  expect(children1).toHaveLength(3)
  expect(children2).toHaveLength(3)
  expect(children1.every(id => editor.state.doc.nodes[id].name === 'ItemA')).toBe(true)
  expect(children2.every(id => editor.state.doc.nodes[id].name === 'ItemB')).toBe(true)
  expect(children1).toContain(itemA.id)
  expect(children2).toContain(itemB.id)
  const parents = allParents(editor.state.doc)
  expect(parents.get(second[0])).toBe(frame1.id)
  expect(parents.get(second[1])).toBe(frame2.id)
  expect(editor.state.doc.nodes[second[0]].transform[4]).toBeCloseTo(50, 6)
  expect(editor.state.doc.nodes[second[0]].transform[5]).toBeCloseTo(50, 6)
  expect(editor.state.doc.nodes[second[1]].transform[4]).toBeCloseTo(130, 6)
  expect(editor.state.doc.nodes[second[1]].transform[5]).toBeCloseTo(130, 6)
  expect(editor.state.doc.pages[0].children).toEqual([frame1.id, frame2.id])

  editor.undo()
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('#5430 repeated paste of cross-artboard container copies stays sibling under source frames', () => {
  const doc = blank('container cross-artboard paste #5430')
  const frame1 = node('frame', 0, 0, 200, 200)
  const frame2 = node('frame', 300, 0, 200, 200)
  const groupA = node('group', 20, 20, 60, 60)
  const childA = node('rectangle', 5, 5, 10, 10)
  const groupB = node('group', 40, 40, 50, 50)
  const childB = node('rectangle', 6, 6, 12, 12)
  groupA.name = 'GroupA'
  groupB.name = 'GroupB'
  groupA.children = [childA.id]
  groupB.children = [childB.id]
  frame1.children = [groupA.id]
  frame2.children = [groupB.id]
  doc.nodes = Object.fromEntries([frame1, frame2, groupA, groupB, childA, childB].map(n => [n.id, n]))
  doc.pages[0].children = [frame1.id, frame2.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([groupA.id, groupB.id])
  editor.copy()
  editor.pasteToSelection()
  editor.pasteToSelection()
  const children1 = editor.state.doc.nodes[frame1.id].children
  const children2 = editor.state.doc.nodes[frame2.id].children
  expect(children1).toHaveLength(3)
  expect(children2).toHaveLength(3)
  expect(children1.every(id => editor.state.doc.nodes[id].name === 'GroupA')).toBe(true)
  expect(children2.every(id => editor.state.doc.nodes[id].name === 'GroupB')).toBe(true)
  for (const id of children1) expect(editor.state.doc.nodes[id].children).toHaveLength(1)
  for (const id of children2) expect(editor.state.doc.nodes[id].children).toHaveLength(1)
  expect(editor.state.selection).toHaveLength(2)
  const parents = allParents(editor.state.doc)
  expect(parents.get(editor.state.selection[0])).toBe(frame1.id)
  expect(parents.get(editor.state.selection[1])).toBe(frame2.id)
})

test('#5430 repeated paste still targets multiple selected frames for a single copied layer', () => {
  const doc = blank('multi-frame target paste')
  const source = node('frame', 0, 0, 100, 100)
  const targetA = node('frame', 200, 0, 100, 100)
  const targetB = node('frame', 400, 0, 100, 100)
  const item = node('rectangle', 10, 10, 20, 20)
  source.children = [item.id]
  doc.nodes = Object.fromEntries([source, targetA, targetB, item].map(n => [n.id, n]))
  doc.pages[0].children = [source.id, targetA.id, targetB.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([item.id])
  editor.copy()
  editor.select([targetA.id, targetB.id])
  editor.pasteToSelection()
  editor.pasteToSelection()
  expect(editor.state.doc.nodes[targetA.id].children).toHaveLength(2)
  expect(editor.state.doc.nodes[targetB.id].children).toHaveLength(2)
  expect(editor.state.doc.pages[0].children).toEqual([source.id, targetA.id, targetB.id])
})

test('#5430 repeated paste survives re-importing the same clipboard packet', () => {
  const { editor, frame1, frame2, itemA, itemB } = twoFrames()
  editor.select([itemA.id, itemB.id])
  const packet = editor.exportClipboard()!
  editor.pasteToSelection()
  editor.importClipboard(packet)
  editor.pasteToSelection()
  expect(editor.state.doc.nodes[frame1.id].children).toHaveLength(3)
  expect(editor.state.doc.nodes[frame2.id].children).toHaveLength(3)
  expect(editor.state.doc.nodes[frame1.id].children.every(id => editor.state.doc.nodes[id].name === 'ItemA')).toBe(true)
  expect(editor.state.doc.nodes[frame2.id].children.every(id => editor.state.doc.nodes[id].name === 'ItemB')).toBe(true)
})
