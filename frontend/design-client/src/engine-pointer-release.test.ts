import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { canvasDropFrame, createCanvasDropIndex, releaseDropIndex, type CanvasDropIndex } from './canvas-drop'
import * as geometry from './geometry'
import { captureImmutable, freezeOwnedDocument, immutableDocument } from './immutable-document'
import { poseDocumentSource } from './pose-document'

afterEach(() => vi.restoreAllMocks())

const dropModule = await import('./canvas-drop')

function moveFixture() {
  const document = blank('Release split')
  const frame = node('frame', 0, 0, 400, 300); frame.name = 'Board'
  const rect = node('rectangle', 500, 100, 80, 60); rect.name = 'Mover'
  document.nodes = { [frame.id]: frame, [rect.id]: rect }
  document.pages[0].children = [frame.id, rect.id]
  const editor = new Editor(blank())
  editor.load(document)
  return { editor, frame, rect }
}

type TransactionProbe = { dropIndex?: CanvasDropIndex }
const transactionOf = (editor: Editor) =>
  (editor as unknown as { transaction: TransactionProbe }).transaction

test('release reuses an index built for the exact still-published document', () => {
  const { editor, rect } = moveFixture()
  try {
    const source = editor.state.doc
    expect(immutableDocument(source)).toBe(true)
    editor.select([rect.id])
    editor.begin('Move')
    expect(editor.canvasMovePreservesParents([rect.id], { x: 575, y: 155 })).toBe(true)
    const index = transactionOf(editor).dropIndex
    expect(index).toBeDefined()
    const hit = vi.spyOn(dropModule, 'canvasDropFrame')
    editor.finishCanvasMove({ x: 575, y: 155 })
    expect(hit.mock.calls.at(-1)![0]).toBe(source)
    expect(hit.mock.calls.at(-1)![5]).toBe(index)
    editor.cancel()
  } finally { editor.dispose() }
})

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
    const source = editor.state.doc
    editor.select([rect.id])
    editor.begin('移动')
    // Publish a translation-only preview: same parents, moved transform.
    expect(editor.preview({ [rect.id]: { transform: [1, 0, 0, 1, 530, 130] } },
      { ids: [rect.id], point: { x: 570, y: 150 }, force: false, preserveParent: false })).toBe(true)
    expect(editor.state.doc).not.toBe(source)
    expect(poseDocumentSource(source, editor.state.doc)).toBeDefined()
    // One gesture baseline build for the whole gesture (placement checks).
    expect(dropIndexSpy.mock.calls.length).toBe(1)
    // Release point off the recorded receipt point: the release hit-test runs.
    const coldParents = vi.spyOn(geometry, 'allParents')
    editor.finishCanvasMove({ x: 575, y: 155 }, false)
    const releaseCall = dropFrameSpy.mock.calls.at(-1)!
    expect(releaseCall[5]).toBe(dropIndexSpy.mock.results[0].value)
    expect(dropIndexSpy.mock.calls.length).toBe(1)
    expect(coldParents).not.toHaveBeenCalled()
    // A fresh hit on the same inputs performs the index's parent lookup.
    const [document, page, roots, point, force, , options] = releaseCall
    expect(canvasDropFrame(document, page, roots, point, force, undefined, options)).toBeUndefined()
    expect(coldParents).toHaveBeenCalledTimes(1)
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

/** Duplication restarts the gesture baseline. Release must not use the
 * original index or assume an uncertified copy retained its topology. */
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
    const originalIndex = transactionOf(editor).dropIndex
    expect(originalIndex).toBeDefined()
    const originals = editor.topSelection()
    // The restarted gesture drives the copies; the originals stay in place.
    const roots = editor.moveDuplication(true, originals)
    expect(roots.length).toBe(1)
    expect(roots[0]).not.toBe(rect.id)
    expect(transactionOf(editor).dropIndex).toBeUndefined()
    // The restarted gesture rebuilds its index from the copy-inclusive document.
    expect(editor.preview(Object.fromEntries(roots.map(id => [id, { transform: [1, 0, 0, 1, 640, 190] }])),
      { ids: roots, point: { x: 680, y: 210 }, force: false, preserveParent: false })).toBe(true)
    expect(dropIndexSpy.mock.calls.length).toBe(2)
    expect(transactionOf(editor).dropIndex).not.toBe(originalIndex)
    // The copy-inclusive base is a new layout publication.
    editor.finishCanvasMove({ x: 680, y: 210 }, true)
    expect(dropFrameSpy.mock.calls.at(-1)![5]).toBeUndefined()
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

