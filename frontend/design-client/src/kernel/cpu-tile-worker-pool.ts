import { KERNEL_ERROR_CODES } from './error-codes'
import type { DesignDocument } from '../model'
import type { KernelOptions, KernelResult, KernelStats, TileResult } from './client'
import { evaluateRenderGeneration } from './render-flag-policy'
import { createRenderPolicy, type RenderPolicy } from './render-policy'
import type { RasterTile } from './tile-cache'

export const DEFAULT_MAX_CPU_TILE_WORKERS = 8
export const HARD_MAX_CPU_TILE_WORKERS = 16
/** Cold/first multi-tile batch workers before idle warmup ramps to the host cap. */
export const COLD_START_CPU_TILE_WORKERS = 4
/** Tiny documents keep the single primary worker path instead of paying pool bootstrap. */
export const CPU_TILE_POOL_MIN_NODES = 512
const MAX_TILES_PER_BATCH = 256
const DEFAULT_TILE_TIMEOUT_MS = 30_000

const ZERO_STATS: KernelStats = Object.freeze({
  backdropReads: 0,
  effectLayers: 0,
  nodes: 0,
  culled: 0,
  pathSegments: 0,
  shadedPixels: 0,
  peakLayerPixels: 0,
  allocatedLayerPixels: 0,
})

/**
 * Host-owned, strictly bounded CPU tile worker count.
 * Clamps `hardwareConcurrency - 1` into `[1, ceiling]` where `ceiling` defaults
 * to 8 and may only come from trusted host configuration up to 16 (never from
 * document content or caller request fields). Disabling the flag returns 1 so
 * single-worker negative control spawns zero pool workers.
 */
export function selectCpuTileWorkerCount({
  hardwareConcurrency,
  hostCap,
  enabled = true,
}: {
  hardwareConcurrency?: number
  hostCap?: unknown
  enabled?: boolean
}): number {
  if (!enabled) return 1
  const ceiling =
    typeof hostCap === 'number' &&
    Number.isSafeInteger(hostCap) &&
    hostCap >= 1 &&
    hostCap <= HARD_MAX_CPU_TILE_WORKERS
      ? hostCap
      : DEFAULT_MAX_CPU_TILE_WORKERS
  const cores =
    typeof hardwareConcurrency === 'number' &&
    Number.isFinite(hardwareConcurrency) &&
    hardwareConcurrency >= 1
      ? Math.floor(hardwareConcurrency)
      : 1
  return Math.max(1, Math.min(ceiling, cores - 1))
}

/** Cheap bounded document-complexity gate so tiny documents do not pay N× worker
 * font/WASM/document bootstrap for a few milliseconds of tile work. Stops
 * counting as soon as the threshold is reached. */
export function cpuTilePoolDocumentEligible(document: DesignDocument): boolean {
  const nodes = document.nodes
  if (!nodes || typeof nodes !== 'object') return false
  let count = 0
  for (const id in nodes) {
    if (!Object.hasOwn(nodes, id)) continue
    count += 1
    if (count >= CPU_TILE_POOL_MIN_NODES) return true
  }
  return false
}

/**
 * Deterministic exact RGBA8 assembly of disjoint CPU tiles into a viewport buffer.
 * Completion order across workers never changes output pixels.
 */
