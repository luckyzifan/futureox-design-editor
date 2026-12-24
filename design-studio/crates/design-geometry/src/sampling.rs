//! Correctly rounded bilinear interpolation of finite binary32 values.
//!
//! Fractions u,v are binary32 in [0,1]. Expand the bilinear polynomial into
//! nine dyadic terms; accumulate their unrounded products as a signed integer
//! with quantum 2^-447. 10 u64 limbs (640 bits, TAOCP Vol. 2 §4.3.1) cover
//! every finite f32 input, including cancellation and subnormals. Only the
//! final result is rounded (ties-even). Exact zero has the canonical +0
//! encoding. No unsafe or host FMA is used.

const WORDS: usize = 10;

#[derive(Default)]
struct Accumulator([u64; WORDS]);

#[inline(always)]
fn parts(v: f32) -> (u32, i32, bool) {
    let bits = v.to_bits();
    let exponent = (bits >> 23) & 255;
    let mantissa = (bits & 0x7fffff) | if exponent == 0 { 0 } else { 0x800000 };
    (mantissa, exponent.max(1) as i32 - 150, bits >> 31 != 0)
}

impl Accumulator {
    #[inline(always)]
    fn add_word(&mut self, mut index: usize, mut value: u64) {
        while value != 0 && index < WORDS {
            let (next, carry) = self.0[index].overflowing_add(value);
            self.0[index] = next;
            value = u64::from(carry);
            index += 1;
        }
    }

    #[inline(always)]
    fn sub_word(&mut self, mut index: usize, mut value: u64) {
        while value != 0 && index < WORDS {
            let (next, borrow) = self.0[index].overflowing_sub(value);
            self.0[index] = next;
            value = u64::from(borrow);
            index += 1;
        }
    }

    #[inline(always)]
    fn accumulate_product(&mut self, product: u128, shift: usize, subtract: bool) {
        if product == 0 {
            return;
        }
        let idx = shift >> 6;
        let off = shift & 63;
        let lo = product as u64;
        let hi = (product >> 64) as u64;
        if subtract {
            if off == 0 {
                self.sub_word(idx, lo);
                if hi != 0 {
                    self.sub_word(idx + 1, hi);
                }
            } else {
                let w0 = lo << off;
                let w1 = (lo >> (64 - off)) | (hi << off);
                let w2 = hi >> (64 - off);
                if w0 != 0 {
                    self.sub_word(idx, w0);
                }
                if w1 != 0 {
                    self.sub_word(idx + 1, w1);
                }
                if w2 != 0 {
                    self.sub_word(idx + 2, w2);
                }
            }
        } else if off == 0 {
            self.add_word(idx, lo);
            if hi != 0 {
                self.add_word(idx + 1, hi);
            }
        } else {
            let w0 = lo << off;
            let w1 = (lo >> (64 - off)) | (hi << off);
            let w2 = hi >> (64 - off);
            if w0 != 0 {
                self.add_word(idx, w0);
            }
            if w1 != 0 {
                self.add_word(idx + 1, w1);
            }
            if w2 != 0 {
                self.add_word(idx + 2, w2);
            }
        }
    }

    #[inline(always)]
    fn add_scaled(&mut self, a_m: u32, a_e: i32, a_neg: bool, factor: u64, f_e: i32, negate: bool) {
        if a_m == 0 || factor == 0 {
            return;
        }
        let product = u128::from(a_m) * u128::from(factor);
        let shift = (a_e + f_e + 447) as usize;
        self.accumulate_product(product, shift, a_neg ^ negate);
    }

