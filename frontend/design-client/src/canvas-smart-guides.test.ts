import { expect, test } from 'vitest'
import {
  createSmartGuidesIndex,
  decodeSmartSnapPacket,
  flatRects,
  parseSmartSnap,
  layoutGridSnapTargets,
  smartGuideTargets,
  smartGuidesSnapWorld,
} from './canvas-smart-guides'
import { movingSubtreeIds } from './geometry'
import { blank, defaultLayoutGrid, node, type Bounds } from './model'
// The shared test-setup.ts already initialized the real kernel module.

test('flatRects packs world rects into flat four-value rows', () => {
  expect(Array.from(flatRects([{ x: 92.5, y: 0, width: 10, height: 10 }]))).toEqual([
    92.5, 0, 10, 10,
  ])
  expect(
    Array.from(flatRects([
      { x: 60, y: 40, width: 30, height: 20 },
      { x: 90, y: 0, width: 0, height: 100 },
    ])),
  ).toEqual([60, 40, 30, 20, 90, 0, 0, 100])
})

test('parseSmartSnap reads kernel JSON back into guide segments and fails closed', () => {
  const snap = parseSmartSnap(
    '{"dx":-2,"dy":0,"guides":[{"axis":"x","position":90,"start":0,"end":60},null]}',
  )
  expect(snap.dx).toBe(-2)
  expect(snap.dy).toBe(0)
  expect(snap.guides[0]).toEqual({ axis: 'x', position: 90, start: 0, end: 60 })
  expect(snap.guides[1]).toBeNull()
  // Missing guides, non-numeric deltas and foreign axes all degrade to no-snap.
  expect(parseSmartSnap('{"dx":1,"dy":2}').guides).toEqual([null, null])
  expect(parseSmartSnap('{"dx":"x","dy":2,"guides":[]}').dx).toBe(0)
  expect(
    parseSmartSnap('{"dx":0,"dy":0,"guides":[{"axis":"z","position":1,"start":0,"end":2}]}')
      .guides,
  ).toEqual([null, null])
  expect(parseSmartSnap('{"dx":0,"dy":0,"guides":[{"axis":"y","position":1,"start":0}]}').guides).toEqual([
    null,
    null,
  ])
})

test('decodeSmartSnapPacket decodes zero-JSON 30-f64 packets and fails closed', () => {
  expect(decodeSmartSnapPacket(new Float64Array(12))).toEqual({
    dx: 0,
    dy: 0,
    guides: [null, null],
  })
  const packet = new Float64Array(30)
  packet[0] = -2.5
  packet[1] = 1.25
  packet[2] = 1 // x guide
  packet[3] = 90
  packet[4] = 0
  packet[5] = 60
  packet[6] = 2 // y guide
  packet[7] = 40
  packet[8] = 10
  packet[9] = 120
  packet[10] = 1
  packet[11] = 5
  packet[12] = 55
  packet[16] = 1
  packet[17] = 20
  packet[18] = 40
  packet[19] = 15
  packet[20] = 60
  packet[21] = 80
  packet[22] = 15
  const decoded = decodeSmartSnapPacket(packet)
  expect(decoded).toEqual({
    dx: -2.5,
    dy: 1.25,
    guides: [
      { axis: 'x', position: 90, start: 0, end: 60 },
      { axis: 'y', position: 40, start: 10, end: 120 },
    ],
    targetSpans: [[5, 55], null],
    gaps: [
      [
        { start: 20, end: 40, cross: 15 },
        { start: 60, end: 80, cross: 15 },
      ],
      null,
    ],
  })
  // Non-finite delta or degenerated gap line fails closed cleanly.
  packet[0] = Number.NaN
  packet[18] = 20 // end == start -> invalid gap
  const degraded = decodeSmartSnapPacket(packet)
  expect(degraded.dx).toBe(0)
  expect(degraded.gaps).toBeUndefined()
})

