import { expect, test, vi } from 'vitest'
import { freezeOwnedDocument } from '../immutable-document'
import { blank, node, type DesignDocument, type Matrix } from '../model'
import { producePoseDocument } from '../pose-document'
import { spatial_projections_json } from '../generated/design-kernel/design_kernel'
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
  const spy = vi.spyOn(JSON, 'stringify')
  try {
    kernelSpatialDocument(doc)
    return spy.mock.calls.filter(([input]) => input === doc).length
  } finally { spy.mockRestore() }
}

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
  freezeOwnedDocument(doc)
  expect(kernelSpatialDocument(doc)).toBe(doc)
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
