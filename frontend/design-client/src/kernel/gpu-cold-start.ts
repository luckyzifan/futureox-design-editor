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

/** Launch policy. Only the immutable preload bridge supplies it: an application
 * canvas may show its exact CPU picture while its first GPU programs compile,
 * and the GPU takes over when its first frame is ready. A malformed value
 * keeps the GPU as the only display; neither storage nor a document nor a
 * render request can allow it, and it never selects the renderer of a
 * request. */
export function gpuColdStartReference(host: { gpuColdStartReference?: unknown } | undefined): boolean {
  return host?.gpuColdStartReference === true
}

/** Launch policy. Only the immutable preload bridge supplies it: the render
 * worker specializes compositor entries, compacts multi-call sampling loops for
 * the HLSL/DXC translator, and lets the first displayed frame run ahead of
 * `exactShadowOver` and `analyticSolidFragment`. Off on macOS/Linux/Web. */
export function gpuColdStartPrograms(host: { gpuColdStartPrograms?: unknown } | undefined): boolean {
  return host?.gpuColdStartPrograms === true
}

export const gpuColdStartReferenceEnabled = gpuColdStartReference
export const gpuColdStartProgramsEnabled = gpuColdStartPrograms

export const MIN_GPU_COLD_START_HOLD_MS = 1000
export const MAX_GPU_COLD_START_HOLD_MS = 180_000

/** Launch policy. Only the immutable preload bridge supplies it: a preview
 * whose worker announced GPU program construction and still has builds in
 * flight may wait for its first GPU frame until this bound, the exact CPU
 * reference displaying meanwhile. A malformed value keeps the launch budget
 * as the only bound; neither storage nor a document nor a render request can
 * set one, and it never selects the renderer of a request. */
export function gpuColdStartHoldMs(host: { gpuColdStartHoldMs?: unknown } | undefined): number | undefined {
  const value = host?.gpuColdStartHoldMs
  return typeof value === 'number' && Number.isSafeInteger(value) &&
    value >= MIN_GPU_COLD_START_HOLD_MS && value <= MAX_GPU_COLD_START_HOLD_MS ? value : undefined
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
  private readonly retiring = new Map<QuiesceableWorker, { done: Promise<void>; finish: () => void }>()
  constructor(private readonly graceMs = DEFAULT_RETIRED_WORKER_QUIESCE_MS) {}

  get size(): number {
    return this.retiring.size
  }

  retire(worker: QuiesceableWorker, immediate = false): Promise<void> {
    const existing = this.retiring.get(worker)
    if (existing) {
      if (immediate) existing.finish()
      return existing.done
    }
    worker.onmessage = null
    worker.onerror = null
    if (immediate) {
      worker.terminate()
      return Promise.resolve()
    }
    let resolve!: () => void
    const done = new Promise<void>(finished => { resolve = finished })
    const finish = () => {
      if (this.retiring.get(worker)?.done !== done) return
      clearTimeout(timer)
      this.retiring.delete(worker)
      worker.onmessage = null
      worker.onerror = null
      try { worker.terminate() } catch {}
      resolve()
    }
    worker.onmessage = (event: MessageEvent) => {
      if ((event.data as { quiesced?: boolean } | null)?.quiesced === true) finish()
    }
    worker.onerror = finish
    const timer = setTimeout(finish, this.graceMs)
    this.retiring.set(worker, { done, finish })
    try {
      worker.postMessage({ command: 'quiesce' })
    } catch {
      finish()
    }
    return done
  }

  disposeAll(): void {
    for (const retirement of this.retiring.values()) retirement.finish()
  }
}