test('createSmartGuidesIndex snaps alignment and equal-spacing targets via binary packet fast path', () => {
  const siblings: Bounds[] = [
    { x: 0, y: 10, width: 20, height: 20 },
    { x: 40, y: 10, width: 20, height: 20 },
  ]
  const index = createSmartGuidesIndex(undefined, siblings, siblings)
  expect(index).toBeDefined()
  try {
    // Equal-spacing target at x = 80 (gap 20 matching [20..40]): moving at x = 82 snaps by dx = -2.
    const snap = index!.snap({ x: 82, y: 10, width: 20, height: 20 }, 5)
    expect(snap.dx).toBe(-2)
    expect(snap.gaps?.[0]).toEqual([
      { start: 20, end: 40, cross: 20 },
      { start: 60, end: 80, cross: 20 },
    ])
  } finally {
    index?.free()
  }
})

test('smartGuidesSnapWorld snaps through the real kernel with finite guide extents', () => {
  // Moving left edge 92 against a target right edge 90 within threshold 5:
  // correction -2 with the guide drawn on the shared edge, spanning the union.
  const snap = smartGuidesSnapWorld(
    { x: 92, y: 0, width: 10, height: 10 },
    undefined,
    [{ x: 60, y: 40, width: 30, height: 20 }],
    5,
  )
  expect(snap.dx).toBe(-2)
  expect(snap.dy).toBe(0)
  expect(snap.guides[0]?.axis).toBe('x')
  expect(snap.guides[0]?.position).toBe(90)
  expect(snap.guides[0]!.start).toBeLessThanOrEqual(0)
  expect(snap.guides[0]!.end).toBeGreaterThanOrEqual(60)
  expect(snap.guides[1]).toBeNull()
})

test('ruler guides participate as zero-width rectangles', () => {
  const snap = smartGuidesSnapWorld(
    { x: 92, y: 0, width: 10, height: 10 },
    undefined,
    [{ x: 90, y: 0, width: 0, height: 100 }],
    5,
  )
  expect(snap.dx).toBe(-2)
  expect(snap.guides[0]?.position).toBe(90)
})

test('boundary deltas stay free: the threshold stays strictly exclusive', () => {
  // |delta| == threshold must not snap even though the kernel itself admits it.
  const snap = smartGuidesSnapWorld(
    { x: 110, y: 0, width: 10, height: 10 },
    undefined,
    [{ x: 111, y: 0, width: 5, height: 5 }],
    1,
  )
  expect(snap.dx).toBe(0)
  expect(snap.guides[0]).toBeNull()
})

test('beyond-threshold targets never snap', () => {
  const snap = smartGuidesSnapWorld(
    { x: 0, y: 0, width: 10, height: 10 },
    undefined,
    [{ x: 60, y: 30, width: 10, height: 10 }],
    5,
  )
  expect(snap).toEqual({ dx: 0, dy: 0, guides: [null, null], targetSpans: [null, null] })
})

test('fractional world rects snap to the exact fractional target', () => {
  const snap = smartGuidesSnapWorld(
    { x: 110.25, y: 0.75, width: 10, height: 10 },
    undefined,
    [{ x: 111.375, y: 0, width: 30, height: 30 }],
    6,
  )
  expect(snap.dx).toBe(1.125)
  expect(snap.guides[0]?.position).toBe(111.375)
})

type GuideEntry = { id: string; parent: string; ancestors: string[]; bounds: Bounds }

/** The exact expressions ensureGuideIndex used before movingSubtreeIds,
 * including the ancestor-chain walks this change removes. */
function legacyGuideCollections(entries: GuideEntry[], movingIds: Set<string>) {
  const others = entries.filter(v => !movingIds.has(v.id) && !v.ancestors.some(id => movingIds.has(id)))
  const moving = new Set(entries.filter(v => movingIds.has(v.id) || v.ancestors.some(id => movingIds.has(id))).map(v => v.id))
  return { others, moving }
}

/** Previous spacing rule, retained as an independent reference. */
function spacingTargetsOf(entries: GuideEntry[], others: GuideEntry[], movingEntry: GuideEntry | undefined, originalIds: string[]) {
  if (!movingEntry) return undefined
  const movingParent = movingEntry.ancestors.at(-1)
  const sources = new Set(originalIds.length ? originalIds : [movingEntry.id])
  if (entries.filter(entry => sources.has(entry.id) && entry.ancestors.at(-1) === movingParent).length === sources.size) {
    return others.filter(entry => entry.ancestors.at(-1) === movingParent)
  }
  return undefined
}

