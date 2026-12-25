//! Safe Rust wrappers over the C++17 SIMD + AArch64 assembly exact certified
//! bilinear RGBA interpolation and fused surface tint-atop kernels
//! (`csrc/bilinear_tint_simd.cpp`, `csrc/aarch64_resample_tint_kernels.S`).

use futureox_design_foundation::pixel::{BlendMode, Pixel};

const _: () = {
    assert!(std::mem::size_of::<Pixel>() == 16);
    assert!(std::mem::align_of::<Pixel>() == 4);
};

#[cfg(not(target_arch = "wasm32"))]
const TINT_MODE_NORMAL: u32 = 0;
#[cfg(not(target_arch = "wasm32"))]
const TINT_MODE_PLUS_LIGHTER: u32 = 1;

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_cpp_simd_bilinear_certified_rgba_f32(
        p0: *const f32,
        p1: *const f32,
        p2: *const f32,
        p3: *const f32,
        u: f32,
        v: f32,
        out_rgba: *mut f32,
    ) -> u32;
    fn futureox_cpp_simd_bilinear_row_certified_f32x4(
        src_rgba: *const f32,
        src_width: usize,
        src_height: usize,
        iy: i32,
        v: f32,
        ix_buf: *const i32,
        u_buf: *const f32,
        count: usize,
        opacity: f32,
        dst_rgba: *mut f32,
        retry_flags: *mut u8,
    ) -> usize;
    fn futureox_cpp_simd_apply_tint_f32x4(
        pixels_f32x4: *mut f32,
        pixel_count: usize,
        tint: *const f32,
        mode: u32,
        quantize_rgba8: i32,
    ) -> i32;
}

/// Scalar reference for [`bilinear_certified_rgba`].
#[inline]
pub fn scalar_bilinear_certified_rgba(p: [Pixel; 4], u: f32, v: f32) -> (Pixel, u32) {
    if !(0.0..=1.0).contains(&u) || !(0.0..=1.0).contains(&v) {
        return (Pixel::default(), 0);
    }
    let x = f64::from(u);
    let y = f64::from(v);
    let mut out = [0.0f32; 4];
    let mut mask = 0u32;
    for c in 0..4 {
        let vals = [p[0].0[c], p[1].0[c], p[2].0[c], p[3].0[c]];
        if !vals.iter().all(|v| v.is_finite()) {
            continue;
        }
        let a = vals.map(|val| if val == 0.0 { 0.0 } else { f64::from(val) });
        let left = a[0] * (1.0 - x) + a[1] * x;
        let right = a[2] * (1.0 - x) + a[3] * x;
        let approx = left * (1.0 - y) + right * y;
        let max_abs = a.into_iter().map(f64::abs).fold(0.0, f64::max);
        let bound = 128.0 * f64::EPSILON * max_abs;
        let lower = (approx - bound) as f32;
        let upper = (approx + bound) as f32;
        if lower.to_bits() == upper.to_bits() {
            out[c] = lower;
            mask |= 1u32 << c;
        }
    }
    (Pixel(out), mask)
}

