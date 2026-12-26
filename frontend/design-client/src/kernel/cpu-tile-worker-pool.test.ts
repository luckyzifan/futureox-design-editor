import { afterEach, expect, test, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { blank, node } from '../model'
import {
  COLD_START_CPU_TILE_WORKERS,
  CPU_TILE_POOL_MIN_NODES,
  CpuTileWorkerPool,
  DEFAULT_MAX_CPU_TILE_WORKERS,
  HARD_MAX_CPU_TILE_WORKERS,
  assembleCpuTilePixels,
  cpuTilePoolDocumentEligible,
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
  completed = 0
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
      this.completed += 1
    }, delay)
  }

  terminate(): void {
    this.terminated = true
  }
}

function poolEligibleDoc(name = 'CPU pool eligible') {
  const doc = blank(name)
  for (let i = 0; i < CPU_TILE_POOL_MIN_NODES; i += 1) {
    const shape = node('rectangle', (i % 32) * 8, Math.floor(i / 32) * 8, 4, 4)
    doc.nodes[shape.id] = shape
    doc.pages[0].children.push(shape.id)
  }
  return doc
}

async function waitFor(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor timeout')
    await new Promise(resolve => setTimeout(resolve, 2))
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

test('tiny documents stay on the single primary worker path and eligibility is bounded', () => {
  const tiny = blank('tiny')
  for (const count of [0, 1, CPU_TILE_POOL_MIN_NODES - 1]) {
    const doc = blank(`tiny-${count}`)
    for (let i = 0; i < count; i += 1) {
      const shape = node('rectangle', 0, 0, 4, 4)
      doc.nodes[shape.id] = shape
    }
    expect(cpuTilePoolDocumentEligible(doc)).toBe(false)
  }
  expect(cpuTilePoolDocumentEligible(tiny)).toBe(false)
  expect(cpuTilePoolDocumentEligible(poolEligibleDoc())).toBe(true)
  // Inherited object keys must not count toward the document threshold.
  const inherited = blank('inherited')
  const prototype = Object.fromEntries(Array.from({ length: CPU_TILE_POOL_MIN_NODES }, (_, i) => [`p-${i}`, {}]))
  Object.setPrototypeOf(inherited.nodes, prototype)
  expect(cpuTilePoolDocumentEligible(inherited)).toBe(false)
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

  // Multi-worker pool (maxWorkers = 5) with intentionally reversed completion latencies
  // so workers finish out of order while pixel assembly stays bit-identical.
  const multiWorkers: SyntheticTileWorker[] = []
  const multiPool = new CpuTileWorkerPool({
    maxWorkers: 5,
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
  // Cold first batch uses a bounded staged worker set before idle ramp.
  expect(COLD_START_CPU_TILE_WORKERS).toBeGreaterThanOrEqual(2)
  expect(COLD_START_CPU_TILE_WORKERS).toBeLessThanOrEqual(4)
  expect(multiPool.workerCount).toBe(COLD_START_CPU_TILE_WORKERS)
  expect(multiWorkers.length).toBe(COLD_START_CPU_TILE_WORKERS)
  // Every cold-stage worker participated in tile execution and was pinned cpuOnly=true.
  expect(multiWorkers.every(worker => worker.onmessage !== null && worker.onerror !== null)).toBe(true)
  for (const w of multiWorkers) {
    const tileMsgs = w.messages.filter(m => !m.command)
    expect(tileMsgs.length).toBeGreaterThanOrEqual(1)
    expect(tileMsgs.every(m => m.executionPolicy.cpuOnly === true)).toBe(true)
    // Document JSON is sent only once per worker for the same revision.
    expect(tileMsgs.filter(m => typeof m.document === 'string').length).toBe(1)
  }

  const multiPixels = assembleCpuTilePixels(multiDelivered, 24, 4)
  expect(multiPixels).toEqual(singlePixels)
  const disposable: SyntheticTileWorker[] = []
  const disposablePool = new CpuTileWorkerPool({
    maxWorkers: 1,
    executionPolicy: createRenderPolicy(true),
    documentMemoryBytes: 512 * 1024 * 1024,
    createWorker: () => {
      const worker = new SyntheticTileWorker(disposable.length)
      disposable.push(worker)
      return worker
    },
  })
  await disposablePool.renderTiles({
    document: doc,
    serializeDocument: async d => JSON.stringify(d),
    options: baseOptions,
    tiles: tiles.slice(0, 1),
  })
  disposablePool.dispose()
  expect(disposable).toHaveLength(1)
  expect(disposable[0].terminated).toBe(true)
  expect(disposable[0].onmessage).toBeNull()
  expect(disposable[0].onerror).toBeNull()

  // Ramp to the full host-capped pool in the background and warm the new worker.
  await waitFor(() =>
    multiPool.workerCount === 5 &&
    multiWorkers.length === 5 &&
    multiWorkers.every(w => w.completed >= 1),
  )
  expect(multiWorkers[4].messages.some(m => !m.command &&
    m.options?.tileViewport?.[0]?.key === 'cpu-tile-pool-warmup')).toBe(true)

  // A warm batch reuses all ramped workers and sends zero document JSON strings.
  const secondDelivered: TileResult[] = []
  const beforeSecond = multiWorkers.map(w => w.messages.filter(m => !m.command).length)
  await multiPool.renderTiles({
    document: doc,
    serializeDocument: async () => {
      throw new Error('Should reuse cached serialization for unchanged document snapshot')
    },
    options: baseOptions,
    tiles: tiles.slice(0, 5),
    progress: tile => secondDelivered.push(tile),
  })
  expect(secondDelivered.length).toBe(5)
  for (const [index, w] of multiWorkers.entries()) {
    const tileMsgs = w.messages.filter(m => !m.command)
    const newTileMsgs = tileMsgs.slice(beforeSecond[index])
    expect(newTileMsgs.length).toBeGreaterThanOrEqual(1)
    expect(newTileMsgs.every(m => typeof m.document !== 'string')).toBe(true)
    expect(tileMsgs.filter(m => typeof m.document === 'string').length).toBe(1)
  }

  multiPool.dispose()
  expect(multiWorkers.every(w => w.terminated)).toBe(true)
})

test('warmDocument warms the full capped pool in the background for later batches', async () => {
  const doc = poolEligibleDoc('background warm')
  const workers: SyntheticTileWorker[] = []
  const pool = new CpuTileWorkerPool({
    maxWorkers: 3,
    executionPolicy: createRenderPolicy(true),
    documentMemoryBytes: 512 * 1024 * 1024,
    createWorker: () => {
      const worker = new SyntheticTileWorker(workers.length)
      workers.push(worker)
      return worker
    },
  })
  try {
    await pool.warmDocument({
      document: doc,
      serializeDocument: async () => { throw new Error('speculative serialization failed') },
      options: baseOptions,
    })
    expect(pool.workerCount).toBe(0)
    expect(pool.readyWorkerCountFor(doc)).toBe(0)
    let serializeCalls = 0
    await pool.warmDocument({
      document: doc,
      serializeDocument: async d => { serializeCalls += 1; return JSON.stringify(d) },
      options: baseOptions,
    })
    expect(serializeCalls).toBe(1)
    await waitFor(() => pool.workerCount === 3 && workers.every(w => w.completed >= 1))
    expect(pool.readyWorkerCountFor(doc)).toBe(3)
    for (const w of workers) {
      const tileMsgs = w.messages.filter(m => !m.command)
      expect(tileMsgs.every(m => m.options?.tileViewport?.[0]?.key === 'cpu-tile-pool-warmup')).toBe(true)
      expect(tileMsgs.filter(m => typeof m.document === 'string').length).toBe(1)
    }
    const delivered: TileResult[] = []
    await pool.renderTiles({
      document: doc,
      serializeDocument: async () => { throw new Error('warm document must reuse cached serialization') },
      options: baseOptions,
      tiles: makeTiles(3, 4),
      progress: tile => delivered.push(tile),
    })
    expect(delivered).toHaveLength(3)
    for (const w of workers) {
      const realTiles = w.messages.filter(m => !m.command &&
        m.options?.tileViewport?.[0]?.key !== 'cpu-tile-pool-warmup')
      expect(realTiles.length).toBeGreaterThanOrEqual(1)
      expect(realTiles.every(m => typeof m.document !== 'string')).toBe(true)
      expect(w.messages.filter(m => !m.command && typeof m.document === 'string').length).toBe(1)
    }
  } finally { pool.dispose() }
  expect(workers.every(w => w.terminated)).toBe(true)
})

test('overlapping warmDocument and renderTiles share one document serialization', async () => {
  const doc = poolEligibleDoc('overlap serialization')
  let release!: (serialized: string) => void
  let serializeCalls = 0
  const serializeDocument = () => {
    serializeCalls += 1
    return new Promise<string>(resolve => { release = resolve })
  }
  const pool = new CpuTileWorkerPool({
    maxWorkers: 2,
    executionPolicy: createRenderPolicy(true),
    documentMemoryBytes: 512 * 1024 * 1024,
    createWorker: () => new SyntheticTileWorker(serializeCalls),
  })
  try {
    const warm = pool.warmDocument({ document: doc, serializeDocument, options: baseOptions })
    const render = pool.renderTiles({ document: doc, serializeDocument, options: baseOptions, tiles: makeTiles(2, 4) })
    expect(serializeCalls).toBe(1)
    release(JSON.stringify(doc))
    await warm
    const result = await render
    expect(serializeCalls).toBe(1)
    expect(result.previewTiles).toBe(2)
  } finally { pool.dispose() }
})

test('disposing a staged pool before idle ramp clears timers and leaks no workers', async () => {
  const doc = blank('dispose staged')
  const workers: SyntheticTileWorker[] = []
  const pool = new CpuTileWorkerPool({
    maxWorkers: 6,
    executionPolicy: createRenderPolicy(true),
    documentMemoryBytes: 512 * 1024 * 1024,
    createWorker: () => {
      const worker = new SyntheticTileWorker(workers.length)
      workers.push(worker)
      return worker
    },
  })
  await pool.renderTiles({
    document: doc,
    serializeDocument: async d => JSON.stringify(d),
    options: baseOptions,
    tiles: makeTiles(6, 4),
  })
  expect(workers.length).toBe(COLD_START_CPU_TILE_WORKERS)
  pool.dispose()
  expect(pool.workerCount).toBe(0)
  expect(workers.every(worker => worker.terminated)).toBe(true)
  await new Promise(resolve => setTimeout(resolve, 30))
  // The cleared ramp timer must not create replacements after dispose.
  expect(workers.length).toBe(COLD_START_CPU_TILE_WORKERS)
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

test('KernelClient opts into the bounded CPU pool, keeps GPU/single-tile/PNG paths unchanged, respects host cap, and honors the zero kill switch', async () => {
  vi.stubEnv('VITE_DESIGN_CPU_TILE_POOL', '1')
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

  // 3b. A tiny multi-tile CPU document also keeps the primary worker path.
  await client.render(doc, { ...baseOptions, tileViewport: tiles }, false, 'cpu')
  expect(fakeWorkers.length).toBe(1)

  // 4. Opted-in large multi-tile CPU batch starts staged (2 workers), then ramps to the host-capped 7.
  const poolDoc = poolEligibleDoc('GPU vs CPU pool')
  const delivered: TileResult[] = []
  const cpuRes = await client.render(poolDoc, { ...baseOptions, tileViewport: tiles }, false, 'cpu', false, false, undefined, tile => delivered.push(tile))
  expect(cpuRes.backend).toBe('cpu')
  expect(delivered.length).toBe(4)
  expect(fakeWorkers.length).toBe(1 + COLD_START_CPU_TILE_WORKERS)
  expect(fakeWorkers.slice(1).every(w => moduleShares.get(w) instanceof WebAssembly.Module)).toBe(true)
  await waitFor(() =>
    fakeWorkers.length === 1 + 7 &&
    fakeWorkers.slice(1).every(w => w.completed >= 1),
  )
  // Pool workers adopt the committed compiled module before their first tile.
  expect(fakeWorkers.slice(1).every(w => moduleShares.get(w) instanceof WebAssembly.Module)).toBe(true)

  // 5. dispose() terminates all pool workers cleanly.
  client.dispose()
  expect(fakeWorkers.slice(1).every(w => w.terminated)).toBe(true)

  // 6. Host-owned cpuTileWorkers cap bounds both cold staging and ramp (min(7, 3) = 3).
  renderPolicy.cpuTileWorkers = 3
  const cappedWorkersBefore = fakeWorkers.length
  const capped = new KernelClient()
  const cappedDelivered: TileResult[] = []
  await capped.render(poolDoc, { ...baseOptions, tileViewport: tiles }, false, 'cpu', false, false, undefined, tile => cappedDelivered.push(tile))
  expect(cappedDelivered.length).toBe(4)
  expect(fakeWorkers.length - cappedWorkersBefore).toBe(1 + Math.min(COLD_START_CPU_TILE_WORKERS, 3))
  await waitFor(() => fakeWorkers.length - cappedWorkersBefore === 1 + 3)
  capped.dispose()
  expect(fakeWorkers.slice(cappedWorkersBefore).every(w => w.terminated)).toBe(true)

  // 7. Explicit build kill switch '0' restores the single primary worker path.
  vi.stubEnv('VITE_DESIGN_CPU_TILE_POOL', '0')
  const killSwitchWorkersBefore = fakeWorkers.length
  const killSwitch = new KernelClient()
  await killSwitch.render(poolDoc, { ...baseOptions, tileViewport: tiles }, false, 'cpu')
  expect(fakeWorkers.length - killSwitchWorkersBefore).toBe(1)
  killSwitch.dispose()
  expect(fakeWorkers[killSwitchWorkersBefore].terminated).toBe(true)

  vi.stubEnv('VITE_DESIGN_CPU_TILE_POOL', undefined)
  const offBefore = fakeWorkers.length
  const off = new KernelClient()
  await off.render(poolDoc, { ...baseOptions, tileViewport: tiles }, false, 'cpu')
  expect(fakeWorkers.length - offBefore).toBe(1)
  off.dispose()

  // 8. A warm primary worker finishes the first post-preview multi-tile batch
  // itself (no cold pool switch); the pool warms in the background and takes
  // over later multi-tile batches.
  vi.stubEnv('VITE_DESIGN_CPU_TILE_POOL', '1')
  renderPolicy.cpuTileWorkers = 4
  const warmClient = new KernelClient()
  const primaryWarmStart = fakeWorkers.length
  await warmClient.render(poolDoc, { ...baseOptions, tileViewport: tiles.slice(0, 1) }, false, 'cpu')
  await warmClient.render(poolDoc, { ...baseOptions, tileViewport: tiles }, false, 'cpu')
  expect(fakeWorkers.length).toBe(primaryWarmStart)
  await waitFor(() =>
    fakeWorkers.length - primaryWarmStart === 4 &&
    fakeWorkers.slice(primaryWarmStart).filter(w => w.completed >= 1).length >= 2,
  )
  const pooledDelivered: TileResult[] = []
  await warmClient.render(poolDoc, { ...baseOptions, tileViewport: tiles }, false, 'cpu', false, false, undefined, tile => pooledDelivered.push(tile))
  expect(pooledDelivered).toHaveLength(4)
  warmClient.dispose()
  expect(fakeWorkers.slice(primaryWarmStart).every(w => w.terminated)).toBe(true)
})

test('invalid tile dimensions, origins and pool counts do not produce empty success', () => {
  const tile = { x: 0, y: 0, width: 1, height: 1, bytes: new Uint8Array(4) }
  expect(() => assembleCpuTilePixels([{ ...tile, width: -1, height: -1 }], 1, 1)).toThrow()
  expect(() => assembleCpuTilePixels([tile], 1, 1, NaN, 0)).toThrow()
  for (const maxWorkers of [0, NaN, 2.5, Infinity]) {
    expect(() => new CpuTileWorkerPool({
      maxWorkers, executionPolicy: createRenderPolicy(true), documentMemoryBytes: 1024,
      createWorker: () => new SyntheticTileWorker(0),
    })).toThrow(RangeError)
  }
})
