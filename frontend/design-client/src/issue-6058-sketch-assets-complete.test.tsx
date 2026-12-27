// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ComponentPanel } from './ComponentPanel'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { insertInstance } from './components'
import { PendingEditContext } from './pending-edit-context'
import { SketchAssetBrowser } from './SketchAssetBrowser'
import { SketchAssetInspector } from './SketchAssetInspector'
import { SketchAssetPreview } from './SketchAssetPreview'
import { SketchAssetPicker } from './SketchAssetPicker'
import { SketchInsertionDialog } from './SketchInsertionDialog'
import { SketchReplacementDialog, type SketchReplacementTarget } from './SketchReplacementDialog'
import { SketchComponentsView } from './SketchComponentsView'
import { SketchWindowTools } from './SketchWindowTools'
import { registerSketchLibrary, resetSketchLibraryRegistryForTests, setSketchLibraryEnabled } from './sketch-library-registry'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { closeCommandSearch, commandSearchInitialQuery, commandSearchSnapshot } from './command-search-session'
import { sketchAssetVariants } from './sketch-variants'

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []

beforeEach(() => {
  localStorage.clear()
  resetSketchLibraryRegistryForTests()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } })
})

afterEach(async () => {
  closeCommandSearch()
  await act(async () => root.unmount())
  host.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  resetSketchLibraryRegistryForTests()
  document.body.replaceChildren()
})

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function variantFixture() {
  const doc = blank('Variants')
  doc.schemaVersion = 38
  const set = node('section', 0, 0, 300, 120)
  set.name = 'Button'
  set.componentSet = true
  set.fills = []
  const off = node('frame', 0, 0, 100, 40)
  off.name = 'Button/State=Off'
  off.component = { variants: { State: 'Off' }, properties: {} }
  const on = node('frame', 140, 0, 100, 40)
  on.name = 'Button/State=On'
  on.component = { variants: { State: 'On' }, properties: {} }
  set.children = [off.id, on.id]
  doc.nodes = { [set.id]: set, [off.id]: off, [on.id]: on }
  doc.pages[0].children = [set.id]
  return { doc, set, off, on }
}

test('#6058 picker supports thumbnails, hierarchy collapse, variant badges, shortcuts and command bar', async () => {
  const onChoose = vi.fn()
  const onClose = vi.fn()
  const onPreserve = vi.fn()
  const onHide = vi.fn()
  await act(async () => {
    root.render(
      <SketchAssetPicker title="Replace" searchLabel="Search" emptyLabel="Empty" confirmLabel="Replace"
        candidates={[
          { id: 'a', name: 'Group/Alpha', group: 'Group', source: 'Lib', variantCount: 2, preview: <span className="preview-a" /> },
          { id: 'b', name: 'Group/Beta', group: 'Group', source: 'Lib', preview: <span className="preview-b" /> },
        ]}
        preserveSize={false} onPreserveSizeChange={onPreserve}
        hideNested={false} onHideNestedChange={onHide}
        onChoose={onChoose} onClose={onClose} />,
    )
  })
  expect(document.querySelector('.preview-a')).toBeTruthy()
  expect(document.querySelector('[data-testid="sketch-asset-picker-variant-badge"]')).toBeTruthy()
  expect(document.querySelectorAll('.sketch-asset-picker-option')).toHaveLength(2)
  const group = document.querySelector<HTMLButtonElement>('.sketch-asset-picker-group')!
  expect(group.textContent).toContain('Group')
  await act(async () => { group.click() })
  expect(document.querySelectorAll('.sketch-asset-picker-option')).toHaveLength(0)
  await act(async () => { group.click() })
  expect(document.querySelectorAll('.sketch-asset-picker-option')).toHaveLength(2)
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  await act(async () => {
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', metaKey: true, bubbles: true, cancelable: true }))
  })
  expect(onPreserve).toHaveBeenCalledWith(true)
  await act(async () => {
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'H', code: 'KeyH', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
  })
  expect(onHide).toHaveBeenCalledWith(true)
  await act(async () => {
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, bubbles: true, cancelable: true }))
  })
  expect(document.querySelector('[data-testid="sketch-asset-picker-filter-menu"]')).toBeTruthy()
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="sketch-asset-picker-filter-menu"] [data-group="Group"]')!.click()
  })
  expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-asset-picker-group-filter"]')!.textContent).toContain('Group')
  await act(async () => {
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', metaKey: true, bubbles: true, cancelable: true }))
  })
  expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-asset-picker-group-filter"]')!.textContent).toContain('All Components')
  const before = commandSearchSnapshot()
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="sketch-asset-picker-command-bar"]')!.click() })
  expect(commandSearchSnapshot()).toBe(before + 1)
  expect(commandSearchInitialQuery()).toBe('')
  expect(onClose).toHaveBeenCalled()
})

