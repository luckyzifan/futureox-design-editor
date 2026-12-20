import { expect, test } from 'vitest'
import { estimatedTileResidencyBytes, TileResidencyLedger, PAGE_MEMORY_POLICIES, pageResidencyBudget, validRenderMemoryTier, type ResidentTile } from './page-memory-policy'
import { PageResidencyCache } from './page-residency-cache'
const MiB = 1024 * 1024
test('bounded tiers enlarge only inactive estimates and never the active planner or renderer', () => {
  expect(pageResidencyBudget(128 * MiB, 'balanced')).toBe(224 * MiB)
  expect(pageResidencyBudget(480 * MiB, 'expanded')).toBe(512 * MiB)
  expect(PAGE_MEMORY_POLICIES.expanded.maxPages).toBe(16)
  for (const value of [NaN, Infinity, -1, 513 * MiB]) expect(() => pageResidencyBudget(value, 'balanced')).toThrow()
  expect(validRenderMemoryTier('__proto__')).toBe(false)
})
test('shared payload buffers and resident GPU handles count once with actual SDR capture format', () => {
  const bytes = new Uint8Array(32), a = { bytes: bytes.subarray(0, 8), width: 2, height: 2, gpuTile: 10, color: {} }
  const b = { ...a, bytes: bytes.subarray(8, 16) }
  expect(estimatedTileResidencyBytes([a, a, b])).toBe(32 + 16)
  expect(estimatedTileResidencyBytes([{ ...a, gpuTile: undefined, linear: new Float32Array(16) }])).toBe(32 + 64 + 32)
})
test('shared bitmap and independent mounted canvases have distinct ownership estimates', () => {
  const bitmap = {} as ImageBitmap, a = { bytes: new Uint8Array(), width: 2, height: 2, bitmap }
  expect(estimatedTileResidencyBytes([a, { ...a }])).toBe(16 + 16 + 16)
})

test('incremental retirement matches enumeration for shared buffers, handles, canvases and held aliases', () => {
  const buffers = Array.from({ length: 7 }, () => new ArrayBuffer(128))
  const bitmaps = Array.from({ length: 5 }, () => ({} as ImageBitmap))
  const values = Array.from({ length: 300 }, (_, i) => ({
    bytes: new Uint8Array(buffers[i % 7], 8, 16), linear: new Float32Array(buffers[(i + 3) % 7]),
    width: 2 + i % 9, height: 3, color: i % 2 ? {} : undefined,
    gpuTile: i % 3 === 0 ? i % 11 : undefined, bitmap: i % 3 === 1 ? bitmaps[i % 5] : undefined,
  }))
  const remaining = [...values, values[17], values[29]]
  const ledger = new TileResidencyLedger(remaining)
  expect(ledger.bytes).toBe(estimatedTileResidencyBytes(remaining))
  while (remaining.length) {
    const at = remaining.indexOf(remaining[Math.floor(remaining.length / 3)])
    ledger.remove(remaining.splice(at, 1)[0])
    expect(ledger.bytes).toBe(estimatedTileResidencyBytes(remaining))
  }
  expect(ledger.bytes).toBe(0)
  expect(() => ledger.remove(values[0])).toThrow('Unknown tile residency owner')
})

test('removing the primary owner leaves its held alias in the original enumeration order', () => {
  const a={bytes:new Uint8Array(),gpuTile:1,width:2,height:2}, b={...a,width:4}
  const ledger=new TileResidencyLedger([a,b,a]);ledger.remove(a)
  expect(ledger.bytes).toBe(estimatedTileResidencyBytes([b,a]))
  ledger.remove(b);expect(ledger.bytes).toBe(estimatedTileResidencyBytes([a]))
})

