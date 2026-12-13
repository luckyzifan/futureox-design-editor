/// <reference types="@webgpu/types" />
/** Opt-in single-canvas `rgba16float` Display-P3 / extended-range HDR resident
 * swapchain policy & verifier (`VITE_DESIGN_RESIDENT_HDR === '1'`).
 *
 * Unifies wide-gamut Display-P3 and extended-range (`toneMapping: 'extended'`)
 * presentation onto a single `rgba16float` WebGPU canvas without intermediate
 * CPU/Worker half-float `ImageBitmap` roundtrips, while preserving exact color
 * primaries via the W3C CSS Color 4 linear-sRGB -> linear-Display-P3 3x3 matrix.
 *
 * Strictly opt-in (`AGENTS.md` Rule 1 & Rule 2):
 * - Requires BOTH `VITE_DESIGN_RESIDENT_HDR === '1'` AND trusted host
 *   `hdrCompositing === true`.
 * - Default-off keeps the existing SDR8 `ResidentPresenter` and `ColorPresenter`
 *   paths 100% bit-identical.
 * - Fails closed via `floatCanvasConfigurationMismatch` if the browser silently
 *   downgrades `format`, `colorSpace`, `alphaMode`, or `toneMapping`. */
import {
  FloatDisplayError,
  floatCanvasConfigurationMismatch,
  floatCanvasExpectation,
  type FloatCanvasExpectation,
} from '../float-canvas-configuration'
import type { HostDisplayCapability, HostDisplayColorSpace } from '../host-display-policy'
import { isOptInFlagEnabled } from '../render-flag-policy'

/** Row-major W3C CSS Color 4 linear-sRGB -> linear-Display-P3 matrix (D65). */
export const LINEAR_SRGB_TO_DISPLAY_P3_MAT3: readonly [
  number, number, number,
  number, number, number,
  number, number, number,
] = Object.freeze([
  0.8224619686742814, 0.1775380313257186, 0.0,
  0.03319419885575285, 0.9668058011442471, 0.0,
  0.017082630721121614, 0.0723974406639822, 0.9105199286148962,
])

/** WGSL fragment helper converting premultiplied extended-linear sRGB working
 * values into premultiplied extended-sRGB or Display-P3 `rgba16float` output
 * without clamping HDR highlights above `1.0`. */
export const RESIDENT_HDR_PRESENT_WGSL = `
fn srgbTransferExtended(linear: vec3<f32>) -> vec3<f32> {
  let signBits = sign(linear);
  let mag = abs(linear);
  let encoded = select(
    1.055 * pow(mag, vec3<f32>(1.0 / 2.4)) - 0.055,
    12.92 * mag,
    mag <= vec3<f32>(0.0031308)
  );
  return signBits * encoded;
}

fn linearSrgbToDisplayP3(rgb: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    (0.82246197 * rgb.r + 0.17753803 * rgb.g),
    (0.03319420 * rgb.r + 0.96680580 * rgb.g),
    (0.01708263 * rgb.r + 0.07239744 * rgb.g) + 0.91051993 * rgb.b
  );
}

fn encodeResidentHdrPremul(premulLinearSrgb: vec4<f32>, targetP3: bool) -> vec4<f32> {
  if (premulLinearSrgb.a <= 0.0) {
    return vec4<f32>(0.0);
  }
  let straightLinear = premulLinearSrgb.rgb / premulLinearSrgb.a;
  let primaries = select(straightLinear, linearSrgbToDisplayP3(straightLinear), targetP3);
  let encoded = srgbTransferExtended(primaries);
  return vec4<f32>(encoded * premulLinearSrgb.a, premulLinearSrgb.a);
}
`

export type ResidentHdrSwapchainPlan = Readonly<{
  format: 'rgba16float'
  colorSpace: HostDisplayColorSpace
  alphaMode: 'premultiplied'
  toneMapping: 'extended' | 'standard'
  targetDisplayP3: boolean
}>

export function residentHdrSwapchainEnabled(
  env: Readonly<Record<string, unknown>>,
): boolean {
  return isOptInFlagEnabled(env, 'VITE_DESIGN_RESIDENT_HDR')
}

