// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Editor } from './engine'
import { blank, defaultLayoutGrid, defaultTextStyle, node, paint, stroke, validateDocument } from './model'
import { emptySystem, installLibrary, publishLibrary, uninstallLibrary } from './design-system'
import { insertInstance, setOverride, stampKeys } from './components'
import { FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { ComponentPanel } from './ComponentPanel'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { MultiStylePanel } from './MultiStylePanel'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'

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

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  roots.push({ root, host })
  return host
}

function setInput(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  if (el instanceof HTMLInputElement) el.dispatchEvent(new Event('change', { bubbles: true }))
}

function variantLibrarySource() {
  const source = blank('Variant Library')
  source.schemaVersion = 6
  const system = (source.designSystem = emptySystem())
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.brand = {
    name: 'Brand', kind: 'color', collection: 'theme',
    values: { Light: '#ff0000', Dark: '#0000ff' },
  }
  system.styles.brandFill = {
    name: 'Brand Fill', kind: 'paint', value: [paint('#ff0000')],
    bindings: { 'fills.0.color': 'brand' },
  }
  const iconA = node('frame', 0, 0, 20, 20)
  iconA.name = 'Icon A'
  iconA.component = { variants: {}, properties: {} }
  const iconB = node('frame', 40, 0, 20, 20)
  iconB.name = 'Icon B'
  iconB.component = { variants: {}, properties: {} }
  source.nodes[iconA.id] = iconA
  source.nodes[iconB.id] = iconB
  source.pages[0].children = [iconA.id, iconB.id]

  const v1 = node('frame', 0, 100, 100, 40)
  v1.name = 'Variant A'
  v1.component = { variants: { State: 'A' }, properties: {} }
  const v2 = node('frame', 140, 100, 100, 40)
  v2.name = 'Variant B'
  v2.component = { variants: { State: 'B' }, properties: {} }
  source.nodes[v1.id] = v1
  source.nodes[v2.id] = v2
  source.pages[0].children.push(v1.id, v2.id)
  const slot1 = insertInstance(source, iconA.id, source.pages[0].id, { x: 0, y: 0 }, v1.id)
  const slot2 = insertInstance(source, iconA.id, source.pages[0].id, { x: 0, y: 0 }, v2.id)
  stampKeys(source, v1.id)
  stampKeys(source, v2.id)
  const slotKey1 = source.nodes[slot1].componentKey!
  const slotKey2 = source.nodes[slot2].componentKey!
  const set = node('section', -20, 60, 360, 140)
  set.name = 'Button Set'
  set.componentSet = true
  set.children = [v1.id, v2.id]
  set.componentSetProperties = {
    swap: {
      name: 'Icon',
      kind: 'instance-swap',
      targetKey: slotKey1,
      variantTargets: { [v1.id]: [slotKey1], [v2.id]: [slotKey2] },
      defaultValue: iconA.id,
    },
  }
  source.nodes[set.id] = set
  source.pages[0].children = source.pages[0].children.filter(id => id !== v1.id && id !== v2.id && id !== slot1 && id !== slot2)
  source.pages[0].children.push(set.id)

  const card = node('frame', 0, 320, 160, 80)
  card.name = 'Card'
  card.component = { variants: {}, properties: {} }
  source.nodes[card.id] = card
  source.pages[0].children.push(card.id)
  const nested = insertInstance(source, v1.id, source.pages[0].id, { x: 0, y: 0 }, card.id)
  source.nodes[nested].instance!.propertyValues = { swap: iconB.id }
  stampKeys(source, card.id)
  return { source, v1, v2, set, card, nested, iconA, iconB, slot1, slot2 }
}

