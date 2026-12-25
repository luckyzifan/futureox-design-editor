import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { DesktopSession } from './desktop-session'
import type { DesktopBridge, WorkspaceBridge, WorkspaceOpened } from './desktop'

const video = vi.hoisted(() => ({ calls: [] as string[], release: undefined as undefined | (() => void) }))
vi.mock('./local-video-fill', () => ({
  readLocalVideoFill: vi.fn(async (file: File) => {
    video.calls.push(file.name)
    if (video.calls.length === 1) await new Promise<void>(resolve => { video.release = resolve })
    return { image: 'poster', video: 'video', width: 12, height: 8 }
  }),
}))

import { appendVideoFiles, StaleImageImport } from './append-image-files'

const sessions: DesktopSession[] = []
const ok = { status: 'ok' } as const
const cancelled = { status: 'cancelled' } as const

type DiskEntry = { displayName: string; documentJson: string; readonly?: boolean; externalLock?: boolean; sourceKey?: string }

function fixture() {
  const rows = new Map<string, WorkspaceOpened>()
  const revisions = new Map<string, WorkspaceOpened[]>()
  const recordRow = (doc: DesignDocument, revision: number, name = doc.name): WorkspaceOpened => {
    const documentJson = JSON.stringify(doc)
    const row: WorkspaceOpened = { id: doc.id, name, revision, hash: `hash-${revision}`, updatedAt: revision, deleted: false, documentJson }
    rows.set(doc.id, row)
    revisions.set(doc.id, [row, ...(revisions.get(doc.id) ?? []).filter(entry => entry.revision !== revision)])
    return row
  }
  const commit = vi.fn(async (request: { documentJson: string; expectedRevision: number | null; mutationId?: string }) => {
    const doc = JSON.parse(request.documentJson) as DesignDocument
    const prior = rows.get(doc.id)
    if ((prior?.revision ?? null) !== request.expectedRevision)
      return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'revision changed' }
    return { ...ok, ...recordRow(doc, (prior?.revision ?? 0) + 1) }
  })
  const store = {
    list: vi.fn(async () => ({ ...ok, documents: [...rows.values()].filter(row => !row.deleted) })),
    head: vi.fn(async ({ id }: { id: string }) => rows.has(id)
      ? { ...ok, ...rows.get(id)! }
      : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    open: vi.fn(async ({ id, revision }: { id: string; revision?: number }) => {
      const row = rows.get(id)
      if (!row || row.deleted) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
      if (revision !== undefined) {
        const entry = revisions.get(id)?.find(candidate => candidate.revision === revision)
        if (!entry) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing revision' }
        return { ...ok, ...entry }
      }
      return { ...ok, ...row }
    }),
    commit,
    trash: vi.fn(async (request: { id: string; expectedRevision: number; deleted?: boolean }) => {
      const row = rows.get(request.id)
      if (!row) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
      const next = { ...row, deleted: request.deleted ?? true }
      rows.set(request.id, next)
      return { ...ok, ...next }
    }),
    revisions: vi.fn(async ({ id }: { id: string }) => ({ ...ok, revisions: revisions.get(id) ?? [] })),
    restore: vi.fn(async () => ({ status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' })),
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
      return { ...ok, handle, displayName: entry.displayName, documentJson: entry.documentJson, readonly: entry.readonly, externalLock: entry.externalLock, ...(entry.sourceKey ? { sourceKey: entry.sourceKey } : {}) }
    }),
    reveal: vi.fn(async () => ok),
  }
  let nextOpen: Record<string, unknown> = cancelled
  const queueOpen = (open: { handle: string; displayName: string; documentJson: string; sourceKey?: string }) => {
    disk.set(open.handle, { displayName: open.displayName, documentJson: open.documentJson, ...(open.sourceKey ? { sourceKey: open.sourceKey } : {}) })
    nextOpen = { ...ok, ...open }
  }
  let fileAccess: ((access: { handle?: string; changed?: boolean; readonly?: boolean; externalLock?: boolean }) => void) | undefined
  const bridge = {
    workspace: store, source, version: 1, renderPolicy: { cpuOnly: true },
    openDocument: vi.fn(async () => nextOpen), acceptDocument: vi.fn(async () => ok), releaseDocument: vi.fn(async () => ok),
    clearRepresentedFile: vi.fn(async () => ok), saveDocument: vi.fn(async () => ({ ...ok, handle: 'copy', displayName: 'copy.fd' })),
    readRecovery: vi.fn(async () => cancelled), writeRecovery: vi.fn(async () => ok), clearRecovery: vi.fn(async () => ok),
    setDirty: vi.fn(async () => {}),
    onFileAccess: vi.fn((callback: typeof fileAccess) => { fileAccess = callback; return () => { fileAccess = undefined } }),
  } as unknown as DesktopBridge
  const editor = new Editor(blank())
  const confirm = vi.fn(async (): Promise<'discard' | 'save' | 'cancel'> => 'discard')
  const session = new DesktopSession(bridge, editor, confirm)
  sessions.push(session)
  return { editor, session, bridge, store, commit, source, rows, queueOpen, confirm, notifyAccess: (access: Parameters<NonNullable<typeof fileAccess>>[0]) => fileAccess?.(access) }
}

afterEach(() => {
  sessions.splice(0).forEach(session => session.dispose())
  delete (globalThis as { document?: unknown }).document
  video.calls.length = 0
  video.release = undefined
  vi.useRealTimers()
})

describe('#6156 window transfer source safety', () => {
  it('prepareWorkspaceMerge keeps a dirty .fd working copy unsaved to disk, preserves its binding, and freezes edits until release', async () => {
    const f = fixture()
    await f.session.start()
    const doc = blank('Disk design')
    f.queueOpen({ handle: 'source-handle', displayName: 'Disk.fd', documentJson: JSON.stringify(doc), sourceKey: 'source:disk' })
    expect(await f.session.open()).toBe(true)
    const id = f.editor.state.doc.id
    f.editor.change('Dirty edit', draft => { draft.name = 'Unsaved disk edit' })
    expect(await f.session.flushActiveWorkspaceForTransfer()).toBe(true)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.session.sourceDirty).toBe(true)
    const documents = await f.session.prepareWorkspaceMerge()
    expect(documents).toEqual([{ id, name: 'Unsaved disk edit', source: { handle: 'source-handle', dirty: true, externalChanged: false } }])
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.session.sourceDirty).toBe(true)
    const version = f.editor.state.version
    expect(f.editor.change('Blocked merge edit', draft => { draft.name = 'Should not apply' })?.status).toBe('rejected')
    expect(f.editor.state.version).toBe(version)
    expect(await f.session.requestWorkspaceTab(id)).toBe(false)
    expect(await f.session.finalizeWorkspaceMerge()).toBe(true)
    f.session.releaseWorkspaceMerge()
    expect(f.editor.change('Allowed after release', draft => { draft.name = 'Edited after abort' })?.status).toBe('committed')
  })

  it('refuses inactive .fd Save when the source is readonly or externally changed and never overwrites disk', async () => {
    const f = fixture()
    await f.session.start()
    const alpha = blank('Alpha disk')
    f.queueOpen({ handle: 'alpha-handle', displayName: 'alpha.fd', documentJson: JSON.stringify(alpha), sourceKey: 'source:alpha' })
    expect(await f.session.open()).toBe(true)
    const alphaId = f.editor.state.doc.id
    f.editor.change('Dirty alpha', draft => { draft.name = 'Dirty alpha' })
    const beta = blank('Beta local')
    f.rows.set(beta.id, { id: beta.id, name: beta.name, revision: 1, hash: 'beta', updatedAt: 1, deleted: false, documentJson: JSON.stringify(beta) })
    expect(await f.session.openWorkspace(beta.id)).toBe(true)
    expect(f.session.sourceNameFor(alphaId)).toBe('alpha.fd')

    f.notifyAccess({ handle: 'alpha-handle', readonly: true })
    f.confirm.mockResolvedValueOnce('save')
    expect(await f.session.closeWorkspaceTab(alphaId)).toBe(false)
    expect(f.source.save).not.toHaveBeenCalled()

    f.notifyAccess({ handle: 'alpha-handle', readonly: false, changed: true })
    f.confirm.mockResolvedValueOnce('save')
    expect(await f.session.closeWorkspaceTab(alphaId)).toBe(false)
    expect(f.source.save).not.toHaveBeenCalled()
  })

  it('closing a dirty .fd tab with Don\'t Save discards its working copy and marks it unreopenable from history', async () => {
    const f = fixture()
    await f.session.start()
    const doc = blank('Discard disk')
    f.queueOpen({ handle: 'discard-handle', displayName: 'discard.fd', documentJson: JSON.stringify(doc), sourceKey: 'source:discard' })
    expect(await f.session.open()).toBe(true)
    const id = f.editor.state.doc.id
    f.editor.change('Dirty discard', draft => { draft.name = 'Dirty discard' })
    expect(await f.session.flushActiveWorkspaceForTransfer()).toBe(true)
    f.confirm.mockResolvedValueOnce('discard')
    expect(await f.session.closeWorkspaceTab(id)).toBe(true)
    expect(f.source.save).not.toHaveBeenCalled()
    expect(f.session.consumeDiscardedLocalDraft(id)).toBe(true)
    expect(f.store.trash).toHaveBeenCalledWith(expect.objectContaining({ id, deleted: true }))
    expect(f.session.tabsSnapshot().some(tab => tab.id === id)).toBe(false)
  })

  it('#5975 switching to a portable .fd clears stale workspace-observer state and transferred .fd tabs keep saving to their disk source', async () => {
    const portable = fixture()
    await portable.session.start()
    portable.session.noteWorkspaceLease(false)
    expect(portable.session.status.workspaceObserver).toBe(true)
    expect(portable.editor.readOnly).toBe(true)
    delete (portable.bridge as unknown as { source?: unknown }).source
    const diskDoc = blank('Portable disk')
    portable.queueOpen({ handle: 'portable-handle', displayName: 'portable.fd', documentJson: JSON.stringify(diskDoc) })
    expect(await portable.session.open()).toBe(true)
    expect(portable.session.status.workspaceObserver).toBe(false)
    expect(portable.editor.readOnly).toBe(false)
    portable.editor.change('Portable edit', draft => { draft.name = 'Edited portable' })
    expect(await portable.session.save()).toBe(true)
    expect(vi.mocked(portable.bridge.saveDocument!)).toHaveBeenCalled()

    const merged = fixture()
    await merged.session.start()
    const beta = blank('Beta disk')
    const betaHandle = '10000000-0000-4000-8000-000000000099'
    merged.queueOpen({ handle: betaHandle, displayName: 'beta.fd', documentJson: JSON.stringify(beta), sourceKey: 'source:beta' })
    merged.rows.set(beta.id, { id: beta.id, name: beta.name, revision: 1, hash: 'beta-hash', updatedAt: 1, deleted: false, documentJson: JSON.stringify(beta) })
    expect(merged.session.addWorkspaceTabs([
      { id: beta.id, name: beta.name, source: { handle: betaHandle, displayName: 'beta.fd', sourceKey: 'source:beta' } },
    ])).toBe(true)
    expect(await merged.session.openWorkspaceAndWait(beta.id)).toBe(true)
    merged.editor.change('Merged edit', draft => { draft.name = 'Edited beta' })
    expect(await merged.session.save()).toBe(true)
    expect(merged.source.save).toHaveBeenCalledWith(expect.objectContaining({ handle: betaHandle }))
    expect(JSON.parse((merged.source.save.mock.calls.at(-1)![0] as { documentJson: string }).documentJson).name).toBe('Edited beta')
  })

  it('addWorkspaceTabs adds all merged tabs atomically even while a file operation is active and installs transferred source bindings', async () => {
    const f = fixture()
    await f.session.start()
    const doc = blank('Current')
    f.queueOpen({ handle: 'current-handle', displayName: 'current.fd', documentJson: JSON.stringify(doc), sourceKey: 'source:current' })
    expect(await f.session.open()).toBe(true)
    f.editor.change('Dirty current', draft => { draft.name = 'Current edited' })
    const original = f.commit.getMockImplementation()!
    let release!: () => void
    f.commit.mockImplementationOnce((request: Parameters<typeof original>[0]) => new Promise(resolve => {
      release = () => resolve(original(request))
    }))
    const saving = f.session.save()
    await vi.waitFor(() => expect(release).toBeDefined())
    const beta = blank('Beta')
    const gamma = blank('Gamma')
    expect(f.session.addWorkspaceTabs([
      { id: beta.id, name: 'Beta', source: { handle: '10000000-0000-4000-8000-000000000001', displayName: 'beta.fd', sourceKey: 'source:beta', dirty: true, readonly: true } },
      { id: gamma.id, name: 'Gamma' },
    ])).toBe(true)
    expect(f.session.tabsSnapshot().map(tab => tab.id)).toEqual([f.editor.state.doc.id, beta.id, gamma.id])
    expect(f.session.sourceNameFor(beta.id)).toBe('beta.fd')
    release()
    await saving
    expect(f.session.addWorkspaceTabs([{ id: '10000000-0000-4000-8000-000000000002', name: 'Bad', source: { handle: 'not-a-handle', displayName: 'bad.fd' } }])).toBe(false)
    expect(f.session.tabsSnapshot().some(tab => tab.name === 'Bad')).toBe(false)
  })
})

