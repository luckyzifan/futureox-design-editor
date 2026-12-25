import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { DesktopSession } from './desktop-session'
import type { DesktopBridge, FileAccessNotice, WorkspaceBridge, WorkspaceOpened } from './desktop'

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

function fixture() {
  const rows = new Map<string, WorkspaceOpened>()
  const recordRow = (doc: DesignDocument, revision: number, name = doc.name): WorkspaceOpened => {
    const row: WorkspaceOpened = {
      id: doc.id, name, revision, hash: `hash-${revision}`, updatedAt: revision,
      deleted: false, documentJson: JSON.stringify(doc),
    }
    rows.set(doc.id, row)
    return row
  }
  const store = {
    list: vi.fn(async () => ({ ...ok, documents: [...rows.values()].filter(row => !row.deleted) })),
    head: vi.fn(async ({ id }: { id: string }) => rows.has(id)
      ? { ...ok, ...rows.get(id)! }
      : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    open: vi.fn(async ({ id }: { id: string }) => {
      const row = rows.get(id)
      return row ? { ...ok, ...row } : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
    }),
    commit: vi.fn(async (request: { documentJson: string; expectedRevision: number | null }) => {
      const doc = JSON.parse(request.documentJson) as DesignDocument
      const prior = rows.get(doc.id)
      if ((prior?.revision ?? null) !== request.expectedRevision)
        return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'revision changed' }
      return { ...ok, ...recordRow(doc, (prior?.revision ?? 0) + 1) }
    }),
    trash: vi.fn(async () => { throw new Error('unused') }),
    revisions: vi.fn(async () => ({ ...ok, revisions: [] })),
    restore: vi.fn(async () => { throw new Error('unused') }),
  } as unknown as WorkspaceBridge

  const disk = new Map<string, DiskEntry>()
  const source = {
    save: vi.fn(async (request: { handle: string; documentJson?: string }) => {
      const entry = disk.get(request.handle)
      if (!entry) return { status: 'error' as const, code: 'SOURCE_UNAVAILABLE', message: 'missing handle' }
      if (request.documentJson !== undefined) entry.documentJson = request.documentJson
      return { ...ok, displayName: entry.displayName }
    }),
    open: vi.fn(async () => ({ status: 'error' as const, code: 'SOURCE_UNAVAILABLE', message: 'unused' })),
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

  let fileAccess: ((access: FileAccessNotice) => void) | undefined
  const bridge = {
    workspace: store,
    source,
    version: 1,
    renderPolicy: { cpuOnly: true },
    openDocument: vi.fn(async () => nextOpen),
    acceptDocument: vi.fn(async () => ok),
    releaseDocument: vi.fn(async () => ok),
    saveDocument: vi.fn(async () => ({ status: 'error' as const, code: 'UNUSED', message: 'unused' })),
    clearRepresentedFile: vi.fn(async () => ok),
    readRecovery: vi.fn(async () => cancelled),
    writeRecovery: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    setDirty: vi.fn(async () => {}),
    onFileAccess: vi.fn((listener: (access: FileAccessNotice) => void) => {
      fileAccess = listener
      return () => {}
    }),
  } as unknown as DesktopBridge

  const editor = new Editor(blank())
  const session = new DesktopSession(bridge, editor, vi.fn(async () => 'discard' as const))
  sessions.push(session)
  return { editor, session, bridge, store, rows, source, disk, queueOpen, fileAccess: () => fileAccess }
}

function addDirtyShape(editor: Editor) {
  const shape = node('rectangle', 10, 20, 100, 60)
  editor.change('Add uncommitted shape', draft => {
    draft.nodes[shape.id] = shape
    draft.pages[0].children.push(shape.id)
  })
  return shape
}

afterEach(() => {
  sessions.splice(0).forEach(session => session.dispose())
  vi.useRealTimers()
})

describe('#6007 LocalHome duplicate never writes the bound external .fd', () => {
  it('copies uncommitted canvas edits through SQLite without overwriting the external file', async () => {
    const f = fixture()
    await f.session.start()
    const external = blank('External design')
    f.queueOpen({
      handle: 'external-handle', displayName: 'external-dup-test.fd',
      documentJson: JSON.stringify(external), sourceKey: 'source:external',
    })
    expect(await f.session.open()).toBe(true)
    const originalDiskJson = f.disk.get('external-handle')!.documentJson
    expect(f.rows.has(external.id)).toBe(true)

    const shape = addDirtyShape(f.editor)
    expect(f.session.dirty).toBe(true)
    expect(f.session.sourceDirty).toBe(true)
    expect(f.source.save).not.toHaveBeenCalled()

    expect(await f.session.duplicateWorkspaceFile(external.id)).toBe(true)

    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.disk.get('external-handle')!.documentJson).toBe(originalDiskJson)
    const working = JSON.parse(f.rows.get(external.id)!.documentJson) as DesignDocument
    expect(working.nodes[shape.id]).toBeDefined()
    const copies = [...f.rows.values()].filter(row => row.name.includes('副本'))
    expect(copies).toHaveLength(1)
    expect(copies[0].id).not.toBe(external.id)
    expect((JSON.parse(copies[0].documentJson) as DesignDocument).nodes[shape.id]).toBeDefined()
    // The local working copy saved, but the external disk source remains dirty.
    expect(f.session.sourceDirty).toBe(true)
  })

  it.each([
    { label: 'read-only', notice: { readonly: true } },
    { label: 'externally locked', notice: { externalLock: true } },
    { label: 'externally changed', notice: { changed: true } },
  ])('duplicates a dirty working copy when the external .fd becomes $label', async ({ notice }) => {
    const f = fixture()
    await f.session.start()
    const external = blank('Protected external design')
    f.queueOpen({
      handle: 'protected-handle', displayName: 'protected.fd',
      documentJson: JSON.stringify(external), sourceKey: 'source:protected',
    })
    expect(await f.session.open()).toBe(true)
    const shape = addDirtyShape(f.editor)
    f.fileAccess()!({ handle: 'protected-handle', sourceKind: 'portable', ...notice })
    expect(f.session.dirty).toBe(true)
    expect(f.session.status.fileReadonly || f.session.status.externalChange).toBe(true)

    expect(await f.session.duplicateWorkspaceFile(external.id)).toBe(true)

    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.disk.get('protected-handle')!.documentJson).toBe(JSON.stringify(external))
    const copies = [...f.rows.values()].filter(row => row.name.includes('副本'))
    expect(copies).toHaveLength(1)
    expect((JSON.parse(copies[0].documentJson) as DesignDocument).nodes[shape.id]).toBeDefined()
  })

  it('duplicates an untouched read-only external .fd', async () => {
    const f = fixture()
    await f.session.start()
    const external = blank('Read-only external')
    f.queueOpen({
      handle: 'readonly-handle', displayName: 'readonly.fd',
      documentJson: JSON.stringify(external), sourceKey: 'source:readonly', readonly: true,
    })
    expect(await f.session.open()).toBe(true)
    expect(f.session.status.fileReadonly).toBe(true)

    expect(await f.session.duplicateWorkspaceFile(external.id)).toBe(true)

    expect(f.source.save).not.toHaveBeenCalled()
    expect([...f.rows.values()].filter(row => row.name.includes('副本'))).toHaveLength(1)
  })
})
