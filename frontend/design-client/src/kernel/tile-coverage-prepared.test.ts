import { expect, test } from 'vitest'
import {
  PreparedCoverage,
  coversUnpaintedViewport,
  retainInFlightTile,
  selectCoverageStack,
  selectCoverageUnderlay,
  selectSharperCoverage,
  sharperCoverageFrame,
  tileVisibleWorld,
  zoomInFramePastPlan,
} from './coverage-stack'
import { prioritizeUncoveredTiles } from './coverage-priority'
import { coversOutwardPreview } from './navigation-coverage'
import { tilesCoverBounds, type RasterTile, type TileFillPriority } from './tile-cache'
import { MAX_PREVIEW_SCALE_RATIO, previewCameraScaleWithinLimit, tileIntersectsView } from './tile-preview'
import { zoomInPartialTiles, zoomUnderlayImproves } from './zoom-underlay'

const random = (seed: number) => {
  let value = seed >>> 0
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0
    return value / 4294967296
  }
}

const pick = <T,>(rand: () => number, values: readonly T[]) => values[Math.floor(rand() * values.length)]

const nextUp = (value: number) => {
  if (Number.isNaN(value) || value === Infinity) return value
  if (value === 0) return Number.MIN_VALUE
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, value)
  const bits = view.getBigUint64(0)
  view.setBigUint64(0, value > 0 ? bits + 1n : bits - 1n)
  return view.getFloat64(0)
}

const nextDown = (value: number) => {
  if (Number.isNaN(value) || value === -Infinity) return value
  if (value === 0) return -Number.MIN_VALUE
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, value)
  const bits = view.getBigUint64(0)
  view.setBigUint64(0, value > 0 ? bits - 1n : bits + 1n)
  return view.getFloat64(0)
}

const tileCore = (tile: RasterTile) => {
  const gutter = tile.gutter ?? 1
  const phaseX = tile.phaseX || 0
  const phaseY = tile.phaseY || 0
  const x = (tile.x + gutter - phaseX) / tile.zoom
  const right = (tile.x + tile.width - gutter - phaseX) / tile.zoom
  const y = (tile.y + gutter - phaseY) / tile.zoom
  const bottom = (tile.y + tile.height - gutter - phaseY) / tile.zoom
  return { x, right, y, bottom }
}

const randomTile = (rand: () => number, index: number): RasterTile => {
  const zoom = pick(rand, [0.05, 0.125, 0.3333333333333333, 0.5, 0.75, 1, 1.5, 1.625, 2, 2.5, 3.5, 7.3, 16, 64])
  const width = pick(rand, [0, 1, 17, 128, 512, 514, 1024, -8, -128])
  const height = pick(rand, [0, 1, 13, 128, 512, 514, 1024, -5, -64])
  return {
    key: `t${index}`,
    x: (rand() - 0.5) * 900,
    y: (rand() - 0.5) * 700,
    width,
    height,
    zoom,
    gutter: pick(rand, [undefined, 0, 1, 2, 3]),
    phaseX: pick(rand, [undefined, 0, 0.125, 0.25, 0.3333333333333333, 0.5, 0.75, 0.875, 1 - 1e-12]),
    phaseY: pick(rand, [undefined, 0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 1 - 1e-12]),
  }
}

const randomBounds = (rand: () => number, tiles: readonly RasterTile[]) => {
  const kind = Math.floor(rand() * 5)
  if (kind === 0 && tiles.length) {
    const core = tileCore(pick(rand, tiles))
    return {
      x: pick(rand, [core.x, nextUp(core.x), nextDown(core.x)]),
      y: pick(rand, [core.y, nextUp(core.y), nextDown(core.y)]),
      width: pick(rand, [core.right - core.x, 0, 1e-10, nextUp(core.right) - core.x]),
      height: pick(rand, [core.bottom - core.y, 0, 1e-10, nextDown(core.bottom) - core.y]),
    }
  }
  const x = (rand() - 0.5) * 500
  const y = (rand() - 0.5) * 400
  const width = pick(rand, [0, 1e-10, 1e-7, 1, 32, 128, 512, 1000, (rand() - 0.5) * 200])
  const height = pick(rand, [0, 1e-10, 1e-7, 1, 32, 128, 512, 1000, (rand() - 0.5) * 200])
  return { x, y, width, height }
}

