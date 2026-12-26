import { afterEach, describe, expect, it, vi } from 'vitest'
import { serializeDocumentJson } from './document-compact-json'
import { AUTOSAVE_IDLE_MS } from './buffered-autosave'
import { DesktopSession, type LeaveDecision, type LeaveReason } from './desktop-session'
import type { DesktopBridge, WorkspaceBridge, WorkspaceDocument, WorkspaceOpened } from './desktop'
import { Editor } from './engine'
import { blank, blankForLocale } from './model'

const sessions: DesktopSession[] = []
const ok = { status: 'ok' } as const
const cancelled = { status: 'cancelled' } as const

function fixture(initial = blank()) {
  const rows = new Map<string, WorkspaceOpened>()
  const histories = new Map<string, Map<number, string>>()
  const receipts = new Map<string, WorkspaceDocument>()
  const record = (doc: ReturnType<typeof blank>, revision = 1) => {
    const documentJson = serializeDocumentJson(doc)
    const history = histories.get(doc.id) ?? new Map<number, string>()
    histories.set(doc.id, history)
    history.set(revision, documentJson)
    const row: WorkspaceOpened = {
      id: doc.id, name: doc.name, revision, hash: `hash-${revision}`, updatedAt: revision, deleted: false, documentJson,
    }
    rows.set(doc.id, row)
    return row
  }
  const commit = vi.fn(async (request: { documentJson: string; expectedRevision: number | null; mutationId: string }) => {
    const doc = JSON.parse(request.documentJson)
    const prior = rows.get(doc.id)
    if (receipts.has(request.mutationId)) return { ...ok, ...receipts.get(request.mutationId) }
    if ((prior?.revision ?? null) !== request.expectedRevision)
      return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'new revision' }
    const revision = (prior?.revision ?? 0) + 1
    const row = record({ ...doc, id: doc.id }, revision)
    row.name = doc.name
    receipts.set(request.mutationId, row)
    return { ...ok, ...row }
  })
  const open = vi.fn(async ({ id, revision }: { id: string; revision?: number }) => {
    const row = rows.get(id)
    if (!row) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
    if (revision !== undefined) {
      const documentJson = histories.get(id)?.get(revision)
      if (!documentJson) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing revision' }
      return { ...ok, ...row, revision, documentJson }
    }
    return { ...ok, ...row }
  })
  const trash = vi.fn(async (request: { id: string; expectedRevision: number; mutationId: string; deleted?: boolean }) => {
    const row = rows.get(request.id)
    if (!row) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
    const next = { ...row, deleted: request.deleted ?? true }
    rows.set(request.id, next)
    return { ...ok, ...next }
  })
  const restore = vi.fn(async (request: { id: string; revision: number; expectedRevision: number; mutationId: string }) => {
    const row = rows.get(request.id)
    const documentJson = histories.get(request.id)?.get(request.revision)
    if (!row || !documentJson) return { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
    const revision = Math.max(row.revision, request.expectedRevision) + 1
    const history = histories.get(request.id)
    history?.set(revision, documentJson)
    const next = { ...row, revision, documentJson, updatedAt: Date.now() }
    rows.set(request.id, next)
    return { ...ok, ...next }
  })
  const createMilestone = vi.fn(async (request: { documentJson: string; expectedRevision: number | null; mutationId: string; title: string; note?: string }): Promise<any> => {
    const doc = JSON.parse(request.documentJson)
    const prior = rows.get(doc.id)
    if ((prior?.revision ?? null) !== request.expectedRevision)
      return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'new revision' }
    const revision = (prior?.revision ?? 0) + 1
    const row = record(doc, revision)
    row.milestoneTitle = request.title
    row.milestoneNote = request.note
    row.isMilestone = true
    return { ...ok, ...row }
  })
  const labelRevision = vi.fn(async (request: { id: string; revision: number; title: string; note?: string }) => ({
    ...ok, id: request.id, revision: request.revision, milestoneTitle: request.title,
    ...(request.note ? { milestoneNote: request.note } : {}), isMilestone: true,
  }))
  const store = {
    list: vi.fn(async () => ({ ...ok, documents: [...rows.values()].filter(row => !row.deleted) })),
    open,
    commit,
    trash,
    revisions: vi.fn(async ({ id }: { id: string }) => ({
      ...ok,
      revisions: [...(histories.get(id)?.keys() ?? [])].sort((a, b) => b - a).map(revision => ({
        ...rows.get(id), revision, updatedAt: revision,
      })),
    })),
    restore,
    createMilestone,
    labelRevision,
  } as unknown as WorkspaceBridge
  const releaseDocument = vi.fn(async () => ({ ...ok }))
  const bridge = {
    workspace: store,
    version: 1,
    renderPolicy: { cpuOnly: true },
    readRecovery: vi.fn(async () => cancelled),
    writeRecovery: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    setDirty: vi.fn(async () => {}),
    releaseDocument,
    saveDocument: vi.fn(async () => ({ ...ok, handle: 'fixture', displayName: 'file.fd' })),
  } as unknown as DesktopBridge
  const editor = new Editor(initial)
  const confirm = vi.fn(async (_reason: LeaveReason): Promise<LeaveDecision> => 'discard')
  const session = new DesktopSession(bridge, editor, confirm)
  sessions.push(session)
  const rename = (name: string) => editor.change('Rename', draft => { draft.name = name })
  return { editor, session, bridge, store, rows, histories, record, rename, confirm, commit, open, trash, restore, createMilestone, labelRevision, releaseDocument }
}

