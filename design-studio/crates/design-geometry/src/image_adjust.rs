use serde::{Deserialize, Serialize};
use std::marker::PhantomData;

/// Rec. 709 luminance weights, GLSL `const vec3 a=vec3(0.2126,0.7152,0.0722)`.
const LUMA: [f32; 3] = [0.2126, 0.7152, 0.0722];

fn dot_luma(c: [f32; 3]) -> f32 {
    c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2]
}

/// Sign-preserving power, so extended-range wide-gamut channels (negative
/// Display P3 components / HDR values) stay finite instead of turning NaN.
fn signed_pow(v: f32, exponent: f32) -> f32 {
    if v == 0.0 || v.is_nan() {
        if v.is_nan() { f32::NAN } else { v }
    } else if v < 0.0 {
        -(-v).powf(exponent)
    } else {
        v.powf(exponent)
    }
}

/// GLSL `b` / WGSL `hb`: sRGB-encoded → gamma 2.2 "linear".
fn srgb_to_linear(c: [f32; 3]) -> [f32; 3] {
    c.map(|v| signed_pow(v, 2.2))
}

/// GLSL `d` / WGSL `hf`: gamma 2.2 "linear" → sRGB encoding.
fn linear_to_srgb(c: [f32; 3]) -> [f32; 3] {
    c.map(|v| signed_pow(v, 1.0 / 2.2))
}

/// GLSL `e` / WGSL `hj`: soft-thresholded highlight/shadow exposure delta.
/// `h = luminance - threshold^2.2` in linear light; a bounded sigmoid
/// `0.75h/√(1+4h²)` ∈ (-0.375, 0.375) scales `highlights` above the
/// threshold and `-shadows·0.999` below it. The delta later feeds the
/// exposure stage as `globalExposure + delta`. `threshold_pow` is that power,
/// which is the same for every texel of an image.
fn highlight_shadow_delta(c: [f32; 3], shadows: f32, highlights: f32, threshold_pow: f32) -> f32 {
    let h = dot_luma(c) - threshold_pow;
    let scale = if h > 0.0 {
        highlights
    } else {
        -shadows * 0.999
    };
    0.75 * h / (1.0 + 4.0 * h * h).sqrt() * scale
}

/// GLSL `s` / WGSL `jl`: Perlin smootherstep with clamped edges.
fn smootherstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

/// Continuous extension of the SDR Reinhard exposure scalar map outside
/// `[0, 1]` so wide-gamut negative channels and HDR values above `1.0` match
/// the SDR boundary continuously without a step discontinuity while staying
/// strictly monotone in both value and exposure and preserving linear-light
/// HDR gain for bright values.
fn expose_extended_scalar(v: f32, j: f32, k: f32, kp1: f32) -> f32 {
    if !v.is_finite() || !j.is_finite() || !k.is_finite() || !kp1.is_finite() {
        return v * kp1;
    }
    let scale = if j < 0.0 { 1.0 + j / 16.0 } else { 1.0 };
    let denom1 = scale * k + 1.0;
    if !(scale > 0.0 && kp1 > 0.0 && denom1 > 0.0) {
        return v * kp1;
    }
    let linear_gain = scale * kp1;
    if v < 0.0 {
        return v * linear_gain;
    }
    if v <= 1.0 {
        let vs = v * scale;
        return vs * kp1 / (vs * k + 1.0);
    }
    let g1 = linear_gain / denom1;
    g1 + (v - 1.0) * linear_gain
}

