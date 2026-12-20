// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { canvasOverlayCommands } from '../canvas-overlay-commands'
import { selectionLocalBounds } from '../canvas-view'
import { apply, bounds, boxPoints, scene } from '../geometry'
import { blank, node } from '../model'
import { keepReversibleZoomBasis, canDeferActiveZoomComposite, canProjectCoalescedZoom, keepCompleteCameraBacking, NavigationBacking, NAVIGATION_BACKING_BYTES, redundantActiveZoomComposite } from './navigation-backing'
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

test('only uncovered outward zoom asks the history atlas for coverage', () => {
  const backing = {
    presentationId: 'zoom', view: { x: 0, y: 0, zoom: 1 },
    width: 640, height: 480, dpr: 2, interaction: false, ids: [7], preview: false,
  }
  const target = (zoom: number) => ({ ...backing, view: { x: 0, y: 0, zoom } })
  const history = vi.fn(() => false)
  const tiles = [{ gpuTile: 7, zoom: 2 }]
  expect(canDeferActiveZoomComposite(backing, target(1.25), tiles, history)).toBe(true)
  expect(canDeferActiveZoomComposite(backing, target(1.25), [{ gpuTile: 8, zoom: 4 }], history)).toBe(false)
  expect(history).not.toHaveBeenCalled()
  expect(canDeferActiveZoomComposite(backing, target(.8), tiles, history)).toBe(false)
  expect(history).toHaveBeenCalledOnce()
  history.mockReturnValue(true)
  expect(canDeferActiveZoomComposite(backing, target(.8), tiles, history)).toBe(true)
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
  const zoomed = { ...frame, view: { x: -40, y: -40, zoom: 2 } }
  drawImage.mockClear()
  backing.capture(el, zoomed, bounds, true)
  expect(drawImage).not.toHaveBeenCalled()
  backing.capture(el, zoomed, bounds, false)
  expect(drawImage).toHaveBeenCalledOnce()
  backing.bind({})
  expect(backing.hasCapturedCompleteOverview).toBe(false)
  backing.capture(el, frame, bounds, true)
  expect(drawImage).toHaveBeenCalledTimes(2)
  backing.dispose()
})

test('outward motion defers only a redundant intermediate frame with full page coverage', () => {
  const backing = { view:{ x:-20,y:-20,zoom:1.2 }, width:200,height:200,dpr:2,interaction:false,ids:[1] }
  const target = { view:{ x:0,y:0,zoom:1 }, width:200,height:200,dpr:2 }
  const candidates = [{gpuTile:2,zoom:2}]
  expect(canDeferActiveZoomComposite(backing,target,candidates,true)).toBe(false)
  expect(canDeferActiveZoomComposite(backing,target,candidates,true,()=>false)).toBe(false)
  expect(canDeferActiveZoomComposite(backing,target,candidates,true,()=>true)).toBe(true)
  expect(canDeferActiveZoomComposite(backing,target,[{gpuTile:2,zoom:3}],true,()=>true)).toBe(false)
  expect(canDeferActiveZoomComposite({...backing,interaction:true},target,candidates,true,()=>true)).toBe(false)
  expect(canDeferActiveZoomComposite({...backing,preview:true},target,candidates,true,()=>true)).toBe(false)
})

test('GPU zoom keeps a reversible fitted page even when the outer pasteboard exceeds the atlas',()=>{
  const backing = new NavigationBacking(document.createElement('div'))
  const wide = { view: { x:0,y:0,zoom:1 },width:200,height:200,dpr:2,interaction:false,ids:[1] }
  const narrow = { ...wide, view:{x:-20,y:-20,zoom:1.2} }
  const bounds = { x:30,y:30,width:140,height:140 }
  backing.frame={view:{x:-30,y:-30,zoom:1},width:140,height:140}
  try {
    vi.stubEnv('VITE_DESIGN_GPU_ZOOM','0')
    expect(keepReversibleZoomBasis(wide,narrow,narrow,backing.reversibleBasis(wide,narrow,bounds))).toBe(true)
    vi.stubEnv('VITE_DESIGN_GPU_ZOOM','1')
    expect(keepReversibleZoomBasis(wide,narrow,narrow,backing.reversibleBasis(wide,narrow,bounds))).toBe(false)
    expect(keepReversibleZoomBasis(wide,narrow,narrow,backing.reversibleBasis(wide,narrow,{x:0,y:0,width:200,height:200}))).toBe(true)
  } finally { vi.unstubAllEnvs() }
})

test('a fully covered camera skips the atlas walk and hides a previous strip, even at the same pose', () => {
  vi.spyOn(HTMLCanvasElement.prototype as { getContext(kind: '2d'): CanvasRenderingContext2D | null }, 'getContext')
    .mockReturnValue({ clearRect() {}, drawImage() {} } as unknown as CanvasRenderingContext2D)
  const host = document.createElement('main')
  const cache = new NavigationBacking(host)
  const target = { view: { x: 0, y: 0, zoom: 1 }, width: 200, height: 100 }
  const backing = { ...target, dpr: 1, interaction: false, ids: [1], navigationBackingBytes: NAVIGATION_BACKING_BYTES }
  cache.bind({})
  const image = document.createElement('canvas')
  image.width = 200
  image.height = 100
  cache.capture(image, backing)
  const clip = host.querySelector<HTMLElement>('[data-camera-history]')!
  const crop = { ...backing, preview: true, previewGaps: [{ x: 10, y: 0, width: 10, height: 100 }] }
  cache.show(crop, target)
  expect(clip.style.display).toBe('block')
  cache.show(backing, target)
  expect(clip.style.display).toBe('none')
  cache.show(crop, target)
  expect(clip.style.display).toBe('block')
  expect(cache.coversPage({ ...backing, preview: true }, target, { x: 0, y: 0, width: 200, height: 100 })).toBe(false)
  cache.dispose()
})

