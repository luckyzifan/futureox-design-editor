//! Multi-architecture C11 SIMD PNG row unfilter (`0=None, 1=Sub, 2=Up,
//! 3=Average, 4=Paeth`) and IEEE-754 unit-exponent scan wrappers.
//!
//! Pure-Rust scalar references serve WASM builds and differential tests.

#[inline(always)]
fn scalar_paeth(a: u8, b: u8, c: u8) -> u8 {
    let (a, b, c) = (i16::from(a), i16::from(b), i16::from(c));
    let p = a + b - c;
    let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
    if pa <= pb && pa <= pc {
        a as u8
    } else if pb <= pc {
        b as u8
    } else {
        c as u8
    }
}

/// Scalar reference PNG row unfilter (`PDF /Predictor 10..=15` / RFC 2083).
/// Returns `true` on success, or `false` on malformed dimensions or an
/// unsupported filter byte (`> 4`).
pub fn scalar_png_unfilter_rows(src: &[u8], row_bytes: usize, bpp: usize, dst: &mut [u8]) -> bool {
    if row_bytes == 0 || bpp == 0 || src.is_empty() {
        return false;
    }
    let Some(src_stride) = row_bytes.checked_add(1) else {
        return false;
    };
    if !src.len().is_multiple_of(src_stride) {
        return false;
    }
    let rows = src.len() / src_stride;
    if rows.checked_mul(row_bytes) != Some(dst.len()) {
        return false;
    }
    for r in 0..rows {
        let srow = &src[r * src_stride..(r + 1) * src_stride];
        let filter = srow[0];
        let payload = &srow[1..];
        let out_start = r * row_bytes;
        let prev_start = r.checked_sub(1).map(|pr| pr * row_bytes);
        for (i, &v) in payload.iter().enumerate() {
            let left = if i >= bpp {
                dst[out_start + i - bpp]
            } else {
                0
            };
            let (up, upper_left) = match prev_start {
                Some(base) => (
                    dst[base + i],
                    if i >= bpp { dst[base + i - bpp] } else { 0 },
                ),
                None => (0, 0),
            };
            let byte = match filter {
                0 => v,
                1 => v.wrapping_add(left),
                2 => v.wrapping_add(up),
                3 => v.wrapping_add(((u16::from(left) + u16::from(up)) / 2) as u8),
                4 => v.wrapping_add(scalar_paeth(left, up, upper_left)),
                _ => return false,
            };
            dst[out_start + i] = byte;
        }
    }
    true
}

/// Scalar reference scanner for raw IEEE-754 `f32` bit bounds in `[+0.0, 1.0]`.
/// Returns `Some((max_bits, min_nonzero_bits))` iff every sample satisfies
/// `bits <= 0x3F80_0000`, where `min_nonzero_bits == u32::MAX` when all samples
/// are `+0.0`.
#[inline]
pub fn scalar_f32_unit_exponent_bounds(data: &[f32]) -> Option<(u32, u32)> {
    const BLOCK: usize = 64;
    let mut hi = [0_u32; 4];
    let mut lo = [u32::MAX; 4];
    let (blocks, tail) = data.as_chunks::<BLOCK>();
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
            return None;
        }
    }
    let mut max_bits = hi.into_iter().max().unwrap_or(0);
    let mut min_minus1 = lo.into_iter().min().unwrap_or(u32::MAX);
    for value in tail {
        let bits = value.to_bits();
        max_bits = max_bits.max(bits);
        min_minus1 = min_minus1.min(bits.wrapping_sub(1));
    }
    if max_bits > 0x3f80_0000 {
        return None;
    }
    Some((max_bits, min_minus1.saturating_add(1)))
}

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_simd_png_unfilter_rows(
        src: *const u8,
        src_len: usize,
        row_bytes: usize,
        bpp: usize,
        dst: *mut u8,
        dst_len: usize,
    ) -> i32;
    fn futureox_simd_f32_unit_exponent_bounds(
        data: *const f32,
        count: usize,
        out_max_bits: *mut u32,
        out_min_nonzero_bits: *mut u32,
    ) -> i32;
}

