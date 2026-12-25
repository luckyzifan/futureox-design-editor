import { expect, test } from 'vitest'
import { inverse, multiply } from './commands/affine'
import { allParents, worldMatrix } from './geometry'
import { blank, identity, node, type Matrix } from './model'
import { resizedNode, resizeGestureAxes } from './selection-properties'
import { selectionGesturePatches } from './selection-transform'

type Capture = Parameters<typeof selectionGesturePatches>[0]
const modifiers = { ctrlKey: false, shiftKey: true }
function fixture(count: number, kind: Capture['kind']) {
  const doc = blank('Transform columns')
  const matrices: Record<string, Matrix> = {}, parentMatrices: Record<string, Matrix> = {}, ids: string[] = []
  for (let i = 0; i < count; i++) {
    const parent = node('frame', 0, 0, 200, 200)
    parent.transform = [1 + i * .31, -0.25, i * .4375, i % 2 ? -1.1 : 1.125, i * .01, -0]
    const child = node('rectangle', i, i * 2, 14, 9)
    child.transform = [-0.125, .25, i + .5625, .1875, i * -2.5, .125]
    parent.children = [child.id]
    doc.nodes[parent.id] = parent
    doc.nodes[child.id] = child
    doc.pages[0].children.push(parent.id)
    ids.push(child.id)
    parentMatrices[child.id] = parent.transform
    matrices[child.id] = multiply(parent.transform, child.transform)
  }
  const parents = allParents(doc)
  const drag: Capture = { kind, ids, matrices, parentMatrices, sourceDocument: doc, sourceParents: parents }
  return { doc, parents, drag, ids, matrices, parentMatrices }
}

test.each(['move', 'scale', 'rotate', 'resize'] as const)('batched %s matches scalar arithmetic on every sample', kind => {
  const { doc, parents, drag, ids, matrices, parentMatrices } = fixture(24, kind)
  const apply = (m: Matrix) => selectionGesturePatches(drag, m, doc, parents, modifiers)
  const patches = apply(identity())
  const first = drag.transformBatch
  expect(first).toBeDefined()
  for (const sample of [[1, 0, -0, 1, 1e6 + .001, -.3], [-.7, .125, .75, 1.5, -1e-5, 300]] as Matrix[]) {
    const next = apply(sample)
    expect(drag.transformBatch).toBe(first)
    for (const id of ids) {
      const transform = multiply(inverse(parentMatrices[id]), multiply(sample, matrices[id]))
      const expected = kind === 'resize'
        ? resizedNode(doc.nodes[id], transform, resizeGestureAxes(0, true, matrices[id])) : { transform }
      expect(next[id]).toStrictEqual(expected)
      expect(patches[id].transform).not.toBe(next[id].transform)
    }
  }
})

test('preview parent shifts stay pinned to t=0 captured columns, while duplicated moves replace captured columns', () => {
  const { doc, parents, drag, ids, matrices, parentMatrices } = fixture(8, 'rotate')
  const m: Matrix = [0, 1, -1, 0, -0, 5]
  selectionGesturePatches(drag, m, doc, parents, modifiers)
  const initial = drag.transformBatch, parent = doc.pages[0].children[0]
  const current = structuredClone(doc)
  current.nodes[parent].transform[4] += 137
  const next = selectionGesturePatches(drag, m, current, parents, modifiers)
  const id = ids[0]
  // Patches apply onto the t=0 transaction base in editor.preview, so a
  // shifted t-1 preview parent must not introduce a 1-frame lag (#6752).
  expect(drag.transformBatch).toBe(initial)
  expect(next[id].transform).toStrictEqual(multiply(inverse(parentMatrices[id]), multiply(m, matrices[id])))
  const copy = fixture(8, 'move')
  copy.drag.transformBatch = initial
  const moved = selectionGesturePatches(copy.drag, m, copy.doc, copy.parents, modifiers)
  expect(copy.drag.transformBatch).not.toBe(initial)
  expect(Object.keys(moved)).toEqual(copy.ids)
})

test.each(['rotate', 'resize', 'scale'] as const)(
  'small %s gestures stay pinned to t=0 captured parent columns across preview document updates (#6752)',
  kind => {
    const { doc, parents, drag, ids, matrices, parentMatrices } = fixture(1, kind)
    const id = ids[0]
    const parentId = doc.pages[0].children[0]
    const capturedParent: Matrix = [2, 0.5, -0.25, 1.5, 7, -3]
    parentMatrices[id] = capturedParent
    const transform: Matrix = [-0.75, 0.125, 0.5, 1.25, -4, 8]
    const expectedFor = (current: typeof doc, parent: Matrix) => {
      const local = multiply(inverse(parent), multiply(transform, matrices[id]))
      return kind === 'resize'
        ? resizedNode(current.nodes[id], local, resizeGestureAxes(0, true, matrices[id]))
        : { transform: local }
    }
    expect(selectionGesturePatches(drag, transform, doc, parents, modifiers)[id])
      .toStrictEqual(expectedFor(doc, capturedParent))
    expect(drag.transformBatch).toBeUndefined()

    const changedDoc = structuredClone(doc)
    changedDoc.nodes[parentId].transform[4] += 25
    expect(selectionGesturePatches(drag, transform, changedDoc, parents, modifiers)[id])
      .toStrictEqual(expectedFor(doc, capturedParent))

    const changedParents = new Map(parents)
    expect(selectionGesturePatches(drag, transform, doc, changedParents, modifiers)[id])
      .toStrictEqual(expectedFor(doc, capturedParent))

    // Without captured parentMatrices, fall back to sourceDocument (t=0), never t-1 changedDoc.
    delete parentMatrices[id]
    expect(selectionGesturePatches(drag, transform, changedDoc, changedParents, modifiers)[id])
      .toStrictEqual(expectedFor(doc, worldMatrix(doc, parentId, parents)))
  },
)

test('small or incomplete captures keep live scalar lookup and inverse failure never installs partial columns', () => {
  const { doc, parents, drag, parentMatrices, ids } = fixture(8, 'move')
  const singular: Matrix = [1, 1, 1, 1, 0, 0]
  parentMatrices[ids[3]] = singular
  expect(() => selectionGesturePatches(drag, identity(), doc, parents, modifiers)).toThrow('不可逆变换')
  expect(drag.transformBatch).toBeUndefined()
  delete parentMatrices[ids[3]]
  expect(Object.keys(selectionGesturePatches(drag, identity(), doc, parents, modifiers))).toEqual(ids)
  expect(drag.transformBatch).toBeUndefined()
  const single = fixture(1, 'move')
  selectionGesturePatches(single.drag, identity(), single.doc, single.parents, modifiers)
  expect(single.drag.transformBatch).toBeUndefined()
})