test('#4495-1 library install namespaces style bindings and installs variant componentSetProperties swaps', async () => {
  const { source, iconA, iconB, card, nested } = variantLibrarySource()
  validateDocument(source)
  const pkg = await publishLibrary(source, 1)
  const editor = new Editor(blank('Consumer'))
  editors.push(editor)
  expect(editor.change('Install library', draft => installLibrary(draft, pkg)).status).toBe('committed')
  const doc = editor.state.doc
  const library = doc.designSystem!.libraries[source.id]
  expect(library).toBeTruthy()
  const style = doc.designSystem!.styles[`${source.id}/brandFill`]
  expect(style.bindings).toEqual({ 'fills.0.color': `${source.id}/brand` })
  const installedCard = doc.nodes[library.nodeMap[card.id]]
  const installedNested = doc.nodes[library.nodeMap[nested]]
  expect(installedCard).toBeTruthy()
  expect(installedNested?.instance?.propertyValues.swap).toBe(library.nodeMap[iconB.id])
  expect(installedNested.instance?.propertyValues.swap).not.toBe(iconB.id)
  expect(() => validateDocument(doc)).not.toThrow()

  // Uninstall must fail closed while any local document state still references
  // the installed library's page modes, styles or extended overrides.
  const withPageMode = structuredClone(doc)
  withPageMode.pages[0].variableModes = { [`${source.id}/theme`]: 'Dark' }
  expect(() => uninstallLibrary(withPageMode, source.id)).toThrow()

  const withStyleBinding = structuredClone(doc)
  withStyleBinding.designSystem!.styles.local = {
    name: 'Local', kind: 'paint', value: [paint('#ffffff')],
    bindings: { 'fills.0.color': `${source.id}/brand` },
  }
  expect(() => uninstallLibrary(withStyleBinding, source.id)).toThrow()

  const withOverrideAlias = structuredClone(doc)
  const system = withOverrideAlias.designSystem!
  system.collections.localBase = { name: 'Local', modes: ['Light'], defaultMode: 'Light' }
  system.collections.localChild = {
    name: 'Local Child', modes: ['Light'], defaultMode: 'Light', extendsCollectionId: 'localBase',
    overrides: { localVar: { Light: { alias: `${source.id}/brand` } } },
  }
  system.activeModes.localBase = 'Light'
  system.activeModes.localChild = 'Light'
  system.variables.localVar = { name: 'Local Var', kind: 'color', collection: 'localBase', values: { Light: '#000000' } }
  expect(() => uninstallLibrary(withOverrideAlias, source.id)).toThrow()

  const clean = new Editor(structuredClone(doc))
  editors.push(clean)
  clean.change('Uninstall library', draft => uninstallLibrary(draft, source.id))
  expect(clean.state.doc.designSystem?.libraries[source.id]).toBeUndefined()
  expect(() => validateDocument(clean.state.doc)).not.toThrow()
})

test('#4495-2 applying a shared style clears conflicting instance overrides and node bindings', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Override style')
  doc.schemaVersion = 6
  const system = (doc.designSystem = emptySystem())
  system.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
  system.activeModes.c = 'Default'
  system.variables.ink = { name: 'Ink', kind: 'color', collection: 'c', values: { Default: '#aa0000' } }
  const main = node('frame', 0, 0, 120, 80)
  main.name = 'Card'
  main.component = { variants: {}, properties: {} }
  const child = node('rectangle', 10, 10, 60, 40)
  child.fills = [paint('#00aa00')]
  main.children = [child.id]
  doc.nodes[main.id] = main
  doc.nodes[child.id] = child
  doc.pages[0].children = [main.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([main.id])
  editor.createComponent()
  const componentId = editor.state.selection[0]
  editor.insertComponent(componentId)
  const instanceId = editor.state.selection[0]
  const generated = () => Object.values(editor.state.doc.nodes).find(item => item.instanceOrigin?.owner === instanceId && item.kind === 'rectangle')!
  const instanceKey = generated().instanceOrigin!.key
  editor.change('Setup style', draft => {
    const sys = draft.designSystem!
    sys.styles.blue = { name: 'Blue', kind: 'paint', value: [paint('#0000ff')] }
    const nodeTarget = draft.nodes[generated().id]
    nodeTarget.bindings = { 'fills.0.color': 'ink' }
    setOverride(draft, instanceId, instanceKey, {
      fills: [paint('#aa0000')],
      bindings: { 'fills.0.color': 'ink' },
    })
  })
  expect(editor.state.doc.nodes[generated().id].fills[0].color).toBe('#aa0000')
  const host = mount(
    <PendingEditContext.Provider value={editor}>
      <FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[generated().id]} field="fills" />
    </PendingEditContext.Provider>,
  )
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')!.click() })
  const option = [...document.querySelectorAll<HTMLButtonElement>('.figma-shared-style-option')].find(button => button.textContent?.includes('Blue'))!
  expect(option).toBeTruthy()
  await act(async () => { option.click() })
  const applied = editor.state.doc
  const appliedChild = applied.nodes[generated().id]
  expect(appliedChild.styleRefs?.fills).toBe(Object.keys(applied.designSystem!.styles).find(id => applied.designSystem!.styles[id].name === 'Blue'))
  expect(appliedChild.fills[0].color).toBe('#0000ff')
  expect(appliedChild.bindings?.['fills.0.color']).toBeUndefined()
  const override = applied.nodes[instanceId].instance!.overrides[instanceKey]
  expect(override?.fills).toBeUndefined()
  expect((override?.bindings as Record<string, string> | undefined)?.['fills.0.color']).toBeUndefined()
  // Reopen the resolved document: the applied style must persist instead of
  // bouncing back to the old override once the kernel reapplies it.
  const reopened = new Editor(JSON.parse(JSON.stringify(editor.authoredDocument)))
  editors.push(reopened)
  const reopenedChild = Object.values(reopened.state.doc.nodes).find(item => item.instanceOrigin?.owner === instanceId && item.kind === 'rectangle')!
  expect(reopenedChild.fills[0].color).toBe('#0000ff')
  expect(() => validateDocument(reopened.state.doc)).not.toThrow()
})

