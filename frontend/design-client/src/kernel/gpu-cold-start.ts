/** Ordinary preview silence bound. A preview whose worker stays silent this
 * long is reset, which hands an application surface to exact CPU presentation. */
export const PREVIEW_SILENCE_MS = 30000
export const MIN_GPU_COLD_START_FALLBACK_MS = 1000
export const MAX_GPU_COLD_START_FALLBACK_MS = 29000
export const DEFAULT_RETIRED_WORKER_QUIESCE_MS = 5000

/** The budget is launch policy. Only the immutable preload bridge supplies it;
 * a malformed value keeps the ordinary silence bound, and neither storage nor
 * a render request can set one. */
export function gpuColdStartFallbackMs(host: { gpuColdStartFallbackMs?: unknown } | undefined): number | undefined {
  const value = host?.gpuColdStartFallbackMs
  return typeof value === 'number' && Number.isSafeInteger(value) &&
    value >= MIN_GPU_COLD_START_FALLBACK_MS && value <= MAX_GPU_COLD_START_FALLBACK_MS ? value : undefined
}

/** Host-owned opt-in switch (Windows only) permitting exact CPU first-frame
 * presentation while cold GPU programs finish compiling. Strict boolean only. */
export function gpuColdStartReferenceEnabled(host: { gpuColdStartReference?: unknown } | undefined): boolean {
  return host?.gpuColdStartReference === true
}

/** Host-owned opt-in switch (Windows only) permitting deferred compilation of
 * optional secondary pipelines after the first frame presents. */
export function gpuColdStartProgramsEnabled(host: { gpuColdStartPrograms?: unknown } | undefined): boolean {
  return host?.gpuColdStartPrograms === true
}

/** Silence bound for one preview. Windows compiles this product's canvas
 * programs for a minute or more on a cold cache, so a preview whose worker has
 * announced GPU program construction waits only for the launch budget. The
 * first compiled region, submitted work or tile proves the programs exist and
 * restores the ordinary bound; pixels are never produced differently. */
export function previewSilenceMs(pending: { gpuBuild?: number }, coldStartFallbackMs: number | undefined): number {
  return coldStartFallbackMs !== undefined && pending.gpuBuild !== undefined ? coldStartFallbackMs : PREVIEW_SILENCE_MS
}

export type QuiesceableWorker = {
  onmessage: ((event: MessageEvent) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  postMessage(message: unknown): void
  terminate(): void
}

/** Graceful worker retirement for cold-start GPU timeouts: detaches handlers,
 * instructs the worker to stop starting new GPU work via `{ command: 'quiesce' }`,
 * and bounds lifetime with a hard `terminate()` deadline so Dawn background
 * shader compiles do not stall the Chromium GPU thread on immediate termination. */
export class RetiredWorkerQuiesce {
  private readonly retiring = new Map<QuiesceableWorker, ReturnType<typeof setTimeout>>()
  constructor(private readonly graceMs = DEFAULT_RETIRED_WORKER_QUIESCE_MS) {}

  get size(): number {
    return this.retiring.size
  }

  retire(worker: QuiesceableWorker, immediate = false): void {
    const existing = this.retiring.get(worker)
    if (existing !== undefined) {
      clearTimeout(existing)
      this.retiring.delete(worker)
    }
    worker.onmessage = null
    worker.onerror = null
    if (immediate) {
      worker.terminate()
      return
    }
    const finish = () => {
      const timer = this.retiring.get(worker)
      if (timer !== undefined) {
        clearTimeout(timer)
        this.retiring.delete(worker)
      }
      worker.onmessage = null
      worker.onerror = null
      try { worker.terminate() } catch {}
    }
    worker.onmessage = (event: MessageEvent) => {
      if ((event.data as { quiesced?: boolean } | null)?.quiesced === true) finish()
    }
    worker.onerror = finish
    const timer = setTimeout(finish, this.graceMs)
    this.retiring.set(worker, timer)
    try {
      worker.postMessage({ command: 'quiesce' })
    } catch {
      finish()
    }
  }

  disposeAll(): void {
    for (const [worker, timer] of [...this.retiring.entries()]) {
      clearTimeout(timer)
      this.retiring.delete(worker)
      worker.onmessage = null
      worker.onerror = null
      try { worker.terminate() } catch {}
    }
  }
}
