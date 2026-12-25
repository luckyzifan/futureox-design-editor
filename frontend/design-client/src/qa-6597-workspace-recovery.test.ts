import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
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


async function setup(corruption: 'throw'|'bad-json'|'empty') {
  const a = blank('Authoritative'), b = blank('Other'), rect = node('rectangle')
  a.nodes[rect.id] = rect; a.pages[0].children.push(rect.id)
  const docs = new Map<string, WorkspaceOpened>([a,b].map(doc => [doc.id,
    { id: doc.id, name: doc.name, revision: 1, hash: HASH_A1, updatedAt: 1000, deleted: false, documentJson: JSON.stringify(prepareDocument(doc).snapshot()) }]))
  const ws = makeWorkspaceBridge(docs), editor = new Editor(blank('Initial'))
  const bridge: DesktopBridge = {
    version:1, renderPolicy:Object.freeze({cpuOnly:true}), workspace:ws.workspace,
    listCatalog:vi.fn(async()=>({...ok,projects:[],directories:[],files:[]})),
    selectCatalogDirectory:vi.fn(async()=>cancelled),scanCatalogDirectory:vi.fn(async()=>({...ok,directoryId:'d',files:[],truncated:false})),
    openCatalogFile:vi.fn(async()=>cancelled),openDocument:vi.fn(async()=>cancelled),acceptDocument:vi.fn(async()=>ok),
    saveDocument:vi.fn(async()=>cancelled),readRecovery:vi.fn(async()=>cancelled),acceptRecovery:vi.fn(async()=>ok),
    writeRecovery:vi.fn(async()=>ok),clearRecovery:vi.fn(async()=>ok),setDirty:vi.fn(async()=>undefined),
    onCommand:vi.fn(()=>()=>{}),onCloseRequested:vi.fn(()=>()=>{}),respondToClose:vi.fn(async()=>({accepted:true})),
  }
  const session = new DesktopSession(bridge,editor,async()=> 'save');sessions.push(session)
  expect(await session.openWorkspaceAndWait(b.id)).toBe(true)
  const pager = (session as unknown as { workspacePager: import('./workspace-pager').WorkspacePager }).workspacePager
  const read=vi.fn(()=>{if(corruption==='throw')throw Error('corrupt cached bytes');return {json:corruption==='bad-json'?'!bad json':''}})
  expect(pager.put(a.id,{revision:1,name:a.name,hash:HASH_A1,updatedAt:1000,bytes:1024,snapshot:{bytes:1024,read}})).toBe(true)
  return {a,b,rect,docs,ws,editor,session,pager,read}
}

test.each(['throw','bad-json','empty'] as const)('corrupt confirmed warm cache (%s) is evicted and disk authority wins', async corruption => {
  const {a,b,rect,ws,editor,session,read}=await setup(corruption)
  expect(await session.openWorkspaceAndWait(a.id)).toBe(true)
  expect(ws.openCurrent).toHaveBeenCalledWith({id:a.id,revision:1,hash:HASH_A1})
  expect(ws.open).toHaveBeenCalledWith({id:a.id})
  expect(read).toHaveBeenCalledTimes(1)
  expect(editor.state.doc.id).toBe(a.id)
  expect(editor.state.doc.nodes[rect.id]).toBeDefined()
  expect(await session.openWorkspaceAndWait(b.id)).toBe(true)
  expect(await session.openWorkspaceAndWait(a.id)).toBe(true)
  expect(read).toHaveBeenCalledTimes(1)
})


test('unconfirmed warm metadata fails closed without touching the cache or opening disk again', async () => {
  const {a,b,docs,ws,editor,session,read}=await setup('throw')
  const {documentJson:_omit,...meta}=docs.get(a.id)!
  ws.openCurrent.mockResolvedValueOnce({...ok,...meta,hash:HASH_B1})
  expect(await session.openWorkspaceAndWait(a.id)).toBe(false)
  expect(editor.state.doc.id).toBe(b.id)
  expect(read).not.toHaveBeenCalled()
  expect(ws.open).toHaveBeenCalledTimes(1)
})

test.each(['cancelled','error','stale','hash','wrong-id','deleted'] as const)('corrupt cache and invalid disk reply (%s) never adopt, and only retry on later user action', async kind => {
  const {a,b,docs,ws,editor,session,pager,read}=await setup('throw')
  const stored=docs.get(a.id)!
  if(kind==='cancelled')ws.open.mockResolvedValueOnce(cancelled)
  else if(kind==='error')ws.open.mockResolvedValueOnce({status:'error',code:'WORKSPACE_NOT_FOUND',message:'removed'})
  else ws.open.mockResolvedValueOnce({...ok,...stored,
    ...(kind==='stale'?{revision:0}:kind==='hash'?{hash:HASH_B1}:kind==='wrong-id'?{id:b.id}:{deleted:true})})
  expect(await session.openWorkspaceAndWait(a.id)).toBe(false)
  expect(editor.state.doc.id).toBe(b.id)
  expect(read).toHaveBeenCalledTimes(1)
  expect(ws.open).toHaveBeenCalledTimes(2)
  expect(pager.ramEntries.has(a.id)).toBe(false)
  expect(session.consumeUnavailableWorkspaceTab(a.id)).toBe(kind==='error')
  expect(await session.openWorkspaceAndWait(a.id)).toBe(true)
  expect(editor.state.doc.id).toBe(a.id)
  expect(read).toHaveBeenCalledTimes(1)
  expect(ws.open).toHaveBeenCalledTimes(3)
})

test('validated newer authoritative disk revision supersedes corrupt confirmed cache', async () => {
  const {a,docs,ws,editor,session,read}=await setup('empty')
  const stored=docs.get(a.id)!
  ws.open.mockResolvedValueOnce({...ok,...stored,revision:2,hash:HASH_B1})
  expect(await session.openWorkspaceAndWait(a.id)).toBe(true)
  expect(editor.state.doc.id).toBe(a.id)
  expect(read).toHaveBeenCalledTimes(1)
  expect(ws.open).toHaveBeenCalledTimes(2)
})
