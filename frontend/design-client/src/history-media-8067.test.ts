import { expect, test, vi } from 'vitest'
import { encodePngFromRgba } from './animation-export'
import { pose } from './animation'
import { emptySystem } from './design-system'
import { documentPatch } from './document-patch'
import { freezeOwnedDocument, indexPreparedRows, patchProjectedRows, projectionRoot, projectionShape } from './immutable-document'
import { createGraphHistory } from './kernel/graph-history'
import { historyProjection } from './kernel/history-projection'
import { blank, node, paint, stroke, type DesignDocument } from './model'
import { historyMediaCounter } from './retained-paint-bytes'
import { estimateTabHistoryBytes, parkTabHistory } from './tab-history-budget'

function image(red: number) {
  const pixels = new Uint8Array([red, 32, 63, 255])
  const image = 'data:image/png;base64,' + Buffer.from(encodePngFromRgba(pixels, 1, 1)).toString('base64')
  return { ...paint('#ffffff', 'image'), image }
}

function scene() {
  const doc = blank('Inline media')
  doc.schemaVersion = 38
  const layer = node('rectangle')
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  doc.designSystem = emptySystem()
  return { doc, layer }
}

function frozen(doc: DesignDocument) {
  expect(freezeOwnedDocument(doc)).toBe(true)
  return doc
}

function park(core: ReturnType<typeof createGraphHistory>, limit: number) {
  const tabs = new Map()
  const id = core.document.id
  const retained = parkTabHistory(tabs, id, { undo: [], redo: [], core }, core.document, { maxBytes: limit })
  return { retained, bytes: tabs.get(id)?.bytes }
}

test.each(['undo', 'redo'])('#8067 an inline image owned only by a projected %s row can exceed the tab allowance', direction => {
  const { doc, layer } = scene()
  const photo = image(10)
  const empty = frozen(doc)
  const full = frozen({ ...doc, nodes: { [layer.id]: { ...layer, fills: [photo] } } })
  const inverse = historyProjection(full, empty, documentPatch(full, empty))
  expect('rows' in inverse && inverse.rows.size).toBe(1)
  const core = createGraphHistory(direction === 'undo' ? full : empty)
  const free = vi.spyOn(core, 'free')
  try {
    core.apply(core.revision, direction === 'undo' ? empty : full)
    if (direction === 'redo') core.undo()
    const bytes = estimateTabHistoryBytes(core.document)
    const result = park(core, bytes + photo.image.length - 1)
    expect.soft(result.bytes).toBeUndefined()
    expect(free).toHaveBeenCalledOnce()
  } finally { if (!free.mock.calls.length) core.free() }
})

test('#8067 a deleted image layer in a full snapshot contributes both fills and borders', () => {
  const { doc, layer } = scene()
  const fill = image(1), border = image(2)
  layer.fills = [fill]
  layer.strokes = [{ ...stroke(), paint: border }]
  const core = createGraphHistory(frozen(doc))
  try {
    core.apply(core.revision, frozen({ ...doc, pages: [{ ...doc.pages[0], children: [] }], nodes: {} }))
    const limit = fill.image.length + border.image.length
    expect(core.additionalHistoryBytes(1)).toBe(fill.image.length)
    expect(park(core, limit).bytes).toBe(limit)
    expect(core.undo().document.nodes[layer.id].strokes[0].paint.image).toBe(border.image)
    expect(core.redo().document.nodes[layer.id]).toBeUndefined()
  } finally { core.free() }
})

test('#8067 charge stable-ID image replacements once across both stacks and preserve history at the exact limit', () => {
  const { doc, layer } = scene()
  const a = image(1), b = image(2)
  expect(a.image.length).toBe(b.image.length)
  const photo = (fill: typeof a, name: string) => frozen({
    ...doc, nodes: { [layer.id]: { ...layer, name, fills: [{ ...fill }] } },
  })
  const core = createGraphHistory(photo(a, 'A'))
  try {
    core.apply(core.revision, photo(a, 'Rename'))
    core.apply(core.revision, photo(b, 'Change'))
    core.apply(core.revision, photo(b, 'Rename again'))
    core.apply(core.revision, photo(a, 'Revert'))
    core.undo()
    const limit = estimateTabHistoryBytes(core.document) + a.image.length
    expect(park(core, limit).bytes).toBe(limit)
    expect(core.undo().document.nodes[layer.id].fills[0].image).toBe(b.image)
    expect(core.redo().document.nodes[layer.id].fills[0].image).toBe(b.image)
    expect(core.redo().document.nodes[layer.id].fills[0].image).toBe(a.image)
  } finally { core.free() }
})