test('PreparedCoverage matches tilesCoverBounds for random boxes, phases, zooms and edge cases', () => {
  const rand = random(0x51a7c0de)
  for (let trial = 0; trial < 320; trial++) {
    const count = trial % 23 === 0 ? 40 + (trial % 45) : Math.floor(rand() * 18)
    const tiles: RasterTile[] = []
    for (let i = 0; i < count; i++) {
      if (i > 1 && rand() < 0.09) tiles.push(tiles[Math.floor(rand() * tiles.length)])
      else {
        const tile = randomTile(rand, i)
        if (i > 0 && rand() < 0.08) tile.key = tiles[i - 1].key
        tiles.push(tile)
      }
    }
    const prepared = new PreparedCoverage(tiles)
    expect(prepared.size).toBe(tiles.length)
    for (let query = 0; query < 8; query++) {
      const bounds = randomBounds(rand, tiles)
      const minZoom = pick(rand, [0, 0.5, 1, 1.5, 2, 4, pick(rand, tiles)?.zoom ?? 0, Number.NaN])
      expect(prepared.covers(bounds, minZoom)).toBe(tilesCoverBounds(tiles, bounds, minZoom))
      if (tiles.length) {
        const indices: number[] = []
        for (let i = 0; i < tiles.length; i++) if (rand() < 0.55) indices.push(i)
        const subset = indices.map(index => tiles[index])
        expect(prepared.coversIndices(indices, bounds, minZoom)).toBe(tilesCoverBounds(subset, bounds, minZoom))
        const threshold = pick(rand, [
          (pick(rand, tiles).zoom || 1) * (1 + 1e-9),
          pick(rand, tiles)?.zoom ?? 0,
          nextUp(pick(rand, tiles)?.zoom ?? 0),
        ])
        const skipIndex = rand() < 0.7 && tiles.length > 1 ? Math.floor(rand() * tiles.length) : -1
        const finer = tiles.filter((tile, index) => index !== skipIndex && tile.zoom > threshold)
        expect(prepared.coversAbove(bounds, threshold, skipIndex)).toBe(
          tilesCoverBounds(finer, bounds, threshold))
      }
    }
  }
})

test('PreparedCoverage append preserves insertion order while residents grow', () => {
  const rand = random(0x0a11ce)
  for (let trial = 0; trial < 80; trial++) {
    const tiles = Array.from({ length: Math.floor(rand() * 20) }, (_, i) => randomTile(rand, i))
    const prepared = new PreparedCoverage()
    for (let i = 0; i < tiles.length; i++) {
      prepared.append(tiles[i])
      expect(prepared.size).toBe(i + 1)
      for (let query = 0; query < 3; query++) {
        const bounds = randomBounds(rand, tiles)
        const minZoom = pick(rand, [0, 1, pick(rand, tiles)?.zoom ?? 0])
        expect(prepared.covers(bounds, minZoom)).toBe(
          tilesCoverBounds(tiles.slice(0, i + 1), bounds, minZoom))
      }
    }
    const reversed = tiles.slice().reverse()
    prepared.reset(reversed)
    expect(prepared.size).toBe(reversed.length)
    for (let query = 0; query < 4; query++) {
      const bounds = randomBounds(rand, reversed)
      expect(prepared.covers(bounds)).toBe(tilesCoverBounds(reversed, bounds))
    }
    expect(new PreparedCoverage(tiles).size).toBe(tiles.length)
  }
})

