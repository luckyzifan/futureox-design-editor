/** Host-owned display policy. The desktop main process reads Electron's
 * `screen.getPrimaryDisplay()` before the first window, plus the trusted
 * Windows display probe (advanced color, SDR white point, ICC digest, issue
 * #2237), and forwards one zero-content capability snapshot through the
 * immutable preload bridge. The renderer never infers a display launch policy
 * from a document or a render request.
 *
 * Precedence for the HDR/float display bit is fixed at page load:
 *   1. the immutable desktop preload bit (`renderPolicy.hdrDisplay`), which is
 *      host launch configuration and defaults off;
 *   2. otherwise the build-time `VITE_DESIGN_HDR=1` gate (owned HDR checks);
 *   3. otherwise the per-host `forma.render.hdr` localStorage toggle.
 * A web host and older desktop bridges provide no bit, so they keep the
 * previous dev-override chain. Any non-boolean bridge value counts as off.
 *
 * This module is pure (no DOM at import time); the small DOM helpers below are
 * only invoked from browser code and degrade to the CSS media queries when the
 * host reported no capability, keeping the macOS default unchanged. */
import { isOptInFlagEnabled } from './render-flag-policy'

export type HostDisplayColorSpace = 'srgb' | 'display-p3'
/** Capability reported by the trusted host. `colorSpace` and the advisory bit
 * depths come from `screen.getPrimaryDisplay()`. `hdrSupported`/`hdrEnabled`,
 * `bitsPerChannel`, `sdrWhiteNits`, and `iccSha256` come from the Windows
 * display probe (DisplayConfig + GDI, issue #2237); on macOS/Linux and on any
 * probe failure they stay absent. Nothing here fabricates values from the CSS
 * media queries, the document, or a render request, and HDR tone mapping stays
 * an explicit host launch decision. */
export type HostDisplayCapability = Readonly<{
  colorSpace?: HostDisplayColorSpace
  depthPerComponent?: number
  colorDepth?: number
  hdrSupported?: boolean
  hdrEnabled?: boolean
  bitsPerChannel?: number
  sdrWhiteNits?: number
  iccSha256?: string
}>
export type DisplayPresentation = Readonly<{ space: HostDisplayColorSpace; extendedRange: boolean }>

const COLOR_SPACES: readonly string[] = Object.freeze(['srgb', 'display-p3'])
const SHA256_HEX = /^[0-9a-f]{64}$/

function validBitDepth(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 64
}

function validWhiteNits(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 100000
}

/** Only recognized, bounded fields survive. Everything else is dropped so a
 * malformed bridge cannot widen color space, dynamic range, or precision on its
 * own. */
export function hostDisplayCapability(value: unknown): HostDisplayCapability | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as {
    colorSpace?: unknown
    depthPerComponent?: unknown
    colorDepth?: unknown
    hdrSupported?: unknown
    hdrEnabled?: unknown
    bitsPerChannel?: unknown
    sdrWhiteNits?: unknown
    iccSha256?: unknown
  }
  const capability: {
    colorSpace?: HostDisplayColorSpace
    depthPerComponent?: number
    colorDepth?: number
    hdrSupported?: boolean
    hdrEnabled?: boolean
    bitsPerChannel?: number
    sdrWhiteNits?: number
    iccSha256?: string
  } = {}
  if (typeof raw.colorSpace === 'string' && COLOR_SPACES.includes(raw.colorSpace))
    capability.colorSpace = raw.colorSpace as HostDisplayColorSpace
  if (validBitDepth(raw.depthPerComponent)) capability.depthPerComponent = raw.depthPerComponent
  if (validBitDepth(raw.colorDepth)) capability.colorDepth = raw.colorDepth
  if (typeof raw.hdrSupported === 'boolean') capability.hdrSupported = raw.hdrSupported
  if (typeof raw.hdrEnabled === 'boolean') capability.hdrEnabled = raw.hdrEnabled
  if (validBitDepth(raw.bitsPerChannel)) capability.bitsPerChannel = raw.bitsPerChannel
  if (validWhiteNits(raw.sdrWhiteNits)) capability.sdrWhiteNits = raw.sdrWhiteNits
  if (typeof raw.iccSha256 === 'string' && SHA256_HEX.test(raw.iccSha256)) capability.iccSha256 = raw.iccSha256
  return Object.keys(capability).length ? Object.freeze(capability) : undefined
}

/** The desktop preload always writes a boolean HDR display bit into the render
 * policy. Absence means the host made no statement (web, older bridge); any
 * value other than `true` is a fail-closed off. */
export function hostHdrDisplay(renderPolicy: unknown): boolean | undefined {
  return hostRenderLaunchBit(renderPolicy, 'hdrDisplay')
}

/** Host-owned launch bits present in newer desktop preloads. Absence keeps the
 * legacy build/local fallback (web and older hosts only). */
