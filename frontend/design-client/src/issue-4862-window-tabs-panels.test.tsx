import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import type { DesktopBridge, DesktopCommand, DesktopResult, WorkspaceBridge, WorkspaceDocument, WorkspaceOpened } from './desktop'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { installDom } from './test-dom'
import { readFileSync } from 'node:fs'
await import('./ExportFramesPdfDialog')
await import('./PrintDialog')
await import('./DocumentHistoryDialog')

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch!,
          pixelRatio: 1,
          managed: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: ReturnType<typeof installDom>
let mount: HTMLDivElement
let root: Root
let editor: Editor | undefined
let dispatchCommand: ((name: DesktopCommand) => void) | undefined
let dispatchMerge: ((request: { requestId: string }) => void) | undefined

function installDesktopBridge(options: { initialDocumentId?: string | null; docs?: WorkspaceOpened[] } = {}) {
  const rows = new Map<string, WorkspaceDocument>((options.docs ?? []).map(({ documentJson: _json, ...doc }) => [doc.id, doc]))
  const opened = new Map<string, WorkspaceOpened>((options.docs ?? []).map(doc => [doc.id, doc]))
  const receipts = new Map<string, WorkspaceDocument>()
  const ok = { status: 'ok' as const }
  const cancelled = { status: 'cancelled' as const }
  const workspace: WorkspaceBridge = {
    list: vi.fn(async () => ({ ...ok, documents: [...rows.values()] })),
    open: vi.fn(async ({ id }) => opened.has(id)
      ? { ...ok, ...opened.get(id)! }
      : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    head: vi.fn(async ({ id }) => rows.has(id)
      ? { ...ok, ...rows.get(id)! }
      : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    commit: vi.fn(async (req): Promise<DesktopResult<WorkspaceDocument>> => {
      if (receipts.has(req.mutationId)) return { ...ok, ...receipts.get(req.mutationId)! }
      const document = JSON.parse(req.documentJson)
      const prior = rows.get(document.id)
      const row: WorkspaceOpened = {
        id: document.id,
        name: document.name,
        revision: (prior?.revision ?? 0) + 1,
        hash: 'h-committed',
        updatedAt: Date.now(),
        deleted: false,
        documentJson: req.documentJson,
      }
      rows.set(row.id, row)
      opened.set(row.id, row)
      receipts.set(req.mutationId, row)
      return { ...ok, ...row }
    }),
    trash: vi.fn(async req => ({ ...ok, ...rows.get(req.id)!, deleted: req.deleted ?? true })),
    revisions: vi.fn(async ({ id }) => ({ ...ok, revisions: rows.has(id) ? [rows.get(id)!] : [] })),
    restore: vi.fn(async req => {
      const existing = opened.get(req.id)
      if (!existing) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
      return { ...ok, ...existing, revision: req.expectedRevision + 1 }
    }),
  }
  const live = {
    initial: vi.fn(async (): Promise<DesktopResult<{ documentId: string | null; sessionId: string }>> => ({ ...ok, documentId: options.initialDocumentId ?? null, sessionId: 'sess-1' })),
    observe: vi.fn(async (): Promise<DesktopResult<{ viewHash: string; changed: boolean; peers: never[]; documents: WorkspaceDocument[] }>> => ({ ...ok, viewHash: 'vh-1', changed: false, peers: [], documents: [...rows.values()] })),
    openWindow: vi.fn(async (_value: { id: string }): Promise<DesktopResult<{ windowId: string }>> => ({ ...ok, windowId: 'win-next' })),
    mergeAllWindows: vi.fn(async (): Promise<DesktopResult<{ documents: Array<{ id: string; name: string }> }>> => ({ ...ok, documents: [] })),
    respondMerge: vi.fn(async (_value: { requestId: string; ok: boolean; documents?: Array<{ id: string; name: string }> }): Promise<DesktopResult<{ accepted: boolean }>> => ({ ...ok, accepted: true })),
    onMergeRequest: vi.fn((listener: (request: { requestId: string }) => void) => {
      dispatchMerge = listener
      return () => { if (dispatchMerge === listener) dispatchMerge = undefined }
    }),
  }
  const bridge: Partial<DesktopBridge> = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    workspace,
    live,
    readRecovery: vi.fn(async () => cancelled),
    writeRecovery: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    setDirty: vi.fn(async () => {}),
    openDocument: vi.fn(async () => cancelled),
    saveDocument: vi.fn(async () => ({ ...ok, handle: 'fixture', displayName: 'fixture.fd' })),
    acceptDocument: vi.fn(async () => ok),
    onCommand: vi.fn((listener: (name: DesktopCommand) => void) => {
      dispatchCommand = listener
      return () => { if (dispatchCommand === listener) dispatchCommand = undefined }
    }),
    onCloseRequested: vi.fn(() => () => {}),
    respondToClose: vi.fn(async () => ({ accepted: true })),
  }
  ;(window as unknown as { coreDesktop?: DesktopBridge }).coreDesktop = bridge as DesktopBridge
  return { bridge, workspace, live, rows }
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage',
  ])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  const globals = globalThis as unknown as Record<string, unknown>
  globals.IS_REACT_ACT_ENVIRONMENT = true
  globals.devicePixelRatio = 1
  globals.CSS = { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) }
  globals.ResizeObserver = class { observe() {} disconnect() {} }
  globals.requestAnimationFrame = () => 1
  globals.cancelAnimationFrame = () => {}
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  editor = undefined
  dispatchCommand = undefined
  dispatchMerge = undefined
  const origSet = Editor.prototype.set
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    editor ??= this
    return origSet.call(this, patch)
  })
  const origLoad = Editor.prototype.load
  vi.spyOn(Editor.prototype, 'load').mockImplementation(function (this: Editor, ...args) {
    editor ??= this
    return origLoad.apply(this, args)
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  editor?.dispose()
  interfacePreference.reset()
  document.body.innerHTML = ''
  const globals = globalThis as unknown as Record<string, unknown>
  delete globals.IS_REACT_ACT_ENVIRONMENT
  delete globals.devicePixelRatio
  delete globals.CSS
  delete globals.ResizeObserver
  delete globals.requestAnimationFrame
  delete globals.cancelAnimationFrame
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function flushUi() {
  await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() })
}

