// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { requestCommandSearch } from './command-search-session'
import type { DesktopBridge, WorkspaceBridge, WorkspaceOpened } from './desktop'
import { Editor } from './engine'
import { userPages } from './fig-document'
import { interfacePreference } from './interface-preference'
import * as localStore from './local-store'
import { blank, node } from './model'
import * as startupPreview from './startup-preview'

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
let root: Root
let mount: HTMLElement
let capturedEditor: Editor | undefined

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  const win = dom.window as unknown as Record<string, unknown>
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : win[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) })
  ;(dom.window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1280 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set
  capturedEditor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    capturedEditor ??= this
    return set.call(this, patch)
  })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  capturedEditor?.dispose()
  capturedEditor = undefined
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('mounted App in Figma layout wires local futureox-design:// pageLink & deep-link navigation, exposes Save/Duplicate/Revert in File menu, shows disk conflict banner (never SQLite), and names inactive dirty tabs in DesktopLeaveDialog', async () => {
  const rows = new Map<string, WorkspaceOpened>()
  const store: WorkspaceBridge = {
    list: vi.fn(async () => ({ status: 'ok' as const, documents: [...rows.values()].filter(r => !r.deleted) })),
    open: vi.fn(async ({ id }) =>
      rows.has(id) && !rows.get(id)!.deleted
        ? { status: 'ok' as const, ...rows.get(id)! }
        : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    commit: vi.fn(async req => {
      const parsed = JSON.parse(req.documentJson)
      const prior = rows.get(parsed.id)
      const next: WorkspaceOpened = {
        id: parsed.id,
        name: parsed.name,
        revision: (prior?.revision || 0) + 1,
        hash: `h-${(prior?.revision || 0) + 1}`,
        updatedAt: Date.now(),
        deleted: false,
        documentJson: req.documentJson,
      }
      rows.set(parsed.id, next)
      return { status: 'ok' as const, ...next }
    }),
    trash: vi.fn(async req => ({ status: 'ok' as const, ...rows.get(req.id)!, deleted: true })),
    revisions: vi.fn(async ({ id }) => ({ status: 'ok' as const, revisions: rows.has(id) ? [rows.get(id)!] : [] })),
    restore: vi.fn(async req => ({ status: 'ok' as const, ...rows.get(req.id)!, revision: req.expectedRevision + 1 })),
  }

  const alphaDoc = blank('AlphaDisk')
  const alphaRect = node('rectangle', 10, 10, 50, 50)
  alphaDoc.nodes[alphaRect.id] = alphaRect
  alphaDoc.pages[0].children.push(alphaRect.id)

  const betaDoc = blank('BetaDisk')
  const openQueue = [
    { handle: 'h-alpha', displayName: 'alpha.fd', documentJson: JSON.stringify(alphaDoc) },
    { handle: 'h-beta', displayName: 'beta.fd', documentJson: JSON.stringify(betaDoc) },
  ]
  const clipboardWrites: string[] = []
  let onCommand: ((cmd: any) => void) | undefined
  let onDeepLink: ((link: { documentId: string; pageId?: string; nodeId?: string }) => void) | undefined
  const sourceSave = vi.fn(async () => ({ status: 'ok' as const, displayName: 'alpha.fd' }))

  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      renderPolicy: { cpuOnly: true },
      workspace: store,
      source: {
        save: sourceSave,
        open: vi.fn(async () => ({ status: 'ok' as const, handle: 'h-alpha-2', displayName: 'alpha.fd', documentJson: JSON.stringify(alphaDoc) })),
        reveal: vi.fn(async () => ({ status: 'ok' as const })),
      },
      clipboard: {
        read: vi.fn(async () => ({ status: 'ok' as const })),
        write: vi.fn(async (req: { text?: string }) => {
          if (req.text) clipboardWrites.push(req.text)
          return { status: 'ok' as const }
        }),
      },
      openDocument: vi.fn(async () => {
        const next = openQueue.shift()
        return next ? { status: 'ok' as const, ...next } : { status: 'cancelled' as const }
      }),
      openPendingDocument: vi.fn(async () => {
        const next = openQueue.shift()
        return next ? { status: 'ok' as const, ...next, pendingCount: 0 } : { status: 'cancelled' as const }
      }),
      acceptDocument: vi.fn(async () => ({ status: 'ok' as const })),
      releaseDocument: vi.fn(async () => ({ status: 'ok' as const })),
      saveDocument: vi.fn(async () => ({ status: 'ok' as const, handle: 'h-copy', displayName: 'copy.fd' })),
      clearRepresentedFile: vi.fn(async () => ({ status: 'ok' as const })),
      readRecovery: vi.fn(async () => ({ status: 'cancelled' as const })),
      writeRecovery: vi.fn(async () => ({ status: 'ok' as const })),
      clearRecovery: vi.fn(async () => ({ status: 'ok' as const })),
      setDirty: vi.fn(async () => {}),
      onCommand: (cb: (cmd: any) => void) => { onCommand = cb; return () => {} },
      onCloseRequested: () => () => {},
      respondToClose: vi.fn(async () => ({ accepted: true })),
      onDeepLink: (cb: (link: { documentId: string; pageId?: string; nodeId?: string }) => void) => {
        onDeepLink = cb
        return () => {}
      },
    } as unknown as DesktopBridge,
  })

  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
  // openPendingDocument automatically opened alpha.fd into the editor!
  expect(capturedEditor?.state.doc.name).toBe('AlphaDisk')

  // 1. Figma WorkspaceFileMenu exposes Save, Duplicate document, and Revert to Saved when editing disk-backed .fd!
  const fileMenuTrigger = document.querySelector<HTMLButtonElement>('[aria-label="文件菜单"]')!
  await act(async () => { fileMenuTrigger.click() })
  const menuButtons = [...document.querySelectorAll<HTMLButtonElement>('.file-menu button')].map(b => b.textContent?.trim() ?? '')
  expect(menuButtons.some(t => t.includes('保存设计文件'))).toBe(true)
  expect(menuButtons.some(t => t.includes('复制文档'))).toBe(true)
  expect(menuButtons.some(t => t.includes('恢复到上次保存'))).toBe(true)
  await act(async () => { fileMenuTrigger.click() })

  // 2. Add Page 2 in Figma layout, right-click Page 2 in PageList, copy local futureox-design:// link, and reopen via onDeepLink!
  await act(async () => {
    capturedEditor!.addPage()
    const pages = userPages(capturedEditor!.state.doc)
    capturedEditor!.switchPage(pages[0].id)
  })
  const [p1, p2] = userPages(capturedEditor!.state.doc)
  expect(capturedEditor!.state.page).toBe(p1.id)

  const p2Row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${p2.id}"]`)!
  await act(async () => {
    p2Row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
  })
  const copyLinkItem = document.querySelector<HTMLButtonElement>('.page-menu [data-page-menu-action="copy-link"]')!
  expect(copyLinkItem).not.toBeNull()
  expect(copyLinkItem.textContent).toBe('复制页面链接')
  await act(async () => { copyLinkItem.click() })
  expect(clipboardWrites).toEqual([`futureox-design://${alphaDoc.id}?page-id=${encodeURIComponent(p2.id)}`])

  // Triggering onDeepLink navigates directly to p2 locally!
  await act(async () => {
    onDeepLink!({ documentId: alphaDoc.id, pageId: p2.id })
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  expect(capturedEditor!.state.page).toBe(p2.id)

  // 3. External disk .fd modification CONFLICT shows disk conflict banner (never the SQLite newer-local-version banner).
  sourceSave.mockResolvedValueOnce({
    status: 'conflict',
    code: 'CONFLICT',
    message: 'External disk edit',
  } as any)
  await act(async () => {
    onCommand!('save')
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const conflictBanner = document.querySelector<HTMLElement>('.desktop-conflict[role="alert"]')!
  expect(conflictBanner).not.toBeNull()
  expect(conflictBanner.textContent).toContain('磁盘文件已被外部修改')
  expect(conflictBanner.textContent).toContain('另存为')
  expect(conflictBanner.textContent).toContain('从磁盘重新载入')
  expect(conflictBanner.textContent).not.toContain('本机库已有新版本')

  // 4. Open BetaDisk (leaving AlphaDisk dirty), then click Close on inactive AlphaDisk tab -> dialog names AlphaDisk, NOT BetaDisk!
  await act(async () => {
    onCommand!('openPending')
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  expect(capturedEditor!.state.doc.name).toBe('BetaDisk')

  const closeAlphaBtn = document.querySelector<HTMLButtonElement>('[aria-label="关闭文档 AlphaDisk"]')!
  expect(closeAlphaBtn).not.toBeNull()
  await act(async () => {
    closeAlphaBtn.click()
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  const leaveDialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!
  expect(leaveDialog).not.toBeNull()
  expect(leaveDialog.textContent).toContain('AlphaDisk')
  expect(leaveDialog.textContent).not.toContain('BetaDisk')
})

async function flushCloseFlowPromises(rounds = 16) {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

function createCloseFlowDesktopFixture() {
  const rows = new Map<string, WorkspaceOpened>()
  const store: WorkspaceBridge = {
    list: vi.fn(async () => ({ status: 'ok' as const, documents: [...rows.values()].filter(row => !row.deleted) })),
    open: vi.fn(async ({ id }) => rows.has(id) && !rows.get(id)!.deleted
      ? { status: 'ok' as const, ...rows.get(id)! }
      : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    commit: vi.fn(async request => {
      const parsed = JSON.parse(request.documentJson)
      const prior = rows.get(parsed.id)
      if ((prior?.revision ?? null) !== request.expectedRevision)
        return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'revision conflict' }
      const next: WorkspaceOpened = {
        id: parsed.id, name: parsed.name, revision: (prior?.revision || 0) + 1,
        hash: `h-${(prior?.revision || 0) + 1}`, updatedAt: (prior?.revision || 0) + 1,
        deleted: false, documentJson: request.documentJson,
      }
      rows.set(parsed.id, next)
      return { status: 'ok' as const, ...next }
    }),
    trash: vi.fn(async request => {
      const row = rows.get(request.id)!
      const next = { ...row, deleted: request.deleted ?? true }
      rows.set(request.id, next)
      return { status: 'ok' as const, ...next }
    }),
    revisions: vi.fn(async ({ id }) => ({ status: 'ok' as const, revisions: rows.has(id) ? [rows.get(id)!] : [] })),
    restore: vi.fn(async request => ({ status: 'ok' as const, ...rows.get(request.id)!, revision: request.expectedRevision + 1 })),
  }
  const alphaDoc = blank('AlphaDisk')
  const alphaJson = JSON.stringify(alphaDoc)
  let pendingAlpha = true
  const closeListeners = new Set<(request: { requestId: string; intent?: 'tab' }) => void>()
  const commandListeners = new Set<(command: string) => void>()
  const respondToClose = vi.fn(async () => ({ accepted: true }))
  const acknowledgeClose = vi.fn(async () => ({ accepted: true }))
  const source = {
    save: vi.fn(async () => ({ status: 'ok' as const, displayName: 'alpha.fd' })),
    open: vi.fn(async () => ({ status: 'ok' as const, handle: 'h-alpha', displayName: 'alpha.fd', documentJson: alphaJson })),
    reveal: vi.fn(async () => ({ status: 'ok' as const })),
  }
  const bridge = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    workspace: store,
    source,
    openDocument: vi.fn(async () => ({
      status: 'ok' as const, handle: 'h-alpha', displayName: 'alpha.fd', documentJson: alphaJson,
    })),
    openPendingDocument: vi.fn(async () => {
      if (!pendingAlpha) return { status: 'cancelled' as const }
      pendingAlpha = false
      return { status: 'ok' as const, handle: 'h-alpha', displayName: 'alpha.fd', documentJson: alphaJson, pendingCount: 0 }
    }),
    acceptDocument: vi.fn(async () => ({ status: 'ok' as const })),
    releaseDocument: vi.fn(async () => ({ status: 'ok' as const })),
    saveDocument: vi.fn(async () => ({ status: 'ok' as const, handle: 'h-copy', displayName: 'copy.fd' })),
    clearRepresentedFile: vi.fn(async () => ({ status: 'ok' as const })),
    readRecovery: vi.fn(async () => ({ status: 'cancelled' as const })),
    writeRecovery: vi.fn(async () => ({ status: 'ok' as const })),
    clearRecovery: vi.fn(async () => ({ status: 'ok' as const })),
    setDirty: vi.fn(async () => {}),
    onCommand: (callback: (command: string) => void) => { commandListeners.add(callback); return () => { commandListeners.delete(callback) } },
    onCloseRequested: (callback: (request: { requestId: string; intent?: 'tab' }) => void) => {
      closeListeners.add(callback); return () => { closeListeners.delete(callback) }
    },
    acknowledgeClose,
    respondToClose,
  } as unknown as DesktopBridge
  return {
    bridge, rows, alphaDoc, source, respondToClose, acknowledgeClose,
    triggerClose: (request: { requestId: string; intent?: 'tab' }) => { for (const listener of [...closeListeners]) listener(request) },
    triggerCommand: (command: string) => { for (const listener of [...commandListeners]) listener(command) },
  }
}

async function mountCloseFlowApp() {
  const fake = createCloseFlowDesktopFixture()
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: fake.bridge })
  await act(async () => {
    root.render(<App />)
    await flushCloseFlowPromises(24)
  })
  await vi.waitFor(() => expect(capturedEditor?.state.doc.name).toBe('AlphaDisk'))
  await vi.waitFor(() => expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull())
  return { ...fake, editor: capturedEditor! }
}

async function dirtyCloseFlowEditor(editor: Editor) {
  await act(async () => {
    editor.change('Dirty edit', draft => { draft.name = 'Dirty alpha' })
    await flushCloseFlowPromises(8)
  })
}

async function waitForCloseFlowLeaveDialog() {
  await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull())
  return document.querySelector<HTMLElement>('[role="alertdialog"]')!
}

function closeFlowDialogButton(dialog: HTMLElement, text: string) {
  return [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === text)!
}

it('#5974.1 command-search body portal yields to a top-level leave dialog without a mutual inert deadlock', async () => {
  const { editor, triggerClose, respondToClose } = await mountCloseFlowApp()
  await dirtyCloseFlowEditor(editor)
  await act(async () => {
    requestCommandSearch(document.querySelector('[data-testid="canvas"]'))
    await flushCloseFlowPromises(4)
  })
  expect(document.body.querySelector('.command-search-backdrop')).not.toBeNull()
  expect(mount.hasAttribute('inert')).toBe(true)

  await act(async () => {
    triggerClose({ requestId: 'close-1' })
    await flushCloseFlowPromises(20)
  })
  const dialog = await waitForCloseFlowLeaveDialog()
  const leaveBackdrop = document.body.querySelector<HTMLElement>('.modal-backdrop[data-desktop-dialog="true"]')!
  expect(leaveBackdrop).not.toBeNull()
  expect(leaveBackdrop.parentElement).toBe(document.body)
  expect(mount.contains(leaveBackdrop)).toBe(false)
  expect(document.body.querySelector('.command-search-backdrop')).toBeNull()
  expect(leaveBackdrop.closest('[inert]')).toBeNull()
  expect(leaveBackdrop.hasAttribute('inert')).toBe(false)
  expect(dialog.contains(document.activeElement)).toBe(true)

  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushCloseFlowPromises(8)
  })
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(respondToClose).toHaveBeenCalledWith({ allow: false, requestId: 'close-1' })
  expect(mount.hasAttribute('inert')).toBe(false)
})

it('#5974.2 a superseding tab close prompt cancels the old promise and leaves WorkspaceTabs usable', async () => {
  const { editor, triggerClose, respondToClose } = await mountCloseFlowApp()
  await dirtyCloseFlowEditor(editor)
  const closeTab = document.querySelector<HTMLButtonElement>('.workspace-tab-close')!
  expect(closeTab).not.toBeNull()
  await act(async () => {
    closeTab.click()
    await flushCloseFlowPromises(16)
  })
  await waitForCloseFlowLeaveDialog()

  await act(async () => {
    triggerClose({ requestId: 'window-2' })
    await flushCloseFlowPromises(24)
  })
  const dialog = await waitForCloseFlowLeaveDialog()
  await act(async () => {
    closeFlowDialogButton(dialog, '取消').click()
    await flushCloseFlowPromises(16)
  })
  await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull())
  expect(respondToClose).toHaveBeenCalledWith({ allow: false, requestId: 'window-2' })
  expect(document.querySelector<HTMLButtonElement>('.workspace-tab-close')!.disabled).toBe(false)
  expect(document.querySelector<HTMLButtonElement>('.workspace-tab-new')!.disabled).toBe(false)
  expect(editor.state.doc.name).toBe('Dirty alpha')
})

