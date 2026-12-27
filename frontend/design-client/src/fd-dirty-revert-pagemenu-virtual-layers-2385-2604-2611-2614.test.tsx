// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTOSAVE_IDLE_MS } from './buffered-autosave'
import { DesktopLeaveDialog } from './DesktopLeaveDialog'
import { DesktopSession, type DesktopStatus, type LeaveDecision, type LeaveReason } from './desktop-session'
import type { DesktopBridge, WorkspaceBridge, WorkspaceOpened } from './desktop'
import { Editor } from './engine'
import { userPages } from './fig-document'
import { fileMenuText } from './file-menu-messages'
import { interfacePreference } from './interface-preference'
import { Layers } from './Layers'
import { blank, node, type DesignDocument } from './model'
import { PageList } from './PageList'

const sessions: DesktopSession[] = []
const editors: Editor[] = []
let dom: JSDOM | null = null
let root: Root | null = null

function setupDom() {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  const win = dom.window as unknown as Record<string, unknown>
  class PolyfillPointerEvent extends (dom.window.MouseEvent as typeof MouseEvent) {
    readonly pointerId: number
    readonly pointerType: string
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 1
      this.pointerType = init.pointerType ?? 'mouse'
    }
  }
  win.PointerEvent ??= PolyfillPointerEvent
  win.requestAnimationFrame ??= ((cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0))
  win.cancelAnimationFrame ??= ((id: number) => clearTimeout(id))
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLDivElement',
    'HTMLInputElement', 'Node', 'Element', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent',
    'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : win[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const shell = document.createElement('main')
  shell.className = 'editor-shell'
  const mount = document.createElement('div')
  const canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  canvas.tabIndex = -1
  shell.append(mount, canvas)
  document.body.append(shell)
  root = createRoot(mount)
  return { dom, mount, canvas, root }
}

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount())
    root = null
  }
  sessions.splice(0).forEach(s => s.dispose())
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.reset()
  if (dom) {
    dom.window.close()
    dom = null
  }
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function makeWorkspaceStore() {
  const rows = new Map<string, WorkspaceOpened>()
  const store: WorkspaceBridge = {
    list: vi.fn(async () => ({ status: 'ok' as const, documents: [...rows.values()].filter(r => !r.deleted) })),
    open: vi.fn(async ({ id }) =>
      rows.has(id) && !rows.get(id)!.deleted
        ? { status: 'ok' as const, ...rows.get(id)! }
        : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    commit: vi.fn(async req => {
      const doc: DesignDocument = JSON.parse(req.documentJson)
      const prior = rows.get(doc.id)
      if ((prior?.revision ?? null) !== req.expectedRevision) {
        return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'revision mismatch' }
      }
      const next: WorkspaceOpened = {
        id: doc.id,
        name: doc.name,
        revision: (prior?.revision || 0) + 1,
        hash: `hash-${(prior?.revision || 0) + 1}`,
        updatedAt: Date.now(),
        deleted: false,
        documentJson: req.documentJson,
      }
      rows.set(doc.id, next)
      return { status: 'ok' as const, ...next }
    }),
    trash: vi.fn(async req => {
      const existing = rows.get(req.id)!
      const updated = { ...existing, deleted: req.deleted ?? true }
      rows.set(req.id, updated)
      return { status: 'ok' as const, ...updated }
    }),
    revisions: vi.fn(async ({ id }) => ({ status: 'ok' as const, revisions: rows.has(id) ? [rows.get(id)!] : [] })),
    restore: vi.fn(async req => ({ status: 'ok' as const, ...rows.get(req.id)!, revision: req.expectedRevision + 1 })),
  }
  return { store, rows }
}

function makeFdDocument(name: string, rectX = 20) {
  const doc = blank(name)
  const rect = node('rectangle', rectX, 30, 100, 80)
  rect.name = 'RectA'
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  return { doc, rectId: rect.id }
}

