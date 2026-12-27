import { expect, test } from 'vitest'
import {
  alignOffsets,
  alignSnapWorld,
  arrangeOffsets,
  arrangePatches,
  distributeOffsets,
  dragSnap,
  spacingSnap,
  tidyOffsets,
  type AlignCommand,
} from './align-engine'
import { blank, node } from './model'
import { scene, worldMatrix } from './geometry'
import type { Bounds } from './model'
import type { SmartSnapResult } from './canvas-smart-guides'

const rect = (x: number, y: number, width: number, height: number): Bounds => ({ x, y, width, height })
const NO_SNAP: SmartSnapResult = { dx: 0, dy: 0, guides: [null, null] }

test('alignOffsets: two or more rects align to the selection union bounds', () => {
  const rects = [rect(10, 0, 20, 10), rect(50, 30, 30, 20), rect(100, 5, 10, 40)]
  // union = x 10..110, y 0..50
  const x = (c: AlignCommand) => alignOffsets(rects, c)!.map((d) => d.x)
  expect(x('align-left')).toEqual([0, -40, -90])
  expect(x('align-right')).toEqual([80, 30, 0])
  expect(x('align-hcenter')).toEqual([40, -5, -45])
  const y = (c: AlignCommand) => alignOffsets(rects, c)!.map((d) => d.y)
  expect(y('align-top')).toEqual([0, -30, -5])
  expect(y('align-bottom')).toEqual([40, 0, 5])
  expect(y('align-vcenter')).toEqual([20, -15, 0])
  // The untouched axis always stays zero.
  for (const d of alignOffsets(rects, 'align-left')!) expect(d.y).toBe(0)
  for (const d of alignOffsets(rects, 'align-top')!) expect(d.x).toBe(0)
})

test('alignOffsets: a single rect aligns to its container bounds', () => {
  const child = rect(20, 5, 30, 10), container = rect(0, 0, 100, 80)
  expect(alignOffsets([child], 'align-left', container)).toEqual([{ x: -20, y: 0 }])
  expect(alignOffsets([child], 'align-hcenter', container)).toEqual([{ x: 15, y: 0 }])
  expect(alignOffsets([child], 'align-right', container)).toEqual([{ x: 50, y: 0 }])
  expect(alignOffsets([child], 'align-top', container)).toEqual([{ x: 0, y: -5 }])
  expect(alignOffsets([child], 'align-vcenter', container)).toEqual([{ x: 0, y: 30 }])
  expect(alignOffsets([child], 'align-bottom', container)).toEqual([{ x: 0, y: 65 }])
  // Without a container a single rect cannot align.
  expect(alignOffsets([child], 'align-left')).toBeNull()
  expect(alignOffsets([], 'align-left')).toBeNull()
})

test('distributeOffsets: equal edge gaps with pinned outermost rects', () => {
  const rects = [rect(0, 0, 10, 10), rect(30, 4, 20, 10), rect(100, 9, 10, 10)]
  // union x 0..110, sizes 40 → gap (110-40)/2 = 35; positions 0, 45, 100
  const deltas = distributeOffsets(rects, 'x')!
  expect(deltas[0]).toEqual({ x: 0, y: 0 })
  expect(deltas[1]).toEqual({ x: 15, y: 0 })
  expect(deltas[2]).toEqual({ x: 0, y: 0 })
  // Deltas follow input order even when input is unsorted.
  const shuffled = distributeOffsets([rects[2], rects[0], rects[1]], 'x')!
  expect(shuffled[0]).toEqual({ x: 0, y: 0 })
  expect(shuffled[1]).toEqual({ x: 0, y: 0 })
  expect(shuffled[2]).toEqual({ x: 15, y: 0 })
  // Vertical distribution uses heights.
  const v = distributeOffsets([rect(0, 0, 10, 10), rect(3, 25, 10, 20), rect(5, 60, 10, 10)], 'y')!
  // union y 0..70, sizes 40 → gap 15; middle top already 25.
  expect(v[1]).toEqual({ x: 0, y: 0 })
  // Two rects cannot distribute.
  expect(distributeOffsets(rects.slice(0, 2), 'x')).toBeNull()
})

test('distributeOffsets: overlapping rects distribute with negative gaps', () => {
  const rects = [rect(0, 0, 20, 10), rect(10, 0, 20, 10), rect(20, 0, 20, 10)]
  // union width 40, sizes 60 → gap -10; positions 0, 10, 20 (already even)
  expect(distributeOffsets(rects, 'x')!.map((d) => d.x)).toEqual([0, 0, 0])
})

