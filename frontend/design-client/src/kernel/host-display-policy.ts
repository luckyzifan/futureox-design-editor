/** Host-owned display policy. The desktop main process reads Electron's
 * `screen.getPrimaryDisplay()` before the first window and forwards a
 * zero-content capability snapshot (color space and reported bit depth)
 * through the immutable preload bridge. The renderer never infers a display
 * launch policy from a document or a render request.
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
/** Not supported, by design: Electron exposes no public API for the display's
 * ICC profile, the Windows DisplayConfig target/advanced-color state, or peak
 * luminance. Nothing here fabricates those values from the CSS media queries,
 * the document, or a render request — `colorSpace` and the advisory bit depths
 * are exactly what `screen.getPrimaryDisplay()` reported, and HDR tone mapping
 * stays an explicit host launch decision. */
export type HostDisplayCapability = Readonly<{
  colorSpace?: HostDisplayColorSpace
  depthPerComponent?: number
  colorDepth?: number
}>
export type DisplayPresentation = Readonly<{ space: HostDisplayColorSpace; extendedRange: boolean }>

const COLOR_SPACES: readonly string[] = Object.freeze(['srgb', 'display-p3'])

function validBitDepth(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 64
}

/** Only recognized, bounded fields survive. Everything else is dropped so a
 * malformed bridge cannot widen color space or dynamic range on its own. */
export function hostDisplayCapability(value: unknown): HostDisplayCapability | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as { colorSpace?: unknown; depthPerComponent?: unknown; colorDepth?: unknown }
  const capability: {
    colorSpace?: HostDisplayColorSpace
    depthPerComponent?: number
    colorDepth?: number
  } = {}
  if (typeof raw.colorSpace === 'string' && COLOR_SPACES.includes(raw.colorSpace))
    capability.colorSpace = raw.colorSpace as HostDisplayColorSpace
  if (validBitDepth(raw.depthPerComponent)) capability.depthPerComponent = raw.depthPerComponent
  if (validBitDepth(raw.colorDepth)) capability.colorDepth = raw.colorDepth
  return Object.keys(capability).length ? Object.freeze(capability) : undefined
}

/** The desktop preload always writes a boolean HDR display bit into the render
 * policy. Absence means the host made no statement (web, older bridge); any
 * value other than `true` is a fail-closed off. */
export function hostHdrDisplay(renderPolicy: unknown): boolean | undefined {
  if (!renderPolicy || typeof renderPolicy !== 'object') return undefined
  if (!Object.hasOwn(renderPolicy, 'hdrDisplay')) return undefined
  return (renderPolicy as { hdrDisplay?: unknown }).hdrDisplay === true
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

/** Live CSS signals; the only source when the host reported no capability. */
export function cssDisplaySignals(): { p3: boolean; high: boolean } {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function')
    return { p3: false, high: false }
  return {
    p3: window.matchMedia('(color-gamut: p3)').matches,
    high: window.matchMedia('(dynamic-range: high)').matches,
  }
}

/** Host capability from the immutable preload bridge, if this host reports one. */
export function bridgeDisplayCapability(): HostDisplayCapability | undefined {
  if (typeof window === 'undefined') return undefined
  return hostDisplayCapability(window.coreDesktop?.renderPolicy?.display)
}

export function currentDisplayPresentation(): DisplayPresentation {
  return displayPresentation(bridgeDisplayCapability(), cssDisplaySignals())
}