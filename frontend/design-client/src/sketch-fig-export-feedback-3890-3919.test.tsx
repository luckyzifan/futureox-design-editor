// Linux Figma File > Export feedback (#3890 #3919). jsdom + real Editor/App;
// host dialogs and export codec workers are controlled boundaries, no GUI claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from './desktop'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

const exportState = vi.hoisted(() => ({
  sketchImpl: null as null | ((document: unknown, signal?: AbortSignal) => Promise<unknown>),
  figImpl: null as null | ((document: unknown, signal?: AbortSignal) => Promise<unknown>),
}))
vi.mock('./import-file-worker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./import-file-worker')>()
  return {
    ...actual,
    exportSketchReportInWorker: vi.fn(async (document: unknown, signal?: AbortSignal) => {
      if (!exportState.sketchImpl) throw new Error('unexpected Sketch export call')
      return exportState.sketchImpl(document, signal)
    }),
    exportFigInWorker: vi.fn(async (document: unknown, signal?: AbortSignal) => {
      if (!exportState.figImpl) throw new Error('unexpected FIG export call')
      return exportState.figImpl(document, signal)
    }),
  }
})

let dom: JSDOM, root: Root, mount: HTMLDivElement, errors: unknown[][], editor: Editor | undefined
beforeEach(() => {
  exportState.sketchImpl = null
  exportState.figImpl = null
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'HTMLSelectElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage', 'getComputedStyle',
  ]) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name] ?? dom.window.Event)
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  for (const name of ['attachEvent', 'detachEvent'] as const)
    (dom.window.HTMLElement.prototype as unknown as Record<string, () => void>)[name] = () => {}
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return set.call(this, patch) })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

function bridge(): DesktopBridge {
  return {
    version: 1,
    platform: 'linux',
    renderPolicy: { cpuOnly: true },
    onCommand: () => () => {},
    onCloseRequested: () => () => {},
    setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }),
    writeRecovery: async () => ({ status: 'ok' }),
    openDocument: async () => ({ status: 'cancelled' }),
    saveDocument: async () => ({ status: 'cancelled' }),
  } as unknown as DesktopBridge
}

async function flush() {
  await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() })
}
async function renderApp() {
  const { default: App } = await import('./App')
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: bridge() })
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('继续编辑'))
  expect(resume).toBeTruthy()
  await act(async () => resume!.click())
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
  expect(document.querySelector('[data-testid="app-menu-bar"]')).not.toBeNull()
}
async function activate(menuLabel: string, itemText: string) {
  const bar = document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!
  const trigger = [...bar.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === menuLabel)!
  expect(trigger).toBeTruthy()
  await act(async () => trigger.click())
  const dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
  expect(dropdown).not.toBeNull()
  const item = [...dropdown.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes(itemText))!
  expect(item).toBeTruthy()
  expect(item.disabled).toBe(false)
  await act(async () => { item.focus(); item.click() })
  await flush()
}
const footerText = () => document.querySelector('footer [role="status"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? ''

test('#3890 Sketch menu export timeout stays visible and localized without raw Error prefix', async () => {
  exportState.sketchImpl = async () => { throw new Error('Error: Sketch 导出 处理超过 120 秒预算，请拆分文件') }
  await renderApp()
  await activate('文件', '导出 Sketch（兼容格式）')
  await vi.waitFor(() => expect(footerText()).toContain('无法导出 Sketch：生成时间超过 120 秒预算'))
  expect(document.querySelector('footer')!.hidden).toBe(false)
  expect(footerText()).not.toContain('Error:')
  expect(editor?.state.messagePresentation?.status?.key).toBe('sketchExportFailed')

  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  await vi.waitFor(() => expect(footerText()).toContain('Cannot export Sketch: generation exceeded the 120-second budget'))
  expect(footerText()).not.toContain('Error:')
  expect(editor?.state.messagePresentation?.status?.key).toBe('sketchExportFailed')
})

test('#3890 superseded Sketch export surfaces a persistent localized notice', async () => {
  let resolveWorker!: (value: unknown) => void
  exportState.sketchImpl = () => new Promise(resolve => { resolveWorker = resolve })
  await renderApp()
  await activate('文件', '导出 Sketch（兼容格式）')
  await vi.waitFor(() => expect(footerText()).toContain('正在生成 Sketch 兼容文件…'))
  await act(async () => { (editor!.state as { version: number }).version += 1 })
  await act(async () => { resolveWorker({ bytes: new Uint8Array([1]), notices: [] }) })
  await vi.waitFor(() => expect(footerText()).toContain('本次结果已丢弃'))
  expect(editor?.state.messagePresentation?.status?.key).toBe('exportDiscarded')
})

test('#3919 FIG menu export timeout and unknown worker failures strip Error and stay localized', async () => {
  exportState.figImpl = async () => { throw new Error('Error: FIG 导出 处理超过 120 秒预算，请拆分文件') }
  await renderApp()
  await activate('文件', '导出 Figma（原生 .fig）')
  await vi.waitFor(() => expect(footerText()).toContain('无法导出原生 .fig：生成时间超过 120 秒预算'))
  expect(document.querySelector('footer')!.hidden).toBe(false)
  expect(footerText()).not.toContain('Error:')
  expect(editor?.state.messagePresentation?.status?.key).toBe('figExportFailed')

  exportState.figImpl = async () => { throw new Error('Error: unexpected transport failure') }
  await activate('文件', '导出 Figma（原生 .fig）')
  await vi.waitFor(() => expect(footerText()).toContain('无法导出原生 .fig：unexpected transport failure'))
  expect(footerText()).not.toContain('Error:')
  expect(editor?.state.messagePresentation?.status?.key).toBe('figExportFailed')
})
