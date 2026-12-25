// Mounted App regression tests for desktop autosave idle state (#2293) and
// opening a secondary peer window directly onto its target design canvas (#2315).
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import type { DesktopBridge, WorkspaceBridge, WorkspaceDocument, WorkspaceOpened } from './desktop'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM: BootstrapDom } = await import('jsdom')
  const initial = new BootstrapDom('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name as 'document'])
  return initial
})
bootstrapDom.window.close()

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

let dom: JSDOM
let mount: HTMLDivElement
let root: Root
let editor: Editor | undefined

function installDesktopBridge(options: { initialDocumentId: string | null; docs?: WorkspaceOpened[] }) {
  const rows = new Map<string, WorkspaceOpened>((options.docs ?? []).map(d => [d.id, d]))
  const receipts = new Map<string, WorkspaceDocument>()
  const ok = { status: 'ok' as const }
  const cancelled = { status: 'cancelled' as const }
  const workspace: WorkspaceBridge = {
    list: vi.fn(async () => ({ ...ok, documents: [...rows.values()] })),
    open: vi.fn(async ({ id }) =>
      rows.has(id)
        ? { ...ok, ...rows.get(id)! }
        : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' },
    ),
    head: vi.fn(async ({ id }) =>
      rows.has(id)
        ? { ...ok, ...rows.get(id)! }
        : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' },
    ),
    commit: vi.fn(async req => {
      if (receipts.has(req.mutationId)) return { ...ok, ...receipts.get(req.mutationId)! }
      const doc = JSON.parse(req.documentJson)
      const prior = rows.get(doc.id)
      const row: WorkspaceOpened = {
        id: doc.id,
        name: doc.name,
        revision: (prior?.revision ?? 0) + 1,
        hash: 'h-committed',
        updatedAt: Date.now(),
        deleted: false,
        documentJson: req.documentJson,
      }
      rows.set(doc.id, row)
      receipts.set(req.mutationId, row)
      return { ...ok, ...row }
    }),
    trash: vi.fn(async req => ({ ...ok, ...rows.get(req.id)!, deleted: req.deleted ?? true })),
    revisions: vi.fn(async ({ id }) => ({ ...ok, revisions: rows.has(id) ? [rows.get(id)!] : [] })),
    restore: vi.fn(async req => ({ ...ok, ...rows.get(req.id)!, revision: req.expectedRevision + 1 })),
  }
  const bridge: Partial<DesktopBridge> = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    workspace,
    live: {
      initial: vi.fn(async () => ({ ...ok, documentId: options.initialDocumentId, sessionId: 'sess-1' })),
      observe: vi.fn(async () => ({ ...ok, viewHash: 'vh-1', changed: false, peers: [], documents: [...rows.values()] })),
      openWindow: vi.fn(async () => ({ ...ok, windowId: 'win-next' })),
    },
    readRecovery: vi.fn(async () => cancelled),
    writeRecovery: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    setDirty: vi.fn(async () => {}),
    onCommand: vi.fn(() => () => {}),
    onCloseRequested: vi.fn(() => () => {}),
    respondToClose: vi.fn(async () => ({ accepted: true })),
  }
  ;(window as unknown as { coreDesktop?: DesktopBridge }).coreDesktop = bridge as DesktopBridge
  return { workspace, rows }
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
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
  editor = undefined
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
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function flushUi() {
  for (let i = 0; i < 12; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

test('brand-new blank design shows idle status instead of persistent 自动保存中… until edited (#2293)', async () => {
  installDesktopBridge({ initialDocumentId: null })
  await act(async () => { root.render(<App />) })
  await flushUi()

  // Click "New Design" on Home to enter a blank unsaved design.
  const newButton = mount.querySelector<HTMLButtonElement>('button[data-testid="home-new-design"]')
  expect(newButton).not.toBeNull()
  await act(async () => { newButton!.click() })
  await flushUi()

  expect(mount.querySelector('.local-home')).toBeNull()
  const statusEl = mount.querySelector('.save-status')
  const labelEl = mount.querySelector('.save-status-label')
  expect(statusEl).not.toBeNull()
  expect(labelEl?.textContent).toBe('编辑后自动保存')
  expect(labelEl?.textContent).not.toContain('自动保存中')
  expect(statusEl?.textContent).not.toContain('●')

  // English locale shows clean idle status too.
  await act(async () => { interfacePreference.set({ locale: 'en', uiMode: 'figma' }) })
  expect(mount.querySelector('.save-status-label')?.textContent).toBe('Autosaves on edit')

  // Switch back to zh-CN and make the first real edit -> transitions to autosaving status.
  await act(async () => { interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' }) })
  expect(editor).toBeDefined()
  await act(async () => {
    editor!.change('Add rect', doc => {
      const rect = node('rectangle', 30, 30, 80, 60)
      doc.nodes[rect.id] = rect
      doc.pages[0].children.push(rect.id)
    })
  })
  await flushUi()
  expect(mount.querySelector('.save-status-label')?.textContent).toBe('自动保存中…')
  expect(mount.querySelector('.save-status')?.textContent).toContain('●')
})

test('secondary peer window opens directly onto the target design canvas instead of Home (#2315)', async () => {
  const target = blank('Peer Target Canvas')
  const rect = node('rectangle', 40, 40, 120, 80)
  target.nodes[rect.id] = rect
  target.pages[0].children = [rect.id]
  installDesktopBridge({
    initialDocumentId: target.id,
    docs: [{
      id: target.id,
      name: target.name,
      revision: 2,
      hash: 'peer-hash',
      updatedAt: Date.now(),
      deleted: false,
      documentJson: JSON.stringify(target),
    }],
  })

  await act(async () => { root.render(<App />) })
  await flushUi()

  // Must NOT stop on Home; canvas is mounted directly with the target document.
  expect(mount.querySelector('.local-home')).toBeNull()
  expect(mount.querySelector('[data-testid="canvas"]')).not.toBeNull()
  expect(editor?.state.doc.id).toBe(target.id)
  expect(editor?.state.doc.name).toBe('Peer Target Canvas')
})
