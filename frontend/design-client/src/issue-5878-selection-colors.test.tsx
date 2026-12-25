// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { emptySystem } from './design-system'
import { insertInstance, stampKeys } from './components'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { selectionColors, selectionColorLayerIds, updateSelectionColorOpacity } from './selection-colors'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function mount(editor: Editor) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root?.render(
    <PendingEditContext.Provider value={editor}><SelectionColorsPanel editor={editor} /></PendingEditContext.Provider>,
  ))
  return host
}

function colorRows(view: HTMLElement, color: string) {
  return [...view.querySelectorAll<HTMLElement>('.selection-color-row')].filter(row => row.dataset.selectionColor === color)
}

function component(doc: ReturnType<typeof blank>, name: string, children: ReturnType<typeof node>[]) {
  const master = node('frame', 0, 0, 120, 80)
  master.name = name
  master.component = { variants: {}, properties: {} }
  master.children = children.map(child => {
    doc.nodes[child.id] = child
    return child.id
  })
  doc.nodes[master.id] = master
  return master
}

function linkedVariableDoc() {
  const doc = blank('5878')
  doc.schemaVersion = 42
  const system = (doc.designSystem = emptySystem())
  system.collections.theme = { name: 'Theme', modes: ['Default'], defaultMode: 'Default' }
  system.activeModes.theme = 'Default'
  system.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Default: '#336699' } }
  const rect = node('rectangle', 0, 0, 80, 40)
  rect.name = 'Background'
  rect.fills = [paint('#336699')]
  rect.bindings = { 'fills.0.color': 'brand' }
  const master = component(doc, 'Card', [rect])
  doc.pages[0].children = [master.id]
  stampKeys(doc, master.id)
  return { doc, master, rect, system }
}

test('#5878 split color-variable rows show and edit paint opacity without losing their binding', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchSelectionColorsCombineOpacity: false })
  const { doc } = linkedVariableDoc()
  const solid = node('rectangle', 0, 100, 40, 40)
  solid.fills = [paint('#336699')]
  solid.bindings = { 'fills.0.color': 'brand' }
  const faded = node('rectangle', 60, 100, 40, 40)
  faded.fills = [{ ...paint('#336699'), opacity: 0.5 }]
  faded.bindings = { 'fills.0.color': 'brand' }
  doc.nodes[solid.id] = solid
  doc.nodes[faded.id] = faded
  doc.pages[0].children.push(solid.id, faded.id)
  const current = new Editor(doc)
  editor = current
  current.select([solid.id, faded.id])
  const view = await mount(current)
  const rows = colorRows(view, '#336699')
  expect(rows).toHaveLength(2)
  const opacityInputs = rows.map(row => row.querySelector<HTMLInputElement>('input[aria-label="Selection color opacity"]'))
  expect(opacityInputs.map(input => input?.value)).toEqual(['100', '50'])
  expect(rows.some(row => row.querySelector('input.sketch-selection-opacity-slider'))).toBe(false)

  const fifty = opacityInputs[1]!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(fifty, '25')
    fifty.dispatchEvent(new Event('input', { bubbles: true }))
    fifty.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(current.state.doc.nodes[faded.id].fills[0].opacity).toBe(0.25)
  expect(current.state.doc.nodes[faded.id].bindings).toEqual({ 'fills.0.color': 'brand' })
  expect(current.state.doc.nodes[solid.id].fills[0].opacity).toBe(1)

  const groups = selectionColors(current.state.doc, [solid.id, faded.id], {
    separateVariables: true, splitOpacity: true, splitVariableOpacity: true,
  })
  const group = groups.find(entry => entry.color === '#336699' && entry.opacityKey === '1.0000')!
  updateSelectionColorOpacity(current.state.doc.nodes[solid.id], group, 0.75)
  expect(current.state.doc.nodes[solid.id].fills[0].opacity).toBe(0.75)
})

test('#5878 nested component master allowsOverrides:false locks its selection color rows', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('5878 nested lock')
  const rect = node('rectangle', 0, 0, 80, 40)
  rect.name = 'NestedFill'
  rect.fills = [paint('#336699')]
  const inner = component(doc, 'Inner', [rect])
  setSketchNodeBinding(doc, inner, 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))
  const nested = node('frame', 10, 10, 80, 40)
  nested.name = 'Nested'
  nested.instance = { componentId: inner.id, overrides: {}, propertyValues: {} }
  const outer = component(doc, 'Outer', [nested])
  doc.pages[0].children = [inner.id, outer.id]
  stampKeys(doc, inner.id)
  stampKeys(doc, outer.id)
  const instanceId = insertInstance(doc, outer.id, doc.pages[0].id, { x: 240, y: 0 })
  const current = new Editor(doc)
  editor = current
  current.select([instanceId])
  const view = await mount(current)
  const row = colorRows(view, '#336699')[0]
  expect(row).toBeTruthy()
  expect(row.querySelector('fieldset.sketch-locked-fieldset')).not.toBeNull()
  expect(row.querySelector('input[aria-label^="选区颜色"]')).toBeNull()
})

