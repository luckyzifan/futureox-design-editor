import { expect, test, vi } from 'vitest'
import { PageResidencyCache, prioritizePageResidents, selectBoundedPageResidents, type PageResidentCandidate } from './page-residency-cache'
import { BitmapRetirement } from './bitmap-retirement'
import { estimatedTileResidencyBytes, PAGE_MEMORY_POLICIES, type ResidentTile } from './page-memory-policy'
import { Editor } from '../engine'
import { blank } from '../model'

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

test('mixed cold/warm page switches bound eviction and reject oversized replacements', () => {
  const cheap = (gpuTile: number): ResidentTile => ({ gpuTile, width: 4, height: 4, bytes: new Uint8Array(0) })
  const shared = cheap(1), uniqueA = cheap(2), uniqueB = cheap(3), oversized = { ...cheap(4), width: 16, height: 16 }
  const retired: ResidentTile[] = []
  const cache = new PageResidencyCache<ResidentTile>(128, 2, value => retired.push(value), estimatedTileResidencyBytes)
  cache.synchronize({}, 'scope')
  expect(cache.store('A', [shared, uniqueA], 128)).toBe(true)
  expect(cache.take('A')).toEqual([shared, uniqueA])
  expect(cache.store('A', [shared, uniqueA], 128)).toBe(true)
  expect(cache.take('missing')).toBeUndefined()
  expect(cache.store('B', [shared], 64)).toBe(true)
  expect(retired).toEqual([uniqueA])
  expect(cache.bytes).toBe(64)
  expect(cache.store('huge', [oversized], 0)).toBe(false)
  expect(cache.values()).toEqual([shared])
  expect(cache.store('C', [uniqueB], 64)).toBe(true)
  expect(cache.size).toBe(2)
  expect(cache.bytes).toBe(128)
  expect(cache.trim(64)).toBe(true)
  expect(cache.values()).toEqual([uniqueB])
  expect(retired).toEqual([uniqueA, shared])
  expect(cache.bytes).toBe(estimatedTileResidencyBytes(cache.values()))
  expect(cache.hits).toBe(1)
  expect(cache.misses).toBe(1)
  expect(cache.evictions).toBe(1)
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
  // Priority-trimmed store retains the leading prefix up to 96 MiB instead of rejecting the entire page.
  expect(cache.store('V20000', candidates, estimatedTileResidencyBytes(candidates))).toBe(true)
  expect(cache.size).toBe(1)
  expect(cache.bytes).toBe(96 * MiB)
  expect(cache.take('V20000', false)).toHaveLength(96)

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

test('prioritizePageResidents + PageResidencyCache trim >96 MiB multi-zoom history by strict priority, retire bitmaps once, and hit on A → B → A', () => {
  const MiB = 1024 * 1024
  const limit = PAGE_MEMORY_POLICIES.balanced.inactiveBytes // 96 MiB
  const makeBitmap = () => ({ close: vi.fn() }) as unknown as ImageBitmap
  const sharedBitmap = makeBitmap()
  let nextGpuTile = 1
  const makeTile = (
    key: string,
    x: number,
    y: number,
    zoom: number,
    extra: Partial<PageResidentCandidate> = {},
  ): PageResidentCandidate => ({
    key,
    x,
    y,
    width: 512,
    height: 512,
    zoom,
    gpuTile: nextGpuTile++,
    bytes: new Uint8Array(0),
    bitmap: makeBitmap(),
    ...extra,
  }) // 1 MiB per distinct gpuTile

  // Outgoing viewport at panoramic zoom = 0.2 (world viewport [0,0,6400,4100], renderScale = 0.4 at DPR=2)
  const scale = 0.4
  const viewport = { x: 0, y: 0, width: 6400, height: 4100 }

  // 1) Historical high-zoom tiles rendered earlier (70 MiB across zoom=2 and zoom=8)
  const oldZoom2 = Array.from({ length: 35 }, (_, i) => makeTile(`z2:${i}`, i * 512, 0, 2))
  const oldZoom8 = Array.from({ length: 35 }, (_, i) => makeTile(`z8:${i}`, i * 512, 0, 8))
  // Give one stale tile a shared bitmap also used by a displayed tile to verify safe non-closure.
  oldZoom2[0].bitmap = sharedBitmap

  // 2) Coarse / overview fallback tiles (8 overview + 6 coarse LOD = 14 MiB)
  const overviewTiles = Array.from({ length: 8 }, (_, i) =>
    makeTile(`ov:${i}`, i * 512, 0, 0.1, { overview: true }))
  const coarseTiles = Array.from({ length: 6 }, (_, i) =>
    makeTile(`lod:${i}`, i * 512, 0, 0.2, { lod: true }))

  // 3) Same-zoom near-viewport prefetch ring tiles (16 MiB: 8 closer ring-1 along x=2600, 8 farther ring-2 along x=3112)
  const farRing = Array.from({ length: 8 }, (_, i) =>
    makeTile(`rim2:${i}`, 3112, i * 160, scale, { prefetch: true }))
  const nearRing = Array.from({ length: 8 }, (_, i) =>
    makeTile(`rim1:${i}`, 2600, i * 160, scale, { prefetch: true }))

  // 4) Currently displayed visible frame residents at scale=0.4 (20 MiB)
  const displayed = Array.from({ length: 20 }, (_, i) =>
    makeTile(`disp:${i}`, (i % 5) * 512, Math.floor(i / 5) * 512, scale))
  displayed[0].bitmap = sharedBitmap

  // Also include a transient viewportPreview tile (should be lowest priority)
  const previewTile = makeTile('vp-preview', 0, 0, scale, { viewportPreview: true })

  // Deliberately place displayed/nearRing earlier in insertion order and stale zooms last (MRU)
  // to prove visual priority beats raw insertion order. Total = 20 + 16 + 14 + 70 + 1 = 121 MiB > 96 MiB.
  const rawTileRef = [
    ...displayed,
    ...farRing,
    ...nearRing,
    ...overviewTiles,
    ...coarseTiles,
    previewTile,
    ...oldZoom2,
    ...oldZoom8,
  ]
  expect(estimatedTileResidencyBytes(rawTileRef)).toBe(121 * MiB)

  const bitmapRetirement = new BitmapRetirement()
  const activeSurvivors: PageResidentCandidate[] = []
  const cache = new PageResidencyCache<PageResidentCandidate>(
    limit,
    PAGE_MEMORY_POLICIES.balanced.maxPages,
    tile => bitmapRetirement.retire([tile], [...activeSurvivors, ...cache.values()]),
    estimatedTileResidencyBytes,
  )
  const doc = { id: 'doc-1506' }
  cache.synchronize(doc, 'scope:webgpu')

  // Order candidates by priority (pass Infinity first so PageResidencyCache.store itself also proves greedy trimming)
  const prioritizedAll = prioritizePageResidents({
    candidates: rawTileRef,
    displayed,
    viewport,
    scale,
    byteLimit: Number.MAX_SAFE_INTEGER,
  })
  // Tier 1: displayed -> Tier 2: same-zoom onscreen/nearRing before farRing -> Tier 3: overview + coarse -> Tier 4: MRU stale zooms
  expect(prioritizedAll.slice(0, 20)).toEqual(displayed)
  expect(prioritizedAll.slice(20, 28)).toEqual(nearRing)
  expect(prioritizedAll.slice(28, 36)).toEqual(farRing)
  expect(prioritizedAll.slice(36, 44)).toEqual(overviewTiles)
  expect(prioritizedAll.slice(44, 50).every(tile => coarseTiles.includes(tile))).toBe(true)

  // Switch A -> B: store prioritized list (> 96 MiB) into PageResidencyCache
  expect(cache.store('page-A', prioritizedAll, estimatedTileResidencyBytes(prioritizedAll))).toBe(true)
  expect(cache.bytes).toBe(96 * MiB)

  // Page B stores a lightweight 4 MiB viewport; multi-page budget evicts oldest if total > 96 MiB,
  // or with 92 MiB on A + 4 MiB on B fits both pages simultaneously!
  const boundedA = prioritizePageResidents({
    candidates: rawTileRef,
    displayed,
    viewport,
    scale,
    byteLimit: 92 * MiB,
  })
  expect(cache.store('page-A', boundedA, estimatedTileResidencyBytes(boundedA))).toBe(true)
  const pageBTiles = Array.from({ length: 4 }, (_, i) => makeTile(`b:${i}`, i * 512, 0, 1))
  expect(cache.store('page-B', pageBTiles, estimatedTileResidencyBytes(pageBTiles))).toBe(true)
  expect(cache.size).toBe(2)
  expect(cache.bytes).toBe(96 * MiB)

  // Switch B -> A: take('page-A') hits immediately!
  const restoredA = cache.take('page-A')
  expect(restoredA).toBeDefined()
  expect(cache.hits).toBe(1)
  expect(displayed.every(tile => restoredA!.includes(tile))).toBe(true)
  expect(nearRing.every(tile => restoredA!.includes(tile))).toBe(true)
  expect(farRing.every(tile => restoredA!.includes(tile))).toBe(true)
  expect(overviewTiles.every(tile => restoredA!.includes(tile))).toBe(true)
  expect(coarseTiles.every(tile => restoredA!.includes(tile))).toBe(true)

  // Oldest zoom=2 history tiles were trimmed and retired; sharedBitmap stayed open because displayed[0] still owns it!
  expect(restoredA).not.toContain(oldZoom2[0])
  expect(restoredA).not.toContain(oldZoom2[1])
  expect((oldZoom2[1].bitmap as undefined)).toBeUndefined()
  expect((sharedBitmap.close as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled()
})

test('Editor.switchPage maintains per-page independent view cameras (pageViews) and resets on new document load', () => {
  const docA = blank('Doc A')
  const pageB = blank('Page B').pages[0]
  const pageC = blank('Page C').pages[0]
  docA.pages.push(pageB, pageC)
  const pageAId = docA.pages[0].id

  const editor = new Editor(docA)
  try {
    const initialRevision = editor.state.version
    const initialSession = editor.sessionGeneration
    const snapshotBefore = editor.snapshot().doc

    // Pan & zoom Page A to panoramic 0.19x
    const viewA = { x: -1240.5, y: 310.25, zoom: 0.19 }
    editor.set({ view: viewA })
    expect(editor.state.view).toEqual(viewA)
    expect(editor.pageView(pageAId)).toEqual(viewA)

    // Switch A -> B (first visit to B): does NOT inherit A's 0.19x panoramic camera!
    expect(editor.pageView(pageB.id)).toBeUndefined()
    expect(editor.switchPage(pageB.id)).toBe(true)
    expect(editor.state.page).toBe(pageB.id)
    expect(editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })

    // Zoom Page B to 16x detail
    const viewB = { x: -8400, y: -4200, zoom: 16 }
    editor.set({ view: viewB })

    // Switch B -> C (first visit to C): default camera { x: 40, y: 40, zoom: 1 }
    expect(editor.switchPage(pageC.id)).toBe(true)
    expect(editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })

    // Switch C -> A -> B: each page restores its exact independent camera!
    expect(editor.switchPage(pageAId)).toBe(true)
    expect(editor.state.view).toEqual(viewA)
    expect(editor.switchPage(pageB.id)).toBe(true)
    expect(editor.state.view).toEqual(viewB)

    // Document witness, revision, session, and undo/redo history remain untouched!
    expect(editor.snapshot().doc).toBe(snapshotBefore)
    expect(editor.state.version).toBe(initialRevision)
    expect(editor.sessionGeneration).toBe(initialSession)
    expect(editor.canUndo).toBe(false)
    expect(editor.canRedo).toBe(false)

    // Scales beyond 64 pages in a session without evicting Page A's camera
    const manyDoc = blank('Many Pages')
    for (let i = 1; i < 80; i++) {
      const p = blank(`P${i}`).pages[0]
      manyDoc.pages.push(p)
    }
    expect(editor.load(manyDoc)).toBe(true)
    // Loading a different document resets previous document's pageViews
    expect(editor.pageView(pageAId)).toBeUndefined()
    const firstMany = manyDoc.pages[0].id
    editor.set({ view: { x: -500, y: -600, zoom: 0.25 } })
    for (let i = 1; i < 80; i++) {
      expect(editor.switchPage(manyDoc.pages[i].id)).toBe(true)
      editor.set({ view: { x: i * 10, y: i * 5, zoom: 1 + (i % 4) } })
    }
    expect(editor.switchPage(firstMany)).toBe(true)
    expect(editor.state.view).toEqual({ x: -500, y: -600, zoom: 0.25 })
    expect(editor.switchPage(manyDoc.pages[42].id)).toBe(true)
    expect(editor.state.view).toEqual({ x: 420, y: 210, zoom: 1 + (42 % 4) })

    // Reloading the same document ID without preserveView resets session pageViews
    expect(editor.load(manyDoc, false)).toBe(true)
    expect(editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })
    expect(editor.switchPage(manyDoc.pages[42].id)).toBe(true)
    expect(editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })
  } finally {
    editor.dispose()
  }
})
