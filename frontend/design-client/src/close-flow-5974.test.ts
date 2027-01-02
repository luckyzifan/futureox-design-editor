import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { blank } from './model'
import { DesktopSession, type LeaveDecision } from './desktop-session'
import type { DesktopBridge, WorkspaceBridge, WorkspaceOpened } from './desktop'

const sessions: DesktopSession[] = []
const ok = { status: 'ok' } as const
const cancelled = { status: 'cancelled' } as const

function fixture() {
  const rows = new Map<string, WorkspaceOpened>()
  const store: WorkspaceBridge = {
    list: vi.fn(async () => ({ ...ok, documents: [...rows.values()].filter(row => !row.deleted) })),
    open: vi.fn(async ({ id }) => rows.has(id) && !rows.get(id)!.deleted
      ? { ...ok, ...rows.get(id)! }
      : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    commit: vi.fn(async request => {
      const document = JSON.parse(request.documentJson)
      const prior = rows.get(document.id)
      if ((prior?.revision ?? null) !== request.expectedRevision)
        return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'revision changed' }
      const row: WorkspaceOpened = {
        id: document.id, name: document.name, revision: (prior?.revision || 0) + 1,
        hash: `hash-${(prior?.revision || 0) + 1}`, updatedAt: (prior?.revision || 0) + 1,
        deleted: false, documentJson: request.documentJson,
      }
      rows.set(document.id, row)
      return { ...ok, ...row }
    }),
    trash: vi.fn(async request => {
      const row = rows.get(request.id)!
      const deleted = { ...row, deleted: request.deleted ?? true }
      rows.set(request.id, deleted)
      return { ...ok, ...deleted }
    }),
    revisions: vi.fn(async ({ id }) => ({ ...ok, revisions: rows.has(id) ? [rows.get(id)!] : [] })),
    restore: vi.fn(async request => ({ ...ok, ...rows.get(request.id)!, revision: request.expectedRevision + 1 })),
  }
  const disk = blank('On disk')
  const source = {
    save: vi.fn(async () => ({ ...ok, displayName: 'disk.fd' })),
    open: vi.fn(async () => ({ ...ok, handle: 'source-handle', displayName: 'disk.fd', documentJson: JSON.stringify(disk) })),
    reveal: vi.fn(async () => ok),
  }
  let fileAccess: ((access: { handle?: string; sourceKind?: 'portable'; changed?: boolean; readonly?: boolean; externalLock?: boolean }) => void) | undefined
  const bridge = {
    workspace: store,
    source,
    version: 1,
    renderPolicy: { cpuOnly: true },
    openDocument: vi.fn(async () => ({ ...ok, handle: 'source-handle', displayName: 'disk.fd', documentJson: JSON.stringify(disk) })),
    acceptDocument: vi.fn(async () => ok),
    releaseDocument: vi.fn(async () => ok),
    clearRepresentedFile: vi.fn(async () => ok),
    saveDocument: vi.fn(async () => ({ ...ok, handle: 'copy', displayName: 'copy.fd' })),
    onFileAccess: vi.fn((callback: typeof fileAccess) => { fileAccess = callback; return () => { fileAccess = undefined } }),
    readRecovery: vi.fn(async () => cancelled),
    writeRecovery: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    setDirty: vi.fn(async () => {}),
  } as unknown as DesktopBridge
  const editor = new Editor(blank())
  const confirm = vi.fn(async (): Promise<LeaveDecision> => 'discard')
  const session = new DesktopSession(bridge, editor, confirm)
  sessions.push(session)
  const rename = (name: string) => editor.change('Rename', draft => { draft.name = name })
  return {
    session, editor, bridge, store, rows, source, confirm, rename,
    emitAccess: (access: Parameters<NonNullable<typeof fileAccess>>[0]) => fileAccess?.(access),
  }
}

afterEach(() => {
  sessions.splice(0).forEach(session => session.dispose())
  vi.useRealTimers()
})

