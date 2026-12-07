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

// While the first GPU programs compile, an application canvas can show its
// exact CPU picture at once and let the GPU take over when its first frame is
// ready. The launch budget then only decides how long the GPU keeps trying;
// it changes when a picture appears, never which renderer draws a request.
export const GPU_COLD_START_REFERENCE = Object.freeze(['auto', 'on', 'off'])

export function parseGpuColdStartReference(value) {
  if (value === undefined || value === 'auto') return 'auto'
  if (typeof value !== 'string' || !GPU_COLD_START_REFERENCE.includes(value)) throw new TypeError('CORE_GPU_COLD_START_REFERENCE must be auto, on or off')
  return value
}

/** Whether an application canvas shows its exact CPU picture while its first
 * GPU programs compile. Enabled where it was measured (Windows) until the host
 * names a value for every platform. */
export function selectGpuColdStartReference(value, { platform } = {}) {
  const setting = parseGpuColdStartReference(value)
  return setting === 'on' || (setting === 'auto' && platform === 'win32')
}

// Windows translates WGSL through HLSL/DXC, which inlines every callee before
// folding pipeline constants and takes 6–154 s per cold compositor/shadow/solid
// program. Keep entry-point cloning, loop-compacted sampling, and first-frame
// shadow/analytic-solid deferral scoped to Windows unless explicitly requested,
// so Metal/Vulkan hosts keep their unrolled shaders and first-frame batching.
export const GPU_COLD_START_PROGRAMS = Object.freeze(['auto', 'on', 'off'])

export function parseGpuColdStartPrograms(value) {
  if (value === undefined || value === 'auto') return 'auto'
  if (typeof value !== 'string' || !GPU_COLD_START_PROGRAMS.includes(value)) throw new TypeError('CORE_GPU_COLD_START_PROGRAMS must be auto, on or off')
  return value
}

/** Whether the render worker uses the Windows cold-start program policy
 * (entry-point specialization, loop-compacted sampling, and post-first-frame
 * shadow-over / analytic-solid upgrades). Enabled on Windows by default. */
export function selectGpuColdStartPrograms(value, { platform } = {}) {
  const setting = parseGpuColdStartPrograms(value)
  return setting === 'on' || (setting === 'auto' && platform === 'win32')
}

// With Chromium's default cache limits no compiled WebGPU program larger than
// about 0.7 MB was kept on disk (Electron 44, Windows; measured on the canvas
// programs). This Chromium feature doubles the cache limits, so the heaviest
// programs are stored too. It changes where compiled programs are kept, never what they do.
export const GPU_SHADER_CACHE_FEATURES = Object.freeze(['AggressiveShaderCacheLimits'])
export const GPU_SHADER_CACHE_LIMITS = Object.freeze(['auto', 'on', 'off'])

export function parseGpuShaderCacheLimits(value) {
  if (value === undefined || value === 'auto') return 'auto'
  if (typeof value !== 'string' || !GPU_SHADER_CACHE_LIMITS.includes(value)) throw new TypeError('CORE_GPU_SHADER_CACHE_LIMITS must be auto, on or off')
  return value
}

/** Chromium features of the larger program cache. Enabled where it was
 * measured (Windows) until the host names a value for every platform. */
export function selectGpuShaderCacheFeatures(value, { platform } = {}) {
  const limits = parseGpuShaderCacheLimits(value)
  return limits === 'on' || (limits === 'auto' && platform === 'win32') ? [...GPU_SHADER_CACHE_FEATURES] : []
}

/** The value of one enable-features switch: the features already on the command
 * line, then the ones the host adds, each named once. */
export function mergedChromiumFeatures(current, added) {
  const features = typeof current === 'string' ? current.split(',').map(name => name.trim()).filter(Boolean) : []
  for (const name of added) if (!features.includes(name)) features.push(name)
  return features.join(',')
}
