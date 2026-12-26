import fs from 'node:fs'

// Launch-only GPU policy for the Chromium GPU process. A renderer cannot
// steer it: on Windows requestAdapter() ignores powerPreference, so the
// canvas WebGPU device follows whichever adapter the GPU process chose.
export const GPU_PREFERENCES = Object.freeze(['auto', 'integrated', 'discrete'])
export const LINUX_GPU_PRECHECK = Object.freeze(['auto', 'on', 'off'])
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
  const selected = parseGpuPreference(preference)
  return selected === undefined ? [] : [SWITCHES[selected]]
}

export function parseLinuxGpuPrecheck(value) {
  if (value === undefined || value === 'auto') return 'auto'
  if (typeof value !== 'string' || !LINUX_GPU_PRECHECK.includes(value)) {
    throw new TypeError('CORE_LINUX_GPU_PRECHECK must be auto, on or off')
  }
  return value
}

/** Fast (<1 ms) Linux kernel GPU device-node probe covering DRM/KMS (`/dev/dri/renderD*`,
 * `/dev/dri/card*`), WSL2 D3D12 paravirtualization (`/dev/dxg`), and proprietary NVIDIA
 * containers (`/dev/nvidiactl`, `/dev/nvidia0`). */
export function detectLinuxHardwareGpu({
  existsSync = fs.existsSync,
  readdirSync = fs.readdirSync,
  driDir = '/dev/dri',
  deviceNodes = ['/dev/dxg', '/dev/nvidiactl', '/dev/nvidia0'],
} = {}) {
  try {
    const entries = readdirSync(driDir)
    if (Array.isArray(entries) && entries.some(name => /^(?:renderD|card)[0-9]+$/.test(String(name)))) {
      return true
    }
  } catch {
    // Missing or unreadable /dev/dri falls through to alternative kernel nodes.
  }
  for (const node of deviceNodes) {
    try {
      if (existsSync(node)) return true
    } catch {
      // Unreadable device node is treated as absent.
    }
  }
  return false
}

/** Decide whether a Linux launch without any hardware GPU device nodes should
 * fast-route straight to exact CPU presentation (`cpuOnly = true`) instead of
 * waiting up to 30 seconds for Chromium / SwiftShader software WebGPU failure.
 * Under `auto`, activates only in real Electron runtime on Linux when no explicit
 * `CORE_GPU_PREFERENCE` (`integrated` / `discrete`) was requested. */
export function selectLinuxNoHardwareGpuFallback(
  value,
  {
    platform = process.platform,
    electronVersion = process.versions?.electron,
    gpuPreference = undefined,
    detectGpu = detectLinuxHardwareGpu,
  } = {},
) {
  const setting = parseLinuxGpuPrecheck(value)
  if (platform !== 'linux' || setting === 'off') return false
  if (setting === 'auto' && (!electronVersion || gpuPreference !== undefined)) return false
  return !detectGpu()
}

export const GPU_SHADER_CACHE_FEATURES = Object.freeze(['AggressiveShaderCacheLimits'])
export const GPU_SHADER_CACHE_LIMITS = Object.freeze(['auto', 'on', 'off'])
const WINDOWS_SHADER_CACHE_FEATURE = GPU_SHADER_CACHE_FEATURES[0]

/** Apply the opt-in Chromium program cache setting only to a Windows GPU launch.
 * Default (`auto` / unset / `off`) leaves Chromium's default shader cache limits
 * untouched on every platform; explicit `CORE_GPU_SHADER_CACHE_LIMITS=on` on a
 * Windows GPU launch enables `AggressiveShaderCacheLimits` while preserving
 * existing `enable-features` entries and respecting `disable-features`. */
