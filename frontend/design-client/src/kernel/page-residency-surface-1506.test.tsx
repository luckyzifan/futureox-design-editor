// @vitest-environment jsdom
import React, { act, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { blank, node } from '../model'
import { Editor } from '../engine'

const state = vi.hoisted(() => ({
  dpr: 2,
  rings: 1 as number | undefined,
  composites: [] as any[],
  clients: [] as any[],
  publishedSerials: new Set<number>(),
  calls: [] as Array<{
    document: any
    options: any
    receive?: (tile: any) => void
    resolve: (value: any) => void
    reject: (error: unknown) => void
  }>,
}))

vi.mock('./client', () => ({
  backendPreference: () => 'webgpu',
  // No desktop host named the launch policy: the GPU is the only display.
  gpuColdStartReference: false,
  renderExecutionPolicy: {
    desktopDisplay: true,
    desktopFullMath: true,
    cpuOnly: false,
    hdrCompositing: false,
    imageMips: false,
    imageAtlas: false,
  },
  currentTileSchedulePolicy: () => ({}),
  KernelClient: class {
    onDamage?: (damage: any) => void
    cancelPreview = vi.fn()
    cancelTileFill = vi.fn()
    dispose = vi.fn()
    releasePresented = vi.fn()
    bindNavigationInput = vi.fn(() => () => {})
    recordViewportDiagnostic() {}
    presentationDiagnosticsEnabled() { return false }
    constructor() { state.clients.push(this) }
    render(document: any, options: any, _transparent?: boolean, _backend?: any, _linear?: boolean,
      _export?: boolean, _progress?: any, receive?: (tile: any) => void) {
      return new Promise<any>((resolve, reject) => {
        state.calls.push({ document, options, receive, resolve, reject })
      })
    }
  },
}))

vi.mock('./module', () => ({ initializeKernelModule: async () => {} }))
vi.mock('./tile-plan-aligned', async original => {
  const actual = await original<typeof import('./tile-plan-aligned')>()
  return {
    ...actual,
    tilePrefetchRings: () => state.rings,
  }
})
vi.mock('./use-navigation-zoom', () => ({
  useNavigationZoom: () => ({ active: false, suspended: false, panEnabled: true, sample: undefined }),
}))
vi.mock('./use-raster-density', () => ({ useRasterDensity: (density: number) => density }))
vi.mock('./use-zoom-activity', () => ({ useZoomActivity: () => false, useCameraActivity: () => false }))
vi.mock('./presentation', async original => ({
  ...await original<any>(),
  useDevicePixelRatio: () => state.dpr,
  useDisplayCapability: () => undefined,
}))
vi.mock('./ResidentCompositeSurface', () => {
  return {
    ResidentCompositeSurface: (props: any) => {
      state.composites.push(props)
      useLayoutEffect(() => {
        for (const item of props.items || []) {
          if (item.tile.gpuTile && !state.publishedSerials.has(item.tile.serial)) {
            state.publishedSerials.add(item.tile.serial)
            props.onReady?.(item.tile.key, item.tile.serial, false)
          }
        }
        props.onCompositeItems?.(props.items || [])
      })
      return null
    },
  }
})
vi.mock('./TileCompositeSurface', () => ({ TileCompositeSurface: () => null }))

beforeEach(() => {
  state.dpr = 2
  state.rings = 1
  state.composites = []
  state.clients = []
  state.calls = []
  state.publishedSerials.clear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WebGL2RenderingContext', function () {})
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} })
  vi.stubEnv('VITE_DESIGN_SHARP_ZOOM', '0')
  vi.stubEnv('VITE_DESIGN_GESTURE_DENSITY_HEADROOM', '0')
  vi.stubEnv('VITE_DESIGN_NATIVE_NAVIGATION', '0')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetModules()
  delete (navigator as any).gpu
})

