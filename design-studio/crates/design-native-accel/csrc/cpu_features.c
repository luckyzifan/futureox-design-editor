#include "cpu_features.h"

#include <stddef.h>

#if defined(__x86_64__) || defined(_M_X64)
#if defined(_MSC_VER) && !defined(__clang__)
#include <intrin.h>
#include <immintrin.h>
#else
#include <cpuid.h>
#endif
#elif defined(__aarch64__) || defined(_M_ARM64)
#if defined(__APPLE__)
#include <sys/sysctl.h>
#elif defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <sys/auxv.h>
#ifndef AT_HWCAP2
#define AT_HWCAP2 26
#endif
#ifndef HWCAP_ASIMD
#define HWCAP_ASIMD (1UL << 1)
#endif
#ifndef HWCAP_AES
#define HWCAP_AES (1UL << 3)
#endif
#ifndef HWCAP_SHA2
#define HWCAP_SHA2 (1UL << 6)
#endif
#ifndef HWCAP_CRC32
#define HWCAP_CRC32 (1UL << 7)
#endif
#ifndef HWCAP_ATOMICS
#define HWCAP_ATOMICS (1UL << 8)
#endif
#ifndef HWCAP_ASIMDHP
#define HWCAP_ASIMDHP (1UL << 10)
#endif
#ifndef HWCAP_ASIMDDP
#define HWCAP_ASIMDDP (1UL << 20)
#endif
#ifndef HWCAP_SVE
#define HWCAP_SVE (1UL << 22)
#endif
#ifndef HWCAP2_SVE2
#define HWCAP2_SVE2 (1UL << 1)
#endif
#ifndef HWCAP2_I8MM
#define HWCAP2_I8MM (1UL << 13)
#endif
#endif
#endif

#if defined(_MSC_VER) && !defined(__clang__)
#include <intrin.h>
__declspec(align(64)) static volatile long g_futureox_cpu_features = 0L;

static uint32_t load_cached_features(void) {
    return (uint32_t)_InterlockedCompareExchange(&g_futureox_cpu_features, 0L, 0L);
}

static void store_cached_features(uint32_t value) {
    _InterlockedExchange(&g_futureox_cpu_features, (long)value);
}
#else
// One cache line of isolation: capability discovery is read-only after first
// publication but may be queried concurrently by render/worker threads.
_Alignas(64) static uint32_t g_futureox_cpu_features = 0;

static uint32_t load_cached_features(void) {
    return __atomic_load_n(&g_futureox_cpu_features, __ATOMIC_ACQUIRE);
}

static void store_cached_features(uint32_t value) {
    __atomic_store_n(&g_futureox_cpu_features, value, __ATOMIC_RELEASE);
}
#endif

#if defined(__x86_64__) || defined(_M_X64)
static void cpuid_x86(unsigned int leaf, unsigned int subleaf,
                      unsigned int* a, unsigned int* b,
                      unsigned int* c, unsigned int* d) {
#if defined(_MSC_VER) && !defined(__clang__)
    int info[4] = {0, 0, 0, 0};
    __cpuidex(info, (int)leaf, (int)subleaf);
    *a = (unsigned int)info[0];
    *b = (unsigned int)info[1];
    *c = (unsigned int)info[2];
    *d = (unsigned int)info[3];
#else
    __cpuid_count(leaf, subleaf, *a, *b, *c, *d);
#endif
}

static uint64_t read_xcr0(void) {
#if defined(_MSC_VER) && !defined(__clang__)
    return (uint64_t)_xgetbv(0);
#else
    unsigned int lo = 0, hi = 0;
    __asm__ volatile("xgetbv" : "=a"(lo), "=d"(hi) : "c"(0));
    return ((uint64_t)hi << 32) | (uint64_t)lo;
#endif
}

static uint32_t detect_features(void) {
    uint32_t features = FUTUREOX_CPU_READY;
    unsigned int max_leaf = 0, b0 = 0, c0 = 0, d0 = 0;
    cpuid_x86(0, 0, &max_leaf, &b0, &c0, &d0);
    if (max_leaf < 1) {
        return features;
    }
    unsigned int a = 0, b = 0, c = 0, d = 0;
    cpuid_x86(1, 0, &a, &b, &c, &d);
    if ((d & (1u << 26)) != 0u) features |= FUTUREOX_CPU_X86_SSE2;
    if ((c & (1u << 9)) != 0u) features |= FUTUREOX_CPU_X86_SSSE3;
    if ((c & (1u << 19)) != 0u) features |= FUTUREOX_CPU_X86_SSE41;

    const int osxsave = (c & (1u << 27)) != 0u;
    const int avx = (c & (1u << 28)) != 0u;
    int avx_os_state = 0;
    uint64_t xcr0 = 0;
    if (osxsave && avx) {
        xcr0 = read_xcr0();
        if ((xcr0 & 0x6u) == 0x6u) {
            features |= FUTUREOX_CPU_X86_AVX;
            avx_os_state = 1;
        }
    }
    if (max_leaf >= 7) {
        cpuid_x86(7, 0, &a, &b, &c, &d);
        if ((b & (1u << 3)) != 0u) features |= FUTUREOX_CPU_X86_BMI1;
        if ((b & (1u << 8)) != 0u) features |= FUTUREOX_CPU_X86_BMI2;
        if ((b & (1u << 29)) != 0u) features |= FUTUREOX_CPU_X86_SHA;
        if (avx_os_state && (b & (1u << 5)) != 0u) {
            features |= FUTUREOX_CPU_X86_AVX2;
        }
        // AVX-512 requires the opmask/ZMM OS state (XCR0 bits 1,2,5,6,7).
        if (avx_os_state && (xcr0 & 0xE6u) == 0xE6u) {
            if ((b & (1u << 16)) != 0u) {
                features |= FUTUREOX_CPU_X86_AVX512F;
                if ((b & (1u << 30)) != 0u) features |= FUTUREOX_CPU_X86_AVX512BW;
                if ((b & (1u << 31)) != 0u) features |= FUTUREOX_CPU_X86_AVX512VL;
            }
        }
    }
    return features;
}
#elif defined(__aarch64__) || defined(_M_ARM64)
#if defined(__APPLE__)
static int apple_sysctl_bool(const char* name, int fallback) {
    int value = 0;
    size_t len = sizeof(value);
    if (sysctlbyname(name, &value, &len, NULL, 0) == 0) {
        return value != 0;
    }
    return fallback;
}
#endif

