// Mounted Figma layout. Mac modifier branches use a MacIntel platform string.
// This is not Electron receiving a real macOS key.
import { readFileSync } from 'node:fs'
import { installDom } from './test-dom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Editor } from './engine'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { shortcutPreference } from './shortcut-preference'
import { resetFigmaDevMode } from './figma-dev-mode'
import { resolveShortcut, shortcutBindings, shortcutLabel, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { setFigmaDrawMode } from './figma-toolbelt'
import { replaceCodeToolFontCache } from './tool-activation'
import { clearLastPlugin, rememberLastPlugin } from './plugins/last-plugin'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

const chromeCss = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
let dom: any, root: Root, editor: Editor | undefined, errors: unknown[][]
beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage', 'getComputedStyle'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1); vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, { clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 } })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const style = document.createElement('style')
  style.textContent = chromeCss
  document.head.append(style)
  const set = Editor.prototype.set; editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return set.call(this, patch) })
  errors = []; vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  interfacePreference.reset(); shortcutPreference.set('figma-like'); resetFigmaDevMode()
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  const mount = document.createElement('div'); document.body.append(mount); root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor?.dispose()
  interfacePreference.reset(); shortcutPreference.set('figma-like'); resetFigmaDevMode(); setFigmaDrawMode(false); replaceCodeToolFontCache()
  dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); expect(errors).toEqual([])
})

const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.includes(text))!
const canvas = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')!
const shell = () => document.querySelector<HTMLElement>('.editor-shell')!
const shown = (selector: string) => window.getComputedStyle(document.querySelector(selector)!).display !== 'none'
const visibleButton = (selector: string) => [...document.querySelectorAll<HTMLButtonElement>(selector)].find(button => {
  const style = getComputedStyle(button)
  return !button.disabled && !button.closest('[hidden],[inert],[aria-hidden="true"],details:not([open])') && style.display !== 'none' && style.visibility !== 'hidden'
})!
async function render() {
  await act(async () => { root.render(<App />); for (let i = 0; i < 40; i++) await Promise.resolve() })
  const resume = button('继续编辑')
  expect(resume.disabled).toBe(false)
  await act(async () => resume.click())
  expect(document.querySelector('[aria-label="本机设计首页"]')).toBeNull()
}
async function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  await act(async () => target.dispatchEvent(event))
  return event
}
const sidebarControl = (title: string) => {
  const tab = title === '页面与图层' ? 'layers' : title === '组件与资源' ? 'assets' : undefined
  return (tab ? document.querySelector<HTMLButtonElement>(`.layer-tabs [id$="-${tab}-tab"]`) : null)
    ?? document.querySelector<HTMLButtonElement>(`.workspace-rail [title="${title}"]`)!
}
const sidebarHeading = () => document.querySelector('.layer-heading [aria-selected="true"], .layer-heading h2')?.textContent

test('F6 and Shift+F6 traverse visible workspace regions in both directions without editing', async () => {
  await render()
  const current = editor!, doc = blank('F6 regions'), shape = node('rectangle', 40, 50, 80, 60)
  doc.nodes[shape.id] = shape; doc.pages[0].children = [shape.id]
  await act(async () => { current.load(doc); current.select([]); canvas().focus() })
  const before = current.authoredDocument, version = current.state.version
  const tabs = document.createElement('nav')
  tabs.dataset.workspaceTabs = ''
  tabs.innerHTML = '<div role="tablist"><button type="button" role="tab" aria-selected="true">Home</button></div>'
  shell().append(tabs)
  document.querySelector<HTMLElement>('.workspace-rail')!.style.display = 'flex'
  const expected = [
    canvas(),
    document.querySelector<HTMLButtonElement>('.figma-docked-document .brand')!,
    document.querySelector<HTMLButtonElement>('.layer-tabs [aria-selected="true"]')!,
    visibleButton('.header-right button'),
    document.querySelector<HTMLButtonElement>('.properties-workspace [aria-selected="true"], .properties-workspace [aria-pressed="true"]')!,
    document.querySelector<HTMLButtonElement>('.floating-toolbar [aria-pressed="true"]')!,
    document.querySelector<HTMLButtonElement>('[data-testid="figma-help-trigger"]')!,
    tabs.querySelector<HTMLButtonElement>('[role="tab"]')!,
    canvas(),
  ]
  const forward: (Element | null)[] = [canvas()]
  for (let index = 0; index < expected.length - 1; index++) {
    await press(document.activeElement!, 'F6')
    forward.push(document.activeElement)
  }
  expect(forward).toEqual(expected)
  const reverse: (Element | null)[] = [canvas()]
  for (let index = 0; index < expected.length - 1; index++) {
    await press(document.activeElement!, 'F6', { shiftKey: true })
    reverse.push(document.activeElement)
  }
  expect(reverse).toEqual([...expected].reverse())
  expect(current.state.selection).toEqual([])
  expect(current.authoredDocument).toBe(before)
  expect(current.state.version).toBe(version)
  expect(current.canUndo).toBe(false)
})

