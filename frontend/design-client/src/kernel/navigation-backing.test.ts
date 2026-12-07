// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { canvasOverlayCommands } from '../canvas-overlay-commands'
import { selectionLocalBounds } from '../canvas-view'
import { apply, bounds, boxPoints, scene } from '../geometry'
import { blank, node } from '../model'
import { canDeferActiveZoomComposite, canProjectCoalescedZoom, keepCompleteCameraBacking, NavigationBacking, NAVIGATION_BACKING_BYTES, navigationTileCopySize, redundantActiveZoomComposite } from './navigation-backing'
import { hasVisibleCanvasOverlay } from './gpu/canvas-overlay'
import { navigationOverview, nearOverviewTiles, overviewWarmBatch } from './navigation-overview'
import { ResidentCompositeSurface } from './ResidentCompositeSurface'
import { tilePlacementAtView } from './tile-preview'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('active Figma zoom keeps a reversible basis until released or backed by a wider image', () => {
  const wide = { view: { x: 0, y: 0, zoom: 1 }, width: 200, height: 200, dpr: 2, interaction: false, ids: [1] }
  const narrow = { ...wide, view: { x: -20, y: -20, zoom: 1.2 }, ids: [2] }
  expect(keepCompleteCameraBacking(wide, narrow, true, true, narrow)).toBe(false)
  expect(keepCompleteCameraBacking(wide, narrow, true, true, narrow, undefined, true)).toBe(true)
  expect(keepCompleteCameraBacking(wide, narrow, true, false, narrow, undefined, true)).toBe(false)
  expect(keepCompleteCameraBacking(wide, narrow, true, true, narrow, wide, true)).toBe(false)
})

test('a single small page preview covers fractional and negative world coordinates including both gutters', () => {
  const bounds={x:-410.25,y:358.125,width:1922,height:1080}
  const plan=navigationOverview(bounds,2,751)!
  expect(plan.tiles).toHaveLength(1)
  const tile=plan.tiles[0]
  expect(tile.width*tile.height).toBeLessThanOrEqual(512*512)
  const place=tilePlacementAtView(tile,{x:0,y:0,zoom:tile.zoom})
  expect(place.left+1).toBeCloseTo(bounds.x*tile.zoom,9)
  expect(place.top+1).toBeCloseTo(bounds.y*tile.zoom,9)
  expect(tile.width-2).toBeGreaterThanOrEqual(bounds.width*tile.zoom)
})

test('a large page prepares bounded regional jobs and can seed a distant viewport before the page center', () => {
  const plan=navigationOverview({x:77,y:-271,width:15300,height:4420},2,20082)!
  expect(plan.tiles.length).toBeGreaterThan(1)
  expect(plan.tiles.length).toBeLessThanOrEqual(32)
  expect(plan.tiles.every(tile=>tile.width<=514 && tile.height<=514)).toBe(true)
  const near=nearOverviewTiles(plan.tiles,{x:0,y:0,zoom:1},800,600)
  expect(near[0].x).toBeLessThan(plan.tiles[0].x)
  const warm=overviewWarmBatch(plan.tiles,{x:0,y:0,zoom:1},800,600,tile=>tile!==near[0])
  expect(warm).toEqual(near.slice(1,3))
})

test('a late tile from another revision never paints the navigation backing', async () => {
  const drawImage=vi.fn(), clearRect=vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype as {getContext(kind:'2d'):CanvasRenderingContext2D|null},'getContext').mockReturnValue({drawImage,clearRect} as unknown as CanvasRenderingContext2D)
  const host=document.createElement('main'), backing=new NavigationBacking(host)
  const viewport={view:{x:0,y:0,zoom:1},width:128,height:128}
  const frame={...viewport,dpr:1,interaction:false,ids:[1],preview:false,gpuOverlay:true,navigationBackingBytes:NAVIGATION_BACKING_BYTES}
  const bounds={x:0,y:0,width:512,height:512}
  const tile={key:'a',x:0,y:0,zoom:1,width:130,height:130,gutter:1,gpuTile:1}
  let resolve!: () => void
  const deferred = new Promise<void>(done => {resolve=done})
  const bitmap={width:130,height:130} as ImageBitmap
  const refresh=vi.fn()
  backing.bind({})
  backing.capture(document.createElement('canvas'),frame)
  backing.warm(bounds,[tile],async (_id,use)=>{await deferred;use(bitmap)},refresh)
  backing.bind({})
  resolve();await deferred;await new Promise(resolve=>setTimeout(resolve,0))
  expect(drawImage).not.toHaveBeenCalled()
  expect(refresh).toHaveBeenCalledOnce()
  backing.capture(document.createElement('canvas'),frame)
  backing.warm(bounds,[tile],async (_id,use)=>{use(bitmap)},refresh)
  await new Promise(resolve=>setTimeout(resolve,0))
  expect(drawImage).toHaveBeenCalledOnce()
  backing.show({...frame,preview:true,previewGaps:[{x:0,y:0,width:16,height:16}]},viewport)
  expect(host.querySelector<HTMLElement>('[data-camera-history]')?.style.display).toBe('block')
  backing.bind({})
  expect(host.querySelector<HTMLElement>('[data-camera-history]')?.style.display).toBe('none')
  backing.dispose()
})

