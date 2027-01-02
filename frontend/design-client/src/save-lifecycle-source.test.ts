import { AUTOSAVE_IDLE_MS } from './buffered-autosave'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { blank } from './model'
import * as picking from './kernel/picking'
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
  it.each(['reloadOpenFile', 'revert'] as const)('%s prepares a replacement FD once and keeps the bound working copy', async operation => {
    const f = fixture()
    await f.session.start()
    expect(await f.session.open()).toBe(true)
    const id = f.editor.state.doc.id
    const replacement = blank('Replacement FD')
    replacement.pages[0].name = replacement.id
    const file = { ...ok, displayName: 'Disk.fd', documentJson: JSON.stringify(replacement) }
    Object.assign(f.bridge, { reloadDocument: vi.fn(async () => ({ ...file, handle: 'source-handle' })) })
    f.source.open.mockResolvedValueOnce({ ...file, handle: 'reopened-handle' })
    const prepare = vi.spyOn(picking, 'prepareDocumentForEditing')
    try {
      expect(await f.session[operation]()).toBe(true)
      expect(f.editor.state.doc).toMatchObject({ id, name: replacement.name, pages: [{ name: replacement.id }] })
      expect(f.rows.get(id)?.documentJson).toBe(JSON.stringify(f.editor.state.doc))
      expect(f.rows.has(replacement.id)).toBe(false)
      expect(f.session.status).toMatchObject({ dirty: false, sourceDirty: false })
      expect(f.source.save).not.toHaveBeenCalled()
      expect(prepare).toHaveBeenCalledTimes(1)
      expect(f.editor.state.doc.nodes).toBe(prepare.mock.results[0].value.nodes)
    } finally { prepare.mockRestore() }
  })

  it('retires the failed workspace lookup grant and keeps the successful retry through close', async () => {
    const f = fixture(), release = vi.fn(async () => ok)
    Object.assign(f.bridge, { releaseDocument: release })
    await f.session.start()
    expect(await f.session.open()).toBe(true)
    const original = f.editor.state.doc.id, next = blank('Second')
    const file = { ...ok, displayName: 'Second.fd', documentJson: JSON.stringify(next), sourceKey: 'second' }
    vi.mocked(f.bridge.openDocument)
      .mockResolvedValueOnce({ ...file, handle: 'attempt' })
      .mockResolvedValueOnce({ ...file, handle: 'retry' })
      .mockResolvedValueOnce({ ...file, handle: 'source-handle', documentJson: '{' })
    vi.mocked(f.store.open).mockResolvedValueOnce({ status: 'error', code: 'WORKSPACE_BUSY', message: 'busy' })
    expect(await f.session.open()).toBe(false)
    expect(f.editor.state.doc.id).toBe(original)
    expect(f.session.workspaceSourceForTransfer()?.handle).toBe('source-handle')
    expect(release).toHaveBeenCalledExactlyOnceWith({ handle: 'attempt', forget: true })
    expect(await f.session.open()).toBe(true)
    expect(f.session.workspaceSourceForTransfer()?.handle).toBe('retry')
    expect(await f.session.open()).toBe(false)
    expect(release).toHaveBeenCalledTimes(1)
    expect(f.session.workspaceSourceForTransfer(original)?.handle).toBe('source-handle')
    expect(await f.session.closeWorkspaceTab(next.id)).toBe(true)
    expect(release).toHaveBeenCalledTimes(2)
    expect(release).toHaveBeenLastCalledWith({ handle: 'retry', forget: true })
    expect(f.session.workspaceSourceForTransfer()?.handle).toBe('source-handle')
  })

  it('keeps an accepted disk handle when the first working-copy commit fails', async () => {
    const f = fixture(), release = vi.fn(async () => ok)
    Object.assign(f.bridge, { releaseDocument: release })
    await f.session.start()
    vi.mocked(f.store.commit).mockResolvedValueOnce({ status: 'error', code: 'IO_ERROR', message: 'storage unavailable' })
    expect(await f.session.open()).toBe(false)
    expect(f.session.workspaceSourceForTransfer()?.handle).toBe('source-handle')
    expect(f.session.status.error).toContain('storage unavailable')
    expect(release).not.toHaveBeenCalled()
    f.rename('Recovered edit')
    expect(await f.session.save()).toBe(true)
    expect(f.source.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ handle: 'source-handle' }))
    expect(f.submit().name).toBe('Recovered edit')
    expect(release).not.toHaveBeenCalled()
  })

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

