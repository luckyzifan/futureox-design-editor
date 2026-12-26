//! Safe Rust wrappers over the C11 multi-architecture SIMD surface-alpha,
//! shadow-alpha tint, JPEG RGB24 flat-block, and exact binary64 8x8 DCT-II
//! quantization kernels (`csrc/surface_ops_simd.c`).
//!
//! Native targets use C11 kernels. Wasm SIMD accelerates alpha scanning and
//! tinting with a portable scalar fallback for modules without simd128.

use futureox_design_foundation::pixel::Pixel;

const _: () = {
    assert!(std::mem::size_of::<Pixel>() == 16);
    assert!(std::mem::align_of::<Pixel>() == 4);
};

const JPEG_ZIGZAG: [usize; 64] = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
    13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59,
    52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_simd_surface_alpha_all_finite_f32x4(
        rgba_f32x4: *const f32,
        pixel_count: usize,
    ) -> i32;
    fn futureox_simd_shadow_alpha_tint_row_f32x4(
        src_alpha_rgba: *const f32,
        dst_rgba: *mut f32,
        pixel_count: usize,
        paint: *const f32,
    );
    fn futureox_simd_shadow_alpha_tint_rows_f32x4(
        src_alpha_rgba: *const f32,
        dst_rgba: *mut f32,
        row_count: usize,
        pixel_count: usize,
        src_stride_pixels: usize,
        dst_stride_pixels: usize,
        paint: *const f32,
    );
    fn futureox_simd_rgb24_block_is_flat(
        block_rgb: *const u8,
        stride_bytes: usize,
        rows: usize,
        cols: usize,
    ) -> i32;
    fn futureox_simd_rgb24_fill_block(
        block_rgb: *mut u8,
        stride_bytes: usize,
        rows: usize,
        cols: usize,
        rgb: *const u8,
    );
    fn futureox_simd_dct8x8_quantize_zigzag_f64(
        block: *const f64,
        cos_tab: *const f64,
        cos_tab_t: *const f64,
        quant: *const u8,
        out_zz: *mut i16,
    );
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod wasm_shadow {
    use super::{Pixel, scalar_surface_alpha_all_finite};
    use core::arch::wasm32::*;

    #[inline]
    pub(super) fn finite(pixels: &[Pixel]) -> bool {
        let mut groups = pixels.chunks_exact(4);
        let inf = f32x4_splat(f32::INFINITY);
        for group in &mut groups {
            let alpha = f32x4(group[0].0[3], group[1].0[3], group[2].0[3], group[3].0[3]);
            if !i32x4_all_true(f32x4_lt(f32x4_abs(alpha), inf)) {
                return false;
            }
        }
        scalar_surface_alpha_all_finite(groups.remainder())
    }

    #[inline]
    pub(super) fn tint(src: &[Pixel], dst: &mut [Pixel], paint: Pixel) {
        let [r, g, b, a] = paint.0;
        let rgba = f32x4(r, g, b, a);
        for (sample, output) in src.iter().zip(dst) {
            let alpha = sample.0[3];
            // Clear only the sign of zero before multiplying, including
            // negative HDR colors. Do not clamp, reassociate or use FMA.
            let scale = f32x4_splat(if alpha == 0. { 0. } else { alpha });
            // SAFETY: one unaligned 16-byte store fills exactly this mutable
            // Pixel. Its four adjacent f32 values have no padding.
            unsafe { v128_store(output.0.as_mut_ptr().cast(), f32x4_mul(rgba, scale)) }
        }
    }
}

/// Scalar reference for [`surface_alpha_all_finite`].
#[inline]
pub fn scalar_surface_alpha_all_finite(pixels: &[Pixel]) -> bool {
    pixels.iter().all(|p| p.0[3].is_finite())
}