test('tidyOffsets: a grid fills the original selection bounds with even row and column gaps', () => {
  const rects = [
    rect(0, 0, 10, 10),
    rect(15, 2, 10, 10),
    rect(0, 30, 10, 10),
    rect(55, 30, 10, 10),
  ]
  const d = tidyOffsets(rects)!
  const moved = rects.map((r, i) => ({ ...r, x: r.x + d[i].x, y: r.y + d[i].y }))
  expect(moved).toEqual([
    rect(0, 0, 10, 10),
    rect(55, 0, 10, 10),
    rect(0, 30, 10, 10),
    rect(55, 30, 10, 10),
  ])
})

test('tidyOffsets: a single row centers every layer in its band; a single column aligns and distributes', () => {
  const row = [rect(0, 0, 10, 10), rect(30, 5, 10, 10), rect(50, 2, 10, 10)]
  const d = tidyOffsets(row)!
  expect(d.map((p) => p.x)).toEqual([0, -5, 0])
  expect(d.map((p) => p.y)).toEqual([0, -5, -2])
  const column = [rect(0, 0, 10, 10), rect(4, 30, 10, 10), rect(1, 50, 10, 10)]
  const v = tidyOffsets(column)!
  expect(v.map((p) => p.y)).toEqual([0, -5, 0])
  expect(v.map((p) => p.x)).toEqual([2, -2, 1])
  expect(tidyOffsets([rect(0, 0, 10, 10)])).toBeNull()
})

test('tidyOffsets: a single row aligns unequal Y values to the row band', () => {
  const rects = [rect(40, 400, 10, 100), rect(130, 420, 10, 100), rect(240, 408, 10, 100)]
  const d = tidyOffsets(rects)!
  const moved = rects.map((r, i) => ({ ...r, y: r.y + d[i].y }))
  expect(moved.map(r => r.y)).toEqual([400, 400, 400])
  expect(d.map(p => p.x)).toEqual([0, 10, 0])
})

test('tidyOffsets: uneven heights in one row preserve the outer bounds and even horizontal gaps', () => {
  const rects = [rect(0, 0, 10, 10), rect(30, 5, 10, 10), rect(70, 1, 10, 14)]
  const d = tidyOffsets(rects)!
  const moved = rects.map((r, i) => ({ ...r, x: r.x + d[i].x, y: r.y + d[i].y }))
  expect(moved).toEqual([rect(0, 2, 10, 10), rect(35, 2, 10, 10), rect(70, 0, 10, 14)])
  expect(moved[1].x - moved[0].x - moved[0].width).toBe(25)
  expect(moved[2].x - moved[1].x - moved[1].width).toBe(25)
})

test('arrangeOffsets routes each command and returns null when not applicable', () => {
  expect(arrangeOffsets([rect(0, 0, 10, 10), rect(20, 0, 10, 10)], 'distribute-horizontal')).toBeNull()
  expect(arrangeOffsets([rect(0, 0, 10, 10)], 'tidy')).toBeNull()
  expect(
    arrangeOffsets([rect(0, 0, 10, 10), rect(30, 0, 10, 10)], 'align-bottom'),
  ).toEqual([{ x: 0, y: 0 }, { x: 0, y: 0 }])
})

test('spacingSnap: repeats an existing sibling gap after the second sibling', () => {
  // A 0..10, B 20..30 (gap 10). Drag a 5-wide rect to x 37: candidate 40 (gap 10), delta +3.
  const snap = spacingSnap(rect(37, 0, 5, 10), [rect(0, 0, 10, 10), rect(20, 0, 10, 10)], 5)
  expect(snap.dx).toBe(3)
  expect(snap.dy).toBe(0)
  const guide = snap.guides[0]!
  expect(guide.axis).toBe('x')
  expect(guide.position).toBe(30) // the stationary edge of B
  expect(guide.start).toBeLessThanOrEqual(0)
  expect(guide.end).toBeGreaterThanOrEqual(10)
  expect(snap.guides[1]).toBeNull()
})

test('spacingSnap: repeats the gap before the first sibling', () => {
  // A 0..10, B 20..30 (gap 10). Drag a 5-wide rect to x -13: candidate -15, delta -2.
  const snap = spacingSnap(rect(-13, 0, 5, 10), [rect(0, 0, 10, 10), rect(20, 0, 10, 10)], 5)
  expect(snap.dx).toBe(-2)
  expect(snap.guides[0]!.position).toBe(0) // stationary leading edge of A
})