/// Undo PNG row filters (`0=None, 1=Sub, 2=Up, 3=Average, 4=Paeth`) across all
/// rows in `src` into `dst`. Accelerated by C11 NEON/AVX2/SSE2 on native hosts;
/// falls back to the bit-identical scalar reference on WASM.
#[inline]
pub fn png_unfilter_rows(src: &[u8], row_bytes: usize, bpp: usize, dst: &mut [u8]) -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if row_bytes == 0 || bpp == 0 || src.is_empty() {
            return false;
        }
        // SAFETY: `src` and `dst` are valid, disjoint Rust slices and the C11
        // implementation validates all stride/length bounds before accessing memory.
        unsafe {
            futureox_simd_png_unfilter_rows(
                src.as_ptr(),
                src.len(),
                row_bytes,
                bpp,
                dst.as_mut_ptr(),
                dst.len(),
            ) == 0
        }
    }
    #[cfg(target_arch = "wasm32")]
    {
        scalar_png_unfilter_rows(src, row_bytes, bpp, dst)
    }
}

/// Scan `data` as raw IEEE-754 `u32` bit patterns to verify every sample lies
/// in `[+0.0, 1.0]` (`bits <= 0x3F80_0000`) and return `(max_bits, min_nonzero_bits)`.
/// Accelerated by C11 NEON/AVX2/SSE4.1/SSE2 on native hosts.
#[inline]
pub fn f32_unit_exponent_bounds(data: &[f32]) -> Option<(u32, u32)> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if data.len() >= 16 {
            let mut max_bits = 0_u32;
            let mut min_nonzero_bits = u32::MAX;
            // SAFETY: `data` is readable for `data.len()` floats and both out
            // pointers are valid stack references.
            let ok = unsafe {
                futureox_simd_f32_unit_exponent_bounds(
                    data.as_ptr(),
                    data.len(),
                    &mut max_bits,
                    &mut min_nonzero_bits,
                )
            };
            return (ok != 0).then_some((max_bits, min_nonzero_bits));
        }
    }
    scalar_f32_unit_exponent_bounds(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_png_predicted(raw: &[u8], row_bytes: usize, bpp: usize, filters: &[u8]) -> Vec<u8> {
        let rows = raw.len() / row_bytes;
        assert_eq!(rows * row_bytes, raw.len());
        assert_eq!(filters.len(), rows);
        let mut out = Vec::with_capacity(rows * (row_bytes + 1));
        for r in 0..rows {
            let filter = filters[r];
            out.push(filter);
            let cur = &raw[r * row_bytes..(r + 1) * row_bytes];
            let prev = (r > 0).then(|| &raw[(r - 1) * row_bytes..r * row_bytes]);
            for i in 0..row_bytes {
                let left = if i >= bpp { cur[i - bpp] } else { 0 };
                let up = prev.map_or(0, |p| p[i]);
                let ul = prev.map_or(0, |p| if i >= bpp { p[i - bpp] } else { 0 });
                let pred = match filter {
                    0 => 0,
                    1 => left,
                    2 => up,
                    3 => ((u16::from(left) + u16::from(up)) / 2) as u8,
                    4 => scalar_paeth(left, up, ul),
                    _ => unreachable!(),
                };
                out.push(cur[i].wrapping_sub(pred));
            }
        }
        out
    }

    #[test]
    fn png_unfilter_matches_scalar_across_all_filters_bpps_and_widths() {
        let mut seed = 0x1357_9BDF_u32;
        let mut next_u8 = || -> u8 {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 24) as u8
        };
        for bpp in [1_usize, 2, 3, 4, 6, 8] {
            for width in [1_usize, 2, 3, 4, 5, 15, 16, 17, 31, 32, 33, 63, 64, 65, 131] {
                let rows = 7;
                let raw: Vec<u8> = (0..rows * width).map(|_| next_u8()).collect();
                for filter in 0_u8..=4 {
                    let filters = vec![filter; rows];
                    let encoded = encode_png_predicted(&raw, width, bpp, &filters);
                    let mut got = vec![0xAA_u8; raw.len()];
                    let mut expected = vec![0x55_u8; raw.len()];
                    assert!(png_unfilter_rows(&encoded, width, bpp, &mut got));
                    assert!(scalar_png_unfilter_rows(
                        &encoded,
                        width,
                        bpp,
                        &mut expected
                    ));
                    assert_eq!(got, raw, "bpp={bpp} width={width} filter={filter}");
                    assert_eq!(got, expected);
                }
                // Mixed row filters (including Paeth on row 0 and Up on row 0).
                let mixed = [4_u8, 2, 1, 3, 0, 4, 3];
                let encoded = encode_png_predicted(&raw, width, bpp, &mixed);
                let mut got = vec![0_u8; raw.len()];
                let mut expected = vec![0_u8; raw.len()];
                assert!(png_unfilter_rows(&encoded, width, bpp, &mut got));
                assert!(scalar_png_unfilter_rows(
                    &encoded,
                    width,
                    bpp,
                    &mut expected
                ));
                assert_eq!(got, raw, "mixed bpp={bpp} width={width}");
                assert_eq!(got, expected);
            }
        }
    }

    #[test]
    fn png_unfilter_fails_closed_on_invalid_filter_or_shape() {
        let mut dst = vec![0_u8; 8];
        assert!(!png_unfilter_rows(
            &[5, 1, 2, 3, 4, 0, 1, 2, 3, 4],
            4,
            4,
            &mut dst
        ));
        assert!(!png_unfilter_rows(&[0, 1, 2, 3], 4, 4, &mut dst));
        assert!(!png_unfilter_rows(&[], 4, 4, &mut dst));
        assert!(!png_unfilter_rows(&[0, 1, 2, 3, 4], 4, 0, &mut dst[..4]));
        assert!(!png_unfilter_rows(&[0, 1, 2, 3, 4], 0, 4, &mut []));
        assert!(!png_unfilter_rows(&[0, 1, 2, 3, 4], 4, 4, &mut dst[..3]));
    }

    #[test]
    fn f32_unit_exponent_bounds_matches_scalar_for_edges_and_random() {
        let cases: &[&[f32]] = &[&[], &[0.0; 131], &[1.0; 131], &[0.0, 0.25, 0.5, 1.0]];
        for &case in cases {
            assert_eq!(
                f32_unit_exponent_bounds(case),
                scalar_f32_unit_exponent_bounds(case)
            );
        }
        // Reject out-of-range values at every position across SIMD block/tail boundaries.
        for bad in [
            -0.0_f32,
            -1e-30,
            1.000_000_1,
            2.0,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NAN,
        ] {
            for len in [16_usize, 63, 64, 65, 129, 131] {
                for pos in [0, 1, 7, 15, len / 2, len - 2, len - 1] {
                    if pos >= len {
                        continue;
                    }
                    let mut buf = vec![0.25_f32; len];
                    buf[pos] = bad;
                    assert_eq!(
                        f32_unit_exponent_bounds(&buf),
                        None,
                        "bad={bad:?} len={len} pos={pos}"
                    );
                }
            }
        }
        // Subnormal + normal mix inside [0, 1].
        let mut seed = 0xCAFE_BABE_u32;
        for len in [0_usize, 1, 15, 16, 17, 63, 64, 65, 127, 128, 129, 259] {
            let mut data = Vec::with_capacity(len);
            for i in 0..len {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let val = if i % 11 == 0 {
                    0.0_f32
                } else if i % 37 == 0 {
                    f32::from_bits(1 + (seed & 0x7F_FFFF))
                } else {
                    f32::from_bits(seed % (0x3F80_0000 + 1))
                };
                data.push(val);
            }
            assert_eq!(
                f32_unit_exponent_bounds(&data),
                scalar_f32_unit_exponent_bounds(&data),
                "len={len}"
            );
        }
    }
}