static uint32_t detect_features(void) {
    uint32_t features = FUTUREOX_CPU_READY | FUTUREOX_CPU_ARM_NEON;
#if defined(__APPLE__)
    if (apple_sysctl_bool("hw.optional.arm.FEAT_AES", 0)) {
        features |= FUTUREOX_CPU_ARM_AES;
    }
    // Every Apple Silicon chip implements SHA-256; keep the explicit sysctl
    // check and fall back to true only if the key is unavailable.
    if (apple_sysctl_bool("hw.optional.arm.FEAT_SHA256", 1)) {
        features |= FUTUREOX_CPU_ARM_SHA2;
    }
    if (apple_sysctl_bool("hw.optional.arm.FEAT_CRC32", 0)) {
        features |= FUTUREOX_CPU_ARM_CRC32;
    }
    if (apple_sysctl_bool("hw.optional.armv8_1_atomics", 0)) {
        features |= FUTUREOX_CPU_ARM_ATOMICS;
    }
    if (apple_sysctl_bool("hw.optional.arm.FEAT_FP16", 0)) {
        features |= FUTUREOX_CPU_ARM_FP16;
    }
    if (apple_sysctl_bool("hw.optional.arm.FEAT_DotProd", 0)) {
        features |= FUTUREOX_CPU_ARM_DOTPROD;
    }
    if (apple_sysctl_bool("hw.optional.arm.FEAT_SVE", 0)) {
        features |= FUTUREOX_CPU_ARM_SVE;
    }
    if (apple_sysctl_bool("hw.optional.arm.FEAT_SVE2", 0)) {
        features |= FUTUREOX_CPU_ARM_SVE2;
    }
    if (apple_sysctl_bool("hw.optional.arm.FEAT_I8MM", 0)) {
        features |= FUTUREOX_CPU_ARM_I8MM;
    }
#elif defined(_WIN32)
    if (IsProcessorFeaturePresent(30)) { // PF_ARM_V8_CRYPTO_INSTRUCTIONS_AVAILABLE
        features |= FUTUREOX_CPU_ARM_AES | FUTUREOX_CPU_ARM_SHA2;
    }
    if (IsProcessorFeaturePresent(31)) { // PF_ARM_V8_CRC32_INSTRUCTIONS_AVAILABLE
        features |= FUTUREOX_CPU_ARM_CRC32;
    }
    if (IsProcessorFeaturePresent(34)) { // PF_ARM_V81_ATOMIC_INSTRUCTIONS_AVAILABLE
        features |= FUTUREOX_CPU_ARM_ATOMICS;
    }
    if (IsProcessorFeaturePresent(43)) { // PF_ARM_V82_DP_INSTRUCTIONS_AVAILABLE
        features |= FUTUREOX_CPU_ARM_DOTPROD;
    }
#else
    const unsigned long hwcap = getauxval(AT_HWCAP);
    const unsigned long hwcap2 = getauxval(AT_HWCAP2);
    if ((hwcap & HWCAP_AES) != 0u) features |= FUTUREOX_CPU_ARM_AES;
    if ((hwcap & HWCAP_SHA2) != 0u) features |= FUTUREOX_CPU_ARM_SHA2;
    if ((hwcap & HWCAP_CRC32) != 0u) features |= FUTUREOX_CPU_ARM_CRC32;
    if ((hwcap & HWCAP_ATOMICS) != 0u) features |= FUTUREOX_CPU_ARM_ATOMICS;
    if ((hwcap & HWCAP_ASIMDHP) != 0u) features |= FUTUREOX_CPU_ARM_FP16;
    if ((hwcap & HWCAP_ASIMDDP) != 0u) features |= FUTUREOX_CPU_ARM_DOTPROD;
    if ((hwcap & HWCAP_SVE) != 0u) features |= FUTUREOX_CPU_ARM_SVE;
    if ((hwcap2 & HWCAP2_SVE2) != 0u) features |= FUTUREOX_CPU_ARM_SVE2;
    if ((hwcap2 & HWCAP2_I8MM) != 0u) features |= FUTUREOX_CPU_ARM_I8MM;
#endif
    return features;
}
#else
static uint32_t detect_features(void) {
    return FUTUREOX_CPU_READY;
}
#endif

uint32_t futureox_cpu_features(void) {
    const uint32_t cached = load_cached_features();
    if ((cached & FUTUREOX_CPU_READY) != 0u) {
        return cached;
    }
    const uint32_t detected = detect_features();
    store_cached_features(detected);
    return detected;
}

const char* futureox_cpu_architecture(void) {
#if defined(__x86_64__) || defined(_M_X64)
    return "x86_64";
#elif defined(__aarch64__) || defined(_M_ARM64)
    return "arm64";
#else
    return "generic";
#endif
}
