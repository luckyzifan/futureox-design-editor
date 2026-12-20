import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTOSAVE_IDLE_MS } from './buffered-autosave'
import { DesktopSession, type LeaveDecision } from './desktop-session'
import type { DesktopBridge, WorkspaceBridge, WorkspaceDocument, WorkspaceOpened } from './desktop'
import { Editor } from './engine'
import { blank, blankForLocale, node } from './model'

const sessions: DesktopSession[] = []
const ok = { status: 'ok' } as const
const cancelled = { status: 'cancelled' } as const
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }

function fixture(initial = blank('Base')) {
  const rows = new Map<string, WorkspaceOpened>()
  const receipts = new Map<string, WorkspaceDocument>()
  const store: WorkspaceBridge = {
    list: vi.fn(async () => ({ ...ok, documents: [...rows.values()].filter(row => !row.deleted) })),
    open: vi.fn(async ({ id }) => rows.has(id) && !rows.get(id)!.deleted
      ? { ...ok, ...rows.get(id)! }
      : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }),
    commit: vi.fn(async request => {
      const document = JSON.parse(request.documentJson)
      const prior = rows.get(document.id)
      if (receipts.has(request.mutationId)) return { ...ok, ...receipts.get(request.mutationId)! }
      if ((prior?.revision ?? null) !== request.expectedRevision)
        return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'new revision' }
      const row: WorkspaceOpened = {
        id: document.id,
        name: document.name,
        revision: (prior?.revision || 0) + 1,
        hash: 'fixture-hash',
        updatedAt: Date.now(),
        deleted: false,
        documentJson: request.documentJson,
      }
      rows.set(document.id, row)
      receipts.set(request.mutationId, row)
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
  const bridge = {
    workspace: store,
    version: 1,
    renderPolicy: { cpuOnly: true },
    readRecovery: vi.fn(async () => cancelled),
    writeRecovery: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    setDirty: vi.fn(async () => {}),
    saveDocument: vi.fn(async () => ({ ...ok, handle: 'fixture', displayName: 'file.fd' })),
  } as unknown as DesktopBridge
  const editor = new Editor(initial)
  const confirm = vi.fn(async (): Promise<LeaveDecision> => 'discard')
  const session = new DesktopSession(bridge, editor, confirm)
  sessions.push(session)
  const rename = (name: string) => editor.change('Rename', draft => { draft.name = name })
  return { editor, session, bridge, store, rows, confirm, rename }
}

afterEach(() => {
  sessions.splice(0).forEach(session => session.dispose())
  vi.useRealTimers()
})

async function dirtyLocalDraft(f: ReturnType<typeof fixture>) {
  await f.session.start()
  await f.session.save()
  expect(await f.session.replace(blankForLocale('zh-CN'))).toBe(true)
  const draftId = f.editor.state.doc.id
  f.editor.change('Draw draft', draft => {
    const rect = node('rectangle', 10, 10, 60, 40)
    draft.nodes[rect.id] = rect
    draft.pages[0].children.push(rect.id)
  })
  return draftId
}

describe('#4380 tab close state and cache cleanup', () => {
  it('closing a non-current modified local draft with Don’t Save returns idle and keeps editing/autosave alive', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const draftId = await dirtyLocalDraft(f)
    const baseId = f.rows.has(draftId) ? [...f.rows.keys()].find(id => id !== draftId)! : ''
    const keep = blank('Keep')
    f.rows.set(keep.id, { id: keep.id, name: keep.name, revision: 1, hash: 'keep', updatedAt: 1, deleted: false, documentJson: JSON.stringify(keep) })
    expect(await f.session.openWorkspace(keep.id)).toBe(true)
    expect(f.session.tabsSnapshot().some(tab => tab.id === draftId)).toBe(true)
    const forgetHistory = vi.spyOn(f.editor, 'forgetDocumentHistory')
    const forgetView = vi.spyOn(f.editor, 'forgetWorkspaceTabView')
    const forgetPause = vi.spyOn(f.editor, 'forgetSketchSmartLayoutPause')
    f.confirm.mockClear()
    f.confirm.mockResolvedValueOnce('discard')

    expect(await f.session.closeWorkspaceTab(draftId)).toBe(true)
    expect(f.confirm).toHaveBeenCalledWith('tab')
    expect(f.store.trash).toHaveBeenCalledWith(expect.objectContaining({ id: draftId, deleted: true }))
    expect(f.session.tabsSnapshot().some(tab => tab.id === draftId)).toBe(false)
    expect(f.session.tabsSnapshot().some(tab => tab.id === keep.id)).toBe(true)
    expect(f.session.status).toMatchObject({ operation: 'idle', busy: false, transitioning: false })
    expect(f.editor.state.doc.id).toBe(keep.id)
    expect(forgetHistory).toHaveBeenCalledWith(draftId)
    expect(forgetView).toHaveBeenCalledWith(draftId)
    expect(forgetPause).toHaveBeenCalledWith(draftId)
    expect(baseId === '' || f.rows.has(baseId) || f.rows.get(baseId)?.deleted).toBeTruthy()

    // The surviving document still edits and autosaves after the tab closes.
    const previousCommits = vi.mocked(f.store.commit).mock.calls.length
    f.rename('Keep editing after discard')
    expect(f.session.status).toMatchObject({ operation: 'idle', busy: false, dirty: true })
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50)
    expect(vi.mocked(f.store.commit).mock.calls.length).toBeGreaterThan(previousCommits)
    expect(f.rows.get(keep.id)?.name).toBe('Keep editing after discard')
    expect(f.session.status).toMatchObject({ operation: 'idle', busy: false, dirty: false })
  })

  it.each(['save', 'cancel'] as const)('non-current modified local draft close with %s keeps the session idle and tabs consistent', async decision => {
    const f = fixture()
    const draftId = await dirtyLocalDraft(f)
    const keep = blank('Keep')
    f.rows.set(keep.id, { id: keep.id, name: keep.name, revision: 1, hash: 'keep', updatedAt: 1, deleted: false, documentJson: JSON.stringify(keep) })
    expect(await f.session.openWorkspace(keep.id)).toBe(true)
    f.confirm.mockClear()
    f.confirm.mockResolvedValueOnce(decision)
    const result = await f.session.closeWorkspaceTab(draftId)
    expect(result).toBe(decision === 'save')
    expect(f.session.status).toMatchObject({ operation: 'idle', busy: false })
    expect(f.session.tabsSnapshot().some(tab => tab.id === draftId)).toBe(decision === 'cancel')
    if (decision === 'save') expect(f.store.trash).not.toHaveBeenCalled()
    if (decision === 'cancel') expect(f.store.trash).not.toHaveBeenCalled()
  })

  it.each(['discard', 'save', 'cancel'] as const)('closing the active modified local draft with %s cleans up and returns idle', async decision => {
    vi.useFakeTimers()
    const f = fixture()
    const draftId = await dirtyLocalDraft(f)
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50)
    expect(f.rows.get(draftId)).toBeDefined()
    const baseId = [...f.rows.keys()].find(id => id !== draftId)!
    const forgetHistory = vi.spyOn(f.editor, 'forgetDocumentHistory')
    f.confirm.mockClear()
    f.confirm.mockResolvedValueOnce(decision)
    const closed = await f.session.closeWorkspaceTab(draftId)
    expect(closed).toBe(decision !== 'cancel')
    expect(f.confirm).toHaveBeenCalledWith('tab')
    expect(f.session.status).toMatchObject({ operation: 'idle', busy: false })
    if (decision === 'cancel') {
      expect(f.editor.state.doc.id).toBe(draftId)
      expect(f.session.tabsSnapshot().some(tab => tab.id === draftId)).toBe(true)
      expect(f.store.trash).not.toHaveBeenCalled()
      return
    }
    expect(f.session.tabsSnapshot().some(tab => tab.id === draftId)).toBe(false)
    expect(f.editor.state.doc.id).not.toBe(draftId)
    expect(f.editor.state.doc.id).toBe(baseId)
    expect(forgetHistory).toHaveBeenCalledWith(draftId)
    if (decision === 'discard') expect(f.store.trash).toHaveBeenCalledWith(expect.objectContaining({ id: draftId, deleted: true }))
    const currentId = f.editor.state.doc.id
    f.rename('Edit after active close')
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50)
    expect(f.rows.get(currentId)?.name).toBe('Edit after active close')
    expect(f.session.status).toMatchObject({ operation: 'idle', busy: false, dirty: false })
  })

  it('whole-window close still retains the confirmed close guard until cancellation (negative control)', async () => {
    const f = fixture()
    await f.session.start()
    await f.session.save()
    f.rename('Window dirty')
    f.confirm.mockResolvedValueOnce('discard')
    expect(await f.session.requestClose()).toBe(true)
    expect(f.session.status).toMatchObject({ operation: 'close', busy: true })
    f.session.cancelClose()
    expect(f.session.status).toMatchObject({ operation: 'idle', busy: false })
    expect(await f.session.save()).toBe(true)
  })
})

