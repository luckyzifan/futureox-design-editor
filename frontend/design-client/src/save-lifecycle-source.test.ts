import { AUTOSAVE_IDLE_MS } from './buffered-autosave'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { blank } from './model'
import { DesktopSession } from './desktop-session'
import type { DesktopBridge, WorkspaceBridge, WorkspaceOpened } from './desktop'

// Issue #2178: an explicit Save writes the source disk file, while the local
// library stays the recovery layer. Closing asks before dropping work that has
// no other user-visible destination.
const sessions: DesktopSession[] = []
const ok = { status: 'ok' } as const
const cancelled = { status: 'cancelled' } as const

function workspace(): { store: WorkspaceBridge; rows: Map<string, WorkspaceOpened> } {
  const rows = new Map<string, WorkspaceOpened>()
  const store: WorkspaceBridge = {
    list: vi.fn(async () => ({ ...ok, documents: [...rows.values()] })),
    open: vi.fn(async ({ id }) => rows.has(id) ? { ...ok, ...rows.get(id)! }
      : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    commit: vi.fn(async request => {
      const document = JSON.parse(request.documentJson), prior = rows.get(document.id)
      if ((prior?.revision ?? null) !== request.expectedRevision) return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'new revision' }
      const row = { id: document.id, name: document.name, revision: (prior?.revision || 0) + 1, hash: 'workspace-hash',
        updatedAt: Date.now(), deleted: false, documentJson: request.documentJson }
      rows.set(document.id, row)
      return { ...ok, ...row }
    }),
    trash: vi.fn(async request => ({ ...ok, ...rows.get(request.id)!, deleted: true })),
    revisions: vi.fn(async ({ id }) => ({ ...ok, revisions: rows.has(id) ? [rows.get(id)!] : [] })),
    restore: vi.fn(async request => ({ ...ok, ...rows.get(request.id)!, revision: request.expectedRevision + 1 })),
  }
  return { store, rows }
}

function fixture(decision: 'save' | 'discard' | 'cancel' = 'discard', diskName = 'On disk') {
  const { store, rows } = workspace()
  const disk = blank(diskName)
  const source = {
    save: vi.fn<NonNullable<DesktopBridge['source']>['save']>(async () => ({ ...ok, displayName: 'Disk.fd' })),
    open: vi.fn<NonNullable<DesktopBridge['source']>['open']>(async () => ({ ...ok, handle: 'reopened-handle', displayName: 'Disk.fd', documentJson: JSON.stringify(disk) })),
    reveal: vi.fn<NonNullable<DesktopBridge['source']>['reveal']>(async () => ok),
  }
  const bridge = {
    workspace: store,
    source,
    version: 1,
    renderPolicy: { cpuOnly: true },
    openDocument: vi.fn(async () => ({ ...ok, handle: 'source-handle', displayName: 'Disk.fd', documentJson: JSON.stringify(disk) })),
    acceptDocument: vi.fn(async () => ok),
    saveDocument: vi.fn(async () => ({ ...ok, handle: 'export-handle', displayName: 'copy.fd' })),
    readRecovery: vi.fn(async () => cancelled),
    writeRecovery: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    setDirty: vi.fn(async () => {}),
  } as unknown as DesktopBridge
  const editor = new Editor(blank())
  const confirm = vi.fn(async () => decision)
  const session = new DesktopSession(bridge, editor, confirm)
  sessions.push(session)
  const rename = (name: string) => editor.change('Rename', document => { document.name = name })
  const submittedJson = (call = 0) => JSON.parse((source.save.mock.calls[call][0] as { documentJson: string }).documentJson)
  return { session, editor, bridge, store, rows, source, confirm, rename, submit: submittedJson }
}

afterEach(() => { sessions.splice(0).forEach(session => session.dispose()); vi.useRealTimers() })