/// Evaluate exact certified 4-channel RGBA bilinear interpolation in binary64
/// SIMD. Returns `(pixel, certified_mask)` where bit `c` is set iff channel `c`
/// is mathematically certified 0-ULP identical to the 19-limb exact rational
/// sampler.
#[inline]
pub fn bilinear_certified_rgba(p: [Pixel; 4], u: f32, v: f32) -> (Pixel, u32) {
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut out = [0.0f32; 4];
        // SAFETY: Each `Pixel` is `#[repr(transparent)]` over `[f32; 4]`, and
        // `out` has 4 writable floats.
        let mask = unsafe {
            futureox_cpp_simd_bilinear_certified_rgba_f32(
                p[0].0.as_ptr(),
                p[1].0.as_ptr(),
                p[2].0.as_ptr(),
                p[3].0.as_ptr(),
                u,
                v,
                out.as_mut_ptr(),
            )
        };
        (Pixel(out), mask)
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_bilinear_certified_rgba(p, u, v)
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        scalar_bilinear_certified_rgba(p, u, v)
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn wasm_bilinear_certified_rgba(p: [Pixel; 4], u: f32, v: f32) -> (Pixel, u32) {
    use core::arch::wasm32::{
        f64x2_abs, f64x2_add, f64x2_extract_lane, f64x2_max, f64x2_mul, f64x2_promote_low_f32x4,
        f64x2_splat, f64x2_sub, i32x4_shuffle, v128, v128_load,
    };
    if !(0.0..=1.0).contains(&u) || !(0.0..=1.0).contains(&v) {
        return (Pixel::default(), 0);
    }
    let vx = f64x2_splat(f64::from(u));
    let v1mx = f64x2_splat(1.0 - f64::from(u));
    let vy = f64x2_splat(f64::from(v));
    let v1my = f64x2_splat(1.0 - f64::from(v));
    let v_eps = f64x2_splat(128.0 * f64::EPSILON);
    // SAFETY: Each `Pixel` is `[f32; 4]`.
    let (v0, v1, v2, v3) = unsafe {
        (
            v128_load(p[0].0.as_ptr().cast::<v128>()),
            v128_load(p[1].0.as_ptr().cast::<v128>()),
            v128_load(p[2].0.as_ptr().cast::<v128>()),
            v128_load(p[3].0.as_ptr().cast::<v128>()),
        )
    };
    let mut out = [0.0f32; 4];
    let mut mask = 0u32;
    let eval_pair = |a0: v128,
                     a1: v128,
                     a2: v128,
                     a3: v128,
                     base_c: usize,
                     out: &mut [f32; 4],
                     mask: &mut u32| {
        let left = f64x2_add(f64x2_mul(a0, v1mx), f64x2_mul(a1, vx));
        let right = f64x2_add(f64x2_mul(a2, v1mx), f64x2_mul(a3, vx));
        let approx = f64x2_add(f64x2_mul(left, v1my), f64x2_mul(right, vy));
        let max_abs = f64x2_max(
            f64x2_max(f64x2_abs(a0), f64x2_abs(a1)),
            f64x2_max(f64x2_abs(a2), f64x2_abs(a3)),
        );
        let bound = f64x2_mul(v_eps, max_abs);
        let lo_v = f64x2_sub(approx, bound);
        let hi_v = f64x2_add(approx, bound);
        let lanes = [
            (
                base_c,
                f64x2_extract_lane::<0>(lo_v),
                f64x2_extract_lane::<0>(hi_v),
            ),
            (
                base_c + 1,
                f64x2_extract_lane::<1>(lo_v),
                f64x2_extract_lane::<1>(hi_v),
            ),
        ];
        for (c, lo, hi) in lanes {
            if !p[0].0[c].is_finite()
                || !p[1].0[c].is_finite()
                || !p[2].0[c].is_finite()
                || !p[3].0[c].is_finite()
            {
                continue;
            }
            let lower = lo as f32;
            let upper = hi as f32;
            if lower.to_bits() == upper.to_bits() {
                out[c] = lower;
                *mask |= 1u32 << c;
            }
        }
    };
    let normalize_zero = |vals: [f32; 2]| {
        core::arch::wasm32::f64x2(
            if vals[0] == 0.0 { 0.0 } else { f64::from(vals[0]) },
            if vals[1] == 0.0 { 0.0 } else { f64::from(vals[1]) },
        )
    };
    let _ = (v0, v1, v2, v3, f64x2_promote_low_f32x4, i32x4_shuffle::<0, 1, 2, 3>);
    eval_pair(
        normalize_zero([p[0].0[0], p[0].0[1]]),
        normalize_zero([p[1].0[0], p[1].0[1]]),
        normalize_zero([p[2].0[0], p[2].0[1]]),
        normalize_zero([p[3].0[0], p[3].0[1]]),
        0,
        &mut out,
        &mut mask,
    );
    eval_pair(
        normalize_zero([p[0].0[2], p[0].0[3]]),
        normalize_zero([p[1].0[2], p[1].0[3]]),
        normalize_zero([p[2].0[2], p[2].0[3]]),
        normalize_zero([p[3].0[2], p[3].0[3]]),
        2,
        &mut out,
        &mut mask,
    );
    (Pixel(out), mask)
}

/// Borrowed RGBA32F source image dimensions for [`bilinear_row_certified`].
#[derive(Clone, Copy)]
pub struct BilinearRowSource<'a> {
    pub pixels: &'a [Pixel],
    pub width: usize,
    pub height: usize,
}

