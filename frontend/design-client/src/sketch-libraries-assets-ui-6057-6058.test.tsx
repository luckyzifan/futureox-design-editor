// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SketchAssetBrowser } from './SketchAssetBrowser'
import { SketchAssetPicker } from './SketchAssetPicker'
import { SketchComponentsView } from './SketchComponentsView'
import { Editor } from './engine'
import { blank, node, paint, uid } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { bindLibraryActions } from './sketch-library-links'
import { registerSketchLibrary, resetSketchLibraryRegistryForTests, setSketchLibraryEnabled } from './sketch-library-registry'
import type { Asset } from './sketch-assets'
import { SketchTemplateBrowser } from './SketchTemplateBrowser'

let host: HTMLDivElement
let root: Root
let editors: Editor[] = []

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
  await act(async () => root.unmount())
  host.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  resetSketchLibraryRegistryForTests()
})

function fixture() {
  const doc = blank('Assets')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  const libId = uid()
  system.libraries[libId] = {
    name: 'Lib L',
    version: 1,
    digest: 'd1',
    componentIds: [],
    nodeMap: {},
  }
  system.styles.local = { name: 'Group/Local', kind: 'paint', value: [paint('#112233')] }
  system.styles[`${libId}/remote`] = { name: 'Group/Library', kind: 'paint', value: [paint('#445566')] }
  system.sketchContainers = { sketchInstalledStyles: { [`${libId}/remote`]: libId } }
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, doc, libId }
}

test('#6058 double-click and context menu open library styles in their source library', async () => {
  const { editor, doc, libId } = fixture()
  const edit = vi.fn()
  const unbind = bindLibraryActions(editor, { edit, visit: () => {} })
  const items: Asset[] = [
    { id: 'local', name: 'Group/Local' },
    { id: `${libId}/remote`, name: 'Group/Library' },
  ]
  await act(async () => {
    root.render(<SketchAssetBrowser editor={editor} doc={doc} items={items} category="layer" id="assets" title="Layer styles" icon={null} needle="" empty="none" en actions={() => null} insert={() => {}} returnToCanvas={() => {}} />)
  })
  const card = [...host.querySelectorAll<HTMLButtonElement>('.asset-select')].find(button => button.dataset.assetId === `${libId}/remote`)!
  await act(async () => {
    card.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })
  expect(edit).toHaveBeenCalledTimes(1)
  expect(edit.mock.calls[0][0]).toMatchObject({ library: libId, category: 'layer', id: `${libId}/remote` })
  await act(async () => {
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
  })
  const menu = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent?.includes('Open in Library'))
  expect(menu).toBeTruthy()
  await act(async () => { menu!.click() })
  expect(edit).toHaveBeenCalledTimes(2)
  unbind()
})

