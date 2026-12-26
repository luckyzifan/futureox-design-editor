//! Hardware SIMD byte scanners & codecs (C11 NEON/AVX2/SSE2 + WASM `simd128`),
//! C++17 multi-architecture SIMD pixel/compositing/color-matrix kernels,
//! C11 hardware SHA-1/SHA-256 (ARMv8 Crypto / x86_64 SHA extensions), cross-platform `mmap` /
//! Win32 shared-memory frame slots, in-process macOS CoreText C ABI & Windows
//! DirectWrite C++17 COM glyph outline bridges, macOS libcompression LZ4 blocks,
//! and audited read-only file mapping. All `unsafe` FFI boundaries are confined
//! to this crate and verified against pure-Rust scalar reference implementations.
#![deny(unsafe_op_in_unsafe_fn)]

pub mod android_font;
pub mod apple_iosurface;
pub mod bilinear_tint_simd;
pub mod box_blur_simd;
#[cfg(not(target_arch = "wasm32"))]
pub mod cpu_features;
#[cfg(not(target_arch = "wasm32"))]
pub mod figma_gradient_simd;
pub mod float16_simd;
pub mod gpu_buffer_simd;
pub mod gpu_frame_slots;
pub mod image_mipmap_simd;
pub mod image_row_simd;
pub mod pixel_simd;
pub mod platform_shm;
pub mod png_filter_simd;
pub mod preview_q12;
pub mod scanline_simd;
pub mod sha1_hw;
pub mod sha256_hw;
pub mod spatial_simd;
pub mod surface_ops_simd;
pub mod vector_color_simd;
#[cfg(all(windows, feature = "windows-adapter"))]
pub mod windows_adapter;
#[cfg(all(windows, feature = "windows-adapter"))]
pub mod windows_pipeline;
pub mod zero_copy_surface;

pub use android_font::android_match_system_font_file;
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub use apple_iosurface::AppleIoSurfaceSlot;
pub use bilinear_tint_simd::{
    BilinearRowCoords, BilinearRowSource, apply_tint_pixels, bilinear_certified_rgba,
    bilinear_row_certified, scalar_apply_tint_pixels, scalar_bilinear_certified_rgba,
};
pub use box_blur_simd::{
    box_blur_exact_rgba_f32, box_blur_exact_rgba_flat, premultiplied_srgb8_to_f32,
    premultiplied_srgb8_to_pixels, scalar_box_blur_exact_rgba_f32,
    scalar_premultiplied_srgb8_to_f32,
};
#[cfg(not(target_arch = "wasm32"))]
pub use cpu_features::{CpuFeatures, SimdBackend};
#[cfg(not(target_arch = "wasm32"))]
pub use figma_gradient_simd::figma_gradient_dense_field;
pub use float16_simd::{decode_f16, decode_f16_into, encode_f16, encode_f16_into};
pub use gpu_buffer_simd::{
    append_strided_rows, copy_f32_bits_to_u32, diff_f32_words, diff_span_4b, extend_f32_le_bytes,
    f32_le_bytes, f32_le_slice, scalar_diff_f32_words, scalar_diff_span_4b, unorm8_to_f32_slice,
    unorm8_to_f32_vec,
};
#[cfg(any(target_os = "linux", target_os = "android"))]
pub use gpu_frame_slots::LinuxDmaBufSlot;
#[cfg(windows)]
pub use gpu_frame_slots::WinDxgiSharedSlot;
pub use gpu_frame_slots::{parse_dmabuf_fd, validate_dxgi_shm_name};
pub use image_row_simd::{
    ga8_to_rgba8, gray8_to_rgba8, rgb8_to_rgba8, rgba8_to_rgba16be, scalar_ga8_to_rgba8,
    scalar_gray8_to_rgba8, scalar_rgb8_to_rgba8, scalar_rgba8_to_rgba16be, scalar_u16be_to_native,
    u16be_to_native,
};
pub use pixel_simd::{
    blend_mode_code, color_matrix_3x3_f32x4, color_matrix_pixels_3x3, composite_over_normal_f32x4,
    composite_over_normal_masked_f32x4, composite_over_normal_opacity_f32x4,
    composite_pixels_over_mode, composite_pixels_over_mode_masked, composite_pixels_over_normal,
    composite_pixels_over_normal_masked, composite_pixels_over_normal_opacity,
    extend_pixels_le_bytes, gradient_blur_composite_f32x4, gradient_blur_composite_pixels,
    gradient_endpoint_mix_f32x4, gradient_endpoint_mix_pixels, pixel_le_bytes, pixels_as_f32,
    pixels_into_f32_vec, pixels_to_straight_rgba8, premul_f32_to_rgba8, quantize_pixels_rgba8,
    quantize_rgba8_f32x4, rgba8_to_premul_f32, scale_f32x4, scale_pixels, straight_rgba8_to_pixels,
};
#[cfg(not(target_arch = "wasm32"))]
pub use platform_shm::MappedFrameBuffer;
pub use platform_shm::{host_available_memory_bytes, host_perf_core_count, os_page_size};
pub use png_filter_simd::{
    f32_unit_exponent_bounds, png_unfilter_rows, scalar_f32_unit_exponent_bounds,
    scalar_png_unfilter_rows,
};
pub use scanline_simd::{
    advance_active_crossings_f64, box_blur_exact_alpha_line, box_blur_exact_rgba_line,
    exact_line_by_exponents, fill_opaque_solid_masked, scalar_advance_active_crossings_f64,
    scalar_box_blur_exact_line, scalar_exact_line_by_exponents, scalar_fill_opaque_solid_masked,
    scalar_shade_solid_normal_masked, shade_solid_normal_masked,
};
pub use sha1_hw::{scalar_sha1_digest, sha1_digest, sha1_hex, sha1_hw_supported};
pub use sha256_hw::{
    Sha256Stream, digest32_to_hex, sha256_digest, sha256_hex, sha256_hw_supported,
};
#[cfg(not(target_arch = "wasm32"))]
pub use sha256_hw::{legacy_sha256_digest, legacy_sha256_hex};
pub use spatial_simd::{
    morton_encode_2d_batch, scalar_aabb_intersect_soa, scalar_morton_encode_2d_batch,
    scalar_morton_encode_2d_u32, simd_aabb_intersect_soa,
};
pub use surface_ops_simd::{
    dct8x8_quantize_zigzag_f64, rgb24_block_is_flat, rgb24_fill_block,
    scalar_dct8x8_quantize_zigzag_f64, scalar_rgb24_block_is_flat, scalar_shadow_alpha_tint_row,
    scalar_surface_alpha_all_finite, shadow_alpha_tint_row, surface_alpha_all_finite,
};
pub use vector_color_simd::{
    Phase2SimdTier, affine_bounds, affine_bounds_f64, affine_transform_points,
    affine_transform_points_f64, affine_transform_points_in_place,
    affine_transform_points_in_place_f64, eval_cubic_batch_f64, phase2_simd_tier,
    premultiplied_srgb8_batch, premultiplied_srgb8_pixels, scalar_affine_bounds_f64,
    scalar_affine_transform_points_f64, scalar_eval_cubic_batch_f64,
    scalar_premultiplied_srgb8_batch, scalar_sdr_storage_encode_f32x4,
    scalar_transpose_gather_alpha, scalar_transpose_gather_rgba, scalar_transpose_scatter_alpha,
    scalar_transpose_scatter_rgba, sdr_storage_encode_f32x4, sdr_storage_encode_in_place_f32x4,
    sdr_storage_encode_pixels, transpose_gather_alpha, transpose_gather_pixels_alpha,
    transpose_gather_pixels_rgba, transpose_gather_rgba, transpose_gather_row_slices_alpha,
    transpose_gather_row_slices_rgba, transpose_scatter_alpha, transpose_scatter_pixels_alpha,
    transpose_scatter_pixels_rgba, transpose_scatter_rgba, transpose_scatter_row_slices_alpha,
    transpose_scatter_row_slices_rgba,
};

