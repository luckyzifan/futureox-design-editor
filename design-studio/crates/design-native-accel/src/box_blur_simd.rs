//! Multi-architecture C++17 SIMD + AArch64 assembly kernels for:
//! - Exact binary64 4-channel RGBA sliding box blur (`filter_exact_edge_line`)
//! - Exact premultiplied sRGB8 -> RGBA32F batch decoding (`premultiplied_srgb8`)
//!
//! Pure-Rust scalar references serve WASM builds and differential tests.

use futureox_design_foundation::pixel::Pixel;

const _: () = {
    assert!(core::mem::size_of::<Pixel>() == 16);
    assert!(core::mem::align_of::<Pixel>() == 4);
};

#[inline(always)]
fn pixels_as_f32_mut(pixels: &mut [Pixel]) -> &mut [f32] {
    // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]`.
    unsafe { std::slice::from_raw_parts_mut(pixels.as_mut_ptr().cast::<f32>(), pixels.len() * 4) }
}

/// Scalar reference for exact binary64 4-channel RGBA sliding box blur,
/// matching `design_kernel::effects::box_line::filter_exact_edge_line::<CLAMP_EDGES, 4>`.
pub fn scalar_box_blur_exact_rgba_f32(
    src: &[[f32; 4]],
    dst: &mut [[f32; 4]],
    radius: usize,
    clamp_edges: bool,
) {
    let len = src.len().min(dst.len());
    if len == 0 {
        return;
    }
    let denominator = f64::from((2 * radius + 1) as u32);
    let mut sum = [0_f64; 4];
    for index in 0..=radius {
        let pixel = if clamp_edges {
            &src[index.min(len - 1)]
        } else if index < len {
            &src[index]
        } else {
            break;
        };
        for (s, value) in sum.iter_mut().zip(pixel) {
            *s += f64::from(*value);
        }
    }
    if clamp_edges {
        for _ in 0..radius {
            for (s, value) in sum.iter_mut().zip(&src[0]) {
                *s += f64::from(*value);
            }
        }
    }
    let emit = |out: &mut [f32; 4], sum: &[f64; 4]| {
        *out = std::array::from_fn(|c| (sum[c] / denominator) as f32);
    };
    let step = |sum: &mut [f64; 4], entering: &[f32; 4], leaving: &[f32; 4]| {
        for c in 0..4 {
            sum[c] += f64::from(entering[c]);
            sum[c] -= f64::from(leaving[c]);
        }
    };
    let leaving = radius.min(len);
    for at in 0..leaving {
        emit(&mut dst[at], &sum);
        if clamp_edges {
            step(&mut sum, &src[(at + radius + 1).min(len - 1)], &src[0]);
        } else if let Some(entering) = src.get(at + radius + 1) {
            step(&mut sum, entering, &[0_f32; 4]);
        }
    }
    let middle_end = len.saturating_sub(radius + 1);
    if middle_end > radius {
        for ((out, entering), leaving_sample) in dst[radius..middle_end]
            .iter_mut()
            .zip(&src[2 * radius + 1..len])
            .zip(&src[..middle_end - radius])
        {
            emit(out, &sum);
            step(&mut sum, entering, leaving_sample);
        }
    }
    for (at, out) in dst[..len]
        .iter_mut()
        .enumerate()
        .skip(middle_end.max(leaving))
    {
        emit(out, &sum);
        let leaving_sample = &src[at.saturating_sub(radius)];
        if clamp_edges {
            step(&mut sum, &src[len - 1], leaving_sample);
        } else {
            for (s, value) in sum.iter_mut().zip(leaving_sample) {
                *s -= f64::from(*value);
            }
        }
    }
}

