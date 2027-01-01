//! Premultiplied extended-range float32 RGBA pixel algebra and W3C blend modes.
//! Extracted into `design-foundation` (`#![forbid(unsafe_code)]`) so both the
//! memory-accounted surface engine (`design-color`) and the audited C/C++ SIMD
//! kernel crate (`design-native-accel`) share one `#[repr(transparent)]` type.

pub fn valid_mode(mode: &str) -> bool {
    BlendMode::from_name(mode) != BlendMode::Other
}

/// Parsed once per paint/composite, outside pixel loops. Unknown names keep
/// the legacy source-channel fallback used by the public string API.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlendMode {
    Normal,
    Multiply,
    Screen,
    Overlay,
    Darken,
    Lighten,
    ColorDodge,
    ColorBurn,
    HardLight,
    SoftLight,
    Difference,
    Exclusion,
    Hue,
    Saturation,
    Color,
    Luminosity,
    LinearBurn,
    LinearDodge,
    PlusLighter,
    PlusDarker,
    Other,
}

impl BlendMode {
    pub fn from_name(name: &str) -> Self {
        match name {
            "normal" => Self::Normal,
            "multiply" => Self::Multiply,
            "screen" => Self::Screen,
            "overlay" => Self::Overlay,
            "darken" => Self::Darken,
            "lighten" => Self::Lighten,
            "color-dodge" => Self::ColorDodge,
            "color-burn" => Self::ColorBurn,
            "hard-light" => Self::HardLight,
            "soft-light" => Self::SoftLight,
            "difference" => Self::Difference,
            "exclusion" => Self::Exclusion,
            "hue" => Self::Hue,
            "saturation" => Self::Saturation,
            "color" => Self::Color,
            "luminosity" => Self::Luminosity,
            "linear-burn" => Self::LinearBurn,
            "linear-dodge" => Self::LinearDodge,
            "plus-lighter" => Self::PlusLighter,
            "plus-darker" => Self::PlusDarker,
            _ => Self::Other,
        }
    }
}

#[repr(transparent)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Pixel(pub [f32; 4]);

// C/C++ native-accel and WGSL kernels rely on tightly packed 16-byte RGBA32F
// pixels with 4-byte float alignment.
const _: () = assert!(std::mem::size_of::<Pixel>() == 16 && std::mem::align_of::<Pixel>() == 4);

