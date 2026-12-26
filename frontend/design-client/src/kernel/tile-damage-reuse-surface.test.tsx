import React from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { freezeOwnedDocument } from '../immutable-document'
import { blank, defaultLayout, node as makeNode, paint as makePaint, type DesignDocument, type DesignNode, type Matrix } from '../model'
import { ProgressiveSurfaceImpl } from './ProgressiveSurface'
import { planTiles, type RasterTile } from './tile-cache'

const worker = vi.hoisted(() => ({
  clients: [] as any[],
  calls: [] as any[],
  dpr: 1,
  policy: {
    cpuOnly: false,
    hdrCompositing: false,
    imageMips: false,
    imageAtlas: false,
    desktopFullMath: true,
    desktopDisplay: true,
  },
}))

vi.mock('./use-navigation-zoom', () => ({
  useNavigationZoom: () => ({ active: false, suspended: false, sample: undefined, panEnabled: false }),
}))
vi.mock('./use-zoom-activity', () => ({
  useZoomActivity: () => false,
  useCameraActivity: () => false,
}))
vi.mock('./TileCompositeSurface', () => ({ TileCompositeSurface: () => null }))
vi.mock('./ResidentCompositeSurface', () => ({ ResidentCompositeSurface: () => null }))
vi.mock('./idle-raster-maintenance', () => ({
  scheduleRasterMaintenance: () => () => {},
}))
vi.mock('./module', () => ({ initializeKernelModule: async () => {} }))
vi.mock('./presentation', async importOriginal => ({
  ...(await importOriginal<any>()),
  useDevicePixelRatio: () => worker.dpr,
  useDisplayCapability: () => undefined,
}))
vi.mock('./tile-plan-aligned', async importOriginal => {
  const { clipAlignedTile } = await importOriginal<typeof import('./tile-plan-aligned')>()
  const planTilesAligned = (bounds: any, scale: number, limit?: number, phase?: { x: number; y: number }) =>
    planTiles(bounds, scale, limit, phase)
  return {
    clipAlignedTile,
    planTilesAligned,
    tilePrefetchRings: () => 0,
    planTilesWithPrefetchRim: (bounds: any, scale: number, limit?: number, phase?: { x: number; y: number }) => ({
      viewport: planTilesAligned(bounds, scale, limit, phase),
      rim: [],
      cacheLimitSkipped: 0,
    }),
  }
})
vi.mock('./client', () => ({
  renderExecutionPolicy: worker.policy,
  currentTileSchedulePolicy: () => ({}),
  KernelClient: class {
    onDamage?: (damage: unknown) => void
    recordViewportDiagnostic = vi.fn()
    bindNavigationInput = vi.fn(() => () => {})
    cancelPreview = vi.fn()
    cancelTileFill = vi.fn()
    dispose = vi.fn()
    releasePresented = vi.fn()
    constructor() {
      worker.clients.push(this)
    }
    render(document: unknown, options: any, ...args: any[]) {
      return new Promise((resolve, reject) =>
        worker.calls.push({
          document,
          options,
          reject,
          signal: args[6],
          progress: args[5],
          resolve: (extra = {}) =>
            resolve({
              milliseconds: 1,
              compileMs: 0.5,
              graphMs: 0.3,
              finishMs: 0.2,
              checkpointMs: 0,
              bytes: new Uint8Array(),
              backend: 'webgpu',
              ...extra,
            }),
        }),
      )
    }
  },
}))