test('#6058 picker guidance offers Replace anyway and Open settings', async () => {
  const onAllow = vi.fn()
  const onOpenSettings = vi.fn()
  await act(async () => {
    root.render(
      <SketchAssetPicker title="Replace" searchLabel="Search" emptyLabel="Empty" confirmLabel="Replace"
        candidates={[{ id: 'a', name: 'Alpha' }]}
        guidance={{ kind: 'disabled', onAllow, onOpenSettings }}
        onChoose={() => {}} onClose={() => {}} />,
    )
  })
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('.sketch-asset-picker-guidance button')]
  expect(buttons.map(button => button.textContent)).toEqual(['Replace anyway', 'Open settings'])
  await act(async () => { buttons[0]!.click(); buttons[1]!.click() })
  expect(onAllow).toHaveBeenCalledOnce()
  expect(onOpenSettings).toHaveBeenCalledOnce()
})

test('#6058 replacement dialog exposes preserve-size and nested hide toggles, disabled-library guidance and search', async () => {
  const libId = '11111111-1111-4111-8111-111111111111'
  const doc = blank('Replace')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  system.libraries[libId] = { name: 'Lib A', version: 1, digest: 'd', componentIds: [], nodeMap: {} }
  const remote = node('frame', 0, 0, 100, 40)
  remote.name = 'Shared'
  remote.component = { variants: {}, properties: {} }
  const local = node('frame', 140, 0, 100, 40)
  local.name = 'Local'
  local.component = { variants: {}, properties: {} }
  const inst = node('frame', 0, 100, 100, 40)
  inst.name = 'Local instance'
  inst.instance = { componentId: local.id, overrides: {}, propertyValues: {} }
  doc.nodes[remote.id] = remote
  doc.nodes[local.id] = local
  doc.nodes[inst.id] = inst
  doc.pages[0].children = [local.id, inst.id, remote.id]
  setSketchNodeBinding(doc, remote, 'sketchForeignLibraryID', libId)
  const editor = editorFor(doc)
  registerSketchLibrary({ id: libId, name: 'Lib A', version: 1, digest: 'd', enabled: true })
  setSketchLibraryEnabled(libId, false)
  const target: SketchReplacementTarget = { id: inst.id, kind: 'symbol', source: local.id, page: doc.pages[0].id, generation: editor.sessionGeneration }
  await act(async () => {
    root.render(<SketchReplacementDialog editor={editor} target={target} onClose={() => {}} />)
  })
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(document.querySelector('[data-testid="sketch-asset-picker-preserve-size"]')).toBeTruthy()
  expect(document.querySelector('[data-testid="sketch-asset-picker-guidance"]')).toBeTruthy()
  await act(async () => {
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', metaKey: true, bubbles: true, cancelable: true }))
  })
  expect(interfacePreference.getSnapshot().sketchPreserveInstanceSize).toBe(false)
  // Replace anyway reveals disabled-library candidates; search still filters them.
  const optionLabels = () => [...document.querySelectorAll<HTMLButtonElement>('.sketch-asset-picker-option')].map(option => option.textContent ?? '')
  expect(optionLabels().some(label => label.includes('Shared'))).toBe(false)
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="sketch-asset-picker-allow"]')!.click() })
  expect(optionLabels().some(label => label.includes('Shared'))).toBe(true)
  const search = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="search"]')!
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(search, 'Shared')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(optionLabels().some(label => label.includes('Shared'))).toBe(true)
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(search, 'Nope')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(optionLabels()).toHaveLength(0)
})

