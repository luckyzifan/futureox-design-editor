import { expect, test } from 'vitest'
import { estimatedTileResidencyBytes } from './page-memory-policy'
import { planTileAdmission, residentTiles, TileAdmissionBudgetError, TileAdmissionTracker,
  type AdmissionTile, type TileAdmissionOptions } from './tile-admission'

type TestTile = AdmissionTile & { serial: number }

test('incremental tracker matches fresh admission bytes, order, retirement and diagnostics across random sequences', () => {
  let seed = 0x7a31c9e5
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0x1_0000_0000
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]
  const buffers = Array.from({ length: 9 }, (_, i) => new ArrayBuffer(40 + i * 36))
  const bitmaps = Array.from({ length: 5 }, () => ({} as ImageBitmap))
  let serial = 0
  const makeTile = (key: string): TestTile => {
    const index = serial++
    return {
      key, serial: index,
      bytes: index % 6 === 0 ? new Uint8Array(0)
        : new Uint8Array(buffers[index % buffers.length], (index % 4) * 4, 8 + index % 3 * 8),
      linear: index % 5 === 0 ? new Float32Array(buffers[index % buffers.length]) : undefined,
      width: 3 + index % 7, height: 2 + index % 5,
      color: index % 3 === 0 ? {} : undefined,
      gpuTile: index % 4 === 0 ? index % 7 + 1 : undefined,
      bitmap: index % 4 === 1 ? bitmaps[index % bitmaps.length] : undefined,
    }
  }
  const initial = Array.from({ length: 36 }, (_, i) => makeTile(`initial-${i}`))
  let live = new Map(initial.map(tile => [tile.key, tile]))
  const all = [...initial]
  const tracker = new TileAdmissionTracker<TestTile>()
  let nested = 0, prefetches = 0, replacements = 0, evictions = 0, rejections = 0, refreshes = 0
  for (let step = 0; step < 420; step++) {
    const roll = random()
    if (roll < 0.12 && live.size) {
      const tile = pick([...live.values()])
      if (random() < 0.5) { tile.bytes = new Uint8Array(0); tile.linear = undefined }
      else if (random() < 0.5) { tile.gpuTile = tile.gpuTile === undefined ? 11 : undefined; tile.bitmap = undefined }
      else { tile.width = 5 + (step % 4); tile.color = tile.color ? undefined : {} }
      tracker.refresh(tile); refreshes++
    } else if (roll < 0.2) live = new Map(live)
    const replaceKey = live.size && random() < 0.3 ? pick([...live.keys()]) : undefined
    const incoming = makeTile(replaceKey ?? `incoming-${step}`)
    if (replaceKey !== undefined) replacements++
    if (random() < 0.28) { incoming.prefetch = true; prefetches++ }
    all.push(incoming)
    const used = new Set<TestTile>()
    const usedRoll = random()
    if (usedRoll < 0.2) for (const tile of live.values()) used.add(tile)
    else if (usedRoll < 0.85) for (const tile of live.values()) if (random() < 0.35) used.add(tile)
    if (random() < 0.25) used.add(pick(all))
    const held: TestTile[] = []
    const heldCount = Math.floor(random() * 7)
    for (let i = 0; i < heldCount; i++) held.push(random() < 0.6 ? pick([...live.values(), ...all]) : pick(all))
    if (held.length && random() < 0.4) held.push(held[0])
    const pinnedKeys = new Set<string>()
    for (const key of [...live.keys(), incoming.key]) if (random() < 0.22) pinnedKeys.add(key)
    const pinned = (key: string) => pinnedKeys.has(key) || key.endsWith('7')
    const budgetRoll = random()
    const budget = budgetRoll < 0.12 ? pick([NaN, -1, Infinity, 0])
      : budgetRoll < 0.35 ? Math.floor(80 + random() * 500)
      : 1_000_000
    const options: TileAdmissionOptions<TestTile> = { budget, reserveBytes: random() < 0.3 ? 123 : 0,
      used, held, pinned }
    const before = [...live]
    let baseline: ReturnType<typeof planTileAdmission<TestTile>> | undefined
    let baselineError: unknown
    try { baseline = planTileAdmission(live, incoming, options) }
    catch (error) { baselineError = error }
    expect([...live]).toEqual(before)
    let tracked: ReturnType<typeof planTileAdmission<TestTile>> | undefined
    let trackedError: unknown
    try { tracked = planTileAdmission(live, incoming, { ...options, tracker }) }
    catch (error) { trackedError = error }
    expect([...live]).toEqual(before)
    if (baselineError !== undefined) {
      expect(trackedError).toBeInstanceOf(TileAdmissionBudgetError)
      expect(baselineError).toBeInstanceOf(TileAdmissionBudgetError)
      expect((trackedError as TileAdmissionBudgetError).diagnostic)
        .toEqual((baselineError as TileAdmissionBudgetError).diagnostic)
      rejections++
      continue
    }
    expect(trackedError).toBeUndefined()
    const planned = tracked!
    const expected = baseline!
    expect([...planned.map]).toEqual([...expected.map])
    expect([...planned.retired]).toEqual([...expected.retired])
    expect(planned.held).toEqual(expected.held)
    expect(planned.bytes).toBe(expected.bytes)
    expect(planned.diagnostic).toEqual(expected.diagnostic)
    expect(tracker.bytes).toBe(planned.bytes)
    expect(planned.bytes).toBe(estimatedTileResidencyBytes([...planned.map.values(), ...planned.held]))
    if (planned.retired.size) evictions++
    if (planned.retired.size > 0) nested++
    const active = [...planned.map.values(), ...planned.held]
    const extrasA = Array.from({ length: 1 + Math.floor(random() * 5) },
      () => random() < 0.4 && active.length ? pick(active) : pick(all))
    const extrasB = Array.from({ length: 1 + Math.floor(random() * 5) },
      () => random() < 0.4 ? pick(extrasA) : random() < 0.3 && active.length ? pick(active) : pick(all))
    expect(tracker.bytesWith(extrasA, extrasB)).toBe(estimatedTileResidencyBytes([
      ...planned.map.values(), ...planned.held, ...extrasA, ...extrasB,
    ]))
    expect(tracker.bytesWith(planned.map.values())).toBe(planned.bytes)
    live = planned.map
  }
  expect(prefetches).toBeGreaterThan(0)
  expect(replacements).toBeGreaterThan(0)
  expect(refreshes).toBeGreaterThan(0)
  expect(evictions).toBeGreaterThan(0)
  expect(rejections).toBeGreaterThan(0)
  expect(nested).toBeGreaterThan(0)
})