impl Pixel {
    pub fn straight_rgba8(self) -> [u8; 4] {
        let alpha = quantize_unit(self.0[3]);
        if alpha == 0 {
            return [0, 0, 0, 0];
        }
        // Opaque premultiplied colour equals its straight form; skip the
        // three unpremultiply divisions without changing a byte.
        if self.0[3] == 1. {
            return [
                quantize_unit(self.0[0]),
                quantize_unit(self.0[1]),
                quantize_unit(self.0[2]),
                255,
            ];
        }
        let rgb = self.rgb();
        [
            quantize_unit(rgb[0]),
            quantize_unit(rgb[1]),
            quantize_unit(rgb[2]),
            alpha,
        ]
    }
    pub fn mask_alpha(self, luminance: bool) -> f32 {
        let v = if luminance {
            self.0[0] * 0.2126 + self.0[1] * 0.7152 + self.0[2] * 0.0722
        } else {
            self.0[3]
        };
        if v.is_finite() { v.clamp(0., 1.) } else { 0. }
    }
    pub fn over_rgba8(self, source: Self, opacity: f32) -> Self {
        self.over_rgba8_mode(source, opacity, BlendMode::Normal)
    }
    pub fn over_rgba8_blend(self, source: Self, opacity: f32, mode: &str) -> Self {
        self.over_rgba8_mode(source, opacity, BlendMode::from_name(mode))
    }
    pub fn over_rgba8_mode(self, source: Self, opacity: f32, mode: BlendMode) -> Self {
        let opacity = sanitize_unit(opacity);
        if !matches!(
            mode,
            BlendMode::Normal | BlendMode::Multiply | BlendMode::Screen | BlendMode::Other
        ) {
            let dst = self.rgba8_quantized();
            let src = source.rgba8_quantized().opacity(opacity);
            return over_mode(dst, src, mode).rgba8_quantized();
        }
        let dst = self.0.map(quantize_rgba8_u64);
        let src = source.0.map(quantize_rgba8_u64);
        let weight = (opacity * 65535.).round_ties_even() as u64;
        const DENOMINATOR: u64 = 255 * 65535;
        Self(std::array::from_fn(|c| {
            let numerator = if c < 3 && mode == BlendMode::Multiply {
                src[c] * weight * (255 - dst[3] + dst[c]) + dst[c] * (DENOMINATOR - src[3] * weight)
            } else if c < 3 && mode == BlendMode::Screen {
                src[c] * weight * (255 - dst[c]) + dst[c] * DENOMINATOR
            } else {
                dst[c] * (DENOMINATOR - src[3] * weight) + src[c] * 255 * weight
            };
            let q = numerator / DENOMINATOR;
            let remainder = numerator % DENOMINATOR;
            (q + u64::from(remainder * 2 > DENOMINATOR)).min(255) as f32 / 255.
        }))
    }
    pub fn interpolate(self, other: Self, amount: f32, rgba8: bool) -> Self {
        if rgba8 {
            let weight = (sanitize_unit(amount) * 65535.).round_ties_even() as u64;
            const DENOMINATOR: u64 = 65535;
            Self(std::array::from_fn(|c| {
                let a = quantize_rgba8_u64(self.0[c]);
                let b = quantize_rgba8_u64(other.0[c]);
                let numerator = a * (DENOMINATOR - weight) + b * weight;
                let q = numerator / DENOMINATOR;
                let remainder = numerator % DENOMINATOR;
                (q + u64::from(remainder * 2 > DENOMINATOR)).min(255) as f32 / 255.
            }))
        } else {
            Self(std::array::from_fn(|c| {
                self.0[c] * (1. - amount) + other.0[c] * amount
            }))
        }
    }
    pub fn rgba8_quantized(self) -> Self {
        Self(
            self.0
                .map(|v| (sanitize_unit(v) * 255.).round_ties_even() / 255.),
        )
    }
    pub fn rgba(r: f32, g: f32, b: f32, a: f32) -> Self {
        if !a.is_finite() || a <= 0. {
            return Self([0., 0., 0., 0.]);
        }
        let a = a.min(1.);
        let sanitize = |c: f32| if c.is_finite() { c * a } else { 0. };
        Self([sanitize(r), sanitize(g), sanitize(b), a])
    }
    pub fn hex(s: &str, alpha: f32) -> Result<Self, String> {
        let Some(rest) = s.strip_prefix('#') else {
            return Err("Invalid color".into());
        };
        let Some([r, g, b]) = crate::hex::decode_exact::<3>(rest) else {
            return Err("Invalid color".into());
        };
        Ok(Self::rgba(
            f32::from(r) / 255.,
            f32::from(g) / 255.,
            f32::from(b) / 255.,
            alpha,
        ))
    }
    pub fn opacity(self, a: f32) -> Self {
        Self(self.0.map(|v| v * a))
    }
    pub fn rgb(self) -> [f32; 3] {
        if self.0[3] <= 1e-10 {
            return [0.; 3];
        }
        if self.0[3] == 1. && self.0[..3].iter().all(|v| v.is_finite()) {
            return [self.0[0], self.0[1], self.0[2]];
        }
        [
            self.0[0] / self.0[3],
            self.0[1] / self.0[3],
            self.0[2] / self.0[3],
        ]
    }
    pub fn tint_atop(self, tint: Self, mode: BlendMode) -> Self {
        let sa = tint.0[3];
        let da = self.0[3];
        if !(sa > 0.) || !sa.is_finite() || !(da > 0.) || !da.is_finite() {
            return self;
        }
        if mode == BlendMode::PlusLighter {
            return Self([
                (self.0[0] + tint.0[0] * da).min(da),
                (self.0[1] + tint.0[1] * da).min(da),
                (self.0[2] + tint.0[2] * da).min(da),
                da,
            ]);
        }
        if mode == BlendMode::Normal {
            let inv = 1. - sa;
            return Self([
                tint.0[0] * da + self.0[0] * inv,
                tint.0[1] * da + self.0[1] * inv,
                tint.0[2] * da + self.0[2] * inv,
                da,
            ]);
        }
        let mixed = blend_rgb(self.rgb(), tint.rgb(), mode);
        let inv = 1. - sa;
        let weight = sa * da;
        Self([
            weight * mixed[0] + self.0[0] * inv,
            weight * mixed[1] + self.0[1] * inv,
            weight * mixed[2] + self.0[2] * inv,
            da,
        ])
    }
}

