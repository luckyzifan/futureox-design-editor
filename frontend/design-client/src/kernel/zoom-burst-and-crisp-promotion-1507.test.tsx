// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { canvasOverlayCommands } from '../canvas-overlay-commands'
import { selectionLocalBounds } from '../canvas-view'
import { apply, bounds, boxPoints, scene } from '../geometry'
import { blank, node } from '../model'
import { keepCompleteCameraBacking, NavigationBacking, NAVIGATION_BACKING_BYTES } from './navigation-backing'
import { NavigationZoom } from './navigation-zoom'
import { renderPreviewRegions, type PreviewTile } from './preview-tiles'
import { ResidentCompositeSurface } from './ResidentCompositeSurface'

const navHarness = vi.hoisted(() => ({
  enabled: false,
  useRealResident: false,
  navState: {
    active: false,
    suspended: false,
    zoomingIn: false,
    zoomingOut: false,
    panEnabled: true,
    panAfterZoomOut: false,
    sample: undefined as undefined | { sequence: number; view: { x: number; y: number; zoom: number } },
  },
  zooming: false,
  cameraMoving: false,
  dpr: 2,
  filtered: false,
  pending: [] as any[],
  clients: [] as any[],
  composites: [] as any[],
}))

vi.mock('./client', async original => {
  const actual = await original<any>()
  return {
    ...actual,
    renderExecutionPolicy: {
      desktopDisplay: true,
      desktopFullMath: true,
      cpuOnly: false,
      hdrCompositing: false,
      imageMips: false,
      imageAtlas: false,
    },
    KernelClient: class {
      onDamage?: (damage: any) => void
      onDocumentSynchronized?: (receipt: any) => void
      cancelPreview = vi.fn(() => {
        for (const job of navHarness.pending) {
          if (!job.settled && (job.options.livePreview || job.options.tileViewport?.length)) {
            job.reject(new Error('PREVIEW_CANCELLED'))
          }
        }
      })
      cancelTileFill = vi.fn((abandonedDensity?: number) => {
        for (const job of navHarness.pending) {
          if (!job.settled && job.options.renderIntent === 'canvas' && job.options.tileViewport?.length) {
            if (abandonedDensity === undefined || job.options.tileViewport.some((t: any) => t.zoom === abandonedDensity)) {
              job.reject(new Error('PREVIEW_CANCELLED'))
            }
          }
        }
      })
      dispose = vi.fn()
      releasePresented = vi.fn()
      recordViewportDiagnostic() {}
      presentationDiagnosticsEnabled() { return false }
      constructor() { navHarness.clients.push(this) }
      render(document: any, options: any, ...args: any[]) {
        const progress = args[5]
        const signal: AbortSignal | undefined = args[6]
        return new Promise<any>((resolve, reject) => {
          const entry = { document, options, progress, signal, settled: false, resolve: (v: any) => {
            entry.settled = true
            resolve(v)
          }, reject: (e: any) => {
            entry.settled = true
            reject(e)
          } }
          signal?.addEventListener('abort', () => {
            if (!entry.settled) {
              entry.settled = true
              reject(new Error('PREVIEW_CANCELLED'))
            }
          }, { once: true })
          navHarness.pending.push(entry)
        })
      }
    },
  }
})

vi.mock('./module', () => ({ initializeKernelModule: async () => {} }))
vi.mock('./canvas-effect-sampling', async original => ({
  ...await original<any>(),
  pageHasFilteredContent: () => navHarness.filtered,
}))
vi.mock('./use-navigation-zoom', async original => {
  const actual = await original<any>()
  return {
    ...actual,
    useNavigationZoom: (...args: any[]) => navHarness.enabled ? navHarness.navState : actual.useNavigationZoom(...args),
  }
})
vi.mock('./use-raster-density', () => ({ useRasterDensity: (density: number) => density }))
vi.mock('./use-zoom-activity', () => ({
  useZoomActivity: () => navHarness.zooming,
  useCameraActivity: () => navHarness.cameraMoving,
}))
vi.mock('./presentation', async original => ({
  ...await original<any>(),
  useDevicePixelRatio: () => navHarness.dpr,
  useDisplayCapability: () => undefined,
}))
vi.mock('./ResidentCompositeSurface', async original => {
  const actual = await original<any>()
  return {
    ...actual,
    ResidentCompositeSurface: (props: any) => {
      if (navHarness.useRealResident) return React.createElement(actual.ResidentCompositeSurface, props)
      navHarness.composites.push(props)
      return null
    },
  }
})
vi.mock('./TileCompositeSurface', () => ({ TileCompositeSurface: () => null }))

beforeEach(() => {
  navHarness.enabled = false
  navHarness.useRealResident = false
  navHarness.navState = {
    active: false,
    suspended: false,
    zoomingIn: false,
    zoomingOut: false,
    panEnabled: true,
    panAfterZoomOut: false,
    sample: undefined,
  }
  navHarness.zooming = false
  navHarness.cameraMoving = false
  navHarness.dpr = 2
  navHarness.filtered = false
  navHarness.pending = []
  navHarness.clients = []
  navHarness.composites = []
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WebGL2RenderingContext', function () {})
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} })
  vi.stubEnv('VITE_DESIGN_NATIVE_NAVIGATION', '0')
  vi.stubEnv('VITE_DESIGN_SHARP_ZOOM', '0')
  vi.stubEnv('VITE_DESIGN_GESTURE_DENSITY_HEADROOM', '0')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  delete (navigator as any).gpu
})

