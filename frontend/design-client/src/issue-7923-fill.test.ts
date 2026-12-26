import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { allParents } from './geometry'
import { selectionParentBounds } from './canvas-view'
import { canSizeToFill, sizeSelectionToFill } from './sketch-sizing-commands'
import { registerPendingEdit } from './pending-edits'

const original = interfacePreference.getSnapshot()
const editors: Editor[] = []
beforeEach(() => interfacePreference.set({ uiMode: 'sketch', locale: 'en' }))
afterEach(() => {
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.set(original)
})
function scene(angle = 0, width = 400, height = 200) {
  const d = blank(), frame = node('frame', 50, 50, width, height), child = node('rectangle', 0, 0, 100, 40)
  child.transform = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 30, 35]
  frame.children = [child.id]
  d.nodes = { [frame.id]: frame, [child.id]: child }
  d.pages[0].children = [frame.id]
  return { d, frame, child, open() {
    const editor = new Editor(d)
    editors.push(editor)
    editor.select([child.id])
    return editor
  } }
}

test('hidden children, descendants of hidden containers and connectors are ineligible', () => {
  const { d, child, frame } = scene()
  const check = () => canSizeToFill(d, [child.id], allParents(d))
  expect(check()).toBe(true)
  child.visible = false
  expect(check()).toBe(false)
  child.visible = true
  frame.visible = false
  expect(check()).toBe(false)
  frame.visible = true
  child.kind = 'line'
  child.connector = { from: { point: { x: 0, y: 0 } }, to: { point: { x: 100, y: 40 } }, style: 'straight' }
  expect(check()).toBe(false)
})

test('a 45 degree width fill fits the largest unsheared square and centers it in the frame', () => {
  const { child, open } = scene(Math.PI / 4)
  const e = open()
  const before = e.state.doc.nodes[child.id]
  expect(sizeSelectionToFill(e, ['width'])).toBe(true)
  const box = selectionParentBounds(e.state.doc, child.id)
  expect(box.width).toBeCloseTo(200, 5)
  expect(box.height).toBeCloseTo(200, 5)
  expect(box.x).toBeCloseTo(100, 5)
  expect(box.y).toBeCloseTo(0, 5)
  expect(e.state.doc.nodes[child.id].transform.slice(0, 4)).toEqual(before.transform.slice(0, 4))
  expect(e.undoLabel).toMatch(/width/i)
  e.undo()
  expect(e.state.doc.nodes[child.id]).toEqual(before)
})

test('when feasible a rotated fill solves both extents exactly and keeps the original linear transform', () => {
  const { child, open } = scene(-Math.PI / 6, 260, 210)
  const e = open()
  expect(sizeSelectionToFill(e)).toBe(true)
  const box = selectionParentBounds(e.state.doc, child.id)
  expect(box.width).toBeCloseTo(260, 5)
  expect(box.height).toBeCloseTo(210, 5)
  expect(box.x).toBeCloseTo(0, 5)
  expect(box.y).toBeCloseTo(0, 5)
  expect(e.state.doc.nodes[child.id].transform.slice(0, 4)).toEqual(child.transform.slice(0, 4))
})

test('a refused pending draft prevents sizing and history writes', () => {
  const e = scene().open(), before = e.state.doc
  const remove = registerPendingEdit(e, { dirty: () => true, commit: () => false })
  expect(sizeSelectionToFill(e, ['height'])).toBe(false)
  expect(e.state.doc).toBe(before)
  remove()
  expect(sizeSelectionToFill(e, ['height'])).toBe(true)
  expect(e.undoLabel).toMatch(/height/i)
})
