// Linux app-owned File menu actions (#3635 #3653 #3654). jsdom + real Editor/DOM;
// host dialogs and export codec workers are controlled boundaries, no GUI claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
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

const exportState = vi.hoisted(() => ({
  figBytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x46, 0x49, 0x47]),
  sketchBytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x53, 0x4b, 0x54]),
  figCalls: 0,
  sketchCalls: 0,
}))
vi.mock('./import-file-worker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./import-file-worker')>()
  return {
    ...actual,
    exportFigInWorker: vi.fn(async () => {
      exportState.figCalls += 1
      return { bytes: exportState.figBytes, omittedPresetFormats: [] }
    }),
    exportSketchReportInWorker: vi.fn(async () => {
      exportState.sketchCalls += 1
      return { bytes: exportState.sketchBytes, notices: [] }
    }),
  }
})

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  return dom
})
bootstrap.window.close()

let dom: any, root: Root, mount: HTMLDivElement, errors: unknown[][]
beforeEach(() => {
  exportState.figCalls = 0
  exportState.sketchCalls = 0
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'HTMLSelectElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage',
  ]) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name] ?? dom.window.Event)
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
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
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  interfacePreference.reset()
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
    openDocument: async () => ({ status: 'cancelled' }),
    saveDocument: async () => ({ status: 'cancelled' }),
    ...extra,
  } as DesktopBridge
}

function buttonsIn(element: ParentNode) {
  return [...element.querySelectorAll<HTMLButtonElement>('button')]
}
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
  expect(document.querySelector('[data-testid="app-menu-bar"]')).not.toBeNull()
}
async function activate(menuLabel: string, itemText: string) {
  const bar = document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!
  const trigger = buttonsIn(bar).find(button => button.textContent === menuLabel)!
  expect(trigger).toBeTruthy()
  await act(async () => trigger.click())
  const dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
  expect(dropdown).not.toBeNull()
  const item = buttonsIn(dropdown).find(button => button.textContent?.includes(itemText))!
  expect(item).toBeTruthy()
  expect(item.disabled).toBe(false)
  // Chromium/Electron on Linux focuses a button on pointer click, and the app
  // menu arrow-key navigation explicitly focuses items before Enter activates them.
  await act(async () => { item.focus() })
  expect(document.activeElement).toBe(item)
  await act(async () => item.click())
  await flush()
}

test('#3635 focused File > Open… menu item invokes the host open dialog and cancel keeps the current document', async () => {
  const openFileDialog = vi.fn(async () => ({ status: 'cancelled' as const }))
  const host = bridge({ openFileDialog })
  await renderApp(host)
  const inputClick = vi.spyOn(dom.window.HTMLInputElement.prototype, 'click').mockImplementation(() => {})
  const docId = document.querySelector<HTMLElement>('[data-testid="canvas"]')!.getAttribute('data-document-id')

  await activate('文件', '打开…')
  await settle(() => openFileDialog.mock.calls.length === 1)
  expect(openFileDialog).toHaveBeenCalledTimes(1)
  expect(inputClick).not.toHaveBeenCalled()
  expect(document.querySelector('[data-testid="canvas"]')!.getAttribute('data-document-id')).toBe(docId)
  expect(document.querySelector('[aria-label="本机设计首页"]')).toBeNull()

  // The Figma layout shares the same app-menu File command path.
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }); for (let i = 0; i < 20; i++) await Promise.resolve() })
  await settle(() => [...document.querySelectorAll('.app-menu-trigger')].some(button => button.textContent === '视图'))
  await activate('文件', '打开…')
  await settle(() => openFileDialog.mock.calls.length === 2)
  expect(openFileDialog).toHaveBeenCalledTimes(2)
  expect(inputClick).not.toHaveBeenCalled()
})

test('#3653/#3654 focused Export Figma / Export Sketch menu items generate and deliver files in both layouts', async () => {
  const openFileDialog = vi.fn(async () => ({ status: 'cancelled' as const }))
  const host = bridge({ openFileDialog })
  await renderApp(host)
  const blobs: Blob[] = []
  const downloads: Array<{ name: string; href: string }> = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
    blobs.push(blob as Blob)
    return `blob:test-${blobs.length}`
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(dom.window.HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ name: this.download, href: this.href })
  })

  for (const mode of ['figma', 'sketch'] as const) {
    await act(async () => { interfacePreference.set({ uiMode: mode }); for (let i = 0; i < 20; i++) await Promise.resolve() })
    await settle(() => document.querySelector<HTMLElement>('.app-shell')!.getAttribute('data-ui-mode') === mode)
    // Figma and Sketch labels differ only for the layout-specific workspace
    // entries; the File menu export labels are the same localized copy.
    const beforeFig = exportState.figCalls, expectedFigDownloads = downloads.length + 1
    await activate('文件', '导出 Figma（原生 .fig）')
    await settle(() => exportState.figCalls === beforeFig + 1 &&
      downloads.length === expectedFigDownloads && blobs.length === expectedFigDownloads)
    expect(downloads.at(-1)?.name).toMatch(/\.fig$/)
    expect(new Uint8Array(await blobs.at(-1)!.arrayBuffer())).toEqual(exportState.figBytes)

    const beforeSketch = exportState.sketchCalls, expectedSketchDownloads = downloads.length + 1
    await activate('文件', '导出 Sketch（兼容格式）')
    await settle(() => exportState.sketchCalls === beforeSketch + 1 &&
      downloads.length === expectedSketchDownloads && blobs.length === expectedSketchDownloads)
    expect(downloads.at(-1)?.name).toMatch(/\.sketch$/)
    expect(new Uint8Array(await blobs.at(-1)!.arrayBuffer())).toEqual(exportState.sketchBytes)
  }
  expect(exportState.figCalls).toBe(2)
  expect(exportState.sketchCalls).toBe(2)
  expect(downloads).toHaveLength(4)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })

  // Negative control: an actual modal dialog still blocks File menu commands;
  // focusing the app menu trigger must not weaken modal keyboard ownership.
  const modal = document.createElement('div')
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-modal', 'true')
  document.body.append(modal)
  await activate('文件', '导出 Figma（原生 .fig）')
  await activate('文件', '打开…')
  await flush()
  expect(exportState.figCalls).toBe(2)
  expect(downloads).toHaveLength(4)
  expect(openFileDialog).not.toHaveBeenCalled()
  modal.remove()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
})
