import { createHash } from 'node:crypto'
import { deflateSync as zlibDeflateSync } from 'node:zlib'
import { deflateSync } from 'fflate'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import type { DesktopBridge, DesktopResult, WorkspaceBridge, WorkspaceDocument, WorkspaceOpened } from './desktop'
import { DesktopSession } from './desktop-session'
import { prepareDocument } from './prepared-document'
import {
  createDeflateDocumentText,
  hasMaterializedDocumentJson,
  materializeDocumentJson,
  sameDocumentText,
} from './resident-document-encoder'
import { WorkspacePager, type WorkspacePageEntry } from './workspace-pager'
// @ts-expect-error The actual desktop codec is an ESM host module.
import { ResidentDocumentCodec } from '../../design-desktop/src/resident-document-codec.mjs'

const ok = { status: 'ok' } as const
const cancelled = { status: 'cancelled' } as const

const sessions: DesktopSession[] = []
afterEach(() => {
  sessions.splice(0).forEach(s => s.dispose())
})

function sha256(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

function makeDoc(index: number, prefix: string, hexGroup: string, nodeCount = 1, textPayload = ''): DesignDocument {
  const doc = blank(`${prefix} ${index}`)
  doc.id = `${hexGroup}0000-0000-4000-8000-${String(index).padStart(12, '0')}`
  const children: string[] = []
  for (let i = 0; i < nodeCount; i++) {
    const item = textPayload ? node('text', 10 + i * 12, 20, 200, 40) : node('rectangle', 10 + index + i, 20, 120, 80)
    item.name = `${prefix} Layer ${i}`
    if (textPayload && item.kind === 'text') item.text = `${prefix}-${index}-${i}-${textPayload}`
    doc.nodes[item.id] = item
    children.push(item.id)
  }
  doc.pages[0].children = children
  return doc
}

function makeWorkspaceFixture(docs: Map<string, WorkspaceOpened>, useDeflateCodec = false) {
  const codec = new ResidentDocumentCodec(32 * 1024 * 1024)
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
    const hash = sha256(documentJson)
    const entry: WorkspaceOpened = { id: parsed.id, name: parsed.name, revision, hash, updatedAt: Date.now(), deleted: false, documentJson }
    docs.set(parsed.id, entry)
    return { ...ok, id: entry.id, name: entry.name, revision, hash, updatedAt: entry.updatedAt, deleted: false }
  })
  const commitDeflate = vi.fn(async ({ documentDeflate, expectedRevision }: { documentDeflate: Uint8Array; expectedRevision: number | null }): Promise<DesktopResult<WorkspaceDocument>> => {
    const text = createDeflateDocumentText(documentDeflate)
    const documentJson = await materializeDocumentJson(text)
    const parsed = JSON.parse(documentJson) as DesignDocument
    const revision = (expectedRevision ?? 0) + 1
    const hash = sha256(documentJson)
    const entry: WorkspaceOpened = { id: parsed.id, name: parsed.name, revision, hash, updatedAt: Date.now(), deleted: false, documentJson }
    docs.set(parsed.id, entry)
    return { ...ok, id: entry.id, name: entry.name, revision, hash, updatedAt: entry.updatedAt, deleted: false }
  })
  const workspace: WorkspaceBridge = {
    list: vi.fn(async () => ({ ...ok, documents: [...docs.values()].map(({ documentJson: _omit, ...meta }) => meta) })),
    open,
    openCurrent,
    commit,
    ...(useDeflateCodec ? { commitDeflate } : {}),
    revisions: vi.fn(async () => ({ ...ok, revisions: [], hasMore: false })),
    trash: vi.fn(async () => cancelled),
    restore: vi.fn(async () => cancelled),
  }
  const editor = new Editor(blank('Initial'))
  const bridge: DesktopBridge = {
    version: 1,
    renderPolicy: Object.freeze({ cpuOnly: true }),
    workspace,
    ...(useDeflateCodec ? {
      documentCodec: {
        encoding: 'json-stringify-v1' as const,
        encode: async (doc: unknown) => JSON.stringify(doc),
        decode: async (text: string) => JSON.parse(text),
        encodeIncremental: async request => {
          const { owner, sequence, json } = codec.encode(request)
          return { owner, sequence, documentDeflate: new Uint8Array(zlibDeflateSync(json)) }
        },
      },
    } : {}),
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
  return { session, editor, workspace, open, openCurrent, commit, commitDeflate }
}