test('PreparedCoverage keeps ULP-boundary edge tolerances and unordered non-finite Y behaviour', () => {
  const view = { x: -166.25, y: -170.5, zoom: 1.5 }
  const dpr = 2, width = 905, height = 922
  const bounds = { x: -view.x / view.zoom, y: -view.y / view.zoom, width: width / view.zoom, height: height / view.zoom }
  const whole: RasterTile = {
    key: 'whole-150', x: -view.x * dpr, y: -view.y * dpr,
    width: Math.ceil(width * dpr), height: Math.ceil(height * dpr), zoom: view.zoom * dpr, gutter: 0,
  }
  const prepared = new PreparedCoverage([whole])
  for (const candidate of [
    bounds,
    { ...bounds, x: nextUp(bounds.x) },
    { ...bounds, x: nextDown(bounds.x) },
    { ...bounds, y: nextUp(bounds.y) },
    { ...bounds, width: nextUp(bounds.x + bounds.width) - bounds.x },
    { ...bounds, height: nextDown(bounds.y + bounds.height) - bounds.y },
  ]) {
    expect(prepared.covers(candidate)).toBe(tilesCoverBounds([whole], candidate))
  }
  const rows = (gap: number): RasterTile[] => [
    { key: 'a', x: 0, y: 0, width: 10, height: 5, zoom: 1, gutter: 0 },
    { key: 'b', x: 0, y: 5 + gap, width: 10, height: 5, zoom: 1, gutter: 0 },
  ]
  const rowBounds = { x: 0, y: 0, width: 10, height: 10 }
  for (const gap of [0, 5e-8, 1e-7, 2e-7, -1e-10]) {
    const list = rows(gap)
    expect(new PreparedCoverage(list).covers(rowBounds)).toBe(tilesCoverBounds(list, rowBounds))
  }
  const nonFinite: RasterTile[] = [
    { key: 'nan-y', x: -1, y: Number.NaN, width: 514, height: 514, zoom: 1, gutter: 1 },
    { key: 'inf-y', x: -1, y: 255, width: 514, height: Infinity, zoom: 1, gutter: 1 },
    { key: 'full', x: -1, y: -1, width: 514, height: 514, zoom: 1, gutter: 1 },
  ]
  for (const candidate of [
    { x: 0, y: 0, width: 512, height: 512 },
    { x: 0, y: 400, width: 512, height: 200 },
    { x: 0, y: 0, width: 1e-10, height: 1e-10 },
  ]) {
    expect(new PreparedCoverage(nonFinite).covers(candidate)).toBe(tilesCoverBounds(nonFinite, candidate))
  }
})

const byOrder = <T extends RasterTile>(a: T, b: T) => a.zoom - b.zoom || a.x - b.x || a.y - b.y
const byDetail = <T extends RasterTile>(a: T, b: T) => b.zoom - a.zoom || a.x - b.x || a.y - b.y

function referenceUnderlay<T extends RasterTile>(candidates: readonly T[], view: { x: number; y: number; zoom: number },
  size: { width: number; height: number; dpr?: number }, shown: readonly RasterTile[], limit = 24, coarseHoles = false): T[] {
  if (!Number.isSafeInteger(limit) || limit < 1) return []
  const shownSet = new Set(shown)
  const targetZoom = size.dpr && Number.isFinite(size.dpr) && size.dpr > 0 ? view.zoom * size.dpr : view.zoom
  const visible: T[] = [], near: T[] = [], finer: T[] = []
  const finerBound = targetZoom * MAX_PREVIEW_SCALE_RATIO
  for (let i = 0; i < candidates.length; i++) {
    const tile = candidates[i]
    if (shownSet.has(tile) || !tileIntersectsView(tile, view, size)) continue
    visible.push(tile)
    if (previewCameraScaleWithinLimit(tile.zoom, targetZoom)) near.push(tile)
    if (tile.zoom > finerBound) finer.push(tile)
  }
  near.sort(byOrder)
  finer.sort(byOrder)
  const pool: T[] = []
  for (let i = 0; i < near.length && pool.length < 64; i++) pool.push(near[i])
  for (let i = 0; i < finer.length && pool.length < 64; i++) pool.push(finer[i])
  const chosen: T[] = []
  const residents = shown.slice()
  for (const tile of pool) {
    if (chosen.length >= limit) break
    const rect = tileVisibleWorld(tile, view, size)
    if (!rect || tilesCoverBounds(residents, rect)) continue
    chosen.push(tile)
    residents.push(tile)
  }
  if (coarseHoles && !tilesCoverBounds(residents, {
    x: -view.x / view.zoom, y: -view.y / view.zoom,
    width: size.width / view.zoom, height: size.height / view.zoom,
  })) {
    const coarse = visible.filter(tile => tile.zoom * MAX_PREVIEW_SCALE_RATIO < targetZoom).sort(byDetail)
    for (const tile of coarse) {
      if (chosen.length >= limit) break
      const rect = tileVisibleWorld(tile, view, size)
      if (!rect || tilesCoverBounds(residents, rect)) continue
      chosen.push(tile)
      residents.push(tile)
    }
  }
  return chosen
}

