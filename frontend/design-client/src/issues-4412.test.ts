import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { componentFixture, originNode } from './component-fixtures'
import { duplicateGraph } from './duplicate-graph'
import {
  defineProperty,
  insertInstance,
  pushInstanceChanges,
  remapReferences,
  stampKeys,
} from './components'
import { interfacePreference } from './interface-preference'
import { blank, node, validateDocument, type DesignDocument, type DesignNode } from './model'
import { validate_document_json } from './generated/design-kernel/design_kernel'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})
function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
function validate(doc: DesignDocument) {
  expect(() => validateDocument(doc)).not.toThrow()
  expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
}
function subtree(doc: DesignDocument, root: string) {
  const nodes: Record<string, DesignNode> = {}
  const visit = (id: string) => {
    const n = doc.nodes[id]
    if (!n || nodes[id]) return
    nodes[id] = n
    for (const child of n.children) visit(child)
  }
  visit(root)
  return nodes
}
function variantSetForDuplicate() {
  const doc = blank('Duplicate variant')
  doc.schemaVersion = 4
  const first = node('frame', 0, 48, 140, 60)
  first.name = 'Small'
  first.component = { variants: { Size: 'Small' }, properties: {} }
  const firstContent = node('rectangle', 12, 12, 40, 24)
  firstContent.name = 'Swatch'
  first.children = [firstContent.id]
  const second = node('frame', 172, 48, 140, 60)
  second.name = 'Large'
  second.component = { variants: { Size: 'Large' }, properties: {} }
  const secondContent = node('rectangle', 12, 12, 72, 24)
  secondContent.name = 'Swatch'
  second.children = [secondContent.id]
  const set = node('section', 0, 0, 360, 160)
  set.name = 'Button'
  set.componentSet = true
  set.fills = []
  set.children = [first.id, second.id]
  for (const n of [first, firstContent, second, secondContent, set]) doc.nodes[n.id] = n
  doc.pages[0].children = [set.id]
  stampKeys(doc, first.id)
  stampKeys(doc, second.id)
  // A set-level text property targeting each variant's layer.
  const labelA = node('text', 60, 12, 60, 24)
  labelA.name = 'Label'
  labelA.text = 'Small button'
  const labelB = node('text', 92, 12, 48, 24)
  labelB.name = 'Label'
  labelB.text = 'Large button'
  first.children.push(labelA.id)
  second.children.push(labelB.id)
  doc.nodes[labelA.id] = labelA
  doc.nodes[labelB.id] = labelB
  stampKeys(doc, first.id)
  stampKeys(doc, second.id)
  const propertyId = defineProperty(doc, labelA.id, 'text', 'Label')
  return { doc, set, first, second, label: labelA, label2: labelB, propertyId }
}

test('#4412 duplicating a variant inside a component set creates a valid main member with unique naming and placement', () => {
  const { doc, set, first, second, propertyId } = variantSetForDuplicate()
  const copy = duplicateGraph(doc, { document: doc, nodes: subtree(doc, first.id), roots: [first.id] })
  const copyId = copy.roots[0]
  const copied = doc.nodes[copyId]
  expect(copied.instance).toBeUndefined()
  expect(copied.component).toBeTruthy()
  expect(copied.component!.variants).not.toEqual(first.component!.variants)
  expect(new Set(set.children).size).toBe(3)
  expect(set.children).toContain(copyId)
  expect(set.children.indexOf(copyId)).toBe(set.children.indexOf(first.id) + 1)
  expect(copied.name).not.toBe(first.name)
  expect(copied.transform[4]).toBeGreaterThan(first.transform[4])
  const setProp = doc.nodes[set.id].componentSetProperties![propertyId]
  expect(setProp.variantTargets?.[copyId]).toBeTruthy()
  expect(setProp.variantTargets?.[second.id]).toBeTruthy()
  validate(doc)
})