#[inline]
fn sanitize_unit(v: f32) -> f32 {
    if v.is_nan() { 0. } else { v.clamp(0., 1.) }
}

#[inline]
fn quantize_rgba8_u64(v: f32) -> u64 {
    (sanitize_unit(v) * 255.).round_ties_even() as u64
}

/// `(v.clamp(0., 1.) * 255.).round() as u8`.
///
/// Avoid libm `roundf` in the hand-pan tile encoder. Just below 0.5,
/// binary32 addition can round `scaled + 0.5` up to 1. Test the first
/// half-step before adding. NaN follows the float-to-integer rule (zero).
#[inline(always)]
pub fn quantize_unit(v: f32) -> u8 {
    let scaled = v.clamp(0., 1.) * 255.;
    if scaled >= 0.5 {
        (scaled + 0.5) as u8
    } else {
        0
    }
}

#[doc(hidden)]
pub fn lum(c: [f32; 3]) -> f32 {
    0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]
}
#[doc(hidden)]
pub fn sat(c: [f32; 3]) -> f32 {
    c.into_iter().fold(f32::NEG_INFINITY, f32::max) - c.into_iter().fold(f32::INFINITY, f32::min)
}
#[doc(hidden)]
pub fn set_lum(mut c: [f32; 3], l: f32) -> [f32; 3] {
    let d = l - lum(c);
    c = c.map(|v| v + d);
    let l = lum(c);
    let min = c.into_iter().fold(f32::INFINITY, f32::min);
    if min < 0. {
        c = c.map(|v| l + (v - l) * l / (l - min).max(1e-10));
    }
    let max = c.into_iter().fold(f32::NEG_INFINITY, f32::max);
    if max > 1. {
        c = c.map(|v| l + (v - l) * (1. - l) / (max - l).max(1e-10));
    }
    c
}
fn set_lum_bounded(mut c: [f32; 3], l: f32, lo: f32, hi: f32) -> [f32; 3] {
    if lo == 0. && hi == 1. {
        return set_lum(c, l);
    }
    let d = l - lum(c);
    c = c.map(|v| v + d);
    let l = lum(c);
    let hi = hi.max(l);
    let lo = lo.min(l);
    let min = c.into_iter().fold(f32::INFINITY, f32::min);
    if min < lo {
        c = c.map(|v| l + (v - l) * (l - lo) / (l - min).max(1e-10));
    }
    let max = c.into_iter().fold(f32::NEG_INFINITY, f32::max);
    if max > hi {
        c = c.map(|v| l + (v - l) * (hi - l) / (max - l).max(1e-10));
    }
    c
}
#[doc(hidden)]
pub fn set_sat(c: [f32; 3], s: f32) -> [f32; 3] {
    let mut idx = [0, 1, 2];
    idx.sort_by(|a, b| c[*a].total_cmp(&c[*b]));
    let mut o = [0.; 3];
    let [min, mid, max] = idx;
    if c[max] > c[min] {
        o[mid] = (c[mid] - c[min]) * s / (c[max] - c[min]);
        o[max] = s;
    }
    o
}
fn channel(b: f32, s: f32, mode: BlendMode) -> f32 {
    match mode {
        BlendMode::Multiply => b * s,
        BlendMode::Screen => b + s - b * s,
        BlendMode::Overlay => {
            if b <= 0.5 {
                2. * b * s
            } else {
                1. - 2. * (1. - b) * (1. - s)
            }
        }
        BlendMode::Darken => b.min(s),
        BlendMode::Lighten => b.max(s),
        BlendMode::ColorDodge => {
            if b <= 0. {
                b
            } else if s >= 1. {
                b.max(s)
            } else if b > 1. {
                b / (1. - s)
            } else {
                (b / (1. - s)).min(1.)
            }
        }
        BlendMode::ColorBurn => {
            if b >= 1. {
                b
            } else if s <= 0. {
                b.min(0.)
            } else if b < 0. {
                1. - (1. - b) / s
            } else {
                1. - ((1. - b) / s).min(1.)
            }
        }
        BlendMode::HardLight => {
            if s <= 0.5 {
                2. * b * s
            } else {
                1. - 2. * (1. - b) * (1. - s)
            }
        }
        BlendMode::SoftLight => {
            if b <= 0. || b >= 1. {
                b
            } else if s <= 0.5 {
                b - (1. - 2. * s) * b * (1. - b)
            } else {
                let d = if b <= 0.25 {
                    ((16. * b - 12.) * b + 4.) * b
                } else {
                    b.sqrt()
                };
                b + (2. * s - 1.) * (d - b)
            }
        }
        BlendMode::Difference => (b - s).abs(),
        BlendMode::Exclusion => b + s - 2. * b * s,
        _ => s,
    }
}
fn blend_rgb(b: [f32; 3], s: [f32; 3], mode: BlendMode) -> [f32; 3] {
    let lo = b.into_iter().chain(s).fold(0.0_f32, f32::min);
    let hi = b.into_iter().chain(s).fold(1.0_f32, f32::max);
    match mode {
        BlendMode::Hue => set_lum_bounded(set_sat(s, sat(b)), lum(b), lo, hi),
        BlendMode::Saturation => set_lum_bounded(set_sat(b, sat(s)), lum(b), lo, hi),
        BlendMode::Color => set_lum_bounded(s, lum(b), lo, hi),
        BlendMode::Luminosity => set_lum_bounded(b, lum(s), lo, hi),
        // Figma blend types 17/18:
        // linear-burn = max(0, backdrop + source - 1) per channel in SDR,
        // preserving wide-gamut negative channels; linear-dodge = min(1, b + s)
        // in SDR without hard-clamping HDR (> 1.0) values.
        // Figma's Plus Darker uses the same additive-subtract math as linear
        // burn; keep the authored name while rendering through that formula.
        BlendMode::LinearBurn | BlendMode::PlusDarker => [
            (b[0] + s[0] - 1.).max(b[0].min(s[0]).min(0.)),
            (b[1] + s[1] - 1.).max(b[1].min(s[1]).min(0.)),
            (b[2] + s[2] - 1.).max(b[2].min(s[2]).min(0.)),
        ],
        BlendMode::LinearDodge => [
            if b[0] > 1. || s[0] > 1. {
                b[0] + s[0]
            } else {
                (b[0] + s[0]).min(1.)
            },
            if b[1] > 1. || s[1] > 1. {
                b[1] + s[1]
            } else {
                (b[1] + s[1]).min(1.)
            },
            if b[2] > 1. || s[2] > 1. {
                b[2] + s[2]
            } else {
                (b[2] + s[2]).min(1.)
            },
        ],
        _ => [
            channel(b[0], s[0], mode),
            channel(b[1], s[1], mode),
            channel(b[2], s[2], mode),
        ],
    }
}