test('#8067 historical styles and animation can own media outside the current node table', () => {
  const { doc, layer } = scene()
  const fill = image(17), edge = image(18)
  const full: DesignDocument = {
    ...doc, designSystem: { ...emptySystem(), styles: { media: { kind: 'paint', name: 'Paint', value: [fill] } } },
    animations: [{
      id: 'clip', name: 'Animation', pageId: doc.pages[0].id, durationMs: 1000, delayMs: 0, repeat: 'once',
      tracks: [{ nodeId: layer.id, rotationTurns: 0, keyframes: [
        { timeMs: 0, easing: { kind: 'linear' }, value: { ...pose(layer), fills: [edge] } },
      ] }],
    }],
  }
  const core = createGraphHistory(frozen(full))
  try {
    core.apply(core.revision, frozen(doc))
    expect(core.additionalHistoryBytes(Infinity)).toBe(fill.image.length + edge.image.length)
    expect(core.undo().document.animations?.[0].tracks[0].keyframes[0].value.fills[0].image).toBe(edge.image)
  } finally { core.free() }
})

test('#8067 an animation-only change still contributes authored poses and property channels', () => {
  const { doc, layer } = scene()
  const still = image(71), frame = image(72), edge = image(73)
  const key = { timeMs: 0, easing: { kind: 'linear' as const } }
  const value = pose(layer)
  const full: DesignDocument = { ...doc, animations: [{
    id: 'clip', name: 'Animation', pageId: doc.pages[0].id, durationMs: 1000, delayMs: 0, repeat: 'once',
    tracks: [{ nodeId: layer.id, rotationTurns: 0,
      keyframes: [{ ...key, value }],
      authoredKeyframes: [{ ...key, value: { ...value, fills: [still] } }],
      properties: { fills: [{ ...key, value: [frame] }], strokes: [{ ...key, value: [{ ...stroke(), paint: edge }] }] },
    }],
  }] }
  const core = createGraphHistory(frozen(full))
  try {
    core.apply(core.revision, frozen(doc))
    expect(core.additionalHistoryBytes(Infinity)).toBe(still.image.length + frame.image.length + edge.image.length)
  } finally { core.free() }
})

test('#8067 an image reused twice on one layer counts both occurrences, without recharging reordered paints', () => {
  const { doc, layer } = scene()
  const a = image(3), b = image(4)
  const version = (fills: typeof layer.fills) => frozen({ ...doc, nodes: { [layer.id]: { ...layer, fills } } })
  const core = createGraphHistory(version([a, b, { ...image(3) }]))
  try {
    core.apply(core.revision, version([b, a]))
    core.apply(core.revision, version([a, b]))
    expect(core.additionalHistoryBytes(Infinity)).toBe(a.image.length)
  } finally { core.free() }
})

test('#8067 a shared raster key in a historic paint does not duplicate its table charge', () => {
  const { doc, layer } = scene()
  const key = 'fd-raster:513c51c0-c660-42d4-886b-cfa6397fefff'
  const fill = image(42)
  const full = { ...doc, designSystem: { ...emptySystem(), rasterAssets: { [key]: fill.image } },
    nodes: { [layer.id]: { ...layer, fills: [{ ...fill, image: key }] } } }
  const core = createGraphHistory(frozen(full))
  try {
    core.apply(core.revision, frozen(doc))
    expect(core.additionalHistoryBytes(Infinity)).toBe(fill.image.length)
  } finally { core.free() }
})

test('#8067 history counts override media from strong rows only and stops at the first excess', () => {
  const { doc, layer } = scene()
  const photo = image(91), video = 'data:video/mp4;base64,AAAA'
  const source = { ...layer, instance: { componentId: 'component', propertyValues: {}, overrides: {
    item: { fills: [photo], strokes: [{ ...stroke(), paint: { ...paint('#ffffff'), video } }] },
  } } }
  const exact = new WeakRef(doc)
  const deref = vi.spyOn(exact, 'deref')
  const entry = { root: projectionRoot(doc), exact, rows: new Map([[layer.id, source]]) }
  expect(historyMediaCounter(doc)(entry, Infinity)).toBe(photo.image.length + video.length)
  expect(deref).not.toHaveBeenCalled()
  const tail = vi.fn(() => image(3))
  const fills = [photo, photo]
  Object.defineProperty(fills, 1, { get: tail })
  const changed = { ...entry, rows: new Map([[layer.id, { ...layer, fills }]]) }
  expect(historyMediaCounter(doc)(changed, photo.image.length - 1)).toBe(photo.image.length)
  expect(tail).not.toHaveBeenCalled()
})

test('#8067 full snapshots of a paged table do not materialize either plain table', () => {
  const { doc, layer } = scene()
  for (let i = 0; i < 512; i++) {
    const id = `row-${i}`
    doc.nodes[id] = { ...layer, id }
    doc.pages[0].children.push(id)
  }
  indexPreparedRows(frozen(doc))
  const photo = image(9)
  const current = patchProjectedRows(doc, [[layer.id, { ...layer, name: 'Edited' }]])
  const previous = patchProjectedRows(doc, [[layer.id, { ...layer, fills: [photo] }]])
  const count = historyMediaCounter(current)
  expect(count({ full: previous }, Infinity)).toBe(photo.image.length)
  expect(count({ full: previous }, Infinity)).toBe(0)
  expect(projectionShape(current, doc)?.materialized).toBe(false)
  expect(projectionShape(previous, doc)?.materialized).toBe(false)
})