test('#6058 folder rename works for local assets sharing a prefix with library assets', async () => {
  const { editor, doc } = fixture()
  const items: Asset[] = [
    { id: 'local', name: 'Group/Local' },
    { id: `${Object.keys(doc.designSystem!.libraries)[0]}/remote`, name: 'Group/Library' },
  ]
  await act(async () => {
    root.render(<SketchAssetBrowser editor={editor} doc={doc} items={items} category="layer" id="assets" title="Layer styles" icon={null} needle="" empty="none" en actions={() => null} insert={() => {}} returnToCanvas={() => {}} />)
  })
  const folder = [...host.querySelectorAll<HTMLButtonElement>('.asset-folder')].find(button => button.textContent?.includes('Group'))!
  await act(async () => {
    folder.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Group name"]')!
  expect(input).toBeTruthy()
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, 'Renamed')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(editor.authoredDocument.designSystem!.styles.local.name).toBe('Renamed/Local')
  const libId = Object.keys(editor.authoredDocument.designSystem!.libraries)[0]
  expect(editor.authoredDocument.designSystem!.styles[`${libId}/remote`].name).toBe('Group/Library')
})

test('#6058 preview cards default to App Appearance and switch light/dark/checker backdrop via right inspector', async () => {
  const { editor, doc } = fixture()
  const items: Asset[] = [{ id: 'local', name: 'Local' }]
  await act(async () => {
    root.render(<SketchAssetBrowser editor={editor} doc={doc} items={items} category="layer" id="assets" title="Layer styles" icon={null} needle="" empty="none" en actions={() => null} insert={() => {}} returnToCanvas={() => {}} />)
  })
  const preview = host.querySelector<HTMLElement>('.asset-preview')!
  expect(preview.dataset.previewBackdrop).toBe('app')
  const chooseBackdrop = async (value: 'app' | 'light' | 'dark' | 'checker') => {
    const trigger = host.querySelector<HTMLButtonElement>('.sketch-asset-inspector [data-testid="asset-preview-backdrop"]')!
    expect(trigger).not.toBeNull()
    await act(async () => { trigger.click() })
    const option = document.querySelector<HTMLButtonElement>(`[data-testid="asset-preview-backdrop-menu"] [role="option"][data-value="${value}"]`)!
    expect(option).not.toBeNull()
    await act(async () => { option.click() })
  }
  await chooseBackdrop('dark')
  expect(host.querySelector<HTMLElement>('.asset-preview')!.dataset.previewBackdrop).toBe('dark')
  await chooseBackdrop('light')
  expect(host.querySelector<HTMLElement>('.asset-preview')!.dataset.previewBackdrop).toBe('light')
  await chooseBackdrop('checker')
  expect(host.querySelector<HTMLElement>('.asset-preview')!.dataset.previewBackdrop).toBe('checker')
})

test('#6058 embedded external sketch resources stay out of Current Document and appear as a library source', async () => {
  const doc = blank('Sketch doc')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  const external = uid().toUpperCase()
  const localStyle = uid()
  const foreignStyle = uid()
  system.styles[localStyle] = { name: 'Local Style', kind: 'paint', value: [paint('#111111')] }
  system.styles[foreignStyle] = { name: 'Foreign Style', kind: 'paint', value: [paint('#222222')] }
  system.sketchContainers = {
    foreignLayerStyles: [{
      _class: 'MSImmutableForeignLayerStyle',
      libraryID: external,
      sourceLibraryName: 'Embedded External',
      remoteStyleID: 'REMOTE',
      localSharedStyle: { do_objectID: foreignStyle },
    }],
  }
  const editor = new Editor(doc)
  editors.push(editor)
  const field = { current: null }
  await act(async () => {
    root.render(<SketchComponentsView document={doc} editor={editor} category="layer" onCategory={() => {}} searchField={field} onInsert={() => {}} />)
  })
  const names = () => [...host.querySelectorAll('.asset-name')].map(node => node.textContent)
  expect(names()).toContain('Local Style')
  expect(names()).toContain('Foreign Style')
  // Open the source filter popup and choose Current Document.
  const trigger = host.querySelector<HTMLButtonElement>('[data-testid="sketch-components-source"]')!
  await act(async () => { trigger.click() })
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"], .app-select-option')]
  const current = options.find(option => option.textContent?.includes('Current Document'))!
  await act(async () => { current.click() })
  expect(names()).toContain('Local Style')
  expect(names()).not.toContain('Foreign Style')
  // Embedded library appears in the source list.
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="sketch-components-source"]')!.click() })
  expect([...document.querySelectorAll<HTMLElement>('[role="option"], .app-select-option')].some(option => option.textContent?.includes('Embedded External'))).toBe(true)
})

test('#6057 disabling a registry library hides its assets from the Assets view and picker uses custom options', async () => {
  const libId = uid()
  const doc = blank('Disabled library')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  system.libraries[libId] = { name: 'LibL', version: 1, digest: 'd1', componentIds: [], nodeMap: {} }
  system.styles[`${libId}/style`] = { name: 'Library Style', kind: 'paint', value: [paint('#abcdef')] }
  system.styles.local = { name: 'Local Style', kind: 'paint', value: [paint('#123456')] }
  system.sketchContainers = { sketchInstalledStyles: { [`${libId}/style`]: libId } }
  const editor = new Editor(doc)
  editors.push(editor)
  registerSketchLibrary({ id: libId, name: 'LibL', version: 1, digest: 'd1', enabled: true })
  setSketchLibraryEnabled(libId, false)
  await act(async () => {
    root.render(<SketchComponentsView document={doc} editor={editor} category="layer" onCategory={() => {}} searchField={{ current: null }} onInsert={() => {}} />)
  })
  const names = [...host.querySelectorAll('.asset-name')].map(node => node.textContent)
  expect(names).toContain('Local Style')
  expect(names).not.toContain('Library Style')

  await act(async () => {
    root.render(<SketchAssetPicker title="Replace" searchLabel="Search" emptyLabel="Empty" confirmLabel="Replace"
      candidates={[{ id: 'a', name: 'Alpha', source: 'LibL' }, { id: 'b', name: 'Beta' }]} onChoose={() => {}} onClose={() => {}} />)
  })
  expect(document.querySelectorAll('.sketch-asset-picker-option[role="option"]').length).toBe(2)
})
