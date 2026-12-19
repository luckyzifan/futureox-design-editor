import { afterEach, expect, test, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { blank } from '../model'
import {
  CpuTileWorkerPool,
  DEFAULT_MAX_CPU_TILE_WORKERS,
  HARD_MAX_CPU_TILE_WORKERS,
  assembleCpuTilePixels,
  selectCpuTileWorkerCount,
  type CpuTileWorkerLike,
} from './cpu-tile-worker-pool'
import { createRenderPolicy } from './render-policy'
import type { KernelOptions, TileResult } from './client'
import type { RasterTile } from './tile-cache'

function makeTiles(count: number, side = 4): RasterTile[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `tile-${i}`,
    x: i * side,
    y: 0,
    width: side,
    height: side,
    zoom: 1,
  }))
}

function deterministicTileBytes(tile: RasterTile, seed: number): Uint8Array {
  const bytes = new Uint8Array(tile.width * tile.height * 4)
  for (let py = 0; py < tile.height; py += 1) {
    for (let px = 0; px < tile.width; px += 1) {
      const idx = (py * tile.width + px) * 4
      bytes[idx] = (tile.x + px + seed) & 0xff
      bytes[idx + 1] = (tile.y + py + seed * 3) & 0xff
      bytes[idx + 2] = ((tile.x + px) ^ (tile.y + py)) & 0xff
      bytes[idx + 3] = 255
    }
  }
  return bytes
}

class SyntheticTileWorker implements CpuTileWorkerLike {
  onmessage: ((event: MessageEvent<any>) => void) | null = null
  onerror: ((event: { message?: string }) => void) | null = null
  terminated = false
  readonly messages: any[] = []
  private readonly seed: number
  private readonly delayForTile: (tile: RasterTile, workerIndex: number) => number
  readonly workerIndex: number

  constructor(
    workerIndex: number,
    {
      seed = 17,
      delayForTile = () => 1,
    }: { seed?: number; delayForTile?: (tile: RasterTile, workerIndex: number) => number } = {},
  ) {
    this.workerIndex = workerIndex
    this.seed = seed
    this.delayForTile = delayForTile
  }

  postMessage(message: any): void {
    this.messages.push(message)
    if (message.command) return
    const tile: RasterTile = message.options.tileViewport[0]
    const delay = this.delayForTile(tile, this.workerIndex)
    setTimeout(() => {
      if (this.terminated) return
      const bytes = deterministicTileBytes(tile, this.seed)
      const buffer = bytes.slice().buffer
      this.onmessage?.({
        data: {
          id: message.id,
          tile: {
            ...tile,
            backend: 'cpu',
            description: 'cpu tile',
            cpuDivisor: 1,
            reason: '',
            cached: false,
            milliseconds: delay,
          },
          buffer,
        },
      } as MessageEvent)
      this.onmessage?.({
        data: {
          id: message.id,
          backend: 'cpu',
          buffer: new ArrayBuffer(0),
          milliseconds: delay,
          renderMs: delay,
          drawCalls: 0,
          triangles: 0,
          compileMs: 0,
          previewTiles: 1,
          reason: 'cpu-tiles',
        },
      } as MessageEvent)
    }, delay)
  }

  terminate(): void {
    this.terminated = true
  }
}

