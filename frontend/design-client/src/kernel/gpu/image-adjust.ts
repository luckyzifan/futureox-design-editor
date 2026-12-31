import type { ImageAdjust } from '../../model'

/** `imageColorAdjustPaint` math, TS port of the kernel's
 * `image_adjust.rs` (f64 evaluation; deviation from the f32 shader is ~1e-6,
 * far below the 1/255 byte quantum the GPU path quantizes to).
 *
 * GPU integration shape: the renderer applies the adjustments to the decoded
 * texels at upload time (premultiplied storage in, premultiplied storage out)
 * instead of adding a per-draw shader branch — see E3-IMAGE-ADJUST.md for the
 * contract reasons and the known interpolation-order difference.
 */
const LUMA_R = 0.2126
const LUMA_G = 0.7152
const LUMA_B = 0.0722
const SRGB_GAMMA = 2.2
const SRGB_INV_GAMMA = 1 / 2.2
const CUBE_ROOT_EXP = 1 / 3
const ANCHOR = 0.75

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
const finiteSlider = (v: number) => (Number.isFinite(v) ? v : 0)
const activeSlider = (v: number) => Number.isFinite(v) && v !== 0
const MAX_EXPOSURE_EXPONENT = 30

/** Sign-preserving power so extended-range channels stay finite instead of NaN. */
function signedPow(v: number, exponent: number): number {
  if (v === 0) return v
  if (Number.isNaN(v)) return Number.NaN
  return v < 0 ? -Math.pow(-v, exponent) : Math.pow(v, exponent)
}

/** True when a managed float image's storage domain is linear working space
 * rather than gamma-encoded Display P3 compositing (`uses_encoded_p3`). */
export function imageAdjustLinearDomain(colorManagement: { compositingSpace?: string | null } | undefined): boolean {
  return colorManagement?.compositingSpace !== 'display-p3'
}

/** Precomputed per-adjustment terms. Every value is evaluated with the exact
 * expression the scalar core previously recomputed for each texel, so the
 * allocation-free kernel stays bit-identical to the array-based reference. */
type AdjustPlan = {
  thresholdPow: number
  midpoint: number
  edge0: number
  edgeSpan: number
  contrastNegative: boolean
  amount: number
  tintOffset: number
  temperatureOffset: number
  exposure: number
  highlights: number
  shadows: number
  color: number
  mBase: number
}

function createAdjustPlan(a: ImageAdjust): AdjustPlan {
  const rawThreshold = a.highlightShadowThreshold ?? 0.5
  const threshold = Number.isFinite(rawThreshold) ? clamp01(rawThreshold) : 0.5
  const midpoint = threshold * 100
  const edge0 = midpoint - 30
  const edgeSpan = midpoint + 30 - edge0
  const contrast = finiteSlider(a.contrast)
  const color = finiteSlider(a.color)
  return {
    thresholdPow: Math.pow(threshold, SRGB_GAMMA),
    midpoint,
    edge0,
    edgeSpan,
    contrastNegative: contrast < 0,
    amount: contrast < 0 ? contrast + 1 : contrast,
    tintOffset: 30 * finiteSlider(a.tint),
    temperatureOffset: 30 * finiteSlider(a.temperature),
    exposure: finiteSlider(a.exposure),
    highlights: finiteSlider(a.highlights),
    shadows: finiteSlider(a.shadows),
    color: Math.max(-1, Math.min(1, color)),
    mBase: 1 / (1 - ANCHOR) - 1,
  }
}

/** Allocation-free scalar core: stays in linear working space, keeps the exact
 * operation order of the previous array implementation. SDR inputs keep the
 * bounded reference curve; extended-range P3/HDR inputs stay unclamped. */
