'use strict'
// Content-free Chromium GPU diagnostics for the desktop host.
//
// `--desktop-gpu-probe` prints the GPU process Chromium actually launched with
// this launch's switches: `app.getGPUFeatureStatus()` and the adapter numbers
// from `app.getGPUInfo('complete')` (`basic` never marks an adapter active). The report carries enumerated feature states,
// adapter numbers and the host's own switch names only — never a document or
// node identifier, path, payload, driver string or raw error text — and it is
// bounded so a wedged GPU process cannot flood the terminal.
//
// Chromium's feature status is only meaningful after its `gpu-info-update`
// event. Before that publication `app.getGPUFeatureStatus()` returns the
// pre-collection default — everything `disabled_software` — which would
// misreport a working GPU as software, so callers wait for that event.
//
// The probe is a diagnostic: it selects no renderer, changes no policy and
// never widens an execution budget.
export const GPU_PROBE_FLAG = '--desktop-gpu-probe'
export const GPU_PROBE_PREFIX = 'DESKTOP_GPU_PROBE '
export const GPU_PROBE_SUMMARY_PREFIX = 'DESKTOP_GPU '
export const GPU_PROBE_TIMEOUT_MS = 10_000
export const MAX_GPU_PROBE_BYTES = 4096
const FEATURE_NAME = /^[a-z0-9_]{1,48}$/
const SWITCH_NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/
// content/public/common/gpu_feature_status.h, including the "off" states a
// blocklisted or disabled GPU process reports.
const FEATURE_STATE = /^(enabled|disabled|unavailable)(_[a-z0-9_]{1,32})?$/
const MAX_FEATURES = 32
const MAX_DEVICES = 4
const MAX_SWITCHES = 16
const ACCELERATED_STATES = new Set(['enabled', 'enabled_readback', 'enabled_force', 'enabled_on', 'enabled_force_on'])

/** The switches a diagnostic may report. */
export const GPU_SWITCHES = Object.freeze([
  'disable-gpu',
  'disable-software-rasterizer',
  'force_high_performance_gpu',
  'force_low_power_gpu',
])

export function gpuProbeRequested(argv) {
  return Array.isArray(argv) && argv.includes(GPU_PROBE_FLAG)
}

/** Resolves true once Chromium has published collected GPU info. Resolves
 * false on timeout after removing its listener, so a wedged GPU process still
 * produces a bounded report. Must be registered before the event fires. */
export function waitForGpuInfoUpdate(appLike, timeoutMs) {
  return new Promise(resolve => {
    let timer
    const onUpdate = () => {
      clearTimeout(timer)
      resolve(true)
    }
    appLike.once('gpu-info-update', onUpdate)
    timer = setTimeout(() => {
      appLike.removeListener('gpu-info-update', onUpdate)
      resolve(false)
    }, timeoutMs)
    timer.unref?.()
  })
}

/** Chromium feature states only. Unknown keys and malformed values are
 * dropped instead of forwarded: a diagnostic never echoes driver text. */
export function sanitizeGpuFeatureStatus(status) {
  const features = {}
  if (!status || typeof status !== 'object' || Array.isArray(status)) return features
  for (const name of Object.keys(status).sort().slice(0, MAX_FEATURES)) {
    const value = status[name]
    if (FEATURE_NAME.test(name) && typeof value === 'string' && FEATURE_STATE.test(value)) features[name] = value
  }
  return features
}

/** `active` requires a hardware composite. `software` means Chromium fell
 * back to SwiftShader, so the canvas worker must not expect a GPU adapter on
 * this launch. `disabled` is the host's own strict CPU policy, never inferred. */
export function hardwareAcceleration(features, { cpuOnly = false } = {}) {
  if (cpuOnly) return 'disabled'
  const compositing = features?.gpu_compositing
  if (typeof compositing !== 'string') return 'unknown'
  if (ACCELERATED_STATES.has(compositing)) return 'active'
  if (compositing.endsWith('_software')) return 'software'
  return 'unavailable'
}

function safeAdapterId(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff ? value : 0
}

/** `app.getGPUInfo('complete')` device facts reduced to bounded numbers. */
export function sanitizeGpuDevices(info) {
  const devices = info && typeof info === 'object' && Array.isArray(info.gpuDevice) ? info.gpuDevice : []
  return devices.slice(0, MAX_DEVICES).map(device => ({
    active: device?.active === true,
    vendorId: safeAdapterId(device?.vendorId),
    deviceId: safeAdapterId(device?.deviceId),
  }))
}

export function hostGpuSwitches({ cpuOnly = false, preference } = {}) {
  // Mirror the switches the host appended before readiness. `commandLine`
  // only reports process argv, so reading it would under-report the host's own
  // launch policy; these are the host's decisions, not an inference.
  if (cpuOnly) return ['disable-gpu', 'disable-software-rasterizer']
  if (preference === 'discrete') return ['force_high_performance_gpu']
  if (preference === 'integrated') return ['force_low_power_gpu']
  return []
}

export function summarizeGpuProbe({ featureStatus, info, platform, cpuOnly = false, switches = [] } = {}) {
  const features = sanitizeGpuFeatureStatus(featureStatus)
  return {
    platform: platform === 'win32' || platform === 'darwin' || platform === 'linux' ? platform : 'other',
    cpuOnly: cpuOnly === true,
    hardwareAcceleration: hardwareAcceleration(features, { cpuOnly }),
    features,
    devices: sanitizeGpuDevices(info),
    switches: Array.isArray(switches)
      ? switches.filter(name => typeof name === 'string' && SWITCH_NAME.test(name)).slice(0, MAX_SWITCHES)
      : [],
  }
}

/** One bounded JSON line plus one human line. Throws instead of truncating:
 * a report over its budget is a broken probe, not something to trim. */
export function formatGpuProbe(report) {
  const line = GPU_PROBE_PREFIX + JSON.stringify(report)
  if (Buffer.byteLength(line) > MAX_GPU_PROBE_BYTES) throw new Error('GPU probe report exceeds its diagnostic budget')
  const features = report?.features || {}
  const state = name => `${name}=${typeof features[name] === 'string' ? features[name] : 'unreported'}`
  const devices = Array.isArray(report?.devices) ? report.devices.length : 0
  return [
    line,
    `${GPU_PROBE_SUMMARY_PREFIX}${report?.hardwareAcceleration ?? 'unknown'} ${state('gpu_compositing')} ${state('webgl')} ${state('webgl2')} devices=${devices}`,
  ]
}