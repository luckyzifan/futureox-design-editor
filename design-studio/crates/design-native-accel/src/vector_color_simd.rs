//! Safe Rust wrappers around Phase-2 C++17 SIMD, x86_64 AVX-512F/BW/VL + AVX2,
//! ARMv9 `FEAT_SVE2`, and hand-written AArch64 NEON assembly kernels
//! (`csrc/vector_color_simd.cpp`, `csrc/aarch64_vector_color_kernels.S`):
//!
//! 1. Batch 2D affine point transform, fused transformed control-hull bounds,
//!    and batch cubic Bezier evaluation in IEEE-754 `f64` (0 ULP, no FMA).
//! 2. Batch `premultiplied_srgb8` (RGBA8 -> premultiplied RGBA32F) and
//!    `SdrStorage` opaque linear->sRGB8 quantization.
//! 3. Cache-blocked 4x4 / 8x8 SIMD matrix transpose gather/scatter for vertical
//!    separable box-blur passes (RGBA `[f32; 4]` and alpha `f32`).
//! 4. Runtime dispatch tier reporting across AVX-512 / AVX2 / SSE2 and
//!    ARMv9 SVE2 / AArch64 ASM / NEON.

use futureox_design_foundation::math::{Point, Transform};
use futureox_design_foundation::pixel::Pixel;

/// Active Phase-2 runtime SIMD dispatch tier (content-free capability enum).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase2SimdTier {
    Scalar = 0,
    Sse2 = 1,
    Avx2 = 2,
    Avx512 = 3,
    Neon = 4,
    Aarch64Asm = 5,
    ArmSve2 = 6,
}

const _: () = {
    assert!(core::mem::size_of::<[f64; 2]>() == 16);
    assert!(core::mem::align_of::<[f64; 2]>() == 8);
    assert!(core::mem::size_of::<Point>() == 16);
    assert!(core::mem::align_of::<Point>() == 8);
    assert!(core::mem::offset_of!(Point, x) == 0);
    assert!(core::mem::offset_of!(Point, y) == 8);
    assert!(core::mem::size_of::<[f32; 4]>() == 16);
    assert!(core::mem::align_of::<[f32; 4]>() == 4);
    assert!(core::mem::size_of::<Pixel>() == 16);
    assert!(core::mem::align_of::<Pixel>() == 4);
    assert!(core::mem::offset_of!(Pixel, 0) == 0);
};

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_cpp_simd_phase2_tier() -> u32;
    fn futureox_cpp_simd_f32_all_finite(values: *const f32, count: usize) -> i32;
    fn futureox_cpp_simd_f32_straight_rgba8(
        values: *const f32,
        dst: *mut u8,
        value_count: usize,
    ) -> i32;
    fn futureox_cpp_simd_affine_transform_points_f64(
        src_xy: *const f64,
        dst_xy: *mut f64,
        point_count: usize,
        m: *const f64,
    );
    fn futureox_cpp_simd_affine_bounds_f64(
        src_xy: *const f64,
        point_count: usize,
        m: *const f64,
        out_bounds: *mut f64,
    ) -> i32;
    fn futureox_cpp_simd_eval_cubic_batch_f64(
        p0: *const f64,
        p1: *const f64,
        p2: *const f64,
        p3: *const f64,
        ts: *const f64,
        out_xy: *mut f64,
        count: usize,
    );
    fn futureox_cpp_simd_premultiplied_srgb8_batch(
        src_rgba8: *const u8,
        dst_f32x4: *mut f32,
        pixel_count: usize,
    );
    fn futureox_cpp_simd_sdr_storage_encode_f32x4(
        src_f32x4: *const f32,
        dst_f32x4: *mut f32,
        pixel_count: usize,
        thresholds: *const f32,
        coarse: *const u8,
        fallback_flags: *mut u8,
    ) -> usize;
    fn futureox_cpp_simd_transpose_gather_rgba_f32x4(
        src_rgba: *const f32,
        src_stride_px: usize,
        base_col: usize,
        cols: usize,
        height: usize,
        dst_col_major: *mut f32,
    );
    fn futureox_cpp_simd_transpose_scatter_rgba_f32x4(
        src_col_major: *const f32,
        cols: usize,
        height: usize,
        dst_rgba: *mut f32,
        dst_stride_px: usize,
        base_col: usize,
    );
    fn futureox_cpp_simd_transpose_gather_alpha_f32(
        src_rgba: *const f32,
        src_stride_px: usize,
        base_col: usize,
        cols: usize,
        height: usize,
        dst_alpha: *mut f32,
    );
    fn futureox_cpp_simd_transpose_scatter_alpha_f32(
        src_alpha: *const f32,
        cols: usize,
        height: usize,
        dst_rgba: *mut f32,
        dst_stride_px: usize,
        base_col: usize,
    );
    fn futureox_cpp_simd_transpose_gather_rows_rgba_f32x4(
        rows: *const *const f32,
        cols: usize,
        row_count: usize,
        col_stride_px: usize,
        dst_col_major: *mut f32,
    );
    fn futureox_cpp_simd_transpose_scatter_rows_rgba_f32x4(
        src_col_major: *const f32,
        cols: usize,
        row_count: usize,
        col_stride_px: usize,
        rows: *const *mut f32,
    );
    fn futureox_cpp_simd_transpose_gather_rows_alpha_f32(
        rows: *const *const f32,
        cols: usize,
        row_count: usize,
        col_stride_px: usize,
        dst_alpha: *mut f32,
    );
    fn futureox_cpp_simd_transpose_scatter_rows_alpha_f32(
        src_alpha: *const f32,
        cols: usize,
        row_count: usize,
        col_stride_px: usize,
        rows: *const *mut f32,
    );
}

/// Returns the active Phase-2 runtime SIMD dispatch tier detected from host CPU features.
#[inline]
pub fn phase2_simd_tier() -> Phase2SimdTier {
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: Pure read of cached immutable host CPU capability bits.
        match unsafe { futureox_cpp_simd_phase2_tier() } {
            1 => Phase2SimdTier::Sse2,
            2 => Phase2SimdTier::Avx2,
            3 => Phase2SimdTier::Avx512,
            4 => Phase2SimdTier::Neon,
            5 => Phase2SimdTier::Aarch64Asm,
            6 => Phase2SimdTier::ArmSve2,
            _ => Phase2SimdTier::Scalar,
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        Phase2SimdTier::Scalar
    }
}

/// Scalar reference for [`f32_all_finite`].
#[inline]
pub fn scalar_f32_all_finite(values: &[f32]) -> bool {
    values.iter().all(|value| value.is_finite())
}

/// Return `true` iff every `f32` is finite (no NaN or infinity).
#[inline]
pub fn f32_all_finite(values: &[f32]) -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        // Measured crossover: scalar wins below 16 floats.
        if values.len() < 16 {
            return scalar_f32_all_finite(values);
        }
        // SAFETY: `values` is readable for `values.len()` floats; the kernel
        // only reads them and returns a plain boolean flag.
        unsafe { futureox_cpp_simd_f32_all_finite(values.as_ptr(), values.len()) != 0 }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_vector_simd::f32_all_finite(values)
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        scalar_f32_all_finite(values)
    }
}

/// Scalar reference for [`f32_straight_rgba8`]: fail closed on any non-finite
/// value, then map each clamped unit float with ties-away rounding.
#[inline]
pub fn scalar_f32_straight_rgba8(values: &[f32]) -> Option<Vec<u8>> {
    if !scalar_f32_all_finite(values) {
        return None;
    }
    Some(
        values
            .iter()
            .map(|value| (value.clamp(0., 1.) * 255.).round() as u8)
            .collect(),
    )
}

#[cfg(all(windows, any(target_arch = "x86", target_arch = "x86_64")))]
mod windows_straight;

/// Fused finite check and straight RGBA8 conversion for GPU readback.
/// Returns `None` when any input value is NaN or infinite.
#[inline]
pub fn f32_straight_rgba8(values: &[f32]) -> Option<Vec<u8>> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        // Measured crossover: scalar wins below 12 values.
        if values.len() < 12 {
            return scalar_f32_straight_rgba8(values);
        }
        let mut out: Vec<u8> = Vec::with_capacity(values.len());
        #[cfg(windows)]
        {
            append_straight_rgba8(values, &mut out)?;
            return Some(out);
        }
        #[cfg(not(windows))]
        {
            // SAFETY: `values` has `values.len()` readable floats and `out` has
            // `values.len()` spare bytes. The kernel writes exactly that many bytes
            // when it returns non-zero; on failure the length stays zero.
            let ok = unsafe {
                futureox_cpp_simd_f32_straight_rgba8(
                    values.as_ptr(),
                    out.as_mut_ptr(),
                    values.len(),
                )
            };
            if ok == 0 {
                return None;
            }
            // SAFETY: the kernel initialized exactly `values.len()` bytes.
            unsafe {
                out.set_len(values.len());
            }
            Some(out)
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_f32_straight_rgba8(values)
    }
}