test('#4412 Cmd+D on a variant through the editor remains a main member, validates and undoes', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, set, first } = variantSetForDuplicate()
  const editor = makeEditor(doc)
  const before = editor.authoredDocument
  editor.select([first.id])
  expect(editor.duplicate()).toMatchObject({ status: 'committed' })
  const copyId = editor.state.selection[0]
  expect(copyId).not.toBe(first.id)
  expect(editor.state.doc.nodes[copyId].instance).toBeUndefined()
  expect(editor.state.doc.nodes[copyId].component).toBeTruthy()
  expect(editor.state.doc.nodes[set.id].children).toContain(copyId)
  validate(editor.authoredDocument)
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  editor.redo()
  expect(editor.state.doc.nodes[set.id].children).toContain(copyId)
  validate(editor.authoredDocument)
})

function setWithTextProperty() {
  const doc = blank('Set property reset/push')
  doc.schemaVersion = 4
  const first = node('frame', 0, 48, 140, 60)
  first.name = 'Default'
  first.component = { variants: { State: 'Default' }, properties: {} }
  const label = node('text', 12, 12, 100, 24)
  label.name = 'Label'
  label.text = 'Default label'
  first.children = [label.id]
  const second = node('frame', 180, 48, 140, 60)
  second.name = 'Active'
  second.component = { variants: { State: 'Active' }, properties: {} }
  const label2 = node('text', 12, 12, 100, 24)
  label2.name = 'Label'
  label2.text = 'Active label'
  second.children = [label2.id]
  const set = node('section', 0, 0, 360, 160)
  set.name = 'Button'
  set.componentSet = true
  set.fills = []
  set.children = [first.id, second.id]
  for (const n of [first, label, second, label2, set]) doc.nodes[n.id] = n
  doc.pages[0].children = [set.id]
  stampKeys(doc, first.id)
  stampKeys(doc, second.id)
  const propertyId = defineProperty(doc, label.id, 'text', 'Label')
  const instanceId = insertInstance(doc, first.id, doc.pages[0].id, { x: 420, y: 0 })
  return { doc, set, first, second, label, label2, propertyId, instanceId }
}

test('#4412 resetting a child override and pushing property changes on a variant instance use set-level properties', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, set, first, label, propertyId, instanceId } = setWithTextProperty()
  const editor = makeEditor(doc)
  const key = label.componentKey!
  editor.setComponentProperty(instanceId, propertyId, 'Changed')
  expect(originNode(editor.state.doc, instanceId, key).text).toBe('Changed')
  const child = originNode(editor.state.doc, instanceId, key)
  editor.resetInstance(child.id)
  expect(originNode(editor.state.doc, instanceId, key).text).toBe('Default label')
  expect(editor.state.doc.nodes[instanceId].instance?.propertyValues[propertyId]).toBeUndefined()
  editor.undo()
  expect(originNode(editor.state.doc, instanceId, key).text).toBe('Changed')

  // Direct push keeps the set-level property default and the master layer in sync.
  const draft = structuredClone(editor.state.doc)
  expect(pushInstanceChanges(draft, instanceId)).toBe(true)
  expect(draft.nodes[set.id].componentSetProperties![propertyId].defaultValue).toBe('Changed')
  expect(draft.nodes[first.id].children).toContain(label.id)
  expect(draft.nodes[label.id].text).toBe('Changed')
  expect(draft.nodes[instanceId].instance?.propertyValues[propertyId]).toBeUndefined()
  validate(draft)
})

