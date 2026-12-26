// @vitest-environment jsdom
// Issue #6039: Sketch component/override management, detach container
// preservation, containing-component navigation, hotspot/tint overrides,
// multi-selection variant switching, variant catalog reorder/delete, Back to
// Parent and Show fills as instances. Real Editor/WASM/DOM contracts only; no
// Electron/GPU acceptance is claimed.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { parseDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { blank, node, paint, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { installTestGlobals } from './test-dom'
import { insertInstance } from './components'
import { originNode } from './component-fixtures'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { sketchSourceOverrideInventory } from './sketch-source-overrides'
import { SketchSourceOverrideSettings } from './SketchSourceOverrideSettings'
import { ComponentPanel } from './ComponentPanel'
import { detachSketchSymbols } from './sketch-detach'
import { containingSymbolId, parentComponentId } from './component-navigation'
import { effectivePrototypeInteractions } from './prototype'
import { CanvasSelectionFloatingActions } from './CanvasSelectionFloatingActions'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { SketchVariantEditor } from './SketchVariantEditor'
import { VariantPropertyButton } from './SketchVariantProperty'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })

const roots: Root[] = []
const editors: Editor[] = []
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount())
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.replaceChildren()
  interfacePreference.reset()
  localStorage.clear()
})

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => root.render(element))
  return { host, root }
}

async function click(element: Element | null) {
  expect(element).toBeTruthy()
  await act(async () => { (element as HTMLElement).click() })
}

async function choose(trigger: Element | null, value: string) {
  await click(trigger)
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)
  expect(option).toBeTruthy()
  await click(option)
}

function styledSource() {
  const doc = blank('6039 source')
  doc.schemaVersion = 43
  const master = node('frame', 0, 0, 200, 100)
  master.name = 'Card'
  master.component = { variants: {}, properties: {} }
  const bg = node('rectangle', 0, 0, 80, 40)
  bg.name = 'Bg'
  bg.fills = [paint('#112233')]
  const label = node('text', 0, 50, 120, 24)
  label.name = 'Label'
  label.text = 'Hello'
  label.fontSize = 16
  master.children = [bg.id, label.id]
  doc.nodes[master.id] = master
  doc.nodes[bg.id] = bg
  doc.nodes[label.id] = label
  doc.pages[0].children = [master.id]
  return { doc, master, bg, label }
}

test('#6039 imported allowsOverrides:false stays enableable and clears the native flag', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc, master } = styledSource()
  setSketchNodeBinding(doc, master, 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([master.id])
  expect(sketchSourceOverrideInventory(editor.state.doc, editor.state.doc.nodes[master.id])!.rows.every(row => !row.enabled)).toBe(true)
  const { host, root } = mount(<SketchSourceOverrideSettings editor={editor} sources={[editor.state.doc.nodes[master.id]]} />)
  const enable = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Enable All')!
  expect(enable.disabled).toBe(false)
  await click(enable)
  const current = editor.state.doc.nodes[master.id]
  expect(sketchSourceOverrideInventory(editor.state.doc, current)!.rows.every(row => row.enabled)).toBe(true)
  expect(JSON.parse(readSketchNodeBinding(editor.state.doc, current, 'sketchLayerFlags') ?? '{}').allowsOverrides).not.toBe(false)
  await act(async () => { root.render(<SketchSourceOverrideSettings editor={editor} sources={[editor.state.doc.nodes[master.id]]} />) })
  const disable = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Disable All')!
  expect(disable.disabled).toBe(false)
  editor.undo()
  expect(sketchSourceOverrideInventory(editor.state.doc, editor.state.doc.nodes[master.id])!.rows.every(row => !row.enabled)).toBe(true)
})