export function hostRenderLaunchBit(renderPolicy: unknown, key: 'hdrDisplay' | 'imageMips' | 'imageAtlas'): boolean | undefined {
  if (!renderPolicy || typeof renderPolicy !== 'object') return undefined
  if (!Object.hasOwn(renderPolicy, key)) return undefined
  return (renderPolicy as Record<string, unknown>)[key] === true
}

/** Image sampling/packing policy resolution mirrors HDR precedence: an explicit
 * host launch bit is authoritative; otherwise gated builds may pin the bit; a
 * local toggle is only the last-resort dev/web fallback. */
export function imageMipsSetting(input: { hostRenderPolicy: unknown; buildFlag: unknown; storedFlag: string | null }): boolean {
  const host = hostRenderLaunchBit(input.hostRenderPolicy, 'imageMips')
  if (host !== undefined) return host
  if (input.buildFlag === '1') return true
  if (input.buildFlag === '0') return false
  return input.storedFlag === '1'
}

export function imageAtlasSetting(input: { hostRenderPolicy: unknown; buildFlag: unknown; storedFlag: string | null }): boolean {
  const host = hostRenderLaunchBit(input.hostRenderPolicy, 'imageAtlas')
  if (host !== undefined) return host
  if (input.buildFlag === '1') return true
  if (input.buildFlag === '0') return false
  return input.storedFlag === '1'
}

/** Resolve the float/HDR display bit exactly once per page load. Unknown
 * values fail closed: the strict opt-in evaluator only accepts `'1'`. */
export function hdrCompositingSetting(input: {
  hostRenderPolicy: unknown
  buildFlag: unknown
  storedFlag: string | null
}): boolean {
  const host = hostHdrDisplay(input.hostRenderPolicy)
  if (host !== undefined) return host
  if (isOptInFlagEnabled({ VITE_DESIGN_HDR: input.buildFlag }, 'VITE_DESIGN_HDR')) return true
  return input.storedFlag === '1'
}

/** Wide gamut prefers the host's reported color space and falls back to the CSS
 * `color-gamut` query only when the host made no statement. Extended range
 * keeps the CSS `dynamic-range` signal: Electron reports per-component depth
 * even for 8-bit SDR panels (and some HDR panels), so depth is forwarded as
 * advisory capability for 10-bit work, never as an HDR gate. That keeps the
 * macOS default and the explicitly opted-in HDR behavior unchanged. */
export function displayPresentation(
  capability: HostDisplayCapability | undefined,
  css: Readonly<{ p3: boolean; high: boolean }>,
): DisplayPresentation {
  const space = capability?.colorSpace ?? (css.p3 ? 'display-p3' : 'srgb')
  return Object.freeze({ space, extendedRange: css.high })
}

/** Stable presentation identity. Without host data the label is byte-for-byte
 * the previous CSS-derived `p3|srgb/high|standard` value. */
export function displayCapabilityLabel(
  capability: HostDisplayCapability | undefined,
  css: Readonly<{ p3: boolean; high: boolean }>,
): string {
  const presentation = displayPresentation(capability, css)
  return `${presentation.space === 'display-p3' ? 'p3' : 'srgb'}/${presentation.extendedRange ? 'high' : 'standard'}`
}

// MediaQueryList is live. Reuse the query objects across camera renders,
// but always read their current matches and the current host policy.
type DisplayQueries = readonly [MediaQueryList, MediaQueryList]
let liveQueries: { owner: Window; match: Window['matchMedia']; queries: DisplayQueries } | undefined

export function displayQueries(): DisplayQueries | undefined {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
  if (liveQueries?.owner !== window || liveQueries.match !== window.matchMedia) {
    liveQueries = {
      owner: window, match: window.matchMedia,
      queries: [window.matchMedia('(color-gamut: p3)'), window.matchMedia('(dynamic-range: high)')],
    }
  }
  return liveQueries.queries
}

/** Live CSS signals; the only source when the host reported no capability. */
export function cssDisplaySignals(): { p3: boolean; high: boolean } {
  const media = displayQueries()
  return media ? { p3: media[0].matches, high: media[1].matches } : { p3: false, high: false }
}

const bridgeCapabilities = new WeakMap<object, HostDisplayCapability | undefined>()

/** Host capability from the immutable preload bridge, if this host reports one. */
export function bridgeDisplayCapability(): HostDisplayCapability | undefined {
  if (typeof window === 'undefined') return undefined
  const raw = window.coreDesktop?.renderPolicy?.display
  if (!raw || typeof raw !== 'object') return hostDisplayCapability(raw)
  if (bridgeCapabilities.has(raw)) return bridgeCapabilities.get(raw)
  const capability = hostDisplayCapability(raw)
  bridgeCapabilities.set(raw, capability)
  return capability
}

export function currentDisplayPresentation(): DisplayPresentation {
  return displayPresentation(bridgeDisplayCapability(), cssDisplaySignals())
}