/** Host-owned display presentation plan. The desktop host reports a zero-content
 * capability snapshot (color space, advisory bit depths, and the Windows
 * probe's HDR/SDR-white/ICC observations); this module turns that snapshot plus
 * the pinned HDR launch bit into the transport the display surfaces may use.
 * Nothing here is derived from a document or a render request, and everything
 * is pure so the decisions can be unit tested without a GPU.
 *
 * Two facts bound what a plan may claim:
 *   1. Chromium's WebGPU canvas storage is `bgra8unorm`/`rgba8unorm` or
 *      `rgba16float`. There is no 10-bit canvas format, so a host that reports
 *      `depthPerComponent >= 10` never upgrades the plan on its own; only the
 *      explicit float/HDR launch bit selects the 16-bit transport.
 *   2. The compositor (`webgpu.ts`) and the resident presenter encode their
 *      fragment output to sRGB primaries — display-p3 working values are folded
 *      back in the shader. Those byte surfaces must therefore be tagged `srgb`
 *      even when the host reports a wide-gamut display; tagging them
 *      `display-p3` would reinterpret byte-identical content and oversaturate
 *      it. Only the float `ColorPresenter`, which encodes through
 *      `color_encode_display(..., space)`, is tagged with the plan space. */
import type { HostDisplayCapability, HostDisplayColorSpace } from './host-display-policy'

/** The only two display transports this renderer can produce. `float16` is the
 * existing rgba16float HDR path; `sdr8` is the byte surface. */
export type DisplayPresentationMode = 'sdr8' | 'float16'
export type DisplayPresentationBits = 8 | 16
export type DisplayPresentationPlan = Readonly<{
  /** Presentation primaries the host reported (or sRGB when it reported none).
   * Only a presentation-encoded surface may be tagged with it. */
  space: HostDisplayColorSpace
  mode: DisplayPresentationMode
  bits: DisplayPresentationBits
  /** Advisory host depth. Recorded for diagnostics; never selects `mode`. */
  reportedDepthPerComponent?: number
  /** Windows display-probe observations (issue #2237). Recorded so downstream
   * diagnostics can state what the host actually reported; none of them
   * selects `mode` or `bits`, which stay pinned by the HDR launch bit. */
  reportedHdrSupported?: boolean
  reportedHdrEnabled?: boolean
  reportedBitsPerChannel?: number
  reportedSdrWhiteNits?: number
  reportedIccSha256?: string
}>

/** Numeric modes for the content-free diagnostic records, which admit bounded
 * scalars only. */
export const displayPresentationModeCode = Object.freeze({ sdr8: 1, float16: 2 } as const)
export const displaySurfaceSpaceCode = Object.freeze({ srgb: 1, 'display-p3': 2 } as const)

/** WebGPU canvas tag for a compositor-owned surface. Those shaders always write
 * sRGB-encoded primaries, so the tag cannot follow the host's wide-gamut space. */
export const SDR_SURFACE_COLOR_SPACE: HostDisplayColorSpace = 'srgb'

/** Resolve the transport once per surface creation. The host depth is advisory:
 * a 10-bit panel without the HDR launch bit still runs the SDR8 byte surface
 * rather than silently claiming a precision the canvas cannot carry. */
export function displayPresentationPlan(
  capability: HostDisplayCapability | undefined,
  hdrCompositing: boolean,
): DisplayPresentationPlan {
  const float16 = hdrCompositing === true
  return Object.freeze({
    space: capability?.colorSpace ?? 'srgb',
    mode: float16 ? 'float16' : 'sdr8',
    bits: float16 ? 16 : 8,
    ...(capability?.depthPerComponent === undefined
      ? {}
      : { reportedDepthPerComponent: capability.depthPerComponent }),
    ...(capability?.hdrSupported === undefined ? {} : { reportedHdrSupported: capability.hdrSupported }),
    ...(capability?.hdrEnabled === undefined ? {} : { reportedHdrEnabled: capability.hdrEnabled }),
    ...(capability?.bitsPerChannel === undefined ? {} : { reportedBitsPerChannel: capability.bitsPerChannel }),
    ...(capability?.sdrWhiteNits === undefined ? {} : { reportedSdrWhiteNits: capability.sdrWhiteNits }),
    ...(capability?.iccSha256 === undefined ? {} : { reportedIccSha256: capability.iccSha256 }),
  })
}

export type DisplaySurfaceEncoding = 'srgb-encoded' | 'presentation-encoded'

/** Pick the canvas tag for a surface from its encoding, not from its presenter.
 * The kernel compositor and resident presenter are `srgb-encoded`; the float
 * ColorPresenter alone encodes into the presentation space. */
export function displaySurfaceColorSpace(
  encoding: DisplaySurfaceEncoding,
  plan: Pick<DisplayPresentationPlan, 'space'>,
): HostDisplayColorSpace {
  return encoding === 'presentation-encoded' ? plan.space : SDR_SURFACE_COLOR_SPACE
}

export type DisplaySurfaceFallbackReason = 'display-surface:color-space-rejected'

/** Fail-closed verification of the tag the browser actually retained.
 * `configure()` returning does not prove the tag was honored. A rejection, or a
 * retained tag other than the request, degrades to `srgb` with a structured
 * reason instead of presenting wide-gamut content with the wrong primaries.
 * A host that exposes no `getConfiguration()` probe keeps its request: there is
 * nothing to contradict it, and inventing a fallback would change behavior
 * silently. */
export function displaySurfaceOutcome(input: {
  requested: HostDisplayColorSpace
  /** `getConfiguration()?.colorSpace`, or `undefined` when unprobeable. */
  retained: unknown
  /** `configure()` threw for the requested tag. */
  rejected?: boolean
}): Readonly<{ space: HostDisplayColorSpace; fallback: DisplaySurfaceFallbackReason | null }> {
  const rejected = input.rejected === true
  const accepted = !rejected && (input.retained === undefined || input.retained === input.requested)
  return accepted
    ? Object.freeze({ space: input.requested, fallback: null })
    : Object.freeze({ space: SDR_SURFACE_COLOR_SPACE, fallback: 'display-surface:color-space-rejected' })
}