// W3C Compositing and Blending Level 1, source-over with premultiplied storage.
// https://www.w3.org/TR/compositing-1/#blending
pub fn over(dst: Pixel, src: Pixel, mode: &str) -> Pixel {
    over_mode(dst, src, BlendMode::from_name(mode))
}

impl Pixel {
    /// Source-over for a known normal blend. Preserve the same transparent
    /// shortcuts and per-channel arithmetic as the general blend entry.
    #[inline]
    pub fn over_normal(self, src: Pixel) -> Pixel {
        if !(src.0[3] > 0.) || !src.0[3].is_finite() {
            return self;
        }
        if !(self.0[3] > 0.) || !self.0[3].is_finite() {
            return src;
        }
        let inverse = 1. - src.0[3];
        Pixel(std::array::from_fn(|i| src.0[i] + self.0[i] * inverse))
    }
}

pub fn over_mode(dst: Pixel, src: Pixel, mode: BlendMode) -> Pixel {
    if mode == BlendMode::Normal {
        return dst.over_normal(src);
    }
    if !(src.0[3] > 0.) || !src.0[3].is_finite() {
        return dst;
    }
    if !(dst.0[3] > 0.) || !dst.0[3].is_finite() {
        return src;
    }
    if mode == BlendMode::PlusLighter {
        return Pixel([
            if src.0[0] > 1. || dst.0[0] > 1. {
                src.0[0] + dst.0[0]
            } else {
                (src.0[0] + dst.0[0]).min(1.)
            },
            if src.0[1] > 1. || dst.0[1] > 1. {
                src.0[1] + dst.0[1]
            } else {
                (src.0[1] + dst.0[1]).min(1.)
            },
            if src.0[2] > 1. || dst.0[2] > 1. {
                src.0[2] + dst.0[2]
            } else {
                (src.0[2] + dst.0[2]).min(1.)
            },
            (src.0[3] + dst.0[3]).min(1.),
        ]);
    }
    let mixed = blend_rgb(dst.rgb(), src.rgb(), mode);
    let sa = src.0[3];
    let da = dst.0[3];
    Pixel([
        src.0[0] * (1. - da) + sa * da * mixed[0] + dst.0[0] * (1. - sa),
        src.0[1] * (1. - da) + sa * da * mixed[1] + dst.0[1] * (1. - sa),
        src.0[2] * (1. - da) + sa * da * mixed[2] + dst.0[2] * (1. - sa),
        sa + da * (1. - sa),
    ])
}