test('#4495-2 ComponentPanel style override applies on a child with conflicting overrides', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Panel style')
  doc.schemaVersion = 12
  const system = (doc.designSystem = emptySystem())
  system.styles.body = { name: 'Body', kind: 'text', value: { ...defaultTextStyle(), weight: 700, fontSize: 24 } }
  const main = node('frame', 0, 0, 160, 60)
  main.name = 'Button'
  main.component = { variants: {}, properties: {} }
  const text = node('text', 8, 8, 120, 24)
  text.name = 'Label'
  text.text = 'Hello'
  text.fontSize = 16
  main.children = [text.id]
  doc.nodes[main.id] = main
  doc.nodes[text.id] = text
  doc.pages[0].children = [main.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([main.id])
  editor.createComponent()
  const componentId = editor.state.selection[0]
  editor.insertComponent(componentId)
  const instanceId = editor.state.selection[0]
  const generated = Object.values(editor.state.doc.nodes).find(item => item.instanceOrigin?.owner === instanceId && item.kind === 'text')!
  editor.change('Override child', draft => {
    setOverride(draft, instanceId, generated.instanceOrigin!.key, { fontSize: 40, textStyle: { ...defaultTextStyle(), weight: 300 } })
  })
  expect(editor.state.doc.nodes[generated.id].fontSize).toBe(40)
  mount(
    <PendingEditContext.Provider value={editor}>
      <ComponentPanel editor={editor} node={editor.state.doc.nodes[instanceId]} ids={[instanceId]} />
    </PendingEditContext.Provider>,
  )
  const select = document.querySelector<HTMLButtonElement>(`button[aria-label="Text style override ${generated.name}"]`)!
  expect(select).toBeTruthy()
  act(() => { select.click() })
  act(() => { document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="body"]')!.click() })
  const updated = editor.state.doc.nodes[generated.id]
  expect(updated.styleRefs?.textStyle).toBe('body')
  expect(updated.fontSize).toBe(24)
  expect(updated.textStyle?.weight).toBe(700)
})

test('#4495-3 layout grid edits detach shared style instead of reverting', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Grid style edit')
  doc.schemaVersion = 12
  const frame = node('frame', 0, 0, 320, 240)
  frame.layoutGrids = [{ ...defaultLayoutGrid(), axis: 'column', count: 4, gutter: 8, margin: 12, sectionSize: undefined }]
  frame.styleRefs = { layoutGrids: 'grid' }
  doc.designSystem = {
    ...emptySystem(),
    styles: { grid: { name: 'Grid', kind: 'grid', value: structuredClone(frame.layoutGrids) } },
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editors.push(editor)
  function Host() {
    useSyncExternalStore(editor.subscribe, editor.snapshot)
    return <PendingEditContext.Provider value={editor}><LayoutGuidePanel editor={editor} frame={editor.state.doc.nodes[frame.id]} ids={[frame.id]} /></PendingEditContext.Provider>
  }
  mount(<Host />)
  const input = document.querySelector<HTMLInputElement>('input[aria-label="数量"]')!
  expect(input).toBeTruthy()
  await act(async () => {
    setInput(input, '8')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  const edited = editor.state.doc.nodes[frame.id]
  expect(edited.styleRefs?.layoutGrids).toBeUndefined()
  expect(edited.layoutGrids?.[0].count ?? edited.layoutGrid?.count).toBe(8)
})

test('#4495-3 multi-select fill style edits detach links and shared style pickers exist and apply to all layers', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Multi style edit')
  doc.schemaVersion = 12
  doc.designSystem = {
    ...emptySystem(),
    styles: {
      brand: { name: 'Brand', kind: 'paint', value: [paint('#112233')] },
      alt: { name: 'Alt', kind: 'paint', value: [paint('#445566')] },
      grid: { name: 'Grid', kind: 'grid', value: [defaultLayoutGrid()] },
      body: { name: 'Body', kind: 'text', value: { ...defaultTextStyle(), weight: 500, fontSize: 16 } },
    },
  }
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 60, 0, 40, 40)
  a.fills = [paint('#112233')]
  b.fills = [paint('#112233')]
  a.styleRefs = { fills: 'brand' }
  b.styleRefs = { fills: 'brand' }
  const frame = node('frame', 0, 100, 200, 100)
  frame.layoutGrids = [defaultLayoutGrid()]
  frame.styleRefs = { layoutGrids: 'grid' }
  const t1 = node('text', 0, 220, 120, 30)
  const t2 = node('text', 140, 220, 120, 30)
  t1.text = 'A'
  t2.text = 'B'
  t1.fontSize = 16
  t2.fontSize = 16
  t1.textStyle = defaultTextStyle()
  t2.textStyle = defaultTextStyle()
  t1.styleRefs = { textStyle: 'body' }
  t2.styleRefs = { textStyle: 'body' }
  for (const item of [a, b, frame, t1, t2]) doc.nodes[item.id] = item
  doc.pages[0].children = [a.id, b.id, frame.id, t1.id, t2.id]
  const editor = new Editor(doc)
  editors.push(editor)

  // Shared style picker in the multi style panel applies to every layer and
  // clears any conflicting override state.
  const host = mount(
    <PendingEditContext.Provider value={editor}>
      <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[a.id], editor.state.doc.nodes[b.id]]} />
    </PendingEditContext.Provider>,
  )
  const fillTrigger = host.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')!
  expect(fillTrigger).toBeTruthy()
  expect(host.querySelector('[data-testid="shared-style-trigger-strokes"]')).toBeTruthy()
  expect(host.querySelector('[data-testid="shared-style-trigger-effects"]')).toBeTruthy()
  await act(async () => { fillTrigger.click() })
  const alt = [...document.querySelectorAll<HTMLButtonElement>('.figma-shared-style-option')].find(option => option.textContent?.includes('Alt'))!
  await act(async () => { alt.click() })
  expect(editor.state.doc.nodes[a.id].styleRefs?.fills).toBe('alt')
  expect(editor.state.doc.nodes[b.id].styleRefs?.fills).toBe('alt')
  expect(editor.state.doc.nodes[a.id].fills[0].color).toBe('#445566')
  expect(editor.state.doc.nodes[b.id].fills[0].color).toBe('#445566')

  // Editing the linked fill through the multi style panel detaches the link.
  act(() => setInput(document.querySelector<HTMLInputElement>('input[aria-label="Fill 1 color"]')!, '#778899'))
  act(() => document.querySelector<HTMLInputElement>('input[aria-label="Fill 1 color"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(editor.state.doc.nodes[a.id].styleRefs?.fills).toBeUndefined()
  expect(editor.state.doc.nodes[b.id].styleRefs?.fills).toBeUndefined()
  expect(editor.state.doc.nodes[a.id].fills[0].color).toBe('#778899')
  expect(editor.state.doc.nodes[b.id].fills[0].color).toBe('#778899')

  // Frame and text multi-selection expose their own pickers.
  const frameHost = mount(
    <PendingEditContext.Provider value={editor}>
      <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[frame.id], editor.state.doc.nodes[a.id]]} />
    </PendingEditContext.Provider>,
  )
  expect(frameHost.querySelector('[data-testid="shared-style-trigger-layoutGrids"]')).toBeTruthy()
  const textHost = mount(
    <PendingEditContext.Provider value={editor}>
      <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[t1.id], editor.state.doc.nodes[t2.id]]} />
    </PendingEditContext.Provider>,
  )
  expect(textHost.querySelector('[data-testid="shared-style-trigger-textStyle"]')).toBeTruthy()
})