/// Scalar reference for exact premultiplied sRGB8 -> RGBA32F batch decoding,
/// matching `design_color::image_color::premultiplied_srgb8` bit-for-bit.
pub fn scalar_premultiplied_srgb8_to_f32(src_rgba8: &[u8], dst_f32x4: &mut [f32]) {
    let pixel_count = (src_rgba8.len() / 4).min(dst_f32x4.len() / 4);
    for i in 0..pixel_count {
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

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_cpp_simd_box_blur_exact_rgba_f32(
        src_f32x4: *const f32,
        dst_f32x4: *mut f32,
        len: usize,
        radius: usize,
        clamp_edges: i32,
    );
    fn futureox_cpp_simd_premultiplied_srgb8_to_f32(
        src_rgba8: *const u8,
        dst_f32x4: *mut f32,
        pixel_count: usize,
    );
}

/// Exact binary64 4-channel RGBA sliding box blur on one scanline.
/// Accelerated by AArch64 software-pipelined assembly / NEON / x86_64 AVX/SSE2
/// on native hosts; falls back to the bit-identical scalar reference on WASM.
#[inline]
pub fn box_blur_exact_rgba_f32(
    src: &[[f32; 4]],
    dst: &mut [[f32; 4]],
    radius: usize,
    clamp_edges: bool,
) {
    let len = src.len().min(dst.len());
    if len == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `src` and `dst` are disjoint slices with `len * 4` floats.
        unsafe {
            futureox_cpp_simd_box_blur_exact_rgba_f32(
                src.as_ptr().cast::<f32>(),
                dst.as_mut_ptr().cast::<f32>(),
                len,
                radius,
                i32::from(clamp_edges),
            );
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        crate::scanline_simd::wasm_scanline_simd::box_blur_exact_rgba_line(
            &src[..len],
            &mut dst[..len],
            radius,
            clamp_edges,
        );
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        scalar_box_blur_exact_rgba_f32(&src[..len], &mut dst[..len], radius, clamp_edges);
    }
}

/// Flat `&[f32]` / `&mut [f32]` wrapper around [`box_blur_exact_rgba_f32`]
/// for `#![forbid(unsafe_code)]` callers working on generic `[[f32; CHANNELS]]`
/// slices when `CHANNELS == 4`.
#[inline]
pub fn box_blur_exact_rgba_flat(src: &[f32], dst: &mut [f32], radius: usize, clamp_edges: bool) {
    let len = (src.len() / 4).min(dst.len() / 4);
    if len == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `src` and `dst` are disjoint slices with at least `len * 4` floats.
        unsafe {
            futureox_cpp_simd_box_blur_exact_rgba_f32(
                src.as_ptr(),
                dst.as_mut_ptr(),
                len,
                radius,
                i32::from(clamp_edges),
            );
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        let (src_chunks, _) = src.as_chunks::<4>();
        let (dst_chunks, _) = dst.as_chunks_mut::<4>();
        crate::scanline_simd::wasm_scanline_simd::box_blur_exact_rgba_line(
            &src_chunks[..len],
            &mut dst_chunks[..len],
            radius,
            clamp_edges,
        );
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        let (src_chunks, _) = src.as_chunks::<4>();
        let (dst_chunks, _) = dst.as_chunks_mut::<4>();
        scalar_box_blur_exact_rgba_f32(
            &src_chunks[..len],
            &mut dst_chunks[..len],
            radius,
            clamp_edges,
        );
    }
}

/// Exact premultiplied sRGB8 -> RGBA32F float buffer batch conversion.
#[inline]
pub fn premultiplied_srgb8_to_f32(src_rgba8: &[u8], dst_f32x4: &mut [f32]) {
    let pixel_count = (src_rgba8.len() / 4).min(dst_f32x4.len() / 4);
    if pixel_count == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `src_rgba8` has at least `pixel_count * 4` bytes and
        // `dst_f32x4` has at least `pixel_count * 4` floats.
        unsafe {
            futureox_cpp_simd_premultiplied_srgb8_to_f32(
                src_rgba8.as_ptr(),
                dst_f32x4.as_mut_ptr(),
                pixel_count,
            );
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_premultiplied_srgb8_to_f32(
            &src_rgba8[..pixel_count * 4],
            &mut dst_f32x4[..pixel_count * 4],
        );
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        scalar_premultiplied_srgb8_to_f32(
            &src_rgba8[..pixel_count * 4],
            &mut dst_f32x4[..pixel_count * 4],
        );
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
pub(crate) fn wasm_premultiplied_srgb8_to_f32(src_rgba8: &[u8], dst_f32x4: &mut [f32]) {
    use core::arch::wasm32::{
        f32x4_convert_u32x4, f32x4_div, f32x4_splat, i16x8_add, i16x8_mul, i16x8_shuffle,
        u16x8_extend_high_u8x16, u16x8_extend_low_u8x16, u16x8_shr, u16x8_splat,
        u32x4_extend_high_u16x8, u32x4_extend_low_u16x8, v128, v128_load, v128_store,
    };
    let pixel_count = (src_rgba8.len() / 4).min(dst_f32x4.len() / 4);
    let c127 = u16x8_splat(127);
    let c1 = u16x8_splat(1);
    let inv255 = f32x4_splat(255.0);
    let mut i = 0;
    while i + 4 <= pixel_count {
        // SAFETY: `i + 4 <= pixel_count` -> 16 source bytes and 16 destination floats.
        let raw = unsafe { v128_load(src_rgba8.as_ptr().add(i * 4).cast::<v128>()) };
        let lo16 = u16x8_extend_low_u8x16(raw);
        let hi16 = u16x8_extend_high_u8x16(raw);
        let a_lo = i16x8_shuffle::<3, 3, 3, 3, 7, 7, 7, 7>(lo16, lo16);
        let a_hi = i16x8_shuffle::<3, 3, 3, 3, 7, 7, 7, 7>(hi16, hi16);
        // Exact integer `(ch * a + 127) / 255 == ((t + 1 + (t >> 8)) >> 8)` for all u8 pairs.
        let t_lo = i16x8_add(i16x8_mul(lo16, a_lo), c127);
        let q_lo = u16x8_shr(i16x8_add(i16x8_add(t_lo, c1), u16x8_shr(t_lo, 8)), 8);
        let r_lo = i16x8_shuffle::<0, 1, 2, 11, 4, 5, 6, 15>(q_lo, lo16);
        let t_hi = i16x8_add(i16x8_mul(hi16, a_hi), c127);
        let q_hi = u16x8_shr(i16x8_add(i16x8_add(t_hi, c1), u16x8_shr(t_hi, 8)), 8);
        let r_hi = i16x8_shuffle::<0, 1, 2, 11, 4, 5, 6, 15>(q_hi, hi16);
        let p0 = f32x4_div(f32x4_convert_u32x4(u32x4_extend_low_u16x8(r_lo)), inv255);
        let p1 = f32x4_div(f32x4_convert_u32x4(u32x4_extend_high_u16x8(r_lo)), inv255);
        let p2 = f32x4_div(f32x4_convert_u32x4(u32x4_extend_low_u16x8(r_hi)), inv255);
        let p3 = f32x4_div(f32x4_convert_u32x4(u32x4_extend_high_u16x8(r_hi)), inv255);
        // SAFETY: `i + 4 <= pixel_count` -> 16 writable floats.
        unsafe {
            let dst_ptr = dst_f32x4.as_mut_ptr().add(i * 4);
            v128_store(dst_ptr.cast::<v128>(), p0);
            v128_store(dst_ptr.add(4).cast::<v128>(), p1);
            v128_store(dst_ptr.add(8).cast::<v128>(), p2);
            v128_store(dst_ptr.add(12).cast::<v128>(), p3);
        }
        i += 4;
    }
    if i < pixel_count {
        scalar_premultiplied_srgb8_to_f32(&src_rgba8[i * 4..pixel_count * 4], &mut dst_f32x4[i * 4..pixel_count * 4]);
    }
}

/// Zero-copy `Pixel` slice wrapper around [`premultiplied_srgb8_to_f32`].
#[inline]
pub fn premultiplied_srgb8_to_pixels(src_rgba8: &[u8], dst: &mut [Pixel]) {
    premultiplied_srgb8_to_f32(src_rgba8, pixels_as_f32_mut(dst));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn premultiplied_srgb8_matches_scalar_exhaustively_for_all_65536_pairs() {
        let mut src = Vec::with_capacity(65_536 * 4);
        for alpha in 0_u8..=255 {
            for ch in 0_u8..=255 {
                src.extend_from_slice(&[ch, 255 - ch, ch.rotate_left(3), alpha]);
            }
        }
        let mut actual = vec![f32::from_bits(0xDEAD_BEEF); 65_536 * 4];
        let mut expected = vec![0.0_f32; 65_536 * 4];
        premultiplied_srgb8_to_f32(&src, &mut actual);
        scalar_premultiplied_srgb8_to_f32(&src, &mut expected);
        for i in 0..actual.len() {
            assert_eq!(
                actual[i].to_bits(),
                expected[i].to_bits(),
                "mismatch at float lane {i} (pixel {}, ch {})",
                i / 4,
                i % 4
            );
        }
        // Check odd lengths & sentinel write-past-end guards.
        let sentinel = f32::from_bits(0xDEAD_BEEF);
        for len in 0..=67_usize {
            let mut out = vec![sentinel; (len + 4) * 4];
            let mut ref_out = vec![0.0_f32; len * 4];
            premultiplied_srgb8_to_f32(&src[..len * 4], &mut out[..len * 4]);
            scalar_premultiplied_srgb8_to_f32(&src[..len * 4], &mut ref_out);
            for i in 0..len * 4 {
                assert_eq!(out[i].to_bits(), ref_out[i].to_bits(), "len={len} i={i}");
            }
            for &tail in &out[len * 4..] {
                assert_eq!(tail.to_bits(), sentinel.to_bits(), "overrun at len={len}");
            }
        }
    }

    #[test]
    fn box_blur_exact_rgba_matches_scalar_bit_for_bit() {
        let mut seed = 0x2468_ACE1_u32;
        let mut next_unit_f32 = || -> f32 {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            match seed & 15 {
                0 => 0.0,
                1 => 1.0,
                2 => f32::from(seed as u8) / 255.0,
                _ => ((seed >> 8) as f32) / ((1_u32 << 24) as f32),
            }
        };
        for clamp_edges in [false, true] {
            for radius in [0_usize, 1, 2, 3, 7, 15, 32, 64] {
                for len in [0_usize, 1, 2, 3, 4, 5, 16, 17, 63, 64, 65, 129, 257] {
                    let src: Vec<[f32; 4]> = (0..len)
                        .map(|_| std::array::from_fn(|_| next_unit_f32()))
                        .collect();
                    let sentinel = [f32::from_bits(0xDEAD_BEEF); 4];
                    let mut actual = vec![sentinel; len + 2];
                    let mut expected = vec![[0.0_f32; 4]; len];
                    box_blur_exact_rgba_f32(&src, &mut actual[..len], radius, clamp_edges);
                    scalar_box_blur_exact_rgba_f32(&src, &mut expected, radius, clamp_edges);
                    for i in 0..len {
                        assert_eq!(
                            actual[i].map(f32::to_bits),
                            expected[i].map(f32::to_bits),
                            "clamp={clamp_edges} radius={radius} len={len} pixel={i}"
                        );
                    }
                    assert_eq!(
                        actual[len].map(f32::to_bits),
                        sentinel.map(f32::to_bits),
                        "overrun clamp={clamp_edges} radius={radius} len={len}"
                    );
                }
            }
        }
    }
}
