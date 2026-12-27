// Trusted host display capability probe (issue #2237).
//
// Electron's `Display` object exposes only a color space and bit depth per
// display. On Windows the advanced-color (HDR) state, the SDR white point, and
// the ICC profile actually in use require DisplayConfig and GDI, which live in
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
const MAX_ICC_PROFILE_BYTES = 16 * 1024 * 1024
const MAX_DIAGNOSTICS = 64
const MAX_PROBE_CACHE_ENTRIES = 32
const SHA256_HEX = /^[0-9a-f]{64}$/
const IDENTIFIER_RE = /^[a-z0-9_-]{1,64}$/i
const ALLOWED_REPORT_KEYS = new Set([
  'schema', 'platform', 'supported',
  'hdrSupported', 'hdrEnabled', 'bitsPerChannel', 'sdrWhiteNits',
  'iccSha256', 'iccBytes', 'diagnostics',
])
const ALLOWED_DIAGNOSTIC_KEYS = new Set(['stage', 'code', 'status'])

export function displayProbeBinary(resourcesRoot, platform = process.platform) {
  return path.join(resourcesRoot, 'bin', `design-display-probe${platform === 'win32' ? '.exe' : ''}`)
}

function validBitsPerChannel(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 64 ? value : undefined
}

function validSdrWhiteNits(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 100000 ? value : undefined
}

function validDiagnostics(value) {
  if (!Array.isArray(value) || value.length > MAX_DIAGNOSTICS) return false
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
    if (!Object.keys(entry).every(key => ALLOWED_DIAGNOSTIC_KEYS.has(key))) return false
    if (typeof entry.stage !== 'string' || !IDENTIFIER_RE.test(entry.stage)) return false
    if (typeof entry.code !== 'string' || !IDENTIFIER_RE.test(entry.code)) return false
    if (entry.status !== undefined && (typeof entry.status !== 'number' || !Number.isSafeInteger(entry.status))) return false
  }
  return true
}

/** Validate one already-parsed report into the zero-content capability the
 * renderer may receive. Fails closed on unknown, contradictory, or out-of-range
 * fields instead of silently dropping invalid data. */
export function displayProbeReport(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  if (!Object.keys(value).every(key => ALLOWED_REPORT_KEYS.has(key))) return undefined
  if (value.schema !== PROBE_SCHEMA || value.supported !== true) return undefined
  if (value.platform !== undefined && (typeof value.platform !== 'string' || !IDENTIFIER_RE.test(value.platform))) return undefined
  if (value.iccBytes !== undefined && (typeof value.iccBytes !== 'number' || !Number.isSafeInteger(value.iccBytes) || value.iccBytes < 0 || value.iccBytes > MAX_ICC_PROFILE_BYTES)) return undefined
  if (value.diagnostics !== undefined && !validDiagnostics(value.diagnostics)) return undefined
  const capability = {}
  if (value.hdrSupported !== undefined) {
    if (value.hdrSupported !== true && value.hdrSupported !== false) return undefined
    capability.hdrSupported = value.hdrSupported
  }
  if (value.hdrEnabled !== undefined) {
    if (value.hdrEnabled !== true && value.hdrEnabled !== false) return undefined
    capability.hdrEnabled = value.hdrEnabled
  }
  if (capability.hdrSupported === false && capability.hdrEnabled === true) return undefined
  if (value.bitsPerChannel !== undefined) {
    const bits = validBitsPerChannel(value.bitsPerChannel)
    if (bits === undefined) return undefined
    capability.bitsPerChannel = bits
  }
  if (value.sdrWhiteNits !== undefined) {
    const nits = validSdrWhiteNits(value.sdrWhiteNits)
    if (nits === undefined) return undefined
    capability.sdrWhiteNits = nits
  }
  if (value.iccSha256 !== undefined) {
    if (typeof value.iccSha256 !== 'string' || !SHA256_HEX.test(value.iccSha256)) return undefined
    capability.iccSha256 = value.iccSha256
  }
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

const probeCache = new Map()

/**
 * Run the trusted probe once per executable path. Returns the validated
 * capability or `undefined`. All failures degrade to "unsupported" and never
 * block window creation.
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
  const executable = binary ?? displayProbeBinary(resourcesRoot, platform)
  const cacheKey = platform === 'win32' ? executable.toLowerCase() : executable
  if (cache && probeCache.has(cacheKey)) return probeCache.get(cacheKey)
  let capability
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
    result = undefined
  }
  if (result && !result.error && result.status === 0) {
    capability = displayProbeCapability(typeof result.stdout === 'string' ? result.stdout.trim() : '')
  }
  if (cache) {
    if (probeCache.size >= MAX_PROBE_CACHE_ENTRIES) probeCache.clear()
    probeCache.set(cacheKey, capability)
  }
  return capability
}