function randomGuideTree(seed: number, nodeCount: number): GuideEntry[] {
  let state = seed
  const random = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648 }
  const entries: GuideEntry[] = []
  for (let i = 0; i < nodeCount; i++) {
    const parent = i === 0 || random() < 0.15 ? 'page' : entries[Math.floor(random() * entries.length)].id
    const anchor = parent === 'page' ? undefined : entries.find(entry => entry.id === parent)
    entries.push({ id: `n${i}`, parent, ancestors: parent === 'page' ? [] : [...(anchor?.ancestors ?? []), parent],
      bounds: { x: i * 3, y: i, width: 10 + i, height: 10 } })
  }
  return entries
}

test('movingSubtreeIds reproduces the ancestor-chain filters exactly on random trees', () => {
  for (const seed of [1, 7, 42, 1337, 90210]) {
    const entries = randomGuideTree(seed, 120)
    for (let pick = 0; pick < 24; pick++) {
      let state = seed * 1000 + pick
      const random = () => { state = (state * 48271) % 2147483647; return state / 2147483647 }
      const count = 1 + Math.floor(random() * 5)
      const movingIds = new Set(Array.from({ length: count }, () => entries[Math.floor(random() * entries.length)].id))
      const originalIds = [...movingIds]
      const movingEntry = entries.find(v => v.id === (originalIds[0] || [...movingIds][0]))
      // The legacy path, for reference.
      const legacy = legacyGuideCollections(entries, movingIds)
      const insideMoving = movingSubtreeIds(entries, movingIds)
      const others = entries.filter(v => !movingIds.has(v.id) && !insideMoving.has(v.id))
      const moving = new Set(entries.filter(v => movingIds.has(v.id) || insideMoving.has(v.id)).map(v => v.id))
      expect(others.map(v => v.id)).toEqual(legacy.others.map(v => v.id))
      expect([...moving]).toEqual([...legacy.moving])
      const rows = entries.map(({ id, parent, bounds, ancestors }) => ({ id, parent, bounds, depth: ancestors.length }))
      for (const ids of [originalIds, originalIds.map(id => `copy-${id}`)]) {
        const expected = legacyGuideCollections(entries, new Set(ids))
        const targets = smartGuideTargets(rows, ids, originalIds, true)
        expect(targets.siblings).toEqual(expected.others.map(entry => entry.bounds))
        expect(targets.excluded).toEqual(expected.moving)
        const sourceEntries = entries.filter(entry => new Set(originalIds.length ? originalIds : ids).has(entry.id))
        const sharedSourceParent = sourceEntries.length > 0 && sourceEntries.every(entry => entry.parent === sourceEntries[0].parent)
        expect(targets.parent).toEqual(sharedSourceParent
          ? entries.find(entry => entry.id === sourceEntries[0]?.parent)?.bounds : undefined)
        expect(targets.spacingTargets).toEqual(spacingTargetsOf(entries, expected.others, movingEntry, originalIds)?.map(entry => entry.bounds))
      }
    }
  }
  // Selections containing ids that are not in the scene exclude nothing extra.
  const entries = randomGuideTree(5, 40)
  const selection = new Set(['absent', entries[0].id])
  const inside = movingSubtreeIds(entries, selection)
  const legacy = legacyGuideCollections(entries, selection)
  expect(inside.has('absent')).toBe(false)
  // insideMoving is strictly below the moving ids; legacy.moving also carries
  // the moving entry itself, which the filter below removes on both sides.
  expect([...inside].sort()).toEqual([...legacy.moving].filter(id => !selection.has(id)).sort())
  expect(entries.filter(v => !selection.has(v.id) && !inside.has(v.id)).map(v => v.id))
    .toEqual(legacy.others.map(v => v.id))
})

