use super::*;
use crate::math::Transform;

fn surface(rect: Rect, fill: fn(i32, i32) -> [f32; 4]) -> Surface {
    let mut s = Surface::new(rect).unwrap();
    for y in rect.y..rect.bottom() {
        for x in rect.x..rect.right() {
            if let Some(i) = rect.index(x, y) {
                s.pixels[i] = crate::blend::Pixel(fill(x, y));
            }
        }
    }
    s
}

#[test]
fn composite_blends_blur_end_and_passes_sharp_end_through() {
    // 40x1 strip, gradient along x 0→40, strength 0→8 (smooth tier).
    let rect = Rect::new(0, 0, 40, 1);
    let mut target = surface(rect, |_, _| [0., 1., 0., 1.]); // sharp green
    let blurred = surface(rect, |_, _| [1., 0., 0., 1.]); // blurred red
    let params = crate::scene::GradientBlurParameters {
        start: [0., 0.],
        end: [40., 0.],
        start_count: 0.,
        end_count: 8.,
        smooth: true,
        sketch: None,
    };
    gradient_blur_composite(&mut target, &blurred, &Transform::default(), &params);
    let px = |x: i32| target.pixels[rect.index(x, 0).unwrap()].0;
    // t≈0 (x=0): strength < 1 → sharp passes through untouched.
    assert_eq!(px(0), [0., 1., 0., 1.]);
    // t=1 (x=39): heavy blur dominates → strongly red.
    assert!(px(39)[0] > 0.9 && px(39)[1] < 0.1, "end {:#?}", px(39));
    // monotone ramp along the gradient.
    let mid = px(20)[0];
    assert!(
        mid > px(5)[0] && mid < px(35)[0],
        "ramp {} < {} < {}",
        px(5)[0],
        mid,
        px(35)[0]
    );
}

#[test]
fn variable_gaussian_matches_uniform_sigma_on_axis_aligned_columns() {
    let rect = Rect::new(0, 0, 96, 48);
    let mut source = Surface::new(rect).unwrap();
    for y in 0..48 {
        for x in 0..96 {
            let on = (x / 8) % 2 == 0;
            let color = if on { 17. / 255. } else { 238. / 255. };
            source.pixels[rect.index(x, y).unwrap()] = Pixel([color, color, color, 1.]);
        }
    }
    let horizontal = [1. / 95., 0., -0.5 / 95.];
    let code = |pixel: Pixel| (pixel.0[0] * 255.).round() as i16;
    let filtered =
        variable_endpoint_gaussian(&source, horizontal, 2., 6., crate::math::Point::default())
            .unwrap();
    for x in [16_i32, 32, 48, 64, 80] {
        let t = (horizontal[0] * (f64::from(x) + 0.5) + horizontal[2]).clamp(0., 1.);
        let sigma = 2. + 4. * t;
        let uniform = blur(&source, sigma).unwrap();
        for y in 16..32 {
            assert_eq!(
                code(filtered.at(x, y)),
                code(uniform.at(x, y)),
                "x={x} y={y} sigma={sigma}"
            );
        }
    }
    let vertical = [0., 1. / 47., -0.5 / 47.];
    let down = variable_endpoint_gaussian(&source, vertical, 2., 6., crate::math::Point::default())
        .unwrap();
    for y in [16_i32, 24, 32] {
        let t = (vertical[1] * (f64::from(y) + 0.5) + vertical[2]).clamp(0., 1.);
        let sigma = 2. + 4. * t;
        let uniform = blur(&source, sigma).unwrap();
        for x in 16..80 {
            assert_eq!(
                code(down.at(x, y)),
                code(uniform.at(x, y)),
                "vertical y={y} x={x}"
            );
        }
    }
    let flat =
        variable_endpoint_gaussian(&source, [0., 0., 0.], 4., 4., crate::math::Point::default())
            .unwrap();
    assert_eq!(flat.pixels, blur(&source, 4.).unwrap().pixels);
}

#[test]
fn variable_tent_matches_a_uniform_integer_radius() {
    let rect = Rect::new(2, -3, 24, 16);
    let mut source = Surface::new(rect).unwrap();
    for (i, pixel) in source.pixels.iter_mut().enumerate() {
        let on = (i / 3) % 2 == 0;
        pixel.0 = if on {
            [0.07, 0.13, 0.91, 1.]
        } else {
            [0.86, 0.84, 0.11, 1.]
        };
    }
    let field = crate::gradient_blur::CompositeField {
        a: 0.,
        b: 0.,
        c: 0.,
        start_count: 0.,
        end_count: 0.,
        smooth: true,
    };
    for radius in [1., 4., 12.] {
        let uniform = portable_tent_blur_edge(&source, radius, true).unwrap();
        let varying = variable_endpoint_tent(
            &source,
            &field,
            radius,
            radius + 3.,
            crate::math::Point::default(),
            true,
        )
        .unwrap();
        assert_eq!(
            varying.pixels.len(),
            uniform.pixels.len(),
            "radius {radius}"
        );
        for (index, (left, right)) in varying.pixels.iter().zip(&uniform.pixels).enumerate() {
            assert_eq!(
                left.0, right.0,
                "radius {radius} pixel {index}: {:?} vs {:?}",
                left.0, right.0
            );
        }
    }
}

