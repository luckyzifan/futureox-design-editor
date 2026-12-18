//! Safe Rust view of the shared native CPU feature detector
//! (`csrc/cpu_features.c`). The C layer is the single source of truth for
//! CPUID/XGETBV, Apple sysctl, Linux HWCAP and Windows feature detection so
//! Rust, C11 and C++17 kernels always rank the same machine capabilities.

use std::ffi::CStr;

pub const X86_SSE2: u32 = 1 << 0;
pub const X86_SSSE3: u32 = 1 << 1;
pub const X86_SSE41: u32 = 1 << 2;
pub const X86_AVX: u32 = 1 << 3;
pub const X86_AVX2: u32 = 1 << 4;
pub const X86_BMI1: u32 = 1 << 5;
pub const X86_BMI2: u32 = 1 << 6;
pub const X86_SHA: u32 = 1 << 7;
pub const X86_AVX512F: u32 = 1 << 8;
pub const X86_AVX512BW: u32 = 1 << 9;
pub const X86_AVX512VL: u32 = 1 << 10;

pub const ARM_NEON: u32 = 1 << 16;
pub const ARM_AES: u32 = 1 << 17;
pub const ARM_SHA2: u32 = 1 << 18;
pub const ARM_CRC32: u32 = 1 << 19;
pub const ARM_ATOMICS: u32 = 1 << 20;
pub const ARM_FP16: u32 = 1 << 21;
pub const ARM_DOTPROD: u32 = 1 << 22;
pub const ARM_SVE: u32 = 1 << 23;
pub const ARM_SVE2: u32 = 1 << 24;
pub const ARM_I8MM: u32 = 1 << 25;

pub const READY: u32 = 1 << 30;

unsafe extern "C" {
    fn futureox_cpu_features() -> u32;
    fn futureox_cpu_architecture() -> *const std::ffi::c_char;
}

/// Ordered backend choice for diagnostics and higher-level dispatch.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum SimdBackend {
    Scalar,
    Sse2,
    Ssse3,
    Sse41,
    Avx2,
    Avx512,
    Neon,
}

/// Cached host ISA capabilities. Safe to call from any thread; construction
/// queries the immutable host policy once and performs no heap allocation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CpuFeatures {
    raw: u32,
}

impl CpuFeatures {
    /// Read the cached host feature bitset from the native detector.
    #[inline]
    pub fn detect() -> Self {
        // SAFETY: `futureox_cpu_features` takes no pointers, uses release/acquire
        // atomic publication, and returns immutable capability bits.
        Self {
            raw: unsafe { futureox_cpu_features() },
        }
    }

    #[inline]
    pub const fn from_bits(raw: u32) -> Self {
        Self { raw }
    }

    #[inline]
    pub const fn bits(self) -> u32 {
        self.raw
    }

    #[inline]
    pub const fn has(self, feature: u32) -> bool {
        (self.raw & feature) == feature
    }