function referenceStack<T extends RasterTile>(candidates: readonly T[], view: { x: number; y: number; zoom: number },
  size: { width: number; height: number }, limit = 48, coarseHoles = false): T[] | undefined {
  if (![view.x, view.y, view.zoom, size.width, size.height].every(Number.isFinite) || view.zoom <= 0) return
  const under = referenceUnderlay(candidates, view, size, [], limit, coarseHoles)
  const underSet = new Set(under)
  const rest: T[] = []
  for (let i = 0; i < candidates.length; i++) {
    const tile = candidates[i]
    if (!underSet.has(tile) && tileIntersectsView(tile, view, size)) rest.push(tile)
  }
  rest.sort(byDetail)
  const stack = under.slice()
  for (const tile of rest) {
    if (stack.length >= limit) break
    const rect = tileVisibleWorld(tile, view, size)
    if (!rect || tilesCoverBounds(stack, rect, tile.zoom)) continue
    stack.push(tile)
  }
  const world = { x: -view.x / view.zoom, y: -view.y / view.zoom, width: size.width / view.zoom, height: size.height / view.zoom }
  return tilesCoverBounds(stack, world) ? stack : undefined
}

function referenceSharper<T extends RasterTile>(candidates: readonly T[], view: { x: number; y: number; zoom: number },
  size: { width: number; height: number; dpr?: number }, shown: readonly RasterTile[], limit = 24): T[] {
  if (!shown.length || !Number.isSafeInteger(limit) || limit < 1) return []
  if (![view.x, view.y, view.zoom, size.width, size.height].every(Number.isFinite) || view.zoom <= 0) return []
  const dpr = size.dpr ?? 0
  const screenDensity = Number.isFinite(dpr) && dpr > 0 ? view.zoom * dpr : Infinity
  const shownSet = new Set(shown)
  const pool: T[] = []
  for (let i = 0; i < candidates.length; i++) {
    const tile = candidates[i]
    if (!shownSet.has(tile) && tile.zoom > 0 && tileIntersectsView(tile, view, size)) pool.push(tile)
  }
  pool.sort(byDetail)
  const chosen: T[] = []
  const residents = shown.slice()
  for (const tile of pool) {
    if (chosen.length >= limit) break
    const rect = tileVisibleWorld(tile, view, size)
    if (!rect) continue
    const requiredDensity = tile.zoom >= screenDensity ? tile.zoom : tile.zoom / MAX_PREVIEW_SCALE_RATIO * (1 + 1e-9)
    if (tilesCoverBounds(residents, rect, requiredDensity)) {
      const halfwayToNative = 2 * tile.zoom - screenDensity
      const acceptableBacking = Math.min(halfwayToNative,
        screenDensity * (1 - 1 / (2 * MAX_PREVIEW_SCALE_RATIO)))
      if (acceptableBacking <= requiredDensity || tilesCoverBounds(residents, rect, acceptableBacking)) continue
    }
    chosen.push(tile)
    residents.push(tile)
  }
  return chosen
}

function referenceFrame<T extends RasterTile>(cached: Iterable<T>, backing: readonly RasterTile[],
  view: { x: number; y: number; zoom: number }, size: { width: number; height: number }): T[] | undefined {
  if (![view.x, view.y, view.zoom, size.width, size.height].every(Number.isFinite) || view.zoom <= 0) return
  const byKey = new Map<string, T>()
  for (const tile of cached) byKey.set(tile.key, tile)
  const base: T[] = []
  for (let i = 0; i < backing.length; i++) {
    const live = byKey.get(backing[i].key)
    if (live && tileIntersectsView(live, view, size)) base.push(live)
  }
  const extra = referenceSharper(Array.from(byKey.values()), view, size, base)
  if (!extra.length) return
  const seen = new Set<string>()
  for (let i = 0; i < base.length; i++) seen.add(base[i].key)
  const stack = base.slice()
  for (let i = 0; i < extra.length; i++) {
    if (!seen.has(extra[i].key)) stack.push(extra[i])
  }
  return tilesCoverBounds(stack, {
    x: -view.x / view.zoom, y: -view.y / view.zoom,
    width: size.width / view.zoom, height: size.height / view.zoom,
  }) ? stack : undefined
}

