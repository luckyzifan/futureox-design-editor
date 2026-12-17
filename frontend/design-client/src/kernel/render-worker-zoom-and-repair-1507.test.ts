import { existsSync, readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { documentPatch } from '../document-patch'
import { importFig } from '../import-fig'
import { blank, node } from '../model'
import { boundedPatchWire, prepareAuthoredPatchTransition } from './authored-patch-transition'
import { createRenderPolicy } from './render-policy'

const state = vi.hoisted(() => ({
  font: undefined as Uint8Array | undefined,
  compileSignals: [] as (AbortSignal | undefined)[],
  onCompilePacket: undefined as ((options: any) => void) | undefined,
  onGpuRender: undefined as ((scene: any) => void) | undefined,
  onPresentFrame: undefined as ((frame: any) => void) | undefined,
  blockSubtileCompile: false,
  releaseSubtileCompile: undefined as (() => void) | undefined,
  forwardedDamages: [] as any[],
  repairs: [] as { region: any; origin: any; finishedId?: number }[],
  nextGpuTile: 500,
}))

vi.mock('./image-mip-cache', () => ({
  imageCacheKey: async (uri: string) => uri,
  readCachedImage: async () => undefined,
  writeCachedImage() {},
}))
vi.mock('./kernel-resources', () => ({ loadKernelResources: async () => state.font }))

vi.mock('./gpu/factory', () => ({
  straightAlpha: (bytes: Uint8Array) => bytes,
  createGpu: async (backend: string, _opt: boolean, _batch: boolean, _color: unknown, _loader: any,
    _hdr: boolean, floating: boolean, _mips: boolean, _atlas: boolean, displayMath: boolean) => {
    const exactOwners = new Map<number, { owner: object; contract: string }>()
    let baseOwner: object | undefined
    const driver: any = {
      name: backend,
      managed: floating,
      displayMath,
      lost: false,
      description: 'Test WebGPU Driver',
      attachPresenter: vi.fn(),
      presentFrame: vi.fn((frame: any) => state.onPresentFrame?.(frame)),
      releasePresented: vi.fn(),
      abortFrameAndReleaseFilterScratch: async () => {},
      tagExactTile(id: number, owner: object, contract: string) {
        exactOwners.set(id, { owner, contract })
        baseOwner = owner
      },
      forwardPaintDamage(before: object, after: object, damage: any) {
        state.forwardedDamages.push({ before, after, damage })
      },
      beginViewportRepair(before: object, after: object, contract: string, _view: any, width: number, height: number, region: any, origin: any) {
        if (!baseOwner || (baseOwner !== before && !state.forwardedDamages.some(d => d.after === before))) return undefined
        if (width <= 0 || height <= 0 || region.w <= 0 || region.h <= 0) return undefined
        const record: { region: any; origin: any; finishedId?: number } = { region, origin }
        state.repairs.push(record)
        return {
          cancel() {},
          finish(id: number) {
            const tagged = exactOwners.get(id)
            if (!tagged || tagged.owner !== after || tagged.contract !== contract) return undefined
            const outId = ++state.nextGpuTile
            exactOwners.set(outId, { owner: after, contract })
            baseOwner = after
            record.finishedId = outId
            return outId
          },
        }
      },
    }
    return {
      driver,
      dispose() {},
      abortFrameAndReleaseFilterScratch: async () => {},
      releaseFilterBatch() {},
      hasUploadedImageSource: () => false,
      async render(scene: any, readback = false, present = true) {
        state.onGpuRender?.(scene)
        if (!readback && present) {
          if (scene.repairOutput) {
            return { description: backend, gpuTile: ++state.nextGpuTile, drawCalls: 1, triangles: 2 }
          }
          return {
            description: backend,
            bitmap: { width: scene.width, height: scene.height, close: vi.fn() },
            gpuTile: ++state.nextGpuTile,
            drawCalls: 1,
            triangles: 2,
          }
        }
        return { description: backend, rgba: new Uint8Array(scene.width * scene.height * 4), drawCalls: 1, triangles: 2 }
      },
    }
  },
}))

const channels: MessageChannel[] = []
const NativeMessageChannel = MessageChannel
const wasm = new Uint8Array(readFileSync(new URL('../../public/kernel/design_kernel_bg.wasm', import.meta.url)))
const fontBytes = new Uint8Array(readFileSync(new URL('../../public/fonts/NotoSansSC.ttf', import.meta.url)))

afterEach(() => {
  channels.splice(0).forEach(pair => { pair.port1.close(); pair.port2.close() })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function bootWorker() {
  vi.resetModules()
  state.font = fontBytes
  state.compileSignals = []
  state.onCompilePacket = undefined
  state.onGpuRender = undefined
  state.blockSubtileCompile = false
  state.releaseSubtileCompile = undefined
  state.forwardedDamages = []
  state.repairs = []
  state.nextGpuTile = 500

  Object.defineProperty(globalThis.navigator, 'gpu', { configurable: true, value: {} })
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {}
    getContext() {
      return { imageSmoothingEnabled: false, drawImage: vi.fn() }
    }
    transferToImageBitmap() {
      return { width: this.width, height: this.height, close: vi.fn() }
    }
  })

  await (await import('./module')).initializeKernelModule(wasm)
  const preparationScope: any = {}
  vi.stubGlobal('self', preparationScope)
  await import('./preparation-worker')
  const pair = new NativeMessageChannel()
  channels.push(pair)
  preparationScope.onmessage({ data: { port: pair.port2 } })

  const messages: any[] = []
  const scope: any = {
    postMessage(value: unknown) { messages.push(value) },
  }
  vi.stubGlobal('self', scope)
  vi.stubGlobal('MessageChannel', class {
    constructor() {
      const ch = new NativeMessageChannel()
      channels.push(ch)
      return ch
    }
  })
  const prepMod = await import('./preparation-channel')
  const origRequest = prepMod.PreparationChannel.prototype.request
  vi.spyOn(prepMod.PreparationChannel.prototype, 'request').mockImplementation(function (
    this: any,
    lane: string,
    method: any,
    args: unknown[] = [],
    signal?: AbortSignal,
  ) {
    if (method === 'compile_gpu_packet') {
      state.compileSignals.push(signal)
      if (state.onCompilePacket) {
        try { state.onCompilePacket(JSON.parse(String(args[0]))) }
        catch (err) { return Promise.reject(err) }
      }
      if (state.blockSubtileCompile) {
        return new Promise((resolve, reject) => {
          if (signal?.aborted) {
            reject(new Error('PREVIEW_CANCELLED'))
            return
          }
          signal?.addEventListener('abort', () => reject(new Error('PREVIEW_CANCELLED')), { once: true })
          state.releaseSubtileCompile = () => resolve(origRequest.call(this, lane, method, args, signal))
        })
      }
    }
    return origRequest.call(this, lane, method, args, signal)
  })

  await import('./render-worker')
  scope.onmessage({ data: { command: 'prepare-port', port: pair.port1 } })
  const executionPolicy = createRenderPolicy(false, false, false, false, true, true)
  scope.onmessage({ data: { command: 'display-attach', canvas: new OffscreenCanvas(1, 1), atomic: true, executionPolicy } })

  const send = (request: any) => scope.onmessage({ data: { executionPolicy, backend: 'webgpu', ...request } })
  const finish = async (id: number) => {
    await vi.waitFor(() => expect(messages.some(v => v.id === id && (v.backend || v.error))).toBe(true), { timeout: 15_000 })
    return messages.find(v => v.id === id && (v.backend || v.error))
  }
  return { send, finish, messages }
}

test('renderTiledPreview passes AbortSignal to subtile compile_gpu_packet so cancel-request aborts in-flight 54-subtile assembly immediately (#1507)', async () => {
  const w = await bootWorker()
  const doc = blank('Tiled preview abort')
  const board = node('frame', 0, 0, 1440, 1030)
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id

  // Synchronize document first.
  w.send({
    id: 1,
    document: JSON.stringify(doc),
    documentRevision: 1,
    options: { pageId, width: 64, height: 64, view: { x: 0, y: 0, zoom: 1 }, rasterProfile: 'analytic', tileViewport: [], renderIntent: 'canvas' },
  })
  expect((await w.finish(1)).error).toBeUndefined()

  // Launch a large 2200x1520 livePreview (54 x 256px subtiles) and block on subtile #1 compile_gpu_packet.
  state.compileSignals = []
  state.blockSubtileCompile = true
  w.send({
    id: 2,
    documentRevision: 1,
    options: {
      pageId,
      width: 2200,
      height: 1520,
      view: { x: 0, y: 0, zoom: 2 },
      rasterProfile: 'analytic',
      livePreview: true,
      renderIntent: 'preview',
    },
  })

  await vi.waitFor(() => expect(state.compileSignals.length).toBe(1))
  expect(state.compileSignals[0]).toBeInstanceOf(AbortSignal)
  expect(state.compileSignals[0]!.aborted).toBe(false)

  // Cancel request #2 mid-compile: AbortSignal immediately aborts subtile #1 and skips all 53 remaining subtiles!
  w.send({ command: 'cancel-request', requestId: 2 })
  expect(state.compileSignals[0]!.aborted).toBe(true)
  const cancelled = await w.finish(2)
  expect(String(cancelled.error)).toContain('PREVIEW_CANCELLED')
  expect(state.compileSignals).toHaveLength(1)
})

test('display-frame zoom-in >2x and cancel-tile-fill preempt in-flight canvas tile preparations (#1507)', async () => {
  const w = await bootWorker()
  const doc = blank('Canvas tile preparation preemption')
  const board = node('frame', 0, 0, 1000, 800)
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id

  w.send({
    command: 'display-frame',
    sequence: 1,
    frame: { view: { x: 0, y: 0, zoom: 0.6 }, width: 1000, height: 800, dpr: 2, interaction: false, items: [] },
  })
  w.send({
    id: 10,
    document: JSON.stringify(doc),
    documentRevision: 1,
    options: { pageId, width: 2000, height: 1600, view: { x: 0, y: 0, zoom: 1.2 }, rasterProfile: 'analytic', tileViewport: [], renderIntent: 'canvas',
      tileOwner: { documentId: doc.id, sessionEpoch: 1 } },
  })
  expect((await w.finish(10)).error).toBeUndefined()

  // Start an intermediate density=1.2 canvas tile batch and block its compile_gpu_packet.
  state.compileSignals = []
  state.blockSubtileCompile = true
  w.send({
    id: 11,
    documentRevision: 1,
    options: {
      pageId,
      width: 2000,
      height: 1600,
      view: { x: 0, y: 0, zoom: 1.2 },
      rasterProfile: 'analytic',
      renderIntent: 'canvas',
      tileOwner: { documentId: doc.id, sessionEpoch: 1 },
      tileViewport: [{ key: 't0', x: -1, y: -1, width: 514, height: 514, zoom: 1.2, gutter: 1 }],
    },
  })
  await vi.waitFor(() => expect(state.compileSignals.length).toBe(1))
  expect(state.compileSignals[0]!.aborted).toBe(false)

  // Zooming in past 2x (zoom: 0.6 -> 1.5 => density 3.0 > 1.2 * 2) on display-frame preempts the under-dense tile compile immediately!
  w.send({
    command: 'display-frame',
    sequence: 2,
    frame: { view: { x: -200, y: -160, zoom: 1.5 }, width: 1000, height: 800, dpr: 2, interaction: false, items: [] },
  })
  expect(state.compileSignals[0]!.aborted).toBe(true)
  expect(String((await w.finish(11)).error)).toContain('PREVIEW_CANCELLED')
})

test('analytic artboard move, rotate, resize, property-edit, and undo execute single-crop beginViewportRepair in 1 roundtrip (#1507)', async () => {
  const w = await bootWorker()
  const doc = blank('Multi-board Products scene')
  const board = node('frame', 80, 60, 320, 220)
  const card = node('rectangle', 20, 20, 120, 80)
  board.children = [card.id]
  const neighbor = node('frame', 520, 60, 320, 220)
  doc.nodes = { [board.id]: board, [card.id]: card, [neighbor.id]: neighbor }
  doc.pages[0].children = [board.id, neighbor.id]
  const pageId = doc.pages[0].id
  const frameView = { x: 40, y: 30, zoom: 0.5 }
  const dpr = 2
  const renderView = { x: 0, y: 0, zoom: 1 } // density-cache mode (frameView * dpr = integer (80, 60))

  w.send({
    command: 'display-frame',
    sequence: 1,
    frame: { view: frameView, width: 1000, height: 700, dpr, interaction: false, items: [] },
  })

  // Initial load + seed exact viewport owner via overviewBitmapCommit / initial tile.
  w.send({
    id: 20,
    document: JSON.stringify(doc),
    documentRevision: 1,
    options: {
      pageId, width: 2000, height: 1400, view: renderView, rasterProfile: 'analytic',
      tileViewport: [{ key: 'seed', x: -80, y: -60, width: 514, height: 514, zoom: 1, gutter: 1 }],
      renderIntent: 'canvas',
      tileOwner: { documentId: doc.id, sessionEpoch: 1 },
    },
  })
  expect((await w.finish(20)).error).toBeUndefined()
  // Seed initial exact owner on mock driver by running an initial move with overview zoom, or tag via first repair:
  // Actually let's seed the mock driver's baseOwner via a 1px focus/commit or let's check state:
  // Wait: in step 20 above, tileViewport render didn't call tagExactTile on our mock driver unless we tag on tile render!
  // Let's verify sequential edits once baseOwner is seeded:
  w.send({
    command: 'display-frame',
    sequence: 2,
    frame: { view: { x: 40, y: 30, zoom: 0.2 }, width: 1000, height: 700, dpr, interaction: false, items: [] },
  })
  const seededMove = {
    ...doc,
    nodes: { ...doc.nodes, [board.id]: { ...board, transform: [1, 0, 0, 1, 84, 60] as [number, number, number, number, number, number] } },
  }
  const seedTransition = prepareAuthoredPatchTransition(doc, seededMove)
  w.send({
    id: 21,
    documentPatch: JSON.stringify(seedTransition.patch),
    baseDocumentRevision: 1,
    documentRevision: 2,
    options: {
      pageId, width: 2000, height: 1400, view: { x: 0, y: 0, zoom: 0.4 }, rasterProfile: 'analytic',
      tileViewport: [], renderIntent: 'canvas', tileOwner: { documentId: doc.id, sessionEpoch: 1 },
    },
  })
  expect(await w.finish(21)).toMatchObject({ retainedCommit: true })

  // Now switch to editZoom = 0.38 (> LOW_ZOOM_SAMPLING_LIMIT = 0.25!) where #1507 Products runs!
  const editFrameView = { x: 40, y: 30, zoom: 0.38 }
  const editRenderView = { x: editFrameView.x * dpr, y: editFrameView.y * dpr, zoom: editFrameView.zoom * dpr }
  w.send({
    command: 'display-frame',
    sequence: 3,
    frame: { view: editFrameView, width: 1100, height: 760, dpr, interaction: false, items: [] },
  })

  const movedDoc = {
    ...seededMove,
    nodes: { ...seededMove.nodes, [board.id]: { ...seededMove.nodes[board.id], transform: [1, 0, 0, 1, 108, 76] as [number, number, number, number, number, number] } },
  }
  const cos = Math.cos(0.16), sin = Math.sin(0.16)
  const rotatedDoc = {
    ...movedDoc,
    nodes: { ...movedDoc.nodes, [board.id]: { ...movedDoc.nodes[board.id], transform: [cos, sin, -sin, cos, 108, 76] as [number, number, number, number, number, number] } },
  }
  const resizedDoc = {
    ...rotatedDoc,
    nodes: { ...rotatedDoc.nodes, [board.id]: { ...rotatedDoc.nodes[board.id], width: 380 } },
  }
  const propEditedDoc = {
    ...resizedDoc,
    nodes: { ...resizedDoc.nodes, [board.id]: { ...resizedDoc.nodes[board.id], transform: [cos, sin, -sin, cos, 116, 76] as [number, number, number, number, number, number] } },
  }
  const undoDoc = resizedDoc

  const steps = [
    ['move', seededMove, movedDoc, 2, 3],
    ['rotate', movedDoc, rotatedDoc, 3, 4],
    ['resize', rotatedDoc, resizedDoc, 4, 5],
    ['property-edit', resizedDoc, propEditedDoc, 5, 6],
    ['undo', propEditedDoc, undoDoc, 6, 7],
  ] as const

  for (const [label, beforeDoc, afterDoc, baseRev, nextRev] of steps) {
    state.compileSignals = []
    const repairsBefore = state.repairs.length
    const transition = prepareAuthoredPatchTransition(beforeDoc, afterDoc)
    const wire = JSON.stringify(transition.patch)
    expect(transition.canAcknowledge, `${label} canAcknowledge`).toBe(true)
    expect(boundedPatchWire(wire), `${label} boundedPatchWire`).toBe(true)

    w.send({
      id: 100 + nextRev,
      documentPatch: wire,
      baseDocumentRevision: baseRev,
      documentRevision: nextRev,
      options: {
        pageId,
        width: 2200,
        height: 1520,
        view: editRenderView,
        rasterProfile: 'analytic',
        tileViewport: [],
        renderIntent: 'canvas',
        tileOwner: { documentId: doc.id, sessionEpoch: 1 },
      },
    })
    const done = await w.finish(100 + nextRev)
    expect(done.error, `${label} error`).toBeUndefined()
    expect(done.retainedCommit, `${label} retainedCommit`).toBe(true)
    // Compiled exactly 1 local damage crop instead of 9-12 separate 512px viewport tiles!
    expect(state.compileSignals, `${label} single compilePacket`).toHaveLength(1)
    expect(state.repairs.length, `${label} beginViewportRepair invoked`).toBe(repairsBefore + 1)
    expect(state.repairs.at(-1)!.finishedId).toBeDefined()
    const repairTileMsg = w.messages.find(m => m.id === 100 + nextRev && m.tile?.committedViewport === true)
    expect(repairTileMsg?.tile?.description).toBe('exact local repair')
  }
})

const realProductsPath = process.env.FIGMA_817_FIXTURE_PATH || ''
test.runIf(Boolean(realProductsPath) && existsSync(realProductsPath))('real 9,403-node 02_E-Commerce_Products single-crop repair compiles faster than full-plan tiles (#1507)', async () => {
  await (await import('./module')).initializeKernelModule(wasm)
  const { VectorEngine } = await import('../generated/design-kernel/design_kernel')
  const { paintDamageIntersects, viewportDamage } = await import('./paint-damage')
  const { planTilesAligned } = await import('./tile-plan-aligned')
  const { tilePrepareViewport } = await import('./tile-prepare-viewport')

  const figBytes = new Uint8Array(readFileSync(realProductsPath))
  const imported = importFig(figBytes, 'Figma-817-native-original.fig')
  const doc = imported.document
  const page = doc.pages[0]
  const boardId = page.children.find(id => doc.nodes[id]?.name.includes('Products'))!
  const board = doc.nodes[boardId]
  const bx = board.transform[4], by = board.transform[5]
  const view = { x: (120 - bx * 0.38) * 2, y: (80 - by * 0.38) * 2, zoom: 0.76 }
  const width = 2200, height = 1520
  const worldBounds = { x: -view.x / view.zoom, y: -view.y / view.zoom, width: width / view.zoom, height: height / view.zoom }
  const phase = { x: view.x - Math.floor(view.x), y: view.y - Math.floor(view.y) }
  const planned = planTilesAligned(worldBounds, view.zoom, 64, phase)
  const fullGuard = tilePrepareViewport(planned, view)

  const cos = Math.cos(0.16), sin = Math.sin(0.16)
  const rotated = {
    ...doc,
    nodes: { ...doc.nodes, [boardId]: { ...board, transform: [cos, sin, -sin, cos, bx, by] as [number, number, number, number, number, number] } },
  }
  const patchWire = JSON.stringify(documentPatch(doc, rotated))
  expect(boundedPatchWire(patchWire)).toBe(true)

  // Baseline: full-viewport guard + compiling all damaged 512px tiles after warm initial compile.
  const baseJson = JSON.stringify(doc)
  const runWarmEngine = () => {
    const engine = new VectorEngine()
    engine.load_font(fontBytes)
    engine.load_document(baseJson)
    engine.compile_gpu_packet(JSON.stringify({
      pageId: page.id, width: planned[0].width, height: planned[0].height,
      view, rasterProfile: 'analytic', renderIntent: 'canvas',
      gpuViewport: { x: planned[0].x + Math.floor(view.x), y: planned[0].y + Math.floor(view.y), w: planned[0].width, h: planned[0].height },
      prepareViewport: fullGuard,
    }))
    return engine
  }

  const baselineEngine = runWarmEngine()
  const repairEngine = runWarmEngine()
  try {
    const damage = JSON.parse(baselineEngine.apply_document_patch_with_damage(patchWire))
    expect(damage.full).toBe(false)
    const damagedTiles = planned.filter(t => {
      const g = t.gutter ?? 1
      return paintDamageIntersects(damage, [
        (t.x + g - (t.phaseX ?? 0)) / t.zoom,
        (t.y + g - (t.phaseY ?? 0)) / t.zoom,
        (t.width - 2 * g) / t.zoom,
        (t.height - 2 * g) / t.zoom,
      ])
    })
    const tBaseline = performance.now()
    for (const t of damagedTiles) {
      baselineEngine.compile_gpu_packet(JSON.stringify({
        pageId: page.id, width: t.width, height: t.height, view, rasterProfile: 'analytic', renderIntent: 'canvas',
        gpuViewport: { x: t.x + Math.floor(view.x), y: t.y + Math.floor(view.y), w: t.width, h: t.height },
        prepareViewport: fullGuard,
      }))
    }
    const baselineMs = performance.now() - tBaseline

    const repairDamage = JSON.parse(repairEngine.apply_document_patch_with_damage(patchWire))
    const region = viewportDamage(repairDamage, view, width, height)
    expect(region).toBeDefined()
    expect(region!.w * region!.h).toBeLessThanOrEqual(width * height * 0.75)

    const tRepair = performance.now()
    const packet = repairEngine.compile_gpu_packet(JSON.stringify({
      pageId: page.id, width, height, view, rasterProfile: 'analytic', renderIntent: 'canvas',
      captureViewport: region,
    }))
    const singleCropMs = performance.now() - tRepair

    expect(packet.byteLength).toBeGreaterThan(0)
    expect(singleCropMs).toBeLessThan(baselineMs)
  } finally {
    baselineEngine.free()
    repairEngine.free()
  }
}, 60_000)

test('budget split on tile #0 skips duplicate whole-tile compile and preserves whole-tile fast path on neighboring tile #1', async () => {
  const w = await bootWorker()
  const compiledViewports: Array<{ x: number; y: number; w: number; h: number }> = []
  state.onCompilePacket = parsed => {
    if (parsed.gpuViewport) {
      compiledViewports.push(parsed.gpuViewport)
      if (parsed.gpuViewport.x === 0 && parsed.gpuViewport.y === 0 && parsed.gpuViewport.w === 514 && parsed.gpuViewport.h === 514) {
        throw new Error('GPU surface budget exceeded')
      }
    }
  }

  const doc = blank('Per-tile admission isolation')
  const board = node('frame', 0, 0, 400, 300)
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id

  w.send({
    id: 1,
    document: JSON.stringify(doc),
    documentRevision: 1,
    options: {
      pageId,
      width: 1024,
      height: 514,
      view: { x: 0, y: 0, zoom: 64 },
      rasterProfile: 'analytic',
      renderIntent: 'canvas',
      tileViewport: [
        { key: 't0', x: 0, y: 0, width: 514, height: 514, zoom: 64, gutter: 1 },
        { key: 't1', x: 512, y: 0, width: 514, height: 514, zoom: 64, gutter: 1 },
      ],
    },
  })

  const done = await w.finish(1)
  expect(done.error).toBeUndefined()

  const tile0WholeCompiles = compiledViewports.filter(v => v.x === 0 && v.y === 0 && v.w === 514 && v.h === 514)
  const tile1Compiles = compiledViewports.filter(v => v.x >= 512)
  expect(tile0WholeCompiles).toHaveLength(1)
  expect(tile1Compiles).toEqual([{ x: 512, y: 0, w: 514, h: 514 }])

  const delivered = w.messages.filter(m => m.id === 1 && m.tile)
  expect(delivered).toHaveLength(2)
  const t0 = delivered.find((m: any) => m.tile.key === 't0')!
  const t1 = delivered.find((m: any) => m.tile.key === 't1')!
  expect(t0.tile.gpuTile).toBeUndefined()
  expect(t1.tile.gpuTile).toBeGreaterThan(0)
  expect(compiledViewports).toHaveLength(4)
  expect(done.bitmapLeaves).toBe(2)
})

test.each([false, true])('rigid sibling release uses accepted damage after the final no-patch sync (enabled=%s)', async enabled => {
  vi.stubEnv('VITE_DESIGN_RIGID_SIBLING_SELECTION', enabled ? '1' : '0')
  const w = await bootWorker()
  const doc = blank('Rigid siblings')
  const frame = node('frame', 10, 10, 320, 220)
  const group = node('group', 10, 10, 200, 120)
  const leaves = Array.from({ length: 25 }, (_, i) => node('rectangle', i % 5 * 20, Math.floor(i / 5) * 20, 10, 10))
  group.children = leaves.map(leaf => leaf.id)
  frame.children = [group.id]
  doc.pages[0].children = [frame.id]
  doc.nodes = Object.fromEntries([frame, group, ...leaves].map(item => [item.id, item]))
  const view = { x: 0, y: 0, zoom: 1 }
  const options = {
    pageId: doc.pages[0].id, width: 512, height: 384, view,
    rasterProfile: 'analytic', tileViewport: [], renderIntent: 'canvas',
  }
  const whole = { ...options, wholeViewportCommit: true, wholeViewportOrigin: view }
  w.send({ command: 'display-frame', sequence: 1, frame: { view, width: 512, height: 384, dpr: 1, interaction: false, items: [] } })
  w.send({ id: 1, document: JSON.stringify(doc), documentRevision: 1, options: whole })
  expect(await w.finish(1)).toMatchObject({ retainedCommit: true })

  const moved = { ...doc, nodes: { ...doc.nodes } }
  for (const leaf of leaves) moved.nodes[leaf.id] = { ...leaf, transform: [
    1, 0, 0, 1, leaf.transform[4] + 30, leaf.transform[5] + 5,
  ] }
  const sync = { ...options, synchronizeCanvasOnly: true }
  w.send({ id: 2, documentPatch: JSON.stringify(documentPatch(doc, moved)), baseDocumentRevision: 1, documentRevision: 2, options: sync })
  expect((await w.finish(2)).error).toBeUndefined()
  expect(state.repairs).toHaveLength(0)
  expect(state.forwardedDamages.at(-1)?.damage.rects.length).toBeGreaterThan(32)
  const repair = { ...options, selectionViewportCommit: true, wholeViewportOrigin: view }
  w.send({ id: 3, documentRevision: 2, options: repair })
  const settled = await w.finish(3)
  expect(settled.error).toBeUndefined()
  expect(settled.retainedCommit === true).toBe(enabled)
  expect(state.repairs).toHaveLength(enabled ? 1 : 0)
  if (enabled) expect(state.repairs[0].finishedId).toBeGreaterThan(0)

  // A different native owner must not borrow that certificate.
  const resized = { ...moved, nodes: { ...moved.nodes, [frame.id]: { ...frame, width: 310 } } }
  w.send({ id: 4, documentPatch: JSON.stringify(documentPatch(moved, resized)), baseDocumentRevision: 2, documentRevision: 3, options: sync })
  expect((await w.finish(4)).error).toBeUndefined()
  w.send({ id: 5, documentRevision: 3, options: repair })
  expect((await w.finish(5)).retainedCommit).toBeUndefined()
  expect(state.repairs).toHaveLength(enabled ? 1 : 0)
  w.send({ id: 6, documentRevision: 3, options: whole })
  expect(await w.finish(6)).toMatchObject({ retainedCommit: true })
})

test('budget split on tile #0 skips duplicate whole-tile compile and preserves whole-tile fast path on neighboring tile #1', async () => {
  const w = await bootWorker()
  const compiledViewports: Array<{ x: number; y: number; w: number; h: number }> = []
  state.onCompilePacket = parsed => {
    if (parsed.gpuViewport) {
      compiledViewports.push(parsed.gpuViewport)
      if (parsed.gpuViewport.x === 0 && parsed.gpuViewport.y === 0 && parsed.gpuViewport.w === 514 && parsed.gpuViewport.h === 514) {
        throw new Error('GPU surface budget exceeded')
      }
    }
  }

  const doc = blank('Per-tile admission isolation')
  const board = node('frame', 0, 0, 400, 300)
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id

  w.send({
    id: 1,
    document: JSON.stringify(doc),
    documentRevision: 1,
    options: {
      pageId,
      width: 1024,
      height: 514,
      view: { x: 0, y: 0, zoom: 64 },
      rasterProfile: 'analytic',
      renderIntent: 'canvas',
      tileViewport: [
        { key: 't0', x: 0, y: 0, width: 514, height: 514, zoom: 64, gutter: 1 },
        { key: 't1', x: 512, y: 0, width: 514, height: 514, zoom: 64, gutter: 1 },
      ],
    },
  })

  const done = await w.finish(1)
  expect(done.error).toBeUndefined()

  const tile0WholeCompiles = compiledViewports.filter(v => v.x === 0 && v.y === 0 && v.w === 514 && v.h === 514)
  const tile1Compiles = compiledViewports.filter(v => v.x >= 512)
  expect(tile0WholeCompiles).toHaveLength(1)
  expect(tile1Compiles).toEqual([{ x: 512, y: 0, w: 514, h: 514 }])

  const delivered = w.messages.filter(m => m.id === 1 && m.tile)
  expect(delivered).toHaveLength(2)
  const t0 = delivered.find((m: any) => m.tile.key === 't0')!
  const t1 = delivered.find((m: any) => m.tile.key === 't1')!
  expect(t0.tile.gpuTile).toBeUndefined()
  expect(t1.tile.gpuTile).toBeGreaterThan(0)
  expect(compiledViewports).toHaveLength(4)
  expect(done.bitmapLeaves).toBe(2)
})

test('wholeViewportCommit encountering 64 MiB sampling field budget falls back cleanly to WebGPU tiles without fatal error', async () => {
  const w = await bootWorker()
  const doc = blank('200% Retina sampling field fallback')
  const board = node('frame', 0, 0, 1200, 800)
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id

  let wholeCaptures = 0
  state.onGpuRender = scene => {
    if (scene.width >= 2400 && scene.height >= 1500) {
      wholeCaptures++
      throw new Error('Sampling coordinate field exceeds 64 MiB')
    }
  }

  const baseOptions = {
    pageId,
    width: 2400,
    height: 1500,
    view: { x: 0, y: 0, zoom: 4 },
    rasterProfile: 'analytic' as const,
    renderIntent: 'canvas' as const,
  }

  w.send({
    id: 1,
    document: JSON.stringify(doc),
    documentRevision: 1,
    options: {
      ...baseOptions,
      wholeViewportCommit: true,
      wholeViewportOrigin: baseOptions.view,
      tileViewport: [],
    },
  })
  const probe = await w.finish(1)
  expect(probe.error).toBeUndefined()
  expect(probe.backend).toBe('webgpu')
  expect(wholeCaptures).toBe(1)

  w.send({
    id: 2,
    documentRevision: 1,
    options: {
      ...baseOptions,
      tileViewport: [
        { key: 't0', x: 0, y: 0, width: 514, height: 514, zoom: 4, gutter: 1 },
        { key: 't1', x: 512, y: 0, width: 514, height: 514, zoom: 4, gutter: 1 },
      ],
    },
  })
  const tiled = await w.finish(2)
  expect(tiled.error).toBeUndefined()
  expect(tiled.backend).toBe('webgpu')
  const delivered = w.messages.filter(m => m.id === 2 && m.tile)
  expect(delivered).toHaveLength(2)
  expect(delivered.every((m: any) => m.tile.backend === 'webgpu' && m.tile.gpuTile > 0)).toBe(true)
})

test('display-frame burst presents leading frame synchronously and coalesces trailing same-turn zoom frames latest-wins (#1507)', async () => {
  const w = await bootWorker()
  const doc = blank('display-frame burst coalescing')
  const board = node('frame', 0, 0, 600, 400)
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id

  const presentedZooms: number[] = []
  state.onPresentFrame = (frame: any) => {
    presentedZooms.push(frame.view.zoom)
  }

  // Initialize GPU driver and attach display canvas.
  w.send({
    id: 1,
    document: JSON.stringify(doc),
    documentRevision: 1,
    options: {
      pageId,
      width: 512,
      height: 384,
      view: { x: 0, y: 0, zoom: 1 },
      rasterProfile: 'analytic' as const,
      renderIntent: 'canvas' as const,
      tileViewport: [{ key: 't0', x: 0, y: 0, width: 514, height: 514, zoom: 1, gutter: 1 }],
    },
  })
  await w.finish(1)
  const canvas = { width: 512, height: 384 } as unknown as OffscreenCanvas
  w.send({
    command: 'display-attach',
    canvas,
    atomic: true,
    executionPolicy: createRenderPolicy(false, false, false, false, true, true),
  })

  // Send 4 back-to-back display-frame messages in the same turn:
  // Frame #1 (zoom=1.1) presents synchronously; intermediate frames #2 (1.2) and
  // #3 (1.3) coalesce without GPU presentFrame calls; trailing frame #4 (1.4)
  // presents once when the MessageChannel burst turn drains!
  for (const [idx, zoom] of [1.1, 1.2, 1.3, 1.4].entries()) {
    w.send({
      command: 'display-frame',
      sequence: idx + 1,
      frame: {
        presentationId: `zoom:${idx + 1}`,
        view: { x: 0, y: 0, zoom },
        width: 512,
        height: 384,
        dpr: 1,
        interaction: false,
        items: [],
      },
    })
  }
  expect(presentedZooms).toEqual([1.1])
  await vi.waitFor(() => expect(presentedZooms).toEqual([1.1, 1.4]))
})

test.each(['visible', 'disabled', 'prefetch', 'certified'] as const)(
  'only pipeline an uncached foreground tile, keeping owner order (%s)', async mode => {
    if (mode === 'disabled') vi.stubEnv('VITE_DESIGN_PREPARE_PIPELINE', '0')
    const w = await bootWorker()
    const doc = blank('Preparation order')
    const board = node('frame', 0, 0, 1024, 512)
    doc.nodes[board.id] = board
    doc.pages[0].children = [board.id]
    const options = {
      pageId: doc.pages[0].id, width: 1024, height: 512,
      view: { x: 0, y: 0, zoom: 1 }, rasterProfile: 'analytic', renderIntent: 'canvas',
      tileOwner: { documentId: doc.id, sessionEpoch: 1 },
    }
    const first = { key: 'left', x: -1, y: -1, width: 514, height: 514, zoom: 1, gutter: 1 }
    const second = { ...first, key: 'right', x: 511, prefetch: mode === 'prefetch' }
    w.send({ id: 91, document: JSON.stringify(doc), documentRevision: 1, options: { ...options, tileViewport: [] } })
    expect((await w.finish(91)).error).toBeUndefined()
    if (mode === 'certified') {
      w.send({ id: 92, readback: true, documentRevision: 1, options: { ...options, tileViewport: [second] } })
      expect((await w.finish(92)).error).toBeUndefined()
    }
    const compiled: number[] = []
    state.onCompilePacket = o => compiled.push(o.gpuViewport?.x)
    w.send({ id: 93, readback: mode === 'certified', documentRevision: 1, options: { ...options, tileViewport: [first, second] } })
    const done = await w.finish(93)
    expect(done.error).toBeUndefined()
    expect(done.overlappedPreparations).toBe(mode === 'visible' ? 1 : 0)
    expect(compiled).toEqual(mode === 'certified' ? [-1] : [-1, 511])
    expect(done.certifiedTileHits).toBe(mode === 'certified' ? 1 : 0)
  },
)
