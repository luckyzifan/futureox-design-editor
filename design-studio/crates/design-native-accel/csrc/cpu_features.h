// Runtime CPU feature detection shared by all native-accel kernels.
//
// Detection follows the OS/ISA contracts rather than compiler macros:
// - x86_64 and Windows x86: CPUID leaves 1/7 (including subleaf 1) plus XGETBV OS-state checks
//   (Intel SDM Vol. 2A CPUID / XGETBV). AVX, AVX2, FMA and F16C require
//   OSXSAVE and XCR0 bits 1,2; the AVX-512 family additionally requires XCR0
//   bits 5,6,7 (mask 0xE6) so a kernel never executes an OS-disabled register
//   state. FMA/F16C and AVX-512 extension bits are only published together
//   with their required OS state (AVX-512 extensions also require AVX512F).
// - AArch64: AdvSIMD is mandatory; optional crypto/SVE/dot-product/I8MM/BF16
//   features come from Apple sysctlbyname, Linux getauxval(AT_HWCAP/HWCAP2),
//   or Win32 IsProcessorFeaturePresent.
// - The result is cached once with release/acquire atomics and is immutable
//   host capability data (never derived from document content or caller input).
//
// Feature positions are ABI-stable: existing bits 0..30 keep their original
// bit numbers and meanings. Newer extensions occupy the previously free
// bit positions 11..15, 26..29, 31 and 32..49. The bitset is widened to 64
// bits (returned in the low register bits on x86_64/AArch64), so existing
// callers that inspect the original 32-bit positions keep observing the same
// capability bits because the original return-value register bits are
// preserved.
#ifndef FUTUREOX_CPU_FEATURES_H
#define FUTUREOX_CPU_FEATURES_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define FUTUREOX_CPU_X86_SSE2 (((uint64_t)1u) << 0)
#define FUTUREOX_CPU_X86_SSSE3 (((uint64_t)1u) << 1)
#define FUTUREOX_CPU_X86_SSE41 (((uint64_t)1u) << 2)
#define FUTUREOX_CPU_X86_AVX (((uint64_t)1u) << 3)
#define FUTUREOX_CPU_X86_AVX2 (((uint64_t)1u) << 4)
#define FUTUREOX_CPU_X86_BMI1 (((uint64_t)1u) << 5)
#define FUTUREOX_CPU_X86_BMI2 (((uint64_t)1u) << 6)
#define FUTUREOX_CPU_X86_SHA (((uint64_t)1u) << 7)
#define FUTUREOX_CPU_X86_AVX512F (((uint64_t)1u) << 8)
#define FUTUREOX_CPU_X86_AVX512BW (((uint64_t)1u) << 9)
#define FUTUREOX_CPU_X86_AVX512VL (((uint64_t)1u) << 10)
#define FUTUREOX_CPU_X86_FMA (((uint64_t)1u) << 11)
#define FUTUREOX_CPU_X86_F16C (((uint64_t)1u) << 12)
#define FUTUREOX_CPU_X86_POPCNT (((uint64_t)1u) << 13)
#define FUTUREOX_CPU_X86_AVX512DQ (((uint64_t)1u) << 14)
#define FUTUREOX_CPU_X86_AVX512CD (((uint64_t)1u) << 15)

#define FUTUREOX_CPU_ARM_NEON (((uint64_t)1u) << 16)
#define FUTUREOX_CPU_ARM_AES (((uint64_t)1u) << 17)
#define FUTUREOX_CPU_ARM_SHA2 (((uint64_t)1u) << 18)
#define FUTUREOX_CPU_ARM_CRC32 (((uint64_t)1u) << 19)
#define FUTUREOX_CPU_ARM_ATOMICS (((uint64_t)1u) << 20)
#define FUTUREOX_CPU_ARM_FP16 (((uint64_t)1u) << 21)
#define FUTUREOX_CPU_ARM_DOTPROD (((uint64_t)1u) << 22)
#define FUTUREOX_CPU_ARM_SVE (((uint64_t)1u) << 23)
#define FUTUREOX_CPU_ARM_SVE2 (((uint64_t)1u) << 24)
#define FUTUREOX_CPU_ARM_I8MM (((uint64_t)1u) << 25)
#define FUTUREOX_CPU_ARM_BF16 (((uint64_t)1u) << 26)
#define FUTUREOX_CPU_ARM_SHA1 (((uint64_t)1u) << 27)
#define FUTUREOX_CPU_ARM_SHA3 (((uint64_t)1u) << 28)
#define FUTUREOX_CPU_ARM_SHA512 (((uint64_t)1u) << 29)
#define FUTUREOX_CPU_READY (((uint64_t)1u) << 30)
#define FUTUREOX_CPU_ARM_SM3 (((uint64_t)1u) << 31)

#define FUTUREOX_CPU_X86_AVX512VNNI (((uint64_t)1u) << 32)
#define FUTUREOX_CPU_X86_AVX512VPOPCNTDQ (((uint64_t)1u) << 33)
#define FUTUREOX_CPU_X86_GFNI (((uint64_t)1u) << 34)
#define FUTUREOX_CPU_X86_VAES (((uint64_t)1u) << 35)
#define FUTUREOX_CPU_X86_VPCLMULQDQ (((uint64_t)1u) << 36)
#define FUTUREOX_CPU_ARM_SM4 (((uint64_t)1u) << 37)
#define FUTUREOX_CPU_X86_AVX512VBMI (((uint64_t)1u) << 38)
#define FUTUREOX_CPU_X86_AVX512VBMI2 (((uint64_t)1u) << 39)
#define FUTUREOX_CPU_X86_AVX512BITALG (((uint64_t)1u) << 40)
#define FUTUREOX_CPU_X86_AVX512IFMA (((uint64_t)1u) << 41)
#define FUTUREOX_CPU_X86_AVX512VP2INTERSECT (((uint64_t)1u) << 42)
#define FUTUREOX_CPU_X86_AVX512BF16 (((uint64_t)1u) << 43)
#define FUTUREOX_CPU_X86_AVX512FP16 (((uint64_t)1u) << 44)
#define FUTUREOX_CPU_X86_AVX_VNNI (((uint64_t)1u) << 45)
#define FUTUREOX_CPU_X86_AVX_IFMA (((uint64_t)1u) << 46)
#define FUTUREOX_CPU_X86_SHA512 (((uint64_t)1u) << 47)
#define FUTUREOX_CPU_X86_SM3 (((uint64_t)1u) << 48)
#define FUTUREOX_CPU_X86_SM4 (((uint64_t)1u) << 49)

// Returns the cached immutable 64-bit feature bitset including FUTUREOX_CPU_READY.
uint64_t futureox_cpu_features(void);

// Coarse architecture name for diagnostics/tests: "x86_64", "x86", "arm64", or "generic".
const char* futureox_cpu_architecture(void);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_CPU_FEATURES_H
