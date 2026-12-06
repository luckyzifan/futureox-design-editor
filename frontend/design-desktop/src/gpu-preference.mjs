// Launch-only GPU policy for the Chromium GPU process. A renderer cannot
// steer it: on Windows requestAdapter() ignores powerPreference, so the
// canvas WebGPU device follows whichever adapter the GPU process chose.
export const GPU_PREFERENCES = Object.freeze(['auto', 'integrated', 'discrete'])
const SWITCHES = Object.freeze({ integrated: 'force_low_power_gpu', discrete: 'force_high_performance_gpu' })

export function parseGpuPreference(value) {
  if (value === undefined || value === 'auto') return undefined
  if (typeof value !== 'string' || !GPU_PREFERENCES.includes(value)) throw new TypeError('CORE_GPU_PREFERENCE must be auto, integrated or discrete')
  return value
}

// Every platform keeps Chromium's own adapter choice until the host names one.
// A discrete adapter renders faster but compiles this product's canvas programs
// slower on a cold cache and draws more power, so it is never the default.
export function selectGpuPreference(value) {
  return parseGpuPreference(value)
}

export function gpuPreferenceSwitches(preference) {
  if (preference === undefined || preference === 'auto') return []
  return [SWITCHES[preference]]
}

export const MAX_GPU_COLD_START_FALLBACK_MS = 29000
// Windows compiles the first canvas programs for a minute or more on a cold
// cache. Waiting for the ordinary 30-second silence bound before the exact CPU
// canvas takes over only delays the first frame.
const WINDOWS_GPU_COLD_START_FALLBACK_MS = 8000

export function parseGpuColdStartFallbackMs(value) {
  if (value === 'off') return undefined
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw new TypeError(`CORE_GPU_COLD_START_FALLBACK_MS must be auto, off or a decimal integer from 1000 to ${MAX_GPU_COLD_START_FALLBACK_MS} ms`)
  const budget = Number(value)
  if (!Number.isSafeInteger(budget) || String(budget) !== value || budget < 1000 || budget > MAX_GPU_COLD_START_FALLBACK_MS)
    throw new TypeError(`CORE_GPU_COLD_START_FALLBACK_MS must be auto, off or a decimal integer from 1000 to ${MAX_GPU_COLD_START_FALLBACK_MS} ms`)
  return budget
}

/** Milliseconds a first GPU program set may compile before the canvas falls
 * back to exact CPU presentation. Undefined keeps the ordinary silence bound. */
export function selectGpuColdStartFallbackMs(value, { platform } = {}) {
  // An explicit value, including off, always wins over the platform default.
  const configured = value === undefined || value === 'auto' ? undefined : parseGpuColdStartFallbackMs(value)
  if (configured !== undefined || value === 'off') return configured
  return platform === 'win32' ? WINDOWS_GPU_COLD_START_FALLBACK_MS : undefined
}

// The native design-render bridge is a separate route from the canvas worker
// budget above: it owns no CPU handoff while it waits, so its timeout only
// decides when the host stops waiting and kills the sidecar. Windows compiles
// the first native programs for a minute or more on a cold cache (measured
// 74-155 s for the first program), so the ordinary two-minute request bound
// can kill a frame that is still compiling.
export const MAX_NATIVE_RENDER_TIMEOUT_MS = 600_000
export const MIN_NATIVE_RENDER_TIMEOUT_MS = 10_000
export const DEFAULT_NATIVE_RENDER_TIMEOUT_MS = 120_000
const WINDOWS_NATIVE_RENDER_TIMEOUT_MS = 240_000

export function parseNativeRenderTimeoutMs(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value))
    throw new TypeError(`CORE_NATIVE_RENDER_TIMEOUT_MS must be auto or a decimal integer from ${MIN_NATIVE_RENDER_TIMEOUT_MS} to ${MAX_NATIVE_RENDER_TIMEOUT_MS} ms`)
  const budget = Number(value)
  if (!Number.isSafeInteger(budget) || String(budget) !== value || budget < MIN_NATIVE_RENDER_TIMEOUT_MS || budget > MAX_NATIVE_RENDER_TIMEOUT_MS)
    throw new TypeError(`CORE_NATIVE_RENDER_TIMEOUT_MS must be auto or a decimal integer from ${MIN_NATIVE_RENDER_TIMEOUT_MS} to ${MAX_NATIVE_RENDER_TIMEOUT_MS} ms`)
  return budget
}

/** Request bound for one native serve-mode command. Undefined keeps the
 * bridge's own default; an explicit value wins on every platform. */
export function selectNativeRenderTimeoutMs(value, { platform } = {}) {
  if (value === undefined || value === 'auto') return platform === 'win32' ? WINDOWS_NATIVE_RENDER_TIMEOUT_MS : undefined
  return parseNativeRenderTimeoutMs(value)
}
