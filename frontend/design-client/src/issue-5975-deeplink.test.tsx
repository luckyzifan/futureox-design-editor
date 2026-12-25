// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import type { DesktopBridge, WorkspaceBridge, WorkspaceDocument, WorkspaceOpened } from './desktop'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { installDom } from './test-dom'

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

let dom: ReturnType<typeof installDom>
let mount: HTMLDivElement
let root: Root
let editor: Editor | undefined
let onDeepLink: ((link: { documentId: string; nodeId?: string; pageId?: string }) => void) | undefined

function blankWithRect(name: string) {
  const doc = blank(name)
  const rect = node('rectangle', 100, 100, 200, 100)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}

function installDesktopBridge(options: {
  initialDocumentId?: string | null
  docs: WorkspaceOpened[]
  holdOpen?: (id: string) => Promise<void> | undefined
}) {
  const rows = new Map<string, WorkspaceDocument>(options.docs.map(({ documentJson: _json, ...doc }) => [doc.id, doc]))
  const opened = new Map<string, WorkspaceOpened>(options.docs.map(doc => [doc.id, doc]))
  const ok = { status: 'ok' as const }
  const cancelled = { status: 'cancelled' as const }
  const workspace: WorkspaceBridge = {
    list: vi.fn(async () => ({ ...ok, documents: [...rows.values()] })),
    open: vi.fn(async ({ id }) => {
      const hold = options.holdOpen?.(id)
      if (hold) await hold
      const found = opened.get(id)
      return found ? { ...ok, ...found } : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
    }),
    head: vi.fn(async ({ id }) => rows.has(id)
      ? { ...ok, ...rows.get(id)! }
      : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    commit: vi.fn(async request => {
      const document = JSON.parse(request.documentJson)
      const prior = rows.get(document.id)
      const row: WorkspaceOpened = {
        id: document.id, name: document.name, revision: (prior?.revision ?? 0) + 1,
        hash: 'h-committed', updatedAt: Date.now(), deleted: false, documentJson: request.documentJson,
      }
      rows.set(row.id, row); opened.set(row.id, row)
      return { ...ok, ...row }
    }),
    trash: vi.fn(async request => ({ ...ok, ...rows.get(request.id)!, deleted: request.deleted ?? true })),
    revisions: vi.fn(async ({ id }) => ({ ...ok, revisions: rows.has(id) ? [rows.get(id)!] : [] })),
    restore: vi.fn(async request => ({ ...ok, ...opened.get(request.id)!, revision: request.expectedRevision + 1 })),
  }
  const live = {
    initial: vi.fn(async () => ({ ...ok, documentId: options.initialDocumentId ?? null, sessionId: 'sess-1' })),
    observe: vi.fn(async () => ({ ...ok, viewHash: 'vh-1', changed: false, peers: [], documents: [...rows.values()] })),
    openWindow: vi.fn(async () => ({ ...ok, windowId: 'win-next' })),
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
    saveDocument: vi.fn(async () => ({ ...ok, handle: 'copy', displayName: 'copy.fd' })),
    acceptDocument: vi.fn(async () => ok),
    onCommand: vi.fn(() => () => {}),
    onCloseRequested: vi.fn(() => () => {}),
    respondToClose: vi.fn(async () => ({ accepted: true })),
    onDeepLink: vi.fn((listener: (link: { documentId: string; nodeId?: string; pageId?: string }) => void) => {
      onDeepLink = listener
      return () => { if (onDeepLink === listener) onDeepLink = undefined }
    }),
  }
  ;(window as unknown as { coreDesktop?: DesktopBridge }).coreDesktop = bridge as DesktopBridge
  return { bridge, works: workspace, rows }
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
  onDeepLink = undefined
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

async function waitFor(predicate: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (predicate()) return
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1)) })
  }
  expect(predicate()).toBe(true)
}

it('#5975 deep links from Home wait for the mounted canvas, navigate past focused inputs, and use the real viewport', async () => {
  const { doc, rect } = blankWithRect('Alpha linked')
  const docA: WorkspaceOpened = { id: doc.id, name: doc.name, revision: 1, hash: 'a', updatedAt: 1, deleted: false, documentJson: JSON.stringify(doc) }
  installDesktopBridge({ initialDocumentId: null, docs: [docA] })
  const notifications: string[] = []
  const notify = Editor.prototype.notify
  vi.spyOn(Editor.prototype, 'notify').mockImplementation(function (this: Editor, message, status) {
    notifications.push(String(message))
    return notify.call(this, message, status)
  })
  await act(async () => { root.render(<App />) })
  await flushUi()
  expect(onDeepLink).toBeTypeOf('function')
  const input = document.createElement('input')
  document.body.append(input)
  input.focus()
  expect(document.activeElement).toBe(input)

  await act(async () => { onDeepLink!({ documentId: doc.id, nodeId: rect.id }) })
  await waitFor(() => editor?.state.doc.id === doc.id && editor.state.selection.includes(rect.id))
  expect(document.activeElement).not.toBe(input)
  expect(editor!.state.view.zoom).toBeCloseTo(4.6, 6)
  expect(notifications.some(message => message.includes('未在本机文档库中找到'))).toBe(false)
})

it('#5975 rapid deep links serialize while a workspace open is busy instead of reporting a missing design', async () => {
  const alpha = blankWithRect('Alpha current')
  const beta = blankWithRect('Beta linked')
  const gamma = blankWithRect('Gamma linked')
  const docs: WorkspaceOpened[] = [alpha, beta, gamma].map(({ doc }, index) => ({
    id: doc.id, name: doc.name, revision: 1, hash: `h-${index}`, updatedAt: index + 1, deleted: false, documentJson: JSON.stringify(doc),
  }))
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  installDesktopBridge({
    initialDocumentId: alpha.doc.id,
    docs,
    holdOpen: id => id === beta.doc.id ? gate : undefined,
  })
  const selections: string[] = []
  const select = Editor.prototype.select
  vi.spyOn(Editor.prototype, 'select').mockImplementation(function (this: Editor, ids) {
    selections.push(...ids)
    return select.call(this, ids)
  })
  const notifications: string[] = []
  const notify = Editor.prototype.notify
  vi.spyOn(Editor.prototype, 'notify').mockImplementation(function (this: Editor, message, status) {
    notifications.push(String(message))
    return notify.call(this, message, status)
  })
  await act(async () => { root.render(<App />) })
  await flushUi()
  expect(editor!.state.doc.id).toBe(alpha.doc.id)
  selections.length = 0
  notifications.length = 0

  await act(async () => {
    onDeepLink!({ documentId: beta.doc.id, nodeId: beta.rect.id })
    onDeepLink!({ documentId: gamma.doc.id, nodeId: gamma.rect.id })
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  release()
  await waitFor(() => editor?.state.doc.id === gamma.doc.id && editor.state.selection.includes(gamma.rect.id))
  expect(selections.indexOf(beta.rect.id)).toBeGreaterThanOrEqual(0)
  expect(selections.indexOf(gamma.rect.id)).toBeGreaterThan(selections.indexOf(beta.rect.id))
  expect(notifications.some(message => message.includes('未在本机文档库中找到'))).toBe(false)
})