export function assembleCpuTilePixels(
  tiles: ReadonlyArray<{ x: number; y: number; width: number; height: number; bytes: Uint8Array }>,
  viewportWidth: number,
  viewportHeight: number,
  originX = 0,
  originY = 0,
): Uint8Array {
  if (
    !Number.isSafeInteger(viewportWidth) ||
    !Number.isSafeInteger(viewportHeight) ||
    viewportWidth < 0 ||
    viewportHeight < 0 ||
    !Number.isSafeInteger(originX) ||
    !Number.isSafeInteger(originY)
  ) {
    throw new Error('Invalid viewport dimensions for CPU tile assembly')
  }
  const output = new Uint8Array(viewportWidth * viewportHeight * 4)
  for (const tile of tiles) {
    if (
      !Number.isSafeInteger(tile.x) ||
      !Number.isSafeInteger(tile.y) ||
      !Number.isSafeInteger(tile.width) ||
      !Number.isSafeInteger(tile.height) ||
      tile.width <= 0 ||
      tile.height <= 0
    ) {
      throw new Error('Invalid tile geometry for CPU tile assembly')
    }
    if (tile.bytes.byteLength !== tile.width * tile.height * 4) {
      throw new Error('CPU tile byte length mismatch during assembly')
    }
    const dx = tile.x - originX
    const dy = tile.y - originY
    if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy)) {
      throw new Error('Invalid tile offset for CPU tile assembly')
    }
    const srcStartX = Math.max(0, -dx)
    const srcStartY = Math.max(0, -dy)
    const dstStartX = Math.max(0, dx)
    const dstStartY = Math.max(0, dy)
    const copyWidth = Math.min(tile.width - srcStartX, viewportWidth - dstStartX)
    const copyHeight = Math.min(tile.height - srcStartY, viewportHeight - dstStartY)
    if (copyWidth <= 0 || copyHeight <= 0) continue
    if (srcStartX === 0 && dstStartX === 0 && copyWidth === tile.width && copyWidth === viewportWidth) {
      const srcStart = srcStartY * tile.width * 4
      const byteLength = copyHeight * viewportWidth * 4
      const slice = srcStart === 0 && byteLength === tile.bytes.byteLength
        ? tile.bytes
        : tile.bytes.subarray(srcStart, srcStart + byteLength)
      output.set(slice, dstStartY * viewportWidth * 4)
      continue
    }
    const rowBytes = copyWidth * 4
    for (let row = 0; row < copyHeight; row += 1) {
      const srcOffset = ((srcStartY + row) * tile.width + srcStartX) * 4
      const dstOffset = ((dstStartY + row) * viewportWidth + dstStartX) * 4
      output.set(tile.bytes.subarray(srcOffset, srcOffset + rowBytes), dstOffset)
    }
  }
  return output
}

export interface CpuTileWorkerLike {
  onmessage: ((this: any, event: MessageEvent<any>) => any) | null
  onerror: ((this: any, event: any) => any) | null
  postMessage(message: unknown, transfer?: Transferable[]): void
  terminate(): void
}

type WorkerPendingTile = {
  id: number
  generation: number
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  progress?: (tile: TileResult) => void
  cancelled: () => boolean
  revision: number
  warmup?: boolean
}

type WorkerSlot = {
  worker: CpuTileWorkerLike
  busy: boolean
  loadedRevision: number
  pending?: WorkerPendingTile
}

export type CpuTilePoolOptions = {
  maxWorkers: number
  executionPolicy: RenderPolicy
  documentMemoryBytes: number
  createWorker?: () => CpuTileWorkerLike
  timeoutMs?: number
}

export type CpuTileBatchRequest = {
  document: DesignDocument
  serializeDocument: (document: DesignDocument) => Promise<string>
  resolveLocalFonts?: (serializedDocument: string, document: DesignDocument) => Promise<string | undefined>
  options: KernelOptions
  tiles: readonly RasterTile[]
  progress?: (tile: TileResult) => void
  signal?: AbortSignal
  cancelled?: () => boolean
}

/**
 * Lazily-initialized bounded worker pool for multi-tile CPU rendering.
 * Never spawns workers until a multi-tile CPU batch is actually dispatched, so
 * default WebGPU sessions incur zero extra worker overhead.
 */
export class CpuTileWorkerPool {
  readonly maxWorkers: number
  private readonly policy: RenderPolicy
  private readonly documentMemoryBytes: number
  private readonly createWorker: () => CpuTileWorkerLike
  private readonly timeoutMs: number
  private workers: WorkerSlot[] = []
  private activeGeneration = 0
  private nextRequestId = 1
  private documentSnapshot?: DesignDocument
  private documentRevision = 0
  private serializedDocument?: string
  private serializedLocalFonts?: string
  private activeBatchReject?: (error: Error) => void
  private firstBatchCompletedRevision = 0
  private rampTimer?: ReturnType<typeof setTimeout>
  private rampOptions?: KernelOptions
  private rampStopped = false
  private warmingDocument?: DesignDocument
  private pendingSerialization?: {
    document: DesignDocument
    serializeDocument: CpuTileBatchRequest['serializeDocument']
    resolveLocalFonts?: CpuTileBatchRequest['resolveLocalFonts']
    promise: Promise<{ serialized: string; localFonts: string | undefined }>
  }
  private disposed = false

