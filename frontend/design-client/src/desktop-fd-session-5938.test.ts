import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { blank, type DesignDocument } from './model'
import { DesktopSession } from './desktop-session'
import type { DesktopBridge, WorkspaceBridge, WorkspaceOpened } from './desktop'

const sessions: DesktopSession[] = []
const ok = { status: 'ok' } as const
const cancelled = { status: 'cancelled' } as const

type DiskEntry = {
  displayName: string
  documentJson: string
  readonly?: boolean
  externalLock?: boolean
  sourceKey?: string
}

function fixture(initial = blank()) {
  const rows = new Map<string, WorkspaceOpened>()
  const revisions = new Map<string, WorkspaceOpened[]>()
  const recordRow = (doc: DesignDocument, revision: number, name = doc.name): WorkspaceOpened => {
    const documentJson = JSON.stringify(doc)
    const row: WorkspaceOpened = {
      id: doc.id, name, revision, hash: `hash-${revision}`, updatedAt: revision,
      deleted: false, documentJson,
    }
    rows.set(doc.id, row)
    revisions.set(doc.id, [row, ...(revisions.get(doc.id) ?? []).filter(entry => entry.revision !== revision)])
    return row
  }
  const store = {
    list: vi.fn(async () => ({ ...ok, documents: [...rows.values()].filter(row => !row.deleted) })),
    head: vi.fn(async ({ id }: { id: string }) => rows.has(id)
      ? { ...ok, ...rows.get(id)! }
      : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    open: vi.fn(async ({ id, revision }: { id: string; revision?: number }) => {
      const row = rows.get(id)
      if (!row) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
      if (revision !== undefined) {
        const entry = revisions.get(id)?.find(candidate => candidate.revision === revision)
        if (!entry) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing revision' }
        return { ...ok, ...entry }
      }
      return { ...ok, ...row }
    }),
    commit: vi.fn(async (request: { documentJson: string; expectedRevision: number | null }) => {
      const doc = JSON.parse(request.documentJson) as DesignDocument
      const prior = rows.get(doc.id)
      if ((prior?.revision ?? null) !== request.expectedRevision)
        return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'revision changed' }
      return { ...ok, ...recordRow(doc, (prior?.revision ?? 0) + 1) }
    }),
    trash: vi.fn(async (request: { id: string }) => ({ ...ok, ...rows.get(request.id)!, deleted: true })),
    revisions: vi.fn(async ({ id }: { id: string }) => ({ ...ok, revisions: revisions.get(id) ?? [] })),
    restore: vi.fn(async (request: { id: string; revision: number; expectedRevision: number }) => {
      const row = rows.get(request.id)
      const entry = revisions.get(request.id)?.find(candidate => candidate.revision === request.revision)
      if (!row || !entry) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
      const doc = JSON.parse(entry.documentJson) as DesignDocument
      return { ...ok, ...recordRow(doc, Math.max(row.revision, request.expectedRevision) + 1) }
    }),
    createMilestone: vi.fn(async (request: { documentJson: string; expectedRevision: number | null; title: string }) => {
      const doc = JSON.parse(request.documentJson) as DesignDocument
      const prior = rows.get(doc.id)
      if ((prior?.revision ?? null) !== request.expectedRevision)
        return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'revision changed' }
      return { ...ok, ...recordRow(doc, (prior?.revision ?? 0) + 1, request.title) }
    }),
    labelRevision: vi.fn(async (request: { id: string; revision: number; title: string }) => ({
      ...ok, id: request.id, revision: request.revision, milestoneTitle: request.title, isMilestone: true,
    })),
    duplicateRevision: vi.fn(async (request: { sourceId: string; revision: number; newId: string; newName: string }) => {
      const source = revisions.get(request.sourceId)?.find(entry => entry.revision === request.revision)
      const doc = source ? JSON.parse(source.documentJson) as DesignDocument : blank(request.newName)
      const row = recordRow({ ...doc, id: request.newId, name: request.newName }, 1, request.newName)
      return { ...ok, ...row }
    }),
  } as unknown as WorkspaceBridge

  const disk = new Map<string, DiskEntry>()
  const source = {
    save: vi.fn(async (request: { handle: string; documentJson?: string }) => {
      const entry = disk.get(request.handle)
      if (!entry) return { status: 'error' as const, code: 'SOURCE_UNAVAILABLE', message: 'missing handle' }
      if (request.documentJson !== undefined) entry.documentJson = request.documentJson
      return { ...ok, displayName: entry.displayName }
    }),
    open: vi.fn(async ({ handle }: { handle: string }) => {
      const entry = disk.get(handle)
      if (!entry) return { status: 'error' as const, code: 'SOURCE_UNAVAILABLE', message: 'missing handle' }
      return {
        ...ok, handle: `${handle}-reopened`, displayName: entry.displayName, documentJson: entry.documentJson,
        readonly: entry.readonly, externalLock: entry.externalLock, ...(entry.sourceKey ? { sourceKey: entry.sourceKey } : {}),
      }
    }),
    reveal: vi.fn(async () => ok),
  }

  let nextOpen: Record<string, unknown> = cancelled
  const queueOpen = (open: { handle: string; displayName: string; documentJson: string } & Partial<Omit<DiskEntry, 'displayName' | 'documentJson'>>) => {
    disk.set(open.handle, {
      displayName: open.displayName, documentJson: open.documentJson,
      ...(open.readonly === undefined ? {} : { readonly: open.readonly }),
      ...(open.externalLock === undefined ? {} : { externalLock: open.externalLock }),
      ...(open.sourceKey === undefined ? {} : { sourceKey: open.sourceKey }),
    })
    nextOpen = { ...ok, ...open }
  }
  let saveAsCount = 0
  const saveDocument = vi.fn(async (request: { handle?: string; documentJson: string; saveAs?: boolean; documentName?: string }) => {
    if (request.saveAs || !request.handle) {
      const handle = `save-as-${++saveAsCount}`
      const entry: DiskEntry = { displayName: 'copy.fd', documentJson: request.documentJson, sourceKey: `key-copy-${saveAsCount}` }
      disk.set(handle, entry)
      return { ...ok, handle, displayName: entry.displayName, sourceKey: entry.sourceKey }
    }
    const entry = disk.get(request.handle)
    if (!entry) return { status: 'error' as const, code: 'SOURCE_UNAVAILABLE', message: 'missing handle' }
    entry.documentJson = request.documentJson
    return { ...ok, handle: request.handle, displayName: entry.displayName }
  })
  const releaseDocument = vi.fn(async () => ok)
  const acceptDocument = vi.fn(async () => ok)
  const bridge = {
    workspace: store,
    source,
    version: 1,
    renderPolicy: { cpuOnly: true },
    openDocument: vi.fn(async () => nextOpen),
    openPickedFile: vi.fn(async () => nextOpen),
    acceptDocument,
    releaseDocument,
    saveDocument,
    clearRepresentedFile: vi.fn(async () => ok),
    readRecovery: vi.fn(async () => cancelled),
    writeRecovery: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    setDirty: vi.fn(async () => {}),
    onFileAccess: vi.fn(() => () => {}),
  } as unknown as DesktopBridge
  const editor = new Editor(initial)
  const confirm = vi.fn(async () => 'discard' as const)
  const session = new DesktopSession(bridge, editor, confirm)
  sessions.push(session)
  const rename = (name: string) => editor.change('Rename', draft => { draft.name = name })
  return { editor, session, bridge, store, rows, revisions, source, disk, confirm, rename, queueOpen, saveDocument, releaseDocument, acceptDocument }
}