test('#6039 direct style edits honour disabled sketch override fields', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const setup = (fields: string[]) => {
    const { doc, master, bg, label } = styledSource()
    setSketchNodeBinding(doc, master, 'sketchOverrideProperties', JSON.stringify([
      ...fields.map(field => ({ _class: 'overrideProperty', overrideName: `${bg.id}_${field}`, canOverride: false })),
      ...fields.filter(field => field === 'textStyle').map(field => ({ _class: 'overrideProperty', overrideName: `${label.id}_${field}`, canOverride: false })),
    ]))
    const instance = insertInstance(doc, master.id, doc.pages[0].id, { x: 240, y: 0 })
    const editor = new Editor(doc)
    editors.push(editor)
    const bgClone = originNode(editor.state.doc, instance, bg.id)
    const labelClone = originNode(editor.state.doc, instance, label.id)
    return { editor, bgClone, labelClone }
  }
  for (const field of ['fillColor', 'tintColor', 'layerStyle', 'fills']) {
    const { editor, bgClone } = setup([field])
    const before = editor.state.doc
    editor.updateProperties([bgClone.id], target => { target.fills[0].color = '#ff0000' })
    expect(editor.lastChangeOutcome, field).toBe('rejected')
    expect(editor.state.doc).toBe(before)
  }
  {
    const { editor, labelClone } = setup(['textStyle'])
    editor.updateProperties([labelClone.id], target => { target.fontSize = 32 })
    expect(editor.lastChangeOutcome).toBe('rejected')
    editor.updateProperties([labelClone.id], target => { target.text = 'Enabled text' })
    expect(editor.lastChangeOutcome).toBe('committed')
    expect(originNode(editor.state.doc, labelClone.instanceOrigin!.owner, labelClone.instanceOrigin!.key).text).toBe('Enabled text')
  }
  {
    const { editor, bgClone } = setup(['layerStyle'])
    editor.updateProperties([bgClone.id], target => {
      target.fills = [paint('#00ff00')]
    })
    expect(editor.lastChangeOutcome).toBe('rejected')
  }
})

test('#6039 fresh inventory includes child slots even with promoted properties and avoids duplicates', () => {
  const { doc, master, bg, label } = styledSource()
  master.component!.properties = {
    title: { name: 'Title', kind: 'text', targetKey: label.id, defaultValue: 'Hello' },
  }
  const inventory = sketchSourceOverrideInventory(doc, master)!
  expect(inventory.rows.some(row => row.name.includes('Bg') && row.field === 'layerStyle')).toBe(true)
  expect(inventory.rows.some(row => row.name.includes('Bg') && row.field === 'fillColor')).toBe(true)
  expect(inventory.rows.filter(row => row.targetKey === label.id && row.field === 'stringValue')).toHaveLength(1)
  expect(new Set(inventory.entries.map(entry => entry.overrideName)).size).toBe(inventory.entries.length)
  expect(bg.fills.length).toBe(1)
})

test('#6039 detach preserves frame container background and clip/graphic', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('6039 detach')
  doc.schemaVersion = 23
  const source = node('frame', 0, 0, 120, 80)
  source.name = 'Panel'
  source.component = { variants: {}, properties: {} }
  source.fills = [paint('#ff0000')]
  source.clip = true
  source.graphic = true
  const child = node('rectangle', 4, 4, 20, 20)
  child.fills = [paint('#0000ff')]
  source.children = [child.id]
  doc.nodes[source.id] = source
  doc.nodes[child.id] = child
  doc.pages[0].children = [source.id]
  const instanceId = insertInstance(doc, source.id, doc.pages[0].id, { x: 200, y: 0 })
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([instanceId])
  const before = editor.state.doc
  detachSketchSymbols(editor, 'instance')
  const detached = editor.state.doc.nodes[instanceId]
  expect(detached.kind).toBe('frame')
  expect(detached.fills).toEqual(before.nodes[instanceId].fills)
  expect(detached.fills[0].color).toBe('#ff0000')
  expect(detached.clip).toBe(true)
  expect(detached.graphic).toBe(true)
  expect(detached.instance).toBeUndefined()
  editor.undo()
  expect(editor.state.doc).toBe(before)
})