function applyCoreScalar(
  plan: AdjustPlan,
  c0: number,
  c1: number,
  c2: number,
  out: number[],
  extended: boolean,
): void {
  // highlightShadowDelta: soft highlight/shadow exposure delta.
  const luma = c0 * LUMA_R + c1 * LUMA_G + c2 * LUMA_B
  const h = luma - plan.thresholdPow
  const deltaScale = h > 0 ? plan.highlights : -plan.shadows * 0.999
  const delta = ((0.75 * h) / Math.sqrt(1 + 4 * h * h)) * deltaScale

  // labAdjust: temperature/tint/contrast in CIE Lab (D65).
  let x0 = 0.4124564 * c0 + 0.3575761 * c1 + 0.1804375 * c2
  let x1 = 0.2126729 * c0 + 0.7151522 * c1 + 0.072175 * c2
  let x2 = 0.0193339 * c0 + 0.119192 * c1 + 0.9503041 * c2
  x0 /= 0.95047
  x2 /= 1.08883
  let f0 = signedPow(x0, CUBE_ROOT_EXP)
  let f1 = signedPow(x1, CUBE_ROOT_EXP)
  let f2 = signedPow(x2, CUBE_ROOT_EXP)
  let lab0 = 116 * f1 - 16
  const lab1 = 500 * (f0 - f1) + plan.tintOffset
  const lab2 = 200 * (f1 - f2) + plan.temperatureOffset
  const darkTarget = (lab0 - plan.midpoint) * 0.2 + 50
  // Perlin smootherstep(midpoint - 30, midpoint + 30, lab0) * 100.
  let t = (lab0 - plan.edge0) / plan.edgeSpan
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const brightTarget = lab0 > 100 ? lab0 : t * t * t * (t * (t * 6 - 15) + 10) * 100
  lab0 = plan.contrastNegative
    ? darkTarget + (lab0 - darkTarget) * plan.amount
    : lab0 + (brightTarget - lab0) * plan.amount
  f1 = (lab0 + 16) / 116
  f0 = lab1 / 500 + f1
  f2 = f1 - lab2 / 200
  x0 = f0 * f0 * f0 * 0.95047
  x1 = f1 * f1 * f1
  x2 = f2 * f2 * f2 * 1.08883
  let r = 3.2404542 * x0 - 1.5371385 * x1 - 0.4985314 * x2
  let g = -0.969266 * x0 + 1.8760108 * x1 + 0.041556 * x2
  let b = 0.0556434 * x0 - 0.2040259 * x1 + 1.0572252 * x2
  if (!extended) {
    r = r < 0 ? 0 : r > 1 ? 1 : r
    g = g < 0 ? 0 : g > 1 ? 1 : g
    b = b < 0 ? 0 : b > 1 ? 1 : b
  }

  // exposureAdjust: Reinhard-like around 10^(2j)-1.
  const j = plan.exposure + delta
  const clampedExp = Math.max(-MAX_EXPOSURE_EXPONENT, Math.min(MAX_EXPOSURE_EXPONENT, 2 * j))
  const k = Math.pow(10, clampedExp) - 1
  const kp1 = k + 1
  if (extended) {
    // Extended-range (wide-gamut/HDR) input keeps linear-light gain instead
    // of the SDR rational curve that would collapse/clip HDR values.
    r *= kp1
    g *= kp1
    b *= kp1
  } else {
    let n = r * LUMA_R + g * LUMA_G + b * LUMA_B
    const negative = Math.min(0, j)
    const m = plan.mBase * (1 + (n * n * negative) / (0.2 - negative))
    r = r + (n - r) * ANCHOR
    g = g + (n - g) * ANCHOR
    b = b + (n - b) * ANCHOR
    if (j < 0) {
      const scale = 1 + j / 16
      r *= scale
      g *= scale
      b *= scale
      n *= scale
    }
    r = (r * kp1) / (r * k + 1)
    g = (g * kp1) / (g * k + 1)
    b = (b * kp1) / (b * k + 1)
    n = (n * kp1) / (n * k + 1)
    r = r + (r - n) * m
    g = g + (g - n) * m
    b = b + (b - n) * m
    r = r < 0 ? 0 : r > 1 ? 1 : r
    g = g < 0 ? 0 : g > 1 ? 1 : g
    b = b < 0 ? 0 : b > 1 ? 1 : b
  }

  // saturationAdjust: globalColor.
  const p = plan.color
  const n2 = r * LUMA_R + g * LUMA_G + b * LUMA_B
  if (p <= 0) {
    r = r - (n2 - r) * p
    g = g - (n2 - g) * p
    b = b - (n2 - b) * p
  } else {
    let k2: number
    if (extended) {
      // Extended range has no fixed SDR white ceiling to clip against.
      k2 = Math.min(1 + p, 2)
    } else {
      const q = n2 / (n2 - Math.min(r, g, b) + 1e-6)
      const rr = (1 - n2) / (Math.max(r, g, b) - n2 + 1e-6)
      k2 = Math.min(1 + (Math.min(q, rr) - 1) * p, 2)
    }
    const f = 1 - k2
    r = r + (n2 - r) * f
    g = g + (n2 - g) * f
    b = b + (n2 - b) * f
  }
  if (!extended) {
    r = r < 0 ? 0 : r > 1 ? 1 : r
    g = g < 0 ? 0 : g > 1 ? 1 : g
    b = b < 0 ? 0 : b > 1 ? 1 : b
  }
  out[0] = r
  out[1] = g
  out[2] = b
}

