//! Safe wrappers for the byte-exact PNG row expansion kernels in
//! `csrc/image_row_simd.cpp` and `csrc/aarch64_image_row_kernels.S`.
//!
//! Callers retain the pure-Rust loops as the WASM and differential reference.
//! Each wrapper processes `min(src capacity, dst capacity)` complete pixels
//! and never reads or writes beyond those slice bounds.

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_cpp_simd_rgb8_to_rgba8(src: *const u8, dst: *mut u8, pixel_count: usize);
    fn futureox_cpp_simd_ga8_to_rgba8(src: *const u8, dst: *mut u8, pixel_count: usize);
    fn futureox_cpp_simd_gray8_to_rgba8(src: *const u8, dst: *mut u8, pixel_count: usize);
    fn futureox_cpp_simd_u16be_to_native(src: *const u8, dst: *mut u16, sample_count: usize);
    fn futureox_cpp_simd_rgba8_to_rgba16be(src: *const u8, dst: *mut u8, byte_count: usize);
}

/// Scalar reference: RGB8 -> straight RGBA8 (alpha 0xFF).
#[inline]
pub fn scalar_rgb8_to_rgba8(src: &[u8], dst: &mut [u8]) {
    for (p, out) in src.chunks_exact(3).zip(dst.chunks_exact_mut(4)) {
        out[0] = p[0];
        out[1] = p[1];
        out[2] = p[2];
        out[3] = 0xFF;
    }
}

/// Scalar reference: GrayscaleAlpha8 -> straight RGBA8 (G,G,G,A).
#[inline]
pub fn scalar_ga8_to_rgba8(src: &[u8], dst: &mut [u8]) {
    for (p, out) in src.chunks_exact(2).zip(dst.chunks_exact_mut(4)) {
        out[0] = p[0];
        out[1] = p[0];
        out[2] = p[0];
        out[3] = p[1];
    }
}

/// Scalar reference: Grayscale8 -> straight RGBA8 (G,G,G,0xFF).
#[inline]
pub fn scalar_gray8_to_rgba8(src: &[u8], dst: &mut [u8]) {
    for (&v, out) in src.iter().zip(dst.chunks_exact_mut(4)) {
        out[0] = v;
        out[1] = v;
        out[2] = v;
        out[3] = 0xFF;
    }
}

/// RGB8 (3 bytes/pixel) -> straight RGBA8 (4 bytes/pixel, alpha 0xFF).
#[inline]
pub fn rgb8_to_rgba8(src: &[u8], dst: &mut [u8]) {
    let pixels = (src.len() / 3).min(dst.len() / 4);
    if pixels == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `pixels` bounds every source read (3 bytes/pixel) and every
        // destination write (4 bytes/pixel) within the live slices.
        unsafe {
            futureox_cpp_simd_rgb8_to_rgba8(src.as_ptr(), dst.as_mut_ptr(), pixels);
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_rgb8_to_rgba8(&src[..pixels * 3], &mut dst[..pixels * 4]);
    }
}

/// GrayscaleAlpha8 (2 bytes/pixel) -> straight RGBA8 (4 bytes/pixel).
#[inline]
pub fn ga8_to_rgba8(src: &[u8], dst: &mut [u8]) {
    let pixels = (src.len() / 2).min(dst.len() / 4);
    if pixels == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `pixels` bounds every source read (2 bytes/pixel) and every
        // destination write (4 bytes/pixel) within the live slices.
        unsafe {
            futureox_cpp_simd_ga8_to_rgba8(src.as_ptr(), dst.as_mut_ptr(), pixels);
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_ga8_to_rgba8(&src[..pixels * 2], &mut dst[..pixels * 4]);
    }
}

