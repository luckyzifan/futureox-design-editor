// Mounted App with a large-document source workspace. Host/OS boundaries are
// stubbed; modifier chords exercise policy branches, not a real Electron window.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import type { DesktopBridge } from './desktop'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import type { SourceWorkspace } from './LargeDocumentWorkspace'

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

let dom: ReturnType<typeof installDom>
let root: Root
let mount: HTMLDivElement
let editor: Editor
let commands: Array<(name: string) => void>
let errors: unknown[][]

beforeEach(async () => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'localStorage', 'getComputedStyle',
  ])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  commands = []
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      renderPolicy: { cpuOnly: true },
      onCommand: (handler: (name: string) => void) => { commands.push(handler); return () => {} },
      onCloseRequested: () => () => {},
      setDirty: async () => ({ status: 'ok' }),
    } as unknown as DesktopBridge,
  })
  editor = new Editor(blank('Source print'))
  const frame = node('frame', 0, 0, 200, 150)
  frame.name = 'Board'
  editor.change('fixture', doc => {
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
  })
  mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  delete (window as unknown as Record<string, unknown>).coreDesktop
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

function sourceWorkspace(editingCanvas: boolean): SourceWorkspace {
  return {
    editor,
    ready: true,
    busy: false,
    locked: false,
    dirty: false,
    name: 'Large source.fig',
    notice: '',
    error: '',
    canvas: { current: null },
    navigation: <nav>Pages</nav>,
    showLayers: editingCanvas,
    editingCanvas,
    warnings: [],
    dismissWarnings() {},
    cancel() {},
    save: async () => {},
    exportFile: async () => {},
    leave: async () => {},
    openFile: async () => {},
    prepareExport: open => open(),
  }
}

async function renderSource(editingCanvas: boolean) {
  await act(async () => {
    root.render(<App sourceWorkspace={sourceWorkspace(editingCanvas)} />)
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  // The footer countdown is live during cold chunk loading. Keep asynchronous
  // imports and timer ticks in the mounted React test boundary.
  await act(async () => {
    await import('./PrintDialog')
    await import('./ExportFramesPdfDialog')
    await new Promise(resolve => setTimeout(resolve, 180))
  })
}

function sendCommand(name: string) {
  return act(async () => {
    for (const handler of commands) handler(name)
    await Promise.resolve()
  })
}

function pressPrintShortcut(target: EventTarget) {
  return act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'p', code: 'KeyP', metaKey: true, bubbles: true, cancelable: true,
    }))
    await Promise.resolve()
  })
}

const printDialog = () => document.querySelector<HTMLElement>('[data-testid="print-dialog"]')

test('#5979 read-only large-document source blocks native print commands and Cmd+P', async () => {
  await renderSource(false)
  await sendCommand('page-setup')
  expect(printDialog()).toBeNull()
  await sendCommand('print-document')
  expect(printDialog()).toBeNull()
  await sendCommand('export-frames-pdf')
  expect(document.querySelector('.export-frames-pdf-dialog')).toBeNull()
  await pressPrintShortcut(window)
  expect(printDialog()).toBeNull()
})

test('#5979 editable large-document source allows native print commands, multi-page PDF, and Cmd+P', async () => {
  await renderSource(true)
  await sendCommand('print-document')
  expect(printDialog()?.getAttribute('aria-label')).toBe('打印文档')
  await act(async () => { printDialog()?.querySelector<HTMLButtonElement>('.dialog-close-btn')?.click() })
  expect(printDialog()).toBeNull()

  await pressPrintShortcut(canvas())
  expect(printDialog()?.getAttribute('aria-label')).toBe('打印文档')
  await act(async () => { printDialog()?.querySelector<HTMLButtonElement>('.dialog-close-btn')?.click() })

  await sendCommand('export-frames-pdf')
  await act(async () => { await vi.waitFor(() => expect(document.querySelector('.export-frames-pdf-dialog')).not.toBeNull()) })
})

test('#5979 Page Setup switches to Print when Print is invoked again', async () => {
  await renderSource(true)
  await sendCommand('page-setup')
  expect(printDialog()?.getAttribute('aria-label')).toBe('打印设置')
  await sendCommand('print-document')
  await act(async () => { await vi.waitFor(() => expect(printDialog()?.getAttribute('aria-label')).toBe('打印文档')) })

  await act(async () => { printDialog()?.querySelector<HTMLButtonElement>('.dialog-close-btn')?.click() })
  await sendCommand('page-setup')
  expect(printDialog()?.getAttribute('aria-label')).toBe('打印设置')
  await pressPrintShortcut(window)
  await act(async () => { await vi.waitFor(() => expect(printDialog()?.getAttribute('aria-label')).toBe('打印文档')) })
})

function canvas() {
  return document.querySelector<HTMLElement>('[data-testid="canvas"]') ?? document.body
}