describe('#6157 history, closed-tab and video boundaries', () => {
  it('drops a cached tab history when the newly loaded document version differs', () => {
    const doc = blank('Alpha')
    const rect = node('rectangle', 0, 0, 20, 20)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    try {
      editor.change('Version 2', draft => { draft.name = 'Alpha v2' })
      expect(editor.canUndo).toBe(true)
      editor.load(blank('Other'), false, false, true)
      const newer: DesignDocument = { ...doc, name: 'Alpha v3 from window 2' }
      editor.load(newer, false, false, true)
      expect(editor.state.doc.name).toBe('Alpha v3 from window 2')
      expect(editor.canUndo).toBe(false)
      editor.undo()
      expect(editor.state.doc.name).toBe('Alpha v3 from window 2')
    } finally { editor.dispose() }
  })

  it('multi-video placement stops after a tab switch instead of inserting later files into the new tab', async () => {
    const editor = new Editor(blank('Videos'))
    try {
      ;(globalThis as { document?: unknown }).document = { querySelector: () => ({ clientWidth: 800, clientHeight: 600 }) }
      const errors: unknown[] = []
      const files = [{ name: 'one.mp4', size: 1 }, { name: 'two.mp4', size: 1 }] as File[]
      const pending = appendVideoFiles(editor, files, error => errors.push(error))
      await vi.waitFor(() => expect(video.release).toBeDefined())
      editor.load(blank('Switched tab'))
      const before = Object.keys(editor.state.doc.nodes).length
      video.release!()
      await pending
      expect(video.calls).toEqual(['one.mp4'])
      expect(errors[0]).toBeInstanceOf(StaleImageImport)
      expect(Object.keys(editor.state.doc.nodes)).toHaveLength(before)
      expect(editor.state.doc.name).toBe('Switched tab')
    } finally { editor.dispose() }
  })
})
