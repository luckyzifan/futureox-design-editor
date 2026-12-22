import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blocksLockedSelectionPointer, isEffectivelyHidden, isEffectivelyLocked, opensDirectLayerPicker } from './layer-lock'
import { layerDropPlan } from './layer-drop'
import { blank, node } from './model'
import { translate } from './geometry'

afterEach(() => interfacePreference.reset())

function scene() {
  const doc = blank('locks')
  const frame = node('frame', 0, 0, 300, 200)
  const child = node('rectangle', 20, 30, 40, 50)
  const sibling = node('rectangle', 180, 30, 40, 50)
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child, [sibling.id]: sibling }
  doc.pages[0].children = [frame.id, sibling.id]
  return { doc, frame, child, sibling, page: doc.pages[0].id }
}

test('effective lock and hidden walk the ancestor chain and stop at the page', () => {
  const { doc, frame, child, sibling } = scene()
  expect(isEffectivelyLocked(doc, child.id)).toBe(false)
  expect(isEffectivelyHidden(doc, child.id)).toBe(false)
  frame.locked = true
  frame.visible = false
  expect(isEffectivelyLocked(doc, child.id)).toBe(true)
  expect(isEffectivelyLocked(doc, frame.id)).toBe(true)
  expect(isEffectivelyLocked(doc, sibling.id)).toBe(false)
  expect(isEffectivelyHidden(doc, child.id)).toBe(true)
  expect(isEffectivelyHidden(doc, sibling.id)).toBe(false)
})

test('cyclic ancestry blocks edits and visibility traversal', () => {
  const { doc, frame, child } = scene()
  const parents = new Map([[frame.id, child.id], [child.id, frame.id]])
  expect(isEffectivelyLocked(doc, child.id, parents)).toBe(true)
  expect(isEffectivelyHidden(doc, child.id, parents)).toBe(true)
})

test('locking prevents a selected locked layer from dragging the parent hit behind it', () => {
  const { doc, frame, child, sibling } = scene()
  child.locked = true
  const corners = [{ x: 20, y: 30 }, { x: 60, y: 30 }, { x: 60, y: 80 }, { x: 20, y: 80 }]
  expect(blocksLockedSelectionPointer(doc, [child.id], { x: 40, y: 50 }, corners, frame.id)).toBe(true)
  // Device-pixel hit tolerance lets a thin locked bar own a press outside its exact bounds.
  expect(blocksLockedSelectionPointer(doc, [child.id], { x: 40, y: 26 }, corners, child.id)).toBe(true)
  expect(blocksLockedSelectionPointer(doc, [child.id], { x: 40, y: 50 }, corners, sibling.id)).toBe(false)
  expect(blocksLockedSelectionPointer(doc, [child.id], { x: 100, y: 100 }, corners, frame.id)).toBe(false)
  frame.locked = true
  expect(blocksLockedSelectionPointer(doc, [frame.id], { x: 40, y: 50 }, corners, child.id)).toBe(true)
})

test('Sketch property edits refuse a locked layer and a child of a locked parent', () => {
  const { doc, frame, child } = scene()
  frame.locked = true
  const editor = new Editor(doc)
  interfacePreference.set({ uiMode: 'sketch' })
  const before = editor.state.doc
  editor.updateProperties([child.id], { width: 80 })
  expect(editor.state.doc).toBe(before)
  editor.update([child.id], { width: 33 }, '修改属性')
  expect(editor.state.doc).toBe(before)
  editor.change('lock child', draft => {
    draft.nodes[frame.id].locked = false
    draft.nodes[child.id].locked = true
  })
  const lockedChild = editor.state.doc
  editor.updateProperties([child.id], { width: 80 })
  expect(editor.state.doc).toBe(lockedChild)
  editor.update([child.id], { locked: false }, '切换锁定')
  expect(editor.state.doc.nodes[child.id].locked).toBe(false)
  editor.dispose()
})

test('Figma sidebar edits can change a locked layer; canvas updates still refuse an ancestor lock', () => {
  const { doc, frame, child } = scene()
  child.locked = true
  const editor = new Editor(doc)
  interfacePreference.set({ uiMode: 'figma' })
  editor.update([child.id], { width: 80 }, '修改属性')
  expect(editor.state.doc.nodes[child.id].width).toBe(40)
  editor.updateProperties([child.id], { width: 88 })
  expect(editor.state.doc.nodes[child.id].width).toBe(88)
  editor.undo()
  editor.change('lock parent', draft => {
    draft.nodes[child.id].locked = false
    draft.nodes[frame.id].locked = true
  })
  editor.update([child.id], { width: 70 }, '修改属性')
  expect(editor.state.doc.nodes[child.id].width).toBe(40)
  editor.updateProperties([child.id], { width: 70 })
  expect(editor.state.doc.nodes[child.id].width).toBe(70)
  editor.dispose()
})

test('a mixed locked selection does not move or delete the unlocked layer', () => {
  const { doc, child, sibling } = scene()
  child.locked = true
  const editor = new Editor(doc)
  editor.select([child.id, sibling.id])
  const before = editor.state.doc
  expect(editor.selectionSplitsLocked()).toBe(true)
  editor.transformSelection(translate(15, 0), '微移图层')
  editor.remove()
  expect(editor.state.doc).toBe(before)
  expect(editor.state.doc.nodes[sibling.id].transform[4]).toBe(180)
  editor.dispose()
})

test('locked drags have no drop plan and a locked ancestor rejects the destination', () => {
  const { doc, frame, child, sibling, page } = scene()
  child.locked = true
  expect(layerDropPlan(doc, page, [child.id], sibling.id, 'above')).toBeUndefined()
  const inner = node('frame', 10, 10, 80, 80)
  frame.locked = true
  frame.children = [child.id, inner.id]
  child.locked = false
  doc.nodes[inner.id] = inner
  const editor = new Editor(doc)
  editor.reparentMany([sibling.id], inner.id)
  expect(editor.state.doc.nodes[inner.id].children).toEqual([])
  expect(editor.state.doc.pages[0].children).toContain(sibling.id)
  editor.dispose()
})

test('direct layer picker matches Sketch shift-right-click and Figma command or control right-click', () => {
  const event = { shiftKey: false, altKey: false, metaKey: false, ctrlKey: false }
  expect(opensDirectLayerPicker('sketch', { ...event, shiftKey: true }, 'mac')).toBe(true)
  expect(opensDirectLayerPicker('sketch', event, 'mac')).toBe(false)
  expect(opensDirectLayerPicker('figma', { ...event, metaKey: true }, 'mac')).toBe(true)
  expect(opensDirectLayerPicker('figma', { ...event, ctrlKey: true }, 'mac')).toBe(false)
  expect(opensDirectLayerPicker('figma', { ...event, ctrlKey: true }, 'linux')).toBe(true)
  expect(opensDirectLayerPicker('figma', { ...event, metaKey: true }, 'windows')).toBe(false)
  expect(opensDirectLayerPicker('figma', { ...event, ctrlKey: true, shiftKey: true }, 'linux')).toBe(false)
  expect(opensDirectLayerPicker('figma', { ...event, ctrlKey: true, altKey: true }, 'linux')).toBe(false)
})