test('a complete source preview can replace a narrow view without reusing pixels from the previous revision', () => {
  const clearRect=vi.fn(), drawImage=vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype as {getContext(kind:'2d'):CanvasRenderingContext2D|null},'getContext')
    .mockReturnValue({clearRect,drawImage,save(){},restore(){}} as unknown as CanvasRenderingContext2D)
  const backing=new NavigationBacking(document.createElement('main'))
  const bounds={x:-10,y:20,width:512,height:512}, bitmap={width:256,height:256} as ImageBitmap
  const frame={view:{x:0,y:0,zoom:2},dpr:1,width:200,height:200,ids:[1],interaction:false,navigationBackingBytes:NAVIGATION_BACKING_BYTES}
  const first={},second={}
  backing.bind(first)
  expect(backing.seed(first,bounds,bitmap,0.5,frame)).toBe(true)
  backing.bind(second)
  expect(backing.completeFrame).toBeUndefined()
  expect(backing.seed(first,bounds,bitmap,0.5,frame)).toBe(false)
  expect(backing.seed(second,bounds,bitmap,0.5,frame)).toBe(true)
  expect(clearRect).toHaveBeenCalledTimes(2)
  expect(clearRect.mock.invocationCallOrder[1]).toBeLessThan(drawImage.mock.invocationCallOrder[1])
  expect(backing.completeFrame).toEqual({view:{x:10,y:-20,zoom:1},width:512,height:512})
  backing.dispose()
})

test('a sparse page admits newly painted strips at the requested zoom, but a crop alone cannot replace the last frame', async () => {
  vi.spyOn(HTMLCanvasElement.prototype as {getContext(kind:'2d'):CanvasRenderingContext2D|null},'getContext')
    .mockReturnValue({clearRect(){},drawImage(){}} as unknown as CanvasRenderingContext2D)
  const cache=new NavigationBacking(document.createElement('main'))
  const bounds={x:0,y:0,width:400,height:200}, target={view:{x:0,y:0,zoom:1},width:200,height:100}
  const previous={...target,view:{x:0,y:0,zoom:2},dpr:1,interaction:false,ids:[1],navigationBackingBytes:NAVIGATION_BACKING_BYTES}
  const next={...previous,...target,preview:true,previewGaps:[{x:150,y:0,width:50,height:100}]}
  cache.bind({})
  cache.capture(document.createElement('canvas'),{...previous,gpuOverlay:true})
  expect(cache.canAdvance(previous,next,target,bounds)).toBe(false)
  const tile={key:'region',x:99,y:-1,width:52,height:102,gutter:1,zoom:1,gpuTile:2}
  cache.warm(bounds,[tile],async (_id,use)=>use({width:52,height:102} as ImageBitmap),()=>{})
  await Promise.resolve()
  expect(cache.coversPage(next,target,bounds)).toBe(false)
  expect(cache.canAdvance(previous,next,target,bounds)).toBe(true)
  expect(cache.canAdvance(previous,{...next,previewGaps:[{x:0,y:0,width:200,height:100}]},target,bounds)).toBe(false)
  cache.dispose()
})

test('redundantActiveZoomComposite skips identical coarse GPU composites within 2x coverage and yields on new or denser tiles', () => {
  const backing = {
    presentationId: 'ack:1',
    view: { x: 0, y: 0, zoom: 1 },
    width: 1280,
    height: 820,
    dpr: 2,
    interaction: false,
    preview: false,
    ids: [10, 11, 12],
  }
  const zoomedInCovered = { view: { x: -160, y: -100, zoom: 1.5 }, width: 1280, height: 820, dpr: 2 }
  const coarseTiles = [{ gpuTile: 10, zoom: 2 }, { gpuTile: 11, zoom: 2 }]
  expect(redundantActiveZoomComposite(backing, zoomedInCovered, coarseTiles)).toBe(true)
  // Gap-free preview backing also skips redundant re-composites of itself inside 2x.
  expect(redundantActiveZoomComposite({ ...backing, preview: true, previewGaps: [] }, zoomedInCovered, coarseTiles)).toBe(true)
  // Unknown or non-empty preview gaps, >2x upscale, uncovered zoom-out, new gpuTile, or denser texture must submit.
  expect(redundantActiveZoomComposite({ ...backing, preview: true }, zoomedInCovered, coarseTiles)).toBe(false)
  expect(redundantActiveZoomComposite({ ...backing, preview: true, previewGaps: [{ x: 200, y: 200, width: 16, height: 16 }] }, zoomedInCovered, coarseTiles)).toBe(false)
  expect(redundantActiveZoomComposite(backing, { ...zoomedInCovered, view: { x: -320, y: -200, zoom: 2.1 } }, coarseTiles)).toBe(false)
  expect(redundantActiveZoomComposite(backing, { ...zoomedInCovered, view: { x: 0, y: 0, zoom: 0.8 } }, coarseTiles)).toBe(false)
  expect(redundantActiveZoomComposite(backing, zoomedInCovered, [...coarseTiles, { gpuTile: 99, zoom: 2 }])).toBe(false)
  expect(redundantActiveZoomComposite(backing, zoomedInCovered, [{ gpuTile: 10, zoom: 3 }])).toBe(false)
})

