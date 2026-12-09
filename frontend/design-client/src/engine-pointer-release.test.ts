import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { canvasDropFrame, type CanvasDropIndex } from './canvas-drop'

afterEach(() => vi.restoreAllMocks())

const dropModule = await import('./canvas-drop')

function moveFixture() {
  const document = blank('Release split')
  const frame = node('frame', 0, 0, 400, 300); frame.name = 'Board'
  const rect = node('rectangle', 500, 100, 80, 60); rect.name = 'Mover'
  document.nodes = { [frame.id]: frame, [rect.id]: rect }
  document.pages[0].children = [frame.id, rect.id]
  return { editor: new Editor(document), frame, rect }
}

type TransactionProbe = { dropTopologyMoved?: boolean; dropIndex?: CanvasDropIndex }
const transactionOf = (editor: Editor) =>
  (editor as unknown as { transaction: TransactionProbe }).transaction

/** A GPU-style translation gesture: the published previews keep the gesture
 * topology, so the release hit-test can reuse the fixed gesture drop index
 * instead of walking the whole page again. `canvasDropFrame` rebuilds
 * internally whenever its index argument is undefined (canvas-drop.ts), so the
 * reuse evidence is the index argument plus an unchanged engine build count. */
test('release reuses the gesture drop index while previews stayed translation-only', () => {
  const { editor, rect } = moveFixture()
  const dropFrameSpy = vi.spyOn(dropModule, 'canvasDropFrame')
  const dropIndexSpy = vi.spyOn(dropModule, 'createCanvasDropIndex')
  try {
    editor.select([rect.id])
    editor.begin('移动')
    // Publish a translation-only preview: same parents, moved transform.
    expect(editor.preview({ [rect.id]: { transform: [1, 0, 0, 1, 530, 130] } },
      { ids: [rect.id], point: { x: 570, y: 150 }, force: false, preserveParent: false })).toBe(true)
    expect(transactionOf(editor).dropTopologyMoved).toBeUndefined()
    // One gesture baseline build for the whole gesture (placement checks).
    expect(dropIndexSpy.mock.calls.length).toBe(1)
    // Release point off the recorded receipt point: the release hit-test runs.
    editor.finishCanvasMove({ x: 575, y: 155 }, false)
    const releaseCall = dropFrameSpy.mock.calls.at(-1)!
    expect(releaseCall[5]).toBeDefined()
    expect(releaseCall[5]!.document).toBe(editor.state.doc.id)
    // The gesture index was handed over: no second O(n) rebuild.
    expect(dropIndexSpy.mock.calls.length).toBe(1)
    editor.commit()
    expect(editor.state.doc.nodes[rect.id].transform).toEqual([1, 0, 0, 1, 530, 130])
    expect(editor.interactionActive).toBe(false)
  } finally { editor.dispose() }
})

/** A reparented preview invalidates the gesture topology; release must keep
 * rebuilding the index exactly like before (fail-closed guard). */
test('a reparented preview forces the release index rebuild as before', () => {
  const { editor, frame, rect } = moveFixture()
  const dropFrameSpy = vi.spyOn(dropModule, 'canvasDropFrame')
  const dropIndexSpy = vi.spyOn(dropModule, 'createCanvasDropIndex')
  try {
    editor.select([rect.id])
    editor.begin('移动')
    // Moving the root-level rectangle into the frame publishes a reparented
    // preview, which must retire the gesture index.
    expect(editor.preview({ [rect.id]: { transform: [1, 0, 0, 1, 100, 50] } },
      { ids: [rect.id], point: { x: 140, y: 80 }, force: false, preserveParent: false })).toBe(true)
    expect(editor.state.doc.pages[0].children.includes(rect.id)).toBe(false)
    expect(editor.state.doc.nodes[frame.id].children.includes(rect.id)).toBe(true)
    expect(transactionOf(editor).dropTopologyMoved).toBe(true)
    expect(transactionOf(editor).dropIndex).toBeDefined()
    expect(dropIndexSpy.mock.calls.length).toBe(1)
    editor.finishCanvasMove({ x: 140, y: 80 }, true)
    // The release hit-test ran without the stale gesture index: canvas-drop
    // rebuilds the index internally whenever this argument is undefined.
    expect(dropFrameSpy.mock.calls.at(-1)![5]).toBeUndefined()
    editor.commit()
    expect(editor.state.doc.nodes[frame.id].children.includes(rect.id)).toBe(true)
  } finally { editor.dispose() }
})

/** Duplication restarts the gesture baseline: the pre-copy index is discarded,
 * and the restarted gesture's own index is what a later release may reuse. */
