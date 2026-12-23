import { expect, test } from 'vitest'
import { sortTilesByDistance, tilesCoverBounds, type RasterTile } from './tile-cache'
import { prioritizeTileFill, type TileFocusPoint, type ViewportRect } from './tile-scheduler'
import { tileLocalPrepareViewport, tilePrepareViewport } from './tile-prepare-viewport'
import type { Rect } from './gpu/types'
import {
  coveredSourceDetail, retainedZoomOut, sourceTileBringsDetail,
} from './source-viewport-plan'
import { tileIntersectsView } from './tile-preview'
import type { CanvasCamera } from '../canvas-camera'
import { planTilesAligned, planTilesWithPrefetchRim } from './tile-plan-aligned'
import { scheduleZoomRefine, type RefineFacts, type RefineHooks } from './zoom-refine-schedule'

function legacySortTilesByDistance<T>(tiles: readonly T[], distance: (tile: T) => number): T[] {
  return tiles.map((tile, index) => ({ tile, index, distance: distance(tile) }))
    .sort((a, b) => a.distance - b.distance || a.index - b.index)
    .map(entry => entry.tile)
}

test('distance sorting matches the legacy wrapper comparator for ties, infinities and NaN', () => {
  const sets: number[][] = [
    [], [5], [1, 1, 1], [3, 1, 2, 1],
    [Number.NaN, 2, Number.NaN, 1, Number.NaN],
    [Infinity, 2, -Infinity, Infinity, -Infinity],
    [0, -0, 0, -0], Array.from({ length: 24 }, (_, i) => (i * 7) % 11),
  ]
  let seed = 0x9e3779b9
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  }
  for (let round = 0; round < 30; round++) {
    const values = Array.from({ length: 1 + Math.floor(random() * 40) }, () => {
      const pick = random()
      if (pick < 0.08) return Number.NaN
      if (pick < 0.12) return Infinity
      if (pick < 0.16) return -Infinity
      return Math.round((random() - 0.5) * 80)
    })
    sets.push(values)
  }
  for (const distances of sets) {
    const tiles = distances.map((distance, index) => ({ id: index, distance }))
    const actualCalls: number[] = []
    const legacyCalls: number[] = []
    const actual = sortTilesByDistance(tiles, tile => {
      actualCalls.push(tile.id)
      return tile.distance
    })
    const expected = legacySortTilesByDistance(tiles, tile => {
      legacyCalls.push(tile.id)
      return tile.distance
    })
    expect(actualCalls).toEqual(legacyCalls)
    expect(actual.length).toBe(expected.length)
    for (let index = 0; index < expected.length; index++) expect(actual[index]).toBe(expected[index])
  }
})

function legacyPrioritizeTileFill(
  tiles: RasterTile[],
  viewport: ViewportRect,
  focus?: TileFocusPoint,
) {
  const centerX = focus && Number.isFinite(focus.x)
    ? Math.max(viewport.x, Math.min(viewport.x + viewport.width, focus.x))
    : viewport.x + viewport.width / 2
  const centerY = focus && Number.isFinite(focus.y)
    ? Math.max(viewport.y, Math.min(viewport.y + viewport.height, focus.y))
    : viewport.y + viewport.height / 2
  const visibleDistance = new Float64Array(tiles.length)
  const prefetchDistance = new Float64Array(tiles.length)
  const visibleOrder: number[] = []
  const prefetchOrder: number[] = []
  const tileOverlaps = (tile: RasterTile) => {
    const scale = tile.zoom
    const left = viewport.x * scale
    const top = viewport.y * scale
    const right = left + viewport.width * scale
    const bottom = top + viewport.height * scale
    const x = tile.x + 1 - (tile.phaseX || 0)
    const y = tile.y + 1 - (tile.phaseY || 0)
    return x < right && x + tile.width - 2 > left && y < bottom && y + tile.height - 2 > top
  }
  const viewportDistance = (tile: RasterTile) => {
    const scale = tile.zoom
    const left = (tile.x + 1 - (tile.phaseX || 0)) / scale
    const top = (tile.y + 1 - (tile.phaseY || 0)) / scale
    const right = left + (tile.width - 2) / scale
    const bottom = top + (tile.height - 2) / scale
    return Math.hypot(
      Math.max(viewport.x - right, left - viewport.x - viewport.width, 0),
      Math.max(viewport.y - bottom, top - viewport.y - viewport.height, 0),
    )
  }
  for (let index = 0; index < tiles.length; index++) {
    const tile = tiles[index]
    if (tile.prefetch !== true && tileOverlaps(tile)) {
      const dx = (tile.x + tile.width / 2 - (tile.phaseX || 0)) / tile.zoom - centerX
      const dy = (tile.y + tile.height / 2 - (tile.phaseY || 0)) / tile.zoom - centerY
      visibleDistance[index] = dx * dx + dy * dy
      visibleOrder.push(index)
    } else {
      prefetchDistance[index] = viewportDistance(tile)
      prefetchOrder.push(index)
    }
  }
  visibleOrder.sort((a, b) => visibleDistance[a] - visibleDistance[b] || a - b)
  const byPrefetch = (a: number, b: number) => {
    const distance = prefetchDistance[a] - prefetchDistance[b]
    if (Math.abs(distance) > 1e-6) return distance
    const left = tiles[a]
    const right = tiles[b]
    return left.y - right.y || left.x - right.x || a - b
  }
  prefetchOrder.sort(byPrefetch)
  return {
    onScreen: visibleOrder.map(index => tiles[index]),
    offScreen: prefetchOrder.map(index => tiles[index]),
  }
}

