import { expect, test } from 'vitest'
import { allParents, apply, inverse, worldMatrix } from './geometry'
import { blank, node, type CurveCommand, type DesignDocument, type DesignNode, type Point } from './model'
import {
  geometrySnapCandidates,
  nearestGeometrySnap,
  type GeometrySnapOptions,
  type GeometrySnapKind,
} from './snap-to-geometry'

const KIND_RANK: Record<GeometrySnapKind, number> = { vertex: 0, corner: 1, center: 2 }

function legacyCommandPoints(commands: readonly CurveCommand[] | undefined): Point[] {
  if (!commands) return []
  const points: Point[] = []
  for (const command of commands) {
    if (command === 'close') continue
    if ('move' in command && command.move.length >= 2) points.push({ x: command.move[0], y: command.move[1] })
    else if ('line' in command && command.line.length >= 2) points.push({ x: command.line[0], y: command.line[1] })
    else if ('quad' in command && command.quad.length >= 4) points.push({ x: command.quad[2], y: command.quad[3] })
    else if ('cubic' in command && command.cubic.length >= 6) points.push({ x: command.cubic[4], y: command.cubic[5] })
  }
  return points
}

/** Independent candidate traversal matching on-curve endpoints, vertex-first dedup (#4944), and clip:true ancestor filtering (#6572). */
function legacyCandidates(
  doc: DesignDocument,
  pageId: string,
  excludeId: string,
  parents: ReadonlyMap<string, string>,
  limit = 20_000,
) {
  const page = doc.pages.find(page => page.id === pageId)
  if (!page) return []
  const out: { point: Point; kind: GeometrySnapKind }[] = []
  const seen = new Map<string, number>()
  type Clip = { inv: ReturnType<typeof worldMatrix>; width: number; height: number }
  const push = (matrix: ReturnType<typeof worldMatrix>, clips: readonly Clip[], point: Point, kind: GeometrySnapKind) => {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return
    const mapped = apply(matrix, point)
    if (!Number.isFinite(mapped.x) || !Number.isFinite(mapped.y)) return
    for (const clip of clips) {
      const local = apply(clip.inv, mapped)
      if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) return
      if (local.x < -1e-6 || local.y < -1e-6 || local.x > clip.width + 1e-6 || local.y > clip.height + 1e-6) return
    }
    const key = `${mapped.x.toFixed(6)},${mapped.y.toFixed(6)}`
    const existing = seen.get(key)
    if (existing !== undefined) {
      if (KIND_RANK[kind] < KIND_RANK[out[existing].kind]) out[existing] = { point: mapped, kind }
      return
    }
    if (out.length >= limit) return
    seen.set(key, out.length)
    out.push({ point: mapped, kind })
  }
  const stack: Array<{ id: string; clips: readonly Clip[] }> = page.children.map(id => ({ id, clips: [] }))
  while (stack.length) {
    const entry = stack.pop()!
    const id = entry.id
    if (id === excludeId) continue
    const node = doc.nodes[id]
    if (!node || !node.visible) continue
    let matrix: ReturnType<typeof worldMatrix>
    try {
      matrix = worldMatrix(doc, id, parents)
    } catch {
      continue
    }
    for (const corner of [{ x: 0, y: 0 }, { x: node.width, y: 0 }, { x: node.width, y: node.height }, { x: 0, y: node.height }])
      push(matrix, entry.clips, corner, 'corner')
    push(matrix, entry.clips, { x: node.width / 2, y: node.height / 2 }, 'center')
    if (node.network) for (const vertex of node.network.vertices) push(matrix, entry.clips, vertex, 'vertex')
    if (node.vectorGeometry) {
      for (const point of legacyCommandPoints(node.vectorGeometry.fill)) push(matrix, entry.clips, point, 'vertex')
      for (const point of legacyCommandPoints(node.vectorGeometry.stroke)) push(matrix, entry.clips, point, 'vertex')
      if (node.vectorGeometry.cornerSource?.network)
        for (const vertex of node.vectorGeometry.cornerSource.network.vertices) push(matrix, entry.clips, vertex, 'vertex')
    }
    if (out.length >= limit) break
    let childClips = entry.clips
    if (node.clip) {
      const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
      if (!Number.isFinite(det) || Math.abs(det) < 1e-12 || node.width <= 0 || node.height <= 0) continue
      childClips = [...entry.clips, { inv: inverse(matrix), width: node.width, height: node.height }]
    }
    for (const child of node.children) stack.push({ id: child, clips: childClips })
  }
  return out
}