const B64_ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Scalar reference scanner for plain unescaped JSON ASCII bytes (`0x20..0x80`
/// excluding `"` and `\`). Used on `wasm32` without `simd128` and as the differential oracle in tests.
#[inline]
pub fn scalar_json_plain_ascii_prefix(bytes: &[u8]) -> usize {
    bytes
        .iter()
        .position(|b| *b < 0x20 || *b >= 0x80 || matches!(*b, b'"' | b'\\'))
        .unwrap_or(bytes.len())
}

/// Scalar reference scanner for leading JSON whitespace (` `, `\t`, `\n`, `\r`).
#[inline]
pub fn scalar_json_whitespace_prefix(bytes: &[u8]) -> usize {
    bytes
        .iter()
        .position(|b| !matches!(*b, b' ' | b'\t' | b'\n' | b'\r'))
        .unwrap_or(bytes.len())
}

#[inline]
fn scalar_base64_sextet(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// Scalar reference validator for canonical padded Base64 strings.
pub fn scalar_canonical_base64_decoded_len(bytes: &[u8]) -> Option<usize> {
    let len = bytes.len();
    if len < 4 || len % 4 != 0 {
        return None;
    }
    let pad = if bytes[len - 1] == b'=' {
        if bytes[len - 2] == b'=' { 2 } else { 1 }
    } else {
        0
    };
    let body = len - pad;
    for &b in &bytes[..body] {
        scalar_base64_sextet(b)?;
    }
    if pad == 1 && (scalar_base64_sextet(bytes[len - 2])? & 0b11) != 0 {
        return None;
    }
    if pad == 2 && (scalar_base64_sextet(bytes[len - 3])? & 0b1111) != 0 {
        return None;
    }
    Some((len / 4) * 3 - pad)
}

/// Scalar reference canonical Base64 decoder into `dst`.
pub fn scalar_canonical_base64_decode_slice(src: &[u8], dst: &mut [u8]) -> Option<usize> {
    let len = src.len();
    if len < 4 || len % 4 != 0 {
        return None;
    }
    let pad = if src[len - 1] == b'=' {
        if src[len - 2] == b'=' { 2 } else { 1 }
    } else {
        0
    };
    let expected = (len / 4) * 3 - pad;
    if dst.len() < expected {
        return None;
    }
    let full_end = if pad > 0 { len - 4 } else { len };
    let mut i = 0;
    let mut out = 0;
    while i < full_end {
        let s0 = u32::from(scalar_base64_sextet(src[i])?);
        let s1 = u32::from(scalar_base64_sextet(src[i + 1])?);
        let s2 = u32::from(scalar_base64_sextet(src[i + 2])?);
        let s3 = u32::from(scalar_base64_sextet(src[i + 3])?);
        let acc = (s0 << 18) | (s1 << 12) | (s2 << 6) | s3;
        dst[out] = (acc >> 16) as u8;
        dst[out + 1] = (acc >> 8) as u8;
        dst[out + 2] = acc as u8;
        i += 4;
        out += 3;
    }
    if pad == 1 {
        let s0 = u32::from(scalar_base64_sextet(src[i])?);
        let s1 = u32::from(scalar_base64_sextet(src[i + 1])?);
        let s2 = u32::from(scalar_base64_sextet(src[i + 2])?);
        if (s2 & 0b11) != 0 {
            return None;
        }
        let acc = (s0 << 18) | (s1 << 12) | (s2 << 6);
        dst[out] = (acc >> 16) as u8;
        dst[out + 1] = (acc >> 8) as u8;
        out += 2;
    } else if pad == 2 {
        let s0 = u32::from(scalar_base64_sextet(src[i])?);
        let s1 = u32::from(scalar_base64_sextet(src[i + 1])?);
        if (s1 & 0b1111) != 0 {
            return None;
        }
        let acc = (s0 << 18) | (s1 << 12);
        dst[out] = (acc >> 16) as u8;
        out += 1;
    }
    Some(out)
}

/// Exact encoded byte length of `input_len` raw bytes in standard padded Base64.
#[inline]
pub const fn base64_encoded_len(input_len: usize) -> Option<usize> {
    match input_len.checked_add(2) {
        Some(n) => (n / 3).checked_mul(4),
        None => None,
    }
}

/// Scalar reference standard padded Base64 encoder into `dst`.
pub fn scalar_base64_encode_slice(src: &[u8], dst: &mut [u8]) -> Option<usize> {
    let needed = base64_encoded_len(src.len())?;
    if dst.len() < needed {
        return None;
    }
    let mut i = 0;
    let mut out = 0;
    while i + 3 <= src.len() {
        let acc = (u32::from(src[i]) << 16) | (u32::from(src[i + 1]) << 8) | u32::from(src[i + 2]);
        dst[out] = B64_ALPHABET[((acc >> 18) & 0x3F) as usize];
        dst[out + 1] = B64_ALPHABET[((acc >> 12) & 0x3F) as usize];
        dst[out + 2] = B64_ALPHABET[((acc >> 6) & 0x3F) as usize];
        dst[out + 3] = B64_ALPHABET[(acc & 0x3F) as usize];
        i += 3;
        out += 4;
    }
    let rem = src.len() - i;
    if rem == 1 {
        let b0 = usize::from(src[i]);
        dst[out] = B64_ALPHABET[b0 >> 2];
        dst[out + 1] = B64_ALPHABET[(b0 & 0x03) << 4];
        dst[out + 2] = b'=';
        dst[out + 3] = b'=';
        out += 4;
    } else if rem == 2 {
        let b0 = usize::from(src[i]);
        let b1 = usize::from(src[i + 1]);
        dst[out] = B64_ALPHABET[b0 >> 2];
        dst[out + 1] = B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
        dst[out + 2] = B64_ALPHABET[(b1 & 0x0F) << 2];
        dst[out + 3] = b'=';
        out += 4;
    }
    Some(out)
}

/// Scalar reference RGBA8 all-opaque detector (`rgba.len() % 4 == 0` and every alpha == `0xFF`).
#[inline]
pub fn scalar_rgba8_is_fully_opaque(rgba: &[u8]) -> bool {
    rgba.len() % 4 == 0 && rgba.chunks_exact(4).all(|px| px[3] == 0xFF)
}

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_simd_json_plain_ascii_prefix(buf: *const u8, len: usize) -> usize;
    fn futureox_simd_json_whitespace_prefix(buf: *const u8, len: usize) -> usize;
    fn futureox_simd_base64_decoded_len(buf: *const u8, len: usize) -> i64;
    fn futureox_simd_base64_decode(
        src: *const u8,
        src_len: usize,
        dst: *mut u8,
        dst_cap: usize,
    ) -> i64;
    fn futureox_simd_base64_encode(src: *const u8, src_len: usize, dst: *mut u8) -> usize;
    fn futureox_simd_rgba8_is_fully_opaque(rgba: *const u8, byte_len: usize) -> i32;
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod wasm_simd {
    use core::arch::wasm32::{
        u8x16, u8x16_add, u8x16_bitmask, u8x16_eq, u8x16_ge, u8x16_le, u8x16_lt, u8x16_splat,
        u8x16_sub_sat, u8x16_swizzle, u32x4_all_true, u32x4_eq, u32x4_splat, v128_and,
        v128_any_true, v128_load, v128_or, v128_store,
    };

    // Deterministic 16-byte stack scratch for WASM `v128_load`/`v128_store`
    // roundtrips instead of relying on compiler-chosen `[u8; 16]` alignment.
    #[repr(align(16))]
    struct Align16Bytes([u8; 16]);

    const _: () = {
        assert!(core::mem::size_of::<Align16Bytes>() == 16);
        assert!(core::mem::align_of::<Align16Bytes>() == 16);
    };

    #[inline]
    pub fn json_plain_ascii_prefix(bytes: &[u8]) -> usize {
        let len = bytes.len();
        let mut i = 0;
        let v_min = u8x16_splat(0x20);
        let v_max = u8x16_splat(0x80);
        let v_quote = u8x16_splat(b'"');
        let v_slash = u8x16_splat(b'\\');
        while i + 16 <= len {
            // SAFETY: `i + 16 <= len` guarantees 16 readable bytes in `bytes`.
            let chunk = unsafe { v128_load(bytes.as_ptr().add(i).cast()) };
            let bad = v128_or(
                v128_or(u8x16_lt(chunk, v_min), u8x16_ge(chunk, v_max)),
                v128_or(u8x16_eq(chunk, v_quote), u8x16_eq(chunk, v_slash)),
            );
            if v128_any_true(bad) {
                break;
            }
            i += 16;
        }
        i + super::scalar_json_plain_ascii_prefix(&bytes[i..])
    }

    #[inline]
    pub fn canonical_base64_decoded_len(bytes: &[u8]) -> Option<usize> {
        let len = bytes.len();
        if len < 4 || len % 4 != 0 {
            return None;
        }
        let pad = if bytes[len - 1] == b'=' {
            if bytes[len - 2] == b'=' { 2 } else { 1 }
        } else {
            0
        };
        let body = len - pad;
        let mut i = 0;
        let c_upper_a = u8x16_splat(b'A');
        let c_upper_z = u8x16_splat(b'Z');
        let c_lower_a = u8x16_splat(b'a');
        let c_lower_z = u8x16_splat(b'z');
        let c_digit_0 = u8x16_splat(b'0');
        let c_digit_9 = u8x16_splat(b'9');
        let c_plus = u8x16_splat(b'+');
        let c_slash = u8x16_splat(b'/');
        while i + 16 <= body {
            // SAFETY: `i + 16 <= body <= len` guarantees 16 readable bytes.
            let v = unsafe { v128_load(bytes.as_ptr().add(i).cast()) };
            let ok_upper = v128_and(u8x16_ge(v, c_upper_a), u8x16_le(v, c_upper_z));
            let ok_lower = v128_and(u8x16_ge(v, c_lower_a), u8x16_le(v, c_lower_z));
            let ok_digit = v128_and(u8x16_ge(v, c_digit_0), u8x16_le(v, c_digit_9));
            let ok_sym = v128_or(u8x16_eq(v, c_plus), u8x16_eq(v, c_slash));
            let ok = v128_or(v128_or(ok_upper, ok_lower), v128_or(ok_digit, ok_sym));
            if u8x16_bitmask(ok) != 0xFFFF {
                return None;
            }
            i += 16;
        }
        for &b in &bytes[i..body] {
            super::scalar_base64_sextet(b)?;
        }
        if pad == 1 && (super::scalar_base64_sextet(bytes[len - 2])? & 0b11) != 0 {
            return None;
        }
        if pad == 2 && (super::scalar_base64_sextet(bytes[len - 3])? & 0b1111) != 0 {
            return None;
        }
        Some((len / 4) * 3 - pad)
    }

    #[inline]
    pub fn canonical_base64_decode_slice(src: &[u8], dst: &mut [u8]) -> Option<usize> {
        let len = src.len();
        if len < 4 || len % 4 != 0 {
            return None;
        }
        let pad = if src[len - 1] == b'=' {
            if src[len - 2] == b'=' { 2 } else { 1 }
        } else {
            0
        };
        let expected = (len / 4) * 3 - pad;
        if dst.len() < expected {
            return None;
        }
        let full_end = if pad > 0 { len - 4 } else { len };
        let mut i = 0;
        let mut out = 0;
        let c_upper_a = u8x16_splat(b'A');
        let c_upper_z = u8x16_splat(b'Z');
        let c_lower_a = u8x16_splat(b'a');
        let c_lower_z = u8x16_splat(b'z');
        let c_digit_0 = u8x16_splat(b'0');
        let c_digit_9 = u8x16_splat(b'9');
        let c_plus = u8x16_splat(b'+');
        let c_slash = u8x16_splat(b'/');
        let off_up = u8x16_splat(191); // 256 - 65
        let off_lo = u8x16_splat(185); // 256 - 71
        let off_di = u8x16_splat(4);
        let off_pl = u8x16_splat(19);
        let off_sl = u8x16_splat(16);
        let mut s = Align16Bytes([0_u8; 16]);
        while i + 16 <= full_end {
            // SAFETY: `i + 16 <= full_end <= len` guarantees 16 readable bytes.
            let v = unsafe { v128_load(src.as_ptr().add(i).cast()) };
            let m_up = v128_and(u8x16_ge(v, c_upper_a), u8x16_le(v, c_upper_z));
            let m_lo = v128_and(u8x16_ge(v, c_lower_a), u8x16_le(v, c_lower_z));
            let m_di = v128_and(u8x16_ge(v, c_digit_0), u8x16_le(v, c_digit_9));
            let m_pl = u8x16_eq(v, c_plus);
            let m_sl = u8x16_eq(v, c_slash);
            let ok = v128_or(v128_or(m_up, m_lo), v128_or(m_di, v128_or(m_pl, m_sl)));
            if u8x16_bitmask(ok) != 0xFFFF {
                return None;
            }
            let delta = v128_or(
                v128_or(v128_and(m_up, off_up), v128_and(m_lo, off_lo)),
                v128_or(
                    v128_and(m_di, off_di),
                    v128_or(v128_and(m_pl, off_pl), v128_and(m_sl, off_sl)),
                ),
            );
            // SAFETY: `s.0` is a 16-byte aligned 16-byte stack array.
            unsafe { v128_store(s.0.as_mut_ptr().cast(), u8x16_add(v, delta)) };
            for q in (0..16).step_by(4) {
                let acc = (u32::from(s.0[q]) << 18)
                    | (u32::from(s.0[q + 1]) << 12)
                    | (u32::from(s.0[q + 2]) << 6)
                    | u32::from(s.0[q + 3]);
                dst[out] = (acc >> 16) as u8;
                dst[out + 1] = (acc >> 8) as u8;
                dst[out + 2] = acc as u8;
                out += 3;
            }
            i += 16;
        }
        if i < len {
            let tail = super::scalar_canonical_base64_decode_slice(&src[i..], &mut dst[out..])?;
            out += tail;
        }
        Some(out)
    }

    #[inline]
    pub fn base64_encode_slice(src: &[u8], dst: &mut [u8]) -> Option<usize> {
        let needed = super::base64_encoded_len(src.len())?;
        if dst.len() < needed {
            return None;
        }
        let mut i = 0;
        let mut out = 0;
        let lut_offset = u8x16(
            71, 252, 252, 252, 252, 252, 252, 252, 252, 252, 252, 237, 240, 65, 0, 0,
        );
        let c_51 = u8x16_splat(51);
        let c_26 = u8x16_splat(26);
        let c_13 = u8x16_splat(13);
        let mut sextets = Align16Bytes([0_u8; 16]);
        while i + 12 <= src.len() {
            for (k, q) in [(0, 0), (3, 4), (6, 8), (9, 12)] {
                let b0 = src[i + k];
                let b1 = src[i + k + 1];
                let b2 = src[i + k + 2];
                sextets.0[q] = b0 >> 2;
                sextets.0[q + 1] = ((b0 & 0x03) << 4) | (b1 >> 4);
                sextets.0[q + 2] = ((b1 & 0x0F) << 2) | (b2 >> 6);
                sextets.0[q + 3] = b2 & 0x3F;
            }
            // SAFETY: `sextets.0` is a 16-byte aligned 16-byte stack array and
            // `out + 16 <= needed <= dst.len()`.
            unsafe {
                let s = v128_load(sextets.0.as_ptr().cast());
                let idx = u8x16_add(u8x16_sub_sat(s, c_51), v128_and(u8x16_lt(s, c_26), c_13));
                let ascii = u8x16_add(s, u8x16_swizzle(lut_offset, idx));
                v128_store(dst.as_mut_ptr().add(out).cast(), ascii);
            }
            i += 12;
            out += 16;
        }
        if i < src.len() {
            out += super::scalar_base64_encode_slice(&src[i..], &mut dst[out..])?;
        }
        Some(out)
    }

    #[inline]
    pub fn rgba8_is_fully_opaque(rgba: &[u8]) -> bool {
        if rgba.len() % 4 != 0 {
            return false;
        }
        let mut i = 0;
        // WASM is strictly little-endian, so RGBA `[R, G, B, A]` places `A` in `0xFF00_0000`.
        let alpha_mask = u32x4_splat(0xFF00_0000);
        while i + 16 <= rgba.len() {
            // SAFETY: `i + 16 <= rgba.len()`.
            let v = unsafe { v128_load(rgba.as_ptr().add(i).cast()) };
            if !u32x4_all_true(u32x4_eq(v128_and(v, alpha_mask), alpha_mask)) {
                return false;
            }
            i += 16;
        }
        super::scalar_rgba8_is_fully_opaque(&rgba[i..])
    }
}

/// Returns the length of the leading plain JSON ASCII run (`0x20..0x80` without
/// `"` or `\`). Accelerated by 64/16-byte NEON, AVX2/SSE2 SIMD on native hosts
/// and `v128` SIMD on `wasm32 +simd128`.
#[inline]
pub fn json_plain_ascii_prefix(bytes: &[u8]) -> usize {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if bytes.len() >= 16 {
            // SAFETY: `bytes.as_ptr()` is valid for `bytes.len()` reads and the C
            // function does not retain the pointer or read past `len`.
            let count =
                unsafe { futureox_simd_json_plain_ascii_prefix(bytes.as_ptr(), bytes.len()) };
            return count.min(bytes.len());
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if bytes.len() >= 16 {
            return wasm_simd::json_plain_ascii_prefix(bytes);
        }
    }
    scalar_json_plain_ascii_prefix(bytes)
}

/// Returns the length of the leading JSON whitespace run (` `, `\t`, `\n`, `\r`).
/// Accelerated by native C11 NEON/AVX2/SSE2 loops with a scalar oracle fallback.
#[inline]
pub fn json_whitespace_prefix(bytes: &[u8]) -> usize {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if bytes.len() >= 16 {
            // Most calls see a token or a single separator in a large
            // buffer. Keep both cases inline even when the buffer is long.
            if !matches!(bytes[0], b' ' | b'\t' | b'\n' | b'\r') {
                return 0;
            }
            if !matches!(bytes[1], b' ' | b'\t' | b'\n' | b'\r') {
                return 1;
            }
            // SAFETY: `bytes.as_ptr()` is valid for `bytes.len()` reads and the C
            // function does not retain the pointer or read past `len`.
            let count =
                unsafe { futureox_simd_json_whitespace_prefix(bytes.as_ptr(), bytes.len()) };
            return count.min(bytes.len());
        }
    }
    scalar_json_whitespace_prefix(bytes)
}

/// Validates canonical Base64 bytes (including non-zero pad bit rejection) and
/// returns the exact decoded byte length.
#[inline]
pub fn canonical_base64_decoded_len(bytes: &[u8]) -> Option<usize> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if bytes.len() >= 16 {
            // SAFETY: `bytes.as_ptr()` is valid for `bytes.len()` reads.
            let decoded = unsafe { futureox_simd_base64_decoded_len(bytes.as_ptr(), bytes.len()) };
            return usize::try_from(decoded).ok();
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if bytes.len() >= 16 {
            return wasm_simd::canonical_base64_decoded_len(bytes);
        }
    }
    scalar_canonical_base64_decoded_len(bytes)
}