describe('#5974 window close decisions are atomic and fail closed', () => {
  async function backgroundDisk() {
    const f = fixture()
    await f.session.start()
    expect(await f.session.open()).toBe(true)
    const id = f.editor.state.doc.id
    f.rename('Unsaved file edit')
    const other = blank('Other document')
    f.rows.set(other.id, { id: other.id, name: other.name, revision: 1, hash: 'other', updatedAt: 1, deleted: false, documentJson: JSON.stringify(other) })
    expect(await f.session.openWorkspace(other.id)).toBe(true)
    expect(f.rows.get(id)?.name).toBe('Unsaved file edit')
    f.confirm.mockClear()
    return { ...f, id, other, background: () => f.session.tabsSnapshot().find(tab => tab.id === id) }
  }

  it.each(['discard', 'save'] as const)('#3226 a host veto keeps the correct disk state after %s', async decision => {
    const f = await backgroundDisk()
    f.confirm.mockResolvedValueOnce(decision)
    expect(await f.session.requestClose()).toBe(true)
    expect(f.session.closeReady).toBe(true)
    expect(f.background()?.dirty).toBe(false)
    f.session.cancelClose()
    expect(f.session.closeReady).toBe(false)
    expect(f.background()?.dirty).toBe(decision === 'discard')
    expect(f.session.workspaceSourceForTransfer(f.id)).toMatchObject({ handle: 'source-handle', dirty: decision === 'discard' })
    expect(f.editor.state.doc.id).toBe(f.other.id)
    f.confirm.mockClear()
    f.confirm.mockResolvedValueOnce('cancel')
    expect(await f.session.requestClose()).toBe(decision === 'save')
    expect(f.confirm).toHaveBeenCalledTimes(decision === 'save' ? 0 : 1)
    expect(f.source.save).toHaveBeenCalledTimes(decision === 'save' ? 1 : 0)
    expect(f.store.trash).not.toHaveBeenCalled()
    if (decision === 'discard') {
      expect(await f.session.openWorkspace(f.id)).toBe(true)
      expect(f.editor.state.doc.name).toBe('Unsaved file edit')
      expect(f.session.sourceDirty).toBe(true)
      expect(await f.session.save()).toBe(true)
      expect(f.source.save).toHaveBeenCalledTimes(1)
    }
  })

  it('#3226 a new edit during close cleanup cannot silently clear another tab', async () => {
    const f = await backgroundDisk()
    f.confirm.mockResolvedValueOnce('discard')
    vi.mocked(f.bridge.clearRecovery).mockImplementationOnce(async () => {
      f.rename('Changed during cleanup')
      return ok
    })
    expect(await f.session.requestClose()).toBe(false)
    expect(f.session.closeReady).toBe(false)
    expect(f.editor.state.doc.name).toBe('Changed during cleanup')
    expect(f.background()?.dirty).toBe(true)
    expect(f.source.save).not.toHaveBeenCalled()
    f.confirm.mockResolvedValueOnce('cancel')
    expect(await f.session.requestClose()).toBe(false)
    expect(f.confirm).toHaveBeenCalledTimes(2)
  })

  it('#3226 rechecks the visible draft before discarding it after a background write', async () => {
    const f = fixture()
    await f.session.start()
    expect(await f.session.open()).toBe(true)
    f.rename('Save file')
    expect(await f.session.newDocument(blank())).toBe(true)
    f.rename('Initial draft')
    const draftId = f.editor.state.doc.id
    expect(await f.session.flushActiveWorkspaceForTransfer()).toBe(true)
    f.confirm.mockResolvedValueOnce('save').mockResolvedValueOnce('discard')
    f.source.save.mockImplementationOnce(async () => {
      f.rename('Edit during background write')
      return { ...ok, displayName: 'disk.fd' }
    })
    expect(await f.session.requestClose()).toBe(false)
    expect(f.source.save).toHaveBeenCalledTimes(1)
    expect(f.store.trash).not.toHaveBeenCalled()
    expect(f.session.consumeDiscardedLocalDraft(draftId)).toBe(false)
    expect(f.editor.state.doc.name).toBe('Edit during background write')
    expect(f.session.closeReady).toBe(false)
  })

  it('#3226 reopens confirmation for a dirty tab transferred during cleanup', async () => {
    const f = fixture()
    await f.session.start()
    const extra = blank('Transferred tab')
    vi.mocked(f.bridge.clearRecovery).mockImplementationOnce(async () => {
      expect(f.session.addWorkspaceTabs([{
        id: extra.id, name: extra.name,
        source: { handle: '00000000-0000-4000-8000-000000000001', displayName: 'Transferred.fd', dirty: true },
      }])).toBe(true)
      return ok
    })
    expect(await f.session.requestClose()).toBe(false)
    expect(f.session.closeReady).toBe(false)
    expect(f.session.tabsSnapshot()).toContainEqual(expect.objectContaining({ id: extra.id, dirty: true }))
    f.confirm.mockClear()
    f.confirm.mockResolvedValueOnce('cancel')
    expect(await f.session.requestClose()).toBe(false)
    expect(f.confirm).toHaveBeenCalledWith('close')
    expect(f.source.save).not.toHaveBeenCalled()
  })

  it('asks every dirty tab before discarding/clearing any earlier tab', async () => {
    const f = fixture()
    await f.session.start()
    expect(await f.session.open()).toBe(true)
    f.rename('Alpha disk dirty')
    const alphaId = f.editor.state.doc.id
    const beta = blank()
    expect(await f.session.newDocument(beta)).toBe(true)
    f.rename('Draft B edited')
    const betaId = f.editor.state.doc.id
    expect(f.session.tabsSnapshot().map(tab => tab.id)).toEqual([alphaId, betaId])
    expect(f.session.tabsSnapshot().find(tab => tab.id === alphaId)?.dirty).toBe(true)
    expect(f.session.tabsSnapshot().find(tab => tab.id === betaId)?.dirty).toBe(true)

    f.confirm.mockClear()
    f.confirm.mockResolvedValueOnce('discard').mockResolvedValueOnce('cancel')
    expect(await f.session.requestClose()).toBe(false)
    expect(f.confirm).toHaveBeenCalledTimes(2)
    expect(f.store.trash).not.toHaveBeenCalled()
    expect(f.session.tabsSnapshot().map(tab => tab.id)).toEqual([alphaId, betaId])
    expect(f.session.tabsSnapshot().find(tab => tab.id === alphaId)?.dirty).toBe(true)
    expect(f.session.tabsSnapshot().find(tab => tab.id === betaId)?.dirty).toBe(true)
    expect(f.editor.state.doc.id).toBe(betaId)
    expect(f.editor.state.doc.name).toBe('Draft B edited')

    // After all choices confirm, Save/Discard are applied and the close succeeds.
    f.confirm.mockClear()
    f.confirm.mockResolvedValueOnce('discard').mockResolvedValueOnce('discard')
    expect(await f.session.requestClose()).toBe(true)
    expect(f.session.tabsSnapshot().find(tab => tab.id === alphaId)?.dirty).not.toBe(true)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.session.closeReady).toBe(true)
  })

  it.each([
    ['externally changed', { changed: true }],
    ['read-only', { readonly: true }],
  ] as const)('prompts before closing a dirty %s disk-bound document instead of silently clearing recovery', async (_label, access) => {
    const f = fixture()
    await f.session.start()
    expect(await f.session.open()).toBe(true)
    f.rename('Dirty on disk')
    f.emitAccess({ handle: 'source-handle', sourceKind: 'portable', ...access })

    f.confirm.mockClear()
    vi.mocked(f.bridge.clearRecovery).mockClear()
    f.confirm.mockResolvedValueOnce('cancel')
    expect(await f.session.requestClose()).toBe(false)
    expect(f.confirm).toHaveBeenCalledWith('close')
    expect(f.bridge.clearRecovery).not.toHaveBeenCalled()
    expect(f.session.dirty || f.session.sourceDirty).toBe(true)
    expect(f.session.closeReady).toBe(false)

    f.confirm.mockResolvedValueOnce('discard')
    expect(await f.session.requestClose()).toBe(true)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.session.closeReady).toBe(true)
  })

  it('prompts instead of wedging when a dirty workspace document loses its write lease', async () => {
    const f = fixture()
    await f.session.start()
    await f.session.save()
    f.rename('Observer dirty')
    f.session.noteWorkspaceLease(false)

    f.confirm.mockClear()
    f.confirm.mockResolvedValueOnce('cancel')
    expect(await f.session.requestClose()).toBe(false)
    expect(f.confirm).toHaveBeenCalledWith('close')
    expect(f.session.closeReady).toBe(false)
    expect(f.session.dirty).toBe(true)

    f.confirm.mockResolvedValueOnce('discard')
    expect(await f.session.requestClose()).toBe(true)
    expect(f.session.closeReady).toBe(true)
  })
})
