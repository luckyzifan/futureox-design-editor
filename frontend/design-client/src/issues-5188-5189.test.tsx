// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Editor } from './engine'
import { blank, defaultLayout, node, paint, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import {
  defineComponentSetProperty,
  effectiveComponentProperties,
  insertInstance,
  instanceHasChanges,
  pushInstanceChanges,
  stampKeys,
} from './components'
import { originNode } from './component-fixtures'
import { interfacePreference } from './interface-preference'
import { ComponentPanel } from './ComponentPanel'
import { PendingEditContext } from './pending-edit-context'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Array<{ root: Root; host: HTMLElement }> = []

afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount())
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  roots.push({ root, host })
  return host
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function addAutoLayoutMaster(doc: DesignDocument) {
  const master = node('frame', 400, 0, 100, 40)
  master.name = 'ALButton'
  master.component = { variants: {}, properties: {} }
  master.layout = { ...defaultLayout(), mode: 'horizontal' }
  doc.nodes[master.id] = master
  doc.pages[0].children = [master.id]
  return master
}

test('#5188 creating an instance from a selected auto-layout main component places it outside the component', () => {
  const doc = blank('Auto layout instance')
  doc.schemaVersion = 4
  const master = addAutoLayoutMaster(doc)
  const editor = makeEditor(doc)
  editor.select([master.id])
  const created = editor.insertComponent(master.id)
  expect(created).toBeTruthy()
  expect(editor.state.message).not.toMatch(/Cyclic|循环/)
  expect(editor.parentMap().get(created)).toBe(doc.pages[0].id)
  expect(editor.state.doc.nodes[master.id].children).not.toContain(created)
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
})

test('#5188 reset all overrides clears root and descendant bindings and does not leave a disabled stale override', () => {
  const doc = blank('Reset bound overrides')
  doc.schemaVersion = 6
  const system = (doc.designSystem = emptySystem())
  system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.red = { name: 'BrandRed', kind: 'color', collection: 'theme', values: { Light: '#ff0000' } }
  const master = node('frame', 0, 0, 120, 80)
  master.name = 'BlueBox'
  master.fills = [paint('#2563eb')]
  master.component = { variants: {}, properties: {} }
  const child = node('rectangle', 12, 12, 60, 40)
  child.name = 'Content'
  child.fills = [paint('#2563eb')]
  master.children = [child.id]
  doc.nodes[master.id] = master
  doc.nodes[child.id] = child
  doc.pages[0].children = [master.id]
  stampKeys(doc, master.id)
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
  const editor = makeEditor(doc)
  try {
    editor.updateProperties([instanceId], n => {
      n.bindings = { ...n.bindings, 'fills.0.color': 'red' }
    }, '绑定变量')
    expect(editor.state.doc.nodes[instanceId].bindings?.['fills.0.color']).toBe('red')
    const materialized = originNode(editor.state.doc, instanceId, child.id)
    editor.updateProperties([materialized.id], n => {
      n.bindings = { ...n.bindings, 'fills.0.color': 'red' }
    }, '绑定变量')
    expect(originNode(editor.state.doc, instanceId, child.id).bindings?.['fills.0.color']).toBe('red')
    expect(instanceHasChanges(editor.state.doc, instanceId)).toBe(true)

    editor.resetInstance(instanceId)

    const after = editor.state.doc.nodes[instanceId]
    expect(after.bindings?.['fills.0.color']).toBeUndefined()
    expect(after.fills[0].color).toBe('#2563eb')
    expect(originNode(editor.state.doc, instanceId, child.id).bindings?.['fills.0.color']).toBeUndefined()
    expect(originNode(editor.state.doc, instanceId, child.id).fills[0].color).toBe('#2563eb')
    expect(instanceHasChanges(editor.state.doc, instanceId)).toBe(false)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  } finally {
    // disposed in afterEach
  }
})

test('#5188 pushing strokeWeights:null removes the main strokeWeights instead of failing validation', () => {
  const doc = blank('Stroke weights push')
  doc.schemaVersion = 38
  const master = node('frame', 0, 0, 100, 60)
  master.name = 'StrokeMaster'
  master.component = { variants: {}, properties: {} }
  master.strokeWeights = [1, 4, 1, 4]
  doc.nodes[master.id] = master
  doc.pages[0].children = [master.id]
  stampKeys(doc, master.id)
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
  const editor = makeEditor(doc)
  editor.updateProperties([instanceId], n => { delete n.strokeWeights }, '重置四边描边')
  expect(editor.state.doc.nodes[instanceId].instance!.overrides.$root?.strokeWeights).toBeNull()
  const result = editor.change('推送覆盖至主组件', draft => { pushInstanceChanges(draft, instanceId) })
  expect(result.status).toBe('committed')
  expect(editor.state.message).toBe('推送覆盖至主组件')
  expect(editor.state.doc.nodes[master.id].strokeWeights).toBeUndefined()
  expect(editor.state.doc.nodes[instanceId].instance!.overrides.$root?.strokeWeights).toBeUndefined()
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
})

