//! Deterministic material parameters. Geometry/noise is shared; each backend
//! samples and composites its own colour surfaces. SVG fractal-noise reference:
//! https://www.w3.org/TR/SVG11/filters.html#feTurbulenceElement
use crate::{
    blend::{Pixel, Surface},
    math::{Point, Rect, Transform},
    scene::TextureParameters,
};
use std::sync::LazyLock;

struct Perlin {
    permutation: [usize; 256],
    gradient: [[[f64; 2]; 256]; 4],
}
impl Perlin {
    fn new() -> Self {
        let mut seed = 1_i64; // SVG seed 0 is normalized to 1.
        let mut random = || {
            seed = (seed * 16807) % 2147483647;
            seed
        };
        let mut out = Self {
            permutation: std::array::from_fn(|i| i),
            gradient: [[[0.; 2]; 256]; 4],
        };
        for channel in &mut out.gradient {
            for g in channel {
                *g = std::array::from_fn(|_| ((random() % 512) - 256) as f64 / 256.);
                let length = (g[0] * g[0] + g[1] * g[1]).sqrt();
                if length > 0. {
                    g[0] /= length;
                    g[1] /= length;
                }
            }
        }
        for i in (1..256).rev() {
            out.permutation.swap(i, (random() % 256) as usize);
        }
        out
    }
    fn noise(&self, x: f64, y: f64, channel: usize) -> f64 {
        let x = x.rem_euclid(256.);
        let y = y.rem_euclid(256.);
        let ix = x.floor() as usize;
        let iy = y.floor() as usize;
        let u = x - x.floor();
        let v = y - y.floor();
        let dot = |dx: usize, dy: usize| {
            let index = self.permutation[(self.permutation[(ix + dx) & 255] + iy + dy) & 255];
            let g = self.gradient[channel][index];
            (u - dx as f64) * g[0] + (v - dy as f64) * g[1]
        };
        let sx = u * u * (3. - 2. * u);
        let sy = v * v * (3. - 2. * v);
        let a = dot(0, 0);
        let b = dot(0, 1);
        let top = a + sx * (dot(1, 0) - a);
        let bottom = b + sx * (dot(1, 1) - b);
        top + sy * (bottom - top)
    }
}
static NOISE: LazyLock<Perlin> = LazyLock::new(Perlin::new);
pub fn fractal_noise(mut x: f64, mut y: f64, channel: usize) -> f64 {
    let mut sum = 0.;
    let mut amplitude = 1.;
    for _ in 0..3 {
        sum += NOISE.noise(x, y, channel) * amplitude;
        x *= 2.;
        y *= 2.;
        amplitude *= 0.5;
    }
    (sum * 0.5 + 0.5).clamp(0., 1.)
}

