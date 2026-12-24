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

describe('#5937 readonly .fd Save As and history writes', () => {
  it('Save As to a new writable copy clears readonly state, banner and mutation restriction', async () => {
    const f = fixture()
    await f.session.start()
    const doc = blank('Locked design')
    f.queueOpen({ handle: 'locked-handle', displayName: 'locked.fd', documentJson: JSON.stringify(doc), readonly: true, sourceKey: 'source:locked' })
    expect(await f.session.open()).toBe(true)
    expect(f.session.status).toMatchObject({ fileReadonly: true, sourceName: 'locked.fd' })
    expect(f.editor.readOnly).toBe(true)

    expect(await f.session.save(true)).toBe(true)
    expect(f.saveDocument).toHaveBeenCalledWith(expect.objectContaining({ saveAs: true }))
    expect(f.session.status.fileReadonly).toBe(false)
    expect(f.session.status.sourceName).toBe('copy.fd')
    expect(f.session.status.sourceDirty).toBe(false)
    expect(f.editor.readOnly).toBe(false)
    f.rename('Edited writable copy')
    expect(f.editor.state.doc.name).toBe('Edited writable copy')
    expect(await f.session.save()).toBe(true)
    expect(f.source.save).toHaveBeenCalledWith(expect.objectContaining({ handle: 'save-as-1' }))
    expect(f.source.save.mock.calls.at(-1)![0]).toMatchObject({ handle: 'save-as-1' })
  })

  it.each([
    { label: 'readonly', access: { readonly: true } },
    { label: 'externally locked', access: { externalLock: true } },
  ])('rejects history milestone, label, duplicate and restore writes on a $label document', async ({ access }) => {
    const f = fixture()
    await f.session.start()
    const doc = blank('Protected history')
    f.queueOpen({
      handle: 'protected-handle', displayName: 'protected.fd', documentJson: JSON.stringify(doc),
      sourceKey: 'source:protected', ...access,
    })
    expect(await f.session.open()).toBe(true)
    expect(f.session.status.fileReadonly).toBe(true)
    const id = f.editor.state.doc.id

    await expect(f.session.createWorkspaceMilestone(f.editor.state.doc, null, 'v1')).rejects.toThrow(/只读/)
    await expect(f.session.labelWorkspaceRevision(id, 1, 'rename')).rejects.toThrow(/只读/)
    await expect(f.session.duplicateWorkspaceRevision(id, 1, 'copy')).rejects.toThrow(/只读/)
    expect(await f.session.restoreWorkspace(id, 1, 1)).toBe(false)
    expect(f.session.status.error).toMatch(/只读/)
    expect(f.store.createMilestone).not.toHaveBeenCalled()
    expect(f.store.labelRevision).not.toHaveBeenCalled()
    expect(f.store.duplicateRevision).not.toHaveBeenCalled()
    expect(f.store.restore).not.toHaveBeenCalled()
  })
})
