// Host-owned display policy. HDR/float display payloads are a launch decision:
// only the trusted process command line (`--desktop-hdr-display`) or the host
// environment (`CORE_HDR_DISPLAY`) can enable them, and the default is off on
// every platform. Renderer requests and documents never select this bit.
export const HDR_DISPLAY_ENV = 'CORE_HDR_DISPLAY'

/** `auto`, `0` and an unset variable all keep the default off; only `1` opts in.
 * An unknown value fails closed instead of silently enabling or ignoring it. */
export function parseHdrDisplay(value) {
  if (value === undefined || value === 'auto' || value === '0') return false
  if (value === '1') return true
  throw new TypeError(`${HDR_DISPLAY_ENV} must be 0, 1, auto or unset`)
}

// The switch overrides valid settings including 0. Malformed host settings
// still fail closed before HDR output can be enabled.
export function selectHdrDisplay({ flag = false, env } = {}) {
  const enabled = parseHdrDisplay(env)
  return flag === true || enabled
}

// 8-bit display dithering is a presentation-only launch decision. The WebGL
// compositor keeps GL_DITHER disabled for every texture pass (export, PNG and
// readback render into textures), so this bit can only affect the final canvas
// present. Default off: it changes on-screen bytes and therefore any pixel gate.
export const DISPLAY_DITHER_ENV = 'CORE_DISPLAY_DITHER'

/** `auto`, `0` and an unset variable all keep dithering off; only `1` opts in.
 * An unknown value fails closed instead of silently enabling or ignoring it. */
export function parseDisplayDither(value) {
  if (value === undefined || value === 'auto' || value === '0') return false
  if (value === '1') return true
  throw new TypeError(`${DISPLAY_DITHER_ENV} must be 0, 1, auto or unset`)
}

/** The explicit launch switch wins over the environment. */
export function selectDisplayDither({ flag = false, env } = {}) {
  const enabled = parseDisplayDither(env)
  return flag === true || enabled
}

// Image sampling/packing execution bits are also launch-owned. Renderer
// storage, documents and render requests can never enable them.
export const IMAGE_MIPS_ENV = 'CORE_IMAGE_MIPS'
export function parseImageMips(value) {
  if (value === undefined || value === 'auto' || value === '0') return false
  if (value === '1') return true
  throw new TypeError(`${IMAGE_MIPS_ENV} must be 0, 1, auto or unset`)
}
export function selectImageMips({ flag = false, env } = {}) {
  const enabled = parseImageMips(env)
  return flag === true || enabled
}
export const IMAGE_ATLAS_ENV = 'CORE_IMAGE_ATLAS'
export function parseImageAtlas(value) {
  if (value === undefined || value === 'auto' || value === '0') return false
  if (value === '1') return true
  throw new TypeError(`${IMAGE_ATLAS_ENV} must be 0, 1, auto or unset`)
}
export function selectImageAtlas({ flag = false, env } = {}) {
  const enabled = parseImageAtlas(env)
  return flag === true || enabled
}

const COLOR_SPACES = Object.freeze(['srgb', 'display-p3'])
const validBounds = bounds => bounds !== null && typeof bounds === 'object' &&
  ['x', 'y', 'width', 'height'].every(key => Number.isFinite(bounds[key])) &&
  bounds.width > 0 && bounds.height > 0
const validDepth = value => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 64
const validNits = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 100000
const SHA256_HEX = /^[0-9a-f]{64}$/

/** Zero-content capability arguments for the renderer preload. Only fields the
 * host actually reported are forwarded; the renderer keeps its CSS behavior
 * for everything else. Electron exposes no dynamic-range field, so HDR tone
 * mapping is never inferred here: it stays an explicit launch decision. */
export function displayCapabilityArguments(display) {
  const args = []
  if (COLOR_SPACES.includes(display?.colorSpace)) args.push(`--desktop-display-color-space=${display.colorSpace}`)
  if (validDepth(display?.depthPerComponent)) args.push(`--desktop-display-depth-per-component=${display.depthPerComponent}`)
  if (validDepth(display?.colorDepth)) args.push(`--desktop-display-color-depth=${display.colorDepth}`)
  return args
}

/** Resolve the trusted display hosting a window's planned or current bounds.
 * Electron's `screen.getDisplayMatching(rect)` selects the display that most
 * closely intersects the rectangle. Invalid bounds, a missing API, or a host
 * error returns `fallback` (which callers may omit to fail closed instead of
 * inferring a frequency from the primary display). */
export function selectWindowDisplay(screen, bounds, fallback) {
  if (!validBounds(bounds) || typeof screen?.getDisplayMatching !== 'function') return fallback
  try {
    const display = screen.getDisplayMatching(bounds)
    return display !== null && typeof display === 'object' ? display : fallback
  } catch {
    return fallback
  }
}

/** Bind the refresh policy to one window, including moves, topology changes
 * and wake. A newly loaded renderer starts with its launch arguments. */
