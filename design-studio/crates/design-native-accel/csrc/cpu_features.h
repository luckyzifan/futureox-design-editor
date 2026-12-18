// Runtime CPU feature detection shared by all native-accel kernels.
//
// Detection follows the OS/ISA contracts rather than compiler macros:
// - x86_64: CPUID leaves 1/7 plus XGETBV OS-state checks for AVX/AVX2/AVX-512
//   (Intel SDM Vol. 2A CPUID / XGETBV; AVX-512 additionally requires XCR0 bits
//   1, 2, 5, 6, 7 so a kernel never executes an OS-disabled register state).
// - AArch64: AdvSIMD is mandatory; optional crypto/SVE/dot-product/I8MM features
//   come from Apple sysctlbyname, Linux getauxval(AT_HWCAP/HWCAP2), or Win32
//   IsProcessorFeaturePresent.
// - The result is cached once with release/acquire atomics and is immutable
//   host capability data (never derived from document content or caller input).
#ifndef FUTUREOX_CPU_FEATURES_H
#define FUTUREOX_CPU_FEATURES_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum FutureoxCpuFeature {
    FUTUREOX_CPU_X86_SSE2 = 1u << 0,
    FUTUREOX_CPU_X86_SSSE3 = 1u << 1,
    FUTUREOX_CPU_X86_SSE41 = 1u << 2,
    FUTUREOX_CPU_X86_AVX = 1u << 3,
    FUTUREOX_CPU_X86_AVX2 = 1u << 4,
    FUTUREOX_CPU_X86_BMI1 = 1u << 5,
    FUTUREOX_CPU_X86_BMI2 = 1u << 6,
    FUTUREOX_CPU_X86_SHA = 1u << 7,
    FUTUREOX_CPU_X86_AVX512F = 1u << 8,
    FUTUREOX_CPU_X86_AVX512BW = 1u << 9,
    FUTUREOX_CPU_X86_AVX512VL = 1u << 10,

    FUTUREOX_CPU_ARM_NEON = 1u << 16,
    FUTUREOX_CPU_ARM_AES = 1u << 17,
    FUTUREOX_CPU_ARM_SHA2 = 1u << 18,
    FUTUREOX_CPU_ARM_CRC32 = 1u << 19,
    FUTUREOX_CPU_ARM_ATOMICS = 1u << 20,
    FUTUREOX_CPU_ARM_FP16 = 1u << 21,
    FUTUREOX_CPU_ARM_DOTPROD = 1u << 22,
    FUTUREOX_CPU_ARM_SVE = 1u << 23,
    FUTUREOX_CPU_ARM_SVE2 = 1u << 24,
    FUTUREOX_CPU_ARM_I8MM = 1u << 25,

    FUTUREOX_CPU_READY = 1u << 30
};

// Returns the cached immutable feature bitset including FUTUREOX_CPU_READY.
uint32_t futureox_cpu_features(void);

// Coarse architecture name for diagnostics/tests: "x86_64", "arm64", or "generic".
const char* futureox_cpu_architecture(void);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_CPU_FEATURES_H
