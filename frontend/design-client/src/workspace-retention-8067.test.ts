import { deflateSync } from 'node:zlib'
import { expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import type { WorkspaceDocument } from './desktop'
import { buildWorkspacePageEntry, immutableDocumentMemoryBytes, WORKSPACE_CACHE_BYTES } from './desktop-workspace-cache'
import { utf8Bytes } from './document-capacity'
import { freezeOwnedDocument } from './immutable-document'
import { blank } from './model'
import { prepareDocument, preparedDocumentEncoding, retainImmutableDocument, takePreparedDocument } from './prepared-document'
import { createDeflateDocumentText, hasMaterializedDocumentJson } from './resident-document-encoder'
import { estimateTabHistoryBytes, parkTabHistory } from './tab-history-budget'
import { WorkspacePager } from './workspace-pager'

function fixture(assetSize = 0) {
  const doc = blank('Reopen FD')
  if (assetSize) doc.designSystem = { ...emptySystem(), rasterAssets: {
    'fd-raster:00000000-0000-4000-8000-000000000001': 'data:image/png;base64,' + 'A'.repeat(assetSize),
  } }
  expect(freezeOwnedDocument(doc)).toBe(true)
  const head: WorkspaceDocument = { id: doc.id, revision: 1, name: doc.name, hash: 'a'.repeat(64), updatedAt: 1, deleted: false }
  return { doc, head }
}

test('#8067 shared raster data counts against the inactive model budget even without retained JSON', () => {
  const { doc, head } = fixture(WORKSPACE_CACHE_BYTES + 1)
  const encode = vi.fn(async () => ({ json: '' }))
  const cached = buildWorkspacePageEntry(head, { json: '' }, encode, retainImmutableDocument(doc, undefined, 1))
  expect(cached === undefined).toBe(true)
  expect(encode).not.toHaveBeenCalled()
})

test('#8067 oversized swap text is released while the immutable model remains readable', async () => {
  const { doc, head } = fixture()
  const small = JSON.stringify(doc)
  const large = small.padEnd(WORKSPACE_CACHE_BYTES / 2 + 1, ' ')
  const encode = vi.fn(async () => ({ json: small }))
  const item = buildWorkspacePageEntry(head, { json: large }, encode, retainImmutableDocument(doc, large))
  expect(item?.prepared?.document).toBe(doc)
  expect(item?.prepared?.validatedJson).toBeUndefined()
  expect(item?.snapshot.swapSource?.kind).toBeUndefined()
  expect(item?.bytes).toBe(immutableDocumentMemoryBytes(doc))
  expect(encode).not.toHaveBeenCalled()
  expect((await item?.snapshot.read())?.json).toBe(small)
  expect(encode).toHaveBeenCalledWith(doc)
})

test('#8067 charge large JSON on first park and repeated warm restores, then evict by cumulative bytes', async () => {
  const { doc, head } = fixture()
  const json = JSON.stringify(doc).padEnd(3 * 1024 * 1024, ' ')
  const encode = async () => ({ json })
  const first = buildWorkspacePageEntry(head, { json }, encode, retainImmutableDocument(doc, json))
  const warm = buildWorkspacePageEntry(head, { json: '' }, encode, first?.prepared, first?.snapshot)
  for (const item of [first, warm]) {
    expect(item?.bytes).toBe(immutableDocumentMemoryBytes(doc) + json.length * 2)
    expect(item?.snapshot.swapSource?.kind).toBe('json')
    expect((await item?.snapshot.read())?.json).toBe(json)
  }
  if (!first || !warm) throw new Error('Missing workspace snapshot')
  const pager = new WorkspacePager({ ramMaxEntries: 8, ramMaxBytes: 10 * 1024 * 1024, swapMaxEntries: 0, swapMaxBytes: 0 })
  pager.put('first', first)
  pager.put('warm', warm)
  expect([...pager.ramEntries.keys()]).toEqual(['warm'])
  expect(pager.ramBytes).toBe(warm.bytes)
})

test('#8067 a short deflate view cannot hide an oversized backing buffer or trigger eager inflation', () => {
  const { doc, head } = fixture()
  const compressed = deflateSync(JSON.stringify(doc))
  const storage = new Uint8Array(WORKSPACE_CACHE_BYTES + 1)
  storage.set(compressed)
  const text = createDeflateDocumentText(storage.subarray(0, compressed.length))
  const item = buildWorkspacePageEntry(head, text, async () => text, retainImmutableDocument(doc, undefined, 1))
  expect(hasMaterializedDocumentJson(text)).toBe(false)
  expect(item?.prepared?.document).toBe(doc)
  expect(item?.snapshot.swapSource?.kind).toBeUndefined()
})

test('#8067 a partial history scan cannot authorize parking under a larger budget', () => {
  const doc = blank('History')
  doc.designSystem = { ...emptySystem(), rasterAssets: { a: 'A'.repeat(2048), b: 'B'.repeat(4096) } }
  expect(freezeOwnedDocument(doc)).toBe(true)
  expect(estimateTabHistoryBytes(doc, 1024)).toBeGreaterThan(1024)
  const core = { free: vi.fn() }
  const histories = new Map()
  expect(parkTabHistory(histories, doc.id, { undo: [{}], redo: [], core }, doc, { maxBytes: 4096 })).toBeUndefined()
  expect(core.free).toHaveBeenCalledOnce()
  expect(histories.size).toBe(0)
})

test('#8067 estimates for mutable documents cannot outlive a newly attached raster table', () => {
  const doc = blank('Mutable history')
  expect(estimateTabHistoryBytes(doc)).toBeLessThan(4096)
  doc.designSystem = { ...emptySystem(), rasterAssets: { a: 'A'.repeat(8192) } }
  expect(estimateTabHistoryBytes(doc)).toBeGreaterThan(4096)
})

test('#8067 an admitted document uses UTF-8 byte length rather than code-unit count for WASM history', () => {
  const prepared = prepareDocument(blank('回读设计 🖋'))
  const encoding = preparedDocumentEncoding(prepared)
  const doc = takePreparedDocument(prepared)
  if (!doc || !encoding) throw new Error('Missing document encoding')
  encoding.bindCurrent(doc, () => true)
  const bytes = new TextEncoder().encode(encoding.json).byteLength
  expect(bytes).toBeGreaterThan(encoding.json.length)
  expect(estimateTabHistoryBytes(doc)).toBe(bytes)
})

test('#8067 evicting a small deflate view to swap releases the surrounding allocation', async () => {
  const { doc, head } = fixture()
  const json = JSON.stringify(doc)
  const compressed = deflateSync(json)
  const storage = new Uint8Array(1024 * 1024)
  storage.set(compressed, 11)
  const text = createDeflateDocumentText(storage.subarray(11, 11 + compressed.length))
  const item = buildWorkspacePageEntry(head, text, async () => text, retainImmutableDocument(doc, undefined, 1))
  if (!item) throw new Error('Missing deflate snapshot')
  expect(item.bytes).toBe(immutableDocumentMemoryBytes(doc) + storage.byteLength)
  const pager = new WorkspacePager({ ramMaxEntries: 1, ramMaxBytes: WORKSPACE_CACHE_BYTES,
    swapMaxEntries: 1, swapMaxBytes: compressed.length })
  pager.put('first', item)
  pager.put('second', { ...item, bytes: 2, snapshot: { bytes: 2, read: () => ({ json: '0' }) } })
  const restored = pager.get('first')?.snapshot
  const source = restored?.swapSource
  if (source?.kind !== 'zlib') throw new Error('Missing compressed swap source')
  expect(source.bytes.buffer.byteLength).toBe(pager.swapBytes)
  expect(hasMaterializedDocumentJson(text)).toBe(false)
  expect((await restored?.read())?.json).toBe(json)
})

test('#8067 a compact Blob stays compact when the workspace is remembered again', async () => {
  const { doc, head } = fixture()
  const json = JSON.stringify(doc).padEnd(3 * 1024 * 1024, ' ')
  const encode = async () => ({ json })
  const compact = buildWorkspacePageEntry(head, { json }, encode)
  expect(compact?.snapshot.swapSource).toBeUndefined()
  expect(compact?.bytes).toBe(utf8Bytes(json))
  const warm = buildWorkspacePageEntry(head, { json }, encode, retainImmutableDocument(doc, json), compact?.snapshot)
  expect(warm?.snapshot).toBe(compact?.snapshot)
  expect(warm?.bytes).toBe(immutableDocumentMemoryBytes(doc) + utf8Bytes(json))
  expect((await warm?.snapshot.read())?.json).toBe(json)
})
