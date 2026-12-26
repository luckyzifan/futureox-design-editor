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
  const { windowMs = DEFAULT_GPU_CRASH_WINDOW_MS, threshold = DEFAULT_GPU_CRASH_THRESHOLD } = options
  if (!Number.isSafeInteger(windowMs) || windowMs <= 0 || !Number.isSafeInteger(threshold) || threshold <= 0)
    throw new TypeError('Invalid GPU crash policy')
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  const timestamps = []
  let gpuDisabled = false

  function expire() {
    const ts = now()
    while (timestamps.length && ts - timestamps[0] > windowMs) timestamps.shift()
    return ts
  }

  return {
    record(reason, shuttingDown = false) {
      const ts = expire()
      const reasonCode = gpuExitReasonCode(reason)
      if (shuttingDown || reason === 'clean-exit') {
        return { reasonCode, crashCount: timestamps.length, gpuDisabled }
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
      expire()
      return { crashCount: timestamps.length, gpuDisabled }
    },
  }
}