async function waitForSelector(selector: string, present = true) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const found = document.querySelector(selector)
    if (Boolean(found) === present) return found
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  }
  expect(Boolean(document.querySelector(selector))).toBe(present)
  return document.querySelector(selector)
}

async function enterTwoDocs() {
  await act(async () => { root.render(<App />) })
  await flushUi()
  await act(async () => { mount.querySelector<HTMLButtonElement>('[data-testid="home-new-design"]')!.click() })
  await flushUi()
  expect(editor).toBeDefined()
  await act(async () => { editor!.change('Rename first', doc => { doc.name = 'Doc One' }) })
  await flushUi()
  await act(async () => dispatchCommand!('new'))
  await flushUi()
  await act(async () => { editor!.change('Rename second', doc => { doc.name = 'Doc Two' }) })
  await flushUi()
}

async function clickTab(name: string) {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('.workspace-tab [role="tab"]')]
    .find(button => button.textContent?.includes(name))
  expect(tab, `tab ${name}`).toBeTruthy()
  await act(async () => { tab!.click() })
  await flushUi()
}

test('#4862 document-scoped panels and dialogs close when switching tabs', async () => {
  installDesktopBridge()
  await enterTwoDocs()
  expect(editor!.state.doc.name).toBe('Doc Two')

  await act(async () => dispatchCommand!('export-all-assets'))
  await waitForSelector('.export-panel')
  await clickTab('Doc One')
  expect(editor!.state.doc.name).toBe('Doc One')
  expect(document.querySelector('.export-panel')).toBeNull()
  await clickTab('Doc Two')

  await act(async () => dispatchCommand!('export-frames-pdf'))
  await waitForSelector('.export-frames-pdf-dialog')
  await clickTab('Doc One')
  await waitForSelector('.export-frames-pdf-dialog', false)
  await clickTab('Doc Two')

  await act(async () => dispatchCommand!('print-document'))
  await waitForSelector('[data-testid="print-dialog"]')
  await clickTab('Doc One')
  await waitForSelector('[data-testid="print-dialog"]', false)
  await clickTab('Doc Two')

  await act(async () => dispatchCommand!('show-version-history'))
  await waitForSelector('[role="dialog"][aria-label="历史版本"]')
  await clickTab('Doc One')
  await waitForSelector('[role="dialog"][aria-label="历史版本"]', false)
  await clickTab('Doc Two')

  // AnimationPanel is lazy and very large; pin its session-generation key and
  // close-reset in the same document-scoped state contract.
  const appSource = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
  expect(appSource).toMatch(/setShowAnimation\(false\)[\s\S]{0,260}\}, \[editor\.sessionGeneration\]\)/)
  expect(appSource).toMatch(/key=\{`animation:\$\{editor\.sessionGeneration\}`\}/)
})