test('#4412 nested swapInstance syncs a parent set-level instance-swap property', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Set instance swap')
  doc.schemaVersion = 4
  const iconA = node('frame', 0, 220, 24, 24)
  iconA.name = 'Icon A'
  iconA.component = { variants: {}, properties: {} }
  const star = node('star', 0, 0, 24, 24)
  star.name = 'Shape'
  iconA.children = [star.id]
  const iconB = node('frame', 60, 220, 24, 24)
  iconB.name = 'Icon B'
  iconB.component = { variants: {}, properties: {} }
  const circle = node('ellipse', 0, 0, 24, 24)
  circle.name = 'Shape'
  iconB.children = [circle.id]
  const variant = node('frame', 0, 48, 120, 48)
  variant.name = 'Default'
  variant.component = { variants: { State: 'Default' }, properties: {} }
  const set = node('section', 0, 0, 160, 130)
  set.name = 'Button'
  set.componentSet = true
  set.fills = []
  set.children = [variant.id]
  for (const n of [iconA, star, iconB, circle, variant, set]) doc.nodes[n.id] = n
  doc.pages[0].children = [set.id, iconA.id, iconB.id]
  const slotId = insertInstance(doc, iconA.id, doc.pages[0].id, { x: 12, y: 12 }, variant.id)
  stampKeys(doc, iconA.id)
  stampKeys(doc, iconB.id)
  stampKeys(doc, variant.id)
  const propertyId = defineProperty(doc, slotId, 'instance-swap', 'Icon')
  const instanceId = insertInstance(doc, variant.id, doc.pages[0].id, { x: 280, y: 0 })
  const editor = makeEditor(doc)
  const slotKey = doc.nodes[slotId].componentKey!
  const nested = originNode(editor.state.doc, instanceId, slotKey)
  expect(nested.instance?.componentId).toBe(iconA.id)
  expect(editor.swapInstance(nested.id, iconB.id)).toMatchObject({ status: 'committed' })
  expect(editor.authoredDocument.nodes[instanceId].instance?.propertyValues[propertyId]).toBe(iconB.id)
  expect(originNode(editor.state.doc, instanceId, slotKey).instance?.componentId).toBe(iconB.id)
  validate(editor.authoredDocument)
})

test('#4412 remapReferences remaps instance-swap values declared by the component set', () => {
  const doc = blank('Set remap')
  doc.schemaVersion = 4
  const iconA = node('frame', 0, 220, 24, 24)
  iconA.name = 'Icon A'
  iconA.component = { variants: {}, properties: {} }
  const iconB = node('frame', 60, 220, 24, 24)
  iconB.name = 'Icon B'
  iconB.component = { variants: {}, properties: {} }
  const variant = node('frame', 0, 48, 120, 48)
  variant.name = 'Default'
  variant.component = { variants: { State: 'Default' }, properties: {} }
  const set = node('section', 0, 0, 160, 130)
  set.name = 'Button'
  set.componentSet = true
  set.fills = []
  set.children = [variant.id]
  for (const n of [iconA, iconB, variant, set]) doc.nodes[n.id] = n
  doc.pages[0].children = [set.id, iconA.id, iconB.id]
  const slotId = insertInstance(doc, iconA.id, doc.pages[0].id, { x: 12, y: 12 }, variant.id)
  stampKeys(doc, iconA.id)
  stampKeys(doc, iconB.id)
  stampKeys(doc, variant.id)
  const propertyId = defineProperty(doc, slotId, 'instance-swap', 'Icon')
  const instanceId = insertInstance(doc, variant.id, doc.pages[0].id, { x: 280, y: 0 })
  const instance = doc.nodes[instanceId]
  instance.instance!.propertyValues[propertyId] = iconA.id
  instance.instance!.overrides.$root = { propertyValues: { [propertyId]: iconA.id } }
  const clone = structuredClone(instance)
  const ids = new Map([[iconA.id, 'mapped-icon-a'], [iconB.id, 'mapped-icon-b']])
  remapReferences(clone, ids, doc)
  expect(clone.instance!.propertyValues[propertyId]).toBe('mapped-icon-a')
  expect((clone.instance!.overrides.$root.propertyValues as Record<string, unknown>)[propertyId]).toBe('mapped-icon-a')
  expect(clone.instance!.componentId).toBe(variant.id)
})