function deferred<T>() {
  let resolve!: (result: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

describe('#3226 Save As acknowledges only the submitted copy', () => {
  const copy = { ...ok, handle: 'copy-handle', displayName: 'Copy.fd' }

  async function beginSaveAs(f: ReturnType<typeof fixture>) {
    f.rename('Submitted')
    const reply = deferred<Awaited<ReturnType<DesktopBridge['saveDocument']>>>()
    const save = vi.mocked(f.bridge.saveDocument)
    save.mockImplementationOnce(() => reply.promise)
    const saving = f.session.save(true)
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(save.mock.calls[0][0].saveAs).toBe(true)
    expect(JSON.parse(save.mock.calls[0][0].documentJson).name).toBe('Submitted')
    return { reply, saving }
  }

  it('protects an edit made before the first disk binding even after SQLite autosaves it', async () => {
    const f = fixture('cancel')
    await f.session.start()
    expect(await f.session.replace(blank('Library'))).toBe(true)
    const id = f.editor.state.doc.id
    const { reply, saving } = await beginSaveAs(f)
    f.rename('Later edit')
    reply.resolve(copy)
    expect(await saving).toBe(true)
    expect(f.rows.get(id)?.name).toBe('Later edit')
    expect(f.session.status).toMatchObject({ dirty: false, sourceDirty: true, sourceName: 'Copy.fd' })
    expect(f.session.workspaceSourceForTransfer()).toMatchObject({ handle: copy.handle, dirty: true })
    expect(f.session.tabsSnapshot()).toContainEqual(expect.objectContaining({ id, dirty: true }))
    expect(await f.session.requestClose()).toBe(false)
    expect(f.confirm).toHaveBeenCalledWith('close')
    expect(f.source.save).not.toHaveBeenCalled()
    expect(await f.session.save()).toBe(true)
    expect(f.source.save.mock.calls[0][0].handle).toBe(copy.handle)
    expect(f.submit().name).toBe('Later edit')
    expect(f.session.sourceDirty).toBe(false)
  })

  it.each([true, false])('undo matches the old file while Save As is pending (cancelled=%s)', async cancel => {
    const f = fixture('cancel')
    await f.session.start()
    expect(await f.session.open()).toBe(true)
    const { reply, saving } = await beginSaveAs(f)
    vi.useFakeTimers()
    f.editor.undo()
    await vi.advanceTimersByTimeAsync(100)
    expect(f.editor.state.doc.name).toBe('On disk')
    expect(f.session.sourceDirty).toBe(false)
    reply.resolve(cancel ? cancelled : copy)
    expect(await saving).toBe(!cancel)
    expect(f.session.workspaceSourceForTransfer()).toMatchObject({
      handle: cancel ? 'source-handle' : copy.handle, dirty: !cancel,
    })
    expect(await f.session.requestClose()).toBe(cancel)
    expect(f.confirm).toHaveBeenCalledTimes(cancel ? 0 : 1)
    expect(f.source.save).not.toHaveBeenCalled()
  })

  it('retires the draft prompt once undo returns to the submitted copy', async () => {
    const f = fixture('cancel')
    await f.session.start()
    expect(await f.session.replace(blank())).toBe(true)
    const { reply, saving } = await beginSaveAs(f)
    f.rename('Later edit')
    reply.resolve(copy)
    expect(await saving).toBe(true)
    expect(f.session.sourceDirty).toBe(true)
    f.editor.undo()
    expect(f.editor.state.doc.name).toBe('Submitted')
    await vi.waitFor(() => expect(f.session.sourceDirty).toBe(false))
    expect(await f.session.requestClose()).toBe(true)
    expect(f.confirm).not.toHaveBeenCalled()
    expect(f.store.trash).not.toHaveBeenCalled()
  })
})

describe('#3226 active file save keeps the approved source and working-copy revision', () => {
  it.each(['changed', 'missing', 'readonly', 'externalLock', 'lease', 'edit'] as const)(
    'does not send a disk write after %s during the SQLite checkpoint', async event => {
      const f = fixture('save')
      await f.session.start()
      expect(await f.session.open()).toBe(true)
      f.rename('Approved')
      const commit = vi.mocked(f.store.commit).getMockImplementation()!
      vi.mocked(f.store.commit).mockImplementationOnce(async request => {
        const result = await commit(request)
        if (event === 'edit') f.rename('Later edit')
        else if (event === 'lease') f.session.noteWorkspaceLease(false)
        else f.session.noteFileAccess({ handle: 'source-handle', [event]: true })
        return result
      })
      expect(await f.session.save()).toBe(false)
      expect(f.source.save).not.toHaveBeenCalled()
      expect(f.rows.get(f.editor.state.doc.id)?.name).toBe('Approved')
      expect(f.editor.state.doc.name).toBe(event === 'edit' ? 'Later edit' : 'Approved')
      expect(f.session.sourceDirty).toBe(true)
      if (event === 'edit') {
        expect(await f.session.save()).toBe(true)
        expect(f.submit().name).toBe('Later edit')
        expect(f.session.sourceDirty).toBe(false)
      }
    },
  )

  it.each(['changed', 'missing', 'readonly', 'externalLock'] as const)(
    'a late successful disk reply cannot retire dirty edits or approve closing after %s', async event => {
      const f = fixture('save')
      await f.session.start()
      expect(await f.session.open()).toBe(true)
      f.rename('Keep this version')
      const saved = deferred<Awaited<ReturnType<typeof f.source.save>>>()
      f.source.save.mockImplementationOnce(() => saved.promise)
      const closing = f.session.requestClose()
      await vi.waitFor(() => expect(f.source.save).toHaveBeenCalledTimes(1))
      expect(f.submit().name).toBe('Keep this version')
      f.session.noteFileAccess({ handle: 'source-handle', [event]: true })
      saved.resolve({ ...ok, displayName: 'Disk.fd' })
      expect(await closing).toBe(false)
      expect(f.session.closeReady).toBe(false)
      expect(f.session.sourceDirty).toBe(true)
      expect(f.rows.get(f.editor.state.doc.id)?.name).toBe('Keep this version')
      expect(f.session.workspaceSourceForTransfer()).toMatchObject({ handle: 'source-handle', dirty: true })
      expect(f.session.tabsSnapshot()).toContainEqual(expect.objectContaining({ id: f.editor.state.doc.id, dirty: true }))
      expect(await f.session.save()).toBe(false)
      expect(f.source.save).toHaveBeenCalledTimes(1)
    },
  )

  it.each([false, true])('an undo to the old disk baseline stays dirty after a successful write (replaced %s)', async replaced => {
    const f = fixture('cancel')
    await f.session.start()
    expect(await f.session.open()).toBe(true)
    f.rename('Submitted version')
    const reply = deferred<Awaited<ReturnType<typeof f.source.save>>>()
    f.source.save.mockImplementationOnce(() => reply.promise)
    const saving = f.session.save()
    await vi.waitFor(() => expect(f.source.save).toHaveBeenCalledTimes(1))
    expect(f.submit().name).toBe('Submitted version')
    vi.useFakeTimers()
    f.editor.undo()
    await vi.advanceTimersByTimeAsync(100)
    expect(f.editor.state.doc.name).toBe('On disk')
    if (replaced) f.session.noteFileAccess({ handle: 'source-handle', changed: true })
    reply.resolve({ ...ok, displayName: 'Disk.fd' })
    expect(await saving).toBe(!replaced)
    expect(f.session.sourceDirty).toBe(true)
    expect(await f.session.requestClose()).toBe(false)
    expect(f.confirm).toHaveBeenCalledWith('close')
    expect(f.session.sourceDirty).toBe(true)
    expect(f.source.save).toHaveBeenCalledTimes(1)
  })

  it('unrelated changes and a writable notice do not reject the active save', async () => {
    const f = fixture('save')
    await f.session.start()
    expect(await f.session.open()).toBe(true)
    f.rename('Save normally')
    f.source.save.mockImplementationOnce(async () => {
      f.session.noteFileAccess({ handle: 'another-handle', changed: true, missing: true })
      f.session.noteFileAccess({ handle: 'source-handle', readonly: false, externalLock: false })
      return { ...ok, displayName: 'Disk.fd' }
    })
    expect(await f.session.save()).toBe(true)
    expect(f.submit().name).toBe('Save normally')
    expect(f.session.status).toMatchObject({ fileReadonly: false, externalChange: false, sourceDirty: false })
  })
})

describe('#3226 disk adoption only acknowledges the version read', () => {
  it.each(['open', 'revert'] as const)('keeps edits made during %s acknowledgement dirty after SQLite autosave', async operation => {
    const f = fixture('cancel')
    await f.session.start()
    if (operation === 'revert') await f.session.open()
    const ack = deferred<typeof ok>()
    vi.mocked(f.bridge.acceptDocument).mockImplementationOnce(() => ack.promise)
    const opening = f.session[operation]()
    const handle = operation === 'open' ? 'source-handle' : 'reopened-handle'
    await vi.waitFor(() => expect(f.bridge.acceptDocument).toHaveBeenCalledWith({ handle }))
    const id = f.editor.state.doc.id
    f.rename('After adoption')
    ack.resolve(ok)
    expect(await opening).toBe(true)
    expect(f.rows.get(id)?.name).toBe('After adoption')
    expect(f.session.status).toMatchObject({ dirty: false, sourceDirty: true })
    expect(f.session.workspaceSourceForTransfer(id)).toMatchObject({ handle, dirty: true })
    expect(f.bridge.setDirty).toHaveBeenLastCalledWith(true)
    expect(await f.session.closeWorkspaceTab(id)).toBe(false)
    expect(f.confirm).toHaveBeenCalledWith('tab')
    expect(f.source.save).not.toHaveBeenCalled()
    f.editor.undo()
    await vi.waitFor(() => expect(f.session.sourceDirty).toBe(false))
    f.editor.redo()
    expect(f.session.sourceDirty).toBe(true)
    expect(await f.session.save()).toBe(true)
    expect(f.source.save.mock.calls[0][0].handle).toBe(handle)
    expect(f.submit().name).toBe('After adoption')
    expect(f.session.sourceDirty).toBe(false)
  })

  it.each(['change', 'readonly', 'missing', 'edit'] as const)('drops stale Revert reads on %s and retires only the unused grant', async kind => {
    const f = fixture()
    const release = vi.fn(async () => ok)
    Object.assign(f.bridge, { releaseDocument: release })
    await f.session.start()
    await f.session.open()
    f.rename('Local edit')
    const read = deferred<void>()
    const original = f.source.open.getMockImplementation()!
    f.source.open.mockImplementationOnce(async request => { await read.promise; return original(request) })
    const reverting = f.session.revert()
    await vi.waitFor(() => expect(f.source.open).toHaveBeenCalledOnce())
    if (kind === 'edit') f.rename('Newer edit')
    else f.session.noteFileAccess({ handle: 'source-handle', changed: kind === 'change', readonly: kind === 'readonly', missing: kind === 'missing' })
    read.resolve()
    expect(await reverting).toBe(false)
    expect(f.editor.state.doc.name).toBe(kind === 'edit' ? 'Newer edit' : 'Local edit')
    expect(f.session.status).toMatchObject({ sourceDirty: true, fileReadonly: kind === 'readonly',
      externalChange: kind === 'change', fileMissing: kind === 'missing' })
    expect(f.bridge.acceptDocument).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledExactlyOnceWith({ handle: 'reopened-handle', forget: true })
    expect(f.session.workspaceSourceForTransfer()?.handle).toBe('source-handle')
    if (kind !== 'edit') expect(await f.session.save()).toBe(false)
    expect(f.source.save).not.toHaveBeenCalled()
  })

  it.each(['source-handle', 'reopened-handle'])('retains a newer file restriction from %s during Revert acknowledgement', async handle => {
    const f = fixture()
    await f.session.start()
    await f.session.open()
    const ack = deferred<typeof ok>()
    vi.mocked(f.bridge.acceptDocument).mockImplementationOnce(() => ack.promise)
    const reverting = f.session.revert()
    await vi.waitFor(() => expect(f.bridge.acceptDocument).toHaveBeenCalledTimes(2))
    f.session.noteFileAccess({ handle, externalLock: true, changed: true })
    ack.resolve(ok)
    expect(await reverting).toBe(true)
    expect(f.session.status).toMatchObject({ fileReadonly: true, externalChange: true })
    expect(f.session.workspaceSourceForTransfer()).toMatchObject({ handle: 'reopened-handle', externalChanged: true })
    expect(f.editor.readOnly).toBe(true)
    expect(await f.session.save()).toBe(false)
    expect(f.source.save).not.toHaveBeenCalled()
  })

  it.each(['rejected', 'cancelled', 'exception'])('never saves via a %s replacement grant', async failure => {
    const f = fixture()
    const release = vi.fn(async () => ok)
    Object.assign(f.bridge, { releaseDocument: release })
    await f.session.start()
    await f.session.open()
    const accept = vi.mocked(f.bridge.acceptDocument)
    if (failure === 'exception') accept.mockRejectedValueOnce(Error('delivery failed'))
    else accept.mockResolvedValueOnce(failure === 'cancelled' ? cancelled
      : { status: 'error', code: 'UNKNOWN_HANDLE', message: 'missing handle' })
    expect(await f.session.revert()).toBe(false)
    expect(f.session.workspaceSourceForTransfer()).toMatchObject({ handle: 'source-handle', externalChanged: true })
    expect(release).toHaveBeenCalledExactlyOnceWith({ handle: 'reopened-handle', forget: true })
    expect(f.session.sourceDirty).toBe(true)
    expect(await f.session.save()).toBe(false)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(await f.session.revert()).toBe(true)
    expect(f.session.workspaceSourceForTransfer()).toMatchObject({ handle: 'reopened-handle', externalChanged: false, dirty: false })
  })

  it('a retiring handle cannot clear a newer restriction or missing-file event', async () => {
    const f = fixture()
    await f.session.start()
    await f.session.open()
    const ack = deferred<typeof ok>()
    vi.mocked(f.bridge.acceptDocument).mockImplementationOnce(() => ack.promise)
    const reverting = f.session.revert()
    await vi.waitFor(() => expect(f.bridge.acceptDocument).toHaveBeenCalledTimes(2))
    f.session.noteFileAccess({ handle: 'reopened-handle', readonly: true, missing: true })
    f.session.noteFileAccess({ handle: 'source-handle', readonly: false, missing: false })
    expect(f.editor.readOnly).toBe(true)
    expect(f.session.status.fileMissing).toBe(true)
    ack.resolve(ok)
    expect(await reverting).toBe(true)
    expect(f.session.status).toMatchObject({ fileReadonly: true, fileMissing: true })
    f.session.noteFileAccess({ handle: 'reopened-handle', readonly: false, missing: false })
    expect(f.session.status).toMatchObject({ fileReadonly: false, fileMissing: false })
  })

  it('keeps a newer edit during slow source encoding on banner reload', async () => {
    const f = fixture()
    await f.session.start()
    await f.session.open()
    const pending = deferred<void>()
    const encode = vi.fn(async (value: unknown) => { await pending.promise; return JSON.stringify(value) })
    Object.assign(f.bridge, { reloadDocument: f.bridge.openDocument, documentCodec: {
      encode, decode: async (json: string) => JSON.parse(json),
    } })
    const reloading = f.session.reloadOpenFile()
    await vi.waitFor(() => expect(encode).toHaveBeenCalledOnce())
    f.rename('New local edit')
    f.session.noteFileAccess({ handle: 'source-handle', changed: true })
    pending.resolve()
    expect(await reloading).toBe(true)
    expect(f.session.status).toMatchObject({ sourceDirty: true, externalChange: true })
    expect(f.rows.get(f.editor.state.doc.id)?.name).toBe('New local edit')
    expect(await f.session.save()).toBe(false)
    expect(f.source.save).not.toHaveBeenCalled()
  })

  it('an edit before the Revert file gate opens cannot become its discard target', async () => {
    const f = fixture()
    await f.session.start()
    await f.session.open()
    const reverting = f.session.revert()
    f.rename('Intervening change')
    expect(await reverting).toBe(false)
    expect(f.editor.state.doc.name).toBe('Intervening change')
    expect(f.source.open).not.toHaveBeenCalled()
    expect(f.confirm).not.toHaveBeenCalled()
  })

  it('never certifies edits made by a synchronous disk adoption listener', async () => {
    const f = fixture('cancel')
    await f.session.start()
    const stop = f.editor.subscribe(() => {
      if (f.editor.state.doc.name !== 'On disk') return
      stop()
      f.rename('Changed synchronously')
    })
    expect(await f.session.open()).toBe(true)
    expect(f.rows.get(f.editor.state.doc.id)?.name).toBe('Changed synchronously')
    expect(f.session.sourceDirty).toBe(true)
    expect(await f.session.closeWorkspaceTab(f.editor.state.doc.id)).toBe(false)
    expect(f.confirm).toHaveBeenCalledWith('tab')
  })

  it('ignores unrelated handles and lets a confirmed fresh Revert clear an earlier disk change', async () => {
    const f = fixture()
    await f.session.start()
    await f.session.open()
    f.session.noteFileAccess({ handle: 'source-handle', changed: true })
    const open = f.source.open.getMockImplementation()!
    f.source.open.mockImplementationOnce(request => {
      f.session.noteFileAccess({ handle: 'other', readonly: true, changed: true })
      return open(request)
    })
    expect(await f.session.revert()).toBe(true)
    expect(f.session.status).toMatchObject({ externalChange: false, fileReadonly: false, sourceDirty: false })
    expect(f.session.workspaceSourceForTransfer()).toMatchObject({ handle: 'reopened-handle', externalChanged: false })
  })
})

async function backgroundFile(decision: 'discard' | 'save' = 'save') {
  const f = fixture(decision)
  await f.session.start()
  expect(await f.session.open()).toBe(true)
  const id = f.editor.state.doc.id
  f.rename('Confirmed edit')
  const other = blank('Other design')
  f.rows.set(other.id, { id: other.id, name: other.name, revision: 1, hash: 'next', updatedAt: 1, deleted: false, documentJson: JSON.stringify(other) })
  expect(await f.session.openWorkspace(other.id)).toBe(true)
  expect(f.source.save).not.toHaveBeenCalled()
  expect(f.confirm).not.toHaveBeenCalled()
  const head = f.rows.get(id)!
  expect(head.name).toBe('Confirmed edit')
  return { ...f, id, head, other: f.editor.state.doc.id }
}

describe('#3226 inactive tab close decisions', () => {
  it.each(['tab', 'window'] as const)('does not save a later workspace revision on %s close', async mode => {
    const f = await backgroundFile()
    f.confirm.mockImplementationOnce(async () => {
      const changed = { ...JSON.parse(f.head.documentJson), name: 'Later version' }
      f.rows.set(f.id, { ...f.head, revision: f.head.revision + 1, name: changed.name, documentJson: JSON.stringify(changed) })
      return 'save'
    })
    expect(await (mode === 'tab' ? f.session.closeWorkspaceTab(f.id) : f.session.requestClose())).toBe(false)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.editor.state.doc.id).toBe(f.other)
    expect(f.session.tabsSnapshot()).toContainEqual(expect.objectContaining({ id: f.id, dirty: true }))
    expect(f.session.status.conflict).toBe(false)
    expect(f.store.trash).not.toHaveBeenCalled()
    expect(f.rows.get(f.id)?.name).toBe('Later version')
  })

  it.each(['wrong row', 'wrong content', 'deleted', 'missing file'])('preserves the original on %s', async mode => {
    const f = await backgroundFile()
    if (mode === 'wrong row') f.rows.set(f.id, { ...f.head, id: f.other })
    if (mode === 'wrong content') f.rows.set(f.id, { ...f.head, documentJson: JSON.stringify(blank('Unrelated')) })
    if (mode === 'deleted') f.rows.set(f.id, { ...f.head, deleted: true })
    if (mode === 'missing file') f.session.noteFileAccess({ handle: 'source-handle', missing: true })
    expect(await f.session.closeWorkspaceTab(f.id)).toBe(false)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.session.tabsSnapshot()).toContainEqual(expect.objectContaining({ id: f.id, dirty: true }))
    expect(f.editor.state.doc.id).toBe(f.other)
  })

  it.each(['save', 'discard'] as const)('ignores a stale %s after the target becomes active', async decision => {
    const f = await backgroundFile(decision)
    f.confirm.mockImplementationOnce(async () => {
      expect(await f.session.openWorkspace(f.id)).toBe(true)
      f.rename('New edit on the target')
      return decision
    })
    expect(await f.session.closeWorkspaceTab(f.id)).toBe(false)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.store.trash).not.toHaveBeenCalled()
    expect(f.editor.state.doc.name).toBe('New edit on the target')
    expect(f.session.sourceDirty).toBe(true)
    expect(f.session.sourceNameFor(f.id)).toBe('Disk.fd')
  })

  it('keeps a source conflict on the inactive tab and allows the active file to save', async () => {
    const f = await backgroundFile()
    f.source.save.mockResolvedValueOnce({ status: 'conflict', code: 'CONFLICT', message: 'File changed' })
    expect(await f.session.closeWorkspaceTab(f.id)).toBe(false)
    expect(f.session.status.conflict).toBe(false)
    expect(f.session.workspaceSourceForTransfer(f.id)).toMatchObject({ dirty: true, externalChanged: true })
    expect(await f.session.closeWorkspaceTab(f.id)).toBe(false)
    expect(f.source.save).toHaveBeenCalledTimes(1)
    f.rename('Keep editing the other file')
    expect(await f.session.save()).toBe(true)
    expect(f.rows.get(f.other)?.name).toBe('Keep editing the other file')
  })

  it('does not clear a change notice received during the disk write', async () => {
    const f = await backgroundFile()
    f.source.save.mockImplementationOnce(async () => {
      f.session.noteFileAccess({ handle: 'source-handle', changed: true })
      return { ...ok, displayName: 'Disk.fd' }
    })
    expect(await f.session.closeWorkspaceTab(f.id)).toBe(false)
    expect(f.session.workspaceSourceForTransfer(f.id)).toMatchObject({ dirty: true, externalChanged: true })
    expect(f.session.tabsSnapshot()).toContainEqual(expect.objectContaining({ id: f.id, dirty: true }))
  })

  it('does not let a failed discard of a stale background copy block unrelated edits', async () => {
    const f = await backgroundFile('discard')
    vi.mocked(f.store.trash).mockResolvedValueOnce({ status: 'conflict', code: 'WORKSPACE_CONFLICT', message: 'Later revision' })
    expect(await f.session.closeWorkspaceTab(f.id)).toBe(false)
    expect(f.store.trash).toHaveBeenCalledWith(expect.objectContaining({ id: f.id, expectedRevision: f.head.revision }))
    expect(f.session.status.conflict).toBe(false)
    expect(f.session.tabsSnapshot()).toContainEqual(expect.objectContaining({ id: f.id, dirty: true }))
    f.rename('Unrelated edit')
    expect(await f.session.save()).toBe(true)
    expect(f.rows.get(f.other)?.name).toBe('Unrelated edit')
  })

  it('requires a merged tab without a known revision to be viewed before saving its file', async () => {
    const f = fixture('save')
    await f.session.start()
    const doc = blank('Merged file')
    const handle = '10000000-0000-4000-8000-000000000099'
    f.rows.set(doc.id, { id: doc.id, name: doc.name, revision: 2, hash: 'copy', updatedAt: 1, deleted: false, documentJson: JSON.stringify(doc) })
    expect(f.session.addWorkspaceTabs([{ id: doc.id, name: doc.name, source: { handle, displayName: 'Merged.fd', dirty: true } }])).toBe(true)
    expect(await f.session.closeWorkspaceTab(doc.id)).toBe(false)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(await f.session.openWorkspaceAndWait(doc.id)).toBe(true)
    expect(f.editor.state.doc.name).toBe(doc.name)
    expect(await f.session.save()).toBe(true)
    expect(f.source.save).toHaveBeenCalledWith(expect.objectContaining({ handle }))
    expect(f.submit().id).toBe(doc.id)
  })

  it('saves the exact confirmed working copy before allowing window close', async () => {
    const f = await backgroundFile()
    expect(await f.session.requestClose()).toBe(true)
    expect(f.source.save).toHaveBeenCalledTimes(1)
    expect(f.submit()).toMatchObject({ id: f.id, name: 'Confirmed edit' })
  })
})
