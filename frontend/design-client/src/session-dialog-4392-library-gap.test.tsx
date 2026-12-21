// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import type { DesktopBridge, DesktopCommand, WorkspaceBridge, WorkspaceOpened } from './desktop'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'

const fixture = vi.hoisted(() => ({
  missing: 'unsupported lossless conversion: Sketch instance requires an embedded symbol master: 6F0139C2-C417-4447-8E8B-5926F071C14F。这是缺失的外部库符号定义。修复：打开前定位并附上包含该 symbolID 的本地 .sketch 库。不会发明主组件。',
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

vi.mock('./persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./persistence')>()
  return {
    ...actual,
    readDesignFile: vi.fn(async () => { throw new Error(fixture.missing) }),
  }
});

vi.mock('./import-file-worker', () => ({
  preparedImportFormat: () => undefined,
  exportFdInWorker: vi.fn(),
  importSketchWithLibraries: vi.fn(),
  exportFigInWorker: vi.fn(),
  exportFigRelaxedInWorker: vi.fn(),
  exportSketchBakedInWorker: vi.fn(),
  exportSketchImageAppearanceInWorker: vi.fn(),
  exportSketchReportInWorker: vi.fn(),
  exportSketchInWorker: vi.fn(),
  importFileInWorker: vi.fn(),
  importPreparedDesignInWorker: vi.fn(),
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let bridge: DesktopBridge | undefined
let dispatchCommand: ((name: DesktopCommand) => void) | undefined
let editor: Editor | undefined
let restoreResizeObserver: unknown
let restoreRaf: unknown

function workspaceBridge() {
  const rows = new Map<string, WorkspaceOpened>()
  const ok = { status: 'ok' as const } as const
  const cancelled = { status: 'cancelled' as const } as const
  let commandListener: ((name: DesktopCommand) => void) | undefined
  const store: WorkspaceBridge = {
    list: vi.fn(async () => ({ ...ok, documents: [...rows.values()] })),
    open: vi.fn(async ({ id }) => rows.has(id) ? { ...ok, ...rows.get(id)! } : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    commit: vi.fn(async request => {
      const document = JSON.parse(request.documentJson)
      const prior = rows.get(document.id)
      const row: WorkspaceOpened = {
        id: document.id,
        name: document.name,
        revision: (prior?.revision ?? 0) + 1,
        hash: 'h',
        updatedAt: Date.now(),
        deleted: false,
        documentJson: request.documentJson,
      }
      rows.set(document.id, row)
      return { ...ok, ...row }
    }),
    trash: vi.fn(async request => ({ ...ok, ...rows.get(request.id)!, deleted: request.deleted ?? true })),
    revisions: vi.fn(async ({ id }) => ({ ...ok, revisions: rows.has(id) ? [rows.get(id)!] : [] })),
    restore: vi.fn(async request => ({ ...ok, ...rows.get(request.id)!, revision: request.expectedRevision + 1 })),
  }
  return {
    bridge: {
      version: 1,
      renderPolicy: { cpuOnly: true },
      workspace: store,
      readRecovery: vi.fn(async () => cancelled),
      writeRecovery: vi.fn(async () => ok),
      clearRecovery: vi.fn(async () => ok),
      setDirty: vi.fn(async () => {}),
      openDocument: vi.fn(async () => cancelled),
      openPendingDocument: vi.fn(async () => cancelled),
      saveDocument: vi.fn(async () => ({ ...ok, handle: 'fixture', displayName: 'fixture.fd' })),
      acceptDocument: vi.fn(async () => ok),
      onCommand: vi.fn((listener: (name: DesktopCommand) => void) => {
        commandListener = listener
        return () => { if (commandListener === listener) commandListener = undefined }
      }),
      onCloseRequested: vi.fn(() => () => {}),
      respondToClose: vi.fn(async () => ({ accepted: true })),
    } as unknown as DesktopBridge,
    command: (name: DesktopCommand) => commandListener?.(name),
  }
}

beforeEach(() => {
  interfacePreference.reset()
  shortcutPreference.reset()
  document.body.innerHTML = ''
  const win = window as unknown as {
    matchMedia?: (query: string) => MediaQueryList
    requestAnimationFrame?: (callback: FrameRequestCallback) => number
    cancelAnimationFrame?: (id: number) => void
  }
  win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList
  restoreResizeObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  class FakeResizeObserver { observe() {} disconnect() {} unobserve() {} }
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver
  restoreRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame
  win.requestAnimationFrame = (callback: FrameRequestCallback) => {
    callback(0)
    return 1
  }
  win.cancelAnimationFrame = () => {}
  ;(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = win.requestAnimationFrame
  const host = workspaceBridge()
  bridge = host.bridge
  dispatchCommand = host.command
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: bridge })
  editor = undefined
  const originalSet = Editor.prototype.set
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    editor ??= this
    return originalSet.call(this, patch)
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  dispatchCommand = undefined
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  if (restoreResizeObserver === undefined) delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  else (globalThis as { ResizeObserver?: unknown }).ResizeObserver = restoreResizeObserver
  if (restoreRaf === undefined) delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame
  else (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = restoreRaf
  interfacePreference.reset()
  shortcutPreference.reset()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

const flushUi = async () => {
  await act(async () => { for (let i = 0; i < 60; i++) await Promise.resolve() })
}

async function mountApp() {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<App />) })
  await flushUi()
  expect(document.querySelector('.local-home')).not.toBeNull()
}

async function dropSketch() {
  const home = document.querySelector<HTMLElement>('.local-home')!
  const file = new File(['not-a-real-sketch'], 'uswds-project.sketch', { type: 'application/octet-stream' })
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { files: [file], types: ['Files'] } })
  await act(async () => { home.dispatchEvent(event) })
  await flushUi()
}

const gapDialog = () => document.querySelector<HTMLElement>('.sketch-library-locate')

test('#4392 missing Sketch symbol dialog owns its error without duplicate toast and clears on language/mode/home/library changes', async () => {
  await mountApp()
  await dropSketch()
  expect(gapDialog()).not.toBeNull()
  // The modal summaries the error, so neither the global footer toast nor the
  // Home alert repeats the same failure behind it.
  const homeAlerts = [...document.querySelectorAll('.local-home [role="alert"]')]
  expect(homeAlerts).toHaveLength(0)
  const footerStatus = [...document.querySelectorAll('footer [role="status"]')].map(node => node.textContent ?? '')
  expect(footerStatus.some(text => text.includes('6F0139C2') || text.includes('缺失的外部库符号'))).toBe(false)

  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  await flushUi()
  expect(gapDialog()).toBeNull()

  await dropSketch()
  expect(gapDialog()).not.toBeNull()
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  await flushUi()
  expect(gapDialog()).toBeNull()

  await dropSketch()
  expect(gapDialog()).not.toBeNull()
  const continueButton = document.querySelector<HTMLButtonElement>('.local-home header button')!
  await act(async () => { continueButton.click() })
  await flushUi()
  expect(gapDialog()).toBeNull()

  await act(async () => { interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }) })
  await flushUi()
  expect(document.querySelector('.local-home')).toBeNull()
  // Canvas-context failures also clear when the local library opens.
  const shell = document.querySelector<HTMLElement>('.editor-shell')!
  const file = new File(['not-a-real-sketch'], 'uswds-project.sketch', { type: 'application/octet-stream' })
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { files: [file], types: ['Files'] } })
  await act(async () => { shell.dispatchEvent(event) })
  await flushUi()
  expect(gapDialog()).not.toBeNull()
  await act(async () => { document.querySelector<HTMLButtonElement>('.document-location')!.click() })
  await flushUi()
  expect(gapDialog()).toBeNull()
  expect(document.querySelector('.workspace-library')).not.toBeNull()
})

