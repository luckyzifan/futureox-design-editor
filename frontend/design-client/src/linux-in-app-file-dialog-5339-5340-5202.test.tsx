// @vitest-environment jsdom
// Mounted jsdom UI regressions for #5339 (Linux Sketch File > Export design copy),
// #5340 (Linux Figma File > Export design copy), and #5202 (Linux Figma brand menu
// Import Sketch / FIG / SVG / PDF), verifying host modal backdrop isolation and
// zero hidden <input type="file"> fallback when the desktop bridge is active.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import type { DesktopBridge, DesktopOpenDialogResult, DesktopResult } from './desktop'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import * as localStore from './local-store'
import { shortcutPreference } from './shortcut-preference'
import * as startupPreview from './startup-preview'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

const globalEnv = globalThis as unknown as Record<string, unknown>
let root: Root | undefined
let mount: HTMLDivElement | undefined
let editor: Editor | undefined
let errors: unknown[][] = []

beforeEach(() => {
  globalEnv.IS_REACT_ACT_ENVIRONMENT = true
  globalEnv.devicePixelRatio = 1
  globalEnv.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  globalEnv.requestAnimationFrame = () => 1
  globalEnv.cancelAnimationFrame = () => {}
  if (!globalEnv.CSS) {
    globalEnv.CSS = { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) }
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList
  HTMLElement.prototype.scrollTo = () => {}
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    editor ??= this
    return set.call(this, patch)
  })
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args) })
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  shortcutPreference.set('figma-like')
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  editor?.dispose()
  editor = undefined
  mount?.remove()
  mount = undefined
  root = undefined
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

function buttonsIn(element: ParentNode) {
  return [...element.querySelectorAll<HTMLButtonElement>('button')]
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
}

async function settle(check: () => boolean, rounds = 150) {
  for (let i = 0; i < rounds && !check(); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  }
  expect(check()).toBe(true)
}

async function renderEditor(host: DesktopBridge) {
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: host })
  await act(async () => {
    root!.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = buttonsIn(document).find(button => button.textContent?.includes('继续编辑'))
  expect(resume).toBeTruthy()
  await act(async () => resume!.click())
  await flush()
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
  expect(document.querySelector('[data-testid="app-menu-bar"]')).not.toBeNull()
}

async function activateMenuBar(menuLabel: string, itemText: string) {
  const bar = document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!
  const trigger = buttonsIn(bar).find(button => button.textContent === menuLabel)!
  expect(trigger).toBeTruthy()
  await act(async () => trigger.click())
  const dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
  expect(dropdown).not.toBeNull()
  const item = buttonsIn(dropdown).find(button => button.textContent?.includes(itemText))!
  expect(item).toBeTruthy()
  await act(async () => item.click())
  await flush()
}

test('#5339/#5340/#5202 Linux Sketch and Figma export copy and Figma import mount the host modal backdrop while the embedded host file dialog is active', async () => {
  let emitDialogState: ((state: { active: boolean }) => void) | undefined
  let resolveSave: ((result: DesktopResult<never>) => void) | undefined
  const saveDocument = vi.fn(() => new Promise<DesktopResult<never>>(resolve => {
    resolveSave = resolve
    emitDialogState?.({ active: true })
  }))
  const openFileDialog = vi.fn(async (): Promise<DesktopResult<DesktopOpenDialogResult>> => ({ status: 'cancelled' }))
  const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})

  const host: DesktopBridge = {
    version: 1,
    platform: 'linux',
    renderPolicy: { cpuOnly: true },
    onCommand: () => () => {},
    onCloseRequested: () => () => {},
    onFileDialogState: (callback: (state: { active: boolean }) => void) => {
      emitDialogState = callback
      return () => { emitDialogState = undefined }
    },
    setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }),
    writeRecovery: async () => ({ status: 'ok' }),
    openDocument: async () => ({ status: 'cancelled' }),
    openFileDialog,
    saveDocument,
  } as unknown as DesktopBridge

  await renderEditor(host)

  // 1. Sketch layout (#5339): File > Export design copy (.fd)… invokes host saveDocument(saveAs: true)
  // and activates the in-app modal backdrop while the embedded dialog is open.
  await activateMenuBar('文件', '导出设计副本 (.fd)…')
  await settle(() => saveDocument.mock.calls.length === 1)
  expect(saveDocument).toHaveBeenLastCalledWith(expect.objectContaining({ saveAs: true }))
  const backdrop = document.querySelector<HTMLElement>('.host-file-dialog-backdrop')
  expect(backdrop).not.toBeNull()
  expect(backdrop?.getAttribute('role')).toBe('dialog')
  expect(backdrop?.getAttribute('aria-modal')).toBe('true')
  const press = new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
  await act(async () => { backdrop!.dispatchEvent(press) })
  expect(press.defaultPrevented).toBe(true)

  await act(async () => {
    emitDialogState?.({ active: false })
    resolveSave?.({ status: 'cancelled' })
    for (let i = 0; i < 15; i++) await Promise.resolve()
  })
  expect(document.querySelector('.host-file-dialog-backdrop')).toBeNull()

  // 2. Figma layout (#5340): File > Export design copy (.fd)… also uses the host dialog & modal backdrop.
  await act(async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  await activateMenuBar('文件', '导出设计副本 (.fd)…')
  await settle(() => saveDocument.mock.calls.length === 2)
  expect(saveDocument).toHaveBeenLastCalledWith(expect.objectContaining({ saveAs: true }))
  expect(document.querySelector('.host-file-dialog-backdrop')).not.toBeNull()
  await act(async () => {
    emitDialogState?.({ active: false })
    resolveSave?.({ status: 'cancelled' })
    for (let i = 0; i < 15; i++) await Promise.resolve()
  })
  expect(document.querySelector('.host-file-dialog-backdrop')).toBeNull()

  // 3. Figma layout (#5202): brand menu "Import Sketch / FIG / SVG / PDF" routes through desktop openFileDialog, never <input type="file">.
  const brandTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="文件菜单"]')!
  expect(brandTrigger).toBeTruthy()
  await act(async () => brandTrigger.click())
  await flush()
  const menu = document.querySelector<HTMLElement>('.file-menu')!
  const importBtn = buttonsIn(menu).find(btn => btn.textContent?.includes('导入 Sketch / FIG / SVG / PDF'))!
  expect(importBtn).toBeTruthy()
  await act(async () => importBtn.click())
  await settle(() => openFileDialog.mock.calls.length === 1)
  expect(inputClick).not.toHaveBeenCalled()
})
