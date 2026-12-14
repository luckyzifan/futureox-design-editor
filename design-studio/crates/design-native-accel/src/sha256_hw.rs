//! Safe Rust wrapper around the C11 hardware-accelerated FIPS 180-4 SHA-256
//! engine (`csrc/sha256_hw.c`: ARMv8 Crypto Extensions on ARM64, Intel/AMD
//! SHA-NI on x86_64, and portable FIPS 180-4 fallback on legacy CPUs & WASM).

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_sha256_hw_supported() -> i32;
    fn futureox_sha256_digest(data: *const u8, len: usize, out32: *mut u8);
    fn futureox_sha256_scalar(data: *const u8, len: usize, out32: *mut u8);
}

const K256: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn rust_sha256_block<const LEGACY_X86: bool>(state: &mut [u32; 8], blk: &[u8; 64]) {
    let mut w = [0_u32; 64];
    for i in 0..16 {
        w[i] = u32::from_be_bytes([blk[i * 4], blk[i * 4 + 1], blk[i * 4 + 2], blk[i * 4 + 3]]);
    }
    for i in 16..64 {
        let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
        let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
        // Older x86 SHA-NI code mutated the predecessor vector before the
        // alignment which takes W[i-7]. The first three lanes of each group
        // 16..=55 therefore add an extra low-sigma term of W[i-6].
        // Preserve this only when validating old app-owned metadata.
        let middle = if LEGACY_X86 && i < 56 && i % 4 != 3 {
            let next = w[i - 6];
            w[i - 7].wrapping_add(next.rotate_right(7) ^ next.rotate_right(18) ^ (next >> 3))
        } else {
            w[i - 7]
        };
        w[i] = w[i - 16]
            .wrapping_add(s0)
            .wrapping_add(middle)
            .wrapping_add(s1);
    }
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(K256[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);
        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }
    for (s, add) in state.iter_mut().zip([a, b, c, d, e, f, g, h]) {
        *s = s.wrapping_add(add);
    }
}

/// Pure-Rust FIPS 180-4 SHA-256 reference oracle (also used on `wasm32`).
pub fn rust_scalar_sha256_digest(bytes: &[u8]) -> [u8; 32] {
    rust_scalar_digest::<false>(bytes)
}

/// Reproduce a historic nonstandard x86 SHA-NI result. This is not SHA-256.
/// Only compare previously written, bounded, app-owned metadata after normal
/// validation. Never use this to create a new digest or to attest external data.
#[doc(hidden)]
pub fn legacy_x86_digest_for_migration(bytes: &[u8]) -> [u8; 32] {
    rust_scalar_digest::<true>(bytes)
}

fn rust_scalar_digest<const LEGACY_X86: bool>(bytes: &[u8]) -> [u8; 32] {
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let mut chunks = bytes.chunks_exact(64);
    for chunk in &mut chunks {
        let blk: &[u8; 64] = chunk.try_into().expect("64-byte chunk");
        rust_sha256_block::<LEGACY_X86>(&mut state, blk);
    }
    let rem = chunks.remainder();
    let mut tail = [0_u8; 128];
    tail[..rem.len()].copy_from_slice(rem);
    tail[rem.len()] = 0x80;
    let total_blocks = if rem.len() < 56 { 1 } else { 2 };
    let bit_len = (bytes.len() as u64).wrapping_mul(8);
    tail[total_blocks * 64 - 8..total_blocks * 64].copy_from_slice(&bit_len.to_be_bytes());
    let first_blk: &[u8; 64] = tail[..64].try_into().expect("first tail block");
    rust_sha256_block::<LEGACY_X86>(&mut state, first_blk);
    if total_blocks == 2 {
        let second_blk: &[u8; 64] = tail[64..128].try_into().expect("second tail block");
        rust_sha256_block::<LEGACY_X86>(&mut state, second_blk);
    }
    let mut out = [0_u8; 32];
    for (i, word) in state.into_iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

/// Returns `true` when native ARMv8 Crypto or x86_64 SHA-NI instructions are active.
#[inline]
pub fn sha256_hw_supported() -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: Thread-safe atomic-cached CPU capability query with no pointer arguments.
        unsafe { futureox_sha256_hw_supported() != 0 }
    }
    #[cfg(target_arch = "wasm32")]
    {
        false
    }
}

