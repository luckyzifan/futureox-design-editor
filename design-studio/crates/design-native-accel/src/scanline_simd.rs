//! Safe Rust wrappers for `csrc/scanline_simd.cpp` and `csrc/aarch64_scanline_kernels.S`.
//!
//! Covers three exactness-first CPU hot paths across ARM64 AArch64 assembly/NEON,
//! x86_64 AVX2/AVX/F16C/SSE4.1/SSE2, and WASM/scalar reference fallbacks:
//! - Exact binary64 separable box-blur exponent screening and line filtering (`box_line.rs`).
//! - Hardware IEEE-754 f32 <-> f16 conversion (`float16_simd.rs`).
//! - Masked solid-color Normal Source-Over and opaque-solid row shading (`painter/solid.rs`).

use futureox_design_foundation::pixel::Pixel;

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_cpp_simd_exact_line_by_exponents(
        samples: *const f32,
        count: usize,
        window: i32,
    ) -> i32;
    fn futureox_cpp_simd_box_blur_exact_rgba_f32x4(
        src_f32x4: *const f32,
        dst_f32x4: *mut f32,
        len: usize,
        radius: usize,
        clamp_edges: i32,
    );
    fn futureox_cpp_simd_box_blur_exact_alpha_f32(
        src_f32: *const f32,
        dst_f32: *mut f32,
        len: usize,
        radius: usize,
        clamp_edges: i32,
    );
    pub(crate) fn futureox_cpp_simd_f32_to_f16(src: *const f32, dst: *mut u16, count: usize);
    pub(crate) fn futureox_cpp_simd_f16_to_f32(src: *const u16, dst: *mut f32, count: usize);
    fn futureox_cpp_simd_shade_solid_normal_masked_f32x4(
        dst_f32x4: *mut f32,
        masks_f32: *const f32,
        pixel_count: usize,
        color_f32x4: *const f32,
    ) -> usize;
    fn futureox_cpp_simd_fill_opaque_solid_masked_f32x4(
        dst_f32x4: *mut f32,
        masks_f32: *const f32,
        pixel_count: usize,
        color_f32x4: *const f32,
    ) -> usize;
}

/// Pure-Rust reference exponent-span eligibility check matching `box_line::exact_line_by_exponents`.
pub fn scalar_exact_line_by_exponents(samples: &[f32], window: i32) -> bool {
    const BLOCK: usize = 64;
    let extra = 32 - ((window as u32).saturating_sub(1)).leading_zeros();
    let mut hi = [0_u32; 4];
    let mut lo = [u32::MAX; 4];
    let (blocks, tail) = samples.as_chunks::<BLOCK>();
    for block in blocks {
        let (chunks, _) = block.as_chunks::<4>();
        for chunk in chunks {
            for lane in 0..4 {
                let bits = chunk[lane].to_bits();
                hi[lane] = hi[lane].max(bits);
                lo[lane] = lo[lane].min(bits.wrapping_sub(1));
            }
        }
        if hi.iter().any(|&value| value > 0x3f80_0000) {
            return false;
        }
    }
    let mut max_bits = hi.into_iter().max().unwrap_or(0);
    let mut min_bits = lo.into_iter().min().unwrap_or(u32::MAX);
    for value in tail {
        let bits = value.to_bits();
        max_bits = max_bits.max(bits);
        min_bits = min_bits.min(bits.wrapping_sub(1));
    }
    let min_nonzero_bits = min_bits.saturating_add(1);
    max_bits <= 0x3f80_0000
        && min_nonzero_bits >= 0x0080_0000
        && i64::from(max_bits >> 23) - i64::from(min_nonzero_bits >> 23) + 24 + i64::from(extra)
            <= 52
}

