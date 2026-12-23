#if defined(__clang__)
#pragma clang fp contract(off)
#endif

#include "cpu_features.h"
#include "gpu_buffer_simd.hpp"
#include <string.h>

// Buffer byte views may be only 1-byte aligned; `f32`/`u32` word views are
// 4-byte aligned. x86 uses unaligned `_mm*_loadu_*`/`_mm*_storeu_*` and NEON
// `vld1q_u8`/`vst1q_f32` tolerate natural alignment. Mirror the Rust
// `gpu_buffer_simd::f32_le_slice`/`copy_f32_bits_to_u32` casts.
static_assert(sizeof(float) == 4 && alignof(float) == 4, "GPU buffer kernels require 32-bit float");
static_assert(sizeof(uint32_t) == 4 && alignof(uint32_t) == 4, "GPU buffer kernels require 32-bit uint32_t");
static_assert(sizeof(float) == sizeof(uint32_t) && alignof(float) == alignof(uint32_t),
              "f32/u32 bit casts require identical size and alignment");

#if defined(FUTUREOX_HAVE_AARCH64_ASM)
extern "C" void futureox_asm_aarch64_unorm8_to_f32(const uint8_t* src, float* dst, size_t count);
extern "C" size_t futureox_asm_aarch64_first_mismatch(
    const uint8_t* a,
    const uint8_t* b,
    size_t len
);
extern "C" size_t futureox_asm_aarch64_last_mismatch_end(
    const uint8_t* a,
    const uint8_t* b,
    size_t first,
    size_t end
);
#endif

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#include "unorm255_simd.hpp"
#define FUTUREOX_GPUBUF_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#include <immintrin.h>
#include "unorm255_simd.hpp"
#if defined(__GNUC__) || defined(__clang__)
#include <cpuid.h>
#elif defined(_MSC_VER)
#include <intrin.h>
#endif
#define FUTUREOX_GPUBUF_X86_64 1
#endif