test('#6058 replacement dialog nested instance exposes hide-nested toggle', async () => {
  const doc = blank('Nested replace')
  doc.schemaVersion = 38
  const nestedMaster = node('frame', 0, 0, 40, 24)
  nestedMaster.name = 'Icon'
  nestedMaster.component = { variants: {}, properties: {} }
  const outerMaster = node('frame', 0, 0, 120, 60)
  outerMaster.name = 'Card'
  outerMaster.component = { variants: {}, properties: {} }
  doc.nodes[nestedMaster.id] = nestedMaster
  doc.nodes[outerMaster.id] = outerMaster
  doc.pages[0].children = [nestedMaster.id, outerMaster.id]
  insertInstance(doc, nestedMaster.id, doc.pages[0].id, { x: 10, y: 10 }, outerMaster.id)
  const editor = editorFor(doc)
  editor.select([outerMaster.id])
  const outerInstance = editor.insertComponent(outerMaster.id)
  const nestedNode = Object.values(editor.state.doc.nodes).find(item =>
    item.instanceOrigin?.owner === outerInstance && item.instance && item.id !== outerInstance)
  expect(nestedNode).toBeTruthy()
  editor.select([nestedNode!.id])
  const target: SketchReplacementTarget = {
    id: nestedNode!.id, kind: 'symbol', source: nestedNode!.instance!.componentId,
    page: editor.state.page, generation: editor.sessionGeneration,
  }
  await act(async () => {
    root.render(<SketchReplacementDialog editor={editor} target={target} onClose={() => {}} />)
  })
  const hide = document.querySelector<HTMLButtonElement>('[data-testid="sketch-asset-picker-hide-nested"]')!
  expect(hide).toBeTruthy()
  await act(async () => {
    document.querySelector<HTMLElement>('[role="dialog"]')!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'H', code: 'KeyH', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }),
    )
  })
  expect(hide.getAttribute('aria-checked')).toBe('true')
})

test('#6058 insertion dialog inserts a layer style and toolbar exposes the action', async () => {
  const doc = blank('Layer insert')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  system.styles.layer = { name: 'Card Surface', kind: 'paint', value: [paint('#123456')] }
  const editor = editorFor(doc)
  await act(async () => {
    root.render(<SketchInsertionDialog editor={editor}
      anchor={{ documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration, point: { x: 50, y: 60 }, kind: 'layer' }}
      onClose={() => {}} />)
  })
  const submit = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!
  expect(submit.disabled).toBe(false)
  await act(async () => { submit.click() })
  const inserted = Object.values(editor.authoredDocument.nodes).find(item => item.kind === 'rectangle')
  expect(inserted?.styleRefs?.fills).toBe('layer')
  expect(inserted?.fills[0]?.color).toBe('#123456')
  const tools = document.createElement('div')
  document.body.append(tools)
  const toolRoot = createRoot(tools)
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  await act(async () => {
    toolRoot.render(<SketchWindowTools editor={editor} disabled={false} onPresets={() => {}}
      onInsertLayerStyle={() => {}} onImages={() => {}} onSystems={() => {}}
      onShapeBuilder={() => {}} onSection={() => {}} onEditText={() => {}} />)
  })
  await act(async () => { [...tools.querySelectorAll<HTMLButtonElement>('button')].find(button => button.getAttribute('aria-label') === 'Insert')!.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-insert-submenu="libraries"]')?.click() })
  expect([...document.querySelectorAll<HTMLButtonElement>('[data-insert-submenu-panel="libraries"] [role="menuitem"]')].some(item => item.textContent?.includes('Layer Style'))).toBe(true)
  await act(async () => toolRoot.unmount())
  tools.remove()
})

test('#6058 ComponentPanel Sketch swap exposes visible search, previews, group labels and disambiguates library names', async () => {
  const doc = blank('Swap')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  const libA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const libB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const mk = (id: string, name: string, lib: string) => {
    const item = node('frame', 0, 0, 80, 40)
    item.name = name
    item.component = { variants: {}, properties: {} }
    doc.nodes[item.id] = item
    system.libraries[lib].componentIds.push(item.id)
    system.libraries[lib].nodeMap[item.id] = item.id
    return item
  }
  system.libraries[libA] = { name: 'Alpha Kit', version: 1, digest: 'a', componentIds: [], nodeMap: {} }
  system.libraries[libB] = { name: 'Beta Kit', version: 1, digest: 'b', componentIds: [], nodeMap: {} }
  const a = mk('a', 'Button', libA)
  const b = mk('b', 'Button', libB)
  const local = node('frame', 0, 0, 80, 40)
  local.name = 'Anchor'
  local.component = { variants: {}, properties: {} }
  doc.nodes[local.id] = local
  const instId = insertInstance(doc, local.id, doc.pages[0].id, { x: 20, y: 100 })
  doc.pages[0].children = [local.id, a.id, b.id, instId]
  const editor = editorFor(doc)
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}>
      <ComponentPanel editor={editor} node={editor.state.doc.nodes[instId]} ids={[instId]} />
    </PendingEditContext.Provider>)
  })
  const search = document.querySelector<HTMLInputElement>('[data-testid="instance-swap-search"]')
  expect(search).toBeTruthy()
  const trigger = document.querySelector<HTMLButtonElement>('button[role="combobox"]')!
  expect(trigger).toBeTruthy()
  await act(async () => trigger.click())
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
  const labels = options.map(option => option.textContent)
  expect(labels.filter(label => label?.includes('Button'))).toHaveLength(2)
  expect(labels.some(label => label?.includes('Alpha Kit'))).toBe(true)
  expect(labels.some(label => label?.includes('Beta Kit'))).toBe(true)
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(search!, 'Beta')
    search!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const filtered = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
  expect(filtered.some(option => option.textContent?.includes('Beta Kit'))).toBe(true)
  expect(filtered.some(option => option.textContent?.includes('Alpha Kit'))).toBe(false)
})