#[test]
fn variable_tent_fractional_near_ties_match_the_portable_q24_kernel() {
    // radius 5/16 gives exact binary64 half-byte ties for this pattern while
    // the Q24 side weight rounds down; both paths must pick the same byte.
    let rect = Rect::new(0, 0, 3, 3);
    let mut source = Surface::new(rect).unwrap();
    for pixel in &mut source.pixels {
        pixel.0 = [0., 0., 0., 1.];
    }
    for y in 0..3 {
        for (x, red) in [(0, 16), (1, 0), (2, 128)] {
            source.pixels[rect.index(x, y).unwrap()] = Pixel([red as f32 / 255., 0., 0., 1.]);
        }
    }
    let field = crate::gradient_blur::CompositeField {
        a: 0.,
        b: 0.,
        c: 0.,
        start_count: 0.,
        end_count: 0.,
        smooth: false,
    };
    let radius = 5. / 16.;
    let varying = variable_endpoint_tent(
        &source,
        &field,
        radius,
        radius,
        crate::math::Point::default(),
        false,
    )
    .unwrap();
    let uniform = portable_tent_blur_edge(&source, radius, false).unwrap();
    assert_eq!(varying.pixels, uniform.pixels);
    let center = varying.at(1, 1).0[0];
    assert_eq!((center * 255.).round_ties_even() as i32, 7);
}

#[test]
fn vertical_ramp_rows_match_the_uniform_radius() {
    let rect = Rect::new(0, 0, 96, 80);
    let mut source = Surface::new(rect).unwrap();
    for y in 0..80 {
        for x in 0..96 {
            let on = (x / 8) % 2 == 0;
            let color = if on { 17. / 255. } else { 238. / 255. };
            source.pixels[rect.index(x, y).unwrap()] = Pixel([color, color, color, 1.]);
        }
    }
    let code = |pixel: Pixel| pixel.0.map(|value| (value * 255.).round() as i16);
    let delta = |left: Pixel, right: Pixel| {
        let (left, right) = (code(left), code(right));
        (0..4)
            .map(|channel| (left[channel] - right[channel]).abs())
            .max()
            .unwrap()
    };
    let at = |image: &Surface, x: i32, y: i32| image.pixels[rect.index(x, y).unwrap()];
    let vertical = crate::gradient_blur::CompositeField {
        a: 0.,
        b: 1. / 31.,
        c: -16.5 / 31.,
        start_count: 0.,
        end_count: 0.,
        smooth: true,
    };
    let horizontal = crate::gradient_blur::CompositeField {
        a: 1. / 63.,
        b: 0.,
        c: -16.5 / 63.,
        start_count: 0.,
        end_count: 0.,
        smooth: true,
    };
    let filtered = variable_endpoint_tent(
        &source,
        &vertical,
        4.,
        12.,
        crate::math::Point::default(),
        true,
    )
    .unwrap();
    let across = variable_endpoint_tent(
        &source,
        &horizontal,
        4.,
        12.,
        crate::math::Point::default(),
        true,
    )
    .unwrap();
    for y in 16..48 {
        let t = vertical.b.mul_add(y as f32 + 0.5, vertical.c).clamp(0., 1.);
        let radius = f64::from(4. + (12. - 4.) * t);
        let uniform = portable_tent_blur_edge(&source, radius, true).unwrap();
        let gap = (0..96)
            .map(|x| delta(at(&filtered, x, y), at(&uniform, x, y)))
            .max()
            .unwrap();
        assert_eq!(
            gap, 0,
            "row {y} radius {radius} differs from the uniform tent"
        );
    }
    for x in [16, 79] {
        let t = horizontal
            .a
            .mul_add(x as f32 + 0.5, horizontal.c)
            .clamp(0., 1.);
        let radius = f64::from(4. + (12. - 4.) * t);
        let uniform = portable_tent_blur_edge(&source, radius, true).unwrap();
        for y in 0..80 {
            assert_eq!(
                delta(at(&across, x, y), at(&uniform, x, y)),
                0,
                "column {x} y {y} radius {radius}"
            );
        }
    }
}