/// Single-pass SIMD canonical padded Base64 decoder into `dst`.
/// Rejects invalid characters, non-canonical trailing pad bits, and short destination slices.
#[inline]
pub fn canonical_base64_decode_slice(src: &[u8], dst: &mut [u8]) -> Option<usize> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if src.len() >= 16 {
            // SAFETY: `src` is valid for `src.len()` reads and `dst` for `dst.len()` writes.
            let written = unsafe {
                futureox_simd_base64_decode(src.as_ptr(), src.len(), dst.as_mut_ptr(), dst.len())
            };
            return usize::try_from(written).ok();
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if src.len() >= 16 {
            return wasm_simd::canonical_base64_decode_slice(src, dst);
        }
    }
    scalar_canonical_base64_decode_slice(src, dst)
}

/// Appends canonical padded Base64 decoding to `dst`, filling spare capacity
/// directly instead of zero-initializing the destination first. On failure
/// `dst` is left unchanged.
pub fn canonical_base64_decode_append(src: &[u8], dst: &mut Vec<u8>) -> Option<usize> {
    let len = src.len();
    if len < 4 || len % 4 != 0 {
        return None;
    }
    let pad = if src[len - 1] == b'=' {
        if src[len - 2] == b'=' { 2 } else { 1 }
    } else {
        0
    };
    let expected = (len / 4) * 3 - pad;
    let base = dst.len();
    let target = base.checked_add(expected)?;
    dst.try_reserve(expected).ok()?;
    #[cfg(not(target_arch = "wasm32"))]
    {
        if len >= 16 {
            // SAFETY: `src` has `len` readable bytes; `dst` has at least
            // `expected` spare bytes at `base`. The C decoder writes at most
            // `expected` bytes and the length is published only after it
            // reports a complete canonical decode.
            let written = unsafe {
                futureox_simd_base64_decode(src.as_ptr(), len, dst.as_mut_ptr().add(base), expected)
            };
            if usize::try_from(written).ok() != Some(expected) {
                return None;
            }
            unsafe {
                dst.set_len(target);
            }
            return Some(expected);
        }
    }
    dst.resize(target, 0);
    match canonical_base64_decode_slice(src, &mut dst[base..]) {
        Some(written) if written == expected => Some(written),
        _ => {
            dst.truncate(base);
            None
        }
    }
}

