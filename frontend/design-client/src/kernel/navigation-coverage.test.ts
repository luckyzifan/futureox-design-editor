import { expect, test, vi } from 'vitest'
import { coversOutwardPreview, captureMostlyOffscreen, captureVisibleFraction, deferCoveredOutwardPreview, isDecodedImageBudgetError, liveNavigationCapture, navigationCoverageTiles, navigationHasCoverage, navigationCoverageFlight, navigationReadyDensity, previewUnderlayHides, retainedPressureError, retainedPreviewStatus, viewportOverlapFraction } from './navigation-coverage'
import { presentKernelStatus } from '../canvas-status-label'
import { navigationPreviewDensity } from './navigation-zoom'
import { focusTileDuringZoom } from './zoom-underlay'
import { tileComputationKey } from './tile-computation-key'
import { compositeDrawPlan, compositeRasterQuad } from './gpu/composite-draw-plan'
import { physicalCoverage } from './gpu/physical-coverage'

test('settled native detail can revoke only an unfinished lower-density capture', async () => {
  let cancelled = 0, finished = false
  const flight = navigationCoverageFlight({}, 1, { zoom: .5, rasterScale: .5,
    bounds: { x: 0, y: 0, width: 1000, height: 640 }, cancel: () => cancelled++ })
  void flight.done.then(() => { finished = true })
  expect(flight.cancelForNative(.5)).toBe(false)
  expect(flight.cancelForNative(1)).toBe(true)
  expect(flight.cancelForNative(1)).toBe(false)
  await Promise.resolve()
  expect(cancelled).toBe(1)
  expect(finished).toBe(false)
  flight.finish()
  await flight.done
  expect(finished).toBe(true)
})

test('a zoom-in capture more than the preview ratio behind the live camera yields, and a nearer one stays', () => {
  let cancelled = 0
  const flight = navigationCoverageFlight({}, 1, { zoom: 0.403, bounds: { x: 0, y: 0, width: 1000, height: 640 }, cancel: () => cancelled++ })
  expect(flight.cancelStaleZoomIn({ x: 0, y: 0, zoom: 0.7 })).toBe(false)
  expect(flight.cancelStaleZoomIn({ x: 0, y: 0, zoom: 0.806 })).toBe(false)
  expect(cancelled).toBe(0)
  expect(flight.cancelStaleZoomIn({ x: 0, y: 0, zoom: 3.942 })).toBe(true)
  expect(cancelled).toBe(1)
  expect(flight.cancelStaleZoomIn({ x: 0, y: 0, zoom: 3.942 })).toBe(false)
  const delivered = navigationCoverageFlight({}, 1, { zoom: 0.403, bounds: { x: 0, y: 0, width: 10, height: 10 }, cancel: () => { throw Error('delivered capture cancelled') } })
  delivered.tile = {}
  expect(delivered.cancelStaleZoomIn({ x: 0, y: 0, zoom: 8 })).toBe(false)
  expect(navigationCoverageFlight({}, 1).cancelStaleZoomIn({ x: 0, y: 0, zoom: 4 })).toBe(false)
  expect(flight.cancelStaleZoomIn({ x: 0, y: 0, zoom: Number.NaN })).toBe(false)
})

test('quiet native work revokes only an undelivered optional capture, retaining its physical fence',async()=>{
  let cancelled=0,done=false
  const capture={zoom:32,bounds:{x:0,y:0,width:1024,height:512},cancel:()=>cancelled++}
  const flight=navigationCoverageFlight<object>({},1,capture)
  void flight.done.then(()=>{done=true})
  expect(flight.cancelForNative()).toBe(true)
  expect(cancelled).toBe(1);expect(flight.cancellationRequested).toBe(true)
  expect(flight.cancelForNative()).toBe(false)
  await Promise.resolve();expect(done).toBe(false)
  flight.finish();await flight.done;expect(done).toBe(true)
  const delivered=navigationCoverageFlight<object>({},1,capture)
  delivered.tile={};expect(delivered.cancelForNative()).toBe(false)
  delivered.finish();expect(delivered.cancelForNative()).toBe(false)
  expect(navigationCoverageFlight({},1).cancelForNative()).toBe(false)
  expect(cancelled).toBe(1)
})