test('shared resource ownership promotes the next ticket and double removal fails closed', () => {
  const buffer = new ArrayBuffer(96)
  const first = { bytes: new Uint8Array(buffer), width: 2, height: 2, gpuTile: 11 }
  const second = { bytes: new Uint8Array(buffer, 16, 16), width: 4, height: 3, gpuTile: 11 }
  const third = { bytes: new Uint8Array(0), width: 5, height: 5, gpuTile: 12 }
  const ledger = new TileResidencyLedger([first, second, third])
  expect(ledger.bytes).toBe(estimatedTileResidencyBytes([first, second, third]))
  ledger.remove(first)
  expect(ledger.bytes).toBe(estimatedTileResidencyBytes([second, third]))
  expect(ledger.bytes).toBe(96 + 48 + 100)
  ledger.remove(second)
  expect(ledger.bytes).toBe(100)
  ledger.remove(third)
  expect(ledger.bytes).toBe(0)
  expect(() => ledger.remove(third)).toThrow('Unknown tile residency owner')
})

test('page residency cache ledger bytes stay equal to the union estimate across random mutations', () => {
  let seed = 0x51f15e5d
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0x1_0000_0000
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]
  const buffers = Array.from({ length: 9 }, (_, i) => new ArrayBuffer(64 + i * 24))
  const bitmaps = Array.from({ length: 5 }, () => ({} as ImageBitmap))
  const tiles: ResidentTile[] = Array.from({ length: 36 }, (_, i) => ({
    bytes: i % 5 === 0 ? new Uint8Array(0)
      : new Uint8Array(buffers[i % buffers.length], (i % 4) * 8, 8 + (i % 3) * 8),
    linear: i % 4 === 0 ? new Float32Array(buffers[(i + 2) % buffers.length]) : undefined,
    width: 3 + (i % 4),
    height: 2 + (i % 3),
    color: i % 3 === 0 ? {} : undefined,
    gpuTile: i % 3 === 0 ? i % 8 : undefined,
    bitmap: i % 3 === 1 ? bitmaps[i % bitmaps.length] : undefined,
  }))
  const pages = ['A', 'B', 'C', 'D', 'E', 'F']
  const documents = [{}, {}]
  let retired = 0, predicates = 0
  const cache = new PageResidencyCache<ResidentTile>(800, 4, () => { retired++ }, estimatedTileResidencyBytes)
  for (let step = 0; step < 600; step++) {
    const roll = random()
    if (roll < 0.34) {
      const values = Array.from({ length: 1 + Math.floor(random() * 9) }, () => pick(tiles))
      if (random() < 0.25) values.push(values[0])
      cache.store(pick(pages), values, 0)
    } else if (roll < 0.5) {
      cache.take(pick(pages), random() < 0.5)
    } else if (roll < 0.66) {
      const available = pick([NaN, 0, Math.floor(random() * 1000), 800, 100_000])
      if (random() < 0.5) {
        const pinned = pick(tiles), ceiling = Math.floor(random() * 700)
        cache.trim(available, inactive => {
          predicates++
          return estimatedTileResidencyBytes([pinned, ...inactive]) > ceiling
        })
      } else cache.trim(available)
    } else if (roll < 0.74) {
      cache.configure(pick([0, 120, 400, 800, 2000]), 1 + Math.floor(random() * 5))
    } else if (roll < 0.82) {
      cache.clear()
    } else if (roll < 0.9) {
      cache.synchronize(pick(documents), pick(['s1', 's2']), random() < 0.5 ? pick(pages) : undefined)
    } else {
      expect(cache.values()).toBe(cache.values())
    }
    expect(cache.bytes).toBe(estimatedTileResidencyBytes(cache.values()))
    expect(cache.bytes).toBeLessThanOrEqual(cache.limit)
  }
  expect(cache.evictions).toBeGreaterThan(0)
  expect(retired).toBeGreaterThan(0)
  expect(predicates).toBeGreaterThan(0)
})

test('ledger-backed trim preserves victim order, callback timing and retirement', () => {
  type Tile = ResidentTile & { name: string }
  const make = (name: string, gpuTile: number): Tile =>
    ({ name, gpuTile, width: 10, height: 10, bytes: new Uint8Array(0) })
  const retired: string[] = [], seen: string[][] = []
  const a = make('a', 1), b = make('b', 2), c = make('c', 3)
  const cache = new PageResidencyCache<Tile>(800, 10, tile => retired.push(tile.name), estimatedTileResidencyBytes)
  cache.store('A', [a], 400); cache.store('B', [b], 400)
  expect(cache.bytes).toBe(800)
  cache.store('C', [c], 400)
  expect(retired).toEqual(['a'])
  expect(cache.values()).toEqual([b, c])
  expect(cache.evictions).toBe(1)
  expect(cache.trim(400, inactive => {
    seen.push(inactive.map(tile => tile.name))
    return inactive.some(tile => tile.name === 'c')
  })).toBe(true)
  expect(retired).toEqual(['a', 'b', 'c'])
  expect(seen).toEqual([['c']])
  expect(cache.bytes).toBe(0)
  expect(cache.evictions).toBe(3)
  expect(cache.size).toBe(0)
})

