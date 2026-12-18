// Linux File > Export Figma feedback (#3847 #3748). jsdom + real Editor/App;
// host dialogs and export codec workers are controlled boundaries, no GUI claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { registerPendingEdit } from './pending-edits'
import { download } from './persistence'
import type { DesktopBridge } from './desktop'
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

vi.mock('./persistence', async importOriginal => ({
  ...await importOriginal<typeof import('./persistence')>(),
  download: vi.fn(),
}))

const exportState = vi.hoisted(() => ({
  figCalls: 0,
  relaxedCalls: 0,
  figImpl: null as null | ((document: unknown, signal?: AbortSignal, pageId?: string) => Promise<unknown>),
  relaxedImpl: null as null | ((document: unknown, signal?: AbortSignal, pageId?: string) => Promise<unknown>),
}))
vi.mock('./import-file-worker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./import-file-worker')>()
  return {
    ...actual,
    exportFigInWorker: vi.fn(async (document: unknown, signal?: AbortSignal, pageId?: string) => {
      exportState.figCalls += 1
      if (!exportState.figImpl) throw new Error('unexpected FIG export call')
      return exportState.figImpl(document, signal, pageId)
    }),
    exportFigRelaxedInWorker: vi.fn(async (document: unknown, signal?: AbortSignal, pageId?: string) => {
      exportState.relaxedCalls += 1
      if (!exportState.relaxedImpl) throw new Error('unexpected relaxed FIG export call')
      return exportState.relaxedImpl(document, signal, pageId)
    }),
    exportSketchReportInWorker: vi.fn(async () => ({ bytes: new Uint8Array([1]), notices: [] })),
  }
})

const dom = new JSDOM('<!doctype html><html><body></body></html>')
dom.window.close()

let root: Root
let mount: HTMLDivElement
let errors: unknown[][]
let editor: Editor | undefined

beforeEach(() => {
  exportState.figCalls = 0
  exportState.relaxedCalls = 0
  exportState.figImpl = null
  exportState.relaxedImpl = null
  vi.mocked(download).mockClear()
  const fresh = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'HTMLSelectElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage', 'getComputedStyle',
  ]) vi.stubGlobal(name, name === 'window' ? fresh.window : fresh.window[name as 'document'] ?? fresh.window.Event)
  for (const name of ['attachEvent', 'detachEvent'] as const)
    (fresh.window.HTMLElement.prototype as unknown as Record<string, () => void>)[name] = () => {}
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  fresh.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  fresh.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(fresh.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(fresh.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(fresh.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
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
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return set.call(this, patch) })
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

function bridge(extra: Partial<DesktopBridge> = {}): DesktopBridge {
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
    ...extra,
  } as DesktopBridge
}

const footerText = () => document.querySelector('footer')?.textContent ?? ''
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

test('color-controls refusal still opens the localized discard dialog and exports the compatibility copy', async () => {
  exportState.figImpl = async () => { throw new Error('unsupported: FIG export cannot preserve color-controls effect') }
  exportState.relaxedImpl = async () => ({
    bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    omittedPresetFormats: [],
    discardedFeatures: ['discarded-color-controls-effect'],
    fidelityNotes: [],
  })
  await renderApp()
  await activate('文件', '导出 Figma（原生 .fig）')
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"][aria-label="原生 .fig 导出已被拒绝"]')).not.toBeNull())
  const refusal = document.querySelector<HTMLElement>('[role="dialog"][aria-label="原生 .fig 导出已被拒绝"]')!
  expect(refusal.textContent).toContain('颜色调整')
  expect(refusal.textContent).toContain('丢弃后继续导出')
  expect(exportState.figCalls).toBe(1)
  expect(download).not.toHaveBeenCalled()

  await act(async () => refusal.querySelector<HTMLButtonElement>('.dialog-btn.primary')!.click())
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"][aria-label="检查 FIG 导出差异"]')).not.toBeNull())
  const review = document.querySelector<HTMLElement>('[role="dialog"][aria-label="检查 FIG 导出差异"]')!
  expect(review.textContent).toContain('颜色调整')
  expect(exportState.relaxedCalls).toBe(1)
  await act(async () => review.querySelector<HTMLButtonElement>('.dialog-btn.primary')!.click())
  await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1))
  expect(vi.mocked(download).mock.calls[0][0]).toMatch(/\.fig$/)
})

