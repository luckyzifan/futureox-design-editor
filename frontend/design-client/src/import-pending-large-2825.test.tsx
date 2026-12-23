// @ts-expect-error jsdom is a test-only dependency.
import { JSDOM } from 'jsdom'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import type { DesktopBridge, DesktopCommand, LargeDocumentStatus } from './desktop'
import { Editor } from './engine'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import type { SourceWorkspace } from './LargeDocumentWorkspace'
import { blank } from './model'
import { shortcutPreference } from './shortcut-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'

const largeMounts = vi.fn()
const largeProps = { current: undefined as {
  onExit: (file?: File) => void
  renderWorkbench: (source: SourceWorkspace) => ReactNode
} | undefined }
vi.mock('./LargeDocumentWorkspace', () => ({
  LargeDocumentWorkspace(props: {
    initialResult?: { status: string; name?: string }
    onExit: (file?: File) => void
    renderWorkbench: (source: SourceWorkspace) => ReactNode
  }) {
    largeMounts(props.initialResult)
    largeProps.current = props
    return <div data-testid="mock-large-workspace">{props.initialResult?.status === 'ok' ? props.initialResult.name : 'none'}</div>
  },
}))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: JSDOM
let mount: HTMLDivElement
let root: Root

beforeEach(() => {
  largeMounts.mockReset()
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (v: string) => v })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  mount = document.createElement('div')
  document.body.appendChild(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  mount.remove()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const LARGE_STATUS: { status: 'ok' } & LargeDocumentStatus = {
  status: 'ok',
  owner: { documentId: 'doc-large-2825', sessionEpoch: 1 },
  revision: 0,
  name: 'huge-design.sketch',
  format: 'sketch',
  expandedBytes: 1024,
  maxExpandedBytes: 10 * 1024 * 1024,
  indexedObjects: 12,
  dirty: false,
  undoCount: 0,
  redoCount: 0,
}

test('#2825-1: openPending mounts LargeDocumentWorkspace directly instead of leaking LargeDocumentHost.#active', async () => {
  let dispatchCommand: ((name: DesktopCommand) => void) | undefined
  const closeLarge = vi.fn(async () => ({ status: 'ok' as const }))
  const openPendingImport = vi.fn(async () => ({
    status: 'ok' as const,
    kind: 'large' as const,
    displayName: 'huge-design.sketch',
    large: LARGE_STATUS,
  }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      renderPolicy: { cpuOnly: true },
      openPendingImport,
      openPendingDocument: async () => ({ status: 'cancelled' as const }),
      acceptDocument: async () => ({ status: 'ok' as const }),
      onCommand: (cb: (name: DesktopCommand) => void) => { dispatchCommand = cb; return () => {} },
      onCloseRequested: () => () => {},
      setDirty: async () => ({ status: 'ok' as const }),
      readRecovery: async () => ({ status: 'cancelled' as const }),
      clearRecovery: async () => ({ status: 'ok' as const }),
      largeDocument: { close: closeLarge },
    } as unknown as DesktopBridge,
  })

  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  expect(dispatchCommand).toBeDefined()

  await act(async () => {
    dispatchCommand!('openPending')
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  expect(openPendingImport).toHaveBeenCalledOnce()
  expect(largeMounts).toHaveBeenCalledWith(LARGE_STATUS)
  expect(document.querySelector('[data-testid="mock-large-workspace"]')?.textContent).toBe('huge-design.sketch')
  expect(closeLarge).not.toHaveBeenCalled()
})

test('#5242: entering and leaving the large-document workspace keeps App hook order stable', async () => {
  let dispatchCommand: ((name: DesktopCommand) => void) | undefined
  const closeLarge = vi.fn(async () => ({ status: 'ok' as const }))
  const openPendingImport = vi.fn(async () => ({
    status: 'ok' as const,
    kind: 'large' as const,
    displayName: 'huge-design.sketch',
    large: LARGE_STATUS,
  }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      renderPolicy: { cpuOnly: true },
      openPendingImport,
      openPendingDocument: async () => ({ status: 'cancelled' as const }),
      acceptDocument: async () => ({ status: 'ok' as const }),
      onCommand: (cb: (name: DesktopCommand) => void) => { dispatchCommand = cb; return () => {} },
      onCloseRequested: () => () => {},
      setDirty: async () => ({ status: 'ok' as const }),
      readRecovery: async () => ({ status: 'cancelled' as const }),
      clearRecovery: async () => ({ status: 'ok' as const }),
      largeDocument: { close: closeLarge },
    } as unknown as DesktopBridge,
  })
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  expect(document.querySelector('[data-testid="root-error-boundary"]')).toBeNull()
  expect(document.querySelector('[data-testid="panel-error-boundary"]')).toBeNull()
  expect(document.querySelector('[data-testid="header-missing-fonts-badge"]')).toBeNull()

  await act(async () => {
    dispatchCommand!('openPending')
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  expect(largeMounts).toHaveBeenCalledWith(LARGE_STATUS)
  expect(document.querySelector('[data-testid="mock-large-workspace"]')?.textContent).toContain('huge-design.sketch')
  expect(document.querySelector('[data-testid="root-error-boundary"]')).toBeNull()
  expect(document.querySelector('[data-testid="panel-error-boundary"]')).toBeNull()
  expect(largeProps.current?.onExit).toBeTypeOf('function')

  await act(async () => {
    largeProps.current?.onExit()
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  expect(document.querySelector('[data-testid="mock-large-workspace"]')).toBeNull()
  expect(document.querySelector('[data-testid="root-error-boundary"]')).toBeNull()
  expect(document.querySelector('[data-testid="panel-error-boundary"]')).toBeNull()
  expect(document.querySelector('.app-shell')).not.toBeNull()
  expect(document.querySelector('[data-testid="header-missing-fonts-badge"]')).toBeNull()
  expect(closeLarge).not.toHaveBeenCalled()
})

test('#5359 large-document double-mounted App isolates menu sync, transition and root tokens', async () => {
  let dispatchCommand: ((name: DesktopCommand) => void) | undefined
  const ok = async (..._args: unknown[]) => ({ status: 'ok' as const })
  const setInterfaceMode = vi.fn(ok), setShortcutProfile = vi.fn(ok), setEditHistory = vi.fn(ok)
  const setSketchViewOptions = vi.fn(ok), setSketchSmartLayoutPause = vi.fn(ok)
  const setFigmaReviewVisibility = vi.fn(ok), setFigmaViewOptions = vi.fn(ok)
  const setWindowTitle = vi.fn(ok), setAppearance = vi.fn(ok)
  const openPendingImport = vi.fn(async () => ({
    status: 'ok' as const, kind: 'large' as const, displayName: 'Large source.sketch', large: LARGE_STATUS,
  }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1, renderPolicy: { cpuOnly: true }, openPendingImport,
      openPendingDocument: async () => ({ status: 'cancelled' as const }),
      acceptDocument: async () => ({ status: 'ok' as const }),
      onCommand: (cb: (name: DesktopCommand) => void) => { dispatchCommand = cb; return () => {} },
      onCloseRequested: () => () => {},
      setDirty: ok, readRecovery: async () => ({ status: 'cancelled' as const }),
      clearRecovery: ok, getSystemAppearance: async () => ({ status: 'ok' as const, shouldUseDarkColors: false, themeSource: 'dark' as const }),
      setAppearance, setWindowTitle, setInterfaceMode, setShortcutProfile, setEditHistory,
      setSketchViewOptions, setSketchSmartLayoutPause, setFigmaReviewVisibility, setFigmaViewOptions,
      largeDocument: { close: ok },
    } as unknown as DesktopBridge,
  })
  const sourceEditor = new Editor(blank('Large source'))
  const innerMount = document.createElement('div')
  const innerRoot = createRoot(innerMount)
  try {
    interfacePreference.set({ uiMode: 'figma', sketchAppearance: 'dark', interfaceScale: 1.25 })
    shortcutPreference.set('figma-like')
    await act(async () => {
      root.render(<App />)
      for (let i = 0; i < 30; i++) await Promise.resolve()
    })
    expect(document.documentElement.getAttribute('data-figma-appearance')).toBe('dark')
    await act(async () => {
      dispatchCommand!('openPending')
      for (let i = 0; i < 30; i++) await Promise.resolve()
    })
    expect(largeProps.current?.renderWorkbench).toBeTypeOf('function')
    const renderWorkbench = largeProps.current?.renderWorkbench
    if (!renderWorkbench) throw new Error('missing large workbench')
    const source: SourceWorkspace = {
      prepareExport: open => open(), editor: sourceEditor, ready: true, busy: false, locked: false, dirty: false,
      name: 'Large source.sketch', notice: '', error: '', canvas: { current: null }, navigation: <nav>Large pages</nav>,
      showLayers: true, warnings: [], dismissWarnings() {}, cancel() {}, save: async () => {}, exportFile: async () => {},
      leave: async () => {}, openFile: async () => {},
    }
    document.body.append(innerMount)
    await act(async () => {
      innerRoot.render(<>{renderWorkbench(source)}</>)
      for (let i = 0; i < 30; i++) await Promise.resolve()
    })
    expect(document.title).toContain('Large source.sketch')
    expect(document.documentElement.getAttribute('data-figma-appearance')).toBe('dark')
    expect(document.documentElement.getAttribute('data-interface-scale')).toBe('1.25')
    for (const spy of [setInterfaceMode, setShortcutProfile, setEditHistory, setSketchViewOptions, setSketchSmartLayoutPause, setFigmaReviewVisibility, setFigmaViewOptions, setWindowTitle, setAppearance]) spy.mockClear()

    await act(async () => { applyInterfaceLayout('sketch'); for (let i = 0; i < 30; i++) await Promise.resolve() })
    expect(setInterfaceMode).toHaveBeenCalledOnce()
    expect(setInterfaceMode.mock.calls[0]?.[0]).toBe('sketch')
    expect(document.querySelector('.editor-shell')?.getAttribute('data-layout-transition')).toBe('sketch')
    expect(document.documentElement.getAttribute('data-sketch-appearance')).toBe('dark')
    expect(document.documentElement.getAttribute('data-interface-scale')).toBe('1.25')

    setInterfaceMode.mockClear(); setWindowTitle.mockClear()
    await act(async () => {
      innerRoot.unmount()
      innerMount.remove()
      largeProps.current?.onExit()
      for (let i = 0; i < 30; i++) await Promise.resolve()
    })
    expect(document.documentElement.getAttribute('data-sketch-appearance')).toBe('dark')
    expect(document.documentElement.getAttribute('data-interface-scale')).toBe('1.25')
    expect(document.documentElement.style.getPropertyValue('--workspace-ui-scale')).toBe('1.25')
    expect(document.title).not.toContain('Large source.sketch')
    expect(setInterfaceMode).toHaveBeenCalled()
    expect(setInterfaceMode.mock.calls[0]?.[0]).toBe('sketch')
  } finally {
    await act(async () => innerRoot.unmount())
    innerMount.remove()
    sourceEditor.dispose()
    interfacePreference.reset()
    shortcutPreference.set('figma-like')
  }
})

test('#2825-3: LocalHome selecting an image via desktop openFileDialog displays ONE alert and ZERO cancel notice', async () => {
  const openFileDialog = vi.fn(async () => ({
    status: 'ok' as const,
    kind: 'image' as const,
    displayName: 'photo.png',
    bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      renderPolicy: { cpuOnly: true },
      openFileDialog,
      openDocument: async () => ({ status: 'cancelled' as const }),
      openPendingDocument: async () => ({ status: 'cancelled' as const }),
      acceptDocument: async () => ({ status: 'ok' as const }),
      onCommand: () => () => {},
      onCloseRequested: () => () => {},
      setDirty: async () => ({ status: 'ok' as const }),
      readRecovery: async () => ({ status: 'cancelled' as const }),
      clearRecovery: async () => ({ status: 'ok' as const }),
    } as unknown as DesktopBridge,
  })

  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })

  const openBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('打开设计文件'))!
  expect(openBtn).toBeDefined()
  await act(async () => {
    openBtn.click()
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  expect(openFileDialog).toHaveBeenCalledOnce()
  const alerts = [...document.querySelectorAll('.local-home [role="alert"]')]
  const cancelNotices = [...document.querySelectorAll('.local-home [role="status"]')].filter(el => el.textContent?.includes('取消'))
  expect(alerts).toHaveLength(1)
  expect(alerts[0].textContent).toContain('请先打开画布，再导入图片')
  expect(cancelNotices).toHaveLength(0)
})

test('#2825-1: fail-closed close of orphaned LargeDocumentHost session when two openPending large opens race concurrently', async () => {
  let dispatchCommand: ((name: DesktopCommand) => void) | undefined
  const closeLarge = vi.fn(async () => ({ status: 'ok' as const }))
  const SECOND_LARGE: { status: 'ok' } & LargeDocumentStatus = {
    ...LARGE_STATUS,
    owner: { documentId: 'doc-large-second', sessionEpoch: 2 },
    revision: 0,
    name: 'second-large.sketch',
  }
  let resolveSecond!: (value: { status: 'ok'; kind: 'large'; displayName: string; large: { status: 'ok' } & LargeDocumentStatus }) => void
  const secondPromise = new Promise<{ status: 'ok'; kind: 'large'; displayName: string; large: { status: 'ok' } & LargeDocumentStatus }>(r => { resolveSecond = r })
  const openPendingImport = vi.fn()
    // App polls the OS queue once on startup. There is no pending file yet.
    .mockResolvedValueOnce({ status: 'cancelled' as const })
    .mockResolvedValueOnce({
      status: 'ok' as const,
      kind: 'large' as const,
      displayName: 'huge-design.sketch',
      large: LARGE_STATUS,
    })
    .mockReturnValueOnce(secondPromise)
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      renderPolicy: { cpuOnly: true },
      openPendingImport,
      openPendingDocument: async () => ({ status: 'cancelled' as const }),
      acceptDocument: async () => ({ status: 'ok' as const }),
      onCommand: (cb: (name: DesktopCommand) => void) => { dispatchCommand = cb; return () => {} },
      onCloseRequested: () => () => {},
      setDirty: async () => ({ status: 'ok' as const }),
      readRecovery: async () => ({ status: 'cancelled' as const }),
      clearRecovery: async () => ({ status: 'ok' as const }),
      largeDocument: { close: closeLarge },
    } as unknown as DesktopBridge,
  })

  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  expect(openPendingImport).toHaveBeenCalledOnce()
  expect(largeMounts).not.toHaveBeenCalled()
  // Fire two openPending commands before the first finishes mounting LargeDocumentWorkspace.
  await act(async () => {
    dispatchCommand!('openPending')
    dispatchCommand!('openPending')
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  expect(document.querySelector('[data-testid="mock-large-workspace"]')?.textContent).toBe('huge-design.sketch')
  expect(openPendingImport).toHaveBeenCalledTimes(3)
  expect(closeLarge).not.toHaveBeenCalled()

  // When the racing second openPendingImport resolves with a second large session, App closes it fail-closed!
  await act(async () => {
    resolveSecond({
      status: 'ok',
      kind: 'large',
      displayName: 'second-large.sketch',
      large: SECOND_LARGE,
    })
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  expect(closeLarge).toHaveBeenCalledWith({ owner: SECOND_LARGE.owner, expectedRevision: 0 })
  expect(document.querySelector('[data-testid="mock-large-workspace"]')?.textContent).toBe('huge-design.sketch')
})
