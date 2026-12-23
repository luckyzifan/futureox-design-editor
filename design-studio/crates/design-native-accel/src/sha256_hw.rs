//! Safe Rust wrapper around the C11 hardware-accelerated FIPS 180-4 SHA-256
//! engine (`csrc/sha256_hw.c`: ARMv8 Crypto Extensions on ARM64, Intel/AMD
//! SHA-NI on x86_64, and portable FIPS 180-4 fallback on legacy CPUs).

use sha2::{Digest as _, Sha256};

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_sha256_hw_supported() -> i32;
    fn futureox_sha256_digest(data: *const u8, len: usize, out32: *mut u8);
    fn futureox_sha256_scalar(data: *const u8, len: usize, out32: *mut u8);
    fn futureox_sha256_legacy_shani(data: *const u8, len: usize, out32: *mut u8);
    fn futureox_sha256_stream_update(
        state: *mut u32,
        block: *mut u8,
        filled: *mut usize,
        length: *mut u64,
        allow_hw: i32,
        data: *const u8,
        data_len: usize,
    );
    fn futureox_sha256_stream_finalize(
        state: *mut u32,
        block: *const u8,
        filled: usize,
        length: u64,
        allow_hw: i32,
        out32: *mut u8,
    );
}

#[cfg(not(target_arch = "wasm32"))]
const H256: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