namespace {

#if defined(FUTUREOX_GPUBUF_X86_64)
#if defined(__clang__)
#define FUTUREOX_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_TARGET_AVX2_FMA __attribute__((target("avx2,fma")))
#define FUTUREOX_TARGET_AVX512F __attribute__((target("avx512f,evex512")))
#define FUTUREOX_TARGET_AVX512F_FMA __attribute__((target("avx512f,fma,evex512")))
#define FUTUREOX_TARGET_AVX512BW __attribute__((target("avx512f,avx512bw,evex512")))
#elif defined(__GNUC__)
#define FUTUREOX_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_TARGET_AVX2_FMA __attribute__((target("avx2,fma")))
#define FUTUREOX_TARGET_AVX512F __attribute__((target("avx512f")))
#define FUTUREOX_TARGET_AVX512F_FMA __attribute__((target("avx512f,fma")))
#define FUTUREOX_TARGET_AVX512BW __attribute__((target("avx512f,avx512bw")))
#else
#define FUTUREOX_TARGET_AVX2
#define FUTUREOX_TARGET_AVX2_FMA
#define FUTUREOX_TARGET_AVX512F
#define FUTUREOX_TARGET_AVX512F_FMA
#define FUTUREOX_TARGET_AVX512BW
#endif

inline unsigned clz32_nonzero(uint32_t mask) noexcept {
#if defined(_MSC_VER) && !defined(__clang__)
    unsigned long index = 0;
    _BitScanReverse(&index, static_cast<unsigned long>(mask));
    return 31u - static_cast<unsigned>(index);
#else
    return static_cast<unsigned>(__builtin_clz(mask));
#endif
}

inline unsigned ctz32_nonzero(uint32_t mask) noexcept {
#if defined(_MSC_VER) && !defined(__clang__)
    unsigned long index = 0;
    _BitScanForward(&index, static_cast<unsigned long>(mask));
    return static_cast<unsigned>(index);
#else
    return static_cast<unsigned>(__builtin_ctz(mask));
#endif
}

inline unsigned ctz64_nonzero(uint64_t mask) noexcept {
#if defined(_MSC_VER) && !defined(__clang__)
    unsigned long index = 0;
    _BitScanForward64(&index, mask);
    return static_cast<unsigned>(index);
#else
    return static_cast<unsigned>(__builtin_ctzll(mask));
#endif
}

inline unsigned clz64_nonzero(uint64_t mask) noexcept {
#if defined(_MSC_VER) && !defined(__clang__)
    unsigned long index = 0;
    _BitScanReverse64(&index, mask);
    return 63u - static_cast<unsigned>(index);
#else
    return static_cast<unsigned>(__builtin_clzll(mask));
#endif
}

FUTUREOX_TARGET_AVX512BW
size_t find_first_mismatch_avx512bw(const uint8_t* a, const uint8_t* b, size_t len) noexcept {
    size_t i = 0;
    for (; i + 64 <= len; i += 64) {
        const __m512i va = _mm512_loadu_si512(reinterpret_cast<const void*>(a + i));
        const __m512i vb = _mm512_loadu_si512(reinterpret_cast<const void*>(b + i));
        const __mmask64 eq = _mm512_cmpeq_epi8_mask(va, vb);
        if (eq != ~static_cast<__mmask64>(0)) {
            const uint64_t diff = ~static_cast<uint64_t>(eq);
            return i + static_cast<size_t>(ctz64_nonzero(diff));
        }
    }
    for (; i < len; ++i) {
        if (a[i] != b[i]) {
            return i;
        }
    }
    return len;
}

FUTUREOX_TARGET_AVX512BW
size_t find_last_mismatch_end_avx512bw(
    const uint8_t* a,
    const uint8_t* b,
    size_t first,
    size_t end
) noexcept {
    while (end - first >= 64) {
        const size_t block = end - 64;
        const __m512i va = _mm512_loadu_si512(reinterpret_cast<const void*>(a + block));
        const __m512i vb = _mm512_loadu_si512(reinterpret_cast<const void*>(b + block));
        const __mmask64 eq = _mm512_cmpeq_epi8_mask(va, vb);
        if (eq != ~static_cast<__mmask64>(0)) {
            const uint64_t diff = ~static_cast<uint64_t>(eq);
            const unsigned highest = 63u - clz64_nonzero(diff);
            return block + static_cast<size_t>(highest) + 1u;
        }
        end = block;
    }
    while (end > first && a[end - 1] == b[end - 1]) {
        --end;
    }
    return end;
}

FUTUREOX_TARGET_AVX2
size_t find_first_mismatch_avx2(const uint8_t* a, const uint8_t* b, size_t len) noexcept {
    size_t i = 0;
    for (; i + 64 <= len; i += 64) {
        const __m256i a0 = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(a + i));
        const __m256i b0 = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(b + i));
        const uint32_t m0 = static_cast<uint32_t>(_mm256_movemask_epi8(_mm256_cmpeq_epi8(a0, b0)));
        if (m0 != 0xFFFFFFFFu) {
            return i + ctz32_nonzero(~m0);
        }
        const __m256i a1 = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(a + i + 32));
        const __m256i b1 = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(b + i + 32));
        const uint32_t m1 = static_cast<uint32_t>(_mm256_movemask_epi8(_mm256_cmpeq_epi8(a1, b1)));
        if (m1 != 0xFFFFFFFFu) {
            return i + 32u + ctz32_nonzero(~m1);
        }
    }
    for (; i < len; ++i) {
        if (a[i] != b[i]) {
            return i;
        }
    }
    return len;
}

FUTUREOX_TARGET_AVX2
size_t find_last_mismatch_end_avx2(
    const uint8_t* a,
    const uint8_t* b,
    size_t first,
    size_t end
) noexcept {
    while (end - first >= 64) {
        const size_t block = end - 64;
        const __m256i a1 = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(a + block + 32));
        const __m256i b1 = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(b + block + 32));
        const uint32_t m1 = static_cast<uint32_t>(_mm256_movemask_epi8(_mm256_cmpeq_epi8(a1, b1)));
        if (m1 != 0xFFFFFFFFu) {
            return block + 64u - clz32_nonzero(~m1);
        }
        const __m256i a0 = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(a + block));
        const __m256i b0 = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(b + block));
        const uint32_t m0 = static_cast<uint32_t>(_mm256_movemask_epi8(_mm256_cmpeq_epi8(a0, b0)));
        if (m0 != 0xFFFFFFFFu) {
            return block + 32u - clz32_nonzero(~m0);
        }
        end = block;
    }
    while (end > first && a[end - 1] == b[end - 1]) {
        --end;
    }
    return end;
}