it('#5974.3 Cmd+W tab request superseded by window close settles the newest request on Don\'t Save', async () => {
  const { editor, triggerClose, respondToClose, acknowledgeClose } = await mountCloseFlowApp()
  await dirtyCloseFlowEditor(editor)
  await act(async () => {
    triggerClose({ requestId: 'tab-1', intent: 'tab' })
    await flushCloseFlowPromises(20)
  })
  const dialog = await waitForCloseFlowLeaveDialog()
  await act(async () => {
    triggerClose({ requestId: 'window-2' })
    await flushCloseFlowPromises(8)
  })
  await act(async () => {
    closeFlowDialogButton(dialog, '不保存').click()
    await flushCloseFlowPromises(20)
  })
  expect(respondToClose).toHaveBeenLastCalledWith({ allow: true, requestId: 'window-2' })
  expect(respondToClose).not.toHaveBeenCalledWith(expect.objectContaining({ requestId: 'tab-1' }))
  expect(acknowledgeClose).toHaveBeenCalledWith({ requestId: 'window-2', state: 'awaiting-user' })
})

it('#5974.4 native close-tab enters shared reopen history', async () => {
  const { editor, triggerClose, triggerCommand, respondToClose } = await mountCloseFlowApp()
  await act(async () => {
    triggerCommand('new')
    await flushCloseFlowPromises(24)
  })
  await vi.waitFor(() => expect(document.querySelectorAll('.workspace-tab').length).toBe(2))
  const closedId = editor.state.doc.id
  await act(async () => {
    triggerCommand('save')
    await flushCloseFlowPromises(24)
  })
  await act(async () => {
    triggerClose({ requestId: 'tab-native', intent: 'tab' })
    await flushCloseFlowPromises(24)
  })
  await vi.waitFor(() => expect(document.querySelectorAll('.workspace-tab').length).toBe(1))
  expect(respondToClose).toHaveBeenCalledWith({ allow: false, requestId: 'tab-native' })
  expect(editor.state.doc.id).not.toBe(closedId)

  await act(async () => {
    triggerCommand('reopen-closed-tab')
    await flushCloseFlowPromises(24)
  })
  await vi.waitFor(() => expect(document.querySelectorAll('.workspace-tab').length).toBe(2))
  expect(editor.state.doc.id).toBe(closedId)
})
