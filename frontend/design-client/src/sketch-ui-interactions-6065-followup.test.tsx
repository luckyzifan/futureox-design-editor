// Follow-up mounted contracts for #6065: persistent Sketch floating panels,
// compact sidebar switches, Option-click variables and floating prototyping.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { Inspector } from './Inspector'
import { PageList } from './PageList'
import { defaultSketchFade } from './SketchFadeSection'
import { WorkspaceTabs } from './WorkspaceTabs'
import { blank, node, paint } from './model'
import { emptySystem } from './design-system'
import { PropertiesWorkspace } from './WorkspaceLayoutHosts'
import { SolidFillColorInput } from './ColorPickerPopover'
import { PendingEditContext } from './pending-edit-context'
import { installDom, installTestGlobals } from './test-dom'
import type { DesktopSession, WorkspaceTab } from './desktop-session'

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor
beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
  installTestGlobals({ PointerEvent: dom.window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, requestAnimationFrame: (frame: FrameRequestCallback) => { frame(0); return 1 }, cancelAnimationFrame: () => {} })
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 900 })
  interfacePreference.reset(); interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchAppearance: 'light' })
  localStorage.clear(); mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove(); editor?.dispose(); interfacePreference.reset(); dom.window.close?.()
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})

test('#6065 Sketch color and fade panels persist after selecting another layer', async () => {
  const doc = blank('Persistent panels'); doc.schemaVersion = 38
  const first = node('rectangle', 0, 0, 80, 60)
  const second = node('rectangle', 100, 0, 80, 60)
  first.fills = [{ ...paint('#ff0000') }]; second.fills = [{ ...paint('#00ff00') }]
  first.sketchFade = defaultSketchFade()
  doc.nodes = { [first.id]: first, [second.id]: second }; doc.pages[0].children = [first.id, second.id]
  editor = new Editor(doc); editor.select([first.id]); editor.set({ sketchFadeEdit: { id: first.id, stop: 0 } })
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  await act(async () => mount.querySelector<HTMLButtonElement>('button.color-swatch-trigger')!.click())
  expect(document.querySelector('.property-color-popover')).not.toBeNull()
  expect(document.querySelector('.sketch-fade-popup')).not.toBeNull()
  await act(async () => editor.select([second.id]))
  expect(document.querySelector('.property-color-popover')).not.toBeNull()
  expect(editor.propertyPreviewActive).toBe(true)
  expect(document.querySelector('.sketch-fade-popup')).not.toBeNull()
  expect(editor.state.sketchFadeEdit).toEqual({ id: first.id, stop: 0 })
})

test('#6065 workspace tabs show document kinds, modified icon, folder tooltip and compact switch', async () => {
  const doc = blank('Alpha'); editor = new Editor(doc)
  const tabs: WorkspaceTab[] = [{ id: doc.id, name: 'Alpha', persisted: true, dirty: true }, { id: 'beta', name: 'Beta', persisted: true }]
  const calls: string[] = []
  const session = {
    subscribeTabs: () => () => {}, tabsSnapshot: () => tabs,
    requestWorkspaceTab: async (id: string) => { calls.push(id); return true },
    replace: async () => false, supportsWorkspace: true,
    tabFolderFor: (id: string) => id === doc.id ? 'Folder A' : 'Folder B',
  } as unknown as DesktopSession
  await act(async () => root.render(<WorkspaceTabs session={session} activeId={doc.id} sidebar editor={editor} />))
  const tab = mount.querySelector<HTMLButtonElement>('button[role="tab"]')!
  expect(tab.querySelector('[data-document-kind="local"]')).not.toBeNull()
  expect(tab.querySelector('[data-tab-dirty="true"]')).not.toBeNull()
  expect(tab.textContent).not.toContain('●')
  expect(tab.getAttribute('title')).toBe('Alpha (有未保存更改) · Folder A')
  await act(async () => mount.querySelector<HTMLButtonElement>('.sketch-documents-header button')!.click())
  const compact = mount.querySelector<HTMLButtonElement>('button[role="combobox"]')!
  expect(compact).not.toBeNull()
  await act(async () => compact.click())
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
  expect(options).toHaveLength(2)
  await act(async () => options[1].click())
  expect(calls).toEqual(['beta'])
})

test('#6065 collapsed pages open a compact switcher without expanding the full list', async () => {
  const doc = blank('Pages'); editor = new Editor(doc); editor.addPage()
  await act(async () => root.render(<PageList editor={editor} onRename={() => {}} />))
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="sketch-pages-toggle"]')!.click())
  expect(mount.querySelector<HTMLElement>('.page-list-body')!.hidden).toBe(true)
  const current = mount.querySelector<HTMLButtonElement>('.pages-current')!
  expect(current.getAttribute('role')).toBe('combobox')
  await act(async () => current.click())
  const options = [...document.querySelectorAll<HTMLButtonElement>('.sketch-pages-compact-menu [role="option"]')]
  expect(options).toHaveLength(2)
  await act(async () => options[1].click())
  expect(editor.state.page).toBe(editor.state.doc.pages[1].id)
  expect(mount.querySelector<HTMLElement>('.page-list-body')!.hidden).toBe(true)
  expect(mount.querySelectorAll('.pages-heading > .pages-search-toggle, .pages-heading > .pages-divider-add').length).toBe(2)
})

test('#6065 Option-clicking a swatch opens the Sketch Color Variables tab with searchable, copyable options', async () => {
  const doc = blank('Colors'); doc.schemaVersion = 4; const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', defaultMode: 'Light', modes: ['Light'] }
  system.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#123456' } }
  const shape = node('rectangle', 0, 0, 80, 60); shape.fills = [{ ...paint('#123456') }]; doc.nodes[shape.id] = shape; doc.pages[0].children = [shape.id]
  editor = new Editor(doc); editor.select([shape.id])
  const target = { kind: 'solid-fill' as const, nodeId: shape.id, fillId: shape.fills[0].id, fillIndex: 0 }
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><SolidFillColorInput target={target} value="#123456" label="颜色" kind="solid" /></PendingEditContext.Provider>))
  const button = mount.querySelector<HTMLButtonElement>('button[aria-label="颜色"]')!
  await act(async () => button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, altKey: true })))
  expect(document.querySelector('.property-color-tabs [aria-selected="true"]')?.textContent).toBe('颜色变量')
  expect(document.querySelector('[data-testid="color-variables-panel"]')).not.toBeNull()
  expect(document.querySelector('[data-testid="color-copy-button"]')).not.toBeNull()
  const option = document.querySelector<HTMLButtonElement>('[data-testid="color-variables-panel"] [role="option"]')!
  expect(option).not.toBeNull()
  expect(option.querySelector('strong')?.textContent).toBe('Brand')
  await act(async () => option.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(editor.authoredDocument.nodes[shape.id].bindings?.['fills.0.color']).toBe('brand')
})

test('#6065 prototype panel floats alongside the design inspector', async () => {
  await act(async () => root.render(<PropertiesWorkspace panelRef={null} label="属性" resize={null} agent={null}
    titles={{ design: '设计', prototype: '原型' }} tab="prototype" onTab={() => {}}
    prototype={<div data-testid="proto" className="sketch-prototype-popup" />}>
    <span data-testid="design-inspector" className="inspector" /></PropertiesWorkspace>))
  expect(mount.querySelector('[data-testid="proto"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="design-inspector"]')).not.toBeNull()
  expect(mount.querySelector('.properties-content .inspector')).toBeNull()
})
