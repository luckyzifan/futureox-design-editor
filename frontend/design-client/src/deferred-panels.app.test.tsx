// Mounted App harness proving the deferred secondary-panel contract: while a
// panel module loads the established placeholder shows, after loading the same
// key dialog DOM renders as with the previous static import, and a failed load
// surfaces an explicit retry alert instead of a blank panel. jsdom is not a
// browser and this is not a first-frame or network measurement.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Editor } from './engine'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

type ExportPanelModule = typeof import('./ExportPanel')
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
// The mocked factory hands out the current deferred's promise so a test can
// hold the load pending, resolve it, or reject and re-arm before a retry.
let loadControl: { pending: ReturnType<typeof deferred<ExportPanelModule>> }

let dom: JSDOM, root: Root, mount: HTMLElement, editor: Editor | undefined, errors: unknown[][]
beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, { clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 } })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return set.call(this, patch) })
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  localStorage.clear()
  interfacePreference.reset()
  applyInterfaceLayout('sketch')
  loadControl = { pending: deferred<ExportPanelModule>() }
  vi.doMock('./ExportPanel', () => loadControl.pending.promise)
  mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  dom.window.close()
  vi.doUnmock('./ExportPanel')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.includes(text))!
async function render() {
  await act(async () => { root.render(<App />); for (let i = 0; i < 40; i++) await Promise.resolve() })
  await act(async () => button('继续编辑').click())
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
}
async function menu(action: string) {
  if (!document.querySelector('.file-menu')) await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="文件菜单"]')!.click())
  const target = [...document.querySelectorAll<HTMLButtonElement>('.file-menu button')].find(b => b.textContent?.includes(action))!
  expect(target).toBeTruthy()
  await act(async () => target.click())
}
const shell = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="导出图像"]')!

test('the export panel placeholder shows while its module loads, then the same export dialog DOM renders', async () => {
  await render()
  await menu('导出图像')
  // While the module is in flight the placeholder keeps the dialog chrome and
  // an explicit status note; nothing claims to be the real panel yet.
  expect(shell()).not.toBeNull()
  expect(shell().getAttribute('aria-modal')).toBe('true')
  expect(shell().querySelector('[role="status"]')?.textContent).toContain('正在加载面板')
  expect(shell().querySelector('[role="alert"]')).toBeNull()
  expect(shell().querySelector('[aria-label="导出图像格式"]')).toBeNull()
  await act(async () => {
    loadControl.pending.resolve(await vi.importActual<ExportPanelModule>('./ExportPanel'))
    await vi.dynamicImportSettled()
  })
  // Same key DOM as the previous synchronous mount: the labelled export dialog
  // with its header and format select, and no loading note left behind. The
  // real panel keeps its own live-region status elements, so assert the
  // placeholder text rather than the absence of any status role.
  expect(shell()).not.toBeNull()
  expect(shell().textContent).not.toContain('正在加载面板')
  expect(shell().querySelector('header strong')?.textContent).toBe('导出图像')
  expect(shell().querySelector('[aria-label="导出图像格式"]')).not.toBeNull()
})

test('a failed panel module load surfaces an alert with retry that recovers', async () => {
  await render()
  await menu('导出图像')
  expect(shell()).not.toBeNull()
  await act(async () => { loadControl.pending.reject(new Error('simulated chunk failure')); await vi.dynamicImportSettled() })
  // Vitest wraps rejected module factories; assert the visible failure and
  // retry affordance rather than a specific browser error message.
  const alert = document.querySelector<HTMLElement>('[role="alert"]')!
  expect(alert.textContent).toContain('面板加载失败：')
  expect(alert.textContent).toContain('重试')
  const retry = [...alert.querySelectorAll('button')].find(item => item.textContent === '重试')!
  expect(shell().querySelector('[role="status"]')).toBeNull()
  loadControl.pending = deferred<ExportPanelModule>()
  vi.doMock('./ExportPanel', () => loadControl.pending.promise)
  await act(async () => retry.click())
  expect(shell().querySelector('[role="status"]')?.textContent).toContain('正在加载面板')
  await act(async () => {
    loadControl.pending.resolve(await vi.importActual<ExportPanelModule>('./ExportPanel'))
    await vi.dynamicImportSettled()
  })
  expect(shell().querySelector('[role="alert"]')).toBeNull()
  expect(shell().querySelector('[aria-label="导出图像格式"]')).not.toBeNull()
})