test('spacingSnap: centers with equal gaps inside a bracketing sibling pair', () => {
  // A 0..10, B 40..50; a 10-wide rect at x 17 has gaps 7 and 13 → equal at x 20.
  const snap = spacingSnap(rect(17, 0, 10, 10), [rect(0, 0, 10, 10), rect(40, 0, 10, 10)], 5)
  expect(snap.dx).toBe(3)
  expect(snap.guides[0]!.axis).toBe('x')
  expect(snap.guides[0]!.position).toBe(10)
  expect(snap.guides[0]!.start).toBeLessThanOrEqual(0)
  expect(snap.guides[0]!.end).toBeGreaterThanOrEqual(10)
})

test('spacingSnap: vertical axis, threshold stays exclusive, distant rows ignored', () => {
  const siblings = [rect(0, 0, 10, 10), rect(0, 20, 10, 10)]
  const snap = spacingSnap(rect(0, 37, 10, 5), siblings, 5)
  expect(snap.dy).toBe(3)
  expect(snap.guides[1]!.axis).toBe('y')
  expect(snap.guides[1]!.position).toBe(30)
  // |delta| == threshold must not snap.
  expect(spacingSnap(rect(35, 0, 5, 10), [rect(0, 0, 10, 10), rect(20, 0, 10, 10)], 5).guides[0]).toBeNull()
  // Siblings on a far-away row never generate spacing candidates.
  const far = [rect(0, 500, 10, 10), rect(20, 500, 10, 10)]
  expect(spacingSnap(rect(37, 0, 5, 10), far, 5)).toEqual(NO_SNAP)
  // Zero-area ruler-guide rects never contribute spacing values.
  const guides = [rect(0, 0, 0, 100), rect(20, 0, 0, 100)]
  expect(spacingSnap(rect(37, 0, 5, 10), guides, 5)).toEqual(NO_SNAP)
})

test('#4819 spacingSnap preserves pairwise bracket/gap results and prunes linearly on large sibling sets', () => {
  const naive = (moving: Bounds, siblings: Bounds[], threshold: number): SmartSnapResult => {
    if (!Number.isFinite(threshold) || threshold <= 0) return NO_SNAP
    const EPS = 1e-9
    const snapAxis = (axis: 'x' | 'y') => {
      const m = axis === 'x'
        ? { start: moving.x, end: moving.x + moving.width, crossStart: moving.y, crossEnd: moving.y + moving.height }
        : { start: moving.y, end: moving.y + moving.height, crossStart: moving.x, crossEnd: moving.x + moving.width }
      const size = m.end - m.start
      const near = (a: typeof m, b: typeof m) => a.crossStart <= b.crossEnd + threshold && b.crossStart <= a.crossEnd + threshold
      const list = siblings.filter(s => s.width > 0 && s.height > 0).map(s => axis === 'x'
        ? { start: s.x, end: s.x + s.width, crossStart: s.y, crossEnd: s.y + s.height }
        : { start: s.y, end: s.y + s.height, crossStart: s.x, crossEnd: s.x + s.width }).filter(s => near(s, m)).sort((a, b) => a.start - b.start || a.end - b.end)
      const gaps: number[] = []
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const g = list[j].start - list[i].end
          if (g < 0 || !near(list[i], list[j])) continue
          if (g > EPS && !gaps.some(v => Math.abs(v - g) < 1e-6)) gaps.push(g)
          break
        }
      }
      let best: { delta: number; position: number; start: number; end: number } | undefined
      const consider = (delta: number, position: number, others: typeof list) => {
        if (!Number.isFinite(delta) || Math.abs(delta) >= threshold) return
        const normalized = Math.abs(delta) < EPS ? 0 : delta
        if (best && Math.abs(normalized) >= Math.abs(best.delta)) return
        best = { delta: normalized, position, start: Math.min(m.crossStart, ...others.map(o => o.crossStart)), end: Math.max(m.crossEnd, ...others.map(o => o.crossEnd)) }
      }
      for (const s of list) for (const g of gaps) {
        consider(s.end + g - m.start, s.end, [s])
        consider(s.start - g - size - m.start, s.start, [s])
      }
      const crossOverlap = (u: typeof m, v: typeof m) => u.crossStart < v.crossEnd - EPS && v.crossStart < u.crossEnd - EPS
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j], span = b.start - a.end
        if (!near(a, b)) continue
        if (span <= size + EPS || m.start < a.end - threshold || m.end > b.start + threshold) continue
        const blocked = list.some(c =>
          c !== a && c !== b && c.end > a.end + EPS && c.start < b.start - EPS &&
          (crossOverlap(c, m) || (crossOverlap(c, a) && crossOverlap(c, b))),
        )
        if (blocked) continue
        consider(a.end + (span - size) / 2 - m.start, a.end, [a, b])
      }
      return best ? { delta: best.delta, guide: { axis, position: best.position, start: best.start, end: best.end } } : null
    }
    const x = snapAxis('x'), y = snapAxis('y')
    return { dx: x?.delta ?? 0, dy: y?.delta ?? 0, guides: [x?.guide ?? null, y?.guide ?? null] }
  }
  let seed = 0x4819
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0xffffffff }
  for (let trial = 0; trial < 120; trial++) {
    const siblings: Bounds[] = Array.from({ length: 7 }, () => rect(
      Math.floor(random() * 90), Math.floor(random() * 50), 4 + Math.floor(random() * 22), 4 + Math.floor(random() * 20),
    ))
    const moving = rect(Math.floor(random() * 90), Math.floor(random() * 50), 4 + Math.floor(random() * 18), 4 + Math.floor(random() * 18))
    expect(spacingSnap(moving, siblings, 6)).toEqual(naive(moving, siblings, 6))
  }
  // 2,000 evenly spaced siblings keep the expected local gap snap.
  const wide = Array.from({ length: 2000 }, (_, index) => rect(index * 20, 0, 10, 10))
  const snap = spacingSnap(rect(2000 * 20 + 2, 0, 5, 10), wide, 5)
  expect(snap.dx).toBe(-2)
  expect(snap.guides[0]?.position).toBe(1999 * 20 + 10)
})