afterEach(() => {
  sessions.splice(0).forEach(session => session.dispose())
  vi.useRealTimers()
})

describe('#5938 .fd reopen and dropped-file binding', () => {
  it('reopening the same source path focuses the existing readonly tab instead of forking an unbound writable copy', async () => {
    const f = fixture()
    await f.session.start()
    const doc = blank('Readonly reopened')
    const open = { handle: 'ro-open-1', displayName: 'ro.fd', documentJson: JSON.stringify(doc), readonly: true, sourceKey: 'source:same-path' }
    f.queueOpen(open)
    expect(await f.session.open()).toBe(true)
    const id = f.editor.state.doc.id
    expect(f.rows.has(id)).toBe(true)
    expect(f.session.tabsSnapshot()).toHaveLength(1)

    f.queueOpen({ ...open, handle: 'ro-open-2' })
    expect(await f.session.open()).toBe(true)
    expect(f.editor.state.doc.id).toBe(id)
    expect(f.session.tabsSnapshot().filter(tab => tab.id === id)).toHaveLength(1)
    expect(f.session.tabsSnapshot()).toHaveLength(1)
    expect(f.session.status).toMatchObject({ fileReadonly: true, sourceName: 'ro.fd' })
    expect(f.editor.readOnly).toBe(true)
    expect(f.releaseDocument).toHaveBeenCalledWith({ handle: 'ro-open-2', forget: true })
    expect(f.saveDocument).not.toHaveBeenCalled()
  })

  it('reopening a bound source from another tab switches back to the existing readonly tab', async () => {
    const f = fixture()
    await f.session.start()
    const locked = blank('Locked tab')
    f.queueOpen({ handle: 'locked-tab', displayName: 'locked.fd', documentJson: JSON.stringify(locked), readonly: true, sourceKey: 'source:locked-tab' })
    expect(await f.session.open()).toBe(true)
    const lockedId = f.editor.state.doc.id

    const other = blank('Other tab')
    f.queueOpen({ handle: 'other-tab', displayName: 'other.fd', documentJson: JSON.stringify(other), sourceKey: 'source:other-tab' })
    expect(await f.session.open()).toBe(true)
    const otherId = f.editor.state.doc.id
    expect(f.session.tabsSnapshot().map(tab => tab.id).sort()).toEqual([lockedId, otherId].sort())
    expect(f.session.status.fileReadonly).toBe(false)

    f.queueOpen({ handle: 'locked-tab-2', displayName: 'locked.fd', documentJson: JSON.stringify(locked), readonly: true, sourceKey: 'source:locked-tab' })
    expect(await f.session.open()).toBe(true)
    expect(f.editor.state.doc.id).toBe(lockedId)
    expect(f.session.status).toMatchObject({ fileReadonly: true, sourceName: 'locked.fd' })
    expect(f.editor.readOnly).toBe(true)
    expect(f.session.tabsSnapshot()).toHaveLength(2)
    expect(f.releaseDocument).toHaveBeenCalledWith({ handle: 'locked-tab-2', forget: true })
    expect(f.saveDocument).not.toHaveBeenCalled()
  })

  it('still forks a same-ID portable copy when the disk path differs from the bound source', async () => {
    const f = fixture()
    await f.session.start()
    const doc = blank('Original bound file')
    f.queueOpen({ handle: 'original', displayName: 'original.fd', documentJson: JSON.stringify(doc), sourceKey: 'source:original' })
    expect(await f.session.open()).toBe(true)
    const originalId = f.editor.state.doc.id

    const copy = { ...doc, name: 'Different path copy' }
    f.queueOpen({ handle: 'different-path', displayName: 'copy.fd', documentJson: JSON.stringify(copy), sourceKey: 'source:copy' })
    expect(await f.session.open()).toBe(true)
    expect(f.editor.state.doc.id).not.toBe(originalId)
    expect(f.editor.state.doc.name).toBe('Different path copy')
    expect(f.releaseDocument).toHaveBeenCalledWith({ handle: 'different-path' })
    expect(f.session.status.sourceName).toBeUndefined()
    expect(f.session.tabsSnapshot().length).toBeGreaterThanOrEqual(2)
  })

  it('dropped .fd openPicked uses the same source binding so Save and Revert work', async () => {
    const f = fixture()
    await f.session.start()
    const doc = blank('Dropped design')
    f.queueOpen({ handle: 'picked-handle', displayName: 'dropped.fd', documentJson: JSON.stringify(doc), sourceKey: 'source:dropped' })
    expect(await f.session.openPicked(new File(['{}'], 'dropped.fd'))).toBe(true)
    expect(f.session.status).toMatchObject({ sourceName: 'dropped.fd', fileReadonly: false })
    f.rename('Dropped edit')
    expect(await f.session.save()).toBe(true)
    expect(f.source.save).toHaveBeenCalledWith(expect.objectContaining({ handle: 'picked-handle' }))
    f.rename('Local unsaved change')
    expect(await f.session.revert()).toBe(true)
    expect(f.source.open).toHaveBeenCalledWith({ handle: 'picked-handle' })
    expect(f.editor.state.doc.name).toBe('Dropped edit')
    expect(f.session.status.fileReadonly).toBe(false)
  })
})

