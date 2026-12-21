//! Safe Rust view of the shared native CPU feature detector
//! (`csrc/cpu_features.c`). The C layer is the single source of truth for
//! CPUID/XGETBV, Apple sysctl, Linux HWCAP and Windows feature detection so
//! Rust, C11 and C++17 kernels always rank the same machine capabilities.

use std::ffi::CStr;

pub const X86_SSE2: u64 = 1 << 0;
pub const X86_SSSE3: u64 = 1 << 1;
pub const X86_SSE41: u64 = 1 << 2;
pub const X86_AVX: u64 = 1 << 3;
pub const X86_AVX2: u64 = 1 << 4;
pub const X86_BMI1: u64 = 1 << 5;
pub const X86_BMI2: u64 = 1 << 6;
pub const X86_SHA: u64 = 1 << 7;
pub const X86_AVX512F: u64 = 1 << 8;
pub const X86_AVX512BW: u64 = 1 << 9;
pub const X86_AVX512VL: u64 = 1 << 10;
pub const X86_FMA: u64 = 1 << 11;
pub const X86_F16C: u64 = 1 << 12;
pub const X86_POPCNT: u64 = 1 << 13;
pub const X86_AVX512DQ: u64 = 1 << 14;
pub const X86_AVX512CD: u64 = 1 << 15;

pub const ARM_NEON: u64 = 1 << 16;
pub const ARM_AES: u64 = 1 << 17;
pub const ARM_SHA2: u64 = 1 << 18;
pub const ARM_CRC32: u64 = 1 << 19;
pub const ARM_ATOMICS: u64 = 1 << 20;
pub const ARM_FP16: u64 = 1 << 21;
pub const ARM_DOTPROD: u64 = 1 << 22;
pub const ARM_SVE: u64 = 1 << 23;
pub const ARM_SVE2: u64 = 1 << 24;
pub const ARM_I8MM: u64 = 1 << 25;
pub const ARM_BF16: u64 = 1 << 26;
pub const ARM_SHA1: u64 = 1 << 27;
pub const ARM_SHA3: u64 = 1 << 28;
pub const ARM_SHA512: u64 = 1 << 29;
pub const READY: u64 = 1 << 30;
pub const ARM_SM3: u64 = 1 << 31;

pub const X86_AVX512VNNI: u64 = 1 << 32;
pub const X86_AVX512VPOPCNTDQ: u64 = 1 << 33;
pub const X86_GFNI: u64 = 1 << 34;
pub const X86_VAES: u64 = 1 << 35;
pub const X86_VPCLMULQDQ: u64 = 1 << 36;
pub const ARM_SM4: u64 = 1 << 37;
pub const X86_AVX512VBMI: u64 = 1 << 38;
pub const X86_AVX512VBMI2: u64 = 1 << 39;
pub const X86_AVX512BITALG: u64 = 1 << 40;
pub const X86_AVX512IFMA: u64 = 1 << 41;
pub const X86_AVX512VP2INTERSECT: u64 = 1 << 42;
pub const X86_AVX512BF16: u64 = 1 << 43;
pub const X86_AVX512FP16: u64 = 1 << 44;
pub const X86_AVX_VNNI: u64 = 1 << 45;
pub const X86_AVX_IFMA: u64 = 1 << 46;
pub const X86_SHA512: u64 = 1 << 47;
pub const X86_SM3: u64 = 1 << 48;
pub const X86_SM4: u64 = 1 << 49;