/// Borrowed scanline sample coordinates for [`bilinear_row_certified`].
#[derive(Clone, Copy)]
pub struct BilinearRowCoords<'a> {
    pub iy: i32,
    pub v: f32,
    pub ix: &'a [i32],
    pub u: &'a [f32],
}

/// Batch-sample one interior bilinear scanline of RGBA pixels with exact
/// binary64 certification + opacity multiplication. Returns the number of
/// pixels flagged `retry_flags[i] = 1` for exact 19-limb scalar fallback.
pub fn bilinear_row_certified(
    src: BilinearRowSource<'_>,
    coords: BilinearRowCoords<'_>,
    opacity: f32,
    dst_pixels: &mut [Pixel],
    retry_flags: &mut [u8],
) -> usize {
    let count = dst_pixels.len();
    assert_eq!(coords.ix.len(), count, "ix_buf length mismatch");
    assert_eq!(coords.u.len(), count, "u_buf length mismatch");
    assert_eq!(retry_flags.len(), count, "retry_flags length mismatch");
    let Some(expected_src) = src.width.checked_mul(src.height) else {
        retry_flags.fill(1);
        return count;
    };
    if count == 0 {
        return 0;
    }
    if src.pixels.len() < expected_src
        || src.width < 2
        || src.height < 2
        || coords.iy < 0
        || (coords.iy as usize) + 1 >= src.height
        || !(0.0..=1.0).contains(&coords.v)
    {
        retry_flags.fill(1);
        return count;
    }

    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `src.pixels.len() >= src.width * src.height`, `coords.iy + 1 < src.height`,
        // and all per-pixel buffers have identical length `count`.
        unsafe {
            futureox_cpp_simd_bilinear_row_certified_f32x4(
                src.pixels.as_ptr().cast::<f32>(),
                src.width,
                src.height,
                coords.iy,
                coords.v,
                coords.ix.as_ptr(),
                coords.u.as_ptr(),
                count,
                opacity,
                dst_pixels.as_mut_ptr().cast::<f32>(),
                retry_flags.as_mut_ptr(),
            )
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        let mut retries = 0usize;
        let top_start = (coords.iy as usize) * src.width;
        let bot_start = top_start + src.width;
        let max_ix = (src.width - 1) as i64;
        for i in 0..count {
            let ix = i64::from(coords.ix[i]);
            if ix < 0 || ix >= max_ix {
                retry_flags[i] = 1;
                retries += 1;
                continue;
            }
            let x = ix as usize;
            let (sample, mask) = scalar_bilinear_certified_rgba(
                [
                    src.pixels[top_start + x],
                    src.pixels[top_start + x + 1],
                    src.pixels[bot_start + x],
                    src.pixels[bot_start + x + 1],
                ],
                coords.u[i],
                coords.v,
            );
            if mask != 0xF {
                retry_flags[i] = 1;
                retries += 1;
                continue;
            }
            dst_pixels[i] = sample.opacity(opacity);
            retry_flags[i] = 0;
        }
        retries
    }
}

/// Scalar reference for [`apply_tint_pixels`].
pub fn scalar_apply_tint_pixels(
    pixels: &mut [Pixel],
    tint: Pixel,
    mode: BlendMode,
    quantize_rgba8: bool,
) {
    if tint.0[3] <= 0.0 || tint.0[3].is_nan() {
        return;
    }
    for p in pixels.iter_mut() {
        if p.0[3] > 0.0 {
            let tinted = p.tint_atop(tint, mode);
            *p = if quantize_rgba8 {
                tinted.rgba8_quantized()
            } else {
                tinted
            };
        }
    }
}

