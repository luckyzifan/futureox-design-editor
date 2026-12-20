import { expect, test } from 'vitest'
import { intersects, SpatialIndex } from './geometry'
import type { Bounds } from './model'

type Row = { id: string; bounds: Bounds; hitBounds?: Bounds }
const box = (x: number, y: number, width = 0, height = width): Bounds => ({ x, y, width, height })
const linear = (rows: Row[], b: Bounds) => rows.filter(row => intersects(row.hitBounds ?? row.bounds, b))
const cache = (index: SpatialIndex<Row>) =>
  index as unknown as { maskBytes: number; matchedRanks: Uint32Array }
const grid = (x: number, y: number, n: number) => Array.from({ length: n }, (_, i) => ({
  id: 'layer-' + i,
  bounds: box(x + (i % 8) * 32, y + (Math.floor(i / 8) % 8) * 32, 32),
}))
function check(index: SpatialIndex<Row>, query: Bounds) {
  const expected = linear(index.entries, query), result = index.query(query)
  expect(result.length).toBe(expected.length)
  expect(result.every((row, i) => row === expected[i])).toBe(true)
  return result
}

test('zero-area and fractional hits use inclusive X and Y bands with full precision', () => {
  for (const origin of [-512, 0, 2 ** 36, 2 ** 57]) {
    const rows = grid(origin, -origin, 157)
    const index = new SpatialIndex(rows)
    for (let i = 0; i < 8; i++) check(index, box(origin, -origin))
    expect(cache(index).maskBytes).toBe(0)
    for (let j = 0; j <= 8; j++) for (let i = 0; i <= 8; i++) {
      const left = origin + i * 32, top = -origin + j * 32
      check(index, box(left, top))
      check(index, box(left - .25, top - .25, .25))
      check(index, box(left + .5, top - .5, 31.5, 32))
      check(index, box(left, top, 32.01, 32))
    }
    expect(cache(index).maskBytes).toBeGreaterThan(0)
  }
})

test('small boundary queries preserve paint order across signed word bits, large rows and four cells', () => {
  const rows: Row[] = grid(-128, -128, 1025)
  for (const rank of [0, 31, 32, 63, 64, 511, 512, 1023, 1024]) rows[rank].hitBounds = box(-10, -10, 21)
  rows[12].bounds = box(-1e12, -1e12, 2e12)
  rows[515].bounds = box(-4, -4, 12)
  const index = new SpatialIndex(rows)
  for (let i = 0; i < 25; i++) {
    check(index, box(-1, -1, 2)).reverse()
    check(index, box(100, 100))
    check(index, box(-260, -260, 520))
    check(index, box(65536, 65536))
  }
  expect(cache(index).maskBytes).toBeGreaterThan(0)
  expect(cache(index).matchedRanks.byteLength).toBe(Math.ceil(rows.length / 32) * 4)
  expect(cache(index).matchedRanks.every(word => word === 0)).toBe(true)
})

test('in-cell motion invalidates the moved band without changing the displayed snapshot', () => {
  const rows = grid(0, 0, 65)
  const before = new SpatialIndex(rows)
  for (let i = 0; i < 12; i++) check(before, box(2, 2))
  const changed = rows.slice()
  changed[0] = { ...rows[0], bounds: box(201, 201, 2) }
  const after = new SpatialIndex(changed, before, { removed: [rows[0]], added: [changed[0]] })
  for (let i = 0; i < 12; i++) {
    check(after, box(202, 202))
    check(after, box(2, 2))
    check(before, box(2, 2))
    check(before, box(202, 202))
  }
  expect(cache(after).maskBytes).toBeGreaterThan(0)
})

test('a dense scene cannot grow its local band index beyond the fixed allowance', () => {
  // Four buckets of 65,536 positions would consume 512 KiB. Two are
  // admitted; the other two must continue to use exact scalar filtering.
  const rows = Array.from({ length: 65_536 }, (_, i) => ({ id: String(i), bounds: box(249, 249, 8) }))
  const index = new SpatialIndex(rows)
  for (let i = 0; i < 8; i++) check(index, box(1 + i * 13, 4))
  check(index, box(255, 255, 2))
  expect(cache(index).maskBytes).toBe(256 * 1024)
  check(index, box(256, 256))
  check(index, box(0, 255.5, 32))
  check(index, box(0, 0, 257))
  expect(cache(index).maskBytes).toBe(256 * 1024)
})

test('compact, wide and string cell keys stay disjoint across sign and range transitions', () => {
  const cells = [-33554433, -33554432, -16385, -16384, -1, 0, 16383, 16384, 33554431, 33554432]
  const rows = cells.flatMap((x, i) => cells.map((y, j) =>
    ({ id: i + '/' + j, bounds: box(x * 256, y * 256, 31.5) })))
  const index = new SpatialIndex(rows)
  for (const row of rows) {
    const { x, y } = row.bounds
    check(index, box(x, y))
    check(index, box(x - .5, y - .5, 10))
    check(index, box(x - .5, y - .5, 257))
  }
})

test('a failed result read clears pending rank bits before the next pointer sample', () => {
  let fail = false
  const entries = new Proxy(grid(0, 0, 140), {
    get(target, key, receiver) {
      if (fail && key === '66') throw Error('retired row')
      return Reflect.get(target, key, receiver)
    },
  })
  const index = new SpatialIndex(entries)
  fail = true
  expect(() => index.query(box(0, 0, 512))).toThrow('retired row')
  fail = false
  check(index, box(1024, 0, 512))
  check(index, box(0, 0, 512))
})

test('wide scans cull only disjoint rank blocks and never inherit stale bounds after a move', () => {
  const rows: Row[] = Array.from({ length: 800 }, (_, i) => ({
    id: String(i), bounds: box(Math.floor(i / 256) * 3e6 + i, i, 2),
  }))
  rows[270].bounds = box(NaN, 0)
  rows[280].bounds = box(Infinity, 0, 2)
  rows[285].bounds = box(4e6, 0, -2e6, 1)
  rows[786].hitBounds = box(-0, 0, 1)
  const before = new SpatialIndex(rows)
  const probes = [box(-100, -100, 2e6), box(3e6, 0, 2e6), box(-3e6, -20, 1e8),
    box(-1e20, 0, Infinity), box(0, 3e6, 2e6, -3e6), box(NaN, 0, 1)]
  for (const query of probes) check(before, query)
  const changed = rows.slice()
  changed[5] = { ...rows[5], bounds: box(3e6, 1, 1) }
  const moved = new SpatialIndex(changed, before, { removed: [rows[5]], added: [changed[5]] })
  for (const query of probes) {
    check(before, query)
    check(moved, query)
  }
})