/// `vector.wgsl` `tentSideQ24` is this limb routine. Fractional progressive
/// taps must use the portable Q24 kernel, not an f32 tent approximation.
#[test]
fn rational_q24_matches_the_portable_kernel() {
    fn q24(numer: u128, denom: u128) -> u32 {
        if denom == 0 || numer == 0 {
            return 0;
        }
        let q = numer / denom;
        let r = numer % denom;
        let up = r > denom - r || (r == denom - r && q % 2 == 1);
        q as u32 + u32::from(up)
    }
    fn shift(value: u128, power: i32) -> (u128, u128) {
        if power >= 0 {
            (value << power, 1)
        } else {
            (value, 1u128 << (-power) as u32)
        }
    }
    fn side(radius: f32, offset: u32) -> u32 {
        if !(radius > 0.) || offset == 0 {
            return 0;
        }
        let bits = radius.to_bits();
        let biased = ((bits >> 23) & 255) as i32;
        if biased == 0 || biased == 255 {
            return 0;
        }
        let sig = ((bits & 0x7fffff) | 0x800000) as u128;
        let exp = biased - 150;
        let x = u128::from(offset);
        let square = sig * sig;
        if radius <= 1. {
            if offset != 1 {
                return 0;
            }
            let (n, d) = shift(sig, exp + 24);
            return q24(n, d * 6);
        }
        let within = if exp >= 0 {
            u128::from(offset) + 1 <= sig << exp
        } else {
            (u128::from(offset) + 1) << (-exp) as u32 <= sig
        };
        if within {
            if exp >= 0 {
                let gap = (sig << exp) - x;
                let (n, d) = shift(gap, 24 - 2 * exp);
                return q24(n, square * d);
            }
            let k = (-exp) as u32;
            return q24((sig - (x << k)) << (k + 24), square);
        }
        let cube = |v: u128| v * v * v;
        if exp >= 0 {
            let whole = sig << exp;
            let edge = |delta: i128| {
                let raw = whole as i128 + delta;
                if raw > 0 { cube(raw as u128) } else { 0 }
            };
            let numer = edge(1 - x as i128).saturating_sub(2 * edge(-(x as i128)));
            let (n, d) = shift(numer, 24 - 2 * exp);
            return q24(n, square * d * 6);
        }
        let k = (-exp) as u32;
        let edge = |delta: i128| {
            let raw = sig as i128 + delta * (1u128 << k) as i128;
            if raw > 0 { cube(raw as u128) } else { 0 }
        };
        let numer = edge(1 - x as i128).saturating_sub(2 * edge(-(x as i128)));
        let (n, d) = shift(numer, 24 - (k as i32));
        q24(n, square * d * 6)
    }
    fn shl128(a: [u32; 4], shift: u32) -> [u32; 4] {
        if shift == 0 {
            return a;
        }
        if shift >= 128 {
            return [0; 4];
        }
        let words = (shift >> 5) as usize;
        let bits = shift & 31;
        let mut out = [0u32; 4];
        for i in words..4 {
            let src = i - words;
            out[i] = a[src] << bits;
            if bits != 0 && src > 0 {
                out[i] |= a[src - 1] >> (32 - bits);
            }
        }
        out
    }
    fn sub128(a: [u32; 4], b: [u32; 4]) -> [u32; 4] {
        let mut out = [0u32; 4];
        let mut borrow = 0u32;
        for i in 0..4 {
            let (d1, b1) = a[i].overflowing_sub(b[i]);
            let (d2, b2) = d1.overflowing_sub(borrow);
            out[i] = d2;
            borrow = u32::from(b1 || b2);
        }
        out
    }
    fn ge128(a: [u32; 4], b: [u32; 4]) -> bool {
        for i in (0..4).rev() {
            if a[i] != b[i] {
                return a[i] > b[i];
            }
        }
        true
    }
    fn q24_limb(numer: [u32; 4], den_lo: u32, den_hi: u32) -> u32 {
        if den_lo == 0 && den_hi == 0 {
            return 0;
        }
        let den = [den_lo, den_hi, 0, 0];
        let mut rem = numer;
        let mut q = 0u32;
        for bit in (0..24).rev() {
            let trial = shl128(den, bit);
            if ge128(rem, trial) {
                rem = sub128(rem, trial);
                q |= 1 << bit;
            }
        }
        let twice = shl128(rem, 1);
        if !ge128(den, twice) || (twice == den && q % 2 == 1) {
            q += 1;
        }
        q
    }
    fn split(value: u128) -> (u32, u32) {
        (value as u32, (value >> 32) as u32)
    }
    fn side_limb(radius: f32, offset: u32) -> u32 {
        if !(radius > 0.) || offset == 0 {
            return 0;
        }
        let bits = radius.to_bits();
        let biased = ((bits >> 23) & 255) as i32;
        if biased == 0 || biased == 255 {
            return 0;
        }
        let sig = (bits & 0x7fffff) | 0x800000;
        let exp = biased - 150;
        let square = (sig as u64) * (sig as u64);
        let (sq_lo, sq_hi) = (square as u32, (square >> 32) as u32);
        if radius <= 1. {
            if offset != 1 {
                return 0;
            }
            let power = exp + 24;
            let (n, d) = if power >= 0 {
                (shl128([sig, 0, 0, 0], power as u32), 6u128)
            } else {
                ([sig, 0, 0, 0], 6u128 << (-power) as u32)
            };
            let (d_lo, d_hi) = split(d);
            return q24_limb(n, d_lo, d_hi);
        }
        let k = (-exp) as u32;
        let within = ((u64::from(offset) + 1) << k) <= u64::from(sig);
        if within {
            let gap = u64::from(sig) - (u64::from(offset) << k);
            let (g_lo, g_hi) = (gap as u32, (gap >> 32) as u32);
            return q24_limb(shl128([g_lo, g_hi, 0, 0], k + 24), sq_lo, sq_hi);
        }
        let cube = |raw: u128| raw * raw * raw;
        let edge = |delta: i64| {
            let raw = sig as i64 + delta * (1i64 << k);
            if raw > 0 { cube(raw as u128) } else { 0 }
        };
        let numer = edge(1 - offset as i64).saturating_sub(2 * edge(-(offset as i64)));
        let power = 24 - k as i32;
        let (n, d) = if power >= 0 {
            (
                shl128(
                    [
                        numer as u32,
                        (numer >> 32) as u32,
                        (numer >> 64) as u32,
                        (numer >> 96) as u32,
                    ],
                    power as u32,
                ),
                u128::from(square) * 6,
            )
        } else {
            let packed = [
                numer as u32,
                (numer >> 32) as u32,
                (numer >> 64) as u32,
                (numer >> 96) as u32,
            ];
            (packed, (u128::from(square) * 6) << (-power) as u32)
        };
        let (d_lo, d_hi) = split(d);
        q24_limb(n, d_lo, d_hi)
    }
    for step in 1..512u32 {
        for &radius in &[
            step as f32 / 32.,
            step as f32 * 0.125,
            0.015625,
            1.5,
            12.25,
            20.5,
        ] {
            if !(radius > 0. && radius <= 64.) {
                continue;
            }
            let kernel = quantized_tent_kernel(f64::from(radius)).unwrap();
            for (i, weight) in kernel.iter().enumerate().skip(1) {
                assert_eq!(
                    side(radius, i as u32),
                    *weight,
                    "radius {radius} offset {i}"
                );
                assert_eq!(
                    side_limb(radius, i as u32),
                    *weight,
                    "limb radius {radius} offset {i}"
                );
            }
        }
    }
}

