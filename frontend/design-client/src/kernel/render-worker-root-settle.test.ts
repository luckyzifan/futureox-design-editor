import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { documentPatch } from '../document-patch'
import { blank, node } from '../model'
import { createRenderPolicy } from './render-policy'

const state = vi.hoisted(() => ({
  font: undefined as Uint8Array | undefined,
  interactionCompileSignals: [] as (AbortSignal | undefined)[],
  blockInteractionCompile: false,
  nextGpuTile: 900,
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
    _hdr: boolean, floating: boolean, _mips: boolean, _atlas: boolean, displayMath: boolean) => ({
    driver: {
      name: backend,
      managed: floating,
      displayMath,
      lost: false,
      description: 'Test WebGPU Driver',
      attachPresenter: vi.fn(),
      presentFrame: vi.fn(),
      releasePresented: vi.fn(),
      abortFrameAndReleaseFilterScratch: async () => {},
      tagExactTile: vi.fn(),
      forwardPaintDamage: vi.fn(),
    },
    dispose() {},
    abortFrameAndReleaseFilterScratch: async () => {},
    releaseFilterBatch() {},
    hasUploadedImageSource: () => false,
    async render(scene: any, readback = false, present = true) {
      if (!readback && present) {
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
  }),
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
  state.interactionCompileSignals = []
  state.blockInteractionCompile = false
  state.nextGpuTile = 900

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
    if (lane === 'interaction' && method === 'compile_gpu_packet' && state.blockInteractionCompile) {
      state.interactionCompileSignals.push(signal)
      return new Promise((_resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error('PREVIEW_CANCELLED'))
          return
        }
        signal?.addEventListener('abort', () => reject(new Error('PREVIEW_CANCELLED')), { once: true })
      })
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

test('settled canvas documentPatch commit immediately preempts in-flight interaction compile_gpu_packet (#1507)', async () => {
  const w = await bootWorker()
  const doc = blank('Resize commit preemption')
  const board = node('frame', 0, 0, 1440, 1030)
  board.clip = true
  doc.nodes[board.id] = board
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id

  w.send({
    id: 1,
    channel: 'canvas',
    document: JSON.stringify(doc),
    documentRevision: 1,
    options: { pageId, width: 64, height: 64, view: { x: 0, y: 0, zoom: 0.72 }, rasterProfile: 'analytic', tileViewport: [], renderIntent: 'canvas' },
  })
  expect((await w.finish(1)).error).toBeUndefined()

  const dragPreview = {
    ...doc,
    nodes: { ...doc.nodes, [board.id]: { ...board, width: 1496 } },
  }
  state.blockInteractionCompile = true
  w.send({
    id: 2,
    channel: 'interaction',
    document: JSON.stringify(dragPreview),
    documentRevision: 2,
    options: {
      pageId,
      width: 514,
      height: 514,
      view: { x: 0, y: 0, zoom: 0.72 },
      rasterProfile: 'analytic',
      livePreview: true,
      renderIntent: 'preview',
    },
  })

  // Bound worker startup like finish(). The abort below must still be synchronous.
  await vi.waitFor(() => expect(state.interactionCompileSignals.length).toBe(1), { timeout: 15_000 })
  expect(state.interactionCompileSignals[0]).toBeInstanceOf(AbortSignal)
  expect(state.interactionCompileSignals[0]!.aborted).toBe(false)

  // Pointer-up commits final width=1504 patch on canvas lane: interaction compile must abort synchronously!
  const committed = {
    ...doc,
    nodes: { ...doc.nodes, [board.id]: { ...board, width: 1504 } },
  }
  const patch = documentPatch(doc, committed)
  w.send({
    id: 3,
    channel: 'canvas',
    baseDocumentRevision: 1,
    documentPatch: JSON.stringify(patch),
    documentRevision: 3,
    options: {
      pageId,
      width: 514,
      height: 514,
      view: { x: 0, y: 0, zoom: 0.72 },
      rasterProfile: 'analytic',
      tileViewport: [{ key: 'tile-0-0', x: 0, y: 0, width: 512, height: 512, zoom: 0.72 }],
      renderIntent: 'canvas',
    },
  })

  expect(state.interactionCompileSignals[0]!.aborted).toBe(true)
  const cancelled = await w.finish(2)
  expect(String(cancelled.error)).toContain('PREVIEW_CANCELLED')
  const settled = await w.finish(3)
  expect(settled.error).toBeUndefined()
})