test('cold panoramic page reaches presentationReady and detailReady before background prefetch ring tiles submit', async () => {
  const frames: Array<() => void> = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const fn = () => cb(16)
    frames.push(fn)
    return frames.length
  })
  vi.stubGlobal('cancelAnimationFrame', () => {})

  const { KernelSurface } = await import('./Surface')
  const doc = blank('Panoramic V20000')
  const pageId = doc.pages[0].id
  const view = { x: 80, y: 60, zoom: 0.2 } // viewport covers [ -400, -300, 6400, 4100 ]
  const overview = { x: 0, y: 0, width: 5000, height: 3000 } // completely fits inside viewport (pageFitsView === true)
  const container = window.document.createElement('div')
  const root = createRoot(container)
  let gpuSeq = 100

  try {
    await act(async () => {
      root.render(
        <KernelSurface
          document={doc}
          pageId={pageId}
          width={1280}
          height={820}
          view={view}
          overview={overview}
          overviewNodes={20000}
          grid={false}
        />,
      )
    })

    // No pre-plan overview call should precede startup/synchronization on a panoramic page that already fits view.
    expect(state.calls.some(call => call.options.coverageTiles === true)).toBe(false)

    // Settle zero-tile synchronization and startup-preview so visible onscreen tile batch arrives.
    while (state.calls.length > 0) {
      const call = state.calls.at(-1)!
      if (Array.isArray(call.options.tileViewport) && call.options.tileViewport.length > 0) break
      const idx = state.calls.length - 1
      await act(async () => {
        state.calls[idx].resolve({
          bytes: new Uint8Array(0),
          gpuTile: ++gpuSeq,
          width: call.options.width,
          height: call.options.height,
          backend: 'webgpu',
          milliseconds: 1,
          compileMs: 0,
        })
      })
    }

    const visibleCallIndex = state.calls.findIndex(
      call => Array.isArray(call.options.tileViewport) && call.options.tileViewport.length > 0,
    )
    expect(visibleCallIndex).toBeGreaterThanOrEqual(0)
    const visibleCall = state.calls[visibleCallIndex]
    // Every tile in this critical-path batch is a visible onscreen tile, NEVER a background prefetch rim tile!
    expect(visibleCall.options.tileViewport.every((tile: any) => !tile.prefetch)).toBe(true)

    const deliveredIds: number[] = []
    await act(async () => {
      for (const tile of visibleCall.options.tileViewport) {
        const id = ++gpuSeq
        deliveredIds.push(id)
        visibleCall.receive?.({
          ...tile,
          bytes: new Uint8Array(0),
          gpuTile: id,
          backend: 'webgpu',
          description: '',
          milliseconds: 1,
          cached: false,
        })
      }
      visibleCall.resolve({ milliseconds: 4, compileMs: 1, graphMs: 1, finishMs: 1, checkpointMs: 1 })
    })

    // Before background prefetch starts, the first compositor ACK certifies BOTH presentationReady and detailReady!
    expect(state.calls.slice(visibleCallIndex + 1)).toHaveLength(0)
    const latestComposite = state.composites.at(-1)!
    expect(latestComposite.presentation?.preview).toBe(false)
    const device = { client: state.clients[0], deviceWorkerScope: 1, deviceIncarnation: 1, deviceOwner: 1 }
    await act(async () => {
      latestComposite.onPresented(
        {
          view,
          width: 1280,
          height: 820,
          dpr: 2,
          interaction: false,
          ids: deliveredIds,
        },
        latestComposite.presentation,
        device,
      )
    })

    const presentationEl = container.querySelector('.kernel-presentation')!
    const tilesEl = container.querySelector('.kernel-tiles')!
    expect(presentationEl.getAttribute('data-presentation-ready')).toBe('true')
    expect(tilesEl.getAttribute('data-detail-ready')).toBe('true')

    // Only AFTER presentationReady is true does background prefetch begin submitting offscreen rim tiles!
    await vi.waitFor(() =>
      expect(state.calls.slice(visibleCallIndex + 1).some(call =>
        call.options.tileViewport?.every((t: any) => t.prefetch === true),
      )).toBe(true),
    )
  } finally {
    await act(async () => root.unmount())
  }
})

