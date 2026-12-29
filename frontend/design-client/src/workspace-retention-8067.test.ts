import { deflateSync } from 'node:zlib'
import { expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import type { WorkspaceDocument } from './desktop'
import { buildWorkspacePageEntry, immutableDocumentMemoryBytes, WORKSPACE_CACHE_BYTES } from './desktop-workspace-cache'
import { utf8Bytes } from './document-capacity'
import { freezeOwnedDocument } from './immutable-document'
import { pose } from './animation'
import { Editor } from './engine'
import { blank, node, paint, stroke } from './model'
import { prepareDocument, preparedDocumentEncoding, retainImmutableDocument, takePreparedDocument } from './prepared-document'
import { createDeflateDocumentText, hasMaterializedDocumentJson } from './resident-document-encoder'
import { estimateTabHistoryBytes, parkTabHistory, TAB_HISTORY_MAX_ENTRIES } from './tab-history-budget'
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

const inline = (length: number) => ({ ...paint('#ffffff', 'image'), image: 'data:image/png;base64,'.padEnd(length, 'A') })
const border = (length: number) => ({ ...stroke(), paint: inline(length) })

function instanceScene(size: number) {
  const doc = blank('Component images')
  const main = node('frame'), instance = node('frame')
  main.component = { properties: {}, variants: {} }
  instance.instance = {
    componentId: main.id, propertyValues: {},
    overrides: { $root: { fills: [inline(size)], strokes: [border(size)], note: 'unchanged' } },
  }
  doc.nodes = { [main.id]: main, [instance.id]: instance }
  doc.pages[0].children = [main.id, instance.id]
  return { doc, instance }
}

test('#8067 oversized instance images cannot park either the saved model or the departing history', () => {
  const { doc } = instanceScene(WORKSPACE_CACHE_BYTES / 2 + 1)
  const head: WorkspaceDocument = { id: doc.id, revision: 1, name: doc.name, hash: 'b'.repeat(64), updatedAt: 1, deleted: false }
  expect(freezeOwnedDocument(doc)).toBe(true)
  const encode = vi.fn(async () => ({ json: '' }))
  // A delta commit has no full wire. Its one-byte placeholder is not a budget estimate.
  const entry = buildWorkspacePageEntry(head, { json: '' }, encode, retainImmutableDocument(doc, undefined, 1))
  const histories = new Map(), core = { free: vi.fn() }
  parkTabHistory(histories, doc.id, { undo: [{}], redo: [], core }, doc)
  expect.soft(entry === undefined).toBe(true)
  expect.soft(histories.size).toBe(0)
  expect(core.free).toHaveBeenCalledOnce()
  expect(encode).not.toHaveBeenCalled()
})

test('#8067 partial scans stop inside an override and never authorize a later larger budget', () => {
  const { doc, instance } = instanceScene(4096)
  const overrides = instance.instance!.overrides
  overrides.later = { text: 'not media', fills: [inline(8192)] }
  expect(freezeOwnedDocument(doc)).toBe(true)
  expect(estimateTabHistoryBytes(doc, 5000)).toBeGreaterThan(5000)
  const full = 2 * 1500 + 2 * 4096 + 8192
  expect(estimateTabHistoryBytes(doc, full)).toBe(full)
  const core = { free: vi.fn() }
  const histories = new Map()
  expect(parkTabHistory(histories, doc.id, { undo: [{}], redo: [], core }, doc, { maxBytes: full })).toBe(core)
  expect(histories.get(doc.id).bytes).toBe(full)
  expect(core.free).not.toHaveBeenCalled()
})

test('#8067 style media and local video bytes count without expanding shared raster references', () => {
  const { doc, instance } = instanceScene(128)
  const ref = 'fd-raster:00000000-0000-4000-8000-000000000001'
  const video = 'data:video/mp4;base64,'.padEnd(8000, 'A')
  doc.designSystem = { ...emptySystem(), rasterAssets: { [ref]: inline(1024).image }, styles: {
    media: { kind: 'paint', name: 'Media', value: [inline(4096)], strokes: [border(2048)] },
    label: { kind: 'text', name: 'Label', value: { image: 'X'.repeat(10_000) } },
  } }
  instance.fills = [{ ...inline(96), video }, { ...inline(32), image: ref }]
  instance.strokes = [border(64)]
  const media = 256 + 1024 + 4096 + 2048 + 96 + 8000 + 64
  expect(immutableDocumentMemoryBytes(doc)).toBe(1024 + media + ref.length)
  expect(estimateTabHistoryBytes(doc)).toBe(3000 + media)
  expect(immutableDocumentMemoryBytes(doc, 4000)).toBe(4000)
})

test('#8067 include whole poses, authored poses and property channels in tab media charges', () => {
  const { doc, instance } = instanceScene(128)
  const key = { timeMs: 0, easing: { kind: 'linear' as const } }
  const base = pose(instance)
  doc.animations = [{
    id: 'clip', name: 'Animation', pageId: doc.pages[0].id, durationMs: 1000, delayMs: 0, repeat: 'once',
    tracks: [{ nodeId: instance.id, rotationTurns: 0,
      keyframes: [{ ...key, value: { ...base, fills: [inline(1024)], strokes: [] } }],
      authoredKeyframes: [{ ...key, value: { ...base, fills: [], strokes: [border(2048)] } }],
      properties: { fills: [{ ...key, value: [inline(4096)] }], strokes: [{ ...key, value: [border(8192)] }] },
    }],
  }]
  const media = 256 + 1024 + 2048 + 4096 + 8192
  expect(immutableDocumentMemoryBytes(doc)).toBe(1024 + media)
  expect(estimateTabHistoryBytes(doc)).toBe(3000 + media)
})

test('#8067 a full inactive cache cannot evict the returning tab while parking its replacement', () => {
  const first = blank('First tab')
  const layer = node('rectangle')
  layer.name = 'Original'
  first.nodes[layer.id] = layer
  first.pages[0].children = [layer.id]
  const editor = new Editor(first)
  try {
    editor.change('Rename', draft => { draft.nodes[layer.id].name = 'Saved' })
    const saved = editor.authoredDocument
    for (let i = 0; i < TAB_HISTORY_MAX_ENTRIES; i++) {
      const other = blank('Other ' + i)
      expect(editor.load(other, false, false, true)).toBe(true)
      editor.change('Rename', draft => { draft.name += ' edited' })
      expect(editor.canUndo).toBe(true)
    }
    const previous = editor.authoredDocument
    expect(editor.load(saved, false, false, true)).toBe(true)
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(editor.state.doc.nodes[layer.id].name).toBe('Original')
    editor.redo()
    expect(editor.state.doc.nodes[layer.id].name).toBe('Saved')
    expect(editor.load(previous, false, false, true)).toBe(true)
    expect(editor.canUndo).toBe(true)
    // A different saved revision with the same ID cannot inherit stale edits.
    expect(editor.load(first, false, false, true)).toBe(true)
    expect(editor.canUndo).toBe(false)
    expect(editor.canRedo).toBe(false)
  } finally { editor.dispose() }
})
