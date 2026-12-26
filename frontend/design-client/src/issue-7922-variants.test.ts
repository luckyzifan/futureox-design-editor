import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { allParents } from './geometry'
import { node, blank } from './model'
import { registerPendingEdit } from './pending-edits'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import {
  sketchComponentAction, nextSketchVariantValue, sketchVariantNames, setSketchVariantValue,
  renameSketchVariantAxis, renameSketchVariantValue, SKETCH_VARIANT_PROPERTIES,
} from './sketch-variants'

const original = interfacePreference.getSnapshot()
const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.set(original)
})
function scene(raw = JSON.stringify([{ name: 'Tone', values: [{ name: 'Day' }, { name: 'Night' }] }])) {
  const d = blank(), set = node('frame', 0, 0, 200, 200)
  d.schemaVersion = 40
  set.componentSet = true
  const first = node('frame', 0, 0, 80, 80), last = node('frame', 100, 0, 80, 80)
  first.component = { variants: { Tone: 'Day' }, properties: {} }
  last.component = { variants: { Tone: 'Night' }, properties: {} }
  set.children = [first.id, last.id]
  d.nodes = { [set.id]: set, [first.id]: first, [last.id]: last }
  d.pages[0].children = [set.id]
  setSketchNodeBinding(d, set, SKETCH_VARIANT_PROPERTIES, raw)
  return { d, set, first, last, open() {
    const e = new Editor(d)
    editors.push(e)
    return e
  } }
}

test('creating a component checks the entire subtree and adding uses a visible unlocked variant', () => {
  const { d, set, first, last } = scene()
  first.visible = false
  const parent = node('frame'), group = node('group')
  d.nodes[parent.id] = parent
  d.nodes[group.id] = group
  d.pages[0].children = [parent.id]
  parent.children = [group.id]
  group.children = [set.id]
  const parents = allParents(d)
  expect(sketchComponentAction(d, [set.id], parents)).toMatchObject({ kind: 'add', enabled: true, source: last.id })
  expect(sketchComponentAction(d, [parent.id], parents).enabled).toBe(false)
  group.children = []
  parent.visible = false
  expect(sketchComponentAction(d, [group.id], allParents(d)).enabled).toBe(false)
})

test.each(['{','[null]', '[{"name":"Tone","values":[null]}]'])('malformed metadata rejects edits before history publication (%s)', raw => {
  const { set, first, open } = scene(raw)
  const e = open(), before = e.state.doc
  expect(renameSketchVariantAxis(e, set.id, 'Tone', 'Mood')).toBe(false)
  expect(setSketchVariantValue(e, first.id, 'Tone', 'New')).toBe(false)
  expect(e.state.doc).toBe(before)
  expect(e.canUndo).toBe(false)
})

test('variant writes commit pending input first, reject collisions and keep native metadata undoable', () => {
  interfacePreference.set({ locale: 'en' })
  const { set, first, open } = scene()
  const e = open(), before = e.state.doc
  const remove = registerPendingEdit(e, { dirty: () => true, commit: () => false })
  expect(setSketchVariantValue(e, first.id, 'Tone', 'Morning')).toBe(false)
  expect(renameSketchVariantAxis(e, set.id, 'Tone', 'Mood')).toBe(false)
  expect(renameSketchVariantValue(e, set.id, 'Tone', 'Day', 'Light')).toBe(false)
  remove()
  expect(setSketchVariantValue(e, first.id, 'Tone', 'Night')).toBe(false)
  expect(e.state.doc).toBe(before)
  expect(setSketchVariantValue(e, first.id, 'Tone', 'Morning')).toBe(true)
  expect(e.undoLabel).toMatch(/variant/i)
  const read = () => JSON.parse(readSketchNodeBinding(e.state.doc, e.state.doc.nodes[set.id], SKETCH_VARIANT_PROPERTIES) ?? '[]')
  expect(read()[0].values[2]).toMatchObject({ name: 'Morning', _class: 'variantPropertyValue', do_objectID: expect.any(String) })
  expect(renameSketchVariantAxis(e, set.id, 'Tone', 'Mood')).toBe(true)
  expect(read()[0].name).toBe('Mood')
  expect(e.undoLabel).toMatch(/rename/i)
  e.undo()
  e.undo()
  expect(read()[0].values).toHaveLength(2)
})

test('empty names have safe defaults and duplicate labels use the interface language', () => {
  expect(sketchVariantNames([], true).properties).toEqual([])
  interfacePreference.set({ locale: 'zh-CN' })
  expect(nextSketchVariantValue('Light', new Set())).toContain('副本')
  interfacePreference.set({ locale: 'en' })
  expect(nextSketchVariantValue('Light', new Set())).toBe('Light Copy')
})