test('canProjectCoalescedZoom projects covered zoom-in and warm outward reversal without bypassing cold zoom-out pin', () => {
  const backing = {
    presentationId: 'ack:1',
    view: { x: 0, y: 0, zoom: 1 },
    width: 1000,
    height: 800,
    dpr: 2,
    interaction: false,
    ids: [1],
  }
  const committed = { x: 0, y: 0, zoom: 1 }
  expect(canProjectCoalescedZoom(backing, { x: -100, y: -80, zoom: 1.4 }, committed, 1000, 800)).toBe(true)
  // Uncovered pan during zoom-in or >2x jump does not project as gap-free zoom.
  expect(canProjectCoalescedZoom(backing, { x: 200, y: 0, zoom: 1.2 }, committed, 1000, 800)).toBe(false)
  expect(canProjectCoalescedZoom(backing, { x: -100, y: -80, zoom: 2.2 }, committed, 1000, 800)).toBe(false)
  // Cold zoom-out stays on committed scheduleCanvasView pin unless warm history proves outward coverage.
  expect(canProjectCoalescedZoom(backing, { x: 50, y: 40, zoom: 0.75 }, committed, 1000, 800, false)).toBe(false)
  expect(canProjectCoalescedZoom(backing, { x: 50, y: 40, zoom: 0.75 }, committed, 1000, 800, true)).toBe(true)
})