/// Known feature bits in ascending bit order with human-readable names.
const FEATURE_NAMES: &[(u64, &str)] = &[
    (X86_SSE2, "sse2"),
    (X86_SSSE3, "ssse3"),
    (X86_SSE41, "sse4.1"),
    (X86_AVX, "avx"),
    (X86_AVX2, "avx2"),
    (X86_BMI1, "bmi1"),
    (X86_BMI2, "bmi2"),
    (X86_SHA, "sha"),
    (X86_AVX512F, "avx512f"),
    (X86_AVX512BW, "avx512bw"),
    (X86_AVX512VL, "avx512vl"),
    (X86_FMA, "fma"),
    (X86_F16C, "f16c"),
    (X86_POPCNT, "popcnt"),
    (X86_AVX512DQ, "avx512dq"),
    (X86_AVX512CD, "avx512cd"),
    (ARM_NEON, "neon"),
    (ARM_AES, "aes"),
    (ARM_SHA2, "sha2"),
    (ARM_CRC32, "crc32"),
    (ARM_ATOMICS, "atomics"),
    (ARM_FP16, "fp16"),
    (ARM_DOTPROD, "dotprod"),
    (ARM_SVE, "sve"),
    (ARM_SVE2, "sve2"),
    (ARM_I8MM, "i8mm"),
    (ARM_BF16, "bf16"),
    (ARM_SHA1, "sha1"),
    (ARM_SHA3, "sha3"),
    (ARM_SHA512, "sha512"),
    (ARM_SM3, "sm3"),
    (X86_AVX512VNNI, "avx512vnni"),
    (X86_AVX512VPOPCNTDQ, "avx512vpopcntdq"),
    (X86_GFNI, "gfni"),
    (X86_VAES, "vaes"),
    (X86_VPCLMULQDQ, "vpclmulqdq"),
    (ARM_SM4, "sm4"),
    (X86_AVX512VBMI, "avx512vbmi"),
    (X86_AVX512VBMI2, "avx512vbmi2"),
    (X86_AVX512BITALG, "avx512bitalg"),
    (X86_AVX512IFMA, "avx512ifma"),
    (X86_AVX512VP2INTERSECT, "avx512vp2intersect"),
    (X86_AVX512BF16, "avx512bf16"),
    (X86_AVX512FP16, "avx512fp16"),
    (X86_AVX_VNNI, "avx_vnni"),
    (X86_AVX_IFMA, "avx_ifma"),
    (X86_SHA512, "sha512"),
    (X86_SM3, "sm3"),
    (X86_SM4, "sm4"),
];

