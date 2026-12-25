import { afterEach, expect, test, vi } from 'vitest'
import { deflateSync } from 'node:zlib'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import type { DesktopBridge, DesktopResult, WorkspaceBridge, WorkspaceDocument, WorkspaceOpened } from './desktop'
import { DesktopSession } from './desktop-session'
import { prepareDocument } from './prepared-document'
// @ts-expect-error Actual desktop host codec is an ESM module.
import { ResidentDocumentCodec } from '../../design-desktop/src/resident-document-codec.mjs'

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


test('saved zlib document returns through real DesktopSession after ten tabs, repeatedly', async () => {
  const original = Array.from({ length: 10 }, (_, i) => {
    const doc = blank('Project ' + i), rect = node('rectangle')
    rect.name = 'Shape ' + '布局🙂'.repeat(512)
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    return prepareDocument(doc).snapshot()
  })
  const docs = new Map<string, WorkspaceOpened>(original.map(doc =>
    [doc.id, { id: doc.id, name: doc.name, revision: 1, hash: HASH_A1, updatedAt: 1000, deleted: false, documentJson: JSON.stringify(doc) }]))
  const ws = makeWorkspaceBridge(docs)
  delete ws.workspace.commitDelta
  const editor = new Editor(blank('Initial')), codec = new ResidentDocumentCodec(2 ** 20)
  let compressedReceipts = 0
  const bridge: DesktopBridge = {
    version: 1, renderPolicy: Object.freeze({ cpuOnly: true }), workspace: ws.workspace,
    documentCodec: {
      encoding: 'json-stringify-v1', encode: async value => JSON.stringify(value), decode: async value => JSON.parse(value),
      encodeIncremental: async request => {
        const receipt = codec.encode(request, { compressThresholdBytes: 1 })
        if (receipt.utf8) {
          compressedReceipts++
          return { owner: receipt.owner, sequence: receipt.sequence, documentDeflate: new Uint8Array(deflateSync(receipt.utf8, { level: 1 })) }
        }
        return receipt
      },
    },
    listCatalog: vi.fn(async () => ({ ...ok, projects: [], directories: [], files: [] })),
    selectCatalogDirectory: vi.fn(async () => cancelled),
    scanCatalogDirectory: vi.fn(async () => ({ ...ok, directoryId: 'd', files: [], truncated: false })),
    openCatalogFile: vi.fn(async () => cancelled), openDocument: vi.fn(async () => cancelled),
    acceptDocument: vi.fn(async () => ok), saveDocument: vi.fn(async () => cancelled),
    readRecovery: vi.fn(async () => cancelled), acceptRecovery: vi.fn(async () => ok),
    writeRecovery: vi.fn(async () => ok), clearRecovery: vi.fn(async () => ok),
    setDirty: vi.fn(async () => undefined), onCommand: vi.fn(() => () => {}),
    onCloseRequested: vi.fn(() => () => {}), respondToClose: vi.fn(async () => ({ accepted: true })),
  }
  const session = new DesktopSession(bridge, editor, async () => 'save')
  sessions.push(session)
  const first = original[0].id
  expect(await session.openWorkspaceAndWait(first)).toBe(true)
  editor.change('Edit', draft => { draft.name = 'Saved 布局🙂' })
  expect(await session.save()).toBe(true)
  expect(compressedReceipts).toBeGreaterThan(0)
  expect(ws.commit).toHaveBeenCalledTimes(1)
  const expected = JSON.stringify(editor.state.doc)
  const pager = (session as unknown as { workspacePager: { ramEntries: ReadonlyMap<string, unknown>; stats(): { swapEntries: number; swapPageIns: number } } }).workspacePager
  for (let cycle = 0; cycle < 2; cycle++) {
    for (const doc of original.slice(1)) expect(await session.openWorkspaceAndWait(doc.id)).toBe(true)
    expect(pager.ramEntries.has(first)).toBe(false)
    expect(pager.stats().swapEntries).toBeGreaterThan(0)
    const previous = pager.stats().swapPageIns
    expect(await session.openWorkspaceAndWait(first)).toBe(true)
    expect(pager.stats().swapPageIns).toBeGreaterThan(previous)
    expect(JSON.stringify(editor.state.doc)).toBe(expected)
    expect(session.dirty).toBe(false)
  }
})