afterEach(() => {
  sessions.splice(0).forEach(session => session.dispose())
  vi.useRealTimers()
})

describe('#4450 milestone save lifecycle', () => {
  it('saves a named version through the save state machine, updates the baseline and keeps a named draft out of the trash', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.session.start()
    expect(await f.session.replace(blankForLocale('zh-CN'))).toBe(true)
    const draftId = f.editor.state.doc.id
    f.rename('Named draft')
    expect(f.session.dirty).toBe(true)
    const saved = await f.session.createWorkspaceMilestone(f.editor.state.doc, null, 'Release v1', 'Ready')
    expect(saved).toMatchObject({ id: draftId, revision: 1, name: 'Named draft', milestoneTitle: 'Release v1' })
    expect(f.createMilestone).toHaveBeenCalledTimes(1)
    expect(f.createMilestone.mock.calls[0][0]).toMatchObject({
      expectedRevision: null, title: 'Release v1', note: 'Ready',
    })
    expect(JSON.parse(f.createMilestone.mock.calls[0][0].documentJson).name).toBe('Named draft')
    expect(f.commit).not.toHaveBeenCalled()
    expect(f.session.status).toMatchObject({ dirty: false, revision: 1, operation: 'idle' })
    expect(f.session.tabsSnapshot()).toContainEqual(expect.objectContaining({ id: draftId, persisted: true, dirty: false }))
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 100)
    expect(f.commit).not.toHaveBeenCalled()
    expect(f.createMilestone).toHaveBeenCalledTimes(1)
    f.confirm.mockClear()
    expect(await f.session.closeWorkspaceTab(draftId)).toBe(true)
    expect(f.confirm).not.toHaveBeenCalled()
    expect(f.trash).not.toHaveBeenCalled()
  })

  it('uses the milestone revision as the next save baseline and exposes no stale dirty state', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.session.start()
    await f.session.replace(blankForLocale('zh-CN'))
    const id = f.editor.state.doc.id
    f.rename('First')
    await f.session.createWorkspaceMilestone(f.editor.state.doc, null, 'v1')
    expect(f.session.dirty).toBe(false)
    f.rename('After milestone')
    expect(f.session.dirty).toBe(true)
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 100)
    expect(f.commit).toHaveBeenCalledTimes(1)
    expect(f.commit.mock.calls[0][0]).toMatchObject({ expectedRevision: 1 })
    expect(f.session.status).toMatchObject({ dirty: false, revision: 2 })
  })

  it('serializes milestone labels through the save state machine and reports backend failures', async () => {
    const f = fixture()
    await f.session.start()
    f.rename('Label target')
    await f.session.save()
    const id = f.editor.state.doc.id
    const labelled = await f.session.labelWorkspaceRevision(id, 1, 'v1', 'note')
    expect(labelled).toMatchObject({ revision: 1, milestoneTitle: 'v1', milestoneNote: 'note', isMilestone: true })
    expect(f.labelRevision).toHaveBeenCalledWith({ id, revision: 1, title: 'v1', note: 'note' })
    f.createMilestone.mockResolvedValueOnce({ status: 'error', code: 'WORKSPACE_WRITE_FAILED', message: 'not written' })
    f.rename('Still unsaved')
    await expect(f.session.createWorkspaceMilestone(f.editor.state.doc, 1, 'v2')).rejects.toThrow('not written')
    expect(f.session.dirty).toBe(true)
    expect(f.session.status.error).toBe('not written')
  })
})

