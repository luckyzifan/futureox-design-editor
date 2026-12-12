import type { Point } from '../model'

/** Minimal Worker surface owned by this client; tests supply doubles. */
export type GeometryWorkerLike = {
  onmessage: ((event: { data?: unknown }) => void) | null
  onerror: ((event: { message?: string }) => void) | null
  postMessage(value: unknown): void
  terminate(): void
}

const TIMEOUT_MESSAGE = '几何运算超时，原图层已保留'
const WORKER_FAILURE_MESSAGE = '几何运算后台线程异常'

const defaultCreateWorker = (): GeometryWorkerLike =>
  new Worker(new URL('./geometry-worker.ts', import.meta.url), { type: 'module' }) as unknown as GeometryWorkerLike

type ActiveJob = {
  resolve(value: Point[][][]): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

/** One resident geometry worker per owner. Successful jobs keep the compiled
 * kernel realm warm; cancellation, timeout or failure terminates the worker so
 * an interruptible WASM call cannot outlive its job, and the next job starts a
 * fresh realm. The 15s budget and rejection messages are unchanged. */
export class ResidentGeometryWorker {
  private readonly createWorker: () => GeometryWorkerLike
  private readonly timeoutMs: number
  private readonly cancelled: () => Error
  private worker?: GeometryWorkerLike
  private active?: ActiveJob
  private disposed = false

  constructor(
    cancelled: () => Error,
    options: { createWorker?: () => GeometryWorkerLike; timeoutMs?: number } = {},
  ) {
    this.cancelled = cancelled
    this.createWorker = options.createWorker ?? defaultCreateWorker
    this.timeoutMs = options.timeoutMs ?? 15_000
  }

  get inFlight() { return this.active !== undefined }

  run(payload: unknown): Promise<Point[][][]> {
    if (this.disposed) return Promise.reject(this.cancelled())
    // A newer request supersedes an active one; an idle worker stays warm.
    this.supersedeActive()
    const worker = this.ensureWorker()
    return new Promise<Point[][][]>((resolve, reject) => {
      const job: ActiveJob = { resolve, reject, timer: undefined as unknown as ReturnType<typeof setTimeout> }
      job.timer = setTimeout(() => this.fail(job, new Error(TIMEOUT_MESSAGE)), this.timeoutMs)
      this.active = job
      try {
        worker.postMessage(payload)
      } catch (error) {
        this.fail(job, error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  /** Rejects an in-flight job with the owner's cancellation error and releases
   * the worker. Idle residents are released too so disposal cannot leak one. */
  cancel() {
    this.supersedeActive()
    this.terminate()
  }

  dispose() {
    this.disposed = true
    this.cancel()
  }

  private ensureWorker() {
    if (this.worker) return this.worker
    const worker = this.createWorker()
    // Handlers are owned by this exact worker instance: after termination (or a
    // replacement), a captured stale callback can never settle a newer job.
    worker.onmessage = event => {
      if (this.worker !== worker) return
      const job = this.active
      if (!job) return
      const data = (event?.data ?? {}) as { results?: Point[][][]; error?: unknown }
      if (data.error) this.fail(job, new Error(String(data.error)))
      else this.succeed(job, data.results as Point[][][])
    }
    worker.onerror = event => {
      if (this.worker !== worker) return
      const job = this.active
      if (!job) return
      this.fail(job, new Error(event?.message || WORKER_FAILURE_MESSAGE))
    }
    this.worker = worker
    return worker
  }

  private supersedeActive() {
    const job = this.active
    if (!job) return
    this.active = undefined
    clearTimeout(job.timer)
    // An active job always owns the current worker; a late reply cannot land.
    this.terminate()
    job.reject(this.cancelled())
  }

  private succeed(job: ActiveJob, value: Point[][][]) {
    if (this.active !== job) return
    this.active = undefined
    clearTimeout(job.timer)
    // The worker stays resident; handlers remain but ignore messages with no job.
    job.resolve(value)
  }

  private fail(job: ActiveJob, error: Error) {
    if (this.active !== job) return
    this.active = undefined
    clearTimeout(job.timer)
    this.terminate()
    job.reject(error)
  }

  private terminate() {
    const worker = this.worker
    this.worker = undefined
    if (!worker) return
    worker.onmessage = null
    worker.onerror = null
    worker.terminate()
  }
}