export function watchWindowDisplayFrequency(window, screen, powerMonitor, launchDisplay, { platform = process.platform, onWake } = {}) {
  const contents = window.webContents
  const layout = ['maximize', 'unmaximize', 'restore', 'focus', 'enter-full-screen', 'leave-full-screen']
  const topology = ['display-added', 'display-removed', 'display-metrics-changed']
  // Preload already has this value. Only a changed match or a fresh load
  // needs another notification, including moves before renderer readiness.
  let last = selectDisplayFrequencyHz(launchDisplay), lastBounds
  let retry
  const cancelRetry = () => {
    if (retry !== undefined) clearTimeout(retry)
    retry = undefined
  }
  // A single bounds update can produce both move and resize. Never reuse
  // the match across display changes, reloads, focus changes or wake.
  const update = (geometryOnly) => {
    if (window.isDestroyed() || contents.isDestroyed?.()) return
    const bounds = window.getBounds?.()
    if (geometryOnly && lastBounds && bounds?.x === lastBounds.x && bounds.y === lastBounds.y &&
        bounds.width === lastBounds.width && bounds.height === lastBounds.height) return
    const hz = selectDisplayFrequencyHz(selectWindowDisplay(screen, bounds))
    lastBounds = hz === undefined ? undefined : { ...bounds }
    // Windows may resume before display enumeration completes. Recheck
    // once on losing a known match, even if no later metrics event arrives.
    if (platform === 'win32') {
      if (hz !== undefined) cancelRetry()
      else if (typeof last === 'number' && retry === undefined) {
        retry = setTimeout(() => {
          retry = undefined
          update(false)
        }, 500)
      }
    }
    // No notification is needed for an unknown initial probe. An existing
    // match must still be cleared once if its display becomes unavailable.
    if (hz === last) return
    last = hz
    contents.send('design-desktop:display-frequency', hz)
  }
  const publish = () => update(false)
  const wake = platform === 'win32' ? () => {
    if (window.isDestroyed() || contents.isDestroyed?.()) return
    onWake?.()
    publish()
  } : publish
  const onBounds = () => update(true)
  const reload = () => {
    last = selectDisplayFrequencyHz(launchDisplay) === undefined ? undefined : null
    publish()
  }
  window.on('move', onBounds)
  window.on('resize', onBounds)
  for (const event of layout) window.on(event, publish)
  for (const event of topology) screen.on(event, publish)
  powerMonitor.on('resume', wake)
  if (platform === 'win32') powerMonitor.on('unlock-screen', wake)
  contents.on('did-finish-load', reload)
  const detach = () => {
    cancelRetry()
    window.removeListener('closed', detach)
    window.removeListener('move', onBounds)
    window.removeListener('resize', onBounds)
    for (const event of layout) window.removeListener(event, publish)
    for (const event of topology) screen.removeListener(event, publish)
    powerMonitor.removeListener('resume', wake)
    if (platform === 'win32') powerMonitor.removeListener('unlock-screen', wake)
    contents.removeListener('did-finish-load', reload)
  }
  window.once('closed', detach)
  return { publish, detach }
}

export const MIN_DISPLAY_FREQUENCY_HZ = 1
export const MAX_DISPLAY_FREQUENCY_HZ = 1000
const DISPLAY_FREQUENCY_NOISE_HZ = 0.001
const DISPLAY_FREQUENCY_DECIMAL_SCALE = 1000

/** Normalize OS float noise (e.g. 120.00000762939453 -> 120) at the trusted
 * host boundary, and accept bounded fractional rates such as 59.94, 119.88 or
 * 23.976 Hz. Values are quantized to at most 3 decimal places to remove float
 * artifacts. Unknown displays (0) and out-of-range inputs are omitted. */
export function selectDisplayFrequencyHz(display) {
  const hz = display?.displayFrequency
  if (!Number.isFinite(hz) || hz < MIN_DISPLAY_FREQUENCY_HZ || hz > MAX_DISPLAY_FREQUENCY_HZ)
    return undefined
  const nearest = Math.round(hz)
  if (Math.abs(hz - nearest) <= DISPLAY_FREQUENCY_NOISE_HZ) return nearest
  return Math.round(hz * DISPLAY_FREQUENCY_DECIMAL_SCALE) / DISPLAY_FREQUENCY_DECIMAL_SCALE
}

/** Plain decimal text (never exponent notation) for a validated frequency. */
function formatDisplayFrequencyHz(hz) {
  const scaled = Math.round(hz * DISPLAY_FREQUENCY_DECIMAL_SCALE)
  const whole = Math.trunc(scaled / DISPLAY_FREQUENCY_DECIMAL_SCALE)
  const fraction = scaled - whole * DISPLAY_FREQUENCY_DECIMAL_SCALE
  if (fraction === 0) return String(whole)
  return `${whole}.${String(fraction).padStart(3, '0').replace(/0+$/, '')}`
}

/** Launch argument carrying the window display's refresh rate to the preload.
 * The main process re-sends validated updates on cross-display moves over the
 * `design-desktop:display-frequency` channel. */
export function displayFrequencyArgument(display) {
  const hz = selectDisplayFrequencyHz(display)
  return hz === undefined ? [] : [`--desktop-display-frequency=${formatDisplayFrequencyHz(hz)}`]
}

/** Arguments derived from the trusted Windows display probe (issue #2237).
 * They describe only what DisplayConfig/GDI reported; the renderer records them
 * and still selects the SDR8/float16 transport from the explicit launch bit.
 * Booleans use `0`/`1` so the preload can reject every other spelling, and the
 * ICC profile is forwarded only as its SHA-256. */
export function displayProbeArguments(capability) {
  if (!capability || typeof capability !== 'object') return []
  const args = []
  if (capability.hdrSupported === true || capability.hdrSupported === false)
    args.push(`--desktop-display-hdr-supported=${capability.hdrSupported ? '1' : '0'}`)
  if (capability.hdrEnabled === true || capability.hdrEnabled === false)
    args.push(`--desktop-display-hdr-enabled=${capability.hdrEnabled ? '1' : '0'}`)
  if (validDepth(capability.bitsPerChannel)) args.push(`--desktop-display-bits-per-channel=${capability.bitsPerChannel}`)
  if (validNits(capability.sdrWhiteNits)) args.push(`--desktop-display-sdr-white-nits=${capability.sdrWhiteNits}`)
  if (typeof capability.iccSha256 === 'string' && SHA256_HEX.test(capability.iccSha256))
    args.push(`--desktop-display-icc-sha256=${capability.iccSha256}`)
  return args
}