const randomScene = (rand: () => number) => {
  const view = {
    x: (rand() - 0.5) * 900,
    y: (rand() - 0.5) * 700,
    zoom: pick(rand, [0.25, 0.5, 0.75, 1, 1.2, 1.5, 2, 3.7, 8]),
  }
  const size = {
    width: pick(rand, [16, 64, 128, 320, 800]),
    height: pick(rand, [16, 64, 128, 240, 600]),
  }
  const count = 4 + Math.floor(rand() * 16)
  const candidates: RasterTile[] = []
  for (let i = 0; i < count; i++) {
    const zoom = pick(rand, [0.25, 0.5, 1, 1.5, 2, 3.3, 4, 8, 16, 32])
    const phaseX = pick(rand, [undefined, 0, 0.125, 0.375, 0.5, 0.875])
    const phaseY = pick(rand, [undefined, 0, 0.125, 0.375, 0.5, 0.875])
    candidates.push({
      key: i % 5 === 4 ? `dup-${i % 3}` : `c${i}`,
      x: (rand() - 0.5) * 900 + view.x / view.zoom * zoom,
      y: (rand() - 0.5) * 700 + view.y / view.zoom * zoom,
      width: pick(rand, [8, 64, 128, 256, 512, 1024]),
      height: pick(rand, [8, 64, 128, 256, 512, 1024]),
      zoom,
      gutter: pick(rand, [undefined, 0, 1]),
      phaseX,
      phaseY,
    })
  }
  if (rand() < 0.25 && candidates.length) candidates.push(candidates[0])
  const shown = candidates.filter(() => rand() < 0.3)
  return { view, size, candidates, shown }
}

test('coverage underlay, stack and sharper selections match the exact reference order', () => {
  const rand = random(0x7e1ec7)
  for (let trial = 0; trial < 90; trial++) {
    const { view, size, candidates, shown } = randomScene(rand)
    const limit = pick(rand, [1, 2, 4, 24, 48])
    const coarseHoles = rand() < 0.5
    const dpr = pick(rand, [undefined, 1, 2, 3])
    const display = { ...size, dpr }
    expect(selectCoverageUnderlay(candidates, view, display, shown, limit, coarseHoles))
      .toEqual(referenceUnderlay(candidates, view, display, shown, limit, coarseHoles))
    expect(selectCoverageStack(candidates, view, size, limit, coarseHoles))
      .toEqual(referenceStack(candidates, view, size, limit, coarseHoles))
    expect(selectSharperCoverage(candidates, view, display, shown, limit))
      .toEqual(referenceSharper(candidates, view, display, shown, limit))
    const cached = new Map(candidates.map(tile => [tile.key, tile]))
    const backing = [...shown, ...candidates.slice(0, 3)]
    expect(sharperCoverageFrame(cached.values(), backing, view, size))
      .toEqual(referenceFrame(cached.values(), backing, view, size))
    const planScale = pick(rand, [0.5, 1, 2, 4])
    const frame = sharperCoverageFrame(cached.values(), backing, view, size)
    const finer = [...cached.values()].filter(tile => tile.zoom > planScale * (1 + 1e-9))
    const expectedPast = frame?.some(tile => tile.zoom > planScale * (1 + 1e-9))
      ? frame
      : referenceStack(finer, view, size)
    expect(zoomInFramePastPlan(cached.values(), backing, view, size, planScale)).toEqual(expectedPast)
  }
})