/** Resolve the single-canvas `rgba16float` swapchain configuration strictly from
 * trusted host display capability + launch policy (`hdrCompositing`), never from
 * document content or caller request fields (`AGENTS.md` Rule 2). */
export function resolveResidentHdrSwapchainPlan(input: {
  env: Readonly<Record<string, unknown>>
  hdrCompositing: boolean
  capability: (HostDisplayCapability & { extendedRange?: boolean }) | undefined
}): ResidentHdrSwapchainPlan | null {
  if (!residentHdrSwapchainEnabled(input.env) || input.hdrCompositing !== true) {
    return null
  }
  const colorSpace: HostDisplayColorSpace = input.capability?.colorSpace ?? 'srgb'
  const extended =
    input.capability?.extendedRange === true ||
    (input.capability?.hdrSupported === true && input.capability?.hdrEnabled === true)
  const toneMapping: FloatCanvasExpectation['toneMapping'] = extended ? 'extended' : 'standard'
  return Object.freeze({
    format: 'rgba16float',
    colorSpace,
    alphaMode: 'premultiplied',
    toneMapping,
    targetDisplayP3: colorSpace === 'display-p3',
  })
}

/** Pure CPU reference for `encodeResidentHdrPremul` in `RESIDENT_HDR_PRESENT_WGSL`,
 * used for differential verification of wide-gamut & extended-range HDR highlights. */
export function encodeResidentHdrPremulCpu(
  premulLinearSrgb: readonly [number, number, number, number],
  targetDisplayP3: boolean,
): [number, number, number, number] {
  const [pr, pg, pb, a] = premulLinearSrgb
  if (!(a > 0)) return [0, 0, 0, 0]
  const sr = pr / a
  const sg = pg / a
  const sb = pb / a
  const m = LINEAR_SRGB_TO_DISPLAY_P3_MAT3
  const r = targetDisplayP3 ? m[0] * sr + m[1] * sg + m[2] * sb : sr
  const g = targetDisplayP3 ? m[3] * sr + m[4] * sg + m[5] * sb : sg
  const b = targetDisplayP3 ? m[6] * sr + m[7] * sg + m[8] * sb : sb
  const tf = (c: number) => {
    const s = c < 0 ? -1 : c > 0 ? 1 : 0
    const mag = Math.abs(c)
    const enc = mag <= 0.0031308 ? 12.92 * mag : 1.055 * Math.pow(mag, 1 / 2.4) - 0.055
    return s * enc
  }
  return [tf(r) * a, tf(g) * a, tf(b) * a, a]
}

/** Configure a WebGPU canvas context for single-canvas Resident HDR and verify
 * the browser honored every field (`format`, `colorSpace`, `alphaMode`, `toneMapping`).
 * Fails closed by unconfiguring the context and throwing `FloatDisplayError` on
 * any silent browser downgrade. */
export function configureResidentHdrSwapchain(
  context: Pick<GPUCanvasContext, 'configure' | 'unconfigure'> & {
    getConfiguration?: () => unknown
  },
  device: GPUDevice,
  plan: ResidentHdrSwapchainPlan,
  usage: GPUTextureUsageFlags = 0x10 | 0x08, // RENDER_ATTACHMENT | COPY_DST
): FloatCanvasExpectation {
  const expected = floatCanvasExpectation(plan.colorSpace, plan.toneMapping)
  try {
    context.configure({
      device,
      format: plan.format,
      usage,
      alphaMode: plan.alphaMode,
      colorSpace: plan.colorSpace,
      toneMapping: { mode: plan.toneMapping },
    })
  } catch {
    try {
      context.unconfigure()
    } catch {
      /* ignore secondary unconfigure error */
    }
    throw new FloatDisplayError('浏览器拒绝常驻浮点 HDR 交换链配置', 'configure-rejected')
  }
  if (typeof context.getConfiguration === 'function') {
    const mismatch = floatCanvasConfigurationMismatch(context.getConfiguration(), expected)
    if (mismatch) {
      try {
        context.unconfigure()
      } catch {
        /* ignore secondary unconfigure error */
      }
      throw new FloatDisplayError(`浏览器未接受常驻浮点 HDR 交换链配置（${mismatch}）`, mismatch)
    }
  }
  return expected
}