test('a duplication restart retires the pre-copy gesture index', () => {
  const { editor, rect } = moveFixture()
  const dropFrameSpy = vi.spyOn(dropModule, 'canvasDropFrame')
  const dropIndexSpy = vi.spyOn(dropModule, 'createCanvasDropIndex')
  try {
    editor.select([rect.id])
    editor.begin('移动')
    expect(editor.preview({ [rect.id]: { transform: [1, 0, 0, 1, 530, 130] } },
      { ids: [rect.id], point: { x: 570, y: 150 }, force: false, preserveParent: false })).toBe(true)
    expect(dropIndexSpy.mock.calls.length).toBe(1)
    const originals = editor.topSelection()
    // The restarted gesture drives the copies; the originals stay in place.
    const roots = editor.moveDuplication(true, originals)
    expect(roots.length).toBe(1)
    expect(roots[0]).not.toBe(rect.id)
    expect(transactionOf(editor).dropIndex).toBeUndefined()
    expect(transactionOf(editor).dropTopologyMoved).toBeUndefined()
    // The restarted gesture rebuilds its index from the copy-inclusive document.
    expect(editor.preview(Object.fromEntries(roots.map(id => [id, { transform: [1, 0, 0, 1, 640, 190] }])),
      { ids: roots, point: { x: 680, y: 210 }, force: false, preserveParent: false })).toBe(true)
    expect(dropIndexSpy.mock.calls.length).toBe(2)
    // Receipt mismatch (force differs): the restarted gesture index is reused.
    editor.finishCanvasMove({ x: 680, y: 210 }, true)
    expect(dropFrameSpy.mock.calls.at(-1)![5]).toBe(transactionOf(editor).dropIndex)
    expect(dropIndexSpy.mock.calls.length).toBe(2)
    editor.commit()
    expect(editor.state.doc.pages[0].children.length).toBe(3)
  } finally { editor.dispose() }
})

test('the gesture drop index stays exact for a same-topology translated scene', () => {
  const document = blank('Exact reuse')
  const frame = node('frame', 0, 0, 400, 300)
  const inner = node('frame', 40, 40, 200, 160); inner.name = 'Inner'
  frame.children = [inner.id]; document.nodes[frame.id] = frame; document.nodes[inner.id] = inner
  const rect = node('rectangle', 500, 100, 80, 60)
  document.nodes[rect.id] = rect
  document.pages[0].children = [frame.id, rect.id]
  const editor = new Editor(document)
  try {
    editor.select([rect.id])
    editor.begin('移动')
    // The whole gesture stays outside every frame: previews publish
    // translation-only and keep the gesture topology.
    editor.preview({ [rect.id]: { transform: [1, 0, 0, 1, 460, 40] } },
      { ids: [rect.id], point: { x: 500, y: 70 }, force: false, preserveParent: false })
    // Release over the inner frame: the reused gesture index must hit it with
    // live geometry (the index caches hierarchy only, never camera pixels).
    editor.finishCanvasMove({ x: 120, y: 60 }, false)
    editor.commit()
    expect(editor.state.doc.nodes[inner.id].children.includes(rect.id)).toBe(true)
    // The rect kept its world pose: world translate(460,40) → inner local.
    expect(editor.state.doc.nodes[rect.id].transform).toEqual([1, 0, 0, 1, 420, 0])
  } finally { editor.dispose() }
})

/** Oracle: over a page with nested and clipped frames, every release point
 * resolves to the same target through the reused gesture index and through the
 * fresh rebuild the release path used before. */
test('reused release hit-tests equal fresh rebuilds across a nested scene', () => {
  const document = blank('Oracle')
  const outer = node('frame', 0, 0, 600, 400)
  const inner = node('frame', 40, 40, 200, 160); inner.name = 'Inner'
  const clipped = node('frame', 300, 40, 250, 300); clipped.clip = true
  const leaf = node('rectangle', 10, 10, 60, 40)
  inner.children = [leaf.id]; outer.children = [inner.id, clipped.id]
  const mover = node('rectangle', 700, 320, 80, 60)
  document.nodes = { [outer.id]: outer, [inner.id]: inner, [clipped.id]: clipped, [leaf.id]: leaf, [mover.id]: mover }
  document.pages[0].children = [outer.id, mover.id]
  const editor = new Editor(document)
  try {
    editor.select([mover.id])
    editor.begin('移动')
    editor.preview({ [mover.id]: { transform: [1, 0, 0, 1, 690, 300] } },
      { ids: [mover.id], point: { x: 730, y: 330 }, force: false, preserveParent: false })
    const index = transactionOf(editor).dropIndex
    expect(index).toBeDefined()
    expect(transactionOf(editor).dropTopologyMoved).toBeUndefined()
    const doc = editor.state.doc, page = editor.state.page
    const fresh = (x: number, y: number) => canvasDropFrame(doc, page, [mover.id], { x, y }, false, undefined, { allowOversize: true })
    const points = [[120, 60], [425, 190], [300, 30], [599, 399], [700, 330], [45, 45], [350, 350]]
    // The oracle points must exercise more than one outcome.
    expect(new Set(points.map(([x, y]) => fresh(x, y))).size).toBeGreaterThan(1)
    for (const [x, y] of points)
      expect(canvasDropFrame(doc, page, [mover.id], { x, y }, false, index, { allowOversize: true })).toBe(fresh(x, y))
  } finally { editor.dispose() }
})
