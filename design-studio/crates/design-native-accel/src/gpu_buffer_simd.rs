//! Cross-platform SIMD GPU buffer dirty-span diffing, 0-ULP `u8 -> f32` unorm8
//! expansion, and padded GPU readback row packing.
//!
//! Backed by C++17 multi-ISA kernels (`csrc/gpu_buffer_simd.cpp`: ARM64 NEON,
//! x86_64 AVX2/SSE2 runtime dispatch, portable C++17 fallback) on native hosts
//! and `core::arch::wasm32` `simd128` intrinsics on WebAssembly.

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_simd_diff_span_4b(
        old_buf: *const u8,
        old_len: usize,
        new_buf: *const u8,
        new_len: usize,
        out_start: *mut usize,
        out_end: *mut usize,
    ) -> i32;
    fn futureox_simd_diff_f32_words(
        mirror: *const u32,
        mirror_len: usize,
        next: *const f32,
        next_len: usize,
        out_first: *mut usize,
        out_end: *mut usize,
    ) -> i32;
    fn futureox_simd_unorm8_to_f32(src: *const u8, dst: *mut f32, count: usize);
    fn futureox_simd_pack_strided_rows(
        src: *const u8,
        src_stride: usize,
        row_bytes: usize,
        rows: usize,
        dst: *mut u8,
    );
}

// Mirrors the static assertions in `csrc/gpu_buffer_simd.cpp`: byte views may
// be 1-byte aligned, while f32/u32 zero-copy casts require matching size and
// natural 4-byte alignment.
const _: () = {
    assert!(core::mem::size_of::<f32>() == 4);
    assert!(core::mem::align_of::<f32>() == 4);
    assert!(core::mem::size_of::<u32>() == 4);
    assert!(core::mem::align_of::<u32>() == 4);
    assert!(core::mem::size_of::<f32>() == core::mem::size_of::<u32>());
    assert!(core::mem::align_of::<f32>() == core::mem::align_of::<u32>());
};

/// Scalar reference oracle for `diff_span_4b`.
pub fn scalar_diff_span_4b(gpu: &[u8], next: &[u8]) -> Option<(usize, usize)> {
    let shared = gpu.len().min(next.len());
    let mut first = 0;
    while first < shared && gpu[first] == next[first] {
        first += 1;
    }
    if first == shared && next.len() <= gpu.len() {
        return None;
    }
    let end = if next.len() > gpu.len() {
        next.len()
    } else {
        let mut end = next.len();
        while end > first && gpu[end - 1] == next[end - 1] {
            end -= 1;
        }
        end
    };
    let first = first & !3;
    let mut end = if end % 4 == 0 { end } else { (end + 3) & !3 };
    if end > next.len() {
        end = next.len();
    }
    (first < end).then_some((first, end))
}