test('#5188 pushing to a locked main component rejects without mutation and keeps its name and fill', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Locked push')
  doc.schemaVersion = 4
  const master = node('frame', 0, 0, 100, 60)
  master.name = 'LockedMaster'
  master.locked = true
  master.fills = [paint('#6366f1')]
  master.component = { variants: {}, properties: {} }
  doc.nodes[master.id] = master
  doc.pages[0].children = [master.id]
  stampKeys(doc, master.id)
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
  const editor = makeEditor(doc)
  editor.updateProperties([instanceId], n => {
    n.name = 'HijackedName'
    n.fills = [paint('#10b981')]
  }, '修改实例')
  const before = editor.state.doc
  const result = editor.change('推送覆盖至主组件', draft => { pushInstanceChanges(draft, instanceId) })
  expect(result.status).toBe('rejected')
  expect(editor.state.doc).toBe(before)
  expect(editor.state.doc.nodes[master.id].name).toBe('LockedMaster')
  expect(editor.state.doc.nodes[master.id].fills[0].color).toBe('#6366f1')
  expect(editor.state.doc.nodes[master.id].locked).toBe(true)
  expect(editor.state.message).toMatch(/locked/i)
  const draft = structuredClone(before)
  expect(() => pushInstanceChanges(draft, instanceId)).toThrow(/locked/i)
  expect(draft.nodes[master.id].name).toBe('LockedMaster')
})

test('#5188 pushing an instance name override never renames the main component', () => {
  const doc = blank('Name push')
  doc.schemaVersion = 4
  const master = node('frame', 0, 0, 100, 60)
  master.name = 'MasterCard'
  master.fills = [paint('#6366f1')]
  master.component = { variants: {}, properties: {} }
  doc.nodes[master.id] = master
  doc.pages[0].children = [master.id]
  stampKeys(doc, master.id)
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
  const editor = makeEditor(doc)
  editor.updateProperties([instanceId], n => {
    n.name = 'LocalInstanceName'
    n.fills = [paint('#10b981')]
  }, '修改实例')
  const draft = structuredClone(editor.state.doc)
  expect(pushInstanceChanges(draft, instanceId)).toBe(true)
  expect(draft.nodes[master.id].name).toBe('MasterCard')
  expect(draft.nodes[master.id].fills[0].color).toBe('#10b981')
  expect(draft.nodes[instanceId].name).toBe('LocalInstanceName')
  expect(() => validateDocument(draft)).not.toThrow()
})

function textVariantSet() {
  const doc = blank('Text property variants')
  doc.schemaVersion = 4
  const first = node('frame', 16, 16, 100, 40)
  first.name = 'State=Default'
  first.component = { variants: { State: 'Default' }, properties: {} }
  const firstText = node('text', 8, 8, 80, 24)
  firstText.name = 'Label'
  firstText.text = 'Primary CTA'
  first.children = [firstText.id]
  const second = node('frame', 132, 16, 100, 40)
  second.name = 'State=Active'
  second.component = { variants: { State: 'Active' }, properties: {} }
  const secondText = node('text', 8, 8, 80, 24)
  secondText.name = 'Label'
  secondText.text = 'Secondary CTA'
  second.children = [secondText.id]
  const set = node('section', 0, 0, 420, 120)
  set.name = 'Button'
  set.componentSet = true
  set.fills = []
  set.children = [first.id, second.id]
  for (const n of [first, firstText, second, secondText, set]) doc.nodes[n.id] = n
  doc.pages[0].children = [set.id]
  stampKeys(doc, first.id)
  stampKeys(doc, second.id)
  return { doc, set, first, firstText, second, secondText }
}

test('#5189 adding a text component-set property preserves each variant text and uses the first as default', () => {
  const { doc, set, firstText, secondText } = textVariantSet()
  const editor = makeEditor(doc)
  editor.defineComponentSetProperty(set.id, 'text', 'Label', 'Label')
  const props = editor.state.doc.nodes[set.id].componentSetProperties!
  const prop = Object.values(props).find(p => p.name === 'Label')!
  expect(prop.defaultValue).toBe('Primary CTA')
  expect(editor.state.doc.nodes[firstText.id].text).toBe('Primary CTA')
  expect(editor.state.doc.nodes[secondText.id].text).toBe('Secondary CTA')
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
  const reopened = makeEditor(JSON.parse(JSON.stringify(editor.state.doc)))
  expect(reopened.state.doc.nodes[firstText.id].text).toBe('Primary CTA')
  expect(reopened.state.doc.nodes[secondText.id].text).toBe('Secondary CTA')
})