test('large reversal revokes only the optional narrow capture and retains its physical completion fence',async()=>{
  let cancelled=0,done=false
  const flight=navigationCoverageFlight({},1,{zoom:8,bounds:{x:0,y:0,width:128,height:64},cancel:()=>cancelled++})
  void flight.done.then(()=>{done=true})
  expect(flight.cancelObsoleteZoomOut({x:0,y:0,zoom:6},1024,512,2)).toBe(false)
  expect(flight.cancelObsoleteZoomOut({x:0,y:0,zoom:4},1024,512,2)).toBe(true)
  expect(cancelled).toBe(1);expect(flight.cancellationRequested).toBe(true)
  await Promise.resolve();expect(done).toBe(false)
  expect(flight.cancelObsoleteZoomOut({x:0,y:0,zoom:2},1024,512,2)).toBe(false)
  flight.finish();await flight.done;expect(done).toBe(true)
})

test('a large pan yields an undelivered capture that misses the newest viewport', () => {
  let cancelled = 0
  const flight = navigationCoverageFlight({}, 1, {
    zoom: 2, bounds: { x: 0, y: 0, width: 512, height: 256 }, cancel: () => cancelled++,
  })
  expect(viewportOverlapFraction({ x: 0, y: 0, width: 512, height: 256 }, { x: -40, y: 0, zoom: 2 }, 1024, 512)).toBeGreaterThan(0.5)
  expect(flight.cancelMissedViewport({ x: -40, y: 0, zoom: 2 }, 1024, 512)).toBe(false)
  expect(flight.cancelMissedViewport({ x: -700, y: 0, zoom: 2 }, 1024, 512)).toBe(true)
  expect(cancelled).toBe(1)
  expect(flight.cancelMissedViewport({ x: -700, y: 0, zoom: 2 }, 1024, 512)).toBe(false)
  const delivered = navigationCoverageFlight({}, 1, {
    zoom: 2, bounds: { x: 0, y: 0, width: 512, height: 256 }, cancel: () => { throw Error('delivered capture stays') },
  })
  delivered.tile = {}
  expect(delivered.cancelMissedViewport({ x: -700, y: 0, zoom: 2 }, 1024, 512)).toBe(false)
  expect(navigationCoverageFlight({}, 1).cancelMissedViewport({ x: 0, y: 0, zoom: 1 }, 100, 100)).toBe(false)
  expect(flight.cancelMissedViewport({ x: 0, y: 0, zoom: Number.NaN }, 100, 100)).toBe(false)
})