describe('explicit save writes the source disk file', () => {
  it('writes the adopted disk document to its source and keeps the working copy', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.session.start()
    expect(await f.session.open()).toBe(true)
    expect(f.bridge.acceptDocument).toHaveBeenCalledWith({ handle: 'source-handle' })
    expect(f.session.status).toMatchObject({ sourceName: 'Disk.fd', sourceDirty: false })

    f.rename('Edited title')
    // Autosave keeps the recovery layer current without touching the disk file.
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50)
    expect(f.rows.get(f.editor.state.doc.id)?.name).toBe('Edited title')
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.session.sourceDirty).toBe(true)

    expect(await f.session.save()).toBe(true)
    expect(f.source.save).toHaveBeenCalledTimes(1)
    expect(f.source.save.mock.calls[0][0].handle).toBe('source-handle')
    expect(f.submit().name).toBe('Edited title')
    expect(f.session.sourceDirty).toBe(false)
    expect(f.session.status.sourceDirty).toBe(false)
    expect(f.store.commit).toHaveBeenCalled()
  })

  it('reports a failed disk write instead of claiming the save succeeded', async () => {
    const f = fixture()
    await f.session.start()
    await f.session.open()
    f.rename('Unsaved on disk')
    f.source.save.mockResolvedValueOnce({ status: 'conflict', code: 'CONFLICT', message: 'file changed outside the app' })
    expect(await f.session.save()).toBe(false)
    expect(f.session.status.error).toContain('changed outside the app')
    // The canvas keeps its edits and still knows the disk file is stale.
    expect(f.editor.state.doc.name).toBe('Unsaved on disk')
    expect(f.session.sourceDirty).toBe(true)
  })

  it('keeps dirty and sourceDirty when an edit arrives during an async source save', async () => {
    const f = fixture()
    await f.session.start()
    await f.session.open()
    let release!: (result: Awaited<ReturnType<typeof f.source.save>>) => void
    f.source.save.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    f.rename('Saved snapshot')
    const saving = f.session.save()
    await vi.waitFor(() => expect(release).toBeDefined())
    f.rename('Edit during save')
    release({ ...ok, displayName: 'Disk.fd' })
    expect(await saving).toBe(true)
    expect(f.editor.state.doc.name).toBe('Edit during save')
    // The in-flight save acked only the older snapshot: the newer edit remains
    // dirty for its bound disk source even if the working-copy recovery layer
    // has already autosaved it.
    expect(f.session.sourceDirty).toBe(true)
    expect(f.session.status.sourceDirty).toBe(true)
    expect(f.session.status.dirty || f.session.sourceDirty).toBe(true)
    expect(f.rows.get(f.editor.state.doc.id)?.name).toBe('Edit during save')
  })

  it('reports why observer-mode save is blocked instead of failing silently', async () => {
    const f = fixture()
    await f.session.start()
    f.session.noteWorkspaceLease(false)
    expect(await f.session.save()).toBe(false)
    expect(f.editor.state.message).toContain('只读')
    expect(f.editor.state.messagePresentation?.status).toMatchObject({ key: 'saveBlockedObserver' })
  })

  it('a library-only document still saves to the working copy only', async () => {
    const f = fixture()
    await f.session.start()
    expect(await f.session.replace(blank('Library design'))).toBe(true)
    expect(f.session.status.sourceName).toBeUndefined()
    f.rename('Library edit')
    expect(await f.session.save()).toBe(true)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.rows.get(f.editor.state.doc.id)?.name).toBe('Library edit')
  })
})

describe('disk dirtiness survives workspace tab switches', () => {
  it('keeps the source badge and prompts when an inactive dirty tab closes', async () => {
    vi.useFakeTimers()
    const f = fixture('discard')
    await f.session.start()
    await f.session.open()
    f.rename('Unsaved on disk')
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50)
    const boundId = f.editor.state.doc.id
    expect(f.session.sourceDirty).toBe(true)
    // The SQLite autosave must not clear the macOS edited indicator.
    expect(f.bridge.setDirty).toHaveBeenLastCalledWith(true)
    expect(await f.session.replace(blank('Second'))).toBe(true)
    const secondId = f.editor.state.doc.id
    expect(f.session.sourceDirty).toBe(false)
    expect(await f.session.openWorkspace(boundId)).toBe(true)
    // The SQLite working copy was refreshed, but the disk file was not.
    expect(f.session.sourceDirty).toBe(true)
    expect(f.session.status.sourceDirty).toBe(true)
    expect(await f.session.openWorkspace(secondId)).toBe(true)
    f.confirm.mockClear()
    f.confirm.mockResolvedValueOnce('discard')
    expect(await f.session.closeWorkspaceTab(boundId)).toBe(true)
    expect(f.confirm).toHaveBeenCalledWith('tab')
    expect(f.session.tabsSnapshot().some(tab => tab.id === boundId)).toBe(false)
  })
})

describe('#4810 source baseline reconciliation', () => {
  it('skips full baseline comparison on forward edits and debounces an undo back to saved bytes', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.session.start()
    await f.session.open()
    const reconcile = vi.spyOn(f.session as unknown as { reconcileSourceBaseline: () => Promise<void> }, 'reconcileSourceBaseline')
    f.rename('Forward edit')
    expect(reconcile).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(80)
    expect(reconcile).not.toHaveBeenCalled()
    expect(f.session.sourceDirty).toBe(true)
    f.editor.undo()
    await vi.advanceTimersByTimeAsync(20)
    expect(reconcile).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(40)
    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(f.session.sourceDirty).toBe(false)
  })
})

