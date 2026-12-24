//! Safe Rust & WASM `simd128` wrappers around the C++17 multi-architecture
//! pixel, compositing, and color-matrix SIMD kernels (`csrc/pixel_simd.cpp`).
//!
//! Every SIMD path is verified bit-for-bit (0 ULP / 0 byte difference) against
//! the exported scalar reference implementations.

#[cfg(not(target_arch = "wasm32"))]
use futureox_design_foundation::pixel::over_mode;
use futureox_design_foundation::pixel::{BlendMode, Pixel};

// Cross-language pixel memory layout contract mirrored by the static assertions
// in `csrc/pixel_simd.cpp` and the documentation in `csrc/pixel_simd.hpp`.
// `Pixel` is `#[repr(transparent)]` over `[f32; 4]`: 16-byte stride with only
// 4-byte alignment, so native kernels must use unaligned-safe SIMD accesses.
const _: () = {
    assert!(core::mem::size_of::<Pixel>() == 16);
    assert!(core::mem::align_of::<Pixel>() == 4);
    assert!(core::mem::size_of::<Pixel>() == core::mem::size_of::<[f32; 4]>());
    assert!(core::mem::align_of::<Pixel>() == core::mem::align_of::<[f32; 4]>());
    assert!(core::mem::align_of::<[f32; 4]>() == core::mem::align_of::<f32>());
    assert!(core::mem::offset_of!(Pixel, 0) == 0);
};

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_cpp_simd_quantize_rgba8_f32x4(rgba_f32: *mut f32, pixel_count: usize);
    fn futureox_cpp_simd_premul_f32_to_rgba8(
        src_f32x4: *const f32,
        dst_rgba8: *mut u8,
        pixel_count: usize,
    );
    fn futureox_cpp_simd_rgba8_to_premul_f32(
        src_rgba8: *const u8,
        dst_f32x4: *mut f32,
        pixel_count: usize,
    );
    fn futureox_cpp_simd_composite_over_normal_f32x4(
        dst_f32x4: *mut f32,
        src_f32x4: *const f32,
        pixel_count: usize,
    );
    fn futureox_cpp_simd_composite_over_normal_opacity_f32x4(
        dst_f32x4: *mut f32,
        src_f32x4: *const f32,
        pixel_count: usize,
        opacity: f32,
    );
    fn futureox_cpp_simd_composite_over_normal_masked_f32x4(
        dst_f32x4: *mut f32,
        src_f32x4: *const f32,
        masks_f32: *const f32,
        pixel_count: usize,
        opacity: f32,
    );
    fn futureox_cpp_simd_composite_over_mode_f32x4(
        dst_f32x4: *mut f32,
        src_f32x4: *const f32,
        pixel_count: usize,
        mode: u32,
        opacity: f32,
        retry_flags: *mut u8,
    ) -> u32;
    fn futureox_cpp_simd_composite_over_mode_masked_f32x4(
        dst_f32x4: *mut f32,
        src_f32x4: *const f32,
        masks_f32: *const f32,
        pixel_count: usize,
        mode: u32,
        opacity: f32,
        retry_flags: *mut u8,
    ) -> u32;
    fn futureox_cpp_simd_scale_f32x4(pixels_f32x4: *mut f32, pixel_count: usize, factor: f32);
    fn futureox_cpp_simd_color_matrix_3x3_f32x4(
        pixels_f32x4: *mut f32,
        pixel_count: usize,
        m: *const f32,
    );
    fn futureox_cpp_simd_color_matrix_3x4_f32x4(
        pixels_f32x4: *mut f32,
        pixel_count: usize,
        m: *const f32,
    );
    fn futureox_cpp_simd_gradient_blur_composite_f32x4(
        target_f32x4: *mut f32,
        blurred_f32x4: *const f32,
        pixel_count: usize,
        width: u32,
        height: u32,
        rect_x: i32,
        rect_y: i32,
        origin_x: f32,
        origin_y: f32,
        field_a: f32,
        field_b: f32,
        field_c: f32,
        start_count: f32,
        end_count: f32,
        smooth: i32,
    ) -> i32;
    fn futureox_cpp_simd_gradient_endpoint_mix_f32x4(
        left_f32x4: *mut f32,
        right_f32x4: *const f32,
        pixel_count: usize,
        width: u32,
        height: u32,
        rect_x: i32,
        rect_y: i32,
        origin_x: f32,
        origin_y: f32,
        field_a: f32,
        field_b: f32,
        field_c: f32,
    ) -> i32;
}

// Numeric blend-mode tags shared with the C++ `FutureoxBlendMode` enum in
// `csrc/pixel_simd.cpp`. They are intentionally independent of Rust's
// `BlendMode` enum discriminants so the FFI contract cannot drift when modes
// are reordered. `plus-darker` shares linear-burn's formula in the scalar
// reference and therefore shares this tag as well.
pub const BLEND_MODE_MULTIPLY: u32 = 1;
pub const BLEND_MODE_SCREEN: u32 = 2;
pub const BLEND_MODE_OVERLAY: u32 = 3;
pub const BLEND_MODE_DARKEN: u32 = 4;
pub const BLEND_MODE_LIGHTEN: u32 = 5;
pub const BLEND_MODE_HARD_LIGHT: u32 = 6;
pub const BLEND_MODE_DIFFERENCE: u32 = 7;
pub const BLEND_MODE_EXCLUSION: u32 = 8;
pub const BLEND_MODE_LINEAR_BURN: u32 = 9;
pub const BLEND_MODE_LINEAR_DODGE: u32 = 10;
pub const BLEND_MODE_PLUS_LIGHTER: u32 = 11;
pub const BLEND_MODE_COLOR_DODGE: u32 = 12;
pub const BLEND_MODE_COLOR_BURN: u32 = 13;
pub const BLEND_MODE_SOFT_LIGHT: u32 = 14;