test('F6 skips hidden panels and stays with open menus, dialogs, text input, and an active drag', async () => {
  await render()
  const current = editor!
  await act(async () => { interfacePreference.set({ leftOpen: false, rightOpen: false }); canvas().focus() })
  const main = document.querySelector<HTMLButtonElement>('.document-title .brand')!
  const actions = visibleButton('.header-right button')
  const toolbar = document.querySelector<HTMLButtonElement>('.floating-toolbar [aria-pressed="true"]')!
  await press(canvas(), 'F6'); expect(document.activeElement).toBe(main)
  await press(document.activeElement!, 'F6')
  expect(document.activeElement).toBe(actions)
  await press(document.activeElement!, 'F6'); expect(document.activeElement).toBe(toolbar)
  expect(toolbar.closest('[hidden],[inert]')).toBeNull()

  const title = main.closest<HTMLElement>('.document-title')!
  title.style.display = 'none'
  try {
    await act(async () => canvas().focus())
    await press(canvas(), 'F6')
    expect(document.activeElement).toBe(actions)
  } finally {
    title.style.display = ''
  }

  await act(async () => main.click())
  const menu = document.querySelector<HTMLElement>('.figma-file-menu')!
  expect(menu).not.toBeNull()
  const menuFocus = document.activeElement
  await press(menuFocus!, 'F6')
  expect(document.activeElement).toBe(menuFocus)
  await press(document.activeElement!, 'Escape')

  const name = document.querySelector<HTMLInputElement>('input[aria-label="文档名称"]')!
  await act(async () => name.focus())
  await press(name, 'F6')
  expect(document.activeElement).toBe(name)

  await act(async () => document.querySelector<HTMLButtonElement>('.app-settings-button')!.click())
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const dialogFocus = document.activeElement
  await press(dialogFocus!, 'F6')
  expect(document.activeElement).toBe(dialogFocus)
  expect(dialog.contains(document.activeElement)).toBe(true)
  await press(document.activeElement!, 'Escape')

  await act(async () => { current.begin('移动图层'); root.render(<App />); canvas().focus() })
  expect(current.interactionActive).toBe(true)
  const dragFocus = document.activeElement
  await press(dragFocus!, 'F6')
  expect(document.activeElement).toBe(dragFocus)
  await act(async () => current.cancel())
})