test('an active gesture keeps a pure zoom-out and yields a pan that leaves that sample', () => {
  let cancelled = 0
  const flight = navigationCoverageFlight({}, 1, {
    zoom: 2, bounds: { x: 0, y: 0, width: 512, height: 256 }, cancel: () => cancelled++,
  })
  // Zoom 2 at the origin still sits inside a centered zoom-out to 1.
  const zoomed = { x: 256, y: 128, zoom: 1 }
  expect(captureVisibleFraction({ x: 0, y: 0, width: 512, height: 256 }, zoomed, 1024, 512)).toBe(1)
  expect(flight.cancelMissedViewport(zoomed, 1024, 512, 0.5, true)).toBe(false)
  expect(flight.cancelMissedViewport({ x: -40, y: 0, zoom: 2 }, 1024, 512, 0.5, true)).toBe(false)
  expect(flight.cancelMissedViewport({ x: -700, y: 0, zoom: 3 }, 1024, 512, 0.5, true)).toBe(false)
  expect(cancelled).toBe(0)
  // The same sample is off the live viewport after the long pan, even though
  // its zoom has not caught the zoom-out yet.
  const panned = { x: -700, y: 0, zoom: 1 }
  expect(captureVisibleFraction({ x: 0, y: 0, width: 512, height: 256 }, panned, 1024, 512)).toBe(0)
  expect(flight.cancelMissedViewport(panned, 1024, 512, 0.5, true)).toBe(true)
  expect(cancelled).toBe(1)
  expect(flight.cancelMissedViewport(panned, 1024, 512, 0.5, true)).toBe(false)
  expect(liveNavigationCapture({ x: 0, y: 0, zoom: 2 }, zoomed, 1024, 512)).toEqual({ x: 0, y: 0, zoom: 2 })
  expect(liveNavigationCapture({ x: 0, y: 0, zoom: 2 }, panned, 1024, 512)).toEqual(panned)
  expect(liveNavigationCapture({ x: 0, y: 0, zoom: 2 }, { x: -700, y: 0, zoom: 2 }, 1024, 512)).toEqual({ x: -700, y: 0, zoom: 2 })
  expect(liveNavigationCapture({ x: 0, y: 0, zoom: 2 }, { x: -40, y: 0, zoom: 2 }, 1024, 512)).toEqual({ x: 0, y: 0, zoom: 2 })
  expect(captureMostlyOffscreen({ x: 0, y: 0, width: 512, height: 256 }, panned, 1024, 512)).toBe(true)
  expect(captureMostlyOffscreen({ x: 0, y: 0, width: 512, height: 256 }, zoomed, 1024, 512)).toBe(false)
  expect(captureMostlyOffscreen({ x: 0, y: 0, width: 512, height: 256 }, panned, 1024, 512, Number.NaN)).toBe(false)
  expect(liveNavigationCapture({ x: Number.NaN, y: 0, zoom: 2 }, panned, 1024, 512)).toEqual({ x: Number.NaN, y: 0, zoom: 2 })
})

test('a covering capture and finished/capture-free flights never spend reversal cancellation',()=>{
  const source={zoom:8,bounds:{x:-200,y:-200,width:1000,height:1000},cancel:()=>{throw Error('Unexpected cancel')}}
  const flight=navigationCoverageFlight({},1,source)
  expect(flight.cancelObsoleteZoomOut({x:0,y:0,zoom:4},1024,512,2)).toBe(false)
  flight.finish()
  expect(flight.cancelObsoleteZoomOut({x:0,y:0,zoom:1},1024,512)).toBe(false)
  expect(navigationCoverageFlight({},1).cancelObsoleteZoomOut({x:0,y:0,zoom:1},1024,512)).toBe(false)
})

const document = {}, client = {}
const owner = { document, client, revision: 4, resident: true, device: '11/1/1' }
const tile = { key: 'high-zoom', document, revision: 4, x: 0, y: 0, width: 1024, height: 512,
  zoom: 32, gutter: 0, gpuTile: 1, residentDevice: { client, key: '11/1/1' } }

test('a ready viewport can defer the stale 1001% preview during outward motion at 751%', () => {
  const sample = { x: -5122.8087351521445, y: -8601.714857963055, zoom: 10.014159084591377 }
  const live = { x: -3740.789870899356, y: -6351.392210458063, zoom: 7.508231860198289 }
  const width = 799, height = 782
  const overview = { ...tile, key: 'startup-preview', x: -193.3766909469303, y: -55.06763787721127,
    width, height, zoom: 0.3740894901144641 }
  const ready = new Set([overview.key])
  const residents = navigationCoverageTiles([overview], ready, owner)
  const capture = liveNavigationCapture(sample, live, width, height)
  expect(capture).toEqual(sample)
  expect(navigationHasCoverage(residents, live, width, height, navigationReadyDensity(capture.zoom, 2, width, height))).toBe(false)
  expect(deferCoveredOutwardPreview(residents, capture.zoom, live, width, height, true)).toBe(true)
  const foreign = navigationCoverageTiles([overview], ready, { ...owner, device: '12/1/1' })
  expect(deferCoveredOutwardPreview(foreign, capture.zoom, live, width, height, true)).toBe(false)
  expect(deferCoveredOutwardPreview([{ ...overview, width: 1 }], capture.zoom, live, width, height, true)).toBe(false)
  expect(deferCoveredOutwardPreview(residents, capture.zoom, live, width, height, false)).toBe(false)
  expect(deferCoveredOutwardPreview(residents, 7.8, live, width, height, true)).toBe(false)
  expect(deferCoveredOutwardPreview(residents, capture.zoom, { ...live, zoom: 0.8 }, width, height, true)).toBe(false)
  expect(deferCoveredOutwardPreview(residents, capture.zoom, { ...live, zoom: 9 }, width, height, true)).toBe(false)
})

