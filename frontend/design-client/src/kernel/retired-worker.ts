// A render worker that announced GPU program construction and that its client
// gave up (a display that fell back to the CPU reference, a surface that
// closed, an import that was not adopted) is not ended at once, whoever asks
// and however the client closes. Its device may still be building programs:
// Dawn waits for every task a dropped device still has pending, on the thread
// that drops it, which in Chromium is the GPU process thread that also
// presents every frame. Ended at once, the CPU picture replacing that display
// could not appear until the rest of those builds (up to 31 s measured after a
// cold-start fallback on Windows). The worker is asked to finish its builds
// and end itself (its `quiesce` command); the deadline ends a worker that
// never settles, and one that already ended no differently.
const RETIRED_WORKER_DEADLINE_MS = 180_000

export function retireWorker(worker: Worker): void {
  const deadline = setTimeout(() => worker.terminate(), RETIRED_WORKER_DEADLINE_MS)
  try { worker.postMessage({ command: 'quiesce' }) }
  catch { clearTimeout(deadline); worker.terminate() }
}
