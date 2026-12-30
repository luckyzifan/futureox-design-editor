import { expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { buildWorkspacePageEntry, immutableDocumentMemoryBytes, WORKSPACE_CACHE_BYTES } from './desktop-workspace-cache'
import { freezeOwnedDocument } from './immutable-document'
import { createGraphHistory } from './kernel/graph-history'
import { blank, type DesignDocument } from './model'
import { retainImmutableDocument } from './prepared-document'
import { estimateTabHistoryBytes, parkTabHistory } from './tab-history-budget'

function sketch(size: number) {
  const doc = blank('Sketch')
  doc.schemaVersion = 38
  doc.designSystem = {
    ...emptySystem(),
    sketchContainers: { sketchAssetImageBytes: { 'images/素材.png': 'A'.repeat(size) } },
  }
  return doc
}

function parked(doc: DesignDocument) {
  const head = { id: doc.id, revision: 2, name: doc.name, hash: 'a'.repeat(64), updatedAt: 1, deleted: false }
  const encode = vi.fn(async () => ({ json: '' }))
  // A delta commit has no prepared JSON. There may be no visible image paints.
  const entry = buildWorkspacePageEntry(head, { json: '' }, encode, retainImmutableDocument(doc, undefined, 1))
  const histories = new Map(), core = { free: vi.fn() }
  parkTabHistory(histories, doc.id, { undo: [{}], redo: [], core }, doc)
  expect(encode).not.toHaveBeenCalled()
  return { entry, histories, core }
}

test('#8067 a retained Sketch archive alone can exceed both inactive budgets', () => {
  const doc = sketch(WORKSPACE_CACHE_BYTES + 4)
  expect(freezeOwnedDocument(doc)).toBe(true)
  const { entry, histories, core } = parked(doc)
  expect.soft(entry === undefined).toBe(true)
  expect.soft(histories.size).toBe(0)
  expect(core.free).toHaveBeenCalledOnce()
})

test('#8067 count image datasets even when no layer uses them', () => {
  const doc = sketch(0)
  const image = 'data:image/png;base64,' + 'a'.repeat(7 * 1024 * 1024)
  doc.designSystem!.sketchDatasets = { photos: {
    id: 'photos', name: 'Local', kind: 'images', items: Array(5).fill(image),
  } }
  expect(freezeOwnedDocument(doc)).toBe(true)
  const { entry, histories } = parked(doc)
  expect.soft(entry === undefined).toBe(true)
  expect(histories.size).toBe(0)
})

test('#8067 archive entries and structured data accumulate with rasters without caching partial scans', () => {
  const doc = sketch(0)
  const photos = { 'images/a': 'A'.repeat(4096), 'images/b': 'B'.repeat(8192) }
  doc.designSystem!.sketchContainers = { sketchAssetImageBytes: photos, unrelated: 'V'.repeat(20000) }
  doc.designSystem!.rasterAssets = { raster: 'R'.repeat(2048) }
  doc.designSystem!.sketchDatasets = {
    txt: { id: 'txt', name: 'Text', kind: 'text', items: ['图'.repeat(512)] },
    data: { id: 'data', name: 'JSON', kind: 'json', items: ['row'], fields: ['key'], records: [{ key: '📷'.repeat(4096) }] },
  }
  expect(freezeOwnedDocument(doc)).toBe(true)
  const payload = 4096 + 8192 + 2048 + 512 * 3 + 3 + 3 + 3 + 4096 * 4
  expect(estimateTabHistoryBytes(doc, 4095)).toBeGreaterThan(4095)
  expect(estimateTabHistoryBytes(doc)).toBe(payload)
  expect(immutableDocumentMemoryBytes(doc, 2000)).toBe(2000)
  const { entry, histories, core } = parked(doc)
  expect(entry?.bytes).toBe(payload + 1024)
  expect(entry?.prepared?.document).toBe(doc)
  expect(histories.get(doc.id).bytes).toBe(payload)
  expect(core.free).not.toHaveBeenCalled()
})

test.each(['undo', 'redo'])('#8067 the %s side can own the only remaining archive when parking', direction => {
  const withPhoto = sketch(8192)
  const empty = { ...withPhoto, designSystem: emptySystem() }
  const core = createGraphHistory(direction === 'undo' ? withPhoto : empty)
  const free = vi.spyOn(core, 'free')
  try {
    core.apply(core.revision, direction === 'undo' ? empty : withPhoto)
    if (direction === 'redo') core.undo()
    expect(core.document.designSystem?.sketchContainers).toBeUndefined()
    const histories = new Map()
    parkTabHistory(histories, empty.id, { undo: [], redo: [], core }, core.document, { maxBytes: 8191 })
    expect.soft(histories.size).toBe(0)
    expect(free).toHaveBeenCalledOnce()
  } finally { if (!free.mock.calls.length) core.free() }
})

test('#8067 parking shared archive members across edits preserves undo and redo at the exact budget', () => {
  const doc = sketch(8192)
  const core = createGraphHistory(doc)
  try {
    for (const name of ['One', 'Two', 'Three']) core.apply(core.revision, { ...core.document, name })
    core.undo()
    const histories = new Map()
    expect(parkTabHistory(histories, doc.id, { undo: [{}], redo: [{}], core }, core.document, { maxBytes: 8192 })).toBe(core)
    expect(histories.get(doc.id).bytes).toBe(8192)
    expect(core.undo().document.name).toBe('One')
    expect(core.redo().document.name).toBe('Two')
  } finally { core.free() }
})

test('#8067 a changed catalog shares the current arrays and counts each removed dataset once', () => {
  const doc = sketch(4096)
  const keep = { id: 'keep', name: 'Keep', kind: 'text' as const, items: ['a'.repeat(1024)] }
  const remove = { id: 'remove', name: 'Remove', kind: 'text' as const, items: ['b'.repeat(2048)] }
  doc.designSystem!.sketchDatasets = { keep, remove }
  const core = createGraphHistory(doc)
  try {
    core.apply(core.revision, { ...core.document, name: 'First' })
    core.apply(core.revision, { ...core.document, designSystem: { ...doc.designSystem!, sketchDatasets: { keep } } })
    core.apply(core.revision, { ...core.document, name: 'Last' })
    core.undo()
    const histories = new Map()
    const limit = 4096 + 1024 + 2048
    expect(parkTabHistory(histories, doc.id, { undo: [{}], redo: [{}], core }, core.document, { maxBytes: limit })).toBe(core)
    expect(histories.get(doc.id).bytes).toBe(limit)
    expect(core.undo().document.designSystem?.sketchDatasets?.remove).toEqual(remove)
    expect(core.redo().document.designSystem?.sketchDatasets?.remove).toBeUndefined()
  } finally { core.free() }
})

test('#8067 stop at the first over-budget member and ignore inherited and unrelated metadata', () => {
  const doc = sketch(0)
  const members = Object.create({ inherited: 'A'.repeat(4096) })
  members.first = 'A'.repeat(1024)
  members.receipt = { data: 'A'.repeat(4096) }
  doc.designSystem!.sketchContainers = { sketchAssetImageBytes: members, note: 'A'.repeat(4096) }
  expect(estimateTabHistoryBytes(doc)).toBe(1024)
  Object.defineProperty(members, 'later', { enumerable: true, get() { throw Error('unneeded member read') } })
  expect(estimateTabHistoryBytes(doc, 1023)).toBe(1024)
  expect(immutableDocumentMemoryBytes(doc, 1800)).toBe(1800)
})