    #[inline]
    pub fn architecture(self) -> &'static str {
        // SAFETY: the C function returns a pointer to a static NUL-terminated
        // string literal valid for the process lifetime.
        let ptr = unsafe { futureox_cpu_architecture() };
        if ptr.is_null() {
            return "generic";
        }
        // SAFETY: `ptr` is a valid static C string as guaranteed by the C API.
        unsafe { CStr::from_ptr(ptr) }
            .to_str()
            .unwrap_or("generic")
    }

    /// Best ISA backend supported by both the host and verified kernels.
    #[inline]
    pub const fn best_simd(self) -> SimdBackend {
        if self.has(X86_AVX512F)
            && self.has(X86_AVX512BW)
            && self.has(X86_AVX512VL)
        {
            SimdBackend::Avx512
        } else if self.has(X86_AVX2) {
            SimdBackend::Avx2
        } else if self.has(X86_SSE41) {
            SimdBackend::Sse41
        } else if self.has(X86_SSSE3) {
            SimdBackend::Ssse3
        } else if self.has(X86_SSE2) {
            SimdBackend::Sse2
        } else if self.has(ARM_NEON) {
            SimdBackend::Neon
        } else {
            SimdBackend::Scalar
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_cpu_feature_detector_matches_architecture_invariants() {
        let features = CpuFeatures::detect();
        assert!(features.has(READY), "native detector must publish READY");
        assert_eq!(features.bits(), CpuFeatures::detect().bits());
        assert_eq!(features.best_simd(), CpuFeatures::from_bits(features.bits()).best_simd());

        #[cfg(target_arch = "x86_64")]
        {
            assert_eq!(features.architecture(), "x86_64");
            assert!(features.has(X86_SSE2), "x86_64 baseline must expose SSE2");
            if features.has(X86_AVX2) {
                assert!(features.has(X86_AVX));
                assert!(features.has(X86_SSSE3));
                assert!(features.has(X86_SSE41));
            }
            if features.has(X86_AVX512F) {
                assert!(features.has(X86_AVX));
                assert!(features.has(X86_AVX2));
            }
        }

        #[cfg(target_arch = "aarch64")]
        {
            assert_eq!(features.architecture(), "arm64");
            assert!(features.has(ARM_NEON), "AArch64 baseline must expose AdvSIMD");
            if features.has(ARM_SVE2) {
                assert!(features.has(ARM_SVE));
            }
        }
    }

    #[test]
    fn best_backend_ranks_highest_available_isa_deterministically() {
        // Synthetic ranking table: every stronger ISA must win regardless of
        // lower bits, and partial feature sets must fall back fail-closed.
        let build = |bits: &[u32]| bits.iter().copied().fold(READY, |acc, bit| acc | bit);
        assert_eq!(CpuFeatures::from_bits(READY).best_simd(), SimdBackend::Scalar);
        assert_eq!(
            CpuFeatures::from_bits(build(&[ARM_NEON])).best_simd(),
            SimdBackend::Neon
        );
        assert_eq!(
            CpuFeatures::from_bits(build(&[X86_SSE2])).best_simd(),
            SimdBackend::Sse2
        );
        assert_eq!(
            CpuFeatures::from_bits(build(&[X86_SSE2, X86_SSSE3])).best_simd(),
            SimdBackend::Ssse3
        );
        assert_eq!(
            CpuFeatures::from_bits(build(&[X86_SSE2, X86_SSSE3, X86_SSE41]))
                .best_simd(),
            SimdBackend::Sse41
        );
        assert_eq!(
            CpuFeatures::from_bits(build(&[
                X86_SSE2,
                X86_SSSE3,
                X86_SSE41,
                X86_AVX,
                X86_AVX2
            ]))
            .best_simd(),
            SimdBackend::Avx2
        );
        // AVX-512 only wins when F + BW + VL are all present and OS-enabled
        // bits were published by the detector.
        assert_eq!(
            CpuFeatures::from_bits(build(&[
                X86_SSE2,
                X86_SSSE3,
                X86_SSE41,
                X86_AVX,
                X86_AVX2,
                X86_AVX512F
            ]))
            .best_simd(),
            SimdBackend::Avx2
        );
        assert_eq!(
            CpuFeatures::from_bits(build(&[
                X86_SSE2,
                X86_SSSE3,
                X86_SSE41,
                X86_AVX,
                X86_AVX2,
                X86_AVX512F,
                X86_AVX512BW,
                X86_AVX512VL
            ]))
            .best_simd(),
            SimdBackend::Avx512
        );
    }

    #[test]
    fn hardware_sha256_dispatch_agrees_with_shared_features() {
        let features = CpuFeatures::detect();
        #[cfg(target_arch = "aarch64")]
        let expected = features.has(ARM_SHA2);
        #[cfg(target_arch = "x86_64")]
        let expected = features.has(X86_SHA | X86_SSSE3 | X86_SSE41);
        #[cfg(not(any(target_arch = "aarch64", target_arch = "x86_64")))]
        let expected = false;
        assert_eq!(crate::sha256_hw_supported(), expected);
    }
}