#[cfg(test)]
mod pixel_rgb_tests {
    use super::*;

    #[test]
    fn opaque_rgb_fast_path_is_bit_identical_to_division() {
        let values = [
            0.0,
            -0.0,
            f32::from_bits(1),
            -f32::from_bits(1),
            0.1,
            -0.375,
            0.5,
            1.0,
            f32::MAX,
            f32::MIN,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NAN,
        ];
        for &r in &values {
            for &g in &values {
                for &b in &values {
                    let pixel = Pixel([r, g, b, 1.0]);
                    let expected = [r / 1.0, g / 1.0, b / 1.0];
                    assert_eq!(
                        pixel.rgb().map(f32::to_bits),
                        expected.map(f32::to_bits),
                        "{r:?} {g:?} {b:?}"
                    );
                }
            }
        }
        for alpha in [0.0, -0.0, 1e-11, 0.5, -0.5, f32::INFINITY, f32::NAN] {
            let pixel = Pixel([0.25, -0.5, 0.75, alpha]);
            let expected = if alpha <= 1e-10 {
                [0.; 3]
            } else {
                [0.25 / alpha, -0.5 / alpha, 0.75 / alpha]
            };
            assert_eq!(pixel.rgb().map(f32::to_bits), expected.map(f32::to_bits));
        }
    }

    #[test]
    fn over_rgba8_clamps_hdr_and_nonfinite_inputs_without_wrapping() {
        let gray = Pixel([0.5, 0.5, 0.5, 1.0]);
        let hdr_black = Pixel([0.0, 0.0, 0.0, 1.01]);
        let out = gray.over_rgba8(hdr_black, 1.0);
        assert_eq!(out, Pixel([0.0, 0.0, 0.0, 1.0]));

        // Extended-range RGB and alpha > 1.0, negative wide-gamut channels, and
        // super-luminous (rgb > alpha) pixels must never panic, wrap, or exceed [0, 1].
        let cases = [
            (Pixel([1.5, 1.5, 1.5, 1.2]), Pixel([1.2, 0.5, 0.0, 1.1])),
            (Pixel([2.0, 2.0, 2.0, 0.5]), Pixel([2.0, 2.0, 2.0, 1.0])),
            (Pixel([-0.5, -1.0, 0.5, 1.0]), Pixel([-0.2, 0.5, 0.5, -0.1])),
            (
                Pixel([f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 1.0]),
                Pixel([0.5, f32::NAN, 2.0, f32::NAN]),
            ),
            (Pixel([1.0, 1.0, 1.0, 0.0]), Pixel([1.0, 1.0, 1.0, 0.0])),
        ];
        let modes = [
            BlendMode::Normal,
            BlendMode::Multiply,
            BlendMode::Screen,
            BlendMode::Overlay,
            BlendMode::Darken,
            BlendMode::Lighten,
            BlendMode::ColorDodge,
            BlendMode::ColorBurn,
            BlendMode::HardLight,
            BlendMode::SoftLight,
            BlendMode::Difference,
            BlendMode::Exclusion,
            BlendMode::Hue,
            BlendMode::Saturation,
            BlendMode::Color,
            BlendMode::Luminosity,
            BlendMode::LinearBurn,
            BlendMode::LinearDodge,
            BlendMode::PlusLighter,
            BlendMode::PlusDarker,
            BlendMode::Other,
        ];
        for (dst, src) in cases {
            for opacity in [0.0, 0.5, 1.0, 1.5, -0.5, f32::NAN, f32::INFINITY] {
                for mode in modes {
                    let result = dst.over_rgba8_mode(src, opacity, mode);
                    assert!(
                        result.0.iter().all(|c| c.is_finite() && (0.0..=1.0).contains(c)),
                        "mode={mode:?} opacity={opacity:?} dst={dst:?} src={src:?} -> {result:?}"
                    );
                }
                let interp = dst.interpolate(src, opacity, true);
                assert!(
                    interp.0.iter().all(|c| c.is_finite() && (0.0..=1.0).contains(c)),
                    "interpolate opacity={opacity:?} dst={dst:?} src={src:?} -> {interp:?}"
                );
            }
        }
    }