/** True when the paint carries a finite non-identity adjustment on any
 * slider consumed by the adjust core (non-finite inputs and carried-only
 * fields never force a no-op or NaN-poisoning adjust pass). */
export function imageAdjustActive(a: ImageAdjust | undefined): a is ImageAdjust {
  return (
    !!a &&
    (activeSlider(a.exposure) ||
      activeSlider(a.contrast) ||
      activeSlider(a.temperature) ||
      activeSlider(a.tint) ||
      activeSlider(a.highlights) ||
      activeSlider(a.shadows) ||
      activeSlider(a.color))
  )
}

/** Straight-alpha RGB in [0,1] → adjusted RGB. `linear` selects the
 * working-space core (managed documents) vs the full sRGB pipeline.
 * Identity returns the input exactly, mirroring the kernel gate. */
export function applyImageAdjust(
  rgb: readonly number[],
  a: ImageAdjust,
  linear: boolean,
): number[] {
  if (!imageAdjustActive(a)) return [...rgb]
  const plan = createAdjustPlan(a)
  const extended = rgb[0] < 0 || rgb[0] > 1 || rgb[1] < 0 || rgb[1] > 1 || rgb[2] < 0 || rgb[2] > 1
  let c0 = rgb[0]
  let c1 = rgb[1]
  let c2 = rgb[2]
  if (!linear) {
    c0 = signedPow(c0, SRGB_GAMMA)
    c1 = signedPow(c1, SRGB_GAMMA)
    c2 = signedPow(c2, SRGB_GAMMA)
  }
  const out = [0, 0, 0]
  applyCoreScalar(plan, c0, c1, c2, out, extended)
  if (!linear) {
    out[0] = signedPow(out[0], SRGB_INV_GAMMA)
    out[1] = signedPow(out[1], SRGB_INV_GAMMA)
    out[2] = signedPow(out[2], SRGB_INV_GAMMA)
  }
  return out
}

/** Stable cache tag: two adjustments with equal slider values share one
 * uploaded texture, any change re-uploads. */
export function imageAdjustTag(a: ImageAdjust): string {
  return [
    a.exposure,
    a.contrast,
    a.temperature,
    a.tint,
    a.highlights,
    a.shadows,
    a.color,
    a.highlightShadowThreshold ?? 0.5,
    a.detail ?? 0,
    a.vignette ?? 0,
    a.brightness ?? 0,
  ].join(',')
}

/** Round-half-to-even on non-negative values (the byte boundary the renderer
 * uses elsewhere, e.g. factory.ts straightAlpha). */
const roundTiesEvenByte = (x: number) => {
  const q = Math.floor(x)
  const fraction = x - q
  return q + (fraction > 0.5 || (fraction === 0.5 && q % 2 === 1) ? 1 : 0)
}

/** Exact (alpha, premultiplied byte) → `clamp01(byte/alpha)^2.2` cache for the
 * RGBA8 sRGB input gamma. Entries are computed with the same f64 Math.pow as
 * the scalar path, so lookups are bit-identical; rows are filled lazily so an
 * opaque image only pays 256 powers once. */
let premulSrgbPowTable: Float64Array | null = null
const premulSrgbPowRows = new Uint8Array(256)
function getPremulSrgbPowTable(): Float64Array {
  let table = premulSrgbPowTable
  if (table === null) table = premulSrgbPowTable = new Float64Array(256 * 256)
  return table
}
function fillPremulSrgbRow(table: Float64Array, alpha: number): void {
  const base = alpha << 8
  for (let byte = 0; byte < 256; byte++) {
    const v = byte / alpha
    table[base | byte] = Math.pow(v > 1 ? 1 : v, SRGB_GAMMA)
  }
  premulSrgbPowRows[alpha] = 1
}