test('mounted ResidentCompositeSurface skips redundant active zoom composites with real canvasOverlayCommands and submits on settle', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {}
    getContext() { return null }
  })
  vi.stubGlobal('ImageBitmapRenderingContext', class {})
  const bitmapContext = { transferFromImageBitmap: vi.fn() } as unknown as ImageBitmapRenderingContext
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) =>
    kind === 'bitmaprenderer' ? bitmapContext : null) as typeof HTMLCanvasElement.prototype.getContext)

  const doc = blank('Active zoom overlay')
  const board = node('frame', 0, 0, 600, 400)
  board.name = 'Hero Board'
  const shape = node('rectangle', 80, 60, 120, 80)
  board.children = [shape.id]
  doc.nodes = { [board.id]: board, [shape.id]: shape }
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id
  const entries = scene(doc, pageId)
  const boardEntry = entries.find(entry => entry.id === board.id)!
  const shapeEntry = entries.find(entry => entry.id === shape.id)!
  const local = selectionLocalBounds(doc, shape.id)
  const corners = boxPoints(local).map(point => apply(shapeEntry.matrix, point))
  const box = bounds(corners)

  const client = {
    attachPresentation: vi.fn(),
    present: vi.fn(),
    acceptPresentation: vi.fn(),
    releasePresented: vi.fn(),
    cancelTileFill: vi.fn(),
    presentationDiagnosticsEnabled: () => false,
    onPresentation: undefined as ((stats: Record<string, unknown>) => void) | undefined,
  }
  const coarseTile = {
    key: 'coarse:0',
    serial: 1,
    gpuTile: 10,
    x: 0,
    y: 0,
    width: 2000,
    height: 1600,
    zoom: 2,
    gutter: 0,
    bytes: new Uint8Array(0),
    document: doc,
    revision: 1,
  }
  const items = [{ tile: coarseTile, active: true, gutter: 0, layer: 0 }]

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const renderAt = async (view: { x: number; y: number; zoom: number }, zoomInputActive: boolean, activeItems = items) => {
    const overlay = canvasOverlayCommands({
      document: doc, pageId, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
      selected: [shapeEntry], owners: [shape.id], frameTitles: [boardEntry],
      localSelection: local, selectionCorners: corners, selectionBox: box,
      measurementTarget: null, uiMode: 'figma', zoom: view.zoom,
    })
    await act(async () => {
      root.render(React.createElement(ResidentCompositeSurface, {
        client: client as never,
        items: activeItems as never,
        view,
        width: 1000,
        height: 800,
        dpr: 2,
        pageId,
        rasterProfile: 'analytic',
        backend: 'webgpu',
        sourceDocument: doc,
        contentRevision: 1,
        translationItems: activeItems as never,
        allowPageTranslation: true,
        allowPanPreview: true,
        zoomInputActive,
        overlay,
        onReady: () => {},
        onGone: () => {},
        onFailure: message => { throw new Error(message) },
        presentation: {
          document: doc, pageId, epoch: 1, view, width: 1000, height: 800,
          pixelRatio: 2, rasterProfile: 'analytic', managed: false,
          grid: false, checkerboard: false, pixelPreview: 0,
        } as never,
      }))
    })
  }

  try {
    await renderAt({ x: 0, y: 0, zoom: 1 }, false)
    expect(client.present).toHaveBeenCalledTimes(1)
    const initialFrame = client.present.mock.calls[0][0]
    await act(async () => {
      client.onPresentation?.({
        bitmap: { width: 2000, height: 1600, close: vi.fn() },
        presented: {
          presentationId: initialFrame.presentationId,
          presentationToken: 1,
          view: { x: 0, y: 0, zoom: 1 },
          width: 1000,
          height: 800,
          dpr: 2,
          gpuOverlay: true,
          gpuSelection: true,
          interaction: false,
          preview: false,
          ids: [10],
        },
      })
    })

    // Active zoom within 2x with unchanged fitted frame title and selection chrome skips worker present().
    await renderAt({ x: -80, y: -50, zoom: 1.25 }, true)
    await renderAt({ x: -160, y: -100, zoom: 1.55 }, true)
    expect(client.present).toHaveBeenCalledTimes(1)
    const surfaceCanvas = host.querySelector<HTMLCanvasElement>('canvas.kernel-compositor')!
    expect(surfaceCanvas.dataset.cameraReprojected).toBe('true')

    // Reversing back to the exact accepted view and settling avoids a duplicate present().
    await renderAt({ x: 0, y: 0, zoom: 1 }, false)
    expect(client.present).toHaveBeenCalledTimes(1)

    // Zooming again defers while active, then immediately submits the crisp native frame when settled.
    await renderAt({ x: -160, y: -100, zoom: 1.55 }, true)
    expect(client.present).toHaveBeenCalledTimes(1)
    await renderAt({ x: -160, y: -100, zoom: 1.55 }, false)
    expect(client.present).toHaveBeenCalledTimes(2)
    expect(client.present.mock.calls[1][0].view).toEqual({ x: -160, y: -100, zoom: 1.55 })

    // Arriving denser tiles during active zoom also bypass deferral immediately.
    const denserTile = { ...coarseTile, key: 'dense:0', serial: 2, gpuTile: 11, zoom: 3.1 }
    await renderAt({ x: -180, y: -110, zoom: 1.65 }, true, [{ tile: denserTile, active: true, gutter: 0, layer: 0 }])
    expect(client.present).toHaveBeenCalledTimes(3)

    // When coarse baseTiles cover the viewport alongside a partial sharper focal crop,
    // ResidentCompositeSurface marks the frame as zoomUnderlay=true so resident-presenter
    // retains coarseBackedUnderlay without erasing wider reversible history (#59/#1507).
    const focalCrop = { ...coarseTile, key: 'focal:0', serial: 3, gpuTile: 12, x: -1, y: -1, width: 258, height: 258, zoom: 4 }
    await renderAt({ x: -180, y: -110, zoom: 1.7 }, true, [
      { tile: coarseTile, active: true, gutter: 0, layer: 0 },
      { tile: focalCrop, active: true, gutter: 0, layer: 1 },
    ])
    expect(client.present).toHaveBeenCalledTimes(4)
    expect(client.present.mock.calls[3][0].zoomUnderlay).toBe(true)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('canDeferActiveZoomComposite defers zoomUnderlay and covered outward reversal while admitting denser focal tiles (#1507)', () => {
  const wideComplete = {
    presentationId: 'ack:wide',
    view: { x: 0, y: 0, zoom: 1 },
    width: 1280,
    height: 820,
    dpr: 2,
    interaction: false,
    preview: false,
    ids: [10],
  }
  const underlayActual = {
    presentationId: 'ack:underlay',
    view: { x: -200, y: -120, zoom: 2 },
    width: 1280,
    height: 820,
    dpr: 2,
    interaction: false,
    preview: true,
    zoomUnderlay: true,
    ids: [10, 11],
  }
  const activeTiles = [{ gpuTile: 10, zoom: 2 }, { gpuTile: 11, zoom: 4 }]
  // Zooming further inside 2x of the zoomUnderlay frame (anchored at viewport center) defers until a >4 density focal tile arrives.
  expect(canDeferActiveZoomComposite(underlayActual, { view: { x: -410, y: -252.5, zoom: 2.5 }, width: 1280, height: 820, dpr: 2 }, activeTiles, true)).toBe(true)
  expect(canDeferActiveZoomComposite(underlayActual, { view: { x: -410, y: -252.5, zoom: 2.5 }, width: 1280, height: 820, dpr: 2 }, [...activeTiles, { gpuTile: 12, zoom: 5.6 }], true)).toBe(false)
  // Immediate 0ms outward reversal back toward wideComplete is covered by outward history and defers worker round-trips!
  expect(canDeferActiveZoomComposite(underlayActual, { view: { x: -80, y: -50, zoom: 1.3 }, width: 1280, height: 820, dpr: 2 }, [{ gpuTile: 10, zoom: 2 }], true)).toBe(true)
  // Uncovered cold zoom-out without outward history is NOT deferred.
  expect(canDeferActiveZoomComposite(underlayActual, { view: { x: 100, y: 80, zoom: 0.7 }, width: 1280, height: 820, dpr: 2 }, [{ gpuTile: 10, zoom: 2 }], false)).toBe(false)
})

test('hasCapturedCompleteOverview distinguishes full viewport capture from low-res seed', () => {
  const clearRect = vi.fn(), drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype as { getContext(kind: '2d'): CanvasRenderingContext2D | null }, 'getContext')
    .mockReturnValue({ clearRect, drawImage, save() {}, restore() {} } as unknown as CanvasRenderingContext2D)
  const backing = new NavigationBacking(document.createElement('main'))
  const bounds = { x: 0, y: 0, width: 400, height: 400 }
  const scope = {}
  const frame = { view: { x: 0, y: 0, zoom: 1 }, dpr: 2, width: 500, height: 500, ids: [1], interaction: false, navigationBackingBytes: NAVIGATION_BACKING_BYTES }
  backing.bind(scope)
  expect(backing.hasCapturedCompleteOverview).toBe(false)
  expect(backing.seed(scope, bounds, { width: 200, height: 200 } as ImageBitmap, 0.5, frame)).toBe(true)
  // Low-res seed leaves hasCapturedCompleteOverview false so high-res tiles can still warm.
  expect(backing.hasCapturedCompleteOverview).toBe(false)
  const el = document.createElement('canvas')
  el.width = 1000; el.height = 1000
  backing.capture(el, frame, bounds)
  expect(backing.hasCapturedCompleteOverview).toBe(true)
  backing.bind({})
  expect(backing.hasCapturedCompleteOverview).toBe(false)
  backing.dispose()
})