test('movingSubtreeIds work is one parent read per entry and never grows with depth', () => {
  const build = (nodeCount: number, branching: (index: number) => string, chainOf?: (index: number) => string[]) => {
    let parentReads = 0, ancestorsReads = 0
    const entries = Array.from({ length: nodeCount }, (_, i): GuideEntry => ({
      id: `n${i}`,
      get parent() { parentReads++; return branching(i) },
      get ancestors() { ancestorsReads++; return chainOf ? chainOf(i) : [] },
      bounds: { x: i, y: i, width: 10, height: 10 },
    }))
    return { entries, reads: () => ({ parentReads, ancestorsReads }) }
  }
  // The replaced per-entry chain walk, instrumented step by step.
  const legacyChainSteps = (entries: GuideEntry[], movingIds: Set<string>) => {
    let steps = 0
    for (const v of entries) for (const id of v.ancestors) { steps++; if (movingIds.has(id)) break }
    return steps
  }
  // 400-deep single chain versus 400 shallow roots: same entry count.
  const deep = build(400, i => (i === 0 ? 'page' : `n${i - 1}`), i => Array.from({ length: i }, (_, k) => `n${i - 1 - k}`))
  const shallow = build(400, () => 'page')
  const movingIds = new Set(['n0'])
  const deepInside = movingSubtreeIds(deep.entries, movingIds)
  const shallowInside = movingSubtreeIds(shallow.entries, movingIds)
  expect(deepInside.size).toBe(399)
  expect(shallowInside.size).toBe(0)
  // One parent read per entry, independent of depth; ancestors untouched.
  expect(deep.reads()).toEqual({ parentReads: 400, ancestorsReads: 0 })
  expect(shallow.reads()).toEqual({ parentReads: 400, ancestorsReads: 0 })
  // For contrast, the replaced chain walk grows linearly with depth.
  expect(legacyChainSteps(deep.entries, movingIds)).toBeGreaterThan(40000)
  expect(legacyChainSteps(shallow.entries, movingIds)).toBe(0)
})

test('layout grid column boundaries join smart-guide snapping as zero-width targets', () => {
  const doc = blank('Grid snapping')
  const frame = node('frame', 40, 30, 300, 200)
  frame.layoutGrid = { ...defaultLayoutGrid(), axis: 'column', count: 3, gutter: 20, margin: 30 }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const targets = layoutGridSnapTargets(doc, [frame.id])
  expect(targets.length).toBeGreaterThanOrEqual(6)
  expect(targets.every(target => target.width === 0 && target.height === 200)).toBe(true)
  expect(layoutGridSnapTargets(doc, [frame.id], new Set([frame.id]))).toEqual([])
  // The first column starts at world x = 40 + 30 = 70. A moving edge at 73
  // inside the frame height snaps to that column boundary by -3.
  const snap = smartGuidesSnapWorld({ x: 73, y: 50, width: 20, height: 20 }, undefined, targets, 5)
  expect(snap.dx).toBe(-3)
  expect(snap.guides[0]?.position).toBe(70)
  frame.layoutGrid = { ...defaultLayoutGrid(), axis: 'uniform', alignment: 'start', sectionSize: 8,
    count: 0, gutter: 0, margin: 0 }
  const uniform = layoutGridSnapTargets(doc, [frame.id])
  expect(uniform.some(target => target.width === 0 && target.height === 200)).toBe(true)
  expect(uniform.some(target => target.height === 0 && target.width === 300)).toBe(true)
})


test('Sketch multi-selection snaps to its shared parent frame and ignores mixed parents', () => {
  const frame = node('frame', 100, 50, 300, 200)
  const first = node('rectangle', 120, 80, 40, 40)
  const second = node('rectangle', 220, 80, 40, 40)
  const other = node('rectangle', 500, 80, 40, 40)
  first.transform = [1, 0, 0, 1, 120, 80]
  second.transform = [1, 0, 0, 1, 220, 80]
  other.transform = [1, 0, 0, 1, 500, 80]
  frame.children = [first.id, second.id]
  const rows: { id: string; parent: string; depth: number; bounds: Bounds }[] = [
    { id: frame.id, parent: 'page', depth: 0, bounds: { x: 100, y: 50, width: 300, height: 200 } },
    { id: first.id, parent: frame.id, depth: 1, bounds: { x: 120, y: 80, width: 40, height: 40 } },
    { id: second.id, parent: frame.id, depth: 1, bounds: { x: 220, y: 80, width: 40, height: 40 } },
    { id: other.id, parent: 'page', depth: 0, bounds: { x: 500, y: 80, width: 40, height: 40 } },
  ]
  const shared = smartGuideTargets(rows, [first.id, second.id], undefined, true, true)
  expect(shared.parent).toEqual(rows[0].bounds)
  expect(shared.siblings).toEqual([])
  const mixed = smartGuideTargets(rows, [first.id, other.id], undefined, true, true)
  expect(mixed.parent).toBeUndefined()
})