describe('close and new confirm work that has no other destination', () => {
  it('cancels, then discards a dirty disk-bound tab without writing the source', async () => {
    const f = fixture('cancel')
    await f.session.start()
    await f.session.open()
    const next = blank('Next')
    f.rows.set(next.id, { id: next.id, name: next.name, revision: 1, hash: 'next', updatedAt: 1, deleted: false, documentJson: JSON.stringify(next) })
    const boundId = f.editor.state.doc.id
    f.rename('Dirty on disk')
    expect(await f.session.closeWorkspaceTab(boundId)).toBe(false)
    expect(f.confirm).toHaveBeenCalledWith('tab')
    expect(f.editor.state.doc.id).toBe(boundId)

    f.confirm.mockResolvedValueOnce('discard')
    expect(await f.session.closeWorkspaceTab(boundId)).toBe(true)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.editor.state.doc.id).not.toBe(boundId)
    expect(f.session.tabsSnapshot().some(tab => tab.id === boundId)).toBe(false)
  })

  it('saving from the confirmation writes the source before the tab closes', async () => {
    const f = fixture('save')
    await f.session.start()
    await f.session.open()
    f.rename('Keep this')
    const id = f.editor.state.doc.id
    expect(await f.session.closeWorkspaceTab(id)).toBe(true)
    expect(f.source.save).toHaveBeenCalledTimes(1)
    expect(f.submit().name).toBe('Keep this')
  })

  it('Save As rebinds the draft to its file and later closes without a false prompt', async () => {
    const f = fixture('discard')
    await f.session.start()
    expect(await f.session.replace(blank())).toBe(true)
    f.rename('Draft save as')
    expect(await f.session.save(true)).toBe(true)
    expect(f.bridge.saveDocument).toHaveBeenCalledWith(expect.objectContaining({ saveAs: true }))
    f.confirm.mockClear()
    const id = f.editor.state.doc.id
    expect(await f.session.closeWorkspaceTab(id)).toBe(true)
    expect(f.confirm).not.toHaveBeenCalled()
  })

  it('a fresh draft asks before it disappears and discarding removes its working copy', async () => {
    vi.useFakeTimers()
    const f = fixture('discard')
    await f.session.start()
    expect(await f.session.replace(blank())).toBe(true)
    const draftId = f.editor.state.doc.id
    f.rename('Draft sketch')
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50)
    expect(f.rows.get(draftId)?.name).toBe('Draft sketch')

    expect(await f.session.closeWorkspaceTab(draftId)).toBe(true)
    expect(f.confirm).toHaveBeenCalledWith('tab')
    expect(f.store.trash).toHaveBeenCalledWith(expect.objectContaining({ id: draftId, deleted: true }))
    expect(f.editor.state.doc.id).not.toBe(draftId)
  })

  it('an untouched blank still leaves without a prompt', async () => {
    const f = fixture()
    await f.session.start()
    expect(await f.session.replace(blank())).toBe(true)
    expect(await f.session.replace(blank('Second'))).toBe(true)
    expect(f.confirm).not.toHaveBeenCalled()
  })
})

describe('revert and reveal use the bound source file', () => {
  it('reloads the last saved disk bytes and refreshes the working copy', async () => {
    const f = fixture('discard')
    await f.session.start()
    await f.session.open()
    f.rename('Local experiment')
    expect(await f.session.revert()).toBe(true)
    expect(f.source.open).toHaveBeenCalledWith({ handle: 'source-handle' })
    expect(f.editor.state.doc.name).toBe('On disk')
    expect(f.session.sourceDirty).toBe(false)
    expect(f.rows.get(f.editor.state.doc.id)?.name).toBe('On disk')
    expect(f.session.dirty).toBe(false)
  })

  it('the primary Revert action reloads instead of overwriting the disk file', async () => {
    const f = fixture('save')
    await f.session.start()
    await f.session.open()
    f.rename('Do not write this')
    expect(await f.session.revert()).toBe(true)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.editor.state.doc.name).toBe('On disk')
    expect(f.session.sourceDirty).toBe(false)
  })

  it('cancel keeps the current canvas and a missing binding fails closed', async () => {
    const f = fixture('cancel')
    await f.session.start()
    await f.session.open()
    f.rename('Keep me')
    expect(await f.session.revert()).toBe(false)
    expect(f.editor.state.doc.name).toBe('Keep me')

    f.confirm.mockResolvedValueOnce('discard')
    await f.session.replace(blank('Library'))
    expect(await f.session.revert()).toBe(false)
    expect(f.editor.state.message).toContain('未关联磁盘文件')
  })

  it('reveals the bound source, never a renderer path', async () => {
    const f = fixture()
    await f.session.start()
    await f.session.open()
    expect(await f.session.revealSource(f.editor.state.doc.id)).toBe(true)
    expect(f.source.reveal).toHaveBeenCalledWith({ handle: 'source-handle' })
    expect(await f.session.revealSource('unbound-document')).toBe(false)
    expect(f.source.reveal).toHaveBeenCalledTimes(1)
  })
})