test.each(['reorder', 'change-kind', 'replace'] as const)(
  'release checks the published frames after a %s within the same gesture', change => {
    const doc = blank('Release overlap'), first = node('frame', 0, 0, 160, 160)
    const front = node('frame', 0, 0, 160, 160), mover = node('rectangle', 320, 240, 8, 10)
    doc.nodes = { [first.id]: first, [front.id]: front, [mover.id]: mover }
    doc.pages[0].children = [first.id, front.id, mover.id]
    const editor = new Editor(blank())
    const release = { x: 40, y: 40 }
    try {
      editor.load(doc)
      editor.select([mover.id])
      editor.begin('Move')
      expect(editor.preview({ [mover.id]: { transform: [1, 0, 0, 1, 350, 260] } }, {
        ids: [mover.id], point: { x: 355, y: 265 }, force: false, preserveParent: false,
      })).toBe(true)
      const oldIndex = transactionOf(editor).dropIndex
      expect(oldIndex).toBeDefined()
      expect(canvasDropFrame(editor.state.doc, editor.state.page, [mover.id], release)).toBe(front.id)
      if (change === 'reorder') {
        editor.change('Raise first frame', draft => { draft.pages[0].children = [front.id, first.id, mover.id] })
      } else if (change === 'change-kind') {
        editor.change('Convert frame to shape', draft => {
          draft.nodes[front.id].kind = 'rectangle'
          draft.nodes[front.id].clip = false
        })
      } else {
        editor.set({ doc: captureImmutable(structuredClone(editor.state.doc))! })
      }
      const expected = change === 'replace' ? front.id : first.id
      expect(canvasDropFrame(editor.state.doc, editor.state.page, [mover.id], release)).toBe(expected)
      expect(transactionOf(editor).dropIndex).toBe(oldIndex)
      const hit = vi.spyOn(dropModule, 'canvasDropFrame')
      editor.finishCanvasMove(release)
      expect(hit.mock.calls.at(-1)![5]).toBeUndefined()
      editor.commit()
      expect(editor.state.doc.nodes[expected].children).toContain(mover.id)
    } finally { editor.dispose() }
  },
)

test('an index built over caller-owned mutable layers is not a release witness', () => {
  const doc = blank(), page = doc.pages[0], frame = node('frame', 0, 0, 100, 100)
  doc.nodes[frame.id] = frame; page.children.push(frame.id)
  const index = createCanvasDropIndex(doc, page.id)
  expect(releaseDropIndex(index, doc, page.id)).toBeUndefined()
  expect(freezeOwnedDocument(doc)).toBe(true)
  expect(releaseDropIndex(index, doc, page.id)).toBeUndefined()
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
    const doc = editor.state.doc, page = editor.state.page
    const fresh = (x: number, y: number) => canvasDropFrame(doc, page, [mover.id], { x, y }, false, undefined, { allowOversize: true })
    const points = [[120, 60], [425, 190], [300, 30], [599, 399], [700, 330], [45, 45], [350, 350]]
    // The oracle points must exercise more than one outcome.
    expect(new Set(points.map(([x, y]) => fresh(x, y))).size).toBeGreaterThan(1)
    for (const [x, y] of points)
      expect(canvasDropFrame(doc, page, [mover.id], { x, y }, false, index, { allowOversize: true })).toBe(fresh(x, y))
  } finally { editor.dispose() }
})