test('zoom coverage treats a fractional exposed strip as missing and respects both handle lookup paths', () => {
  for (const count of [1, 8, 9, 64]) {
    const ids = Array.from({length: count}, (_, i) => i + 1)
    const frame = { presentationId: 'ack', view: { x: 0, y: 0, zoom: 1 }, width: 100, height: 80,
      dpr: 2, interaction: false, ids }
    const target = { view: { x: -50, y: -40, zoom: 1.5 }, width: 100, height: 80, dpr: 2 }
    const tiles = ids.map(gpuTile => ({ gpuTile, zoom: 2 }))
    const uncovered = { ...target, view: { ...target.view, x: -50.0000001 } }
    expect(redundantActiveZoomComposite(frame, target, tiles)).toBe(true)
    expect(redundantActiveZoomComposite(frame, uncovered, tiles)).toBe(false)
    expect(canDeferActiveZoomComposite(frame, uncovered, tiles, true)).toBe(false)
    expect(canDeferActiveZoomComposite(frame, target, [...tiles, {gpuTile: count + 1, zoom: 3}], true)).toBe(false)
  }
})

test('a repeated complete crop cannot hide a new preview hole or keep a clip across hide', () => {
  vi.spyOn(HTMLCanvasElement.prototype as { getContext(kind: '2d'): CanvasRenderingContext2D | null }, 'getContext')
    .mockReturnValue({ clearRect() {}, drawImage() {} } as unknown as CanvasRenderingContext2D)
  const host = document.createElement('main')
  const cache = new NavigationBacking(host)
  const target = { view: { x: 0, y: 0, zoom: 1 }, width: 200, height: 100 }
  const backing = { ...target, dpr: 1, interaction: false, ids: [1], navigationBackingBytes: NAVIGATION_BACKING_BYTES }
  cache.bind({})
  const image = document.createElement('canvas')
  image.width = 200
  image.height = 100
  cache.capture(image, backing)
  const clip = host.querySelector<HTMLElement>('[data-camera-history]')!
  const crop = { ...backing, width: 150 }
  cache.show(crop, target)
  const original = clip.style.clipPath
  expect(original).toContain('150')
  cache.show(crop, target)
  cache.show({ ...crop, preview: true, previewGaps: [{ x: 30, y: 10, width: 5, height: 5 }] }, target)
  expect(clip.style.clipPath).not.toBe(original)
  cache.show(crop, target)
  expect(clip.style.clipPath).toBe(original)
  cache.hide()
  cache.show(crop, target)
  expect(clip.style.display).toBe('block')
  crop.width = 149.25
  cache.show(crop, target)
  expect(clip.style.clipPath).toContain('149.25')
  cache.dispose()
})

test('seeding a new atlas invalidates fullClip so show reapplies surface transform at the same geometry', () => {
  vi.spyOn(HTMLCanvasElement.prototype as { getContext(kind: '2d'): CanvasRenderingContext2D | null }, 'getContext')
    .mockReturnValue({ clearRect() {}, drawImage() {}, save() {}, restore() {} } as unknown as CanvasRenderingContext2D)
  const host = document.createElement('main')
  const cache = new NavigationBacking(host)
  const scope = {}
  const target = { view: { x: 0, y: 0, zoom: 1 }, width: 200, height: 100 }
  const backing = { ...target, dpr: 1, interaction: false, ids: [1], navigationBackingBytes: NAVIGATION_BACKING_BYTES }
  const crop = { ...backing, width: 150 }
  cache.bind(scope)
  const image = document.createElement('canvas')
  image.width = 200; image.height = 100
  cache.capture(image, backing)
  const clip = host.querySelector<HTMLElement>('[data-camera-history]')!
  cache.show(crop, target)
  expect(clip.style.display).toBe('block')
  // Seed a new atlas over the same pixel bounds; fullClip must be cleared so show() re-applies styles.
  const seedCanvas = document.createElement('canvas')
  seedCanvas.width = 200; seedCanvas.height = 100
  expect(cache.seed(scope, { x: 0, y: 0, width: 200, height: 100 }, seedCanvas, 1, backing)).toBe(true)
  clip.style.display = 'none'
  cache.show(crop, target)
  expect(clip.style.display).toBe('block')
  cache.dispose()
})

test('a late gap-free preview cannot replace the exact returned camera', () => {
  const frame = { view: { x: 40, y: 220.459, zoom: 0.68 }, width: 799, height: 782,
    dpr: 2, interaction: false, ids: [1] }
  const preview = { ...frame, preview: true, previewGaps: [] }
  expect(keepCompleteCameraBacking(frame, preview, true, false, frame)).toBe(true)
  expect(keepCompleteCameraBacking(frame, preview, false, false, frame)).toBe(false)
  expect(keepCompleteCameraBacking(frame, { ...preview, dpr: 1 }, true, false, frame)).toBe(false)
  expect(keepCompleteCameraBacking(frame, { ...preview, gpuOverlay: true }, true, false, frame)).toBe(false)
  expect(keepCompleteCameraBacking(frame, frame, true, false, frame)).toBe(false)
  const moved = { ...frame, view: { ...frame.view, x: 44 } }
  expect(keepCompleteCameraBacking(frame, preview, true, false, moved)).toBe(false)
})