test.each([false, true])('multi-zoom browsing and A → B → A preserve camera and residency (idle trim: %s)', async (idle) => {
  if (idle) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  state.rings = 0
  const { KernelSurface } = await import('./Surface')
  const doc = blank('MultiPage 1506')
  const pageB = blank('Page B').pages[0]
  doc.pages.push(pageB)
  const rectangle = node('rectangle', 0, 0, 80, 50)
  doc.nodes[rectangle.id] = rectangle
  doc.pages[0].children.push(rectangle.id)
  const pageA = doc.pages[0].id
  const editor = new Editor(doc)
  const container = window.document.createElement('div')
  const root = createRoot(container)
  let gpuSeq = 500
  const device = () => ({ client: state.clients[0], deviceWorkerScope: 1, deviceIncarnation: 1, deviceOwner: 1 })

  const renderSurface = async () => {
    await act(async () => {
      root.render(
        <KernelSurface
          document={editor.snapshot().doc}
          pageId={editor.state.page}
          width={1024}
          height={768}
          view={editor.state.view}
          grid={false}
        />,
      )
    })
  }

  const settleCurrentView = async (attachBitmaps = false) => {
    const createdBitmaps: Array<{ close: ReturnType<typeof vi.fn> }> = []
    let cursor = 0
    while (cursor < state.calls.length) {
      const call = state.calls[cursor++]
      if ((call as any).settled) continue
      ;(call as any).settled = true
      if (Array.isArray(call.options.tileViewport)) {
        const ids: number[] = []
        await act(async () => {
          for (const tile of call.options.tileViewport) {
            const id = ++gpuSeq
            ids.push(id)
            const bitmap = attachBitmaps ? ({ close: vi.fn() } as unknown as ImageBitmap) : undefined
            if (bitmap) createdBitmaps.push(bitmap as any)
            call.receive?.({
              ...tile,
              // Give historical zoom tiles 4 MiB byte buffers so multi-zoom browsing exceeds 96 MiB quickly
              bytes: attachBitmaps ? new Uint8Array(4 * 1024 * 1024) : new Uint8Array(0),
              bitmap,
              gpuTile: id,
              backend: 'webgpu',
              description: '',
              milliseconds: 1,
              cached: false,
            })
          }
          call.resolve({ milliseconds: 2, compileMs: 1 })
        })
        if (ids.length) {
          const comp = state.composites.at(-1)!
          await act(async () => {
            comp.onPresented(
              {
                view: editor.state.view,
                width: 1024,
                height: 768,
                dpr: 2,
                interaction: false,
                ids,
              },
              comp.presentation,
              device(),
            )
          })
        }
      } else {
        await act(async () => {
          call.resolve({
            bytes: new Uint8Array(0),
            gpuTile: ++gpuSeq,
            width: call.options.width,
            height: call.options.height,
            backend: 'webgpu',
            milliseconds: 1,
            compileMs: 0,
          })
        })
      }
    }
    return createdBitmaps
  }

  try {
    // Browse Page A across several historical zoom levels so raw tile residency exceeds 96 MiB,
    // then settle on panoramic viewA = { x: -320, y: 120, zoom: 0.25 }
    const staleBitmaps: Array<{ close: ReturnType<typeof vi.fn> }> = []
    for (const z of [1, 2, 4, 8]) {
      editor.set({ view: { x: -z * 100, y: -z * 80, zoom: z } })
      await renderSurface()
      staleBitmaps.push(...await settleCurrentView(true))
    }

    const viewA = { x: -320, y: 120, zoom: 0.25 }
    editor.set({ view: viewA })
    await renderSurface()
    await settleCurrentView(false)

    expect(container.querySelector('.kernel-presentation')!.getAttribute('data-presentation-ready')).toBe('true')
    expect(container.querySelector('.kernel-tiles')!.getAttribute('data-detail-ready')).toBe('true')

    if (idle) {
      const activeBytes = () => Number(container.querySelector('.kernel-tiles')!.getAttribute('data-cache-active-bytes'))
      expect(activeBytes()).toBeGreaterThan(64 * 1024 * 1024)
      const onScreen = state.composites.at(-1)!.items.filter((item: any) => item.active).map((item: any) => item.tile.gpuTile)
      const client = state.clients[0]
      client.releasePresented.mockClear()
      await act(async () => vi.advanceTimersByTimeAsync(1000))
      expect(activeBytes()).toBeLessThanOrEqual(64 * 1024 * 1024)
      const released = client.releasePresented.mock.calls.flatMap(([ids]: [number[]]) => ids)
      expect(released.length).toBeGreaterThan(0)
      expect(released.some((id: number) => onScreen.includes(id))).toBe(false)
      expect(container.querySelector('.kernel-tiles')!.getAttribute('data-detail-ready')).toBe('true')
    }

    // Switch Page A -> Page B: Page B gets default first-visit camera { x: 40, y: 40, zoom: 1 }
    expect(editor.switchPage(pageB.id)).toBe(true)
    expect(editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })
    await renderSurface()
    await settleCurrentView(false)

    const tilesOnB = container.querySelector('.kernel-tiles')!
    const cachedBytesAfterLeavingA = Number(tilesOnB.getAttribute('data-page-cache-bytes'))
    expect(cachedBytesAfterLeavingA).toBeGreaterThan(0)
    expect(cachedBytesAfterLeavingA).toBeLessThanOrEqual(96 * 1024 * 1024)
    // Stale historical zoom bitmaps trimmed out of the 96 MiB budget were properly closed!
    expect(staleBitmaps.some(bmp => bmp.close.mock.calls.length === 1)).toBe(true)

    // Pan/zoom Page B to a custom camera
    const viewB = { x: 210, y: -140, zoom: 3 }
    editor.set({ view: viewB })
    await renderSurface()
    await settleCurrentView(false)

    // Switch Page B -> Page A: restores viewA AND hits PageResidencyCache with 0 onscreen worker tile renders!
    const callsBeforeReturn = state.calls.length
    expect(editor.switchPage(pageA)).toBe(true)
    expect(editor.state.view).toEqual(viewA)
    await renderSurface()

    const newCallsOnReturn = state.calls.slice(callsBeforeReturn)
    expect(newCallsOnReturn.filter(c => c.options.tileViewport?.some((t: any) => !t.prefetch))).toHaveLength(0)

    // Single compositor ACK makes Page A immediately presentationReady and detailReady!
    const returnComposite = state.composites.at(-1)!
    expect(returnComposite.presentation?.preview).toBe(false)
    const activeIds = returnComposite.items.filter((i: any) => i.active).map((i: any) => i.tile.gpuTile)
    expect(activeIds.length).toBeGreaterThan(0)
    await act(async () => {
      returnComposite.onPresented(
        {
          view: viewA,
          width: 1024,
          height: 768,
          dpr: 2,
          interaction: false,
          ids: activeIds,
        },
        returnComposite.presentation,
        device(),
      )
    })

    const presentationOnA = container.querySelector('.kernel-presentation')!
    const tilesOnA = container.querySelector('.kernel-tiles')!
    expect(tilesOnA.getAttribute('data-page-cache-hits')).toBe('1')
    expect(presentationOnA.getAttribute('data-presentation-ready')).toBe('true')
    expect(tilesOnA.getAttribute('data-detail-ready')).toBe('true')

    editor.change('Edit an independent page', draft => { draft.nodes[rectangle.id].opacity = .5 })
    await renderSurface()
    await settleCurrentView(false)
    expect(container.querySelector('.kernel-tiles')!.getAttribute('data-page-cache-pages')).toBe('1')

    // The local change on A did not invalidate B's independent pixels.
    const callsBeforeB = state.calls.length
    expect(editor.switchPage(pageB.id)).toBe(true)
    expect(editor.state.view).toEqual(viewB)
    await renderSurface()
    expect(container.querySelector('.kernel-tiles')!.getAttribute('data-page-cache-hits')).toBe('2')
    expect(state.calls.slice(callsBeforeB).filter(c => c.options.tileViewport?.some((tile: any) => !tile.prefetch))).toHaveLength(0)
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    if (idle) vi.useRealTimers()
  }
})
