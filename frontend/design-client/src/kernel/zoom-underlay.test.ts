import { expect, test } from 'vitest'
import { sharperCoverageFrame } from './coverage-stack'
import type { RasterTile } from './tile-cache'
import { focusTileDuringZoom, focusTilesDuringZoom, hasCachedMaximumZoomCoverage, retainedPreviewUnderlay, zoomInCanShowReadyTile, zoomInPartialTiles, zoomUnderlayImproves } from './zoom-underlay'

const view = { x: 0, y: 0, zoom: 8 }
const size = { width: 800, height: 600, dpr: 2 }

function tile(key: string, zoom: number, x: number, y: number, span: number): RasterTile {
  return { key, x, y, width: span, height: span, zoom, gutter: 1 }
}

test('moving inward refines the off-center wheel anchor without moving the exact tile lattice', () => {
  const tiles = [tile('left', 4, -1, -1, 514), tile('right', 4, 511, -1, 514)]
  const oldView = { x: 0, y: 0, zoom: 1 }
  const newView = { x: -180, y: -70, zoom: 2 }
  const viewport = { width: 200, height: 100 }
  const focus = focusTileDuringZoom(tiles, newView, oldView, viewport)
  expect(focus).toMatchObject({ key: 'right/640:160:162:162/zoom-focus', x: 639, y: 159, width: 162, height: 162, zoom: 4, gutter: 1 })
  expect(tiles[1]).toEqual(tile('right', 4, 511, -1, 514))
  expect(focusTileDuringZoom(tiles, oldView, newView, viewport)).toBeUndefined()
})

test('an inward focus at a world-tile seam gets the full bounded native crop', () => {
  const tileAtSeam = tile('parent', 4, -1, -1, 514)
  const previous = { x: 0, y: 0, zoom: 1 }
  const view = { x: -127, y: -126, zoom: 2 }
  const focus = focusTileDuringZoom([tileAtSeam], view, previous, { width: 400, height: 300 })
  expect(focus).toMatchObject({ x: 351, y: 351, width: 162, height: 162, zoom: 4, gutter: 1 })
  // Reuse the actual tile identity when the entire input already fits this turn.
  const compact = tile('compact', 4, 479, 479, 34)
  expect(focusTileDuringZoom([compact], view, previous, { width: 400, height: 300 })).toBe(compact)
})


test('a moving zoom can reuse the native window at the same wheel anchor', () => {
  const previous = { x: 0, y: 0, zoom: 1 }
  const view = { x: -128, y: -96, zoom: 2 }
  const size = { width: 256, height: 192, dpr: 2 }
  const first = { ...tile('left', 512, 65279, 48959, 258), height: 386 }
  const last = { ...tile('right', 512, 65535, 48959, 258), height: 386 }
  expect(hasCachedMaximumZoomCoverage([first, last], view, previous, size)).toBe(true)
  expect(hasCachedMaximumZoomCoverage([first], view, previous, size)).toBe(false)
  expect(hasCachedMaximumZoomCoverage([first, { ...last, zoom: 256 }], view, previous, size)).toBe(false)
  expect(hasCachedMaximumZoomCoverage([first, last], { ...view, x: -150 }, previous, size)).toBe(false)
  expect(hasCachedMaximumZoomCoverage([first, last], { ...view, x: -300 }, previous, size)).toBe(false)
  expect(hasCachedMaximumZoomCoverage([first, last], previous, view, size)).toBe(false)
})

test('the underlay uv is the new viewport inside the retained device texture', () => {
  // Same numbers as the kernel underlay_uv fixture.
  const uv = retainedPreviewUnderlay({
    view: { x: 0, y: 0, zoom: 1 }, width: 128, height: 128, dpr: 2, textureWidth: 256, textureHeight: 256,
  }, {
    view: { x: -192, y: -192, zoom: 4 }, width: 128, height: 128, dpr: 2,
  })
  expect(uv).toEqual({ u0: 0.375, v0: 0.375, u1: 0.625, v1: 0.625 })
  expect(retainedPreviewUnderlay({
    view: { x: 0, y: 0, zoom: 4 }, width: 128, height: 128, dpr: 2, textureWidth: 256, textureHeight: 256,
  }, {
    view: { x: 0, y: 0, zoom: 1 }, width: 128, height: 128, dpr: 2,
  })).toBeUndefined()
})

test('a ready tile may replace the stretch before the preview ratio, and an equal zoom may not', () => {
  expect(zoomInCanShowReadyTile(1, 1.5)).toBe(true)
  expect(zoomInCanShowReadyTile(1, 2)).toBe(true)
  expect(zoomInCanShowReadyTile(1, 1)).toBe(false)
  expect(zoomInCanShowReadyTile(0, 2)).toBe(false)
  expect(zoomInCanShowReadyTile(Number.NaN, 2)).toBe(false)
})

test('a ready finer tile is shown even when the retained texture is no longer in the cache', () => {
  const backing = tile('backing', 1, 0, 0, 800)
  const ready = tile('ready', 4, 0, 0, 200)
  expect(sharperCoverageFrame([ready], [backing], view, size)).toBeUndefined()
  expect(zoomInPartialTiles([ready], [backing], view, size)?.map(item => item.key)).toEqual(['ready'])
  expect(zoomInPartialTiles([backing], [backing], view, size)).toBeUndefined()
  expect(zoomInPartialTiles([ready], [], view, size)).toBeUndefined()
})