describe('#4450 history restore lifecycle', () => {
  it('confirms before discarding a dirty current document instead of flushing it as a new revision', async () => {
    const f = fixture()
    await f.session.start()
    f.rename('Original')
    expect(await f.session.save()).toBe(true)
    const id = f.editor.state.doc.id
    f.rename('Second saved')
    expect(await f.session.save()).toBe(true)
    f.rename('Unwanted dirty edit')
    const commits = f.commit.mock.calls.length
    f.confirm.mockResolvedValueOnce('cancel')
    expect(await f.session.restoreWorkspace(id, 1, 2)).toBe(false)
    expect(f.confirm).toHaveBeenLastCalledWith('revert')
    expect(f.restore).not.toHaveBeenCalled()
    expect(f.editor.state.doc.name).toBe('Unwanted dirty edit')
    f.confirm.mockResolvedValueOnce('discard')
    expect(await f.session.restoreWorkspace(id, 1, 2)).toMatchObject({ revision: 3 })
    expect(f.restore).toHaveBeenCalledWith(expect.objectContaining({ id, revision: 1, expectedRevision: 2 }))
    expect(f.commit.mock.calls.length).toBe(commits)
    expect(f.editor.state.doc.name).toBe('Original')
    expect(f.editor.canUndo).toBe(false)
    expect(f.session.status).toMatchObject({ dirty: false, revision: 3 })
  })

  it('names the target history revision in the dirty restore prompt and saves the current version first when chosen', async () => {
    const f = fixture()
    await f.session.start()
    f.rename('Original')
    expect(await f.session.save()).toBe(true)
    const id = f.editor.state.doc.id
    f.rename('Second saved')
    expect(await f.session.save()).toBe(true)
    f.rename('Unwanted dirty edit')
    let prompt: { reason: string; name?: string; targetRevision?: number } | undefined
    f.confirm.mockImplementationOnce(async reason => {
      prompt = {
        reason,
        name: f.session.pendingLeaveDocumentName,
        targetRevision: f.session.pendingLeaveTargetRevision,
      }
      return 'save'
    })
    const commits = f.commit.mock.calls.length
    const restored = await f.session.restoreWorkspace(id, 1, 2)
    expect(prompt).toEqual({ reason: 'revert', name: 'Unwanted dirty edit', targetRevision: 1 })
    expect(f.session.pendingLeaveTargetRevision).toBeUndefined()
    expect(f.session.pendingLeaveDocumentName).toBeUndefined()
    expect(f.commit.mock.calls.length).toBe(commits + 1)
    expect(f.restore).toHaveBeenCalledWith(expect.objectContaining({ id, revision: 1, expectedRevision: 3 }))
    expect(restored).toMatchObject({ revision: 4 })
    expect(f.editor.state.doc.name).toBe('Original')
  })

  it('clears a stale history-list conflict and write block when the dialog refreshes', async () => {
    const f = fixture()
    await f.session.start()
    f.rename('First')
    expect(await f.session.save()).toBe(true)
    const id = f.editor.state.doc.id
    f.rename('Second')
    expect(await f.session.save()).toBe(true)
    expect(await f.session.restoreWorkspace(id, 1, 1)).toBe(false)
    expect(f.session.status).toMatchObject({
      conflict: true,
      conflictSource: 'workspace',
      error: '历史列表已过期，请刷新后再恢复；当前画布已保留',
    })
    f.session.clearHistoryConflict()
    expect(f.session.status).toMatchObject({ conflict: false })
    expect(f.session.status.error).toBeUndefined()
    f.rename('After refresh')
    expect(await f.session.save()).toBe(true)
    expect(f.rows.get(id)?.name).toBe('After refresh')
  })

  it('clears a stale undo stack when restoring the history of an inactive tab', async () => {
    const f = fixture()
    const alpha = blank('Alpha')
    const beta = blank('Beta')
    f.record(alpha)
    f.record(beta)
    await f.session.start(undefined, { deferLatest: true })
    expect(await f.session.openWorkspace(beta.id)).toBe(true)
    f.rename('Beta stale edit')
    expect(await f.session.save()).toBe(true)
    expect(f.editor.canUndo).toBe(true)
    expect(await f.session.openWorkspace(alpha.id)).toBe(true)
    expect(f.editor.state.doc.id).toBe(alpha.id)
    const restored = await f.session.restoreWorkspace(beta.id, 1, 2)
    expect(restored).toBeTruthy()
    expect(f.editor.state.doc.id).toBe(beta.id)
    expect(f.editor.state.doc.name).toBe('Beta')
    expect(f.editor.canUndo).toBe(false)
    f.editor.undo()
    expect(f.editor.state.doc.name).toBe('Beta')
  })
})