test('hasVisibleCanvasOverlay distinguishes empty command structs from drawn GPU chrome', () => {
  expect(hasVisibleCanvasOverlay(undefined, 1, true)).toBe(false)
  expect(hasVisibleCanvasOverlay({ pixelGrid: false, labels: [], measurements: [], transforms: {} }, 1, true)).toBe(false)
  expect(hasVisibleCanvasOverlay({ pixelGrid: true, labels: [], measurements: [] }, 2, false)).toBe(false)
  expect(hasVisibleCanvasOverlay({ pixelGrid: true, labels: [], measurements: [] }, 4, true)).toBe(false)
  expect(hasVisibleCanvasOverlay({ pixelGrid: true, labels: [], measurements: [] }, 4, false)).toBe(true)
  expect(hasVisibleCanvasOverlay({ pixelGrid: false, selection: { corners: [], handles: false } }, 1, true)).toBe(true)
  expect(hasVisibleCanvasOverlay({ pixelGrid: false, labels: [{ anchor: { x: 0, y: 0 }, offset: { x: 0, y: 0 }, text: 'Board', size: 11, color: '#000' }] }, 1, true)).toBe(true)
  expect(hasVisibleCanvasOverlay({ pixelGrid: false, measurements: [{ from: { x: 0, y: 0 }, to: { x: 10, y: 0 } }] }, 1, true)).toBe(true)
})