/// Allocates and decodes canonical padded Base64 in a single SIMD pass.
pub fn canonical_base64_decode(src: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    canonical_base64_decode_append(src, &mut out)?;
    Some(out)
}

/// SIMD standard padded Base64 encoder into `dst`.
#[inline]
pub fn base64_encode_slice(src: &[u8], dst: &mut [u8]) -> Option<usize> {
    let needed = base64_encoded_len(src.len())?;
    if dst.len() < needed {
        return None;
    }
    if src.is_empty() {
        return Some(0);
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if src.len() >= 24 {
            // SAFETY: `src` has `src.len()` readable bytes and `dst` has at least `needed` writable bytes.
            let written =
                unsafe { futureox_simd_base64_encode(src.as_ptr(), src.len(), dst.as_mut_ptr()) };
            debug_assert_eq!(written, needed);
            return Some(written);
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if src.len() >= 12 {
            return wasm_simd::base64_encode_slice(src, dst);
        }
    }
    scalar_base64_encode_slice(src, dst)
}

/// Appends standard padded Base64 for `src` to `dst`, filling spare capacity
/// directly on native SIMD lengths. On failure `dst` is left unchanged.
pub fn base64_encode_append(src: &[u8], dst: &mut Vec<u8>) -> Option<usize> {
    let needed = base64_encoded_len(src.len())?;
    if needed == 0 {
        return Some(0);
    }
    let base = dst.len();
    let target = base.checked_add(needed)?;
    dst.try_reserve(needed).ok()?;
    #[cfg(not(target_arch = "wasm32"))]
    {
        if src.len() >= 24 {
            // SAFETY: `src` has `src.len()` readable bytes and `dst` has at
            // least `needed` spare bytes at `base`. The C encoder writes
            // exactly `needed` bytes and reports that count before `set_len`.
            let written = unsafe {
                futureox_simd_base64_encode(src.as_ptr(), src.len(), dst.as_mut_ptr().add(base))
            };
            if written != needed {
                return None;
            }
            unsafe {
                dst.set_len(target);
            }
            return Some(needed);
        }
    }
    dst.resize(target, 0);
    match base64_encode_slice(src, &mut dst[base..]) {
        Some(written) if written == needed => Some(written),
        _ => {
            dst.truncate(base);
            None
        }
    }
}

/// Allocates and encodes `src` as standard padded Base64 using hardware SIMD.
pub fn base64_encode(src: &[u8]) -> String {
    let mut out = Vec::new();
    base64_encode_append(src, &mut out).expect("exact preallocated Base64 buffer");
    debug_assert!(out.is_ascii());
    // SAFETY: both encoder paths emit only the standard Base64 alphabet and
    // '=' (7-bit ASCII); `debug_assert!` verifies this in checked builds.
    unsafe { String::from_utf8_unchecked(out) }
}

/// Returns `true` iff `rgba.len() % 4 == 0` and every pixel's alpha channel is `0xFF`.
/// Accelerated by 64-byte NEON `vld4q_u8`, 32-byte AVX2, 16-byte SSE2, and WASM `simd128`.
#[inline]
pub fn rgba8_is_fully_opaque(rgba: &[u8]) -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if rgba.len() >= 16 {
            // SAFETY: `rgba` is valid for `rgba.len()` reads.
            return unsafe { futureox_simd_rgba8_is_fully_opaque(rgba.as_ptr(), rgba.len()) != 0 };
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if rgba.len() >= 16 {
            return wasm_simd::rgba8_is_fully_opaque(rgba);
        }
    }
    scalar_rgba8_is_fully_opaque(rgba)
}

#[cfg(not(target_arch = "wasm32"))]
pub use readonly_mmap::ReadOnlyMapping;

#[cfg(not(target_arch = "wasm32"))]
mod readonly_mmap {
    //! Audited read-only file mapping backed by the C11 bridge in
    //! `csrc/platform_shm.c`; callers receive an immutable byte slice and never
    //! see a raw pointer.
    use std::{ffi::c_void, io, path::Path, ptr::NonNull};