test('#4862 detach-tab-window saves, opens a peer window, and closes the source tab; failures keep it intact', async () => {
  const { live, workspace } = installDesktopBridge()
  await act(async () => { root.render(<App />) })
  await flushUi()
  await act(async () => { mount.querySelector<HTMLButtonElement>('[data-testid="home-new-design"]')!.click() })
  await flushUi()
  const id = editor!.state.doc.id
  await act(async () => dispatchCommand!('detach-tab-window'))
  await flushUi()
  expect(live.openWindow).toHaveBeenCalledWith({ id })
  expect(editor!.state.doc.id).not.toBe(id)
  expect(document.querySelectorAll('.workspace-tab')).toHaveLength(1)

  // A failed launch leaves the source document untouched.
  const nextId = editor!.state.doc.id
  vi.mocked(live.openWindow).mockResolvedValueOnce({ status: 'error', code: 'BUSY', message: 'busy now' })
  await act(async () => dispatchCommand!('detach-tab-window'))
  await flushUi()
  expect(editor!.state.doc.id).toBe(nextId)

  // A failed save never requests a new window and never closes the tab.
  vi.mocked(live.openWindow).mockClear()
  await act(async () => { editor!.change('Dirty rename', doc => { doc.name = 'Unsaved detach' }) })
  vi.mocked(workspace.commit).mockResolvedValueOnce({ status: 'error', code: 'WORKSPACE_WRITE_FAILED', message: 'write failed' })
  await act(async () => dispatchCommand!('detach-tab-window'))
  await flushUi()
  expect(live.openWindow).not.toHaveBeenCalled()
  expect(editor!.state.doc.id).toBe(nextId)
})

test('#6156 detach and merge window commands do nothing while a modal owns keyboard focus', async () => {
  const { live } = installDesktopBridge()
  await act(async () => { root.render(<App />) })
  await flushUi()
  await act(async () => { mount.querySelector<HTMLButtonElement>('[data-testid="home-new-design"]')!.click() })
  await flushUi()
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true')
  const input = document.createElement('input')
  dialog.append(input); document.body.append(dialog); input.focus()
  await act(async () => dispatchCommand!('detach-tab-window'))
  await flushUi()
  expect(live.openWindow).not.toHaveBeenCalled()
  await act(async () => dispatchCommand!('merge-all-windows'))
  await flushUi()
  expect(live.mergeAllWindows).not.toHaveBeenCalled()
})

test('#4862 merge-all-windows adds peer tabs and peer merge requests prepare saved tabs', async () => {
  const alpha = blank('Alpha')
  const rect = node('rectangle', 10, 10, 80, 40)
  alpha.nodes[rect.id] = rect
  alpha.pages[0].children = [rect.id]
  const beta = blank('Beta')
  const docA: WorkspaceOpened = { id: alpha.id, name: alpha.name, revision: 2, hash: 'a', updatedAt: 1, deleted: false, documentJson: JSON.stringify(alpha) }
  const docB: WorkspaceOpened = { id: beta.id, name: beta.name, revision: 1, hash: 'b', updatedAt: 2, deleted: false, documentJson: JSON.stringify(beta) }
  const { live } = installDesktopBridge({ initialDocumentId: alpha.id, docs: [docA, docB] })
  await act(async () => { root.render(<App />) })
  await flushUi()
  expect(editor!.state.doc.id).toBe(alpha.id)

  vi.mocked(live.mergeAllWindows).mockResolvedValueOnce({ status: 'ok', documents: [{ id: beta.id, name: 'Beta' }] })
  await act(async () => dispatchCommand!('merge-all-windows'))
  await flushUi()
  expect(vi.mocked(live.mergeAllWindows)).toHaveBeenCalledOnce()
  expect(editor!.state.doc.id).toBe(alpha.id)
  expect([...document.querySelectorAll('.workspace-tab [role="tab"]')].some(tab => tab.textContent?.includes('Beta'))).toBe(true)

  await act(async () => { editor!.change('Dirty merge', doc => { doc.name = 'Alpha saved' }) })
  await flushUi()
  await act(async () => dispatchMerge!({ requestId: 'req-merge-1' }))
  await flushUi()
  expect(live.respondMerge).toHaveBeenCalledWith({
    requestId: 'req-merge-1',
    ok: true,
    documents: expect.arrayContaining([{ id: alpha.id, name: 'Alpha saved' }, { id: beta.id, name: 'Beta' }]),
  })
})