test('empty overlay commands do not mark frames as gpuOverlay and allow NavigationBacking.capture()', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {}
    getContext() { return null }
  })
  vi.stubGlobal('ImageBitmapRenderingContext', class {})
  const bitmapContext = { transferFromImageBitmap: vi.fn() } as unknown as ImageBitmapRenderingContext
  const drawImage = vi.fn(), clearRect = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) =>
    kind === 'bitmaprenderer' ? bitmapContext : kind === '2d' ? { drawImage, clearRect } : null) as typeof HTMLCanvasElement.prototype.getContext)

  const doc = blank('Empty overlay capture')
  const rect = node('rectangle', 0, 0, 400, 300)
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  const pageId = doc.pages[0].id
  const emptyOverlay = canvasOverlayCommands({
    document: doc, pageId, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
    selected: [], owners: [], frameTitles: [],
    localSelection: null, selectionCorners: [], selectionBox: { x: 0, y: 0, width: 0, height: 0 },
    measurementTarget: null, uiMode: 'figma', zoom: 1,
  })
  expect(emptyOverlay.commands.selection).toBeUndefined()
  expect(emptyOverlay.commands.labels).toHaveLength(0)

  const client = {
    attachPresentation: vi.fn(),
    present: vi.fn(),
    acceptPresentation: vi.fn(),
    releasePresented: vi.fn(),
    cancelTileFill: vi.fn(),
    presentationDiagnosticsEnabled: () => false,
    onPresentation: undefined as ((stats: Record<string, unknown>) => void) | undefined,
  }
  const tile = {
    key: 'whole:0', serial: 1, gpuTile: 10, x: 0, y: 0, width: 800, height: 600,
    zoom: 1, gutter: 0, committedViewport: true as const, bytes: new Uint8Array(0), document: doc, revision: 1,
  }
  const items = [{ tile, active: true, gutter: 0, layer: 0 }]
  const view = { x: 0, y: 0, zoom: 1 }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(React.createElement(ResidentCompositeSurface, {
        client: client as never,
        items: items as never,
        view,
        width: 800,
        height: 600,
        dpr: 1,
        pageId,
        overview: { x: 0, y: 0, width: 800, height: 600 },
        rasterProfile: 'analytic',
        backend: 'webgpu',
        sourceDocument: doc,
        contentRevision: 1,
        translationItems: items as never,
        allowPageTranslation: true,
        allowPanPreview: true,
        overlay: emptyOverlay,
        onReady: () => {},
        onGone: () => {},
        onFailure: message => { throw new Error(message) },
        presentation: {
          document: doc, pageId, epoch: 1, view, width: 800, height: 600,
          pixelRatio: 1, rasterProfile: 'analytic', managed: false,
          grid: false, checkerboard: false, pixelPreview: 0,
        } as never,
      }))
    })
    expect(client.present).toHaveBeenCalledTimes(1)
    const sent = client.present.mock.calls[0][0]
    expect(sent.overlay).toBeUndefined()
    await act(async () => {
      client.onPresentation?.({
        bitmap: { width: 800, height: 600, close: vi.fn() },
        presented: {
          presentationId: sent.presentationId,
          presentationToken: 1,
          view,
          width: 800,
          height: 600,
          dpr: 1,
          gpuOverlay: false,
          gpuSelection: false,
          interaction: false,
          preview: false,
          navigationBackingBytes: NAVIGATION_BACKING_BYTES,
          ids: [10],
        },
      })
    })
    expect(drawImage).toHaveBeenCalledTimes(1)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('NavigationBacking.warm() accepts clean committedViewport tiles within 1 MiB downscale bounds and rejects non-committed >514px tiles', async () => {
  const drawImage = vi.fn(), clearRect = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype as { getContext(kind: '2d'): CanvasRenderingContext2D | null }, 'getContext')
    .mockReturnValue({ drawImage, clearRect } as unknown as CanvasRenderingContext2D)
  const host = document.createElement('main')
  const backing = new NavigationBacking(host)
  const bounds = { x: 0, y: 0, width: 1280, height: 820 }
  const frame = {
    view: { x: 0, y: 0, zoom: 1 }, width: 1280, height: 820, dpr: 2,
    interaction: false, ids: [10], preview: false, gpuOverlay: true,
    navigationBackingBytes: NAVIGATION_BACKING_BYTES,
  }
  const copySize = navigationTileCopySize(2560, 1640)!
  expect(Math.max(copySize.width, copySize.height)).toBeLessThanOrEqual(1024)
  expect(copySize.width * copySize.height * 4).toBeLessThanOrEqual(NAVIGATION_BACKING_BYTES)

  backing.bind({})
  backing.capture(document.createElement('canvas'), frame, bounds)

  // Non-committed >514px tile stays excluded from warm().
  const ordinaryBig = { key: 'big', x: 0, y: 0, width: 2560, height: 1640, zoom: 2, gutter: 0, gpuTile: 19 }
  const copyIgnored = vi.fn(async () => {})
  backing.warm(bounds, [ordinaryBig], copyIgnored, () => {})
  expect(copyIgnored).not.toHaveBeenCalled()

  // Committed viewport tile warms cleanly via bounded downscaled bitmap and marks full page coverage.
  const committed = {
    key: 'commit-100', x: 0, y: 0, width: 2560, height: 1640, zoom: 2, gutter: 0,
    committedViewport: true as const, gpuTile: 20,
  }
  const refresh = vi.fn()
  // Wrong bitmap dimensions fail closed without painting.
  backing.warm(bounds, [committed], async (_id, consume) => consume({ width: 100, height: 100 } as ImageBitmap), refresh)
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(drawImage).not.toHaveBeenCalled()

  // Matching bounded downscale paints into the <=1 MiB atlas and covers zoom-out.
  const committed2 = { ...committed, gpuTile: 21 }
  backing.warm(bounds, [committed2], async (_id, consume) => consume({ width: copySize.width, height: copySize.height } as ImageBitmap), refresh)
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(drawImage).toHaveBeenCalledTimes(1)
  expect(backing.hasCompleteOverview).toBe(true)
  expect(backing.completeFrame).toEqual({ view: { x: -0, y: -0, zoom: 1 }, width: 1280, height: 820 })
  expect(backing.coversPage({ ...frame, view: { x: -320, y: -205, zoom: 2 } }, { view: { x: 0, y: 0, zoom: 1 }, width: 1280, height: 820 }, bounds)).toBe(true)

  // Once real pixels cover the full page, later committedViewport tiles and narrower captures skip redundant copies.
  const copyRedundant = vi.fn(async () => {})
  const committed3 = { ...committed, key: 'commit-200', width: 2560, height: 1640, zoom: 4, gpuTile: 22 }
  backing.warm(bounds, [committed3], copyRedundant, refresh)
  expect(copyRedundant).not.toHaveBeenCalled()
  const el = document.createElement('canvas')
  el.width = 2560; el.height = 1640
  backing.capture(el, { ...frame, gpuOverlay: false, view: { x: -320, y: -205, zoom: 2 } }, bounds)
  expect(drawImage).toHaveBeenCalledTimes(1)
  backing.dispose()
})