describe('#6597 WorkspacePager Zswap tab restore', () => {
  test('zlib-passthrough swap slot registers with lazyStates and materializes exact JSON across multiple page-outs', async () => {
    const json = JSON.stringify({ id: 'zlib-doc', name: 'Deflate Saved', payload: 'A'.repeat(4096) })
    const zlibBytes = new Uint8Array(zlibDeflateSync(json))
    const pager = new WorkspacePager<string>({
      ramMaxEntries: 1,
      ramMaxBytes: 1024 * 1024,
      swapMaxEntries: 4,
      swapMaxBytes: 512 * 1024,
    })
    const entry: WorkspacePageEntry<string> = {
      revision: 2,
      name: 'Deflate Saved',
      hash: sha256(json),
      updatedAt: 2000,
      bytes: zlibBytes.byteLength,
      snapshot: {
        bytes: zlibBytes.byteLength,
        read: () => createDeflateDocumentText(zlibBytes),
        swapSource: { kind: 'zlib', bytes: zlibBytes },
      },
    }
    const filler: WorkspacePageEntry<string> = {
      revision: 1,
      name: 'Filler',
      hash: sha256('{}'),
      updatedAt: 1000,
      bytes: 2048,
      snapshot: { bytes: 2048, read: () => ({ json: '{"x":1}' }), swapSource: { kind: 'json', json: '{"x":1}' } },
    }
    pager.put('zlib-doc', entry)
    pager.put('filler', filler)
    expect(pager.ramEntries.has('zlib-doc')).toBe(false)
    expect(pager.stats().swapEntries).toBe(1)

    const pagedIn = pager.get('zlib-doc', 2)
    expect(pagedIn).toBeDefined()
    expect(pagedIn?.snapshot.swapSource?.kind).toBe('zlib')
    const lazyText = await pagedIn!.snapshot.read()
    expect(hasMaterializedDocumentJson(lazyText)).toBe(false)
    expect(await sameDocumentText(lazyText, { json })).toBe(true)
    expect(await materializeDocumentJson(lazyText)).toBe(json)

    // Re-insert into RAM and evict a second time to verify zlib-passthrough stays valid.
    pager.put('zlib-doc', { ...pagedIn!, bytes: pagedIn!.bytes })
    pager.put('filler', filler)
    const pagedInSecond = pager.get('zlib-doc', 2)
    expect(pagedInSecond?.snapshot.swapSource?.kind).toBe('zlib')
    expect(await materializeDocumentJson(await pagedInSecond!.snapshot.read())).toBe(json)
  })

  test('raw-deflate swap slot preserves raw-deflate kind on 2nd and 3rd page-out cycles instead of misclassifying as zlib', async () => {
    const json = JSON.stringify({ id: 'raw-doc', payload: 'R'.repeat(8192) })
    const pager = new WorkspacePager<string>({
      ramMaxEntries: 1,
      ramMaxBytes: 1024 * 1024,
      swapMaxEntries: 4,
      swapMaxBytes: 512 * 1024,
    })
    const makePlain = (id: string, text: string): WorkspacePageEntry<string> => ({
      revision: 1,
      name: id,
      hash: sha256(text),
      updatedAt: 1000,
      bytes: text.length * 2,
      snapshot: { bytes: text.length * 2, read: () => ({ json: text }), swapSource: { kind: 'json', json: text } },
    })

    pager.put('raw-doc', makePlain('raw-doc', json))
    pager.put('other', makePlain('other', json))
    const first = pager.get('raw-doc', 1)
    expect(first?.snapshot.swapSource?.kind).toBe('raw-deflate')
    expect(await materializeDocumentJson(await first!.snapshot.read())).toBe(json)

    // Re-insert the paged-in snapshot (preserving its raw-deflate swapSource) and evict again.
    pager.put('raw-doc', { ...first!, bytes: 4096 })
    pager.put('other', makePlain('other', json))
    const second = pager.get('raw-doc', 1)
    expect(second?.snapshot.swapSource?.kind).toBe('raw-deflate')
    expect(await materializeDocumentJson(await second!.snapshot.read())).toBe(json)

    pager.put('raw-doc', { ...second!, bytes: 4096 })
    pager.put('other', makePlain('other', json))
    const third = pager.get('raw-doc', 1)
    expect(third?.snapshot.swapSource?.kind).toBe('raw-deflate')
    expect(await materializeDocumentJson(await third!.snapshot.read())).toBe(json)
  })

  test('corrupted raw-deflate and zlib-passthrough swap slots self-evict on failed decode', async () => {
    const pager = new WorkspacePager<string>({
      ramMaxEntries: 1,
      ramMaxBytes: 1024 * 1024,
      swapMaxEntries: 4,
      swapMaxBytes: 512 * 1024,
    })
    const badRaw = new Uint8Array([0xff, 0xfe, 0xfd, 0xfc, 0x00, 0x01, 0x02, 0x03])
    const validZlib = new Uint8Array(zlibDeflateSync('{"ok":true}'))
    const badZlibBody = validZlib.slice()
    badZlibBody[badZlibBody.length - 1] ^= 0xff // valid zlib header, corrupted Adler-32 trailer
    const filler: WorkspacePageEntry<string> = {
      revision: 1,
      name: 'Filler',
      hash: sha256('{}'),
      updatedAt: 1000,
      bytes: 1024,
      snapshot: { bytes: 1024, read: () => ({ json: '{}' }), swapSource: { kind: 'json', json: '{}' } },
    }

    pager.put('bad-raw', {
      revision: 1, name: 'Bad Raw', hash: sha256('raw'), updatedAt: 1, bytes: 1024,
      snapshot: { bytes: 1024, read: () => ({ json: '' }), swapSource: { kind: 'raw-deflate', bytes: badRaw, uncompressedBytes: 1024 } },
    })
    pager.put('filler-1', filler)
    expect(pager.stats().swapEntries).toBe(1)
    const rawSlot = pager.get('bad-raw', 1)
    await expect(Promise.resolve().then(() => rawSlot!.snapshot.read())).rejects.toThrow()
    expect(pager.stats().swapEntries).toBe(0)

    pager.put('bad-zlib', {
      revision: 1, name: 'Bad Zlib', hash: sha256('zlib'), updatedAt: 1, bytes: 1024,
      snapshot: { bytes: 1024, read: () => ({ json: '' }), swapSource: { kind: 'zlib', bytes: badZlibBody } },
    })
    pager.put('filler-2', filler)
    expect(pager.stats().swapEntries).toBe(1)
    const zlibSlot = pager.get('bad-zlib', 1)
    await expect(materializeDocumentJson(await zlibSlot!.snapshot.read())).rejects.toThrow()
    expect(pager.stats().swapEntries).toBe(0)

    // Non-zlib bytes (e.g. raw-deflate) tagged as 'zlib' are rejected at page-out time.
    const rawDeflate = deflateSync(new TextEncoder().encode('{"raw":true}'.repeat(200)))
    pager.put('mislabelled', {
      revision: 1, name: 'Mislabelled', hash: sha256('m'), updatedAt: 1, bytes: 1024,
      snapshot: { bytes: 1024, read: () => ({ json: '' }), swapSource: { kind: 'zlib', bytes: rawDeflate } },
    })
    pager.put('filler-3', filler)
    expect(pager.get('mislabelled', 1)).toBeUndefined()
  })

  test('Proof A: DesktopSession tab saved via documentDeflate survives >8 tab Zswap eviction and switches back cleanly', async () => {
    const docs = new Map<string, WorkspaceOpened>()
    const allDocs: DesignDocument[] = []
    for (let i = 0; i < 10; i++) {
      const doc = makeDoc(i, 'Design', 'a000', 1, 'payload'.repeat(80))
      const json = JSON.stringify(prepareDocument(doc).snapshot())
      allDocs.push(doc)
      docs.set(doc.id, { id: doc.id, name: doc.name, revision: 1, hash: sha256(json), updatedAt: 1000 + i, deleted: false, documentJson: json })
    }
    const f = makeWorkspaceFixture(docs, true)
    await f.session.start(undefined, { deferLatest: true })

    // Open Design 0, edit and save via documentDeflate.
    expect(await f.session.openWorkspaceAndWait(allDocs[0].id)).toBe(true)
    f.commitDeflate.mockClear()
    f.editor.change('Edit Design 0', draft => { draft.name = 'Design 0 Saved Deflate' })
    expect(await f.session.save()).toBe(true)
    expect(f.commitDeflate).toHaveBeenCalledTimes(1)
    expect(f.session.status.revision).toBe(2)

    // Open 9 more tabs so Design 0 is evicted from the 8-entry RAM cache into Zswap.
    for (let i = 1; i < 10; i++) {
      expect(await f.session.openWorkspaceAndWait(allDocs[i].id)).toBe(true)
    }
    const pager = (f.session as unknown as { workspacePager: WorkspacePager }).workspacePager
    expect(pager.ramEntries.has(allDocs[0].id)).toBe(false)
    expect(pager.stats().swapEntries).toBeGreaterThanOrEqual(1)

    const opensBefore = f.open.mock.calls.length
    expect(await f.session.openWorkspaceAndWait(allDocs[0].id)).toBe(true)
    expect(f.editor.state.doc.id).toBe(allDocs[0].id)
    expect(f.editor.state.doc.name).toBe('Design 0 Saved Deflate')
    expect(f.session.status.error).toBeUndefined()
    // Restored directly from Zswap + openCurrent without a cold SQLite open.
    expect(f.open.mock.calls.length).toBe(opensBefore)
  })

  test('Proof B: DesktopSession >2MB pure-JSON tab survives 1st, 2nd, and 3rd Zswap eviction and restore cycles', async () => {
    const docs = new Map<string, WorkspaceOpened>()
    // >2.1M chars -> UTF-16 byte length > 4 MiB (exceeds smallTextBudget = 32 MiB / 8),
    // exercising the retained raw-deflate swapSource across repeated evictions.
    const bigDoc = makeDoc(0, 'Big', 'b000', 80, 'B'.repeat(30_000))
    const bigJson = JSON.stringify(prepareDocument(bigDoc).snapshot())
    expect(bigJson.length * 2).toBeGreaterThan(4 * 1024 * 1024)
    docs.set(bigDoc.id, { id: bigDoc.id, name: bigDoc.name, revision: 1, hash: sha256(bigJson), updatedAt: 1000, deleted: false, documentJson: bigJson })

    const others: DesignDocument[] = []
    for (let i = 1; i <= 9; i++) {
      const doc = makeDoc(i, 'Tab', 'b100', 1, 'T'.repeat(800))
      const json = JSON.stringify(prepareDocument(doc).snapshot())
      others.push(doc)
      docs.set(doc.id, { id: doc.id, name: doc.name, revision: 1, hash: sha256(json), updatedAt: 1000 + i, deleted: false, documentJson: json })
    }

    const f = makeWorkspaceFixture(docs, false)
    await f.session.start(undefined, { deferLatest: true })
    expect(await f.session.openWorkspaceAndWait(bigDoc.id)).toBe(true)
    const pager = (f.session as unknown as { workspacePager: WorkspacePager }).workspacePager

    for (let cycle = 1; cycle <= 3; cycle++) {
      for (const tab of others) {
        expect(await f.session.openWorkspaceAndWait(tab.id)).toBe(true)
      }
      expect(pager.ramEntries.has(bigDoc.id)).toBe(false)
      const opensBefore = f.open.mock.calls.length
      expect(await f.session.openWorkspaceAndWait(bigDoc.id)).toBe(true)
      expect(f.editor.state.doc.id).toBe(bigDoc.id)
      expect(f.editor.state.doc.name).toBe('Big 0')
      expect(f.session.status.error).toBeUndefined()
      expect(f.open.mock.calls.length).toBe(opensBefore)
    }
  })

  test('Proof C: corrupted Zswap slot is evicted immediately and falls back to authoritative disk open', async () => {
    const docs = new Map<string, WorkspaceOpened>()
    const allDocs: DesignDocument[] = []
    for (let i = 0; i < 10; i++) {
      const doc = makeDoc(i, 'Safe', 'c000', 1, 'S'.repeat(1200))
      const json = JSON.stringify(prepareDocument(doc).snapshot())
      allDocs.push(doc)
      docs.set(doc.id, { id: doc.id, name: doc.name, revision: 1, hash: sha256(json), updatedAt: 1000 + i, deleted: false, documentJson: json })
    }
    const f = makeWorkspaceFixture(docs, false)
    await f.session.start(undefined, { deferLatest: true })
    for (const doc of allDocs) {
      expect(await f.session.openWorkspaceAndWait(doc.id)).toBe(true)
    }

    const pager = (f.session as unknown as { workspacePager: WorkspacePager }).workspacePager
    expect(pager.ramEntries.has(allDocs[0].id)).toBe(false)
    // Corrupt the swapped bytes of Safe 0 directly in the swap map.
    const swapMap = (pager as unknown as { swap: Map<string, { compressed: Uint8Array }> }).swap
    const slot = swapMap.get(allDocs[0].id)
    expect(slot).toBeDefined()
    slot!.compressed = new Uint8Array([0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa])

    const opensBefore = f.open.mock.calls.length
    expect(await f.session.openWorkspaceAndWait(allDocs[0].id)).toBe(true)
    expect(f.editor.state.doc.id).toBe(allDocs[0].id)
    expect(f.editor.state.doc.name).toBe('Safe 0')
    expect(f.session.status.error).toBeUndefined()
    // Fallback authoritative disk open healed the tab instead of bricking it.
    expect(f.open.mock.calls.length).toBe(opensBefore + 1)
    expect(f.open).toHaveBeenLastCalledWith({ id: allDocs[0].id })
    expect(swapMap.has(allDocs[0].id)).toBe(false)
  })

  test('Proof D: corrupted Zswap slot during host BUSY evicts the slot and retries authoritative disk open', async () => {
    const docs = new Map<string, WorkspaceOpened>()
    const allDocs: DesignDocument[] = []
    for (let i = 0; i < 10; i++) {
      const doc = makeDoc(i, 'Busy', 'd000', 1, 'D'.repeat(1200))
      const json = JSON.stringify(prepareDocument(doc).snapshot())
      allDocs.push(doc)
      docs.set(doc.id, { id: doc.id, name: doc.name, revision: 1, hash: sha256(json), updatedAt: 1000 + i, deleted: false, documentJson: json })
    }
    const f = makeWorkspaceFixture(docs, false)
    await f.session.start(undefined, { deferLatest: true })
    for (const doc of allDocs) {
      expect(await f.session.openWorkspaceAndWait(doc.id)).toBe(true)
    }

    const pager = (f.session as unknown as { workspacePager: WorkspacePager }).workspacePager
    const swapMap = (pager as unknown as { swap: Map<string, { compressed: Uint8Array }> }).swap
    const slot = swapMap.get(allDocs[0].id)
    expect(slot).toBeDefined()
    slot!.compressed = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05])

    f.openCurrent.mockResolvedValueOnce({ status: 'error', code: 'WORKSPACE_BUSY', message: 'busy' })
    expect(await f.session.openWorkspaceAndWait(allDocs[0].id)).toBe(true)
    expect(f.editor.state.doc.id).toBe(allDocs[0].id)
    expect(f.editor.state.doc.name).toBe('Busy 0')
    expect(f.session.status.error).toBeUndefined()
    expect(swapMap.has(allDocs[0].id)).toBe(false)
  })
})