test('renderPreviewRegions orders 54-subtile viewport previews center-out and halts immediately on cancellation', async () => {
  const visited: PreviewTile[] = []
  let cancelled = false
  await expect(renderPreviewRegions(
    2200,
    1520,
    async tile => {
      visited.push(tile)
      if (visited.length === 2) cancelled = true
    },
    256,
    undefined,
    async () => {
      if (cancelled) throw new Error('PREVIEW_CANCELLED')
    },
  )).rejects.toThrow('PREVIEW_CANCELLED')

  // Only the 2 center-most regions were compiled/rasterized instead of all 54 subtiles.
  expect(visited).toHaveLength(2)
  const centerDist = (tile: PreviewTile) =>
    Math.hypot(tile.x + tile.width / 2 - 1100, tile.y + tile.height / 2 - 760)
  const cornerDist = centerDist({ x: 0, y: 0, width: 256, height: 256 })
  expect(centerDist(visited[0])).toBeLessThan(260)
  expect(centerDist(visited[0])).toBeLessThan(cornerDist)
  expect(visited[0]).not.toEqual({ x: 0, y: 0, width: 256, height: 256 })
})

test('45-step continuous wheel zoom + 0ms reverse burst coalesces <2x steps, preempts stale work, and drains settle queue immediately', async () => {
  navHarness.enabled = true
  const { ProgressiveSurfaceImpl } = await import('./ProgressiveSurface')
  const { planTilesAligned } = await import('./tile-plan-aligned')

  const doc = blank('Products 45-step wheel burst')
  const board = node('frame', 0, 0, 1440, 1030)
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id
  const width = 1024, height = 512

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const latestComposite = () => navHarness.composites.at(-1)

  const renderView = async (view: { x: number; y: number; zoom: number }) => {
    await act(async () => {
      root.render(React.createElement(ProgressiveSurfaceImpl, {
        document: doc,
        pageId,
        width,
        height,
        view,
        grid: false,
        rasterProfile: 'analytic',
        backend: 'webgpu',
        onFallback: message => { throw new Error(message) },
      }))
    })
  }

  try {
    // 1. Settle initial native viewport at zoom = 1, dpr = 2 (tile.zoom = 2).
    const initialView = { x: 0, y: 0, zoom: 1 }
    await renderView(initialView)
    await vi.waitFor(() => expect(navHarness.pending.length).toBeGreaterThanOrEqual(1))

    // Complete document sync + initial native tiles.
    let nextGpuTile = 100
    while (navHarness.pending.some(p => !p.settled)) {
      for (const job of navHarness.pending.filter(p => !p.settled)) {
        await act(async () => {
          if (job.options.tileViewport) {
            for (const tile of job.options.tileViewport) {
              job.progress?.({
                ...tile,
                gpuTile: nextGpuTile++,
                bytes: new Uint8Array(0),
                backend: 'webgpu',
                milliseconds: 1,
                cached: false,
              })
            }
          }
          job.resolve({
            gpuTile: job.options.livePreview ? nextGpuTile++ : undefined,
            bytes: new Uint8Array(0),
            backend: 'webgpu',
            milliseconds: 1,
            compileMs: 1,
          })
        })
      }
    }
    await renderView(initialView)
    const device = { client: navHarness.clients[0], deviceWorkerScope: 1, deviceIncarnation: 1, deviceOwner: 1 }
    expect(latestComposite().items.length).toBeGreaterThan(0)
    await act(async () => {
      for (const item of latestComposite().items) latestComposite().onReady(item.tile.key, item.tile.serial, false)
    })
    await renderView(initialView)
    const activeInitial = latestComposite().items.filter((item: any) => item.active)
    expect(activeInitial.length).toBeGreaterThan(0)
    await act(async () => {
      latestComposite().onPresented({
        ids: activeInitial.map((i: any) => i.tile.gpuTile),
        view: initialView,
        width,
        height,
        dpr: 2,
        interaction: false,
        preview: false,
      }, latestComposite().presentation, device)
    })
    await renderView(initialView)
    expect(host.querySelector('[data-detail-ready="true"]')).not.toBeNull()

    const baselineJobCount = navHarness.pending.length
    const zoomController = new NavigationZoom(initialView)
    let clockMs = 1_000

    // 2. Drive a realistic 45-step continuous wheel zoom-in (zoom: 1.0 -> ~14.9) at ~16ms cadence.
    let currentView = { ...initialView }
    let previewCallsBelow2x = 0
    let maxConcurrentActiveJobs = 0

    for (let step = 1; step <= 45; step++) {
      clockMs += 16
      const nextZoom = +(1 * Math.pow(1.062, step)).toFixed(4)
      // Anchor zoom around viewport center (512, 256) so viewport stays inside [0..1024, 0..512].
      currentView = {
        x: 512 - (512 - initialView.x) * (nextZoom / initialView.zoom),
        y: 256 - (256 - initialView.y) * (nextZoom / initialView.zoom),
        zoom: nextZoom,
      }
      const zoomingIn = zoomController.isZoomingIn(currentView)
      const zoomingOut = zoomController.isZoomingOut(currentView)
      const sample = zoomController.update(currentView, clockMs)
      navHarness.navState = {
        active: sample.active,
        suspended: false,
        zoomingIn,
        zoomingOut,
        panEnabled: true,
        panAfterZoomOut: false,
        sample,
      }
      navHarness.zooming = true
      navHarness.cameraMoving = true
      await renderView(currentView)

      const burstJobs = navHarness.pending.slice(baselineJobCount)
      if (nextZoom < 1.98) {
        previewCallsBelow2x = burstJobs.filter(j => j.options.livePreview === true).length
      }
      const currentlyInFlight = burstJobs.filter(j => !j.settled).length
      maxConcurrentActiveJobs = Math.max(maxConcurrentActiveJobs, currentlyInFlight)
    }

    // Strictly inside <2x, resident native tiles cover the viewport with zero 54-subtile livePreview floods!
    expect(previewCallsBelow2x).toBe(0)
    // Preemption + mailbox coalescing keeps concurrent worker jobs strictly bounded!
    expect(maxConcurrentActiveJobs).toBeLessThanOrEqual(2)

    // 3. 0ms reverse wheel zoom burst (14.9x -> 1.35x) without waiting!
    for (let r = 1; r <= 12; r++) {
      clockMs += 8
      const revZoom = +(currentView.zoom * 0.82).toFixed(4)
      currentView = {
        x: 512 - (512 - initialView.x) * (revZoom / initialView.zoom),
        y: 256 - (256 - initialView.y) * (revZoom / initialView.zoom),
        zoom: Math.max(1.25, revZoom),
      }
      const zoomingIn = zoomController.isZoomingIn(currentView)
      const zoomingOut = zoomController.isZoomingOut(currentView)
      const sample = zoomController.update(currentView, clockMs)
      navHarness.navState = {
        active: sample.active,
        suspended: false,
        zoomingIn,
        zoomingOut,
        panEnabled: true,
        panAfterZoomOut: false,
        sample,
      }
      await renderView(currentView)
    }

    // Any narrow deep-zoom livePreview started before reversal was immediately aborted!
    const preSettlePreviews = navHarness.pending.slice(baselineJobCount).filter(j => j.options.livePreview === true)
    for (const previewJob of preSettlePreviews) {
      if (previewJob.options.view.zoom > currentView.zoom * 2 * 1.05) {
        expect(previewJob.signal?.aborted).toBe(true)
      }
    }

    // 4. Wheel stops (settle at currentView, covered by initial zoom=1 resident tiles within 2x!).
    navHarness.navState = {
      active: false,
      suspended: false,
      zoomingIn: false,
      zoomingOut: false,
      panEnabled: false,
      panAfterZoomOut: false,
      sample: undefined,
    }
    navHarness.zooming = false
    navHarness.cameraMoving = false
    await renderView(currentView)

    // Every undelivered navigation livePreview is aborted immediately so exact canvas tiles start with 0 queue drain!
    for (const previewJob of navHarness.pending.slice(baselineJobCount).filter(j => j.options.livePreview === true)) {
      expect(previewJob.settled).toBe(true)
    }
    const unsettledAtSettle = navHarness.pending.slice(baselineJobCount).filter(
      j => !j.settled && !(j.options.tileViewport?.length > 0 && j.options.tileViewport.every((t: any) => t.prefetch === true)),
    )
    expect(unsettledAtSettle).toHaveLength(1)
    const exactSettleJob = unsettledAtSettle[0]
    expect(exactSettleJob.options.renderIntent).toBe('canvas')
    if (exactSettleJob.options.wholeViewportCommit) {
      expect(exactSettleJob.options.width).toBe(width * 2)
      expect(exactSettleJob.options.height).toBe(height * 2)
      expect(Math.abs(exactSettleJob.options.view.zoom - currentView.zoom * 2)).toBeLessThan(1e-6)
    } else {
      expect(exactSettleJob.options.tileViewport.every((t: any) => Math.abs(t.zoom - currentView.zoom * 2) < 1e-6)).toBe(true)
      const expectedPlanCount = planTilesAligned(
        { x: -currentView.x / currentView.zoom, y: -currentView.y / currentView.zoom, width: width / currentView.zoom, height: height / currentView.zoom },
        currentView.zoom * 2,
        64,
        { x: (currentView.x * 2) - Math.floor(currentView.x * 2), y: (currentView.y * 2) - Math.floor(currentView.y * 2) },
      ).length
      expect(exactSettleJob.options.tileViewport).toHaveLength(expectedPlanCount)
    }
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('in-motion crisp focal tiles promote immediately via zoomUnderlay and multi-tile reversibleBasis without breaking cold zoom-out safety (#59)', async () => {
  navHarness.useRealResident = true
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {}
    getContext() { return null }
  })
  vi.stubGlobal('ImageBitmapRenderingContext', class {})
  const bitmapContext = { transferFromImageBitmap: vi.fn() } as unknown as ImageBitmapRenderingContext
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => {
    if (kind === 'bitmaprenderer') return bitmapContext
    if (kind === '2d') return { clearRect: vi.fn(), drawImage: vi.fn(), save: vi.fn(), restore: vi.fn() } as any
    return null
  }) as typeof HTMLCanvasElement.prototype.getContext)

  // Verify multi-tile NavigationBacking marks atlas.complete + reversibleBasis once regions cover bounds,
  // while keeping cold unbacked basis strict.
  const backingHost = document.createElement('div')
  const history = new NavigationBacking(backingHost)
  const scope = {}
  const pageBounds = { x: 0, y: 0, width: 1000, height: 800 }
  const wideAck = {
    view: { x: 0, y: 0, zoom: 1 }, width: 1000, height: 800, dpr: 2,
    interaction: false, ids: [10], gpuOverlay: true, navigationBackingBytes: NAVIGATION_BACKING_BYTES,
  }
  const narrowAck = { ...wideAck, view: { x: -150, y: -120, zoom: 1.5 }, ids: [11] }
  history.bind(scope)
  history.capture(document.createElement('canvas'), wideAck)
  // Cold (0 warmed tiles): reversibleBasis is undefined -> keepCompleteCameraBacking holds wide basis.
  expect(history.reversibleBasis(wideAck, narrowAck, pageBounds)).toBeUndefined()
  expect(keepCompleteCameraBacking(wideAck, narrowAck, true, true, narrowAck,
    history.reversibleBasis(wideAck, narrowAck, pageBounds), true)).toBe(true)

  // Warm 4 multi-tile overview quadrants covering [0..1000] x [0..800].
  const quadrants = [
    { key: 'q0', x: -1, y: -1, width: 502, height: 402, gutter: 1, zoom: 1, gpuTile: 201 },
    { key: 'q1', x: 499, y: -1, width: 502, height: 402, gutter: 1, zoom: 1, gpuTile: 202 },
    { key: 'q2', x: -1, y: 399, width: 502, height: 402, gutter: 1, zoom: 1, gpuTile: 203 },
    { key: 'q3', x: 499, y: 399, width: 502, height: 402, gutter: 1, zoom: 1, gpuTile: 204 },
  ]
  for (const q of quadrants) {
    history.warm(pageBounds, [q], async (_id, consume) => consume({ width: q.width, height: q.height } as ImageBitmap), () => {})
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  expect(history.completeFrame).toEqual({ view: { x: -0, y: -0, zoom: 1 }, width: 1000, height: 800 })
  expect(keepCompleteCameraBacking(wideAck, narrowAck, true, true, narrowAck,
    history.reversibleBasis(wideAck, narrowAck, pageBounds), true)).toBe(false)
  history.dispose()

  // Mount ResidentCompositeSurface and verify zoomUnderlay is enabled for partial crisp focal tiles during zoom-in,
  // then cleared once full viewport coverage arrives!
  const doc = blank('Crisp focal promotion')
  const board = node('frame', 0, 0, 1000, 800)
  const shape = node('rectangle', 200, 160, 200, 160)
  board.children = [shape.id]
  doc.nodes = { [board.id]: board, [shape.id]: shape }
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id
  const entries = scene(doc, pageId)
  const boardEntry = entries.find(e => e.id === board.id)!
  const shapeEntry = entries.find(e => e.id === shape.id)!
  const local = selectionLocalBounds(doc, shape.id)
  const corners = boxPoints(local).map(point => apply(shapeEntry.matrix, point))
  const box = bounds(corners)

  const client = {
    attachPresentation: vi.fn(),
    present: vi.fn(),
    acceptPresentation: vi.fn(),
    releasePresented: vi.fn(),
    cancelTileFill: vi.fn(),
    copyNavigationTile: vi.fn(async (_id: number, consume: (bmp: ImageBitmap) => void) => {
      consume({ width: 502, height: 402 } as ImageBitmap)
    }),
    presentationDiagnosticsEnabled: () => false,
    onPresentation: undefined as ((stats: Record<string, unknown>) => void) | undefined,
  }

  const baseTile = {
    key: 'base:0', serial: 1, gpuTile: 10, x: 0, y: 0, width: 2000, height: 1600,
    zoom: 2, gutter: 0, bytes: new Uint8Array(0), document: doc, revision: 1,
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)

  const renderSurface = async (view: { x: number; y: number; zoom: number }, zoomInputActive: boolean, items: any[]) => {
    const overlay = canvasOverlayCommands({
      document: doc, pageId, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
      selected: [shapeEntry], owners: [shape.id], frameTitles: [boardEntry],
      localSelection: local, selectionCorners: corners, selectionBox: box,
      measurementTarget: null, uiMode: 'figma', zoom: view.zoom,
    })
    await act(async () => {
      root.render(React.createElement(ResidentCompositeSurface, {
        client: client as never,
        items: items as never,
        view,
        width: 1000,
        height: 800,
        dpr: 2,
        pageId,
        overview: pageBounds,
        overviewTiles: quadrants as never,
        preserveZoomBasis: true,
        rasterProfile: 'analytic',
        backend: 'webgpu',
        sourceDocument: doc,
        contentRevision: 1,
        translationItems: items as never,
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
    await renderSurface({ x: 0, y: 0, zoom: 1 }, false, [{ tile: baseTile, active: true, gutter: 0, layer: 0 }])
    expect(client.present).toHaveBeenCalledTimes(1)
    const firstPresented = client.present.mock.calls[0][0]
    expect(firstPresented.zoomUnderlay).toBeUndefined()

    await act(async () => {
      client.onPresentation?.({
        bitmap: { width: 2000, height: 1600, close: vi.fn() },
        presented: {
          presentationId: firstPresented.presentationId,
          presentationToken: 1,
          view: { x: 0, y: 0, zoom: 1 },
          width: 1000,
          height: 800,
          dpr: 2,
          gpuOverlay: true,
          gpuSelection: true,
          interaction: false,
          preview: false,
          navigationBackingBytes: NAVIGATION_BACKING_BYTES,
          ids: [10],
        },
      })
    })
    // Warm all 4 multi-tile quadrants into NavigationBacking and drain final refresh callback.
    for (let i = 0; i < 4; i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
      await renderSurface({ x: 0, y: 0, zoom: 1 }, false, [{ tile: baseTile, active: true, gutter: 0, layer: 0 }])
    }
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

    // Partial crisp focal tile (514x514 at zoom=5, covering only center of zoom=2.5 viewport) promotes with zoomUnderlay: true!
    const crispFocalTile = {
      key: 'focal:0', serial: 2, gpuTile: 55, x: 743, y: 543, width: 514, height: 514,
      zoom: 5, gutter: 1, bytes: new Uint8Array(0), document: doc, revision: 1,
    }
    const callsBeforeFocal = client.present.mock.calls.length
    await renderSurface({ x: -500, y: -400, zoom: 2.5 }, true, [{ tile: crispFocalTile, active: true, gutter: 1, layer: 2 }])
    expect(client.present.mock.calls.length).toBeGreaterThan(callsBeforeFocal)
    const focalFrame = client.present.mock.calls.at(-1)![0]
    expect(focalFrame.zoomUnderlay).toBe(true)

    // Once full-viewport crisp coverage arrives, zoomUnderlay clears back to undefined!
    const fullCrispTile = {
      key: 'crisp:full', serial: 3, gpuTile: 56, x: 1000, y: 800, width: 2000, height: 1600,
      zoom: 5, gutter: 0, bytes: new Uint8Array(0), document: doc, revision: 1,
    }
    await renderSurface({ x: -500, y: -400, zoom: 2.5 }, false, [{ tile: fullCrispTile, active: true, gutter: 0, layer: 2 }])
    expect(client.present.mock.calls.at(-1)![0].zoomUnderlay).toBeUndefined()
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test.each([
  { oldWidth: 320, oldHeight: 300, expectedTiles: 1 },
  { oldWidth: 1800, oldHeight: 400, expectedTiles: 4 },
])('repairs all and only onscreen damage for a $oldWidth-wide original before prefetch (#1507)', async ({ oldWidth, oldHeight, expectedTiles }) => {
  navHarness.enabled = true
  navHarness.dpr = 1
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const { ProgressiveSurfaceImpl } = await import('./ProgressiveSurface')

  const doc = blank('Damaged-only prepare guard')
  const board = node('frame', 0, 0, oldWidth, oldHeight)
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id
  const width = 2048, height = 512, view = { x: 0, y: 0, zoom: 1 }

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const latestComposite = () => navHarness.composites.at(-1)

  const renderDoc = async (currentDoc: typeof doc) => {
    await act(async () => {
      root.render(React.createElement(ProgressiveSurfaceImpl, {
        document: currentDoc,
        pageId,
        width,
        height,
        view,
        grid: false,
        rasterProfile: 'analytic',
        backend: 'webgpu',
        onFallback: message => { throw new Error(message) },
      }))
    })
  }

  try {
    await renderDoc(doc)
    await vi.waitFor(() => expect(navHarness.pending.length).toBeGreaterThanOrEqual(1))
    let gpuId = 300
    while (navHarness.pending.some(p => !p.settled)) {
      for (const job of navHarness.pending.filter(p => !p.settled)) {
        await act(async () => {
          for (const tile of job.options.tileViewport ?? []) {
            job.progress?.({ ...tile, gpuTile: gpuId++, bytes: new Uint8Array(0), backend: 'webgpu', milliseconds: 1, cached: false })
          }
          job.resolve({ bytes: new Uint8Array(0), backend: 'webgpu', milliseconds: 1, compileMs: 1 })
        })
      }
    }
    await renderDoc(doc)
    await act(async () => {
      for (const item of latestComposite().items) latestComposite().onReady(item.tile.key, item.tile.serial, false)
    })
    await renderDoc(doc)
    const device = { client: navHarness.clients[0], deviceWorkerScope: 1, deviceIncarnation: 1, deviceOwner: 1 }
    await act(async () => {
      latestComposite().onPresented({
        ids: latestComposite().items.filter((i: any) => i.active).map((i: any) => i.tile.gpuTile),
        view,
        width,
        height,
        dpr: 1,
        interaction: false,
        preview: false,
      }, latestComposite().presentation, device)
    })
    await renderDoc(doc)

    // Shrinking a previously wide frame must erase its old pixels too.
    const beforeCalls = navHarness.pending.length
    const edited = {
      ...doc,
      nodes: {
        ...doc.nodes,
        [board.id]: { ...board, width: 300 },
      },
    }
    await renderDoc(edited)
    await vi.waitFor(() => expect(navHarness.pending.length).toBeGreaterThan(beforeCalls))
    const syncJob = navHarness.pending[beforeCalls]
    expect(syncJob.options.tileViewport).toEqual([])

    // Emit bounded paint damage touching ONLY x=[0..350] (1st of 4 onscreen tiles!).
    await act(async () => {
      navHarness.clients[0].onDamage?.({ full: false, bounds: [0, 0, 350, 300], rects: [[0, 0, 350, 300]] })
      syncJob.resolve({ bytes: new Uint8Array(0), backend: 'webgpu', milliseconds: 1, compileMs: 1 })
    })

    await vi.waitFor(() =>
      expect(navHarness.pending.slice(beforeCalls + 1).some(j => j.options.tileViewport?.length > 0)).toBe(true),
    )
    const repairBatch = navHarness.pending.slice(beforeCalls + 1).find(j => j.options.tileViewport?.length > 0)!
    // The native damage hint covers one tile. The authored old/new union may be wider.
    expect(repairBatch.options.tileViewport).toHaveLength(expectedTiles)
    expect(repairBatch.options.tileViewport.every((tile: { prefetch?: boolean }) => !tile.prefetch)).toBe(true)
    const preparedWidth = repairBatch.options.tilePrepareViewport.w
    if (expectedTiles === 1) expect(preparedWidth).toBeLessThanOrEqual(514)
    else expect(preparedWidth).toBeGreaterThanOrEqual(oldWidth)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('continuous wheel frames hold one GPU viewport schedule until the sample changes (#1507)', async () => {
  vi.stubEnv('VITE_DESIGN_NAVIGATION_SCHEDULE_HOLD', '1')
  navHarness.enabled = false
  let now = 5_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const { ProgressiveSurfaceImpl } = await import('./ProgressiveSurface')
  const doc = blank('Schedule hold')
  const board = node('frame', 0, 0, 800, 600)
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const renderView = async (zoom: number) => {
    await act(async () => {
      root.render(React.createElement(ProgressiveSurfaceImpl, {
        document: doc,
        pageId: doc.pages[0].id,
        width: 1280,
        height: 820,
        view: { x: -zoom * 20, y: -zoom * 12, zoom },
        grid: false,
        rasterProfile: 'analytic',
        backend: 'webgpu',
        onFallback: message => { throw new Error(message) },
      }))
    })
  }
  const counts = () => {
    const tiles = host.querySelector<HTMLElement>('.kernel-tiles')
    return {
      runs: Number(tiles?.dataset.navigationScheduleRuns || 0),
      holds: Number(tiles?.dataset.navigationScheduleHolds || 0),
    }
  }
  try {
    await renderView(1)
    for (const zoom of [1.04, 1.08, 1.12, 1.16, 1.2, 1.24, 1.28]) await renderView(zoom)
    const held = counts()
    expect(held.holds).toBeGreaterThan(0)
    expect(held.runs).toBeLessThan(held.holds)

    now += 1_000
    vi.stubEnv('VITE_DESIGN_NAVIGATION_SCHEDULE_HOLD', undefined)
    const runsBefore = held.runs
    const holdsBefore = held.holds
    for (const zoom of [1.32, 1.36, 1.4, 1.44]) await renderView(zoom)
    const released = counts()
    expect(released.holds).toBe(holdsBefore)
    expect(released.runs).toBeGreaterThanOrEqual(runsBefore + 4)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test.each([32, 256])('settled jump from 100% directly to %sx holds partial tiles off intermediate composites and swaps the crisp cohort atomically', async targetZoom => {
  navHarness.enabled = true
  navHarness.dpr = 2
  const rafQueue: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { rafQueue.push(cb); return rafQueue.length })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const flushRaf = async () => {
    while (rafQueue.length) {
      const batch = rafQueue.splice(0)
      await act(async () => {
        for (const cb of batch) cb(performance.now())
      })
    }
  }
  const { ProgressiveSurfaceImpl } = await import('./ProgressiveSurface')

  const doc = blank('High-zoom atomic handoff')
  const board = node('frame', 0, 0, 800, 600)
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id
  const width = 512, height = 512

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const latestComposite = () => navHarness.composites.at(-1)!

  const renderAt = async (view: { x: number; y: number; zoom: number }, commandCamera = false) => {
    await act(async () => {
      root.render(React.createElement(ProgressiveSurfaceImpl, {
        document: doc,
        pageId,
        width,
        height,
        view,
        commandCamera,
        grid: false,
        rasterProfile: 'analytic',
        backend: 'webgpu',
        onFallback: message => { throw new Error(message) },
      }))
    })
  }

  try {
    const baseView = { x: 0, y: 0, zoom: 1 }
    await renderAt(baseView, true)
    await vi.waitFor(() => expect(navHarness.pending.length).toBeGreaterThanOrEqual(1))
    let gpuId = 900
    while (navHarness.pending.some(p => !p.settled)) {
      for (const job of navHarness.pending.filter(p => !p.settled)) {
        await act(async () => {
          for (const tile of job.options.tileViewport ?? []) {
            job.progress?.({ ...tile, gpuTile: gpuId++, bytes: new Uint8Array(0), backend: 'webgpu', milliseconds: 1, cached: false })
          }
          job.resolve({ bytes: new Uint8Array(0), backend: 'webgpu', milliseconds: 1, compileMs: 1 })
        })
      }
    }
    await renderAt(baseView, true)
    await act(async () => {
      for (const item of latestComposite().items) latestComposite().onReady(item.tile.key, item.tile.serial, false)
    })
    await renderAt(baseView, true)
    const baseGpuIds = latestComposite().items.filter((i: any) => i.active).map((i: any) => i.tile.gpuTile)
    expect(baseGpuIds.length).toBeGreaterThanOrEqual(4)
    const device = { client: navHarness.clients[0], deviceWorkerScope: 1, deviceIncarnation: 1, deviceOwner: 1 }
    await act(async () => {
      latestComposite().onPresented({
        ids: baseGpuIds,
        view: baseView,
        width,
        height,
        dpr: 2,
        interaction: false,
        preview: false,
      }, latestComposite().presentation, device)
    })
    await renderAt(baseView, true)

    // Jump directly from 100% (zoom=1) to 3200% or 25600% (commandCamera settled jump).
    const beforeHigh = navHarness.pending.length
    const highView = { x: 0, y: 0, zoom: targetZoom }
    await renderAt(highView, true)
    await vi.waitFor(async () => {
      for (const job of navHarness.pending.slice(beforeHigh).filter(p => !p.settled && (p.options.tileViewport?.length ?? 0) < 4)) {
        await act(async () => {
          if (job.options.sequentialViewport) job.reject(new Error('SEQUENTIAL_DISPLAY_UNSUPPORTED'))
          else job.resolve({ bytes: new Uint8Array(0), backend: 'webgpu', milliseconds: 1, compileMs: 1 })
        })
      }
      expect(navHarness.pending.slice(beforeHigh).some(j => (j.options.tileViewport?.length ?? 0) >= 4)).toBe(true)
    })
    const highBatch = navHarness.pending.slice(beforeHigh).find(j => (j.options.tileViewport?.length ?? 0) >= 4)!
    const onscreen = highBatch.options.tileViewport.filter((t: any) => !t.prefetch)
    expect(onscreen.length).toBeGreaterThanOrEqual(4)

    // Deliver the first N-1 high-zoom tiles one by one: none should activate as partial patchwork!
    const highGpuIds: number[] = []
    for (let i = 0; i < onscreen.length - 1; i++) {
      const tile = onscreen[i]
      const id = gpuId++
      highGpuIds.push(id)
      await act(async () => {
        highBatch.progress?.({ ...tile, gpuTile: id, bytes: new Uint8Array(0), backend: 'webgpu', milliseconds: 1, cached: false })
      })
      await flushRaf()
      const imported = latestComposite().items.find((item: any) => item.tile.gpuTile === id)?.tile
      if (imported) {
        await act(async () => {
          latestComposite().onReady(imported.key, imported.serial, false)
        })
        await flushRaf()
      }
      const activeHigh = latestComposite().items.filter((item: any) => item.active && item.tile.zoom === targetZoom * 2)
      expect(activeHigh).toHaveLength(0)
    }

    // Deliver the final onscreen tile: the entire crisp high-zoom cohort activates atomically together!
    const lastTile = onscreen[onscreen.length - 1]
    const lastId = gpuId++
    highGpuIds.push(lastId)
    await act(async () => {
      highBatch.progress?.({ ...lastTile, gpuTile: lastId, bytes: new Uint8Array(0), backend: 'webgpu', milliseconds: 1, cached: false })
      highBatch.resolve({ bytes: new Uint8Array(0), backend: 'webgpu', milliseconds: 1, compileMs: 1 })
    })
    await flushRaf()
    for (const id of highGpuIds) {
      const imported = latestComposite().items.find((item: any) => item.tile.gpuTile === id)!.tile
      await act(async () => {
        latestComposite().onReady(imported.key, imported.serial, false)
      })
    }
    await flushRaf()
    const activeIds = latestComposite().items.filter((item: any) => item.active).map((i: any) => i.tile.gpuTile)
    expect(new Set(activeIds)).toEqual(new Set(highGpuIds))
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('complex root artboard (>16 subtree nodes) post-transform settle takes atomic wholeViewportCommit and reports GPU adapter info (#1507, #2218)', async () => {
  const { ProgressiveSurfaceImpl } = await import('./ProgressiveSurface')
  const doc = blank('Products 9k root artboard settle')
  const artboard = node('frame', 0, 0, 1280, 900)
  const childIds: string[] = []
  for (let i = 0; i < 20; i++) {
    const child = node('rectangle', (i % 5) * 200, Math.floor(i / 5) * 180, 120, 100)
    doc.nodes[child.id] = child
    childIds.push(child.id)
  }
  artboard.children = childIds
  doc.nodes[artboard.id] = artboard
  doc.pages[0].children = [artboard.id]
  const pageId = doc.pages[0].id
  const width = 1024, height = 768
  const view = { x: 0, y: 0, zoom: 1 }

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const latestComposite = () => navHarness.composites.at(-1)
  let commitListener: ((event: any) => void) | undefined
  const subscribeDocumentCommits = (listener: (event: any) => void) => {
    commitListener = listener
    return () => { commitListener = undefined }
  }

  const renderDoc = async (currentDoc: typeof doc, selected: string[]) => {
    await act(async () => {
      root.render(React.createElement(ProgressiveSurfaceImpl, {
        document: currentDoc,
        pageId,
        width,
        height,
        view,
        grid: false,
        rasterProfile: 'analytic',
        backend: 'webgpu',
        subscribeDocumentCommits,
        interaction: {
          document: currentDoc,
          selection: selected,
          active: false,
          epoch: 1,
          control: { current: null },
          onReady() {},
        },
        onFallback: message => { throw new Error(message) },
      }))
    })
  }

  try {
    // 1. Settle initial viewport and verify WebGPU adapter info reporting (#2218).
    await renderDoc(doc, [artboard.id])
    await vi.waitFor(() => expect(navHarness.pending.length).toBeGreaterThanOrEqual(1))
    let gpuId = 900
    while (navHarness.pending.some(p => !p.settled)) {
      for (const job of navHarness.pending.filter(p => !p.settled)) {
        await act(async () => {
          if (job.options.wholeViewportCommit) {
            job.progress?.({
              key: `commit-capture:init:${gpuId}`,
              x: 0, y: 0, width: width * 2, height: height * 2, zoom: 2, gutter: 0,
              committedViewport: true, viewportPreview: true, gpuTile: gpuId++,
              backend: 'webgpu', description: 'intel gen-12lp', milliseconds: 2, cached: false,
            })
            job.resolve({
              bytes: new Uint8Array(0), backend: 'webgpu', retainedCommit: true,
              description: 'intel gen-12lp', milliseconds: 2, compileMs: 1,
            })
          } else {
            for (const tile of job.options.tileViewport || []) {
              job.progress?.({
                ...tile, gpuTile: gpuId++, bytes: new Uint8Array(0),
                backend: 'webgpu', description: 'intel gen-12lp', milliseconds: 1, cached: false,
              })
            }
            job.resolve({ bytes: new Uint8Array(0), backend: 'webgpu', description: 'intel gen-12lp', milliseconds: 1, compileMs: 1 })
          }
        })
      }
    }
    await renderDoc(doc, [artboard.id])
    const device = { client: navHarness.clients[0], deviceWorkerScope: 1, deviceIncarnation: 1, deviceOwner: 1 }
    await act(async () => {
      for (const item of latestComposite().items) latestComposite().onReady(item.tile.key, item.tile.serial, false)
    })
    await renderDoc(doc, [artboard.id])
    const activeInitial = latestComposite().items.filter((i: any) => i.active)
    await act(async () => {
      latestComposite().onPresented({
        ids: activeInitial.map((i: any) => i.tile.gpuTile),
        view, width, height, dpr: 2, interaction: false, preview: false,
      }, latestComposite().presentation, device)
    })
    await renderDoc(doc, [artboard.id])
    const tilesEl = host.querySelector('.kernel-tiles')!
    const statusEl = host.querySelector('.kernel-status')!
    expect(tilesEl.getAttribute('data-detail-ready')).toBe('true')
    expect(tilesEl.getAttribute('data-gpu-adapter')).toBe('intel gen-12lp')
    expect(statusEl.getAttribute('title')).toContain('intel gen-12lp')

    // 2. Rotate/transform the single selected complex root artboard (selectionCount = 1, >16 subtree nodes):
    // damage invalidates the full viewport while retainedEditViewport is active -> chooses 1 atomic wholeViewportCommit!
    const rotated = structuredClone(doc)
    rotated.nodes[artboard.id].transform = [0.866, 0.5, -0.5, 0.866, 40, -20]
    const beforeRotate = navHarness.pending.length
    await act(async () => {
      commitListener?.({ kind: 'edit', document: rotated, pageId, session: 0 })
    })
    await renderDoc(rotated, [artboard.id])
    await vi.waitFor(() => expect(navHarness.pending.length).toBeGreaterThan(beforeRotate))
    const syncJob = navHarness.pending[beforeRotate]
    await act(async () => {
      navHarness.clients[0].onDamage?.({ full: true })
      syncJob.resolve({ bytes: new Uint8Array(0), backend: 'webgpu', milliseconds: 1, compileMs: 1 })
    })
    await vi.waitFor(() => expect(navHarness.pending.length).toBeGreaterThan(beforeRotate + 1))
    const settleJob = navHarness.pending[beforeRotate + 1]
    expect(settleJob.options.wholeViewportCommit).toBe(true)
    expect(settleJob.options.tileViewport).toEqual([])
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
