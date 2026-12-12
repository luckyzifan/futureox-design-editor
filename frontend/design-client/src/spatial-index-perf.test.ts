import { expect, test } from 'vitest'
import { SpatialIndex } from './geometry'

test('SpatialIndex copy-on-write delta overlay and compaction stay bit-identical to cold rebuilds', () => {
  type Item = { id: string; bounds: { x: number; y: number; width: number; height: number } }
  const entries: Item[] = Array.from({ length: 200 }, (_, i) => ({
    id: `n-${i}`,
    bounds: { x: (i % 20) * 180, y: Math.floor(i / 20) * 180, width: 90, height: 90 },
  }))
  let index = new SpatialIndex(entries)
  let current = [...entries]

  // Simulate 25 incremental drag frames (> MAX_OVERLAY_DEPTH = 16 to trigger compaction)
  // moving a single entry across cell boundaries while checking exact parity with cold index.
  for (let step = 1; step <= 25; step++) {
    const oldEntry = current[42]
    const moved: Item = {
      id: oldEntry.id,
      bounds: { x: step * 110, y: step * 75, width: 90, height: 90 },
    }
    const next = [...current]
    next[42] = moved
    index = new SpatialIndex(next, index, { removed: [oldEntry], added: [moved] })
    current = next

    const cold = new SpatialIndex(current)
    for (const q of [
      { x: step * 110, y: step * 75, width: 100, height: 100 },
      { x: 0, y: 0, width: 600, height: 600 },
      { x: 1000, y: 500, width: 800, height: 800 },
    ]) {
      expect(index.query(q).map(e => e.id)).toEqual(cold.query(q).map(e => e.id))
    }
  }
})

test('SpatialIndex 5,000-node incremental updates stay sub-linear and localized queries never scan O(N) results', () => {
  type Item = { id: string; bounds: { x: number; y: number; width: number; height: number } }
  const count = 5_000
  const entries: Item[] = Array.from({ length: count }, (_, i) => ({
    id: `grid-${i}`,
    bounds: { x: (i % 100) * 200, y: Math.floor(i / 100) * 200, width: 80, height: 80 },
  }))
  let index = new SpatialIndex(entries)
  let current = [...entries]

  // Localized viewport query must return only the ~4 matching neighbors, never the 5,000-node set
  const localHits = index.query({ x: 995, y: 995, width: 220, height: 220 })
  expect(localHits.length).toBeGreaterThanOrEqual(1)
  expect(localHits.length).toBeLessThanOrEqual(9)

  // Compare 24 incremental single-node drag updates against 24 cold rebuilds (with JIT warmup)
  new SpatialIndex(current)
  index = new SpatialIndex(current, index, { removed: [current[0]], added: [current[0]] })

  const steps = 24
  const tCold0 = performance.now()
  for (let step = 0; step < steps; step++) {
    new SpatialIndex(current)
  }
  const coldMs = performance.now() - tCold0

  const tDelta0 = performance.now()
  for (let step = 1; step <= steps; step++) {
    const oldEntry = current[2500]
    const moved: Item = { id: oldEntry.id, bounds: { x: 10_000 + step * 5, y: 5_000 + step * 5, width: 80, height: 80 } }
    const next = [...current]
    next[2500] = moved
    index = new SpatialIndex(next, index, { removed: [oldEntry], added: [moved] })
    current = next
  }
  const deltaMs = performance.now() - tDelta0

  // Incremental delta overlay must be strictly sub-linear: < 35% of cold O(N)
  // rebuilds is a load-invariant ratio (both timings inflate together under CPU
  // contention). The 250ms absolute is only a catastrophe backstop, not a jitter
  // gate. The old gate allowed delta < max(cold*0.9, 50), which passed a 50ms
  // delta even when cold was ~1ms.
  expect(deltaMs).toBeLessThan(coldMs * 0.35)
  expect(deltaMs).toBeLessThan(250)
  expect(index.query({ x: 10_115, y: 5_115, width: 90, height: 90 }).some(e => e.id === 'grid-2500')).toBe(true)
})
