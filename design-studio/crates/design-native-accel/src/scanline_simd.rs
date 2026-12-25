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
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_scanline_simd::exact_line_by_exponents(samples, window)
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        scalar_exact_line_by_exponents(samples, window)
    }
}

/// Scalar reference for exact binary64 scanline active-edge crossings:
/// `x[i] = ax[i] + (y - ay[i]) * dx[i] / dy[i]` with zero FMA contraction.
#[inline]
pub fn scalar_advance_active_crossings_f64(
    ax: &[f64],
    ay: &[f64],
    dx: &[f64],
    dy: &[f64],
    out_x: &mut [f64],
    y: f64,
) {
    let len = ax
        .len()
        .min(ay.len())
        .min(dx.len())
        .min(dy.len())
        .min(out_x.len());
    for i in 0..len {
        out_x[i] = ax[i] + (y - ay[i]) * dx[i] / dy[i];
    }
}

/// Exact binary64 SIMD batch evaluator for active scanline edge crossings
/// (`out_x[i] = ax[i] + (y - ay[i]) * dx[i] / dy[i]`, zero FMA, 0-ULP bit parity).
#[inline]
pub fn advance_active_crossings_f64(
    ax: &[f64],
    ay: &[f64],
    dx: &[f64],
    dy: &[f64],
    out_x: &mut [f64],
    y: f64,
) {
    let len = ax
        .len()
        .min(ay.len())
        .min(dx.len())
        .min(dy.len())
        .min(out_x.len());
    if len < 2 {
        scalar_advance_active_crossings_f64(ax, ay, dx, dy, out_x, y);
        return;
    }
    #[cfg(target_arch = "aarch64")]
    {
        use core::arch::aarch64::{
            vaddq_f64, vdivq_f64, vdupq_n_f64, vld1q_f64, vmulq_f64, vst1q_f64, vsubq_f64,
        };
        let vy = unsafe { vdupq_n_f64(y) };
        let pairs = len & !1;
        let mut i = 0;
        while i < pairs {
            // SAFETY: `i + 1 < len`, and all slices have at least `len` elements.
            // Uses distinct `vsubq_f64`/`vmulq_f64`/`vdivq_f64`/`vaddq_f64` (no FMA)
            // for exact 0-ULP binary64 parity with `ax + (y - ay) * dx / dy`.
            unsafe {
                let v_ax = vld1q_f64(ax.as_ptr().add(i));
                let v_ay = vld1q_f64(ay.as_ptr().add(i));
                let v_dx = vld1q_f64(dx.as_ptr().add(i));
                let v_dy = vld1q_f64(dy.as_ptr().add(i));
                let diff = vsubq_f64(vy, v_ay);
                let prod = vmulq_f64(diff, v_dx);
                let quot = vdivq_f64(prod, v_dy);
                let res = vaddq_f64(v_ax, quot);
                vst1q_f64(out_x.as_mut_ptr().add(i), res);
            }
            i += 2;
        }
        if pairs < len {
            out_x[pairs] = ax[pairs] + (y - ay[pairs]) * dx[pairs] / dy[pairs];
        }
        return;
    }
    #[cfg(target_arch = "x86_64")]
    {
        use core::arch::x86_64::{
            _mm_add_pd, _mm_div_pd, _mm_loadu_pd, _mm_mul_pd, _mm_set1_pd, _mm_storeu_pd,
            _mm_sub_pd,
        };
        // SAFETY: SSE2 is baseline on every x86_64 target; `i + 1 < len`.
        unsafe {
            let vy = _mm_set1_pd(y);
            let pairs = len & !1;
            let mut i = 0;
            while i < pairs {
                let v_ax = _mm_loadu_pd(ax.as_ptr().add(i));
                let v_ay = _mm_loadu_pd(ay.as_ptr().add(i));
                let v_dx = _mm_loadu_pd(dx.as_ptr().add(i));
                let v_dy = _mm_loadu_pd(dy.as_ptr().add(i));
                let res = _mm_add_pd(v_ax, _mm_div_pd(_mm_mul_pd(_mm_sub_pd(vy, v_ay), v_dx), v_dy));
                _mm_storeu_pd(out_x.as_mut_ptr().add(i), res);
                i += 2;
            }
            if pairs < len {
                out_x[pairs] = ax[pairs] + (y - ay[pairs]) * dx[pairs] / dy[pairs];
            }
        }
        return;
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_scanline_simd::advance_active_crossings_f64(
            &ax[..len],
            &ay[..len],
            &dx[..len],
            &dy[..len],
            &mut out_x[..len],
            y,
        );
        return;
    }
    #[allow(unreachable_code)]
    scalar_advance_active_crossings_f64(ax, ay, dx, dy, out_x, y);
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
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_scanline_simd::box_blur_exact_rgba_line(source, dest, radius, clamp_edges);
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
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
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_scanline_simd::shade_solid_normal_masked(dst, masks, color)
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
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
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_scanline_simd::fill_opaque_solid_masked(dst, masks, color)
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        scalar_fill_opaque_solid_masked(dst, masks, color)
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
pub(crate) mod wasm_scanline_simd {
    use core::arch::wasm32::{
        f32x4_add, f32x4_demote_f64x2_zero, f32x4_mul, f32x4_splat, f64x2, f64x2_add, f64x2_div,
        f64x2_mul, f64x2_promote_low_f32x4, f64x2_splat, f64x2_sub, i32x4_shuffle, u32x4_extract_lane,
        u32x4_max, u32x4_min, u32x4_splat, u32x4_sub, v128, v128_load, v128_store,
    };
    use futureox_design_foundation::pixel::Pixel;

    pub fn exact_line_by_exponents(samples: &[f32], window: i32) -> bool {
        const BLOCK: usize = 64;
        let extra = 32 - ((window as u32).saturating_sub(1)).leading_zeros();
        let one_u = u32x4_splat(1);
        let mut v_hi = u32x4_splat(0);
        let mut v_lo = u32x4_splat(u32::MAX);
        let (blocks, tail) = samples.as_chunks::<BLOCK>();
        for block in blocks {
            let mut i = 0;
            while i < BLOCK {
                // SAFETY: `i + 4 <= BLOCK`.
                let bits = unsafe { v128_load(block.as_ptr().add(i).cast::<v128>()) };
                v_hi = u32x4_max(v_hi, bits);
                v_lo = u32x4_min(v_lo, u32x4_sub(bits, one_u));
                i += 4;
            }
            let hi = [
                u32x4_extract_lane::<0>(v_hi),
                u32x4_extract_lane::<1>(v_hi),
                u32x4_extract_lane::<2>(v_hi),
                u32x4_extract_lane::<3>(v_hi),
            ];
            if hi.iter().any(|&v| v > 0x3f80_0000) {
                return false;
            }
        }
        let mut max_bits = u32x4_extract_lane::<0>(v_hi)
            .max(u32x4_extract_lane::<1>(v_hi))
            .max(u32x4_extract_lane::<2>(v_hi))
            .max(u32x4_extract_lane::<3>(v_hi));
        let mut min_bits = u32x4_extract_lane::<0>(v_lo)
            .min(u32x4_extract_lane::<1>(v_lo))
            .min(u32x4_extract_lane::<2>(v_lo))
            .min(u32x4_extract_lane::<3>(v_lo));
        for value in tail {
            let bits = value.to_bits();
            max_bits = max_bits.max(bits);
            min_bits = min_bits.min(bits.wrapping_sub(1));
        }
        let min_nonzero_bits = min_bits.saturating_add(1);
        max_bits <= 0x3f80_0000
            && min_nonzero_bits >= 0x0080_0000
            && i64::from(max_bits >> 23)
                - i64::from(min_nonzero_bits >> 23)
                + 24
                + i64::from(extra)
                <= 52
    }

    pub fn advance_active_crossings_f64(
        ax: &[f64],
        ay: &[f64],
        dx: &[f64],
        dy: &[f64],
        out_x: &mut [f64],
        y: f64,
    ) {
        let len = ax.len();
        let vy = f64x2_splat(y);
        let pairs = len & !1;
        let mut i = 0;
        while i < pairs {
            // SAFETY: `i + 2 <= len`.
            unsafe {
                let v_ax = v128_load(ax.as_ptr().add(i).cast::<v128>());
                let v_ay = v128_load(ay.as_ptr().add(i).cast::<v128>());
                let v_dx = v128_load(dx.as_ptr().add(i).cast::<v128>());
                let v_dy = v128_load(dy.as_ptr().add(i).cast::<v128>());
                let res = f64x2_add(
                    v_ax,
                    f64x2_div(f64x2_mul(f64x2_sub(vy, v_ay), v_dx), v_dy),
                );
                v128_store(out_x.as_mut_ptr().add(i).cast::<v128>(), res);
            }
            i += 2;
        }
        if pairs < len {
            out_x[pairs] = ax[pairs] + (y - ay[pairs]) * dx[pairs] / dy[pairs];
        }
    }

    #[inline(always)]
    fn load_rgba_f64x2(px: &[f32; 4]) -> (v128, v128) {
        // SAFETY: `px` is 4 contiguous `f32` values (16 bytes).
        let v = unsafe { v128_load(px.as_ptr().cast::<v128>()) };
        let hi_f32 = i32x4_shuffle::<2, 3, 2, 3>(v, v);
        (
            f64x2_promote_low_f32x4(v),
            f64x2_promote_low_f32x4(hi_f32),
        )
    }

    #[inline(always)]
    fn store_rgba_f64x2(out: &mut [f32; 4], lo: v128, hi: v128, v_denom: v128) {
        let lo_f32 = f32x4_demote_f64x2_zero(f64x2_div(lo, v_denom));
        let hi_f32 = f32x4_demote_f64x2_zero(f64x2_div(hi, v_denom));
        let packed = i32x4_shuffle::<0, 1, 4, 5>(lo_f32, hi_f32);
        // SAFETY: `out` is 4 contiguous writable `f32` values (16 bytes).
        unsafe {
            v128_store(out.as_mut_ptr().cast::<v128>(), packed);
        }
    }

    pub fn box_blur_exact_rgba_line(
        source: &[[f32; 4]],
        dest: &mut [[f32; 4]],
        radius: usize,
        clamp_edges: bool,
    ) {
        let len = source.len().min(dest.len());
        if len == 0 {
            return;
        }
        let v_denom = f64x2_splat((2_u64 * radius as u64 + 1) as f64);
        let mut sum_lo = f64x2(0.0, 0.0);
        let mut sum_hi = f64x2(0.0, 0.0);
        for index in 0..=radius {
            let pixel = if clamp_edges {
                &source[index.min(len - 1)]
            } else if index < len {
                &source[index]
            } else {
                break;
            };
            let (lo, hi) = load_rgba_f64x2(pixel);
            sum_lo = f64x2_add(sum_lo, lo);
            sum_hi = f64x2_add(sum_hi, hi);
        }
        if clamp_edges {
            let (f_lo, f_hi) = load_rgba_f64x2(&source[0]);
            for _ in 0..radius {
                sum_lo = f64x2_add(sum_lo, f_lo);
                sum_hi = f64x2_add(sum_hi, f_hi);
            }
        }
        let leaving = radius.min(len);
        let (first_lo, first_hi) = load_rgba_f64x2(&source[0]);
        for at in 0..leaving {
            store_rgba_f64x2(&mut dest[at], sum_lo, sum_hi, v_denom);
            if clamp_edges {
                let (e_lo, e_hi) = load_rgba_f64x2(&source[(at + radius + 1).min(len - 1)]);
                sum_lo = f64x2_sub(f64x2_add(sum_lo, e_lo), first_lo);
                sum_hi = f64x2_sub(f64x2_add(sum_hi, e_hi), first_hi);
            } else if let Some(entering) = source.get(at + radius + 1) {
                let (e_lo, e_hi) = load_rgba_f64x2(entering);
                sum_lo = f64x2_add(sum_lo, e_lo);
                sum_hi = f64x2_add(sum_hi, e_hi);
            }
        }
        let middle_end = len.saturating_sub(radius + 1);
        if middle_end > radius {
            for ((out, entering), leaving_sample) in dest[radius..middle_end]
                .iter_mut()
                .zip(&source[2 * radius + 1..len])
                .zip(&source[..middle_end - radius])
            {
                store_rgba_f64x2(out, sum_lo, sum_hi, v_denom);
                let (e_lo, e_hi) = load_rgba_f64x2(entering);
                let (l_lo, l_hi) = load_rgba_f64x2(leaving_sample);
                sum_lo = f64x2_sub(f64x2_add(sum_lo, e_lo), l_lo);
                sum_hi = f64x2_sub(f64x2_add(sum_hi, e_hi), l_hi);
            }
        }
        let (last_lo, last_hi) = load_rgba_f64x2(&source[len - 1]);
        for (at, out) in dest[..len]
            .iter_mut()
            .enumerate()
            .skip(middle_end.max(leaving))
        {
            store_rgba_f64x2(out, sum_lo, sum_hi, v_denom);
            let (l_lo, l_hi) = load_rgba_f64x2(&source[at.saturating_sub(radius)]);
            if clamp_edges {
                sum_lo = f64x2_sub(f64x2_add(sum_lo, last_lo), l_lo);
                sum_hi = f64x2_sub(f64x2_add(sum_hi, last_hi), l_hi);
            } else {
                sum_lo = f64x2_sub(sum_lo, l_lo);
                sum_hi = f64x2_sub(sum_hi, l_hi);
            }
        }
    }

    pub fn shade_solid_normal_masked(dst: &mut [Pixel], masks: &[f32], color: Pixel) -> usize {
        let mut shaded = 0;
        let color_a = color.0[3];
        // SAFETY: `color.0` is 4 contiguous `f32` values.
        let v_color = unsafe { v128_load(color.0.as_ptr().cast::<v128>()) };
        for (pixel, &alpha) in dst.iter_mut().zip(masks) {
            if alpha <= 0.0 {
                continue;
            }
            let src_a = color_a * alpha;
            if src_a <= 0.0 {
                shaded += 1;
                continue;
            }
            let v_src = f32x4_mul(v_color, f32x4_splat(alpha));
            if pixel.0[3] <= 0.0 {
                // SAFETY: `pixel.0` is 4 contiguous writable `f32` values.
                unsafe { v128_store(pixel.0.as_mut_ptr().cast::<v128>(), v_src) };
            } else {
                let v_inv = f32x4_splat(1.0 - src_a);
                // SAFETY: `pixel.0` is 4 contiguous readable/writable `f32` values.
                unsafe {
                    let v_dst = v128_load(pixel.0.as_ptr().cast::<v128>());
                    let out = f32x4_add(v_src, f32x4_mul(v_dst, v_inv));
                    v128_store(pixel.0.as_mut_ptr().cast::<v128>(), out);
                }
            }
            shaded += 1;
        }
        shaded
    }

    pub fn fill_opaque_solid_masked(dst: &mut [Pixel], masks: &[f32], color: Pixel) -> usize {
        let mut shaded = 0;
        let color_a = color.0[3];
        // SAFETY: `color.0` is 4 contiguous `f32` values.
        let v_color = unsafe { v128_load(color.0.as_ptr().cast::<v128>()) };
        for (pixel, &coverage) in dst.iter_mut().zip(masks) {
            if coverage <= 0.0 {
                continue;
            }
            if coverage == 1.0 {
                *pixel = color;
            } else {
                let src_a = color_a * coverage;
                if src_a > 0.0 {
                    let v_src = f32x4_mul(v_color, f32x4_splat(coverage));
                    if pixel.0[3] <= 0.0 {
                        // SAFETY: `pixel.0` is 4 contiguous writable `f32` values.
                        unsafe { v128_store(pixel.0.as_mut_ptr().cast::<v128>(), v_src) };
                    } else {
                        let v_inv = f32x4_splat(1.0 - src_a);
                        // SAFETY: `pixel.0` is 4 contiguous readable/writable `f32` values.
                        unsafe {
                            let v_dst = v128_load(pixel.0.as_ptr().cast::<v128>());
                            let out = f32x4_add(v_src, f32x4_mul(v_dst, v_inv));
                            v128_store(pixel.0.as_mut_ptr().cast::<v128>(), out);
                        }
                    }
                }
            }
            shaded += 1;
        }
        shaded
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

    #[test]
    fn advance_active_crossings_f64_matches_scalar_bit_for_bit_and_benchmarks() {
        let mut seed = 0x7331_cafe_u32;
        let mut next_f64 = || -> f64 {
            let hi = u64::from(next_u32(&mut seed));
            let lo = u64::from(next_u32(&mut seed));
            let raw = (hi << 32) | lo;
            ((raw as i64) as f64) * 1e-12
        };
        for len in [0usize, 1, 2, 3, 4, 5, 7, 15, 16, 17, 63, 64, 65, 257] {
            let ax: Vec<f64> = (0..len).map(|_| next_f64()).collect();
            let ay: Vec<f64> = (0..len).map(|_| next_f64()).collect();
            let dx: Vec<f64> = (0..len).map(|_| next_f64()).collect();
            let dy: Vec<f64> = (0..len)
                .map(|_| {
                    let v = next_f64();
                    if v.abs() < 1e-6 { 1.375 } else { v }
                })
                .collect();
            let mut got = vec![f64::NAN; len];
            let mut want = vec![f64::NAN; len];
            for y in [-1024.375, -0.125, 0.0, 0.125, 42.625, 9999.875] {
                advance_active_crossings_f64(&ax, &ay, &dx, &dy, &mut got, y);
                scalar_advance_active_crossings_f64(&ax, &ay, &dx, &dy, &mut want, y);
                for i in 0..len {
                    assert_eq!(
                        got[i].to_bits(),
                        want[i].to_bits(),
                        "0-ULP mismatch len={len} i={i} y={y}"
                    );
                }
            }
        }

        // Paired micro-benchmark: 256 active edges across 2048 scanlines.
        let n = 256usize;
        let ax: Vec<f64> = (0..n).map(|i| (i as f64) * 3.125 - 120.5).collect();
        let ay: Vec<f64> = (0..n).map(|i| (i as f64) * 0.25).collect();
        let dx: Vec<f64> = (0..n).map(|i| ((i % 19) as f64 - 9.0) * 11.75).collect();
        let dy: Vec<f64> = (0..n).map(|i| 32.0 + (i % 17) as f64 * 4.5).collect();
        let mut out_simd = vec![0.0_f64; n];
        let mut out_scalar = vec![0.0_f64; n];
        let t_scalar = std::time::Instant::now();
        for row in 0..2048 {
            let y = (row as f64) * 0.125 + 10.0;
            scalar_advance_active_crossings_f64(&ax, &ay, &dx, &dy, &mut out_scalar, y);
        }
        let scalar_ms = t_scalar.elapsed().as_secs_f64() * 1000.0;
        let t_simd = std::time::Instant::now();
        for row in 0..2048 {
            let y = (row as f64) * 0.125 + 10.0;
            advance_active_crossings_f64(&ax, &ay, &dx, &dy, &mut out_simd, y);
        }
        let simd_ms = t_simd.elapsed().as_secs_f64() * 1000.0;
        for i in 0..n {
            assert_eq!(out_simd[i].to_bits(), out_scalar[i].to_bits());
        }
        eprintln!(
            "BENCH_ADVANCE_ACTIVE_SOA_SIMD scalar_ms={scalar_ms:.3} simd_ms={simd_ms:.3} speedup={:.2}x",
            scalar_ms / simd_ms.max(0.001)
        );
    }
}