test.each([
  ['timeout', 'FIG 导出 处理超过 120 秒预算；请拆分文件', /120 秒预算/],
  ['unknown worker failure', 'Error: worker exploded unexpectedly', /worker exploded unexpectedly/],
  ['unlisted FIG refusal', 'unsupported: FIG export cannot preserve a brand new feature', /无法保留/],
])('FIG export %s always shows persistent localized feedback and writes nothing', async (_label, message, expected) => {
  exportState.figImpl = async () => { throw new Error(message) }
  await renderApp()
  await activate('文件', '导出 Figma（原生 .fig）')
  await vi.waitFor(() => expect(footerText()).toContain('无法导出原生 .fig'))
  const footer = document.querySelector('footer')!
  expect(footer.hasAttribute('hidden')).toBe(false)
  expect(footer.textContent).toContain('无法导出原生 .fig')
  expect(footer.textContent).toMatch(expected)
  expect(editor?.state.messagePresentation?.status?.key).toBe('figExportFailed')
  expect(download).not.toHaveBeenCalled()
})

test('a request retired while the FIG export is running notifies cancellation instead of ending silently', async () => {
  let aborted = false
  exportState.figImpl = (_document, signal) => new Promise((_, reject) => {
    signal?.addEventListener('abort', () => {
      aborted = true
      reject(signal.reason ?? new DOMException('aborted', 'AbortError'))
    }, { once: true })
  })
  await renderApp()
  await activate('文件', '导出 Figma（原生 .fig）')
  await vi.waitFor(() => expect(footerText()).toContain('正在生成原生 .fig 文件…'))
  expect(editor?.state.messagePresentation?.status?.key).toBe('figExportGenerating')

  await act(async () => { editor!.set({ version: editor!.state.version + 1 }) })
  await vi.waitFor(() => expect(footerText()).toContain('导出已取消'))
  expect(aborted).toBe(true)
  expect(editor?.state.messagePresentation?.status?.key).toBe('exportCancelled')
  expect(download).not.toHaveBeenCalled()
})

test('a superseded FIG export result is discarded with a notice and writes nothing', async () => {
  let resolveWorker!: (value: unknown) => void
  exportState.figImpl = () => new Promise(resolve => { resolveWorker = resolve })
  await renderApp()
  await activate('文件', '导出 Figma（原生 .fig）')
  await vi.waitFor(() => expect(footerText()).toContain('正在生成原生 .fig 文件…'))

  // Simulate a host-owned identity change that did not abort the request signal.
  await act(async () => { (editor!.state as { version: number }).version += 1 })
  await act(async () => { resolveWorker({ bytes: new Uint8Array([1]), omittedPresetFormats: [] }) })
  await vi.waitFor(() => expect(footerText()).toContain('本次结果已丢弃'))
  expect(editor?.state.messagePresentation?.status?.key).toBe('exportDiscarded')
  expect(download).not.toHaveBeenCalled()
})

test('a second FIG export click while one is pending reports busy instead of doing nothing', async () => {
  exportState.figImpl = (_document, signal) => new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason ?? new DOMException('aborted', 'AbortError')), { once: true })
  })
  await renderApp()
  await activate('文件', '导出 Figma（原生 .fig）')
  await vi.waitFor(() => expect(exportState.figCalls).toBe(1))
  await vi.waitFor(() => expect(footerText()).toContain('正在生成原生 .fig 文件…'))

  await activate('文件', '导出 Figma（原生 .fig）')
  await vi.waitFor(() => expect(footerText()).toContain('已有导出任务正在进行'))
  expect(editor?.state.messagePresentation?.status?.key).toBe('exportBusy')
  expect(exportState.figCalls).toBe(1)

  // Retire the still-pending request so the test ends without a dangling promise.
  await act(async () => { editor!.set({ version: editor!.state.version + 1 }) })
  await vi.waitFor(() => expect(footerText()).toContain('导出已取消'))
})

test('a pending edit that cannot commit notifies and never starts a silent FIG export', async () => {
  await renderApp()
  const unregister = registerPendingEdit(editor!, { dirty: () => true, commit: () => false })
  try {
    await activate('文件', '导出 Figma（原生 .fig）')
    await vi.waitFor(() => expect(footerText()).toContain('当前输入已保留'))
    expect(exportState.figCalls).toBe(0)
    expect(download).not.toHaveBeenCalled()
  } finally { unregister() }
})

test('a silent property-preview settlement refusal still blocks with clear feedback', async () => {
  await renderApp()
  const settle = vi.spyOn(editor!, 'settleOwnedPropertyPreview').mockReturnValue(false)
  try {
    await activate('文件', '导出 Figma（原生 .fig）')
    await vi.waitFor(() => expect(footerText()).toContain('无法导出'))
    expect(editor?.state.messagePresentation?.status?.key).toBe('exportBlocked')
    expect(exportState.figCalls).toBe(0)
    expect(download).not.toHaveBeenCalled()
  } finally { settle.mockRestore() }
})
