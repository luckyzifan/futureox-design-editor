// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CanvasScrollbars } from './CanvasScrollbars'
import { WorkspaceTabs } from './WorkspaceTabs'
import { PageList } from './PageList'
import { planBatchRename } from './batch-rename'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import type { DesktopSession, WorkspaceTab } from './desktop-session'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const cleanups: (() => void | Promise<void>)[] = []

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  document.documentElement.removeAttribute('data-interface-scale')
  document.documentElement.style.removeProperty('--workspace-ui-scale')
  resetFigmaDevMode()
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  document.body.innerHTML = ''
  localStorage.clear()
  interfacePreference.reset()
  resetFigmaDevMode()
  document.documentElement.removeAttribute('data-interface-scale')
  document.documentElement.style.removeProperty('--workspace-ui-scale')
  vi.restoreAllMocks()
})

function render(element: React.ReactNode, host = document.createElement('div')): Root {
  if (!host.isConnected) document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  cleanups.push(() => act(() => root.unmount()))
  return root
}

function pointerEvent(type: string, init: { pointerId?: number; x?: number; y?: number } = {}) {
  const event = new MouseEvent(type, {
    bubbles: true, cancelable: true, button: 0, clientX: init.x ?? 0, clientY: init.y ?? 0,
  })
  Object.defineProperty(event, 'pointerId', { configurable: true, value: init.pointerId ?? 7 })
  return event
}

const scrollEntries = [{
  id: 'frame', parent: 'page', matrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number],
  bounds: { x: 0, y: 0, width: 2000, height: 1600 }, depth: 0, ancestors: [], locked: false,
}]

test('#6271 CanvasScrollbars restores canvas focus after mouse gestures while retaining keyboard focus scrolling', () => {
  const editor = new Editor(blank())
  cleanups.push(() => editor.dispose())
  const shell = document.createElement('main')
  shell.className = 'editor-shell'
  const host = document.createElement('div')
  const canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  canvas.tabIndex = 0
  shell.append(host, canvas)
  document.body.append(shell)
  render(<CanvasScrollbars editor={editor} entries={scrollEntries} view={editor.state.view} size={{ width: 800, height: 600 }} />, host)
  const bar = document.querySelector<HTMLElement>('.horizontal') as HTMLElement
  const thumb = bar.querySelector<HTMLElement>('.canvas-scrollbar-thumb') as HTMLElement
  let captured = false
  bar.setPointerCapture = () => { captured = true }
  bar.hasPointerCapture = () => captured
  bar.releasePointerCapture = () => { captured = false }

  canvas.focus()
  act(() => { thumb.dispatchEvent(pointerEvent('pointerdown', { x: 100 })) })
  expect(document.activeElement).toBe(bar)
  act(() => { bar.dispatchEvent(pointerEvent('pointermove', { x: 140 })) })
  act(() => { bar.dispatchEvent(pointerEvent('pointerup', { x: 140 })) })
  expect(document.activeElement).toBe(canvas)

  canvas.focus()
  act(() => { bar.dispatchEvent(pointerEvent('pointerdown', { x: 20 })) })
  expect(document.activeElement).toBe(canvas)

  bar.focus()
  const before = editor.state.view.x
  act(() => { bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
  expect(editor.state.view.x).not.toBe(before)
  expect(document.activeElement).toBe(bar)
})

test('#6271 dark canvas scrollbar thumb remains brighter on rest and hover', () => {
  const css = readFileSync(new FileURL('./chrome-polish.css', import.meta.url), 'utf8')
  const darkRest = css.indexOf(':root[data-figma-appearance="dark"] .canvas-scrollbar,')
  const darkHover = css.indexOf(':root[data-figma-appearance="dark"] .canvas-scrollbar:hover,')
  expect(darkRest).toBeGreaterThan(0)
  expect(darkHover).toBeGreaterThan(darkRest)
  expect(css).toContain(':root[data-sketch-appearance="dark"] .canvas-scrollbar')
  expect(css).toContain('--canvas-scrollbar-thumb-color: #c7d0ddb3;')
  expect(css).toContain('--canvas-scrollbar-thumb-color: #eef2f8e0;')
})

function tabsSession(tabs: WorkspaceTab[], overrides: Partial<DesktopSession> = {}) {
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach(listener => listener())
  const session = {
    subscribeTabs(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    tabsSnapshot: () => tabs,
    async requestWorkspaceTab() { return true },
    async closeWorkspaceTab() { return true },
    async replace() { return false },
    async duplicateDocument() { return true },
    ...overrides,
  } as unknown as DesktopSession
  return { session, notify, listeners }
}

test('#6271 WorkspaceTabs measures layout widths under non-100% UI zoom without false overflow or scroll jumps', () => {
  document.documentElement.setAttribute('data-interface-scale', '1.5')
  document.documentElement.style.setProperty('--workspace-ui-scale', '1.5')
  interfacePreference.set({ interfaceScale: 1.5 })
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) { return this.getAttribute('role') === 'tablist' ? 700 : 0 },
  })
  cleanups.push(() => {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, 'clientWidth', descriptor)
    else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const isTab = this.classList.contains('workspace-tab')
    const width = isTab ? 120 * 1.5 : 0
    return { left: 0, top: 0, right: width, bottom: 34, width, height: isTab ? 34 : 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  })
  const tabs: WorkspaceTab[] = Array.from({ length: 5 }, (_, index) => ({
    id: `doc-${index}`, name: `Document ${index + 1}`, persisted: true,
  }))
  const { session } = tabsSession(tabs)
  render(<WorkspaceTabs session={session} activeId="doc-4" />)
  const list = document.querySelector<HTMLElement>('[role="tablist"]') as HTMLElement
  const tail = list.querySelector<HTMLElement>('.workspace-tab-tail') as HTMLElement
  expect(list.scrollLeft).toBe(0)
  expect(tail.style.width).toBe('0px')
  expect(document.querySelector('.workspace-tab-scroll')).toBeNull()
})