test('prioritizeTileFill matches the legacy ranking for equal distances, NaN and prefetch ties', () => {
  let seed = 0x243f6a88
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  }
  const maybeSpecial = (value: number) => {
    const pick = random()
    if (pick < 0.04) return Number.NaN
    if (pick < 0.07) return Infinity
    if (pick < 0.10) return -Infinity
    return value
  }
  const viewport = { x: 0, y: 0, width: 1024, height: 1024 }
  for (let round = 0; round < 60; round++) {
    const count = Math.floor(random() * 18)
    const tiles = Array.from({ length: count }, (_, index): RasterTile => ({
      key: `tile-${round}-${index}`,
      x: maybeSpecial((index % 6) * 420 - 900 + (random() - 0.5) * 90),
      y: maybeSpecial(Math.floor(index / 6) * 420 - 700 + (random() - 0.5) * 90),
      width: maybeSpecial(400 + random() * 150),
      height: maybeSpecial(400 + random() * 150),
      zoom: maybeSpecial([0.5, 1, 2, 4][index % 4]),
      phaseX: maybeSpecial(random()),
      phaseY: maybeSpecial(random()),
      ...(random() < 0.35 ? { prefetch: true as const } : {}),
    }))
    const focus = random() < 0.5
      ? { x: maybeSpecial((random() - 0.5) * 1600), y: maybeSpecial((random() - 0.5) * 1600) }
      : undefined
    const actual = prioritizeTileFill(tiles, viewport, focus)
    const expected = legacyPrioritizeTileFill(tiles, viewport, focus)
    expect(actual.onScreen.length).toBe(expected.onScreen.length)
    expect(actual.offScreen.length).toBe(expected.offScreen.length)
    for (let index = 0; index < expected.onScreen.length; index++)
      expect(actual.onScreen[index]).toBe(expected.onScreen[index])
    for (let index = 0; index < expected.offScreen.length; index++)
      expect(actual.offScreen[index]).toBe(expected.offScreen[index])
  }
  const tied = Array.from({ length: 12 }, (_, index): RasterTile => ({
    key: `tie-${index}`,
    x: 2000, y: index * 80 - 240, width: 514, height: 514, zoom: 1,
    ...(index % 3 === 0 ? {} : { prefetch: true as const }),
  }))
  const actual = prioritizeTileFill(tied, viewport)
  const expected = legacyPrioritizeTileFill(tied, viewport)
  expect(actual.onScreen.map(tile => tile.key)).toEqual(expected.onScreen.map(tile => tile.key))
  expect(actual.offScreen.map(tile => tile.key)).toEqual(expected.offScreen.map(tile => tile.key))
})