/// GLSL `i` / WGSL `ht`: exposure as an inverted Reinhard-like curve around
/// `k = 10^(2j) − 1`, preserving saturation through the luminance anchor `n`
/// (restored with a contrast-dependent factor `m`; negative exposure also
/// pre-scales by `1 + j/16`).
fn exposure_adjust(mut c: [f32; 3], j: f32, k: f32, extended: bool) -> [f32; 3] {
    const SATURATION_ANCHOR: f32 = 0.75;
    let kp1 = k + 1.0;
    let mut m = 1.0 / (1.0 - SATURATION_ANCHOR) - 1.0;
    let mut n = dot_luma(c);
    let negative = j.min(0.0);
    let n_sat = if extended { n.clamp(0.0, 1.0) } else { n };
    m *= 1.0 + n_sat * n_sat * negative / (0.2 - negative);
    for channel in &mut c {
        *channel += (n - *channel) * SATURATION_ANCHOR;
    }
    if extended {
        for channel in &mut c {
            *channel = expose_extended_scalar(*channel, j, k, kp1);
        }
        n = expose_extended_scalar(n, j, k, kp1);
    } else {
        if j < 0.0 {
            let scale = 1.0 + j / 16.0;
            for channel in &mut c {
                *channel *= scale;
            }
            n *= scale;
        }
        for channel in &mut c {
            *channel *= kp1 / (*channel * k + 1.0);
        }
        n *= kp1 / (n * k + 1.0);
    }
    for channel in &mut c {
        *channel += (*channel - n) * m;
    }
    c
}

/// GLSL `o` / WGSL `iv`: saturation (`globalColor`, clamped to [-1,1] by the
/// caller exactly like the shader). Negative desaturates towards luminance;
/// positive pushes away, capped by the headroom to the min/max channel
/// (factors `q`,`r`) and an absolute cap of 2.
fn saturation_adjust(mut c: [f32; 3], p: f32, extended: bool) -> [f32; 3] {
    let n = dot_luma(c);
    if p <= 0.0 {
        for channel in &mut c {
            *channel -= (n - *channel) * p;
        }
    } else if extended {
        // Extended range has no fixed SDR white ceiling to clip against;
        // scale chroma around luminance without a negative headroom ratio.
        let k = (1.0 + p).min(2.0);
        for channel in &mut c {
            *channel += (n - *channel) * (1.0 - k);
        }
    } else {
        let q = n / (n - c[0].min(c[1]).min(c[2]) + 1e-6);
        let r = (1.0 - n) / (c[0].max(c[1]).max(c[2]) - n + 1e-6);
        // mix(1.0, min(q,r), p) expanded, then min(k, 2.0).
        let k = (1.0 + (q.min(r) - 1.0) * p).min(2.0);
        for channel in &mut c {
            *channel += (n - *channel) * (1.0 - k);
        }
    }
    c
}

/// GLSL `w` / WGSL `jr`: temperature/tint/contrast in CIE Lab (D65 white).
/// `a += 30·tint` (green↔magenta), `b += 30·temperature` (blue↔warm); the
/// L channel is remapped around `threshold·100` — negative contrast pulls
/// towards `(L-ac)·0.2+50`, positive pushes through a ±30 smootherstep S-curve.
/// Matrices are the standard sRGB↔XYZ set written out per channel (GLSL's
/// column-major `mat3(...)` constructor produces exactly these row forms).
#[allow(clippy::too_many_arguments)]
fn lab_adjust(
    c: [f32; 3],
    temperature: f32,
    tint: f32,
    contrast: f32,
    threshold: f32,
) -> [f32; 3] {
    // Linear RGB → XYZ (columns (0.4124564,0.2126729,0.0193339) … as row form).
    let mut xyz = [
        0.4124564 * c[0] + 0.3575761 * c[1] + 0.1804375 * c[2],
        0.2126729 * c[0] + 0.7151522 * c[1] + 0.0721750 * c[2],
        0.0193339 * c[0] + 0.1191920 * c[1] + 0.9503041 * c[2],
    ];
    xyz[0] /= 0.95047;
    xyz[2] /= 1.08883;
    // f(t) = t^(1/3) exactly as pow(x, 1.0f/3.0) → 0.33333334 in f32.
    let mut f = xyz.map(|v| signed_pow(v, 1.0 / 3.0));
    let mut lab = [
        116.0 * f[1] - 16.0,
        500.0 * (f[0] - f[1]),
        200.0 * (f[1] - f[2]),
    ];
    lab[1] += 30.0 * tint;
    lab[2] += 30.0 * temperature;
    let midpoint = threshold * 100.0;
    const HALF_WIDTH: f32 = 30.0;
    let dark_target = (lab[0] - midpoint) * 0.2 + 50.0;
    let bright_target = if lab[0] > 100.0 {
        lab[0]
    } else {
        smootherstep(midpoint - HALF_WIDTH, midpoint + HALF_WIDTH, lab[0]) * 100.0
    };
    let amount = if contrast < 0.0 {
        contrast + 1.0
    } else {
        contrast
    };
    // mix(ae, af, ag) expanded.
    lab[0] = if contrast < 0.0 {
        dark_target + (lab[0] - dark_target) * amount
    } else {
        lab[0] + (bright_target - lab[0]) * amount
    };
    f[1] = (lab[0] + 16.0) / 116.0;
    f[0] = lab[1] / 500.0 + f[1];
    f[2] = f[1] - lab[2] / 200.0;
    let mut xyz = f.map(|v| v * v * v);
    xyz[0] *= 0.95047;
    xyz[2] *= 1.08883;
    // XYZ → linear RGB.
    [
        3.2404542 * xyz[0] - 1.5371385 * xyz[1] - 0.4985314 * xyz[2],
        -0.9692660 * xyz[0] + 1.8760108 * xyz[1] + 0.0415560 * xyz[2],
        0.0556434 * xyz[0] - 0.2040259 * xyz[1] + 1.0572252 * xyz[2],
    ]
}