/// Write the final bytes directly into an already reserved Windows readback.
/// On failure no uninitialized or partially converted bytes become visible.
#[cfg(windows)]
pub fn append_straight_rgba8(values: &[f32], out: &mut Vec<u8>) -> Option<()> {
    let end = out.len().checked_add(values.len())?;
    out.try_reserve(values.len()).ok()?;
    let dst = &mut out.spare_capacity_mut()[..values.len()];
    #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
    let used = windows_straight::convert(values, dst)?;
    #[cfg(not(any(target_arch = "x86", target_arch = "x86_64")))]
    let used = 0;
    if used < values.len() {
        let tail = &values[used..];
        // SAFETY: tail and spare capacity have identical lengths. The C++
        // kernel initializes the full output slice when returning success.
        if unsafe {
            futureox_cpp_simd_f32_straight_rgba8(
                tail.as_ptr(),
                dst[used..].as_mut_ptr().cast(),
                tail.len(),
            )
        } == 0
        {
            return None;
        }
    }
    // SAFETY: the SIMD prefix and any remaining tail are now initialized.
    unsafe { out.set_len(end) };
    Some(())
}

/// Scalar reference for batch 2D affine point transform matching `Transform::point` to 0 ULP.
#[inline]
pub fn scalar_affine_transform_points_f64(src: &[[f64; 2]], dst: &mut [[f64; 2]], m: [f64; 6]) {
    let count = src.len().min(dst.len());
    for i in 0..count {
        let [x, y] = src[i];
        dst[i] = [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    }
}

/// Batch 2D affine point transform (`dst[i] = m * src[i]`, 0 ULP, no FMA contraction).
#[inline]
pub fn affine_transform_points_f64(src: &[[f64; 2]], dst: &mut [[f64; 2]], m: [f64; 6]) {
    let count = src.len().min(dst.len());
    if count == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if count >= 4 {
            // SAFETY: `src` and `dst` each have at least `count` contiguous `[f64; 2]` items
            // (`count * 2` `f64` values, 8-byte aligned), and `m` has 6 `f64` values.
            unsafe {
                futureox_cpp_simd_affine_transform_points_f64(
                    src.as_ptr().cast::<f64>(),
                    dst.as_mut_ptr().cast::<f64>(),
                    count,
                    m.as_ptr(),
                );
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_vector_simd::affine_transform_points_f64(&src[..count], &mut dst[..count], m);
        return;
    }
    #[allow(unreachable_code)]
    scalar_affine_transform_points_f64(&src[..count], &mut dst[..count], m);
}

/// In-place batch 2D affine point transform (`points[i] = m * points[i]`, 0 ULP).
#[inline]
pub fn affine_transform_points_in_place_f64(points: &mut [[f64; 2]], m: [f64; 6]) {
    let count = points.len();
    if count == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if count >= 4 {
            let ptr = points.as_mut_ptr().cast::<f64>();
            // SAFETY: The kernel explicitly supports in-place (`src_xy == dst_xy`) and
            // operates strictly within `count * 2` `f64` elements.
            unsafe {
                futureox_cpp_simd_affine_transform_points_f64(ptr, ptr, count, m.as_ptr());
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_vector_simd::affine_transform_points_in_place_f64(points, m);
        return;
    }
    #[allow(unreachable_code)]
    for pt in points.iter_mut() {
        let [x, y] = *pt;
        *pt = [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    }
}

/// Scalar reference for fused transformed control-hull bounding box `[min_x, min_y, max_x, max_y]`.
#[inline]
pub fn scalar_affine_bounds_f64(points: &[[f64; 2]], m: [f64; 6]) -> Option<[f64; 4]> {
    if points.is_empty() {
        return None;
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for &[x, y] in points {
        let nx = m[0] * x + m[2] * y + m[4];
        let ny = m[1] * x + m[3] * y + m[5];
        min_x = min_x.min(nx);
        min_y = min_y.min(ny);
        max_x = max_x.max(nx);
        max_y = max_y.max(ny);
    }
    if min_x.is_finite() && min_y.is_finite() && max_x.is_finite() && max_y.is_finite() {
        Some([min_x, min_y, max_x, max_y])
    } else {
        None
    }
}

/// Single-pass SIMD transformed bounding box `[min_x, min_y, max_x, max_y]` matching
/// Rust `f64::min` / `f64::max` NaN semantics bit-for-bit.
#[inline]
pub fn affine_bounds_f64(points: &[[f64; 2]], m: [f64; 6]) -> Option<[f64; 4]> {
    let count = points.len();
    if count == 0 {
        return None;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if count >= 4 {
            let mut out = [0.0_f64; 4];
            // SAFETY: `points` has `count` `[f64; 2]` items, `m` has 6 `f64`s, `out` has 4 `f64`s.
            let finite = unsafe {
                futureox_cpp_simd_affine_bounds_f64(
                    points.as_ptr().cast::<f64>(),
                    count,
                    m.as_ptr(),
                    out.as_mut_ptr(),
                )
            };
            return (finite != 0).then_some(out);
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        return wasm_vector_simd::affine_bounds_f64(points, m);
    }
    #[allow(unreachable_code)]
    scalar_affine_bounds_f64(points, m)
}

/// Scalar reference for exact cubic Bezier batch evaluation (no FMA contraction).
#[inline]
pub fn scalar_eval_cubic_batch_f64(
    p0: [f64; 2],
    p1: [f64; 2],
    p2: [f64; 2],
    p3: [f64; 2],
    ts: &[f64],
    out: &mut [[f64; 2]],
) {
    let count = ts.len().min(out.len());
    for i in 0..count {
        let t = ts[i];
        let u = 1.0 - t;
        let u2 = u * u;
        let t2 = t * t;
        let b0 = u2 * u;
        let b1 = (3.0 * u2) * t;
        let b2 = (3.0 * u) * t2;
        let b3 = t2 * t;
        out[i] = [
            (((b0 * p0[0] + b1 * p1[0]) + b2 * p2[0]) + b3 * p3[0]),
            (((b0 * p0[1] + b1 * p1[1]) + b2 * p2[1]) + b3 * p3[1]),
        ];
    }
}

/// Batch cubic Bezier evaluation at `ts[..count]` with 0-ULP parity across SIMD tiers.
#[inline]
pub fn eval_cubic_batch_f64(
    p0: [f64; 2],
    p1: [f64; 2],
    p2: [f64; 2],
    p3: [f64; 2],
    ts: &[f64],
    out: &mut [[f64; 2]],
) {
    let count = ts.len().min(out.len());
    if count == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if count >= 4 {
            // SAFETY: Control points have 2 `f64`s each; `ts` has `count` `f64`s;
            // `out` has `count` `[f64; 2]` items (`count * 2` `f64`s).
            unsafe {
                futureox_cpp_simd_eval_cubic_batch_f64(
                    p0.as_ptr(),
                    p1.as_ptr(),
                    p2.as_ptr(),
                    p3.as_ptr(),
                    ts.as_ptr(),
                    out.as_mut_ptr().cast::<f64>(),
                    count,
                );
            }
            return;
        }
    }
    scalar_eval_cubic_batch_f64(p0, p1, p2, p3, &ts[..count], &mut out[..count]);
}

/// Scalar reference for `premultiplied_srgb8_batch` matching `image_color::premultiplied_srgb8`.
#[inline]
pub fn scalar_premultiplied_srgb8_batch(src_rgba8: &[u8], dst_f32x4: &mut [f32]) {
    let pixels = (src_rgba8.len() / 4).min(dst_f32x4.len() / 4);
    for i in 0..pixels {
        let r = u16::from(src_rgba8[i * 4]);
        let g = u16::from(src_rgba8[i * 4 + 1]);
        let b = u16::from(src_rgba8[i * 4 + 2]);
        let a = u16::from(src_rgba8[i * 4 + 3]);
        dst_f32x4[i * 4] = f32::from((r * a + 127) / 255) / 255.0;
        dst_f32x4[i * 4 + 1] = f32::from((g * a + 127) / 255) / 255.0;
        dst_f32x4[i * 4 + 2] = f32::from((b * a + 127) / 255) / 255.0;
        dst_f32x4[i * 4 + 3] = f32::from(a) / 255.0;
    }
}

/// Batch straight RGBA8 -> premultiplied RGBA32F matching `image_color::premultiplied_srgb8`
/// bit-for-bit across all 65,536 `(channel, alpha)` pairs.
#[inline]
pub fn premultiplied_srgb8_batch(src_rgba8: &[u8], dst_f32x4: &mut [f32]) {
    let pixels = (src_rgba8.len() / 4).min(dst_f32x4.len() / 4);
    if pixels == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // Measured crossover: C++ call overhead dominates scalar below 16 pixels.
        if pixels >= 16 {
            // SAFETY: `src_rgba8` has at least `pixels * 4` bytes and `dst_f32x4` has at least
            // `pixels * 4` `f32` values.
            unsafe {
                futureox_cpp_simd_premultiplied_srgb8_batch(
                    src_rgba8.as_ptr(),
                    dst_f32x4.as_mut_ptr(),
                    pixels,
                );
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        crate::box_blur_simd::wasm_premultiplied_srgb8_to_f32(
            &src_rgba8[..pixels * 4],
            &mut dst_f32x4[..pixels * 4],
        );
        return;
    }
    #[allow(unreachable_code)]
    scalar_premultiplied_srgb8_batch(&src_rgba8[..pixels * 4], &mut dst_f32x4[..pixels * 4]);
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod wasm_vector_simd {
    use core::arch::wasm32::{
        f64x2, f64x2_add, f64x2_extract_lane, f64x2_mul, f64x2_splat, i32x4_all_true,
        i64x2_shuffle, u32x4_lt, u32x4_splat, v128, v128_and, v128_load, v128_store,
    };

    pub fn f32_all_finite(values: &[f32]) -> bool {
        let exp_mask = u32x4_splat(0x7f80_0000);
        let mut i = 0;
        while i + 4 <= values.len() {
            // SAFETY: `i + 4 <= values.len()`.
            let bits = unsafe { v128_load(values.as_ptr().add(i).cast::<v128>()) };
            let exp = v128_and(bits, exp_mask);
            if !i32x4_all_true(u32x4_lt(exp, exp_mask)) {
                return false;
            }
            i += 4;
        }
        values[i..].iter().all(|v| v.is_finite())
    }

    pub fn affine_transform_points_f64(src: &[[f64; 2]], dst: &mut [[f64; 2]], m: [f64; 6]) {
        let m01 = f64x2(m[0], m[1]);
        let m23 = f64x2(m[2], m[3]);
        let m45 = f64x2(m[4], m[5]);
        for (s, d) in src.iter().zip(dst.iter_mut()) {
            // SAFETY: `[f64; 2]` is 16 bytes.
            unsafe {
                let p = v128_load(s.as_ptr().cast::<v128>());
                let vx = i64x2_shuffle::<0, 0>(p, p);
                let vy = i64x2_shuffle::<1, 1>(p, p);
                let out = f64x2_add(f64x2_add(f64x2_mul(m01, vx), f64x2_mul(m23, vy)), m45);
                v128_store(d.as_mut_ptr().cast::<v128>(), out);
            }
        }
    }

    pub fn affine_transform_points_in_place_f64(points: &mut [[f64; 2]], m: [f64; 6]) {
        let m01 = f64x2(m[0], m[1]);
        let m23 = f64x2(m[2], m[3]);
        let m45 = f64x2(m[4], m[5]);
        for p_slot in points.iter_mut() {
            // SAFETY: `[f64; 2]` is 16 bytes.
            unsafe {
                let p = v128_load(p_slot.as_ptr().cast::<v128>());
                let vx = i64x2_shuffle::<0, 0>(p, p);
                let vy = i64x2_shuffle::<1, 1>(p, p);
                let out = f64x2_add(f64x2_add(f64x2_mul(m01, vx), f64x2_mul(m23, vy)), m45);
                v128_store(p_slot.as_mut_ptr().cast::<v128>(), out);
            }
        }
    }

    pub fn affine_bounds_f64(points: &[[f64; 2]], m: [f64; 6]) -> Option<[f64; 4]> {
        let m01 = f64x2(m[0], m[1]);
        let m23 = f64x2(m[2], m[3]);
        let m45 = f64x2(m[4], m[5]);
        let _ = f64x2_splat(0.0);
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for pt in points {
            // SAFETY: `[f64; 2]` is 16 bytes.
            let out = unsafe {
                let p = v128_load(pt.as_ptr().cast::<v128>());
                let vx = i64x2_shuffle::<0, 0>(p, p);
                let vy = i64x2_shuffle::<1, 1>(p, p);
                f64x2_add(f64x2_add(f64x2_mul(m01, vx), f64x2_mul(m23, vy)), m45)
            };
            let nx = f64x2_extract_lane::<0>(out);
            let ny = f64x2_extract_lane::<1>(out);
            min_x = min_x.min(nx);
            min_y = min_y.min(ny);
            max_x = max_x.max(nx);
            max_y = max_y.max(ny);
        }
        if min_x.is_finite() && min_y.is_finite() && max_x.is_finite() && max_y.is_finite() {
            Some([min_x, min_y, max_x, max_y])
        } else {
            None
        }
    }
}

#[inline]
fn scalar_sdr_opaque_channel(linear: f32, thresholds: &[f32; 255], coarse: &[u8; 4096]) -> f32 {
    if linear == 0.0 {
        return linear;
    }
    if linear < 0.0 {
        return 0.0;
    }
    if linear >= 1.0 {
        return 1.0;
    }
    let mut code = usize::from(coarse[(linear * 4096.0) as usize]);
    while code < thresholds.len() && thresholds[code] <= linear {
        code += 1;
    }
    code as f32 / 255.0
}

/// Scalar reference for `sdr_storage_encode_f32x4`.
pub fn scalar_sdr_storage_encode_f32x4(
    src_f32x4: &[f32],
    dst_f32x4: &mut [f32],
    thresholds: &[f32; 255],
    coarse: &[u8; 4096],
    fallback_flags: &mut [u8],
) -> usize {
    let pixels = (src_f32x4.len() / 4)
        .min(dst_f32x4.len() / 4)
        .min(fallback_flags.len());
    let mut flagged = 0;
    for i in 0..pixels {
        let r = src_f32x4[i * 4];
        let g = src_f32x4[i * 4 + 1];
        let b = src_f32x4[i * 4 + 2];
        let a = src_f32x4[i * 4 + 3];
        if a != 1.0 || r.is_nan() || g.is_nan() || b.is_nan() {
            fallback_flags[i] = 1;
            flagged += 1;
            continue;
        }
        fallback_flags[i] = 0;
        dst_f32x4[i * 4] = scalar_sdr_opaque_channel(r, thresholds, coarse);
        dst_f32x4[i * 4 + 1] = scalar_sdr_opaque_channel(g, thresholds, coarse);
        dst_f32x4[i * 4 + 2] = scalar_sdr_opaque_channel(b, thresholds, coarse);
        dst_f32x4[i * 4 + 3] = 1.0;
    }
    flagged
}

/// SIMD batch `SdrStorage` encoder for opaque finite pixels (`a == 1.0`).
/// Clears `fallback_flags[..pixels]` first, marks any translucent or NaN pixel with `1`,
/// and returns the count of flagged pixels requiring scalar fallback.
#[inline]
pub fn sdr_storage_encode_f32x4(
    src_f32x4: &[f32],
    dst_f32x4: &mut [f32],
    thresholds: &[f32; 255],
    coarse: &[u8; 4096],
    fallback_flags: &mut [u8],
) -> usize {
    let pixels = (src_f32x4.len() / 4)
        .min(dst_f32x4.len() / 4)
        .min(fallback_flags.len());
    if pixels == 0 {
        return 0;
    }
    fallback_flags[..pixels].fill(0);
    #[cfg(not(target_arch = "wasm32"))]
    {
        if pixels >= 4 {
            // SAFETY: All slices are bounded by `pixels` (`pixels * 4` floats), and
            // `thresholds`/`coarse` have exact fixed array lengths `[f32; 255]` and `[u8; 4096]`.
            return unsafe {
                futureox_cpp_simd_sdr_storage_encode_f32x4(
                    src_f32x4.as_ptr(),
                    dst_f32x4.as_mut_ptr(),
                    pixels,
                    thresholds.as_ptr(),
                    coarse.as_ptr(),
                    fallback_flags.as_mut_ptr(),
                )
            };
        }
    }
    scalar_sdr_storage_encode_f32x4(
        &src_f32x4[..pixels * 4],
        &mut dst_f32x4[..pixels * 4],
        thresholds,
        coarse,
        &mut fallback_flags[..pixels],
    )
}

/// In-place SIMD batch `SdrStorage` encoder for opaque finite pixels (`a == 1.0`).
#[inline]
pub fn sdr_storage_encode_in_place_f32x4(
    pixels_f32x4: &mut [f32],
    thresholds: &[f32; 255],
    coarse: &[u8; 4096],
    fallback_flags: &mut [u8],
) -> usize {
    let pixels = (pixels_f32x4.len() / 4).min(fallback_flags.len());
    if pixels == 0 {
        return 0;
    }
    fallback_flags[..pixels].fill(0);
    #[cfg(not(target_arch = "wasm32"))]
    {
        if pixels >= 4 {
            let ptr = pixels_f32x4.as_mut_ptr();
            // SAFETY: Every SIMD and scalar lane loads the full input pixel block before
            // writing output, so `src == dst` in-place operation is sound within `pixels * 4`.
            return unsafe {
                futureox_cpp_simd_sdr_storage_encode_f32x4(
                    ptr,
                    ptr,
                    pixels,
                    thresholds.as_ptr(),
                    coarse.as_ptr(),
                    fallback_flags.as_mut_ptr(),
                )
            };
        }
    }
    let mut flagged = 0;
    for i in 0..pixels {
        let r = pixels_f32x4[i * 4];
        let g = pixels_f32x4[i * 4 + 1];
        let b = pixels_f32x4[i * 4 + 2];
        let a = pixels_f32x4[i * 4 + 3];
        if a != 1.0 || r.is_nan() || g.is_nan() || b.is_nan() {
            fallback_flags[i] = 1;
            flagged += 1;
            continue;
        }
        pixels_f32x4[i * 4] = scalar_sdr_opaque_channel(r, thresholds, coarse);
        pixels_f32x4[i * 4 + 1] = scalar_sdr_opaque_channel(g, thresholds, coarse);
        pixels_f32x4[i * 4 + 2] = scalar_sdr_opaque_channel(b, thresholds, coarse);
        pixels_f32x4[i * 4 + 3] = 1.0;
    }
    flagged
}

#[inline]
fn validate_transpose_bounds(
    surface_floats: usize,
    stride_px: usize,
    base_col: usize,
    cols: usize,
    height: usize,
    col_major_elems: usize,
    elems_per_pixel: usize,
) -> bool {
    if cols == 0 || height == 0 || stride_px == 0 {
        return false;
    }
    let Some(end_col) = base_col.checked_add(cols) else {
        return false;
    };
    if end_col > stride_px {
        return false;
    }
    let Some(required_surface_px) = height
        .checked_sub(1)
        .and_then(|last| last.checked_mul(stride_px))
        .and_then(|off| off.checked_add(end_col))
    else {
        return false;
    };
    let Some(required_surface_floats) = required_surface_px.checked_mul(4) else {
        return false;
    };
    let Some(required_col_major) = cols
        .checked_mul(height)
        .and_then(|n| n.checked_mul(elems_per_pixel))
    else {
        return false;
    };
    surface_floats >= required_surface_floats && col_major_elems >= required_col_major
}

/// Scalar reference RGBA column-strip transpose gather.
pub fn scalar_transpose_gather_rgba(
    src_rgba: &[f32],
    src_stride_px: usize,
    base_col: usize,
    cols: usize,
    height: usize,
    dst_col_major: &mut [f32],
) {
    if !validate_transpose_bounds(
        src_rgba.len(),
        src_stride_px,
        base_col,
        cols,
        height,
        dst_col_major.len(),
        4,
    ) {
        return;
    }
    for c in 0..cols {
        let x = base_col + c;
        let dst_col = &mut dst_col_major[c * height * 4..(c + 1) * height * 4];
        for y in 0..height {
            let src = (y * src_stride_px + x) * 4;
            dst_col[y * 4..y * 4 + 4].copy_from_slice(&src_rgba[src..src + 4]);
        }
    }
}

/// Cache-blocked SIMD transpose gather of `cols` RGBA columns into column-major `dst_col_major`.
#[inline]
pub fn transpose_gather_rgba(
    src_rgba: &[f32],
    src_stride_px: usize,
    base_col: usize,
    cols: usize,
    height: usize,
    dst_col_major: &mut [f32],
) {
    if !validate_transpose_bounds(
        src_rgba.len(),
        src_stride_px,
        base_col,
        cols,
        height,
        dst_col_major.len(),
        4,
    ) {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `validate_transpose_bounds` proved all row-major reads and column-major
        // writes stay strictly inside `src_rgba` and `dst_col_major`.
        unsafe {
            futureox_cpp_simd_transpose_gather_rgba_f32x4(
                src_rgba.as_ptr(),
                src_stride_px,
                base_col,
                cols,
                height,
                dst_col_major.as_mut_ptr(),
            );
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_transpose_gather_rgba(
            src_rgba,
            src_stride_px,
            base_col,
            cols,
            height,
            dst_col_major,
        );
    }
}

/// Scalar reference RGBA column-strip transpose scatter.
pub fn scalar_transpose_scatter_rgba(
    src_col_major: &[f32],
    cols: usize,
    height: usize,
    dst_rgba: &mut [f32],
    dst_stride_px: usize,
    base_col: usize,
) {
    if !validate_transpose_bounds(
        dst_rgba.len(),
        dst_stride_px,
        base_col,
        cols,
        height,
        src_col_major.len(),
        4,
    ) {
        return;
    }
    for c in 0..cols {
        let x = base_col + c;
        let src_col = &src_col_major[c * height * 4..(c + 1) * height * 4];
        for y in 0..height {
            let dst = (y * dst_stride_px + x) * 4;
            dst_rgba[dst..dst + 4].copy_from_slice(&src_col[y * 4..y * 4 + 4]);
        }
    }
}

/// Cache-blocked SIMD transpose scatter of `cols` RGBA columns back into row-major `dst_rgba`.
#[inline]
pub fn transpose_scatter_rgba(
    src_col_major: &[f32],
    cols: usize,
    height: usize,
    dst_rgba: &mut [f32],
    dst_stride_px: usize,
    base_col: usize,
) {
    if !validate_transpose_bounds(
        dst_rgba.len(),
        dst_stride_px,
        base_col,
        cols,
        height,
        src_col_major.len(),
        4,
    ) {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `validate_transpose_bounds` proved all reads/writes stay strictly in bounds.
        unsafe {
            futureox_cpp_simd_transpose_scatter_rgba_f32x4(
                src_col_major.as_ptr(),
                cols,
                height,
                dst_rgba.as_mut_ptr(),
                dst_stride_px,
                base_col,
            );
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_transpose_scatter_rgba(
            src_col_major,
            cols,
            height,
            dst_rgba,
            dst_stride_px,
            base_col,
        );
    }
}

/// Scalar reference alpha-channel (`[3]`) transpose gather from row-major RGBA.
pub fn scalar_transpose_gather_alpha(
    src_rgba: &[f32],
    src_stride_px: usize,
    base_col: usize,
    cols: usize,
    height: usize,
    dst_alpha: &mut [f32],
) {
    if !validate_transpose_bounds(
        src_rgba.len(),
        src_stride_px,
        base_col,
        cols,
        height,
        dst_alpha.len(),
        1,
    ) {
        return;
    }
    for c in 0..cols {
        let x = base_col + c;
        let dst_col = &mut dst_alpha[c * height..(c + 1) * height];
        for y in 0..height {
            dst_col[y] = src_rgba[(y * src_stride_px + x) * 4 + 3];
        }
    }
}

/// Cache-blocked 4x4 / 8x8 SIMD transpose gather of alpha (`[3]`) from row-major RGBA.
#[inline]
pub fn transpose_gather_alpha(
    src_rgba: &[f32],
    src_stride_px: usize,
    base_col: usize,
    cols: usize,
    height: usize,
    dst_alpha: &mut [f32],
) {
    if !validate_transpose_bounds(
        src_rgba.len(),
        src_stride_px,
        base_col,
        cols,
        height,
        dst_alpha.len(),
        1,
    ) {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `validate_transpose_bounds` proved all reads/writes stay strictly in bounds.
        unsafe {
            futureox_cpp_simd_transpose_gather_alpha_f32(
                src_rgba.as_ptr(),
                src_stride_px,
                base_col,
                cols,
                height,
                dst_alpha.as_mut_ptr(),
            );
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_transpose_gather_alpha(src_rgba, src_stride_px, base_col, cols, height, dst_alpha);
    }
}

/// Scalar reference alpha-channel (`[3]`) transpose scatter back into row-major RGBA.
pub fn scalar_transpose_scatter_alpha(
    src_alpha: &[f32],
    cols: usize,
    height: usize,
    dst_rgba: &mut [f32],
    dst_stride_px: usize,
    base_col: usize,
) {
    if !validate_transpose_bounds(
        dst_rgba.len(),
        dst_stride_px,
        base_col,
        cols,
        height,
        src_alpha.len(),
        1,
    ) {
        return;
    }
    for c in 0..cols {
        let x = base_col + c;
        let src_col = &src_alpha[c * height..(c + 1) * height];
        for y in 0..height {
            dst_rgba[(y * dst_stride_px + x) * 4 + 3] = src_col[y];
        }
    }
}

/// Cache-blocked 4x4 / 8x8 SIMD transpose scatter of alpha (`[3]`) back into row-major RGBA,
/// leaving all RGB channels bit-identical.
#[inline]
pub fn transpose_scatter_alpha(
    src_alpha: &[f32],
    cols: usize,
    height: usize,
    dst_rgba: &mut [f32],
    dst_stride_px: usize,
    base_col: usize,
) {
    if !validate_transpose_bounds(
        dst_rgba.len(),
        dst_stride_px,
        base_col,
        cols,
        height,
        src_alpha.len(),
        1,
    ) {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `validate_transpose_bounds` proved all reads/writes stay strictly in bounds.
        unsafe {
            futureox_cpp_simd_transpose_scatter_alpha_f32(
                src_alpha.as_ptr(),
                cols,
                height,
                dst_rgba.as_mut_ptr(),
                dst_stride_px,
                base_col,
            );
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_transpose_scatter_alpha(src_alpha, cols, height, dst_rgba, dst_stride_px, base_col);
    }
}

/// Zero-copy typed batch affine transform over `Point` slices (0 ULP).
#[inline]
pub fn affine_transform_points(src: &[Point], dst: &mut [Point], m: Transform) {
    let count = src.len().min(dst.len());
    if count == 0 {
        return;
    }
    // SAFETY: `Point` is `#[repr(C)]` with layout verified equal to `[f64; 2]` above.
    let src_xy = unsafe { core::slice::from_raw_parts(src.as_ptr().cast::<[f64; 2]>(), count) };
    let dst_xy =
        unsafe { core::slice::from_raw_parts_mut(dst.as_mut_ptr().cast::<[f64; 2]>(), count) };
    affine_transform_points_f64(src_xy, dst_xy, m.0);
}

/// Zero-copy typed in-place batch affine transform over a `Point` slice (0 ULP).
#[inline]
pub fn affine_transform_points_in_place(points: &mut [Point], m: Transform) {
    let count = points.len();
    if count == 0 {
        return;
    }
    // SAFETY: `Point` is `#[repr(C)]` with layout verified equal to `[f64; 2]` above.
    let pts_xy =
        unsafe { core::slice::from_raw_parts_mut(points.as_mut_ptr().cast::<[f64; 2]>(), count) };
    affine_transform_points_in_place_f64(pts_xy, m.0);
}

/// Zero-copy typed single-pass transformed bounding box over a `Point` slice.
#[inline]
pub fn affine_bounds(points: &[Point], m: Transform) -> Option<[f64; 4]> {
    let count = points.len();
    if count == 0 {
        return None;
    }
    // SAFETY: `Point` is `#[repr(C)]` with layout verified equal to `[f64; 2]` above.
    let pts_xy = unsafe { core::slice::from_raw_parts(points.as_ptr().cast::<[f64; 2]>(), count) };
    affine_bounds_f64(pts_xy, m.0)
}

/// Zero-copy typed batch `premultiplied_srgb8` into a `&mut [Pixel]` slice.
#[inline]
pub fn premultiplied_srgb8_pixels(src_rgba8: &[u8], dst: &mut [Pixel]) {
    let pixels = (src_rgba8.len() / 4).min(dst.len());
    if pixels == 0 {
        return;
    }
    // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]` (const-asserted above).
    let dst_f32 =
        unsafe { core::slice::from_raw_parts_mut(dst.as_mut_ptr().cast::<f32>(), pixels * 4) };
    premultiplied_srgb8_batch(&src_rgba8[..pixels * 4], dst_f32);
}

/// Zero-copy typed batch `SdrStorage` encode into a `&mut [Pixel]` slice.
#[inline]
pub fn sdr_storage_encode_pixels(
    src_f32x4: &[f32],
    dst: &mut [Pixel],
    thresholds: &[f32; 255],
    coarse: &[u8; 4096],
    fallback_flags: &mut [u8],
) -> usize {
    let pixels = (src_f32x4.len() / 4)
        .min(dst.len())
        .min(fallback_flags.len());
    if pixels == 0 {
        return 0;
    }
    // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]` (const-asserted above).
    let dst_f32 =
        unsafe { core::slice::from_raw_parts_mut(dst.as_mut_ptr().cast::<f32>(), pixels * 4) };
    sdr_storage_encode_f32x4(
        &src_f32x4[..pixels * 4],
        dst_f32,
        thresholds,
        coarse,
        &mut fallback_flags[..pixels],
    )
}

/// Zero-copy typed RGBA transpose gather from `&[Pixel]` into flat column-major `dst_f32`.
#[inline]
pub fn transpose_gather_pixels_rgba(
    src: &[Pixel],
    src_stride_px: usize,
    base_col: usize,
    cols: usize,
    height: usize,
    dst_col_major: &mut [f32],
) {
    // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]`.
    let src_f32 = unsafe { core::slice::from_raw_parts(src.as_ptr().cast::<f32>(), src.len() * 4) };
    transpose_gather_rgba(
        src_f32,
        src_stride_px,
        base_col,
        cols,
        height,
        dst_col_major,
    );
}

/// Zero-copy typed RGBA transpose scatter from flat column-major `src_f32` into `&mut [Pixel]`.
#[inline]
pub fn transpose_scatter_pixels_rgba(
    src_col_major: &[f32],
    cols: usize,
    height: usize,
    dst: &mut [Pixel],
    dst_stride_px: usize,
    base_col: usize,
) {
    // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]`.
    let dst_f32 =
        unsafe { core::slice::from_raw_parts_mut(dst.as_mut_ptr().cast::<f32>(), dst.len() * 4) };
    transpose_scatter_rgba(
        src_col_major,
        cols,
        height,
        dst_f32,
        dst_stride_px,
        base_col,
    );
}

/// Zero-copy typed alpha transpose gather from `&[Pixel]` into column-major `dst_alpha`.
#[inline]
pub fn transpose_gather_pixels_alpha(
    src: &[Pixel],
    src_stride_px: usize,
    base_col: usize,
    cols: usize,
    height: usize,
    dst_alpha: &mut [f32],
) {
    // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]`.
    let src_f32 = unsafe { core::slice::from_raw_parts(src.as_ptr().cast::<f32>(), src.len() * 4) };
    transpose_gather_alpha(src_f32, src_stride_px, base_col, cols, height, dst_alpha);
}

/// Zero-copy typed alpha transpose scatter from column-major `src_alpha` into `&mut [Pixel]`.
#[inline]
pub fn transpose_scatter_pixels_alpha(
    src_alpha: &[f32],
    cols: usize,
    height: usize,
    dst: &mut [Pixel],
    dst_stride_px: usize,
    base_col: usize,
) {
    // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]`.
    let dst_f32 =
        unsafe { core::slice::from_raw_parts_mut(dst.as_mut_ptr().cast::<f32>(), dst.len() * 4) };
    transpose_scatter_alpha(src_alpha, cols, height, dst_f32, dst_stride_px, base_col);
}

/// Zero-allocation, strict-provenance SIMD RGBA transpose gather from disjoint row slices
/// (used by multi-threaded vertical box-blur bands).
pub fn transpose_gather_row_slices_rgba<R: AsRef<[Pixel]>>(
    rows: &[R],
    base_col: usize,
    cols: usize,
    dst_col_major: &mut [f32],
) {
    let height = rows.len();
    if cols == 0 || height == 0 {
        return;
    }
    let Some(end_col) = base_col.checked_add(cols) else {
        return;
    };
    let Some(req) = cols.checked_mul(height).and_then(|n| n.checked_mul(4)) else {
        return;
    };
    if dst_col_major.len() < req || rows.iter().any(|r| r.as_ref().len() < end_col) {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut ptrs = [core::ptr::null::<f32>(); 64];
        let mut y = 0;
        while y < height {
            let chunk = (height - y).min(ptrs.len());
            for k in 0..chunk {
                ptrs[k] = rows[y + k].as_ref()[base_col..end_col]
                    .as_ptr()
                    .cast::<f32>();
            }
            // SAFETY: Each `ptrs[k]` has provenance over at least `cols` `Pixel`s (`cols * 4`
            // `f32`s), and `dst_col_major[y * 4..]` has room for `cols` columns of stride `height`.
            unsafe {
                futureox_cpp_simd_transpose_gather_rows_rgba_f32x4(
                    ptrs.as_ptr(),
                    cols,
                    chunk,
                    height,
                    dst_col_major.as_mut_ptr().add(y * 4),
                );
            }
            y += chunk;
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        for (y, row) in rows.iter().enumerate() {
            let slice = &row.as_ref()[base_col..end_col];
            for (c, px) in slice.iter().enumerate() {
                let off = (c * height + y) * 4;
                dst_col_major[off..off + 4].copy_from_slice(&px.0);
            }
        }
    }
}

/// Zero-allocation, strict-provenance SIMD RGBA transpose scatter into disjoint row slices.
pub fn transpose_scatter_row_slices_rgba(
    src_col_major: &[f32],
    cols: usize,
    rows: &mut [&mut [Pixel]],
    base_col: usize,
) {
    let height = rows.len();
    if cols == 0 || height == 0 {
        return;
    }
    let Some(end_col) = base_col.checked_add(cols) else {
        return;
    };
    let Some(req) = cols.checked_mul(height).and_then(|n| n.checked_mul(4)) else {
        return;
    };
    if src_col_major.len() < req || rows.iter().any(|r| r.len() < end_col) {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut ptrs = [core::ptr::null_mut::<f32>(); 64];
        let mut y = 0;
        while y < height {
            let chunk = (height - y).min(ptrs.len());
            for k in 0..chunk {
                ptrs[k] = rows[y + k][base_col..end_col].as_mut_ptr().cast::<f32>();
            }
            // SAFETY: Each `ptrs[k]` has exclusive mutable provenance over `cols` `Pixel`s,
            // and `src_col_major[y * 4..]` holds `cols` columns of stride `height`.
            unsafe {
                futureox_cpp_simd_transpose_scatter_rows_rgba_f32x4(
                    src_col_major.as_ptr().add(y * 4),
                    cols,
                    chunk,
                    height,
                    ptrs.as_ptr(),
                );
            }
            y += chunk;
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        for (y, row) in rows.iter_mut().enumerate() {
            let slice = &mut row[base_col..end_col];
            for (c, px) in slice.iter_mut().enumerate() {
                let off = (c * height + y) * 4;
                px.0.copy_from_slice(&src_col_major[off..off + 4]);
            }
        }
    }
}

/// Zero-allocation, strict-provenance SIMD alpha transpose gather from disjoint row slices.
pub fn transpose_gather_row_slices_alpha<R: AsRef<[Pixel]>>(
    rows: &[R],
    base_col: usize,
    cols: usize,
    dst_alpha: &mut [f32],
) {
    let height = rows.len();
    if cols == 0 || height == 0 {
        return;
    }
    let Some(end_col) = base_col.checked_add(cols) else {
        return;
    };
    let Some(req) = cols.checked_mul(height) else {
        return;
    };
    if dst_alpha.len() < req || rows.iter().any(|r| r.as_ref().len() < end_col) {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut ptrs = [core::ptr::null::<f32>(); 64];
        let mut y = 0;
        while y < height {
            let chunk = (height - y).min(ptrs.len());
            for k in 0..chunk {
                ptrs[k] = rows[y + k].as_ref()[base_col..end_col]
                    .as_ptr()
                    .cast::<f32>();
            }
            // SAFETY: Each `ptrs[k]` has provenance over `cols` `Pixel`s, and
            // `dst_alpha[y..]` has `cols` columns of stride `height`.
            unsafe {
                futureox_cpp_simd_transpose_gather_rows_alpha_f32(
                    ptrs.as_ptr(),
                    cols,
                    chunk,
                    height,
                    dst_alpha.as_mut_ptr().add(y),
                );
            }
            y += chunk;
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        for (y, row) in rows.iter().enumerate() {
            let slice = &row.as_ref()[base_col..end_col];
            for (c, px) in slice.iter().enumerate() {
                dst_alpha[c * height + y] = px.0[3];
            }
        }
    }
}

/// Zero-allocation, strict-provenance SIMD alpha transpose scatter into disjoint row slices.
pub fn transpose_scatter_row_slices_alpha(
    src_alpha: &[f32],
    cols: usize,
    rows: &mut [&mut [Pixel]],
    base_col: usize,
) {
    let height = rows.len();
    if cols == 0 || height == 0 {
        return;
    }
    let Some(end_col) = base_col.checked_add(cols) else {
        return;
    };
    let Some(req) = cols.checked_mul(height) else {
        return;
    };
    if src_alpha.len() < req || rows.iter().any(|r| r.len() < end_col) {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut ptrs = [core::ptr::null_mut::<f32>(); 64];
        let mut y = 0;
        while y < height {
            let chunk = (height - y).min(ptrs.len());
            for k in 0..chunk {
                ptrs[k] = rows[y + k][base_col..end_col].as_mut_ptr().cast::<f32>();
            }
            // SAFETY: Each `ptrs[k]` has exclusive mutable provenance over `cols` `Pixel`s,
            // and `src_alpha[y..]` holds `cols` columns of stride `height`.
            unsafe {
                futureox_cpp_simd_transpose_scatter_rows_alpha_f32(
                    src_alpha.as_ptr().add(y),
                    cols,
                    chunk,
                    height,
                    ptrs.as_ptr(),
                );
            }
            y += chunk;
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        for (y, row) in rows.iter_mut().enumerate() {
            let slice = &mut row[base_col..end_col];
            for (c, px) in slice.iter_mut().enumerate() {
                px.0[3] = src_alpha[c * height + y];
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f32_all_finite_matches_scalar_across_lengths_alignment_and_special_values() {
        for len in [
            0usize, 1, 3, 4, 5, 15, 16, 17, 31, 32, 33, 63, 64, 65, 257, 1027,
        ] {
            let base: Vec<f32> = (0..len)
                .map(|index| (index as f32 - 128.0) * 0.03125)
                .collect();
            assert!(f32_all_finite(&base));
            assert_eq!(f32_all_finite(&base), scalar_f32_all_finite(&base));
            for (label, special) in [
                ("nan", f32::NAN),
                ("inf", f32::INFINITY),
                ("-inf", f32::NEG_INFINITY),
                ("snan", f32::from_bits(0x7f80_0001)),
            ] {
                for position in [0, len / 2, len.saturating_sub(1)] {
                    if len == 0 {
                        continue;
                    }
                    let mut values = base.clone();
                    values[position] = special;
                    assert!(!f32_all_finite(&values), "{label} len={len} pos={position}");
                    assert_eq!(
                        f32_all_finite(&values),
                        scalar_f32_all_finite(&values),
                        "{label} len={len} pos={position}"
                    );
                }
            }
            let mut with_neg_zero = base.clone();
            if let Some(first) = with_neg_zero.first_mut() {
                *first = -0.0;
            }
            assert!(f32_all_finite(&with_neg_zero));
        }
    }

    #[test]
    fn f32_straight_rgba8_matches_scalar_across_boundaries_tails_and_rejects_nonfinite() {
        let specials = [
            0.0_f32,
            -0.0,
            f32::from_bits(1),
            f32::from_bits(0x8000_0001),
            0.5 / 255.0,
            1.5 / 255.0,
            0.499_999_97 / 255.0,
            0.5,
            0.5 - f32::EPSILON / 2.0,
            0.5 + f32::EPSILON / 2.0,
            0.25,
            0.75,
            1.0 - f32::EPSILON / 2.0,
            0.999_999_94,
            1.0,
            1.0 + f32::EPSILON,
            2.0,
            -1.0,
            1e-30,
            1e30,
        ];
        let mut values = Vec::new();
        for index in 0..4096usize {
            values.push(specials[index % specials.len()]);
        }
        for len in 0..=33usize {
            let sample = &values[..len];
            assert_eq!(
                f32_straight_rgba8(sample),
                scalar_f32_straight_rgba8(sample),
                "len={len}"
            );
        }
        assert_eq!(
            f32_straight_rgba8(&values),
            scalar_f32_straight_rgba8(&values)
        );
        for (label, bad) in [
            ("nan", f32::NAN),
            ("snan", f32::from_bits(0x7f80_0001)),
            ("inf", f32::INFINITY),
            ("-inf", f32::NEG_INFINITY),
        ] {
            for len in [1usize, 4, 17, 64, 257] {
                for position in [0, len / 2, len - 1] {
                    let mut broken = values[..len].to_vec();
                    broken[position] = bad;
                    assert_eq!(
                        f32_straight_rgba8(&broken),
                        None,
                        "{label} len={len} pos={position}"
                    );
                }
            }
        }
    }

    #[test]
    fn phase2_tier_matches_detected_host_cpu_features() {
        let tier = phase2_simd_tier();
        #[cfg(target_arch = "aarch64")]
        {
            let feats = crate::CpuFeatures::detect();
            if feats.has(crate::cpu_features::ARM_SVE2) {
                assert_eq!(tier, Phase2SimdTier::ArmSve2);
            } else if cfg!(not(target_env = "msvc"))
                && cfg!(any(
                    target_os = "macos",
                    target_os = "ios",
                    target_os = "linux",
                    target_os = "android"
                ))
            {
                assert_eq!(tier, Phase2SimdTier::Aarch64Asm);
            } else {
                assert_eq!(tier, Phase2SimdTier::Neon);
            }
        }
        #[cfg(target_arch = "x86_64")]
        {
            let feats = crate::CpuFeatures::detect();
            if feats.has(
                crate::cpu_features::X86_AVX512F
                    | crate::cpu_features::X86_AVX512BW
                    | crate::cpu_features::X86_AVX512VL,
            ) {
                assert_eq!(tier, Phase2SimdTier::Avx512);
            } else if feats.has(crate::cpu_features::X86_AVX2) {
                assert_eq!(tier, Phase2SimdTier::Avx2);
            } else {
                assert_eq!(tier, Phase2SimdTier::Sse2);
            }
        }
    }

    #[test]
    fn affine_transform_and_bounds_match_scalar_bit_exact_across_lengths_and_nans() {
        let matrices = [
            [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            [
                0.866_025_403_784_438_6,
                0.5,
                -0.5,
                0.866_025_403_784_438_6,
                123.75,
                -456.125,
            ],
            [-2.35, 1.125, 0.375, 3.75, -1e-6, 1e6],
        ];
        for m in matrices {
            for len in 0..=35 {
                let mut pts = Vec::with_capacity(len);
                for i in 0..len {
                    let k = i as f64;
                    pts.push([
                        (k * 17.3125 - 11.5) * if i % 2 == 0 { 1.0 } else { -1.0 },
                        (k * 9.875 + 3.25) * if i % 3 == 0 { -0.5 } else { 1.25 },
                    ]);
                }
                let mut actual = vec![[0.0; 2]; len];
                let mut expected = vec![[0.0; 2]; len];
                affine_transform_points_f64(&pts, &mut actual, m);
                scalar_affine_transform_points_f64(&pts, &mut expected, m);
                for i in 0..len {
                    assert_eq!(
                        [actual[i][0].to_bits(), actual[i][1].to_bits()],
                        [expected[i][0].to_bits(), expected[i][1].to_bits()],
                        "len={len} i={i}"
                    );
                }

                // In-place parity.
                let mut inplace = pts.clone();
                affine_transform_points_in_place_f64(&mut inplace, m);
                for i in 0..len {
                    assert_eq!(
                        [inplace[i][0].to_bits(), inplace[i][1].to_bits()],
                        [expected[i][0].to_bits(), expected[i][1].to_bits()],
                        "inplace len={len} i={i}"
                    );
                }

                // Fused bounds parity.
                let got_b = affine_bounds_f64(&pts, m);
                let exp_b = scalar_affine_bounds_f64(&pts, m);
                assert_eq!(
                    got_b.map(|b| b.map(f64::to_bits)),
                    exp_b.map(|b| b.map(f64::to_bits)),
                    "bounds len={len}"
                );
            }
        }

        // Mixed NaN (ignored by IEEE minNum/maxNum) and all-NaN (returns None).
        let m = [1.5, -0.25, 0.75, 2.0, 10.0, -5.0];
        let mixed = [
            [1.0, 2.0],
            [f64::NAN, 5.0],
            [-3.0, f64::NAN],
            [4.0, -6.0],
            [f64::NAN, f64::NAN],
            [0.0, 0.0],
            [2.5, -1.5],
        ];
        assert_eq!(
            affine_bounds_f64(&mixed, m).map(|b| b.map(f64::to_bits)),
            scalar_affine_bounds_f64(&mixed, m).map(|b| b.map(f64::to_bits))
        );
        let all_nan = [[f64::NAN, f64::NAN]; 9];
        assert_eq!(affine_bounds_f64(&all_nan, m), None);
        let with_inf = [
            [0.0, 0.0],
            [1.0, 1.0],
            [f64::INFINITY, 2.0],
            [3.0, 4.0],
            [5.0, 6.0],
        ];
        assert_eq!(affine_bounds_f64(&with_inf, m), None);
    }

    #[test]
    fn eval_cubic_batch_matches_scalar_bit_exact() {
        let p0 = [-12.5, 4.25];
        let p1 = [33.75, -88.125];
        let p2 = [104.5, 67.625];
        let p3 = [211.25, -15.875];
        for len in 0..=35 {
            let ts: Vec<f64> = (0..len)
                .map(|i| -0.25 + 1.5 * (i as f64) / (len.max(1) as f64))
                .collect();
            let mut actual = vec![[0.0; 2]; len];
            let mut expected = vec![[0.0; 2]; len];
            eval_cubic_batch_f64(p0, p1, p2, p3, &ts, &mut actual);
            scalar_eval_cubic_batch_f64(p0, p1, p2, p3, &ts, &mut expected);
            for i in 0..len {
                assert_eq!(
                    [actual[i][0].to_bits(), actual[i][1].to_bits()],
                    [expected[i][0].to_bits(), expected[i][1].to_bits()],
                    "cubic len={len} i={i}"
                );
            }
        }
    }

    #[test]
    fn premultiplied_srgb8_batch_bit_exact_for_all_65536_pairs_and_tails() {
        let mut src = Vec::with_capacity(65_536 * 4);
        for a in 0..=255_u8 {
            for c in 0..=255_u8 {
                src.extend_from_slice(&[c, 255 - c, c.rotate_left(3), a]);
            }
        }
        let mut actual = vec![0.0_f32; 65_536 * 4];
        let mut expected = vec![0.0_f32; 65_536 * 4];
        premultiplied_srgb8_batch(&src, &mut actual);
        scalar_premultiplied_srgb8_batch(&src, &mut expected);
        for i in 0..actual.len() {
            assert_eq!(
                actual[i].to_bits(),
                expected[i].to_bits(),
                "mismatch at float index {i} (pixel {}, ch {})",
                i / 4,
                i % 4
            );
        }

        for pixels in 0..=35 {
            let mut a_buf = vec![0.0_f32; pixels * 4];
            let mut e_buf = vec![0.0_f32; pixels * 4];
            premultiplied_srgb8_batch(&src[..pixels * 4], &mut a_buf);
            scalar_premultiplied_srgb8_batch(&src[..pixels * 4], &mut e_buf);
            assert_eq!(
                a_buf.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
                e_buf.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
                "tail pixels={pixels}"
            );
        }
    }

    #[test]
    fn sdr_storage_encode_matches_scalar_on_boundaries_neg_zero_and_fallbacks() {
        // Build exact sRGB quantization thresholds matching `design-color::SdrStorage`.
        let encode = |v: f32| -> f32 {
            let x = f64::from(v);
            let s = if x <= 0.003_130_8 {
                12.92 * x
            } else {
                1.055 * x.powf(1.0 / 2.4) - 0.055
            };
            s.clamp(0.0, 1.0) as f32
        };
        let thresholds: [f32; 255] = core::array::from_fn(|i| {
            let code = (i + 1) as f32;
            let mut low = 0_u32;
            let mut high = 1.0_f32.to_bits();
            while low < high {
                let mid = low + (high - low) / 2;
                let q = (encode(f32::from_bits(mid)) * 255.0).round_ties_even();
                if q < code {
                    low = mid + 1;
                } else {
                    high = mid;
                }
            }
            f32::from_bits(low)
        });
        let coarse: [u8; 4096] =
            core::array::from_fn(|i| thresholds.partition_point(|&t| t <= i as f32 / 4096.0) as u8);

        let mut samples = Vec::new();
        for &t in &thresholds {
            let bits = t.to_bits();
            samples.extend_from_slice(&[
                f32::from_bits(bits - 1),
                t,
                f32::from_bits(bits + 1),
                1.0,
            ]);
        }
        // Special boundary cases: -0.0, +0.0, <0, >=1, all-white span, translucent, NaN.
        samples.extend_from_slice(&[
            -0.0,
            0.0,
            -0.5,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            1.0,
            0.25,
            0.5,
            0.75,
            0.5, // translucent -> flagged
            f32::NAN,
            0.2,
            0.3,
            1.0, // NaN -> flagged
            0.0001,
            0.5,
            2.5,
            1.0,
            -0.0,
            -0.0,
            -0.0,
            1.0,
        ]);

        let total_px = samples.len() / 4;
        for pixels in [0, 1, 3, 4, 7, 8, 15, 16, 17, total_px] {
            let src = &samples[..pixels * 4];
            let mut dst = vec![-99.0_f32; pixels * 4];
            let mut exp = vec![-99.0_f32; pixels * 4];
            let mut flags = vec![7_u8; pixels];
            let mut exp_flags = vec![7_u8; pixels];
            let n_act = sdr_storage_encode_f32x4(src, &mut dst, &thresholds, &coarse, &mut flags);
            let n_exp = scalar_sdr_storage_encode_f32x4(
                src,
                &mut exp,
                &thresholds,
                &coarse,
                &mut exp_flags,
            );
            assert_eq!(n_act, n_exp, "flagged count pixels={pixels}");
            assert_eq!(flags, exp_flags, "flags pixels={pixels}");
            for p in 0..pixels {
                if exp_flags[p] == 0 {
                    for c in 0..4 {
                        assert_eq!(
                            dst[p * 4 + c].to_bits(),
                            exp[p * 4 + c].to_bits(),
                            "pixels={pixels} p={p} c={c}"
                        );
                    }
                }
            }

            // In-place check.
            let mut inplace = src.to_vec();
            let mut inplace_flags = vec![7_u8; pixels];
            let n_in = sdr_storage_encode_in_place_f32x4(
                &mut inplace,
                &thresholds,
                &coarse,
                &mut inplace_flags,
            );
            assert_eq!(n_in, n_exp);
            assert_eq!(inplace_flags, exp_flags);
            for p in 0..pixels {
                if exp_flags[p] == 0 {
                    for c in 0..4 {
                        assert_eq!(inplace[p * 4 + c].to_bits(), exp[p * 4 + c].to_bits());
                    }
                }
            }
        }
    }

    #[test]
    fn transpose_rgba_and_alpha_match_scalar_and_preserve_untouched_channels() {
        for cols in 0..=17 {
            for height in 0..=17 {
                let base_col = 3;
                let stride_px = base_col + cols + 5;
                let surface_len = height.max(1) * stride_px * 4;
                let src: Vec<f32> = (0..surface_len)
                    .map(|i| ((i * 37 + 13) % 1021) as f32 / 255.0)
                    .collect();

                // RGBA gather/scatter parity.
                let mut act_rgba_cols = vec![-1.0_f32; cols * height * 4];
                let mut exp_rgba_cols = vec![-1.0_f32; cols * height * 4];
                transpose_gather_rgba(&src, stride_px, base_col, cols, height, &mut act_rgba_cols);
                scalar_transpose_gather_rgba(
                    &src,
                    stride_px,
                    base_col,
                    cols,
                    height,
                    &mut exp_rgba_cols,
                );
                assert_eq!(act_rgba_cols, exp_rgba_cols, "rgba gather {cols}x{height}");

                let mut act_dst = vec![-7.0_f32; surface_len];
                let mut exp_dst = vec![-7.0_f32; surface_len];
                transpose_scatter_rgba(
                    &act_rgba_cols,
                    cols,
                    height,
                    &mut act_dst,
                    stride_px,
                    base_col,
                );
                scalar_transpose_scatter_rgba(
                    &exp_rgba_cols,
                    cols,
                    height,
                    &mut exp_dst,
                    stride_px,
                    base_col,
                );
                assert_eq!(act_dst, exp_dst, "rgba scatter {cols}x{height}");

                // Alpha gather/scatter parity + RGB preservation check.
                let mut act_a_cols = vec![-2.0_f32; cols * height];
                let mut exp_a_cols = vec![-2.0_f32; cols * height];
                transpose_gather_alpha(&src, stride_px, base_col, cols, height, &mut act_a_cols);
                scalar_transpose_gather_alpha(
                    &src,
                    stride_px,
                    base_col,
                    cols,
                    height,
                    &mut exp_a_cols,
                );
                assert_eq!(act_a_cols, exp_a_cols, "alpha gather {cols}x{height}");

                let modified_a: Vec<f32> = act_a_cols.iter().map(|v| v * 0.5 + 0.125).collect();
                let mut act_a_dst = src.clone();
                let mut exp_a_dst = src.clone();
                transpose_scatter_alpha(
                    &modified_a,
                    cols,
                    height,
                    &mut act_a_dst,
                    stride_px,
                    base_col,
                );
                scalar_transpose_scatter_alpha(
                    &modified_a,
                    cols,
                    height,
                    &mut exp_a_dst,
                    stride_px,
                    base_col,
                );
                assert_eq!(act_a_dst, exp_a_dst, "alpha scatter {cols}x{height}");
            }
        }
    }

    #[test]
    fn row_slice_transpose_handles_multi_chunk_heights_and_preserves_rgb() {
        for cols in [0_usize, 1, 3, 4, 7, 8, 9, 15, 16, 17] {
            for height in [0_usize, 1, 3, 4, 63, 64, 65, 133] {
                let base_col = 2;
                let row_len = base_col + cols + 3;
                let mut grid: Vec<Vec<Pixel>> = (0..height)
                    .map(|y| {
                        (0..row_len)
                            .map(|x| {
                                let k = (y * 131 + x * 17) as f32 / 255.0;
                                Pixel([k, k * 0.5, k * 0.25, (x + y) as f32 / 255.0])
                            })
                            .collect()
                    })
                    .collect();
                let mut ref_grid = grid.clone();

                let mut cols_rgba = vec![-1.0_f32; cols * height * 4];
                transpose_gather_row_slices_rgba(&grid, base_col, cols, &mut cols_rgba);
                for c in 0..cols {
                    for y in 0..height {
                        let off = (c * height + y) * 4;
                        assert_eq!(&cols_rgba[off..off + 4], &grid[y][base_col + c].0);
                    }
                }
                for v in &mut cols_rgba {
                    *v = *v * 0.75 + 0.0625;
                }
                {
                    let mut row_muts: Vec<&mut [Pixel]> =
                        grid.iter_mut().map(Vec::as_mut_slice).collect();
                    transpose_scatter_row_slices_rgba(&cols_rgba, cols, &mut row_muts, base_col);
                }
                for c in 0..cols {
                    for y in 0..height {
                        let off = (c * height + y) * 4;
                        ref_grid[y][base_col + c]
                            .0
                            .copy_from_slice(&cols_rgba[off..off + 4]);
                    }
                }
                assert_eq!(grid, ref_grid, "row_slices rgba {cols}x{height}");

                let mut cols_alpha = vec![-3.0_f32; cols * height];
                transpose_gather_row_slices_alpha(&grid, base_col, cols, &mut cols_alpha);
                for c in 0..cols {
                    for y in 0..height {
                        assert_eq!(cols_alpha[c * height + y], grid[y][base_col + c].0[3]);
                    }
                }
                for v in &mut cols_alpha {
                    *v = *v * 0.5 + 0.25;
                }
                {
                    let mut row_muts: Vec<&mut [Pixel]> =
                        grid.iter_mut().map(Vec::as_mut_slice).collect();
                    transpose_scatter_row_slices_alpha(&cols_alpha, cols, &mut row_muts, base_col);
                }
                for c in 0..cols {
                    for y in 0..height {
                        ref_grid[y][base_col + c].0[3] = cols_alpha[c * height + y];
                    }
                }
                assert_eq!(grid, ref_grid, "row_slices alpha {cols}x{height}");
            }
        }
    }
}
