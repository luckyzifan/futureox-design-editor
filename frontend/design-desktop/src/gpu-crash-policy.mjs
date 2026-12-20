/**
 * Bounded, content-free GPU child-process crash tracker owned by the Electron
 * main process.
 *
 * Counts abnormal Chromium GPU-process exits within a sliding time window and
 * latches `gpuDisabled = true` once the threshold is reached. The latch is
 * strictly monotonic (host-owned narrowing policy: never widens GPU access) and
 * emits only numeric/boolean fields — never paths, error text, or document data.
 */

const EXIT_REASONS = [
  'clean-exit',
  'abnormal-exit',
  'killed',
  'crashed',
  'oom',
  'launch-failed',
  'integrity-failure',
  'memory-eviction',
]

export const DEFAULT_GPU_CRASH_WINDOW_MS = 60_000
export const DEFAULT_GPU_CRASH_THRESHOLD = 3

export function gpuExitReasonCode(reason) {
  return EXIT_REASONS.indexOf(reason) + 1
}

export function createGpuCrashTracker(options = {}) {
  const windowMs = Number.isFinite(options.windowMs) && options.windowMs > 0
    ? options.windowMs
    : DEFAULT_GPU_CRASH_WINDOW_MS
  const threshold = Number.isSafeInteger(options.threshold) && options.threshold > 0
    ? options.threshold
    : DEFAULT_GPU_CRASH_THRESHOLD
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  const timestamps = []
  let gpuDisabled = false

  return {
    record(reason, shuttingDown = false) {
      const reasonCode = gpuExitReasonCode(reason)
      if (shuttingDown || reason === 'clean-exit') {
        return { reasonCode, crashCount: timestamps.length, gpuDisabled }
      }
      const ts = now()
      while (timestamps.length > 0 && ts - timestamps[0] > windowMs) {
        timestamps.shift()
      }
      timestamps.push(ts)
      // Bound array growth even if threshold is large or events arrive in bursts.
      if (timestamps.length > threshold * 2) {
        timestamps.splice(0, timestamps.length - threshold * 2)
      }
      if (timestamps.length >= threshold) {
        gpuDisabled = true
      }
      return { reasonCode, crashCount: timestamps.length, gpuDisabled }
    },
    isGpuDisabled() {
      return gpuDisabled
    },
    snapshot() {
      return { crashCount: timestamps.length, gpuDisabled }
    },
  }
}