test('re-entrant retirement rebuilds the ledger from the remaining entries', () => {
  type Tile = ResidentTile & { name: string }
  const make = (name: string, gpuTile: number): Tile =>
    ({ name, gpuTile, width: 10, height: 10, bytes: new Uint8Array(0) })
  const a = make('a', 1), b = make('b', 2), c = make('c', 3)
  const retired: string[] = []
  let cache: PageResidencyCache<Tile>
  cache = new PageResidencyCache<Tile>(800, 10, tile => {
    retired.push(tile.name)
    if (tile.name === 'a') cache.take('C')
  }, estimatedTileResidencyBytes)
  cache.store('A', [a], 400); cache.store('B', [b], 400); cache.store('C', [c], 400)
  expect(retired).toEqual(['a'])
  expect(cache.values()).toEqual([b])
  expect(cache.bytes).toBe(400)
  expect(cache.take('C')).toBeUndefined()
})

test('built-in estimator shares a read-only union snapshot and invalidates it on mutation', () => {
  const make = (gpuTile: number) => ({ gpuTile, width: 10, height: 10, bytes: new Uint8Array(0) })
  const a = make(1), b = make(2)
  const cache = new PageResidencyCache(800, 10, () => {}, estimatedTileResidencyBytes)
  cache.store('A', [a], 400)
  const snapshot = cache.values()
  expect(cache.values()).toBe(snapshot)
  expect(cache.bytes).toBe(400)
  expect(cache.bytes).toBe(400)
  expect(cache.values()).toBe(snapshot)
  cache.configure(800, 10)
  expect(cache.values()).not.toBe(snapshot)
  cache.store('B', [b], 400)
  expect(cache.bytes).toBe(800)
  cache.trim(400)
  expect(cache.values()).toEqual([b])
  expect(cache.bytes).toBe(400)
  cache.clear()
  expect(cache.values()).toEqual([])
  expect(cache.bytes).toBe(0)
})

test('custom residency measures keep the full enumeration path without snapshot reuse', () => {
  type Tile = { gpuTile: number; width: number; height: number; bytes: Uint8Array }
  let calls = 0
  const measure = (values: Iterable<Tile>) => { calls++; return estimatedTileResidencyBytes(values) }
  const make = (gpuTile: number): Tile => ({ gpuTile, width: 10, height: 10, bytes: new Uint8Array(0) })
  const cache = new PageResidencyCache<Tile>(800, 10, () => {}, measure)
  cache.store('A', [make(1)], 0)
  const before = calls
  expect(cache.bytes).toBe(400)
  expect(calls).toBe(before + 1)
  expect(cache.bytes).toBe(400)
  expect(calls).toBe(before + 2)
  const first = cache.values()
  expect(cache.values()).not.toBe(first)
  expect(cache.values()).toEqual(first)
})

test('a no-pressure trim remeasures shared handles before trusting a cached byte count', () => {
  const a = { gpuTile: 1, width: 10, height: 10, bytes: new Uint8Array(0) }
  const b = { ...a }
  const retired: number[] = []
  const cache = new PageResidencyCache<typeof a>(800, 3, tile => retired.push(tile.gpuTile), estimatedTileResidencyBytes)
  cache.store('first', [a], 400)
  cache.store('second', [b], 400)
  expect(cache.bytes).toBe(400)
  b.gpuTile = 2
  expect(cache.trim(800)).toBe(false)
  expect(cache.bytes).toBe(800)
  expect(cache.trim(400)).toBe(true)
  expect(retired).toEqual([1])
  expect(cache.values()).toEqual([b])
})