/** The original candidate-then-search algorithm, retained as the reference. */
function referenceNearest(options: GeometrySnapOptions) {
  const { doc, pageId, parents, excludeId, point, radius } = options
  if (!(radius > 0) || !Number.isFinite(radius) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  let best: { point: { x: number; y: number }; kind: GeometrySnapKind } | null = null
  let bestDistance = radius
  for (const candidate of legacyCandidates(doc, pageId, excludeId, parents, options.limit)) {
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

test('cached snap geometry invalidates when a node dimension changes in place', () => {
  const doc = blank()
  const rect = node('rectangle', 0, 0, 20, 20)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const probe = options(doc, { point: { x: 40, y: 0 }, radius: 2 })
  expect(nearestGeometrySnap(probe)).toBeNull()
  rect.width = 40
  expect(nearestGeometrySnap(probe)?.kind).toBe('corner')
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

function deterministic(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function nestedTransformedFixture() {
  const doc = blank('nested')
  const rng = deterministic(0x9e3779b9)
  const add = (kind: 'frame' | 'rectangle' | 'ellipse' | 'vector', parent: DesignNode | null, depth: number): DesignNode => {
    const item = node(kind, 0, 0, 24 + rng() * 90, 18 + rng() * 70)
    const angle = (rng() - 0.5) * 2.4
    const sx = (rng() < 0.5 ? -1 : 1) * (0.4 + rng() * 1.5)
    const sy = (rng() < 0.5 ? -1 : 1) * (0.4 + rng() * 1.5)
    item.transform = [
      Math.cos(angle) * sx, Math.sin(angle) * sx,
      -Math.sin(angle) * sy, Math.cos(angle) * sy,
      (rng() - 0.5) * 180, (rng() - 0.5) * 160,
    ]
    if (depth === 2 && rng() < 0.6)
      item.network = {
        vertices: [{ id: 'a', x: 1, y: 2 }, { id: 'b', x: item.width, y: item.height / 3 }],
        edges: [], fillRule: 'evenodd',
      }
    if (depth === 3)
      item.vectorGeometry = {
        fill: [{ move: [0, 0] }, { line: [item.width, 0] }, { quad: [1, 2, 3, 4] }, 'close'],
        stroke: [{ cubic: [1, 2, 3, 4, 5, 6] }, { line: [2, 7] }],
        cornerSource: { network: { vertices: [{ id: 'c', x: 5, y: 9 }], edges: [], fillRule: 'evenodd' } },
      } as never
    doc.nodes[item.id] = item
    if (parent) parent.children.push(item.id)
    else doc.pages[0].children.push(item.id)
    return item
  }
  const roots: DesignNode[] = []
  const hidden = add('frame', null, 0)
  hidden.visible = false
  const hiddenChild = add('rectangle', hidden, 1)
  const excluded = add('frame', null, 0)
  const excludedChild = add('rectangle', excluded, 1)
  for (let tree = 0; tree < 5; tree++) {
    const root = add('frame', tree === 0 ? excluded : null, 0)
    roots.push(root)
    let layer = [root]
    for (let depth = 1; depth <= 4; depth++) {
      const next: DesignNode[] = []
      for (const parent of layer) {
        const children = depth === 1 && parent === root ? 2 : 1
        for (let i = 0; i < children; i++) next.push(add(depth === 4 ? 'rectangle' : 'frame', parent, depth))
      }
      layer = next
    }
  }
  return { doc, excluded, hidden, hiddenChild, excludedChild, roots }
}

function chainFixture(length: number, branchFrom: number, branchSize: number) {
  const doc = blank('deep-chain')
  const nodes: DesignNode[] = []
  for (let i = 0; i < length; i++) {
    const item = node(i === length - 1 ? 'rectangle' : 'frame', i * 1.25, i * 0.75, 20 + (i % 9), 16 + (i % 7))
    const angle = (i % 9 - 4) * 0.07
    const sx = 0.82 + (i % 5) * 0.09
    const sy = 1.11 - (i % 4) * 0.07
    item.transform = [
      Math.cos(angle) * sx, Math.sin(angle) * sx,
      -Math.sin(angle) * sy, Math.cos(angle) * sy,
      2 + i * 0.37, -3 + i * 0.21,
    ]
    doc.nodes[item.id] = item
    if (i === 0) doc.pages[0].children.push(item.id)
    else nodes[i - 1].children.push(item.id)
    nodes.push(item)
  }
  let parent = nodes[Math.min(branchFrom, length - 1)]
  for (let i = 0; i < branchSize; i++) {
    const item = node('rectangle', i, i, 12, 9)
    item.transform = [1, 0, 0, 1, i * 4 + 1, i * 2 - 5]
    doc.nodes[item.id] = item
    parent.children.push(item.id)
  }
  return { doc, nodes }
}

test('nested rotated and scaled transforms, hidden and excluded subtrees match the legacy candidate reference', () => {
  const { doc, excluded } = nestedTransformedFixture()
  const parents = allParents(doc)
  const pageId = doc.pages[0].id
  for (const limit of [20_000, 37, 12, 1]) {
    expect(geometrySnapCandidates(doc, pageId, excluded.id, parents, limit))
      .toEqual(legacyCandidates(doc, pageId, excluded.id, parents, limit))
    expect(geometrySnapCandidates(doc, pageId, '', parents, limit))
      .toEqual(legacyCandidates(doc, pageId, '', parents, limit))
  }
  const legacy = legacyCandidates(doc, pageId, '', parents)
  const rng = deterministic(0x1234abcd)
  const probes: Point[] = []
  for (const candidate of legacy.filter((_, index) => index % 3 === 0).slice(0, 36)) {
    probes.push({ x: candidate.point.x, y: candidate.point.y })
    probes.push({ x: candidate.point.x + (rng() - 0.5) * 9, y: candidate.point.y + (rng() - 0.5) * 9 })
  }
  for (let i = 0; i < 48; i++) probes.push({ x: (rng() - 0.5) * 420, y: (rng() - 0.5) * 360 })
  for (const point of probes) {
    for (const radius of [0.7, 4.5, 22]) {
      for (const excludeId of ['', excluded.id]) {
        const opts = options(doc, { point, radius, excludeId, parents })
        expect(nearestGeometrySnap(opts)).toEqual(referenceNearest(opts))
      }
    }
  }
})

test('hierarchies deeper than 64 skip unreachable subtrees and still account their potential for the cap', () => {
  const { doc, nodes } = chainFixture(70, 64, 34)
  const parents = allParents(doc)
  const pageId = doc.pages[0].id
  expect(geometrySnapCandidates(doc, pageId, '', parents)).toEqual(legacyCandidates(doc, pageId, '', parents))
  const probes: Point[] = [
    { x: 2, y: -3 }, { x: 33, y: 18 }, { x: 16, y: 9.5 }, { x: nodes[64].transform[4], y: nodes[64].transform[5] },
    { x: 90, y: 40 }, { x: -20, y: -25 }, { x: 5, y: 1 },
  ]
  for (const limit of [undefined, 700, 490, 300, 125, 40, 5, 0]) {
    for (const point of probes) {
      for (const radius of [1.5, 9, 45]) {
        const opts = options(doc, { point, radius, parents, limit })
        expect(nearestGeometrySnap(opts)).toEqual(referenceNearest(opts))
      }
    }
  }
})

test('capped fallback and early abort match the legacy candidate result at exact potential boundaries', () => {
  const doc = blank('cap-boundary')
  const parents = allParents(doc)
  const pageId = doc.pages[0].id
  const items: DesignNode[] = []
  for (let i = 0; i < 24; i++) {
    const item = node('rectangle', i * 7 - 30, (i % 5) * 13 - 20, 9 + (i % 6), 8 + (i % 4))
    item.transform = [1, 0, 0, 1, i * 2.5, -i * 1.25]
    if (i % 6 === 0) {
      item.network = { vertices: [{ id: 'a', x: 1, y: 1 }, { id: 'b', x: 5, y: 3 }], edges: [], fillRule: 'evenodd' }
      item.vectorGeometry = { fill: [{ move: [0, 0] }, { line: [4, 2] }], stroke: [{ line: [1, 1, 2, 3] }] } as never
    }
    if (i === 8) item.visible = false
    doc.nodes[item.id] = item
    doc.pages[0].children.push(item.id)
    items.push(item)
  }
  const excluded = items[15]
  for (const limit of [20_000, 130, 129, 128, 127, 123, 120, 115, 90, 60, 30, 16, 15, 14, 5, 1]) {
    for (const point of [{ x: -1, y: 0 }, { x: 6, y: 4 }, { x: 27, y: 12 }, { x: -24, y: -19 }, { x: 100, y: 100 }]) {
      for (const excludeId of ['', excluded.id]) {
        for (const radius of [2, 14]) {
          const opts = options(doc, { point, radius, excludeId, parents, limit })
          expect(nearestGeometrySnap(opts)).toEqual(referenceNearest(opts))
        }
      }
    }
  }
  const customParents = new Map(parents)
  const rootId = doc.pages[0].children[0]
  customParents.delete(rootId)
  customParents.set(doc.pages[0].children[1], rootId)
  for (const point of [{ x: -1, y: 0 }, { x: 10, y: 8 }, { x: 24, y: 4 }]) {
    const opts = options(doc, { point, radius: 12, parents: customParents })
    expect(nearestGeometrySnap(opts)).toEqual(referenceNearest(opts))
    expect(geometrySnapCandidates(doc, pageId, '', customParents)).toEqual(legacyCandidates(doc, pageId, '', customParents))
  }
})