    fn rounded(mut self) -> f32 {
        let negative = (self.0[WORDS - 1] >> 63) != 0;
        if negative {
            let mut carry = 1u64;
            for w in &mut self.0 {
                let (next, c) = (!*w).overflowing_add(carry);
                *w = next;
                carry = u64::from(c);
            }
        }
        let Some(last) = self.0.iter().rposition(|&w| w != 0) else {
            return 0.;
        };
        let top = last * 64 + 63 - self.0[last].leading_zeros() as usize;
        // A subnormal result rounds to multiples of 2^-149, i.e. bit 298.
        let shift = top.saturating_sub(23).max(298);
        let index = shift >> 6;
        let offset = shift & 63;
        let mut mantissa = (self.0[index] >> offset) as u32;
        if offset > 40 && index + 1 < WORDS {
            mantissa |= (self.0[index + 1] << (64 - offset)) as u32;
        }
        mantissa &= 0x00ff_ffff;
        let guard = shift - 1;
        let g_idx = guard >> 6;
        let g_off = guard & 63;
        let guard_bit = (self.0[g_idx] & (1u64 << g_off)) != 0;
        let sticky =
            (self.0[g_idx] & ((1u64 << g_off) - 1)) != 0 || self.0[..g_idx].iter().any(|&w| w != 0);
        mantissa += u32::from(guard_bit && (sticky || mantissa & 1 != 0));
        let mut exponent = if top < 321 { 0 } else { top as i32 - 447 + 127 };
        if mantissa >= 0x1000000 {
            mantissa >>= 1;
            exponent += 1;
        }
        if exponent == 0 && mantissa >= 0x800000 {
            exponent = 1;
        }
        f32::from_bits(
            (u32::from(negative) << 31) | ((exponent as u32) << 23) | (mantissa & 0x7fffff),
        )
    }
}

/// Single-round bilinear expression. Callers supply finite colors and [0,1]
/// fractions; interpolation is convex, so finite inputs cannot overflow.
pub fn bilinear(p: [f32; 4], u: f32, v: f32) -> f32 {
    if !p.iter().all(|x| x.is_finite()) || !(0. ..=1.).contains(&u) || !(0. ..=1.).contains(&v) {
        // Preserve a detectable invalid intermediate for the renderer's finite
        // output validation; never panic or turn an invalid input into pixels.
        return f32::NAN;
    }
    bilinear_finite(p, u, v)
}

/// [`bilinear`] after the caller has proved finite colors and fractions in [0, 1].
#[inline(always)]
pub fn bilinear_finite(p: [f32; 4], u: f32, v: f32) -> f32 {
    let p = p.map(|x| if x == 0. { 0. } else { x });
    if p.iter().all(|x| x.to_bits() == p[0].to_bits()) {
        return p[0];
    }
    if u == 0. && v == 0. {
        return p[0];
    }
    if u == 1. && v == 0. {
        return p[1];
    }
    if u == 0. && v == 1. {
        return p[2];
    }
    if u == 1. && v == 1. {
        return p[3];
    }
    // Certified fast path, not an epsilon acceptance test. Binary32 inputs
    // and their products stay normal in binary64 (smallest triple is 2^-447).
    // Four products, complement calculations and three additions contribute
    // less than 32 binary64 unit roundoffs times max|p|. Reserve 256 unit
    // roundoffs, including interval endpoint rounding. Accept only when both
    // endpoints round to the same binary32 bit pattern; ties/cancellation and
    // uncertain results still use the exact integer accumulator below.
    let x = f64::from(u);
    let y = f64::from(v);
    let a = p.map(f64::from);
    let left = a[0] * (1. - x) + a[1] * x;
    let right = a[2] * (1. - x) + a[3] * x;
    let approximate = left * (1. - y) + right * y;
    let bound = 128. * f64::EPSILON * a.into_iter().map(f64::abs).fold(0., f64::max);
    let lower = (approximate - bound) as f32;
    let upper = (approximate + bound) as f32;
    if lower.to_bits() == upper.to_bits() {
        return lower;
    }
    let (um, ue, _) = parts(u);
    let (vm, ve, _) = parts(v);
    let u64m = u64::from(um);
    let v64m = u64::from(vm);
    let uv = u64m * v64m;
    let uve = ue + ve;
    let (p0m, p0e, p0n) = parts(p[0]);
    let (p1m, p1e, p1n) = parts(p[1]);
    let (p2m, p2e, p2n) = parts(p[2]);
    let (p3m, p3e, p3n) = parts(p[3]);
    let mut sum = Accumulator::default();
    sum.add_scaled(p0m, p0e, p0n, 1, 0, false);
    sum.add_scaled(p0m, p0e, p0n, u64m, ue, true);
    sum.add_scaled(p0m, p0e, p0n, v64m, ve, true);
    sum.add_scaled(p0m, p0e, p0n, uv, uve, false);
    sum.add_scaled(p1m, p1e, p1n, u64m, ue, false);
    sum.add_scaled(p1m, p1e, p1n, uv, uve, true);
    sum.add_scaled(p2m, p2e, p2n, v64m, ve, false);
    sum.add_scaled(p2m, p2e, p2n, uv, uve, true);
    sum.add_scaled(p3m, p3e, p3n, uv, uve, false);
    sum.rounded()
}

