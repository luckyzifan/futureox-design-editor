// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SettingsDialog } from './SettingsDialog'
import { SketchComponentsView } from './SketchComponentsView'
import { SketchLibraryReplacement } from './SketchLibraryReplacement'
import { Editor } from './engine'
import { blank, node, validateDocument } from './model'
import { emptySystem, installLibrary, publishLibrary, type LibraryPackage } from './design-system'
import { insertInstance } from './components'
import { interfacePreference } from './interface-preference'
import { commandSearchEntries } from './command-search'
import { shortcutPreference } from './shortcut-preference'
import { sketchOpenBlock } from './sketch-library-locate'
import {
  applyRegisteredSketchLibraries,
  registerSketchLibrary,
  reloadSketchLibraryRegistryFromStorage,
  resetSketchLibraryRegistry,
  setSketchLibraryEnabled,
  sketchLibraryHasUpdate,
  sketchLibraryRecords,
  SKETCH_LIBRARY_REGISTRY_KEY,
} from './sketch-library-registry'
import { librarySource, registerLibrarySource } from './sketch-library-links'
import { detachAndUninstallLibrary } from './sketch-library-operations'
import { replaceSingleLibraryWithPackage } from './sketch-library-replacement'
import type { ShortcutContext } from './shortcut-profiles'

const editors: Editor[] = []
let root: Root | undefined
let host: HTMLDivElement | undefined

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  localStorage.clear()
  resetSketchLibraryRegistry()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  shortcutPreference.set('sketch-like')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  const currentRoot = root
  if (currentRoot) await act(async () => currentRoot.unmount())
  root = undefined
  host?.remove()
  host = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  resetSketchLibraryRegistry()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
})