FUTUREOX_TARGET_AVX2
void unorm8_to_f32_avx2(const uint8_t* src, float* dst, size_t count) noexcept {
    const __m256 inv_denom = _mm256_set1_ps(255.0f);
    size_t i = 0;
    for (; i + 16 <= count; i += 16) {
        const __m128i bytes = _mm_loadu_si128(reinterpret_cast<const __m128i*>(src + i));
        const __m256i lo_i32 = _mm256_cvtepu8_epi32(bytes);
        const __m256i hi_i32 = _mm256_cvtepu8_epi32(_mm_srli_si128(bytes, 8));
        const __m256 lo_f = _mm256_div_ps(_mm256_cvtepi32_ps(lo_i32), inv_denom);
        const __m256 hi_f = _mm256_div_ps(_mm256_cvtepi32_ps(hi_i32), inv_denom);
        _mm256_storeu_ps(dst + i, lo_f);
        _mm256_storeu_ps(dst + i + 8, hi_f);
    }
    for (; i < count; ++i) {
        dst[i] = static_cast<float>(src[i]) / 255.0f;
    }
}

FUTUREOX_TARGET_AVX2_FMA
void unorm8_to_f32_avx2_fma(const uint8_t* src, float* dst, size_t count) noexcept {
    size_t i = 0;
    for (; i + 16 <= count; i += 16) {
        const __m128i bytes = _mm_loadu_si128(reinterpret_cast<const __m128i*>(src + i));
        const __m256i lo_i32 = _mm256_cvtepu8_epi32(bytes);
        const __m256i hi_i32 = _mm256_cvtepu8_epi32(_mm_srli_si128(bytes, 8));
        const __m256 lo_f = futureox::unorm255::f32x8_fma(_mm256_cvtepi32_ps(lo_i32));
        const __m256 hi_f = futureox::unorm255::f32x8_fma(_mm256_cvtepi32_ps(hi_i32));
        _mm256_storeu_ps(dst + i, lo_f);
        _mm256_storeu_ps(dst + i + 8, hi_f);
    }
    for (; i < count; ++i) {
        dst[i] = static_cast<float>(src[i]) / 255.0f;
    }
}

FUTUREOX_TARGET_AVX512F
void unorm8_to_f32_avx512(const uint8_t* src, float* dst, size_t count) noexcept {
    const __m512 denom = _mm512_set1_ps(255.0f);
    size_t i = 0;
    for (; i + 16 <= count; i += 16) {
        const __m128i bytes = _mm_loadu_si128(reinterpret_cast<const __m128i*>(src + i));
        const __m512i values = _mm512_cvtepu8_epi32(bytes);
        const __m512 floats = _mm512_div_ps(_mm512_cvtepi32_ps(values), denom);
        _mm512_storeu_ps(dst + i, floats);
    }
    for (; i < count; ++i) {
        dst[i] = static_cast<float>(src[i]) / 255.0f;
    }
}

FUTUREOX_TARGET_AVX512F_FMA
void unorm8_to_f32_avx512_fma(const uint8_t* src, float* dst, size_t count) noexcept {
    size_t i = 0;
    for (; i + 16 <= count; i += 16) {
        const __m128i bytes = _mm_loadu_si128(reinterpret_cast<const __m128i*>(src + i));
        const __m512i values = _mm512_cvtepu8_epi32(bytes);
        const __m512 floats = futureox::unorm255::f32x16_fma(_mm512_cvtepi32_ps(values));
        _mm512_storeu_ps(dst + i, floats);
    }
    for (; i < count; ++i) {
        dst[i] = static_cast<float>(src[i]) / 255.0f;
    }
}
#endif // FUTUREOX_GPUBUF_X86_64