/// Authored image adjustments on an image paint. Field names and order follow
/// the Figma uniform block
/// (`struct UniformBlock{… globalTint, globalColor, globalShadows,
/// globalHighlights, globalExposure, globalTemperature, globalContrast,
/// highlightShadowThreshold …}`); all sliders span [-1, 1].
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct ImageAdjust {
    /// `globalExposure`: `10^(2j)-1` Reinhard-like curve; negative also
    /// desaturates and pre-scales by `1+j/16`.
    #[serde(default)]
    pub exposure: f64,
    /// `globalContrast`: Lab L S-curve around the threshold.
    #[serde(default)]
    pub contrast: f64,
    /// `globalTemperature`: Lab b+ axis (warm/yellow positive).
    #[serde(default)]
    pub temperature: f64,
    /// `globalTint`: Lab a+ axis (magenta positive).
    #[serde(default)]
    pub tint: f64,
    /// `globalHighlights`: lifts pixels above the threshold.
    #[serde(default)]
    pub highlights: f64,
    /// `globalShadows`: lifts pixels below the threshold.
    #[serde(default)]
    pub shadows: f64,
    /// `globalColor`: saturation; the shader clamps it to [-1,1].
    #[serde(default)]
    pub color: f64,
    /// `highlightShadowThreshold`: mid-gray split (Lab L = value·100). The
    /// CPU-side default is not observable; 0.5 (L=50) is our documented
    /// assumption and the fixed UI value.
    #[serde(
        default = "mid_threshold",
        rename = "highlightShadowThreshold",
        alias = "highlight_shadow_threshold"
    )]
    pub highlight_shadow_threshold: f64,
    /// kiwi `PaintFilterMessage.detail` (ordinal 3). Present in the wire
    /// schema; the engine-side render uniform for it was not recovered, so
    /// the authored value is carried (and round-trips) without changing the
    /// seven-consumer pipeline above.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub detail: f64,
    /// kiwi `PaintFilterMessage.vignette` (ordinal 6). Carried verbatim;
    /// not consumed by the ported shader math yet.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub vignette: f64,
    /// kiwi `PaintFilterMessage.brightness` (ordinal 10). Carried verbatim;
    /// not consumed by the ported shader math yet.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub brightness: f64,
}

fn is_zero(value: &f64) -> bool {
    *value == 0.0
}

fn mid_threshold() -> f64 {
    0.5
}