/// Blend modes handled by the native C++ kernels. `None` keeps the existing
/// Rust paths: Normal has its own optimized kernels, Hue/Saturation/Color/
/// Luminosity and unknown names have no native tag, and wasm32 always stays
/// on the scalar path.
pub fn blend_mode_code(mode: BlendMode) -> Option<u32> {
    #[cfg(target_arch = "wasm32")]
    {
        let _ = mode;
        None
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        Some(match mode {
            BlendMode::Multiply => BLEND_MODE_MULTIPLY,
            BlendMode::Screen => BLEND_MODE_SCREEN,
            BlendMode::Overlay => BLEND_MODE_OVERLAY,
            BlendMode::Darken => BLEND_MODE_DARKEN,
            BlendMode::Lighten => BLEND_MODE_LIGHTEN,
            BlendMode::HardLight => BLEND_MODE_HARD_LIGHT,
            BlendMode::Difference => BLEND_MODE_DIFFERENCE,
            BlendMode::Exclusion => BLEND_MODE_EXCLUSION,
            BlendMode::LinearBurn | BlendMode::PlusDarker => BLEND_MODE_LINEAR_BURN,
            BlendMode::LinearDodge => BLEND_MODE_LINEAR_DODGE,
            BlendMode::PlusLighter => BLEND_MODE_PLUS_LIGHTER,
            BlendMode::ColorDodge => BLEND_MODE_COLOR_DODGE,
            BlendMode::ColorBurn => BLEND_MODE_COLOR_BURN,
            BlendMode::SoftLight => BLEND_MODE_SOFT_LIGHT,
            _ => return None,
        })
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn blend_mode_from_code(code: u32) -> Option<BlendMode> {
    Some(match code {
        BLEND_MODE_MULTIPLY => BlendMode::Multiply,
        BLEND_MODE_SCREEN => BlendMode::Screen,
        BLEND_MODE_OVERLAY => BlendMode::Overlay,
        BLEND_MODE_DARKEN => BlendMode::Darken,
        BLEND_MODE_LIGHTEN => BlendMode::Lighten,
        BLEND_MODE_HARD_LIGHT => BlendMode::HardLight,
        BLEND_MODE_DIFFERENCE => BlendMode::Difference,
        BLEND_MODE_EXCLUSION => BlendMode::Exclusion,
        BLEND_MODE_LINEAR_BURN => BlendMode::LinearBurn,
        BLEND_MODE_LINEAR_DODGE => BlendMode::LinearDodge,
        BLEND_MODE_PLUS_LIGHTER => BlendMode::PlusLighter,
        BLEND_MODE_COLOR_DODGE => BlendMode::ColorDodge,
        BLEND_MODE_COLOR_BURN => BlendMode::ColorBurn,
        BLEND_MODE_SOFT_LIGHT => BlendMode::SoftLight,
        _ => return None,
    })
}

#[inline(always)]
fn quantize_unit_scalar(v: f32) -> u8 {
    let scaled = v.clamp(0.0, 1.0) * 255.0;
    if scaled >= 0.5 {
        (scaled + 0.5) as u8
    } else {
        0
    }
}

/// Scalar reference for `quantize_rgba8_f32x4`.
pub fn scalar_quantize_rgba8_f32x4(pixels: &mut [[f32; 4]]) {
    for px in pixels {
        *px = px.map(|v| (v.clamp(0.0, 1.0) * 255.0).round_ties_even() / 255.0);
    }
}

/// Scalar reference for `premul_f32_to_rgba8` (`Pixel::straight_rgba8`).
pub fn scalar_premul_f32_to_rgba8(src: &[[f32; 4]], dst: &mut [u8]) {
    let count = src.len().min(dst.len() / 4);
    for (p, out) in src[..count]
        .iter()
        .zip(dst[..count * 4].chunks_exact_mut(4))
    {
        let alpha = quantize_unit_scalar(p[3]);
        if alpha == 0 {
            out.copy_from_slice(&[0, 0, 0, 0]);
        } else if p[3] == 1.0 {
            out.copy_from_slice(&[
                quantize_unit_scalar(p[0]),
                quantize_unit_scalar(p[1]),
                quantize_unit_scalar(p[2]),
                255,
            ]);
        } else if p[3] <= 1e-10 {
            out.copy_from_slice(&[0, 0, 0, alpha]);
        } else {
            out.copy_from_slice(&[
                quantize_unit_scalar(p[0] / p[3]),
                quantize_unit_scalar(p[1] / p[3]),
                quantize_unit_scalar(p[2] / p[3]),
                alpha,
            ]);
        }
    }
}

/// Scalar reference for `rgba8_to_premul_f32`.
pub fn scalar_rgba8_to_premul_f32(src: &[u8], dst: &mut [[f32; 4]]) {
    let count = dst.len().min(src.len() / 4);
    for (s, d) in src[..count * 4]
        .chunks_exact(4)
        .zip(dst[..count].iter_mut())
    {
        if s[3] == 0 {
            *d = [0.0, 0.0, 0.0, 0.0];
        } else if s[3] == 255 {
            *d = [
                f32::from(s[0]) / 255.0,
                f32::from(s[1]) / 255.0,
                f32::from(s[2]) / 255.0,
                1.0,
            ];
        } else {
            let a = f32::from(s[3]) / 255.0;
            *d = [
                (f32::from(s[0]) / 255.0) * a,
                (f32::from(s[1]) / 255.0) * a,
                (f32::from(s[2]) / 255.0) * a,
                a,
            ];
        }
    }
}

/// Scalar reference for `composite_over_normal_f32x4`.
pub fn scalar_composite_over_normal_f32x4(dst: &mut [[f32; 4]], src: &[[f32; 4]]) {
    let count = dst.len().min(src.len());
    for (d, s) in dst[..count].iter_mut().zip(&src[..count]) {
        if s[3] <= 0.0 {
            continue;
        }
        if s[3] == 1.0 || d[3] <= 0.0 {
            *d = *s;
            continue;
        }
        let inv = 1.0 - s[3];
        *d = [
            s[0] + d[0] * inv,
            s[1] + d[1] * inv,
            s[2] + d[2] * inv,
            s[3] + d[3] * inv,
        ];
    }
}

/// Scalar reference for `composite_over_normal_opacity_f32x4`.
pub fn scalar_composite_over_normal_opacity_f32x4(
    dst: &mut [[f32; 4]],
    src: &[[f32; 4]],
    opacity: f32,
) {
    let count = dst.len().min(src.len());
    for (d, s) in dst[..count].iter_mut().zip(&src[..count]) {
        let sp = [
            s[0] * opacity,
            s[1] * opacity,
            s[2] * opacity,
            s[3] * opacity,
        ];
        if sp[3] <= 0.0 {
            continue;
        }
        if d[3] <= 0.0 {
            *d = sp;
            continue;
        }
        let inv = 1.0 - sp[3];
        *d = [
            sp[0] + d[0] * inv,
            sp[1] + d[1] * inv,
            sp[2] + d[2] * inv,
            sp[3] + d[3] * inv,
        ];
    }
}

/// Scalar reference for `composite_over_normal_masked_f32x4`.
pub fn scalar_composite_over_normal_masked_f32x4(
    dst: &mut [[f32; 4]],
    src: &[[f32; 4]],
    masks: &[f32],
    opacity: f32,
) {
    let count = dst.len().min(src.len()).min(masks.len());
    for ((d, s), &m) in dst[..count]
        .iter_mut()
        .zip(&src[..count])
        .zip(&masks[..count])
    {
        let alpha = opacity * m;
        let sp = [s[0] * alpha, s[1] * alpha, s[2] * alpha, s[3] * alpha];
        if sp[3] <= 0.0 {
            continue;
        }
        if d[3] <= 0.0 {
            *d = sp;
            continue;
        }
        let inv = 1.0 - sp[3];
        *d = [
            sp[0] + d[0] * inv,
            sp[1] + d[1] * inv,
            sp[2] + d[2] * inv,
            sp[3] + d[3] * inv,
        ];
    }
}

/// Scalar reference for `scale_f32x4`.
pub fn scalar_scale_f32x4(pixels: &mut [[f32; 4]], factor: f32) {
    for px in pixels {
        *px = [
            px[0] * factor,
            px[1] * factor,
            px[2] * factor,
            px[3] * factor,
        ];
    }
}

/// Scalar reference for `color_matrix_3x3_f32x4`.
pub fn scalar_color_matrix_3x3_f32x4(pixels: &mut [[f32; 4]], m: &[[f32; 3]; 3]) {
    for px in pixels {
        let [r, g, b, a] = *px;
        *px = [
            (m[0][0] * r + m[0][1] * g) + m[0][2] * b,
            (m[1][0] * r + m[1][1] * g) + m[1][2] * b,
            (m[2][0] * r + m[2][1] * g) + m[2][2] * b,
            a,
        ];
    }
}

/// Scalar reference for `color_matrix_3x4_f32x4`, matching `apply_matrix`.
pub fn scalar_color_matrix_3x4_f32x4(pixels: &mut [[f32; 4]], m: &[f32; 12]) {
    for px in pixels {
        let [r, g, b, a] = *px;
        if a == 0.0 {
            continue;
        }
        *px = [
            ((m[0] * r + m[1] * g) + m[2] * b) + m[3] * a,
            ((m[4] * r + m[5] * g) + m[6] * b) + m[7] * a,
            ((m[8] * r + m[9] * g) + m[10] * b) + m[11] * a,
            a,
        ];
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod wasm_pixel_simd {
    use core::arch::wasm32::{
        f32x4, f32x4_add, f32x4_convert_u32x4, f32x4_div, f32x4_eq, f32x4_ge, f32x4_gt, f32x4_lt,
        f32x4_mul, f32x4_nearest, f32x4_replace_lane, f32x4_splat, i32x4_all_true, i32x4_shuffle,
        u32x4_shl, u32x4_shr, u32x4_splat, u32x4_trunc_sat_f32x4, v128, v128_and, v128_any_true,
        v128_bitselect, v128_load, v128_or, v128_store,
    };

    /// Load four consecutive `[r, g, b, a]` pixels and transpose them into
    /// planar `r`, `g`, `b`, `a` vectors (lane `k` holds pixel `k`'s channel).
    ///
    /// # Safety
    /// `base` must be readable for four `[f32; 4]` values.
    #[inline(always)]
    unsafe fn load_planar(base: *const [f32; 4]) -> (v128, v128, v128, v128) {
        let (p0, p1, p2, p3) = unsafe {
            (
                v128_load(base.cast()),
                v128_load(base.add(1).cast()),
                v128_load(base.add(2).cast()),
                v128_load(base.add(3).cast()),
            )
        };
        let rg01 = i32x4_shuffle::<0, 4, 1, 5>(p0, p1);
        let rg23 = i32x4_shuffle::<0, 4, 1, 5>(p2, p3);
        let ba01 = i32x4_shuffle::<2, 6, 3, 7>(p0, p1);
        let ba23 = i32x4_shuffle::<2, 6, 3, 7>(p2, p3);
        (
            i32x4_shuffle::<0, 1, 4, 5>(rg01, rg23),
            i32x4_shuffle::<2, 3, 6, 7>(rg01, rg23),
            i32x4_shuffle::<0, 1, 4, 5>(ba01, ba23),
            i32x4_shuffle::<2, 3, 6, 7>(ba01, ba23),
        )
    }

    /// Transpose planar `r`, `g`, `b`, `a` vectors back into four consecutive
    /// `[r, g, b, a]` pixels (the exact inverse of [`load_planar`]).
    ///
    /// # Safety
    /// `base` must be writable for four `[f32; 4]` values.
    #[inline(always)]
    unsafe fn store_planar(base: *mut [f32; 4], r: v128, g: v128, b: v128, a: v128) {
        let rg01 = i32x4_shuffle::<0, 4, 1, 5>(r, g);
        let rg23 = i32x4_shuffle::<2, 6, 3, 7>(r, g);
        let ba01 = i32x4_shuffle::<0, 4, 1, 5>(b, a);
        let ba23 = i32x4_shuffle::<2, 6, 3, 7>(b, a);
        // SAFETY: the caller guarantees `base` is writable for four pixels.
        unsafe {
            v128_store(base.cast(), i32x4_shuffle::<0, 1, 4, 5>(rg01, ba01));
            v128_store(base.add(1).cast(), i32x4_shuffle::<2, 3, 6, 7>(rg01, ba01));
            v128_store(base.add(2).cast(), i32x4_shuffle::<0, 1, 4, 5>(rg23, ba23));
            v128_store(base.add(3).cast(), i32x4_shuffle::<2, 3, 6, 7>(rg23, ba23));
        }
    }

    pub fn quantize_rgba8_f32x4(pixels: &mut [[f32; 4]]) {
        let zero = f32x4_splat(0.0);
        let one = f32x4_splat(1.0);
        let c255 = f32x4_splat(255.0);
        for px in pixels {
            // SAFETY: `px` is a valid `[f32; 4]` (16 bytes).
            let v = unsafe { v128_load(px.as_ptr().cast()) };
            let ge0 = v128_bitselect(zero, v, f32x4_lt(v, zero));
            let clamped = v128_bitselect(one, ge0, f32x4_gt(ge0, one));
            let q = f32x4_div(f32x4_nearest(f32x4_mul(clamped, c255)), c255);
            // SAFETY: `px` is a valid writable `[f32; 4]`.
            unsafe { v128_store(px.as_mut_ptr().cast(), q) };
        }
    }

    pub fn composite_over_normal_f32x4(dst: &mut [[f32; 4]], src: &[[f32; 4]]) {
        let count = dst.len().min(src.len());
        for (d, s) in dst[..count].iter_mut().zip(&src[..count]) {
            let sa = s[3];
            if sa <= 0.0 {
                continue;
            }
            if sa == 1.0 || d[3] <= 0.0 {
                *d = *s;
                continue;
            }
            // SAFETY: `s` and `d` are valid 16-byte `[f32; 4]` values.
            unsafe {
                let sv = v128_load(s.as_ptr().cast());
                let dv = v128_load(d.as_ptr().cast());
                let out = f32x4_add(sv, f32x4_mul(dv, f32x4_splat(1.0 - sa)));
                v128_store(d.as_mut_ptr().cast(), out);
            }
        }
    }

    pub fn composite_over_normal_opacity_f32x4(
        dst: &mut [[f32; 4]],
        src: &[[f32; 4]],
        opacity: f32,
    ) {
        let count = dst.len().min(src.len());
        let op_v = f32x4_splat(opacity);
        for (d, s) in dst[..count].iter_mut().zip(&src[..count]) {
            let sa = s[3] * opacity;
            if sa <= 0.0 {
                continue;
            }
            // SAFETY: `s` and `d` are valid 16-byte `[f32; 4]` values.
            unsafe {
                let sv = f32x4_mul(v128_load(s.as_ptr().cast()), op_v);
                if d[3] <= 0.0 {
                    v128_store(d.as_mut_ptr().cast(), sv);
                    continue;
                }
                let dv = v128_load(d.as_ptr().cast());
                let out = f32x4_add(sv, f32x4_mul(dv, f32x4_splat(1.0 - sa)));
                v128_store(d.as_mut_ptr().cast(), out);
            }
        }
    }

    pub fn composite_over_normal_masked_f32x4(
        dst: &mut [[f32; 4]],
        src: &[[f32; 4]],
        masks: &[f32],
        opacity: f32,
    ) {
        let count = dst.len().min(src.len()).min(masks.len());
        for ((d, s), &m) in dst[..count]
            .iter_mut()
            .zip(&src[..count])
            .zip(&masks[..count])
        {
            let alpha = opacity * m;
            let sa = s[3] * alpha;
            if sa <= 0.0 {
                continue;
            }
            // SAFETY: `s` and `d` are valid 16-byte `[f32; 4]` values.
            unsafe {
                let sv = f32x4_mul(v128_load(s.as_ptr().cast()), f32x4_splat(alpha));
                if d[3] <= 0.0 {
                    v128_store(d.as_mut_ptr().cast(), sv);
                    continue;
                }
                let dv = v128_load(d.as_ptr().cast());
                let out = f32x4_add(sv, f32x4_mul(dv, f32x4_splat(1.0 - sa)));
                v128_store(d.as_mut_ptr().cast(), out);
            }
        }
    }

    /// Decode four straight `RGBA8` pixels into premultiplied `f32x4` pixels.
    ///
    /// The scalar reference's `s[3] == 0` and `s[3] == 255` fast paths are
    /// algebraically identical to the generic formula for every `u8` input
    /// (`x / 255.0 * 0.0` is `+0.0`, and `x / 255.0 * 1.0` is exact), so the
    /// branchless form below is bit-for-bit identical while decoding four
    /// pixels per iteration.
    pub fn rgba8_to_premul_f32(src: &[u8], dst: &mut [[f32; 4]]) {
        let count = dst.len().min(src.len() / 4);
        let c255 = f32x4_splat(255.0);
        let byte_mask = u32x4_splat(0xFF);
        let mut i = 0;
        while i + 4 <= count {
            // SAFETY: `i + 4 <= count` guarantees 16 readable `src` bytes and
            // four writable `dst` pixels at `i`.
            unsafe {
                // Little-endian: a 4-byte pixel is `r | g << 8 | b << 16 | a << 24`.
                let words = v128_load(src.as_ptr().add(i * 4).cast());
                let r = f32x4_div(f32x4_convert_u32x4(v128_and(words, byte_mask)), c255);
                let g = f32x4_div(
                    f32x4_convert_u32x4(v128_and(u32x4_shr(words, 8), byte_mask)),
                    c255,
                );
                let b = f32x4_div(
                    f32x4_convert_u32x4(v128_and(u32x4_shr(words, 16), byte_mask)),
                    c255,
                );
                let a = f32x4_div(
                    f32x4_convert_u32x4(v128_and(u32x4_shr(words, 24), byte_mask)),
                    c255,
                );
                store_planar(
                    dst.as_mut_ptr().add(i),
                    f32x4_mul(r, a),
                    f32x4_mul(g, a),
                    f32x4_mul(b, a),
                    a,
                );
            }
            i += 4;
        }
        super::scalar_rgba8_to_premul_f32(&src[i * 4..count * 4], &mut dst[i..count]);
    }

    /// Quantize four float lanes into `u32` lanes in `0..=255` using the exact
    /// `quantize_unit_scalar` sequence: clamp to `[0, 1]`, multiply by 255,
    /// require `scaled >= 0.5`, then truncate `scaled + 0.5`.
    ///
    /// Masking with `v > 0.0` maps negatives, `-0.0`, NaN and `-Infinity` to
    /// `+0.0`; every one of those lanes quantizes to zero in the scalar
    /// reference. `+Infinity` clamps to `1.0`, and the saturating float-to-int
    /// conversion matches Rust's saturating `as u8` cast at the 255.5 ceiling.
    #[inline(always)]
    fn quantize_unit_planar(v: v128) -> v128 {
        let zero = f32x4_splat(0.0);
        let one = f32x4_splat(1.0);
        let c255 = f32x4_splat(255.0);
        let half = f32x4_splat(0.5);
        let pos = v128_and(v, f32x4_gt(v, zero));
        let clamped = v128_bitselect(one, pos, f32x4_gt(pos, one));
        let scaled = f32x4_mul(clamped, c255);
        let ge_half = f32x4_ge(scaled, half);
        let rounded = u32x4_trunc_sat_f32x4(f32x4_add(scaled, half));
        v128_and(rounded, ge_half)
    }

    /// Pack four planar channel vectors (one `u32` lane per pixel) into one
    /// `u32` lane per pixel: little-endian bytes are `[r, g, b, a]` in pixel
    /// order. Every channel value is already in `0..=255`.
    #[inline(always)]
    fn pack_rgba8(r: v128, g: v128, b: v128, a: v128) -> v128 {
        v128_or(
            v128_or(r, u32x4_shl(g, 8)),
            v128_or(u32x4_shl(b, 16), u32x4_shl(a, 24)),
        )
    }

    /// Convert four premultiplied `f32x4` pixels per iteration into straight
    /// `RGBA8` bytes, matching `scalar_premul_f32_to_rgba8` bit-for-bit.
    ///
    /// - Whole-block transparent fast lane: every lane whose alpha quantizes
    ///   to zero writes `[0, 0, 0, 0]`, including NaN, negative and
    ///   `<= 1e-10` alpha.
    /// - Whole-block opaque fast lane: every `a == 1.0` pixel quantizes RGB
    ///   directly and writes alpha 255.
    /// - Mixed blocks: alpha lanes are quantized in parallel; RGB uses
    ///   `quantize(c / a)` where alpha is nonzero (with opaque lanes dividing
    ///   by exactly `1.0`, which is bit-identical to the scalar shortcut) and
    ///   is masked to zero where alpha quantizes to zero. Dividing by a safe
    ///   `1.0` denominator on those lanes avoids `0/0`, negative and NaN
    ///   divisors without affecting the masked-out result.
    pub fn premul_f32_to_rgba8(src: &[[f32; 4]], dst: &mut [u8]) {
        let count = src.len().min(dst.len() / 4);
        let zero = f32x4_splat(0.0);
        let one = f32x4_splat(1.0);
        let c255 = f32x4_splat(255.0);
        let half = f32x4_splat(0.5);
        let alpha_255 = u32x4_splat(255);
        let mut i = 0;
        while i + 4 <= count {
            // SAFETY: `i + 4 <= count` guarantees four readable `src` pixels
            // and 16 writable `dst` bytes at `i * 4`.
            unsafe {
                let (r, g, b, a) = load_planar(src.as_ptr().add(i));
                let out_ptr = dst.as_mut_ptr().add(i * 4);
                if i32x4_all_true(f32x4_eq(a, one)) {
                    v128_store(
                        out_ptr.cast(),
                        pack_rgba8(
                            quantize_unit_planar(r),
                            quantize_unit_planar(g),
                            quantize_unit_planar(b),
                            alpha_255,
                        ),
                    );
                    i += 4;
                    continue;
                }
                // Same clamp / multiply / half-step guard / round-half-up
                // sequence as `quantize_unit_scalar`.
                let a_pos = v128_and(a, f32x4_gt(a, zero));
                let a_clamped = v128_bitselect(one, a_pos, f32x4_gt(a_pos, one));
                let a_scaled = f32x4_mul(a_clamped, c255);
                let a_nonzero = f32x4_ge(a_scaled, half);
                if !v128_any_true(a_nonzero) {
                    v128_store(out_ptr.cast(), u32x4_splat(0));
                    i += 4;
                    continue;
                }
                let alpha = v128_and(u32x4_trunc_sat_f32x4(f32x4_add(a_scaled, half)), a_nonzero);
                let denom = v128_bitselect(a, one, a_nonzero);
                v128_store(
                    out_ptr.cast(),
                    pack_rgba8(
                        v128_and(quantize_unit_planar(f32x4_div(r, denom)), a_nonzero),
                        v128_and(quantize_unit_planar(f32x4_div(g, denom)), a_nonzero),
                        v128_and(quantize_unit_planar(f32x4_div(b, denom)), a_nonzero),
                        alpha,
                    ),
                );
            }
            i += 4;
        }
        super::scalar_premul_f32_to_rgba8(&src[i..count], &mut dst[i * 4..count * 4]);
    }

    pub fn scale_f32x4(pixels: &mut [[f32; 4]], factor: f32) {
        let f = f32x4_splat(factor);
        for px in pixels {
            // SAFETY: `px` is a valid writable 16-byte `[f32; 4]`.
            unsafe {
                let v = v128_load(px.as_ptr().cast());
                v128_store(px.as_mut_ptr().cast(), f32x4_mul(v, f));
            }
        }
    }

    pub fn color_matrix_3x3_f32x4(pixels: &mut [[f32; 4]], m: &[[f32; 3]; 3]) {
        let col0 = f32x4(m[0][0], m[1][0], m[2][0], 0.0);
        let col1 = f32x4(m[0][1], m[1][1], m[2][1], 0.0);
        let col2 = f32x4(m[0][2], m[1][2], m[2][2], 0.0);
        for px in pixels {
            let [r, g, b, a] = *px;
            let rgb = f32x4_add(
                f32x4_add(
                    f32x4_mul(col0, f32x4_splat(r)),
                    f32x4_mul(col1, f32x4_splat(g)),
                ),
                f32x4_mul(col2, f32x4_splat(b)),
            );
            let out = f32x4_replace_lane::<3>(rgb, a);
            // SAFETY: `px` is a valid writable 16-byte `[f32; 4]`.
            unsafe { v128_store(px.as_mut_ptr().cast(), out) };
        }
    }
}

/// Vectorized in-place RGBA8 grid quantization `(clamp(v, 0, 1) * 255).round_ties_even() / 255`.
#[inline]
pub fn quantize_rgba8_f32x4(pixels: &mut [[f32; 4]]) {
    if pixels.is_empty() {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if pixels.len() >= 8 {
            // SAFETY: `[[f32; 4]]` is layout-identical to `4 * pixels.len()` contiguous `f32`s.
            unsafe {
                futureox_cpp_simd_quantize_rgba8_f32x4(pixels.as_mut_ptr().cast(), pixels.len());
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if pixels.len() >= 4 {
            wasm_pixel_simd::quantize_rgba8_f32x4(pixels);
            return;
        }
    }
    scalar_quantize_rgba8_f32x4(pixels);
}

/// Vectorized premultiplied `f32x4` scanline conversion into straight `RGBA8` bytes.
#[inline]
pub fn premul_f32_to_rgba8(src: &[[f32; 4]], dst: &mut [u8]) {
    let count = src.len().min(dst.len() / 4);
    if count == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if count >= 8 {
            // SAFETY: `src` has at least `count * 4` contiguous `f32`s and `dst` has `count * 4` `u8`s.
            unsafe {
                futureox_cpp_simd_premul_f32_to_rgba8(src.as_ptr().cast(), dst.as_mut_ptr(), count);
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if count >= 4 {
            wasm_pixel_simd::premul_f32_to_rgba8(&src[..count], &mut dst[..count * 4]);
            return;
        }
    }
    scalar_premul_f32_to_rgba8(&src[..count], &mut dst[..count * 4]);
}

/// Vectorized straight `RGBA8` scanline decoding into premultiplied `f32x4` pixels.
#[inline]
pub fn rgba8_to_premul_f32(src: &[u8], dst: &mut [[f32; 4]]) {
    let count = dst.len().min(src.len() / 4);
    if count == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if count >= 8 {
            // SAFETY: `src` has at least `count * 4` `u8`s and `dst` has `count * 4` writable `f32`s.
            unsafe {
                futureox_cpp_simd_rgba8_to_premul_f32(src.as_ptr(), dst.as_mut_ptr().cast(), count);
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if count >= 4 {
            wasm_pixel_simd::rgba8_to_premul_f32(&src[..count * 4], &mut dst[..count]);
            return;
        }
    }
    scalar_rgba8_to_premul_f32(&src[..count * 4], &mut dst[..count]);
}

/// Vectorized premultiplied Porter-Duff Source-Over scanline (`BlendMode::Normal`, `opacity == 1.0`).
#[inline]
pub fn composite_over_normal_f32x4(dst: &mut [[f32; 4]], src: &[[f32; 4]]) {
    let count = dst.len().min(src.len());
    if count == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if count >= 8 {
            // SAFETY: `dst` and `src` are disjoint slices of at least `count` `[f32; 4]` elements.
            unsafe {
                futureox_cpp_simd_composite_over_normal_f32x4(
                    dst.as_mut_ptr().cast(),
                    src.as_ptr().cast(),
                    count,
                );
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if count >= 4 {
            wasm_pixel_simd::composite_over_normal_f32x4(&mut dst[..count], &src[..count]);
            return;
        }
    }
    scalar_composite_over_normal_f32x4(&mut dst[..count], &src[..count]);
}

/// Vectorized premultiplied Porter-Duff Source-Over scanline with uniform layer `opacity`.
#[inline]
pub fn composite_over_normal_opacity_f32x4(dst: &mut [[f32; 4]], src: &[[f32; 4]], opacity: f32) {
    let count = dst.len().min(src.len());
    if count == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if count >= 8 {
            // SAFETY: `dst` and `src` are disjoint slices of at least `count` `[f32; 4]` elements.
            unsafe {
                futureox_cpp_simd_composite_over_normal_opacity_f32x4(
                    dst.as_mut_ptr().cast(),
                    src.as_ptr().cast(),
                    count,
                    opacity,
                );
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if count >= 4 {
            wasm_pixel_simd::composite_over_normal_opacity_f32x4(
                &mut dst[..count],
                &src[..count],
                opacity,
            );
            return;
        }
    }
    scalar_composite_over_normal_opacity_f32x4(&mut dst[..count], &src[..count], opacity);
}

/// Vectorized premultiplied Porter-Duff Source-Over scanline with per-pixel `masks`.
#[inline]
pub fn composite_over_normal_masked_f32x4(
    dst: &mut [[f32; 4]],
    src: &[[f32; 4]],
    masks: &[f32],
    opacity: f32,
) {
    let count = dst.len().min(src.len()).min(masks.len());
    if count == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if count >= 8 {
            // SAFETY: `dst`, `src`, and `masks` are valid for `count` elements.
            unsafe {
                futureox_cpp_simd_composite_over_normal_masked_f32x4(
                    dst.as_mut_ptr().cast(),
                    src.as_ptr().cast(),
                    masks.as_ptr(),
                    count,
                    opacity,
                );
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if count >= 4 {
            wasm_pixel_simd::composite_over_normal_masked_f32x4(
                &mut dst[..count],
                &src[..count],
                &masks[..count],
                opacity,
            );
            return;
        }
    }
    scalar_composite_over_normal_masked_f32x4(
        &mut dst[..count],
        &src[..count],
        &masks[..count],
        opacity,
    );
}

/// Vectorized uniform factor multiplication across `[[f32; 4]]` scanlines.
#[inline]
pub fn scale_f32x4(pixels: &mut [[f32; 4]], factor: f32) {
    if pixels.is_empty() {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if pixels.len() >= 8 {
            // SAFETY: `pixels` holds `pixels.len() * 4` contiguous writable `f32`s.
            unsafe {
                futureox_cpp_simd_scale_f32x4(pixels.as_mut_ptr().cast(), pixels.len(), factor);
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if pixels.len() >= 4 {
            wasm_pixel_simd::scale_f32x4(pixels, factor);
            return;
        }
    }
    scalar_scale_f32x4(pixels, factor);
}

/// Vectorized 3x3 color-space matrix transform across RGB channels (preserving alpha).
#[inline]
pub fn color_matrix_3x3_f32x4(pixels: &mut [[f32; 4]], matrix: &[[f32; 3]; 3]) {
    if pixels.is_empty() {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if pixels.len() >= 8 {
            let flat: [f32; 9] = [
                matrix[0][0],
                matrix[0][1],
                matrix[0][2],
                matrix[1][0],
                matrix[1][1],
                matrix[1][2],
                matrix[2][0],
                matrix[2][1],
                matrix[2][2],
            ];
            // SAFETY: `pixels` has `pixels.len() * 4` writable `f32`s and `flat` has 9 `f32`s.
            unsafe {
                futureox_cpp_simd_color_matrix_3x3_f32x4(
                    pixels.as_mut_ptr().cast(),
                    pixels.len(),
                    flat.as_ptr(),
                );
            }
            return;
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if pixels.len() >= 4 {
            wasm_pixel_simd::color_matrix_3x3_f32x4(pixels, matrix);
            return;
        }
    }
    scalar_color_matrix_3x3_f32x4(pixels, matrix);
}

/// Vectorized 3x4 affine color-control matrix transform matching
/// `design_color::color_controls::apply_matrix` bit-for-bit, including the
/// `alpha == 0` early return and alpha preservation.
#[inline]
pub fn color_matrix_3x4_f32x4(pixels: &mut [[f32; 4]], matrix: &[f32; 12]) {
    if pixels.is_empty() {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `pixels` has `pixels.len() * 4` writable `f32`s and `matrix`
        // has 12 `f32`s.
        unsafe {
            futureox_cpp_simd_color_matrix_3x4_f32x4(
                pixels.as_mut_ptr().cast(),
                pixels.len(),
                matrix.as_ptr(),
            );
        }
        return;
    }
    #[cfg(target_arch = "wasm32")]
    scalar_color_matrix_3x4_f32x4(pixels, matrix);
}

/// Safe wrapper for the C++17 full-rectangle gradient-blur composite kernel.
/// Returns `false` (without touching either slice) when the target lacks a
/// verified kernel or the rectangle/length contract does not hold; the caller
/// then keeps its scalar Rust loop. Non-finite fields/origin are rejected by
/// the kernel before it writes anything.
#[inline]
pub fn gradient_blur_composite_f32x4(
    target: &mut [[f32; 4]],
    blurred: &[[f32; 4]],
    width: u32,
    height: u32,
    rect_x: i32,
    rect_y: i32,
    origin_x: f32,
    origin_y: f32,
    field_a: f32,
    field_b: f32,
    field_c: f32,
    start_count: f32,
    end_count: f32,
    smooth: bool,
) -> bool {
    if target.len() != blurred.len()
        || width == 0
        || height == 0
        || (width as usize).checked_mul(height as usize) != Some(target.len())
    {
        return false;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `target`/`blurred` each expose `len * 4` contiguous floats and
        // the kernel validates the full-rectangle geometry before writing.
        unsafe {
            futureox_cpp_simd_gradient_blur_composite_f32x4(
                target.as_mut_ptr().cast(),
                blurred.as_ptr().cast(),
                target.len(),
                width,
                height,
                rect_x,
                rect_y,
                origin_x,
                origin_y,
                field_a,
                field_b,
                field_c,
                start_count,
                end_count,
                i32::from(smooth),
            ) != 0
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (
            target,
            blurred,
            width,
            height,
            rect_x,
            rect_y,
            origin_x,
            origin_y,
            field_a,
            field_b,
            field_c,
            start_count,
            end_count,
            smooth,
        );
        false
    }
}

/// Safe wrapper for the C++17 full-rectangle progressive endpoint mix kernel.
/// Same all-or-nothing `false` fallback contract as the composite wrapper.
#[inline]
pub fn gradient_endpoint_mix_f32x4(
    left: &mut [[f32; 4]],
    right: &[[f32; 4]],
    width: u32,
    height: u32,
    rect_x: i32,
    rect_y: i32,
    origin_x: f32,
    origin_y: f32,
    field_a: f32,
    field_b: f32,
    field_c: f32,
) -> bool {
    if left.len() != right.len()
        || width == 0
        || height == 0
        || (width as usize).checked_mul(height as usize) != Some(left.len())
    {
        return false;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `left`/`right` each expose `len * 4` contiguous floats and
        // the kernel validates the full-rectangle geometry before writing.
        unsafe {
            futureox_cpp_simd_gradient_endpoint_mix_f32x4(
                left.as_mut_ptr().cast(),
                right.as_ptr().cast(),
                left.len(),
                width,
                height,
                rect_x,
                rect_y,
                origin_x,
                origin_y,
                field_a,
                field_b,
                field_c,
            ) != 0
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (
            left, right, width, height, rect_x, rect_y, origin_x, origin_y, field_a, field_b,
            field_c,
        );
        false
    }
}

/// Zero-copy `Pixel` slice view as `[f32; 4]` with matching size/alignment.
///
/// The returned pointer has only 4-byte alignment (the natural `f32`/`Pixel`
/// alignment); native kernels must not require 16-byte alignment for pixel
/// buffers.
#[inline]
fn pixels_as_f32x4(pixels: &[Pixel]) -> &[[f32; 4]] {
    // SAFETY: `Pixel` is `#[repr(transparent)] pub struct Pixel(pub [f32; 4])`,
    // so size, alignment and layout are identical.
    unsafe { std::slice::from_raw_parts(pixels.as_ptr().cast::<[f32; 4]>(), pixels.len()) }
}

/// Borrow `pixels` as their exact little-endian IEEE-754 byte view without
/// copying. Returns `None` on big-endian targets so callers keep the
/// explicit conversion fallback.
#[inline]
pub fn pixel_le_bytes(pixels: &[Pixel]) -> Option<&[u8]> {
    #[cfg(target_endian = "little")]
    {
        // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]`, so its
        // memory representation is exactly the same 16-byte little-endian
        // float sequence. The shared borrow keeps `pixels` alive.
        Some(unsafe { std::slice::from_raw_parts(pixels.as_ptr().cast::<u8>(), pixels.len() * 16) })
    }
    #[cfg(not(target_endian = "little"))]
    {
        let _ = pixels;
        None
    }
}

/// Borrow a pixel slice as its contiguous `f32` components.
#[inline]
pub fn pixels_as_f32(pixels: &[Pixel]) -> &[f32] {
    if pixels.is_empty() {
        return &[];
    }
    // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]`, so a contiguous
    // pixel slice is exactly `pixels.len() * 4` contiguous `f32` values.
    unsafe { std::slice::from_raw_parts(pixels.as_ptr().cast::<f32>(), pixels.len() * 4) }
}

/// Append pixels as their exact little-endian IEEE-754 bytes in one native copy.
#[inline]
pub fn extend_pixels_le_bytes(out: &mut Vec<u8>, pixels: &[Pixel]) {
    crate::gpu_buffer_simd::extend_f32_le_bytes(out, pixels_as_f32(pixels));
}

/// Move an owned pixel allocation into the layout-identical `Vec<f32>` shape
/// without copying every component.
#[inline]
pub fn pixels_into_f32_vec(pixels: Vec<Pixel>) -> Vec<f32> {
    // Layout equality is enforced by the module-level const assertions above.
    let mut pixels = std::mem::ManuallyDrop::new(pixels);
    let pointer = pixels.as_mut_ptr().cast::<f32>();
    let length = pixels.len() * 4;
    let capacity = pixels.capacity() * 4;
    // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]` with identical
    // size/alignment; the allocation has capacity * 16 bytes, matching
    // `Vec<f32>` with capacity `capacity * 4`, so its deallocation layout is
    // identical. Ownership is moved exactly once via `ManuallyDrop`.
    unsafe { Vec::from_raw_parts(pointer, length, capacity) }
}

#[inline]
fn pixels_as_f32x4_mut(pixels: &mut [Pixel]) -> &mut [[f32; 4]] {
    // SAFETY: `Pixel` is `#[repr(transparent)] pub struct Pixel(pub [f32; 4])`.
    unsafe { std::slice::from_raw_parts_mut(pixels.as_mut_ptr().cast::<[f32; 4]>(), pixels.len()) }
}

/// Zero-copy `Pixel` slice wrapper around `quantize_rgba8_f32x4`.
#[inline]
pub fn quantize_pixels_rgba8(pixels: &mut [Pixel]) {
    quantize_rgba8_f32x4(pixels_as_f32x4_mut(pixels));
}

/// Zero-copy `Pixel` slice wrapper around `premul_f32_to_rgba8`.
#[inline]
pub fn pixels_to_straight_rgba8(src: &[Pixel], dst: &mut [u8]) {
    premul_f32_to_rgba8(pixels_as_f32x4(src), dst);
}

/// Zero-copy `Pixel` slice wrapper around `rgba8_to_premul_f32`.
#[inline]
pub fn straight_rgba8_to_pixels(src: &[u8], dst: &mut [Pixel]) {
    rgba8_to_premul_f32(src, pixels_as_f32x4_mut(dst));
}

/// Zero-copy `Pixel` slice wrapper around `composite_over_normal_f32x4`.
#[inline]
pub fn composite_pixels_over_normal(dst: &mut [Pixel], src: &[Pixel]) {
    composite_over_normal_f32x4(pixels_as_f32x4_mut(dst), pixels_as_f32x4(src));
}

/// Zero-copy `Pixel` slice wrapper around `composite_over_normal_opacity_f32x4`.
#[inline]
pub fn composite_pixels_over_normal_opacity(dst: &mut [Pixel], src: &[Pixel], opacity: f32) {
    composite_over_normal_opacity_f32x4(pixels_as_f32x4_mut(dst), pixels_as_f32x4(src), opacity);
}

/// Zero-copy `Pixel` slice wrapper around `composite_over_normal_masked_f32x4`.
#[inline]
pub fn composite_pixels_over_normal_masked(
    dst: &mut [Pixel],
    src: &[Pixel],
    masks: &[f32],
    opacity: f32,
) {
    composite_over_normal_masked_f32x4(
        pixels_as_f32x4_mut(dst),
        pixels_as_f32x4(src),
        masks,
        opacity,
    );
}

/// Pixels handled per C++ call by the blend-mode wrappers. Four-pixel SIMD
/// groups never straddle a chunk; the retry buffer stays on the stack.
#[cfg(not(target_arch = "wasm32"))]
const BLEND_MODE_CHUNK: usize = 1024;

/// Zero-copy `Pixel` slice wrapper around
/// `composite_over_mode_f32x4`. Returns `true` for a mode supported by the
/// native kernels; unsupported codes leave `dst` untouched and return
/// `false`. Pixels whose native result could not be proven bit-identical to
/// the Rust scalar oracle are left unchanged by C++ and recomputed here with
/// `over_mode`.
pub fn composite_pixels_over_mode(
    dst: &mut [Pixel],
    src: &[Pixel],
    mode: u32,
    opacity: f32,
) -> bool {
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (dst, src, mode, opacity);
        false
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let Some(blend_mode) = blend_mode_from_code(mode) else {
            return false;
        };
        let count = dst.len().min(src.len());
        let mut offset = 0usize;
        while offset < count {
            let chunk = (count - offset).min(BLEND_MODE_CHUNK);
            let mut retry = [0u8; BLEND_MODE_CHUNK];
            // SAFETY: `dst[offset..]` and `src[offset..]` each contain at
            // least `chunk` `Pixel`s (16 bytes, 4-byte aligned) and `retry`
            // has `chunk` writable bytes. The slices are disjoint because
            // `src` is a shared borrow while `dst` is mutable.
            let flagged = unsafe {
                futureox_cpp_simd_composite_over_mode_f32x4(
                    dst[offset..].as_mut_ptr().cast::<f32>(),
                    src[offset..].as_ptr().cast::<f32>(),
                    chunk,
                    mode,
                    opacity,
                    retry.as_mut_ptr(),
                )
            };
            if flagged != 0 {
                for (index, &mark) in retry[..chunk].iter().enumerate() {
                    if mark != 0 {
                        let i = offset + index;
                        dst[i] = over_mode(dst[i], src[i].opacity(opacity), blend_mode);
                    }
                }
            }
            offset += chunk;
        }
        true
    }
}

/// Masked counterpart of `composite_pixels_over_mode`: each pixel's source
/// is scaled by `opacity * masks[i]` (`src.opacity(opacity * mask)`).
pub fn composite_pixels_over_mode_masked(
    dst: &mut [Pixel],
    src: &[Pixel],
    masks: &[f32],
    mode: u32,
    opacity: f32,
) -> bool {
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (dst, src, masks, mode, opacity);
        false
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let Some(blend_mode) = blend_mode_from_code(mode) else {
            return false;
        };
        let count = dst.len().min(src.len()).min(masks.len());
        let mut offset = 0usize;
        while offset < count {
            let chunk = (count - offset).min(BLEND_MODE_CHUNK);
            let mut retry = [0u8; BLEND_MODE_CHUNK];
            // SAFETY: `dst[offset..]` and `src[offset..]` each contain at
            // least `chunk` `Pixel`s, `masks[offset..]` at least `chunk`
            // `f32`s, and `retry` has `chunk` writable bytes. The slices are
            // disjoint because `src`/`masks` are shared borrows.
            let flagged = unsafe {
                futureox_cpp_simd_composite_over_mode_masked_f32x4(
                    dst[offset..].as_mut_ptr().cast::<f32>(),
                    src[offset..].as_ptr().cast::<f32>(),
                    masks[offset..].as_ptr(),
                    chunk,
                    mode,
                    opacity,
                    retry.as_mut_ptr(),
                )
            };
            if flagged != 0 {
                for (index, &mark) in retry[..chunk].iter().enumerate() {
                    if mark != 0 {
                        let i = offset + index;
                        dst[i] = over_mode(dst[i], src[i].opacity(opacity * masks[i]), blend_mode);
                    }
                }
            }
            offset += chunk;
        }
        true
    }
}

/// Zero-copy `Pixel` slice wrapper around `scale_f32x4`.
#[inline]
pub fn scale_pixels(pixels: &mut [Pixel], factor: f32) {
    scale_f32x4(pixels_as_f32x4_mut(pixels), factor);
}

/// Zero-copy `Pixel` slice wrapper around `color_matrix_3x3_f32x4`.
#[inline]
pub fn color_matrix_pixels_3x3(pixels: &mut [Pixel], matrix: &[[f32; 3]; 3]) {
    color_matrix_3x3_f32x4(pixels_as_f32x4_mut(pixels), matrix);
}

/// Zero-copy `Pixel` slice wrapper around `color_matrix_3x4_f32x4`.
#[inline]
pub fn color_matrix_pixels_3x4(pixels: &mut [Pixel], matrix: &[f32; 12]) {
    color_matrix_3x4_f32x4(pixels_as_f32x4_mut(pixels), matrix);
}

/// Zero-copy `Pixel` slice wrapper around `gradient_blur_composite_f32x4`.
#[inline]
pub fn gradient_blur_composite_pixels(
    target: &mut [Pixel],
    blurred: &[Pixel],
    width: u32,
    height: u32,
    rect_x: i32,
    rect_y: i32,
    origin_x: f32,
    origin_y: f32,
    field_a: f32,
    field_b: f32,
    field_c: f32,
    start_count: f32,
    end_count: f32,
    smooth: bool,
) -> bool {
    gradient_blur_composite_f32x4(
        pixels_as_f32x4_mut(target),
        pixels_as_f32x4(blurred),
        width,
        height,
        rect_x,
        rect_y,
        origin_x,
        origin_y,
        field_a,
        field_b,
        field_c,
        start_count,
        end_count,
        smooth,
    )
}

/// Zero-copy `Pixel` slice wrapper around `gradient_endpoint_mix_f32x4`.
#[inline]
pub fn gradient_endpoint_mix_pixels(
    left: &mut [Pixel],
    right: &[Pixel],
    width: u32,
    height: u32,
    rect_x: i32,
    rect_y: i32,
    origin_x: f32,
    origin_y: f32,
    field_a: f32,
    field_b: f32,
    field_c: f32,
) -> bool {
    gradient_endpoint_mix_f32x4(
        pixels_as_f32x4_mut(left),
        pixels_as_f32x4(right),
        width,
        height,
        rect_x,
        rect_y,
        origin_x,
        origin_y,
        field_a,
        field_b,
        field_c,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_f32x4_bits_eq(a: &[[f32; 4]], b: &[[f32; 4]], label: &str) {
        assert_eq!(a.len(), b.len(), "{label}: len mismatch");
        for (idx, (pa, pb)) in a.iter().zip(b).enumerate() {
            for c in 0..4 {
                if pa[c].is_nan() && pb[c].is_nan() {
                    continue;
                }
                assert_eq!(
                    pa[c].to_bits(),
                    pb[c].to_bits(),
                    "{label}: ULP mismatch at pixel {idx} channel {c}: got {} ({:#010x}) vs expected {} ({:#010x})",
                    pa[c],
                    pa[c].to_bits(),
                    pb[c],
                    pb[c].to_bits()
                );
            }
        }
    }

    #[test]
    fn cpp_simd_color_matrix_3x4_matches_scalar_across_lengths_tails_and_offsets() {
        let matrix: [f32; 12] = [
            1.13, -0.21, 0.07, 0.125, -0.08, 0.92, 0.19, -0.0625, 0.04, 0.11, 0.87, 0.25,
        ];
        for (len, offset) in [
            (0_usize, 0_usize),
            (1, 0),
            (2, 0),
            (3, 0),
            (4, 0),
            (5, 0),
            (7, 1),
            (8, 1),
            (9, 1),
            (15, 0),
            (16, 1),
            (17, 0),
            (33, 1),
        ] {
            let mut samples: Vec<[f32; 4]> = (0..len)
                .map(|i| {
                    let a = match i % 7 {
                        0 => 0.0,
                        1 => -0.0,
                        2 => 1.0,
                        _ => ((i * 5) % 23) as f32 / 23.0,
                    };
                    [
                        ((i * 3) % 17) as f32 / 17.0 - 0.25,
                        ((i * 11) % 19) as f32 / 19.0,
                        ((i * 13) % 29) as f32 / 29.0 - 0.1,
                        a,
                    ]
                })
                .collect();
            if len > 3 {
                samples[3] = [1.75, -0.5, f32::NAN, 0.0];
            }
            if len > 4 {
                samples[4] = [f32::INFINITY, -0.25, 0.5, -0.0];
            }
            if len > 5 {
                samples[5] = [0.25, f32::NAN, -0.5, f32::from_bits(0x7fc0_0001)];
            }
            let mut simd = vec![[9.0_f32; 4]; len + offset + 1];
            let mut scalar = simd.clone();
            simd[offset..offset + len].copy_from_slice(&samples);
            scalar[offset..offset + len].copy_from_slice(&samples);
            color_matrix_3x4_f32x4(&mut simd[offset..offset + len], &matrix);
            scalar_color_matrix_3x4_f32x4(&mut scalar[offset..offset + len], &matrix);
            assert_f32x4_bits_eq(&simd, &scalar, &format!("3x4 len={len} offset={offset}"));
        }
    }

    #[test]
    fn cpp_simd_quantize_rgba8_matches_scalar_zero_ulp_including_ties_and_nans() {
        let mut samples = Vec::with_capacity(600);
        // All 256 exact steps, half-way ties (0.5, 1.5, 2.5, ..., 254.5) / 255, out-of-range, -0.0, NaN, Inf.
        for step in 0..=255 {
            let exact = step as f32 / 255.0;
            let tie = (step as f32 + 0.5) / 255.0;
            let below = ((step as f32 + 0.5) - 1e-5) / 255.0;
            let above = ((step as f32 + 0.5) + 1e-5) / 255.0;
            samples.push([exact, tie, below, above]);
        }
        samples.push([-0.5, 1.5, -0.0, f32::INFINITY]);
        samples.push([f32::NEG_INFINITY, f32::NAN, 0.5 / 255.0, 1.0]);

        let mut simd_buf = samples.clone();
        let mut scalar_buf = samples;
        quantize_rgba8_f32x4(&mut simd_buf);
        scalar_quantize_rgba8_f32x4(&mut scalar_buf);
        assert_f32x4_bits_eq(&simd_buf, &scalar_buf, "quantize_rgba8_f32x4");
    }

    #[test]
    fn cpp_simd_premul_to_rgba8_and_back_match_scalar_across_all_alpha_regimes() {
        let mut pixels = Vec::new();
        // Contiguous opaque block (hits 4-pixel NEON / SSE opaque fast lane).
        for i in 0..33 {
            pixels.push([
                (i as f32 * 7.25 / 255.0).clamp(-0.2, 1.2),
                ((33 - i) as f32 * 5.5 / 255.0),
                0.5 / 255.0 - 1e-6,
                1.0,
            ]);
        }
        // Contiguous transparent block (hits 4-pixel transparent fast lane).
        for i in 0..19 {
            let a = if i % 3 == 0 {
                0.0
            } else if i % 3 == 1 {
                0.49 / 255.0
            } else {
                -0.1
            };
            pixels.push([0.2, 0.4, 0.8, a]);
        }
        // Mixed translucent, sub-threshold `1e-11`, out-of-gamut HDR, and NaN pixels.
        for i in 1..64 {
            let a = (i as f32) / 64.0;
            pixels.push([0.25 * a, 0.75 * a, 1.15 * a, a]);
        }
        pixels.push([1e-12, 1e-12, 1e-12, 1e-11]);
        pixels.push([f32::NAN, 0.5, -1.0, 1.0]);
        pixels.push([0.3, 0.4, 0.5, f32::NAN]);

        let mut simd_rgba = vec![0_u8; pixels.len() * 4];
        let mut scalar_rgba = vec![0_u8; pixels.len() * 4];
        premul_f32_to_rgba8(&pixels, &mut simd_rgba);
        scalar_premul_f32_to_rgba8(&pixels, &mut scalar_rgba);
        assert_eq!(simd_rgba, scalar_rgba);

        let mut simd_premul = vec![[0.0_f32; 4]; pixels.len()];
        let mut scalar_premul = vec![[0.0_f32; 4]; pixels.len()];
        rgba8_to_premul_f32(&simd_rgba, &mut simd_premul);
        scalar_rgba8_to_premul_f32(&scalar_rgba, &mut scalar_premul);
        assert_f32x4_bits_eq(&simd_premul, &scalar_premul, "rgba8_to_premul_f32");
    }

    #[test]
    fn cpp_simd_rgba8_conversions_match_scalar_for_all_alpha_and_special_floats() {
        // Every 8-bit alpha value across representative RGB corners exercises the
        // NEON vld4/vdiv path and the SSSE3 pshufb path with block tails.
        let mut bytes = Vec::new();
        for alpha in 0u16..=255 {
            for rgb in [
                [0u8, 0, 0],
                [255, 255, 255],
                [1, 127, 254],
                [255, 0, 128],
                [73, 19, 201],
            ] {
                bytes.extend_from_slice(&[rgb[0], rgb[1], rgb[2], alpha as u8]);
            }
        }
        let pixels_len = bytes.len() / 4;
        let mut simd = vec![[0.0_f32; 4]; pixels_len];
        let mut scalar = vec![[0.0_f32; 4]; pixels_len];
        rgba8_to_premul_f32(&bytes, &mut simd);
        scalar_rgba8_to_premul_f32(&bytes, &mut scalar);
        assert_f32x4_bits_eq(&simd, &scalar, "rgba8->premul exhaustive alpha");

        // NaN payloads, infinities, signed zero, subnormals and out-of-range
        // alpha values must keep the exact scalar branch semantics.
        let vals = [
            0.0_f32,
            -0.0,
            1.0,
            -1.0,
            0.5,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NAN,
            f32::from_bits(0x7fc0_0001),
            f32::from_bits(0xffc0_1234),
            f32::from_bits(1),
            1e-11,
            0.49 / 255.0,
            1.0 / 255.0,
            255.0,
        ];
        let mut special = Vec::new();
        for (ai, &a) in vals.iter().enumerate() {
            for (vi, &v) in vals.iter().enumerate() {
                special.push([
                    v,
                    vals[(vi + ai + 1) % vals.len()],
                    vals[(vi * 3 + 2) % vals.len()],
                    a,
                ]);
            }
        }
        let mut out_simd = vec![0_u8; special.len() * 4];
        let mut out_scalar = vec![0_u8; special.len() * 4];
        premul_f32_to_rgba8(&special, &mut out_simd);
        scalar_premul_f32_to_rgba8(&special, &mut out_scalar);
        assert_eq!(out_simd, out_scalar, "premul->rgba8 special float parity");

        let mut back_simd = vec![[0.0_f32; 4]; special.len()];
        let mut back_scalar = vec![[0.0_f32; 4]; special.len()];
        rgba8_to_premul_f32(&out_simd, &mut back_simd);
        scalar_rgba8_to_premul_f32(&out_scalar, &mut back_scalar);
        assert_f32x4_bits_eq(&back_simd, &back_scalar, "special roundtrip parity");
    }

    #[test]
    fn cpp_simd_composite_scale_and_color_matrix_match_scalar_zero_ulp() {
        let mut dst_simd = Vec::with_capacity(67);
        let mut src = Vec::with_capacity(67);
        for i in 0..67 {
            let da = match i % 4 {
                0 => 0.0,
                1 => 1.0,
                _ => (i as f32 % 17.0) / 17.0,
            };
            let sa = match i % 5 {
                0 => 0.0,
                1 => 1.0,
                _ => ((i * 3) as f32 % 19.0) / 19.0,
            };
            dst_simd.push([0.2 * da, 0.5 * da, 0.9 * da, da]);
            src.push([0.8 * sa, 0.3 * sa, 0.4 * sa, sa]);
        }
        let mut dst_scalar = dst_simd.clone();
        composite_over_normal_f32x4(&mut dst_simd, &src);
        scalar_composite_over_normal_f32x4(&mut dst_scalar, &src);
        assert_f32x4_bits_eq(&dst_simd, &dst_scalar, "composite_over_normal_f32x4");

        scale_f32x4(&mut dst_simd, 0.7325);
        scalar_scale_f32x4(&mut dst_scalar, 0.7325);
        assert_f32x4_bits_eq(&dst_simd, &dst_scalar, "scale_f32x4");

        // Linear sRGB -> Display-P3 3x3 matrix
        let srgb_to_p3: [[f32; 3]; 3] = [
            [0.822462, 0.177538, 0.0],
            [0.033194, 0.966806, 0.0],
            [0.017083, 0.072397, 0.910520],
        ];
        color_matrix_3x3_f32x4(&mut dst_simd, &srgb_to_p3);
        scalar_color_matrix_3x3_f32x4(&mut dst_scalar, &srgb_to_p3);
        assert_f32x4_bits_eq(&dst_simd, &dst_scalar, "color_matrix_3x3_f32x4");

        let controls_matrix: [f32; 12] = [
            1.13, -0.21, 0.07, 0.125, -0.08, 0.92, 0.19, -0.0625, 0.04, 0.11, 0.87, 0.25,
        ];
        let mut control_simd: Vec<[f32; 4]> = (0..69)
            .map(|i| {
                let a = match i % 7 {
                    0 => 0.0,
                    1 => -0.0,
                    2 => 1.0,
                    _ => ((i * 5) % 23) as f32 / 23.0,
                };
                [
                    ((i * 3) % 17) as f32 / 17.0 - 0.25,
                    ((i * 11) % 19) as f32 / 19.0,
                    ((i * 13) % 29) as f32 / 29.0 - 0.1,
                    a,
                ]
            })
            .collect();
        // A transparent pixel with non-zero RGB must keep every lane/bit.
        control_simd[3] = [1.75, -0.5, f32::NAN, 0.0];
        control_simd[10] = [f32::INFINITY, -0.25, 0.5, -0.0];
        control_simd[17] = [0.25, f32::NAN, -0.5, f32::from_bits(0x7fc0_0001)];
        let mut control_scalar = control_simd.clone();
        color_matrix_3x4_f32x4(&mut control_simd, &controls_matrix);
        scalar_color_matrix_3x4_f32x4(&mut control_scalar, &controls_matrix);
        assert_f32x4_bits_eq(&control_simd, &control_scalar, "color_matrix_3x4_f32x4");

        // Translucent & masked normal compositing must match `over_mode(*dst, src.opacity(alpha), Normal)` to 0 ULP.
        let masks: Vec<f32> = (0..src.len())
            .map(|i| match i % 6 {
                0 => 0.0,
                1 => 1.0,
                5 => -0.0,
                _ => ((i * 7 + 3) % 23) as f32 / 23.0,
            })
            .collect();
        for opacity in [0.0_f32, 0.375, 0.8125, 1.0] {
            let mut op_simd = dst_simd.clone();
            let mut op_oracle = dst_simd.clone();
            composite_over_normal_opacity_f32x4(&mut op_simd, &src, opacity);
            for (d, s) in op_oracle.iter_mut().zip(&src) {
                *d = futureox_design_foundation::pixel::over_mode(
                    Pixel(*d),
                    Pixel(*s).opacity(opacity),
                    futureox_design_foundation::pixel::BlendMode::Normal,
                )
                .0;
            }
            assert_f32x4_bits_eq(&op_simd, &op_oracle, "composite_over_normal_opacity_f32x4");

            let mut m_simd = dst_simd.clone();
            let mut m_oracle = dst_simd.clone();
            composite_over_normal_masked_f32x4(&mut m_simd, &src, &masks, opacity);
            for ((d, s), &m) in m_oracle.iter_mut().zip(&src).zip(&masks) {
                *d = futureox_design_foundation::pixel::over_mode(
                    Pixel(*d),
                    Pixel(*s).opacity(opacity * m),
                    futureox_design_foundation::pixel::BlendMode::Normal,
                )
                .0;
            }
            assert_f32x4_bits_eq(&m_simd, &m_oracle, "composite_over_normal_masked_f32x4");
        }
    }

    #[test]
    fn cpp_simd_color_matrix_matches_scalar_across_blocks_offsets_and_special_values() {
        // All leaf shapes, signed zeros, subnormals, HDR out-of-range values,
        // infinities and multiple quiet-NaN payloads. `assert_f32x4_bits_eq`
        // compares every non-NaN channel bit-for-bit (including -0.0) and
        // requires both sides to be NaN where a NaN is produced.
        let pixel_specials: [f32; 24] = [
            0.0,
            -0.0,
            1.0,
            -1.0,
            0.5,
            -0.5,
            3.5,
            -2.25,
            f32::MAX,
            f32::MIN,
            f32::MIN_POSITIVE,
            -f32::MIN_POSITIVE,
            f32::from_bits(1),
            -f32::from_bits(1),
            1e-30,
            -1e-30,
            1e30,
            -1e30,
            1e10,
            -1e20,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NAN,
            f32::from_bits(0xffc0_1234),
        ];
        let matrix_specials: [f32; 27] = [
            0.0,
            -0.0,
            1.0,
            -1.0,
            0.5,
            -0.5,
            3.75,
            -2.25,
            0.25,
            f32::MAX,
            f32::MIN,
            f32::MIN_POSITIVE,
            -f32::MIN_POSITIVE,
            f32::from_bits(1),
            -f32::from_bits(1),
            1e30,
            -1e30,
            1e-30,
            -1e-30,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NAN,
            f32::from_bits(0x7fc0_0001),
            f32::from_bits(0xffc0_1234),
            0.822462,
            0.177538,
            0.910520,
        ];
        let srgb_to_p3: [[f32; 3]; 3] = [
            [0.822462, 0.177538, 0.0],
            [0.033194, 0.966806, 0.0],
            [0.017083, 0.072397, 0.910520],
        ];
        let mut matrices = vec![
            srgb_to_p3,
            [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            [
                [f32::MAX, -f32::MAX, 1e30],
                [f32::MIN_POSITIVE, f32::from_bits(1), -0.0],
                [f32::INFINITY, f32::NEG_INFINITY, 2.5],
            ],
        ];
        // Cover every special value in every matrix position, both alone
        // against finite coefficients and repeated across the whole matrix.
        for (index, &value) in matrix_specials.iter().enumerate() {
            matrices.push([[value; 3]; 3]);
            let mut m = [
                [0.37, -0.21, 1.125],
                [0.15, -0.875, 1.25],
                [-0.75, 0.5, 0.910520],
            ];
            let position = index % 9;
            m[position / 3][position % 3] = value;
            matrices.push(m);
        }
        // Mixed extreme/NaN matrices in every row/column role.
        for seed in 0..12usize {
            let mut m = [[0.0_f32; 3]; 3];
            for (r, row) in m.iter_mut().enumerate() {
                for (c, cell) in row.iter_mut().enumerate() {
                    let idx = (seed * 11 + r * 5 + c * 7 + seed * r * c) % matrix_specials.len();
                    *cell = matrix_specials[idx];
                }
            }
            matrices.push(m);
        }

        let lengths = [
            1usize, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 23, 31, 32, 33, 37, 63, 64,
            65, 127, 129, 257,
        ];
        let mut state = 0x9e37_79b9u32;
        let mut next_u32 = || {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state
        };
        let make_channel = |seed: u32, shift: u32| -> f32 {
            if (seed >> shift) & 3 == 0 {
                pixel_specials[((seed >> (shift + 4)) as usize) % pixel_specials.len()]
            } else {
                let mantissa = ((seed >> shift) & 0xffff) as f32 / 65535.0;
                (mantissa * 8.0 - 4.0) + pixel_specials[8 + (seed as usize >> (shift % 16)) % 2]
            }
        };

        let mut checked_pixels = 0usize;
        for (matrix_index, matrix) in matrices.iter().enumerate() {
            for (row, &len) in lengths.iter().enumerate() {
                let offset = (matrix_index + row * 3) % 8;
                let guard = 5;
                let total = offset + len + guard;
                let mut initial = Vec::with_capacity(total);
                for i in 0..total {
                    let px = if i % 3 == 0 {
                        let s = next_u32();
                        [
                            pixel_specials[s as usize % pixel_specials.len()],
                            pixel_specials[(s >> 7) as usize % pixel_specials.len()],
                            pixel_specials[(s >> 13) as usize % pixel_specials.len()],
                            pixel_specials[(s >> 19) as usize % pixel_specials.len()],
                        ]
                    } else {
                        let seed = next_u32();
                        [
                            make_channel(seed, 0),
                            make_channel(seed, 5),
                            make_channel(seed, 11),
                            pixel_specials[seed as usize % pixel_specials.len()],
                        ]
                    };
                    initial.push(px);
                }
                let mut actual = initial.clone();
                let mut expected = initial;
                let span = offset..offset + len;
                let original = actual[span.clone()].to_vec();
                color_matrix_3x3_f32x4(&mut actual[span.clone()], matrix);
                scalar_color_matrix_3x3_f32x4(&mut expected[span], matrix);
                assert_f32x4_bits_eq(
                    &actual,
                    &expected,
                    &format!("matrix {matrix_index} row {row} len {len} offset {offset}"),
                );
                for (px, before) in actual[offset..offset + len].iter().zip(&original) {
                    assert_eq!(
                        px[3].to_bits(),
                        before[3].to_bits(),
                        "matrix {matrix_index} row {row} len {len}: alpha bits changed"
                    );
                }
                checked_pixels += len;
            }
        }
        assert!(checked_pixels > 50_000);

        // Misaligned (4-byte-offset) flat buffer proves unaligned vector
        // load/store paths never assume 16/32/64-byte pixel alignment.
        const UNALIGNED_LEN: usize = 37;
        let mut flat = vec![0.0_f32; 1 + UNALIGNED_LEN * 4 + 3];
        flat[0] = 123.25;
        for (i, slot) in flat[1..1 + UNALIGNED_LEN * 4].iter_mut().enumerate() {
            let s = next_u32();
            *slot = pixel_specials[(s as usize + i) % pixel_specials.len()];
        }
        let suffix = flat[1 + UNALIGNED_LEN * 4..].to_vec();
        let aligned: Vec<[f32; 4]> = flat[1..1 + UNALIGNED_LEN * 4]
            .chunks_exact(4)
            .map(|c| [c[0], c[1], c[2], c[3]])
            .collect();
        let mut expected = aligned;
        scalar_color_matrix_3x3_f32x4(&mut expected, &srgb_to_p3);
        {
            // SAFETY: `flat` has at least `1 + UNALIGNED_LEN * 4` elements.
            let ptr = unsafe { flat.as_mut_ptr().add(1) }.cast::<[f32; 4]>();
            // SAFETY: `flat` holds `1 + UNALIGNED_LEN * 4 + 3` f32 values, so
            // `ptr` is valid for `UNALIGNED_LEN` `[f32; 4]` values and is
            // 4-byte aligned (the alignment of `[f32; 4]`).
            let unaligned = unsafe { std::slice::from_raw_parts_mut(ptr, UNALIGNED_LEN) };
            color_matrix_3x3_f32x4(unaligned, &srgb_to_p3);
            assert_f32x4_bits_eq(unaligned, &expected, "unaligned color_matrix");
        }
        assert_eq!(flat[0].to_bits(), 123.25_f32.to_bits());
        assert_eq!(flat[1 + UNALIGNED_LEN * 4..], suffix[..]);
    }

    #[test]
    fn pixel_layout_matches_f32x4_and_zero_copy_views() {
        use core::mem::{align_of, offset_of, size_of};
        assert_eq!(size_of::<Pixel>(), 16);
        assert_eq!(align_of::<Pixel>(), 4);
        assert_eq!(size_of::<Pixel>(), size_of::<[f32; 4]>());
        assert_eq!(align_of::<Pixel>(), align_of::<[f32; 4]>());
        assert_eq!(align_of::<[f32; 4]>(), align_of::<f32>());
        assert_eq!(offset_of!(Pixel, 0), 0);

        let pixels = vec![
            Pixel([0.25, 0.5, 0.75, 1.0]),
            Pixel([0.0, 0.0, 0.0, 0.0]),
            Pixel([1.0, 0.5, 0.25, 0.5]),
        ];
        let base = pixels.as_ptr() as usize;
        let floats = pixels_as_f32(&pixels);
        assert_eq!(floats.len(), 12);
        assert_eq!(floats.as_ptr() as usize, base);
        assert_eq!(floats[0].to_bits(), 0.25_f32.to_bits());
        assert_eq!(floats[11].to_bits(), 0.5_f32.to_bits());

        let chunks = pixels_as_f32x4(&pixels);
        assert_eq!(chunks.as_ptr() as usize, base);
        assert_eq!(chunks[2], [1.0, 0.5, 0.25, 0.5]);

        #[cfg(target_endian = "little")]
        {
            let bytes = pixel_le_bytes(&pixels).unwrap();
            assert_eq!(bytes.as_ptr() as usize, base);
            assert_eq!(bytes.len(), 48);
            assert_eq!(bytes[0..4], 0.25_f32.to_le_bytes());
        }

        let consumed = pixels_into_f32_vec(pixels);
        assert_eq!(consumed.as_ptr() as usize, base);
        assert_eq!(consumed.len(), 12);
        assert_eq!(consumed[3].to_bits(), 1.0_f32.to_bits());
    }

    #[test]
    fn pixel_kernels_accept_four_byte_aligned_non_sixteen_aligned_buffers() {
        let mut backing = vec![0.0_f32; 4 * 4 + 4];
        let base = backing.as_mut_ptr() as usize;
        let base_mod = base % 16;
        let float_offset = ((4 + 16 - base_mod) % 16) / 4;
        assert_eq!((base + float_offset * 4) % 16, 4);
        assert_eq!(
            (base + float_offset * 4) % core::mem::align_of::<Pixel>(),
            0
        );
        assert!(float_offset + 4 * 4 <= backing.len());
        let ptr = unsafe { backing.as_mut_ptr().add(float_offset).cast::<[f32; 4]>() };
        let input: Vec<[f32; 4]> = (0..4).map(|i| [i as f32 / 4.0, 0.25, 0.5, 1.0]).collect();
        unsafe { std::ptr::copy_nonoverlapping(input.as_ptr(), ptr, input.len()) };
        let pixels = unsafe { std::slice::from_raw_parts_mut(ptr.cast::<Pixel>(), input.len()) };
        assert_eq!(pixels.as_ptr() as usize % 16, 4);

        quantize_pixels_rgba8(pixels);
        let mut expected_quantized = input;
        scalar_quantize_rgba8_f32x4(&mut expected_quantized[..]);
        assert_f32x4_bits_eq(
            pixels_as_f32x4(pixels),
            &expected_quantized,
            "quantize_pixels_rgba8",
        );

        let mut straight = vec![0_u8; pixels.len() * 4];
        pixels_to_straight_rgba8(pixels, &mut straight);
        let mut scalar_straight = vec![0_u8; pixels.len() * 4];
        scalar_premul_f32_to_rgba8(&expected_quantized, &mut scalar_straight);
        assert_eq!(straight, scalar_straight);

        straight_rgba8_to_pixels(&straight, pixels);
        let mut expected_back = vec![[0.0_f32; 4]; expected_quantized.len()];
        scalar_rgba8_to_premul_f32(&straight, &mut expected_back);
        assert_f32x4_bits_eq(
            pixels_as_f32x4(pixels),
            &expected_back,
            "straight_rgba8_to_pixels",
        );
    }

    const SIMPLE_NATIVE_MODES: [(u32, BlendMode); 14] = [
        (BLEND_MODE_MULTIPLY, BlendMode::Multiply),
        (BLEND_MODE_SCREEN, BlendMode::Screen),
        (BLEND_MODE_OVERLAY, BlendMode::Overlay),
        (BLEND_MODE_DARKEN, BlendMode::Darken),
        (BLEND_MODE_LIGHTEN, BlendMode::Lighten),
        (BLEND_MODE_COLOR_DODGE, BlendMode::ColorDodge),
        (BLEND_MODE_COLOR_BURN, BlendMode::ColorBurn),
        (BLEND_MODE_HARD_LIGHT, BlendMode::HardLight),
        (BLEND_MODE_SOFT_LIGHT, BlendMode::SoftLight),
        (BLEND_MODE_DIFFERENCE, BlendMode::Difference),
        (BLEND_MODE_EXCLUSION, BlendMode::Exclusion),
        (BLEND_MODE_LINEAR_BURN, BlendMode::LinearBurn),
        (BLEND_MODE_LINEAR_DODGE, BlendMode::LinearDodge),
        (BLEND_MODE_PLUS_LIGHTER, BlendMode::PlusLighter),
    ];

    fn blend_test_next(state: &mut u32) -> u32 {
        *state ^= *state << 13;
        *state ^= *state >> 17;
        *state ^= *state << 5;
        *state
    }

    fn blend_test_unit(state: &mut u32) -> f32 {
        (blend_test_next(state) >> 8) as f32 / 16_777_216.0
    }

    fn blend_test_channel(state: &mut u32) -> f32 {
        blend_test_unit(state) * 4.0 - 1.5
    }

    fn blend_test_finite_pixel(state: &mut u32, index: usize) -> Pixel {
        let alpha = match index % 14 {
            0 => 0.0,
            1 => -0.0,
            2 => 1.0,
            3 => 1e-12,
            4 => 1e-10,
            5 => 1e-8,
            6 => 0.5,
            7 => -0.25,
            8 => 2.0,
            9 => f32::MIN_POSITIVE,
            10 => -f32::MIN_POSITIVE,
            11 => 0.999_999_94,
            12 => 1.000_000_1,
            _ => blend_test_unit(state),
        };
        let premul = if index % 3 == 0 { alpha } else { 1.0 };
        Pixel([
            blend_test_channel(state) * premul,
            blend_test_channel(state) * premul,
            blend_test_channel(state) * premul,
            alpha,
        ])
    }

    fn blend_test_finite_pixels(len: usize, seed: u32) -> Vec<Pixel> {
        let mut state = seed | 1;
        (0..len)
            .map(|index| blend_test_finite_pixel(&mut state, index))
            .collect()
    }

    fn blend_test_scalar(dst: &mut [Pixel], src: &[Pixel], mode: BlendMode, opacity: f32) {
        for (d, s) in dst.iter_mut().zip(src) {
            *d = over_mode(*d, s.opacity(opacity), mode);
        }
    }

    fn blend_test_scalar_masked(
        dst: &mut [Pixel],
        src: &[Pixel],
        masks: &[f32],
        mode: BlendMode,
        opacity: f32,
    ) {
        for ((d, s), &mask) in dst.iter_mut().zip(src).zip(masks) {
            *d = over_mode(*d, s.opacity(opacity * mask), mode);
        }
    }

    #[test]
    fn cpp_simd_blend_modes_match_scalar_for_tails_alpha_and_opacity() {
        let mut lengths: Vec<usize> = (1..=20).collect();
        lengths.extend([33, 64, 257, 1030, 4099]);
        for &(code, mode) in &SIMPLE_NATIVE_MODES {
            for opacity in [1.0_f32, 0.73, 0.0] {
                for &len in &lengths {
                    let seed = 0x9e37_79b9u32 ^ (len as u32).wrapping_mul(0x45d9_f3b) ^ code;
                    let src = blend_test_finite_pixels(len, seed);
                    let initial = blend_test_finite_pixels(len, seed.rotate_left(7) ^ 0x51ed_2701);
                    let mut actual = initial.clone();
                    let mut expected = initial.clone();
                    assert!(composite_pixels_over_mode(&mut actual, &src, code, opacity));
                    blend_test_scalar(&mut expected, &src, mode, opacity);
                    assert_f32x4_bits_eq(
                        pixels_as_f32x4(&actual),
                        pixels_as_f32x4(&expected),
                        &format!("unmasked mode {code} opacity {opacity} len {len}"),
                    );
                }
            }
        }
    }

    #[test]
    fn cpp_simd_masked_blend_modes_match_scalar_for_masks_and_tails() {
        let mut lengths: Vec<usize> = (1..=20).collect();
        lengths.extend([65, 257, 1030]);
        for &(code, mode) in &SIMPLE_NATIVE_MODES {
            for opacity in [1.0_f32, 0.73] {
                for &len in &lengths {
                    let seed = 0xa511_e9b3u32 ^ (len as u32).wrapping_mul(0x9e37_79b9) ^ code;
                    let src = blend_test_finite_pixels(len, seed);
                    let initial = blend_test_finite_pixels(len, seed.rotate_left(5) ^ 0x3c6e_f35f);
                    let masks: Vec<f32> = (0..len)
                        .map(|index| match index % 8 {
                            0 => 0.0,
                            1 => -0.0,
                            2 => 1.0,
                            3 => 0.25,
                            4 => 0.73,
                            5 => 1e-12,
                            6 => 2.0,
                            _ => ((index * 37) % 19) as f32 / 18.0,
                        })
                        .collect();
                    let mut actual = initial.clone();
                    let mut expected = initial.clone();
                    assert!(composite_pixels_over_mode_masked(
                        &mut actual,
                        &src,
                        &masks,
                        code,
                        opacity
                    ));
                    blend_test_scalar_masked(&mut expected, &src, &masks, mode, opacity);
                    assert_f32x4_bits_eq(
                        pixels_as_f32x4(&actual),
                        pixels_as_f32x4(&expected),
                        &format!("masked mode {code} opacity {opacity} len {len}"),
                    );
                }
            }
        }
    }

    #[test]
    fn overlay_tail_preserves_binary32_intermediate_overflow() {
        // 2 * -MAX overflows before multiplication by transparent black.
        // A wider intermediate would incorrectly turn the NaN into -MAX.
        let src = [Pixel([-0., f32::MIN, f32::MIN, 1e-11])];
        for len in 1..=8 {
            let source = src.repeat(len);
            let mut actual = vec![Pixel([f32::MIN, -0., -1., 1.]); len];
            let mut expected = actual.clone();
            blend_test_scalar(&mut expected, &source, BlendMode::Overlay, 1.);
            assert!(composite_pixels_over_mode(
                &mut actual,
                &source,
                BLEND_MODE_OVERLAY,
                1.
            ));
            assert_f32x4_bits_eq(
                pixels_as_f32x4(&actual),
                pixels_as_f32x4(&expected),
                "overlay overflow across vector and scalar tails",
            );
        }
    }

    #[test]
    fn cpp_simd_blend_modes_fall_back_to_scalar_for_nonfinite_values() {
        let specials = [
            0.0_f32,
            -0.0,
            1.0,
            -1.0,
            0.5,
            -0.5,
            f32::MAX,
            f32::MIN,
            f32::MIN_POSITIVE,
            -f32::MIN_POSITIVE,
            f32::from_bits(1),
            1e-11,
            1e-10,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NAN,
            f32::from_bits(0x7fc0_0001),
            f32::from_bits(0xffc0_1234),
            1e30,
            -1e30,
            3.5,
            -2.25,
        ];
        let mut state = 0x1357_9bdfu32;
        let mut src = Vec::new();
        let mut initial = Vec::new();
        for index in 0..96 {
            let mut pick =
                || specials[(blend_test_next(&mut state) as usize + index) % specials.len()];
            src.push(Pixel([pick(), pick(), pick(), pick()]));
            initial.push(Pixel([pick(), pick(), pick(), pick()]));
        }
        let masks: Vec<f32> = (0..src.len())
            .map(|index| match index % 5 {
                0 => 0.0,
                1 => 1.0,
                2 => 0.73,
                _ => specials[(index * 7) % specials.len()],
            })
            .collect();
        for &(code, mode) in &SIMPLE_NATIVE_MODES {
            for opacity in [1.0_f32, 0.73, f32::NAN, f32::INFINITY] {
                let mut actual = initial.clone();
                let mut expected = initial.clone();
                assert!(composite_pixels_over_mode(&mut actual, &src, code, opacity));
                blend_test_scalar(&mut expected, &src, mode, opacity);
                assert_f32x4_bits_eq(
                    pixels_as_f32x4(&actual),
                    pixels_as_f32x4(&expected),
                    &format!("nonfinite mode {code} opacity {opacity}"),
                );

                let mut actual = initial.clone();
                let mut expected = initial.clone();
                assert!(composite_pixels_over_mode_masked(
                    &mut actual,
                    &src,
                    &masks,
                    code,
                    opacity
                ));
                blend_test_scalar_masked(&mut expected, &src, &masks, mode, opacity);
                assert_f32x4_bits_eq(
                    pixels_as_f32x4(&actual),
                    pixels_as_f32x4(&expected),
                    &format!("nonfinite masked mode {code} opacity {opacity}"),
                );
            }
        }
    }

    #[test]
    fn cpp_simd_blend_mode_codes_only_cover_supported_modes() {
        for &(code, mode) in &SIMPLE_NATIVE_MODES {
            assert_eq!(blend_mode_code(mode), Some(code));
            assert_eq!(blend_mode_from_code(code), Some(mode));
        }
        assert_eq!(
            blend_mode_code(BlendMode::PlusDarker),
            Some(BLEND_MODE_LINEAR_BURN)
        );
        for mode in [
            BlendMode::Normal,
            BlendMode::Hue,
            BlendMode::Saturation,
            BlendMode::Color,
            BlendMode::Luminosity,
            BlendMode::Other,
        ] {
            assert_eq!(blend_mode_code(mode), None, "{mode:?}");
        }

        let src = blend_test_finite_pixels(8, 0x1234_5679);
        for code in [0u32, 15, 999, u32::MAX] {
            let mut dst = blend_test_finite_pixels(8, 0xabcd_ef01);
            let before = dst.clone();
            assert!(!composite_pixels_over_mode(&mut dst, &src, code, 0.73));
            assert_f32x4_bits_eq(
                pixels_as_f32x4(&dst),
                pixels_as_f32x4(&before),
                &format!("unsupported unmasked code {code}"),
            );
            let mut dst = before.clone();
            let masks = [0.0, 0.25, 1.0, 0.5, 0.0, 1.0, 0.75, 0.5];
            assert!(!composite_pixels_over_mode_masked(
                &mut dst, &src, &masks, code, 0.73
            ));
            assert_f32x4_bits_eq(
                pixels_as_f32x4(&dst),
                pixels_as_f32x4(&before),
                &format!("unsupported masked code {code}"),
            );
        }
    }

    #[test]
    fn cpp_simd_blend_modes_accept_four_byte_aligned_buffers() {
        let src = blend_test_finite_pixels(9, 0x77aa_55cc);
        for &(code, mode) in &SIMPLE_NATIVE_MODES {
            // The Win32 allocator only guarantees 8-byte alignment.
            #[repr(align(16))]
            struct Aligned([f32; 1 + 9 * 4 + 1]);
            let backing = &mut Aligned([0.0; 1 + 9 * 4 + 1]).0;
            backing[0] = 123.25;
            for (i, slot) in backing[1..1 + 9 * 4].iter_mut().enumerate() {
                *slot = (i as f32 - 17.0) / 13.0;
            }
            let suffix = backing[1 + 9 * 4];
            // SAFETY: `backing` is 4-byte aligned and holds 1 + 9 * 4 + 1
            // floats; `ptr` is offset by one f32 (still 4-byte aligned) and
            // is valid for 9 `[f32; 4]` pixels (the natural Pixel alignment).
            let pixels = unsafe {
                std::slice::from_raw_parts_mut(backing.as_mut_ptr().add(1).cast::<Pixel>(), 9)
            };
            assert_eq!(pixels.as_ptr() as usize % 16, 4);
            let mut expected = pixels.to_vec();
            blend_test_scalar(&mut expected, &src, mode, 0.73);

            composite_pixels_over_mode(pixels, &src, code, 0.73);
            assert_f32x4_bits_eq(
                pixels_as_f32x4(pixels),
                pixels_as_f32x4(&expected),
                &format!("four-byte aligned kernel mode {code}"),
            );
            assert_eq!(backing[0].to_bits(), 123.25_f32.to_bits());
            assert_eq!(backing[1 + 9 * 4].to_bits(), suffix.to_bits());
        }
    }

    #[test]
    fn cpp_simd_unorm255_conversion_matches_division_for_every_byte() {
        // Every byte 0..=255 appears in every RGB channel and representative
        // alpha lanes, covering the compensated-multiply NEON path exactly.
        let mut bytes = Vec::new();
        for value in 0..=255u8 {
            for alpha in [0u8, 1, 127, 254, 255] {
                bytes.extend_from_slice(&[value, 255 - value, value.wrapping_mul(37), alpha]);
            }
        }
        let count = bytes.len() / 4;
        let mut simd = vec![[0.0_f32; 4]; count];
        let mut scalar = vec![[0.0_f32; 4]; count];
        rgba8_to_premul_f32(&bytes, &mut simd);
        scalar_rgba8_to_premul_f32(&bytes, &mut scalar);
        for (index, (actual, expected)) in simd.iter().zip(&scalar).enumerate() {
            for channel in 0..4 {
                assert_eq!(
                    actual[channel].to_bits(),
                    expected[channel].to_bits(),
                    "pixel {index} channel {channel} byte={}",
                    bytes[index * 4 + channel]
                );
            }
        }
    }
}