fn power_cmp(m: u32, e: i32, alpha: u32) -> std::cmp::Ordering {
    let power = u128::from(m).pow(5);
    if power == 0 {
        return 0_u32.cmp(&alpha);
    }
    let ae = (alpha >> 23) & 255;
    let am = (alpha & 0x7fffff) | if ae > 0 { 1 << 23 } else { 0 };
    let ap = am as u128;
    let ptop = 127 - power.leading_zeros();
    let atop = 127 - ap.leading_zeros();
    let magnitude = (ptop as i32 + e * 5).cmp(&(atop as i32 + ae.max(1) as i32 - 150));
    if magnitude != std::cmp::Ordering::Equal {
        return magnitude;
    }
    (power << (127 - ptop)).cmp(&(ap << (127 - atop)))
}
/// Correctly rounded fifth root on [0,1]. Midpoint^5 uses at most 125 bits.
/// An exact integer comparison chooses the final binary32 neighbour; no powf
/// implementation or driver-dependent transcendental approximation is used.
pub fn fifth_root(alpha: f32) -> f32 {
    let a = alpha.to_bits();
    if a & 0x80000000 != 0 || a == 0 {
        return 0.;
    }
    if a >= 1_f32.to_bits() {
        return 1.;
    }
    let max_bits = 1_f32.to_bits();
    // The fifth-power comparison stays the exact contract. A double-precision
    // cube-root-like hint (correctly rounded to binary32) locates the adjacent
    // binary32 bracket in a couple of steps; any surprising hint or walk falls
    // back to the full bit-range binary search instead of widening results.
    let le_bits = |bits: u32| -> bool {
        if bits == 0 {
            return true;
        }
        let exponent = ((bits >> 23) & 255) as i32;
        let m = (bits & 0x7fffff) | if exponent > 0 { 1 << 23 } else { 0 };
        power_cmp(m, exponent.max(1) - 150, a).is_le()
    };
    let mut lo = 0_u32;
    let mut hi = max_bits;
    let hint_value = (f64::from(alpha).powf(0.2)) as f32;
    let hint = hint_value.to_bits();
    if hint_value > 0.0 && hint_value < 1.0 {
        if le_bits(hint) {
            lo = hint;
            let mut steps = 0;
            loop {
                if lo + 1 >= hi {
                    break;
                }
                if le_bits(lo + 1) {
                    lo += 1;
                    steps += 1;
                    if steps >= 8 {
                        lo = 0;
                        hi = max_bits;
                        break;
                    }
                } else {
                    hi = lo + 1;
                    break;
                }
            }
        } else {
            hi = hint;
            let mut steps = 0;
            loop {
                if hi == 0 {
                    lo = 0;
                    hi = max_bits;
                    break;
                }
                if le_bits(hi - 1) {
                    lo = hi - 1;
                    break;
                }
                hi -= 1;
                steps += 1;
                if steps >= 8 {
                    lo = 0;
                    hi = max_bits;
                    break;
                }
            }
        }
    } else if hint_value >= 1.0 && le_bits(max_bits - 1) {
        lo = max_bits - 1;
    }
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        let exponent = ((mid >> 23) & 255) as i32;
        let m = (mid & 0x7fffff) | if exponent > 0 { 1 << 23 } else { 0 };
        if power_cmp(m, exponent.max(1) - 150, a).is_le() {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let e = ((lo >> 23) & 255) as i32;
    let m = (lo & 0x7fffff) | (1 << 23);
    let cmp = power_cmp(2 * m + 1, e - 151, a);
    f32::from_bits(lo + u32::from(cmp.is_lt() || (cmp.is_eq() && lo & 1 != 0)))
}

enum PreparedNoise {
    Perlin,
    Gabor,
    Figma {
        noise_size: [f32; 2],
        radius: f32,
        center: [f32; 2],
        zero_radius: bool,
        frequency: Option<[f32; 2]>,
    },
}
/// Field-wide setup for the per-texel displacement graph. The Figma entry
/// validates and reciprocates the noise size once per field instead of once per
/// texel; valid inputs use the exact same binary32 reciprocal and arithmetic as
/// `texture_noise::displacement`. Malformed inputs keep the original per-texel
/// validation path so error stages and empty-field behavior stay unchanged.
struct PreparedDisplacement<'a> {
    amount: f64,
    t: &'a TextureParameters,
    m: Transform,
    inverse: Transform,
    noise: PreparedNoise,
}
impl<'a> PreparedDisplacement<'a> {
    fn new(
        amount: f64,
        t: &'a TextureParameters,
        m: Transform,
        inverse: Transform,
        center: [f64; 2],
    ) -> Self {
        let noise = match t.noise.as_deref() {
            Some("perlin") => PreparedNoise::Perlin,
            Some("gabor") => PreparedNoise::Gabor,
            _ => {
                let noise_size = t.noise_size.map(|v| v as f32);
                let radius = (amount / 2.) as f32;
                let valid = noise_size.iter().all(|v| v.is_finite() && *v > 0.0)
                    && radius.is_finite()
                    && radius >= 0.0;
                let zero_radius = valid && radius == 0.0;
                let frequency = if valid && !zero_radius {
                    let frequency = noise_size.map(|v| 1.0_f32 / v);
                    frequency
                        .iter()
                        .all(|v| v.is_finite() && *v > 0.0)
                        .then_some(frequency)
                } else {
                    None
                };
                PreparedNoise::Figma {
                    noise_size,
                    radius,
                    center: [center[0] as f32, center[1] as f32],
                    zero_radius,
                    frequency,
                }
            }
        };
        Self {
            amount,
            t,
            m,
            inverse,
            noise,
        }
    }
    fn at(&self, x: i32, y: i32) -> Result<[f32; 2], String> {
        let q = self
            .inverse
            .point(Point::new(f64::from(x) + 0.5, f64::from(y) + 0.5));
        let (dx, dy) = match &self.noise {
            PreparedNoise::Perlin => (
                (fractal_noise(q.x / self.t.noise_size[0], q.y / self.t.noise_size[1], 0) - 0.5)
                    * self.amount,
                (fractal_noise(q.x / self.t.noise_size[0], q.y / self.t.noise_size[1], 1) - 0.5)
                    * self.amount,
            ),
            PreparedNoise::Gabor => {
                // `amount` is the doubled authored radius (Effect::texture_amount).
                let d = crate::texture_noise::gabor::displacement(
                    [q.x, q.y],
                    self.t.noise_size,
                    self.amount / 2.,
                )?;
                (d[0], d[1])
            }
            PreparedNoise::Figma {
                noise_size,
                radius,
                center,
                zero_radius,
                frequency,
            } => {
                let q = [q.x as f32 - center[0], q.y as f32 - center[1]];
                let d = if *zero_radius {
                    if q.iter().any(|v| !v.is_finite()) {
                        return Err(crate::texture_noise::Error::InvalidInput(
                            "coordinate/size/radius",
                        )
                        .to_string());
                    }
                    [0.0_f32; 2]
                } else if let Some(frequency) = frequency {
                    if q.iter().any(|v| !v.is_finite()) {
                        return Err(crate::texture_noise::Error::InvalidInput(
                            "coordinate/size/radius",
                        )
                        .to_string());
                    }
                    crate::texture_noise::displacement_with_reciprocal(
                        q,
                        *frequency,
                        *radius,
                    )
                    .map_err(|e| e.to_string())?
                    .offset
                } else {
                    crate::texture_noise::displacement(q, *noise_size, *radius)
                        .map_err(|e| e.to_string())?
                        .offset
                };
                (f64::from(d[0]), f64::from(d[1]))
            }
        };
        Ok([
            (self.m.0[0] * dx + self.m.0[2] * dy) as f32,
            (self.m.0[1] * dx + self.m.0[3] * dy) as f32,
        ])
    }
}
pub fn texture_field_at(
    rect: Rect,
    amount: f64,
    t: &TextureParameters,
    m: Transform,
    center: [f64; 2],
) -> Result<Vec<f32>, String> {
    let inverse = m.inverse_composed(rect)?;
    let displacement = PreparedDisplacement::new(amount, t, m, inverse, center);
    crate::sampling::parameter_grid(rect, |x, y| {
        let d = displacement.at(x, y)?;
        Ok([d[0], d[1], 0., 0.])
    })
}
/// Linear sample with the destination alpha already proved to be exactly one
/// for every contained texel. Boundary footprints still use the full sampler
/// so missing-neighbor transparent black keeps its original bits.
pub(crate) fn sample_linear_opaque(input: &Surface, x: i32, y: i32, d: [f32; 2]) -> Pixel {
    let k = d.map(|v| v - v.floor());
    let ix = x + d[0].floor() as i32;
    let iy = y + d[1].floor() as i32;
    let rect = input.rect;
    if let Some(top) = rect.index(ix, iy)
        && ix + 1 < rect.right()
        && iy + 1 < rect.bottom()
    {
        let bottom = top + rect.w as usize;
        let p = [
            input.pixels[top],
            input.pixels[top + 1],
            input.pixels[bottom],
            input.pixels[bottom + 1],
        ];
        let mut sample = crate::blend::sample_bilinear_texels(p, k[0], k[1]);
        sample.0[3] = 1.;
        return sample;
    }
    sample(input, x, y, d, true)
}
pub(crate) fn sample(input: &Surface, x: i32, y: i32, d: [f32; 2], linear: bool) -> Pixel {
    let k = d.map(|v| v - v.floor());
    let ix = x + d[0].floor() as i32;
    let iy = y + d[1].floor() as i32;
    let p = [
        input.at(ix, iy),
        input.at(ix + 1, iy),
        input.at(ix, iy + 1),
        input.at(ix + 1, iy + 1),
    ];
    if linear {
        return crate::blend::sample_bilinear_texels(p, k[0], k[1]);
    }
    let ws = [
        (1. - k[0]) * (1. - k[1]),
        k[0] * (1. - k[1]),
        (1. - k[0]) * k[1],
        k[0] * k[1],
    ];
    let mut out = [0.; 4];
    for (p, w) in p.into_iter().zip(ws) {
        for (c, value) in out.iter_mut().enumerate() {
            *value += p.0[c] * w;
        }
    }
    Pixel(out)
}