#[test]
fn endpoint_mix_keeps_each_authored_radius_image() {
    let rect = Rect::new(0, 0, 8, 1);
    let mut start = surface(rect, |_, _| [0.25, 0., 0., 1.]);
    let end = surface(rect, |_, _| [0., 0.75, 0., 1.]);
    let params = crate::scene::GradientBlurParameters {
        start: [0.5, 0.],
        end: [7.5, 0.],
        start_count: 4.,
        end_count: 12.,
        smooth: true,
        sketch: None,
    };
    gradient_endpoint_mix_at(
        &mut start,
        &end,
        &Transform::default(),
        &params,
        crate::math::Point::default(),
    );
    assert_eq!(
        start.pixels[rect.index(0, 0).unwrap()].0,
        [0.25, 0., 0., 1.]
    );
    assert_eq!(
        start.pixels[rect.index(7, 0).unwrap()].0,
        [0., 0.75, 0., 1.]
    );
    let mid = start.pixels[rect.index(4, 0).unwrap()].0;
    assert!(
        mid[0] > 0.05 && mid[0] < 0.2 && mid[1] > 0.3 && mid[1] < 0.6,
        "{mid:?}"
    );
}

#[test]
fn off_axis_projection_clamps_to_segment() {
    let rect = Rect::new(0, 0, 10, 10);
    let mut target = surface(rect, |_, _| [0., 1., 0., 1.]);
    let blurred = surface(rect, |_, _| [1., 0., 0., 1.]);
    let params = crate::scene::GradientBlurParameters {
        start: [0., 5.],
        end: [10., 5.],
        start_count: 0.,
        end_count: 8.,
        smooth: true,
        sketch: None,
    };
    gradient_blur_composite(&mut target, &blurred, &Transform::default(), &params);
    // same x ⇒ same strength regardless of y (projection semantics)
    let a = target.pixels[rect.index(5, 1).unwrap()].0;
    let b = target.pixels[rect.index(5, 9).unwrap()].0;
    assert_eq!(a, b);
}