test.each([1, 2, 3, 4, 5])('32x dwell crop does not certify newly exposed %ix viewport', zoom => {
  const residents = navigationCoverageTiles([tile], new Set([tile.key]), owner)
  expect(navigationHasCoverage(residents, { x: 0, y: 0, zoom: 32 }, 1024, 512)).toBe(true)
  expect(navigationHasCoverage(residents, { x: 0, y: 0, zoom }, 1024, 512)).toBe(false)
  const covering = { ...tile, key: 'wide', zoom }
  expect(navigationHasCoverage([...residents, covering], { x: 0, y: 0, zoom }, 1024, 512)).toBe(true)
  expect(navigationHasCoverage([...residents, covering], { x: 0, y: 0, zoom }, 1024, 512, zoom * 2)).toBe(false)
})

test.each(['document', 'revision', 'page/session-contract', 'device', 'client', 'not-ready', 'unknown-device'] as const)(
  'continuity reuse rejects %s without falsely certifying coverage', kind => {
    const next = { ...owner }
    if (kind === 'document') next.document = {}
    if (kind === 'revision' || kind === 'page/session-contract') next.revision++
    if (kind === 'device') next.device = '11/2/2'
    if (kind === 'client') next.client = {}
    if (kind === 'unknown-device') next.device = ''
    expect(navigationCoverageTiles([tile], new Set(kind === 'not-ready' ? [] : [tile.key]), next)).toEqual([])
  })

test('one-pixel uncovered strip is not full coverage, including fractional cameras', () => {
  const view = { x: .25, y: -.125, zoom: 2 }
  const full = { ...tile, zoom: 2, x: -.25, y: .125 }
  expect(navigationHasCoverage([full], view, 1024, 512)).toBe(true)
  expect(navigationHasCoverage([{ ...full, width: 1023 }], view, 1024, 512)).toBe(false)
})

test('pointer release keeps a covering capture, different zoom, or delivered pixels', () => {
  const base = { x: 0, y: 0, zoom: .25 }
  const cancel = vi.fn()
  const flight = navigationCoverageFlight<object>({}, 1, {
    zoom: base.zoom, bounds: { x: 0, y: 0, width: 4096, height: 2048 }, cancel,
  })
  expect(flight.cancelShiftedPan(base, 1024, 512)).toBe(false)
  expect(flight.cancelShiftedPan({ x: -220, y: 0, zoom: .5 }, 1024, 512)).toBe(false)
  flight.tile = {}
  expect(flight.cancelShiftedPan({ ...base, x: -220 }, 1024, 512)).toBe(false)
  expect(cancel).not.toHaveBeenCalled()
})