/// Hardware-accelerated exact exponent-span eligibility check for box-blur scanlines.
#[inline]
pub fn exact_line_by_exponents(samples: &[f32], window: i32) -> bool {
    // Measured crossover: native call overhead dominates scalar below 4 samples.
    if samples.len() < 4 {
        return scalar_exact_line_by_exponents(samples, window);
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `samples` is a valid readable slice of `samples.len()` f32s;
        // the C++/ASM kernel handles `len == 0` without dereferencing the pointer.
        unsafe {
            futureox_cpp_simd_exact_line_by_exponents(samples.as_ptr(), samples.len(), window) != 0
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_exact_line_by_exponents(samples, window)
    }
}

/// Pure-Rust reference exact binary64 box filter for `[f32; CHANNELS]` lines.
pub fn scalar_box_blur_exact_line<const CHANNELS: usize>(
    source: &[[f32; CHANNELS]],
    dest: &mut [[f32; CHANNELS]],
    radius: usize,
    clamp_edges: bool,
) {
    assert_eq!(source.len(), dest.len());
    let len = source.len();
    if len == 0 {
        return;
    }
    let denominator = (2_u64 * radius as u64 + 1) as f64;
    let mut sum = [0_f64; CHANNELS];
    for index in 0..=radius {
        let pixel = if clamp_edges {
            &source[index.min(len - 1)]
        } else if index < len {
            &source[index]
        } else {
            break;
        };
        for (s, value) in sum.iter_mut().zip(pixel) {
            *s += f64::from(*value);
        }
    }
    if clamp_edges {
        for _ in 0..radius {
            for (s, value) in sum.iter_mut().zip(&source[0]) {
                *s += f64::from(*value);
            }
        }
    }
    let emit = |out: &mut [f32; CHANNELS], sum: &[f64; CHANNELS]| {
        *out = std::array::from_fn(|i| (sum[i] / denominator) as f32);
    };
    let step =
        |sum: &mut [f64; CHANNELS], entering: &[f32; CHANNELS], leaving: &[f32; CHANNELS]| {
            for i in 0..CHANNELS {
                sum[i] += f64::from(entering[i]);
                sum[i] -= f64::from(leaving[i]);
            }
        };
    let leaving = radius.min(len);
    for at in 0..leaving {
        emit(&mut dest[at], &sum);
        if clamp_edges {
            step(
                &mut sum,
                &source[(at + radius + 1).min(len - 1)],
                &source[0],
            );
        } else if let Some(entering) = source.get(at + radius + 1) {
            step(&mut sum, entering, &[0_f32; CHANNELS]);
        }
    }
    let middle_end = len.saturating_sub(radius + 1);
    if middle_end > radius {
        for ((out, entering), leaving_sample) in dest[radius..middle_end]
            .iter_mut()
            .zip(&source[2 * radius + 1..len])
            .zip(&source[..middle_end - radius])
        {
            emit(out, &sum);
            step(&mut sum, entering, leaving_sample);
        }
    }
    for (at, out) in dest.iter_mut().enumerate().skip(middle_end.max(leaving)) {
        emit(out, &sum);
        let leaving_sample = &source[at.saturating_sub(radius)];
        if clamp_edges {
            step(&mut sum, &source[len - 1], leaving_sample);
        } else {
            for (s, value) in sum.iter_mut().zip(leaving_sample) {
                *s -= f64::from(*value);
            }
        }
    }
}

/// Hardware-accelerated exact binary64 box filter for 4-channel RGBA scanlines.
#[inline]
pub fn box_blur_exact_rgba_line(
    source: &[[f32; 4]],
    dest: &mut [[f32; 4]],
    radius: usize,
    clamp_edges: bool,
) {
    assert_eq!(source.len(), dest.len());
    if source.is_empty() {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `source` and `dest` are non-overlapping slices of identical
        // length `len`, laid out as `len * 4` contiguous `f32` lanes.
        unsafe {
            futureox_cpp_simd_box_blur_exact_rgba_f32x4(
                source.as_ptr().cast::<f32>(),
                dest.as_mut_ptr().cast::<f32>(),
                source.len(),
                radius,
                i32::from(clamp_edges),
            );
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_box_blur_exact_line::<4>(source, dest, radius, clamp_edges);
    }
}

/// Hardware-accelerated exact binary64 box filter for 1-channel alpha scanlines.
#[inline]
pub fn box_blur_exact_alpha_line(
    source: &[[f32; 1]],
    dest: &mut [[f32; 1]],
    radius: usize,
    clamp_edges: bool,
) {
    assert_eq!(source.len(), dest.len());
    if source.is_empty() {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `source` and `dest` are non-overlapping slices of `len` f32s.
        unsafe {
            futureox_cpp_simd_box_blur_exact_alpha_f32(
                source.as_ptr().cast::<f32>(),
                dest.as_mut_ptr().cast::<f32>(),
                source.len(),
                radius,
                i32::from(clamp_edges),
            );
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_box_blur_exact_line::<1>(source, dest, radius, clamp_edges);
    }
}

/// Pure-Rust reference masked solid-color Normal Source-Over row shader.
pub fn scalar_shade_solid_normal_masked(dst: &mut [Pixel], masks: &[f32], color: Pixel) -> usize {
    assert_eq!(dst.len(), masks.len());
    let mut shaded = 0;
    for (pixel, &alpha) in dst.iter_mut().zip(masks) {
        if alpha <= 0. {
            continue;
        }
        *pixel = pixel.over_normal(color.opacity(alpha));
        shaded += 1;
    }
    shaded
}

/// Hardware-accelerated masked solid-color Normal Source-Over row shader.
#[inline]
pub fn shade_solid_normal_masked(dst: &mut [Pixel], masks: &[f32], color: Pixel) -> usize {
    assert_eq!(dst.len(), masks.len());
    if dst.is_empty() {
        return 0;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]`, `dst` and
        // `masks` share the verified length `dst.len()`, and `color.0` has 4 f32s.
        unsafe {
            futureox_cpp_simd_shade_solid_normal_masked_f32x4(
                dst.as_mut_ptr().cast::<f32>(),
                masks.as_ptr(),
                dst.len(),
                color.0.as_ptr(),
            )
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_shade_solid_normal_masked(dst, masks, color)
    }
}

/// Pure-Rust reference masked opaque-solid Normal row shader (`fill_opaque_row`).
pub fn scalar_fill_opaque_solid_masked(dst: &mut [Pixel], masks: &[f32], color: Pixel) -> usize {
    assert_eq!(dst.len(), masks.len());
    let mut shaded = 0;
    for (pixel, &coverage) in dst.iter_mut().zip(masks) {
        if coverage <= 0. {
            continue;
        }
        if coverage == 1. {
            *pixel = color;
        } else {
            *pixel = pixel.over_normal(color.opacity(coverage));
        }
        shaded += 1;
    }
    shaded
}

/// Hardware-accelerated masked opaque-solid Normal row shader (`fill_opaque_row`).
#[inline]
pub fn fill_opaque_solid_masked(dst: &mut [Pixel], masks: &[f32], color: Pixel) -> usize {
    assert_eq!(dst.len(), masks.len());
    if dst.is_empty() {
        return 0;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]`, `dst` and
        // `masks` share length `dst.len()`, and `color.0` has 4 f32s.
        unsafe {
            futureox_cpp_simd_fill_opaque_solid_masked_f32x4(
                dst.as_mut_ptr().cast::<f32>(),
                masks.as_ptr(),
                dst.len(),
                color.0.as_ptr(),
            )
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_fill_opaque_solid_masked(dst, masks, color)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn next_u32(seed: &mut u32) -> u32 {
        *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        *seed
    }

    #[test]
    fn exact_line_by_exponents_matches_scalar_oracle_across_lengths_and_edges() {
        let mut seed = 0x51a7_9c33_u32;
        for len in [0usize, 1, 3, 4, 7, 15, 16, 63, 64, 65, 127, 128, 129, 513] {
            for mode in 0..6 {
                let samples: Vec<f32> = (0..len)
                    .map(|i| match mode {
                        0 => 0.0,
                        1 => ((next_u32(&mut seed) % 256) as f32) / 255.0,
                        2 => {
                            if i == len / 2 {
                                1.0001
                            } else {
                                0.5
                            }
                        }
                        3 => {
                            if i == len.saturating_sub(1) {
                                -0.0
                            } else {
                                0.25
                            }
                        }
                        4 => {
                            if i == len / 3 {
                                f32::from_bits(0x0040_0000) // subnormal
                            } else {
                                0.5
                            }
                        }
                        _ => {
                            let exp = 118 + (next_u32(&mut seed) % 9);
                            let mant = next_u32(&mut seed) & 0x007f_ffff;
                            f32::from_bits((exp << 23) | mant)
                        }
                    })
                    .collect();
                for window in [-1, 0, 1, 3, 7, 16, 33, 257, 1025] {
                    assert_eq!(
                        exact_line_by_exponents(&samples, window),
                        scalar_exact_line_by_exponents(&samples, window),
                        "mismatch len={len} mode={mode} window={window}"
                    );
                }
            }
        }
    }

    #[test]
    fn box_blur_exact_rgba_and_alpha_match_scalar_bit_for_bit() {
        let mut seed = 0x91e1_0da5_u32;
        for len in [0usize, 1, 2, 3, 4, 5, 8, 15, 16, 17, 63, 64, 65, 259] {
            let rgba_src: Vec<[f32; 4]> = (0..len)
                .map(|_| {
                    std::array::from_fn(|_| {
                        let byte = (next_u32(&mut seed) % 256) as f32;
                        byte / 255.0
                    })
                })
                .collect();
            let alpha_src: Vec<[f32; 1]> = rgba_src.iter().map(|p| [p[3]]).collect();
            for radius in [0usize, 1, 2, 3, 4, 7, 12, 32, 80] {
                for clamp_edges in [false, true] {
                    let mut simd_rgba = vec![[f32::NAN; 4]; len];
                    let mut ref_rgba = vec![[f32::NAN; 4]; len];
                    box_blur_exact_rgba_line(&rgba_src, &mut simd_rgba, radius, clamp_edges);
                    scalar_box_blur_exact_line::<4>(&rgba_src, &mut ref_rgba, radius, clamp_edges);
                    for (i, (a, b)) in simd_rgba.iter().zip(&ref_rgba).enumerate() {
                        assert_eq!(
                            a.map(f32::to_bits),
                            b.map(f32::to_bits),
                            "rgba mismatch len={len} r={radius} clamp={clamp_edges} idx={i}"
                        );
                    }

                    let mut simd_alpha = vec![[f32::NAN]; len];
                    let mut ref_alpha = vec![[f32::NAN]; len];
                    box_blur_exact_alpha_line(&alpha_src, &mut simd_alpha, radius, clamp_edges);
                    scalar_box_blur_exact_line::<1>(
                        &alpha_src,
                        &mut ref_alpha,
                        radius,
                        clamp_edges,
                    );
                    for (i, (a, b)) in simd_alpha.iter().zip(&ref_alpha).enumerate() {
                        assert_eq!(
                            a[0].to_bits(),
                            b[0].to_bits(),
                            "alpha mismatch len={len} r={radius} clamp={clamp_edges} idx={i}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn masked_solid_normal_and_opaque_shaders_match_scalar_0_ulp() {
        let mut seed = 0x3c6e_f35f_u32;
        let special_masks = [
            0.0_f32,
            -0.0,
            -0.25,
            0.125,
            0.5,
            0.99999994,
            1.0,
            1.5,
            f32::NAN,
            f32::NEG_INFINITY,
            f32::INFINITY,
        ];
        let colors = [
            Pixel([0.0, 0.0, 0.0, 0.0]),
            Pixel([0.35, 0.2, 0.15, 0.55]),
            Pixel([1.25, -0.01, 0.5, 1.0]),
            Pixel([0.0, 0.0, 0.0, -0.0]),
        ];
        for len in [0usize, 1, 2, 3, 4, 5, 7, 8, 9, 15, 16, 33, 131] {
            let masks: Vec<f32> = (0..len)
                .map(|i| {
                    if i < special_masks.len() {
                        special_masks[i]
                    } else if i % 9 < 4 {
                        0.0
                    } else if i % 9 < 7 {
                        1.0
                    } else {
                        ((next_u32(&mut seed) % 256) as f32) / 255.0
                    }
                })
                .collect();
            let base_dst: Vec<Pixel> = (0..len)
                .map(|i| {
                    if i % 7 == 0 {
                        Pixel([0.0, 0.0, 0.0, 0.0])
                    } else if i % 7 == 1 {
                        Pixel([0.2, 0.4, 0.6, -0.0])
                    } else if i % 13 == 0 {
                        Pixel([1.5, -0.125, 0.25, 1.0])
                    } else {
                        Pixel(std::array::from_fn(|_| {
                            ((next_u32(&mut seed) % 256) as f32) / 255.0
                        }))
                    }
                })
                .collect();

            for color in colors {
                let mut simd_dst = base_dst.clone();
                let mut ref_dst = base_dst.clone();
                let simd_count = shade_solid_normal_masked(&mut simd_dst, &masks, color);
                let ref_count = scalar_shade_solid_normal_masked(&mut ref_dst, &masks, color);
                assert_eq!(simd_count, ref_count, "shade count len={len}");
                for (i, (a, b)) in simd_dst.iter().zip(&ref_dst).enumerate() {
                    for c in 0..4 {
                        if b.0[c].is_nan() {
                            assert!(a.0[c].is_nan(), "expected NaN len={len} i={i} c={c}");
                        } else {
                            assert_eq!(
                                a.0[c].to_bits(),
                                b.0[c].to_bits(),
                                "shade pixel mismatch len={len} i={i} c={c} mask={}",
                                masks[i]
                            );
                        }
                    }
                }

                let mut simd_op = base_dst.clone();
                let mut ref_op = base_dst.clone();
                let simd_op_count = fill_opaque_solid_masked(&mut simd_op, &masks, color);
                let ref_op_count = scalar_fill_opaque_solid_masked(&mut ref_op, &masks, color);
                assert_eq!(simd_op_count, ref_op_count, "opaque count len={len}");
                for (i, (a, b)) in simd_op.iter().zip(&ref_op).enumerate() {
                    for c in 0..4 {
                        if b.0[c].is_nan() {
                            assert!(a.0[c].is_nan(), "expected NaN len={len} i={i} c={c}");
                        } else {
                            assert_eq!(
                                a.0[c].to_bits(),
                                b.0[c].to_bits(),
                                "opaque pixel mismatch len={len} i={i} c={c} mask={}",
                                masks[i]
                            );
                        }
                    }
                }
            }
        }
    }
}