// --- Gradient blur SIMD parity ------------------------------------------------
//
// These tests pin the native C++17 kernels to the pre-optimisation scalar
// loops bit-for-bit: every channel comparison uses `to_bits()`, so NaN
// payloads and signed zeroes are covered as well as ordinary values.

fn next_u32(state: &mut u32) -> u32 {
    let mut s = *state;
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    *state = s;
    s
}

fn next_unit(state: &mut u32) -> f32 {
    (next_u32(state) >> 8) as f32 / 16_777_216.0
}

fn random_surface(rect: Rect, seed: &mut u32, hdr: bool) -> Surface {
    let mut surface = Surface::new(rect).unwrap();
    for pixel in &mut surface.pixels {
        let mut rgba = [0.0f32; 4];
        for channel in 0..4 {
            let value = next_unit(seed);
            rgba[channel] = if hdr {
                match next_u32(seed) & 7 {
                    0 => 0.0,
                    1 => -0.0,
                    2 => 1.0,
                    3 => -1.0,
                    4 => 0.5,
                    5 => 255.0 + value * 32.0,
                    6 => -17.0 * value,
                    _ => (value * 2.0 - 1.0) * 24.0,
                }
            } else {
                value
            };
        }
        if hdr {
            match next_u32(seed) & 7 {
                0 => rgba[3] = 0.0,
                1 => rgba[3] = 1.0,
                2 => rgba[3] = 0.5,
                _ => {}
            }
        }
        pixel.0 = rgba;
    }
    surface
}

fn assert_surface_bits_eq(left: &Surface, right: &Surface, label: &str) {
    assert_eq!(left.rect, right.rect, "{label}: rect");
    assert_eq!(left.pixels.len(), right.pixels.len(), "{label}: length");
    for (index, (a, b)) in left.pixels.iter().zip(&right.pixels).enumerate() {
        for channel in 0..4 {
            let (av, bv) = (a.0[channel], b.0[channel]);
            assert_eq!(
                av.to_bits(),
                bv.to_bits(),
                "{label}: pixel {index} channel {channel}: {av:?} ({:#010x}) != {bv:?} ({:#010x})",
                av.to_bits(),
                bv.to_bits()
            );
        }
    }
}

fn scalar_gradient_blur_composite_at(
    target: &mut Surface,
    blurred: &Surface,
    inverse: &Transform,
    params: &crate::scene::GradientBlurParameters,
    origin: crate::math::Point,
) {
    let field = crate::gradient_blur::CompositeField::new(inverse, params);
    for y in target.rect.y..target.rect.bottom() {
        for x in target.rect.x..target.rect.right() {
            let (ti, bi) = match (target.rect.index(x, y), blurred.rect.index(x, y)) {
                (Some(a), Some(b)) => (a, b),
                _ => continue,
            };
            target.pixels[ti].0 = field.composite(
                target.pixels[ti].0,
                blurred.pixels[bi].0,
                (x as f32 + 0.5) + origin.x as f32,
                (y as f32 + 0.5) + origin.y as f32,
            );
        }
    }
}

fn scalar_gradient_endpoint_mix_at(
    start: &mut Surface,
    end: &Surface,
    inverse: &Transform,
    params: &crate::scene::GradientBlurParameters,
    origin: crate::math::Point,
) {
    let field = crate::gradient_blur::CompositeField::new(inverse, params);
    for y in start.rect.y..start.rect.bottom() {
        for x in start.rect.x..start.rect.right() {
            let (si, ei) = match (start.rect.index(x, y), end.rect.index(x, y)) {
                (Some(a), Some(b)) => (a, b),
                _ => continue,
            };
            let px = (x as f32 + 0.5) + origin.x as f32;
            let py = (y as f32 + 0.5) + origin.y as f32;
            let t = field
                .a
                .mul_add(px, field.b.mul_add(py, field.c))
                .clamp(0., 1.);
            let left = start.pixels[si].0;
            let right = end.pixels[ei].0;
            start.pixels[si].0 =
                std::array::from_fn(|channel| left[channel] + (right[channel] - left[channel]) * t);
        }
    }
}