test('low-density residents do not count as finished coverage for a zoomed-out viewport', () => {
  const overview = { ...tile, key: 'overview', zoom: 0.02, width: 2048, height: 1024 }
  const view = { x: 0, y: 0, zoom: 0.06 }
  expect(navigationHasCoverage([overview], view, 1024, 512)).toBe(true)
  expect(navigationHasCoverage([overview], view, 1024, 512, navigationReadyDensity(view.zoom, 1, 1024, 512))).toBe(false)
  expect(navigationReadyDensity(0.02, 2, 1600, 900)).toBeLessThan(0.05)
  expect(previewUnderlayHides({ document, revision: 4 }, { document, revision: 4 })).toBe(false)
  expect(previewUnderlayHides({ document, revision: 3 }, { document, revision: 4 })).toBe(true)
  expect(retainedPressureError(Error('Compositing memory budget exceeded'))).toBe(true)
  expect(retainedPressureError(Error('Combined filter dependency halo exceeds 2048 device pixels'))).toBe(true)
  expect(retainedPressureError(Error('Layer surface exceeds 16 million pixels'))).toBe(true)
  expect(retainedPressureError(Error('Page not found'))).toBe(false)
  expect(retainedPressureError(Error('GPU 浮点图片内存预算超限'))).toBe(true)
  expect(retainedPressureError(Error('webgpu: GPU 浮点图片内存预算超限'))).toBe(true)
  expect(retainedPreviewStatus(Error('GPU 浮点图片内存预算超限'))).toBe('GPU 浮点图片内存预算超限，已保留可用预览')
  expect(presentKernelStatus('GPU 浮点图片内存预算超限，已保留可用预览', 'en')).toBe('GPU float-image memory budget exceeded. The usable preview is kept.')
  expect(retainedPreviewStatus(Error('Layer surface exceeds 16 million pixels'))).toBe('当前视口精修受限，已保留缓存画面')
  expect(presentKernelStatus('当前视口精修受限，已保留缓存画面', 'en')).toBe('Viewport detail is limited. The cached picture is kept.')
  expect(retainedPressureError(Error('GPU 表面内存预算超限'))).toBe(false)
})

test('bounded coverage density is temporary and never raises the native sampling contract', () => {
  for (const [width, height, dpr] of [[1024, 512, 2], [3840, 2160, 2], [16000, 9000, 3]]) {
    const density = navigationPreviewDensity(dpr, width, height)
    expect(density).toBeLessThanOrEqual(dpr)
    expect(width * height * density * density).toBeLessThanOrEqual(1_048_577)
    expect(Math.max(width, height) * density).toBeLessThanOrEqual(2048)
  }
})

test('flight completion is idempotent and carries no readiness or exact certificate', async () => {
  const flight = navigationCoverageFlight<object>({}, 3)
  let done = false
  void flight.done.then(() => { done = true })
  await Promise.resolve(); expect(done).toBe(false)
  flight.tile = tile
  await Promise.resolve(); expect(done).toBe(false)
  flight.finish(); flight.finish(); await flight.done
  expect(done).toBe(true)
})


test('production one-pixel gutters do not fill a missing native seam', () => {
  const view = { x: 0, y: 0, zoom: 1 }
  const left = { ...tile, key: 'left', x: -1, y: -1, width: 514, height: 514, zoom: 1, gutter: 1 }
  const right = { ...left, key: 'right', x: 511 }
  expect(navigationHasCoverage([left, right], view, 1024, 512)).toBe(true)
  expect(navigationHasCoverage([left, { ...right, x: 512 }], view, 1024, 512)).toBe(false)
  const ready = new Set([left.key])
  expect(navigationHasCoverage(navigationCoverageTiles([left, right], ready, owner), view, 1024, 512)).toBe(false)
})

test('geometry admission is never a clipped submitted-fragment coverage certificate', () => {
  const full = { ...tile, zoom: 1, serial: 1, bytes: new Uint8Array() }
  const view = { x: 0, y: 0, zoom: 1 }
  expect(navigationHasCoverage([full], view, 1024, 512)).toBe(true)
  const draws = compositeDrawPlan([{ tile: full, active: true, layer: 0, gutter: 0,
    clip: { left: 0, top: 0, width: 1023, height: 512 } }], view, 1024, 512)
  const rows = draws.map(row => ({ ...compositeRasterQuad(row.placement, row.clip, 1024, 512, 1)!, native: false }))
  expect(physicalCoverage(rows, 1024, 512)).toEqual({ pixelCoverageComplete: false, nativeCoverageComplete: false })
})