    #[test]
    fn over_rgba8_supports_all_w3c_and_figma_blend_modes() {
        let dst = Pixel::rgba(0.75, 0.35, 0.2, 0.9);
        let src = Pixel::rgba(0.25, 0.65, 0.85, 0.8);
        let normal = dst.over_rgba8_blend(src, 0.75, "normal");
        let non_normal_modes = [
            "multiply",
            "screen",
            "overlay",
            "darken",
            "lighten",
            "color-dodge",
            "color-burn",
            "hard-light",
            "soft-light",
            "difference",
            "exclusion",
            "hue",
            "saturation",
            "color",
            "luminosity",
            "linear-burn",
            "linear-dodge",
            "plus-lighter",
            "plus-darker",
        ];
        for name in non_normal_modes {
            let mode = BlendMode::from_name(name);
            let actual = dst.over_rgba8_blend(src, 0.75, name);
            assert_ne!(
                actual, normal,
                "blend mode {name} must not silently fall back to normal"
            );
            if !matches!(mode, BlendMode::Multiply | BlendMode::Screen) {
                let expected =
                    over_mode(dst.rgba8_quantized(), src.rgba8_quantized().opacity(0.75), mode)
                        .rgba8_quantized();
                assert_eq!(actual, expected, "blend mode {name} must match quantized over_mode");
            }
        }
    }

    #[test]
    fn hex_rejects_leading_signs_and_rgba_guards_nan_alpha() {
        for bad in ["#+000ff", "#-000ff", "#+12345", "#12345g", "#fff", "#1234567", "0000ff"] {
            assert!(Pixel::hex(bad, 1.0).is_err(), "expected Err for {bad:?}");
        }
        assert_eq!(
            Pixel::hex("#0000ff", 1.0).unwrap().straight_rgba8(),
            [0, 0, 255, 255]
        );
        assert_eq!(
            Pixel::hex("#ABCDEF", 1.0).unwrap().straight_rgba8(),
            [0xab, 0xcd, 0xef, 255]
        );
        let nan_rgba = Pixel::rgba(1.0, 0.5, 0.25, f32::NAN);
        assert_eq!(nan_rgba, Pixel([0.0, 0.0, 0.0, 0.0]));
        assert!(nan_rgba.0.iter().all(|c| c.is_finite()));
        let nan_inf = Pixel::rgba(f32::INFINITY, f32::NEG_INFINITY, 1.0, f32::NAN);
        assert_eq!(nan_inf, Pixel([0.0, 0.0, 0.0, 0.0]));
        let nan_hex = Pixel::hex("#112233", f32::NAN).unwrap();
        assert_eq!(nan_hex, Pixel([0.0, 0.0, 0.0, 0.0]));
    }

