// Regression for #5147 and #5202: Linux Sketch and Figma File > Import
// Sketch / FIG / SVG / PDF must route through the host-owned app dialog instead
// of clicking a hidden <input type=file> that opens Chromium/GTK's native
// chooser. jsdom + controlled host dialog/document read boundaries; no OS GUI
// or real Electron claim.
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from './desktop'
import { interfacePreference } from './interface-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import { shortcutPreference } from './shortcut-preference'
import { installDom, installTestGlobals } from './test-dom'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

vi.mock('./kernel/picking', async importOriginal => {
  const actual = await importOriginal<typeof import('./kernel/picking')>()
  return {
    ...actual,
    initializePicking: vi.fn(async () => {}),
    ensureKernelLayoutEngine: vi.fn(async () => {}),
    releaseResidentComponentBase: vi.fn(),
  }
})

vi.mock('./persistence', async importOriginal => {
  const actual = await importOriginal<typeof import('./persistence')>()
  const model = await import('./model')
  return {
    ...actual,
    readDesignFile: vi.fn(async (file: File) => {
      const document = model.blank(file.name.replace(/\.[^.]+$/, ''))
      const shape = model.node('rectangle', 12, 18, 40, 30)
      document.nodes[shape.id] = shape
      document.pages[0].children = [shape.id]
      return { document, warnings: [] }
    }),
  }
})

let dom: any, root: Root, mount: HTMLDivElement, errors: unknown[][]
beforeEach(async () => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'HTMLSelectElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage',
  ])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1 },
    cancelAnimationFrame: () => {},
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
  })
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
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
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  interfacePreference.reset()
  shortcutPreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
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
    clearRecovery: async () => ({ status: 'ok' }),
    openDocument: async () => ({ status: 'cancelled' }),
    saveDocument: async () => ({ status: 'cancelled' }),
    acceptDocument: async () => ({ status: 'ok' }),
    ...extra,
  } as DesktopBridge
}

const buttonsIn = (element: ParentNode) => [...element.querySelectorAll<HTMLButtonElement>('button')]
async function settle(check: () => boolean, rounds = 200) {
  for (let i = 0; i < rounds && !check(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  expect(check()).toBe(true)
}
async function flush() {
  await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() })
}
async function renderApp(host: DesktopBridge) {
  const { default: App } = await import('./App')
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: host })
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = buttonsIn(document).find(button => button.textContent?.includes('继续编辑'))
  expect(resume).toBeTruthy()
  await act(async () => resume!.click())
  expect(document.querySelector('[aria-label="本机设计首页"]')).toBeNull()
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
}
async function importFormatsFromBrandMenu() {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="文件菜单"]')!
  expect(trigger).not.toBeNull()
  await act(async () => trigger.click())
  const item = buttonsIn(document.querySelector<HTMLElement>('.file-menu')!)
    .find(button => button.textContent?.includes('导入 Sketch / FIG / SVG / PDF'))!
  expect(item).toBeTruthy()
  expect(item.disabled).toBe(false)
  await act(async () => item.click())
  await flush()
}
const canvas = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')!

test('Linux Sketch import formats uses the host dialog and preserves delegated import (#5147)', async () => {
  const openFileDialog = vi.fn<NonNullable<DesktopBridge['openFileDialog']>>()
    .mockResolvedValueOnce({ status: 'cancelled' })
  await renderApp(bridge({ openFileDialog }))
  const inputClick = vi.spyOn(dom.window.HTMLInputElement.prototype, 'click').mockImplementation(() => {})
  const originalId = canvas().getAttribute('data-document-id')
  expect(originalId).toBeTruthy()

  await importFormatsFromBrandMenu()
  await settle(() => openFileDialog.mock.calls.length === 1)
  expect(inputClick).not.toHaveBeenCalled()
  expect(canvas().getAttribute('data-document-id')).toBe(originalId)

  openFileDialog.mockResolvedValueOnce({
    status: 'ok', kind: 'import', displayName: 'sample.svg', bytes: new Uint8Array([60, 115, 118, 103, 47, 62]),
  })
  await importFormatsFromBrandMenu()
  await settle(() => canvas().getAttribute('data-document-id') !== originalId)
  expect(openFileDialog).toHaveBeenCalledTimes(2)
  expect(inputClick).not.toHaveBeenCalled()
  expect(canvas().getAttribute('data-document-id')).not.toBeNull()
}, 180_000)

test('Linux Figma brand menu import formats uses the host dialog and preserves delegated import (#5202)', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const openFileDialog = vi.fn<NonNullable<DesktopBridge['openFileDialog']>>()
    .mockResolvedValueOnce({
      status: 'ok', kind: 'import', displayName: 'sample.svg', bytes: new Uint8Array([60, 115, 118, 103, 47, 62]),
    })
  await renderApp(bridge({ openFileDialog }))
  const inputClick = vi.spyOn(dom.window.HTMLInputElement.prototype, 'click').mockImplementation(() => {})
  const originalId = canvas().getAttribute('data-document-id')
  expect(originalId).toBeTruthy()
  await importFormatsFromBrandMenu()
  await settle(() => canvas().getAttribute('data-document-id') !== originalId)
  expect(openFileDialog).toHaveBeenCalledTimes(1)
  expect(inputClick).not.toHaveBeenCalled()
  expect(canvas().getAttribute('data-document-id')).not.toBeNull()
}, 180_000)
