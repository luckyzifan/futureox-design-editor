// #3052 — mounted Figma layout: the primary toolbar exposes the FigJam sticky
// note entry and still shows the sticky-note shortcut in a board context. The
// command-search route stays available. jsdom only; no Electron/GPU claim.
import { readFileSync } from 'node:fs'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { commandSearchEntries } from './command-search'
import { closeCommandSearch } from './command-search-session'
import { resetCommandSearchRecent } from './command-recent'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank } from './model'
import { shortcutPreference } from './shortcut-preference'
import { setFigmaDrawMode } from './figma-toolbelt'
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

async function render() {
  await act(async () => { root.render(<App />); for (let i = 0; i < 40; i++) await Promise.resolve() })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.includes('继续编辑'))!
  expect(resume.disabled).toBe(false)
  await act(async () => resume.click())
  expect(document.querySelector('[aria-label="本机设计首页"]')).toBeNull()
}

test('#3052 Figma toolbar exposes Sticky note, arms the tool, and keeps the command-search entry', async () => {
  await render()
  const current = editor!
  await act(async () => current.load(blank('Sticky toolbar')))
  const before = current.authoredDocument
  const sticky = () => document.querySelector<HTMLButtonElement>('[data-testid="figma-sticky-tool"]')
  expect(sticky()).not.toBeNull()
  expect(sticky()!.getAttribute('aria-label')).toBe('便签')
  expect(sticky()!.getAttribute('aria-pressed')).toBe('false')
  expect(sticky()!.disabled).toBe(false)
  expect(sticky()!.closest('.figma-workspace-tools')).not.toBeNull()
  expect(sticky()!.closest('[role="menu"]')).toBeNull()

  await act(async () => sticky()!.click())
  expect(current.state.tool).toBe('sticky')
  expect(current.authoredDocument).toBe(before)
  expect(current.canUndo).toBe(false)
  expect(sticky()!.getAttribute('aria-pressed')).toBe('true')
  // The armed board tool is FigJam context, so the toolbar advertises S.
  expect(sticky()!.getAttribute('aria-keyshortcuts')).toBe('S')
  expect(sticky()!.getAttribute('data-tooltip')).toBe('便签 (S)')

  await act(async () => interfacePreference.set({ locale: 'en' }))
  expect(sticky()!.getAttribute('aria-label')).toBe('Sticky note')
  expect(sticky()!.getAttribute('data-tooltip')).toBe('Sticky note (S)')
  const rows = commandSearchEntries(current, { profile: 'figma-like', platform: 'mac', uiMode: 'figma' }, 'en')
  const row = rows.find(entry => entry.id === 'set-tool-sticky')
  expect(row?.label).toBe('Sticky note')
  expect(row?.disabled).toBeFalsy()
})