test('#5189 component-set property reorder persists through inspection and reload', () => {
  const { doc, set, firstText, secondText } = textVariantSet()
  const labelId = 'prop-label', showId = 'prop-show'
  set.componentSetProperties = {
    [labelId]: {
      name: 'Label', kind: 'text', targetKey: firstText.componentKey!,
      variantTargets: { [set.children[0]]: [firstText.componentKey!], [set.children[1]]: [secondText.componentKey!] },
      defaultValue: 'Primary CTA',
    },
    [showId]: {
      name: 'Show', kind: 'boolean', targetKey: firstText.componentKey!,
      variantTargets: { [set.children[0]]: [firstText.componentKey!], [set.children[1]]: [secondText.componentKey!] },
      defaultValue: true,
    },
  }
  const editor = makeEditor(doc)
  expect(Object.keys(editor.state.doc.nodes[set.id].componentSetProperties!)).toEqual([labelId, showId])
  const host = mount(<PendingEditContext.Provider value={editor}>
    <ComponentPanel editor={editor} node={editor.state.doc.nodes[set.id]} ids={[set.id]} />
  </PendingEditContext.Provider>)
  const down = host.querySelector<HTMLButtonElement>('button[aria-label="下移属性"]')
  expect(down).toBeTruthy()
  act(() => { down!.click() })
  expect(Object.keys(editor.state.doc.nodes[set.id].componentSetProperties!)).toEqual([showId, labelId])
  expect(Object.keys(effectiveComponentProperties(editor.state.doc, editor.state.doc.nodes[set.id].children[0]))).toEqual([showId, labelId])
  const reopened = makeEditor(JSON.parse(JSON.stringify(editor.state.doc)))
  expect(Object.keys(reopened.state.doc.nodes[set.id].componentSetProperties!)).toEqual([showId, labelId])
})

test('#5189 renaming a variant axis to an existing axis is rejected without destroying the existing axis', () => {
  const { doc, set, first, second } = textVariantSet()
  // Give both variants two axes so the conflict target exists.
  doc.nodes[first.id].component!.variants = { '状态': '默认', '尺寸': 'S' }
  doc.nodes[second.id].component!.variants = { '状态': '悬停', '尺寸': 'M' }
  const editor = makeEditor(doc)
  const host = mount(<PendingEditContext.Provider value={editor}>
    <ComponentPanel editor={editor} node={editor.state.doc.nodes[set.id]} ids={[set.id]} />
  </PendingEditContext.Provider>)
  const input = host.querySelector<HTMLInputElement>('input[aria-label="变体属性 尺寸"]')
  expect(input).toBeTruthy()
  act(() => {
    input!.focus()
    setInputValue(input!, '状态')
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  const variants = editor.state.doc.nodes[first.id].component!.variants
  expect(variants['状态']).toBe('默认')
  expect(variants['尺寸']).toBe('S')
  expect(editor.state.doc.nodes[second.id].component!.variants['状态']).toBe('悬停')
  expect(editor.state.doc.nodes[second.id].component!.variants['尺寸']).toBe('M')
  expect(input!.getAttribute('aria-invalid')).toBe('true')
})

test('#5189 canvas add-variant positions third and fourth variants after the maximum existing right edge', () => {
  const { doc, set, first } = textVariantSet()
  const editor = makeEditor(doc)
  const third = editor.addVariant(first.id)
  const fourth = editor.addVariant(first.id)
  expect(third).toBeTruthy()
  expect(fourth).toBeTruthy()
  const members = [first.id, set.children[1], third, fourth].map(id => editor.state.doc.nodes[id])
  for (let i = 1; i < members.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = members[i], b = members[j]
      const overlapX = a.transform[4] < b.transform[4] + b.width && b.transform[4] < a.transform[4] + a.width
      const overlapY = a.transform[5] < b.transform[5] + b.height && b.transform[5] < a.transform[5] + a.height
      expect(overlapX && overlapY, `variants ${i} and ${j} overlap`).toBe(false)
    }
  }
  expect(editor.state.doc.nodes[fourth].transform[4]).toBeGreaterThan(editor.state.doc.nodes[third].transform[4])
  expect(editor.state.doc.nodes[set.id].width).toBeGreaterThanOrEqual(editor.state.doc.nodes[fourth].transform[4] + editor.state.doc.nodes[fourth].width)
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
})
