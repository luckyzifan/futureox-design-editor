import { expect, test } from 'vitest'
import { allParents } from './geometry'
import { blank, node, type DesignDocument } from './model'
import {
  geometrySnapCandidates,
  nearestGeometrySnap,
  type GeometrySnapOptions,
  type GeometrySnapKind,
} from './snap-to-geometry'

const KIND_RANK: Record<GeometrySnapKind, number> = { vertex: 0, corner: 1, center: 2 }

/** The original candidate-then-search algorithm, retained as the reference. */
function referenceNearest(options: GeometrySnapOptions) {
  const { doc, pageId, parents, excludeId, point, radius } = options
  if (!(radius > 0) || !Number.isFinite(radius) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  let best: { point: { x: number; y: number }; kind: GeometrySnapKind } | null = null
  let bestDistance = radius
  for (const candidate of geometrySnapCandidates(doc, pageId, excludeId, parents, options.limit)) {
    const distance = Math.hypot(candidate.point.x - point.x, candidate.point.y - point.y)
    if (distance > bestDistance + 1e-9) continue
    if (distance < bestDistance - 1e-9 || !best ||
        (Math.abs(distance - bestDistance) <= 1e-9 && KIND_RANK[candidate.kind] < KIND_RANK[best.kind])) {
      best = { point: candidate.point, kind: candidate.kind }
      bestDistance = distance
    }
  }
  return best
}

function fixture() {
  const doc = blank()
  const frame = node('frame', 100, 50, 200, 150)
  const rect = node('rectangle', 10, 20, 40, 30)
  rect.transform = [2, 0, 0, 2, 10, 20]
  const rect2 = node('ellipse', 120, 10, 50, 50)
  const hidden = node('rectangle', 300, 300, 20, 20)
  hidden.visible = false
  const hiddenChild = node('rectangle', 0, 0, 5, 5)
  hidden.children = [hiddenChild.id]
  const excluded = node('frame', 400, 400, 100, 100)
  const excludedChild = node('rectangle', 0, 0, 10, 10)
  excluded.children = [excludedChild.id]
  const vector = node('vector', 20, 20, 80, 80)
  vector.network = { vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 80, y: 80 }], edges: [], fillRule: 'evenodd' }
  vector.vectorGeometry = {
    fill: [{ move: [5, 5] }, { line: [15, 5] }, { line: [15, 15] }, 'close'],
    stroke: [{ cubic: [1, 2, 3, 4, 5, 6] }],
    cornerSource: { network: { vertices: [{ id: 'c', x: 70, y: 70 }], edges: [], fillRule: 'evenodd' } },
  } as never
  frame.children = [rect.id]
  doc.nodes = {
    [frame.id]: frame, [rect.id]: rect, [rect2.id]: rect2, [hidden.id]: hidden,
    [hiddenChild.id]: hiddenChild, [excluded.id]: excluded, [excludedChild.id]: excludedChild,
    [vector.id]: vector,
  }
  doc.pages[0].children = [frame.id, rect2.id, hidden.id, excluded.id, vector.id]
  return { doc, frame, rect, rect2, hidden, hiddenChild, excluded, excludedChild, vector }
}

function options(doc: DesignDocument, overrides: Partial<GeometrySnapOptions> = {}): GeometrySnapOptions {
  return {
    doc, pageId: doc.pages[0].id, parents: allParents(doc), excludeId: '', point: { x: 0, y: 0 },
    radius: 6, ...overrides,
  }
}

test('nearest snap matches the candidate-list reference across points, radii, nesting and custom geometry', () => {
  const { doc, excluded } = fixture()
  const parents = allParents(doc)
  const probes = [
    { x: 120, y: 50 }, { x: 210, y: 60 }, { x: 130, y: 110 }, { x: 220, y: 40 },
    { x: 70, y: 70 }, { x: 30, y: 30 }, { x: 500, y: 500 }, { x: 111, y: 71 },
    { x: 401, y: 401 }, { x: 0, y: 0 }, { x: 300, y: 300 },
  ]
  for (const point of probes) {
    for (const radius of [0.5, 6, 25, 180]) {
      for (const excludeId of ['', excluded.id]) {
        const opts = options(doc, { point, radius, excludeId, parents })
        expect(nearestGeometrySnap(opts)).toEqual(referenceNearest(opts))
      }
    }
  }
})