unsafe extern "C" {
    fn futureox_cpu_features() -> u64;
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
    raw: u64,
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
    pub const fn from_bits(raw: u64) -> Self {
        Self { raw }
    }

    #[inline]
    pub const fn bits(self) -> u64 {
        self.raw
    }

    #[inline]
    pub const fn has(self, feature: u64) -> bool {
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
        unsafe { CStr::from_ptr(ptr) }.to_str().unwrap_or("generic")
    }

    /// Human-readable names of every known ISA feature bit set in this bitset,
    /// in ascending bit order. `READY` is bookkeeping, not an ISA feature.
    pub fn feature_names(self) -> Vec<&'static str> {
        FEATURE_NAMES
            .iter()
            .filter_map(|&(bit, name)| ((self.raw & bit) == bit).then_some(name))
            .collect()
    }

    /// One-line diagnostic description of the detected host capabilities.
    pub fn describe(self) -> String {
        let names = self.feature_names();
        if names.is_empty() {
            format!(
                "arch={} simd={:?} features=[]",
                self.architecture(),
                self.best_simd()
            )
        } else {
            format!(
                "arch={} simd={:?} features=[{}]",
                self.architecture(),
                self.best_simd(),
                names.join(",")
            )
        }
    }

    /// Best ISA backend supported by both the host and verified kernels.
    #[inline]
    pub const fn best_simd(self) -> SimdBackend {
        if self.has(X86_AVX512F) && self.has(X86_AVX512BW) && self.has(X86_AVX512VL) {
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

impl std::fmt::Display for CpuFeatures {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.describe())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL_FEATURE_BITS: &[u64] = &[
        X86_SSE2,
        X86_SSSE3,
        X86_SSE41,
        X86_AVX,
        X86_AVX2,
        X86_BMI1,
        X86_BMI2,
        X86_SHA,
        X86_AVX512F,
        X86_AVX512BW,
        X86_AVX512VL,
        X86_FMA,
        X86_F16C,
        X86_POPCNT,
        X86_AVX512DQ,
        X86_AVX512CD,
        ARM_NEON,
        ARM_AES,
        ARM_SHA2,
        ARM_CRC32,
        ARM_ATOMICS,
        ARM_FP16,
        ARM_DOTPROD,
        ARM_SVE,
        ARM_SVE2,
        ARM_I8MM,
        ARM_BF16,
        ARM_SHA1,
        ARM_SHA3,
        ARM_SHA512,
        ARM_SM3,
        X86_AVX512VNNI,
        X86_AVX512VPOPCNTDQ,
        X86_GFNI,
        X86_VAES,
        X86_VPCLMULQDQ,
        ARM_SM4,
        X86_AVX512VBMI,
        X86_AVX512VBMI2,
        X86_AVX512BITALG,
        X86_AVX512IFMA,
        X86_AVX512VP2INTERSECT,
        X86_AVX512BF16,
        X86_AVX512FP16,
        X86_AVX_VNNI,
        X86_AVX_IFMA,
        X86_SHA512,
        X86_SM3,
        X86_SM4,
    ];

    #[test]
    fn feature_constants_preserve_legacy_positions_and_are_disjoint() {
        // Existing bit numbers and READY stay ABI-stable.
        assert_eq!(X86_SSE2, 1 << 0);
        assert_eq!(X86_SSSE3, 1 << 1);
        assert_eq!(X86_SSE41, 1 << 2);
        assert_eq!(X86_AVX, 1 << 3);
        assert_eq!(X86_AVX2, 1 << 4);
        assert_eq!(X86_BMI1, 1 << 5);
        assert_eq!(X86_BMI2, 1 << 6);
        assert_eq!(X86_SHA, 1 << 7);
        assert_eq!(X86_AVX512F, 1 << 8);
        assert_eq!(X86_AVX512BW, 1 << 9);
        assert_eq!(X86_AVX512VL, 1 << 10);
        assert_eq!(ARM_NEON, 1 << 16);
        assert_eq!(ARM_AES, 1 << 17);
        assert_eq!(ARM_SHA2, 1 << 18);
        assert_eq!(ARM_CRC32, 1 << 19);
        assert_eq!(ARM_ATOMICS, 1 << 20);
        assert_eq!(ARM_FP16, 1 << 21);
        assert_eq!(ARM_DOTPROD, 1 << 22);
        assert_eq!(ARM_SVE, 1 << 23);
        assert_eq!(ARM_SVE2, 1 << 24);
        assert_eq!(ARM_I8MM, 1 << 25);
        assert_eq!(READY, 1 << 30);

        let mut seen = 0u64;
        for &bit in ALL_FEATURE_BITS {
            assert!(bit.is_power_of_two(), "feature bits must be single bits");
            assert_ne!(bit, READY);
            assert_eq!(seen & bit, 0, "feature bit {bit:#x} is duplicated");
            seen |= bit;
        }
        assert_eq!(
            seen & READY,
            0,
            "READY must not collide with ISA feature bits"
        );
    }

    #[test]
    fn shared_cpu_feature_detector_matches_architecture_invariants() {
        let features = CpuFeatures::detect();
        assert!(features.has(READY), "native detector must publish READY");
        assert_eq!(features.bits(), CpuFeatures::detect().bits());
        assert_eq!(
            features.best_simd(),
            CpuFeatures::from_bits(features.bits()).best_simd()
        );
        assert!(features.describe().contains("arch="));

        #[cfg(target_arch = "x86_64")]
        {
            assert_eq!(features.architecture(), "x86_64");
            assert!(features.has(X86_SSE2), "x86_64 baseline must expose SSE2");
            assert!(
                features.feature_names().contains(&"sse2"),
                "diagnostics must name detected x86 features"
            );
            if features.has(X86_AVX2) {
                assert!(features.has(X86_AVX));
                assert!(features.has(X86_SSSE3));
                assert!(features.has(X86_SSE41));
            }
            if features.has(X86_FMA) || features.has(X86_F16C) {
                assert!(
                    features.has(X86_AVX),
                    "OS-state-gated FMA/F16C require AVX state"
                );
            }
            if features.has(X86_VAES) || features.has(X86_VPCLMULQDQ) {
                assert!(
                    features.has(X86_AVX),
                    "VEX/EVEX VAES/VPCLMULQDQ require AVX OS state"
                );
            }
            if features.has(X86_AVX512F) {
                assert!(features.has(X86_AVX));
                assert!(features.has(X86_AVX2));
            }
            for &extension in &[
                X86_AVX512DQ,
                X86_AVX512CD,
                X86_AVX512VNNI,
                X86_AVX512VPOPCNTDQ,
                X86_AVX512VBMI,
                X86_AVX512VBMI2,
                X86_AVX512BITALG,
                X86_AVX512IFMA,
                X86_AVX512VP2INTERSECT,
                X86_AVX512BF16,
                X86_AVX512FP16,
            ] {
                if features.has(extension) {
                    assert!(features.has(X86_AVX512F));
                    assert!(features.has(X86_AVX));
                }
            }
        }

        #[cfg(target_arch = "aarch64")]
        {
            assert_eq!(features.architecture(), "arm64");
            assert!(
                features.has(ARM_NEON),
                "AArch64 baseline must expose AdvSIMD"
            );
            assert!(
                features.feature_names().contains(&"neon"),
                "diagnostics must name detected ARM features"
            );
            if features.has(ARM_SVE2) {
                assert!(features.has(ARM_SVE));
            }
        }
    }

    #[test]
    fn best_backend_ranks_highest_available_isa_deterministically() {
        // Synthetic ranking table: every stronger ISA must win regardless of
        // lower bits, and partial feature sets must fall back fail-closed.
        let build = |bits: &[u64]| bits.iter().copied().fold(READY, |acc, bit| acc | bit);
        assert_eq!(
            CpuFeatures::from_bits(READY).best_simd(),
            SimdBackend::Scalar
        );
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
            CpuFeatures::from_bits(build(&[X86_SSE2, X86_SSSE3, X86_SSE41])).best_simd(),
            SimdBackend::Sse41
        );
        assert_eq!(
            CpuFeatures::from_bits(build(&[X86_SSE2, X86_SSSE3, X86_SSE41, X86_AVX, X86_AVX2]))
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
        // Extra AVX-512 subfeatures do not bypass the F+BW+VL contract.
        assert_eq!(
            CpuFeatures::from_bits(build(&[
                X86_SSE2,
                X86_SSSE3,
                X86_SSE41,
                X86_AVX,
                X86_AVX2,
                X86_AVX512F,
                X86_AVX512DQ,
                X86_AVX512CD,
                X86_AVX512VNNI,
                X86_AVX512VPOPCNTDQ
            ]))
            .best_simd(),
            SimdBackend::Avx2
        );
        // AVX/FMA/F16C without AVX2 do not promote above SSE4.1.
        assert_eq!(
            CpuFeatures::from_bits(build(&[
                X86_SSE2, X86_SSSE3, X86_SSE41, X86_AVX, X86_FMA, X86_F16C, X86_POPCNT, X86_GFNI
            ]))
            .best_simd(),
            SimdBackend::Sse41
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
                X86_AVX512VL,
                X86_AVX512VNNI,
                X86_VAES,
                X86_VPCLMULQDQ
            ]))
            .best_simd(),
            SimdBackend::Avx512
        );
    }

    #[test]
    fn feature_names_and_describe_report_synthetic_bitsets() {
        assert!(CpuFeatures::from_bits(READY).feature_names().is_empty());

        let x86 = CpuFeatures::from_bits(
            READY
                | X86_SSE2
                | X86_AVX
                | X86_AVX2
                | X86_FMA
                | X86_F16C
                | X86_POPCNT
                | X86_AVX512VNNI
                | X86_AVX512VPOPCNTDQ
                | X86_GFNI
                | X86_VAES
                | X86_VPCLMULQDQ
                | X86_SHA512
                | X86_SM3
                | X86_SM4,
        );
        let names = x86.feature_names();
        for expected in [
            "sse2",
            "avx",
            "avx2",
            "fma",
            "f16c",
            "popcnt",
            "avx512vnni",
            "avx512vpopcntdq",
            "gfni",
            "vaes",
            "vpclmulqdq",
            "sha512",
            "sm3",
            "sm4",
        ] {
            assert!(names.contains(&expected), "missing feature name {expected}");
        }
        assert!(!names.contains(&"avx512f"));
        let description = x86.describe();
        assert!(description.contains("simd=Avx2"));
        assert!(description.contains("vpclmulqdq"));
        assert_eq!(format!("{x86}"), description);

        let arm = CpuFeatures::from_bits(
            READY | ARM_NEON | ARM_BF16 | ARM_SHA1 | ARM_SHA3 | ARM_SHA512 | ARM_SM3 | ARM_SM4,
        );
        let names = arm.feature_names();
        for expected in ["neon", "bf16", "sha1", "sha3", "sha512", "sm3", "sm4"] {
            assert!(names.contains(&expected), "missing feature name {expected}");
        }
        assert_eq!(arm.best_simd(), SimdBackend::Neon);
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

    #[test]
    fn hardware_sha1_dispatch_agrees_with_shared_features() {
        let features = CpuFeatures::detect();
        #[cfg(target_arch = "aarch64")]
        let expected = features.has(ARM_SHA1);
        #[cfg(target_arch = "x86_64")]
        let expected = features.has(X86_SHA | X86_SSSE3 | X86_SSE41);
        #[cfg(not(any(target_arch = "aarch64", target_arch = "x86_64")))]
        let expected = false;
        assert_eq!(crate::sha1_hw_supported(), expected);
    }

    #[test]
    fn c_header_feature_bitmasks_match_rust_constants() {
        let header = include_str!("../csrc/cpu_features.h");
        let rust_constants: &[(&str, u64)] = &[
            ("FUTUREOX_CPU_X86_SSE2", X86_SSE2),
            ("FUTUREOX_CPU_X86_SSSE3", X86_SSSE3),
            ("FUTUREOX_CPU_X86_SSE41", X86_SSE41),
            ("FUTUREOX_CPU_X86_AVX", X86_AVX),
            ("FUTUREOX_CPU_X86_AVX2", X86_AVX2),
            ("FUTUREOX_CPU_X86_BMI1", X86_BMI1),
            ("FUTUREOX_CPU_X86_BMI2", X86_BMI2),
            ("FUTUREOX_CPU_X86_SHA", X86_SHA),
            ("FUTUREOX_CPU_X86_AVX512F", X86_AVX512F),
            ("FUTUREOX_CPU_X86_AVX512BW", X86_AVX512BW),
            ("FUTUREOX_CPU_X86_AVX512VL", X86_AVX512VL),
            ("FUTUREOX_CPU_X86_FMA", X86_FMA),
            ("FUTUREOX_CPU_X86_F16C", X86_F16C),
            ("FUTUREOX_CPU_X86_POPCNT", X86_POPCNT),
            ("FUTUREOX_CPU_X86_AVX512DQ", X86_AVX512DQ),
            ("FUTUREOX_CPU_X86_AVX512CD", X86_AVX512CD),
            ("FUTUREOX_CPU_ARM_NEON", ARM_NEON),
            ("FUTUREOX_CPU_ARM_AES", ARM_AES),
            ("FUTUREOX_CPU_ARM_SHA2", ARM_SHA2),
            ("FUTUREOX_CPU_ARM_CRC32", ARM_CRC32),
            ("FUTUREOX_CPU_ARM_ATOMICS", ARM_ATOMICS),
            ("FUTUREOX_CPU_ARM_FP16", ARM_FP16),
            ("FUTUREOX_CPU_ARM_DOTPROD", ARM_DOTPROD),
            ("FUTUREOX_CPU_ARM_SVE", ARM_SVE),
            ("FUTUREOX_CPU_ARM_SVE2", ARM_SVE2),
            ("FUTUREOX_CPU_ARM_I8MM", ARM_I8MM),
            ("FUTUREOX_CPU_ARM_BF16", ARM_BF16),
            ("FUTUREOX_CPU_ARM_SHA1", ARM_SHA1),
            ("FUTUREOX_CPU_ARM_SHA3", ARM_SHA3),
            ("FUTUREOX_CPU_ARM_SHA512", ARM_SHA512),
            ("FUTUREOX_CPU_READY", READY),
            ("FUTUREOX_CPU_ARM_SM3", ARM_SM3),
            ("FUTUREOX_CPU_X86_AVX512VNNI", X86_AVX512VNNI),
            ("FUTUREOX_CPU_X86_AVX512VPOPCNTDQ", X86_AVX512VPOPCNTDQ),
            ("FUTUREOX_CPU_X86_GFNI", X86_GFNI),
            ("FUTUREOX_CPU_X86_VAES", X86_VAES),
            ("FUTUREOX_CPU_X86_VPCLMULQDQ", X86_VPCLMULQDQ),
            ("FUTUREOX_CPU_ARM_SM4", ARM_SM4),
            ("FUTUREOX_CPU_X86_AVX512VBMI", X86_AVX512VBMI),
            ("FUTUREOX_CPU_X86_AVX512VBMI2", X86_AVX512VBMI2),
            ("FUTUREOX_CPU_X86_AVX512BITALG", X86_AVX512BITALG),
            ("FUTUREOX_CPU_X86_AVX512IFMA", X86_AVX512IFMA),
            (
                "FUTUREOX_CPU_X86_AVX512VP2INTERSECT",
                X86_AVX512VP2INTERSECT,
            ),
            ("FUTUREOX_CPU_X86_AVX512BF16", X86_AVX512BF16),
            ("FUTUREOX_CPU_X86_AVX512FP16", X86_AVX512FP16),
            ("FUTUREOX_CPU_X86_AVX_VNNI", X86_AVX_VNNI),
            ("FUTUREOX_CPU_X86_AVX_IFMA", X86_AVX_IFMA),
            ("FUTUREOX_CPU_X86_SHA512", X86_SHA512),
            ("FUTUREOX_CPU_X86_SM3", X86_SM3),
            ("FUTUREOX_CPU_X86_SM4", X86_SM4),
        ];

        let mut header_macros = std::collections::HashMap::new();
        for line in header.lines() {
            let trimmed = line.trim();
            let Some(rest) = trimmed.strip_prefix("#define FUTUREOX_CPU_") else {
                continue;
            };
            let mut parts = rest.splitn(2, char::is_whitespace);
            let suffix = parts.next().expect("macro name");
            if suffix == "FEATURES_H" {
                continue;
            }
            let rhs = parts.next().expect("macro value").trim();
            let shift_str = rhs
                .strip_prefix("(((uint64_t)1u) << ")
                .and_then(|s| s.strip_suffix(')'))
                .unwrap_or_else(|| panic!("unexpected bitmask expression for {suffix}: {rhs}"));
            let bit: u32 = shift_str
                .parse()
                .unwrap_or_else(|_| panic!("invalid shift for {suffix}: {shift_str}"));
            let name = format!("FUTUREOX_CPU_{suffix}");
            assert!(
                header_macros.insert(name.clone(), 1u64 << bit).is_none(),
                "duplicate C macro {name}"
            );
        }

        assert_eq!(
            header_macros.len(),
            rust_constants.len(),
            "C header macro count ({}) drifted from Rust constants ({})",
            header_macros.len(),
            rust_constants.len()
        );
        for &(name, rust_mask) in rust_constants {
            let Some(&c_mask) = header_macros.get(name) else {
                panic!("missing C header macro {name}");
            };
            assert_eq!(
                c_mask, rust_mask,
                "bitmask mismatch for {name}: C={c_mask:#x}, Rust={rust_mask:#x}"
            );
        }
    }
}