function createSurfaceHarness(initialDoc: DesignDocument, seededTiles: (RasterTile & { gpuTile: number })[], width = 2048, height = 1536) {
  const states: any[] = []
  const refs: any[] = []
  const memos: any[] = []
  const effectSlots: any[] = []
  const layoutSlots: any[] = []
  const seededKeys = seededTiles.map(t => t.key)
  let stateIndex = 0
  let refIndex = 0
  let memoIndex = 0
  let effectIndex = 0
  let layoutIndex = 0
  let effects: (() => void)[] = []
  let layouts: (() => void)[] = []

  const same = (a: any[], b: any[]) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i])
  const schedule = (slots: any[], index: number, callback: () => any, deps: any[], list: (() => void)[]) => {
    if (!slots[index] || !same(slots[index].deps, deps)) {
      list.push(() => {
        slots[index]?.cleanup?.()
        slots[index] = { deps, cleanup: callback() }
      })
    }
  }

  const hooks = {
    useSyncExternalStore(_sub: unknown, getSnapshot: () => unknown) {
      return getSnapshot()
    },
    useState(init: any) {
      const index = stateIndex++
      if (!(index in states)) {
        let value = typeof init === 'function' ? init() : init
        if (value instanceof Map) {
          value = new Map(
            seededTiles.map((tile, i) => [
              tile.key,
              {
                ...tile,
                revision: 1,
                serial: i + 1,
                document: initialDoc,
                bytes: new Uint8Array(),
                backend: 'webgpu',
              },
            ]),
          )
        }
        states[index] = value
      }
      return [
        states[index],
        (next: any) => {
          states[index] = typeof next === 'function' ? next(states[index]) : next
        },
      ]
    },
    useRef(init: any) {
      const index = refIndex++
      if (!(index in refs)) {
        refs[index] = { current: init instanceof Set ? new Set(seededKeys) : init }
      }
      return refs[index]
    },
    useCallback(callback: unknown, deps: any[]) {
      const index = memoIndex++
      if (!memos[index] || !same(memos[index].deps, deps)) memos[index] = { deps, value: callback }
      return memos[index].value
    },
    useMemo(read: () => any, deps: any[]) {
      const index = memoIndex++
      if (!memos[index] || !same(memos[index].deps, deps)) memos[index] = { deps, value: read() }
      return memos[index].value
    },
    useEffect(callback: () => any, deps: any[]) {
      schedule(effectSlots, effectIndex++, callback, deps, effects)
    },
    useLayoutEffect(callback: () => any, deps: any[]) {
      schedule(layoutSlots, layoutIndex++, callback, deps, layouts)
    },
  }

  const baseProps = {
    document: initialDoc,
    pageId: initialDoc.pages[0].id,
    width,
    height,
    view: { x: 0, y: 0, zoom: 1 },
    grid: false,
    backend: 'webgpu' as const,
    presentationEpoch: 0,
    onFallback: vi.fn(),
  }

  const render = (override: Record<string, unknown> = {}) => {
    stateIndex = 0
    refIndex = 0
    memoIndex = 0
    effectIndex = 0
    layoutIndex = 0
    effects = []
    layouts = []
    const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
    const previous = internals.H
    let output: any
    try {
      internals.H = hooks
      output = ProgressiveSurfaceImpl({ ...baseProps, ...override } as any)
    } finally {
      internals.H = previous
    }
    for (const run of layouts) run()
    for (const run of effects) run()
    return output
  }

  const dispose = () => {
    for (const slot of [...effectSlots, ...layoutSlots]) slot?.cleanup?.()
  }

  return { render, dispose }
}

function surfaceParts(tree: any) {
  const wrapper = tree.props.children.find((element: any) => element?.props?.className === 'kernel-tiles')
  return { wrapper, compositor: wrapper.props.children }
}