test('#6039 Select Containing Component selects the outer instance, never a master page', () => {
  const doc = blank('6039 containing')
  doc.schemaVersion = 43
  const symbols = { id: 'symbols', name: 'Symbols', background: '#fff', children: [] as string[] }
  doc.pages.push(symbols)
  const master = node('frame', 0, 0, 80, 40)
  master.component = { variants: {}, properties: {} }
  const outer = node('frame', 200, 0, 100, 60)
  outer.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  const nested = node('frame', 0, 0, 40, 30)
  nested.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  nested.instanceOrigin = { owner: outer.id, key: 'slot', source: master.id }
  const leaf = node('rectangle', 0, 0, 10, 10)
  leaf.instanceOrigin = { owner: nested.id, key: 'glyph', source: master.id }
  nested.children = [leaf.id]
  outer.children = [nested.id]
  doc.nodes = {
    [master.id]: master, [outer.id]: outer, [nested.id]: nested, [leaf.id]: leaf,
  }
  doc.pages[0].children = [outer.id]
  symbols.children = [master.id]
  const parents = new Map<string, string>([
    [outer.id, doc.pages[0].id], [nested.id, outer.id], [leaf.id, nested.id], [master.id, symbols.id],
  ])
  expect(containingSymbolId(doc, leaf.id, parents)).toBe(outer.id)
  expect(containingSymbolId(doc, outer.id, parents)).toBeUndefined()
  expect(containingSymbolId(doc, master.id, parents)).toBeUndefined()
  expect(parentComponentId(doc, leaf.id, parents)).toBe(nested.id)
  const masterChild = node('text', 0, 0, 20, 10)
  master.children = [masterChild.id]
  doc.nodes[masterChild.id] = masterChild
  parents.set(masterChild.id, master.id)
  expect(containingSymbolId(doc, masterChild.id, parents)).toBe(master.id)
})

test('#6039 instance hotspot target and tint overrides edit through the inspector', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('6039 hotspot UI')
  doc.schemaVersion = 43
  const targetA = node('frame', 300, 0, 120, 80)
  targetA.name = 'Target A'
  const targetB = node('frame', 460, 0, 120, 80)
  targetB.name = 'Target B'
  const master = node('frame', 0, 0, 140, 80)
  master.name = 'Card'
  master.component = { variants: {}, properties: {} }
  const hotspot = node('rectangle', 0, 0, 60, 40)
  hotspot.name = 'Hotspot'
  hotspot.fills = []
  setSketchNodeBinding(doc, hotspot, 'sketchSourceHotspot', 'true')
  const bg = node('rectangle', 70, 0, 70, 40)
  bg.name = 'Bg'
  bg.fills = [paint('#112233')]
  master.children = [hotspot.id, bg.id]
  doc.nodes[master.id] = master
  doc.nodes[hotspot.id] = hotspot
  doc.nodes[bg.id] = bg
  doc.nodes[targetA.id] = targetA
  doc.nodes[targetB.id] = targetB
  doc.pages[0].children = [master.id, targetA.id, targetB.id]
  doc.prototype = { interactions: {
    [hotspot.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: targetA.id, transitionStyle: 'none' }] }],
  } }
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([master.id])
  const instanceId = editor.insertComponent(master.id)
  const hotspotClone = originNode(editor.state.doc, instanceId, hotspot.id)
  const bgClone = originNode(editor.state.doc, instanceId, bg.id)
  const instance = editor.state.doc.nodes[instanceId]
  mount(<PendingEditContext.Provider value={editor}>
    <ComponentPanel editor={editor} node={instance} ids={[instanceId]} />
  </PendingEditContext.Provider>)
  expect(document.querySelector(`[data-testid="sketch-override-tint-${bgClone.id}"]`)).toBeTruthy()
  await choose(document.querySelector('button[aria-label="Hotspot destination override Hotspot"]'), '__none__')
  expect(editor.state.doc.nodes[instanceId].instance!.overrides[hotspotClone.instanceOrigin!.key]?.prototypeInteractions).toEqual([])
  expect(effectivePrototypeInteractions(editor.state.doc, hotspotClone.id)).toEqual([])
  await choose(document.querySelector('button[aria-label="Hotspot destination override Hotspot"]'), targetB.id)
  expect(effectivePrototypeInteractions(editor.state.doc, hotspotClone.id)).toEqual([
    { trigger: 'click', actions: [{ kind: 'navigate', target: targetB.id, transitionStyle: 'none' }] },
  ])
  const tint = document.querySelector<HTMLInputElement>(`[data-testid="sketch-override-tint-${bgClone.id}"]`)!
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(tint, '#ff0000')
    tint.dispatchEvent(new Event('input', { bubbles: true }))
    tint.dispatchEvent(new Event('change', { bubbles: true }))
    tint.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  const fields = editor.state.doc.nodes[instanceId].instance!.overrides[bgClone.instanceOrigin!.key]
  expect((fields.fills as { color: string }[])[0].color).toBe('#ff0000')
})