test('#4392 new design from a dirty local draft preserves the original tab without a leave dialog', async () => {
  await mountApp()
  const newButton = document.querySelector<HTMLButtonElement>('button[data-testid="home-new-design"]')!
  await act(async () => { newButton.click() })
  await flushUi()
  expect(editor).toBeDefined()
  const draftId = editor!.state.doc.id
  await act(async () => {
    editor!.change('Rename draft', draft => { draft.name = 'Dirty draft' })
  })
  await flushUi()
  await act(async () => { dispatchCommand?.('new') })
  await flushUi()
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(editor!.state.doc.id).not.toBe(draftId)
  let tabs = [...document.querySelectorAll<HTMLElement>('.workspace-tab')]
  expect(tabs.length).toBeGreaterThanOrEqual(2)
  const draftTab = tabs.find(tab => (tab.textContent ?? '').includes('Dirty draft'))!
  expect(draftTab).toBeDefined()

  // A canvas-context Sketch gap dialog is scoped to the originating tab and
  // clears when another tab becomes active.
  const shell = document.querySelector<HTMLElement>('.editor-shell')!
  const file = new File(['not-a-real-sketch'], 'uswds-project.sketch', { type: 'application/octet-stream' })
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { files: [file], types: ['Files'] } })
  await act(async () => { shell.dispatchEvent(event) })
  await flushUi()
  expect(gapDialog()).not.toBeNull()
  const activeDraftTab = [...document.querySelectorAll<HTMLElement>('.workspace-tab')]
    .find(tab => (tab.textContent ?? '').includes('Dirty draft'))!
  await act(async () => { activeDraftTab.querySelector<HTMLButtonElement>('[role="tab"]')!.click() })
  await flushUi()
  expect(gapDialog()).toBeNull()
  expect(editor!.state.doc.id).toBe(draftId)
  expect(editor!.state.doc.name).toBe('Dirty draft')
})
