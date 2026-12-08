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