/// Apply `tint` atop every pixel with `p.0[3] > 0.0` in-place using native SIMD
/// / AArch64 assembly when `mode` is `BlendMode::Normal` or
/// `BlendMode::PlusLighter`. Returns `true` if handled, or `false` (leaving
/// `pixels` untouched) so the caller runs the generic blend-mode path.
#[inline]
pub fn apply_tint_pixels(
    pixels: &mut [Pixel],
    tint: Pixel,
    mode: BlendMode,
    quantize_rgba8: bool,
) -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        let code = match mode {
            BlendMode::Normal => TINT_MODE_NORMAL,
            BlendMode::PlusLighter => TINT_MODE_PLUS_LIGHTER,
            _ => return false,
        };
        if pixels.is_empty() || !(tint.0[3] > 0.0) {
            return true;
        }
        // Measured crossover: scalar wins for a single pixel.
        if pixels.len() < 2 {
            scalar_apply_tint_pixels(pixels, tint, mode, quantize_rgba8);
            return true;
        }
        // SAFETY: `pixels` is a contiguous mutable slice of `Pixel` (`[f32; 4]`),
        // and `tint.0` has 4 readable floats.
        unsafe {
            futureox_cpp_simd_apply_tint_f32x4(
                pixels.as_mut_ptr().cast::<f32>(),
                pixels.len(),
                tint.0.as_ptr(),
                code,
                i32::from(quantize_rgba8),
            ) != 0
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        match mode {
            BlendMode::Normal | BlendMode::PlusLighter => {
                scalar_apply_tint_pixels(pixels, tint, mode, quantize_rgba8);
                true
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bilinear_certified_rgba_matches_scalar_bit_for_bit() {
        let corners = [
            Pixel([-0.0, 0.25, 0.75, 1.0]),
            Pixel([0.5, 0.5, 0.25, 0.5]),
            Pixel([1.0, -0.0, 0.125, 0.75]),
            Pixel([0.125, 0.875, 0.625, 0.25]),
        ];
        for (u, v) in [
            (0.0, 0.0),
            (1.0, 0.0),
            (0.0, 1.0),
            (1.0, 1.0),
            (0.25, 0.75),
            (0.33333334, 0.6666667),
            (-0.0, 0.5),
            (-0.1, 0.5),
            (0.5, 1.1),
            (f32::NAN, 0.5),
        ] {
            let (ep, em) = scalar_bilinear_certified_rgba(corners, u, v);
            let (ap, am) = bilinear_certified_rgba(corners, u, v);
            assert_eq!(am, em, "u={u} v={v}");
            for c in 0..4 {
                if (em & (1 << c)) != 0 {
                    assert_eq!(ap.0[c].to_bits(), ep.0[c].to_bits(), "u={u} v={v} c={c}");
                }
            }
        }
        // Non-finite corner clears ONLY its channel bit.
        let mut mixed = corners;
        mixed[2].0[1] = f32::NAN;
        mixed[3].0[3] = f32::INFINITY;
        let (ep, em) = scalar_bilinear_certified_rgba(mixed, 0.25, 0.75);
        let (ap, am) = bilinear_certified_rgba(mixed, 0.25, 0.75);
        assert_eq!(am, em);
        assert_eq!(am & (1 << 1), 0);
        assert_eq!(am & (1 << 3), 0);
        for c in [0, 2] {
            if (em & (1 << c)) != 0 {
                assert_eq!(ap.0[c].to_bits(), ep.0[c].to_bits());
            }
        }
    }

    #[test]
    fn bilinear_row_certified_matches_scalar_and_flags_edges_and_nans() {
        let w = 16usize;
        let h = 8usize;
        let mut src = vec![Pixel::default(); w * h];
        let mut seed = 0x9182_7364u32;
        for p in &mut src {
            for ch in &mut p.0 {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                *ch = (seed & 0xFFFF) as f32 / 65535.0;
            }
        }
        // Inject a NaN texel at (5, 3) and -0.0 at (2, 3).
        src[3 * w + 5].0[2] = f32::NAN;
        src[3 * w + 2] = Pixel([-0.0, -0.0, -0.0, -0.0]);

        let ix_buf: Vec<i32> = vec![-1, 0, 1, 2, 4, 5, 14, 15, 3, 7, 10];
        let u_buf: Vec<f32> = vec![0.5, 0.25, 0.75, 0.5, 0.3, 0.5, 0.25, 0.5, -0.2, 1.2, 0.125];
        let count = ix_buf.len();
        let mut dst = vec![Pixel::default(); count];
        let mut flags = vec![0xFFu8; count];
        let opacity = 0.75f32;
        let retries = bilinear_row_certified(
            BilinearRowSource {
                pixels: &src,
                width: w,
                height: h,
            },
            BilinearRowCoords {
                iy: 3,
                v: 0.375,
                ix: &ix_buf,
                u: &u_buf,
            },
            opacity,
            &mut dst,
            &mut flags,
        );
        let mut expected_retries = 0usize;
        for i in 0..count {
            let ix = ix_buf[i];
            let valid_ix = ix >= 0 && (ix as usize) + 1 < w;
            let expected = if valid_ix {
                let x = ix as usize;
                let (p, m) = scalar_bilinear_certified_rgba(
                    [
                        src[3 * w + x],
                        src[3 * w + x + 1],
                        src[4 * w + x],
                        src[4 * w + x + 1],
                    ],
                    u_buf[i],
                    0.375,
                );
                if m == 0xF {
                    Some(p.opacity(opacity))
                } else {
                    None
                }
            } else {
                None
            };
            match expected {
                Some(ep) => {
                    assert_eq!(flags[i], 0, "i={i} should certify");
                    assert_eq!(dst[i].0.map(f32::to_bits), ep.0.map(f32::to_bits), "i={i}");
                }
                None => {
                    assert_eq!(flags[i], 1, "i={i} should retry");
                    expected_retries += 1;
                }
            }
        }
        assert_eq!(retries, expected_retries);
    }

    #[test]
    fn apply_tint_pixels_matches_scalar_bit_for_bit_across_all_regimes() {
        let special = [
            Pixel([0.0, 0.0, 0.0, 0.0]),
            Pixel([-0.0, 0.25, 0.5, -0.0]),
            Pixel([0.5, 0.25, 0.75, -0.25]),
            Pixel([0.1, 0.2, 0.3, f32::NAN]),
            Pixel([0.2, 0.4, 0.6, 1.0]),
            Pixel([-0.0, -0.0, -0.0, 0.5]),
            Pixel([0.0, 0.5, 1.5, 0.5]),
            Pixel([f32::NAN, 0.25, f32::INFINITY, 0.75]),
            Pixel([0.5 / 255.0, 1.5 / 255.0, 2.5 / 255.0, 1.0]),
        ];
        let mut seed = 0x55AA_1234u32;
        let mut base = special.to_vec();
        for _ in 0..64 {
            let mut arr = [0.0f32; 4];
            for ch in &mut arr {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                *ch = ((seed & 0xFFFF) as f32 / 32768.0) - 0.5;
            }
            base.push(Pixel(arr));
        }

        for mode in [BlendMode::Normal, BlendMode::PlusLighter] {
            for quantize in [false, true] {
                for tint in [
                    Pixel([0.25, 0.5, 0.75, 0.5]),
                    Pixel([1.0, 0.0, 0.25, 1.0]),
                    Pixel([-0.0, -0.0, -0.0, 1.0]),
                    Pixel([0.5, 0.5, 0.5, 0.0]),
                    Pixel([0.5, 0.5, 0.5, f32::NAN]),
                ] {
                    for len in [0usize, 1, 2, 3, 7, base.len()] {
                        let mut expected = base[..len].to_vec();
                        let mut actual = base[..len].to_vec();
                        scalar_apply_tint_pixels(&mut expected, tint, mode, quantize);
                        assert!(apply_tint_pixels(&mut actual, tint, mode, quantize));
                        for (i, (e, a)) in expected.iter().zip(actual.iter()).enumerate() {
                            for c in 0..4 {
                                if e.0[c].is_nan() {
                                    assert!(
                                        a.0[c].is_nan(),
                                        "mode={mode:?} q={quantize} i={i} c={c}"
                                    );
                                } else {
                                    assert_eq!(
                                        a.0[c].to_bits(),
                                        e.0[c].to_bits(),
                                        "mode={mode:?} q={quantize} tint={tint:?} i={i} c={c} src={:?} got={} exp={}",
                                        base[i],
                                        a.0[c],
                                        e.0[c]
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
        let mut untouched = base.clone();
        assert!(!apply_tint_pixels(
            &mut untouched,
            Pixel([0.5, 0.5, 0.5, 0.5]),
            BlendMode::Multiply,
            false
        ));
        for (a, b) in untouched.iter().zip(base.iter()) {
            assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
        }
    }
}