test('#6039 component source Show fills as instances toggles the native binding', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc, master } = styledSource()
  master.fills = [paint('#ff0000')]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([master.id])
  const { root } = mount(<PendingEditContext.Provider value={editor}>
    <ComponentPanel editor={editor} node={editor.state.doc.nodes[master.id]} ids={[master.id]} />
  </PendingEditContext.Provider>)
  const rerender = () => act(() => {
    root.render(<PendingEditContext.Provider value={editor}>
      <ComponentPanel editor={editor} node={editor.state.doc.nodes[master.id]} ids={[master.id]} />
    </PendingEditContext.Provider>)
  })
  const toggle = () => document.querySelector<HTMLInputElement>('[data-testid="sketch-show-fills-as-instances"]')!
  expect(toggle().checked).toBe(true)
  await click(toggle())
  expect(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[master.id], 'sketchIncludeBackgroundInInstance')).toBe('false')
  rerender()
  await click(toggle())
  expect(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[master.id], 'sketchIncludeBackgroundInInstance')).toBe('true')
  rerender()
  editor.undo()
  expect(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[master.id], 'sketchIncludeBackgroundInInstance')).toBe('false')
})

test('#6039 multi-selected instances switch variants atomically', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const fixture = variantSetDoc()
  const editor = new Editor(fixture.doc)
  editors.push(editor)
  const a = insertInstance(editor.state.doc, fixture.defaultVariant.id, fixture.doc.pages[0].id, { x: 0, y: 200 })
  const b = insertInstance(editor.state.doc, fixture.defaultVariant.id, fixture.doc.pages[0].id, { x: 120, y: 200 })
  editor.load(editor.state.doc)
  editor.select([a, b])
  const active = editor.state.doc.nodes[fixture.activeVariant.id]
  const defaultNode = editor.state.doc.nodes[fixture.defaultVariant.id]
  expect(active.component!.variants.State).toBe('Active')
  expect(defaultNode.component!.variants.State).toBe('Default')
  mount(<PendingEditContext.Provider value={editor}>
    <MultiSelectionInspector editor={editor} nodes={editor.state.selection.map(id => editor.state.doc.nodes[id])} />
  </PendingEditContext.Provider>)
  expect(document.querySelector('[data-testid="multi-instance-variants"]')).toBeTruthy()
  await choose(document.querySelector('button[aria-label="Variant State"]'), 'Active')
  expect(editor.state.doc.nodes[a].instance!.componentId).toBe(fixture.activeVariant.id)
  expect(editor.state.doc.nodes[b].instance!.componentId).toBe(fixture.activeVariant.id)
  editor.undo()
  expect(editor.state.doc.nodes[a].instance!.componentId).toBe(fixture.defaultVariant.id)
  expect(editor.state.doc.nodes[b].instance!.componentId).toBe(fixture.defaultVariant.id)
})

function variantSetDoc() {
  const doc = blank('6039 variants')
  doc.schemaVersion = 43
  const set = node('section', 0, 0, 260, 120)
  set.name = 'Button'
  set.componentSet = true
  const defaultVariant = node('frame', 10, 10, 80, 40)
  defaultVariant.component = { variants: { State: 'Default', Size: 'Small' }, properties: {} }
  defaultVariant.name = 'Default/Small'
  const activeVariant = node('frame', 110, 10, 80, 40)
  activeVariant.component = { variants: { State: 'Active', Size: 'Small' }, properties: {} }
  activeVariant.name = 'Active/Small'
  set.children = [defaultVariant.id, activeVariant.id]
  doc.nodes[set.id] = set
  doc.nodes[defaultVariant.id] = defaultVariant
  doc.nodes[activeVariant.id] = activeVariant
  doc.pages[0].children = [set.id]
  setSketchNodeBinding(doc, set, 'sketchVariantProperties', JSON.stringify([
    { _class: 'variantProperty', do_objectID: 'P-STATE', name: 'State', values: [
      { _class: 'variantPropertyValue', do_objectID: 'V-DEFAULT', name: 'Default' },
      { _class: 'variantPropertyValue', do_objectID: 'V-ACTIVE', name: 'Active' },
      { _class: 'variantPropertyValue', do_objectID: 'V-UNUSED', name: 'Unused' },
    ] },
    { _class: 'variantProperty', do_objectID: 'P-SIZE', name: 'Size', values: [
      { _class: 'variantPropertyValue', do_objectID: 'V-SMALL', name: 'Small' },
    ] },
  ]))
  return { doc, set, defaultVariant, activeVariant }
}

function catalog(doc: DesignDocument, setId: string) {
  return JSON.parse(readSketchNodeBinding(doc, doc.nodes[setId], 'sketchVariantProperties')!)
}