test('budget rejection rolls back tracked admission and preserves exact diagnostics and live ownership', () => {
  const buffer = new ArrayBuffer(4096)
  const bitmap = {} as ImageBitmap
  const make = (index: number): TestTile => ({
    key: `hot-${index}`, serial: index,
    bytes: new Uint8Array(buffer, index * 8, 64),
    width: 16, height: 16,
    gpuTile: index % 2 ? index + 1 : undefined,
    bitmap: index % 2 ? undefined : bitmap,
    color: index % 3 === 0 ? {} : undefined,
  })
  const old = Array.from({ length: 9 }, (_, i) => make(i))
  const live = new Map(old.map(tile => [tile.key, tile]))
  const incoming = { ...make(9), key: 'incoming', gpuTile: 99, bitmap: undefined, bytes: new Uint8Array(buffer, 0, 128) }
  const used = new Set(old.slice(0, 4))
  const aliases = [
    { ...make(10), key: 'held-a', serial: 20 },
    { ...make(11), key: 'held-b', serial: 21, gpuTile: 99, bitmap: undefined },
    { ...make(12), key: 'held-c', serial: 22, gpuTile: undefined, bitmap },
  ]
  const held = [...aliases, aliases[0], old[2], ...old.slice(7), aliases[2]]
  const expectedHeld = [...new Set(held)].filter(tile => live.get(tile.key) !== tile)
  const options: TileAdmissionOptions<TestTile> = {
    budget: 1000, reserveBytes: 77, used, held, pinned: () => true,
  }
  const untracked = (() => {
    try { planTileAdmission(live, incoming, options); return undefined }
    catch (error) { return error }
  })()
  expect(untracked).toBeInstanceOf(TileAdmissionBudgetError)
  const tracker = new TileAdmissionTracker<TestTile>()
  let trackedError: unknown
  try { planTileAdmission(live, incoming, { ...options, tracker }) }
  catch (error) { trackedError = error }
  expect(trackedError).toBeInstanceOf(TileAdmissionBudgetError)
  const diagnostic = (trackedError as TileAdmissionBudgetError).diagnostic
  expect(diagnostic).toEqual((untracked as TileAdmissionBudgetError).diagnostic)
  expect(diagnostic).toEqual({
    proposedBytes: estimatedTileResidencyBytes([...live.values(), incoming, ...expectedHeld]),
    budgetBytes: 1000, heldCount: expectedHeld.length, usedCount: 4, pinnedCount: 10,
    incomingBytes: estimatedTileResidencyBytes([incoming]), reserveBytes: 77,
  })
  expect([...live]).toEqual(old.map(tile => [tile.key, tile]))
  const recovered = planTileAdmission(live, incoming, { ...options, budget: 1_000_000, tracker })
  const expected = planTileAdmission(live, incoming, { ...options, budget: 1_000_000 })
  expect([...recovered.map]).toEqual([...expected.map])
  expect(recovered.diagnostic).toEqual(expected.diagnostic)
  expect([...live]).toEqual(old.map(tile => [tile.key, tile]))
  expect(tracker.bytesWith([incoming])).toBe(estimatedTileResidencyBytes([
    ...recovered.map.values(), ...recovered.held, incoming,
  ]))
})