#[test]
fn native_gradient_composite_matches_scalar_bitwise_across_shapes() {
    let mut seed = 0x593a_a001u32;
    let sizes = [
        (1u32, 1u32),
        (3, 1),
        (4, 1),
        (4, 4),
        (5, 3),
        (7, 2),
        (13, 9),
        (64, 17),
        (100, 3),
    ];
    let rect_origins = [(0, 0), (7, -5), (-9, 11)];
    let mut case = 0u32;
    let mut saw_sharp = false;
    let mut saw_blend = false;
    for (width, height) in sizes {
        for &(rx, ry) in &rect_origins {
            let rect = Rect::new(rx, ry, width, height);
            let blurred = random_surface(rect, &mut seed, true);
            let target = random_surface(rect, &mut seed, true);
            for smooth in [true, false] {
                let params = crate::scene::GradientBlurParameters {
                    start: [-3.5 + f64::from(case) * 0.37, 8.25],
                    end: [
                        f64::from(width) * 1.15 + f64::from(rx),
                        f64::from(height) * 0.8 - 2.5,
                    ],
                    start_count: 0.75,
                    end_count: 11.5,
                    smooth,
                    sketch: None,
                };
                let inverse = Transform([1.13, 0.21, -0.17, 0.89, 4.6, -7.2]);
                let origin = crate::math::Point::new(-3.75 + f64::from(case) * 0.125, 12.25);
                let field = crate::gradient_blur::CompositeField::new(&inverse, &params);
                for y in rect.y..rect.bottom() {
                    for x in rect.x..rect.right() {
                        let b = field.strength_f32(
                            (x as f32 + 0.5) + origin.x as f32,
                            (y as f32 + 0.5) + origin.y as f32,
                        );
                        if b < 1.0 {
                            saw_sharp = true;
                        } else {
                            saw_blend = true;
                        }
                    }
                }
                let mut native = target.try_clone().unwrap();
                let mut reference = target.try_clone().unwrap();
                gradient_blur_composite_at(&mut native, &blurred, &inverse, &params, origin);
                scalar_gradient_blur_composite_at(
                    &mut reference,
                    &blurred,
                    &inverse,
                    &params,
                    origin,
                );
                assert_surface_bits_eq(
                    &native,
                    &reference,
                    &format!("composite {width}x{height} @({rx},{ry}) smooth={smooth} case={case}"),
                );
                case += 1;
            }
        }
    }
    assert!(saw_sharp, "test matrix must cover b < 1");
    assert!(saw_blend, "test matrix must cover b >= 1");
}

#[test]
fn native_gradient_endpoint_matches_scalar_bitwise_across_shapes() {
    let mut seed = 0x0ddc_0ffe_u32;
    let sizes = [
        (1u32, 1u32),
        (2, 1),
        (4, 4),
        (5, 3),
        (7, 2),
        (13, 9),
        (100, 3),
    ];
    let rect_origins = [(0, 0), (7, -5), (-9, 11)];
    let mut case = 0u32;
    let mut saw_low = false;
    let mut saw_high = false;
    for (width, height) in sizes {
        for &(rx, ry) in &rect_origins {
            let rect = Rect::new(rx, ry, width, height);
            let end = random_surface(rect, &mut seed, true);
            let start = random_surface(rect, &mut seed, true);
            let params = crate::scene::GradientBlurParameters {
                start: [f64::from(rx) - 2.25, f64::from(ry) + 4.5],
                end: [
                    f64::from(rx) + f64::from(width) * 0.86,
                    f64::from(ry) + f64::from(height) * 1.41,
                ],
                start_count: 0.75,
                end_count: 11.5,
                smooth: case % 2 == 0,
                sketch: None,
            };
            let inverse = Transform([0.91, -0.22, 0.31, 1.07, -6.4, 3.3]);
            let origin = crate::math::Point::new(1.125 - f64::from(case) * 0.25, -4.75);
            let field = crate::gradient_blur::CompositeField::new(&inverse, &params);
            for y in rect.y..rect.bottom() {
                for x in rect.x..rect.right() {
                    let px = (x as f32 + 0.5) + origin.x as f32;
                    let py = (y as f32 + 0.5) + origin.y as f32;
                    let t = field
                        .a
                        .mul_add(px, field.b.mul_add(py, field.c))
                        .clamp(0., 1.);
                    if t < 0.5 {
                        saw_low = true;
                    } else {
                        saw_high = true;
                    }
                }
            }
            let mut native = start.try_clone().unwrap();
            let mut reference = start.try_clone().unwrap();
            gradient_endpoint_mix_at(&mut native, &end, &inverse, &params, origin);
            scalar_gradient_endpoint_mix_at(&mut reference, &end, &inverse, &params, origin);
            assert_surface_bits_eq(
                &native,
                &reference,
                &format!("endpoint {width}x{height} @({rx},{ry}) case={case}"),
            );
            case += 1;
        }
    }
    assert!(
        saw_low && saw_high,
        "test matrix must cover both endpoint plateaus"
    );
}

