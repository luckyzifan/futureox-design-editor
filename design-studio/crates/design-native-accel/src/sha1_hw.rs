//! Safe Rust wrapper around the C11 hardware-accelerated FIPS 180-4 SHA-1
//! engine (`csrc/sha1_hw.c`: ARMv8 SHA1 Crypto Extensions on ARM64, Intel/AMD
//! SHA extensions on x86_64, and a bit-identical portable C11 fallback).
//!
//! On `wasm32` there is no native translation unit; calls fall back to the
//! pure-Rust `sha1` crate implementation.

use sha1::{Digest as _, Sha1};

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_sha1_hw_supported() -> i32;
    fn futureox_sha1_digest(data: *const u8, len: usize, out20: *mut u8);
    fn futureox_sha1_scalar(data: *const u8, len: usize, out20: *mut u8);
}

/// Pure-Rust FIPS 180-4 SHA-1 reference oracle backed by the `sha1` crate
/// (also used as the `wasm32` fallback).
pub fn rust_scalar_sha1_digest(bytes: &[u8]) -> [u8; 20] {
    Sha1::digest(bytes).into()
}

/// Returns `true` when native ARMv8 SHA1 or x86_64 SHA-NI instructions are active.
#[inline]
pub fn sha1_hw_supported() -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: Thread-safe cached CPU capability query with no pointer arguments.
        unsafe { futureox_sha1_hw_supported() != 0 }
    }
    #[cfg(target_arch = "wasm32")]
    {
        false
    }
}

/// Compute exact 20-byte SHA-1 digest via hardware instructions when available
/// (or the portable C11 scalar engine on native CPUs without SHA hardware;
/// portable `sha1` crate on `wasm32`).
#[inline]
pub fn sha1_digest(bytes: &[u8]) -> [u8; 20] {
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut out = [0_u8; 20];
        // SAFETY: `bytes.as_ptr()` is valid for `bytes.len()` reads (including
        // zero-length slices) and `out` is 20 writable bytes.
        unsafe {
            futureox_sha1_digest(bytes.as_ptr(), bytes.len(), out.as_mut_ptr());
        }
        out
    }
    #[cfg(target_arch = "wasm32")]
    {
        rust_scalar_sha1_digest(bytes)
    }
}

/// Invoke the C11 scalar SHA-1 reference implementation on native targets
/// (portable `sha1` crate on `wasm32`).
pub fn scalar_sha1_digest(bytes: &[u8]) -> [u8; 20] {
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut out = [0_u8; 20];
        // SAFETY: `bytes.as_ptr()` is valid for `bytes.len()` reads and `out`
        // is 20 writable bytes.
        unsafe {
            futureox_sha1_scalar(bytes.as_ptr(), bytes.len(), out.as_mut_ptr());
        }
        out
    }
    #[cfg(target_arch = "wasm32")]
    {
        rust_scalar_sha1_digest(bytes)
    }
}

/// Compute lowercase 40-character SHA-1 hex digest.
#[inline]
pub fn sha1_hex(bytes: &[u8]) -> String {
    futureox_design_foundation::hex::encode_lower(&sha1_digest(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hardware_c_and_rust_sha1_match_nist_vectors_and_all_padding_boundaries() {
        // NIST FIPS 180-4 / FIPS 180-1 canonical vectors.
        assert_eq!(sha1_hex(b""), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        assert_eq!(sha1_hex(b"abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(
            sha1_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "84983e441c3bd26ebaae4aa1f95129e5e54670f1"
        );
        assert_eq!(
            sha1_hex(
                b"abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmno\
                  ijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu"
            ),
            "a49b2446a02c645bf419f995b67091253a04a259"
        );
        let million_a = vec![b'a'; 1_000_000];
        assert_eq!(
            sha1_hex(&million_a),
            "34aa973cd4c4daa4f61eeb2bdbad27316534016f"
        );
        assert_eq!(sha1_digest(&million_a), rust_scalar_sha1_digest(&million_a));
        assert_eq!(
            scalar_sha1_digest(&million_a),
            rust_scalar_sha1_digest(&million_a)
        );

        // Linux x86_64 is not an unconditional SHA-NI baseline, so only pin the
        // hardware dispatch when the CPU advertises the ISA the C detector requires.
        #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
        if std::arch::is_x86_feature_detected!("sha")
            && std::arch::is_x86_feature_detected!("ssse3")
            && std::arch::is_x86_feature_detected!("sse4.1")
        {
            assert!(
                sha1_hw_supported(),
                "Linux x86_64 SHA-NI must dispatch to hardware SHA-1"
            );
        }

        // Exhaustively verify every padding boundary (0..=260 + multi-block sizes)
        // across hardware SHA-1, C11 scalar SHA-1, and pure-Rust SHA-1.
        let arena: Vec<u8> = (0..65_537).map(|i| ((i * 73 + 19) & 0xFF) as u8).collect();
        for len in (0..=260).chain([511, 512, 513, 4096, 16_384, 65_537]) {
            let slice = &arena[..len];
            let hw = sha1_digest(slice);
            let c_scalar = scalar_sha1_digest(slice);
            let rs_scalar = rust_scalar_sha1_digest(slice);
            assert_eq!(hw, rs_scalar, "hw vs rust mismatch at len={len}");
            assert_eq!(
                c_scalar, rs_scalar,
                "c_scalar vs rust mismatch at len={len}"
            );
        }

        // Deterministic pseudo-random multi-block sizes (xorshift).
        let mut seed = 0x9e37_79b9_7f4a_7c15_u64;
        for _ in 0..48 {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            let len = (seed as usize) % arena.len();
            let slice = &arena[..len];
            let expected = rust_scalar_sha1_digest(slice);
            assert_eq!(sha1_digest(slice), expected, "random hw len={len}");
            assert_eq!(
                scalar_sha1_digest(slice),
                expected,
                "random c_scalar len={len}"
            );
        }

        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        assert!(
            sha1_hw_supported(),
            "Apple Silicon must report ARMv8 SHA-1 active"
        );
    }
}