test('retainInFlightTile and coversUnpaintedViewport keep exact resident decisions', () => {
  const rand = random(0x1a1157)
  for (let trial = 0; trial < 120; trial++) {
    const { view, size, candidates, shown } = randomScene(rand)
    const tile = pick(rand, candidates)
    const wanted = new Set<string>(rand() < 0.5 ? [tile.key] : [])
    const prefetch = new Set<string>(rand() < 0.3 ? [tile.key] : [])
    const targetScale = pick(rand, [0, 0.25, 0.5, 1, 2, 4, 8, 32])
    const continuous = rand() < 0.5
    const settling = rand() < 0.4
    const resident = rand() < 0.5 ? shown : new Set(shown)
    const reference = (() => {
      if (tile.prefetch) return wanted.has(tile.key) || prefetch.has(tile.key)
      if (!tileIntersectsView(tile, view, size) || !(targetScale > 0) || !(tile.zoom > 0)) return false
      if (wanted.has(tile.key)) return true
      const painted = [...resident]
      const rect = tileVisibleWorld(tile, view, size)
      const hole = !!rect && !tilesCoverBounds(painted, rect)
      if ((tile.width > 514 || tile.height > 514) && continuous && !hole) return false
      if (hole) return true
      if (settling) return false
      const relative = targetScale / tile.zoom
      if (relative <= 2 && relative >= 0.5) return true
      const detail = tileVisibleWorld(tile, view, size)
      return continuous && relative > 2 && relative <= 8 && !!detail && !tilesCoverBounds(painted, detail, tile.zoom)
    })()
    expect(retainInFlightTile(tile, view, size, resident, wanted, prefetch, continuous, targetScale, settling))
      .toBe(reference)
    const visible = tileVisibleWorld(tile, view, size)
    expect(coversUnpaintedViewport(tile, view, size, shown))
      .toBe(!!visible && !tilesCoverBounds(shown, visible))
  }
})

function referencePriority(tiles: RasterTile[], residents: RasterTile[], viewport: { x: number; y: number; width: number; height: number },
  priorities?: Map<RasterTile, TileFillPriority>) {
  const outsideViewport = (tile: RasterTile) => {
    const g = tile.gutter ?? 1, x = tile.x - (tile.phaseX || 0), y = tile.y - (tile.phaseY || 0)
    return (x + tile.width - g) / tile.zoom <= viewport.x || (y + tile.height - g) / tile.zoom <= viewport.y ||
      (x + g) / tile.zoom >= viewport.x + viewport.width || (y + g) / tile.zoom >= viewport.y + viewport.height
  }
  if (!residents.length && !tiles.some(outsideViewport)) {
    if (priorities) for (const tile of tiles) priorities.set(tile, 0)
    return tiles
  }
  const uncovered: RasterTile[] = [], coarse: RasterTile[] = [], sharp: RasterTile[] = [], outside: RasterTile[] = []
  for (const tile of tiles) {
    const gutter = tile.gutter ?? 1
    const x = Math.max(viewport.x, (tile.x + gutter - (tile.phaseX || 0)) / tile.zoom)
    const y = Math.max(viewport.y, (tile.y + gutter - (tile.phaseY || 0)) / tile.zoom)
    const right = Math.min(viewport.x + viewport.width, (tile.x + tile.width - gutter - (tile.phaseX || 0)) / tile.zoom)
    const bottom = Math.min(viewport.y + viewport.height, (tile.y + tile.height - gutter - (tile.phaseY || 0)) / tile.zoom)
    const bounds = { x, y, width: right - x, height: bottom - y }
    if (right <= x || bottom <= y) { outside.push(tile); priorities?.set(tile, 2); continue }
    const local: RasterTile[] = []
    let sameDensity = tile.zoom >= 0
    for (const resident of residents) {
      const box = tileCore(resident)
      if (box.x < right && box.right > x && box.y < bottom && box.bottom > y) {
        local.push(resident)
        sameDensity &&= resident.zoom >= tile.zoom
      }
    }
    if (!local.length && right - x > 1e-9 && bottom - y > 1e-7) {
      uncovered.push(tile); priorities?.set(tile, 0); continue
    }
    if (!tilesCoverBounds(local, bounds)) { uncovered.push(tile); priorities?.set(tile, 0) }
    else if (!sameDensity && !tilesCoverBounds(local, bounds, tile.zoom)) { coarse.push(tile); priorities?.set(tile, 1) }
    else { sharp.push(tile); priorities?.set(tile, 2) }
  }
  if (uncovered.length === tiles.length || coarse.length === tiles.length || sharp.length === tiles.length) return tiles
  return [...uncovered, ...coarse, ...sharp, ...outside]
}

