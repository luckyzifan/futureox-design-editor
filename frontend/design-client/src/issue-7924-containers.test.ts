import { afterEach, beforeEach, expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { defaultRepeat } from './repeat-transforms'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, defaultLayout } from './model'
import { changeSketchContainerType, convertPageGroupsToFrames } from './sketch-container-commands'
import { setSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'
import { registerPendingEdit } from './pending-edits'

const original = interfacePreference.getSnapshot()
const editors: Editor[] = []
beforeEach(() => interfacePreference.set({ uiMode: 'sketch', locale: 'en' }))
afterEach(() => {
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.set(original)
})

function scene() {
  const d = blank()
  const group = node('group', 10, 20, 120, 90), child = node('rectangle', 25, 30, 60, 35)
  const other = node('group', 200, 0, 120, 60)
  group.fills = other.fills = []
  group.children = [child.id]
  d.nodes = { [group.id]: group, [child.id]: child, [other.id]: other }
  d.pages[0].children = [group.id, other.id]
  const open = () => {
    const e = new Editor(d)
    editors.push(e)
    e.select([group.id])
    return e
  }
  return { d, group, child, other, open }
}

test.each(['single', 'page'])('crop rebases children without moving the parent-space repeat pivot (%s)', mode => {
  const { group, open } = scene()
  group.repeat = { ...defaultRepeat(group), pivot: { x: 44, y: 65 }, rotation: Math.PI / 4 }
  const e = open()
  const before = e.state.doc
  if (mode === 'single') changeSketchContainerType(e, 'frame')
  else expect(convertPageGroupsToFrames(e)).toBe(true)
  const result = e.state.doc.nodes[group.id]
  expect(result.kind).toBe('frame')
  expect(result.repeat?.pivot).toEqual(group.repeat.pivot)
  expect(e.undoLabel).toMatch(/convert/i)
  e.undo()
  expect(e.state.doc.nodes[group.id]).toEqual(before.nodes[group.id])
})

test('page conversion bakes a valid group stack and skips hidden groups', () => {
  const { group, other, open } = scene()
  group.layout = { ...defaultLayout(), mode: 'horizontal' }
  other.visible = false
  const e = open()
  expect(convertPageGroupsToFrames(e)).toBe(true)
  expect(e.state.doc.nodes[group.id].kind).toBe('frame')
  expect(e.state.doc.nodes[group.id].layout).toBeUndefined()
  expect(e.state.doc.nodes[other.id].kind).toBe('group')
})

test('page conversion skips a stack which cannot be baked without losing its bindings', () => {
  const { d, group, child, other, open } = scene()
  group.layout = { ...defaultLayout(), mode: 'vertical' }
  d.schemaVersion = 40
  d.designSystem = emptySystem()
  d.designSystem.collections.theme = { name: 'Theme', modes: ['default'], defaultMode: 'default' }
  d.designSystem.variables.size = { name: 'Size', collection: 'theme', kind: 'number', values: { default: 60 } }
  child.bindings = { width: 'size' }
  const e = open()
  expect(convertPageGroupsToFrames(e)).toBe(true)
  expect(e.state.doc.nodes[group.id].kind).toBe('group')
  expect(e.state.doc.nodes[other.id].kind).toBe('frame')
})

test('frame demotion removes the Sketch flow overlay and both commands respect unfinished input', () => {
  const { d, group, open } = scene()
  group.kind = 'frame'
  setSketchNodeBinding(d, group, 'sketchFlowOverlay', '{}')
  const e = open(), before = e.state.doc
  const remove = registerPendingEdit(e, { dirty: () => true, commit: () => false })
  changeSketchContainerType(e, 'group')
  expect(convertPageGroupsToFrames(e)).toBe(false)
  expect(e.state.doc).toBe(before)
  remove()
  changeSketchContainerType(e, 'group')
  expect(e.state.doc.nodes[group.id].kind).toBe('group')
  expect(readSketchNodeBinding(e.state.doc, e.state.doc.nodes[group.id], 'sketchFlowOverlay')).toBeUndefined()
})