test('Figma Option-1/2/3 select the left panels and Option-3 no longer opens the design-system dialog', async () => {
  await render()
  const doc = blank('Sidebar shortcuts'), shape = node('rectangle', 40, 50, 80, 60)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  await act(async () => { editor!.load(doc); editor!.select([shape.id]); canvas().focus() })
  const before = editor!.authoredDocument, version = editor!.state.version
  expect(sidebarControl('页面与图层').getAttribute('aria-pressed')).toBe('true')
  expect(sidebarControl('组件与资源').getAttribute('aria-pressed')).toBe('false')
  expect(document.querySelector('button[aria-label="图层面板"]')?.getAttribute('aria-expanded')).toBe('true')
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="收起界面"]')!.click())
  expect(shell().classList.contains('chrome-hidden')).toBe(true)

  await press(canvas(), '¡', { code: 'Digit1', altKey: true })
  expect(shell().classList.contains('chrome-hidden')).toBe(false)
  expect(shell().classList.contains('chrome-hide-layers')).toBe(false)
  expect(sidebarControl('页面与图层').getAttribute('aria-pressed')).toBe('true')
  expect(sidebarHeading()).toBe('文件')
  expect(document.querySelector('.layers-pages[hidden]')).toBeNull()
  expect(document.querySelector('.layers-panel')!.getAttribute('aria-label')).toBe('页面与图层')
  expect(shown('.adaptive-layers-shell')).toBe(true)
  await press(canvas(), '|', { code: 'Backslash', shiftKey: true })
  expect(shell().classList.contains('chrome-minimized')).toBe(true)

  await press(canvas(), '™', { code: 'Digit2', altKey: true })
  expect(shell().classList.contains('chrome-minimized')).toBe(false)
  expect(sidebarControl('组件与资源').getAttribute('aria-pressed')).toBe('true')
  expect(sidebarHeading()).toBe('资源')
  expect(document.querySelector('.layers-pages[hidden]')).not.toBeNull()
  expect(document.querySelector('.layers-panel')!.getAttribute('aria-label')).toBe('组件资源')
  expect(shell().classList.contains('chrome-hide-layers')).toBe(false)
  expect(editor!.state.selection).toEqual([shape.id])

  const name = document.querySelector<HTMLInputElement>('[aria-label="文档名称"]')!
  await act(async () => name.focus())
  await press(name, '™', { code: 'Digit2', altKey: true })
  expect(sidebarControl('组件与资源').getAttribute('aria-pressed')).toBe('true')
  await press(name, '¡', { code: 'Digit1', altKey: true })
  expect(sidebarControl('页面与图层').getAttribute('aria-pressed')).toBe('false')
  await press(name, '£', { code: 'Digit3', altKey: true })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(sidebarControl('组件与资源').getAttribute('aria-pressed')).toBe('true')

  await act(async () => canvas().focus())
  await press(canvas(), '¡', { code: 'Digit1', altKey: true })
  expect(sidebarControl('页面与图层').getAttribute('aria-pressed')).toBe('true')
  await press(canvas(), '£', { code: 'Digit3', altKey: true, repeat: true })
  expect(sidebarControl('页面与图层').getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await press(canvas(), '£', { code: 'Digit3', altKey: true, metaKey: true })
  expect(sidebarControl('页面与图层').getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  const opened = await press(canvas(), '£', { code: 'Digit3', altKey: true })
  const libraries = document.querySelector<HTMLElement>('.design-tools[role="dialog"]')
  expect(libraries).not.toBeNull()
  expect(libraries?.querySelector('.design-tools-tabs button[aria-pressed="true"]')?.textContent).toBe('组件库')
  expect(sidebarControl('页面与图层').getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('.assets-library-entry')).toBeNull()
  expect(opened.defaultPrevented).toBe(true)
  await act(async () => { libraries?.querySelector<HTMLButtonElement>('.dialog-close-btn')?.click() })
  expect(document.querySelector('.design-tools')).toBeNull()
  // Panel chords still switch the left sidebar without reopening Libraries.
  await act(async () => canvas().focus())
  await press(canvas(), '™', { code: 'Digit2', altKey: true })
  expect(sidebarControl('组件与资源').getAttribute('aria-pressed')).toBe('true')
  expect(document.activeElement).toBe(canvas())
  await press(canvas(), '¡', { code: 'Digit1', altKey: true })
  expect(sidebarControl('页面与图层').getAttribute('aria-pressed')).toBe('true')

  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
  await press(canvas(), '1', { code: 'Digit1', altKey: true })
  expect(sidebarControl('页面与图层').getAttribute('aria-pressed')).toBe('true')
  expect(shell().classList.contains('chrome-hide-layers')).toBe(false)
  await press(canvas(), '2', { code: 'Digit2', ctrlKey: true })
  expect(sidebarControl('页面与图层').getAttribute('aria-pressed')).toBe('true')
  await press(canvas(), '3', { code: 'Digit3', altKey: true })
  const windowsLibraries = document.querySelector<HTMLElement>('.design-tools[role="dialog"]')
  expect(windowsLibraries).not.toBeNull()
  expect(windowsLibraries?.querySelector('.design-tools-tabs button[aria-pressed="true"]')?.textContent).toBe('组件库')
  await act(async () => { windowsLibraries?.querySelector<HTMLButtonElement>('.dialog-close-btn')?.click() })
  expect(document.querySelector('.design-tools')).toBeNull()
  expect(sidebarControl('页面与图层').getAttribute('aria-pressed')).toBe('true')
  const { registerPendingEdit } = await import('./pending-edits')
  const commit = vi.fn(() => false)
  const unregister = registerPendingEdit(editor!, { dirty: () => true, commit })
  try {
    await press(canvas(), '1', { code: 'Digit1', altKey: true })
    expect(sidebarControl('页面与图层').getAttribute('aria-pressed')).toBe('true')
    expect(editor!.authoredDocument).toBe(before)
  } finally { unregister() }
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.state.version).toBe(version)
  expect(editor!.canUndo).toBe(false)
  expect(editor!.state.selection).toEqual([shape.id])
})

test('Figma Option-8/9/0 select the Design, Prototype and Inspect panels', async () => {
  await render()
  await act(async () => canvas().focus())
  const shell = () => document.querySelector<HTMLElement>('.editor-shell')!
  const activeTab = () => document.querySelector<HTMLElement>('[data-workspace-host="figma-inspector"] [role="tab"][aria-selected="true"]')?.textContent
  const inspectTitle = () => document.querySelector<HTMLElement>('.dev-inspector-title')?.textContent
  expect(activeTab()).toBe('设计')
  expect(shell().getAttribute('data-dev-mode')).toBe('off')

  await press(canvas(), 'ª', { code: 'Digit9', altKey: true })
  expect(activeTab()).toBe('原型')
  await press(canvas(), '•', { code: 'Digit8', altKey: true })
  expect(activeTab()).toBe('设计')

  await press(canvas(), 'º', { code: 'Digit0', altKey: true })
  expect(shell().getAttribute('data-dev-mode')).toBe('on')
  expect(inspectTitle()).toBe('检查')
  expect(document.activeElement, document.activeElement?.outerHTML.slice(0, 120)).toBe(canvas())

  // The design chord leaves Inspect so the selected panel is visible again.
  await press(canvas(), '•', { code: 'Digit8', altKey: true })
  expect(shell().getAttribute('data-dev-mode')).toBe('off')
  expect(activeTab()).toBe('设计')
})

test('Figma Option-Shift-Command =/-/0 step and reset the interface scale', async () => {
  await render()
  expect(interfacePreference.getSnapshot().interfaceScale).toBe(1)
  const chord = async (key: string, code: string) => press(canvas(), key, { code, metaKey: true, altKey: true, shiftKey: true })
  await chord('=', 'Equal')
  expect(interfacePreference.getSnapshot().interfaceScale).toBeCloseTo(1.1, 6)
  expect(document.documentElement.getAttribute('data-interface-scale')).toBe('1.1')
  await chord('=', 'Equal')
  expect(interfacePreference.getSnapshot().interfaceScale).toBeCloseTo(1.2, 6)
  await chord('-', 'Minus')
  await chord('-', 'Minus')
  await chord('-', 'Minus')
  expect(interfacePreference.getSnapshot().interfaceScale).toBeCloseTo(0.9, 6)
  await chord('0', 'Digit0')
  expect(interfacePreference.getSnapshot().interfaceScale).toBe(1)
  expect(document.documentElement.getAttribute('data-interface-scale')).toBeNull()
})

