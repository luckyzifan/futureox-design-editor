//! Bit-exact f32 ↔ f16 conversion for the WASM display encoder.
//!
//! `half::f16` stays the scalar reference (round-to-nearest-even, NaN payloads,
//! signed zero, subnormals, infinities and overflow). The fast lane below only
//! covers finite magnitudes below 65536 whose result is a normal half value,
//! signed zero, or the overflow-to-infinity rounding just below 65536; every
//! other bit pattern is delegated to `half` unchanged. On `wasm32` with
//! `simd128` the same arithmetic runs four lanes at a time with `v128` loads
//! and stores; the scalar lane helpers are compiled on every target so host
//! tests can compare the fast bit algorithm with `half` directly.
//!
//! The simd128 loads/stores need `unsafe`, which `design-kernel` forbids
//! crate-wide, so this module lives beside the other wasm SIMD kernels in
//! `design-native-accel`.

/// Smallest magnitude whose f16 encoding is a normal value (2^-14).
#[cfg(any(test, target_arch = "wasm32"))]
const NORMAL_MIN_BITS: u32 = 0x3880_0000;
/// First magnitude that is no longer a normal f16 value (65536).
#[cfg(any(test, target_arch = "wasm32"))]
const NORMAL_MAX_BITS: u32 = 0x4780_0000;
/// Largest magnitude that rounds to signed zero (2^-25; a tie rounds to even).
#[cfg(any(test, target_arch = "wasm32"))]
const ROUNDS_TO_ZERO_MAX_BITS: u32 = 0x3300_0000;
/// `(127 - 15) << 23`: the f32 exponent bias for a half normal.
#[cfg(any(test, target_arch = "wasm32"))]
const HALF_BIAS_SHIFT: u32 = 0x3800_0000;

/// Fast-lane f32→f16 encoding for one bit pattern. Returns `None` for values
/// that need `half`'s scalar path (subnormal results, magnitudes >= 65536,
/// infinity, NaN).
#[cfg(any(test, all(target_arch = "wasm32", not(target_feature = "simd128"))))]
#[inline]
pub(crate) fn encode_fast(bits: u32) -> Option<u16> {
    let magnitude = bits & 0x7fff_ffff;
    let normal = magnitude >= NORMAL_MIN_BITS && magnitude < NORMAL_MAX_BITS;
    if !normal && magnitude > ROUNDS_TO_ZERO_MAX_BITS {
        return None;
    }
    // Round-to-nearest, ties-to-even: add 0x0fff plus the retained LSB so a
    // tie rounds up only when the retained mantissa is odd.
    let round_to_even = (magnitude >> 13) & 1;
    let shifted = magnitude
        .wrapping_add(0x0fff)
        .wrapping_add(round_to_even)
        .wrapping_sub(HALF_BIAS_SHIFT)
        >> 13;
    let sign = (bits >> 16) & 0x8000;
    let magnitude_bits = if normal { shifted & 0xffff } else { 0 };
    Some((sign | magnitude_bits) as u16)
}

/// f32→f16 bits for one value: fast lane, then the `half` scalar fallback.
#[cfg(any(test, all(target_arch = "wasm32", not(target_feature = "simd128"))))]
#[inline]
pub(crate) fn encode_bits(bits: u32) -> u16 {
    encode_fast(bits).unwrap_or_else(|| half::f16::from_f32_const(f32::from_bits(bits)).to_bits())
}

/// Fast-lane f16→f32 decoding for one bit pattern. Returns `None` for values
/// that need `half`'s scalar path (subnormals, infinity, NaN).
#[cfg(any(test, all(target_arch = "wasm32", not(target_feature = "simd128"))))]
#[inline]
pub(crate) fn decode_fast(bits: u16) -> Option<f32> {
    let magnitude = (bits & 0x7fff) as u32;
    let exponent = magnitude & 0x7c00;
    let normal = exponent != 0 && exponent != 0x7c00;
    if !normal && magnitude != 0 {
        return None;
    }
    let sign = ((bits & 0x8000) as u32) << 16;
    if !normal {
        // Signed zero.
        return Some(f32::from_bits(sign));
    }
    let widened = (magnitude << 13).wrapping_add(HALF_BIAS_SHIFT);
    Some(f32::from_bits(sign | widened))
}