test('#4412 component instances, components and sets can be wrapped; frame layout and instance layout work', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, ids } = componentFixture()
  const other = node('rectangle', 360, 270, 40, 40)
  doc.nodes[other.id] = other
  doc.pages[0].children.push(other.id)
  const editor = makeEditor(doc)
  // Group an instance root.
  editor.select([ids.a])
  expect(editor.group()).toMatchObject({ status: 'committed' })
  const groupId = editor.state.selection[0]
  expect(editor.state.doc.nodes[groupId].children).toEqual([ids.a])
  validate(editor.authoredDocument)
  editor.ungroup()
  // Frame an instance root.
  editor.select([ids.a])
  expect(editor.group(false, undefined, 'frame')).toMatchObject({ status: 'committed' })
  validate(editor.authoredDocument)
  editor.undo()
  // Mask a selection containing an instance root.
  editor.select([ids.a, other.id])
  expect(editor.group(true)).toMatchObject({ status: 'committed' })
  validate(editor.authoredDocument)
  editor.undo()
  // Auto-layout wrap around an instance and a plain sibling.
  editor.select([ids.a, other.id])
  expect(editor.autoLayout('horizontal')).toMatchObject({ status: 'committed' })
  validate(editor.authoredDocument)
  editor.undo()
  // Auto-layout in place on the instance placement root removes then re-adds its override.
  editor.select([ids.a])
  expect(editor.state.doc.nodes[ids.a].layout?.mode).toBe('horizontal')
  expect(editor.autoLayout('none')).toMatchObject({ status: 'committed' })
  expect(editor.state.doc.nodes[ids.a].layout).toBeUndefined()
  validate(editor.authoredDocument)
  expect(editor.autoLayout('horizontal')).toMatchObject({ status: 'committed' })
  expect(editor.state.doc.nodes[ids.a].layout?.mode).toBe('horizontal')
  validate(editor.authoredDocument)
})

test('#4412 a plain frame containing an instance can add and remove auto layout', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, ids } = componentFixture()
  const frame = node('frame', 260, 40, 220, 140)
  frame.children = [ids.a]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = doc.pages[0].children.filter(id => id !== ids.a)
  doc.pages[0].children.push(frame.id)
  const editor = makeEditor(doc)
  editor.select([frame.id])
  expect(editor.autoLayout('horizontal')).toMatchObject({ status: 'committed' })
  expect(editor.state.doc.nodes[frame.id].layout?.mode).toBe('horizontal')
  const edited = editor.authoredDocument
  validate(edited)
  expect(editor.autoLayout('none')).toMatchObject({ status: 'committed' })
  expect(editor.state.doc.nodes[frame.id].layout).toBeUndefined()
  validate(editor.authoredDocument)
  editor.undo()
  expect(editor.state.doc.nodes[frame.id].layout?.mode).toBe('horizontal')
  editor.undo()
  expect(editor.authoredDocument).toEqual(editor.state.doc)
})

test('#4412 components and component sets wrap as whole units while instance internals and set membership remain protected', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, set, first, label } = variantSetForDuplicate()
  const editor = makeEditor(doc)
  // A child inside a variant main component is editable component content.
  editor.select([label.id])
  expect(editor.group()).toMatchObject({ status: 'committed' })
  validate(editor.authoredDocument)
  editor.undo()
  // Wrapping the variant itself inside its component set would corrupt set membership.
  editor.select([first.id])
  expect(editor.group()).toMatchObject({ status: 'rejected', code: 'instance_structure' })
  // Wrapping the whole set elsewhere keeps its member list intact.
  editor.select([set.id])
  expect(editor.group()).toMatchObject({ status: 'committed' })
  const wrapper = editor.state.selection[0]
  expect(editor.state.doc.nodes[wrapper].children).toEqual([set.id])
  validate(editor.authoredDocument)
  editor.undo()
  // Generated instance internals stay immutable.
  const fixture = componentFixture()
  const instanceEditor = makeEditor(fixture.doc)
  const internalId = instanceEditor.state.doc.nodes[fixture.ids.a].children[0]
  instanceEditor.select([internalId])
  expect(instanceEditor.group()).toMatchObject({ status: 'rejected', code: 'instance_structure' })
  instanceEditor.select([fixture.ids.a])
  expect(instanceEditor.ungroup()).toMatchObject({ status: 'rejected', code: 'instance_structure' })
})