size_t find_first_mismatch_bytes(const uint8_t* a, const uint8_t* b, size_t len) noexcept {
#if defined(FUTUREOX_HAVE_AARCH64_ASM)
    return futureox_asm_aarch64_first_mismatch(a, b, len);
#elif defined(FUTUREOX_GPUBUF_NEON)
    size_t i = 0;
    for (; i + 256 <= len; i += 256) {
        uint8x16_t acc0 = vdupq_n_u8(0u);
        uint8x16_t acc1 = vdupq_n_u8(0u);
        uint8x16_t acc2 = vdupq_n_u8(0u);
        uint8x16_t acc3 = vdupq_n_u8(0u);
        for (size_t k = 0; k < 256; k += 64) {
            acc0 = vorrq_u8(acc0, veorq_u8(vld1q_u8(a + i + k), vld1q_u8(b + i + k)));
            acc1 = vorrq_u8(acc1, veorq_u8(vld1q_u8(a + i + k + 16), vld1q_u8(b + i + k + 16)));
            acc2 = vorrq_u8(acc2, veorq_u8(vld1q_u8(a + i + k + 32), vld1q_u8(b + i + k + 32)));
            acc3 = vorrq_u8(acc3, veorq_u8(vld1q_u8(a + i + k + 48), vld1q_u8(b + i + k + 48)));
        }
        const uint8x16_t any = vorrq_u8(vorrq_u8(acc0, acc1), vorrq_u8(acc2, acc3));
        if (vmaxvq_u8(any) != 0u) {
            for (size_t blk = 0; blk < 256; blk += 16) {
                const uint8x16_t d = veorq_u8(
                    vld1q_u8(a + i + blk),
                    vld1q_u8(b + i + blk)
                );
                if (vmaxvq_u8(d) != 0u) {
                    for (size_t k = 0; k < 16; ++k) {
                        if (a[i + blk + k] != b[i + blk + k]) {
                            return i + blk + k;
                        }
                    }
                }
            }
        }
    }
    for (; i + 64 <= len; i += 64) {
        const uint8x16_t d0 = veorq_u8(vld1q_u8(a + i), vld1q_u8(b + i));
        const uint8x16_t d1 = veorq_u8(vld1q_u8(a + i + 16), vld1q_u8(b + i + 16));
        const uint8x16_t d2 = veorq_u8(vld1q_u8(a + i + 32), vld1q_u8(b + i + 32));
        const uint8x16_t d3 = veorq_u8(vld1q_u8(a + i + 48), vld1q_u8(b + i + 48));
        const uint8x16_t any = vorrq_u8(vorrq_u8(d0, d1), vorrq_u8(d2, d3));
        if (vmaxvq_u8(any) != 0u) {
            for (size_t k = 0; k < 64; ++k) {
                if (a[i + k] != b[i + k]) {
                    return i + k;
                }
            }
        }
    }
    for (; i + 16 <= len; i += 16) {
        const uint8x16_t d = veorq_u8(vld1q_u8(a + i), vld1q_u8(b + i));
        if (vmaxvq_u8(d) != 0u) {
            for (size_t k = 0; k < 16; ++k) {
                if (a[i + k] != b[i + k]) {
                    return i + k;
                }
            }
        }
    }
    for (; i < len; ++i) {
        if (a[i] != b[i]) {
            return i;
        }
    }
    return len;
#elif defined(FUTUREOX_GPUBUF_X86_64)
    const uint64_t x86_features = futureox_cpu_features();
    if (len >= 64 &&
        (x86_features & (FUTUREOX_CPU_X86_AVX512F | FUTUREOX_CPU_X86_AVX512BW)) ==
        (FUTUREOX_CPU_X86_AVX512F | FUTUREOX_CPU_X86_AVX512BW)) {
        return find_first_mismatch_avx512bw(a, b, len);
    }
    if (len >= 64 && (x86_features & FUTUREOX_CPU_X86_AVX2) != 0u) {
        return find_first_mismatch_avx2(a, b, len);
    }
    size_t i = 0;
    for (; i + 16 <= len; i += 16) {
        const __m128i va = _mm_loadu_si128(reinterpret_cast<const __m128i*>(a + i));
        const __m128i vb = _mm_loadu_si128(reinterpret_cast<const __m128i*>(b + i));
        const uint32_t eq = static_cast<uint32_t>(_mm_movemask_epi8(_mm_cmpeq_epi8(va, vb))) & 0xFFFFu;
        if (eq != 0xFFFFu) {
            return i + ctz32_nonzero((~eq) & 0xFFFFu);
        }
    }
    for (; i < len; ++i) {
        if (a[i] != b[i]) {
            return i;
        }
    }
    return len;
#else
    for (size_t i = 0; i < len; ++i) {
        if (a[i] != b[i]) {
            return i;
        }
    }
    return len;
#endif
}