test('priority tiers, order and priority map match exact tile coverage', () => {
  const rand = random(0x9201)
  for (let trial = 0; trial < 80; trial++) {
    const { view, size, candidates } = randomScene(rand)
    const viewport = { x: view.x / view.zoom, y: view.y / view.zoom, width: size.width / view.zoom, height: size.height / view.zoom }
    const residentCount = trial % 11 === 0 ? 70 : Math.floor(rand() * 20)
    const residents: RasterTile[] = []
    for (let i = 0; i < residentCount; i++) {
      const zoom = pick(rand, [0.25, 0.5, 1, 1.5, 2, 4, 8])
      residents.push({
        key: `r${i}`,
        ...(() => {
          const x = (rand() - 0.5) * 1600 + viewport.x * zoom
          const y = (rand() - 0.5) * 1000 + viewport.y * zoom
          return { x, y, width: pick(rand, [1, 128, 512, 514, 1024]), height: pick(rand, [1, 128, 512, 514, 1024]), zoom }
        })(),
        gutter: pick(rand, [undefined, 0, 1]),
        phaseX: pick(rand, [undefined, 0, 0.125, 0.375, 0.75]),
        phaseY: pick(rand, [undefined, 0, 0.125, 0.375, 0.75]),
      })
    }
    const tiles = candidates.slice(0, Math.max(1, candidates.length - 2)).map((tile, index) => ({
      ...tile, key: `cand-${index}`, zoom: pick(rand, [0.25, 0.5, 1, 1.5, 2, 4, 8]),
    }))
    const actualPriorities = new Map<RasterTile, TileFillPriority>()
    const expectedPriorities = new Map<RasterTile, TileFillPriority>()
    const actual = prioritizeUncoveredTiles(tiles, residents, viewport, actualPriorities)
    const expected = referencePriority(tiles, residents, viewport, expectedPriorities)
    expect(actual).toEqual(expected)
    expect(actual.map(tile => tile.key)).toEqual(expected.map(tile => tile.key))
    expect(actual.map(tile => actualPriorities.get(tile))).toEqual(expected.map(tile => expectedPriorities.get(tile)))
  }
})

function referenceZoomInPartialTiles<T extends RasterTile>(cached: Iterable<T>, backing: readonly RasterTile[],
  view: { x: number; y: number; zoom: number }, size: { width: number; height: number; dpr?: number }, basisDensity = 0) {
  if (!backing.length) return
  const available: readonly T[] = Array.isArray(cached) ? cached : [...cached]
  const extra = referenceSharper(available, view, size, backing)
  if (!extra.length) return
  if (!(basisDensity > 0) || !Number.isFinite(basisDensity)) return extra
  const minZoom = basisDensity * (1 + 1e-9)
  const live = new Map<string, T>()
  for (let i = 0; i < available.length; i++) live.set(available[i].key, available[i])
  const seen = new Set<string>()
  const kept: T[] = []
  const keptVisible: { x: number; y: number; width: number; height: number }[] = []
  let maxCombinedZoom = 0
  for (let i = 0; i < backing.length; i++) {
    const current = live.get(backing[i].key)
    if (!current || seen.has(current.key) || !(current.zoom > minZoom)) continue
    const visible = tileVisibleWorld(current, view, size)
    if (!visible) continue
    seen.add(current.key)
    kept.push(current)
    keptVisible.push(visible)
    if (current.zoom > maxCombinedZoom) maxCombinedZoom = current.zoom
  }
  const fresh: T[] = []
  for (let i = 0; i < extra.length; i++) {
    const tile = extra[i]
    if (!seen.has(tile.key) && tile.zoom > minZoom) {
      fresh.push(tile)
      if (tile.zoom > maxCombinedZoom) maxCombinedZoom = tile.zoom
    }
  }
  if (!fresh.length) return
  if (!kept.length) return fresh
  const survivingKept: T[] = []
  const finer: T[] = []
  for (let i = 0; i < kept.length; i++) {
    const tile = kept[i]
    const threshold = tile.zoom * (1 + 1e-9)
    if (threshold >= maxCombinedZoom) {
      survivingKept.push(tile)
      if (survivingKept.length >= 24) break
      continue
    }
    finer.length = 0
    for (let j = 0; j < kept.length; j++) {
      if (j !== i && kept[j].zoom > threshold) finer.push(kept[j])
    }
    for (let j = 0; j < fresh.length; j++) {
      if (fresh[j].zoom > threshold) finer.push(fresh[j])
    }
    if (!finer.length || !tilesCoverBounds(finer, keptVisible[i], threshold)) {
      survivingKept.push(tile)
      if (survivingKept.length >= 24) break
    }
  }
  return survivingKept.length ? [...survivingKept, ...fresh] : fresh
}