test('prefetch, LRU touch, replacement and held alias order match the non-incremental path', () => {
  const make = (key: string, gpuTile: number, width = 8): TestTile =>
    ({ key, serial: gpuTile, bytes: new Uint8Array(0), gpuTile, width, height: 8 })
  const a = make('a', 1), b = make('b', 2), c = make('c', 3), d = make('d', 4)
  const live = new Map([[a.key, a], [b.key, b], [c.key, c], [d.key, d]])
  const tracker = new TileAdmissionTracker<TestTile>()
  const incoming = { ...make('x', 5), prefetch: true as const }
  const options: TileAdmissionOptions<TestTile> = {
    budget: 1_000_000, used: new Set([a, c]), held: [a, a, b], pinned: () => false,
  }
  const expected = planTileAdmission(live, incoming, options)
  const actual = planTileAdmission(live, incoming, { ...options, tracker })
  expect([...actual.map.keys()]).toEqual(['x', 'b', 'd', 'a', 'c'])
  expect([...actual.map]).toEqual([...expected.map])
  expect(actual.held).toEqual(expected.held)
  expect(actual.bytes).toBe(expected.bytes)
  const replacement = make('a', 6, 12)
  const expectedNext = planTileAdmission(actual.map, replacement, { ...options, used: new Set([b, c]), held: [a] })
  const actualNext = planTileAdmission(actual.map, replacement, {
    ...options, used: new Set([b, c]), held: [a], tracker,
  })
  expect([...actualNext.map]).toEqual([...expectedNext.map])
  expect([...actualNext.map.keys()]).toEqual(['x', 'd', 'b', 'c', 'a'])
  expect([...actualNext.retired]).toEqual([...expectedNext.retired])
  expect(actualNext.held).toEqual([a])
  expect(actualNext.diagnostic).toEqual(expectedNext.diagnostic)
  expect([...residentTiles(actualNext.map.values(), actualNext.held, [a])]).toEqual([
    ...actualNext.map.values(), ...actualNext.held, a,
  ])
})

test('tracker refresh and map replacement keep accounting in sync after in-place tile mutation', () => {
  const buffer = new ArrayBuffer(512)
  const bitmap = {} as ImageBitmap
  const a: TestTile = { key: 'a', serial: 1, bytes: new Uint8Array(buffer, 0, 64), bitmap, width: 10, height: 6 }
  const b: TestTile = { key: 'b', serial: 2, bytes: new Uint8Array(buffer, 64, 64), gpuTile: 3, width: 10, height: 6 }
  const live = new Map([[a.key, a], [b.key, b]])
  const tracker = new TileAdmissionTracker<TestTile>()
  const options: TileAdmissionOptions<TestTile> = { budget: 1_000_000, used: new Set(), held: [], pinned: () => false }
  const first = planTileAdmission(live, { ...a, key: 'c', serial: 3 }, { ...options, tracker })
  expect(tracker.bytes).toBe(estimatedTileResidencyBytes([...first.map.values(), ...first.held]))
  a.bytes = new Uint8Array(0); a.bitmap = undefined; a.gpuTile = undefined; a.width = 20
  expect(tracker.bytes).not.toBe(estimatedTileResidencyBytes([...first.map.values(), ...first.held]))
  tracker.refresh(a)
  expect(tracker.bytes).toBe(estimatedTileResidencyBytes([...first.map.values(), ...first.held]))
  const source = new Map(first.map)
  const incoming = { ...b, key: 'd', serial: 4 }
  const expected = planTileAdmission(source, incoming, options)
  const actual = planTileAdmission(source, incoming, { ...options, tracker })
  expect([...actual.map]).toEqual([...expected.map])
  expect(actual.bytes).toBe(expected.bytes)
  expect(actual.diagnostic).toEqual(expected.diagnostic)
  expect(tracker.bytesWith([a])).toBe(estimatedTileResidencyBytes([...actual.map.values(), ...actual.held, a]))
})