test('#6271 WorkspaceTabs detects real overflow at 75% UI zoom', () => {
  document.documentElement.setAttribute('data-interface-scale', '0.75')
  document.documentElement.style.setProperty('--workspace-ui-scale', '0.75')
  interfacePreference.set({ interfaceScale: 0.75 })
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) { return this.getAttribute('role') === 'tablist' ? 700 : 0 },
  })
  cleanups.push(() => {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, 'clientWidth', descriptor)
    else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const isTab = this.classList.contains('workspace-tab')
    const width = isTab ? 120 * 0.75 : 0
    return { left: 0, top: 0, right: width, bottom: 34, width, height: isTab ? 34 : 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  })
  const tabs: WorkspaceTab[] = Array.from({ length: 7 }, (_, index) => ({
    id: `doc-${index}`, name: `Document ${index + 1}`, persisted: true,
  }))
  const { session } = tabsSession(tabs)
  render(<WorkspaceTabs session={session} activeId="doc-6" />)
  const list = document.querySelector<HTMLElement>('[role="tablist"]') as HTMLElement
  const tail = list.querySelector<HTMLElement>('.workspace-tab-tail') as HTMLElement
  expect(tail.style.width).toBe(`${700 - 120}px`)
  expect(list.scrollLeft).toBeGreaterThan(0)
  expect(document.querySelectorAll('.workspace-tab-scroll').length).toBeGreaterThan(0)
})

test('#6271 WorkspaceTabs busy ref rejects same-frame reentrant tab closes', async () => {
  const tabs: WorkspaceTab[] = [
    { id: 'a', name: 'A', persisted: true },
    { id: 'b', name: 'B', persisted: true },
    { id: 'c', name: 'C', persisted: true },
  ]
  let releaseClose: () => void = () => {}
  const closeGate = new Promise<void>(resolve => { releaseClose = resolve })
  let closeCalls = 0
  const { session, notify } = tabsSession(tabs, {
    async closeWorkspaceTab(id: string) {
      closeCalls += 1
      await closeGate
      const index = tabs.findIndex(tab => tab.id === id)
      if (index >= 0) tabs.splice(index, 1)
      notify()
      return true
    },
  } as unknown as Partial<DesktopSession>)
  render(<WorkspaceTabs session={session} activeId="a" />)
  const rows = [...document.querySelectorAll<HTMLElement>('.workspace-tab')]
  await act(async () => {
    const first = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
    const second = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
    rows[2].dispatchEvent(first)
    rows[1].dispatchEvent(second)
  })
  expect(closeCalls).toBe(1)
  await act(async () => { releaseClose(); await Promise.resolve(); await Promise.resolve() })
  expect(closeCalls).toBe(1)
})