test('Figma panel chords stay inert in the Sketch layout', async () => {
  await render()
  await act(async () => { applyInterfaceLayout('sketch'); canvas().focus() })
  const optionOne = await press(canvas(), '¡', { code: 'Digit1', altKey: true })
  expect(optionOne.defaultPrevented).toBe(false)
  const optionThree = await press(canvas(), '£', { code: 'Digit3', altKey: true })
  expect(optionThree.defaultPrevented).toBe(false)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

test('Figma Command-P opens Print instead of Quick Actions', async () => {
  await import('./PrintDialog')
  await render()
  await act(async () => canvas().focus())
  const opened = await press(canvas(), 'p', { code: 'KeyP', metaKey: true })
  expect(opened.defaultPrevented).toBe(true)
  expect(document.querySelector('.command-search-dialog')).toBeNull()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const print = document.querySelector<HTMLElement>('[data-testid="print-dialog"]')
  expect(print).not.toBeNull()
  expect(print?.getAttribute('aria-label')).toBe('打印文档')
  await act(async () => { print?.querySelector<HTMLButtonElement>('.dialog-close-btn')?.click() })
  expect(document.querySelector('[data-testid="print-dialog"]')).toBeNull()
})

test('Settings lists the Figma interface-scale chords', async () => {
  await render()
  await act(async () => document.querySelector<HTMLButtonElement>('.app-settings-button')!.click())
  const help = document.querySelector<HTMLElement>('[data-testid="interface-scale-shortcuts"]')
  expect(help?.textContent).toContain('⌥⇧⌘=')
  expect(help?.textContent).toContain('⌥⇧⌘-')
  expect(help?.textContent).toContain('⌥⇧⌘0')
  await press(document.activeElement ?? document.body, 'Escape')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

test('the Figma catalog resolves every documented panel and interface-scale chord only in the Figma profile', () => {
  const figma: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
  const key = (value: string, code: string, modifiers: Partial<ShortcutKey> = {}): ShortcutKey => ({
    key: value, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, ...modifiers,
  })
  expect(resolveShortcut(key('¡', 'Digit1', { altKey: true }), figma)?.command).toBe('show-layers-panel')
  expect(resolveShortcut(key('™', 'Digit2', { altKey: true }), figma)?.command).toBe('show-assets-panel')
  expect(resolveShortcut(key('£', 'Digit3', { altKey: true }), figma)?.command).toBe('show-libraries-panel')
  expect(resolveShortcut(key('•', 'Digit8', { altKey: true }), figma)?.command).toBe('show-design-panel')
  expect(resolveShortcut(key('ª', 'Digit9', { altKey: true }), figma)?.command).toBe('show-prototype-panel')
  expect(resolveShortcut(key('º', 'Digit0', { altKey: true }), figma)?.command).toBe('show-inspect-panel')
  expect(resolveShortcut(key('±', 'Equal', { altKey: true, metaKey: true, shiftKey: true }), figma)?.command).toBe('interface-scale-in')
  expect(resolveShortcut(key('—', 'Minus', { altKey: true, metaKey: true, shiftKey: true }), figma)?.command).toBe('interface-scale-out')
  expect(resolveShortcut(key('º', 'Digit0', { altKey: true, metaKey: true, shiftKey: true }), figma)?.command).toBe('interface-scale-reset')
  expect(shortcutLabel('show-design-panel', figma)).toBe('⌥8')
  expect(shortcutLabel('show-libraries-panel', figma)).toBe('⌥3')
  expect(shortcutLabel('interface-scale-in', figma)).toBe('⌥⇧⌘=')
  expect(shortcutLabel('interface-scale-out', figma)).toBe('⌥⇧⌘-')
  expect(shortcutLabel('interface-scale-reset', figma)).toBe('⌥⇧⌘0')
  expect(shortcutLabel('interface-scale-in', { ...figma, platform: 'windows' })).toBe('Ctrl+Shift+Alt+=')
  const sketch = shortcutBindings({ profile: 'sketch-like', platform: 'mac', uiMode: 'sketch' })
  for (const command of ['show-layers-panel', 'show-assets-panel', 'show-libraries-panel', 'show-design-panel', 'show-prototype-panel', 'show-inspect-panel', 'interface-scale-in', 'interface-scale-out', 'interface-scale-reset'])
    expect(sketch.some(binding => binding.command === command), command).toBe(false)
})


test('Figma Command-backslash hides the whole interface, Shift-backslash minimizes, and Shift-Command-backslash toggles the left sidebar', async () => {
  await render()
  const doc = blank('Hide interface'), shape = node('rectangle', 30, 40, 70, 50)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  await act(async () => { editor!.load(doc); editor!.select([shape.id]); editor!.set({ pixelGrid: false }); canvas().focus() })
  const before = editor!.authoredDocument, version = editor!.state.version
  const hidden = () => shell().classList.contains('chrome-hidden')
  const minimized = () => document.querySelector('.editor-workspace')!.classList.contains('ui-minimized')
  expect(shown('.editor-header')).toBe(true)
  expect(shown('.floating-toolbar')).toBe(true)
  expect(shown('.properties-workspace')).toBe(true)
  expect(hidden()).toBe(false)
  const collapse = () => document.querySelector<HTMLButtonElement>('.ui-collapse-toggle')!
  expect(collapse().title).toContain('⌘\\')
  expect(collapse().title.includes('⇧')).toBe(false)
  await act(async () => collapse().click())
  expect(hidden()).toBe(true)
  expect(minimized()).toBe(false)
  await act(async () => collapse().click())
  expect(hidden()).toBe(false)

  await act(async () => interfacePreference.set({ figmaKeyboardLayout: 'de-qwertz' }))
  expect(collapse().title).toContain('⌘.')
  expect(collapse().title.includes('⇧')).toBe(false)
  await act(async () => canvas().focus())
  await press(canvas(), '#', { code: 'Backslash', metaKey: true })
  expect(editor!.state.pixelGrid).toBe(true)
  expect(hidden()).toBe(false)
  await act(async () => { editor!.set({ pixelGrid: false }); interfacePreference.set({ figmaKeyboardLayout: 'us-qwerty' }); canvas().focus() })

  const name = document.querySelector<HTMLInputElement>('[aria-label="文档名称"]')!
  await act(async () => name.focus())
  await press(name, '\\', { code: 'Backslash', metaKey: true })
  expect(hidden()).toBe(false)
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="文件菜单"]')!.click())
  expect(document.querySelector('.file-menu')).not.toBeNull()
  await press(canvas(), '\\', { code: 'Backslash', metaKey: true })
  expect(hidden()).toBe(false)
  await act(async () => document.querySelector<HTMLButtonElement>('.menu-scrim')!.click())
  expect(document.querySelector('.file-menu')).toBeNull()

  await act(async () => canvas().focus())
  await press(canvas(), '\\', { code: 'Backslash', ctrlKey: true })
  expect(hidden()).toBe(false)
  // Shift+\ minimizes UI; Shift+Cmd+\ toggles the left sidebar.
  await press(canvas(), '|', { code: 'Backslash', shiftKey: true })
  expect(hidden()).toBe(false)
  expect(minimized()).toBe(true)
  expect(shown('.editor-header')).toBe(true)
  expect(shown('.floating-toolbar')).toBe(true)
  expect(shell().classList.contains('chrome-hide-inspector')).toBe(false)
  expect(shown('.properties-workspace')).toBe(true)
  expect(shell().classList.contains('chrome-hide-layers')).toBe(true)

  await press(canvas(), '\\', { code: 'Backslash', metaKey: true })
  expect(hidden()).toBe(true)
  expect(shell().classList.contains('chrome-hide-layers')).toBe(true)
  expect(shell().classList.contains('chrome-hide-inspector')).toBe(true)
  expect(shown('.editor-header')).toBe(false)
  expect(shown('.floating-toolbar')).toBe(false)
  expect(shown('.properties-workspace')).toBe(false)
  expect(shown('.adaptive-layers-shell')).toBe(false)
  expect(document.querySelector('.canvas-panel-toggles')).toBeNull()
  expect(editor!.state.selection).toEqual([shape.id])

  await press(canvas(), '\\', { code: 'Backslash', metaKey: true })
  expect(hidden()).toBe(false)
  expect(minimized()).toBe(true)
  expect(shown('.editor-header')).toBe(true)
  expect(shown('.floating-toolbar')).toBe(true)
  expect(shown('.properties-workspace')).toBe(true)
  await press(canvas(), '|', { code: 'Backslash', shiftKey: true })
  expect(minimized()).toBe(false)
  expect(shown('.adaptive-layers-shell')).toBe(true)
  expect(shown('.properties-workspace')).toBe(true)

  await press(canvas(), '\\', { code: 'Backslash', metaKey: true, shiftKey: true })
  expect(hidden()).toBe(false)
  expect(minimized()).toBe(false)
  expect(shell().classList.contains('chrome-hide-layers')).toBe(true)
  expect(shown('.adaptive-layers-shell')).toBe(false)
  expect(shown('.properties-workspace')).toBe(true)
  await press(canvas(), '\\', { code: 'Backslash', metaKey: true, shiftKey: true })
  expect(shell().classList.contains('chrome-hide-layers')).toBe(false)
  expect(shown('.adaptive-layers-shell')).toBe(true)

  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
  await press(canvas(), '\\', { code: 'Backslash', metaKey: true })
  expect(hidden()).toBe(false)
  await press(canvas(), '\\', { code: 'Backslash', ctrlKey: true })
  expect(hidden()).toBe(true)
  expect(shown('.editor-header')).toBe(false)
  expect(shown('.floating-toolbar')).toBe(false)
  expect(shown('.properties-workspace')).toBe(false)
  await press(canvas(), '|', { code: 'Backslash', shiftKey: true })
  expect(hidden()).toBe(true)
  expect(minimized()).toBe(true)
  await press(canvas(), '\\', { code: 'Backslash', ctrlKey: true })
  expect(hidden()).toBe(false)
  await press(canvas(), '|', { code: 'Backslash', shiftKey: true })
  expect(minimized()).toBe(false)
  await press(canvas(), '\\', { code: 'Backslash', ctrlKey: true, shiftKey: true })
  expect(shell().classList.contains('chrome-hide-layers')).toBe(true)
  expect(shown('.adaptive-layers-shell')).toBe(false)
  await press(canvas(), '\\', { code: 'Backslash', ctrlKey: true, shiftKey: true })
  expect(shell().classList.contains('chrome-hide-layers')).toBe(false)
  expect(shown('.adaptive-layers-shell')).toBe(true)

  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  await act(async () => applyInterfaceLayout('sketch'))
  await act(async () => canvas().focus())
  await press(canvas(), '\\', { code: 'Backslash', metaKey: true })
  expect(document.querySelector('.editor-shell')!.classList.contains('chrome-hidden')).toBe(false)
  await press(canvas(), '.', { code: 'Period', metaKey: true })
  expect(document.querySelector('.editor-workspace')!.classList.contains('ui-minimized')).toBe(true)
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.state.version).toBe(version)
  expect(editor!.canUndo).toBe(false)
  expect(editor!.state.selection).toEqual([shape.id])
})

test('German Figma chrome uses period or circumflex and leaves the hash pixel-grid shortcut available', async () => {
  await render()
  await act(async () => {
    interfacePreference.set({ figmaKeyboardLayout: 'de-qwertz' })
    editor!.set({ pixelGrid: false })
    canvas().focus()
  })
  const before = editor!.authoredDocument
  const hidden = () => shell().classList.contains('chrome-hidden')
  const minimized = () => document.querySelector('.editor-workspace')!.classList.contains('ui-minimized')
  await press(canvas(), '#', { code: 'Backslash', metaKey: true })
  expect(editor!.state.pixelGrid).toBe(true)
  expect(hidden()).toBe(false)
  await press(canvas(), '.', { code: 'Period', metaKey: true })
  expect(hidden()).toBe(true)
  expect(shown('.floating-toolbar')).toBe(false)
  await press(canvas(), 'Dead', { code: 'Backquote', metaKey: true })
  expect(hidden()).toBe(false)
  await press(canvas(), '°', { code: 'Backquote', metaKey: true, shiftKey: true })
  expect(minimized()).toBe(true)
  expect(hidden()).toBe(false)
  expect(shown('.floating-toolbar')).toBe(true)
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.canUndo).toBe(false)
})

test('U.K. Figma chrome names and honors the section sign from the layout table', async () => {
  await render()
  await act(async () => { interfacePreference.set({ figmaKeyboardLayout: 'uk-qwerty' }); canvas().focus() })
  const before = editor!.authoredDocument
  const hidden = () => shell().classList.contains('chrome-hidden')
  const collapse = () => document.querySelector<HTMLButtonElement>('.ui-collapse-toggle')!
  expect(collapse().title).toContain('§')
  expect(collapse().title).not.toContain('⌘\\')
  await press(canvas(), '§', { code: 'Backquote' })
  expect(hidden()).toBe(true)
  await press(canvas(), '§', { code: 'Backquote' })
  expect(hidden()).toBe(false)
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.canUndo).toBe(false)
})