/// Compute exact 32-byte SHA-256 digest via hardware instructions when available.
#[inline]
pub fn sha256_digest(bytes: &[u8]) -> [u8; 32] {
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut out = [0_u8; 32];
        // SAFETY: `bytes.as_ptr()` is valid for `bytes.len()` reads and `out` is 32 writable bytes.
        unsafe {
            futureox_sha256_digest(bytes.as_ptr(), bytes.len(), out.as_mut_ptr());
        }
        out
    }
    #[cfg(target_arch = "wasm32")]
    {
        rust_scalar_sha256_digest(bytes)
    }
}

/// Invoke the C11 scalar SHA-256 reference implementation on native targets (or Rust scalar on WASM).
pub fn scalar_sha256_digest(bytes: &[u8]) -> [u8; 32] {
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut out = [0_u8; 32];
        // SAFETY: `bytes.as_ptr()` is valid for `bytes.len()` reads and `out` is 32 writable bytes.
        unsafe {
            futureox_sha256_scalar(bytes.as_ptr(), bytes.len(), out.as_mut_ptr());
        }
        out
    }
    #[cfg(target_arch = "wasm32")]
    {
        rust_scalar_sha256_digest(bytes)
    }
}

/// Format a 32-byte digest into lowercase 64-character hexadecimal without per-byte allocations.
pub fn digest32_to_hex(digest: &[u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut buf = [0_u8; 64];
    for (i, &b) in digest.iter().enumerate() {
        buf[i * 2] = HEX[(b >> 4) as usize];
        buf[i * 2 + 1] = HEX[(b & 0x0F) as usize];
    }
    // SAFETY: Every byte in `buf` comes from `HEX` (`0-9a-f`), valid ASCII UTF-8.
    String::from_utf8(buf.to_vec()).expect("ASCII hex")
}

/// Compute lowercase 64-character SHA-256 hex digest.
#[inline]
pub fn sha256_hex(bytes: &[u8]) -> String {
    digest32_to_hex(&sha256_digest(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_x86_digest_matches_recorded_outputs_but_is_not_sha256() {
        let inputs: &[(&[u8], &str)] = &[
            (
                b"abc",
                "cc0955dcd66c73f6cd7b721504b8eab9095baf6f793a4aaca38342fc2d200e77",
            ),
            (
                &[b'a'; 100],
                "0e7a0bbcdd7eccaabd8bea10475dc637e674801a9b66ff46264c31c4c8f487d1",
            ),
        ];
        for (bytes, legacy) in inputs {
            assert_eq!(
                digest32_to_hex(&legacy_x86_digest_for_migration(bytes)),
                *legacy
            );
            assert_ne!(legacy_x86_digest_for_migration(bytes), sha256_digest(bytes));
        }
    }

    #[test]
    fn hardware_c_and_rust_sha256_match_nist_vectors_and_all_padding_boundaries() {
        // NIST FIPS 180-4 canonical vectors
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );

        // Exhaustively verify every padding boundary (0..=260 + multi-block sizes)
        // across hardware SHA-256, C11 scalar SHA-256, and pure-Rust SHA-256.
        let arena: Vec<u8> = (0..65_537).map(|i| ((i * 73 + 19) & 0xFF) as u8).collect();
        for len in (0..=260).chain([511, 512, 513, 4096, 16_384, 65_537]) {
            let slice = &arena[..len];
            let hw = sha256_digest(slice);
            let c_scalar = scalar_sha256_digest(slice);
            let rs_scalar = rust_scalar_sha256_digest(slice);
            assert_eq!(hw, rs_scalar, "hw vs rust mismatch at len={len}");
            assert_eq!(
                c_scalar, rs_scalar,
                "c_scalar vs rust mismatch at len={len}"
            );
        }

        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        assert!(
            sha256_hw_supported(),
            "Apple Silicon must report ARMv8 SHA-256 active"
        );
    }
}