/** Adjust premultiplied RGBA8 texels out-of-place: unpremultiply, apply the
 * sRGB pipeline, premultiply and quantize once. */
export function adjustRgba8Premultiplied(
  bytes: Uint8Array,
  a: ImageAdjust,
): Uint8Array {
  const out = new Uint8Array(bytes.length)
  if (!imageAdjustActive(a)) {
    for (let i = 0; i < bytes.length; i += 4) {
      const alpha = bytes[i + 3]
      if (!alpha) continue
      out[i] = bytes[i]
      out[i + 1] = bytes[i + 1]
      out[i + 2] = bytes[i + 2]
      out[i + 3] = alpha
    }
    return out
  }
  const plan = createAdjustPlan(a)
  const tmp = [0, 0, 0]
  const table = getPremulSrgbPowTable()
  for (let i = 0; i < bytes.length; i += 4) {
    const alpha = bytes[i + 3]
    if (!alpha) {
      out[i + 3] = 0
      continue
    }
    if (!premulSrgbPowRows[alpha]) fillPremulSrgbRow(table, alpha)
    const lutBase = alpha << 8
    applyCoreScalar(plan, table[lutBase | bytes[i]], table[lutBase | bytes[i + 1]], table[lutBase | bytes[i + 2]], tmp, false)
    // RGBA8 storage is bounded SDR; quantize the unclamped core back into bytes.
    out[i] = roundTiesEvenByte(clamp01(signedPow(tmp[0], SRGB_INV_GAMMA)) * alpha)
    out[i + 1] = roundTiesEvenByte(clamp01(signedPow(tmp[1], SRGB_INV_GAMMA)) * alpha)
    out[i + 2] = roundTiesEvenByte(clamp01(signedPow(tmp[2], SRGB_INV_GAMMA)) * alpha)
    out[i + 3] = alpha
  }
  return out
}

/** Adjust premultiplied RGBA32F texels out-of-place. `linear` selects the
 * linear-light working core (linear-light managed docs / HDR) versus the
 * gamma 2.2 encoded core used by gamma-encoded Display P3 compositing. */
export function adjustLinearPremultiplied(
  values: Float32Array,
  a: ImageAdjust,
  linear = true,
): Float32Array {
  const out = new Float32Array(values.length)
  if (!imageAdjustActive(a)) {
    for (let i = 0; i < values.length; i += 4) {
      const alpha = values[i + 3]
      if (!Number.isFinite(alpha) || !(alpha > 0)) continue
      out[i] = values[i]
      out[i + 1] = values[i + 1]
      out[i + 2] = values[i + 2]
      out[i + 3] = alpha
    }
    return out
  }
  const plan = createAdjustPlan(a)
  const tmp = [0, 0, 0]
  for (let i = 0; i < values.length; i += 4) {
    const alpha = values[i + 3]
    if (!Number.isFinite(alpha) || !(alpha > 0)) continue
    let c0 = values[i] / alpha
    let c1 = values[i + 1] / alpha
    let c2 = values[i + 2] / alpha
    if (!Number.isFinite(c0) || !Number.isFinite(c1) || !Number.isFinite(c2)) continue
    const extended = c0 < 0 || c0 > 1 || c1 < 0 || c1 > 1 || c2 < 0 || c2 > 1
    if (!linear) {
      c0 = signedPow(c0, SRGB_GAMMA)
      c1 = signedPow(c1, SRGB_GAMMA)
      c2 = signedPow(c2, SRGB_GAMMA)
    }
    applyCoreScalar(plan, c0, c1, c2, tmp, extended)
    if (!linear) {
      tmp[0] = signedPow(tmp[0], SRGB_INV_GAMMA)
      tmp[1] = signedPow(tmp[1], SRGB_INV_GAMMA)
      tmp[2] = signedPow(tmp[2], SRGB_INV_GAMMA)
    }
    out[i] = tmp[0] * alpha
    out[i + 1] = tmp[1] * alpha
    out[i + 2] = tmp[2] * alpha
    out[i + 3] = alpha
  }
  return out
}