test('Design B selects the code tool, Draw B keeps the brush, and text fields keep the key', async () => {
  replaceCodeToolFontCache({ id: 'code-tool-test', family: 'Menlo', data: 'QQ==' })
  await render()
  const current = editor!
  await act(async () => { current.load(blank('Code shortcut')); interfacePreference.set({ leftOpen: false }); canvas().focus() })
  const before = current.authoredDocument
  const codeButton = () => document.querySelector<HTMLButtonElement>('.figma-workspace-tools button[aria-label="代码块"]')
  const brushButton = () => document.querySelector<HTMLButtonElement>('.figma-workspace-tools button[aria-label="画笔"]')
  const arrangeButton = () => document.querySelector<HTMLButtonElement>('.figma-workspace-tools button[aria-label="排列与编辑"]')!
  const name = () => document.querySelector<HTMLInputElement>('input[aria-label="文档名称"]')!
  const reference = () => document.querySelector<HTMLElement>('.shortcut-reference')
  const shortcutRow = (command: string) => reference()?.querySelector(`[data-shortcut-command="${command}"] kbd`)
  const mode = (label: string) => document.querySelector<HTMLButtonElement>(`.figma-toolbelt-mode [aria-label="${label}"]`)!

  // Whiteboard and utility tools stay in the Arrange & Edit menu instead of
  // inflating the narrow bottom toolbar with extra top-level buttons.
  expect(codeButton()).toBeNull()
  expect(document.querySelector('.figma-workspace-tools button[aria-label="实用工具"]')).toBeNull()
  expect(document.querySelector('.figma-workspace-tools button[aria-label="橡皮"]')).toBeNull()
  await act(async () => arrangeButton().click())
  expect(document.querySelector('[role="menuitem"][aria-label="代码块"] kbd')?.textContent).toBe('B')
  expect(document.querySelector('[role="menuitemradio"][aria-label="橡皮"]')).not.toBeNull()
  await act(async () => arrangeButton().click())
  expect(brushButton()).toBeNull()

  await act(async () => name().focus())
  expect(document.activeElement).toBe(name())
  const typed = await press(name(), 'b', { code: 'KeyB' })
  expect(typed.defaultPrevented).toBe(false)
  expect(current.state.tool).toBe('select')
  expect(current.authoredDocument).toBe(before)

  await act(async () => canvas().focus())
  const selected = await press(canvas(), 'b', { code: 'KeyB' })
  expect(selected.defaultPrevented).toBe(true)
  expect(current.state.tool).toBe('code-block')
  expect(current.state.busy).toBe(false)
  expect(current.authoredDocument).toBe(before)
  expect(current.canUndo).toBe(false)

  await press(canvas(), '?', { code: 'Slash', ctrlKey: true, shiftKey: true })
  const refTab = (title: string) => [...(reference()?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])].find(el => el.textContent === title)
  await act(async () => { refTab('工具')?.click() })
  expect(shortcutRow('set-tool-slice')?.textContent).toBe('S')
  expect(shortcutRow('set-tool-code-block')).toBeNull()
  expect(shortcutRow('set-tool-brush')).toBeNull()

  await act(async () => mode('绘制').click())
  expect(mode('绘制').getAttribute('aria-checked')).toBe('true')
  expect(brushButton()?.getAttribute('data-tooltip')).toBe('画笔 (B)')
  expect(brushButton()?.getAttribute('aria-keyshortcuts')).toBe('B')
  expect(shortcutRow('set-tool-brush')?.textContent).toBe('B')
  expect(shortcutRow('set-tool-code-block')).toBeNull()

  await act(async () => name().focus())
  expect(document.activeElement).toBe(name())
  const drawTyped = await press(name(), 'b', { code: 'KeyB' })
  expect(drawTyped.defaultPrevented).toBe(false)
  expect(current.state.tool).toBe('code-block')
  expect(current.authoredDocument).toBe(before)

  await act(async () => canvas().focus())
  const brushed = await press(canvas(), 'b', { code: 'KeyB' })
  expect(brushed.defaultPrevented).toBe(true)
  expect(current.state.tool).toBe('brush')
  expect(brushButton()?.getAttribute('aria-pressed')).toBe('true')
  expect(current.authoredDocument).toBe(before)
  expect(current.canUndo).toBe(false)

  await act(async () => mode('设计').click())
  expect(current.state.tool).toBe('select')
  expect(brushButton()).toBeNull()
  await press(canvas(), 'b', { code: 'KeyB' })
  expect(current.state.tool).toBe('code-block')
  await act(async () => { refTab('工具')?.click() })
  expect(shortcutRow('set-tool-slice')?.textContent).toBe('S')
  expect(shortcutRow('set-tool-code-block')).toBeNull()

  // Editable textarea / contenteditable fields also keep B without switching tools.
  const editable = document.createElement('div')
  editable.setAttribute('contenteditable', 'true')
  document.body.append(editable)
  try {
    await act(async () => { current.set({ tool: 'select' }); editable.focus() })
    const contentTyped = await press(editable, 'b', { code: 'KeyB' })
    expect(contentTyped.defaultPrevented).toBe(false)
    expect(current.state.tool).toBe('select')
  } finally {
    editable.remove()
  }

  // English locale tooltips and Arrange & Edit menu shortcut hints reflect Design vs Draw accurately.
  await act(async () => { interfacePreference.set({ locale: 'en' }); canvas().focus() })
  const enBrushButton = () => document.querySelector<HTMLButtonElement>('.figma-workspace-tools button[aria-label="Brush"]')
  const enArrangeButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Arrange and edit"]')!
  const enMode = (label: string) => document.querySelector<HTMLButtonElement>(`.figma-toolbelt-mode [aria-label="${label}"]`)!
  expect(document.querySelector('.figma-workspace-tools button[aria-label="Code block"]')).toBeNull()
  await act(async () => enArrangeButton().click())
  expect(document.querySelector('[role="menuitem"][aria-label="Code block"] kbd')?.textContent).toBe('B')
  expect(document.querySelector('[role="menuitemradio"][aria-label="Eraser"]')).not.toBeNull()
  await act(async () => enArrangeButton().click())

  await act(async () => enMode('Draw').click())
  expect(enBrushButton()?.getAttribute('data-tooltip')).toBe('Brush (B)')
  await act(async () => enArrangeButton().click())
  expect(document.querySelector('[role="menuitem"][aria-label="Code block"] kbd')).toBeNull()
  await act(async () => enArrangeButton().click())

  expect(current.authoredDocument).toBe(before)
  expect(current.canUndo).toBe(false)
})

