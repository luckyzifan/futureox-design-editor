import { expect, test } from 'vitest'
import { intersects, SpatialIndex, type SceneEntry } from './geometry'
import type { Bounds } from './model'

type Row = Pick<SceneEntry, 'id' | 'bounds' | 'hitBounds'>
const box = (x: number, y: number, width = 1, height = 1): Bounds => ({ x, y, width, height })
const row = (id: number, bounds: Bounds): Row => ({ id: 'entry-' + id, bounds })
const hits = (rows: Row[], b: Bounds) => rows.filter(r => intersects(r.hitBounds ?? r.bounds, b))
const internals = (index: SpatialIndex<Row>) =>
  index as unknown as { grid: object; columns: { blocks: Float64Array[] } }

test('queries only resolve matching rows and never fetch ids or geometry from the scene', () => {
  let reads = 0
  const rows = Array.from({ length: 600 }, (_, i) => ({
    get id() { reads++; return 'entry-' + i },
    get bounds() { reads++; return box(i * 8, 0, i === 314 ? 100_000 : 1, 1) },
  }))
  const index = new SpatialIndex(rows)
  reads = 0
  const a = index.query(box(0, 0))
  expect(a[0]).toBe(rows[0])
  const b = index.query(box(0, 0, 450, 10))
  expect(b).toHaveLength(57)
  expect(index.query(box(-100, -1, 1e12, 10))).toHaveLength(rows.length)
  expect(index.query(box(99_999, 0))[0]).toBe(rows[314])
  expect(index.query(box(80, 80))).toHaveLength(0)
  expect(a).toHaveLength(1)
  expect(b).toHaveLength(57)
  expect(reads).toBe(0)
})

test('same-cell pose shares the grid and only copies the changed bounds block', () => {
  const initial = Array.from({ length: 513 }, (_, i) => row(i, box(0, i)))
  const before = new SpatialIndex(initial)
  const moved = initial.slice()
  moved[257] = row(257, box(10, 257))
  moved[258] = row(258, box(20, 258))
  const after = new SpatialIndex(moved, before, { removed: initial.slice(257, 259), added: moved.slice(257, 259) })
  const old = internals(before), next = internals(after)
  expect(old.grid).toBe(next.grid)
  expect(next.columns.blocks.map(block => block.byteLength)).toEqual([4096, 4096, 4096, 4096, 32])
  for (const i of [0, 1, 3, 4]) expect(next.columns.blocks[i]).toBe(old.columns.blocks[i])
  expect(next.columns.blocks[2]).not.toBe(old.columns.blocks[2])
  const query = box(10, 257, 11, 2)
  expect(before.query(query)).toHaveLength(0)
  expect(after.query(query)).toEqual(moved.slice(257, 259))
  const reissued = moved.slice()
  reissued[257] = { ...moved[257] }
  const unchanged = new SpatialIndex(reissued, after, { removed: [moved[257]], added: [reissued[257]] })
  expect(internals(unchanged).columns.blocks[2]).toBe(next.columns.blocks[2])
  expect(unchanged.query(query)[0]).toBe(reissued[257])
  expect(after.query(query)[0]).toBe(moved[257])
})

test('incremental hit proxies preserve binary64 corners, fallback membership and order across compaction', () => {
  const boundary = 1e7 + 2 ** -23
  let current: Row[] = Array.from({ length: 520 }, (_, i) => row(i, box(boundary + i * .25, -0.125)))
  const first = current, original = new SpatialIndex(first)
  let index = original
  for (let pass = 0; pass < 40; pass++) {
    const next = current.slice(), removed: Row[] = [], added: Row[] = []
    for (const rank of [0, 256, 511, 519]) {
      const hitBounds = pass % 3 === 0 ? box(-1e8, 0, 2e8, 1)
        : pass % 3 === 1 ? box(2 ** 65, -1) : box(boundary + .125 * pass, 0, 0, 0)
      next[rank] = { ...current[rank], hitBounds }
      removed.push(current[rank])
      added.push(next[rank])
    }
    index = new SpatialIndex(next, index, { removed, added })
    current = next
    for (const q of [box(boundary - 2 ** -24, 0, 0, 0), box(boundary, 0, 0, 0),
      box(boundary - 512, 0, 1024, 1), box(2 ** 65, -1)]) {
      const read = index.query(q)
      expect(read).toEqual(hits(next, q))
      read.reverse()
    }
  }
  const point = box(boundary, 0, 0, 0)
  expect(original.query(point)).toEqual(hits(first, point))
  const reordered = current.slice().reverse()
  const rebuilt = new SpatialIndex(reordered, index, { removed: [current[0]], added: [reordered[0]] })
  expect(rebuilt.query(point)).toEqual(hits(reordered, point))
})

test('first pose uses scene ranks without scanning ids and validates every hinted slot', () => {
  let reads = 0
  const rows = Array.from({ length: 1500 }, (_, i) => ({
    get id() { reads++; return String(i) },
    bounds: box(i, 0),
  }))
  const ranks = new Map(rows.map((_, i) => [String(i), i]))
  const base = new SpatialIndex(rows, undefined, undefined, ranks)
  expect(reads).toBe(0)
  const next = rows.slice()
  next[1033] = { id: '1033', bounds: box(0, 40) }
  const delta = { removed: [rows[1033]], added: [next[1033]] }
  const moved = new SpatialIndex(next, base, delta)
  expect(reads).toBeLessThan(5)
  expect(moved.query(box(0, 40))[0]).toBe(next[1033])
  const wrongBase = new SpatialIndex(rows, undefined, undefined, new Map(ranks).set('1033', 1))
  const wrong = new SpatialIndex(next, wrongBase, delta)
  expect(wrong.query(box(0, 40))[0]).toBe(next[1033])
  expect(wrong.query(box(1, 0))[1]).toBe(rows[1])
})

test('standalone duplicate identifiers keep single-cell, multi-cell and wide scan order', () => {
  const rows = [row(7, box(0, 0)), row(8, box(0, 0)), row(7, box(2, 0))]
  const index = new SpatialIndex(rows)
  expect(index.query(box(0, 0, 5))).toEqual([rows[1], rows[0], rows[2]])
  expect(index.query(box(0, 0, 260))).toEqual([rows[1], rows[0]])
  expect(index.query(box(0, 0, 1e10))).toEqual(rows)
  const old = [row(1, box(0, 0))], next = [row(1, box(900, 0))]
  const moved = new SpatialIndex(next, new SpatialIndex(old), {
    removed: [old[0], old[0]], added: [next[0], next[0]],
  })
  expect(moved.query(box(900, 0))).toEqual(next)
})