impl ImageAdjust {
    pub const fn mid_threshold() -> f64 {
        0.5
    }
    /// True when the seven rendered sliders are all zero (the render pipeline is
    /// an exact bit-preserving no-op regardless of carried-only wire fields).
    pub fn is_render_identity(&self) -> bool {
        self.exposure == 0.0
            && self.contrast == 0.0
            && self.temperature == 0.0
            && self.tint == 0.0
            && self.highlights == 0.0
            && self.shadows == 0.0
            && self.color == 0.0
    }
    /// True when both rendered sliders and carried-only wire fields
    /// (`detail`/`vignette`/`brightness`) are zero, so serialization and
    /// importers may omit the adjustment block without losing authored data.
    pub fn is_serialized_identity(&self) -> bool {
        self.is_render_identity()
            && self.detail == 0.0
            && self.vignette == 0.0
            && self.brightness == 0.0
    }
    /// All sliders at zero is a no-op for every threshold value, so old
    /// documents render unchanged whether or not a threshold round-tripped.
    /// The three carried-only fields (detail/vignette/brightness) join the
    /// identity check so a non-zero authored value is still preserved by the
    /// importer instead of collapsing to "no adjustment".
    pub fn is_identity(&self) -> bool {
        self.is_serialized_identity()
    }
    /// Sliders span [-1,1] (the shader itself clamps `globalColor` to that
    /// range; exposure's `10^(2j)` saturates beyond it); the threshold is a
    /// [0,1] luminance split.
    pub fn validate(&self) -> bool {
        [
            self.exposure,
            self.contrast,
            self.temperature,
            self.tint,
            self.highlights,
            self.shadows,
            self.color,
            self.detail,
            self.vignette,
            self.brightness,
        ]
        .iter()
        .all(|v| v.is_finite() && (-1.0..=1.0).contains(v))
            && self.highlight_shadow_threshold.is_finite()
            && (0.0..=1.0).contains(&self.highlight_shadow_threshold)
    }
    /// Resolve the texel-invariant parts once, for a caller that adjusts a
    /// whole image. Per texel this is `apply_srgb` and `apply_linear` bit for
    /// bit.
    pub fn prepare(&self) -> PreparedAdjust<'_> {
        PreparedAdjust {
            core: PreparedCore::new(self, self.is_render_identity()),
            _marker: PhantomData,
        }
    }
    /// Owning prepared form for a sampler that keeps one authored adjustment
    /// across many pixels. Render identity has no prepared form because it
    /// stays on the untouched fast path.
    pub fn prepare_owned(&self) -> Option<PreparedImageAdjust> {
        (!self.is_render_identity()).then(|| PreparedImageAdjust {
            core: PreparedCore::new(self, false),
        })
    }
    /// Full image-adjust `ah` pipeline for sRGB-encoded input (SDR byte texels):
    /// gamma 2.2 bookends around the linear core.
    pub fn apply_srgb(&self, rgb: [f32; 3]) -> [f32; 3] {
        self.prepare().apply_srgb(rgb)
    }
    /// Linear core only, for texels stored in the linear working space
    /// (color-managed documents). Extended-range channels stay unclamped.
    pub fn apply_linear(&self, rgb: [f32; 3]) -> [f32; 3] {
        self.prepare().apply_linear(rgb)
    }
}

/// The texel-invariant parts of the pipeline for one authored adjustment.
/// `threshold^2.2` is the same for every texel, and with no highlight or
/// shadow lift the exposure argument is too, so both powers are taken once
/// per image instead of once per texel. The stored exposure power is used
/// only when the argument compares equal to the one it was taken for, which
/// is exactly the case of a zero lift: `scale` is then a signed zero and
/// `exposure + delta` compares equal to `exposure`. Any other argument, a
/// NaN lift included, still takes its own power.
#[derive(Clone, Copy, Debug)]
pub struct PreparedAdjust<'a> {
    core: PreparedCore,
    _marker: PhantomData<&'a ImageAdjust>,
}

