// A render worker that announced GPU program construction and that its client
// gave up (a display that fell back to the CPU reference, a surface that
// closed, an import that was not adopted) is not ended at once, whoever asks
// and however the client closes. Its device may still be building programs:
// Dawn waits for every task a dropped device still has pending, on the thread
// that drops it, which in Chromium is the GPU process thread that also
// presents every frame. Ended at once, the CPU picture replacing that display
// could not appear until the rest of those builds (up to 82-90 s measured on a
// cold-start fallback on Windows). The worker is asked to finish its builds
// and end itself (its `quiesce` command); once it acknowledges quiescence (or
// hits the safety deadline) the worker is terminated and any held GPU permit is
// released.
export const RETIRED_WORKER_DEADLINE_MS = 180_000

export type RetiredWorkerHandle = {
  onmessage?: ((event: MessageEvent) => void) | null
  onerror?: ((event: ErrorEvent) => void) | null
  postMessage(message: unknown): void
  terminate(): void
}

export function retireWorker(
  worker: RetiredWorkerHandle,
  onSettled?: () => void,
  deadlineMs = RETIRED_WORKER_DEADLINE_MS,
): Promise<void> {
  let settled = false
  let resolve!: () => void
  const done = new Promise<void>(finished => { resolve = finished })
  let deadline: ReturnType<typeof setTimeout> | undefined
  const finish = () => {
    if (settled) return
    settled = true
    if (deadline !== undefined) clearTimeout(deadline)
    worker.onmessage = null
    worker.onerror = null
    try { worker.terminate() } catch {}
    onSettled?.()
    resolve()
  }
  worker.onmessage = (event: MessageEvent) => {
    if ((event.data as { quiesced?: boolean } | null)?.quiesced === true) finish()
  }
  worker.onerror = finish
  deadline = setTimeout(finish, deadlineMs)
  try {
    worker.postMessage({ command: 'quiesce' })
  } catch {
    finish()
  }
  return done
}
