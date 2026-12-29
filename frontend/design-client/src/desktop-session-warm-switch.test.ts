import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { LARGE_DOCUMENT_RECLAIM_BYTES } from './renderer-memory-reclaim'
import { blank, node, type DesignDocument } from './model'
import type { DesktopBridge, DesktopResult, WorkspaceBridge, WorkspaceDocument, WorkspaceOpened } from './desktop'
import { DesktopSession } from './desktop-session'
import { prepareDocument } from './prepared-document'

const ok = { status: 'ok' } as const
const cancelled = { status: 'cancelled' } as const
const HASH_A1 = 'a'.repeat(64)
const HASH_A2 = 'b'.repeat(64)
const HASH_B1 = 'c'.repeat(64)

const sessions: DesktopSession[] = []
afterEach(() => {
  sessions.splice(0).forEach(s => s.dispose())
})

function makeWorkspaceBridge(docs: Map<string, WorkspaceOpened>) {
  const open = vi.fn(async ({ id }: { id: string }): Promise<DesktopResult<WorkspaceOpened>> => {
    const found = docs.get(id)
    return found ? { ...ok, ...found } : { status: 'error', code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
  })
  const openCurrent = vi.fn(async ({ id, revision, hash }: { id: string; revision: number; hash: string }): Promise<DesktopResult<WorkspaceDocument & { documentJson?: string }>> => {
    const found = docs.get(id)
    if (!found) return { status: 'error', code: 'WORKSPACE_NOT_FOUND', message: 'missing' }
    if (found.revision === revision && found.hash === hash) {
      const { documentJson: _omit, ...meta } = found
      return { ...ok, ...meta }
    }
    return { ...ok, ...found }
  })
  const commit = vi.fn(async ({ documentJson, expectedRevision }: { documentJson: string; expectedRevision: number | null }): Promise<DesktopResult<WorkspaceDocument>> => {
    const parsed = JSON.parse(documentJson) as DesignDocument
    const revision = (expectedRevision ?? 0) + 1
    const hash = parsed.id.startsWith('a') ? HASH_A1 : HASH_B1
    const entry: WorkspaceOpened = { id: parsed.id, name: parsed.name, revision, hash, updatedAt: Date.now(), deleted: false, documentJson }
    docs.set(parsed.id, entry)
    return { ...ok, id: entry.id, name: entry.name, revision, hash, updatedAt: entry.updatedAt, deleted: false }
  })
  const commitDelta = vi.fn(async ({ id, expectedRevision, delta }: { id: string; expectedRevision: number; mutationId: string; delta: any }): Promise<DesktopResult<WorkspaceDocument>> => {
    const prev = docs.get(id)!
    const parsed = JSON.parse(prev.documentJson) as DesignDocument
    if (delta.name) parsed.name = delta.name
    for (const [nodeId, patch] of Object.entries(delta.nodes ?? {}) as [string, any][]) {
      Object.assign(parsed.nodes[nodeId], patch)
    }
    const revision = expectedRevision + 1
    const entry: WorkspaceOpened = {
      id,
      name: parsed.name,
      revision,
      hash: HASH_A2,
      updatedAt: Date.now(),
      deleted: false,
      documentJson: JSON.stringify(parsed),
    }
    docs.set(id, entry)
    return { ...ok, id, name: entry.name, revision, hash: entry.hash, updatedAt: entry.updatedAt, deleted: false }
  })
  const list = vi.fn(async () => ({
    ...ok,
    documents: [...docs.values()].map(({ documentJson: _omit, ...meta }) => meta),
  }))
  const workspace: WorkspaceBridge = {
    list,
    open,
    openCurrent,
    commit,
    commitDelta,
    revisions: vi.fn(async () => ({ ...ok, revisions: [], hasMore: false })),
    trash: vi.fn(async () => cancelled),
    restore: vi.fn(async () => cancelled),
  }
  return { workspace, open, openCurrent, commit, commitDelta }
}

test('editing via commitDelta keeps warm immutable snapshot so A -> B -> A hits openCurrent with zero SQLite BLOB reads', async () => {
  const docA = blank('Project Alpha')
  docA.id = 'a0000000-0000-4000-8000-000000000001'
  const rectA = node('rectangle')
  docA.nodes = { [rectA.id]: rectA }
  docA.pages[0].children = [rectA.id]

  const docB = blank('Project Beta')
  docB.id = 'b0000000-0000-4000-8000-000000000002'
  const rectB = node('rectangle')
  docB.nodes = { [rectB.id]: rectB }
  docB.pages[0].children = [rectB.id]

  const preparedA = prepareDocument(docA)
  const preparedB = prepareDocument(docB)
  const jsonA = JSON.stringify(preparedA.snapshot())
  const jsonB = JSON.stringify(preparedB.snapshot())

  const docs = new Map<string, WorkspaceOpened>([
    [docA.id, { id: docA.id, name: docA.name, revision: 1, hash: HASH_A1, updatedAt: 1000, deleted: false, documentJson: jsonA }],
    [docB.id, { id: docB.id, name: docB.name, revision: 1, hash: HASH_B1, updatedAt: 2000, deleted: false, documentJson: jsonB }],
  ])
  const ws = makeWorkspaceBridge(docs)
  const editor = new Editor(blank('Initial'))
  const bridge: DesktopBridge = {
    version: 1,
    renderPolicy: Object.freeze({ cpuOnly: true }),
    workspace: ws.workspace,
    listCatalog: vi.fn(async () => ({ ...ok, projects: [], directories: [], files: [] })),
    selectCatalogDirectory: vi.fn(async () => cancelled),
    scanCatalogDirectory: vi.fn(async () => ({ ...ok, directoryId: 'd', files: [], truncated: false })),
    openCatalogFile: vi.fn(async () => cancelled),
    openDocument: vi.fn(async () => cancelled),
    acceptDocument: vi.fn(async () => ok),
    saveDocument: vi.fn(async () => cancelled),
    readRecovery: vi.fn(async () => cancelled),
    acceptRecovery: vi.fn(async () => ok),
    writeRecovery: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    setDirty: vi.fn(async () => undefined),
    onCommand: vi.fn(() => () => {}),
    onCloseRequested: vi.fn(() => () => {}),
    respondToClose: vi.fn(async () => ({ accepted: true })),
  }
  const session = new DesktopSession(bridge, editor, async () => 'save')
  sessions.push(session)

  // 1. Open Project A (cold open from SQLite).
  expect(await session.openWorkspaceAndWait(docA.id)).toBe(true)
  expect(ws.open).toHaveBeenCalledTimes(1)

  // 2. Edit Project A and save -> commits via incremental commitDelta.
  editor.change('Rename Alpha', draft => { draft.name = 'Project Alpha Edited' })
  expect(await session.save()).toBe(true)
  expect(ws.commitDelta).toHaveBeenCalledTimes(1)
  const editedDocARef = editor.state.doc

  // 3. Switch to Project B (cold open from SQLite).
  expect(await session.openWorkspaceAndWait(docB.id)).toBe(true)
  expect(ws.open).toHaveBeenCalledTimes(2)

  // 4. Switch BACK to Project A -> MUST hit warm openCurrent (zero full open!)
  //    AND restore the exact immutable DesignDocument object reference so
  //    DocumentResidencyCache can reuse native GPU tiles immediately.
  expect(await session.openWorkspaceAndWait(docA.id)).toBe(true)
  expect(ws.open).toHaveBeenCalledTimes(2)
  expect(ws.openCurrent).toHaveBeenCalledTimes(1)
  expect(ws.openCurrent).toHaveBeenCalledWith({ id: docA.id, revision: 2, hash: HASH_A2 })
  expect(editor.state.doc).toBe(editedDocARef)
  expect(session.dirty).toBe(false)

  // 5. A follow-up edit on the restored Project A STILL uses commitDelta (workspaceDeltaBase preserved).
  editor.change('Rename Again', draft => { draft.name = 'Project Alpha Third' })
  expect(await session.save()).toBe(true)
  expect(ws.commitDelta).toHaveBeenCalledTimes(2)
})

test.each(['unchanged', 'changed', 'pressure'])('#8067 returning through a large SQLite read respects %s history', async mode => {
  const first = blank('First')
  const second = blank('Second')
  const row = (doc: DesignDocument, hash: string): WorkspaceOpened => ({
    id: doc.id, name: doc.name, hash, revision: 1, updatedAt: 1, deleted: false,
    documentJson: JSON.stringify(prepareDocument(doc).snapshot()),
  })
  // Both full reads cross the pre-parse reclaim threshold. The second
  // document displaces the first from the workspace pager before it parks.
  const large = (json: string) => json.padEnd(LARGE_DOCUMENT_RECLAIM_BYTES + 1, ' ')
  const next = row(second, HASH_B1)
  next.documentJson = large(next.documentJson)
  const docs = new Map([[first.id, row(first, HASH_A1)], [second.id, next]])
  const ws = makeWorkspaceBridge(docs)
  const editor = new Editor(blank())
  const bridge = { version: 1, workspace: ws.workspace, setDirty: async () => undefined, clearRecovery: async () => ok,
    writeRecovery: async () => ok } as unknown as DesktopBridge
  const session = new DesktopSession(bridge, editor, async () => 'save')
  try {
    expect(await session.openWorkspaceAndWait(first.id)).toBe(true)
    editor.change('Rename', draft => { draft.name = 'Edited' })
    expect(await session.save()).toBe(true)
    expect(await session.openWorkspaceAndWait(second.id)).toBe(true)
    const saved = docs.get(first.id)!
    if (mode === 'changed') {
      saved.revision++
      saved.name = 'Other edit'
      saved.documentJson = JSON.stringify({ ...JSON.parse(saved.documentJson), name: saved.name })
    }
    if (mode === 'pressure') session.reclaimInactiveMemory()
    saved.documentJson = large(saved.documentJson)
    expect(await session.openWorkspaceAndWait(first.id)).toBe(true)
    expect(ws.open).toHaveBeenCalledTimes(3)
    expect(editor.state.doc.name).toBe(saved.name)
    expect(editor.canUndo).toBe(mode === 'unchanged')
    if (mode === 'unchanged') {
      editor.undo()
      expect(editor.state.doc.name).toBe('First')
      editor.redo()
      expect(editor.state.doc.name).toBe('Edited')
    }
  } finally { session.dispose(); editor.dispose() }
})