impl PreparedAdjust<'_> {
    /// Full image-adjust `ah` pipeline for sRGB-encoded input (SDR byte
    /// texels): gamma 2.2 bookends around the linear core.
    pub fn apply_srgb(&self, rgb: [f32; 3]) -> [f32; 3] {
        self.core.apply_srgb(rgb)
    }
    /// Linear core only, for texels stored in the linear working space
    /// (color-managed documents). Extended-range channels stay unclamped.
    pub fn apply_linear(&self, rgb: [f32; 3]) -> [f32; 3] {
        self.core.apply_linear(rgb)
    }
}

/// Owning prepared form for callers that retain an adjustment across many
/// texels, such as the kernel sampler. Stores the same texel-invariant powers
/// as [`PreparedAdjust`] plus every slider pre-cast to the f32 pipeline inputs,
/// and represents only non-identity adjustments.
#[derive(Clone, Copy, Debug)]
pub struct PreparedImageAdjust {
    core: PreparedCore,
}

impl PreparedImageAdjust {
    /// Full image-adjust `ah` pipeline for sRGB-encoded input (SDR byte
    /// texels): gamma 2.2 bookends around the linear core.
    pub fn apply_srgb(&self, rgb: [f32; 3]) -> [f32; 3] {
        self.core.apply_srgb(rgb)
    }
    /// Linear core only, for texels stored in the linear working space
    /// (color-managed documents). Extended-range channels stay unclamped.
    pub fn apply_linear(&self, rgb: [f32; 3]) -> [f32; 3] {
        self.core.apply_linear(rgb)
    }
}

/// Shared texel-invariant values and core math for both prepared forms.
#[derive(Clone, Copy, Debug)]
struct PreparedCore {
    identity: bool,
    threshold_pow: f32,
    /// `(j, 10^(2j) - 1)` when no lift can change `j`.
    exposure_power: Option<(f32, f32)>,
    exposure: f32,
    contrast: f32,
    temperature: f32,
    tint: f32,
    highlights: f32,
    shadows: f32,
    threshold: f32,
    color: f32,
}

impl PreparedCore {
    fn new(adjust: &ImageAdjust, identity: bool) -> Self {
        let exposure = adjust.exposure as f32;
        Self {
            identity,
            threshold_pow: (adjust.highlight_shadow_threshold as f32).powf(2.2),
            exposure_power: (adjust.highlights == 0.0 && adjust.shadows == 0.0)
                .then_some((exposure, 10_f32.powf(2.0 * exposure) - 1.0)),
            exposure,
            contrast: adjust.contrast as f32,
            temperature: adjust.temperature as f32,
            tint: adjust.tint as f32,
            highlights: adjust.highlights as f32,
            shadows: adjust.shadows as f32,
            threshold: adjust.highlight_shadow_threshold as f32,
            color: adjust.color as f32,
        }
    }
    fn apply_srgb(&self, rgb: [f32; 3]) -> [f32; 3] {
        if self.identity {
            return rgb;
        }
        let extended = rgb.iter().any(|v| *v < 0.0 || *v > 1.0);
        linear_to_srgb(self.apply_core(srgb_to_linear(rgb), extended))
    }
    fn apply_linear(&self, rgb: [f32; 3]) -> [f32; 3] {
        if self.identity {
            return rgb;
        }
        let extended = rgb.iter().any(|v| *v < 0.0 || *v > 1.0);
        self.apply_core(rgb, extended)
    }
    /// The linear-light core shared by both storage domains: GLSL `ah` minus
    /// the two gamma bookends. SDR inputs keep the historical bounded curve;
    /// wide-gamut/HDR inputs stay unclamped through every stage.
    fn apply_core(&self, c: [f32; 3], extended: bool) -> [f32; 3] {
        let delta = highlight_shadow_delta(c, self.shadows, self.highlights, self.threshold_pow);
        let c = lab_adjust(
            c,
            self.temperature,
            self.tint,
            self.contrast,
            self.threshold,
        );
        let c = if extended { c } else { c.map(|v| v.clamp(0.0, 1.0)) };
        let j = self.exposure + delta;
        let k = match self.exposure_power {
            Some((at, k)) if j == at => k,
            _ => 10_f32.powf(2.0 * j) - 1.0,
        };
        let c = exposure_adjust(c, j, k, extended);
        let c = if extended { c } else { c.map(|v| v.clamp(0.0, 1.0)) };
        let c = saturation_adjust(c, self.color.clamp(-1.0, 1.0), extended);
        if extended { c } else { c.map(|v| v.clamp(0.0, 1.0)) }
    }
}