test('#6058 Assets view list rows, multi insert, alt-click recursive groups, variant hover and inspector controls', async () => {
  const { doc, set, off, on } = variantFixture()
  const nested = node('frame', 0, 0, 10, 10)
  nested.name = 'Child item'
  nested.component = { variants: {}, properties: {} }
  doc.nodes[nested.id] = nested
  doc.pages[0].children.push(nested.id)
  const editor = editorFor(doc)
  const inserted: string[] = []
  await act(async () => {
    root.render(<SketchAssetBrowser editor={editor} doc={doc} viewMode="list"
      items={[{ id: off.id, name: 'Group/Button' }, { id: set.id, name: 'Group/Set' }, { id: nested.id, name: 'Group/Sub/Deep/Child' }]}
      category="symbols" id="assets" title="Components" icon={null} needle="" empty="none" en
      actions={() => null} insert={item => inserted.push(item.id)} returnToCanvas={() => {}} />)
  })
  expect(host.querySelector('.sketch-asset-list')?.getAttribute('data-view-mode')).toBe('list')
  expect(host.querySelector('.asset-virtual-rows')).toBeNull()
  expect(host.querySelector<HTMLElement>('.sketch-asset-list ul')?.style.display).toBe('flex')
  // Recursive alt-click on the top folder reveals the nested group.
  const groupChevron = [...host.querySelectorAll<HTMLButtonElement>('.asset-chevron')].find(button => button.getAttribute('aria-label') === 'Group')!
  await act(async () => {
    groupChevron.dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }))
  })
  expect(host.querySelector<HTMLButtonElement>('.asset-chevron[aria-label="Group/Sub"]')?.getAttribute('aria-expanded')).toBe('true')
  // Multi-select two items and batch insert them.
  const cards = [...host.querySelectorAll<HTMLButtonElement>('.asset-select')]
  await act(async () => { cards[0]!.click() })
  await act(async () => {
    cards[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
  })
  const place = host.querySelector<HTMLButtonElement>('.asset-place')!
  expect(place).toBeTruthy()
  await act(async () => { place.click() })
  expect(inserted).toHaveLength(2)
  // Variant thumbnail preview and inspector controls.
  await act(async () => {
    root.render(<SketchAssetBrowser editor={editor} doc={doc} viewMode="grid"
      items={[{ id: off.id, name: 'Button' }]} category="symbols" id="assets" title="Components" icon={null}
      needle="" empty="none" en actions={() => null} insert={() => {}} returnToCanvas={() => {}} />)
  })
  const card = host.querySelector<HTMLButtonElement>('.asset-select')!
  await act(async () => { card.click() })
  const preview = host.querySelector<HTMLElement>('[data-testid="asset-variant-preview"]')!
  expect(preview.dataset.variantCount).toBe('2')
  expect(preview.dataset.variantId).toBe(off.id)
  expect(host.querySelector('[data-testid="asset-variant-badge"]')).toBeTruthy()
  Object.defineProperty(preview, 'getBoundingClientRect', { configurable: true, value: () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 }) })
  await act(async () => {
    preview.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 80 }))
  })
  expect(preview.dataset.variantId).toBe(on.id)
  const inspector = host.querySelector<HTMLElement>('[data-testid="asset-variant-inspector"]')!
  expect(inspector).toBeTruthy()
  const select = host.querySelector<HTMLButtonElement>('[data-testid="asset-variant-axis-State"]')!
  await act(async () => { select.click() })
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(item => item.textContent === 'On')!
  await act(async () => { option.click() })
  expect(host.querySelector<HTMLElement>('[data-testid="asset-variant-inspector"]')!.dataset.variantId).toBe(on.id)
  const reset = host.querySelector<HTMLButtonElement>('[data-testid="asset-variant-reset"]')!
  expect(reset.disabled).toBe(false)
  await act(async () => { reset.click() })
  expect(host.querySelector<HTMLElement>('[data-testid="asset-variant-inspector"]')!.dataset.variantId).toBe(off.id)
})