/// Grayscale8 (1 byte/pixel) -> straight RGBA8 (4 bytes/pixel, alpha 0xFF).
#[inline]
pub fn gray8_to_rgba8(src: &[u8], dst: &mut [u8]) {
    let pixels = src.len().min(dst.len() / 4);
    if pixels == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `pixels` bounds every source read (1 byte/pixel) and every
        // destination write (4 bytes/pixel) within the live slices.
        unsafe {
            futureox_cpp_simd_gray8_to_rgba8(src.as_ptr(), dst.as_mut_ptr(), pixels);
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_gray8_to_rgba8(&src[..pixels], &mut dst[..pixels * 4]);
    }
}

/// Scalar reference: big-endian 16-bit PNG samples -> native `u16` words.
#[inline]
pub fn scalar_u16be_to_native(src: &[u8], dst: &mut [u16]) {
    for (pair, out) in src.chunks_exact(2).zip(dst.iter_mut()) {
        *out = u16::from_be_bytes([pair[0], pair[1]]);
    }
}

/// Big-endian 16-bit PNG samples -> native `u16` words.
#[inline]
pub fn u16be_to_native(src: &[u8], dst: &mut [u16]) {
    let samples = (src.len() / 2).min(dst.len());
    if samples == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `samples` bounds all `2 * samples` source bytes and `samples`
        // destination words within the live slices.
        unsafe {
            futureox_cpp_simd_u16be_to_native(src.as_ptr(), dst.as_mut_ptr(), samples);
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_u16be_to_native(&src[..samples * 2], &mut dst[..samples]);
    }
}

/// Scalar reference: duplicate each RGBA8 byte into 16-bit big-endian samples.
#[inline]
pub fn scalar_rgba8_to_rgba16be(src: &[u8], dst: &mut [u8]) {
    for (&value, out) in src.iter().zip(dst.chunks_exact_mut(2)) {
        out[0] = value;
        out[1] = value;
    }
}