/// Scalar reference oracle for `diff_f32_words`.
pub fn scalar_diff_f32_words(mirror: &[u32], next: &[f32]) -> Option<(usize, usize)> {
    let shared = mirror.len().min(next.len());
    let mut first = 0;
    while first < shared && mirror[first] == next[first].to_bits() {
        first += 1;
    }
    if first == shared && next.len() <= mirror.len() {
        return None;
    }
    let end = if next.len() > mirror.len() {
        next.len()
    } else {
        let mut end = next.len();
        while end > first && mirror[end - 1] == next[end - 1].to_bits() {
            end -= 1;
        }
        end
    };
    (first < end).then_some((first, end))
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod wasm_simd {
    use core::arch::wasm32::{
        f32x4_convert_u32x4, f32x4_div, f32x4_splat, u16x8_extend_high_u8x16,
        u16x8_extend_low_u8x16, u32x4_extend_high_u16x8, u32x4_extend_low_u16x8, v128_any_true,
        v128_load, v128_or, v128_store, v128_xor,
    };

    #[inline]
    pub fn diff_span_4b(gpu: &[u8], next: &[u8]) -> Option<(usize, usize)> {
        let shared = gpu.len().min(next.len());
        let mut first = 0;
        while first + 64 <= shared {
            // SAFETY: `first + 64 <= shared` guarantees 64 readable bytes in both slices.
            let diff = unsafe {
                let d0 = v128_xor(
                    v128_load(gpu.as_ptr().add(first).cast()),
                    v128_load(next.as_ptr().add(first).cast()),
                );
                let d1 = v128_xor(
                    v128_load(gpu.as_ptr().add(first + 16).cast()),
                    v128_load(next.as_ptr().add(first + 16).cast()),
                );
                let d2 = v128_xor(
                    v128_load(gpu.as_ptr().add(first + 32).cast()),
                    v128_load(next.as_ptr().add(first + 32).cast()),
                );
                let d3 = v128_xor(
                    v128_load(gpu.as_ptr().add(first + 48).cast()),
                    v128_load(next.as_ptr().add(first + 48).cast()),
                );
                v128_any_true(v128_or(v128_or(d0, d1), v128_or(d2, d3)))
            };
            if diff {
                break;
            }
            first += 64;
        }
        while first < shared && gpu[first] == next[first] {
            first += 1;
        }
        if first == shared && next.len() <= gpu.len() {
            return None;
        }
        let end = if next.len() > gpu.len() {
            next.len()
        } else {
            let mut end = next.len();
            while end - first >= 64 {
                let block = end - 64;
                // SAFETY: `block >= first` and `block + 64 == end <= shared`.
                let diff = unsafe {
                    let d0 = v128_xor(
                        v128_load(gpu.as_ptr().add(block).cast()),
                        v128_load(next.as_ptr().add(block).cast()),
                    );
                    let d1 = v128_xor(
                        v128_load(gpu.as_ptr().add(block + 16).cast()),
                        v128_load(next.as_ptr().add(block + 16).cast()),
                    );
                    let d2 = v128_xor(
                        v128_load(gpu.as_ptr().add(block + 32).cast()),
                        v128_load(next.as_ptr().add(block + 32).cast()),
                    );
                    let d3 = v128_xor(
                        v128_load(gpu.as_ptr().add(block + 48).cast()),
                        v128_load(next.as_ptr().add(block + 48).cast()),
                    );
                    v128_any_true(v128_or(v128_or(d0, d1), v128_or(d2, d3)))
                };
                if diff {
                    break;
                }
                end = block;
            }
            while end > first && gpu[end - 1] == next[end - 1] {
                end -= 1;
            }
            end
        };
        let first = first & !3;
        let mut end = if end % 4 == 0 { end } else { (end + 3) & !3 };
        if end > next.len() {
            end = next.len();
        }
        (first < end).then_some((first, end))
    }

    #[inline]
    pub fn unorm8_to_f32_slice(src: &[u8], dst: &mut [f32]) {
        assert_eq!(src.len(), dst.len());
        let denom = f32x4_splat(255.0);
        let mut i = 0;
        while i + 16 <= src.len() {
            // SAFETY: `i + 16 <= src.len() == dst.len()`.
            unsafe {
                let b = v128_load(src.as_ptr().add(i).cast());
                let lo16 = u16x8_extend_low_u8x16(b);
                let hi16 = u16x8_extend_high_u8x16(b);
                let f0 = f32x4_div(f32x4_convert_u32x4(u32x4_extend_low_u16x8(lo16)), denom);
                let f1 = f32x4_div(f32x4_convert_u32x4(u32x4_extend_high_u16x8(lo16)), denom);
                let f2 = f32x4_div(f32x4_convert_u32x4(u32x4_extend_low_u16x8(hi16)), denom);
                let f3 = f32x4_div(f32x4_convert_u32x4(u32x4_extend_high_u16x8(hi16)), denom);
                v128_store(dst.as_mut_ptr().add(i).cast(), f0);
                v128_store(dst.as_mut_ptr().add(i + 4).cast(), f1);
                v128_store(dst.as_mut_ptr().add(i + 8).cast(), f2);
                v128_store(dst.as_mut_ptr().add(i + 12).cast(), f3);
            }
            i += 16;
        }
        for k in i..src.len() {
            dst[k] = f32::from(src[k]) / 255.0;
        }
    }
}

/// Find the minimal 4-byte-aligned dirty byte range `(start, end)` in `next`
/// relative to `gpu` using 64-byte NEON / AVX2 / SSE2 / WASM `simd128` scans.
#[inline]
pub fn diff_span_4b(gpu: &[u8], next: &[u8]) -> Option<(usize, usize)> {
    if next.is_empty() {
        return None;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // Measured crossover: scalar wins below 32 bytes for clean/dirty spans.
        if gpu.len().max(next.len()) < 32 {
            return scalar_diff_span_4b(gpu, next);
        }
        let mut start = 0usize;
        let mut end = 0usize;
        // SAFETY: `gpu` and `next` are valid slices and `start`/`end` are stack locals.
        let changed = unsafe {
            futureox_simd_diff_span_4b(
                gpu.as_ptr(),
                gpu.len(),
                next.as_ptr(),
                next.len(),
                &mut start,
                &mut end,
            )
        };
        if changed != 0 {
            Some((start, end))
        } else {
            None
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_simd::diff_span_4b(gpu, next)
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        scalar_diff_span_4b(gpu, next)
    }
}

/// Find the minimal dirty 32-bit word range `(first, end)` comparing IEEE-754
/// bits in `mirror` against `next`.
#[inline]
pub fn diff_f32_words(mirror: &[u32], next: &[f32]) -> Option<(usize, usize)> {
    if next.is_empty() {
        return None;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // Measured crossover: scalar wins below 32 words when comparing dirty ranges.
        if mirror.len().max(next.len()) < 32 {
            return scalar_diff_f32_words(mirror, next);
        }
        let mut first = 0usize;
        let mut end = 0usize;
        // SAFETY: `mirror` (`u32`) and `next` (`f32`) are valid 4-byte-aligned slices.
        let changed = unsafe {
            futureox_simd_diff_f32_words(
                mirror.as_ptr(),
                mirror.len(),
                next.as_ptr(),
                next.len(),
                &mut first,
                &mut end,
            )
        };
        if changed != 0 {
            Some((first, end))
        } else {
            None
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        // SAFETY: `u32` and `f32` are plain 4-byte types on little-endian `wasm32`.
        let gpu_bytes =
            unsafe { core::slice::from_raw_parts(mirror.as_ptr().cast::<u8>(), mirror.len() * 4) };
        let next_bytes =
            unsafe { core::slice::from_raw_parts(next.as_ptr().cast::<u8>(), next.len() * 4) };
        wasm_simd::diff_span_4b(gpu_bytes, next_bytes).map(|(s, e)| (s / 4, e / 4))
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        scalar_diff_f32_words(mirror, next)
    }
}

/// Copy `next`'s raw IEEE-754 `u32` bit patterns directly into `dst`.
#[inline]
pub fn copy_f32_bits_to_u32(src: &[f32], dst: &mut [u32]) {
    assert_eq!(src.len(), dst.len());
    if src.is_empty() {
        return;
    }
    // SAFETY: `f32` and `u32` have identical size (4), alignment (4), and bit validity,
    // and `src` and `dst` are non-overlapping Rust slices (`&[f32]` vs `&mut [u32]`).
    unsafe {
        core::ptr::copy_nonoverlapping(src.as_ptr().cast::<u32>(), dst.as_mut_ptr(), src.len());
    }
}

/// Append raw little-endian bytes of `data: &[f32]` onto `out` in a single copy.
#[inline]
pub fn extend_f32_le_bytes(out: &mut Vec<u8>, data: &[f32]) {
    if data.is_empty() {
        return;
    }
    #[cfg(target_endian = "little")]
    {
        // SAFETY: On little-endian hosts (x86_64, aarch64, wasm32), `f32` in memory is
        // already its exact IEEE-754 little-endian 4-byte representation.
        let bytes =
            unsafe { core::slice::from_raw_parts(data.as_ptr().cast::<u8>(), data.len() * 4) };
        out.extend_from_slice(bytes);
    }
    #[cfg(not(target_endian = "little"))]
    {
        out.reserve(data.len() * 4);
        for &v in data {
            out.extend_from_slice(&v.to_le_bytes());
        }
    }
}

/// Borrow `data` as its exact little-endian IEEE-754 byte view without copying.
///
/// Returns `None` on big-endian targets so callers keep their explicit
/// little-endian conversion there. The returned read-only slice is tied to
/// `data`'s lifetime; mutating or dropping the source while the view is live is
/// prevented by Rust's borrow checker.
#[inline]
pub fn f32_le_bytes(data: &[f32]) -> Option<&[u8]> {
    #[cfg(target_endian = "little")]
    {
        // SAFETY: On little-endian targets an `f32`'s in-memory bytes are its
        // exact IEEE-754 little-endian representation. `u8` has alignment 1,
        // `data` is readable for `data.len() * 4` bytes, and the shared borrow
        // keeps the source alive for the returned slice's lifetime.
        Some(unsafe { core::slice::from_raw_parts(data.as_ptr().cast::<u8>(), data.len() * 4) })
    }
    #[cfg(not(target_endian = "little"))]
    {
        let _ = data;
        None
    }
}

/// Borrow `bytes` as its exact little-endian IEEE-754 float view without copying.
///
/// Returns `None` on big-endian targets or when the byte slice is not aligned
/// or not a multiple of four bytes, so callers keep their scalar fallback.
#[inline]
pub fn f32_le_slice(bytes: &[u8]) -> Option<&[f32]> {
    #[cfg(target_endian = "little")]
    {
        if bytes.len() % 4 != 0 || (bytes.as_ptr() as usize) % std::mem::align_of::<f32>() != 0 {
            return None;
        }
        // SAFETY: Alignment and length are checked above; every bit pattern is
        // a valid `f32`, and the shared borrow keeps the source bytes alive.
        Some(unsafe { core::slice::from_raw_parts(bytes.as_ptr().cast::<f32>(), bytes.len() / 4) })
    }
    #[cfg(not(target_endian = "little"))]
    {
        let _ = bytes;
        None
    }
}

/// Convert `src: &[u8]` into `dst: &mut [f32]` via exact 0-ULP `f32::from(b) / 255.0`.
#[inline]
pub fn unorm8_to_f32_slice(src: &[u8], dst: &mut [f32]) {
    assert_eq!(src.len(), dst.len());
    if src.is_empty() {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // Measured crossover: native wins from 16 bytes; scalar is faster below.
        if src.len() < 16 {
            for (o, &b) in dst.iter_mut().zip(src.iter()) {
                *o = f32::from(b) / 255.0;
            }
            return;
        }
        // SAFETY: `src` and `dst` have equal length `src.len()` and do not alias.
        unsafe {
            futureox_simd_unorm8_to_f32(src.as_ptr(), dst.as_mut_ptr(), src.len());
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_simd::unorm8_to_f32_slice(src, dst);
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        for (o, &b) in dst.iter_mut().zip(src.iter()) {
            *o = f32::from(b) / 255.0;
        }
    }
}

/// Allocate a `Vec<f32>` containing exact 0-ULP `f32::from(b) / 255.0` values.
#[inline]
pub fn unorm8_to_f32_vec(src: &[u8]) -> Vec<f32> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        // Allocation-including crossover differs from slice fill: scalar wins at 1 byte.
        if src.len() < 2 {
            return src.iter().map(|&b| f32::from(b) / 255.0).collect();
        }
        let mut out: Vec<f32> = Vec::with_capacity(src.len());
        // SAFETY: `out` has capacity for `src.len()` `f32`s and the C kernel
        // writes every element before `set_len`. No allocation or panic occurs
        // between the write and length publication.
        unsafe {
            futureox_simd_unorm8_to_f32(src.as_ptr(), out.as_mut_ptr(), src.len());
            out.set_len(src.len());
        }
        out
    }
    #[cfg(target_arch = "wasm32")]
    {
        let mut out = vec![0.0_f32; src.len()];
        unorm8_to_f32_slice(src, &mut out);
        out
    }
}

/// Append `rows` strided rows (`row_bytes` bytes from each `src_stride`-byte row in `src`)
/// onto `out`, reserving exact capacity once.
pub fn append_strided_rows(
    src: &[u8],
    src_stride: usize,
    row_bytes: usize,
    rows: usize,
    out: &mut Vec<u8>,
) -> Result<(), String> {
    if rows == 0 || row_bytes == 0 {
        return Ok(());
    }
    if row_bytes > src_stride {
        return Err("GPU readback row_bytes exceeds padded stride".into());
    }
    let required_src = rows
        .checked_mul(src_stride)
        .ok_or_else(|| "GPU readback source stride overflow".to_string())?;
    if src.len() < required_src {
        return Err("GPU readback mapped buffer shorter than expected rows".into());
    }
    let total_out = rows
        .checked_mul(row_bytes)
        .ok_or_else(|| "GPU readback output size overflow".to_string())?;
    let base = out.len();
    let new_len = base
        .checked_add(total_out)
        .ok_or_else(|| "GPU readback output length overflow".to_string())?;
    out.try_reserve(total_out)
        .map_err(|_| "Cannot allocate GPU readback output".to_string())?;
    if row_bytes == src_stride {
        out.extend_from_slice(&src[..total_out]);
        return Ok(());
    }
    // Reserve once and pack directly into uninitialized tail capacity: the
    // previous `resize(..., 0)` zero-filled every output byte only for the
    // native copy kernel to overwrite all of it immediately.
    let dst = unsafe { out.as_mut_ptr().add(base) };
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `src` has at least `rows * src_stride` readable bytes and
        // `out` has `total_out` spare bytes at `dst`; the kernel fills them all.
        unsafe {
            futureox_simd_pack_strided_rows(src.as_ptr(), src_stride, row_bytes, rows, dst);
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        // SAFETY: both regions are valid for `rows * row_bytes` bytes and do
        // not overlap (`src` and `out` are distinct borrows); each row writes
        // exactly `row_bytes` initialized bytes.
        unsafe {
            for r in 0..rows {
                core::ptr::copy_nonoverlapping(
                    src.as_ptr().add(r * src_stride),
                    dst.add(r * row_bytes),
                    row_bytes,
                );
            }
        }
    }
    // SAFETY: the branches above initialized exactly `total_out` bytes.
    unsafe {
        out.set_len(new_len);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simd_diff_span_4b_matches_scalar_across_block_boundaries_and_lengths() {
        for len in [0usize, 4, 12, 16, 60, 64, 68, 128, 260, 1028] {
            let base: Vec<u8> = (0..len).map(|i| ((i * 37 + 11) & 0xFF) as u8).collect();
            assert_eq!(diff_span_4b(&base, &base), None);
            if len >= 8 {
                assert_eq!(diff_span_4b(&base, &base[..len - 4]), None);
                assert_eq!(
                    diff_span_4b(&base[..len - 4], &base),
                    scalar_diff_span_4b(&base[..len - 4], &base)
                );
            }
            for pos in (0..len).step_by(3) {
                let mut edited = base.clone();
                edited[pos] ^= 0x80;
                assert_eq!(
                    diff_span_4b(&base, &edited),
                    scalar_diff_span_4b(&base, &edited),
                    "single-byte edit len={len} pos={pos}"
                );
                for pos2 in [pos, (pos + 19).min(len - 1), len - 1] {
                    let mut two = edited.clone();
                    two[pos2] ^= 0x01;
                    assert_eq!(
                        diff_span_4b(&base, &two),
                        scalar_diff_span_4b(&base, &two),
                        "two-byte edit len={len} pos={pos}..{pos2}"
                    );
                }
            }
        }
    }

    #[test]
    fn simd_diff_f32_words_distinguishes_signed_zero_and_nan_payloads() {
        let next = vec![0.0_f32, 1.5, -2.25, f32::from_bits(0x7fc0_0001), 42.0];
        let mut mirror = vec![0_u32; next.len()];
        copy_f32_bits_to_u32(&next, &mut mirror);
        assert_eq!(diff_f32_words(&mirror, &next), None);

        // -0.0f differs in IEEE bits from +0.0f and MUST be detected!
        let mut neg_zero = next.clone();
        neg_zero[0] = -0.0_f32;
        assert_eq!(
            diff_f32_words(&mirror, &neg_zero),
            scalar_diff_f32_words(&mirror, &neg_zero)
        );
        assert_eq!(diff_f32_words(&mirror, &neg_zero), Some((0, 1)));

        // Distinct NaN payload bits MUST be detected!
        let mut nan_edit = next.clone();
        nan_edit[3] = f32::from_bits(0x7fc0_0002);
        assert_eq!(diff_f32_words(&mirror, &nan_edit), Some((3, 4)));
    }

    #[test]
    fn simd_unorm8_to_f32_is_zero_ulp_for_every_byte_value_and_tail_length() {
        let all_bytes: Vec<u8> = (0..=255u8).collect();
        let got = unorm8_to_f32_vec(&all_bytes);
        for b in 0..=255u8 {
            let expected = (f32::from(b) / 255.0).to_bits();
            assert_eq!(
                got[b as usize].to_bits(),
                expected,
                "byte {b} differed by >= 1 ULP"
            );
        }
        for len in 0..=71 {
            let slice = &all_bytes[..len];
            let actual = unorm8_to_f32_vec(slice);
            for (i, &b) in slice.iter().enumerate() {
                assert_eq!(actual[i].to_bits(), (f32::from(b) / 255.0).to_bits());
            }
        }
    }

    #[test]
    fn compensated_unorm255_fma_constants_match_division_for_every_byte() {
        const R_HI: f32 = 1.0 / 255.0;
        const R_LO: f32 = -2.319175824e-10;
        // Mirrors unorm255_simd.hpp: blend zero lanes back to the input so
        // IEEE signed zero survives the reciprocal multiply-add.
        fn convert(x: f32) -> f32 {
            let fast = x.mul_add(R_HI, x * R_LO);
            if x == 0.0 { x } else { fast }
        }
        for byte in 0..=255u8 {
            let x = f32::from(byte);
            assert_eq!(
                convert(x).to_bits(),
                (x / 255.0_f32).to_bits(),
                "byte {byte} differed from exact division"
            );
        }
        assert_eq!(convert(-0.0).to_bits(), (-0.0_f32 / 255.0_f32).to_bits());
    }

    #[test]
    fn strided_rows_and_extend_f32_le_match_reference() {
        let floats = [1.0_f32, -0.0, 3.5, f32::INFINITY, -123.456];
        let mut fast = Vec::new();
        extend_f32_le_bytes(&mut fast, &floats);
        let reference: Vec<u8> = floats.iter().flat_map(|f| f.to_le_bytes()).collect();
        assert_eq!(fast, reference);

        let src: Vec<u8> = (0..(256 * 5)).map(|i| (i % 251) as u8).collect();
        let mut packed = vec![9_u8, 8, 7];
        append_strided_rows(&src, 256, 100, 5, &mut packed).unwrap();
        let mut expected = vec![9_u8, 8, 7];
        for row in src.chunks_exact(256).take(5) {
            expected.extend_from_slice(&row[..100]);
        }
        assert_eq!(packed, expected);
        assert!(append_strided_rows(&src, 64, 100, 1, &mut packed).is_err());
    }

    #[test]
    fn f32_le_bytes_borrows_exact_bits_without_copying_for_edge_values_and_tail_lengths() {
        let edge = [
            0.0_f32,
            -0.0,
            f32::from_bits(0x0000_0001), // smallest positive subnormal
            f32::from_bits(0x007f_ffff), // largest subnormal
            f32::from_bits(0x7fc0_0001), // NaN payload
            f32::from_bits(0xffc0_1234), // negative NaN payload
            1.5,
        ];
        for len in [0usize, 1, 2, 3, 4, 5, 7] {
            let data: Vec<f32> = (0..len).map(|i| edge[i % edge.len()]).collect();
            let mut extended = Vec::new();
            extend_f32_le_bytes(&mut extended, &data);
            let reference: Vec<u8> = data.iter().flat_map(|v| v.to_le_bytes()).collect();
            assert_eq!(extended, reference);
            match f32_le_bytes(&data) {
                Some(bytes) => {
                    assert_eq!(bytes, extended.as_slice());
                    assert_eq!(bytes.len(), data.len() * 4);
                    assert_eq!(bytes.as_ptr(), data.as_ptr().cast::<u8>());
                    assert_eq!(
                        bytes.as_ptr() as usize,
                        data.as_ptr() as usize,
                        "the byte view must borrow instead of copying"
                    );
                }
                None => assert!(cfg!(not(target_endian = "little"))),
            }
        }
    }

    #[test]
    fn f32_le_slice_validates_length_and_f32_alignment() {
        let _ = (size_of::<f32>(), align_of::<f32>());
        assert_eq!(size_of::<f32>(), size_of::<u32>());
        assert_eq!(align_of::<f32>(), align_of::<u32>());
        assert_eq!(size_of::<f32>(), 4);
        assert_eq!(align_of::<f32>(), 4);

        #[cfg(target_endian = "little")]
        {
            #[repr(align(16))]
            struct AlignedBytes([u8; 64]);
            let mut buf = AlignedBytes([0_u8; 64]);
            for (i, b) in buf.0.iter_mut().enumerate() {
                *b = i as u8;
            }
            let view = f32_le_slice(&buf.0[..16]).expect("aligned 16-byte view");
            assert_eq!(view.len(), 4);
            assert_eq!(view[0].to_bits(), u32::from_le_bytes([0, 1, 2, 3]));
            assert!(f32_le_slice(&buf.0[..15]).is_none());
            assert!(f32_le_slice(&buf.0[1..17]).is_none());
            assert!(f32_le_slice(&buf.0[2..18]).is_none());
            assert!(f32_le_slice(&buf.0[3..19]).is_none());
            // 4-byte alignment is sufficient; 16-byte alignment is not required.
            assert_eq!(f32_le_slice(&buf.0[4..20]).unwrap().len(), 4);
        }
    }
}