test('#6058 embedded external library appears in insertion source filter and hides from Current Document', async () => {
  const doc = blank('Embedded')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  const external = 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC'
  const local = node('frame', 0, 0, 80, 40)
  local.name = 'Local Card'
  local.component = { variants: {}, properties: {} }
  const foreign = node('frame', 100, 0, 80, 40)
  foreign.name = 'Foreign Card'
  foreign.component = { variants: {}, properties: {} }
  doc.nodes[local.id] = local
  doc.nodes[foreign.id] = foreign
  doc.pages[0].children = [local.id, foreign.id]
  setSketchNodeBinding(doc, foreign, 'sketchForeignLibraryID', external)
  const editor = editorFor(doc)
  await act(async () => {
    root.render(<SketchComponentsView document={doc} editor={editor} category="symbols" onCategory={() => {}}
      searchField={{ current: null }} onInsert={() => {}} />)
  })
  const trigger = host.querySelector<HTMLButtonElement>('[data-testid="sketch-components-source"]')!
  await act(async () => { trigger.click() })
  const current = [...document.querySelectorAll<HTMLButtonElement>('[role="option"], .app-select-option')]
    .find(option => option.textContent?.includes('Current Document'))!
  await act(async () => { current.click() })
  const names = () => [...host.querySelectorAll('.asset-name')].map(item => item.textContent)
  expect(names()).toContain('Local Card')
  expect(names()).not.toContain('Foreign Card')
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="sketch-components-source"]')!.click() })
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"], .app-select-option')]
  expect(options.some(option => option.textContent?.toLowerCase().includes(external.toLowerCase().slice(0, 4)))).toBe(true)
  registerSketchLibrary({ id: external, name: 'External', version: 1, digest: 'd', enabled: true })
  await act(async () => {
    root.render(<SketchInsertionDialog editor={editor}
      anchor={{ documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration, point: { x: 10, y: 10 }, kind: 'symbol' }}
      onClose={() => {}} />)
  })
  await act(async () => { document.querySelector<HTMLButtonElement>('.sketch-insert-source button')!.click() })
  const library = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.dataset.value?.toLowerCase() === external.toLowerCase())!
  await act(async () => { library.click() })
  const candidates = () => [...document.querySelectorAll<HTMLButtonElement>('.sketch-asset-picker-option')]
  expect(candidates().some(el => el.textContent?.includes('Local Card'))).toBe(false)
  await act(async () => { candidates()[0].click() })
  const insert = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!
  expect(insert.disabled).toBe(false)
  await act(async () => editor.setMutationRestriction('Read only'))
  expect(insert.disabled).toBe(true)
  await act(async () => { setSketchLibraryEnabled(external, false) })
  expect(candidates().some(el => el.textContent?.includes('Local Card'))).toBe(true)
})