test('#6271 WorkspaceTabs closeTabsToRight recomputes its queue after the activation await', async () => {
  const tabs: WorkspaceTab[] = [
    { id: 'a', name: 'A', persisted: true },
    { id: 'b', name: 'B', persisted: true },
    { id: 'c', name: 'C', persisted: true },
  ]
  let releaseSwitch: () => void = () => {}
  const switchGate = new Promise<void>(resolve => { releaseSwitch = resolve })
  const closeCalls: string[] = []
  const { session, notify, listeners } = tabsSession(tabs, {
    async requestWorkspaceTab(id: string) {
      if (id === 'a') await switchGate
      return true
    },
    async closeWorkspaceTab(id: string) {
      closeCalls.push(id)
      const index = tabs.findIndex(tab => tab.id === id)
      if (index >= 0) tabs.splice(index, 1)
      notify()
      return true
    },
  } as unknown as Partial<DesktopSession>)
  render(<WorkspaceTabs session={session} activeId="c" />)
  const rowA = document.querySelector<HTMLElement>('.workspace-tab') as HTMLElement
  await act(async () => { rowA.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })) })
  const command = document.querySelector<HTMLButtonElement>('[data-menu-command="close-tabs-to-right"]') as HTMLButtonElement
  expect(command.disabled).toBe(false)
  await act(async () => { command.click(); await Promise.resolve() })
  // A tab opened while the switch is awaiting must be part of the close queue.
  await act(async () => {
    tabs.push({ id: 'd', name: 'D', persisted: true })
    listeners.forEach(listener => listener())
  })
  await act(async () => {
    releaseSwitch()
    for (let index = 0; index < 8; index++) await Promise.resolve()
  })
  expect(closeCalls).toEqual(['b', 'c', 'd'])
})

test('#6271 PageList divider works in Figma Dev Mode, prevents text selection and scales drag distance', async () => {
  interfacePreference.set({ uiMode: 'figma', interfaceScale: 1.5 })
  setFigmaDevMode(true)
  const editor = new Editor(blank('Pages'))
  editor.addPage()
  cleanups.push(() => editor.dispose())
  const shell = document.createElement('main')
  shell.className = 'editor-shell'
  const host = document.createElement('div')
  shell.append(host)
  document.body.append(shell)
  await act(async () => {
    const root = createRoot(host)
    root.render(<PageList editor={editor} onRename={() => {}} defaultExpanded />)
    cleanups.push(() => act(() => root.unmount()))
  })
  const divider = document.querySelector<HTMLElement>('.page-list-divider') as HTMLElement
  const body = document.querySelector<HTMLElement>('.page-list-body') as HTMLElement
  expect(body.style.height).toBe('104px')
  let down: Event | undefined
  await act(async () => {
    down = pointerEvent('pointerdown', { pointerId: 7, y: 100 })
    divider.dispatchEvent(down)
  })
  expect(down?.defaultPrevented).toBe(true)
  await act(async () => { divider.dispatchEvent(pointerEvent('pointermove', { pointerId: 7, y: 130 })) })
  expect(body.style.height).toBe('124px')
  await act(async () => { divider.dispatchEvent(pointerEvent('pointerup', { pointerId: 7, y: 130 })) })
  await act(async () => { divider.dispatchEvent(pointerEvent('pointermove', { pointerId: 7, y: 250 })) })
  expect(body.style.height).toBe('124px')
  await act(async () => { divider.dispatchEvent(pointerEvent('pointerdown', { pointerId: 8, y: 100 })) })
  await act(async () => { divider.dispatchEvent(pointerEvent('lostpointercapture', { pointerId: 8 })) })
  await act(async () => { divider.dispatchEvent(pointerEvent('pointermove', { pointerId: 8, y: 200 })) })
  expect(body.style.height).toBe('124px')
  expect(readFileSync(new FileURL('./chrome-polish.css', import.meta.url), 'utf8'))
    .toContain('.embedded-design-tools .design-tools .prototype-flows > header > button { margin-bottom: 0; }')
})

test('#6271 batch rename rejects adjacent overlapping quantified atoms at the top level and in groups', () => {
  const doc = blank('Rename Regex')
  const layer = node('rectangle', 0, 0, 20, 10)
  layer.name = 'aaaaaaaaaaaaaaaaaaaaX'
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  const plan = (find: string) => () => planBatchRename(doc, doc.pages[0].id, [layer.id], { find, replace: 'x', useRegex: true })
  for (const pattern of [
    'a+a+a+a+a+a+b',
    '.*.*.*.*.*.*.*.*x',
    '\\w+\\w+\\w+\\w+\\w+!',
    '(a+)(a+)',
  ]) expect(plan(pattern)).toThrow('安全复杂度')
  expect(plan('a+')).not.toThrow()
  expect(plan('item (\\w)')).not.toThrow()
  expect(plan('\\p{L}+')).not.toThrow()
  expect(plan('\\w+\\s+\\w+')).not.toThrow()
  expect(plan('a+b+')).not.toThrow()
})