function createDesktopFixture(defaultDecision: LeaveDecision = 'discard') {
  const { store, rows } = makeWorkspaceStore()
  const diskFiles = new Map<string, { displayName: string; json: string }>()
  let fileListeners: Array<(access: { handle?: string; sourceKind?: string; readonly?: boolean; externalLock?: boolean; changed?: boolean }) => void> = []
  let openQueue: Array<{ handle: string; displayName: string; documentJson: string }> = []
  let pendingImports: Array<{ kind: 'import'; displayName: string; bytes: Uint8Array; pendingCount?: number }> = []
  const releasedHandles: Array<{ handle: string; forget?: boolean }> = []
  const leavePrompts: Array<{ reason: LeaveReason; targetName?: string }> = []
  const statuses: DesktopStatus[] = []

  const source: NonNullable<DesktopBridge['source']> = {
    save: vi.fn(async req => {
      const entry = diskFiles.get(req.handle)
      if (!entry) return { status: 'error' as const, code: 'UNKNOWN_HANDLE', message: 'Unknown file handle' }
      if ('documentJson' in req && typeof req.documentJson === 'string') {
        entry.json = req.documentJson
      }
      return { status: 'ok' as const, displayName: entry.displayName }
    }),
    open: vi.fn(async ({ handle }) => {
      const entry = diskFiles.get(handle)
      if (!entry) return { status: 'error' as const, code: 'UNKNOWN_HANDLE', message: 'Unknown file handle' }
      const freshHandle = `${handle}-reopened`
      diskFiles.set(freshHandle, { ...entry })
      return { status: 'ok' as const, handle: freshHandle, displayName: entry.displayName, documentJson: entry.json }
    }),
    reveal: vi.fn(async () => ({ status: 'ok' as const })),
  }

  const bridge = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    workspace: store,
    source,
    openDocument: vi.fn(async () => {
      const next = openQueue.shift()
      if (!next) return { status: 'cancelled' as const }
      return { status: 'ok' as const, ...next }
    }),
    openPendingDocument: vi.fn(async () => {
      const next = openQueue.shift()
      if (!next) return { status: 'cancelled' as const }
      return { status: 'ok' as const, ...next, pendingCount: openQueue.length + pendingImports.length }
    }),
    openPendingImport: vi.fn(async () => {
      const next = pendingImports.shift()
      if (!next) return { status: 'cancelled' as const }
      return { status: 'ok' as const, ...next, pendingCount: openQueue.length + pendingImports.length }
    }),
    acceptDocument: vi.fn(async () => ({ status: 'ok' as const })),
    reloadDocument: vi.fn(async ({ handle }: { handle: string }) => {
      const entry = diskFiles.get(handle)
      if (!entry) return { status: 'error' as const, code: 'UNKNOWN_HANDLE', message: 'Unknown file handle' }
      return { status: 'ok' as const, handle, displayName: entry.displayName, documentJson: entry.json }
    }),
    releaseDocument: vi.fn(async (req: { handle: string; forget?: boolean }) => {
      releasedHandles.push(req)
      return { status: 'ok' as const }
    }),
    onFileAccess: (cb: (access: { handle?: string; sourceKind?: string; changed?: boolean }) => void) => {
      fileListeners.push(cb)
      return () => { fileListeners = fileListeners.filter(item => item !== cb) }
    },
    saveDocument: vi.fn(async (req: { handle?: string; documentJson: string; saveAs?: boolean }) => {
      const handle = req.saveAs || !req.handle ? `save-as-${diskFiles.size + 1}` : req.handle
      const displayName = req.saveAs ? 'draft-save-as.fd' : 'saved.fd'
      diskFiles.set(handle, { displayName, json: req.documentJson })
      return { status: 'ok' as const, handle, displayName }
    }),
    clearRepresentedFile: vi.fn(async () => ({ status: 'ok' as const })),
    readRecovery: vi.fn(async () => ({ status: 'cancelled' as const })),
    writeRecovery: vi.fn(async () => ({ status: 'ok' as const })),
    clearRecovery: vi.fn(async () => ({ status: 'ok' as const })),
    setDirty: vi.fn(async () => {}),
  } as unknown as DesktopBridge

  const editor = new Editor(blank())
  editors.push(editor)
  let session!: DesktopSession
  const confirm = vi.fn(async (reason: LeaveReason) => {
    leavePrompts.push({ reason, targetName: session.pendingLeaveDocumentName })
    return defaultDecision
  })
  session = new DesktopSession(bridge, editor, confirm, status => { statuses.push(status) })
  sessions.push(session)

  const stageDiskFd = (handle: string, displayName: string, doc: DesignDocument) => {
    const json = JSON.stringify(doc)
    diskFiles.set(handle, { displayName, json })
    openQueue.push({ handle, displayName, documentJson: json })
  }

  return {
    session,
    editor,
    bridge,
    store,
    rows,
    source,
    diskFiles,
    confirm,
    leavePrompts,
    statuses,
    releasedHandles,
    stageDiskFd,
    queuePendingImport: (displayName: string, bytes = new Uint8Array([1, 2, 3])) => {
      pendingImports.push({ kind: 'import', displayName, bytes })
    },
    emitFileAccess: (access: { handle?: string; sourceKind?: string; changed?: boolean }) => {
      fileListeners.forEach(cb => cb(access))
    },
  }
}