test('zoom-in partial tiles and underlay improvement preserve exact results and order', () => {
  const rand = random(0x201d)
  for (let trial = 0; trial < 80; trial++) {
    const { view, size, candidates, shown } = randomScene(rand)
    const display = { ...size, dpr: pick(rand, [undefined, 1, 2]) }
    const backing = [...shown, ...candidates.slice(0, 4)]
    const basisDensity = pick(rand, [0, 0.5, 1, 2, 4])
    expect(zoomInPartialTiles(candidates, backing, view, display, basisDensity))
      .toEqual(referenceZoomInPartialTiles(candidates, backing, view, display, basisDensity))
    const previous = { view: { x: 0, y: 0, zoom: pick(rand, [0.5, 1, 2, 4]) }, dpr: pick(rand, [1, 2]) }
    const pictureDensity = pick(rand, [undefined, 0.25, 1, 2, 4])
    const density = pictureDensity !== undefined && pictureDensity > 0 ? pictureDensity : previous.view.zoom * previous.dpr
    const referenceImproves = (() => {
      if (!(density > 0) || !Number.isFinite(density)) return false
      const minZoom = density + 1e-6
      const invZoom = 1 / view.zoom
      const viewLeft = -view.x * invZoom, viewTop = -view.y * invZoom
      const viewRight = (size.width - view.x) * invZoom, viewBottom = (size.height - view.y) * invZoom
      for (const tile of candidates) {
        if (!(tile.zoom > minZoom)) continue
        const gutter = tile.gutter ?? 1
        const tileInv = 1 / tile.zoom
        const coreX = (tile.x + gutter - (tile.phaseX ?? 0)) * tileInv
        const coreY = (tile.y + gutter - (tile.phaseY ?? 0)) * tileInv
        const x = Math.max(coreX, viewLeft), y = Math.max(coreY, viewTop)
        const right = Math.min(coreX + (tile.width - 2 * gutter) * tileInv, viewRight)
        const bottom = Math.min(coreY + (tile.height - 2 * gutter) * tileInv, viewBottom)
        if (!(right > x) || !(bottom > y)) continue
        if (!tilesCoverBounds(shown, { x, y, width: right - x, height: bottom - y }, tile.zoom)) return true
      }
      return false
    })()
    expect(zoomUnderlayImproves(previous, candidates, view, display, shown, pictureDensity)).toBe(referenceImproves)
  }
})

test('outward preview coverage keeps the same filtering with lazy plain allocation', () => {
  const rand = random(0x0a7d)
  for (let trial = 0; trial < 100; trial++) {
    const { view, size, candidates } = randomScene(rand)
    const previewMask = candidates.map(() => rand() < 0.35)
    const tiles = candidates.map((tile, i) => previewMask[i] ? { ...tile, viewportPreview: true as const } : tile)
    const density = pick(rand, [0, 0.5, 1, 2, 3, Number.NaN])
    const minimum = pick(rand, [0, 0.5, 1, 2])
    const plain = tiles.filter(tile => !tile.viewportPreview)
    const expected = (() => {
      if (!Number.isFinite(density) || density <= 0) return false
      const bounds = { x: -view.x / view.zoom, y: -view.y / view.zoom, width: size.width / view.zoom, height: size.height / view.zoom }
      return tilesCoverBounds(plain, bounds, Math.max(minimum, density / MAX_PREVIEW_SCALE_RATIO))
    })()
    expect(coversOutwardPreview(tiles, view, size.width, size.height, density, minimum)).toBe(expected)
  }
})