test('NavigationBacking skips redundant capture and warm copies for already-covered regions while still upgrading low-res seed', async () => {
  const drawImage = vi.fn(), clearRect = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype as { getContext(kind: '2d'): CanvasRenderingContext2D | null }, 'getContext')
    .mockReturnValue({ drawImage, clearRect, save() {}, restore() {} } as unknown as CanvasRenderingContext2D)
  const backing = new NavigationBacking(document.createElement('main'))
  const bounds = { x: 0, y: 0, width: 1000, height: 800 }
  const scope = {}
  const el = document.createElement('canvas')
  el.width = 1000; el.height = 800
  const baseFrame = {
    view: { x: 0, y: 0, zoom: 1 }, width: 1000, height: 800, dpr: 1,
    interaction: false, ids: [1], preview: false, gpuOverlay: false,
    navigationBackingBytes: NAVIGATION_BACKING_BYTES,
  }
  backing.bind(scope)
  // Low-res seed marks atlas complete for display, but NOT realComplete — real capture still upgrades it.
  expect(backing.seed(scope, bounds, { width: 250, height: 200 } as ImageBitmap, 0.25, baseFrame)).toBe(true)
  expect(backing.hasCompleteOverview).toBe(false)
  expect(drawImage).toHaveBeenCalledTimes(1)

  // Real full-page capture upgrades the seed once, then subsequent narrower zooms skip drawImage.
  backing.capture(el, baseFrame, bounds)
  expect(backing.hasCompleteOverview).toBe(true)
  expect(backing.hasCapturedCompleteOverview).toBe(true)
  expect(drawImage).toHaveBeenCalledTimes(2)
  backing.capture(el, { ...baseFrame, view: { x: -200, y: -150, zoom: 2 } }, bounds)
  backing.capture(el, { ...baseFrame, view: { x: -100, y: -80, zoom: 1.5 } }, bounds)
  expect(drawImage).toHaveBeenCalledTimes(2)

  // Partial region capture skips sub-region warm copies while still warming uncovered areas.
  const scope2 = {}
  backing.bind(scope2)
  backing.capture(el, { ...baseFrame, width: 500, height: 400, view: { x: 0, y: 0, zoom: 1 } }, bounds)
  expect(backing.hasCompleteOverview).toBe(false)
  expect(drawImage).toHaveBeenCalledTimes(3)
  const copy = vi.fn(async (_id: number, consume: (bmp: ImageBitmap) => void) => consume({ width: 502, height: 402 } as ImageBitmap))
  const coveredTile = { key: 'covered', x: -1, y: -1, width: 502, height: 402, gutter: 1, zoom: 1, gpuTile: 31 }
  const uncoveredTile = { key: 'uncovered', x: 499, y: -1, width: 502, height: 402, gutter: 1, zoom: 1, gpuTile: 32 }
  backing.warm(bounds, [coveredTile, uncoveredTile], copy, () => {})
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(copy).toHaveBeenCalledTimes(1)
  expect(copy.mock.calls[0][0]).toBe(32)
  backing.dispose()
})