test('Figma Draw keeps one freehand options panel docked above the bottom toolbelt for every paint tool (#3072)', async () => {
  await render()
  const current = editor!
  await act(async () => {
    current.load(blank('Draw toolbar'))
    interfacePreference.set({ leftOpen: false })
    canvas().focus()
  })
  await act(async () => document.querySelector<HTMLButtonElement>('.figma-toolbelt-mode [aria-label="绘制"]')!.click())
  expect(document.querySelector('.figma-draw-toolbelt')).not.toBeNull()

  const docked = () => document.querySelector<HTMLElement>('.floating-toolbar :is(.draw-pencil-tools, .pencil-controls.draw-freehand-tools)')
  const topStrip = () => document.querySelector<HTMLElement>('.canvas-workspace > .pencil-controls')
  for (const tool of ['pencil', 'brush', 'marker', 'washi-tape'] as const) {
    await act(async () => current.set({ tool }))
    expect(docked(), `${tool} options stay on the bottom toolbelt`).not.toBeNull()
    expect(topStrip(), `${tool} does not use the old top strip`).toBeNull()
    expect(docked()!.closest('.floating-toolbar.figma-workspace-tools')).not.toBeNull()
    expect(current.state.tool).toBe(tool)
  }

  // The panel is the same element position for all four tools; switching only
  // changes its brush-specific fields, never its anchor.
  await act(async () => current.set({ tool: 'select' }))
  expect(docked()).toBeNull()
  expect(topStrip()).toBeNull()
})