#[cfg(test)]
mod prepared_tests {
    use super::{
        ImageAdjust, dot_luma, exposure_adjust, lab_adjust, linear_to_srgb, saturation_adjust,
        srgb_to_linear,
    };

    /// The pipeline with both powers taken per texel, as it was before
    /// [`ImageAdjust::prepare`].
    fn reference(adjust: &ImageAdjust, rgb: [f32; 3], srgb: bool) -> [f32; 3] {
        if adjust.is_render_identity() {
            return rgb;
        }
        let extended = rgb.iter().any(|v| *v < 0.0 || *v > 1.0);
        let c = if srgb { srgb_to_linear(rgb) } else { rgb };
        let threshold = adjust.highlight_shadow_threshold as f32;
        let h = dot_luma(c) - threshold.powf(2.2);
        let scale = if h > 0.0 {
            adjust.highlights as f32
        } else {
            -(adjust.shadows as f32) * 0.999
        };
        let delta = 0.75 * h / (1.0 + 4.0 * h * h).sqrt() * scale;
        let c = lab_adjust(
            c,
            adjust.temperature as f32,
            adjust.tint as f32,
            adjust.contrast as f32,
            threshold,
        );
        let c = if extended { c } else { c.map(|v| v.clamp(0.0, 1.0)) };
        let j = adjust.exposure as f32 + delta;
        let c = exposure_adjust(c, j, 10_f32.powf(2.0 * j) - 1.0, extended);
        let c = if extended { c } else { c.map(|v| v.clamp(0.0, 1.0)) };
        let c = saturation_adjust(c, (adjust.color as f32).clamp(-1.0, 1.0), extended);
        let c = if extended { c } else { c.map(|v| v.clamp(0.0, 1.0)) };
        if srgb { linear_to_srgb(c) } else { c }
    }