test('nearest snap honors ties by kind priority and first-candidate dedupe at a six-decimal point', () => {
  const doc = blank()
  const vector = node('vector', 0, 0, 20, 20)
  const rect = node('rectangle', 3, 3, 20, 20)
  // Vector is visited first (later page child); its authored vertex at (3,3)
  // claims the six-decimal key before rect's corner at the same point.
  vector.network = { vertices: [{ id: 'v', x: 3, y: 3 }], edges: [], fillRule: 'evenodd' }
  doc.nodes[vector.id] = vector
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id, vector.id]
  const opts = options(doc, { point: { x: 3, y: 3 }, radius: 5 })
  const result = nearestGeometrySnap(opts)
  expect(result).toEqual(referenceNearest(opts))
  expect(result?.kind).toBe('vertex')
  // Equal-distance corner vs centre resolves to the higher-priority corner.
  const square = node('rectangle', 0, 0, 20, 20)
  const single = blank()
  single.nodes[square.id] = square
  single.pages[0].children = [square.id]
  const tie = nearestGeometrySnap(options(single, { point: { x: 10, y: 0 }, radius: 12 }))
  expect(tie?.kind).toBe('corner')
  expect(tie).toEqual(referenceNearest(options(single, { point: { x: 10, y: 0 }, radius: 12 })))
})

test('candidate limit truncates traversal exactly and nearest snap respects it', () => {
  const doc = blank()
  const far = node('rectangle', 1000, 1000, 20, 20)
  const near = node('rectangle', 0, 0, 20, 20)
  doc.nodes[far.id] = far
  doc.nodes[near.id] = near
  // The later page child is visited first; limit 5 emits only far's five anchors.
  doc.pages[0].children = [near.id, far.id]
  expect(geometrySnapCandidates(doc, doc.pages[0].id, '', allParents(doc), 5)).toHaveLength(5)
  const capped = options(doc, { point: { x: 0, y: 0 }, radius: 20, limit: 5 })
  expect(nearestGeometrySnap(capped)).toBeNull()
  expect(referenceNearest(capped)).toBeNull()
  const uncapped = options(doc, { point: { x: 0, y: 0 }, radius: 20 })
  expect(nearestGeometrySnap(uncapped)?.kind).toBe('corner')
})

test('excluded and hidden subtrees never contribute snap candidates', () => {
  const { doc, excluded, hidden } = fixture()
  const parents = allParents(doc)
  expect(geometrySnapCandidates(doc, doc.pages[0].id, excluded.id, parents)
    .some(candidate => candidate.point.x === 400 && candidate.point.y === 400)).toBe(false)
  expect(geometrySnapCandidates(doc, doc.pages[0].id, '', parents)
    .some(candidate => candidate.point.x === 300 && candidate.point.y === 300)).toBe(false)
  expect(nearestGeometrySnap(options(doc, { point: { x: 300, y: 300 }, radius: 2 }))).toBeNull()
  expect(nearestGeometrySnap(options(doc, { point: { x: 400, y: 400 }, radius: 2, excludeId: excluded.id }))).toBeNull()
  expect(hidden.visible).toBe(false)
})

test('nonfinite points and widths are skipped like the legacy candidate path', () => {
  const doc = blank()
  const odd = node('rectangle', 0, 0, Number.NaN, 10)
  doc.nodes[odd.id] = odd
  doc.pages[0].children = [odd.id]
  const opts = options(doc, { point: { x: 0, y: 0 }, radius: 5 })
  expect(nearestGeometrySnap(opts)).toEqual(referenceNearest(opts))
  const hidden = blank()
  const badTransform = node('rectangle', 0, 0, 20, 20)
  badTransform.transform = [1, 0, 0, 1, Number.NaN, 0]
  hidden.nodes[badTransform.id] = badTransform
  hidden.pages[0].children = [badTransform.id]
  const hiddenOpts = options(hidden, { point: { x: 0, y: 0 }, radius: 5 })
  expect(nearestGeometrySnap(hiddenOpts)).toEqual(referenceNearest(hiddenOpts))
  expect(nearestGeometrySnap(hiddenOpts)).toBeNull()
  expect(nearestGeometrySnap(options(doc, { radius: 0, point: { x: 0, y: 0 } }))).toBeNull()
  expect(nearestGeometrySnap(options(doc, { radius: 5, point: { x: Number.NaN, y: 0 } }))).toBeNull()
})