size_t find_last_mismatch_end_bytes(
    const uint8_t* a,
    const uint8_t* b,
    size_t first,
    size_t end
) noexcept {
#if defined(FUTUREOX_HAVE_AARCH64_ASM)
    return futureox_asm_aarch64_last_mismatch_end(a, b, first, end);
#elif defined(FUTUREOX_GPUBUF_NEON)
    while (end - first >= 256) {
        const size_t block = end - 256;
        uint8x16_t acc0 = vdupq_n_u8(0u);
        uint8x16_t acc1 = vdupq_n_u8(0u);
        uint8x16_t acc2 = vdupq_n_u8(0u);
        uint8x16_t acc3 = vdupq_n_u8(0u);
        for (size_t k = 0; k < 256; k += 64) {
            acc0 = vorrq_u8(acc0, veorq_u8(vld1q_u8(a + block + k), vld1q_u8(b + block + k)));
            acc1 = vorrq_u8(acc1, veorq_u8(vld1q_u8(a + block + k + 16), vld1q_u8(b + block + k + 16)));
            acc2 = vorrq_u8(acc2, veorq_u8(vld1q_u8(a + block + k + 32), vld1q_u8(b + block + k + 32)));
            acc3 = vorrq_u8(acc3, veorq_u8(vld1q_u8(a + block + k + 48), vld1q_u8(b + block + k + 48)));
        }
        const uint8x16_t any = vorrq_u8(vorrq_u8(acc0, acc1), vorrq_u8(acc2, acc3));
        if (vmaxvq_u8(any) != 0u) {
            size_t hi = end;
            while (hi > block) {
                const size_t lo = hi - 16;
                const uint8x16_t d = veorq_u8(
                    vld1q_u8(a + lo),
                    vld1q_u8(b + lo)
                );
                if (vmaxvq_u8(d) != 0u) {
                    while (hi > lo && a[hi - 1] == b[hi - 1]) {
                        --hi;
                    }
                    return hi;
                }
                hi = lo;
            }
        }
        end = block;
    }
    while (end - first >= 64) {
        const size_t block = end - 64;
        const uint8x16_t d0 = veorq_u8(vld1q_u8(a + block), vld1q_u8(b + block));
        const uint8x16_t d1 = veorq_u8(vld1q_u8(a + block + 16), vld1q_u8(b + block + 16));
        const uint8x16_t d2 = veorq_u8(vld1q_u8(a + block + 32), vld1q_u8(b + block + 32));
        const uint8x16_t d3 = veorq_u8(vld1q_u8(a + block + 48), vld1q_u8(b + block + 48));
        const uint8x16_t any = vorrq_u8(vorrq_u8(d0, d1), vorrq_u8(d2, d3));
        if (vmaxvq_u8(any) != 0u) {
            while (end > block && a[end - 1] == b[end - 1]) {
                --end;
            }
            return end;
        }
        end = block;
    }
    while (end - first >= 16) {
        const size_t block = end - 16;
        const uint8x16_t d = veorq_u8(vld1q_u8(a + block), vld1q_u8(b + block));
        if (vmaxvq_u8(d) != 0u) {
            while (end > block && a[end - 1] == b[end - 1]) {
                --end;
            }
            return end;
        }
        end = block;
    }
    while (end > first && a[end - 1] == b[end - 1]) {
        --end;
    }
    return end;
#elif defined(FUTUREOX_GPUBUF_X86_64)
    const uint64_t x86_features = futureox_cpu_features();
    if (end - first >= 64 &&
        (x86_features & (FUTUREOX_CPU_X86_AVX512F | FUTUREOX_CPU_X86_AVX512BW)) ==
        (FUTUREOX_CPU_X86_AVX512F | FUTUREOX_CPU_X86_AVX512BW)) {
        return find_last_mismatch_end_avx512bw(a, b, first, end);
    }
    if (end - first >= 64 && (x86_features & FUTUREOX_CPU_X86_AVX2) != 0u) {
        return find_last_mismatch_end_avx2(a, b, first, end);
    }
    while (end - first >= 16) {
        const size_t block = end - 16;
        const __m128i va = _mm_loadu_si128(reinterpret_cast<const __m128i*>(a + block));
        const __m128i vb = _mm_loadu_si128(reinterpret_cast<const __m128i*>(b + block));
        const uint32_t eq = static_cast<uint32_t>(
            _mm_movemask_epi8(_mm_cmpeq_epi8(va, vb))) & 0xFFFFu;
        if (eq != 0xFFFFu) {
            return block + 32u - clz32_nonzero((~eq) & 0xFFFFu);
        }
        end = block;
    }
    while (end > first && a[end - 1] == b[end - 1]) {
        --end;
    }
    return end;
#else
    while (end > first && a[end - 1] == b[end - 1]) {
        --end;
    }
    return end;
#endif
}

} // namespace