  constructor({
    maxWorkers,
    executionPolicy,
    documentMemoryBytes,
    createWorker,
    timeoutMs = DEFAULT_TILE_TIMEOUT_MS,
  }: CpuTilePoolOptions) {
    if (!Number.isSafeInteger(maxWorkers) || maxWorkers < 1) {
      throw new RangeError('Invalid CPU tile worker pool maxWorkers')
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError('Invalid CPU tile worker pool timeoutMs')
    }
    this.maxWorkers = Math.min(HARD_MAX_CPU_TILE_WORKERS, maxWorkers)
    // Pin every pool worker strictly to CPU-only so it never acquires a GPU device.
    this.policy = createRenderPolicy(
      true,
      executionPolicy.hdrCompositing,
      executionPolicy.imageMips,
      executionPolicy.imageAtlas,
      executionPolicy.desktopFullMath,
      executionPolicy.desktopDisplay,
      executionPolicy.gpuWorkingBudgetMiB,
      executionPolicy.displayDither === true,
    )
    this.documentMemoryBytes = documentMemoryBytes
    this.createWorker =
      createWorker ??
      (() => new Worker(new URL('./render-worker.ts', import.meta.url), { type: 'module' }))
    this.timeoutMs = timeoutMs
  }

  get workerCount(): number {
    return this.workers.length
  }

  get currentGeneration(): number {
    return this.activeGeneration
  }

  /** Idle workers already synchronized to this document revision. */
  readyWorkerCountFor(document: DesignDocument): number {
    if (this.serializedDocument === undefined || this.documentSnapshot !== document) return 0
    return this.workers.filter(
      slot => !slot.busy && !slot.pending && slot.loadedRevision === this.documentRevision,
    ).length
  }

  private ensureWorkers(targetCount: number): void {
    const desired = Math.min(this.maxWorkers, Math.max(0, targetCount))
    while (this.workers.length < desired && !this.disposed) {
      const worker = this.createWorker()
      const slot: WorkerSlot = { worker, busy: false, loadedRevision: 0 }
      worker.onmessage = (event) => this.handleWorkerMessage(slot, event)
      worker.onerror = (event) =>
        this.handleWorkerError(
          slot,
          new Error(
            typeof event?.message === 'string' && event.message.length > 0
              ? event.message
              : 'CPU 瓦片渲染线程失败',
          ),
        )
      this.workers.push(slot)
    }
  }

  private isGenerationCurrent(generation: number): boolean {
    return !this.disposed && evaluateRenderGeneration(generation, this.activeGeneration) === 'current'
  }

  private clearRampTimer(): void {
    if (this.rampTimer === undefined) return
    clearTimeout(this.rampTimer)
    this.rampTimer = undefined
  }