describe('#3226 leaving a disk-backed working copy', () => {
  function file(name: string) {
    const doc = blank(name)
    return { id: doc.id, handle: name, sourceKey: 'source:' + name, displayName: name + '.fd', documentJson: JSON.stringify(doc) }
  }

  it.each([{ changed: true }, { externalLock: true }, { readonly: true }, { changed: false }])(
    'keeps the unsaved edit in SQLite across a tab switch with %j', async notice => {
      const f = fixture(), a = file('A'), b = file('B')
      await f.session.start()
      f.queueOpen(a)
      expect(await f.session.open()).toBe(true)
      f.rename('Pending A')
      f.session.noteFileAccess({ handle: a.handle, sourceKind: 'portable', ...notice })
      expect(f.session.dirty).toBe(true)
      f.queueOpen(b)
      expect(await f.session.open()).toBe(true)
      expect(f.rows.get(a.id)?.name).toBe('Pending A')
      expect(await f.session.openWorkspace(a.id)).toBe(true)
      expect(f.editor.state.doc.name).toBe('Pending A')
      expect(f.session.status).toMatchObject({
        sourceName: a.displayName, sourceDirty: true,
        fileReadonly: 'readonly' in notice || 'externalLock' in notice, externalChange: 'changed' in notice && notice.changed,
      })
      if (!('changed' in notice) || notice.changed) expect(await f.session.save()).toBe(false)
      expect(f.disk.get(a.handle)?.documentJson).toBe(a.documentJson)
      expect(f.source.save).not.toHaveBeenCalled()
      expect(f.saveDocument).not.toHaveBeenCalled()
      expect(f.confirm).not.toHaveBeenCalled()
    },
  )

  it('keeps the edited canvas when a protected source cannot be checkpointed locally', async () => {
    const f = fixture(), a = file('A'), b = file('B')
    await f.session.start()
    f.queueOpen(b)
    expect(await f.session.open()).toBe(true)
    f.queueOpen(a)
    expect(await f.session.open()).toBe(true)
    f.rename('Keep on canvas')
    f.session.noteFileAccess({ handle: a.handle, changed: true })
    vi.mocked(f.store.commit).mockResolvedValueOnce(cancelled)
    expect(await f.session.openWorkspace(b.id)).toBe(false)
    expect(f.editor.state.doc).toMatchObject({ id: a.id, name: 'Keep on canvas' })
    expect(f.session.dirty).toBe(true)
    expect(f.session.sourceDirty).toBe(true)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.rows.get(a.id)?.name).toBe('A')
  })

  it('refuses a duplicate open if the outgoing canvas changed during the workspace read', async () => {
    const f = fixture(), a = file('A'), b = file('B')
    await f.session.start()
    f.queueOpen(a)
    expect(await f.session.open()).toBe(true)
    f.queueOpen(b)
    expect(await f.session.open()).toBe(true)
    const head = await f.store.open({ id: a.id })
    expect(head.status).toBe('ok')
    vi.mocked(f.store.open).mockImplementationOnce(async () => {
      f.rename('Late edit')
      return head
    })
    f.queueOpen({ ...a, handle: 'duplicate' })
    expect(await f.session.open()).toBe(false)
    expect(f.editor.state.doc).toMatchObject({ id: b.id, name: 'Late edit' })
    expect(f.session.sourceDirty).toBe(true)
    expect(f.editor.canUndo).toBe(true)
    expect(f.releaseDocument).toHaveBeenCalledWith({ handle: 'duplicate', forget: true })
    expect(f.source.save).not.toHaveBeenCalled()
  })

  it('rejects an older workspace reply when reopening a source already bound to another tab', async () => {
    const f = fixture(), a = file('A'), b = file('B')
    await f.session.start()
    f.queueOpen(a)
    expect(await f.session.open()).toBe(true)
    const old = await f.store.open({ id: a.id })
    expect(old.status).toBe('ok')
    f.rename('Saved locally')
    f.queueOpen(b)
    expect(await f.session.open()).toBe(true)
    expect(f.rows.get(a.id)?.name).toBe('Saved locally')
    vi.mocked(f.store.open).mockResolvedValueOnce(old)
    f.queueOpen({ ...a, handle: 'duplicate' })
    expect(await f.session.open()).toBe(false)
    expect(f.editor.state.doc.id).toBe(b.id)
    expect(f.releaseDocument).toHaveBeenCalledWith({ handle: 'duplicate', forget: true })
    expect(await f.session.openWorkspace(a.id)).toBe(true)
    expect(f.editor.state.doc.name).toBe('Saved locally')
    expect(f.session.sourceDirty).toBe(true)
  })

  it.each([false, true])('a duplicate grant cannot undo a retained handle lock (inactive %s)', async inactive => {
    const f = fixture(), a = file('A'), b = file('B')
    await f.session.start()
    f.queueOpen(a)
    expect(await f.session.open()).toBe(true)
    if (inactive) {
      f.queueOpen(b)
      expect(await f.session.open()).toBe(true)
    }
    f.session.noteFileAccess({ handle: a.handle, externalLock: true })
    f.queueOpen({ ...a, handle: 'duplicate', readonly: false, externalLock: false })
    expect(await f.session.open()).toBe(true)
    expect(f.editor.state.doc.id).toBe(a.id)
    expect(f.session.status.fileReadonly).toBe(true)
    expect(f.editor.readOnly).toBe(true)
    expect(f.releaseDocument).toHaveBeenCalledWith({ handle: 'duplicate', forget: true })
    f.session.noteFileAccess({ handle: a.handle, externalLock: false, readonly: false })
    expect(f.editor.readOnly).toBe(false)
  })
})
