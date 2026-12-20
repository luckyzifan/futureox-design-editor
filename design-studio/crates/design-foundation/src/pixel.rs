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
const _: () = assert!(
    std::mem::size_of::<Pixel>() == 16 && std::mem::align_of::<Pixel>() == 4
);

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
        if luminance {
            (self.0[0] * 0.2126 + self.0[1] * 0.7152 + self.0[2] * 0.0722).clamp(0., 1.)
        } else {
            self.0[3]
        }
    }
    pub fn over_rgba8(self, source: Self, opacity: f32) -> Self {
        self.over_rgba8_mode(source, opacity, BlendMode::Normal)
    }
    pub fn over_rgba8_blend(self, source: Self, opacity: f32, mode: &str) -> Self {
        self.over_rgba8_mode(source, opacity, BlendMode::from_name(mode))
    }
    pub fn over_rgba8_mode(self, source: Self, opacity: f32, mode: BlendMode) -> Self {
        let dst = self.0.map(|v| (v * 255.).round_ties_even() as u32);
        let src = source.0.map(|v| (v * 255.).round_ties_even() as u32);
        let weight = (opacity.clamp(0., 1.) * 65535.).round_ties_even() as u32;
        const DENOMINATOR: u32 = 255 * 65535;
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
            (q + u32::from(remainder * 2 > DENOMINATOR)) as f32 / 255.
        }))
    }
    pub fn interpolate(self, other: Self, amount: f32, rgba8: bool) -> Self {
        Self(std::array::from_fn(|c| {
            if rgba8 {
                let a = (self.0[c] * 255.).round_ties_even() as u32;
                let b = (other.0[c] * 255.).round_ties_even() as u32;
                let weight = (amount.clamp(0., 1.) * 65535.).round_ties_even() as u32;
                const DENOMINATOR: u32 = 65535;
                let numerator = a * (DENOMINATOR - weight) + b * weight;
                let q = numerator / DENOMINATOR;
                let remainder = numerator % DENOMINATOR;
                (q + u32::from(remainder * 2 > DENOMINATOR)) as f32 / 255.
            } else {
                self.0[c] * (1. - amount) + other.0[c] * amount
            }
        }))
    }
    pub fn rgba8_quantized(self) -> Self {
        Self(
            self.0
                .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() / 255.),
        )
    }
    pub fn rgba(r: f32, g: f32, b: f32, a: f32) -> Self {
        let a = a.clamp(0., 1.);
        Self([r * a, g * a, b * a, a])
    }
    pub fn hex(s: &str, alpha: f32) -> Result<Self, String> {
        if s.len() != 7 || !s.starts_with('#') {
            return Err("Invalid color".into());
        }
        let v = u32::from_str_radix(&s[1..], 16).map_err(|_| "Invalid color")?;
        Ok(Self::rgba(
            ((v >> 16) & 255) as f32 / 255.,
            ((v >> 8) & 255) as f32 / 255.,
            (v & 255) as f32 / 255.,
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
        if sa <= 0. || da <= 0. {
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
    let max = c.into_iter().fold(f32::NEG_INFINITY, f32::max);
    if min < 0. {
        c = c.map(|v| l + (v - l) * l / (l - min).max(1e-10));
    }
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
    let max = c.into_iter().fold(f32::NEG_INFINITY, f32::max);
    if min < lo {
        c = c.map(|v| l + (v - l) * (l - lo) / (l - min).max(1e-10));
    }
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
                1. - ((1. - b) / s).min(1. - b)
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
        if src.0[3] <= 0. {
            return self;
        }
        if self.0[3] <= 0. {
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
    if src.0[3] <= 0. {
        return dst;
    }
    if dst.0[3] <= 0. {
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
}