const baseOptions: KernelOptions = {
  pageId: 'page-1',
  width: 24,
  height: 4,
  view: { x: 0, y: 0, zoom: 1 },
  transparent: false,
  grid: false,
  renderIntent: 'preview',
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

test('selectCpuTileWorkerCount enforces host-owned bounds and negative-control flag', () => {
  expect(selectCpuTileWorkerCount({ hardwareConcurrency: 1 })).toBe(1)
  expect(selectCpuTileWorkerCount({ hardwareConcurrency: 2 })).toBe(1)
  expect(selectCpuTileWorkerCount({ hardwareConcurrency: 4 })).toBe(3)
  expect(selectCpuTileWorkerCount({ hardwareConcurrency: 20 })).toBe(DEFAULT_MAX_CPU_TILE_WORKERS)
  // Host policy may raise ceiling up to HARD_MAX_CPU_TILE_WORKERS (16), never beyond.
  expect(selectCpuTileWorkerCount({ hardwareConcurrency: 20, hostCap: 12 })).toBe(12)
  expect(selectCpuTileWorkerCount({ hardwareConcurrency: 32, hostCap: HARD_MAX_CPU_TILE_WORKERS })).toBe(16)
  expect(selectCpuTileWorkerCount({ hardwareConcurrency: 32, hostCap: 64 })).toBe(DEFAULT_MAX_CPU_TILE_WORKERS)
  expect(selectCpuTileWorkerCount({ hardwareConcurrency: 20, hostCap: 0 })).toBe(DEFAULT_MAX_CPU_TILE_WORKERS)
  // Negative-control kill switch forces single-worker execution.
  expect(selectCpuTileWorkerCount({ hardwareConcurrency: 20, enabled: false })).toBe(1)
})

test('multi-tile CPU pool boots workers before serializing the document', async () => {
  const doc = blank('boot overlap')
  const events: string[] = []
  const pool = new CpuTileWorkerPool({
    maxWorkers: 1,
    executionPolicy: createRenderPolicy(true),
    documentMemoryBytes: 512 * 1024 * 1024,
    createWorker: () => {
      events.push('create-worker')
      return new SyntheticTileWorker(0)
    },
  })
  try {
    const pending = pool.renderTiles({
      document: doc,
      serializeDocument: async d => {
        events.push('serialize-document')
        return JSON.stringify(d)
      },
      options: baseOptions,
      tiles: makeTiles(1, 4),
    })
    expect(events).toEqual(['create-worker', 'serialize-document'])
    await pending
  } finally { pool.dispose() }
})

test('multi-tile CPU pool distributes across bounded workers and produces bit-identical pixels to single-worker mode', async () => {
  const doc = blank('CPU pool parity')
  const tiles = makeTiles(6, 4)

  // Single-worker baseline (maxWorkers = 1)
  const singleWorkers: SyntheticTileWorker[] = []
  const singlePool = new CpuTileWorkerPool({
    maxWorkers: 1,
    executionPolicy: createRenderPolicy(true),
    documentMemoryBytes: 512 * 1024 * 1024,
    createWorker: () => {
      const worker = new SyntheticTileWorker(singleWorkers.length)
      singleWorkers.push(worker)
      return worker
    },
  })
  const singleDelivered: TileResult[] = []
  await singlePool.renderTiles({
    document: doc,
    serializeDocument: async d => JSON.stringify(d),
    options: baseOptions,
    tiles,
    progress: tile => singleDelivered.push(tile),
  })
  const singlePixels = assembleCpuTilePixels(singleDelivered, 24, 4)
  singlePool.dispose()

  // Multi-worker pool (maxWorkers = 3) with intentionally reversed completion latencies
  // so workers finish out of order while pixel assembly stays bit-identical.
  const multiWorkers: SyntheticTileWorker[] = []
  const multiPool = new CpuTileWorkerPool({
    maxWorkers: 3,
    executionPolicy: createRenderPolicy(true),
    documentMemoryBytes: 512 * 1024 * 1024,
    createWorker: () => {
      const worker = new SyntheticTileWorker(multiWorkers.length, {
        delayForTile: (tile) => 12 - (tile.x / 4) * 2,
      })
      multiWorkers.push(worker)
      return worker
    },
  })
  expect(multiPool.workerCount).toBe(0) // Lazy initialization before first multi-tile batch.

  const multiDelivered: TileResult[] = []
  const result = await multiPool.renderTiles({
    document: doc,
    serializeDocument: async d => JSON.stringify(d),
    options: baseOptions,
    tiles,
    progress: tile => multiDelivered.push(tile),
  })
  expect(result.backend).toBe('cpu')
  expect(result.previewTiles).toBe(6)
  expect(multiPool.workerCount).toBe(3)
  expect(multiWorkers.length).toBe(3)
  // Every spawned worker participated in tile execution, and each was pinned cpuOnly=true.
  for (const w of multiWorkers) {
    const tileMsgs = w.messages.filter(m => !m.command)
    expect(tileMsgs.length).toBeGreaterThanOrEqual(1)
    expect(tileMsgs.every(m => m.executionPolicy.cpuOnly === true)).toBe(true)
    // Document JSON is sent only once per worker for the same revision.
    expect(tileMsgs.filter(m => typeof m.document === 'string').length).toBe(1)
  }

  const multiPixels = assembleCpuTilePixels(multiDelivered, 24, 4)
  expect(multiPixels).toEqual(singlePixels)

  // A second batch on the same immutable document snapshot sends zero document JSON strings.
  const secondDelivered: TileResult[] = []
  await multiPool.renderTiles({
    document: doc,
    serializeDocument: async () => {
      throw new Error('Should reuse cached serialization for unchanged document snapshot')
    },
    options: baseOptions,
    tiles: tiles.slice(0, 3),
    progress: tile => secondDelivered.push(tile),
  })
  expect(secondDelivered.length).toBe(3)
  for (const w of multiWorkers) {
    const docLoads = w.messages.filter(m => !m.command && typeof m.document === 'string')
    expect(docLoads.length).toBe(1)
  }

  multiPool.dispose()
  expect(multiWorkers.every(w => w.terminated)).toBe(true)
})

test('document admission and damage metadata from the shared worker never retire a tile request early', async () => {
  const doc = blank('metadata ordering')
  const tiles = makeTiles(2, 4)
  const workers: SyntheticTileWorker[] = []
  class MetadataWorker extends SyntheticTileWorker {
    override postMessage(message: any): void {
      if (message.command) return
      this.messages.push(message)
      const tile: RasterTile = message.options.tileViewport[0]
      if (typeof message.document === 'string') {
        this.onmessage?.({ data: { id: message.id, channel: message.channel, damage: { full: true } } } as MessageEvent)
        this.onmessage?.({ data: { id: message.id, documentSynchronized: true, stateReceipt: null } } as MessageEvent)
      }
      const bytes = deterministicTileBytes(tile, 29)
      const buffer = bytes.slice().buffer
      this.onmessage?.({ data: { id: message.id, tile: { ...tile, backend: 'cpu', description: 'cpu tile', cached: false, milliseconds: 1 }, buffer } } as MessageEvent)
      this.onmessage?.({ data: { id: message.id, backend: 'cpu', buffer: new ArrayBuffer(0), milliseconds: 1, renderMs: 1, drawCalls: 0, triangles: 0, compileMs: 0, previewTiles: 1, reason: 'cpu-tiles' } } as MessageEvent)
    }
  }
  const pool = new CpuTileWorkerPool({
    maxWorkers: 2,
    executionPolicy: createRenderPolicy(true),
    documentMemoryBytes: 512 * 1024 * 1024,
    createWorker: () => {
      const worker = new MetadataWorker(workers.length)
      workers.push(worker)
      return worker
    },
  })
  const delivered: TileResult[] = []
  try {
    await pool.renderTiles({
      document: doc,
      serializeDocument: async d => JSON.stringify(d),
      options: baseOptions,
      tiles,
      progress: tile => delivered.push(tile),
    })
    expect(delivered).toHaveLength(2)
    expect(assembleCpuTilePixels(delivered, 8, 4)).toEqual(assembleCpuTilePixels(
      tiles.map(tile => ({ ...tile, x: tile.x, y: tile.y, width: 4, height: 4, bytes: deterministicTileBytes(tile, 29) })), 8, 4))
    expect(new Set(delivered.map(tile => tile.key))).toEqual(new Set(tiles.map(tile => tile.key)))
  } finally { pool.dispose() }
})

test('cancelling a stale CPU tile generation drops late worker deliveries and closes stale bitmaps', async () => {
  const doc = blank('Cancel generation')
  const tiles = makeTiles(4, 4)
  const spawned: Array<{ worker: CpuTileWorkerLike; emitLateTile: (id: number, tile: RasterTile, bitmap: { close: () => void }) => void }> = []

  const pool = new CpuTileWorkerPool({
    maxWorkers: 2,
    executionPolicy: createRenderPolicy(true),
    documentMemoryBytes: 512 * 1024 * 1024,
    createWorker: () => {
      const worker: CpuTileWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage: () => {},
        terminate: () => {},
      }
      const entry = {
        worker,
        emitLateTile: (id: number, tile: RasterTile, bitmap: { close: () => void }) => {
          worker.onmessage?.({
            data: { id, tile: { ...tile, backend: 'cpu', description: 'cpu tile', cached: false, milliseconds: 0 }, tileBitmap: bitmap },
          } as MessageEvent)
        },
      }
      spawned.push(entry)
      return worker
    },
  })

  const delivered: TileResult[] = []
  const controller = new AbortController()
  const pending = pool.renderTiles({
    document: doc,
    serializeDocument: async d => JSON.stringify(d),
    options: baseOptions,
    tiles,
    progress: tile => delivered.push(tile),
    signal: controller.signal,
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  controller.abort()
  await expect(pending).rejects.toThrow(/PREVIEW_CANCELLED/)

  const closed = vi.fn()
  spawned[0].emitLateTile(1, tiles[0], { close: closed })
  expect(delivered).toHaveLength(0)
  expect(closed).toHaveBeenCalledTimes(1)
  pool.dispose()
})

test('worker failure rejects the active tile, cancels sibling work, and removes the failed worker without hanging', async () => {
  const doc = blank('Worker failure')
  const tiles = makeTiles(2, 4)
  const workers: CpuTileWorkerLike[] = []
  const siblingMessages: any[] = []
  const pool = new CpuTileWorkerPool({
    maxWorkers: 2,
    executionPolicy: createRenderPolicy(true),
    documentMemoryBytes: 512 * 1024 * 1024,
    createWorker: () => {
      const index = workers.length
      const worker: CpuTileWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage: (message: any) => {
          if (index === 0) {
            queueMicrotask(() => worker.onerror?.({ message: 'CPU worker crashed' }))
          } else {
            siblingMessages.push(message)
          }
        },
        terminate: vi.fn(),
      }
      workers.push(worker)
      return worker
    },
  })
  try {
    await expect(pool.renderTiles({
      document: doc,
      serializeDocument: async d => JSON.stringify(d),
      options: baseOptions,
      tiles,
    })).rejects.toThrow(/CPU worker crashed/)
    expect(pool.workerCount).toBe(1)
    expect(workers[0].terminate).toHaveBeenCalledTimes(1)
    // The healthy sibling is told to stop its now-discarded in-flight tile.
    expect(siblingMessages.some(message => message.command === 'cancel-tile-fill')).toBe(true)
  } finally { pool.dispose() }
  expect(workers.every(worker => worker.terminate)).toBe(true)
  expect(pool.workerCount).toBe(0)
})

test('KernelClient defaults the bounded CPU pool on, keeps GPU/single-tile/PNG paths unchanged, respects host cap, and honors the zero kill switch', async () => {
  vi.stubEnv('VITE_DESIGN_CPU_TILE_POOL', undefined)
  vi.resetModules()
  const { initializeKernelModule } = await import('./module')
  await initializeKernelModule(new Uint8Array(await readFile(new URL('../../public/kernel/design_kernel_bg.wasm', import.meta.url))))
  const spawnedUrls: string[] = []
  const fakeWorkers: SyntheticTileWorker[] = []
  const moduleShares = new Map<SyntheticTileWorker, WebAssembly.Module>()

  class MockWorker extends SyntheticTileWorker {
    constructor(url: URL | string) {
      super(fakeWorkers.length)
      spawnedUrls.push(String(url))
      fakeWorkers.push(this)
    }
    override postMessage(message: any): void {
      if (message.command === 'wasm-module') {
        moduleShares.set(this, message.wasmModule)
        return
      }
      this.messages.push(message)
      if (message.command) return
      // For GPU single-request path, reply immediately with empty webgpu result.
      if (message.backend !== 'cpu') {
        setTimeout(() => {
          this.onmessage?.({
            data: {
              id: message.id,
              backend: 'webgpu',
              buffer: new ArrayBuffer(0),
              milliseconds: 1,
              renderMs: 1,
              drawCalls: 1,
              triangles: 2,
              compileMs: 0,
              stats: {
                backdropReads: 0, effectLayers: 0, nodes: 0, culled: 0,
                pathSegments: 0, shadedPixels: 0, peakLayerPixels: 0, allocatedLayerPixels: 0,
              },
            },
          } as MessageEvent)
        }, 0)
        return
      }
      super.postMessage(message)
    }
  }

  vi.stubGlobal('Worker', MockWorker as unknown as typeof Worker)
  vi.stubGlobal('navigator', { hardwareConcurrency: 8 })
  const renderPolicy: { cpuOnly: boolean; cpuTileWorkers?: number } = { cpuOnly: false }
  vi.stubGlobal('window', { coreDesktop: { version: 1, renderPolicy } })

  const { KernelClient } = await import('./client')
  const client = new KernelClient()
  const doc = blank('GPU vs CPU pool')
  const tiles = makeTiles(4, 4)

  // 1. Default GPU multi-tile render spawns ZERO pool workers (only the 1 primary worker).
  expect(fakeWorkers.length).toBe(1)
  await client.render(doc, { ...baseOptions, tileViewport: tiles }, false, 'webgpu')
  expect(fakeWorkers.length).toBe(1)

  // 2. Exact PNG export spawns ZERO pool workers even though backend becomes 'cpu'.
  await client.render(doc, { ...baseOptions, tileViewport: tiles }, true, 'cpu')
  expect(fakeWorkers.length).toBe(1)

  // 3. A single-tile CPU render keeps the established primary worker path.
  await client.render(doc, { ...baseOptions, tileViewport: tiles.slice(0, 1) }, false, 'cpu')
  expect(fakeWorkers.length).toBe(1)

  // 4. Default-on multi-tile CPU batch lazily spawns bounded pool workers (min(7, 4) = 4).
  const delivered: TileResult[] = []
  const cpuRes = await client.render(doc, { ...baseOptions, tileViewport: tiles }, false, 'cpu', false, false, undefined, tile => delivered.push(tile))
  expect(cpuRes.backend).toBe('cpu')
  expect(delivered.length).toBe(4)
  expect(fakeWorkers.length).toBe(1 + 4)
  // Pool workers adopt the committed compiled module before their first tile.
  expect(fakeWorkers.slice(1).every(w => moduleShares.get(w) instanceof WebAssembly.Module)).toBe(true)

  // 5. dispose() terminates all pool workers cleanly.
  client.dispose()
  expect(fakeWorkers.slice(1).every(w => w.terminated)).toBe(true)

  // 6. Host-owned cpuTileWorkers cap bounds default activation (min(7, 2) = 2).
  renderPolicy.cpuTileWorkers = 2
  const cappedWorkersBefore = fakeWorkers.length
  const capped = new KernelClient()
  const cappedDelivered: TileResult[] = []
  await capped.render(doc, { ...baseOptions, tileViewport: tiles }, false, 'cpu', false, false, undefined, tile => cappedDelivered.push(tile))
  expect(cappedDelivered.length).toBe(4)
  expect(fakeWorkers.length - cappedWorkersBefore).toBe(1 + 2)
  capped.dispose()
  expect(fakeWorkers.slice(cappedWorkersBefore).every(w => w.terminated)).toBe(true)

  // 7. Explicit build kill switch '0' restores the single primary worker path.
  vi.stubEnv('VITE_DESIGN_CPU_TILE_POOL', '0')
  const killSwitchWorkersBefore = fakeWorkers.length
  const killSwitch = new KernelClient()
  await killSwitch.render(doc, { ...baseOptions, tileViewport: tiles }, false, 'cpu')
  expect(fakeWorkers.length - killSwitchWorkersBefore).toBe(1)
  killSwitch.dispose()
  expect(fakeWorkers[killSwitchWorkersBefore].terminated).toBe(true)
})
