import { expect, test } from 'vitest'
import { allParents } from './geometry'
import { blank, node, type DesignNode } from './model'
import { defaultRepeat } from './repeat-transforms'
import { geometrySnapCandidates, nearestGeometrySnap } from './snap-to-geometry'

function scene(...roots: DesignNode[]) {
  const doc = blank()
  const pageId = doc.pages[0].id
  doc.nodes = Object.fromEntries(roots.map(n => [n.id, n]))
  doc.pages[0].children = roots.map(n => n.id)
  function probe(x: number, y: number, kind?: 'vertex' | 'corner' | 'center', excludeId = '') {
    const parents = allParents(doc)
    const candidates = geometrySnapCandidates(doc, pageId, excludeId, parents)
    const point = { x, y }
    const expected = kind ? { point, kind } : null
    expect(candidates.find(c => Math.hypot(c.point.x - x, c.point.y - y) < 0.0001) ?? null).toEqual(expected)
    expect(nearestGeometrySnap({ doc, pageId, excludeId, parents, point, radius: 0.01 })).toEqual(expected)
  }
  return { doc, pageId, probe }
}

test('scaled corner anchors stay in sync after mutating only the scale tuple', () => {
  const shape = node('vector', 10, 20, 100, 70)
  shape.vectorGeometry = { fillRule: 'nonzero', fill: [], cornerSource: {
    network: { vertices: [{ id: 'corner', x: 5, y: 7 }], edges: [], fillRule: 'nonzero' },
    scale: [2, 3], radii: [2], smoothing: 0,
  } }
  const { probe } = scene(shape)
  probe(15, 27)
  probe(20, 41, 'vertex')
  const source = shape.vectorGeometry.cornerSource
  if (!source) throw Error('Missing corner source in fixture')
  source.scale[1] = 2
  probe(20, 41)
  probe(20, 34, 'vertex')
})

test('repeat steps apply in parent coordinates to the entire subtree with exclusion and candidate limits', () => {
  const root = node('frame', 100, 200, 300, 300)
  root.transform = [2, 0, 0, 2, 100, 200]
  const group = node('group', 10, 20, 532, 432)
  group.repeat = { ...defaultRepeat(group), count: 3, translation: { x: 40, y: 0 } }
  const child = node('rectangle', 2, 3, 8, 8)
  root.children = [group.id]
  group.children = [child.id]
  const { doc, pageId, probe } = scene(root)
  doc.nodes[group.id] = group
  doc.nodes[child.id] = child
  probe(124, 246, 'corner')
  probe(204, 246, 'corner')
  probe(284, 246, 'corner')
  probe(204, 246, undefined, group.id)
  const parents = allParents(doc)
  expect(geometrySnapCandidates(doc, pageId, '', parents, 10)).toHaveLength(10)
  expect(nearestGeometrySnap({ doc, pageId, parents, point: { x: 204, y: 246 }, radius: 0.1, excludeId: '', limit: 10 })).toBeNull()
})

test('sibling masks clip descendants until a break, including hidden Sketch shape masks', () => {
  const mask = node('rectangle', 20, 20, 60, 60)
  mask.mask = true
  mask.maskType = 'shape'
  mask.visible = false
  const layer = node('frame', 25, 25, 100, 100)
  const child = node('rectangle', 70, 70, 8, 8)
  layer.children = [child.id]
  const free = node('rectangle', 256, 300, 30, 30)
  free.maskChain = 'break'
  const last = node('rectangle', 400, 400, 40, 40)
  const { doc, probe } = scene(mask, layer, free, last)
  doc.nodes[child.id] = child
  probe(25, 25, 'corner')
  probe(125, 125)
  probe(95, 95)
  probe(256, 300, 'corner')
  probe(400, 400, 'corner')
  mask.maskType = 'alpha'
  probe(95, 95, 'corner')
})

test('ellipses contribute their four poles and groups contribute only their actual contents', () => {
  const group = node('group', 100, 200, 900, 600)
  const ellipse = node('ellipse', 20, 30, 40, 60)
  group.children = [ellipse.id]
  const { doc, probe } = scene(group)
  doc.nodes[ellipse.id] = ellipse
  probe(100, 200)
  probe(1000, 800)
  probe(140, 230, 'vertex')
  probe(160, 260, 'vertex')
  probe(140, 290, 'vertex')
  probe(120, 260, 'vertex')
  probe(140, 260, 'center')
})