test('reversal needs complete ordinary resident coverage within the preview scale limit', () => {
  const view = { x: 0, y: 0, zoom: 1 }
  const left = { ...tile, width: 512, zoom: 1 }
  const right = { ...left, key: 'right', x: 512 }
  const covers = (tiles: (typeof left & { viewportPreview?: true })[], density = 1.8) =>
    coversOutwardPreview(navigationCoverageTiles(tiles, new Set([left.key, right.key]), owner),
      view, 1024, 512, density)
  expect(covers([left, right])).toBe(true)
  expect(covers([left, { ...right, x: 513 }])).toBe(false)
  expect(covers([left, { ...right, viewportPreview: true }])).toBe(false)
  expect(covers([left, { ...right, revision: 3 }])).toBe(false)
  expect(covers([left, { ...right, residentDevice: { client, key: 'other' } }])).toBe(false)
  expect(covers([left, right], 2.1)).toBe(false)
  expect(covers([left, right], NaN)).toBe(false)
})

test('decoded image budget refusals stay recognizable retained pressure only for exact kernel messages', () => {
  const decoded = 'Decoded image budget exceeded: 4096x2731 source pixels cannot fit without loss; automatic downsampling is disabled'
  expect(isDecodedImageBudgetError(Error(decoded))).toBe(true)
  expect(isDecodedImageBudgetError(`Error: webgpu: ${decoded}`)).toBe(true)
  expect(isDecodedImageBudgetError(Error('Decoded image budget exceeded'))).toBe(true)
  expect(isDecodedImageBudgetError(Error('Decoded image budget exceeded: private payload'))).toBe(false)
  expect(isDecodedImageBudgetError(Error('private Decoded image budget exceeded'))).toBe(false)
  expect(retainedPressureError(Error(decoded))).toBe(true)
  expect(retainedPressureError(Error('Decoded image budget exceeded: private payload'))).toBe(false)
  expect(retainedPreviewStatus(Error(decoded))).toBe('图片解码超出像素预算，当前画面已保留')
  expect(presentKernelStatus(retainedPreviewStatus(Error(decoded)), 'zh-CN')).toBe('图片解码超出像素预算，当前画面已保留')
  expect(presentKernelStatus(retainedPreviewStatus(Error(decoded)), 'en')).toBe('Decoded image budget exceeded. The current picture is retained.')
  expect(presentKernelStatus(`Error: ${decoded}`, 'zh-CN')).toBe('图片解码超出像素预算，当前画面已保留')
  expect(presentKernelStatus(`Error: webgpu: ${decoded}`, 'en')).toBe('Decoded image budget exceeded. The current picture is retained.')
  // Existing compositing pressure behavior remains unchanged.
  expect(retainedPressureError(Error('Compositing memory budget exceeded'))).toBe(true)
  expect(retainedPreviewStatus(Error('Compositing memory budget exceeded'))).toBe('当前视口精修受限，已保留缓存画面')
})

test('a bounded moving crop keeps the Figma camera key separate from both parent and next phase', () => {
  const view = { x: -64, y: -64, zoom: 2 }
  const previous = { x: 0, y: 0, zoom: 1 }
  const parent = { ...tile, x: -1, y: -1, gutter: 1, width: 514, height: 514, zoom: 4,
    phaseX: 0.25, phaseY: 0.75 }
  const crop = (shift: number) => {
    const key = tileComputationKey(parent, { x: -128 + shift, y: -128, zoom: 4 }, true)
    const focused = focusTileDuringZoom([{ ...parent, key }], view, previous, { width: 200, height: 200 })!
    expect(focused).toMatchObject({ zoom: 4, width: 162, height: 162, phaseX: 0.25, phaseY: 0.75, gutter: 1 })
    expect(focused.key).not.toBe(key)
    expect(focused.key.startsWith(key + '/')).toBe(true)
    expect(navigationHasCoverage([focused], view, 200, 200)).toBe(false)
    return focused.key
  }
  expect(crop(0)).not.toBe(crop(0.25))
})