    unsafe extern "C" {
        #[cfg(windows)]
        fn futureox_readonly_map_handle(os_file_handle: isize, length: usize) -> *mut c_void;
        #[cfg(not(windows))]
        fn futureox_readonly_map_fd(fd: i32, length: usize) -> *mut c_void;
        fn futureox_readonly_unmap(addr: *mut c_void, length: usize);
    }

    /// A read-only memory mapping of a regular file.
    ///
    /// Safety contract (enforced by the resource publisher, not by this type):
    /// the mapped file is app-owned, installed by atomic rename, and never
    /// truncated or rewritten in place while a process may hold it. A
    /// replacement build publishes a new inode; existing mappings keep the old
    /// one. Violating that contract (in-place truncation) can raise SIGBUS.
    pub struct ReadOnlyMapping {
        base: NonNull<c_void>,
        len: usize,
    }

    // SAFETY: The mapping is immutable and owned until `Drop`; pages may be
    // shared across threads for reads only.
    unsafe impl Send for ReadOnlyMapping {}
    unsafe impl Sync for ReadOnlyMapping {}

    impl ReadOnlyMapping {
        /// Map a published immutable asset of the expected size. Only an
        /// absent path permits the caller to search the next resource location.
        pub fn open(path: &Path, expected_bytes: u64) -> io::Result<Option<Self>> {
            let invalid = || io::Error::from(io::ErrorKind::InvalidData);
            let metadata = match path.symlink_metadata() {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
                Err(error) => return Err(error),
            };
            if !metadata.is_file() || metadata.len() != expected_bytes {
                return Err(invalid());
            }
            let file = std::fs::File::open(path)?;
            let metadata = file.metadata()?;
            if !metadata.is_file() || metadata.len() != expected_bytes {
                return Err(invalid());
            }
            let len = usize::try_from(expected_bytes).map_err(|_| invalid())?;
            #[cfg(unix)]
            let raw = {
                use std::os::fd::AsRawFd as _;
                // SAFETY: `file` stays open for the mapping call; the mapping
                // owns its own reference to the underlying vnode while alive.
                unsafe { futureox_readonly_map_fd(file.as_raw_fd(), len) }
            };
            #[cfg(windows)]
            let raw = {
                use std::os::windows::io::AsRawHandle as _;
                // SAFETY: `file` stays open for the mapping call; the view owns
                // its own section reference while alive.
                unsafe { futureox_readonly_map_handle(file.as_raw_handle() as isize, len) }
            };
            let base = NonNull::new(raw).ok_or_else(io::Error::last_os_error)?;
            Ok(Some(Self { base, len }))
        }

        pub fn bytes(&self) -> &[u8] {
            // SAFETY: `self.base` is a live read-only mapping of `self.len` bytes.
            unsafe { std::slice::from_raw_parts(self.base.as_ptr().cast::<u8>(), self.len) }
        }
    }

    impl Drop for ReadOnlyMapping {
        fn drop(&mut self) {
            // SAFETY: `self.base` was returned by `futureox_readonly_map_*`.
            unsafe {
                futureox_readonly_unmap(self.base.as_ptr(), self.len);
            }
        }
    }
}

/// Raw LZ4 block compression through macOS libcompression (the same SDK call
/// the renderer's raw-block decoder pairs with). Returns the compressed size
/// only when the result fits strictly inside `destination`; incompressible
/// input stays inline. Confining the FFI here keeps the kernel binary crates
/// `#![forbid(unsafe_code)]`.
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn macos_lz4raw_compress(bytes: &[u8], destination: &mut [u8]) -> Option<usize> {
    const LZ4_RAW: u32 = 0x101;
    #[link(name = "compression")]
    unsafe extern "C" {
        fn compression_encode_buffer(
            destination: *mut u8,
            destination_bytes: usize,
            source: *const u8,
            source_bytes: usize,
            scratch: *mut std::ffi::c_void,
            algorithm: u32,
        ) -> usize;
    }
    // Both buffers are live and disjoint. The SDK bounds all writes by the
    // supplied destination length; null scratch requests framework storage.
    let size = unsafe {
        compression_encode_buffer(
            destination.as_mut_ptr(),
            destination.len(),
            bytes.as_ptr(),
            bytes.len(),
            std::ptr::null_mut(),
            LZ4_RAW,
        )
    };
    (size > 0 && size < destination.len()).then_some(size)
}

/// Raw LZ4 block compression with the four-byte little-endian original length
/// prefix used by `lz4_flex::compress_prepend_size`. Returns `None` when the
/// input is too large for the prefix or the destination cannot hold the block;
/// callers then keep the portable `lz4_flex` writer.
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn macos_lz4raw_compress_prepend_size(bytes: &[u8], destination: &mut [u8]) -> Option<usize> {
    let original_len = u32::try_from(bytes.len()).ok()?;
    if destination.len() <= 4 {
        return None;
    }
    let written = macos_lz4raw_compress(bytes, &mut destination[4..])?;
    destination[..4].copy_from_slice(&original_len.to_le_bytes());
    Some(written + 4)
}

/// Normalized glyph outline segment in Y-up font design units.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum OutlineSegment {
    Move(f32, f32),
    Line(f32, f32),
    Quad(f32, f32, f32, f32),
    Cubic(f32, f32, f32, f32, f32, f32),
    Close,
}

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows"))]
mod outline_abi {
    use super::OutlineSegment;
    use std::cell::RefCell;

    pub const MAX_CMDS: usize = 4096;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct RawOutlineCmd {
        pub opcode: u8,
        pub _pad: [u8; 3],
        pub coords: [f32; 6],
    }

    // Mirrors the C11/C++17 static assertions in `csrc/abi_layout.h`.
    const _: () = {
        assert!(core::mem::size_of::<RawOutlineCmd>() == 28);
        assert!(core::mem::align_of::<RawOutlineCmd>() == 4);
        assert!(core::mem::offset_of!(RawOutlineCmd, opcode) == 0);
        assert!(core::mem::offset_of!(RawOutlineCmd, _pad) == 1);
        assert!(core::mem::offset_of!(RawOutlineCmd, coords) == 4);
    };

    // Reuse one per-thread 114 KiB scratch buffer instead of heap-allocating
    // and zeroing 4,096 commands on every glyph outline lookup.
    thread_local! {
        static OUTLINE_SCRATCH: RefCell<Vec<RawOutlineCmd>> = const { RefCell::new(Vec::new()) };
    }

    fn decode_raw_outline(
        raw: &[RawOutlineCmd],
        count: i32,
        advance: f64,
    ) -> Option<(Vec<OutlineSegment>, f64)> {
        if count <= 0 || (count as usize) > MAX_CMDS {
            return None;
        }
        if !advance.is_finite() || !(0.0..65536.0).contains(&advance) {
            return None;
        }
        let mut segments = Vec::with_capacity(count as usize);
        for item in &raw[..(count as usize)] {
            let c = item.coords;
            let seg = match item.opcode {
                0 if c[0].is_finite() && c[1].is_finite() => OutlineSegment::Move(c[0], c[1]),
                1 if c[0].is_finite() && c[1].is_finite() => OutlineSegment::Line(c[0], c[1]),
                2 if c[..4].iter().all(|v| v.is_finite()) => {
                    OutlineSegment::Quad(c[0], c[1], c[2], c[3])
                }
                3 if c.iter().all(|v| v.is_finite()) => {
                    OutlineSegment::Cubic(c[0], c[1], c[2], c[3], c[4], c[5])
                }
                4 => OutlineSegment::Close,
                _ => return None,
            };
            segments.push(seg);
        }
        Some((segments, advance))
    }

