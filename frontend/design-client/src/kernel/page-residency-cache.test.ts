import { expect, test } from 'vitest'
import { PageResidencyCache, selectBoundedPageResidents } from './page-residency-cache'
import { estimatedTileResidencyBytes, type ResidentTile } from './page-memory-policy'

test('A → B → A takes exact resident objects, without cloning pixels or history', () => {
  const cache = new PageResidencyCache<object>(100), document = {}
  const a = { serial: 1 }, b = { serial: 2 }
  cache.synchronize(document, 'session:1/render:exact')
  cache.store('A', [a], 40)
  expect(cache.take('A')).toEqual([a])
  cache.store('B', [b], 40)
  expect(cache.values()[0]).toBe(b)
  expect(cache.bytes).toBe(40)
  expect(cache.hits).toBe(1)
  expect(cache.take('missing')).toBeUndefined()
})

test('all immutable content, undo/redo, font and resource revisions invalidate inactive pixels', () => {
  const cache = new PageResidencyCache<object>(100)
  const original = { nodes: {}, fonts: {} }
  let current: object = original
  for (const document of [original, { ...original, nodes: { edited: true } }, original,
    { ...original, fonts: { revised: true } }, { ...original, nodes: { image: 'new bytes' } }]) {
    cache.synchronize(current, 'session:1')
    cache.store('A', [{}], 40)
    const invalidated = cache.synchronize(document, 'session:1')
    expect(invalidated).toBe(document !== current)
    expect(cache.size).toBe(document === current ? 1 : 0)
    current = document
  }
  cache.store('A', [{}], 40)
  expect(cache.synchronize(current, 'session:2')).toBe(true)
  expect(cache.size).toBe(0)
  cache.store('A', [{}], 40)
  cache.synchronize(current, 'session:2/backend:cpu')
  expect(cache.bytes).toBe(0)
})

test('shared byte allowance, LRU page bound and oversized pages are enforced', () => {
  const cache = new PageResidencyCache<string>(100, 2)
  cache.store('A', ['a'], 40); cache.store('B', ['b'], 40); cache.store('C', ['c'], 40)
  expect(cache.take('A')).toBeUndefined()
  expect(cache.bytes).toBe(80)
  expect(cache.trim(45)).toBe(true)
  expect(cache.values()).toEqual(['c'])
  cache.store('huge', ['huge'], 101)
  expect(cache.values()).toEqual(['c'])
  cache.trim(0)
  expect(cache.bytes).toBe(0)
  expect(cache.size).toBe(0)
  for (let i = 0; i < 50; i++) cache.store(String(i), [String(i)], 1)
  expect(cache.size).toBe(2)
})

test('eviction and invalidation release resources, while activation transfers ownership', () => {
  const retired: string[] = [], cache = new PageResidencyCache<string>(10, 2, value => retired.push(value))
  cache.synchronize({}, 'scope')
  cache.store('A', ['a'], 8)
  expect(cache.take('A')).toEqual(['a'])
  expect(retired).toEqual([])
  cache.store('B', ['b'], 8); cache.store('C', ['c'], 8)
  expect(retired).toEqual(['b'])
  cache.clear()
  expect(retired).toEqual(['b', 'c'])
  cache.clear()
  expect(retired).toEqual(['b', 'c'])
})

test('active transfer is pinned outside LRU, shrinking and pressure evict only inactive entries', () => {
  const retired: object[] = [], cache = new PageResidencyCache<object>(100, 8, value => retired.push(value))
  const active = {}, b = {}, c = {}
  cache.store('A', [active], 30); expect(cache.take('A')).toEqual([active])
  cache.store('B', [b], 30); cache.store('C', [c], 30)
  expect(cache.configure(30, 1)).toBe(true)
  expect(retired).toEqual([b]); cache.trim(NaN)
  expect(retired).toEqual([b, c]); expect(retired).not.toContain(active)
  cache.clear(); expect(retired).toHaveLength(2)
})

test('resource identity transfers instead of double-retiring or double-counting shared values', () => {
  const retired: object[] = [], cache = new PageResidencyCache<object>(100, 8, value => retired.push(value), values => new Set(values).size * 10)
  const shared = {}, unique = {}
  cache.store('A', [shared, unique], 20); cache.store('B', [shared, shared], 20)
  expect(cache.bytes).toBe(10); expect(cache.size).toBe(1)
  expect(retired).toEqual([unique]); expect(cache.take('B')).toEqual([shared])
  cache.clear(); expect(retired).toEqual([unique])
})

test('invalid configuration cannot disable the bound', () => {
  for (const [limit, pages] of [[NaN, 3], [Infinity, 3], [10, -1], [10, 1.5]])
    expect(() => new PageResidencyCache(limit, pages)).toThrow()
})