/// f16 bits→f32 for one value: fast lane, then the `half` scalar fallback.
#[cfg(any(test, all(target_arch = "wasm32", not(target_feature = "simd128"))))]
#[inline]
pub(crate) fn decode_bits(bits: u16) -> f32 {
    decode_fast(bits).unwrap_or_else(|| half::f16::from_bits(bits).to_f32_const())
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod wasm_simd {
    use core::arch::wasm32::*;

    use super::{HALF_BIAS_SHIFT, NORMAL_MAX_BITS, NORMAL_MIN_BITS, ROUNDS_TO_ZERO_MAX_BITS};

    #[inline]
    fn encode_quad(src: *const f32, dst: *mut u16) -> bool {
        // SAFETY: the caller guarantees four readable f32 lanes at `src` and
        // four writable u16 lanes at `dst`; both vector accesses are unaligned.
        let vector = unsafe { v128_load(src.cast::<v128>()) };
        let magnitude = v128_and(vector, u32x4_splat(0x7fff_ffff));
        let normal = v128_and(
            u32x4_ge(magnitude, u32x4_splat(NORMAL_MIN_BITS)),
            u32x4_lt(magnitude, u32x4_splat(NORMAL_MAX_BITS)),
        );
        let rounds_to_zero = u32x4_le(magnitude, u32x4_splat(ROUNDS_TO_ZERO_MAX_BITS));
        if !i32x4_all_true(v128_or(normal, rounds_to_zero)) {
            return false;
        }
        let round_to_even = v128_and(u32x4_shr(magnitude, 13), u32x4_splat(1));
        let shifted = u32x4_shr(
            u32x4_sub(
                u32x4_add(u32x4_add(magnitude, u32x4_splat(0x0fff)), round_to_even),
                u32x4_splat(HALF_BIAS_SHIFT),
            ),
            13,
        );
        let sign = v128_and(u32x4_shr(vector, 16), u32x4_splat(0x8000));
        let lanes = v128_or(sign, v128_and(shifted, normal));
        let packed = u16x8_narrow_i32x4(lanes, u32x4_splat(0));
        // SAFETY: `dst` has four writable u16 lanes (8 bytes); the low 64-bit
        // lane holds exactly those four results and the store is unaligned.
        // A full `v128_store` would write 16 bytes and overrun the output.
        unsafe { v128_store64_lane::<0>(packed, dst.cast::<u64>()) };
        true
    }

    #[inline]
    fn decode_quad(src: *const u16, dst: *mut f32) -> bool {
        // SAFETY: the caller guarantees four readable u16 lanes at `src`.
        let lanes = unsafe { u32x4_load_extend_u16x4(src) };
        let magnitude = v128_and(lanes, u32x4_splat(0x7fff));
        let exponent = v128_and(magnitude, u32x4_splat(0x7c00));
        let normal = v128_and(
            u32x4_ne(exponent, u32x4_splat(0)),
            u32x4_ne(exponent, u32x4_splat(0x7c00)),
        );
        let zero = u32x4_eq(magnitude, u32x4_splat(0));
        if !i32x4_all_true(v128_or(normal, zero)) {
            return false;
        }
        let sign = v128_and(u32x4_shl(lanes, 16), u32x4_splat(0x8000_0000));
        let widened = v128_and(u32x4_shl(magnitude, 13), normal);
        let bias = v128_and(u32x4_splat(HALF_BIAS_SHIFT), normal);
        let result = v128_or(sign, u32x4_add(widened, bias));
        // SAFETY: `dst` has four writable f32 lanes; `v128_store` is unaligned.
        unsafe { v128_store(dst.cast::<v128>(), result) };
        true
    }

    #[inline]
    pub(super) fn encode_into(values: &[f32], out: &mut [u16]) {
        debug_assert_eq!(values.len(), out.len());
        let len = values.len().min(out.len());
        let mut i = 0;
        while i + 4 <= len {
            // SAFETY: `i + 4 <= len` bounds both slices.
            if !encode_quad(unsafe { values.as_ptr().add(i) }, unsafe {
                out.as_mut_ptr().add(i)
            }) {
                for lane in 0..4 {
                    out[i + lane] = half::f16::from_f32_const(values[i + lane]).to_bits();
                }
            }
            i += 4;
        }
        for (slot, value) in out[i..len].iter_mut().zip(&values[i..len]) {
            *slot = half::f16::from_f32_const(*value).to_bits();
        }
    }

    #[inline]
    pub(super) fn decode_into(values: &[u16], out: &mut [f32]) {
        debug_assert_eq!(values.len(), out.len());
        let len = values.len().min(out.len());
        let mut i = 0;
        while i + 4 <= len {
            // SAFETY: `i + 4 <= len` bounds both slices.
            if !decode_quad(unsafe { values.as_ptr().add(i) }, unsafe {
                out.as_mut_ptr().add(i)
            }) {
                for lane in 0..4 {
                    out[i + lane] = half::f16::from_bits(values[i + lane]).to_f32_const();
                }
            }
            i += 4;
        }
        for (slot, value) in out[i..len].iter_mut().zip(&values[i..len]) {
            *slot = half::f16::from_bits(*value).to_f32_const();
        }
    }
}

/// Encode `values` into `out` (same length): four-lane simd128 on
/// wasm32+simd128, hardware AArch64 `fcvtn` / x86_64 F16C / C++17 SIMD on
/// native targets, otherwise the scalar lane helper.
#[inline]
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
pub fn encode_f16_into(values: &[f32], out: &mut [u16]) {
    wasm_simd::encode_into(values, out);
}

#[inline]
#[cfg(not(target_arch = "wasm32"))]
pub fn encode_f16_into(values: &[f32], out: &mut [u16]) {
    assert_eq!(values.len(), out.len());
    if values.is_empty() {
        return;
    }
    // SAFETY: `values` and `out` are non-overlapping slices of identical length.
    unsafe {
        crate::scanline_simd::futureox_cpp_simd_f32_to_f16(
            values.as_ptr(),
            out.as_mut_ptr(),
            values.len(),
        );
    }
}

#[inline]
#[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
pub fn encode_f16_into(values: &[f32], out: &mut [u16]) {
    debug_assert_eq!(values.len(), out.len());
    for (slot, value) in out.iter_mut().zip(values) {
        *slot = encode_bits(value.to_bits());
    }
}

/// Decode `values` into `out` (same length): four-lane simd128 on
/// wasm32+simd128, hardware AArch64 `fcvtl` / x86_64 F16C / C++17 SIMD on
/// native targets, otherwise the scalar lane helper.
#[inline]
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
pub fn decode_f16_into(values: &[u16], out: &mut [f32]) {
    wasm_simd::decode_into(values, out);
}

#[inline]
#[cfg(not(target_arch = "wasm32"))]
pub fn decode_f16_into(values: &[u16], out: &mut [f32]) {
    assert_eq!(values.len(), out.len());
    if values.is_empty() {
        return;
    }
    // SAFETY: `values` and `out` are non-overlapping slices of identical length.
    unsafe {
        crate::scanline_simd::futureox_cpp_simd_f16_to_f32(
            values.as_ptr(),
            out.as_mut_ptr(),
            values.len(),
        );
    }
}

#[inline]
#[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
pub fn decode_f16_into(values: &[u16], out: &mut [f32]) {
    debug_assert_eq!(values.len(), out.len());
    for (slot, value) in out.iter_mut().zip(values) {
        *slot = decode_bits(*value);
    }
}

/// Encode a float slice to half bits.
pub fn encode_f16(values: &[f32]) -> Vec<u16> {
    let mut out = vec![0; values.len()];
    encode_f16_into(values, &mut out);
    out
}

/// Decode half bits to a float slice.
pub fn decode_f16(values: &[u16]) -> Vec<f32> {
    let mut out = vec![0.0; values.len()];
    decode_f16_into(values, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Value of a finite, non-negative half bit pattern as f64 (exact).
    fn half_value(bits: u16) -> f64 {
        let exponent = ((bits >> 10) & 0x1f) as i32;
        let mantissa = (bits & 0x3ff) as f64;
        if exponent == 0 {
            mantissa * 2f64.powi(-24)
        } else {
            (1.0 + mantissa / 1024.0) * 2f64.powi(exponent - 15)
        }
    }

    #[track_caller]
    fn check_encode(bits: u32) {
        let expected = half::f16::from_f32_const(f32::from_bits(bits)).to_bits();
        assert_eq!(encode_bits(bits), expected, "encode 0x{bits:08x}");
        if let Some(fast) = encode_fast(bits) {
            assert_eq!(fast, expected, "fast encode 0x{bits:08x}");
        }
    }

    #[test]
    fn decode_fast_lanes_match_half_for_every_bit_pattern() {
        for bits in 0..=u16::MAX {
            let expected = half::f16::from_bits(bits).to_f32_const();
            assert_eq!(
                decode_bits(bits).to_bits(),
                expected.to_bits(),
                "decode 0x{bits:04x}"
            );
            if let Some(fast) = decode_fast(bits) {
                assert_eq!(
                    fast.to_bits(),
                    expected.to_bits(),
                    "fast decode 0x{bits:04x}"
                );
            }
        }
    }

    #[test]
    fn encode_fast_lanes_match_half_at_every_half_rounding_boundary() {
        // Adjacent finite half values and the f32 values one ulp either side of
        // their exact midpoint exercise round-to-nearest-even at every normal
        // and subnormal boundary, plus the overflow boundary above 65504.
        for half in 0..0x7bffu16 {
            let midpoint = ((half_value(half) + half_value(half + 1)) * 0.5) as f32;
            let bits = midpoint.to_bits();
            for delta in [u32::MAX, 0, 1] {
                let magnitude = bits.wrapping_add(delta);
                check_encode(magnitude);
                check_encode(magnitude | 0x8000_0000);
            }
        }
        for value in [
            65504.0f32,
            65519.0,
            65520.0,
            65521.0,
            65535.0,
            65536.0,
            1.0e6,
            f32::MAX,
        ] {
            check_encode(value.to_bits());
            check_encode((-value).to_bits());
        }
        // The fast lane must actually be used for the common cases.
        assert_eq!(encode_fast(1.0f32.to_bits()), Some(0x3c00));
        assert_eq!(encode_fast(65504.0f32.to_bits()), Some(0x7bff));
        assert_eq!(encode_fast(0.0f32.to_bits()), Some(0));
        assert_eq!(encode_fast((-0.0f32).to_bits()), Some(0x8000));
        assert_eq!(encode_fast(1.0e-8f32.to_bits()), Some(0));
        assert_eq!(encode_fast(2f32.powi(-25).to_bits()), Some(0));
        // Subnormal results stay on the scalar reference path.
        assert_eq!(encode_fast(2f32.powi(-25).to_bits() + 1), None);
        assert_eq!(encode_fast(2f32.powi(-24).to_bits()), None);
        assert_eq!(decode_fast(0x3c00), Some(1.0));
        assert_eq!(decode_fast(0x8000).map(f32::to_bits), Some(0x8000_0000));
        assert_eq!(decode_fast(0x7bff), Some(65504.0));
    }

    #[test]
    fn encode_fast_lanes_match_half_for_edge_and_random_bits() {
        let edges = [
            0x0000_0000u32,
            0x8000_0000,
            0x0000_0001,
            0x8000_0001,
            0x7f7f_ffff,
            0xff7f_ffff,
            0x7f80_0000,
            0xff80_0000,
            0x7f80_0001,
            0xff80_0001,
            0x7fc0_0000,
            0xffc0_0000,
            0x7fff_ffff,
            0xffff_ffff,
            0x32ff_ffff,
            0x3300_0000,
            0x3300_0001,
            0x337f_ffff,
            0x3380_0000,
            0x33c0_0000,
            0x37ff_ffff,
            0x3800_0000,
            0x387f_ffff,
            0x3880_0000,
            0x3880_0001,
            0x477f_dfff,
            0x477f_e000,
            0x477f_efff,
            0x477f_f000,
            0x477f_ffff,
            0x4780_0000,
            0x4780_0001,
        ];
        for bits in edges {
            check_encode(bits);
            check_encode(bits | 0x8000_0000);
        }
        // Every NaN payload (positive and negative): half quiets and keeps the
        // top mantissa bits, so the fast lane must never touch these.
        for mantissa in 1..=0x007f_ffffu32 {
            for sign in [0, 0x8000_0000] {
                let bits = sign | 0x7f80_0000 | mantissa;
                let expected = half::f16::from_f32_const(f32::from_bits(bits)).to_bits();
                assert_eq!(encode_bits(bits), expected, "nan 0x{bits:08x}");
                assert_eq!(encode_fast(bits), None);
            }
        }
        let mut seed = 0x4ab6_4d31u32;
        let mut next = || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            seed
        };
        // Fully random patterns plus patterns biased to the half finite range
        // (including the subnormal gap the fast lane delegates to `half`).
        for i in 0..2_000_000 {
            let bits = if i % 2 == 0 {
                next()
            } else {
                let magnitude = next() % 0x4780_0001;
                (next() & 0x8000_0000) | magnitude
            };
            check_encode(bits);
        }
    }

    #[test]
    fn slice_helpers_match_half_with_odd_tails() {
        let mut seed = 0x2f6e_2b1u32;
        let values: Vec<f32> = (0..67)
            .map(|_| {
                seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                let magnitude = seed % 0x4780_0001;
                let sign = seed & 0x8000_0000;
                f32::from_bits(sign | magnitude)
            })
            .collect();
        let encoded = encode_f16(&values);
        let expected: Vec<u16> = values
            .iter()
            .map(|value| half::f16::from_f32_const(*value).to_bits())
            .collect();
        assert_eq!(encoded, expected);
        let decoded = decode_f16(&encoded);
        for (actual, bits) in decoded.iter().zip(&encoded) {
            assert_eq!(
                actual.to_bits(),
                half::f16::from_bits(*bits).to_f32_const().to_bits()
            );
        }
        for length in [0usize, 1, 2, 3, 5, 63] {
            let slice = &values[..length];
            assert_eq!(encode_f16(slice).len(), length);
            assert_eq!(decode_f16(&encoded[..length]).len(), length);
        }
    }

    #[test]
    fn slice_helpers_do_not_write_past_the_output() {
        let mut seed = 0x9e37_79b9u32;
        let values: Vec<f32> = (0..19)
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let magnitude = seed % 0x4780_0001;
                f32::from_bits((seed & 0x8000_0000) | magnitude)
            })
            .collect();
        let sentinel_u16 = 0xAAAA_u16;
        let sentinel_f32 = f32::from_bits(0xDEAD_BEEF);
        for length in 0..=values.len() {
            let mut encoded = vec![sentinel_u16; length + 8];
            encode_f16_into(&values[..length], &mut encoded[..length]);
            assert!(
                encoded[length..].iter().all(|&bits| bits == sentinel_u16),
                "encode wrote past the output at length {length}"
            );
            let mut decoded = vec![sentinel_f32; length + 8];
            decode_f16_into(&encoded[..length], &mut decoded[..length]);
            assert!(
                decoded[length..]
                    .iter()
                    .all(|v| v.to_bits() == sentinel_f32.to_bits()),
                "decode wrote past the output at length {length}"
            );
        }
    }

    #[test]
    fn native_slice_decode_and_encode_match_half_exhaustively_including_nans_and_subnormals() {
        // Exhaustively verify all 65,536 possible f16 bit patterns through decode_f16,
        // including every subnormal, signed zero, infinity, sNaN, and qNaN payload.
        let all_u16: Vec<u16> = (0..=u16::MAX).collect();
        let decoded = decode_f16(&all_u16);
        for (&bits, &actual) in all_u16.iter().zip(&decoded) {
            let expected = half::f16::from_bits(bits).to_f32_const();
            assert_eq!(
                actual.to_bits(),
                expected.to_bits(),
                "decode_f16 mismatch at 0x{bits:04x}"
            );
        }
        // Round-trip every decoded f32 back to f16 via encode_f16 alongside NaN payloads,
        // subnormal rounding boundaries, and odd tails.
        let mut f32_cases = decoded;
        for extra_bits in [
            0x0000_0000_u32,
            0x8000_0000,
            0x32ff_ffff,
            0x3300_0000,
            0x3300_0001,
            0x337f_ffff,
            0x3380_0000,
            0x387f_ffff,
            0x3880_0000,
            0x477f_efff,
            0x477f_f000,
            0x4780_0000,
            0x7f80_0001,
            0xff80_0001,
            0x7fc0_1234,
            0xffff_ffff,
        ] {
            f32_cases.push(f32::from_bits(extra_bits));
        }
        let encoded = encode_f16(&f32_cases);
        for (i, (&val, &actual)) in f32_cases.iter().zip(&encoded).enumerate() {
            let expected = half::f16::from_f32_const(val).to_bits();
            assert_eq!(
                actual,
                expected,
                "encode_f16 mismatch at idx {i} bits=0x{:08x}",
                val.to_bits()
            );
        }
    }
}