#[test]
fn native_gradient_blur_rect_mismatch_falls_back_to_scalar() {
    let target_rect = Rect::new(3, -2, 17, 9);
    let other_rect = Rect::new(5, -1, 13, 7);
    let mut seed = 0xabcd_1234u32;
    let mut target = random_surface(target_rect, &mut seed, true);
    let blurred = random_surface(other_rect, &mut seed, true);
    let params = crate::scene::GradientBlurParameters {
        start: [2.0, 3.0],
        end: [20.25, 9.75],
        start_count: 0.5,
        end_count: 10.0,
        smooth: true,
        sketch: None,
    };
    let inverse = Transform([1.1, 0.17, -0.03, 0.93, 2.2, -1.9]);
    let origin = crate::math::Point::new(0.375, -2.125);

    let field = crate::gradient_blur::CompositeField::new(&inverse, &params);
    let before = target.try_clone().unwrap();
    assert!(!field.composite_native(&mut target, &blurred, origin));
    assert_surface_bits_eq(&target, &before, "mismatch composite must not be touched");
    assert!(!field.endpoint_native(&mut target, &blurred, origin));
    assert_surface_bits_eq(&target, &before, "mismatch endpoint must not be touched");

    let mut native = before.try_clone().unwrap();
    let mut reference = before.try_clone().unwrap();
    gradient_blur_composite_at(&mut native, &blurred, &inverse, &params, origin);
    scalar_gradient_blur_composite_at(&mut reference, &blurred, &inverse, &params, origin);
    assert_surface_bits_eq(&native, &reference, "mismatched composite fallback");

    let mut end = random_surface(other_rect, &mut seed, true);
    let mut native = before.try_clone().unwrap();
    let mut reference = before.try_clone().unwrap();
    gradient_endpoint_mix_at(&mut native, &end, &inverse, &params, origin);
    scalar_gradient_endpoint_mix_at(&mut reference, &end, &inverse, &params, origin);
    assert_surface_bits_eq(&native, &reference, "mismatched endpoint fallback");
    end.pixels.clear();
    assert!(!field.endpoint_native(&mut target, &end, origin));
}

#[test]
fn native_gradient_blur_matches_scalar_for_non_finite_inputs() {
    let rect = Rect::new(-4, 3, 19, 7);
    let mut seed = 0x7ff0_0001u32;
    let blurred = random_surface(rect, &mut seed, true);
    let start = random_surface(rect, &mut seed, true);
    let special = [
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
        -0.0,
        f32::from_bits(0x7fc0_0001),
        f32::from_bits(0xffc1_2345),
        f32::from_bits(0x7f80_0001),
        f32::MIN_POSITIVE,
        f32::MAX,
        f32::MIN,
    ];
    let mut target = start.try_clone().unwrap();
    let mut end = blurred.try_clone().unwrap();
    for (i, value) in special.iter().enumerate() {
        let ti = (i * 37) % target.pixels.len();
        let bi = (i * 53 + 3) % end.pixels.len();
        target.pixels[ti].0[i % 4] = *value;
        end.pixels[bi].0[(i + 1) % 4] = *value;
    }
    let params = crate::scene::GradientBlurParameters {
        start: [-1.25, 2.5],
        end: [17.75, 9.0],
        start_count: 0.5,
        end_count: 9.25,
        smooth: true,
        sketch: None,
    };
    let inverse = Transform([0.87, 0.31, -0.12, 1.21, 3.7, -8.1]);
    let origin = crate::math::Point::new(0.625, -1.375);

    let mut native = target.try_clone().unwrap();
    let mut reference = target.try_clone().unwrap();
    gradient_blur_composite_at(&mut native, &end, &inverse, &params, origin);
    scalar_gradient_blur_composite_at(&mut reference, &end, &inverse, &params, origin);
    assert_surface_bits_eq(&native, &reference, "non-finite pixel composite");

    let mut native = target.try_clone().unwrap();
    let mut reference = target.try_clone().unwrap();
    gradient_endpoint_mix_at(&mut native, &end, &inverse, &params, origin);
    scalar_gradient_endpoint_mix_at(&mut reference, &end, &inverse, &params, origin);
    assert_surface_bits_eq(&native, &reference, "non-finite pixel endpoint");

    // Non-finite field counts and origin must take the untouched scalar path.
    let field = crate::gradient_blur::CompositeField {
        a: 0.125,
        b: -0.25,
        c: 0.5,
        start_count: f32::NAN,
        end_count: f32::INFINITY,
        smooth: true,
    };
    let before = target.try_clone().unwrap();
    assert!(!field.composite_native(&mut target, &end, origin));
    assert_surface_bits_eq(&target, &before, "non-finite field fallback");

    let endpoint_field = crate::gradient_blur::CompositeField {
        a: f32::NAN,
        b: -0.25,
        c: 0.5,
        start_count: 0.0,
        end_count: 0.0,
        smooth: true,
    };
    assert!(!endpoint_field.endpoint_native(&mut target, &end, origin));
    assert_surface_bits_eq(&target, &before, "non-finite field endpoint fallback");

    let field = crate::gradient_blur::CompositeField::new(&inverse, &params);
    for origin in [
        crate::math::Point::new(f64::NAN, 0.0),
        crate::math::Point::new(0.0, f64::INFINITY),
        crate::math::Point::new(f64::from(f32::MAX) * 2.0, 0.0),
    ] {
        let before = target.try_clone().unwrap();
        assert!(!field.composite_native(&mut target, &end, origin));
        assert_surface_bits_eq(&target, &before, "non-finite origin fallback");
        assert!(!field.endpoint_native(&mut target, &end, origin));
        assert_surface_bits_eq(&target, &before, "non-finite origin endpoint fallback");
    }
}