function makeEditor(doc = blank('Libraries test')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function librarySourceDoc(name: string, id: string) {
  const doc = blank(name)
  doc.id = id
  doc.schemaVersion = 4
  const component = node('frame', 0, 0, 100, 40)
  component.name = 'Card'
  component.component = { variants: {}, properties: {} }
  doc.nodes[component.id] = component
  doc.pages[0].children = [component.id]
  return { doc, componentId: component.id }
}

async function makePackage(name: string, id: string): Promise<{ pkg: LibraryPackage; componentId: string }> {
  const source = librarySourceDoc(name, id)
  return { pkg: await publishLibrary(source.doc, 1, true), componentId: source.componentId }
}

test('English-only Sketch open diagnostics classify missing symbols, styles and unread libraries', () => {
  expect(sketchOpenBlock('Sketch instance requires an embedded symbol master: 6F0139C2-C417-4447-8E8B-5926F071C14F')).toEqual({ kind: 'symbol', canAttach: true })
  expect(sketchOpenBlock('Sketch shared layerStyle `GONE-STYLE` is not embedded.')).toEqual({ kind: 'style', canAttach: true })
  expect(sketchOpenBlock('Sketch instance requires an embedded symbol master: ABC. Members are beyond the current entry limit and were not expanded.')?.canAttach).toBe(false)
})

test('Settings exposes a Sketch Libraries tab with manager controls and hides it in Figma', async () => {
  const editor = makeEditor()
  await act(async () => {
    root!.render(<SettingsDialog editor={editor} onClose={() => {}} />)
  })
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  expect(tabs.some(tab => tab.textContent === '组件库')).toBe(true)
  await act(async () => {
    tabs.find(tab => tab.textContent === '组件库')!.click()
  })
  const panel = document.querySelector<HTMLElement>('[data-testid="libraries-settings-panel"]')!
  expect(panel.hidden).toBe(false)
  expect(panel.textContent).toContain('添加组件库…')
  expect(panel.querySelector('[data-testid="sketch-library-file-input"]')).not.toBeNull()
  await act(async () => root!.unmount())
  root = createRoot(host!)
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  await act(async () => {
    root!.render(<SettingsDialog editor={editor} onClose={() => {}} />)
  })
  expect([...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].some(tab => tab.textContent === 'Libraries')).toBe(false)
})

test('Sketch Components view secondary library actions menu exposes import and manage library entries', async () => {
  const editor = makeEditor()
  const manage = vi.fn()
  await act(async () => {
    root!.render(
      <SketchComponentsView
        document={editor.authoredDocument}
        editor={editor}
        category="symbols"
        onCategory={() => {}}
        searchField={{ current: null }}
        onInsert={() => {}}
        onManageLibraries={manage}
      />,
    )
  })
  expect(host!.querySelector('[data-testid="sketch-assets-library-input"]')).not.toBeNull()
  const menuTrigger = host!.querySelector<HTMLButtonElement>('[data-testid="sketch-components-library-menu"]')!
  expect(menuTrigger).not.toBeNull()
  await act(async () => menuTrigger.click())
  const importButton = document.querySelector<HTMLButtonElement>('button[role="menuitem"][aria-label="导入组件库…"]')!
  const manageButton = document.querySelector<HTMLButtonElement>('button[role="menuitem"][aria-label="管理组件库…"]')!
  expect(importButton).not.toBeNull()
  expect(manageButton).not.toBeNull()
  await act(async () => manageButton.click())
  expect(manage).toHaveBeenCalledTimes(1)
})

test('command search exposes localized Sketch add and manage library actions', () => {
  const editor = makeEditor()
  const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
  const zh = commandSearchEntries(editor, sketch, 'zh-CN')
  expect(zh.find(entry => entry.id === 'sketch-add-library')).toMatchObject({
    label: '添加 / 导入组件库…',
    group: 'libraries',
    action: { kind: 'sketch-action', action: 'add-library' },
    disabled: false,
  })
  expect(zh.find(entry => entry.id === 'sketch-manage-libraries')).toMatchObject({
    label: '管理组件库…',
    action: { kind: 'sketch-action', action: 'manage-libraries' },
  })
  const en = commandSearchEntries(editor, sketch, 'en')
  expect(en.find(entry => entry.id === 'sketch-add-library')?.label).toBe('Add / Import Library…')
  expect(en.find(entry => entry.id === 'sketch-manage-libraries')?.label).toBe('Manage Libraries…')
})

test('persistent library registry survives document reopen and auto-installs enabled libraries into a new document', async () => {
  const { pkg } = await makePackage('UIKit', '11111111-1111-4111-8111-111111111111')
  const doc = blank('Consumer')
  doc.schemaVersion = 4
  installLibrary(doc, pkg)
  const editor = makeEditor(doc)
  const file = new File([new Uint8Array([1, 2, 3])], 'UIKit.sketch', { type: 'application/zip', lastModified: 1234 })
  registerLibrarySource(editor, pkg.id, file, undefined, pkg)
  const record = sketchLibraryRecords().find(item => item.id === pkg.id)!
  expect(record).toMatchObject({
    name: 'UIKit',
    enabled: true,
    sourceName: 'UIKit.sketch',
    sourceSize: 3,
    sourceModified: 1234,
    sourceHash: pkg.digest,
  })
  expect(JSON.parse(localStorage.getItem(SKETCH_LIBRARY_REGISTRY_KEY)!).libraries[0].sourceName).toBe('UIKit.sketch')
  expect(sketchLibraryHasUpdate(record, { size: 4 })).toBe(true)

  // Reopening the document with a new Editor instance does not sever the source link.
  const reopenedDoc = validateDocument(JSON.parse(JSON.stringify(editor.authoredDocument)))
  const reopened = makeEditor(reopenedDoc)
  expect(librarySource(reopened, pkg.id)?.file?.name).toBe('UIKit.sketch')

  // The persisted package auto-installs into a new local document while enabled.
  setSketchLibraryEnabled(pkg.id, false)
  reloadSketchLibraryRegistryFromStorage()
  expect(sketchLibraryRecords().find(item => item.id === pkg.id)?.enabled).toBe(false)
  const disabledDoc = makeEditor(blank('Disabled doc'))
  expect(applyRegisteredSketchLibraries(disabledDoc)).toBe(0)
  setSketchLibraryEnabled(pkg.id, true)
  const fresh = makeEditor(blank('Fresh doc'))
  expect(applyRegisteredSketchLibraries(fresh)).toBe(1)
  expect(fresh.authoredDocument.designSystem?.libraries[pkg.id]?.digest).toBe(pkg.digest)
  // Applying again is a no-op.
  expect(applyRegisteredSketchLibraries(fresh)).toBe(0)
})

test('uninstall unbinds referenced components and variables atomically', async () => {
  const source = librarySourceDoc('Icons', '22222222-2222-4222-8222-222222222222')
  source.doc.designSystem = emptySystem()
  source.doc.designSystem.collections.SketchColors = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
  source.doc.designSystem.activeModes.SketchColors = 'Default'
  source.doc.designSystem.variables.accent = {
    name: 'Accent', collection: 'SketchColors', kind: 'color', values: { Default: '#ff0000' },
  }
  source.doc.designSystem.sketchContainers = { sketchSwatchVariables: { accent: '33333333-3333-4333-8333-333333333333' } }
  const pkg = await publishLibrary(source.doc, 1, true)
  const consumer = blank('Consumer')
  consumer.schemaVersion = 4
  installLibrary(consumer, pkg)
  const master = consumer.designSystem!.libraries[pkg.id].nodeMap[source.componentId]
  const instanceId = insertInstance(consumer, master, consumer.pages[0].id, { x: 10, y: 10 })
  const shape = node('rectangle', 0, 0, 20, 20)
  shape.fills = [{ ...shape.fills[0], color: '#ff0000' }]
  shape.bindings = { 'fills.0.color': `${pkg.id}/accent` }
  consumer.nodes[shape.id] = shape
  consumer.pages[0].children.push(shape.id)
  const editor = makeEditor(consumer)
  expect(editor.change('noop', () => {}).status).not.toBe('committed')
  expect(detachAndUninstallLibrary(editor, editor.authoredDocument, pkg.id, 'zh-CN')).toBe(true)
  expect(editor.authoredDocument.designSystem?.libraries[pkg.id]).toBeUndefined()
  expect(editor.authoredDocument.nodes[instanceId]?.instance).toBeUndefined()
  expect(editor.authoredDocument.nodes[shape.id]?.bindings?.['fills.0.color']).toBeUndefined()
})

test('single installed library can be replaced with another local library file through one transaction', async () => {
  const first = await makePackage('UIKit', '44444444-4444-4444-8444-444444444444')
  const next = await makePackage('UIKit', '55555555-5555-4555-8555-555555555555')
  const consumer = blank('Consumer')
  consumer.schemaVersion = 4
  installLibrary(consumer, first.pkg)
  const master = consumer.designSystem!.libraries[first.pkg.id].nodeMap[first.componentId]
  const instanceId = insertInstance(consumer, master, consumer.pages[0].id, { x: 0, y: 0 })
  const editor = makeEditor(consumer)
  const base = editor.authoredDocument
  expect(replaceSingleLibraryWithPackage(editor, base, first.pkg.id, next.pkg)).toBe(true)
  const doc = editor.authoredDocument
  expect(doc.designSystem?.libraries[first.pkg.id]).toBeUndefined()
  expect(doc.designSystem?.libraries[next.pkg.id]?.digest).toBe(next.pkg.digest)
  expect(doc.nodes[instanceId]?.instance?.componentId).toBe(doc.designSystem!.libraries[next.pkg.id].nodeMap[next.componentId])

  await act(async () => {
    root!.render(<SketchLibraryReplacement editor={editor} />)
  })
  expect(host!.querySelector('button')?.textContent).toBe('替换组件库文件…')
  expect(host!.querySelector('input[type="file"]')).not.toBeNull()
})