/// Correctly rounded linear interpolation of finite binary32 values.
/// The fraction is in [0, 1]. Exact zero is canonical.
#[inline]
pub fn lerp_finite(a: f32, b: f32, t: f32) -> f32 {
    let [a, b] = [a, b].map(|p| if p == 0. { 0. } else { p });
    if t == 0. || a == b {
        return a;
    }
    if t == 1. {
        return b;
    }
    let x = f64::from(t);
    let approximate = f64::from(a) * (1. - x) + f64::from(b) * x;
    // The bilinear rounding bound also encloses these two products,
    // the complement, and their addition.
    let bound = 128. * f64::EPSILON * f64::from(a.abs().max(b.abs()));
    let lower = (approximate - bound) as f32;
    let upper = (approximate + bound) as f32;
    if lower.to_bits() == upper.to_bits() {
        return lower;
    }
    let (tm, te, _) = parts(t);
    let (am, ae, an) = parts(a);
    let (bm, be, bn) = parts(b);
    let t64 = u64::from(tm);
    let mut sum = Accumulator::default();
    sum.add_scaled(am, ae, an, 1, 0, false);
    sum.add_scaled(am, ae, an, t64, te, true);
    sum.add_scaled(bm, be, bn, t64, te, false);
    sum.rounded()
}

/// Color-independent sampling addresses. Integer texel cells and separately
/// rounded fractions avoid losing a low fraction when added to a large f32
/// coordinate. Callers charge the uploaded field to their GPU frame budget.
pub fn coordinate_grid(
    output: crate::math::Rect,
    source: crate::math::Rect,
    mut point: impl FnMut(i32, i32) -> Option<crate::math::Point>,
) -> Result<Vec<f32>, String> {
    let width = output.w as usize;
    let count = width
        .checked_mul(output.h as usize)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or("Sampling coordinate size overflow")?;
    if count > 16_777_216 {
        return Err("Sampling coordinate field exceeds 64 MiB".into());
    }
    let right = output
        .checked_right()
        .ok_or("Invalid sampling coordinate width")?;
    let bottom = output
        .checked_bottom()
        .ok_or("Invalid sampling coordinate height")?;
    let mut values = Vec::new();
    if count == 0 {
        return Ok(values);
    }
    values
        .try_reserve_exact(count)
        .map_err(|_| "Sampling coordinate allocation failed")?;
    let source_origin = (f64::from(source.x), f64::from(source.y));
    let source_size = (f64::from(source.w), f64::from(source.h));
    for y in output.y..bottom {
        for x in output.x..right {
            let Some(p) = point(x, y) else {
                values.extend_from_slice(&[-2., -2., 0., 0.]);
                continue;
            };
            if !p.finite() {
                return Err("Nonfinite sample coordinate".into());
            }
            let sx = p.x - 0.5;
            let sy = p.y - 0.5;
            let ix = sx.floor();
            let iy = sy.floor();
            let rx = ix - source_origin.0;
            let ry = iy - source_origin.1;
            if rx < -1. || ry < -1. || rx >= source_size.0 || ry >= source_size.1 {
                values.extend_from_slice(&[-2., -2., 0., 0.]);
            } else {
                values.extend_from_slice(&[
                    rx as f32,
                    ry as f32,
                    (sx - ix) as f32,
                    (sy - iy) as f32,
                ]);
            }
        }
    }
    Ok(values)
}

