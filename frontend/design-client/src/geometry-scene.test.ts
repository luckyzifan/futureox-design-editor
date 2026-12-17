import { expect, test } from 'vitest'
import { apply, allParents, multiply, scene, worldMatrix } from './geometry'
import { blank, node, paint, stroke } from './model'

test('worldMatrix composes nested transforms in the exact parent-to-child order', () => {
  const doc = blank()
  const root = node('frame', 10, 20, 100, 100)
  const mid = node('group', 5, 7, 50, 50)
  const leaf = node('rectangle', 1, 2, 20, 20)
  root.transform = [0, 1, -1, 0, 10, 20]
  mid.transform = [2, 0, 0, 3, 5, 7]
  leaf.transform = [1, 0, 0, 1, 1, 2]
  root.children = [mid.id]
  mid.children = [leaf.id]
  doc.nodes = { [root.id]: root, [mid.id]: mid, [leaf.id]: leaf }
  doc.pages[0].children = [root.id]
  const parents = allParents(doc)
  expect(worldMatrix(doc, leaf.id, parents)).toEqual(multiply(multiply(root.transform, mid.transform), leaf.transform))
  expect(worldMatrix(doc, root.id, parents)).toBe(root.transform)
  expect(worldMatrix(doc, 'missing', parents)).toEqual([1, 0, 0, 1, 0, 0])
})

test('worldMatrix retains the 64-edge depth bound', () => {
  const doc = blank()
  const chain = Array.from({ length: 66 }, (_, i) => node(i === 0 ? 'frame' : 'group', i, 0, 10, 10))
  for (let i = 0; i < chain.length; i++) {
    doc.nodes[chain[i].id] = chain[i]
    if (i > 0) chain[i - 1].children = [chain[i].id]
  }
  doc.pages[0].children = [chain[0].id]
  const parents = allParents(doc)
  expect(() => worldMatrix(doc, chain[64].id, parents)).not.toThrow()
  expect(() => worldMatrix(doc, chain[65].id, parents)).toThrow('Node hierarchy exceeds maximum depth')
})

test('scene unions group child bounds while frames retain their authored box', () => {
  const doc = blank()
  const group = node('group', 5, 5, 1, 1)
  const left = node('rectangle', 0, 0, 10, 10)
  const right = node('rectangle', 20, 0, 10, 10)
  const frame = node('frame', 100, 0, 40, 40)
  const frameChild = node('rectangle', 0, 0, 10, 10)
  group.children = [left.id, right.id]
  frame.children = [frameChild.id]
  doc.nodes = {
    [group.id]: group, [left.id]: left, [right.id]: right, [frame.id]: frame, [frameChild.id]: frameChild,
  }
  doc.pages[0].children = [group.id, frame.id]
  const entries = scene(doc, doc.pages[0].id)
  const groupEntry = entries.find(entry => entry.id === group.id)!
  expect(groupEntry.bounds).toEqual({ x: 5, y: 5, width: 30, height: 10 })
  const frameEntry = entries.find(entry => entry.id === frame.id)!
  expect(frameEntry.bounds).toEqual({ x: 100, y: 0, width: 40, height: 40 })
  expect(entries.map(entry => entry.id)).toEqual([group.id, left.id, right.id, frame.id, frameChild.id])
})

test('scene stroke padding includes inherited individual stroke weights', () => {
  const doc = blank()
  const rect = node('rectangle', 0, 0, 20, 20)
  rect.fills = [paint('#000000')]
  rect.strokeWeights = [1, 2, 4, 8]
  rect.strokes = [{ ...stroke('#000000', 1), sideWeights: [2, 4, 6, 10] }, { ...stroke('#000000', 100), visible: false }]
  const ellipse = node('ellipse', 50, 0, 20, 20)
  ellipse.strokes = [stroke('#000000', 3)]
  doc.nodes = { [rect.id]: rect, [ellipse.id]: ellipse }
  doc.pages[0].children = [rect.id, ellipse.id]
  const entries = scene(doc, doc.pages[0].id)
  const rectEntry = entries.find(entry => entry.id === rect.id)!
  // Max visible side weight is 10; the existing padding formula uses the
  // Euclidean norm of the matrix components (1,0,0,1).
  const rectPad = 10 * 4 * Math.hypot(1, 0, 0, 1)
  const rectHit = { x: -rectPad, y: -rectPad, width: 20 + 2 * rectPad, height: 20 + 2 * rectPad }
  expect(rectEntry.hitBounds).toEqual(rectHit)
  const ellipseEntry = entries.find(entry => entry.id === ellipse.id)!
  // Ellipses do not use side weights; stroke width 3 gives padding 12 * hypot.
  const ellipsePad = 3 * 4 * Math.hypot(1, 0, 0, 1)
  const ellipseHit = { x: 50 - ellipsePad, y: -ellipsePad, width: 20 + 2 * ellipsePad, height: 20 + 2 * ellipsePad }
  expect(ellipseEntry.hitBounds).toEqual(ellipseHit)
  expect(apply(rectEntry.matrix, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 })
})