async function flushMicrotasks(rounds = 16) {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

const activeHarnesses: { dispose: () => void }[] = []

afterEach(() => {
  for (const h of activeHarnesses.splice(0)) h.dispose()
  worker.calls.length = 0
  worker.clients.length = 0
  worker.dpr = 1
  Object.assign(worker.policy, {
    cpuOnly: false,
    hdrCompositing: false,
    imageMips: false,
    imageAtlas: false,
    desktopFullMath: true,
    desktopDisplay: true,
  })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function buildAutoLayoutBoardScene(): { doc: DesignDocument; cardId: string; offscreenCardId: string } {
  const doc = blank('Products AutoLayout Scene')
  const board = makeNode('frame', 40, 40, 1920, 1400)
  board.layout = { ...defaultLayout(), mode: 'vertical', gap: 16 }
  const card = makeNode('rectangle', 20, 20, 140, 100)
  const offscreenCard = makeNode('rectangle', 3200, 3200, 120, 90)
  board.children = [card.id]
  doc.nodes = {
    [board.id]: board,
    [card.id]: card,
    [offscreenCard.id]: offscreenCard,
  }
  doc.pages[0].children = [board.id, offscreenCard.id]
  freezeOwnedDocument(doc)
  return { doc, cardId: card.id, offscreenCardId: offscreenCard.id }
}

function patchNode(doc: DesignDocument, id: string, patch: Partial<DesignNode>): DesignDocument {
  const next: DesignDocument = {
    ...doc,
    nodes: {
      ...doc.nodes,
      [id]: { ...doc.nodes[id], ...patch },
    },
  }
  freezeOwnedDocument(next)
  return next
}

describe('ProgressiveSurface localized tile damage reuse (#1507, #131)', () => {
  test('reuses 11 of 12 viewport tiles across move, rotate, resize, property-edit, and undo even under propagation-chain damage', async () => {
    vi.stubGlobal('WebGL2RenderingContext', class {})
    vi.stubGlobal('navigator', { gpu: {} })

    const { doc, cardId } = buildAutoLayoutBoardScene()
    const width = 2048
    const height = 1536
    const view = { x: 0, y: 0, zoom: 1 }
    let nextGpuTile = 1000
    const seeds = planTiles({ x: 0, y: 0, width, height }, 1).map(tile => ({
      ...tile,
      gpuTile: ++nextGpuTile,
    }))
    expect(seeds).toHaveLength(12)

    const h = createSurfaceHarness(doc, seeds, width, height)
    activeHarnesses.push(h)

    // Initial mount + worker synchronization + presenter ACK
    h.render({ document: doc, view })
    await vi.waitFor(() => expect(worker.calls).toHaveLength(1))
    expect(worker.calls[0].options.tileViewport).toEqual([])
    worker.calls[0].resolve()
    await flushMicrotasks()

    const device = { client: worker.clients[0], deviceWorkerScope: 1, deviceIncarnation: 1, deviceOwner: 1 }
    let parts = surfaceParts(h.render({ document: doc, view }))
    parts.compositor.props.onPresented(
      { view, width, height, dpr: 1, interaction: false, ids: seeds.map(t => t.gpuTile) },
      parts.compositor.props.presentation,
      device,
    )
    parts = surfaceParts(h.render({ document: doc, view }))
    expect(parts.wrapper.props['data-detail-ready']).toBe('true')

    // Build sequential edits inside tile (0,0) [0..512, 0..512]:
    const moved = patchNode(doc, cardId, { transform: [1, 0, 0, 1, 80, 60] })
    const cos = Math.cos(0.15)
    const sin = Math.sin(0.15)
    const rotated = patchNode(moved, cardId, { transform: [cos, sin, -sin, cos, 80, 60] as Matrix })
    const resized = patchNode(rotated, cardId, { width: 180, height: 120 })
    const recolored = patchNode(resized, cardId, { fills: [{ ...makePaint('solid'), color: '#ff4400' }] })
    const undone = resized

    const edits = [
      ['move', moved],
      ['rotate', rotated],
      ['resize', resized],
      ['property-edit', recolored],
      ['undo', undone],
    ] as const

    for (const [label, nextDoc] of edits) {
      const callsBefore = worker.calls.length
      parts = surfaceParts(h.render({ document: nextDoc, view }))
      // Before worker synchronization completes, detailReady MUST be false!
      expect(parts.wrapper.props['data-detail-ready'], `${label} detailReady before sync`).toBe('false')

      await vi.waitFor(() => expect(worker.calls.length).toBe(callsBefore + 1))
      expect(worker.calls[callsBefore].options.tileViewport).toEqual([])

      // Simulate Rust kernel returning propagation-chain full damage due to AutoLayout ancestor!
      worker.clients[0].onDamage({ full: true, reason: 'propagation-chain' })
      worker.calls[callsBefore].resolve()
      await vi.waitFor(() => expect(worker.calls.length).toBe(callsBefore + 2))

      // Only the 1 damaged tile (tile 0:0) should be requested, NOT all 12 viewport tiles!
      const tileCall = worker.calls[callsBefore + 1]
      expect(tileCall.options.renderIntent, `${label} renderIntent`).toBe('canvas')
      expect(tileCall.options.livePreview, `${label} no full-viewport livePreview`).not.toBe(true)
      expect(tileCall.options.tileViewport.map((t: RasterTile) => t.key), `${label} only damaged tile rendered`).toEqual([
        '1:0:0:0:0',
      ])

      // Deliver the 1 repaired tile and mark it ready
      const repairedTile = tileCall.options.tileViewport[0]
      const newGpuId = ++nextGpuTile
      tileCall.progress({
        ...repairedTile,
        gpuTile: newGpuId,
        bytes: new Uint8Array(),
        backend: 'webgpu',
        cached: false,
      })
      tileCall.resolve()
      await flushMicrotasks()

      parts = surfaceParts(h.render({ document: nextDoc, view }))
      const deliveredItem = parts.compositor.props.items.find((i: any) => i.tile.gpuTile === newGpuId)
      expect(deliveredItem, `${label} repaired tile mounted`).toBeDefined()
      parts.compositor.props.onReady(deliveredItem.tile.key, deliveredItem.tile.serial, false)

      // All 12 tiles must now carry nextDoc & current revision, staging exact presentation (preview: false) in 1 pass!
      parts = surfaceParts(h.render({ document: nextDoc, view }))
      const activeItems = parts.compositor.props.items.filter((i: any) => i.active)
      expect(activeItems, `${label} active tile count`).toHaveLength(12)
      expect(
        activeItems.every((i: any) => i.tile.document === nextDoc && i.tile.revision === parts.compositor.props.contentRevision),
        `${label} all 12 tiles stamped with nextDoc and current revision`,
      ).toBe(true)
      expect(parts.compositor.props.presentation.preview, `${label} exactCommitPlan stages preview=false`).toBe(false)

      // Single compositor ACK completes detailReady immediately!
      parts.compositor.props.onPresented(
        {
          view,
          width,
          height,
          dpr: 1,
          interaction: false,
          ids: activeItems.map((i: any) => i.tile.gpuTile),
        },
        parts.compositor.props.presentation,
        device,
      )
      parts = surfaceParts(h.render({ document: nextDoc, view }))
      expect(parts.wrapper.props['data-detail-ready'], `${label} detailReady after single ACK`).toBe('true')
    }
  })

  test('offscreen edit waits for worker synchronization before certifying detailReady, then reuses all 12 tiles with zero tile renders', async () => {
    vi.stubGlobal('WebGL2RenderingContext', class {})
    vi.stubGlobal('navigator', { gpu: {} })

    const { doc, offscreenCardId } = buildAutoLayoutBoardScene()
    const width = 2048
    const height = 1536
    const view = { x: 0, y: 0, zoom: 1 }
    let nextGpuTile = 2000
    const seeds = planTiles({ x: 0, y: 0, width, height }, 1).map(tile => ({
      ...tile,
      gpuTile: ++nextGpuTile,
    }))
    const h = createSurfaceHarness(doc, seeds, width, height)
    activeHarnesses.push(h)

    h.render({ document: doc, view })
    await vi.waitFor(() => expect(worker.calls).toHaveLength(1))
    worker.calls[0].resolve()
    await flushMicrotasks()

    const device = { client: worker.clients[0], deviceWorkerScope: 1, deviceIncarnation: 1, deviceOwner: 1 }
    let parts = surfaceParts(h.render({ document: doc, view }))
    parts.compositor.props.onPresented(
      { view, width, height, dpr: 1, interaction: false, ids: seeds.map(t => t.gpuTile) },
      parts.compositor.props.presentation,
      device,
    )
    expect(surfaceParts(h.render({ document: doc, view })).wrapper.props['data-detail-ready']).toBe('true')

    // Edit offscreen card at (3200, 3200)
    const editedOffscreen = patchNode(doc, offscreenCardId, { transform: [1, 0, 0, 1, 3300, 3200] })
    parts = surfaceParts(h.render({ document: editedOffscreen, view }))
    expect(parts.wrapper.props['data-detail-ready']).toBe('false')
    await vi.waitFor(() => expect(worker.calls).toHaveLength(2))
    expect(worker.calls[1].options.tileViewport).toEqual([])

    // Still false before sync resolves
    expect(surfaceParts(h.render({ document: editedOffscreen, view })).wrapper.props['data-detail-ready']).toBe('false')

    worker.clients[0].onDamage({ full: false, bounds: [3180, 3180, 260, 130] })
    worker.calls[1].resolve()
    await flushMicrotasks()

    // Zero tile rasterization calls! Only the sync call ran.
    expect(worker.calls).toHaveLength(2)

    parts = surfaceParts(h.render({ document: editedOffscreen, view }))
    expect(parts.compositor.props.presentation.document).toBe(editedOffscreen)
    expect(parts.compositor.props.presentation.preview).toBe(false)
    parts.compositor.props.onPresented(
      { view, width, height, dpr: 1, interaction: false, ids: seeds.map(t => t.gpuTile) },
      parts.compositor.props.presentation,
      device,
    )
    expect(surfaceParts(h.render({ document: editedOffscreen, view })).wrapper.props['data-detail-ready']).toBe('true')
  })

  test('does not reuse tiles across page background change or contract toggles (grid)', async () => {
    vi.stubGlobal('WebGL2RenderingContext', class {})
    vi.stubGlobal('navigator', { gpu: {} })

    const { doc, cardId } = buildAutoLayoutBoardScene()
    const width = 1024
    const height = 512
    const view = { x: 0, y: 0, zoom: 1 }
    let nextGpuTile = 3000
    const seeds = planTiles({ x: 0, y: 0, width, height }, 1).map(tile => ({
      ...tile,
      gpuTile: ++nextGpuTile,
    }))
    expect(seeds).toHaveLength(2)

    const h = createSurfaceHarness(doc, seeds, width, height)
    activeHarnesses.push(h)

    h.render({ document: doc, view })
    await vi.waitFor(() => expect(worker.calls).toHaveLength(1))
    worker.calls[0].resolve()
    await flushMicrotasks()

    const device = { client: worker.clients[0], deviceWorkerScope: 1, deviceIncarnation: 1, deviceOwner: 1 }
    let parts = surfaceParts(h.render({ document: doc, view }))
    parts.compositor.props.onPresented(
      { view, width, height, dpr: 1, interaction: false, ids: seeds.map(t => t.gpuTile) },
      parts.compositor.props.presentation,
      device,
    )
    expect(surfaceParts(h.render({ document: doc, view })).wrapper.props['data-detail-ready']).toBe('true')

    // Page background change -> full invalidation (all 2 tiles must re-render)
    const bgChanged: DesignDocument = {
      ...patchNode(doc, cardId, { opacity: 0.8 }),
      pages: doc.pages.map(p => ({ ...p, background: '#222222' })),
    }
    freezeOwnedDocument(bgChanged)
    h.render({ document: bgChanged, view })
    await vi.waitFor(() => expect(worker.calls).toHaveLength(2))
    worker.clients[0].onDamage({ full: true, reason: 'doc-level:structural-field' })
    worker.calls[1].resolve()
    await vi.waitFor(() => expect(worker.calls).toHaveLength(3))
    expect(worker.calls[2].options.tileViewport).toHaveLength(2)

    // Grid contract toggle -> changes pageScope, must NOT reuse non-grid tiles
    const hGrid = createSurfaceHarness(doc, seeds, width, height)
    activeHarnesses.push(hGrid)
    worker.calls.length = 0
    hGrid.render({ document: doc, view, grid: false })
    await vi.waitFor(() => expect(worker.calls).toHaveLength(1))
    worker.calls[0].resolve()
    await flushMicrotasks()
    const gridDevice = { client: worker.clients[worker.clients.length - 1], deviceWorkerScope: 1, deviceIncarnation: 1, deviceOwner: 1 }
    parts = surfaceParts(hGrid.render({ document: doc, view, grid: false }))
    parts.compositor.props.onPresented(
      { view, width, height, dpr: 1, interaction: false, ids: seeds.map(t => t.gpuTile) },
      parts.compositor.props.presentation,
      gridDevice,
    )
    expect(surfaceParts(hGrid.render({ document: doc, view, grid: false })).wrapper.props['data-detail-ready']).toBe('true')

    const editedWithGrid = patchNode(doc, cardId, { opacity: 0.9 })
    hGrid.render({ document: editedWithGrid, view, grid: true })
    await vi.waitFor(() => expect(worker.calls).toHaveLength(2))
    worker.clients[worker.clients.length - 1].onDamage({ full: true, reason: 'propagation-chain' })
    worker.calls[1].resolve()
    await vi.waitFor(() => expect(worker.calls).toHaveLength(3))
    // Both tiles must be re-rendered with grid=true!
    expect(worker.calls[2].options.grid).toBe(true)
    expect(worker.calls[2].options.tileViewport).toHaveLength(2)
  })

  test('handles rapid interrupted consecutive edits (doc0 -> doc1 aborted mid-sync -> doc2) safely without stale pixels', async () => {
    vi.stubGlobal('WebGL2RenderingContext', class {})
    vi.stubGlobal('navigator', { gpu: {} })

    const doc0 = blank('Rapid Consecutive Scene')
    const cardA = makeNode('rectangle', 60, 60, 100, 80) // inside tile (0,0)
    const cardB = makeNode('rectangle', 620, 60, 100, 80) // inside tile (1,0)
    doc0.nodes = { [cardA.id]: cardA, [cardB.id]: cardB }
    doc0.pages[0].children = [cardA.id, cardB.id]
    freezeOwnedDocument(doc0)

    const width = 2048
    const height = 1536
    const view = { x: 0, y: 0, zoom: 1 }
    let nextGpuTile = 4000
    const seeds = planTiles({ x: 0, y: 0, width, height }, 1).map(tile => ({
      ...tile,
      gpuTile: ++nextGpuTile,
    }))
    expect(seeds).toHaveLength(12)

    const h = createSurfaceHarness(doc0, seeds, width, height)
    activeHarnesses.push(h)

    h.render({ document: doc0, view })
    await vi.waitFor(() => expect(worker.calls).toHaveLength(1))
    worker.calls[0].resolve()
    await flushMicrotasks()
    const device = { client: worker.clients[0], deviceWorkerScope: 1, deviceIncarnation: 1, deviceOwner: 1 }
    let parts = surfaceParts(h.render({ document: doc0, view }))
    parts.compositor.props.onPresented(
      { view, width, height, dpr: 1, interaction: false, ids: seeds.map(t => t.gpuTile) },
      parts.compositor.props.presentation,
      device,
    )
    expect(surfaceParts(h.render({ document: doc0, view })).wrapper.props['data-detail-ready']).toBe('true')

    // Edit 1 moves cardA in tile (0,0) -> starts sync call #1, then immediately Edit 2 moves cardB in tile (1,0) BEFORE sync #1 resolves!
    const doc1 = patchNode(doc0, cardA.id, { transform: [1, 0, 0, 1, 90, 80] })
    const doc2 = patchNode(doc1, cardB.id, { transform: [1, 0, 0, 1, 660, 80] })

    h.render({ document: doc1, view })
    await vi.waitFor(() => expect(worker.calls).toHaveLength(2))
    // Interrupt doc1 with doc2 BEFORE calls[1] resolves!
    h.render({ document: doc2, view })

    // Worker finishes calls[1] (doc0 -> doc1) while doc2 is already queued as latest document:
    worker.clients[0].onDamage({ full: true, reason: 'propagation-chain' })
    worker.calls[1].resolve()
    // Mailbox skips doc1's tile fill and immediately dispatches doc2's sync call (calls[2])!
    await vi.waitFor(() => expect(worker.calls).toHaveLength(3))
    expect(worker.calls[2].document).toBe(doc2)
    expect(worker.calls[2].options.tileViewport).toEqual([])

    worker.clients[0].onDamage({ full: true, reason: 'propagation-chain' })
    worker.calls[2].resolve()
    await vi.waitFor(() => expect(worker.calls).toHaveLength(4))

    // MUST invalidate BOTH tile (0,0) (from doc0->doc1) AND tile (1,0) (from doc1->doc2), while reusing the other 10 tiles!
    const requestedKeys = worker.calls[3].options.tileViewport.map((t: RasterTile) => t.key).sort()
    expect(requestedKeys).toEqual(['1:0:0:0:0', '1:0:0:1:0'])
  })
})