test('#6058 embedded external styles/swatches stay out of Current Document and insertion source lists them', async () => {
  const doc = blank('Embedded tables')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  const external = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  const localStyle = 'local-style'
  const foreignStyle = 'foreign-style'
  const foreignSwatch = 'foreign-swatch'
  const wire = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  system.collections.col = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
  system.activeModes.col = 'Default'
  system.variables.localVar = { name: 'Local Color', collection: 'col', kind: 'color', values: { Default: '#111111' } }
  system.variables[`${external}/${foreignSwatch}`] = { name: 'Foreign Color', collection: 'col', kind: 'color', values: { Default: '#222222' } }
  system.styles[localStyle] = { name: 'Local Style', kind: 'paint', value: [paint('#111111')] }
  system.styles[foreignStyle] = { name: 'Foreign Style', kind: 'paint', value: [paint('#222222')] }
  system.sketchContainers = {
    foreignLayerStyles: [{
      _class: 'MSImmutableForeignLayerStyle',
      libraryID: external.toUpperCase(),
      sourceLibraryName: 'Swatch Library',
      remoteStyleID: 'REMOTE-STYLE',
      localSharedStyle: { do_objectID: foreignStyle },
    }],
    foreignSwatches: [{
      _class: 'MSImmutableForeignSwatch',
      libraryID: external.toUpperCase(),
      sourceLibraryName: 'Swatch Library',
      remoteSwatchID: foreignSwatch.toUpperCase(),
      localSwatch: { do_objectID: wire },
    }],
    sketchSwatchVariables: { [`${external}/${foreignSwatch}`]: wire },
    sketchInstalledStyles: {},
  }
  const editor = editorFor(doc)
  await act(async () => {
    root.render(<SketchComponentsView document={doc} editor={editor} category="layer" onCategory={() => {}}
      searchField={{ current: null }} onInsert={() => {}} />)
  })
  const names = () => [...host.querySelectorAll('.asset-name')].map(item => item.textContent)
  expect(names()).toContain('Local Style')
  expect(names()).toContain('Foreign Style')
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="sketch-components-source"]')!.click() })
  const current = [...document.querySelectorAll<HTMLButtonElement>('[role="option"], .app-select-option')]
    .find(option => option.textContent?.includes('Current Document'))!
  await act(async () => { current.click() })
  expect(names()).toContain('Local Style')
  expect(names()).not.toContain('Foreign Style')
  // The foreign color variable is owned by the embedded library too.
  await act(async () => {
    root.render(<SketchComponentsView document={doc} editor={editor} category="color" onCategory={() => {}}
      searchField={{ current: null }} onInsert={() => {}} />)
  })
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="sketch-components-source"]')!.click() })
  const allColor = [...document.querySelectorAll<HTMLButtonElement>('[role="option"], .app-select-option')]
    .find(option => option.textContent?.includes('All Libraries'))!
  await act(async () => { allColor.click() })
  expect(names()).toContain('Local Color')
  expect(names()).toContain('Foreign Color')
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="sketch-components-source"]')!.click() })
  const currentColor = [...document.querySelectorAll<HTMLButtonElement>('[role="option"], .app-select-option')]
    .find(option => option.textContent?.includes('Current Document'))!
  await act(async () => { currentColor.click() })
  expect(names()).toContain('Local Color')
  expect(names()).not.toContain('Foreign Color')
  // Insertion dialog exposes the embedded library in its source filter.
  await act(async () => {
    root.render(<SketchInsertionDialog editor={editor}
      anchor={{ documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration, point: { x: 10, y: 10 }, kind: 'text' }}
      onClose={() => {}} />)
  })
  const source = document.querySelector<HTMLButtonElement>('[role="dialog"] button[role="combobox"]')!
  await act(async () => { source.click() })
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"], .app-select-option')]
  expect(options.some(option => option.textContent?.includes('Swatch Library'))).toBe(true)
})

test('#6058 variant inspector direct mount resets to default variant', async () => {
  const { doc, off, on } = variantFixture()
  const editor = editorFor(doc)
  await act(async () => {
    root.render(<SketchAssetInspector items={[{ id: on.id, name: 'Button' }]} doc={doc} editor={editor}
      en title="Components" nameRef={{ current: null }} rename={() => true} describe={() => true}
      editable finish={() => {}} />)
  })
  expect(host.querySelector<HTMLElement>('[data-testid="asset-variant-inspector"]')?.dataset.variantId).toBe(on.id)
  const reset = host.querySelector<HTMLButtonElement>('[data-testid="asset-variant-reset"]')!
  expect(reset.disabled).toBe(false)
  await act(async () => { reset.click() })
  expect(host.querySelector<HTMLElement>('[data-testid="asset-variant-inspector"]')?.dataset.variantId).toBe(off.id)
})

test('#6058 preview component exposes variant metadata and hover cycling', async () => {
  const { doc, off, on } = variantFixture()
  await act(async () => {
    root.render(<SketchAssetPreview doc={doc} item={{ id: off.id, name: 'Button' }} category="symbols" icon={null} />)
  })
  const preview = host.querySelector<HTMLElement>('[data-testid="asset-variant-preview"]')!
  expect(preview.dataset.variantCount).toBe('2')
  expect(sketchAssetVariants(doc, off.id)?.defaultId).toBe(off.id)
  Object.defineProperty(preview, 'getBoundingClientRect', { configurable: true, value: () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 }) })
  await act(async () => { preview.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 90 })) })
  expect(preview.dataset.variantId).toBe(on.id)
  await act(async () => { preview.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })) })
  expect(preview.dataset.variantId).toBe(off.id)
})