describe('#2604: .fd save & dirty state across tab switches, inactive tab close, Save As, and 3s SQLite autosave', () => {
  it('preserves sourceDirty across tab switches and clears sourceDirty when Undo returns to disk bytes', async () => {
    vi.useFakeTimers()
    const f = createDesktopFixture('cancel')
    await f.session.start()

    const d1 = makeFdDocument('DocOne', 20)
    const d2 = makeFdDocument('DocTwo', 50)
    f.stageDiskFd('handle-1', 'doc1.fd', d1.doc)
    f.stageDiskFd('handle-2', 'doc2.fd', d2.doc)

    expect(await f.session.open()).toBe(true)
    expect(f.editor.state.doc.id).toBe(d1.doc.id)
    expect(f.session.sourceDirty).toBe(false)

    // Move RectA +10px without pressing Cmd+S.
    f.editor.change('Move RectA', draft => { draft.nodes[d1.rectId].transform[4] = 30 })
    expect(f.session.sourceDirty).toBe(true)
    expect(f.bridge.setDirty).toHaveBeenLastCalledWith(true)

    // Let 3s SQLite autosave run: macOS edited dot (setDirty) MUST remain true while disk .fd is unsaved!
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 1200)
    expect(f.session.dirty).toBe(false)
    expect(f.session.sourceDirty).toBe(true)
    expect(f.bridge.setDirty).toHaveBeenLastCalledWith(true)
    expect(JSON.parse(f.diskFiles.get('handle-1')!.json).nodes[d1.rectId].transform[4]).toBe(20)

    // Open doc2.fd and switch back to doc1.fd: sourceDirty MUST survive tab switches!
    expect(await f.session.open()).toBe(true)
    expect(f.editor.state.doc.id).toBe(d2.doc.id)
    expect(f.session.sourceDirty).toBe(false)

    expect(await f.session.openWorkspace(d1.doc.id)).toBe(true)
    expect(f.editor.state.doc.id).toBe(d1.doc.id)
    expect(f.session.sourceDirty).toBe(true)
    expect(f.session.status.sourceDirty).toBe(true)
    expect(f.bridge.setDirty).toHaveBeenLastCalledWith(true)

    // Attempting to close doc1.fd after switching back MUST prompt leave confirmation.
    expect(await f.session.closeWorkspaceTab(d1.doc.id)).toBe(false)
    expect(f.confirm).toHaveBeenCalledWith('tab')

    // Undo back to x = 20 (exact disk bytes) MUST clear sourceDirty immediately,
    // and once SQLite autosaves the undone working copy, macOS edited dot clears and tab closes without prompt!
    f.confirm.mockClear()
    f.editor.undo()
    await vi.advanceTimersByTimeAsync(50)
    expect(f.editor.state.doc.nodes[d1.rectId].transform[4]).toBe(20)
    expect(f.session.sourceDirty).toBe(false)
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 200)
    expect(f.bridge.setDirty).toHaveBeenLastCalledWith(false)
    expect(await f.session.closeWorkspaceTab(d1.doc.id)).toBe(true)
    expect(f.confirm).not.toHaveBeenCalled()
  })

  it('prompts with the inactive tab name when closing an inactive dirty tab and writes its snapshot to disk on Save', async () => {
    const f = createDesktopFixture('cancel')
    await f.session.start()

    const d1 = makeFdDocument('AlphaDisk', 10)
    const d2 = makeFdDocument('BetaDisk', 90)
    f.stageDiskFd('handle-alpha', 'alpha.fd', d1.doc)
    f.stageDiskFd('handle-beta', 'beta.fd', d2.doc)

    expect(await f.session.open()).toBe(true)
    f.editor.change('Move Alpha Rect', draft => { draft.nodes[d1.rectId].transform[4] = 75 })
    expect(await f.session.open()).toBe(true)
    expect(f.editor.state.doc.name).toBe('BetaDisk')

    // Cancel keeps inactive AlphaDisk open.
    f.leavePrompts.length = 0
    expect(await f.session.closeWorkspaceTab(d1.doc.id)).toBe(false)
    expect(f.leavePrompts).toEqual([{ reason: 'tab', targetName: 'AlphaDisk' }])
    expect(f.session.tabsSnapshot().some(t => t.id === d1.doc.id)).toBe(true)

    // Save writes AlphaDisk's working copy (x = 75, NOT BetaDisk!) to alpha.fd, releases its grant, and closes the tab.
    f.confirm.mockResolvedValueOnce('save')
    expect(await f.session.closeWorkspaceTab(d1.doc.id)).toBe(true)
    expect(f.source.save).toHaveBeenCalledTimes(1)
    expect(f.source.save).toHaveBeenCalledWith(expect.objectContaining({ handle: 'handle-alpha' }))
    expect(JSON.parse(f.diskFiles.get('handle-alpha')!.json).nodes[d1.rectId].transform[4]).toBe(75)
    expect(f.editor.state.doc.name).toBe('BetaDisk')
    expect(f.session.tabsSnapshot().some(t => t.id === d1.doc.id)).toBe(false)
    expect(f.releasedHandles).toContainEqual({ handle: 'handle-alpha', forget: true })
  })

  it('trashes an inactive unsaved blank draft when discarded and saves without false prompt after Save As on a new design', async () => {
    const f = createDesktopFixture('discard')
    await f.session.start()

    // 1. New blank design -> draw rectangle -> Save As (.fd) -> close immediately without any false save prompt or draft trash!
    expect(await f.session.replace(blank())).toBe(true)
    const savedDraftId = f.editor.state.doc.id
    const rect = node('rectangle', 12, 24, 60, 40)
    f.editor.change('Add rect', draft => {
      draft.nodes[rect.id] = rect
      draft.pages[0].children.push(rect.id)
    })
    expect(await f.session.save(true)).toBe(true)
    expect(f.session.dirty).toBe(false)
    expect(f.session.sourceDirty).toBe(false)
    expect(f.bridge.setDirty).toHaveBeenLastCalledWith(false)

    f.confirm.mockClear()
    expect(await f.session.closeWorkspaceTab(savedDraftId)).toBe(true)
    expect(f.confirm).not.toHaveBeenCalled()
    expect(f.store.trash).not.toHaveBeenCalled()

    // 2. Inactive unsaved draft closed with Don't Save removes its working copy row from SQLite.
    const keepDoc = blank('Active Keep')
    f.rows.set(keepDoc.id, {
      id: keepDoc.id,
      name: keepDoc.name,
      revision: 1,
      hash: 'keep-hash',
      updatedAt: 1,
      deleted: false,
      documentJson: JSON.stringify(keepDoc),
    })
    expect(await f.session.replace(blank())).toBe(true)
    const throwawayId = f.editor.state.doc.id
    f.editor.change('Edit throwaway', draft => { draft.name = 'Throwaway Draft' })
    // Switch tabs to Active Keep (ordinary tab navigation flushes Throwaway Draft without discarding it).
    expect(await f.session.openWorkspace(keepDoc.id)).toBe(true)
    expect(f.session.tabsSnapshot().some(t => t.id === throwawayId)).toBe(true)

    f.confirm.mockClear()
    f.confirm.mockResolvedValueOnce('discard')
    expect(await f.session.closeWorkspaceTab(throwawayId)).toBe(true)
    expect(f.confirm).toHaveBeenCalledWith('tab')
    expect(f.store.trash).toHaveBeenCalledWith(expect.objectContaining({ id: throwawayId, deleted: true }))
  })
})