test('dragSnap: spacing beats edge snapping only when its correction is smaller', () => {
  const siblings = [rect(0, 0, 10, 10), rect(20, 0, 10, 10)]
  const moving = rect(37, 0, 5, 10) // spacing candidate delta +3
  const edgeAt = (delta: number | null): SmartSnapResult =>
    delta === null
      ? NO_SNAP
      : { dx: delta, dy: 0, guides: [{ axis: 'x', position: 42, start: 0, end: 10 }, null] }
  // spacing (3) < edge (4) → spacing wins
  let result = dragSnap(moving, undefined, siblings, 5, () => edgeAt(4))
  expect(result.dx).toBe(3)
  expect(result.guides[0]!.position).toBe(30)
  // edge (2) < spacing (3) → edge wins
  result = dragSnap(moving, undefined, siblings, 5, () => edgeAt(2))
  expect(result.dx).toBe(2)
  expect(result.guides[0]!.position).toBe(42)
  // tie → edge wins (spacing strictly smaller only)
  result = dragSnap(moving, undefined, siblings, 5, () => edgeAt(3))
  expect(result.dx).toBe(3)
  expect(result.guides[0]!.position).toBe(42)
  // no edge snap → spacing alone; no spacing → edge alone
  result = dragSnap(moving, undefined, siblings, 5, () => NO_SNAP)
  expect(result.guides[0]!.position).toBe(30)
  result = dragSnap(rect(80, 0, 5, 10), undefined, siblings, 5, () => edgeAt(-1))
  expect(result).toEqual({ dx: -1, dy: 0, guides: [{ axis: 'x', position: 42, start: 0, end: 10 }, null] })
})

test('alignSnapWorld falls back to spacing snapping through the real kernel edge pass', () => {
  // The kernel edge snap finds nothing here (no aligned edges); spacing snaps
  // the third rect to repeat the 10-unit sibling gap.
  const snap = alignSnapWorld(rect(37, 0, 5, 10), undefined, [rect(0, 0, 10, 10), rect(20, 0, 10, 10)], 5)
  expect(snap.dx).toBe(3)
  expect(snap.guides[0]!.axis).toBe('x')
  expect(snap.guides[0]!.position).toBe(30)
  // Edge snapping still works through the same entry point.
  const edge = alignSnapWorld(rect(92, 0, 10, 10), undefined, [rect(60, 40, 30, 20)], 5)
  expect(edge.dx).toBe(-2)
  expect(edge.guides[0]!.position).toBe(90)
})

function arrangeFixture() {
  const doc = blank('arrange')
  const a = node('rectangle', 0, 0, 10, 10),
    b = node('rectangle', 30, 4, 20, 10),
    c = node('rectangle', 100, 9, 10, 10)
  doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
  doc.pages[0].children = [a.id, b.id, c.id]
  return { doc, page: doc.pages[0].id, a, b, c }
}