/// Bounded geometry/material parameter field; callers provide coordinates or
/// interpolation parameters, never pre-rendered colors.
pub fn parameter_grid(
    output: crate::math::Rect,
    mut parameter: impl FnMut(i32, i32) -> Result<[f32; 4], String>,
) -> Result<Vec<f32>, String> {
    let right = i64::from(output.x)
        .checked_add(i64::from(output.w))
        .and_then(|v| i32::try_from(v).ok())
        .ok_or("Parameter field horizontal bounds overflow")?;
    let bottom = i64::from(output.y)
        .checked_add(i64::from(output.h))
        .and_then(|v| i32::try_from(v).ok())
        .ok_or("Parameter field vertical bounds overflow")?;
    // Multiplication must be checked before it happens, including on WASM32.
    let count = (output.w as usize)
        .checked_mul(output.h as usize)
        .and_then(|v| v.checked_mul(4))
        .ok_or("Parameter field size overflow")?;
    if count > 16_777_216 {
        return Err("Parameter field exceeds 64 MiB".into());
    }
    let mut values = Vec::new();
    values
        .try_reserve_exact(count)
        .map_err(|_| "Parameter field allocation failed")?;
    for y in output.y..bottom {
        for x in output.x..right {
            let v = parameter(x, y)?;
            if v.iter().any(|n| !n.is_finite()) {
                return Err("Nonfinite material parameter".into());
            }
            values.extend(v);
        }
    }
    Ok(values)
}

#[cfg(test)]
mod parameter_tests {
    use super::parameter_grid;
    use crate::math::Rect;

    #[test]
    fn rejects_overflowing_endpoints_before_running_the_parameter_function() {
        for rect in [
            Rect::new(i32::MAX, 0, 1, 1),
            Rect::new(0, i32::MAX, 1, 1),
            Rect::new(1, 0, u32::MAX, 1),
            Rect::new(0, 1, 1, u32::MAX),
        ] {
            let result = parameter_grid(rect, |_, _| panic!("invalid rectangle was evaluated"));
            assert!(result.is_err(), "accepted {rect:?}");
        }
    }

    #[test]
    fn retains_valid_world_origins_and_the_exact_output_length() {
        for (x, y) in [(i32::MIN, i32::MIN), (i32::MAX - 2, i32::MAX - 2)] {
            let rect = Rect::new(x, y, 2, 2);
            let mut visited = Vec::new();
            let values = parameter_grid(rect, |px, py| {
                visited.push((px, py));
                Ok([1., 2., 3., 4.])
            })
            .unwrap();
            assert_eq!(visited, [(x, y), (x + 1, y), (x, y + 1), (x + 1, y + 1)]);
            assert_eq!(values, [1., 2., 3., 4.].repeat(4));
        }
        let empty = parameter_grid(Rect::new(i32::MAX, i32::MIN, 0, 0), |_, _| {
            panic!("empty rectangle was evaluated")
        })
        .unwrap();
        assert!(empty.is_empty());
    }

    #[test]
    fn oversized_fields_are_rejected_without_allocating_or_visiting_pixels() {
        // Endpoints are valid; on a 32-bit target w*h would otherwise wrap to 0.
        let rect = Rect::new(0, 0, 65_536, 65_536);
        let result = parameter_grid(rect, |_, _| panic!("oversized field was evaluated"));
        assert!(result.is_err());
    }
}