/// Expand each 8-bit RGBA byte into its 16-bit big-endian `(v * 257)` value.
#[inline]
pub fn rgba8_to_rgba16be(src: &[u8], dst: &mut [u8]) {
    let bytes = src.len().min(dst.len() / 2);
    if bytes == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: `bytes` bounds all source reads and `2 * bytes` destination
        // writes within the live slices.
        unsafe {
            futureox_cpp_simd_rgba8_to_rgba16be(src.as_ptr(), dst.as_mut_ptr(), bytes);
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_rgba8_to_rgba16be(&src[..bytes], &mut dst[..bytes * 2]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(len: usize, seed: u32) -> Vec<u8> {
        let mut state = seed;
        (0..len)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (state >> 16) as u8
            })
            .collect()
    }

    fn verify(
        pixels: usize,
        src_per_pixel: usize,
        native: fn(&[u8], &mut [u8]),
        scalar: fn(&[u8], &mut [u8]),
    ) {
        let src = bytes(pixels * src_per_pixel + 2, pixels as u32 ^ 0x51A7);
        let mut expected = vec![0xA5u8; pixels * 4 + 8];
        let mut actual = expected.clone();
        scalar(&src[..pixels * src_per_pixel], &mut expected[..pixels * 4]);
        native(&src[..pixels * src_per_pixel], &mut actual[..pixels * 4]);
        assert_eq!(actual, expected, "pixels={pixels}");
        // Offsets exercise byte alignment and verify neighboring sentinels.
        for offset in 1..4usize {
            let mut shifted_expected = vec![0x5Au8; pixels * 4 + offset + 5];
            let mut shifted_actual = shifted_expected.clone();
            scalar(
                &src[..pixels * src_per_pixel],
                &mut shifted_expected[offset..offset + pixels * 4],
            );
            native(
                &src[..pixels * src_per_pixel],
                &mut shifted_actual[offset..offset + pixels * 4],
            );
            assert_eq!(
                shifted_actual, shifted_expected,
                "pixels={pixels} offset={offset}"
            );
        }
    }

    #[test]
    fn row_expansion_matches_scalar_oracle_for_all_lengths_and_alignment_offsets() {
        let counts = [
            0usize, 1, 2, 3, 4, 5, 6, 7, 8, 15, 16, 17, 31, 32, 33, 47, 48, 49, 63, 64, 65, 127,
            128, 129, 257,
        ];
        for &pixels in &counts {
            verify(pixels, 3, rgb8_to_rgba8, scalar_rgb8_to_rgba8);
            verify(pixels, 2, ga8_to_rgba8, scalar_ga8_to_rgba8);
            verify(pixels, 1, gray8_to_rgba8, scalar_gray8_to_rgba8);
        }
    }

    #[test]
    fn row_expansion_uses_minimum_complete_pixel_capacity_without_touching_tail() {
        let mut out = vec![0xCCu8; 26];
        rgb8_to_rgba8(&[1, 2, 3, 4, 5, 6, 7, 8], &mut out);
        assert_eq!(&out[..8], &[1, 2, 3, 255, 4, 5, 6, 255]);
        assert!(out[8..].iter().all(|&b| b == 0xCC));

        let mut out = vec![0xCCu8; 13];
        ga8_to_rgba8(&[9, 8, 7], &mut out);
        assert_eq!(&out[..4], &[9, 9, 9, 8]);
        assert!(out[4..].iter().all(|&b| b == 0xCC));

        let mut out = vec![0xCCu8; 11];
        gray8_to_rgba8(&[6, 5, 4], &mut out);
        assert_eq!(&out[..8], &[6, 6, 6, 255, 5, 5, 5, 255]);
        assert!(out[8..].iter().all(|&b| b == 0xCC));
    }

    #[test]
    fn u16be_to_native_matches_scalar_for_all_values_and_tails() {
        let mut all = Vec::with_capacity(65536 * 2);
        for value in 0u32..=0xFFFF {
            all.extend_from_slice(&(value as u16).to_be_bytes());
        }
        all.extend_from_slice(&[0xAB]);
        let mut expected = vec![0u16; 65536];
        for (i, slot) in expected.iter_mut().enumerate() {
            *slot = i as u16;
        }
        let mut actual = vec![0xCCu16; 65536 + 2];
        scalar_u16be_to_native(&all[..65536 * 2], &mut actual[..65536]);
        assert_eq!(actual[..65536], expected);
        actual.fill(0xCCCC);
        u16be_to_native(&all, &mut actual[..65536]);
        assert_eq!(actual[..65536], expected);
        assert_eq!(actual[65536..], [0xCCCC, 0xCCCC]);
        for count in [0usize, 1, 2, 3, 7, 8, 9, 15, 16, 17, 31, 32, 33] {
            let mut src = bytes(count * 2 + 1, count as u32 + 9);
            src.truncate(count * 2 + 1);
            let mut got = vec![0u16; count + 1];
            let mut want = vec![0u16; count + 1];
            scalar_u16be_to_native(&src[..count * 2], &mut want[..count]);
            u16be_to_native(&src[..count * 2], &mut got[..count]);
            assert_eq!(got, want, "count={count}");
        }
    }

    #[test]
    fn rgba8_to_rgba16be_matches_scalar_for_all_bytes_and_tails() {
        let all: Vec<u8> = (0u32..=255).map(|v| v as u8).collect();
        let mut expected = vec![0xCCu8; 512 + 4];
        let mut actual = expected.clone();
        scalar_rgba8_to_rgba16be(&all, &mut expected[..512]);
        rgba8_to_rgba16be(&all, &mut actual[..512]);
        assert_eq!(actual, expected);
        for byte in 0..=255u16 {
            assert_eq!(&actual[byte as usize * 2..][..2], &[byte as u8, byte as u8]);
        }
        assert!(actual[512..].iter().all(|&b| b == 0xCC));
        for len in [0usize, 1, 2, 3, 15, 16, 17, 31, 32, 33, 63, 64, 65] {
            let src = bytes(len, len as u32 + 33);
            let mut got = vec![0x5Au8; len * 2 + 3];
            let mut want = got.clone();
            scalar_rgba8_to_rgba16be(&src, &mut want[..len * 2]);
            rgba8_to_rgba16be(&src, &mut got[..len * 2]);
            assert_eq!(got, want, "len={len}");
        }
    }
}