#[test]
fn native_gradient_blur_matches_scalar_for_extreme_finite_bits() {
    let rect = Rect::new(-6, 2, 23, 11);
    let mut seed = 0xdead_beef_u32;
    let mut make_extreme = || {
        let mut surface = Surface::new(rect).unwrap();
        for pixel in &mut surface.pixels {
            for channel in 0..4 {
                loop {
                    let value = f32::from_bits(next_u32(&mut seed));
                    if value.is_finite() {
                        pixel.0[channel] = value;
                        break;
                    }
                }
            }
        }
        surface
    };
    let target = make_extreme();
    let blurred = make_extreme();
    let mut params = crate::scene::GradientBlurParameters {
        start: [-1.0, 2.0],
        end: [17.0, 6.0],
        start_count: 0.25,
        end_count: 5.0,
        smooth: true,
        sketch: None,
    };
    for i in 0..8 {
        let value = f64::from(f32::from_bits(next_u32(&mut seed)));
        if value.is_finite() {
            if i % 2 == 0 {
                params.start_count = value;
            } else {
                params.end_count = value;
            }
        }
    }
    let inverse = Transform([0.97, 0.13, -0.21, 1.09, 2.75, -5.5]);
    let origin = crate::math::Point::new(0.0625, -2.75);
    let mut native = target.try_clone().unwrap();
    let mut reference = target.try_clone().unwrap();
    gradient_blur_composite_at(&mut native, &blurred, &inverse, &params, origin);
    scalar_gradient_blur_composite_at(&mut reference, &blurred, &inverse, &params, origin);
    assert_surface_bits_eq(&native, &reference, "extreme finite composite");

    let mut native = target.try_clone().unwrap();
    let mut reference = target.try_clone().unwrap();
    gradient_endpoint_mix_at(&mut native, &blurred, &inverse, &params, origin);
    scalar_gradient_endpoint_mix_at(&mut reference, &blurred, &inverse, &params, origin);
    assert_surface_bits_eq(&native, &reference, "extreme finite endpoint");
}

#[test]
fn native_gradient_blur_kernel_reports_handled_for_full_rects() {
    let rect = Rect::new(-2, 1, 5, 3);
    let mut seed = 0x1234_5678u32;
    let target = random_surface(rect, &mut seed, false);
    let other = random_surface(rect, &mut seed, false);
    let params = crate::scene::GradientBlurParameters {
        start: [0.0, 0.0],
        end: [5.0, 3.0],
        start_count: 0.0,
        end_count: 8.0,
        smooth: true,
        sketch: None,
    };
    let inverse = Transform([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
    let origin = crate::math::Point::new(0.25, -0.5);
    let field = crate::gradient_blur::CompositeField::new(&inverse, &params);
    let mut left = target.try_clone().unwrap();
    let mut right = other.try_clone().unwrap();
    let handled = field.composite_native(&mut left, &other, origin);
    #[cfg(target_arch = "aarch64")]
    assert!(handled, "aarch64 must use the NEON composite kernel");
    #[cfg(not(target_arch = "aarch64"))]
    let _ = handled;
    let mut endpoint = right.try_clone().unwrap();
    let handled = field.endpoint_native(&mut endpoint, &other, origin);
    #[cfg(target_arch = "aarch64")]
    assert!(handled, "aarch64 must use the NEON endpoint kernel");
    #[cfg(not(target_arch = "aarch64"))]
    let _ = handled;
    let mut left_reference = target.try_clone().unwrap();
    scalar_gradient_blur_composite_at(&mut left_reference, &other, &inverse, &params, origin);
    assert_surface_bits_eq(&left, &left_reference, "handled composite parity");
}
