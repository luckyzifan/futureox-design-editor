import { expect, test, vi } from 'vitest'
import { freezeOwnedDocument, indexPreparedRows } from '../immutable-document'
import { produceDocumentDraft } from '../document-patch'
import { createGraphHistory } from './graph-history'
import { blank, node, type DesignDocument, type Matrix } from '../model'
import { poseDocumentSource, producePoseDocument } from '../pose-document'
import { Editor } from '../engine'
import * as kernel from '../generated/design-kernel/design_kernel'
const { spatial_projections_json } = kernel
import { interactionPatchedDocument } from './interaction-document-source'
import { kernelSpatialDocument, kernelSpatialSelectionCorners } from './picking'

function fixture() {
  const doc = blank('二维与三维')
  doc.schemaVersion = 38
  const frame = node('frame', -12, 6, 300, 200)
  const shape = node('rectangle', 30, 50, 70, 40)
  frame.children = [shape.id]
  doc.pages[0].children = [frame.id]
  doc.nodes = { [frame.id]: frame, [shape.id]: shape }
  return { doc, frame, shape }
}

// Observe only the actual handoff of this snapshot to WASM. The cold
// reference below uses the original full-document entry without a receipt.
function fullHandoffs(doc: DesignDocument) {
  const spy = vi.spyOn(kernel, 'spatial_projections_json')
  try {
    kernelSpatialDocument(doc)
    return spy.mock.calls.length
  } finally { spy.mockRestore() }
}

test('a flat append requires native admission before it can reuse the projection', () => {
  const doc = blank()
  doc.schemaVersion = 38
  for (let i = 0; i < 520; i++) {
    const shape = node('rectangle', i, 0, 5, 5)
    doc.pages[0].children.push(shape.id)
    doc.nodes[shape.id] = shape
  }
  expect(freezeOwnedDocument(doc)).toBe(true)
  indexPreparedRows(doc)
  expect(fullHandoffs(doc)).toBe(1)
  const leaf = node('rectangle')
  const append = () => produceDocumentDraft(doc, draft => {
    draft.nodes[leaf.id] = leaf
    draft.pages[0].children.push(leaf.id)
  })
  expect(fullHandoffs(append())).toBe(1)
  const history = createGraphHistory(doc)
  try {
    const committed = history.apply(0, append()).document
    expect(fullHandoffs(committed)).toBe(0)
    expect(spatial_projections_json(JSON.stringify(committed))).toBe('{}')
    expect(history.undo().document).toBe(doc)
    expect(history.redo().document).toBe(committed)
  } finally { history.free() }
})

test('validated flat Editor and display poses avoid a second full WASM handoff', () => {
  const { doc, frame, shape } = fixture()
  expect(freezeOwnedDocument(doc)).toBe(true)
  expect(fullHandoffs(doc)).toBe(1)
  const transform: Matrix = [0.125, -1.5, 1.375, -0, -15.375, 1e-290]
  const edit = producePoseDocument(doc, { [shape.id]: { transform } })!
  const screen = interactionPatchedDocument(doc, { [frame.id]: { transform } })
  for (const pose of [edit, screen]) {
    expect(fullHandoffs(pose)).toBe(0)
    expect(kernelSpatialDocument(pose)).toBe(pose)
    expect(spatial_projections_json(JSON.stringify(pose))).toBe('{}')
  }
  expect(Object.is(edit.nodes[shape.id].transform[3], -0)).toBe(true)
  expect(fullHandoffs(structuredClone(edit))).toBe(1)
})

test('invalid display matrices reach full admission and never populate the cache', () => {
  const { doc, shape } = fixture()
  freezeOwnedDocument(doc)
  kernelSpatialDocument(doc)
  for (const transform of [[0, 0, 0, 0, 0, 0], [1, 0, 0, 1, 1e7 + 1, 0]] as Matrix[]) {
    const pose = interactionPatchedDocument(doc, { [shape.id]: { transform } })
    expect(() => kernelSpatialDocument(pose)).toThrow(/Invalid scene node/)
    expect(() => kernelSpatialDocument(pose)).toThrow(/Invalid scene node/)
  }
})