test('arrangePatches: distribute moves only the middle rect and survives a change roundtrip', () => {
  const { doc, page, a, b, c } = arrangeFixture()
  const patches = arrangePatches(doc, page, [a.id, b.id, c.id], 'distribute-horizontal')!
  expect(Object.keys(patches)).toEqual([b.id])
  expect(patches[b.id].transform).toEqual([1, 0, 0, 1, 45, 4])
  // Zero-delta commands produce no patch at all.
  expect(arrangePatches(doc, page, [a.id], 'distribute-horizontal')).toBeNull()
  expect(arrangePatches(doc, page, [a.id], 'align-left')).toBeNull() // root has no parent container
})

test('arrangePatches: a single child aligns to its parent frame, in parent space', () => {
  const doc = blank('single align')
  const frame = node('frame', 100, 200, 400, 300),
    child = node('rectangle', 10, 20, 50, 40)
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const patches = arrangePatches(doc, doc.pages[0].id, [child.id], 'align-hcenter')!
  // child world x 110, frame world x 100 w 400 → target world x 100+175=275, delta 165
  expect(patches[child.id].transform).toEqual([1, 0, 0, 1, 175, 20])
})

test('arrangePatches: locked and auto-layout targets reject the whole plan', () => {
  const { doc, page, a, b, c } = arrangeFixture()
  b.locked = true
  const patches = arrangePatches(doc, page, [a.id, b.id, c.id], 'distribute-horizontal')!
  // A locked explicit target rejects the whole selection; no partial patches.
  expect(patches).toBeNull()
  b.locked = false
  const parent = node('frame', 0, 0, 400, 100)
  parent.layout = { mode: 'horizontal', gap: 10, padding: [0, 0, 0, 0] } as never
  parent.children = [a.id, b.id]
  doc.nodes[parent.id] = parent
  doc.pages[0].children = [parent.id, c.id]
  expect(arrangePatches(doc, doc.pages[0].id, [a.id, b.id, c.id], 'align-top')).toBeNull()
})

test('arrangePatches: nested parent transforms keep world-space alignment', () => {
  const doc = blank('nested')
  const outer = node('frame', 50, 60, 500, 500),
    inner = node('frame', 10, 10, 300, 300),
    child = node('rectangle', 5, 5, 20, 20)
  outer.children = [inner.id]
  inner.children = [child.id]
  doc.nodes = { [outer.id]: outer, [inner.id]: inner, [child.id]: child }
  doc.pages[0].children = [outer.id]
  const patches = arrangePatches(doc, doc.pages[0].id, [child.id], 'align-left')!
  // child world x = 50+10+5 = 65; inner world x = 60 → delta -5 in inner space
  child.transform = patches[child.id].transform
  const entries = scene(doc, doc.pages[0].id)
  expect(entries.find((e) => e.id === child.id)!.bounds.x).toBe(60)
  expect(worldMatrix(doc, child.id)).toEqual([1, 0, 0, 1, 60, 75])
})

test('tidyOffsets keeps 0px hairlines out of rows they only touch and groups equal-y hairlines', () => {
  const touch = [rect(0, 0, 100, 100), rect(0, 100, 100, 0)]
  expect(tidyOffsets(touch)).toEqual([{ x: 0, y: 0 }, { x: 0, y: 0 }])
  const inside = [rect(0, 0, 100, 100), rect(20, 50, 80, 0)]
  // Kept in the same row (delta.y === 0 at y=50) and unpacked horizontally to non-negative gap 0 (#7480).
  expect(tidyOffsets(inside)).toEqual([{ x: 0, y: 0 }, { x: 80, y: 0 }])
  const hairlines = [rect(0, 0, 100, 0), rect(200, 0, 100, 0)]
  expect(tidyOffsets(hairlines)).toEqual([{ x: 0, y: 0 }, { x: 0, y: 0 }])
})

test('distributeOffsets orders equal-start rects by trailing edge independent of input order', () => {
  const wide = rect(0, 0, 100, 10), narrow = rect(0, 0, 20, 10), far = rect(200, 0, 10, 10)
  const forward = distributeOffsets([wide, narrow, far], 'x')!
  const reversed = distributeOffsets([narrow, wide, far], 'x')!
  expect({ wide: forward[0].x, narrow: forward[1].x, far: forward[2].x })
    .toEqual({ wide: 60, narrow: 0, far: 0 })
  expect({ wide: reversed[1].x, narrow: reversed[0].x, far: reversed[2].x })
    .toEqual({ wide: 60, narrow: 0, far: 0 })
})