extern "C" int futureox_simd_diff_span_4b(
    const uint8_t* old_buf,
    size_t old_len,
    const uint8_t* new_buf,
    size_t new_len,
    size_t* out_start,
    size_t* out_end
) {
    if (out_start == nullptr || out_end == nullptr || new_len == 0 || new_buf == nullptr) {
        return 0;
    }
    const size_t safe_old_len = (old_buf == nullptr) ? 0u : old_len;
    const size_t shared = safe_old_len < new_len ? safe_old_len : new_len;
    const size_t raw_first =
        shared > 0u ? find_first_mismatch_bytes(old_buf, new_buf, shared) : 0u;
    if (raw_first == shared && new_len <= safe_old_len) {
        return 0;
    }
    size_t raw_end = new_len;
    if (new_len <= safe_old_len) {
        raw_end = find_last_mismatch_end_bytes(old_buf, new_buf, raw_first, new_len);
    }
    const size_t aligned_first = raw_first & ~static_cast<size_t>(3u);
    size_t aligned_end = (raw_end & 3u) == 0u ? raw_end : ((raw_end + 3u) & ~static_cast<size_t>(3u));
    if (aligned_end > new_len) {
        aligned_end = new_len;
    }
    if (aligned_first >= aligned_end) {
        return 0;
    }
    *out_start = aligned_first;
    *out_end = aligned_end;
    return 1;
}

extern "C" int futureox_simd_diff_f32_words(
    const uint32_t* mirror,
    size_t mirror_len,
    const float* next,
    size_t next_len,
    size_t* out_first,
    size_t* out_end
) {
    if (out_first == nullptr || out_end == nullptr || next_len == 0 || next == nullptr) {
        return 0;
    }
    size_t byte_start = 0;
    size_t byte_end = 0;
    const int changed = futureox_simd_diff_span_4b(
        reinterpret_cast<const uint8_t*>(mirror),
        mirror_len * sizeof(uint32_t),
        reinterpret_cast<const uint8_t*>(next),
        next_len * sizeof(float),
        &byte_start,
        &byte_end
    );
    if (!changed) {
        return 0;
    }
    *out_first = byte_start / sizeof(uint32_t);
    *out_end = byte_end / sizeof(uint32_t);
    return (*out_first < *out_end) ? 1 : 0;
}