describe('#4862 home write protection for background open tabs', () => {
  it('rejects trashing a background open tab without prompting or mutating it', async () => {
    const f = fixture()
    await f.session.start()
    f.rename('Base')
    await f.session.save()
    const baseId = f.editor.state.doc.id
    expect(await f.session.replace(blankForLocale('zh-CN'))).toBe(true)
    const draftId = f.editor.state.doc.id
    f.rename('Dirty draft')
    expect(await f.session.openWorkspace(baseId)).toBe(true)
    expect(f.session.tabsSnapshot().some(tab => tab.id === draftId)).toBe(true)
    const row = f.rows.get(draftId)
    expect(row).toBeDefined()
    const revision = row?.revision ?? 1
    f.confirm.mockClear()
    f.trash.mockClear()
    await expect(f.session.trashWorkspace({ id: draftId, revision }, true)).rejects.toThrow('已在标签页中打开')
    expect(f.confirm).not.toHaveBeenCalled()
    expect(f.trash).not.toHaveBeenCalled()
    expect(f.session.tabsSnapshot().some(tab => tab.id === draftId)).toBe(true)
    expect(f.session.isWorkspacePersisted(draftId)).toBe(true)
    expect(f.session.activeDocumentId).toBe(baseId)
  })
})


describe('#5139 close all persisted local documents', () => {
  it('closes all three real session tabs, creates one fresh blank, and reopens the last document without changing saved revisions', async () => {
    const f = fixture()
    await f.session.start()
    f.rename('Alpha saved')
    expect(await f.session.save()).toBe(true)
    const alpha = f.editor.state.doc.id
    const beta = blank('Beta saved'), gamma = blank('Gamma saved')
    f.record(beta); f.record(gamma)
    expect(f.session.addWorkspaceTab(beta.id, beta.name)).toBe(true)
    expect(f.session.addWorkspaceTab(gamma.id, gamma.name)).toBe(true)
    const ids = [alpha, beta.id, gamma.id]
    const saved = ids.map(id => f.rows.get(id)?.documentJson)
    expect(f.session.tabsSnapshot().map(t => t.id)).toEqual(ids)
    for (const id of ids) expect(await f.session.closeWorkspaceTab(id)).toBe(true)
    const fresh = f.editor.state.doc.id
    expect(ids).not.toContain(fresh)
    expect(f.session.tabsSnapshot().map(t => t.id)).toEqual([fresh])
    expect(f.editor.canUndo).toBe(false)
    expect(f.confirm).not.toHaveBeenCalled()
    expect(await f.session.requestWorkspaceTab(gamma.id)).toBe(true)
    expect(f.editor.state.doc.id).toBe(gamma.id)
    expect(f.editor.state.doc.name).toBe(gamma.name)
    expect(ids.map(id => f.rows.get(id)?.documentJson)).toEqual(saved)
    expect(ids.map(id => f.rows.get(id)?.revision)).toEqual([1, 1, 1])
    expect(f.trash).not.toHaveBeenCalled()
  })
})

it('#7755 stale milestone revisions cannot authorize a newer write', async()=>{
  const f=fixture()
  await f.session.start()
  f.rename('First')
  await f.session.save()
  f.rename('Second')
  await f.session.save()
  expect(f.session.status.revision).toBe(2)
  await expect(f.session.createWorkspaceMilestone(f.editor.state.doc,1,'Old')).rejects.toThrow()
  expect(f.createMilestone).not.toHaveBeenCalled()
  expect(f.session.status.conflict).toBe(true)
})

it('#7755 queued tabs resume after an automation save and opened background tabs cannot be purged',async()=>{
  const f=fixture()
  await f.session.start()
  const next=f.record(blank('Second'))
  const id=f.editor.state.doc.id
  const guard={documentId:id,session:f.editor.sessionGeneration,expectedRevision:f.editor.state.version}
  const save=f.session.automationWorkspace('workspace.save',{mutationId:'save_a',expectedStorageRevision:null},guard,new AbortController().signal)
  const queued=f.session.openWorkspaceAndWait(next.id)
  const saved=await save
  expect(await queued).toBe(true)
  expect(f.editor.state.doc.id).toBe(next.id)
  const purge=vi.fn(async()=>cancelled)
  Object.assign(f.store,{purge})
  await expect(f.session.purgeWorkspaceFile(saved)).rejects.toThrow()
  expect(purge).not.toHaveBeenCalled()
})