async function openExportFromFileMenu() {
  const opener = document.querySelector<HTMLButtonElement>('[aria-label="文件菜单"]')!
  expect(opener).toBeTruthy()
  await act(async () => opener.focus())
  await act(async () => opener.click())
  const target = [...document.querySelectorAll<HTMLButtonElement>('.file-menu button')].find(b => b.textContent?.includes('导出图像'))!
  expect(target).toBeTruthy()
  await act(async () => target.focus())
  await act(async () => target.click())
  await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
  return opener
}

test('#5295 export loading placeholder owns focus and Escape with a body target, and a late module load cannot reopen it', async () => {
  applyInterfaceLayout('figma')
  await render()
  const opener = await openExportFromFileMenu()
  expect(shell()).not.toBeNull()
  const placeholderClose = shell().querySelector<HTMLButtonElement>('button[aria-label="关闭切图"]')!
  expect(placeholderClose).toBeTruthy()
  expect(document.activeElement).toBe(placeholderClose)
  expect(document.querySelector('main.editor-workspace')?.hasAttribute('inert')).toBe(true)
  const bodyEscape = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
  await act(async () => document.body.dispatchEvent(bodyEscape))
  expect(bodyEscape.defaultPrevented).toBe(true)
  expect(shell()).toBeNull()
  expect(document.activeElement).toBe(opener)
  const before = editor!.state.selection
  await act(async () => {
    loadControl.pending.resolve(await vi.importActual<ExportPanelModule>('./ExportPanel'))
    await vi.dynamicImportSettled()
  })
  expect(document.querySelector('[role="dialog"][aria-label="导出图像"]')).toBeNull()
  expect(editor!.state.selection).toEqual(before)
})

test('#5295 placeholder close/backdrop dismissal and loading-to-real panel handoff restore the original opener', async () => {
  applyInterfaceLayout('figma')
  await render()
  const opener = await openExportFromFileMenu()
  expect(shell()).not.toBeNull()
  await act(async () => shell().querySelector<HTMLButtonElement>('button[aria-label="关闭切图"]')!.click())
  expect(shell()).toBeNull()
  expect(document.activeElement).toBe(opener)

  await openExportFromFileMenu()
  expect(shell()).not.toBeNull()
  const backdrop = document.querySelector<HTMLElement>('.feature-backdrop')!
  const press = new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
  await act(async () => backdrop.dispatchEvent(press))
  expect(press.defaultPrevented).toBe(true)
  expect(shell()).toBeNull()
  expect(document.activeElement).toBe(opener)

  // Open again and let the module arrive while the placeholder is mounted.
  loadControl.pending = deferred<ExportPanelModule>()
  vi.doMock('./ExportPanel', () => loadControl.pending.promise)
  await openExportFromFileMenu()
  expect(shell()).not.toBeNull()
  expect(document.activeElement).toBe(shell().querySelector('button[aria-label="关闭切图"]'))
  await act(async () => {
    loadControl.pending.resolve(await vi.importActual<ExportPanelModule>('./ExportPanel'))
    await vi.dynamicImportSettled()
  })
  const close = document.querySelector<HTMLButtonElement>('button[aria-label="关闭切图"]')!
  expect(shell().contains(close)).toBe(true)
  expect(document.activeElement).toBe(close)
  expect(document.querySelector('main.editor-workspace')?.hasAttribute('inert')).toBe(true)

  // Clicking the real dialog panel must not close it or select canvas.
  const panel = shell()
  const selection = editor!.state.selection
  await act(async () => panel.querySelector('header strong')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })))
  expect(shell()).toBe(panel)
  expect(editor!.state.selection).toEqual(selection)

  await act(async () => close.click())
  expect(shell()).toBeNull()
  expect(document.activeElement).toBe(opener)
})