test('settled exact native frame matching target camera is accepted immediately without waiting for the 80ms zoomHold timer', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {}
    getContext() { return null }
  })
  vi.stubGlobal('ImageBitmapRenderingContext', class {})
  const bitmapContext = { transferFromImageBitmap: vi.fn() } as unknown as ImageBitmapRenderingContext
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) =>
    kind === 'bitmaprenderer' ? bitmapContext : null) as typeof HTMLCanvasElement.prototype.getContext)

  const doc = blank('Fast settle arrival')
  const rect = node('rectangle', 0, 0, 400, 300)
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  const pageId = doc.pages[0].id
  const client = {
    attachPresentation: vi.fn(),
    present: vi.fn(),
    acceptPresentation: vi.fn(),
    releasePresented: vi.fn(),
    cancelTileFill: vi.fn(),
    presentationDiagnosticsEnabled: () => false,
    onPresentation: undefined as ((stats: Record<string, unknown>) => void) | undefined,
  }
  const tile1 = { key: 'z1', serial: 1, gpuTile: 10, x: 0, y: 0, width: 1000, height: 800, zoom: 1, gutter: 0, bytes: new Uint8Array(0), document: doc, revision: 1 }
  const tile2 = { key: 'z15', serial: 2, gpuTile: 11, x: 0, y: 0, width: 1000, height: 800, zoom: 1.5, gutter: 0, bytes: new Uint8Array(0), document: doc, revision: 1 }
  const presentedFrames: any[] = []
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const renderAt = async (view: { x: number; y: number; zoom: number }, zoomInputActive: boolean, tile = tile1) => {
    const items = [{ tile, active: true, gutter: 0, layer: 0 }]
    await act(async () => {
      root.render(React.createElement(ResidentCompositeSurface, {
        client: client as never,
        items: items as never,
        view,
        width: 1000,
        height: 800,
        dpr: 1,
        pageId,
        rasterProfile: 'analytic',
        backend: 'webgpu',
        sourceDocument: doc,
        contentRevision: 1,
        translationItems: items as never,
        allowPageTranslation: true,
        allowPanPreview: true,
        preserveZoomBasis: true,
        zoomInputActive,
        onPresented: (frame, source) => presentedFrames.push({ frame, source }),
        onReady: () => {},
        onGone: () => {},
        onFailure: message => { throw new Error(message) },
        presentation: {
          document: doc, pageId, epoch: 1, view, width: 1000, height: 800,
          pixelRatio: 1, rasterProfile: 'analytic', managed: false,
          grid: false, checkerboard: false, pixelPreview: 0,
        } as never,
      }))
    })
  }

  try {
    const v1 = { x: 0, y: 0, zoom: 1 }
    await renderAt(v1, false, tile1)
    const f1 = client.present.mock.calls[0][0]
    await act(async () => {
      client.onPresentation?.({
        bitmap: { width: 1000, height: 800, close: vi.fn() },
        presented: {
          presentationId: f1.presentationId, presentationToken: 1, view: v1,
          width: 1000, height: 800, dpr: 1, gpuOverlay: false, interaction: false, preview: false, ids: [10],
        },
      })
    })
    // Settled zoom to 1.5x (zoomInputActive=false): arms CameraReprojection's 80ms zoomTimer,
    // then exact native 1.5x frame arrives at t=10ms — must be accepted immediately!
    const v2 = { x: -100, y: -80, zoom: 1.5 }
    await renderAt(v2, false, tile2)
    expect(client.present).toHaveBeenCalledTimes(2)
    const f2 = client.present.mock.calls[1][0]
    vi.advanceTimersByTime(10)
    await act(async () => {
      client.onPresentation?.({
        bitmap: { width: 1000, height: 800, close: vi.fn() },
        presented: {
          presentationId: f2.presentationId, presentationToken: 2, view: v2,
          width: 1000, height: 800, dpr: 1, gpuOverlay: false, interaction: false, preview: false, ids: [11],
        },
      })
    })
    expect(bitmapContext.transferFromImageBitmap).toHaveBeenCalledTimes(2)
    expect(presentedFrames.at(-1)?.frame.view).toEqual(v2)
    expect(presentedFrames.at(-1)?.frame.preview).toBe(false)
    // Advancing past 80ms must NOT trigger a redundant re-present since clearZoomHold cancelled it.
    vi.advanceTimersByTime(100)
    expect(client.present).toHaveBeenCalledTimes(2)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
  }
})