test('#4495-3 multi-select text size and weight edits detach linked text styles', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Multi text edit')
  doc.schemaVersion = 4
  doc.designSystem = {
    ...emptySystem(),
    styles: { body: { name: 'Body', kind: 'text', value: { ...defaultTextStyle(), weight: 400, fontSize: 16 } } },
  }
  const t1 = node('text', 0, 0, 120, 30)
  const t2 = node('text', 140, 0, 120, 30)
  for (const text of [t1, t2]) {
    text.text = 'Hi'
    text.fontSize = 16
    text.textStyle = defaultTextStyle()
    text.styleRefs = { textStyle: 'body' }
    doc.nodes[text.id] = text
  }
  doc.pages[0].children = [t1.id, t2.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const host = mount(
    <PendingEditContext.Provider value={editor}>
      <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[t1.id], editor.state.doc.nodes[t2.id]]} />
    </PendingEditContext.Provider>,
  )
  const size = host.querySelector<HTMLInputElement>('input[aria-label="字号"]')!
  await act(async () => {
    setInput(size, '22')
    size.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  for (const id of [t1.id, t2.id]) {
    expect(editor.state.doc.nodes[id].fontSize).toBe(22)
    expect(editor.state.doc.nodes[id].styleRefs?.textStyle).toBeUndefined()
  }
})

