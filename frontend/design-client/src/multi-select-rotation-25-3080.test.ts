import { MAX_LIVE_SELECTION, needsDocumentRotation } from './kernel/interaction-limit'
import { expect, test } from 'vitest'
import { blank, node, type Matrix } from './model'
import { documentPatch } from './document-patch'
import { interactionPatchedDocument, interactionDocumentSource } from './kernel/interaction-document-source'
import { interactionPatchTransforms } from './kernel/interaction-patch-transforms'
import { planInteractionLayers, interactionOffsets, interactionPatchedTransforms, interactionAffineEligible } from './kernel/interaction-layers'
import { ResidentPoseReuse, samePoseTransforms } from './kernel/resident-pose-reuse'
import { capturePoseOrigins } from './kernel/gpu/resident-pose-origin'
import { FrozenResidentOverlayPoses } from './kernel/gpu/resident-affine-pose'

function rotatedFixture() {
  const document = blank()
  const ids: string[] = []
  for (let i = 0; i < 25; i++) {
    const shape = node('rectangle', 20 + (i % 5) * 70, 30 + Math.floor(i / 5) * 62, 34, 28)
    document.nodes[shape.id] = shape
    ids.push(shape.id)
  }
  const board = node('frame', 10, 20, 500, 400)
  board.children = ids
  board.clip = false
  board.blend = 'normal'
  document.nodes[board.id] = board
  document.pages[0].children = [board.id]
  const patches = Object.fromEntries(ids.map((id, i) => [id, {
    transform: [0, 1, -1, 0, 80 + i, 45 - i] as Matrix,
  }]))
  return { document, ids, patches }
}

test('25 selected children inside a board stay on the live affine pose path through patch, worker and pose boundaries', () => {
  const { document, ids, patches } = rotatedFixture()
  const patched = interactionPatchedDocument(document, patches)
  expect(interactionDocumentSource(patched)?.document).toBe(document)
  expect(interactionOffsets({ document, pageId: document.pages[0].id, ids, layers: [] }, patched)).toBeNull()
  const transforms = Object.fromEntries(Object.entries(patches).map(([id, patch]) => [id, patch.transform]))
  expect(interactionPatchTransforms(document, documentPatch(document, patched), ids)).toEqual(transforms)
  expect(interactionPatchedTransforms({ document, pageId: document.pages[0].id, ids, layers: [] }, document, patches)).toEqual(transforms)
  const plan = { document, pageId: document.pages[0].id, ids, layers: [] }
  expect(interactionAffineEligible(plan)).toBe(true)
  expect(samePoseTransforms(transforms, structuredClone(transforms))).toBe(true)
  const reuse = new ResidentPoseReuse()
  const input = { scene: {}, driver: {}, texture: {}, window: { x: 0, y: 0, w: 640, h: 480 }, transforms }
  reuse.record(input)
  expect(reuse.matches({ ...input, transforms: structuredClone(transforms) })).toBe(true)
  const scene = {
    view: { x: 0, y: 0, zoom: 1 }, roots: ids, interactionSelection: ids,
    nodes: Object.fromEntries(ids.map(id => [id, {
      id, matrix: [...document.nodes[id].transform], parent: null, children: [], fills: [], strokes: [], effects: [],
    }])),
  } as unknown as import('./kernel/gpu/types').GpuScene
  expect(capturePoseOrigins(scene, ids)?.size).toBe(25)
  const owner = {}
  const frozen = new FrozenResidentOverlayPoses()
  expect(frozen.freeze(owner, 41, scene)).toBe(true)
  expect(frozen.resolve(owner, 41, transforms)).toBeDefined()
})

test('the live pose ceiling is inclusive at the host-derived limit and the next selected root falls back atomically', () => {
  const { document } = rotatedFixture()
  const sixtyFour: string[] = []
  for (let i = 0; i < MAX_LIVE_SELECTION; i++) {
    const shape = node('rectangle', i * 12, 0, 10, 10)
    document.nodes[shape.id] = shape
    sixtyFour.push(shape.id)
  }
  const accepted = Object.fromEntries(sixtyFour.map((id, i) => [id, { transform: [1, 0, 0, 1, i, i * 2] as Matrix }]))
  expect(interactionDocumentSource(interactionPatchedDocument(document, accepted))?.document).toBe(document)
  const extra = node('rectangle', 0, 0, 10, 10)
  document.nodes[extra.id] = extra
  const rejected = { ...accepted, [extra.id]: { transform: [1, 0, 0, 1, 9, 9] as Matrix } }
  const fallback = interactionPatchedDocument(document, rejected)
  expect(interactionDocumentSource(fallback)).toBeUndefined()
  expect(fallback.nodes[extra.id].transform).toEqual(rejected[extra.id].transform)
})

test('25 page-root selections retain an interaction layer plan at the new ceiling', () => {
  const document = blank()
  const ids: string[] = []
  for (let i = 0; i < 25; i++) {
    const shape = node('rectangle', i * 30, 20, 22, 18)
    document.nodes[shape.id] = shape
    ids.push(shape.id)
  }
  document.pages[0].children = ids
  expect(planInteractionLayers(document, document.pages[0].id, ids)).not.toBeNull()
})

test('a wider translation batch cannot own a large rotation on release', () => {
  expect(needsDocumentRotation('move', 64)).toBe(false)
  expect(needsDocumentRotation('rotate', 16)).toBe(false)
  for (const count of [17, 25, 64, 65]) expect(needsDocumentRotation('rotate', count)).toBe(true)
})
