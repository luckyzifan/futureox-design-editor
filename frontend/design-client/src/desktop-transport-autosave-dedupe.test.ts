import { afterEach, describe, expect, test, vi } from 'vitest'
import { deflateSync, inflateSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { AUTOSAVE_IDLE_MS } from './buffered-autosave'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { DesktopSession, type LeaveDecision } from './desktop-session'
import { prepareDocument, retainImmutableDocument } from './prepared-document'
import { freezeOwnedDocument } from './immutable-document'
import {
  ResidentDocumentEncoder,
  hasMaterializedDocumentJson,
  materializeDocumentJson,
  sameDocumentText,
} from './resident-document-encoder'
import type { DesktopBridge, WorkspaceBridge, WorkspaceDocument, WorkspaceOpened } from './desktop'
// @ts-expect-error ESM desktop worker codec module.
import { ResidentDocumentCodec } from '../../design-desktop/src/resident-document-codec.mjs'

const ok = { status: 'ok' } as const
const sessions: DesktopSession[] = []

afterEach(() => {
  sessions.splice(0).forEach(s => s.dispose())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function createWorkspaceHarness() {
  const alpha = blank('Alpha')
  const beta = blank('Beta')
  const shape = node('rectangle', 10, 20, 100, 60)
  alpha.nodes[shape.id] = shape
  alpha.pages[0].children = [shape.id]

  const rows = new Map<string, WorkspaceOpened>()
  const makeRow = (doc: DesignDocument, revision = 1): WorkspaceOpened => ({
    id: doc.id,
    name: doc.name,
    revision,
    hash: createHash('sha256').update(JSON.stringify(doc)).digest('hex'),
    updatedAt: revision,
    deleted: false,
    documentJson: JSON.stringify(doc),
  })
  rows.set(alpha.id, makeRow(alpha, 1))
  rows.set(beta.id, makeRow(beta, 1))

  const codec = new ResidentDocumentCodec(2 ** 20)
  const deflateCommits: Uint8Array[] = []
  const jsonCommits: string[] = []
  const deflateRecoveries: Uint8Array[] = []

  const store: WorkspaceBridge = {
    list: vi.fn(async () => ({ ...ok, documents: [] })),
    open: vi.fn(async ({ id }) =>
      rows.has(id)
        ? { ...ok, ...rows.get(id)! }
        : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' },
    ),
    commit: vi.fn(async ({ documentJson, expectedRevision }) => {
      jsonCommits.push(documentJson)
      const parsed: DesignDocument = JSON.parse(documentJson)
      const prev = rows.get(parsed.id)
      if ((prev?.revision ?? null) !== expectedRevision) {
        return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'conflict' }
      }
      const saved = makeRow(parsed, (prev?.revision || 0) + 1)
      rows.set(parsed.id, saved)
      return { ...ok, ...saved }
    }),
    commitDeflate: vi.fn(async ({ documentDeflate, expectedRevision }) => {
      deflateCommits.push(documentDeflate)
      const documentJson = inflateSync(documentDeflate).toString('utf8')
      const parsed: DesignDocument = JSON.parse(documentJson)
      const prev = rows.get(parsed.id)
      if ((prev?.revision ?? null) !== expectedRevision) {
        return { status: 'conflict' as const, code: 'WORKSPACE_CONFLICT', message: 'conflict' }
      }
      const saved: WorkspaceDocument & { documentJson: string } = makeRow(parsed, (prev?.revision || 0) + 1)
      rows.set(parsed.id, saved)
      return { ...ok, ...saved }
    }),
    trash: vi.fn(async () => { throw new Error('unused') }),
    revisions: vi.fn(async () => ({ ...ok, revisions: [] })),
    restore: vi.fn(async () => { throw new Error('unused') }),
  }

  let deflateCompressionLevel = 1
  const encodeIncremental = vi.fn(async request => {
    const { owner, sequence, json } = codec.encode(request)
    return {
      owner,
      sequence,
      documentDeflate: new Uint8Array(deflateSync(json, { level: deflateCompressionLevel })),
    }
  })

  const bridge = {
    version: 1,
    documentCodec: Object.freeze({
      encoding: 'json-stringify-v1' as const,
      decoding: 'json-parse-v1' as const,
      encode: vi.fn(async (d: unknown) => JSON.stringify(d)),
      decode: vi.fn(async (s: string) => JSON.parse(s)),
      encodeIncremental,
    }),
    workspace: store,
    readRecovery: vi.fn(async () => ({ status: 'cancelled' } as const)),
    acceptRecovery: vi.fn(async () => ok),
    writeRecovery: vi.fn(async () => ok),
    writeRecoveryDeflate: vi.fn(async ({ documentDeflate }: { documentDeflate: Uint8Array }) => {
      deflateRecoveries.push(documentDeflate)
      return ok
    }),
    clearRecovery: vi.fn(async () => ok),
    saveDocument: vi.fn(async () => ({ ...ok, handle: 'export:1', displayName: 'export.fd' })),
    setDirty: vi.fn(async () => {}),
  } as unknown as DesktopBridge

  const editor = new Editor(blank())
  const confirm = vi.fn(async (): Promise<LeaveDecision> => 'discard')
  const session = new DesktopSession(bridge, editor, confirm)
  sessions.push(session)

  return {
    alpha,
    beta,
    shape,
    rows,
    store,
    bridge,
    editor,
    session,
    deflateCommits,
    jsonCommits,
    deflateRecoveries,
    encodeIncremental,
    setCompressionLevel: (level: number) => { deflateCompressionLevel = level },
  }
}

describe('workspace open double-read elimination', () => {
  test('desktop Home starts without hydrating any recent document until Continue', async () => {
    const h = createWorkspaceHarness()
    await h.session.start(undefined, { deferLatest: true })
    expect(h.store.list).not.toHaveBeenCalled()
    expect(h.store.open).not.toHaveBeenCalled()
    expect(h.session.canResumeLatestWorkspace).toBe(true)
    expect(await h.session.resumeLatestWorkspace(h.alpha.id)).toBe(true)
    expect(h.store.open).toHaveBeenCalledExactlyOnceWith({ id: h.alpha.id })
    expect(h.editor.state.doc.id).toBe(h.alpha.id)
    expect(h.session.canResumeLatestWorkspace).toBe(false)
  })
  test('a matching native head reuses the admitted document across new editor sessions', async () => {
    const h = createWorkspaceHarness()
    const alpha = h.rows.get(h.alpha.id)!
    alpha.hash = 'a'.repeat(64)
    alpha.documentJson = JSON.stringify(prepareDocument(h.alpha).snapshot())
    const openCurrent = h.store.openCurrent = vi.fn(async ({ id, revision, hash }) => {
      const row = h.rows.get(id)!
      if (row.revision !== revision || row.hash !== hash) return { ...ok, ...row }
      const { documentJson: _, ...head } = row
      return { ...ok, ...head }
    })
    await h.session.start()
    expect(await h.session.openWorkspace(h.alpha.id)).toBe(true)
    const admitted = h.editor.state.doc, oldSession = h.editor.sessionGeneration
    expect(await h.session.openWorkspace(h.beta.id)).toBe(true)
    vi.mocked(h.store.open).mockClear()
    expect(await h.session.openWorkspace(h.alpha.id)).toBe(true)
    expect(openCurrent).toHaveBeenCalledWith({ id: h.alpha.id, revision: 1, hash: 'a'.repeat(64) })
    expect(h.store.open).not.toHaveBeenCalled()
    expect(h.editor.state.doc).toBe(admitted)
    expect(h.editor.sessionGeneration).toBeGreaterThan(oldSession)

    const commitDelta = h.store.commitDelta = vi.fn(async ({ expectedRevision, delta }) => {
      const name = delta.name!
      const documentJson = JSON.stringify({ ...JSON.parse(alpha.documentJson), name })
      const saved = { ...alpha, name, documentJson, revision: expectedRevision + 1 }
      h.rows.set(alpha.id, saved)
      return { ...ok, ...saved }
    })
    h.editor.change('Rename revisited document', d => { d.name = 'Renamed on revisit' })
    expect(await h.session.save()).toBe(true)
    expect(commitDelta).toHaveBeenCalledWith(expect.objectContaining({ id: alpha.id, expectedRevision: 1,
      delta: { name: 'Renamed on revisit', nodes: {} } }))

    await h.session.openWorkspace(h.beta.id)
    h.rows.set(h.alpha.id, { ...h.rows.get(h.alpha.id)!, revision: 3, hash: 'b'.repeat(64),
      name: 'Updated on disk', documentJson: JSON.stringify({ ...h.alpha, name: 'Updated on disk' }) })
    expect(await h.session.openWorkspace(h.alpha.id)).toBe(true)
    expect(h.editor.state.doc).not.toBe(admitted)
    expect(h.editor.state.doc.name).toBe('Updated on disk')
  })

  test('a saved transform retries its identical delta after a lost reply without full encoding', async () => {
    const h = createWorkspaceHarness()
    await h.session.start()
    await h.session.openWorkspace(h.alpha.id)
    // This acknowledged full save is the exact durable delta base.
    expect(await h.session.save()).toBe(true)
    const commits = h.deflateCommits.length + h.jsonCommits.length
    const commitDelta = h.store.commitDelta = vi.fn(async ({ id, expectedRevision, delta }) => {
      const row = h.rows.get(id)!
      if (row.revision === expectedRevision + 1) return { ...ok, ...row }
      const saved: DesignDocument = JSON.parse(row.documentJson)
      Object.assign(saved.nodes[h.shape.id], delta.nodes[h.shape.id])
      h.rows.set(id, { ...row, revision: expectedRevision + 1, documentJson: JSON.stringify(saved) })
      return { status: 'error' as const, code: 'RESPONSE_LOST', message: 'test lost reply' }
    })
    h.editor.change('Move committed node', d => { d.nodes[h.shape.id].transform[4] = 512 })
    expect(await h.session.save()).toBe(false)
    expect(h.session.dirty).toBe(true)
    expect(await h.session.save()).toBe(true)
    expect(commitDelta).toHaveBeenCalledTimes(2)
    expect(commitDelta.mock.calls[0][0]).toEqual(commitDelta.mock.calls[1][0])
    expect(commitDelta.mock.calls[0][0].delta.nodes[h.shape.id].transform?.[4]).toBe(512)
    expect(h.deflateCommits.length + h.jsonCommits.length).toBe(commits)
    expect(h.session.dirty).toBe(false)
  })

  test('duplicating the open dirty document flushes edits before copying', async () => {
    const h = createWorkspaceHarness()
    await h.session.start()
    expect(await h.session.openWorkspace(h.alpha.id)).toBe(true)
    h.editor.change('Rename before copy', d => { d.name = 'Alpha edited' })
    expect(h.session.dirty).toBe(true)
    expect(await h.session.duplicateWorkspaceFile(h.alpha.id)).toBe(true)
    expect(h.session.dirty).toBe(false)
    expect(JSON.parse(h.rows.get(h.alpha.id)!.documentJson).name).toBe('Alpha edited')
    const copies = [...h.rows.values()].filter(row => row.name.includes('副本'))
    expect(copies).toHaveLength(1)
    expect(JSON.parse(copies[0].documentJson).name).toBe('Alpha edited 副本')
    expect(copies[0].id).not.toBe(h.alpha.id)
  })

  test('duplicating another file does not publish the open document edits into that copy', async () => {
    const h = createWorkspaceHarness()
    await h.session.start()
    expect(await h.session.openWorkspace(h.alpha.id)).toBe(true)
    h.editor.change('Keep alpha dirty', d => { d.name = 'Alpha still dirty' })
    expect(await h.session.duplicateWorkspaceFile(h.beta.id)).toBe(true)
    expect(h.session.dirty).toBe(true)
    expect(JSON.parse(h.rows.get(h.alpha.id)!.documentJson).name).toBe('Alpha')
    const copies = [...h.rows.values()].filter(row => row.name.includes('副本'))
    expect(copies).toHaveLength(1)
    expect(JSON.parse(copies[0].documentJson).name).toBe('Beta 副本')
  })

  test('switching documents and dispose reset the resident codec mirror', async () => {
    const h = createWorkspaceHarness()
    const resets: number[] = []
    const codec = h.bridge.documentCodec!
    const bridge = h.bridge as { documentCodec?: DesktopBridge['documentCodec'] }
    bridge.documentCodec = {
      ...codec,
      reset: async () => { resets.push(1); return true },
    }
    const encodeIncremental = bridge.documentCodec.encodeIncremental!
    await h.session.start()
    expect(await h.session.openWorkspace(h.alpha.id)).toBe(true)
    expect(resets.length).toBeGreaterThan(0)
    const before = resets.length
    h.editor.change('Edit alpha', d => { d.name = 'Alpha saved' })
    expect(await h.session.save()).toBe(true)
    expect(resets.length).toBe(before)
    expect(await h.session.openWorkspace(h.beta.id)).toBe(true)
    expect(resets.length).toBeGreaterThan(before)
    h.session.dispose()
    expect(resets.length).toBe(before + 2)
    expect(encodeIncremental).toBeTypeOf('function')
  })
  test('started clean blank and clean tab switches read SQLite only once per open', async () => {
    const h = createWorkspaceHarness()
    await h.session.start()
    vi.mocked(h.store.open).mockClear()

    // Opening from started untouched blank skips redundant freshRead.
    expect(await h.session.openWorkspace(h.alpha.id)).toBe(true)
    expect(h.store.open).toHaveBeenCalledTimes(1)
    expect(h.editor.state.doc.id).toBe(h.alpha.id)
    expect(h.session.dirty).toBe(false)

    // Clean switch from persisted Alpha -> Beta reads Beta only once.
    vi.mocked(h.store.open).mockClear()
    expect(await h.session.openWorkspace(h.beta.id)).toBe(true)
    expect(h.store.open).toHaveBeenCalledTimes(1)
    expect(h.editor.state.doc.id).toBe(h.beta.id)

    // Clean switch back Beta -> Alpha also reads Alpha only once.
    vi.mocked(h.store.open).mockClear()
    expect(await h.session.openWorkspace(h.alpha.id)).toBe(true)
    expect(h.store.open).toHaveBeenCalledTimes(1)
    expect(h.editor.state.doc.id).toBe(h.alpha.id)

    // Dirty switch flushes Alpha before reading the target once.
    vi.mocked(h.store.open).mockClear()
    h.editor.change('edit', d => { d.name = 'Alpha edited' })
    expect(await h.session.openWorkspace(h.beta.id)).toBe(true)
    expect(h.deflateCommits).toHaveLength(1)
    expect(h.store.open).toHaveBeenCalledTimes(1)
    expect(vi.mocked(h.store.commitDeflate!).mock.invocationCallOrder.at(-1)!)
      .toBeLessThan(vi.mocked(h.store.open).mock.invocationCallOrder[0])
    expect(JSON.parse(h.rows.get(h.alpha.id)!.documentJson).name).toBe('Alpha edited')
  })

  test('closing a tab removes its cached snapshot and a newer switch revokes a busy retry', async () => {
    vi.useFakeTimers()
    const h = createWorkspaceHarness()
    await h.session.start()
    await h.session.openWorkspace(h.alpha.id)
    await h.session.openWorkspace(h.beta.id)
    expect(await h.session.closeWorkspaceTab(h.alpha.id)).toBe(true)

    vi.mocked(h.store.open).mockClear().mockResolvedValueOnce({ status: 'error', code: 'WORKSPACE_BUSY', message: 'busy' })
    expect(await h.session.requestWorkspaceTab(h.alpha.id)).toBe(false)
    expect(h.editor.state.doc.id).toBe(h.beta.id)
    expect(await h.session.requestWorkspaceTab(h.beta.id)).toBe(true)
    await vi.advanceTimersByTimeAsync(2_500)
    expect(h.store.open).toHaveBeenCalledTimes(1)
    expect(h.editor.state.doc.id).toBe(h.beta.id)
  })

  test('matching a full-save head reads its compressed text without another document transfer', async () => {
    const h = createWorkspaceHarness()
    const openCurrent = h.store.openCurrent = vi.fn(async ({ id, revision, hash }) => {
      const row = h.rows.get(id)!
      if (row.revision !== revision || row.hash !== hash) return { ...ok, ...row }
      const { documentJson: _, ...head } = row
      return { ...ok, ...head }
    })
    await h.session.start()
    await h.session.openWorkspace(h.alpha.id)
    h.editor.update([h.shape.id], { width: 137.25 })
    expect(await h.session.save()).toBe(true)
    expect(h.deflateCommits.length).toBeGreaterThan(0)
    await h.session.openWorkspace(h.beta.id)
    vi.mocked(h.store.open).mockClear()
    const saved = h.rows.get(h.alpha.id)!
    expect(await h.session.openWorkspace(h.alpha.id)).toBe(true)
    expect(openCurrent).toHaveBeenLastCalledWith({ id: saved.id, revision: saved.revision, hash: saved.hash })
    expect(h.store.open).not.toHaveBeenCalled()
    expect(h.editor.state.doc.nodes[h.shape.id].width).toBe(137.25)

    await h.session.openWorkspace(h.beta.id)
    openCurrent.mockResolvedValueOnce({ ...ok, ...saved, hash: 'f'.repeat(64), documentJson: undefined })
    expect(await h.session.openWorkspace(h.alpha.id)).toBe(false)
    expect(h.editor.state.doc.id).toBe(h.beta.id)
  })

  test('returning to the current tab while its neighbor decodes cannot adopt the older request', async () => {
    const h = createWorkspaceHarness()
    await h.session.start()
    await h.session.openWorkspace(h.beta.id)
    const row = h.rows.get(h.alpha.id)!
    row.documentJson += ' '.repeat(3 * 1024 * 1024)
    row.hash = createHash('sha256').update(row.documentJson).digest('hex')
    const cache = h.session as unknown as { rememberWorkspaceEncoding(row: WorkspaceDocument, text: { json: string }): void }
    cache.rememberWorkspaceEncoding(row, { json: row.documentJson })
    const { documentJson, ...head } = row
    h.store.openCurrent = vi.fn(async () => ({ ...ok, ...head }))
    let finish!: (text: string) => void
    const decoding = vi.spyOn(Blob.prototype, 'text').mockImplementationOnce(
      () => new Promise<string>(resolve => { finish = resolve }),
    )
    const opening = h.session.requestWorkspaceTab(h.alpha.id)
    await vi.waitFor(() => expect(decoding).toHaveBeenCalledTimes(1))
    expect(await h.session.requestWorkspaceTab(h.beta.id)).toBe(true)
    finish(documentJson)
    expect(await opening).toBe(false)
    expect(h.editor.state.doc.id).toBe(h.beta.id)
  })

  test('the byte budget measures retained UTF-8 text, preserves unusual strings and evicts the oldest entries', async () => {
    const h = createWorkspaceHarness()
    const cache = h.session as unknown as {
      rememberWorkspaceEncoding(row: WorkspaceDocument, text: { json: string }): void
      workspaceCache: ReadonlyMap<string, { snapshot: { read(): { json: string } | Promise<{ json: string }> } }>
      workspaceCacheBytes: number
    }
    const json = 'a'.repeat(9 * 1024 * 1024) + '布局🙂'
    const bytes = new TextEncoder().encode(json).byteLength
    const row = h.rows.get(h.alpha.id)!
    for (const id of ['a', 'b', 'c', 'd'])
      cache.rememberWorkspaceEncoding({ ...row, id }, { json })
    expect([...cache.workspaceCache.keys()]).toEqual(['b', 'c', 'd'])
    expect(cache.workspaceCacheBytes).toBe(bytes * 3)
    expect((await cache.workspaceCache.get('d')!.snapshot.read()).json).toBe(json)

    for (const unusual of ['\uFEFF' + json, json + '\uD800']) {
      cache.rememberWorkspaceEncoding({ ...row, id: 'unusual' }, { json: unusual })
      expect((await cache.workspaceCache.get('unusual')!.snapshot.read()).json).toBe(unusual)
      expect(cache.workspaceCacheBytes).toBe(unusual.length * 2 + bytes)
    }
    h.session.dispose()
    expect(cache.workspaceCacheBytes).toBe(0)
  })

  test('warm cache re-entry preserves the retained swap source when validated JSON was dropped', () => {
    const h = createWorkspaceHarness()
    const cache = h.session as unknown as {
      rememberWorkspaceEncoding(row: WorkspaceDocument, text: { json: string }, prepared?: ReturnType<typeof retainImmutableDocument>, retained?: unknown): void
      workspaceCache: ReadonlyMap<string, { snapshot: { swapSource?: { kind: string; json?: string }; read(): { json: string } | Promise<{ json: string }> } }>
    }
    const doc = blank('Large warm document')
    expect(freezeOwnedDocument(doc)).toBe(true)
    const json = JSON.stringify(doc)
    const prepared = retainImmutableDocument(doc, undefined, 1)
    expect(prepared).toBeDefined()
    if (!prepared) return
    const row = { ...h.rows.get(h.alpha.id)!, id: doc.id, name: doc.name, documentJson: json, hash: 'f'.repeat(64) }
    const retained = {
      bytes: json.length * 2,
      read: () => ({ json }),
      swapSource: { kind: 'json' as const, json },
    }
    cache.rememberWorkspaceEncoding(row, { json: '' }, prepared, retained)
    const entry = cache.workspaceCache.get(doc.id)
    expect(entry?.snapshot.swapSource).toEqual({ kind: 'json', json })
    expect(entry?.snapshot.read()).toEqual({ json })
  })
})

describe('zero-decompression autosave and lazy deflate materialization', () => {
  test('consecutive deflate autosaves and undo-to-saved never instantiate DecompressionStream on main thread', async () => {
    vi.useFakeTimers()
    const h = createWorkspaceHarness()
    await h.session.start()
    expect(await h.session.openWorkspace(h.alpha.id)).toBe(true)

    let decompressions = 0
    const RealDecompressionStream = globalThis.DecompressionStream
    vi.stubGlobal('DecompressionStream', class extends RealDecompressionStream {
      constructor(format: CompressionFormat) {
        decompressions++
        super(format)
      }
    })

    // First edit: baseline is plain JSON, new snapshot is documentDeflate.
    // Streaming mismatch aborts on the first chunk without materializing snapshot.json.
    h.editor.change('move 1', d => { d.nodes[h.shape.id].transform[4] = 120 })
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50)
    await vi.waitFor(() => expect(h.deflateCommits).toHaveLength(1))
    expect(h.jsonCommits).toHaveLength(0)
    expect(h.session.dirty).toBe(false)
    const firstSavedText = (h.session as unknown as { baselineTextValue: Parameters<typeof hasMaterializedDocumentJson>[0] }).baselineTextValue
    expect(hasMaterializedDocumentJson(firstSavedText)).toBe(false)

    // Second and third edits: both baseline and new snapshot carry documentDeflate.
    // Adler-32 trailer differs, so ZERO DecompressionStream instances are created!
    decompressions = 0
    h.editor.change('move 2', d => { d.nodes[h.shape.id].transform[4] = 240 })
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50)
    await vi.waitFor(() => expect(h.deflateCommits).toHaveLength(2))
    expect(decompressions).toBe(0)

    h.editor.change('move 3', d => { d.nodes[h.shape.id].transform[4] = 360 })
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50)
    await vi.waitFor(() => expect(h.deflateCommits).toHaveLength(3))
    expect(decompressions).toBe(0)
    const thirdSavedText = (h.session as unknown as { baselineTextValue: Parameters<typeof hasMaterializedDocumentJson>[0] }).baselineTextValue
    expect(hasMaterializedDocumentJson(thirdSavedText)).toBe(false)

    // Temporary edit followed by Undo back to the compressed baseline:
    // Exact deflate byte equality clears dirty with ZERO DecompressionStream calls and ZERO extra commits!
    h.editor.change('temp', d => { d.nodes[h.shape.id].transform[4] = 480 })
    h.editor.undo()
    expect(h.session.dirty).toBe(true)
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS + 50)
    expect(h.session.dirty).toBe(false)
    expect(h.deflateCommits).toHaveLength(3)
    expect(decompressions).toBe(0)
    expect(hasMaterializedDocumentJson(thirdSavedText)).toBe(false)

    // Explicit portable Save As (.fd) lazily materializes exact JSON on demand.
    expect(await h.session.save(true)).toBe(true)
    expect(vi.mocked(h.bridge.saveDocument)).toHaveBeenCalledTimes(1)
    expect(JSON.parse(vi.mocked(h.bridge.saveDocument).mock.calls[0][0].documentJson).nodes[h.shape.id].transform[4]).toBe(360)
  })

  test('sameDocumentText handles cross-compression-level streams and ResidentDocumentEncoder rejects corrupt zlib trailers', async () => {
    const codec = new ResidentDocumentCodec(2 ** 20)
    let level = 1
    const encoder = new ResidentDocumentEncoder(async req => {
      const { owner, sequence, json } = codec.encode(req)
      return { owner, sequence, documentDeflate: new Uint8Array(deflateSync(json, { level })) }
    })
    const docA = { ...blank('Cross-level'), extra: '画板🧪'.repeat(5000) }
    const docB = { ...docA, name: 'Different' }
    const text1 = await encoder.encodeText(docA)
    expect(hasMaterializedDocumentJson(text1)).toBe(false)

    await encoder.encodeText(docB)
    level = 9
    const text9 = await encoder.encodeText({ ...docA })
    expect(hasMaterializedDocumentJson(text9)).toBe(false)
    expect(text1.documentDeflate).not.toEqual(text9.documentDeflate)
    await expect(sameDocumentText(text1, text9)).resolves.toBe(true)
    expect(hasMaterializedDocumentJson(text1)).toBe(false)
    expect(hasMaterializedDocumentJson(text9)).toBe(false)
    expect(await materializeDocumentJson(text1)).toBe(JSON.stringify(docA))
    expect(hasMaterializedDocumentJson(text1)).toBe(true)

    // Corrupt zlib header rejected immediately in perform(); corrupt Adler-32 rejected on materialization.
    const badHeaderEncoder = new ResidentDocumentEncoder(async req => ({
      owner: req.owner,
      sequence: req.sequence,
      documentDeflate: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]),
    }))
    await expect(badHeaderEncoder.encodeText(blank())).rejects.toThrow('Invalid document codec receipt')

    const badAdlerEncoder = new ResidentDocumentEncoder(async req => {
      const valid = new Uint8Array(deflateSync(JSON.stringify(blank())))
      valid[valid.length - 1] ^= 0xff
      return { owner: req.owner, sequence: req.sequence, documentDeflate: valid }
    })
    const badAdlerText = await badAdlerEncoder.encodeText(blank())
    expect(() => badAdlerText.json).toThrow('Invalid document codec receipt')
  })
})