export function applyWindowsShaderCacheFeatures(commandLine, value, { platform, cpuOnly }) {
  if (value !== undefined && (typeof value !== 'string' || !GPU_SHADER_CACHE_LIMITS.includes(value))) {
    throw new TypeError('CORE_GPU_SHADER_CACHE_LIMITS must be auto, on or off')
  }
  if (platform !== 'win32' || cpuOnly || value !== 'on') return
  const features = name => commandLine.getSwitchValue(name).split(',').map(entry => entry.trim()).filter(Boolean)
  const includesCacheFeature = entries => entries.some(entry => entry.split(/[<:]/, 1)[0] === WINDOWS_SHADER_CACHE_FEATURE)
  const enabled = features('enable-features')
  if (includesCacheFeature(enabled) || includesCacheFeature(features('disable-features'))) return
  commandLine.appendSwitch('enable-features', [...enabled, WINDOWS_SHADER_CACHE_FEATURE].join(','))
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

export const MAX_GPU_COLD_START_HOLD_MS = 180_000
// Windows spends 20-35 s on the first canvas programs of a cold cache even on
// a fast host and minutes on a slow one, while the exact CPU reference
// already shows the document. A worker that is still building therefore
// keeps its GPU attempt until this bound, and the budget above only bounds
// how long that worker may stay silent between its builds.
const WINDOWS_GPU_COLD_START_HOLD_MS = 120_000

export function parseGpuColdStartHoldMs(value) {
  if (value === 'off') return undefined
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw new TypeError(`CORE_GPU_COLD_START_HOLD_MS must be auto, off or a decimal integer from 1000 to ${MAX_GPU_COLD_START_HOLD_MS} ms`)
  const hold = Number(value)
  if (!Number.isSafeInteger(hold) || String(hold) !== value || hold < 1000 || hold > MAX_GPU_COLD_START_HOLD_MS)
    throw new TypeError(`CORE_GPU_COLD_START_HOLD_MS must be auto, off or a decimal integer from 1000 to ${MAX_GPU_COLD_START_HOLD_MS} ms`)
  return hold
}

/** Milliseconds a worker that announced GPU program construction may keep
 * its first GPU attempt while its builds are still in flight. Undefined
 * ends that attempt at the launch budget whatever the worker reports. */
export function selectGpuColdStartHoldMs(value, { platform, reference = false } = {}) {
  // An explicit value, including off, always wins over the platform default.
  const configured = value === undefined || value === 'auto' ? undefined : parseGpuColdStartHoldMs(value)
  if (configured !== undefined || value === 'off') return configured
  return platform === 'win32' && reference ? WINDOWS_GPU_COLD_START_HOLD_MS : undefined
}

// While the first GPU programs compile on Windows, an application canvas can
// show its exact CPU picture at once and let the GPU take over when its first
// frame is ready. The launch budget then only decides how long the GPU keeps
// trying; it changes when a picture appears, never which renderer draws a request.
export const GPU_COLD_START_REFERENCE = Object.freeze(['auto', 'on', 'off'])

export function parseGpuColdStartReference(value) {
  if (value === undefined || value === 'auto') return 'auto'
  if (typeof value !== 'string' || !GPU_COLD_START_REFERENCE.includes(value))
    throw new TypeError('CORE_GPU_COLD_START_REFERENCE must be auto, on or off')
  return value
}

/** Host-owned Windows launch policy (`CORE_GPU_COLD_START_REFERENCE`) allowing
 * Windows GPU launches to present an exact CPU reference first frame while
 * cold Dawn/DX12 pipelines finish compiling in the background, then hand over
 * seamlessly to GPU. Enabled by default (`auto`) on Windows GPU launches;
 * strictly disabled on non-win32 platforms and cpuOnly launches, and disabled
 * on Windows with `off`. */
export function selectGpuColdStartReference(value, { platform = process.platform, cpuOnly = false } = {}) {
  const setting = parseGpuColdStartReference(value)
  if (platform !== 'win32' || cpuOnly) return false
  return setting === 'on' || setting === 'auto'
}

// Windows translates WGSL through HLSL/DXC, which inlines every callee before
// folding pipeline constants and takes 6-154 s per cold compositor/shadow/solid
// program. Keep entry-point cloning, loop-compacted sampling, and post-first-frame
// shadow/analytic-solid deferral scoped strictly to Windows GPU launches so
// Metal/Vulkan hosts keep their unrolled shaders and eager first-frame batching.
export const GPU_COLD_START_PROGRAMS = Object.freeze(['auto', 'on', 'off'])

export function parseGpuColdStartPrograms(value) {
  if (value === undefined || value === 'auto') return 'auto'
  if (typeof value !== 'string' || !GPU_COLD_START_PROGRAMS.includes(value))
    throw new TypeError('CORE_GPU_COLD_START_PROGRAMS must be auto, on or off')
  return value
}

/** Host-owned Windows launch policy (`CORE_GPU_COLD_START_PROGRAMS`) enabling
 * WGSL compositor entry specialization, loop-compacted sampling, and
 * post-first-frame `shadow-over` / `analytic-solid` upgrades. Enabled by default
 * (`auto`) on Windows GPU launches; strictly disabled on non-win32 platforms and
 * cpuOnly launches, and disabled on Windows with `off`. */
export function selectGpuColdStartPrograms(value, { platform = process.platform, cpuOnly = false } = {}) {
  const setting = parseGpuColdStartPrograms(value)
  if (platform !== 'win32' || cpuOnly) return false
  return setting === 'on' || setting === 'auto'
}

// The native design-render bridge owns no CPU handoff while it waits, so its
// own request bound only decides when the host stops waiting and retires the
// sidecar. Windows compiles the first native programs for a minute or more on
// a cold cache (measured 74-155 s for the first program), so the former fixed
// two-minute bound could retire a frame that was still compiling. Windows
// hosts may raise or lower their request bound within limits.
export const MAX_NATIVE_RENDER_TIMEOUT_MS = 600_000
export const MIN_NATIVE_RENDER_TIMEOUT_MS = 10_000
export const DEFAULT_NATIVE_RENDER_TIMEOUT_MS = 120_000
const WINDOWS_NATIVE_RENDER_TIMEOUT_MS = 240_000

/** Strict decimal integer, no sign, no whitespace, no leading zero. */
export function parseNativeRenderTimeoutMs(value) {
  const message = `CORE_NATIVE_RENDER_TIMEOUT_MS must be auto or a decimal integer from ${MIN_NATIVE_RENDER_TIMEOUT_MS} to ${MAX_NATIVE_RENDER_TIMEOUT_MS} ms`
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw new TypeError(message)
  const budget = Number(value)
  if (!Number.isSafeInteger(budget) || String(budget) !== value || budget < MIN_NATIVE_RENDER_TIMEOUT_MS || budget > MAX_NATIVE_RENDER_TIMEOUT_MS)
    throw new TypeError(message)
  return budget
}

/** Request bound for one native serve-mode command. `auto` and an unset value
 * both select the host default; an invalid value fails closed instead of
 * silently falling back. */
export function selectNativeRenderTimeoutMs(value, { platform = process.platform } = {}) {
  const timeout = value === undefined || value === 'auto' ? WINDOWS_NATIVE_RENDER_TIMEOUT_MS : parseNativeRenderTimeoutMs(value)
  return platform === 'win32' ? timeout : DEFAULT_NATIVE_RENDER_TIMEOUT_MS
}