describe('#2611: destructive Revert to Saved dialog, disk conflict vs SQLite conflict, file watcher across tabs, and startup openPendingImport', () => {
  it('renders a dedicated destructive Revert / Cancel dialog without a Save button that could overwrite disk .fd', async () => {
    setupDom()
    const decisions: LeaveDecision[] = []
    interfacePreference.set({ locale: 'zh-CN' })
    await act(async () => {
      root!.render(<DesktopLeaveDialog name="revert-disk-test.fd" reason="revert" onDecision={d => decisions.push(d)} />)
    })
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(dialog.querySelector('h2')?.textContent).toBe('恢复到上次保存？')
    expect(dialog.querySelector('p')?.textContent).toContain('放弃')
    expect(dialog.querySelector('p')?.textContent).not.toContain('可以先保存')
    const buttons = [...dialog.querySelectorAll('button')]
    expect(buttons.map(b => b.textContent)).toEqual(['取消', '恢复'])
    const revertBtn = buttons[1]
    expect(revertBtn.classList.contains('danger')).toBe(true)
    expect(revertBtn.getAttribute('data-destructive')).toBe('true')
    await act(async () => { revertBtn.click() })
    expect(decisions).toEqual(['discard'])

    // English locale check
    interfacePreference.set({ locale: 'en' })
    await act(async () => {
      root!.render(<DesktopLeaveDialog name="revert-disk-test.fd" reason="revert" onDecision={d => decisions.push(d)} />)
    })
    expect(dialog.querySelector('h2')?.textContent).toBe('Revert to Saved?')
    expect([...dialog.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Cancel', 'Revert'])
  })

  it('distinguishes external disk .fd CONFLICT from SQLite workspace conflict, tracks inactive tab external changes, and drains pending .sketch/.fig imports', async () => {
    const f = createDesktopFixture('discard')
    const delegatedImports: string[] = []
    f.queuePendingImport('finder-opened.sketch')
    await f.session.start(undefined, {
      deferLatest: true,
      onPendingDelegated: async payload => {
        delegatedImports.push(payload.displayName)
        return true
      },
    })
    expect(delegatedImports).toEqual(['finder-opened.sketch'])

    const d1 = makeFdDocument('ConflictDoc', 10)
    const d2 = makeFdDocument('SecondDoc', 20)
    f.stageDiskFd('h-conflict', 'conflict.fd', d1.doc)
    f.stageDiskFd('h-second', 'second.fd', d2.doc)

    expect(await f.session.open()).toBe(true)
    f.editor.change('Local edit', draft => { draft.nodes[d1.rectId].transform[4] = 120 })
    vi.mocked(f.source.save).mockResolvedValueOnce({
      status: 'conflict',
      code: 'CONFLICT',
      message: 'SHA-256 mismatch on conflict.fd',
    })
    expect(await f.session.save()).toBe(false)
    expect(f.session.status.conflict).toBe(true)
    expect(f.session.status.conflictSource).toBe('source')

    // Switch to SecondDoc while external watcher reports conflict.fd changed on disk; switching back preserves externalChange!
    expect(await f.session.open()).toBe(true)
    f.emitFileAccess({ handle: 'h-conflict', sourceKind: 'portable', changed: true })
    expect(f.session.status.externalChange).toBe(false)
    expect(await f.session.openWorkspace(d1.doc.id)).toBe(true)
    expect(f.session.status.externalChange).toBe(true)

    // Save As clears both conflict and externalChange flags cleanly.
    expect(await f.session.save(true)).toBe(true)
    expect(f.session.status.externalChange).toBe(false)
    expect(f.session.status.conflict).toBe(false)

    // Confirm Figma fileMenuText exposes Save, Duplicate document, and Revert to Saved in both locales.
    expect(fileMenuText['zh-CN'].revertToSaved).toBe('恢复到上次保存')
    expect(fileMenuText.en.revertToSaved).toBe('Revert to Saved')
    expect(fileMenuText.en.duplicateDocument).toBe('Duplicate document')
  })
})

describe('#2385: dual-layout Page context & ... menu parity, local futureox-design:// page link, single-undo Move to top, and End -> Esc focus restoration', () => {
  it('constructs position-aware Figma menus across 1/3 pages (first, middle, last), copies local futureox-design:// links, and restores focus on End + Esc', async () => {
    setupDom()
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const copied: string[] = []
    vi.stubGlobal('navigator', {
      ...window.navigator,
      clipboard: { writeText: vi.fn(async (text: string) => { copied.push(text) }) },
    })

    const doc = blank('ThreePageFigma')
    const editor = new Editor(doc)
    editors.push(editor)

    let persistedCalls = 0
    const localPageLink = (page: { id: string; name: string; children: string[] }) =>
      `futureox-design://${editor.state.doc.id}?page-id=${encodeURIComponent(page.id)}`

    // 1. Single-page Figma menu
    await act(async () => {
      root!.render(<PageList editor={editor} onRename={() => {}} defaultExpanded pageLink={localPageLink} onCopyPageLink={() => { persistedCalls++ }} />)
    })
    const singlePage = userPages(editor.state.doc)[0]
    const singleRowBtn = document.querySelector<HTMLButtonElement>(`[data-layer-drop-page="${singlePage.id}"] button.page`)!
    await act(async () => {
      singleRowBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
    })
    let menu = document.querySelector<HTMLElement>('.page-menu')!
    expect([...menu.querySelectorAll('[role="menuitem"]')].map(i => i.textContent)).toEqual([
      'Copy link to page', 'Rename page', 'Duplicate page', 'Add divider', 'Export page…', 'Delete page',
    ])
    expect(menu.querySelector<HTMLButtonElement>('[data-page-menu-action="delete"]')!.disabled).toBe(true)
    expect(menu.querySelector<HTMLButtonElement>('[data-page-menu-action="export-page"]')?.disabled).toBe(true)
    expect(menu.querySelector<HTMLButtonElement>('[data-page-menu-action="add-divider"]')?.disabled).toBe(false)
    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.page-menu')).toBeNull()
    expect(document.activeElement).toBe(singleRowBtn)

    // 2. Three-page Figma menu: first, middle, and last page (via both right-click and ... button)
    editor.addPage()
    editor.addPage()
    const [p1, p2, p3] = userPages(editor.state.doc)
    editor.switchPage(p1.id)
    await act(async () => {
      root!.render(<PageList editor={editor} onRename={() => {}} defaultExpanded pageLink={localPageLink} onCopyPageLink={() => { persistedCalls++ }} />)
    })

    // First page
    const row1 = document.querySelector<HTMLElement>(`[data-layer-drop-page="${p1.id}"]`)!
    await act(async () => { row1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })) })
    menu = document.querySelector<HTMLElement>('.page-menu')!
    expect([...menu.querySelectorAll('[role="menuitem"]')].map(i => i.textContent)).toEqual([
      'Copy link to page', 'Rename page', 'Duplicate page', 'Add divider', 'Export page…', 'Move down', 'Delete page',
    ])

    // Copy link to page -> strictly local futureox-design:// URL, NEVER https://
    await act(async () => {
      menu.querySelector<HTMLButtonElement>('[data-page-menu-action="copy-link"]')!.click()
    })
    expect(persistedCalls).toBe(1)
    expect(copied).toHaveLength(1)
    expect(copied[0]).toBe(`futureox-design://${editor.state.doc.id}?page-id=${encodeURIComponent(p1.id)}`)
    expect(copied[0].startsWith('futureox-design://')).toBe(true)
    expect(copied[0]).not.toMatch(/^https?:\/\//i)

    // Middle page via Shift+F10 keyboard menu + End -> Escape returns focus to the page button
    const row2Btn = document.querySelector<HTMLButtonElement>(`[data-layer-drop-page="${p2.id}"] button.page`)!
    await act(async () => {
      row2Btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    })
    menu = document.querySelector<HTMLElement>('.page-menu')!
    expect([...menu.querySelectorAll('[role="menuitem"]')].map(i => i.textContent)).toEqual([
      'Copy link to page', 'Rename page', 'Duplicate page', 'Add divider', 'Export page…', 'Move up', 'Move down', 'Delete page',
    ])
    expect(menu.querySelectorAll('[role="separator"]').length).toBeGreaterThanOrEqual(2)
    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(menu.querySelector('[data-page-menu-action="delete"]'))
    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.page-menu')).toBeNull()
    expect(document.activeElement).toBe(row2Btn)

    // Last page (non-active while p1 is active): Move down is replaced by Move to top, moves only p3, and single Undo restores order!
    const beforeOrder = userPages(editor.state.doc).map(p => p.id)
    const row3 = document.querySelector<HTMLElement>(`[data-layer-drop-page="${p3.id}"]`)!
    await act(async () => { row3.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })) })
    menu = document.querySelector<HTMLElement>('.page-menu')!
    expect([...menu.querySelectorAll('[role="menuitem"]')].map(i => i.textContent)).toEqual([
      'Copy link to page', 'Rename page', 'Duplicate page', 'Add divider', 'Export page…', 'Move up', 'Move to top', 'Delete page',
    ])
    await act(async () => {
      menu.querySelector<HTMLButtonElement>('[data-page-menu-action="move-to-top"]')!.click()
    })
    expect(userPages(editor.state.doc).map(p => p.id)).toEqual([p3.id, p1.id, p2.id])
    expect(editor.state.page).toBe(p1.id)
    await act(async () => { editor.undo() })
    expect(userPages(editor.state.doc).map(p => p.id)).toEqual(beforeOrder)
  })

  it('shows Duplicate and Rename with icons on Sketch single-page documents across right-click and Shift+F10, and restores focus on End + Esc', async () => {
    setupDom()
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const editor = new Editor(blank('SketchPages'))
    editors.push(editor)

    await act(async () => {
      root!.render(<PageList editor={editor} onRename={() => {}} />)
    })
    const onlyPage = userPages(editor.state.doc)[0]
    const pageBtn = document.querySelector<HTMLButtonElement>(`[data-layer-drop-page="${onlyPage.id}"] button.page`)!
    expect(document.querySelector(`[data-layer-drop-page="${onlyPage.id}"] button.page-options`)).toBeNull()

    // Right-click on single-page Sketch document
    await act(async () => {
      pageBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
    })
    let menu = document.querySelector<HTMLElement>('.page-menu')!
    expect([...menu.querySelectorAll('[role="menuitem"]')].map(i => i.textContent)).toEqual(['复制页面', '重命名页面'])
    expect(menu.querySelectorAll('[role="menuitem"] svg')).toHaveLength(2)
    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(pageBtn)

    // Shift+F10 keyboard context menu on single-page Sketch document
    await act(async () => {
      pageBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    })
    menu = document.querySelector<HTMLElement>('.page-menu')!
    expect([...menu.querySelectorAll('[role="menuitem"]')].map(i => i.textContent)).toEqual(['复制页面', '重命名页面'])
    expect(menu.querySelectorAll('[role="menuitem"] svg')).toHaveLength(2)
    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(pageBtn)
  })
})