test('selectBoundedPageResidents preserves displayed viewport and overview when historical zoom tiles exceed inactive budget', () => {
  const MiB = 1024 * 1024
  const makeTile = (gpuTile: number, overview = false) => ({
    gpuTile, width: 512, height: 512, bytes: new Uint8Array(0), overview,
  }) // 1 MiB per distinct gpuTile
  const displayed = Array.from({ length: 20 }, (_, i) => makeTile(i + 1))
  const overview = Array.from({ length: 6 }, (_, i) => makeTile(i + 101, true))
  const staleZoomHistory = Array.from({ length: 90 }, (_, i) => makeTile(i + 201))
  const candidates = [...displayed, ...overview, ...staleZoomHistory] // 116 MiB > 96 MiB balanced budget
  const limit = 96 * MiB
  const cache = new PageResidencyCache<(typeof candidates)[number]>(limit, 8, () => {}, estimatedTileResidencyBytes)
  const doc = {}
  cache.synchronize(doc, 'scope:1')
  // Unbounded admission rejects the entire outgoing page when history pushes total above 96 MiB.
  expect(cache.store('V20000', candidates, estimatedTileResidencyBytes(candidates))).toBe(false)
  expect(cache.size).toBe(0)

  const selected = selectBoundedPageResidents(
    candidates,
    [displayed, overview],
    cache.limit,
  )
  expect(estimatedTileResidencyBytes(selected)).toBe(96 * MiB)
  expect(displayed.every(tile => selected.includes(tile))).toBe(true)
  expect(overview.every(tile => selected.includes(tile))).toBe(true)
  // MRU tail of history is retained ahead of oldest stale entries; unvalidated objects outside candidates are ignored.
  expect(selected).toContain(staleZoomHistory.at(-1)!)
  expect(selected).not.toContain(staleZoomHistory[0])
  const foreign = makeTile(9999)
  expect(selectBoundedPageResidents(candidates, [[foreign]], cache.limit)).not.toContain(foreign)
  expect(cache.store('V20000', selected, estimatedTileResidencyBytes(selected))).toBe(true)
  expect(cache.take('V20000')).toEqual(selected)
})

test('selectBoundedPageResidents matches exact residency accounting with shared handles and scales linearly', () => {
  const sharedBuffers = Array.from({ length: 6 }, () => new ArrayBuffer(64))
  const sharedBitmaps = Array.from({ length: 4 }, () => ({}) as ImageBitmap)
  const mixed: ResidentTile[] = Array.from({ length: 48 }, (_, i) => ({
    bytes: i % 5 === 0 ? new Uint8Array(0) : new Uint8Array(sharedBuffers[i % sharedBuffers.length], 0, 32),
    linear: i % 4 === 0 ? new Float32Array(sharedBuffers[(i + 2) % sharedBuffers.length]) : undefined,
    width: i === 7 ? 64 : 4 + (i % 7),
    height: i === 7 ? 64 : 4,
    color: i % 3 === 0 ? {} : undefined,
    gpuTile: i % 3 === 0 ? i % 9 : undefined,
    bitmap: i % 3 === 1 ? sharedBitmaps[i % sharedBitmaps.length] : undefined,
  }))
  const groups = [mixed.slice(5, 12), [mixed[30], mixed[7], mixed[3]], mixed.slice(20, 26)]
  const referenceSelect = (candidates: readonly ResidentTile[], priorityGroups: readonly (readonly ResidentTile[])[], limit: number) => {
    const allowed = new Set(candidates)
    const all = [...allowed]
    if (estimatedTileResidencyBytes(all) <= limit) return all
    const ordered: ResidentTile[] = []
    const seen = new Set<ResidentTile>()
    const push = (tile: ResidentTile) => {
      if (allowed.has(tile) && !seen.has(tile)) {
        seen.add(tile)
        ordered.push(tile)
      }
    }
    for (const group of priorityGroups) for (const tile of group) push(tile)
    for (let i = all.length - 1; i >= 0; i--) push(all[i])
    const chosen: ResidentTile[] = []
    for (const tile of ordered) {
      if (estimatedTileResidencyBytes([...chosen, tile]) <= limit) chosen.push(tile)
    }
    return chosen
  }
  for (const limit of [0, 256, 1024, 4096, 16_384, 30_000, 100_000]) {
    const actual = selectBoundedPageResidents(mixed, groups, limit)
    if (limit <= 0) expect(actual).toEqual([])
    else {
      expect(actual).toEqual(referenceSelect(mixed, groups, limit))
      expect(estimatedTileResidencyBytes(actual)).toBeLessThanOrEqual(limit)
    }
  }

  // Linear scaling over 2,500 1-MiB GPU tiles exceeding the 96-MiB balanced budget.
  const MiB = 1024 * 1024
  const large = Array.from({ length: 2500 }, (_, i) => ({
    gpuTile: i + 1, width: 512, height: 512, bytes: new Uint8Array(0),
  }))
  const pinned = large.slice(0, 32)
  const selected = selectBoundedPageResidents(large, [pinned], 96 * MiB)
  expect(selected).toHaveLength(96)
  expect(estimatedTileResidencyBytes(selected)).toBe(96 * MiB)
  expect(selected.slice(0, 32)).toEqual(pinned)
  expect(selected[32]).toBe(large[2499])
})