test('a pose first drawn after pointer release retains only its scene provenance', () => {
  const { doc, shape } = fixture()
  const editor = new Editor(blank())
  try {
    editor.load(doc)
    const start = editor.state.doc
    kernelSpatialDocument(start)
    editor.begin('move')
    const transform: Matrix = [1, 0, 0, 1, 72.375, 5.125]
    expect(editor.preview({ [shape.id]: { transform } })).toBe(true)
    expect(poseDocumentSource(start, editor.state.doc)).toBeDefined()
    editor.commit()
    const committed = editor.state.doc
    expect(poseDocumentSource(start, committed)).toBeUndefined()
    expect(fullHandoffs(committed)).toBe(0)
    editor.begin('rotate')
    expect(editor.preview({ [shape.id]: { transform: [0, 1, -1, 0, 30, 12] } })).toBe(true)
    expect(poseDocumentSource(start, editor.state.doc)).toBeUndefined()
    expect(poseDocumentSource(committed, editor.state.doc)).toBeDefined()
    editor.cancel()
    editor.undo()
    expect(editor.state.doc.nodes[shape.id].transform).toEqual(shape.transform)
    editor.redo()
    expect(editor.state.doc.nodes[shape.id].transform).toEqual(transform)
  } finally { editor.dispose() }
})

test('a mutable copy taken before ownership cannot inherit a later flat receipt', () => {
  const { doc, frame, shape } = fixture()
  shape.width = -4
  const early = interactionPatchedDocument(doc, { [frame.id]: { transform: [1, 0, 0, 1, 23, 7] } })
  doc.nodes[shape.id] = { ...shape, width: 10 }
  freezeOwnedDocument(doc)
  kernelSpatialDocument(doc)
  expect(() => kernelSpatialDocument(early)).toThrow(/Invalid scene node/)
})

test('repeats keep their independent expansion check even when the projection is empty', () => {
  const { doc, shape } = fixture()
  shape.repeat = { count: 3, translation: { x: 0, y: 0 }, pivot: { x: 0, y: 0 }, rotation: 0,
    scale: { x: 20, y: 1 } }
  const plain = node('rectangle', 10, 10, 40, 40)
  doc.pages[0].children.push(plain.id)
  doc.nodes[plain.id] = plain
  freezeOwnedDocument(doc)
  expect(kernelSpatialDocument(doc)).toBe(doc)
  // A pose on a repeat-disjoint sibling stays on the zero-handoff flat path
  const plainPose = producePoseDocument(doc, { [plain.id]: { transform: [0.8, 0.6, -0.6, 0.8, 12, 14] } })!
  expect(fullHandoffs(plainPose)).toBe(0)
  expect(kernelSpatialDocument(plainPose)).toBe(plainPose)
  // A pose on the repeat node itself still runs full Rust repeat validation
  const pose = producePoseDocument(doc, { [shape.id]: { transform: [1, 0, 0, 1, 1e7, 0] } })!
  expect(() => kernelSpatialDocument(pose)).toThrow(/Repeated transform exceeds precision budget/)
})

test('a spatial descendant recomputes projection and corners for a new parent pose', () => {
  const { doc, frame, shape } = fixture()
  frame.clip = false
  frame.spatial = { perspective: { distance: 540, visible: true } }
  shape.spatial = { pose: { rotateX: 30, rotateY: 25, rotateZ: 0, depth: 108, origin: [.5, .5],
    visible: true, backfaceVisible: true } }
  freezeOwnedDocument(doc)
  const original = kernelSpatialSelectionCorners(doc, shape.id)
  expect(original).toHaveLength(4)
  const pose = producePoseDocument(doc, { [frame.id]: { transform: [0, 1, -1, 0, 175, 5] } })!
  expect(fullHandoffs(pose)).toBe(1)
  const cold = structuredClone(pose)
  expect(kernelSpatialDocument(pose)).toEqual(kernelSpatialDocument(cold))
  expect(kernelSpatialSelectionCorners(pose, shape.id)).toEqual(kernelSpatialSelectionCorners(cold, shape.id))
  expect(kernelSpatialSelectionCorners(pose, shape.id)).not.toEqual(original)
})