    /// Bit for bit, except that a NaN equals a NaN: its payload is not a
    /// property of the pipeline, and two compilations of the same expression
    /// may propagate different ones for a texel that is not a number.
    fn same(actual: [f32; 3], expected: [f32; 3]) -> bool {
        actual
            .iter()
            .zip(expected)
            .all(|(a, b)| a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan()))
    }

    fn adjust(
        exposure: f64,
        contrast: f64,
        highlights: f64,
        shadows: f64,
        threshold: f64,
    ) -> ImageAdjust {
        ImageAdjust {
            exposure,
            contrast,
            temperature: 0.3,
            tint: -0.2,
            highlights,
            shadows,
            color: 0.4,
            highlight_shadow_threshold: threshold,
            ..ImageAdjust::default()
        }
    }

    #[test]
    fn prepared_matches_the_per_texel_powers_bit_for_bit() {
        let specials = [
            0.0f64,
            -0.0,
            0.5,
            1.0,
            -1.0,
            1e-30,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NAN,
        ];
        let mut state = 0x9e37_79b9_7f4a_7c15u64;
        // Any bit pattern: NaN, infinities, negatives and subnormals included.
        fn next(state: &mut u64) -> f32 {
            *state ^= *state << 13;
            *state ^= *state >> 7;
            *state ^= *state << 17;
            f32::from_bits(*state as u32)
        }
        let mut checked = 0u64;
        fn compare(state: &mut u64, checked: &mut u64, adjust: &ImageAdjust) {
            let prepared = adjust.prepare();
            let owned = adjust.prepare_owned();
            assert_eq!(owned.is_some(), !adjust.is_render_identity());
            for _ in 0..8 {
                let rgb = [next(state), next(state), next(state)];
                for srgb in [true, false] {
                    let expected = reference(adjust, rgb, srgb);
                    let actual = if srgb {
                        prepared.apply_srgb(rgb)
                    } else {
                        prepared.apply_linear(rgb)
                    };
                    assert!(
                        same(actual, expected),
                        "{adjust:?} {rgb:?} srgb={srgb} {actual:?} vs {expected:?}"
                    );
                    let direct = if srgb {
                        adjust.apply_srgb(rgb)
                    } else {
                        adjust.apply_linear(rgb)
                    };
                    assert!(same(direct, expected), "{adjust:?} {rgb:?} srgb={srgb}");
                    if let Some(owned) = owned {
                        let owned_actual = if srgb {
                            owned.apply_srgb(rgb)
                        } else {
                            owned.apply_linear(rgb)
                        };
                        assert!(
                            same(owned_actual, expected),
                            "owned {adjust:?} {rgb:?} srgb={srgb} {owned_actual:?} vs {expected:?}"
                        );
                    }
                    *checked += 1;
                }
            }
        }
        for exposure in specials
            .iter()
            .copied()
            .chain((0..=10).map(|i| -1.0 + i as f64 / 5.0))
        {
            for highlights in specials
                .iter()
                .copied()
                .chain((0..=5).map(|i| i as f64 / 5.0))
            {
                for shadows in [0.0, -0.0, 0.1, 0.5, 0.999, -0.4, f64::NAN, 1e300] {
                    for threshold in [0.0, 0.5, 0.75, 1.0, 2.0, 1e30, f64::NAN, -0.5] {
                        compare(
                            &mut state,
                            &mut checked,
                            &adjust(exposure, 0.25, highlights, shadows, threshold),
                        );
                        compare(
                            &mut state,
                            &mut checked,
                            &adjust(exposure, -0.75, highlights, shadows, threshold),
                        );
                    }
                }
            }
        }
        // Everything random, sliders and texels alike.
        for _ in 0..16_000 {
            let threshold = (next(&mut state) as f64).abs() % 2.0;
            let (exposure, contrast) = (next(&mut state) as f64, next(&mut state) as f64);
            let (highlights, shadows) = (next(&mut state) as f64, next(&mut state) as f64);
            compare(
                &mut state,
                &mut checked,
                &adjust(exposure, contrast, highlights, shadows, threshold),
            );
        }
        assert!(checked > 500_000, "{checked} texels");
    }

    #[test]
    fn linear_extended_range_preserves_wide_gamut_and_hdr_channels() {
        use super::ImageAdjust;
        // Display P3 red in linear sRGB working space has a >1 red and negative
        // green/blue; HDR white exceeds 1. None may be clamped back to [0,1].
        let p3_red = [1.2249_f32, -0.0421, -0.0196];
        let hdr_white = [4.0_f32, 4.0, 4.0];
        for adjust in [
            ImageAdjust {
                exposure: 0.3,
                ..ImageAdjust::default()
            },
            ImageAdjust {
                contrast: 0.3,
                ..ImageAdjust::default()
            },
            ImageAdjust {
                color: 0.4,
                ..ImageAdjust::default()
            },
            ImageAdjust {
                contrast: 0.25,
                exposure: 0.2,
                temperature: 0.2,
                tint: -0.15,
                highlights: 0.3,
                shadows: 0.2,
                color: 0.35,
                ..ImageAdjust::default()
            },
        ] {
            let red = adjust.apply_linear(p3_red);
            assert!(
                red.iter().any(|v| *v < 0.0 || *v > 1.0),
                "P3 wide-gamut channels clamped to [0,1]: {red:?} ({adjust:?})"
            );
            let hdr = adjust.apply_linear(hdr_white);
            assert!(hdr[0] > 1.0, "HDR channel clamped: {hdr:?} ({adjust:?})");
            // Extended math must stay finite.
            assert!(red.iter().chain(hdr.iter()).all(|v| v.is_finite()));
        }
        // Positive exposure on an encoded P3 document round-trips through the
        // sRGB bookends without treating gamma-encoded channels as linear.
        let enc = ImageAdjust {
            exposure: 0.23,
            ..ImageAdjust::default()
        };
        let encoded = enc.apply_srgb([0.5, 0.5, 0.5]);
        assert!(encoded[0] > 0.5 && encoded[0] < 0.8, "{encoded:?}");
    }

    #[test]
    fn exposure_transitions_continuously_across_sdr_hdr_and_wide_gamut_boundaries() {
        for exposure in [0.5_f64, 0.25, -0.5, 1.0, -1.0] {
            let adjust = ImageAdjust {
                exposure,
                ..ImageAdjust::default()
            };
            let sdr_white = adjust.apply_linear([1.0, 1.0, 1.0]);
            let hdr_just_above = adjust.apply_linear([1.0001, 1.0001, 1.0001]);
            for ch in 0..3 {
                assert!(hdr_just_above[ch].is_finite());
                assert!(
                    (hdr_just_above[ch] - sdr_white[ch]).abs() < 0.02,
                    "exposure={exposure} ch={ch}: sdr={sdr_white:?} hdr={hdr_just_above:?}"
                );
            }
            let sdr_black = adjust.apply_linear([0.0, 0.0, 0.0]);
            let p3_black = adjust.apply_linear([-0.0001, -0.0001, -0.0001]);
            for ch in 0..3 {
                assert!(p3_black[ch].is_finite());
                assert!(
                    (p3_black[ch] - sdr_black[ch]).abs() < 0.015,
                    "exposure={exposure} ch={ch}: sdr={sdr_black:?} p3={p3_black:?}"
                );
            }
            // Direct exposure_adjust continuity across the extended flag switch at [0.5, 0.5, 0.0].
            let j = exposure as f32;
            let k = 10_f32.powf(2.0 * j) - 1.0;
            let sdr_edge = exposure_adjust([0.5, 0.5, 0.0], j, k, false);
            let p3_just_below = exposure_adjust([0.5, 0.5, -0.0001], j, k, true);
            for ch in 0..3 {
                assert!(p3_just_below[ch].is_finite());
                assert!(
                    (p3_just_below[ch] - sdr_edge[ch]).abs() < 0.01,
                    "exposure={exposure} ch={ch}: sdr={sdr_edge:?} p3={p3_just_below:?}"
                );
            }
        }
        // Positive exposure brightens HDR white; negative exposure darkens it.
        let hdr = [4.0_f32, 4.0, 4.0];
        let brighter = ImageAdjust {
            exposure: 0.5,
            ..ImageAdjust::default()
        }
        .apply_linear(hdr);
        let darker = ImageAdjust {
            exposure: -0.5,
            ..ImageAdjust::default()
        }
        .apply_linear(hdr);
        assert!(brighter[0] > hdr[0], "{brighter:?}");
        assert!(darker[0] < hdr[0] && darker[0] > 0.0, "{darker:?}");
    }

    #[test]
    fn carried_only_fields_preserve_serialized_identity_without_drifting_pixels() {
        let carried_only = ImageAdjust {
            detail: 0.5,
            vignette: -0.25,
            brightness: 0.1,
            ..ImageAdjust::default()
        };
        assert!(!carried_only.is_serialized_identity());
        assert!(!carried_only.is_identity());
        assert!(carried_only.is_render_identity());
        assert!(carried_only.prepare_owned().is_none());

        let sample = [0.5_f32, 0.25, 0.75];
        assert_eq!(
            carried_only.apply_srgb(sample).map(f32::to_bits),
            sample.map(f32::to_bits)
        );
        assert_eq!(
            carried_only.apply_linear(sample).map(f32::to_bits),
            sample.map(f32::to_bits)
        );
        // Negative control: setting a rendered slider must still activate prepare_owned.
        let rendered = ImageAdjust {
            exposure: 0.2,
            ..carried_only
        };
        assert!(!rendered.is_render_identity());
        assert!(rendered.prepare_owned().is_some());
    }
}