    pub fn with_scratch(
        fill: impl FnOnce(*mut RawOutlineCmd, usize, &mut f64) -> i32,
    ) -> Option<(Vec<OutlineSegment>, f64)> {
        OUTLINE_SCRATCH.with(|cell| {
            let mut raw = cell.borrow_mut();
            if raw.len() < MAX_CMDS {
                raw.resize(MAX_CMDS, RawOutlineCmd::default());
            }
            let mut advance = 0.0_f64;
            let count = fill(raw.as_mut_ptr(), MAX_CMDS, &mut advance);
            decode_raw_outline(&raw, count, advance)
        })
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
mod macos_coretext {
    use super::OutlineSegment;
    use super::outline_abi::{RawOutlineCmd, with_scratch};
    use std::ffi::{CString, c_char};
    use std::path::PathBuf;

    unsafe extern "C" {
        fn futureox_macos_match_system_font(
            name_utf8: *const c_char,
            out_path: *mut c_char,
            out_path_cap: usize,
        ) -> usize;
        fn futureox_macos_pingfang_available() -> i32;
        fn futureox_macos_pingfang_outline(
            display: i32,
            glyph: u16,
            expected_units: i32,
            out_cmds: *mut RawOutlineCmd,
            capacity: usize,
            out_advance: *mut f64,
        ) -> i32;
        fn futureox_macos_system_font_outline(
            postscript: *const c_char,
            optical_size: f64,
            glyph: u16,
            expected_units: i32,
            out_cmds: *mut RawOutlineCmd,
            capacity: usize,
            out_advance: *mut f64,
        ) -> i32;
    }

    pub fn available() -> bool {
        // SAFETY: Thread-safe `pthread_once` CoreText probe with no pointer arguments.
        unsafe { futureox_macos_pingfang_available() != 0 }
    }

    pub fn match_system_font_file(name: &str) -> Option<PathBuf> {
        if name.is_empty() || name.len() >= 128 {
            return None;
        }
        let c_name = CString::new(name).ok()?;
        let mut buffer = [0_u8; 1024];
        // SAFETY: `c_name` is NUL-terminated, `buffer` has 1024 writable bytes,
        // and CoreText copies a NUL-terminated absolute path or returns 0.
        let written = unsafe {
            futureox_macos_match_system_font(
                c_name.as_ptr(),
                buffer.as_mut_ptr().cast::<c_char>(),
                buffer.len(),
            )
        };
        if written == 0 || written >= buffer.len() {
            return None;
        }
        let path = PathBuf::from(std::str::from_utf8(&buffer[..written]).ok()?);
        path.is_absolute().then_some(path)
    }

    pub fn outline(
        display: bool,
        glyph: u16,
        expected_units: i32,
    ) -> Option<(Vec<OutlineSegment>, f64)> {
        with_scratch(|ptr, cap, advance| {
            // SAFETY: `ptr` points to `cap == MAX_CMDS` writable elements and `advance` is valid.
            unsafe {
                futureox_macos_pingfang_outline(
                    i32::from(display),
                    glyph,
                    expected_units,
                    ptr,
                    cap,
                    advance,
                )
            }
        })
    }

    pub fn system_font_outline(
        postscript: &str,
        optical_size: f64,
        glyph: u16,
        expected_units: i32,
    ) -> Option<(Vec<OutlineSegment>, f64)> {
        if postscript.is_empty()
            || postscript.len() >= 128
            || !optical_size.is_finite()
            || !(0.5..4096.0).contains(&optical_size)
        {
            return None;
        }
        let c_name = CString::new(postscript).ok()?;
        with_scratch(|ptr, cap, advance| {
            // SAFETY: `c_name` is a NUL-terminated UTF-8 string, `ptr` has `cap` elements, and `advance` is valid.
            unsafe {
                futureox_macos_system_font_outline(
                    c_name.as_ptr(),
                    optical_size,
                    glyph,
                    expected_units,
                    ptr,
                    cap,
                    advance,
                )
            }
        })
    }
}

#[cfg(target_os = "windows")]
mod windows_dwrite {
    use super::OutlineSegment;
    use super::outline_abi::{RawOutlineCmd, with_scratch};
    use std::ffi::{CString, c_char};
    use std::path::PathBuf;

    unsafe extern "C" {
        fn futureox_windows_match_system_font(
            name_utf8: *const c_char,
            out_path: *mut c_char,
            out_path_cap: usize,
        ) -> usize;
        fn futureox_windows_dwrite_available() -> i32;
        fn futureox_windows_system_font_outline(
            name_utf8: *const c_char,
            optical_size: f64,
            glyph: u16,
            expected_units: i32,
            out_cmds: *mut RawOutlineCmd,
            capacity: usize,
            out_advance: *mut f64,
        ) -> i32;
    }

    pub fn available() -> bool {
        // SAFETY: Thread-safe `InitOnceExecuteOnce` DirectWrite probe with no pointer arguments.
        unsafe { futureox_windows_dwrite_available() != 0 }
    }

    pub fn match_system_font_file(name: &str) -> Option<PathBuf> {
        if name.is_empty() || name.len() >= 128 {
            return None;
        }
        let c_name = CString::new(name).ok()?;
        let mut buffer = [0_u8; 1024];
        // SAFETY: `c_name` is NUL-terminated, `buffer` has 1024 writable bytes,
        // and DirectWrite copies a NUL-terminated path or returns 0.
        let written = unsafe {
            futureox_windows_match_system_font(
                c_name.as_ptr(),
                buffer.as_mut_ptr().cast::<c_char>(),
                buffer.len(),
            )
        };
        if written == 0 || written >= buffer.len() {
            return None;
        }
        let path = PathBuf::from(std::str::from_utf8(&buffer[..written]).ok()?);
        path.is_absolute().then_some(path)
    }

    pub fn system_font_outline(
        name: &str,
        optical_size: f64,
        glyph: u16,
        expected_units: i32,
    ) -> Option<(Vec<OutlineSegment>, f64)> {
        if name.is_empty()
            || name.len() >= 128
            || !optical_size.is_finite()
            || !(0.5..4096.0).contains(&optical_size)
        {
            return None;
        }
        let c_name = CString::new(name).ok()?;
        with_scratch(|ptr, cap, advance| {
            // SAFETY: `c_name` is a valid NUL-terminated UTF-8 string, `ptr` has `cap` writable items, and `advance` is valid.
            unsafe {
                futureox_windows_system_font_outline(
                    c_name.as_ptr(),
                    optical_size,
                    glyph,
                    expected_units,
                    ptr,
                    cap,
                    advance,
                )
            }
        })
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn macos_pingfang_available() -> bool {
    macos_coretext::available()
}

#[cfg(not(any(target_os = "macos", target_os = "ios")))]
pub fn macos_pingfang_available() -> bool {
    false
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn macos_pingfang_outline(
    display: bool,
    glyph: u16,
    expected_units: i32,
) -> Option<(Vec<OutlineSegment>, f64)> {
    macos_coretext::outline(display, glyph, expected_units)
}

#[cfg(not(any(target_os = "macos", target_os = "ios")))]
pub fn macos_pingfang_outline(
    _display: bool,
    _glyph: u16,
    _expected_units: i32,
) -> Option<(Vec<OutlineSegment>, f64)> {
    None
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn macos_system_font_outline(
    postscript: &str,
    optical_size: f64,
    glyph: u16,
    expected_units: i32,
) -> Option<(Vec<OutlineSegment>, f64)> {
    macos_coretext::system_font_outline(postscript, optical_size, glyph, expected_units)
}

#[cfg(not(any(target_os = "macos", target_os = "ios")))]
pub fn macos_system_font_outline(
    _postscript: &str,
    _optical_size: f64,
    _glyph: u16,
    _expected_units: i32,
) -> Option<(Vec<OutlineSegment>, f64)> {
    None
}

#[cfg(target_os = "windows")]
pub fn windows_dwrite_available() -> bool {
    windows_dwrite::available()
}

#[cfg(not(target_os = "windows"))]
pub fn windows_dwrite_available() -> bool {
    false
}

#[cfg(target_os = "windows")]
pub fn windows_system_font_outline(
    name: &str,
    optical_size: f64,
    glyph: u16,
    expected_units: i32,
) -> Option<(Vec<OutlineSegment>, f64)> {
    windows_dwrite::system_font_outline(name, optical_size, glyph, expected_units)
}

#[cfg(not(target_os = "windows"))]
pub fn windows_system_font_outline(
    _name: &str,
    _optical_size: f64,
    _glyph: u16,
    _expected_units: i32,
) -> Option<(Vec<OutlineSegment>, f64)> {
    None
}

/// Cross-platform in-process native system font glyph outline lookup:
/// CoreText on macOS & iOS/iPadOS, DirectWrite on Windows, and `None` on Linux/Android/WASM
/// (where local SFNT files are `mmap`'d from disk via NDK/fontconfig or supplied as font resources).
pub fn native_system_font_outline(
    name: &str,
    optical_size: f64,
    glyph: u16,
    expected_units: i32,
) -> Option<(Vec<OutlineSegment>, f64)> {
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        macos_system_font_outline(name, optical_size, glyph, expected_units)
    }
    #[cfg(target_os = "windows")]
    {
        windows_system_font_outline(name, optical_size, glyph, expected_units)
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "windows")))]
    {
        let _ = (name, optical_size, glyph, expected_units);
        None
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn macos_match_system_font_file(name: &str) -> Option<std::path::PathBuf> {
    macos_coretext::match_system_font_file(name)
}

#[cfg(not(any(target_os = "macos", target_os = "ios")))]
pub fn macos_match_system_font_file(_name: &str) -> Option<std::path::PathBuf> {
    None
}

#[cfg(target_os = "windows")]
pub fn windows_match_system_font_file(name: &str) -> Option<std::path::PathBuf> {
    windows_dwrite::match_system_font_file(name)
}

#[cfg(not(target_os = "windows"))]
pub fn windows_match_system_font_file(_name: &str) -> Option<std::path::PathBuf> {
    None
}

/// Native host font-file matching: CoreText on macOS/iOS, DirectWrite on
/// Windows, fontconfig on Linux, and NDK `AFontMatcher` on Android. Returns a
/// file path (plus TTC index where the platform reports one) for a family or
/// PostScript name. The kernel still verifies path ownership, the OpenType
/// name table and the selected face before installing the font.
pub fn native_match_system_font_file(
    name: &str,
    weight: u16,
    italic: bool,
) -> Option<(std::path::PathBuf, u32)> {
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        let _ = (weight, italic);
        macos_match_system_font_file(name).map(|path| (path, 0))
    }
    #[cfg(target_os = "windows")]
    {
        let _ = (weight, italic);
        windows_match_system_font_file(name).map(|path| (path, 0))
    }
    #[cfg(target_os = "linux")]
    {
        android_font::linux_match_system_font_file(name, weight, italic)
    }
    #[cfg(target_os = "android")]
    {
        android_font::android_match_system_font_file(name, weight, italic, "A")
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "windows",
        target_os = "linux",
        target_os = "android"
    )))]
    {
        let _ = (name, weight, italic);
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simd_json_plain_ascii_matches_scalar_across_all_bytes_and_alignments() {
        let mut arena = vec![b'a'; 256];
        for align in 0..19 {
            for len in 0..96 {
                let slice = &arena[align..align + len];
                assert_eq!(
                    json_plain_ascii_prefix(slice),
                    scalar_json_plain_ascii_prefix(slice)
                );
            }
            for byte in 0_u8..=255 {
                for pos in [0, 1, 7, 15, 16, 17, 31, 32, 47, 63] {
                    arena.fill(b'x');
                    arena[align + pos] = byte;
                    let slice = &arena[align..align + 80];
                    assert_eq!(
                        json_plain_ascii_prefix(slice),
                        scalar_json_plain_ascii_prefix(slice),
                        "mismatch at align={align}, pos={pos}, byte={byte:#04x}"
                    );
                }
            }
        }
    }

    #[test]
    fn simd_json_whitespace_matches_scalar_across_lengths_and_all_byte_values() {
        let spaces = b" \t\n\r";
        for len in [0_usize, 1, 15, 16, 17, 31, 32, 33, 63, 64, 65, 127, 129] {
            let mut bytes: Vec<u8> = (0..len).map(|i| spaces[i % spaces.len()]).collect();
            assert_eq!(json_whitespace_prefix(&bytes), len);
            if len > 0 {
                for pos in [0, len / 2, len - 1] {
                    let mut edited = bytes.clone();
                    for value in 0..=255_u8 {
                        edited[pos] = value;
                        let expected = scalar_json_whitespace_prefix(&edited);
                        assert_eq!(
                            json_whitespace_prefix(&edited),
                            expected,
                            "len={len} pos={pos} byte={value}"
                        );
                    }
                }
            }
            // Stops immediately at each non-whitespace separator after a long run.
            bytes.extend_from_slice(b"x");
            assert_eq!(json_whitespace_prefix(&bytes), len);
        }
    }

    #[test]
    fn simd_base64_matches_scalar_and_rejects_non_canonical_padding() {
        let valid_cases: &[&[u8]] = &[
            b"AAAA",
            b"AAA=",
            b"AA==",
            b"TWFuTWFuTWFuTWFuTWFuTWFuTWFuTWFu",
            b"U2tldGNoIDIwMjYgTmF0aXZlIEFDQ0VM",
            b"U2tldGNoIDIwMjYgTmF0aXZlIEFDQ0U=",
            b"U2tldGNoIDIwMjYgTmF0aXZlIEFDQw==",
        ];
        for case in valid_cases {
            assert_eq!(
                canonical_base64_decoded_len(case),
                scalar_canonical_base64_decoded_len(case),
                "valid case failed: {:?}",
                std::str::from_utf8(case)
            );
            assert!(canonical_base64_decoded_len(case).is_some());
        }

        let invalid_cases: &[&[u8]] = &[
            b"",
            b"ABC",
            b"AAB=",                             // non-zero trailing 2 bits in pad=1
            b"AB==",                             // non-zero trailing 4 bits in pad=2
            b"TWFuTWFuTWFuTWFuTWFuTWFuTWFuTWF=", // non-zero pad bit after 16-byte SIMD loop
            b"TWFuTWFuTWFuTWFuTWFu\nWFuTWFuTWFu",
            b"TWFuTWFuTWFuTWFuTWFu-WFuTWFuTWFu",
        ];
        for case in invalid_cases {
            assert_eq!(
                canonical_base64_decoded_len(case),
                scalar_canonical_base64_decoded_len(case)
            );
            assert_eq!(canonical_base64_decoded_len(case), None);
            assert_eq!(canonical_base64_decode(case), None);
        }
    }

    #[test]
    fn base64_append_helpers_preserve_prefix_and_leave_destination_unchanged_on_failure() {
        let input: Vec<u8> = (0..4100).map(|i| ((i * 73 + 19) & 0xFF) as u8).collect();
        for len in [0usize, 1, 2, 3, 12, 23, 24, 25, 47, 48, 49, 260, 1024, 4099] {
            let src = &input[..len];
            let expected = base64_encode(src);
            for prefix in [&b""[..], b"x", b"{\"data\":\""] {
                let mut out = prefix.to_vec();
                assert_eq!(base64_encode_append(src, &mut out), Some(expected.len()));
                assert_eq!(&out[..prefix.len()], prefix);
                assert_eq!(
                    String::from_utf8(out[prefix.len()..].to_vec()).as_deref(),
                    Ok(expected.as_str())
                );

                let mut decoded = prefix.to_vec();
                if len == 0 {
                    assert_eq!(
                        canonical_base64_decode_append(expected.as_bytes(), &mut decoded),
                        None
                    );
                    assert_eq!(decoded, prefix);
                } else {
                    assert_eq!(
                        canonical_base64_decode_append(expected.as_bytes(), &mut decoded),
                        Some(len)
                    );
                    assert_eq!(&decoded[..prefix.len()], prefix);
                    assert_eq!(&decoded[prefix.len()..], src);
                }
            }
        }
        for invalid in [
            &b"AB=="[..],
            b"AAB=",
            b"TWFu\nWFu",
            b"TWFu-WFu",
            b"ABC",
            b"",
        ] {
            let mut out = b"keep".to_vec();
            assert_eq!(canonical_base64_decode_append(invalid, &mut out), None);
            assert_eq!(out, b"keep");
        }
    }

    #[test]
    fn simd_base64_encode_decode_roundtrip_matches_scalar_oracle_across_lengths_and_alignments() {
        let mut raw_arena = vec![0_u8; 512];
        for (idx, b) in raw_arena.iter_mut().enumerate() {
            *b = ((idx * 131 + 17) & 0xFF) as u8;
        }
        for align in 0..8 {
            for len in 0..=260 {
                let input = &raw_arena[align..align + len];
                let encoded = base64_encode(input);
                let mut scalar_enc = vec![0_u8; base64_encoded_len(len).unwrap()];
                let n = scalar_base64_encode_slice(input, &mut scalar_enc).unwrap();
                assert_eq!(
                    encoded.as_bytes(),
                    &scalar_enc[..n],
                    "encode mismatch at align={align}, len={len}"
                );
                if len == 0 {
                    assert!(encoded.is_empty());
                    assert_eq!(canonical_base64_decode(encoded.as_bytes()), None);
                } else {
                    let decoded = canonical_base64_decode(encoded.as_bytes())
                        .expect("canonical encoded Base64 must decode");
                    assert_eq!(
                        decoded.as_slice(),
                        input,
                        "decode mismatch at align={align}, len={len}"
                    );
                }
            }
        }
        // Exhaustively verify all 256 byte values inside a 64+ byte NEON/AVX2 Base64 block.
        let mut block = vec![b'A'; 128];
        let mut out_simd = vec![0_u8; 96];
        let mut out_scalar = vec![0_u8; 96];
        for pos in [
            0, 1, 2, 3, 15, 16, 31, 32, 47, 63, 64, 95, 124, 125, 126, 127,
        ] {
            for byte in 0_u8..=255 {
                block.fill(b'Q');
                block[pos] = byte;
                let r_simd = canonical_base64_decode_slice(&block, &mut out_simd);
                let r_scalar = scalar_canonical_base64_decode_slice(&block, &mut out_scalar);
                assert_eq!(r_simd, r_scalar, "pos={pos}, byte={byte:#04x}");
                if let Some(written) = r_simd {
                    assert_eq!(&out_simd[..written], &out_scalar[..written]);
                }
            }
        }
    }

    #[test]
    fn simd_rgba8_is_fully_opaque_matches_scalar_across_lengths_and_alpha_positions() {
        assert!(rgba8_is_fully_opaque(&[]));
        assert!(!rgba8_is_fully_opaque(&[0xFF, 0xFF, 0xFF]));
        let mut buf = vec![0xFF_u8; 320];
        for i in (0..buf.len()).step_by(4) {
            buf[i] = (i & 0xFF) as u8;
            buf[i + 1] = ((i * 3) & 0xFF) as u8;
            buf[i + 2] = ((i * 7) & 0xFF) as u8;
            buf[i + 3] = 0xFF;
        }
        for pixels in 0..=72 {
            let slice = &buf[..pixels * 4];
            assert!(rgba8_is_fully_opaque(slice));
            assert_eq!(
                rgba8_is_fully_opaque(slice),
                scalar_rgba8_is_fully_opaque(slice)
            );
        }
        for pixel_idx in [0, 1, 3, 4, 7, 8, 15, 16, 17, 31, 32, 63, 64, 71] {
            let mut copy = buf[..72 * 4].to_vec();
            copy[pixel_idx * 4 + 3] = 0xFE;
            assert!(
                !rgba8_is_fully_opaque(&copy),
                "missed non-opaque pixel at {pixel_idx}"
            );
            assert_eq!(
                rgba8_is_fully_opaque(&copy),
                scalar_rgba8_is_fully_opaque(&copy)
            );
        }
    }

    #[test]
    fn simd_byte_slices_accept_one_byte_offsets_without_alignment_preconditions() {
        let mut raw = vec![0_u8; 512];
        for offset in 1..4 {
            let slice = &mut raw[offset..offset + 256];
            for pixel in slice.chunks_exact_mut(4) {
                pixel[..3].copy_from_slice(&[1, 2, 3]);
                pixel[3] = 0xFF;
            }
            assert!(rgba8_is_fully_opaque(slice));
            assert_eq!(
                rgba8_is_fully_opaque(slice),
                scalar_rgba8_is_fully_opaque(slice)
            );
            slice[255] = 0xFE;
            assert!(!rgba8_is_fully_opaque(slice));

            let src = &raw[offset..offset + 253];
            let mut dst = vec![0.0_f32; src.len()];
            crate::gpu_buffer_simd::unorm8_to_f32_slice(src, &mut dst);
            for (actual, &byte) in dst.iter().zip(src) {
                assert_eq!(actual.to_bits(), (f32::from(byte) / 255.0).to_bits());
            }
        }
    }

    #[test]
    fn simd_scanners_match_scalar_above_64_byte_unrolled_threshold() {
        let mut buf = vec![b'A'; 192];
        for pos in [0, 15, 16, 31, 32, 47, 48, 63, 64, 65, 127, 128, 191] {
            buf.fill(b'A');
            buf[pos] = b'"';
            assert_eq!(json_plain_ascii_prefix(&buf), pos);
            buf[pos] = b'!';
            assert_eq!(canonical_base64_decoded_len(&buf), None);
        }
        buf.fill(b'A');
        assert_eq!(json_plain_ascii_prefix(&buf), 192);
        assert_eq!(canonical_base64_decoded_len(&buf), Some(144));
    }

    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "windows"))]
    #[test]
    fn outline_cmd_abi_matches_shared_c_header_layout() {
        use crate::outline_abi::RawOutlineCmd;
        assert_eq!(core::mem::size_of::<RawOutlineCmd>(), 28);
        assert_eq!(core::mem::align_of::<RawOutlineCmd>(), 4);
        assert_eq!(core::mem::offset_of!(RawOutlineCmd, opcode), 0);
        assert_eq!(core::mem::offset_of!(RawOutlineCmd, _pad), 1);
        assert_eq!(core::mem::offset_of!(RawOutlineCmd, coords), 4);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn in_process_coretext_pingfang_extracts_valid_outlines_and_rejects_bad_units() {
        if !macos_pingfang_available() {
            return;
        }
        // PingFang UI Text SC has 1028 upem on macOS; glyph 217 (U+7CFB) has a multi-contour outline.
        let found = [1028, 1000, 2048].into_iter().find_map(|upem| {
            (1_u16..512)
                .find_map(|gid| macos_pingfang_outline(false, gid, upem).map(|res| (upem, res)))
        });
        let (upem, (segments, advance)) =
            found.expect("PingFang UI Text should yield a valid glyph outline");
        assert!(!segments.is_empty());
        assert!(advance > 0.0 && advance < 4096.0);
        // Wrong units must fail closed.
        assert!(macos_pingfang_outline(false, 217, upem + 1).is_none());
        // Glyph 0 (.notdef) must return None.
        assert!(macos_pingfang_outline(false, 0, upem).is_none());
        // Generalized LRU lookup rejects invalid inputs and resolves cached named fonts.
        assert!(macos_system_font_outline("", 16.0, 1, 1000).is_none());
        assert!(macos_system_font_outline("Nonexistent-Futureox-Font", 16.0, 1, 1000).is_none());
        if let Some((sys_segs, sys_adv)) = native_system_font_outline("Helvetica", 16.0, 36, 2048) {
            assert!(!sys_segs.is_empty());
            assert!(sys_adv > 0.0);
            // Second hit exercises the thread-safe LRU cache hit path.
            let (sys_segs2, sys_adv2) =
                native_system_font_outline("Helvetica", 16.0, 36, 2048).unwrap();
            assert_eq!(sys_segs, sys_segs2);
            assert_eq!(sys_adv, sys_adv2);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn coretext_matches_installed_font_files_and_rejects_missing_names() {
        let path = macos_match_system_font_file("Helvetica")
            .expect("Helvetica should resolve to its CoreText font file");
        assert!(path.is_absolute());
        assert!(path.is_file());
        assert!(path.extension().is_some());
        assert!(macos_match_system_font_file("").is_none());
        assert!(macos_match_system_font_file("Futureox Missing Font 7f3a").is_none());
        let (native, index) = native_match_system_font_file("Helvetica", 400, false).unwrap();
        assert_eq!(native, path);
        assert_eq!(index, 0);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn in_process_directwrite_extracts_valid_outlines_and_rejects_bad_units() {
        if !windows_dwrite_available() {
            return;
        }
        assert!(windows_system_font_outline("", 16.0, 1, 2048).is_none());
        assert!(windows_system_font_outline("Nonexistent-Futureox-Font", 16.0, 1, 2048).is_none());
        if let Some((segs, adv)) = native_system_font_outline("Segoe UI", 16.0, 36, 2048) {
            assert!(!segs.is_empty());
            assert!(adv > 0.0 && adv < 4096.0);
            assert!(native_system_font_outline("Segoe UI", 16.0, 36, 2049).is_none());
            assert!(native_system_font_outline("Segoe UI", 16.0, 0, 2048).is_none());
            let (segs2, adv2) = native_system_font_outline("Segoe UI", 16.0, 36, 2048).unwrap();
            assert_eq!(segs, segs2);
            assert_eq!(adv, adv2);
        }
        if let Some(path) = windows_match_system_font_file("Segoe UI") {
            assert!(path.is_absolute());
            assert!(path.is_file());
        }
        assert!(windows_match_system_font_file("Futureox Missing Font 7f3a").is_none());
    }
}