describe('#2614: 3,060-layer virtual scroll tabindex=0 keyboard reachability, container-owned drag-reorder auto-scroll, lock/eye sweep, and type-filter chevrons', () => {
  function build3060LayerDoc() {
    const doc = blank('Large3060')
    const topFrameIds: string[] = []
    for (let f = 0; f < 60; f++) {
      const frame = node('frame', f * 120, 0, 100, 100)
      frame.name = `BigFrame_${f}`
      const childIds: string[] = []
      for (let c = 0; c < 50; c++) {
        const child = node('rectangle', 0, c * 10, 40, 8)
        child.name = `Rect_${f}_${c}`
        doc.nodes[child.id] = child
        childIds.push(child.id)
      }
      frame.children = childIds
      doc.nodes[frame.id] = frame
      topFrameIds.push(frame.id)
    }
    // 60 frames + 60 * 50 children = 3,060 layers
    doc.pages[0].children = topFrameIds
    return doc
  }

  it('keeps exactly one visible treeitem with tabIndex=0 after scrolling 3,060 layers far past the focused top row', async () => {
    setupDom()
    // In Sketch mode rootFramesOpen = true, so all 60 frames × 50 children = 3,060 rows (76,500px at 25px/row) are expanded!
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = build3060LayerDoc()
    const editor = new Editor(doc)
    editors.push(editor)

    await act(async () => {
      root!.render(<Layers editor={editor} showPages={false} />)
    })
    const listEl = document.querySelector<HTMLDivElement>('.layer-list')!
    const innerEl = listEl.firstElementChild as HTMLDivElement
    expect(innerEl.style.height).toBe(`${3060 * 25}px`) // 76,500px!

    // Click top row (BigFrame_59, visual top) to focus it.
    const firstRendered = listEl.querySelector<HTMLElement>('[role="treeitem"]')!
    const firstId = firstRendered.dataset.layerId!
    await act(async () => {
      firstRendered.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(listEl.querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1)

    // Scroll to the bottom (scrollTop = 76,000 / 76,500) so the focused top row unmounts.
    Object.defineProperty(listEl, 'scrollTop', { value: 76000, writable: true, configurable: true })
    await act(async () => {
      listEl.dispatchEvent(new Event('scroll', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    const renderedAfterScroll = listEl.querySelectorAll<HTMLElement>('[role="treeitem"]')
    expect(renderedAfterScroll.length).toBeGreaterThan(15)
    expect(renderedAfterScroll.length).toBeLessThan(40)
    expect(listEl.querySelector(`[data-layer-id="${firstId}"]`)).toBeNull()

    const tabbableAfterScroll = listEl.querySelectorAll<HTMLElement>('[role="treeitem"][tabindex="0"]')
    expect(tabbableAfterScroll).toHaveLength(1)
    // Must be the first visible row at/after scrollTop (76000px), not an offscreen overscan row!
    const rowTranslate = /translate3d\(0, ([-0-9.e]+)px, 0\)/.exec(tabbableAfterScroll[0].style.transform)
    expect(rowTranslate).not.toBeNull()
    const tabbableTop = Number.parseFloat(rowTranslate![1])
    expect(tabbableTop).toBeGreaterThanOrEqual(76000)
    expect(tabbableTop).toBeLessThan(76000 + 25)

    // ArrowDown on the fallback tabbable row navigates cleanly without deadlocking.
    await act(async () => {
      tabbableAfterScroll[0].focus()
      tabbableAfterScroll[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(editor.state.selection).toHaveLength(1)
    expect(editor.state.selection[0]).not.toBe(tabbableAfterScroll[0].dataset.layerId)
  })

  it('auto-scrolls and commits drag-reorder across 3,060 virtualized rows after the source row unmounts', async () => {
    vi.useFakeTimers()
    setupDom()
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = build3060LayerDoc()
    const editor = new Editor(doc)
    editors.push(editor)

    await act(async () => {
      root!.render(<Layers editor={editor} showPages={false} />)
    })
    const listEl = document.querySelector<HTMLDivElement>('.layer-list')!
    const innerEl = listEl.firstElementChild as HTMLDivElement
    Object.defineProperty(listEl, 'clientHeight', { value: 500, configurable: true })
    Object.defineProperty(listEl, 'scrollHeight', { value: 3060 * 25, configurable: true })
    let currentScrollTop = 0
    Object.defineProperty(listEl, 'scrollTop', {
      get: () => currentScrollTop,
      set: (v: number) => { currentScrollTop = v },
      configurable: true,
    })
    listEl.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 230, bottom: 500, width: 230, height: 500, x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect
    innerEl.getBoundingClientRect = () => ({
      left: 0, top: -currentScrollTop, right: 230, bottom: 3060 * 25 - currentScrollTop,
      width: 230, height: 3060 * 25, x: 0, y: -currentScrollTop, toJSON: () => ({}),
    }) as DOMRect
    document.elementFromPoint = () => innerEl

    // Start dragging the very first child inside BigFrame_59 (row index 1) and drag down to the bottom edge (y = 495).
    const rowsBefore = [...listEl.querySelectorAll<HTMLElement>('[role="treeitem"]')]
    const draggedRow = rowsBefore[1]
    const draggedId = draggedRow.dataset.layerId!

    await act(async () => {
      draggedRow.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerId: 7, clientX: 60, clientY: 35 }))
    })
    await act(async () => {
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 7, clientX: 60, clientY: 495 }))
    })

    // Hold pointer steady at y = 495 while auto-scroll advances well past overscan (unmounting draggedRow!).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500)
    })
    expect(currentScrollTop).toBeGreaterThan(1500)
    expect(listEl.querySelector(`[data-layer-id="${draggedId}"]`)).toBeNull()

    // Release pointer at y = 250 inside the scrolled viewport: reorder MUST commit cleanly despite unmounted source row!
    const oldParentId = editor.parentMap().get(draggedId)!
    await act(async () => {
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 7, clientX: 60, clientY: 250 }))
    })
    const newParentId = editor.parentMap().get(draggedId)!
    expect(newParentId).not.toBe(oldParentId)
  })

  it('keeps lock/visibility sweep alive when source row unmounts on scroll, cancels cleanly outside list, clears hover on scroll, and hides chevrons under Sketch type filters', async () => {
    setupDom()
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = build3060LayerDoc()
    const editor = new Editor(doc)
    editors.push(editor)

    await act(async () => {
      root!.render(<Layers editor={editor} showPages={false} />)
    })
    const listEl = document.querySelector<HTMLDivElement>('.layer-list')!
    const innerEl = listEl.firstElementChild as HTMLDivElement
    let currentScrollTop = 0
    Object.defineProperty(listEl, 'scrollTop', {
      get: () => currentScrollTop,
      set: (v: number) => { currentScrollTop = v },
      configurable: true,
    })
    listEl.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 230, bottom: 500, width: 230, height: 500, x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect
    innerEl.getBoundingClientRect = () => ({
      left: 0, top: -currentScrollTop, right: 230, bottom: 3060 * 25 - currentScrollTop,
      width: 230, height: 3060 * 25, x: 0, y: -currentScrollTop, toJSON: () => ({}),
    }) as DOMRect
    document.elementFromPoint = () => innerEl

    // 1. Hover a row -> wheel scroll -> hoverLayer clears immediately.
    const firstRow = listEl.querySelector<HTMLElement>('[role="treeitem"]')!
    const firstId = firstRow.dataset.layerId!
    await act(async () => {
      firstRow.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    })
    expect(editor.state.hover).toBe(firstId)
    currentScrollTop = 800
    await act(async () => {
      listEl.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    expect(editor.state.hover).toBeNull()

    // 2. Begin visibility sweep on a visible row, scroll 2,000px so it unmounts, then release OUTSIDE .layer-list -> no mutation & no stuck sweepView!
    const midRow = listEl.querySelector<HTMLElement>('[role="treeitem"]')!
    const midId = midRow.dataset.layerId!
    const visBtn = midRow.querySelector<HTMLButtonElement>('[data-layer-toggle="visible"]')!
    await act(async () => {
      visBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerId: 11, clientX: 210, clientY: 50 }))
    })
    currentScrollTop = 3200
    await act(async () => {
      listEl.dispatchEvent(new Event('scroll', { bubbles: true }))
    })
    expect(listEl.querySelector(`[data-layer-id="${midId}"]`)).toBeNull()
    await act(async () => {
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 11, clientX: 400, clientY: 50 }))
    })
    expect(editor.state.doc.nodes[midId].visible).toBe(true)
    expect(listEl.querySelectorAll('.hidden-layer')).toHaveLength(0)

    // 3. Begin visibility sweep, scroll past overscan, sweep over bottom row, and release INSIDE .layer-list -> commits in 1 undo step!
    const startRow = listEl.querySelector<HTMLElement>('[role="treeitem"]')!
    const startId = startRow.dataset.layerId!
    const startVisBtn = startRow.querySelector<HTMLButtonElement>('[data-layer-toggle="visible"]')!
    await act(async () => {
      startVisBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerId: 12, clientX: 210, clientY: 40 }))
    })
    currentScrollTop = 6000
    await act(async () => {
      listEl.dispatchEvent(new Event('scroll', { bubbles: true }))
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 12, clientX: 210, clientY: 65 }))
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 12, clientX: 210, clientY: 65 }))
    })
    expect(editor.state.doc.nodes[startId].visible).toBe(false)
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[startId].visible).toBe(true)

    // 4. Sketch type filter ('frame') with empty search flattens frames and hides ineffective disclosure chevrons.
    const frameFilterBtn = document.querySelector<HTMLButtonElement>('.sketch-layer-filter-pill[data-layer-filter="frame"]')!
    await act(async () => { frameFilterBtn.click() })
    const filteredRow = listEl.querySelector<HTMLElement>('[role="treeitem"]')!
    const disclosure = filteredRow.querySelector<HTMLButtonElement>('button.disclosure')!
    expect(disclosure.disabled).toBe(true)
    expect(disclosure.querySelector('svg')).toBeNull()
    expect(filteredRow.getAttribute('aria-expanded')).toBeNull()
  })
})
