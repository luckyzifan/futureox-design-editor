// @vitest-environment jsdom
import { installTestGlobals } from '../test-dom'
import { act, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { blank, node } from '../model'
import { freezeOwnedDocument } from '../immutable-document'
import { notifyMemoryReclaim } from './memory-reclaim-bus'

const state = vi.hoisted(() => ({
  dpr: 2,
  bitmapMounts: 0,
  composites: [] as any[],
  clients: [] as any[],
  publishedSerials: new Set<number>(),
  calls: [] as Array<{
    readback?: boolean
    document: any
    options: any
    receive?: (tile: any) => void
    resolve: (value: any) => void
    reject: (error: unknown) => void
  }>,
}))

vi.mock('./client', () => ({
  backendPreference: () => 'webgpu',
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
        state.calls.push({ document, options, readback: _linear, receive, resolve, reject })
      })
    }
  },
}))

vi.mock('./module', () => ({ initializeKernelModule: async () => {} }))
vi.mock('./tile-plan-aligned', async original => {
  const actual = await original<typeof import('./tile-plan-aligned')>()
  return { ...actual, tilePrefetchRings: () => 0 }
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
vi.mock('./ResidentCompositeSurface', () => ({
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
}))
// Keep the bitmap surface and its real selection preparation. Only the
// WebGL texture operations are unavailable in jsdom.
vi.mock('./gpu/tile-compositor', () => ({
  TileCompositor: class {
    constructor() { state.bitmapMounts++ }
    retain() {}
    draw() { return false }
    dispose() {}
  },
}))

beforeEach(() => {
  state.dpr = 2
  state.bitmapMounts = 0
  state.composites = []
  state.clients = []
  state.calls = []
  state.publishedSerials.clear()
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, WebGL2RenderingContext: function () {} })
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

test('switching Project A -> Project B -> Project A reuses native GPU tiles with zero tile re-renders, and memory reclaim evicts parked docs', async () => {
  const { ProgressiveSurface } = await import('./ProgressiveSurface')

  const docA = blank('Project A')
  docA.id = 'a0000000-0000-4000-8000-000000000001'
  const rectA = node('rectangle')
  docA.nodes = { [rectA.id]: rectA }
  docA.pages[0].children = [rectA.id]
  freezeOwnedDocument(docA)

  const docB = blank('Project B')
  docB.id = 'b0000000-0000-4000-8000-000000000002'
  const rectB = node('rectangle')
  docB.nodes = { [rectB.id]: rectB }
  docB.pages[0].children = [rectB.id]
  freezeOwnedDocument(docB)

  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const view = { x: 0, y: 0, zoom: 1 }
  let gpuSeq = 100
  const device = () => ({ client: state.clients[0], deviceWorkerScope: 1, deviceIncarnation: 1, deviceOwner: 1 })

  const renderDoc = async (doc: typeof docA, presentationEpoch: number) => {
    await act(async () => {
      root.render(
        <ProgressiveSurface
          backend="webgpu"
          document={doc}
          pageId={doc.pages[0].id}
          view={view}
          width={512}
          height={512}
          grid={false}
          checkerboard={false}
          rasterProfile="analytic"
          presentationEpoch={presentationEpoch}
          onFallback={() => {}}
        />,
      )
    })
  }

  const flushAndAck = async (emitFullDamageOnSync = false) => {
    let cursor = 0
    while (cursor < state.calls.length) {
      const call = state.calls[cursor++]
      if (call.options.tileViewport?.length) {
        for (const tile of call.options.tileViewport) {
          await act(async () => {
            call.receive?.({
              ...tile,
              bytes: new Uint8Array(0),
              gpuTile: ++gpuSeq,
              backend: 'webgpu',
              milliseconds: 1,
              compileMs: 0,
            })
          })
        }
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
      } else {
        await act(async () => {
          if (emitFullDamageOnSync) state.clients[0]?.onDamage?.({ full: true, reason: 'document-load' })
          call.resolve({
            bytes: new Uint8Array(0),
            gpuTile: 0,
            width: call.options.width,
            height: call.options.height,
            backend: 'webgpu',
            milliseconds: 1,
            compileMs: 0,
          })
        })
      }
    }
    const composite = state.composites.at(-1)
    if (composite && composite.items?.length) {
      const activeIds = composite.items.filter((i: any) => i.active).map((i: any) => i.tile.gpuTile)
      if (activeIds.length) {
        await act(async () => {
          composite.onPresented(
            { view, width: 512, height: 512, dpr: 2, interaction: false, ids: activeIds },
            composite.presentation,
            device(),
          )
        })
      }
    }
  }

  try {
    // 1. Settle Project A (session epoch 1).
    await renderDoc(docA, 1)
    await flushAndAck()
    expect(container.querySelector('.kernel-tiles')!.getAttribute('data-detail-ready')).toBe('true')
    const tilesBeforeSwitch = state.composites.at(-1)!.items.filter((i: any) => i.active).map((i: any) => i.tile.gpuTile)
    expect(tilesBeforeSwitch.length).toBeGreaterThan(0)

    // 2. Switch Project A -> Project B (session epoch increments to 2, just like Editor.load()).
    const callsBeforeB = state.calls.length
    await renderDoc(docB, 2)
    state.calls.splice(0, callsBeforeB)
    await flushAndAck(true)
    expect(container.querySelector('.kernel-tiles')!.getAttribute('data-detail-ready')).toBe('true')

    // 3. Switch Project B -> Project A (session epoch increments to 3): MUST reuse Project A's exact GPU tiles with ZERO tileViewport renders!
    state.calls.length = 0
    await renderDoc(docA, 3)
    await flushAndAck(true)
    const tileRenderCallsOnReturn = state.calls.filter(c => c.options.tileViewport?.length > 0)
    expect(tileRenderCallsOnReturn).toHaveLength(0)
    expect(state.calls.some(c => c.options.wholeViewportCommit)).toBe(false)
    const tilesAfterReturn = state.composites.at(-1)!.items.filter((i: any) => i.active).map((i: any) => i.tile.gpuTile)
    expect(tilesAfterReturn).toEqual(tilesBeforeSwitch)
    expect(container.querySelector('.kernel-tiles')!.getAttribute('data-detail-ready')).toBe('true')

    // 4. Memory reclaim drops parked Project B tiles and frees their GPU handles cleanly.
    const client = state.clients[0]
    client.releasePresented.mockClear()
    await act(async () => { notifyMemoryReclaim() })
    const released = client.releasePresented.mock.calls.flatMap(([ids]: [number[]]) => ids)
    expect(released.length).toBeGreaterThan(0)
    // Active Project A tiles remain intact.
    expect(released.some((id: number) => tilesAfterReturn.includes(id))).toBe(false)
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

test.each(['resident', 'drag', 'disabled', 'no GPU', 'CPU'])(
  '#8067 opening a selected layer starts only the chosen compositor (%s)', async mode => {
    if (mode === 'no GPU') delete (navigator as any).gpu
    vi.stubEnv('VITE_DESIGN_RESIDENT_DISPLAY', mode === 'disabled' ? '0' : '1')
    const { ProgressiveSurface } = await import('./ProgressiveSurface')
    const doc = blank('Reopened FD')
    const rect = node('rectangle', 12, 10, 64, 32)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    freezeOwnedDocument(doc)
    const interaction = {
      document: doc, selection: [rect.id], epoch: 1, active: mode === 'drag',
      gestureKind: mode === 'drag' ? 'move' : undefined,
      control: { current: null }, onReady: vi.fn(),
    }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => {
        root.render(<ProgressiveSurface document={doc} pageId={doc.pages[0].id} interaction={interaction}
          backend={mode === 'CPU' ? 'cpu' : 'webgpu'} presentationEpoch={1} view={{ x: 0, y: 0, zoom: 1 }}
          width={512} height={512} grid={false} onFallback={() => {}} />)
      })
      const captures = state.calls.filter(c => c.options.interactionBranch === 1 && c.readback)
      if (mode === 'resident' || mode === 'drag') {
        expect(captures).toHaveLength(0)
        expect(state.bitmapMounts).toBe(0)
        expect(state.clients).toHaveLength(1)
        const surface = state.composites.at(-1)
        expect(surface.client).toBe(state.clients[0])
        expect(surface.interaction.document).toBe(doc)
        expect(surface.interaction.selection).toEqual([rect.id])
        expect(surface.interaction.active).toBe(interaction.active)
        expect(surface.interaction.control).toBe(interaction.control)
      } else {
        expect(state.composites).toHaveLength(0)
        expect(state.bitmapMounts).toBe(1)
        expect(captures).toHaveLength(1)
        expect(captures[0].document).toBe(doc)
        expect(interaction.onReady).toHaveBeenCalled()
      }
    } finally {
      await act(async () => root.unmount())
    }
  },
)