function legacyTilePrepareViewport(
  tiles: readonly RasterTile[],
  view: { x: number; y: number },
  requested?: Rect,
): Rect | undefined {
  if (!tiles.length) return
  const dx = Math.floor(view.x), dy = Math.floor(view.y)
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const tile of tiles) {
    const left = tile.x + dx, top = tile.y + dy
    x = Math.min(x, left)
    y = Math.min(y, top)
    right = Math.max(right, left + tile.width)
    bottom = Math.max(bottom, top + tile.height)
  }
  const union = { x, y, w: right - x, h: bottom - y }
  if (!requested) return union
  if (![requested.x, requested.y, requested.w, requested.h].every(Number.isSafeInteger) ||
      requested.w <= 0 || requested.h <= 0 || requested.w > 1e7 || requested.h > 1e7 ||
      Math.abs(requested.x) > 1e8 || Math.abs(requested.y) > 1e8 ||
      requested.x > x || requested.y > y || requested.x + requested.w < right || requested.y + requested.h < bottom)
    throw Error('Invalid tile prepare viewport: it must cover every requested tile')
  return requested
}

function legacyTileLocalPrepareViewport(
  tile: RasterTile,
  view: { x: number; y: number },
  shared: Rect | undefined,
  local: boolean,
): Rect | undefined {
  if (!shared || !local) return shared
  legacyTilePrepareViewport([tile], view, shared)
  return legacyTilePrepareViewport([tile], view)
}