test('a later ready tile is published with the earlier one over the original picture', () => {
  const camera = { x: 0, y: 0, zoom: 4 }
  const display = { width: 800, height: 600, dpr: 2 }
  const picture = tile('picture', 2, -1, -1, 4000)
  const first = tile('first', 8, -1, -1, 514)
  const second = tile('second', 8, 511, -1, 514)
  // Without the original picture's density, the first ready tile is treated as
  // the picture and the next publish drops it.
  const dropped = zoomInPartialTiles([picture, first, second], [first], camera, display)?.map(item => item.key) ?? []
  expect(dropped).toContain('second')
  expect(dropped).not.toContain('first')
  const kept = zoomInPartialTiles([picture, first, second], [first], camera, display, 2)?.map(item => item.key) ?? []
  expect(kept).toEqual(['first', 'second'])
  expect(zoomUnderlayImproves({ view: { x: 0, y: 0, zoom: 4 }, dpr: 2 }, [second], camera, display, [first])).toBe(false)
  expect(zoomUnderlayImproves({ view: { x: 0, y: 0, zoom: 4 }, dpr: 2 }, [second], camera, display, [first], 2)).toBe(true)
})

test('a partial finer tile improves the underlay and a same-density tile does not', () => {
  const previous = { view: { x: 0, y: 0, zoom: 1 }, dpr: 1 }
  const target = { x: 0, y: 0, zoom: 2 }
  const size = { width: 8, height: 8 }
  const old = tile('old', 1, -1, -1, 18)
  const narrow = tile('detail', 2, -1, -1, 4)
  expect(zoomUnderlayImproves(previous, [narrow], target, size, [old])).toBe(true)
  expect(zoomUnderlayImproves(previous, [{ ...narrow, zoom: 1 }], target, size, [old])).toBe(false)
  expect(zoomUnderlayImproves(previous, [], target, size, [old])).toBe(false)
})

test('multi-octave zoom-in culls completely covered intermediate underlay tiles while keeping uncovered margins', () => {
  const display = { width: 320, height: 320, dpr: 2 }
  const picture = tile('picture-1x', 2, -1, -1, 4098)
  const octave4x = tile('octave-4x', 8, -1, -1, 2562)
  const focal16x = tile('focal-16x', 32, -1, -1, 162)

  // At 8x zoom (visible world 40x40), focal16x covers [0..5]x[0..5], leaving
  // the rest of octave4x visible in the margin -> both must stay on screen.
  const partialView = { x: 0, y: 0, zoom: 8 }
  const withMargin = zoomInPartialTiles(
    [picture, octave4x, focal16x],
    [octave4x],
    partialView,
    display,
    2,
  )?.map(item => item.key)
  expect(withMargin).toEqual(['octave-4x', 'focal-16x'])

  // Once continuous zoom reaches 32x and a full 16x/32x tile covers the entire
  // 10x10 visible world window, octave4x is 100% occluded and pruned.
  const deepView = { x: 0, y: 0, zoom: 32 }
  const covering16x = tile('covering-16x', 32, -1, -1, 514)
  const pruned = zoomInPartialTiles(
    [picture, octave4x, covering16x],
    [octave4x],
    deepView,
    display,
    2,
  )?.map(item => item.key)
  expect(pruned).toEqual(['covering-16x'])
})

test('focusTilesDuringZoom builds a cursor-centered 2x2 focal patch ordered closest-to-anchor first (#59/#1507)', () => {
  const tiles = [
    tile('tl', 4, -1, -1, 514),
    tile('tr', 4, 511, -1, 514),
    tile('bl', 4, -1, 511, 514),
    tile('br', 4, 511, 511, 514),
  ]
  const oldView = { x: 0, y: 0, zoom: 1 }
  // Zoom 1 -> 2 anchored near world (128, 128) -> device (512, 512) seam across all 4 tiles!
  const newView = { x: -64, y: -64, zoom: 2 }
  const patch = focusTilesDuringZoom(tiles, newView, oldView, { width: 400, height: 300 }, { side: 256, maxTiles: 4 })
  expect(patch.length).toBeGreaterThanOrEqual(2)
  expect(patch.length).toBeLessThanOrEqual(4)
  for (const crop of patch) {
    expect(crop.zoom).toBe(4)
    expect(crop.width).toBeLessThanOrEqual(258)
    expect(crop.height).toBeLessThanOrEqual(258)
  }
  expect(focusTilesDuringZoom(tiles, oldView, newView, { width: 400, height: 300 }, { side: 256, maxTiles: 4 })).toEqual([])
})

test('focusTilesDuringZoom with maxTiles=2 promotes both sides of an internal 256px seam inside one 512px tile (#1507)', () => {
  const parent = tile('single', 4, -1, -1, 514)
  const oldView = { x: 0, y: 0, zoom: 1 }
  // Zoom 1 -> 2 anchored at screen (64, 32) => world (64, 32) => device (256, 128),
  // right on the internal x=256 seam between left [0..256] and right [256..512] crops.
  const newView = { x: -64, y: -32, zoom: 2 }
  const pair = focusTilesDuringZoom([parent], newView, oldView, { width: 400, height: 300 }, { side: 256, maxTiles: 2 })
  expect(pair).toHaveLength(2)
  expect(pair.map(crop => crop.x).sort((a, b) => a - b)).toEqual([-1, 255])
  expect(pair.every(crop => crop.y === -1 && crop.width === 258 && crop.height === 258)).toBe(true)
  // maxTiles=1 still stays strictly single-crop.
  const single = focusTilesDuringZoom([parent], newView, oldView, { width: 400, height: 300 }, { side: 256, maxTiles: 1 })
  expect(single).toHaveLength(1)
})
