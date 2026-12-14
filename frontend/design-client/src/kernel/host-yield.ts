/** Yield one host macrotask between optional work batches.
 *
 * Chromium clamps nested setTimeout(0) to 4 ms, which on Windows caps the
 * optional prefetch handoff near 250 tiles/s. A MessageChannel message is an
 * ordinary task: it keeps the await order (each call resumes strictly later
 * than the current task) without touching timer resolution. `scheduler.yield`
 * is preferred where the host exposes it. Cancellation stays with the caller:
 * the promise always settles and the awaiting loop re-checks liveness after
 * resuming, exactly like the previous timer-based yield. */
type YieldScheduler = { yield?: () => Promise<unknown> }

let channel: MessageChannel | undefined
let pending: Array<() => void> = []

function channelYield(): Promise<void> {
  if (typeof MessageChannel !== 'function') {
    return new Promise<void>(resolve => { setTimeout(resolve, 0) })
  }
  if (!channel) {
    channel = new MessageChannel()
    channel.port1.onmessage = () => {
      const batch = pending
      pending = []
      for (const resolve of batch) resolve()
    }
  }
  const current = channel
  return new Promise<void>(resolve => {
    pending.push(resolve)
    if (pending.length === 1) current.port2.postMessage(0)
  })
}

/** Schedule a cancellable next-macrotask callback via `MessageChannel` (zero
 * Windows 4–15.6 ms timer floor), falling back to `setTimeout(..., 0)` only
 * when `MessageChannel` is unavailable. */
export function scheduleImmediateHostTask(callback: () => void): () => void {
  if (typeof MessageChannel !== 'function') {
    const timer = setTimeout(callback, 0)
    return () => clearTimeout(timer)
  }
  let cancelled = false
  void channelYield().then(() => {
    if (!cancelled) callback()
  })
  return () => { cancelled = true }
}

export function yieldToHost(): Promise<void> {
  const scheduler = (globalThis as unknown as { scheduler?: YieldScheduler }).scheduler
  if (typeof scheduler?.yield === 'function') {
    try {
      return Promise.resolve(scheduler.yield()).then(() => undefined, () => channelYield())
    } catch {
      /* A throwing scheduler falls back to the task channel below. */
    }
  }
  return channelYield()
}