extern "C" void futureox_simd_unorm8_to_f32(const uint8_t* src, float* dst, size_t count) {
    if (count == 0 || src == nullptr || dst == nullptr) {
        return;
    }
#if defined(FUTUREOX_HAVE_AARCH64_ASM)
    futureox_asm_aarch64_unorm8_to_f32(src, dst, count);
#elif defined(FUTUREOX_GPUBUF_NEON)
    size_t i = 0;
    for (; i + 16 <= count; i += 16) {
        const uint8x16_t b = vld1q_u8(src + i);
        const uint16x8_t lo16 = vmovl_u8(vget_low_u8(b));
        const uint16x8_t hi16 = vmovl_u8(vget_high_u8(b));
        const float32x4_t f0 = futureox::unorm255::f32x4_unorm8(vcvtq_f32_u32(vmovl_u16(vget_low_u16(lo16))));
        const float32x4_t f1 = futureox::unorm255::f32x4_unorm8(vcvtq_f32_u32(vmovl_u16(vget_high_u16(lo16))));
        const float32x4_t f2 = futureox::unorm255::f32x4_unorm8(vcvtq_f32_u32(vmovl_u16(vget_low_u16(hi16))));
        const float32x4_t f3 = futureox::unorm255::f32x4_unorm8(vcvtq_f32_u32(vmovl_u16(vget_high_u16(hi16))));
        vst1q_f32(dst + i, f0);
        vst1q_f32(dst + i + 4, f1);
        vst1q_f32(dst + i + 8, f2);
        vst1q_f32(dst + i + 12, f3);
    }
    for (; i < count; ++i) {
        dst[i] = static_cast<float>(src[i]) / 255.0f;
    }
#elif defined(FUTUREOX_GPUBUF_X86_64)
    const uint64_t x86_features = futureox_cpu_features();
    if (count >= 16 &&
        (x86_features & (FUTUREOX_CPU_X86_AVX512F | FUTUREOX_CPU_X86_FMA)) ==
        (FUTUREOX_CPU_X86_AVX512F | FUTUREOX_CPU_X86_FMA)) {
        unorm8_to_f32_avx512_fma(src, dst, count);
        return;
    }
    if (count >= 16 && (x86_features & FUTUREOX_CPU_X86_AVX512F) != 0u) {
        unorm8_to_f32_avx512(src, dst, count);
        return;
    }
    if (count >= 16 &&
        (x86_features & (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_FMA)) ==
        (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_FMA)) {
        unorm8_to_f32_avx2_fma(src, dst, count);
        return;
    }
    if (count >= 16 && (x86_features & FUTUREOX_CPU_X86_AVX2) != 0u) {
        unorm8_to_f32_avx2(src, dst, count);
        return;
    }
    const __m128 denom = _mm_set1_ps(255.0f);
    const __m128i zero = _mm_setzero_si128();
    size_t i = 0;
    for (; i + 16 <= count; i += 16) {
        const __m128i b = _mm_loadu_si128(reinterpret_cast<const __m128i*>(src + i));
        const __m128i lo16 = _mm_unpacklo_epi8(b, zero);
        const __m128i hi16 = _mm_unpackhi_epi8(b, zero);
        const __m128 f0 = _mm_div_ps(_mm_cvtepi32_ps(_mm_unpacklo_epi16(lo16, zero)), denom);
        const __m128 f1 = _mm_div_ps(_mm_cvtepi32_ps(_mm_unpackhi_epi16(lo16, zero)), denom);
        const __m128 f2 = _mm_div_ps(_mm_cvtepi32_ps(_mm_unpacklo_epi16(hi16, zero)), denom);
        const __m128 f3 = _mm_div_ps(_mm_cvtepi32_ps(_mm_unpackhi_epi16(hi16, zero)), denom);
        _mm_storeu_ps(dst + i, f0);
        _mm_storeu_ps(dst + i + 4, f1);
        _mm_storeu_ps(dst + i + 8, f2);
        _mm_storeu_ps(dst + i + 12, f3);
    }
    for (; i < count; ++i) {
        dst[i] = static_cast<float>(src[i]) / 255.0f;
    }
#else
    for (size_t i = 0; i < count; ++i) {
        dst[i] = static_cast<float>(src[i]) / 255.0f;
    }
#endif
}

extern "C" void futureox_simd_pack_strided_rows(
    const uint8_t* src,
    size_t src_stride,
    size_t row_bytes,
    size_t rows,
    uint8_t* dst
) {
    if (rows == 0 || row_bytes == 0 || src == nullptr || dst == nullptr || row_bytes > src_stride) {
        return;
    }
    if (row_bytes == src_stride) {
        memcpy(dst, src, rows * row_bytes);
        return;
    }
    for (size_t r = 0; r < rows; ++r) {
        memcpy(dst + r * row_bytes, src + r * src_stride, row_bytes);
    }
}