function capture<T>(run: () => T): { ok: true; value: T } | { ok: false; error: string } {
  try {
    return { ok: true, value: run() }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

test('prepare viewports match the legacy union and validation exactly', () => {
  const tileList: RasterTile[] = [
    { key: 'a', x: 0, y: -1, width: 514, height: 514, zoom: 2 },
    { key: 'b', x: 512, y: -1, width: 514, height: 514, zoom: 2 },
    { key: 'c', x: -1024, y: 511, width: 514, height: 514, zoom: 2 },
  ]
  const views = [{ x: -3.25, y: 5.75 }, { x: 0.5, y: -0.5 }, { x: 0, y: 0 }, { x: Number.NaN, y: 0 }]
  const requested: (Rect | undefined)[] = [
    undefined,
    { x: -2000, y: -2000, w: 6000, h: 6000 },
    { x: 0, y: 0, w: 1, h: 1 },
    { x: 0.5, y: -10, w: 5000, h: 5000 },
    { x: -10, y: -10, w: Number.NaN, h: 5000 },
    { x: -10, y: -10, w: Infinity, h: 5000 },
    { x: -10, y: -10, w: 1e7 + 1, h: 5000 },
    { x: 1e8 + 1, y: 0, w: 5000, h: 5000 },
    { x: -1e8 - 1, y: 0, w: 5000, h: 5000 },
    { x: -2000, y: -2000, w: 6000, h: 6000 },
  ]
  for (const tiles of [[], [tileList[0]], tileList]) {
    for (const view of views) {
      for (const request of requested) {
        expect(capture(() => tilePrepareViewport(tiles, view, request)))
          .toEqual(capture(() => legacyTilePrepareViewport(tiles, view, request)))
      }
    }
  }
  const shared: Rect = { x: -2000, y: -2000, w: 8000, h: 8000 }
  const invalid: Rect[] = [
    { x: 0, y: 0, w: 1, h: 1 },
    { x: 0.25, y: 0, w: 100000, h: 100000 },
    { x: -2000, y: -2000, w: Infinity, h: 8000 },
  ]
  for (const tile of tileList) {
    for (const view of views) {
      for (const guard of [undefined, shared, ...invalid]) {
        for (const local of [true, false]) {
          expect(capture(() => tileLocalPrepareViewport(tile, view, guard, local)))
            .toEqual(capture(() => legacyTileLocalPrepareViewport(tile, view, guard, local)))
        }
      }
    }
  }
  const validRequest: Rect = { x: -2048, y: -2048, w: 8192, h: 8192 }
  expect(tilePrepareViewport(tileList, views[0], validRequest)).toBe(validRequest)
})

function legacyCompleteSourceTier<T extends RasterTile>(
  tiles: T[],
  world: { x: number; y: number; width: number; height: number },
): T[] | undefined {
  const tiers = new Map<string, T[]>()
  for (const tile of tiles) {
    const key = [tile.zoom, tile.phaseX ?? 0, tile.phaseY ?? 0].join('/')
    const tier = tiers.get(key)
    if (tier) tier.push(tile)
    else tiers.set(key, [tile])
  }
  return [...tiers.values()].sort((a, b) => b[0].zoom - a[0].zoom).find(tier => tilesCoverBounds(tier, world))
}

function legacySourceTileBringsDetail(
  tile: RasterTile,
  view: CanvasCamera,
  size: { width: number; height: number },
  resident: Iterable<RasterTile>,
) {
  const g = tile.gutter ?? 1, tileInv = 1 / tile.zoom
  const bx = (tile.x + g - (tile.phaseX ?? 0)) * tileInv
  const by = (tile.y + g - (tile.phaseY ?? 0)) * tileInv
  const viewInv = 1 / view.zoom
  const x = Math.max(bx, -view.x * viewInv)
  const y = Math.max(by, -view.y * viewInv)
  const right = Math.min(bx + (tile.width - 2 * g) * tileInv, (size.width - view.x) * viewInv)
  const bottom = Math.min(by + (tile.height - 2 * g) * tileInv, (size.height - view.y) * viewInv)
  if (right <= x || bottom <= y) return false
  const list: readonly RasterTile[] = Array.isArray(resident) ? resident : [...resident]
  return !tilesCoverBounds(list, { x, y, width: right - x, height: bottom - y }, tile.zoom)
}

function legacyCoveredSourceDetail<T extends RasterTile & { used: number }>(
  cached: Iterable<T>,
  target: { view: CanvasCamera; width: number; height: number },
  previous: RasterTile[],
  wholeTier = false,
): T[] | undefined {
  const { view, width, height } = target
  const visible: T[] = []
  for (const tile of cached) {
    if (tileIntersectsView(tile, view, target)) visible.push(tile)
  }
  if (!visible.length) return
  if (visible.length > 1) visible.sort((a, b) => a.zoom - b.zoom || a.used - b.used)
  const world = { x: -view.x / view.zoom, y: -view.y / view.zoom, width: width / view.zoom, height: height / view.zoom }
  if (wholeTier) {
    const tier = legacyCompleteSourceTier(visible, world)
    return tier?.some(t => legacySourceTileBringsDetail(t, view, target, previous)) ? tier : undefined
  }
  if (!visible.some(tile => legacySourceTileBringsDetail(tile, view, target, previous))) return
  const finest = visible[visible.length - 1]
  const tier = visible.filter(t => t.zoom === finest.zoom)
  if (tier.length < visible.length && tier.every(t => (t.phaseX ?? 0) === (finest.phaseX ?? 0) && (t.phaseY ?? 0) === (finest.phaseY ?? 0)) &&
      tilesCoverBounds(tier, world)) return tier
  return tilesCoverBounds(visible, world) ? visible : undefined
}

function legacyRetainedZoomOut<T extends RasterTile & { used: number }>(
  cache: Iterable<T>,
  view: CanvasCamera,
  size: { width: number; height: number },
  dpr: number,
  wholeTier = false,
): T[] | undefined {
  const scale = view.zoom * dpr
  const visible: T[] = []
  for (const t of cache) {
    if (t.zoom >= scale && tileIntersectsView(t, view, size)) visible.push(t)
  }
  if (!visible.length) return
  const bounds = { x: -view.x / view.zoom, y: -view.y / view.zoom, width: size.width / view.zoom, height: size.height / view.zoom }
  if (wholeTier) return legacyCompleteSourceTier(visible, bounds)
  if (tilesCoverBounds(visible, bounds, scale)) return visible.sort((a, b) => a.zoom - b.zoom || a.used - b.used)
}

test('complete source tiers preserve legacy tier order and tilesCoverBounds results', () => {
  const view = { x: 0, y: 0, zoom: 2 }
  const target = { view, width: 8, height: 8 }
  const make = (key: string, zoom: number, phaseX: number, phaseY: number, used: number, complete = true) => ({
    key, zoom, phaseX, phaseY, used,
    x: -1, y: -1,
    width: complete ? 4 * zoom + 2 : 2 * zoom,
    height: complete ? 4 * zoom + 2 : 2 * zoom,
    gutter: 1,
  })
  const completeFine = make('fine', 4, 0, 0, 1)
  const completeCoarse = make('coarse', 2, 0, 0, 2)
  const incompleteFine = make('partial', 8, 0, 0, 3, false)
  const phaseA = make('phase-a', 2, 0.25, 0.5, 4)
  const phaseB = make('phase-b', 2, 0.25, 0.5, 5)
  const previous = [make('previous', 1, 0, 0, 6)]
  const scenarios = [
    [incompleteFine, completeCoarse, completeFine],
    [phaseA, phaseB, incompleteFine, completeCoarse],
    [completeCoarse, phaseA, phaseB, completeFine],
    [incompleteFine],
    [],
  ]
  for (const tiles of scenarios) {
    const actual = coveredSourceDetail(tiles, target, previous, true)
    const expected = legacyCoveredSourceDetail(tiles, target, previous, true)
    expect(actual?.map(tile => tile.key)).toEqual(expected?.map(tile => tile.key))
    if (actual && expected) {
      for (let index = 0; index < expected.length; index++) expect(actual[index]).toBe(expected[index])
    }
    const actualOut = retainedZoomOut(tiles, view, target, 1, true)
    const expectedOut = legacyRetainedZoomOut(tiles, view, target, 1, true)
    expect(actualOut?.map(tile => tile.key)).toEqual(expectedOut?.map(tile => tile.key))
  }
  const nanTier = [
    { ...completeCoarse, key: 'nan-a', zoom: Number.NaN },
    { ...completeFine, key: 'nan-b', zoom: Number.NaN },
    completeFine,
  ]
  const actualNan = coveredSourceDetail(nanTier, target, previous, true)
  const expectedNan = legacyCoveredSourceDetail(nanTier, target, previous, true)
  expect(actualNan?.map(tile => tile.key)).toEqual(expectedNan?.map(tile => tile.key))
})

test('sourceTileBringsDetail preserves iterable order and the array fast path', () => {
  const view = { x: 0, y: 0, zoom: 2 }
  const size = { width: 8, height: 8 }
  const detail = { key: 'detail', x: -1, y: -1, width: 10, height: 10, zoom: 2, gutter: 1 }
  const cover = { key: 'cover', x: -1, y: -1, width: 18, height: 18, zoom: 4, gutter: 1 }
  const partialA = { key: 'partial-a', x: -1, y: -1, width: 6, height: 10, zoom: 2, gutter: 1 }
  const partialB = { key: 'partial-b', x: 4, y: -1, width: 6, height: 10, zoom: 2, gutter: 1 }
  const residents: RasterTile[][] = [[], [cover], [partialA], [partialA, partialB], [partialB, partialA]]
  for (const list of residents) {
    const expected = legacySourceTileBringsDetail(detail, view, size, list)
    expect(sourceTileBringsDetail(detail, view, size, list)).toBe(expected)
    expect(sourceTileBringsDetail(detail, view, size, new Set(list))).toBe(expected)
    expect(sourceTileBringsDetail(detail, view, size, (function* () { yield* list })())).toBe(expected)
    const iterable: Iterable<RasterTile> = {
      [Symbol.iterator]: function* () { yield* list },
    }
    expect(sourceTileBringsDetail(detail, view, size, iterable)).toBe(expected)
  }
  let nested: boolean | undefined
  const reentrant: Iterable<RasterTile> = {
    *[Symbol.iterator]() {
      nested = sourceTileBringsDetail(detail, view, size, [cover])
      yield partialA
      yield partialB
    },
  }
  expect(sourceTileBringsDetail(detail, view, size, reentrant)).toBe(true)
  expect(nested).toBe(false)
})

function legacyPlanTilesWithExplicitRim(
  bounds: { x: number; y: number; width: number; height: number },
  zoom: number,
  limit: number,
  phase: { x: number; y: number },
  rings: number,
) {
  const viewport = planTilesAligned(bounds, zoom, limit, phase)
  if (!Number.isFinite(rings) || rings < 1 || !viewport.length)
    return { viewport, rim: [], cacheLimitSkipped: 0 }
  const ringCount = Math.min(Math.floor(rings), 4)
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  const inViewport = new Set<string>()
  for (const tile of viewport) {
    const ax = (tile.x + 1) / 512, ay = (tile.y + 1) / 512
    inViewport.add(`${ax}:${ay}`)
    if (ax < minX) minX = ax
    if (ax > maxX) maxX = ax
    if (ay < minY) minY = ay
    if (ay > maxY) maxY = ay
  }
  const ranked: { tile: RasterTile; ring: number }[] = []
  for (let ay = minY - ringCount; ay <= maxY + ringCount; ay++)
    for (let ax = minX - ringCount; ax <= maxX + ringCount; ax++) {
      if (inViewport.has(`${ax}:${ay}`)) continue
      const ring = Math.max(
        ax < minX ? minX - ax : ax > maxX ? ax - maxX : 0,
        ay < minY ? minY - ay : ay > maxY ? ay - maxY : 0,
      )
      ranked.push({
        ring,
        tile: {
          key: `${zoom}:${phase.x}:${phase.y}:${ax}:${ay}`,
          x: ax * 512 - 1, y: ay * 512 - 1, width: 514, height: 514, gutter: 1, zoom,
          phaseX: phase.x, phaseY: phase.y, prefetch: true,
        },
      })
    }
  ranked.sort((a, b) => a.ring - b.ring || a.tile.y - b.tile.y || a.tile.x - b.tile.x)
  const kept = ranked.slice(0, Math.max(0, limit - viewport.length))
  return { viewport, rim: kept.map(entry => entry.tile), cacheLimitSkipped: ranked.length - kept.length }
}

test('prefetch rim allocation changes preserve exact plan order for every limit', () => {
  const bounds = { x: 10, y: 20, width: 700, height: 480 }
  const phase = { x: 0.25, y: 0.5 }
  for (const limit of [2, 6, 6.5, 15, 256]) {
    for (const rings of [1, 2, 3]) {
      expect(planTilesWithPrefetchRim(bounds, 1, limit, phase, rings))
        .toEqual(legacyPlanTilesWithExplicitRim(bounds, 1, limit, phase, rings))
    }
  }
  expect(planTilesWithPrefetchRim(bounds, 1, 256, phase, 0).viewport)
    .toEqual(planTilesAligned(bounds, 1, 256, phase))
})

const hooks: RefineHooks = {
  measureStrip: () => ({ hasStrip: true, stripCached: false, pasteboard: false }),
  outwardCover: () => false,
  overviewCandidates: () => 2,
  prefetchCount: () => 1,
}

function facts(patch: Partial<RefineFacts> = {}): RefineFacts {
  return {
    moving: false, continuousZoom: false, zoomingIn: false, panned: false, translated: false,
    translationFollow: false, firstNative: false, cpuOnly: false, residentsCover: false, hasBacking: true,
    outwardCover: false, outwardKnown: true, materialKeys: false, prefetchNotReady: false, overviewMode: false,
    pipelineFullSource: false, exactLattice: true, canBuildStrip: false, hasStrip: false, stripCached: false,
    pasteboard: false, stripMeasured: false, overviewSupplied: false, prefetchSupplied: false, overviewReady: false,
    costlyOverview: false, overviewIsCold: false, exactMissing: 0, overviewCandidates: 0, prefetchMissing: 0,
    optionalDelayMs: 0, rasterScale: 1, shownCount: 0, tileCount: 4, coldBudget: 1, sourceNodes: 20,
    sourceWidth: 2000, sourceHeight: 2000, ...patch,
  }
}

test('the packed refine schedule ignores residentsCover unless translation follow is set', () => {
  const cases: Partial<RefineFacts>[] = [
    { canBuildStrip: true, hasBacking: true, moving: true, continuousZoom: true, exactMissing: 0 },
    { canBuildStrip: true, moving: true, continuousZoom: true, exactMissing: 3, translated: true },
    { canBuildStrip: true, hasBacking: true, exactMissing: 0, sourceNodes: 4000 },
    { canBuildStrip: true, materialKeys: true, moving: true, continuousZoom: true, exactMissing: 4 },
    { canBuildStrip: true, exactMissing: 4, panned: true, moving: true, zoomingIn: true },
    { exactMissing: 2, overviewMode: true, rasterScale: 1 },
    { pipelineFullSource: true, exactLattice: true, rasterScale: 0.125, exactMissing: 4 },
    { canBuildStrip: true, moving: true, continuousZoom: true, exactMissing: 0, firstNative: false },
  ]
  for (const patch of cases) {
    const base = facts({ ...patch, translationFollow: false })
    const without = scheduleZoomRefine({ ...base, residentsCover: false }, hooks)
    const withCover = scheduleZoomRefine({ ...base, residentsCover: true }, hooks)
    expect(withCover).toEqual(without)
  }
  const followBase = facts({
    canBuildStrip: true, hasBacking: true, moving: true, continuousZoom: true,
    translationFollow: true, exactMissing: 0,
  })
  expect(scheduleZoomRefine({ ...followBase, residentsCover: false }, hooks).trace).toBe('strip-pan-follow')
  expect(scheduleZoomRefine({ ...followBase, residentsCover: true }, hooks).trace).not.toBe('strip-pan-follow')
})