/// Return `true` iff every pixel's alpha channel (`p.0[3]`) is finite.
#[inline]
pub fn surface_alpha_all_finite(pixels: &[Pixel]) -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        // Measured crossover: scalar wins for tiny surfaces (< 8 pixels).
        if pixels.len() < 8 {
            return scalar_surface_alpha_all_finite(pixels);
        }
        // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]`; C11 reads
        // `pixels.len() * 4` floats via unaligned-safe loads and never writes.
        unsafe {
            futureox_simd_surface_alpha_all_finite_f32x4(
                pixels.as_ptr().cast::<f32>(),
                pixels.len(),
            ) != 0
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_shadow::finite(pixels)
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        scalar_surface_alpha_all_finite(pixels)
    }
}

/// Scalar reference for [`shadow_alpha_tint_row`].
#[inline]
pub fn scalar_shadow_alpha_tint_row(src: &[Pixel], dst: &mut [Pixel], paint: Pixel) {
    assert_eq!(src.len(), dst.len(), "shadow alpha tint length mismatch");
    for (sample, out) in src.iter().zip(dst.iter_mut()) {
        let a = sample.0[3];
        *out = paint.opacity(if a == 0. { 0. } else { a });
    }
}

/// Tint a shadow scanline: `dst[i] = paint.opacity(if a == 0. { 0. } else { a })`
/// where `a = src[i].0[3]`, preserving `-0.0` canonicalization on `a` and exact
/// extended-range sign bits on `paint`.
#[inline]
pub fn shadow_alpha_tint_row(src: &[Pixel], dst: &mut [Pixel], paint: Pixel) {
    assert_eq!(src.len(), dst.len(), "shadow alpha tint length mismatch");
    #[cfg(not(target_arch = "wasm32"))]
    {
        if src.is_empty() {
            return;
        }
        // SAFETY: `src` and `dst` are disjoint slices of identical pixel length
        // (`Pixel` is `#[repr(transparent)]` over `[f32; 4]`), and `paint.0` has
        // 4 readable floats.
        unsafe {
            futureox_simd_shadow_alpha_tint_row_f32x4(
                src.as_ptr().cast::<f32>(),
                dst.as_mut_ptr().cast::<f32>(),
                src.len(),
                paint.0.as_ptr(),
            );
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    wasm_shadow::tint(src, dst, paint);
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    scalar_shadow_alpha_tint_row(src, dst, paint);
}

/// Tint `row_count` strided scanlines behind one native FFI call. Each row
/// matches [`shadow_alpha_tint_row`] bit-for-bit; untouched guard bytes and
/// row padding are never written.
#[inline]
pub fn shadow_alpha_tint_rows(
    src: &[Pixel],
    dst: &mut [Pixel],
    src_stride: usize,
    dst_stride: usize,
    row_count: usize,
    pixel_count: usize,
    paint: Pixel,
) {
    if row_count == 0 || pixel_count == 0 {
        return;
    }
    assert!(
        src_stride >= pixel_count && dst_stride >= pixel_count,
        "shadow alpha tint stride mismatch"
    );
    let span = |stride: usize| {
        (row_count - 1)
            .checked_mul(stride)
            .and_then(|n| n.checked_add(pixel_count))
            .expect("shadow alpha tint span overflow")
    };
    assert!(src.len() >= span(src_stride), "shadow alpha tint source length mismatch");
    assert!(dst.len() >= span(dst_stride), "shadow alpha tint destination length mismatch");
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: Both slices satisfy the checked strided span and are disjoint
        // (`src` shared, `dst` mutable); `paint.0` has four floats.
        unsafe {
            if row_count == 1 {
                futureox_simd_shadow_alpha_tint_row_f32x4(
                    src.as_ptr().cast::<f32>(),
                    dst.as_mut_ptr().cast::<f32>(),
                    pixel_count,
                    paint.0.as_ptr(),
                );
            } else {
                futureox_simd_shadow_alpha_tint_rows_f32x4(
                    src.as_ptr().cast::<f32>(),
                    dst.as_mut_ptr().cast::<f32>(),
                    row_count,
                    pixel_count,
                    src_stride,
                    dst_stride,
                    paint.0.as_ptr(),
                );
            }
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        for row in 0..row_count {
            let s = row * src_stride;
            let d = row * dst_stride;
            shadow_alpha_tint_row(
                &src[s..s + pixel_count],
                &mut dst[d..d + pixel_count],
                paint,
            );
        }
    }
}

/// Scalar reference for [`rgb24_block_is_flat`].
pub fn scalar_rgb24_block_is_flat(
    block_rgb: &[u8],
    stride_bytes: usize,
    rows: usize,
    cols: usize,
) -> bool {
    let Some(row_bytes) = cols.checked_mul(3) else {
        return false;
    };
    if rows == 0 || cols == 0 || stride_bytes < row_bytes {
        return false;
    }
    let Some(needed) = rows
        .checked_sub(1)
        .and_then(|r| r.checked_mul(stride_bytes))
        .and_then(|off| off.checked_add(row_bytes))
    else {
        return false;
    };
    if block_rgb.len() < needed {
        return false;
    }
    let first = [block_rgb[0], block_rgb[1], block_rgb[2]];
    for y in 0..rows {
        let row = &block_rgb[y * stride_bytes..y * stride_bytes + row_bytes];
        for px in row.chunks_exact(3) {
            if px != first {
                return false;
            }
        }
    }
    true
}

/// Return `true` iff every RGB24 pixel in the `rows x cols` block starting at
/// `block_rgb[0]` (with row stride `stride_bytes`) matches the first pixel.
#[inline]
pub fn rgb24_block_is_flat(
    block_rgb: &[u8],
    stride_bytes: usize,
    rows: usize,
    cols: usize,
) -> bool {
    let Some(row_bytes) = cols.checked_mul(3) else {
        return false;
    };
    if rows == 0 || cols == 0 || stride_bytes < row_bytes {
        return false;
    }
    let Some(needed) = rows
        .checked_sub(1)
        .and_then(|r| r.checked_mul(stride_bytes))
        .and_then(|off| off.checked_add(row_bytes))
    else {
        return false;
    };
    if block_rgb.len() < needed {
        return false;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `needed <= block_rgb.len()` guarantees every accessed row byte
        // in `(0..rows) x (0..cols*3)` lies strictly inside `block_rgb`.
        unsafe {
            futureox_simd_rgb24_block_is_flat(block_rgb.as_ptr(), stride_bytes, rows, cols) != 0
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_rgb24_block_is_flat(block_rgb, stride_bytes, rows, cols)
    }
}

/// Fill a `rows x cols` RGB24 block starting at `block_rgb[0]` (row stride
/// `stride_bytes`) with `rgb`.
#[inline]
pub fn rgb24_fill_block(
    block_rgb: &mut [u8],
    stride_bytes: usize,
    rows: usize,
    cols: usize,
    rgb: [u8; 3],
) {
    let Some(row_bytes) = cols.checked_mul(3) else {
        return;
    };
    if rows == 0 || cols == 0 || stride_bytes < row_bytes {
        return;
    }
    let Some(needed) = rows
        .checked_sub(1)
        .and_then(|r| r.checked_mul(stride_bytes))
        .and_then(|off| off.checked_add(row_bytes))
    else {
        return;
    };
    if block_rgb.len() < needed {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `needed <= block_rgb.len()` guarantees every written byte lies
        // inside `block_rgb`.
        unsafe {
            futureox_simd_rgb24_fill_block(
                block_rgb.as_mut_ptr(),
                stride_bytes,
                rows,
                cols,
                rgb.as_ptr(),
            );
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        for y in 0..rows {
            let row = &mut block_rgb[y * stride_bytes..y * stride_bytes + row_bytes];
            for px in row.chunks_exact_mut(3) {
                px.copy_from_slice(&rgb);
            }
        }
    }
}

/// Scalar reference for [`dct8x8_quantize_zigzag_f64`].
pub fn scalar_dct8x8_quantize_zigzag_f64(
    block: &[f64; 64],
    cos_tab: &[[f64; 8]; 8],
    quant: &[u8; 64],
) -> [i16; 64] {
    let mut tmp = [0.0f64; 64];
    for r in 0..8 {
        let row = r * 8;
        for u in 0..8 {
            let mut sum = 0.0;
            for x in 0..8 {
                sum += block[row + x] * cos_tab[u][x];
            }
            tmp[row + u] = sum;
        }
    }
    let mut coeffs = [0i16; 64];
    for v in 0..8 {
        for u in 0..8 {
            let mut sum = 0.0;
            for y in 0..8 {
                sum += tmp[y * 8 + u] * cos_tab[v][y];
            }
            let idx = v * 8 + u;
            coeffs[idx] = (sum / f64::from(quant[idx])).round().clamp(-1023.0, 1023.0) as i16;
        }
    }
    let mut zz = [0i16; 64];
    for i in 0..64 {
        zz[i] = coeffs[JPEG_ZIGZAG[i]];
    }
    zz
}

/// Exact binary64 8x8 orthonormal DCT-II + quantization + zigzag order,
/// bit-for-bit identical to [`scalar_dct8x8_quantize_zigzag_f64`].
/// `cos_tab_t` must be the transpose of `cos_tab` (`cos_tab_t[x][u] == cos_tab[u][x]`).
#[inline]
pub fn dct8x8_quantize_zigzag_f64(
    block: &[f64; 64],
    cos_tab: &[[f64; 8]; 8],
    cos_tab_t: &[[f64; 8]; 8],
    quant: &[u8; 64],
) -> [i16; 64] {
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut out_zz = [0i16; 64];
        // SAFETY: `block` has 64 `f64`, `cos_tab` & `cos_tab_t` are `[[f64; 8]; 8]`
        // (contiguous 64 `f64`), `quant` has 64 `u8`, and `out_zz` has 64 writable `i16`.
        unsafe {
            futureox_simd_dct8x8_quantize_zigzag_f64(
                block.as_ptr(),
                cos_tab.as_ptr().cast::<f64>(),
                cos_tab_t.as_ptr().cast::<f64>(),
                quant.as_ptr(),
                out_zz.as_mut_ptr(),
            );
        }
        out_zz
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = cos_tab_t;
        scalar_dct8x8_quantize_zigzag_f64(block, cos_tab, quant)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn surface_alpha_all_finite_matches_scalar_across_positions_and_lengths() {
        for len in [0usize, 1, 3, 4, 7, 8, 15, 16, 17, 31, 32, 33, 65] {
            let mut pixels = vec![Pixel([f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 0.5]); len];
            // Non-finite RGB with finite alpha must still report true!
            assert_eq!(
                surface_alpha_all_finite(&pixels),
                scalar_surface_alpha_all_finite(&pixels)
            );
            assert!(surface_alpha_all_finite(&pixels));
            for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
                for pos in 0..len {
                    pixels[pos].0[3] = bad;
                    assert!(!surface_alpha_all_finite(&pixels), "len={len} pos={pos}");
                    pixels[pos].0[3] = -0.0;
                }
            }
        }
    }

    #[test]
    fn shadow_alpha_tint_row_matches_scalar_bit_for_bit() {
        let alphas = [
            0.0_f32,
            -0.0,
            f32::from_bits(1),
            0.125,
            0.375,
            1.0,
            1.25,
            -0.5,
            f32::INFINITY,
            f32::NAN,
        ];
        let paint = Pixel([-0.25, 0.125, 1.5, 0.75]);
        for len in [0usize, 1, 2, 3, 4, 5, 7, 8, 9, 17, 33] {
            let src: Vec<Pixel> = (0..len)
                .map(|i| Pixel([0.1, 0.2, 0.3, alphas[i % alphas.len()]]))
                .collect();
            let mut expected = vec![Pixel::default(); len];
            let mut actual = vec![Pixel::default(); len];
            scalar_shadow_alpha_tint_row(&src, &mut expected, paint);
            shadow_alpha_tint_row(&src, &mut actual, paint);
            for (i, (e, a)) in expected.iter().zip(actual.iter()).enumerate() {
                for c in 0..4 {
                    if e.0[c].is_nan() {
                        assert!(a.0[c].is_nan(), "len={len} i={i} c={c}");
                    } else {
                        assert_eq!(
                            e.0[c].to_bits(),
                            a.0[c].to_bits(),
                            "len={len} i={i} c={c} src_a={}",
                            src[i].0[3]
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn rgb24_flat_block_and_fill_match_scalar_across_edge_sizes() {
        for rows in [1usize, 3, 8] {
            for cols in [1usize, 3, 7, 8] {
                let stride = (cols + 5) * 3;
                let mut buf = vec![0xA5u8; rows * stride];
                rgb24_fill_block(&mut buf, stride, rows, cols, [124, 92, 215]);
                assert!(rgb24_block_is_flat(&buf, stride, rows, cols));
                assert!(scalar_rgb24_block_is_flat(&buf, stride, rows, cols));
                for y in 0..rows {
                    for x in 0..cols {
                        for ch in 0..3 {
                            let idx = y * stride + x * 3 + ch;
                            let saved = buf[idx];
                            buf[idx] ^= 1;
                            if y == 0 && x == 0 && rows == 1 && cols == 1 {
                                assert!(rgb24_block_is_flat(&buf, stride, rows, cols));
                            } else {
                                assert!(!rgb24_block_is_flat(&buf, stride, rows, cols));
                                assert!(!scalar_rgb24_block_is_flat(&buf, stride, rows, cols));
                            }
                            buf[idx] = saved;
                        }
                    }
                }
            }
        }
        assert!(!rgb24_block_is_flat(&[0u8; 3], 3, 0, 1));
        assert!(!rgb24_block_is_flat(&[0u8; 3], 2, 1, 1));
    }

    #[test]
    fn dct8x8_quantize_zigzag_matches_scalar_bit_for_bit() {
        let mut cos_tab = [[0.0f64; 8]; 8];
        let mut cos_tab_t = [[0.0f64; 8]; 8];
        for k in 0..8 {
            let alpha = if k == 0 {
                (1.0 / 8.0f64).sqrt()
            } else {
                (2.0 / 8.0f64).sqrt()
            };
            for n in 0..8 {
                let c =
                    alpha * ((2 * n + 1) as f64 * (k as f64) * std::f64::consts::PI / 16.0).cos();
                cos_tab[k][n] = c;
                cos_tab_t[n][k] = c;
            }
        }
        let mut seed = 0xCAFE_BABEu32;
        for trial in 0..64 {
            let mut block = [0.0f64; 64];
            let mut quant = [1u8; 64];
            for i in 0..64 {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                block[i] = match trial {
                    0 => -128.0,
                    1 => 127.0,
                    2 => {
                        if i % 2 == 0 {
                            127.0
                        } else {
                            -128.0
                        }
                    }
                    _ => f64::from((seed & 255) as i32 - 128),
                };
                quant[i] = ((seed >> 8) % 255 + 1) as u8;
            }
            let expected = scalar_dct8x8_quantize_zigzag_f64(&block, &cos_tab, &quant);
            let actual = dct8x8_quantize_zigzag_f64(&block, &cos_tab, &cos_tab_t, &quant);
            assert_eq!(actual, expected, "trial {trial}");
        }
    }

    #[test]
    fn dct8x8_quantize_zigzag_matches_scalar_on_edges_ties_and_nonfinite_inputs() {
        let mut cos_tab = [[0.0f64; 8]; 8];
        let mut cos_tab_t = [[0.0f64; 8]; 8];
        for k in 0..8 {
            let alpha = if k == 0 {
                (1.0 / 8.0f64).sqrt()
            } else {
                (2.0 / 8.0f64).sqrt()
            };
            for n in 0..8 {
                let c =
                    alpha * ((2 * n + 1) as f64 * (k as f64) * std::f64::consts::PI / 16.0).cos();
                cos_tab[k][n] = c;
                cos_tab_t[n][k] = c;
            }
        }
        let specials = [
            0.0_f64,
            -0.0,
            0.5,
            -0.5,
            1.5,
            -1.5,
            127.0,
            -128.0,
            1023.0,
            -1023.0,
            1023.5,
            -1023.5,
            1024.0,
            -1024.0,
            1e300,
            -1e300,
            f64::NAN,
            -f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::MIN_POSITIVE,
            f64::from_bits(1),
        ];
        let mut seed = 0x1357_9BDFu32;
        for trial in 0..256 {
            let mut block = [0.0f64; 64];
            let mut quant = [1u8; 64];
            for i in 0..64 {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                block[i] = if trial % 3 == 0 {
                    specials[(seed as usize) % specials.len()]
                } else {
                    f64::from((seed & 255) as i32 - 128)
                };
                quant[i] = match trial % 6 {
                    0 => 1,
                    1 => 255,
                    2 => 0,
                    _ => (seed >> 8) as u8,
                };
            }
            let expected = scalar_dct8x8_quantize_zigzag_f64(&block, &cos_tab, &quant);
            let actual = dct8x8_quantize_zigzag_f64(&block, &cos_tab, &cos_tab_t, &quant);
            assert_eq!(actual, expected, "trial {trial}");
        }
        for trial in 0..64 {
            let mut block = [0.0f64; 64];
            let mut weird_cos = [[0.0f64; 8]; 8];
            let mut weird_cos_t = [[0.0f64; 8]; 8];
            let mut quant = [1u8; 64];
            for i in 0..64 {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                block[i] = if seed & 4 == 0 {
                    specials[(seed as usize) % specials.len()]
                } else {
                    f64::from(((seed >> 8) & 255) as i32 - 128)
                };
                let c = match trial % 5 {
                    0 => specials[(seed as usize) % specials.len()],
                    1 => f64::from_bits((u64::from(seed) << 32) | u64::from(seed.rotate_left(7))),
                    2 => f64::from((seed & 255) as i32 - 128) * 0.01,
                    3 => {
                        if i % 2 == 0 {
                            0.0
                        } else {
                            -0.0
                        }
                    }
                    _ => match i % 3 {
                        0 => f64::NAN,
                        1 => f64::INFINITY,
                        _ => -1.0,
                    },
                };
                weird_cos[i / 8][i % 8] = c;
                weird_cos_t[i % 8][i / 8] = c;
                quant[i] = seed as u8;
            }
            let expected = scalar_dct8x8_quantize_zigzag_f64(&block, &weird_cos, &quant);
            let actual = dct8x8_quantize_zigzag_f64(&block, &weird_cos, &weird_cos_t, &quant);
            assert_eq!(actual, expected, "weird cos trial {trial}");
        }
    }
    #[test]
    fn shadow_alpha_tint_rows_matches_scalar_with_strides_and_guards() {
        let (rows, count, src_stride, dst_stride) = (5usize, 9usize, 17usize, 19usize);
        let src: Vec<Pixel> = (0..rows * src_stride)
            .map(|i| Pixel([((i * 7) % 11) as f32 / 10., 0.25, 0.5, if i % 4 == 0 { -0.0 } else { ((i * 13) % 256) as f32 / 255. }]))
            .collect();
        let mut dst = vec![Pixel([9.0, 8.0, 7.0, 6.0]); rows * dst_stride];
        let original = dst.clone();
        for paint in [
            Pixel([0.25, 0.5, 0.75, 0.6]),
            Pixel([-0.0, 1.25, -2.0, 0.375]),
            Pixel([f32::NAN, f32::INFINITY, -f32::INFINITY, 0.5]),
        ] {
            dst.copy_from_slice(&original);
            shadow_alpha_tint_rows(&src, &mut dst, src_stride, dst_stride, rows, count, paint);
            for row in 0..rows {
                for col in 0..dst_stride {
                    let idx = row * dst_stride + col;
                    if col < count {
                        let mut expected = [Pixel::default(); 1];
                        scalar_shadow_alpha_tint_row(
                            &src[row * src_stride + col..row * src_stride + col + 1],
                            &mut expected,
                            paint,
                        );
                        for c in 0..4 {
                            assert_eq!(dst[idx].0[c].to_bits(), expected[0].0[c].to_bits(), "row={row} col={col} c={c}");
                        }
                    } else {
                        assert_eq!(dst[idx].0.map(f32::to_bits), original[idx].0.map(f32::to_bits));
                    }
                }
            }
        }
    }

}
