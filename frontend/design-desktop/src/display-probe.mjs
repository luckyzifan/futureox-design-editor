// Trusted host display capability probe (issue #2237).
//
// Electron's `screen.getPrimaryDisplay()` exposes only a color space and bit
// depth. On Windows the advanced-color (HDR) state, the SDR white point, and the
// ICC profile actually in use require DisplayConfig and GDI, which live in the
// `design-display-probe` Rust binary because the kernel/backend crates forbid
// unsafe code. The host runs that binary once at startup with a short timeout
// and forwards only bounded, content-free fields to the sandboxed preload.
//
// Fail-closed rules:
//   * macOS/Linux never spawn the probe and never forward a field;
//   * a missing binary, non-zero exit, oversize output, malformed JSON, unknown
//     schema, or out-of-range value is "the host made no statement";
//   * the report is a zero-content capability snapshot; no profile path, device
//     path, or monitor name is parsed or retained.
import { spawnSync } from 'node:child_process'
import path from 'node:path'

/** The probe is a launch optimization, never a gate: one bounded run only. */
export const DISPLAY_PROBE_TIMEOUT_MS = 1500
/** Bounded stdout: the report is a few hundred bytes. */
export const DISPLAY_PROBE_MAX_OUTPUT_BYTES = 64 * 1024
const PROBE_SCHEMA = 1
const SHA256_HEX = /^[0-9a-f]{64}$/

export function displayProbeBinary(resourcesRoot, platform = process.platform) {
  return path.join(resourcesRoot, 'bin', `design-display-probe${platform === 'win32' ? '.exe' : ''}`)
}

function validBitsPerChannel(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 64 ? value : undefined
}

function validSdrWhiteNits(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 100000 ? value : undefined
}

/** Validate one already-parsed report into the zero-content capability the
 * renderer may receive. Anything unexpected is dropped, not repaired. */
export function displayProbeReport(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  if (value.schema !== PROBE_SCHEMA || value.supported !== true) return undefined
  const capability = {}
  if (value.hdrSupported === true || value.hdrSupported === false) capability.hdrSupported = value.hdrSupported
  if (value.hdrEnabled === true || value.hdrEnabled === false) capability.hdrEnabled = value.hdrEnabled
  const bits = validBitsPerChannel(value.bitsPerChannel)
  if (bits !== undefined) capability.bitsPerChannel = bits
  const nits = validSdrWhiteNits(value.sdrWhiteNits)
  if (nits !== undefined) capability.sdrWhiteNits = nits
  if (typeof value.iccSha256 === 'string' && SHA256_HEX.test(value.iccSha256)) capability.iccSha256 = value.iccSha256
  return Object.keys(capability).length ? Object.freeze(capability) : undefined
}

/** Parse the probe's single-line JSON. The byte bound is enforced before the
 * parser runs so a broken binary cannot inflate host memory. */
export function displayProbeCapability(stdout) {
  if (typeof stdout !== 'string') return undefined
  if (stdout.length === 0 || Buffer.byteLength(stdout, 'utf8') > DISPLAY_PROBE_MAX_OUTPUT_BYTES) return undefined
  let parsed
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return undefined
  }
  return displayProbeReport(parsed)
}

let cachedProbe
let probeRan = false

/**
 * Run the trusted probe once per host process. Returns the validated capability
 * or `undefined`. All failures degrade to "unsupported" and never block window
 * creation.
 */
export function probeHostDisplay({
  resourcesRoot,
  platform = process.platform,
  timeoutMs = DISPLAY_PROBE_TIMEOUT_MS,
  binary = undefined,
  spawn = spawnSync,
  cache = true,
} = {}) {
  if (platform !== 'win32' || (!binary && !resourcesRoot)) return undefined
  if (cache && probeRan) return cachedProbe
  if (cache) probeRan = true
  const executable = binary ?? displayProbeBinary(resourcesRoot, platform)
  let result
  try {
    result = spawn(executable, [], {
      timeout: timeoutMs,
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: DISPLAY_PROBE_MAX_OUTPUT_BYTES,
    })
  } catch {
    return undefined
  }
  if (!result || result.error || result.status !== 0) return undefined
  const capability = displayProbeCapability(typeof result.stdout === 'string' ? result.stdout.trim() : '')
  if (cache) cachedProbe = capability
  return capability
}