test('#4495-4 stroke styles capture a fill-compatible palette and fill style updates stay field-scoped', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Stroke styles')
  doc.schemaVersion = 12
  doc.designSystem = { ...emptySystem(), styles: { brand: { name: 'Brand', kind: 'paint', value: [paint('#ff0000')] } } }
  const fillNode = node('rectangle', 0, 0, 60, 40)
  fillNode.fills = [paint('#ff0000')]
  const strokeNode = node('rectangle', 80, 0, 60, 40)
  strokeNode.fills = []
  strokeNode.strokes = [{ ...stroke('#0000ff', 4), align: 'inside' }]
  const consumer = node('rectangle', 160, 0, 60, 40)
  consumer.fills = [paint('#ff0000')]
  consumer.styleRefs = { fills: 'brand' }
  doc.nodes[fillNode.id] = fillNode
  doc.nodes[strokeNode.id] = strokeNode
  doc.nodes[consumer.id] = consumer
  doc.pages[0].children = [fillNode.id, strokeNode.id, consumer.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const host = mount(
    <PendingEditContext.Provider value={editor}>
      <FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[strokeNode.id]} field="strokes" />
    </PendingEditContext.Provider>,
  )
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-strokes"]')!.click() })
  const nameInput = document.querySelector<HTMLInputElement>('.figma-shared-style-popover input[aria-label="New style name"]')!
  await act(async () => setInput(nameInput, 'Stroke Blue'))
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="shared-style-create-btn"]')!.click() })
  const createdId = editor.state.doc.nodes[strokeNode.id].styleRefs!.strokes
  const created = editor.state.doc.designSystem!.styles[createdId]
  expect(created.value).toEqual([expect.objectContaining({ kind: 'solid', color: '#0000ff' })])
  expect(created.strokes).toBeUndefined()
  // The stroke-created palette style is compatible with fills for consumers.
  editor.change('Apply stroke style to fill', draft => {
    draft.nodes[fillNode.id].styleRefs = { fills: createdId }
  })
  expect(editor.state.doc.nodes[fillNode.id].fills[0].color).toBe('#0000ff')

  // Update the fill style from the stroke selection: consumers stay filled
  // with the stroke palette and do not gain strokes.
  const strokeHost = mount(
    <PendingEditContext.Provider value={editor}>
      <FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[strokeNode.id]} field="strokes" />
    </PendingEditContext.Provider>,
  )
  await act(async () => { strokeHost.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-strokes"]')!.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="shared-style-update-brand"]')!.click() })
  const updated = editor.state.doc
  expect(updated.designSystem!.styles.brand.value).toEqual([expect.objectContaining({ kind: 'solid', color: '#0000ff' })])
  expect(updated.designSystem!.styles.brand.strokes).toBeUndefined()
  expect(updated.nodes[consumer.id].fills).toHaveLength(1)
  expect(updated.nodes[consumer.id].fills[0].color).toBe('#0000ff')
  expect(updated.nodes[consumer.id].strokes).toEqual([])
  expect(() => validateDocument(updated)).not.toThrow()
})
