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

/** The explicit launch switch wins over the environment. */
export function selectHdrDisplay({ flag = false, env } = {}) {
  const enabled = parseHdrDisplay(env)
  return flag === true || enabled
}

const COLOR_SPACES = Object.freeze(['srgb', 'display-p3'])
const validDepth = value => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 64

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