test('Sketch workspace toggles Components view on Ctrl+2 and returns to Canvas on Ctrl+1 on Linux (#1974)', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  await render()
  await act(async () => { applyInterfaceLayout('sketch'); interfacePreference.set({ locale: 'en' }) })
  const toggle = () => document.querySelector<HTMLButtonElement>('.sketch-asset-switch')!
  expect(toggle().getAttribute('aria-pressed')).toBe('false')
  expect(toggle().getAttribute('title')).toBe('Show assets · Ctrl+2')
  await press(canvas(), '2', { code: 'Digit2', ctrlKey: true })
  expect(toggle().getAttribute('aria-pressed')).toBe('true')
  expect(toggle().getAttribute('title')).toBe('Show canvas · Ctrl+1')
  await press(document.activeElement ?? document.body, '1', { code: 'Digit1', ctrlKey: true })
  expect(toggle().getAttribute('aria-pressed')).toBe('false')
})

test('Sketch workspace with explicit Figma shortcut profile keeps Ctrl+Cmd+X pixel snapping on macOS (#3054)', async () => {
  await render()
  await act(async () => {
    interfacePreference.set({ uiMode: 'sketch', figmaKeyboardLayout: 'us-qwerty' })
    shortcutPreference.set('figma-like')
    editor!.set({ snapPixels: true })
    canvas().focus()
  })
  const before = editor!.authoredDocument
  const toggledOff = await press(canvas(), 'x', { code: 'KeyX', ctrlKey: true, metaKey: true })
  expect(toggledOff.defaultPrevented).toBe(true)
  expect(editor!.state.snapPixels).toBe(false)
  const toggledOn = await press(canvas(), 'x', { code: 'KeyX', ctrlKey: true, metaKey: true })
  expect(toggledOn.defaultPrevented).toBe(true)
  expect(editor!.state.snapPixels).toBe(true)
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.canUndo).toBe(false)
})

