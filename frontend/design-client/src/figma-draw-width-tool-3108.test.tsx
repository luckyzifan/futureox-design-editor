// Mounted Figma layout in jsdom. This is not a real Electron window or a
// native macOS Shift+W keystroke; it proves the registry, toolbar and
// Command-K entry all reach the existing `tool: 'width'` canvas route.
import { readFileSync } from 'node:fs'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { commandSearchEntries } from './command-search'
import { Editor } from './engine'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { resetCommandSearchRecent } from './command-recent'
import { closeCommandSearch } from './command-search-session'
import { setFigmaDrawMode } from './figma-toolbelt'
import { shortcutPreference } from './shortcut-preference'
import { resolveShortcut, shortcutLabel, toolAriaShortcut, toolShortcutLabel, type ShortcutContext } from './shortcut-profiles'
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
const draw: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', figmaDraw: true }
let dom: any, root: Root, editor: Editor | undefined, errors: unknown[][]

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage', 'getComputedStyle']) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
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
  interfacePreference.reset(); shortcutPreference.set('figma-like'); closeCommandSearch(); resetCommandSearchRecent()
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  const mount = document.createElement('div'); document.body.append(mount); root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  closeCommandSearch(); resetCommandSearchRecent()
  await act(async () => root.unmount()); editor?.dispose()
  interfacePreference.reset(); shortcutPreference.set('figma-like'); setFigmaDrawMode(false)
  dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); expect(errors).toEqual([])
})

const canvas = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')!
const mode = (label: string) => document.querySelector<HTMLButtonElement>(`.figma-toolbelt-mode [aria-label="${label}"]`)!
const widthButton = () => document.querySelector<HTMLButtonElement>('[data-testid="draw-width-tool"]')
async function render() {
  await act(async () => { root.render(<App />); for (let i = 0; i < 40; i++) await Promise.resolve() })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.includes('继续编辑'))!
  expect(resume.disabled).toBe(false)
  await act(async () => resume.click())
  expect(document.querySelector('[aria-label="本机设计首页"]')).toBeNull()
}
async function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  await act(async () => target.dispatchEvent(event))
  return event
}
async function flush() {
  await act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve() })
}
async function setQuery(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
}

test('Width registry row maps Shift+W in Draw only and keeps Design/Sketch unchanged', () => {
  const shiftedW = {
    key: 'W', code: 'KeyW', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true,
    repeat: false, isComposing: false, defaultPrevented: false,
  }
  expect(resolveShortcut(shiftedW, draw)?.command).toBe('set-tool-width')
  expect(shortcutLabel('set-tool-width', draw)).toBe('⇧W')
  expect(toolShortcutLabel('width', draw)).toBe('⇧W')
  expect(toolAriaShortcut('width', draw)).toBe('Shift+W')
  for (const context of [
    { ...draw, figmaDraw: false },
    { ...draw, platform: 'windows' as const, figmaDraw: false },
    { profile: 'sketch-like' as const, platform: 'mac' as const, uiMode: 'sketch' as const, figmaDraw: true },
  ]) {
    expect(resolveShortcut(shiftedW, context)).toBeNull()
    expect(toolShortcutLabel('width', context)).toBe('')
    expect(toolAriaShortcut('width', context)).toBe('')
  }
})

test('Figma Draw toolbar Width button exposes its localized label/shortcut and activates tool width', async () => {
  await render()
  const current = editor!
  await act(async () => current.load(blank('Width toolbar')))
  const before = current.authoredDocument

  expect(widthButton()).toBeNull()
  await act(async () => mode('绘制').click())
  expect(widthButton()).not.toBeNull()
  expect(widthButton()!.getAttribute('aria-label')).toBe('宽度')
  expect(widthButton()!.getAttribute('aria-keyshortcuts')).toBe('Shift+W')
  expect(widthButton()!.getAttribute('data-tooltip')).toBe('宽度 (⇧W)')
  expect(widthButton()!.getAttribute('aria-pressed')).toBe('false')
  expect(widthButton()!.disabled).toBe(false)

  await act(async () => widthButton()!.click())
  expect(current.state.tool).toBe('width')
  expect(widthButton()!.getAttribute('aria-pressed')).toBe('true')
  expect(current.authoredDocument).toBe(before)
  expect(current.canUndo).toBe(false)

  await act(async () => interfacePreference.set({ locale: 'en' }))
  expect(widthButton()!.getAttribute('aria-label')).toBe('Width')
  expect(widthButton()!.getAttribute('data-tooltip')).toBe('Width (⇧W)')
  expect(widthButton()!.getAttribute('aria-keyshortcuts')).toBe('Shift+W')

  // Design mode has no Width toolbar entry and drops the Draw-only tool.
  await act(async () => mode('Design').click())
  expect(widthButton()).toBeNull()
  expect(current.state.tool).toBe('select')
})

test('Shift+W activates the Width tool only in Figma Draw', async () => {
  await render()
  const current = editor!
  await act(async () => current.load(blank('Width shortcut')))
  const before = current.authoredDocument

  await act(async () => canvas().focus())
  const design = await press(canvas(), 'W', { code: 'KeyW', shiftKey: true })
  expect(design.defaultPrevented).toBe(false)
  expect(current.state.tool).toBe('select')

  await act(async () => mode('绘制').click())
  const key = await press(canvas(), 'W', { code: 'KeyW', shiftKey: true })
  expect(key.defaultPrevented).toBe(true)
  expect(current.state.tool).toBe('width')
  expect(current.authoredDocument).toBe(before)
  expect(current.canUndo).toBe(false)

  // Sketch keeps its existing Shift+W behavior: no Width tool binding.
  await act(async () => { applyInterfaceLayout('sketch'); current.set({ tool: 'select' }) })
  const sketch = await press(canvas(), 'W', { code: 'KeyW', shiftKey: true })
  expect(sketch.defaultPrevented).toBe(false)
  expect(current.state.tool).toBe('select')
  expect(current.authoredDocument).toBe(before)
})

test('Command-K lists Width only in Figma Draw and its entry routes to tool width', async () => {
  await render()
  const current = editor!
  await act(async () => current.load(blank('Width search')))
  const before = current.authoredDocument

  const designRows = commandSearchEntries(current, { ...draw, figmaDraw: false }, 'zh-CN')
  expect(designRows.some(row => row.id === 'set-tool-width')).toBe(false)
  const sketchRows = commandSearchEntries(current, { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch' }, 'zh-CN')
  expect(sketchRows.some(row => row.id === 'set-tool-width')).toBe(false)

  await act(async () => mode('绘制').click())
  const rows = commandSearchEntries(current, draw, 'zh-CN')
  const row = rows.find(entry => entry.id === 'set-tool-width')!
  expect(row.label).toBe('宽度')
  expect(row.aliases).toContain('Width')
  expect(row.shortcut).toBe('⇧W')
  expect(row.disabled).toBeFalsy()

  await act(async () => canvas().focus())
  await press(canvas(), 'k', { metaKey: true })
  const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!
  await setQuery(input, '宽度')
  const option = document.querySelector<HTMLButtonElement>('[data-command="set-tool-width"]')
  expect(option).not.toBeNull()
  expect(option!.textContent).toContain('宽度')
  expect(option!.querySelector('kbd')?.textContent).toBe('⇧W')
  await act(async () => option!.click())
  await flush()
  expect(current.state.tool).toBe('width')
  expect(current.authoredDocument).toBe(before)
  expect(current.canUndo).toBe(false)
  expect(document.querySelector('[role="combobox"]')).toBeNull()
})