#[derive(Clone, Copy)]
pub struct GlassMaterial {
    pub scale: f32,
    pub depth: f32,
    pub refraction: f32,
    pub light: f32,
    pub dispersion: f32,
    pub direction: [f32; 2],
    pub splay: f32,
    pub modern: bool,
    /// Native Sketch glass uses its calibrated radial refraction and uniform
    /// rim highlight instead of the Figma bevel/specular model.
    pub sketch: bool,
    /// Device-pixel centre of the layer for Sketch radial refraction.
    pub center: [f32; 2],
    /// Viewport scale of the glass pass in device pixels per local unit.
    pub device_scale: f32,
}
impl GlassMaterial {
    pub fn new(effect: &crate::scene::Effect, scale: f64) -> Self {
        if let Some(g) = effect.evaluated_glass() {
            let angle = g.light_angle.rem_euclid(360.);
            let direction = match angle {
                0. => [0., -1.],
                90. => [1., 0.],
                180. => [0., 1.],
                270. => [-1., 0.],
                _ => {
                    let (s, c) = angle.to_radians().sin_cos();
                    [s as f32, -c as f32]
                }
            };
            Self {
                scale: (scale * g.bevel_size()) as f32,
                depth: (g.depth * scale) as f32,
                refraction: g.refraction as f32,
                light: g.light_intensity as f32,
                dispersion: g.chromatic_aberration(),
                direction,
                splay: g.splay.unwrap_or(0.) as f32,
                modern: true,
                sketch: g.material.is_some(),
                center: [f32::NAN; 2],
                device_scale: scale as f32,
            }
        } else {
            Self {
                scale: scale as f32,
                depth: ((effect.radius * scale * 2.) as f32).max(4.),
                refraction: (effect.amount * scale) as f32,
                light: effect.opacity as f32,
                dispersion: 0.,
                direction: [0., 0.],
                splay: 0.,
                modern: false,
                sketch: false,
                center: [f32::NAN; 2],
                device_scale: scale as f32,
            }
        }
    }
    /// Set the exact device-pixel layer centre used by Sketch radial optics.
    pub fn with_center(mut self, center: [f64; 2]) -> Self {
        self.center = [center[0] as f32, center[1] as f32];
        self
    }
    pub fn uniforms_checked(self) -> Result<[f32; 13], String> {
        let uniforms = self.uniforms();
        if uniforms.iter().any(|value| !value.is_finite()) {
            return Err("Invalid glass uniforms".into());
        }
        Ok(uniforms)
    }
    pub fn uniforms(self) -> [f32; 13] {
        let center = if self.center.iter().all(|v| v.is_finite()) {
            self.center
        } else {
            [0., 0.]
        };
        [
            self.depth,
            self.refraction,
            self.light,
            0.,
            self.dispersion,
            self.direction[0],
            self.direction[1],
            if self.sketch {
                2.
            } else {
                f32::from(self.modern)
            },
            self.scale,
            self.splay,
            center[0],
            center[1],
            self.device_scale,
        ]
    }
}
fn smoothstep_f32(lo: f32, hi: f32, x: f32) -> f32 {
    let t = ((x - lo) / (hi - lo).max(1e-6)).clamp(0., 1.);
    t * t * (3. - 2. * t)
}
pub(crate) fn glass_pixel(
    input: &Surface,
    point: [i32; 2],
    d: f32,
    gradient: [f32; 2],
    m: GlassMaterial,
    linear: bool,
) -> Pixel {
    let [x, y] = point;
    let [gx, gy] = gradient;
    let len = (gx * gx + gy * gy).sqrt().max(1e-5);
    let mut nx = gx / len;
    let mut ny = gy / len;
    let depth = m.depth.max(1e-5);
    let bevel = m.scale.max(1e-4);
    let d_in = d.max(0.);
    let shift = if m.sketch {
        // Native Sketch custom glass: wider refraction band, deflection
        // peaking at the edge and decaying smoothly, with rays bending toward
        // the layer centre (matching optics.rs's Sketch branch).
        if m.center.iter().all(|v| v.is_finite()) {
            let dx = x as f32 + 0.5 - m.center[0];
            let dy = y as f32 + 0.5 - m.center[1];
            let radius = (dx * dx + dy * dy).sqrt();
            if radius > 0. {
                nx = -dx / radius;
                ny = -dy / radius;
            }
        }
        let unit = m.device_scale.max(1e-4);
        let inside = (d - 0.5 * (1. + unit)).max(0.);
        let width = depth * 1.5 + unit;
        let u = inside / width;
        if u >= 1. {
            0.
        } else {
            m.refraction
                * 58.17
                * unit
                * (-(2.0815 * u + 5.1511 * u * u - 0.1975 * u * u * u)).exp()
        }
    } else {
        // Match Figma's analytic optical refraction curve (t^3.5 + bevel rim transition).
        let t = ((depth + bevel - d_in) / depth).clamp(0., 1.);
        let curve = depth * ((t * t * t) * t.sqrt()) * m.refraction;
        let limit = depth * 0.999;
        let body = curve.clamp(-limit, limit);
        let rim_mag = m.refraction * 0.2 * limit;
        let trans = ((bevel + 0.0001 - d_in) / (bevel * 0.7 + 0.0001)).clamp(0., 1.);
        body + (rim_mag - body) * trans
    };
    let mut p = if m.dispersion < 0.001 || shift == 0. {
        sample(input, x, y, [nx * shift, ny * shift], linear)
    } else {
        // 8-tap triangular chromatic dispersion spectrum matching optics.rs / analyticGlass.
        let mut acc = [0.0_f32; 4];
        let mut weights = 0.0_f32;
        for tap in 0..8_u32 {
            let tt = tap as f32 * 0.14285715 - 0.5;
            let weight = 1. - (tt * 2.).abs();
            let mut value = [0.0_f32; 4];
            for ch in 0..3_usize {
                let phase = tt + 0.5 - ch as f32 * 0.5;
                let s = shift * (1. + phase * m.dispersion);
                let ray = sample(input, x, y, [nx * s, ny * s], linear);
                value[ch] = ray.0[ch];
                value[3] = value[3].max(ray.0[3]);
            }
            for c in 0..4 {
                acc[c] += value[c] * weight;
            }
            weights += weight;
        }
        Pixel([
            acc[0] / weights,
            acc[1] / weights,
            acc[2] / weights,
            acc[3] / weights,
        ])
    };
    let light_amt = if m.sketch {
        // Native Sketch's one-pixel uniform rim lift.
        if d < m.device_scale.max(1e-4) + 0.5 {
            m.light * (32.0_f32 / 255.0)
        } else {
            0.
        }
    } else {
        // Match Figma's analytic specular + splay lighting model.
        let alignment = nx * m.direction[0] + ny * m.direction[1];
        let edge = smoothstep_f32(
            0.,
            1.,
            ((bevel + 0.001 - d_in) / (bevel * 0.8 + 0.001)).clamp(0., 1.),
        );
        let broad = ((depth - d_in) / (depth - bevel + 0.0001).max(1e-4)).clamp(0., 1.);
        let light_start = 0.35 * (1. - m.splay.clamp(0., 1.));
        let spec = smoothstep_f32(light_start, 1., -alignment)
            + 0.6 * smoothstep_f32(light_start, 1., alignment);
        m.light * (edge * spec + alignment * broad * broad * 0.05)
    };
    let lift = light_amt.clamp(0., 1.);
    let alpha_lift = if lift > 0. && p.0[3] < 1. {
        (1. - p.0[3]) * lift
    } else {
        0.
    };
    p.0[0] += light_amt;
    p.0[1] += light_amt;
    p.0[2] += light_amt;
    if alpha_lift > 0. {
        p.0[3] = (p.0[3] + alpha_lift).min(1.);
    }
    p
}
pub fn texture(
    input: &Surface,
    amount: f64,
    t: &TextureParameters,
    m: Transform,
    linear: bool,
) -> Result<Surface, String> {
    texture_at(input, amount, t, m, linear, [0.; 2])
}
pub fn texture_at(
    input: &Surface,
    amount: f64,
    t: &TextureParameters,
    m: Transform,
    linear: bool,
    center: [f64; 2],
) -> Result<Surface, String> {
    if amount == 0. {
        return input.try_clone();
    }
    let inverse = m.inverse_composed(input.rect)?;
    let displacement = PreparedDisplacement::new(amount, t, m, inverse, center);
    let mut out = input.new_like(input.rect)?;
    for y in input.rect.y..input.rect.bottom() {
        for x in input.rect.x..input.rect.right() {
            let delta = displacement.at(x, y)?;
            let first = sample(input, x, y, delta, linear);
            let p = if t.clip_to_shape {
                let original = input.at(x, y);
                if original.0[3] <= 0. {
                    Pixel::default()
                } else {
                    let weight = fifth_root(original.0[3]) * fifth_root(first.0[3]);
                    let shifted = sample(input, x, y, delta.map(|v| v * weight), linear);
                    // Restore the original if the attenuated lookup is transparent.
                    // Coverage is owned by the shape/render pass, not an alpha gain.
                    if shifted.0[3] > 0. { shifted } else { original }
                }
            } else {
                first
            };
            out.pixels[input.rect.index(x, y).expect("material rect")] = p;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod fifth_root_tests {
    use super::*;

    fn reference(alpha: f32) -> f32 {
        let a = alpha.to_bits();
        if a & 0x80000000 != 0 || a == 0 {
            return 0.;
        }
        if a >= 1_f32.to_bits() {
            return 1.;
        }
        let mut lo = 0_u32;
        let mut hi = 1_f32.to_bits();
        while hi - lo > 1 {
            let mid = lo + (hi - lo) / 2;
            let exponent = ((mid >> 23) & 255) as i32;
            let m = (mid & 0x7fffff) | if exponent > 0 { 1 << 23 } else { 0 };
            if power_cmp(m, exponent.max(1) - 150, a).is_le() {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let e = ((lo >> 23) & 255) as i32;
        let m = (lo & 0x7fffff) | (1 << 23);
        let cmp = power_cmp(2 * m + 1, e - 151, a);
        f32::from_bits(lo + u32::from(cmp.is_lt() || (cmp.is_eq() && lo & 1 != 0)))
    }

    #[test]
    fn bracketed_fifth_root_matches_full_binary_search_bits() {
        let mut edges = vec![
            0.0_f32,
            f32::from_bits(1),
            f32::from_bits(0x007fffff),
            f32::from_bits(0x00800000),
            f32::from_bits(0x33000000),
            f32::from_bits(0x3f000000),
            f32::from_bits(0x3f7ffffe),
            f32::from_bits(0x3f7fffff),
            f32::from_bits(0x3f800000),
            f32::from_bits(0x3f800001),
            f32::from_bits(0x7fc00000),
            f32::NEG_INFINITY,
        ];
        for q in 0..=128 {
            edges.push(q as f32 / 128.0);
        }
        for value in edges {
            assert_eq!(
                fifth_root(value).to_bits(),
                reference(value).to_bits(),
                "{value:?}"
            );
        }
        let mut state = 0x6a09e667f3bcc909_u64;
        for _ in 0..20_000 {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            let value = f32::from_bits((state >> 32) as u32);
            assert_eq!(
                fifth_root(value).to_bits(),
                reference(value).to_bits(),
                "{value:?}"
            );
        }
    }
}

#[cfg(test)]
mod lighting_tests {
    use super::*;

    #[test]
    fn directional_light_does_not_create_an_ambient_rim() {
        let mut input = Surface::new(Rect::new(0, 0, 8, 8)).unwrap();
        input.pixels.fill(Pixel::rgba(0.3, 0.4, 0.5, 0.75));
        let fx: crate::scene::Effect = serde_json::from_value(serde_json::json!({
            "kind":"glass","color":"#000000","glass":{
                "depth":8,"refraction":0,"dispersion":0,"lightAngle":0,"lightIntensity":1
            }
        }))
        .unwrap();
        let mut material = GlassMaterial::new(&fx, 2.);
        for d in [0.5, 1., 2., 8., 32.] {
            assert_eq!(
                glass_pixel(&input, [3, 3], d, [1., 0.], material, true),
                input.at(3, 3)
            );
        }
        material.light = 0.;
        assert_eq!(
            glass_pixel(&input, [3, 3], 1., [0., 1.], material, true),
            input.at(3, 3)
        );
    }

    #[test]
    fn sketch_glass_fallback_uses_radial_refraction_and_uniform_rim() {
        let mut input = Surface::new(Rect::new(0, 0, 32, 32)).unwrap();
        for y in 0..32 {
            for x in 0..32 {
                input.pixels[y * 32 + x] = Pixel::rgba(x as f32 / 31., 0., 0., 1.);
            }
        }
        let material = GlassMaterial {
            scale: 1.,
            depth: 1.,
            refraction: 0.05,
            light: 0.,
            dispersion: 0.,
            direction: [0., 0.],
            splay: 0.,
            modern: true,
            sketch: true,
            center: [15.5, 15.5],
            device_scale: 1.,
        };
        let left = glass_pixel(&input, [5, 15], 1., [-1., 0.], material, true);
        let right = glass_pixel(&input, [25, 15], 1., [1., 0.], material, true);
        assert!(left.0[0] > input.at(5, 15).0[0] + 0.05);
        assert!(right.0[0] < input.at(25, 15).0[0] - 0.05);

        // The Sketch rim is a uniform one-pixel lift (32/255) independent of
        // the distance-field gradient direction, and vanishes past one pixel.
        let lit = GlassMaterial {
            light: 0.5,
            ..material
        };
        let shift = 0.05 * 58.17;
        let expected_lit = sample(&input, 5, 15, [shift, 0.], true).0[0] + 0.5 * (32. / 255.);
        let rim = glass_pixel(&input, [5, 15], 1., [0., 1.], lit, true);
        assert!((rim.0[0] - expected_lit).abs() < 1e-5);
        let deep = glass_pixel(&input, [5, 15], 2.5, [0., 1.], lit, true);
        let u: f32 = 1.5 / 2.5;
        let deep_shift = 0.05 * 58.17 * (-(2.0815 * u + 5.1511 * u * u - 0.1975 * u * u * u)).exp();
        let expected_deep = sample(&input, 5, 15, [deep_shift, 0.], true).0[0];
        assert!((deep.0[0] - expected_deep).abs() < 1e-5);
    }
}