test('alias plans keep history and inactive page accounting valid until reset or a canonical delivery', () => {
  const make = (key: string) => ({ key, width: 3, height: 4, bytes: new Uint8Array(12) })
  const tile = make('a'), old = make('x'), next = make('x'), extra = make('z')
  const aliasMap = new Map([['a', tile], ['alias', tile], ['x', old], ['z', extra]])
  const tracker = new TileAdmissionTracker<typeof tile>()
  const options = { budget: 4096, used: new Set<typeof tile>(), held: [old], pinned: () => false }
  const control = planTileAdmission(aliasMap, next, options)
  const plan = planTileAdmission(aliasMap, next, { ...options, tracker })
  expect(plan).toEqual(control)
  expect(tracker.bytes).toBe(plan.bytes)
  tile.bytes = new Uint8Array(0)
  tracker.refresh(tile)
  expect(tracker.bytesWith([extra, old], [tile])).toBe(
    estimatedTileResidencyBytes([...control.map.values(), ...control.held, extra]))
  const canonical = planTileAdmission(new Map([['a', tile]]), next, { ...options, tracker })
  expect(tracker.bytesWith([tile])).toBe(canonical.bytes)
  tracker.reset()
  expect(tracker.bytes).toBe(0)
  expect(tracker.bytesWith([])).toBe(0)
  expect(tracker.bytesWith([tile])).toBe(estimatedTileResidencyBytes([tile]))
})

test('tracker touch keeps tracked residency ledger alive across LRU reorders with exact parity', () => {
  const shared = new ArrayBuffer(2048)
  const make = (index: number): TestTile => ({
    key: `tile-${index}`, serial: index,
    bytes: new Uint8Array(shared, (index % 4) * 16, 64),
    gpuTile: index % 5 === 0 ? 100 + (index % 3) : 200 + index,
    width: 16 + (index % 4) * 4, height: 16,
  })
  const initial = Array.from({ length: 24 }, (_, i) => make(i))
  let live = new Map(initial.map(tile => [tile.key, tile]))
  const tracker = new TileAdmissionTracker<TestTile>()
  const heldAlias = { ...make(30), key: 'held-alias', gpuTile: 100, width: 32 }
  const opts = (used: Set<TestTile>): TileAdmissionOptions<TestTile> => ({
    budget: 1_000_000, used, held: [heldAlias], pinned: () => false,
  })
  // Warm tracker into tracked mode (2 deliveries on >=16 tiles).
  live = planTileAdmission(live, make(24), { ...opts(new Set()), tracker }).map
  live = planTileAdmission(live, make(25), { ...opts(new Set()), tracker }).map
  // External LRU touch by key (simulates ProgressiveSurface resident touch during pan).
  const touchedKeys = ['tile-0', 'tile-5', 'tile-10']
  const prev = live, reordered = new Map(prev)
  for (const key of touchedKeys) {
    const value = reordered.get(key)!
    reordered.delete(key); reordered.set(key, value)
  }
  tracker.touch(prev, reordered, touchedKeys)
  expect(tracker.bytes).toBe(estimatedTileResidencyBytes([...reordered.values(), heldAlias]))
  // Subsequent delivery must match fresh untracked admission in exact order, bytes, and diagnostics.
  const used = new Set([reordered.get('tile-2')!, reordered.get('tile-15')!])
  const incoming = make(26)
  const baseline = planTileAdmission(reordered, incoming, opts(used))
  const tracked = planTileAdmission(reordered, incoming, { ...opts(used), tracker })
  expect([...tracked.map]).toEqual([...baseline.map])
  expect(tracked.bytes).toBe(baseline.bytes)
  expect(tracked.diagnostic).toEqual(baseline.diagnostic)
  // Relative-order touch (simulates touchCompositeContributors).
  const compositeUsed = new Set([tracked.map.get('tile-12')!, tracked.map.get('tile-1')!])
  const nextRel = new Map(tracked.map)
  for (const [k, v] of tracked.map) if (compositeUsed.has(v)) { nextRel.delete(k); nextRel.set(k, v) }
  tracker.touch(tracked.map, nextRel, compositeUsed, true)
  const baseline2 = planTileAdmission(nextRel, make(27), opts(new Set()))
  const tracked2 = planTileAdmission(nextRel, make(27), { ...opts(new Set()), tracker })
  expect([...tracked2.map]).toEqual([...baseline2.map])
  expect(tracked2.bytes).toBe(baseline2.bytes)
  // Structural mismatch fails closed without throwing.
  const mismatched = new Map(tracked2.map); mismatched.delete('tile-0')
  tracker.touch(tracked2.map, mismatched, ['tile-0'])
  expect(tracker.bytes).toBe(0)
})