test('Figma Alt+Ctrl+P opens the plugin host and runs the remembered last plugin on Windows/Linux (#4852)', async () => {
  rememberLastPlugin({ pluginId: 'com.example.last', command: 'run' })
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
  try {
    await render()
    const current = editor!
    const before = current.authoredDocument
    await act(async () => canvas().focus())
    const event = await press(canvas(), 'p', { code: 'KeyP', ctrlKey: true, altKey: true })
    expect(event.defaultPrevented).toBe(true)
    await act(async () => { await vi.dynamicImportSettled() })
    await vi.waitFor(() => expect(document.querySelector('.plugin-panel')).not.toBeNull())
    await vi.waitFor(() => expect(document.querySelector('.plugin-panel [role="alert"]')?.textContent).toContain('com.example.last'))
    expect(current.authoredDocument).toBe(before)
  } finally {
    clearLastPlugin()
    localStorage.removeItem('futureox.last-plugin.v1')
  }
})

test.each([
  ['MacIntel', '⇧I'],
  ['Win32', 'Shift+I'],
] as const)('Figma quick-insert shortcut symbols use the platform formatter on %s (#6228)', async (platform, expected) => {
  const previousPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: platform })
  try {
    await render()
    await act(async () => { interfacePreference.set({ locale: 'en' }); canvas().focus() })
    const insertButton = () => document.querySelector<HTMLButtonElement>('.floating-toolbar button[aria-label="Insert component"]')!
    const arrangeButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Arrange and edit"]')!
    expect(insertButton().getAttribute('data-tooltip')).toBe(`Insert component (${expected})`)
    await act(async () => arrangeButton().click())
    const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(button => button.textContent?.includes('Quick insert'))
    expect(item?.querySelector('kbd')?.textContent).toBe(expected)
    await act(async () => arrangeButton().click())
  } finally {
    if (previousPlatform) Object.defineProperty(navigator, 'platform', previousPlatform)
    else delete (navigator as unknown as Record<string, unknown>).platform
  }
})