/// Pure-Rust FIPS 180-4 SHA-256 reference oracle backed by the portable `sha2`
/// implementation (also used on `wasm32`).
pub fn rust_scalar_sha256_digest(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

/// Digest produced by the pre-fix x86 SHA-NI build (#2907), for verifying and
/// migrating records persisted by affected x86 installations. Never write new
/// metadata with this digest; use [`sha256_digest`] instead.
#[cfg(not(target_arch = "wasm32"))]
pub fn legacy_sha256_digest(bytes: &[u8]) -> [u8; 32] {
    let mut out = [0_u8; 32];
    // SAFETY: `bytes` is readable for its length and `out` is 32 writable bytes.
    unsafe {
        futureox_sha256_legacy_shani(bytes.as_ptr(), bytes.len(), out.as_mut_ptr());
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

/// Invoke the C11 scalar SHA-256 reference implementation on native targets (or portable on WASM).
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

/// Incremental FIPS 180-4 SHA-256 over the same C11 block engine as
/// [`sha256_digest`] on native targets (ARMv8 Crypto / fixed x86_64 SHA-NI when
/// detected, C11 scalar otherwise; portable `sha2` on `wasm32`). Produces the
/// standard digest for any split of the input, so it can replace a streaming
/// `sha2::Sha256`.
#[cfg(not(target_arch = "wasm32"))]
#[derive(Clone)]
pub struct Sha256Stream {
    state: [u32; 8],
    block: [u8; 64],
    filled: usize,
    length: u64,
    allow_hw: bool,
}

#[cfg(not(target_arch = "wasm32"))]
impl Default for Sha256Stream {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl Sha256Stream {
    /// Hardware rounds when the CPU supports them.
    pub const fn new() -> Self {
        Self::with_hardware(true)
    }

    /// Portable scalar rounds only (reference/fallback path, used by tests).
    pub const fn scalar() -> Self {
        Self::with_hardware(false)
    }

    const fn with_hardware(allow_hw: bool) -> Self {
        Self {
            state: H256,
            block: [0; 64],
            filled: 0,
            length: 0,
            allow_hw,
        }
    }

    /// Accepts the same `AsRef<[u8]>` inputs as `sha2::Digest::update`.
    pub fn update(&mut self, data: impl AsRef<[u8]>) {
        let data = data.as_ref();
        if data.is_empty() {
            return;
        }
        // Small updates only append to the partial block. Buffer them in Rust
        // and cross FFI only when a full 64-byte block (or finalize) needs the
        // C/compute engine; matches the C stream_update state exactly.
        if data.len() < 64 - self.filled {
            let start = self.filled;
            self.block[start..start + data.len()].copy_from_slice(data);
            self.filled = start + data.len();
            self.length = self.length.wrapping_add(data.len() as u64);
            return;
        }
        // SAFETY: All state pointers are valid mutable locals; `data` is valid
        // for `data.len()` reads.
        unsafe {
            futureox_sha256_stream_update(
                self.state.as_mut_ptr(),
                self.block.as_mut_ptr(),
                &mut self.filled,
                &mut self.length,
                i32::from(self.allow_hw),
                data.as_ptr(),
                data.len(),
            );
        }
    }

    pub fn finalize(mut self) -> [u8; 32] {
        let mut out = [0_u8; 32];
        // SAFETY: The state/block are valid for the final C block pass and `out`
        // has 32 writable bytes.
        unsafe {
            futureox_sha256_stream_finalize(
                self.state.as_mut_ptr(),
                self.block.as_ptr(),
                self.filled,
                self.length,
                i32::from(self.allow_hw),
                out.as_mut_ptr(),
            );
        }
        out
    }
}

#[cfg(target_arch = "wasm32")]
#[derive(Clone)]
pub struct Sha256Stream {
    inner: Sha256,
    allow_hw: bool,
}

#[cfg(target_arch = "wasm32")]
impl Default for Sha256Stream {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(target_arch = "wasm32")]
impl Sha256Stream {
    pub fn new() -> Self {
        Self {
            inner: Sha256::new(),
            allow_hw: true,
        }
    }

    pub fn scalar() -> Self {
        Self {
            inner: Sha256::new(),
            allow_hw: false,
        }
    }

    pub fn update(&mut self, data: impl AsRef<[u8]>) {
        self.inner.update(data.as_ref());
    }

    pub fn finalize(self) -> [u8; 32] {
        let _ = self.allow_hw;
        self.inner.finalize().into()
    }
}

impl std::io::Write for Sha256Stream {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.update(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Format a 32-byte digest into lowercase 64-character hexadecimal.
pub fn digest32_to_hex(digest: &[u8; 32]) -> String {
    futureox_design_foundation::hex::encode_lower(digest)
}

/// Compute lowercase 64-character SHA-256 hex digest.
#[inline]
pub fn sha256_hex(bytes: &[u8]) -> String {
    digest32_to_hex(&sha256_digest(bytes))
}

/// Lowercase hex for the pre-fix x86 SHA-NI digest (#2907). Legacy verification only.
#[cfg(not(target_arch = "wasm32"))]
pub fn legacy_sha256_hex(bytes: &[u8]) -> String {
    digest32_to_hex(&legacy_sha256_digest(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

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

        // Linux x86_64 is not an unconditional SHA-NI baseline, so only pin the
        // hardware dispatch when the CPU advertises the same ISA the C detector
        // requires; otherwise the comparisons below would silently stay scalar.
        #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
        if std::arch::is_x86_feature_detected!("sha")
            && std::arch::is_x86_feature_detected!("ssse3")
            && std::arch::is_x86_feature_detected!("sse4.1")
        {
            assert!(
                sha256_hw_supported(),
                "Linux x86_64 SHA-NI must dispatch to hardware SHA-256"
            );
        }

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

    fn sha2_oracle(bytes: &[u8]) -> [u8; 32] {
        use sha2::{Digest, Sha256};
        Sha256::digest(bytes).into()
    }

    fn streamed(
        mut stream: Sha256Stream,
        bytes: &[u8],
        splits: impl IntoIterator<Item = usize>,
    ) -> [u8; 32] {
        let mut rest = bytes;
        for size in splits {
            let take = size.min(rest.len());
            stream.update(&rest[..take]);
            rest = &rest[take..];
        }
        stream.update(rest);
        stream.finalize()
    }

    /// Deterministic xorshift bytes/sizes so failures reproduce exactly.
    fn xorshift(seed: &mut u64) -> u64 {
        *seed ^= *seed << 13;
        *seed ^= *seed >> 7;
        *seed ^= *seed << 17;
        *seed
    }

    #[test]
    fn streaming_sha256_matches_sha2_for_vectors_boundaries_and_split_points() {
        for (input, hex) in [
            (
                &b""[..],
                "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            ),
            (
                &b"abc"[..],
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            ),
            (
                &b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"[..],
                "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
            ),
        ] {
            for stream in [Sha256Stream::new(), Sha256Stream::scalar()] {
                assert_eq!(digest32_to_hex(&streamed(stream, input, [])), hex);
            }
        }
        let mut seed = 0x9e37_79b9_7f4a_7c15_u64;
        let arena: Vec<u8> = (0..4 * 1024 * 1024 + 129)
            .map(|_| xorshift(&mut seed) as u8)
            .collect();
        // Every padding boundary, byte-at-a-time and every two-way split.
        for len in 0..=200 {
            let bytes = &arena[..len];
            let expected = sha2_oracle(bytes);
            assert_eq!(
                streamed(Sha256Stream::new(), bytes, []),
                expected,
                "len={len}"
            );
            assert_eq!(
                streamed(Sha256Stream::scalar(), bytes, []),
                expected,
                "scalar len={len}"
            );
            assert_eq!(
                streamed(Sha256Stream::new(), bytes, std::iter::repeat_n(1, len)),
                expected,
                "bytewise len={len}"
            );
            for split in 0..=len {
                assert_eq!(
                    streamed(Sha256Stream::new(), bytes, [split]),
                    expected,
                    "len={len} split={split}"
                );
            }
        }
        // Random multi-megabyte sizes with random chunking, hardware and scalar.
        for _ in 0..12 {
            let len = (xorshift(&mut seed) as usize) % arena.len();
            let bytes = &arena[..len];
            let expected = sha2_oracle(bytes);
            assert_eq!(sha256_digest(bytes), expected, "one-shot len={len}");
            let chunks: Vec<usize> = (0..64)
                .map(|_| (xorshift(&mut seed) as usize) % 200_000)
                .collect();
            assert_eq!(
                streamed(Sha256Stream::new(), bytes, chunks.iter().copied()),
                expected,
                "len={len}"
            );
            assert_eq!(
                streamed(Sha256Stream::scalar(), bytes, chunks),
                expected,
                "scalar len={len}"
            );
            let mut writer = Sha256Stream::new();
            std::io::Write::write_all(&mut writer, bytes).unwrap();
            assert_eq!(writer.finalize(), expected, "io::Write len={len}");
        }
        assert_eq!(
            streamed(Sha256Stream::new(), &arena, [55, 1, 7, 64, 63, 65, 4096]),
            sha2_oracle(&arena)
        );
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn legacy_shani_digest_reproduces_pre_fix_x86_vectors() {
        // Pre-fix x86 SHA-NI output recorded in #2907.
        assert_eq!(
            legacy_sha256_hex(b"abc"),
            "cc0955dcd66c73f6cd7b721504b8eab9095baf6f793a4aaca38342fc2d200e77"
        );
        assert_eq!(
            legacy_sha256_hex(b""),
            "649dbe81e3694806f8bccc52e702d4997980fbd2b8c1eedb9ca32227b01c2582"
        );
        assert_ne!(
            legacy_sha256_digest(b"abc"),
            rust_scalar_sha256_digest(b"abc")
        );

        // Multi-block tracked fixture: #2907 reported these prefixes for the
        // buggy hardware digest and the standard digest of the same bytes.
        let branded = include_bytes!("../../../../docs/branding/futureox-desgin.fd");
        assert_eq!(
            legacy_sha256_hex(branded),
            "97676271037ddad1b265ab6d6c49a0f3594572d56e865867b03ae2ed2bcf2932"
        );
        assert_eq!(
            sha256_hex(branded),
            "19c5306e4eb304e20288eb13d6caba11be4e63dc6e24f0d084da93d82bdbf66d"
        );
    }
}
