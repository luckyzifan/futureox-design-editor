// Windows logoff/shutdown does not run the ordinary quit handshake. Electron
// emits a cancellable `query-session-end` first and a non-cancellable
// `session-end` afterwards, which allows only a few seconds before the process
// is taken down. The host therefore refuses the first query once, puts the
// durable state on disk without waiting for another event-loop turn, and then
// lets its own bounded shutdown finish and quit itself.

/**
 * Returns whether the query was refused (and therefore whether the caller now
 * owns the exit). `flush` must be synchronous: anything that only resolves on a
 * later tick can be lost. A failing flush still quits, because a refused logoff
 * that never completes would block the user's shutdown.
 */
export function handleQuerySessionEnd(event, {
  platform = process.platform,
  shutdownComplete = false,
  alreadyRefused = false,
  flush,
  quitAfterFlush,
  warn = () => {},
} = {}) {
  if (platform !== 'win32' || shutdownComplete || alreadyRefused) return false
  if (typeof event?.preventDefault !== 'function') return false
  event.preventDefault()
  try {
    flush()
  } catch (error) {
    warn(error)
  }
  quitAfterFlush()
  return true
}