describe('#4392 new design preserves the existing draft tab', () => {
  it('creates a second tab without prompting and restores the modified draft on switch back', async () => {
    const f = fixture()
    await f.session.start()
    await f.session.save()
    const baseId = f.editor.state.doc.id
    expect(await f.session.replace(blankForLocale('zh-CN'))).toBe(true)
    const draftId = f.editor.state.doc.id
    f.rename('Draft with work')
    const commits = vi.mocked(f.store.commit).mock.calls.length
    f.confirm.mockClear()
    f.confirm.mockResolvedValue('cancel')

    const nextDocument = blankForLocale('zh-CN')
    expect(await f.session.newDocument(nextDocument)).toBe(true)
    await flush()
    expect(f.confirm).not.toHaveBeenCalled()
    expect(f.store.trash).not.toHaveBeenCalled()
    expect(f.editor.state.doc.id).toBe(nextDocument.id)
    expect(f.session.status).toMatchObject({ operation: 'idle', busy: false })
    const tabs = f.session.tabsSnapshot()
    expect(tabs.some(tab => tab.id === draftId)).toBe(true)
    expect(tabs.some(tab => tab.id === nextDocument.id)).toBe(true)
    expect(tabs.some(tab => tab.id === baseId)).toBe(true)
    expect(vi.mocked(f.store.commit).mock.calls.length).toBeGreaterThan(commits)
    expect(f.rows.get(draftId)?.name).toBe('Draft with work')

    expect(await f.session.openWorkspace(draftId)).toBe(true)
    expect(f.editor.state.doc.id).toBe(draftId)
    expect(f.editor.state.doc.name).toBe('Draft with work')
    expect(f.confirm).not.toHaveBeenCalled()
  })

  it('keeps replace() single-document semantics for non-new-document callers (negative control)', async () => {
    const f = fixture()
    await f.session.start()
    await f.session.save()
    expect(await f.session.replace(blankForLocale('zh-CN'))).toBe(true)
    const draftId = f.editor.state.doc.id
    f.rename('Dirty replacement draft')
    f.confirm.mockClear()
    f.confirm.mockResolvedValueOnce('cancel')
    expect(await f.session.replace(blank('Replacement'))).toBe(false)
    expect(f.confirm).toHaveBeenCalledWith('new')
    expect(f.editor.state.doc.id).toBe(draftId)
  })
})