test('#5878 linked variable/style on an instance is edited directly as an instance override', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc, master, rect } = linkedVariableDoc()
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 240, y: 0 })
  const current = new Editor(doc)
  editor = current
  current.select([instanceId])
  const view = await mount(current)
  const generated = () => Object.values(current.state.doc.nodes)
    .find(candidate => candidate.instanceOrigin?.owner === instanceId && candidate.instanceOrigin.source === rect.id)!
  expect(generated().fills[0].color).toBe('#336699')
  const row = colorRows(view, '#336699')[0]
  expect(row).toBeTruthy()
  const input = row.querySelector<HTMLInputElement>('input.color-readout')
  expect(input, row.outerHTML).not.toBeNull()
  expect(row.querySelector('.linked-color')?.textContent).toContain('Brand')
  await act(async () => {
    input!.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '#ff0000')
    input!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(generated().fills[0].color).toBe('#ff0000')
  expect(current.state.doc.nodes[master.id].children).toEqual([rect.id])
  expect(current.state.doc.nodes[rect.id].fills[0].color).toBe('#336699')
  expect(current.state.doc.nodes[rect.id].bindings).toEqual({ 'fills.0.color': 'brand' })
  const override = current.state.doc.nodes[instanceId].instance!.overrides[generated().instanceOrigin!.key]
  expect(override).toBeTruthy()
})

test('#5878 linked shared style on an instance is replaced with a local instance override', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('5878 style')
  doc.schemaVersion = 42
  const system = (doc.designSystem = emptySystem())
  system.styles.cardFill = { name: 'Card Fill', kind: 'paint', value: [paint('#336699')], strokes: [], effects: [] }
  const rect = node('rectangle', 0, 0, 80, 40)
  rect.name = 'Background'
  rect.fills = [paint('#336699')]
  rect.styleRefs = { fills: 'cardFill' }
  const master = component(doc, 'Card', [rect])
  doc.pages[0].children = [master.id]
  stampKeys(doc, master.id)
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 240, y: 0 })
  const current = new Editor(doc)
  editor = current
  current.select([instanceId])
  const view = await mount(current)
  const generated = () => Object.values(current.state.doc.nodes)
    .find(candidate => candidate.instanceOrigin?.owner === instanceId && candidate.instanceOrigin.source === rect.id)!
  expect(generated().styleRefs?.fills).toBe('cardFill')
  const row = colorRows(view, '#336699')[0]!
  const input = row.querySelector<HTMLInputElement>('input.color-readout')!
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '#ff0000')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(generated().fills[0].color).toBe('#ff0000')
  expect(generated().styleRefs?.fills).toBeUndefined()
  expect(current.state.doc.nodes[rect.id].styleRefs).toEqual({ fills: 'cardFill' })
  expect(current.state.doc.nodes[rect.id].fills[0].color).toBe('#336699')
  expect(current.state.doc.nodes[instanceId].instance!.overrides[generated().instanceOrigin!.key]).toBeTruthy()
})

test('#5878 selecting same-color layers from an instance color row selects the instance, not generated descendants', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc, master, rect } = linkedVariableDoc()
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 240, y: 0 })
  const current = new Editor(doc)
  editor = current
  current.select([instanceId])
  const view = await mount(current)
  const generated = Object.values(current.state.doc.nodes)
    .find(candidate => candidate.instanceOrigin?.owner === instanceId && candidate.instanceOrigin.source === rect.id)!
  const groups = selectionColors(current.state.doc, [instanceId], {
    separateVariables: true, splitVariableOpacity: true,
  })
  const group = groups.find(entry => entry.color === '#336699')!
  expect(selectionColorLayerIds(group, current.state.doc)).toEqual([instanceId])
  expect(selectionColorLayerIds(group, current.state.doc)).not.toContain(generated.id)
  const row = colorRows(view, '#336699')[0]
  const select = row.querySelector<HTMLButtonElement>('button[aria-label="Select layers using this color"]')!
  await act(async () => { select.click() })
  expect(current.state.selection).toEqual([instanceId])
  expect(current.state.selection).not.toContain(generated.id)
})