test.each(['read-only', 'locked parent', 'protected page'] as const)('#7668 disables variant property editing on a %s target', async restriction => {
  const { doc, set } = variantSetDoc()
  if (restriction === 'locked parent') {
    const parent = node('section', 0, 0, 600, 700)
    parent.locked = true
    parent.children = [set.id]
    doc.nodes[parent.id] = parent
    doc.pages[0].children = [parent.id]
  }
  if (restriction === 'protected page') {
    const system = doc.designSystem ??= emptySystem()
    system.sketchContainers = { ...system.sketchContainers, figDocument: { source: 'figma', internalPages: [doc.pages[0].id] } }
  }
  const editor = new Editor(doc)
  editors.push(editor)
  if (restriction === 'read-only') editor.setMutationRestriction('Read only')
  const owner = editor.authoredDocument.nodes[set.id]
  const { host } = mount(<><VariantPropertyButton editor={editor} owner={owner} /><SketchVariantEditor editor={editor} owner={owner} /></>)
  expect(host.querySelector<HTMLButtonElement>('[data-sketch-edit-variants]')?.disabled).toBe(true)
  const open = host.querySelector<HTMLButtonElement>('.sketch-property-button')!
  expect(open.disabled).toBe(true)
  await click(open)
  expect(document.querySelector('.sketch-property-dialog')).toBeNull()
})

test('#6039 Sketch variant properties and values reorder/delete through history and the property dialog', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc, set } = variantSetDoc()
  const editor = new Editor(doc)
  editors.push(editor)
  editor.reorderVariantAxis(set.id, 'State', 1)
  expect(catalog(editor.authoredDocument, set.id).map((p: { name: string }) => p.name)).toEqual(['Size', 'State'])
  editor.undo()
  expect(catalog(editor.authoredDocument, set.id).map((p: { name: string }) => p.name)).toEqual(['State', 'Size'])
  editor.reorderVariantValue(set.id, 'State', 'Active', -1)
  expect(catalog(editor.authoredDocument, set.id)[0].values.map((v: { name: string }) => v.name))
    .toEqual(['Active', 'Default', 'Unused'])
  editor.removeVariantValue(set.id, 'State', 'Unused')
  expect(catalog(editor.authoredDocument, set.id)[0].values.map((v: { name: string }) => v.name))
    .toEqual(['Active', 'Default'])
  const before = editor.authoredDocument
  editor.removeVariantValue(set.id, 'State', 'Default')
  expect(editor.authoredDocument).toBe(before)

  editor.undo()
  const { host } = mount(<PendingEditContext.Provider value={editor}>
    <VariantPropertyButton editor={editor} owner={editor.state.doc.nodes[set.id]} axis="State" value="Default" />
  </PendingEditContext.Provider>)
  const open = host.querySelector<HTMLButtonElement>('button[aria-label="Edit variant property State"]')!
  await click(open)
  const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Variant Property"]')!
  expect(dialog).toBeTruthy()
  const deleteUnused = dialog.querySelector<HTMLButtonElement>('button[aria-label="Delete value 3"]')!
  expect(deleteUnused.disabled).toBe(false)
  await click(deleteUnused)
  const apply = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Apply')!
  await click(apply)
  expect(catalog(editor.authoredDocument, set.id)[0].values.map((v: { name: string }) => v.name)).not.toContain('Unused')
})

test('#6039 Sketch Back to Parent button returns from an instance child to its component', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('6039 back')
  doc.schemaVersion = 43
  const master = node('frame', 0, 0, 120, 60)
  master.component = { variants: {}, properties: {} }
  const child = node('rectangle', 0, 0, 40, 20)
  master.children = [child.id]
  doc.nodes[master.id] = master
  doc.nodes[child.id] = child
  doc.pages[0].children = [master.id]
  const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
  const editor = new Editor(doc)
  editors.push(editor)
  const materialized = originNode(editor.state.doc, instanceId, child.id)
  editor.select([materialized.id])
  const noop = () => {}
  const props = {
    editor, matrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number],
    uiMode: 'sketch' as const, locale: 'en' as const, displayView: { x: 0, y: 0, zoom: 1 },
    size: { width: 800, height: 600 }, onRestoreFocus: noop,
  }
  const { host, root } = mount(<CanvasSelectionFloatingActions {...props} node={editor.state.doc.nodes[materialized.id]} />)
  const button = host.querySelector<HTMLButtonElement>('[data-testid="canvas-back-to-parent"]')!
  expect(button.textContent).toBe('Back to Parent')
  await click(button)
  expect(editor.state.selection).toEqual([instanceId])
  await act(async () => { root.render(<CanvasSelectionFloatingActions {...props} node={editor.state.doc.nodes[instanceId]} />) })
  expect(host.querySelector('[data-testid="canvas-back-to-parent"]')).toBeNull()
})