    #[test]
    fn pixel_sanitizes_nonfinite_inputs_recomputes_set_lum_max_and_burns_negative_wide_gamut() {
        // Pixel::rgba sanitizes non-finite RGB and alpha, zeroing when alpha <= 0 or non-finite.
        assert_eq!(
            Pixel::rgba(f32::INFINITY, f32::NEG_INFINITY, f32::NAN, 0.0),
            Pixel([0.0; 4])
        );
        assert_eq!(
            Pixel::rgba(f32::NAN, 0.5, f32::INFINITY, 1.0),
            Pixel([0.0, 0.5, 0.0, 1.0])
        );
        assert_eq!(Pixel::rgba(0.5, 0.5, 0.5, f32::INFINITY), Pixel([0.0; 4]));

        // mask_alpha clamps to [0, 1] and maps non-finite to 0 (both alpha and luminance modes).
        assert_eq!(Pixel([0.2, 0.4, 0.6, 2.5]).mask_alpha(false), 1.0);
        assert_eq!(Pixel([0.2, 0.4, 0.6, -0.5]).mask_alpha(false), 0.0);
        assert_eq!(Pixel([0.2, 0.4, 0.6, f32::NAN]).mask_alpha(false), 0.0);
        assert_eq!(Pixel([0.2, 0.4, 0.6, f32::INFINITY]).mask_alpha(false), 0.0);
        assert_eq!(Pixel([5.0, 5.0, 5.0, 1.0]).mask_alpha(true), 1.0);
        assert_eq!(Pixel([f32::NAN, 0.5, 0.5, 1.0]).mask_alpha(true), 0.0);

        // Non-finite source alpha in over_normal, over_mode, and tint_atop must preserve dst.
        let dst = Pixel::rgba(0.6, 0.4, 0.2, 0.8);
        for bad_alpha in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let bad_src = Pixel([0.5, 0.5, 0.5, bad_alpha]);
            assert_eq!(dst.over_normal(bad_src), dst);
            assert_eq!(over_mode(dst, bad_src, BlendMode::Multiply), dst);
            assert_eq!(dst.tint_atop(bad_src, BlendMode::Normal), dst);
            assert_eq!(dst.tint_atop(bad_src, BlendMode::Multiply), dst);
        }
        let finite_src = Pixel::rgba(0.2, 0.5, 0.8, 0.6);
        assert_eq!(Pixel([0.1, 0.2, 0.3, f32::NAN]).over_normal(finite_src), finite_src);
        assert_eq!(
            over_mode(Pixel([0.1, 0.2, 0.3, f32::NAN]), finite_src, BlendMode::Screen),
            finite_src
        );

        // set_lum must recompute max AFTER lifting min < 0 so highlights reach 1.0 cleanly
        // and already-in-gamut channels are not falsely compressed.
        let shifted = set_lum([-1.0, 0.0, 2.0], 0.5);
        let max_c = shifted.into_iter().fold(f32::NEG_INFINITY, f32::max);
        let min_c = shifted.into_iter().fold(f32::INFINITY, f32::min);
        assert!(min_c >= -1e-6 && max_c <= 1.0 + 1e-6, "out of gamut: {shifted:?}");
        assert!(
            (max_c - 1.0).abs() < 1e-5,
            "highlight must reach ceiling 1.0 instead of over-compressing, got {shifted:?}"
        );
        assert!((lum(shifted) - 0.5).abs() < 1e-5, "luminance drifted: {shifted:?}");
        let shifted2 = set_lum([-2.0, 0.0, 1.8], 0.5);
        assert!(shifted2.iter().all(|c| (-1e-6..=1.0 + 1e-6).contains(c)));
        assert!(shifted2[2] > 0.9, "must not falsely shrink in-gamut channel: {shifted2:?}");

        // Wide-gamut ColorBurn with negative backdrop b < 0 and 0 < s < 1 must evaluate
        // 1 - (1 - b) / s instead of clamping to 0.
        let burned = blend_rgb([-0.5, 1.0, 0.5], [0.5, 0.0, 0.0], BlendMode::ColorBurn);
        assert!((burned[0] - (-2.0)).abs() < 1e-5, "got {burned:?}");
        assert_eq!(burned[1], 1.0, "b >= 1 stays 1 even at s = 0");
        assert_eq!(burned[2], 0.0, "b < 1 at s = 0 burns to 0");
    }
}