  /** Stop background document warmups before a new document revision or reset. */
  private retireWarmupSlots(): void {
    for (const slot of [...this.workers]) {
      if (!slot.pending?.warmup) continue
      this.handleWorkerError(slot, new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
    }
  }

  /** Warm one idle worker's font/WASM/document state with a 1x1 tile request.
   * Uses the existing render-worker protocol, so no extra worker command is
   * needed; the synthetic tile result is discarded. */
  private sendWarmup(
    slot: WorkerSlot,
    serialized: string,
    localFonts: string | undefined,
    revision: number,
    options: KernelOptions,
  ): void {
    const id = this.nextRequestId++
    const generation = this.activeGeneration
    const timer = setTimeout(() => {
      if (slot.pending?.id !== id) return
      slot.pending = undefined
      slot.busy = false
      this.handleWorkerError(slot, new Error('画布瓦片预热超时，请重试'))
    }, this.timeoutMs)
    slot.busy = true
    slot.pending = {
      id,
      generation,
      revision,
      resolve: () => {},
      reject: (error) => {
        if (error.message !== KERNEL_ERROR_CODES.PREVIEW_CANCELLED) this.rampStopped = true
      },
      timer,
      cancelled: () => !this.isGenerationCurrent(generation),
      warmup: true,
    }
    try {
      slot.worker.postMessage({
        id,
        document: serialized,
        ...(localFonts !== undefined ? { localFonts } : {}),
        baseDocumentRevision: slot.loadedRevision,
        documentRevision: revision,
        channel: 'canvas',
        options: {
          ...options,
          width: 1,
          height: 1,
          // Off-document view keeps the warmup render tiny; it only pays font,
          // WASM and full-document admission so later tiles reuse this worker.
          view: { x: 1_000_000, y: 1_000_000, zoom: 1 },
          tileViewport: [{ key: 'cpu-tile-pool-warmup', x: 0, y: 0, width: 1, height: 1, gutter: 0, zoom: 1 }],
        },
        png: false,
        backend: 'cpu',
        readback: false,
        executionPolicy: this.policy,
        documentMemoryBytes: this.documentMemoryBytes,
      })
    } catch (error) {
      clearTimeout(timer)
      slot.pending = undefined
      slot.busy = false
      this.rampStopped = true
      this.handleWorkerError(slot, error instanceof Error ? error : new Error(String(error)))
    }
  }

  private scheduleRamp(): void {
    if (this.disposed || this.rampStopped || this.rampTimer !== undefined) return
    if (this.firstBatchCompletedRevision !== this.documentRevision || this.serializedDocument === undefined) return
    this.rampTimer = setTimeout(() => {
      this.rampTimer = undefined
      this.rampStep()
    }, 0)
  }

  /** One worker per macrotask so document broadcast clones stay off a single
   * long main-thread task while the first warm batch starts on ready workers. */
  private rampStep(): void {
    if (this.disposed || this.rampStopped || this.serializedDocument === undefined || this.rampOptions === undefined) return
    if (this.firstBatchCompletedRevision !== this.documentRevision) return
    const revision = this.documentRevision
    let slot = this.workers.find(candidate => !candidate.busy && !candidate.pending && candidate.loadedRevision !== revision)
    if (!slot && this.workers.length < this.maxWorkers) {
      this.ensureWorkers(this.workers.length + 1)
      slot = this.workers[this.workers.length - 1]
    }
    if (slot && !slot.busy && !slot.pending && slot.loadedRevision !== revision) {
      this.sendWarmup(slot, this.serializedDocument, this.serializedLocalFonts, revision, this.rampOptions)
    }
    if (this.workers.length < this.maxWorkers ||
        this.workers.some(candidate => !candidate.busy && !candidate.pending && candidate.loadedRevision !== revision)) {
      this.rampTimer = setTimeout(() => {
        this.rampTimer = undefined
        this.rampStep()
      }, 0)
    }
  }

  private handleWorkerMessage(slot: WorkerSlot, event: MessageEvent<any>): void {
    const data = event.data
    if (!data || typeof data !== 'object') return
    const pending = slot.pending
    if (!pending || data.id !== pending.id) {
      data.tileBitmap?.close?.()
      data.bitmap?.close?.()
      return
    }
    const status = evaluateRenderGeneration(pending.generation, this.activeGeneration)
    if (status !== 'current' || pending.cancelled()) {
      data.tileBitmap?.close?.()
      data.bitmap?.close?.()
      if (!data.tile) {
        clearTimeout(pending.timer)
        slot.pending = undefined
        slot.busy = false
        pending.reject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
      }
      return
    }
    if (data.tile) {
      try {
        pending.progress?.({
          ...data.tile,
          bytes: data.buffer ? new Uint8Array(data.buffer) : new Uint8Array(0),
          bitmap: data.tileBitmap,
          linear: data.linearBuffer ? new Float32Array(data.linearBuffer) : undefined,
        })
      } catch (error) {
        data.tileBitmap?.close?.()
        clearTimeout(pending.timer)
        slot.pending = undefined
        slot.busy = false
        pending.reject(error instanceof Error ? error : new Error(String(error)))
      }
      return
    }
    // The shared render worker acknowledges document admission and paint
    // damage before rasterizing a tile. Those id-bearing metadata envelopes
    // are not tile completion: only a backend result or an explicit error
    // retires the pending request.
    if (data.error === undefined && data.backend === undefined) return
    clearTimeout(pending.timer)
    slot.pending = undefined
    slot.busy = false
    if (data.error) {
      pending.reject(new Error(String(data.error)))
    } else {
      slot.loadedRevision = pending.revision
      pending.resolve()
    }
  }

  private handleWorkerError(slot: WorkerSlot, error: Error): void {
    const pending = slot.pending
    slot.pending = undefined
    slot.busy = false
    const idx = this.workers.indexOf(slot)
    if (idx >= 0) this.workers.splice(idx, 1)
    slot.worker.onmessage = null
    slot.worker.onerror = null
    try {
      slot.worker.terminate()
    } catch {
      /* best-effort worker cleanup */
    }
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
  }

  cancelGeneration(kind: 'preview' | 'tile-fill' = 'preview'): void {
    this.activeGeneration += 1
    const rejectBatch = this.activeBatchReject
    this.activeBatchReject = undefined
    for (const slot of this.workers) {
      const pending = slot.pending
      if (pending) {
        clearTimeout(pending.timer)
        slot.pending = undefined
        slot.busy = false
        pending.reject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
      }
      try {
        slot.worker.postMessage({
          command: kind === 'tile-fill' ? 'cancel-tile-fill' : 'cancel-preview',
          channel: 'canvas',
          executionPolicy: this.policy,
        })
      } catch {
        /* ignore closed worker */
      }
    }
    rejectBatch?.(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
    if (!this.disposed && this.firstBatchCompletedRevision === this.documentRevision && this.rampOptions) {
      this.scheduleRamp()
    }
  }

  releaseRetainedDocument(): void {
    this.clearRampTimer()
    this.cancelGeneration('preview')
    this.clearRampTimer()
    this.firstBatchCompletedRevision = 0
    this.rampOptions = undefined
    this.rampStopped = false
    this.warmingDocument = undefined
    this.pendingSerialization = undefined
    this.documentSnapshot = undefined
    this.serializedDocument = undefined
    this.serializedLocalFonts = undefined
    for (const slot of this.workers) {
      slot.loadedRevision = 0
      try {
        slot.worker.postMessage({ command: 'release-retained-document' })
      } catch {
        /* ignore closed worker */
      }
    }
  }

  reset(error: Error): void {
    this.clearRampTimer()
    this.firstBatchCompletedRevision = 0
    this.rampOptions = undefined
    this.rampStopped = false
    this.warmingDocument = undefined
    this.pendingSerialization = undefined
    this.activeGeneration += 1
    const rejectBatch = this.activeBatchReject
    this.activeBatchReject = undefined
    const retired = this.workers
    this.workers = []
    this.documentSnapshot = undefined
    this.serializedDocument = undefined
    this.serializedLocalFonts = undefined
    for (const slot of retired) {
      if (slot.pending) {
        clearTimeout(slot.pending.timer)
        const pending = slot.pending
        slot.pending = undefined
        slot.busy = false
        pending.reject(error)
      }
      slot.worker.onmessage = null
      slot.worker.onerror = null
      try {
        slot.worker.terminate()
      } catch {
        /* ignore cleanup failure */
      }
    }
    rejectBatch?.(error)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.reset(new Error('渲染器已关闭'))
  }

  private serializeForWorkers(
    request: Pick<CpuTileBatchRequest, 'document' | 'serializeDocument' | 'resolveLocalFonts'>,
  ): Promise<{ serialized: string; localFonts: string | undefined }> {
    const pending = this.pendingSerialization
    if (pending && pending.document === request.document &&
        pending.serializeDocument === request.serializeDocument &&
        pending.resolveLocalFonts === request.resolveLocalFonts) return pending.promise
    const promise = (async () => {
      const serialized = await request.serializeDocument(request.document)
      const localFonts = request.resolveLocalFonts
        ? await request.resolveLocalFonts(serialized, request.document)
        : undefined
      return { serialized, localFonts }
    })()
    this.pendingSerialization = {
      document: request.document,
      serializeDocument: request.serializeDocument,
      resolveLocalFonts: request.resolveLocalFonts,
      promise,
    }
    const clear = () => {
      if (this.pendingSerialization?.promise === promise) this.pendingSerialization = undefined
    }
    promise.then(clear, clear)
    return promise
  }

  /** Warm the full host-capped pool in the background after the warm primary
   * worker already rendered the current document's first frame. No batch is
   * dispatched here; later multi-tile pans reuse the warmed workers. */
  async warmDocument(
    request: Omit<CpuTileBatchRequest, 'tiles' | 'progress' | 'signal' | 'cancelled'>,
  ): Promise<void> {
    if (this.disposed || this.activeBatchReject) return
    if (this.documentSnapshot === request.document && this.serializedDocument !== undefined) {
      if (this.workers.length > 0 || this.rampTimer !== undefined) return
    }
    if (this.warmingDocument === request.document) return
    const generation = this.activeGeneration
    this.warmingDocument = request.document
    try {
      if (request.document !== this.documentSnapshot || this.serializedDocument === undefined) {
        this.clearRampTimer()
        this.retireWarmupSlots()
        this.firstBatchCompletedRevision = 0
        const { serialized, localFonts } = await this.serializeForWorkers(request)
        if (this.warmingDocument !== request.document || this.activeBatchReject || !this.isGenerationCurrent(generation)) return
        if (this.documentSnapshot !== request.document || this.serializedDocument === undefined) {
          this.documentSnapshot = request.document
          this.documentRevision += 1
          this.serializedDocument = serialized
          this.serializedLocalFonts = localFonts
        }
      }
      if (this.warmingDocument !== request.document || this.activeBatchReject || !this.isGenerationCurrent(generation)) return
      this.firstBatchCompletedRevision = this.documentRevision
      this.rampOptions = { ...request.options }
      this.rampStopped = false
      this.scheduleRamp()
    } catch {
      // A failed speculative warmup must not cancel a foreground batch
      // or reset a more recent document. Retry only on a new request.
      if (this.warmingDocument === request.document && !this.activeBatchReject && this.isGenerationCurrent(generation)) {
        this.clearRampTimer()
        this.rampStopped = true
        this.rampOptions = undefined
      }
    } finally {
      if (this.warmingDocument === request.document) this.warmingDocument = undefined
    }
  }

  async renderTiles(request: CpuTileBatchRequest): Promise<KernelResult> {
    if (this.disposed) throw new Error('渲染器已关闭')
    if (request.tiles.length === 0 || request.tiles.length > MAX_TILES_PER_BATCH) {
      throw new Error('Invalid tile request')
    }
    const isCancelled = () => request.signal?.aborted === true || request.cancelled?.() === true
    if (isCancelled()) throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)

    // Supersede any prior in-flight CPU tile batch cleanly before starting the new generation.
    if (this.activeBatchReject) {
      this.cancelGeneration('tile-fill')
    }
    const generation = ++this.activeGeneration
    const isCurrent = () =>
      !this.disposed &&
      evaluateRenderGeneration(generation, this.activeGeneration) === 'current' &&
      !isCancelled()

    const started = performance.now()
    const documentChanged =
      request.document !== this.documentSnapshot || this.serializedDocument === undefined
    const coldStage = documentChanged || this.firstBatchCompletedRevision !== this.documentRevision
    const poolSize = Math.min(this.maxWorkers, request.tiles.length)
    const stagedPoolSize = Math.min(poolSize, COLD_START_CPU_TILE_WORKERS)
    if (coldStage) {
      // Cap cold/first-batch workers before overlap bootstrap with serialization.
      this.clearRampTimer()
      this.retireWarmupSlots()
      this.ensureWorkers(stagedPoolSize)
    }
    let serializeMs = 0
    if (documentChanged) {
      const serializeStart = performance.now()
      const { serialized, localFonts } = await this.serializeForWorkers(request)
      serializeMs = performance.now() - serializeStart
      if (!isCurrent()) throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
      if (this.documentSnapshot !== request.document || this.serializedDocument === undefined) {
        this.documentSnapshot = request.document
        this.documentRevision += 1
        this.serializedDocument = serialized
        this.serializedLocalFonts = localFonts
      }
    }

    const revision = this.documentRevision
    const serialized = this.serializedDocument
    const localFonts = this.serializedLocalFonts
    let firstBatchForRevision = coldStage
    let activeSlots: WorkerSlot[]
    if (!coldStage) {
      // Reuse only workers already warmed for this revision. Unloaded slots
      // stay out of the batch while background ramp warms them.
      const ready = this.workers.filter(
        slot => !slot.busy && !slot.pending && slot.loadedRevision === revision,
      )
      if (ready.length > 0) {
        activeSlots = ready.slice(0, poolSize)
      } else {
        // All warm slots were lost; fall back to a bounded cold stage.
        firstBatchForRevision = true
        this.clearRampTimer()
        this.retireWarmupSlots()
        this.ensureWorkers(stagedPoolSize)
        activeSlots = this.workers
          .filter(slot => !slot.busy && !slot.pending)
          .slice(0, stagedPoolSize)
      }
    } else {
      activeSlots = this.workers
        .filter(slot => !slot.busy && !slot.pending)
        .slice(0, stagedPoolSize)
      if (activeSlots.length === 0) {
        this.ensureWorkers(stagedPoolSize)
        activeSlots = this.workers
          .filter(slot => !slot.busy && !slot.pending)
          .slice(0, stagedPoolSize)
      }
    }
    if (activeSlots.length === 0) {
      throw new Error('No CPU tile workers available')
    }

    const tileStarted = performance.now()
    let nextTileIndex = 0
    let batchAbortCleanup: (() => void) | undefined

    const runTileOnSlot = (slot: WorkerSlot, tile: RasterTile): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        if (!isCurrent()) {
          reject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
          return
        }
        const id = this.nextRequestId++
        const needsDocument = slot.loadedRevision !== revision
        const timer = setTimeout(() => {
          if (slot.pending?.id !== id) return
          slot.pending = undefined
          slot.busy = false
          const timeoutError = new Error('画布瓦片预览超时，请重试')
          this.handleWorkerError(slot, timeoutError)
          reject(timeoutError)
        }, this.timeoutMs)
        slot.busy = true
        slot.pending = {
          id,
          generation,
          resolve,
          reject,
          timer,
          progress: request.progress,
          cancelled: () => !isCurrent(),
          revision,
        }
        try {
          slot.worker.postMessage({
            id,
            ...(needsDocument ? { document: serialized } : {}),
            ...(needsDocument && localFonts !== undefined ? { localFonts } : {}),
            baseDocumentRevision: slot.loadedRevision,
            documentRevision: revision,
            channel: 'canvas',
            options: {
              ...request.options,
              tileViewport: [tile],
            },
            png: false,
            backend: 'cpu',
            readback: false,
            executionPolicy: this.policy,
            documentMemoryBytes: this.documentMemoryBytes,
          })
        } catch (error) {
          clearTimeout(timer)
          slot.pending = undefined
          slot.busy = false
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })

    const batchPromise = new Promise<void>((resolve, reject) => {
      let settled = false
      const settleReject = (error: Error) => {
        if (settled) return
        settled = true
        if (this.activeBatchReject === settleReject) this.activeBatchReject = undefined
        reject(error)
      }
      const settleResolve = () => {
        if (settled) return
        settled = true
        if (this.activeBatchReject === settleReject) this.activeBatchReject = undefined
        resolve()
      }
      this.activeBatchReject = settleReject

      if (request.signal) {
        const onAbort = () => {
          this.cancelGeneration('preview')
          settleReject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
        }
        request.signal.addEventListener('abort', onAbort, { once: true })
        batchAbortCleanup = () => request.signal?.removeEventListener('abort', onAbort)
      }

      const pumpSlot = async (slot: WorkerSlot) => {
        while (!settled) {
          if (!isCurrent()) {
            settleReject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
            return
          }
          const tileIndex = nextTileIndex
          if (tileIndex >= request.tiles.length) return
          nextTileIndex += 1
          await runTileOnSlot(slot, request.tiles[tileIndex])
        }
      }

      Promise.all(activeSlots.map(slot => pumpSlot(slot))).then(
        () => {
          if (!isCurrent()) settleReject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
          else settleResolve()
        },
        (error) => {
          settleReject(error instanceof Error ? error : new Error(String(error)))
        },
      )
    })

    try {
      await batchPromise
    } catch (error) {
      if (
        !this.disposed &&
        !isCancelled() &&
        !(error instanceof Error && error.message === KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
      ) {
        // One failed/timed-out slot must not leave sibling workers consuming
        // CPU for a batch whose result is already discarded.
        this.cancelGeneration('tile-fill')
      }
      throw error
    } finally {
      batchAbortCleanup?.()
    }

    if (firstBatchForRevision) {
      this.rampStopped = false
      this.firstBatchCompletedRevision = revision
    }
    this.rampOptions = { ...request.options }
    // First batch pays only the staged worker count; ramp full host-capped
    // pool in the background for subsequent warm/pan batches.
    this.scheduleRamp()

    const finished = performance.now()
    return {
      backend: 'cpu',
      bytes: new Uint8Array(0),
      stats: { ...ZERO_STATS },
      milliseconds: finished - started,
      renderMs: finished - tileStarted,
      serializeMs,
      roundTripMs: finished - started,
      loadMs: 0,
      drawCalls: 0,
      triangles: 0,
      compileMs: 0,
      previewTiles: request.tiles.length,
      reason: 'cpu-tiles',
    }
  }
}