function nativeSketchBytes() {
  const target = {
    _class: 'artboard', do_objectID: 'TARGET-A', name: 'Target',
    frame: { _class: 'rect', x: 300, y: 0, width: 120, height: 80 }, layers: [],
  }
  const master = {
    _class: 'symbolMaster', do_objectID: 'MASTER-1', symbolID: 'SYM-6039', name: 'Card',
    frame: { _class: 'rect', x: 0, y: 0, width: 120, height: 80 },
    layers: [
      { _class: 'rectangle', do_objectID: 'BG', name: 'BG',
        frame: { _class: 'rect', x: 0, y: 0, width: 80, height: 80 },
        style: { fills: [{ _class: 'fill', isEnabled: true, fillType: 0,
          color: { _class: 'color', red: 0.5, green: 0.5, blue: 0.5, alpha: 1 } }] } },
      { _class: 'MSImmutableHotspotLayer', do_objectID: 'HOT', name: 'Hotspot',
        frame: { _class: 'rect', x: 80, y: 0, width: 40, height: 40 } },
    ],
  }
  const instance = {
    _class: 'symbolInstance', do_objectID: 'INST-1', name: 'Instance', symbolID: 'SYM-6039',
    frame: { _class: 'rect', x: 0, y: 120, width: 120, height: 80 },
    overrideValues: [
      { _class: 'overrideValue', overrideName: 'HOT_flowDestination', value: 'TARGET-A' },
      { _class: 'overrideValue', overrideName: 'BG_tintColor',
        value: { _class: 'color', red: 0, green: 0, blue: 1, alpha: 1 } },
    ],
  }
  const none = {
    _class: 'symbolInstance', do_objectID: 'INST-NONE', name: 'No target', symbolID: 'SYM-6039',
    frame: { _class: 'rect', x: 0, y: 220, width: 120, height: 80 },
    overrideValues: [{ _class: 'overrideValue', overrideName: 'HOT_flowDestination', value: '' }],
  }
  return zipSync({
    'meta.json': strToU8(JSON.stringify({ appVersion: '99.1', version: 146 })),
    'document.json': strToU8(JSON.stringify({
      _class: 'document', do_objectID: 'DOC-6039', colorSpace: 0, currentPageIndex: 0,
      pages: [{ _class: 'MSJSONFileReference', _ref: 'pages/PAGE' }],
    })),
    'user.json': strToU8('{}'),
    'pages/PAGE.json': strToU8(JSON.stringify({
      _class: 'page', do_objectID: 'PAGE', name: 'Page', layers: [target, master, instance, none],
    })),
  })
}

test('#6039 real WASM sketch import/export preserves hotspot and tint overrides', () => {
  const doc = parseDocumentJson(import_sketch_json(nativeSketchBytes())).document as DesignDocument
  const inst = doc.nodes['INST-1'].instance!
  expect(inst.overrides.HOT.prototypeInteractions).toEqual([
    { trigger: 'click', actions: [{ kind: 'navigate', target: 'TARGET-A', transitionStyle: 'none' }] },
  ])
  expect((inst.overrides.BG.fills as { color: string }[])[0].color).toBe('#0000ff')
  expect(doc.nodes['INST-NONE'].instance!.overrides.HOT.prototypeInteractions).toEqual([])
  const bytes = export_sketch_json(JSON.stringify(doc))
  const files = unzipSync(bytes)
  const pageName = Object.keys(files).find(name => name.startsWith('pages/'))!
  const page = JSON.parse(strFromU8(files[pageName]))
  const exported = page.layers.find((layer: { name: string }) => layer.name === 'Instance')
  const values = exported.overrideValues as { overrideName: string; value: unknown }[]
  expect(values.some(v => v.overrideName.endsWith('_flowDestination') && v.value)).toBe(true)
  expect(values.some(v => v.overrideName.endsWith('_tintColor') && (v.value as { blue?: number }).blue === 1)).toBe(true)
  const again = parseDocumentJson(import_sketch_json(bytes)).document as DesignDocument
  expect(again.nodes['INST-1'].instance!.overrides.HOT.prototypeInteractions).toEqual(inst.overrides.HOT.prototypeInteractions)
})

test('#6039 real WASM Show fills as instances round-trips includeBackgroundColorInInstance', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('6039 show fills')
  doc.schemaVersion = 43
  const master = node('frame', 0, 0, 60, 40)
  master.name = 'Panel'
  master.component = { variants: {}, properties: {} }
  master.fills = [paint('#ff0000')]
  doc.nodes[master.id] = master
  doc.pages[0].children = [master.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([master.id])
  editor.updateProperties([master.id], (target, draft) => {
    setSketchNodeBinding(draft, target, 'sketchIncludeBackgroundInInstance', 'false')
  }, '设置实例显示填充')
  const bytes = export_sketch_json(JSON.stringify(editor.authoredDocument))
  const files = unzipSync(bytes)
  const pageName = Object.keys(files).find(name => name.startsWith('pages/'))!
  const page = JSON.parse(strFromU8(files[pageName]))
  const exportedMaster = page.layers.find((layer: { _class: string }) => layer._class === 'symbolMaster')
  expect(exportedMaster.includeBackgroundColorInInstance).toBe(false)
  const again = parseDocumentJson(import_sketch_json(bytes)).document as DesignDocument
  const importedMaster = Object.values(again.nodes).find(candidate => candidate.name === 'Panel')!
  expect(readSketchNodeBinding(again, importedMaster, 'sketchIncludeBackgroundInInstance')).toBe('false')
})

test('#7879 used variant IDs survive renaming, and read-only transitions dismiss both editors', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc, set } = variantSetDoc()
  const editor = new Editor(doc)
  editors.push(editor)
  const owner = editor.authoredDocument.nodes[set.id]
  const { host } = mount(<><VariantPropertyButton editor={editor} owner={owner} axis="State" /><SketchVariantEditor editor={editor} owner={owner} /></>)
  const property = host.querySelector<HTMLButtonElement>('.sketch-property-button')!
  const variants = host.querySelector<HTMLButtonElement>('[data-sketch-edit-variants]')!
  await click(property)
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Value 1"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'Renamed')
    field.dispatchEvent(new Event('input',{ bubbles:true }))
  })
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="Delete value 1"]')!.disabled).toBe(true)
  const secondaryPress = () => {
    for (const button of [1, 2]) {
      act(() => { document.querySelector('.modal-backdrop')?.dispatchEvent(new MouseEvent('pointerdown', { button, bubbles:true })) })
    }
  }
  secondaryPress()
  expect(field.isConnected && field.value).toBe('Renamed')
  const rows = () => document.querySelectorAll('.sketch-property-value-row').length
  const before = rows()
  for (const options of [{ctrlKey:true,metaKey:true}, {ctrlKey:true,shiftKey:true}, {metaKey:true,altKey:true}, {ctrlKey:true,keyCode:229}]) {
    act(() => { field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...options})) })
    expect(rows()).toBe(before)
  }
  act(() => editor.setMutationRestriction('Read only'))
  expect(document.querySelector('.sketch-property-dialog')).toBeNull()
  expect(property.disabled && variants.disabled).toBe(true)
  act(() => editor.setMutationRestriction())
  await click(variants)
  secondaryPress()
  const panel = document.querySelector('.sketch-edit-variants')!
  const backdrop = document.querySelector('.modal-backdrop')!
  const press = (target: Element, type: string) => act(() => {
    target.dispatchEvent(new MouseEvent(type, {button:0, bubbles:true, cancelable:true}))
  })
  press(backdrop, 'pointerdown')
  press(panel, 'pointerup')
  expect(panel.isConnected).toBe(true)
  press(panel, 'pointerdown')
  press(backdrop, 'pointerup')
  expect(panel.isConnected).toBe(true)
  press(backdrop, 'pointerdown')
  press(backdrop, 'pointerup')
  expect(panel.isConnected).toBe(false)
  await click(variants)
  expect(document.querySelector('.sketch-edit-variants')).toBeTruthy()
  act(() => editor.setMutationRestriction('Read only'))
  expect(document.querySelector('.sketch-edit-variants')).toBeNull()
})
