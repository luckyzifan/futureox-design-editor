#if defined(__clang__)
#pragma clang fp contract(off)
#endif

#include "cpu_features.h"
#include "scanline_simd.hpp"

#include <limits.h>
#include <string.h>

static_assert(sizeof(float) == 4, "Futureox scanline SIMD requires 32-bit float");
static_assert(sizeof(double) == 8, "Futureox scanline SIMD requires 64-bit double");
static_assert(alignof(float) == 4, "Futureox scanline SIMD requires 4-byte float alignment");

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#define FUTUREOX_SCAN_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#include <immintrin.h>
#if defined(_MSC_VER)
#include <intrin.h>
#endif
#define FUTUREOX_SCAN_X86_64 1
#endif

#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__) && !defined(_MSC_VER)
extern "C" {
int32_t futureox_asm_aarch64_exact_line_exponents(
    const uint32_t* words,
    size_t count,
    uint32_t* out_max,
    uint32_t* out_min_m1
);
void futureox_asm_aarch64_box_blur_exact_rgba_middle(
    double sum[4],
    const float* enter,
    const float* leave,
    float* dst,
    size_t count,
    double denom
);
void futureox_asm_aarch64_box_blur_exact_alpha_middle(
    double* sum_ptr,
    const float* enter,
    const float* leave,
    float* dst,
    size_t count,
    double denom
);
size_t futureox_asm_aarch64_f32_to_f16(
    const float* src,
    uint16_t* dst,
    size_t count
);
size_t futureox_asm_aarch64_f16_to_f32(
    const uint16_t* src,
    float* dst,
    size_t count
);
size_t futureox_asm_aarch64_shade_solid_normal_masked(
    float* dst_f32x4,
    const float* masks_f32,
    size_t count,
    const float color[4]
);
}
#define FUTUREOX_SCAN_USE_AARCH64_ASM 1
#endif

#if defined(FUTUREOX_SCAN_X86_64)
#if defined(__clang__) || defined(__GNUC__)
#define FUTUREOX_SCAN_TARGET_SSE41 __attribute__((target("sse4.1")))
#define FUTUREOX_SCAN_TARGET_AVX __attribute__((target("avx")))
#define FUTUREOX_SCAN_TARGET_AVX2 __attribute__((target("avx2,sse4.1")))
#define FUTUREOX_SCAN_TARGET_F16C __attribute__((target("avx,f16c")))
#else
#define FUTUREOX_SCAN_TARGET_SSE41
#define FUTUREOX_SCAN_TARGET_AVX
#define FUTUREOX_SCAN_TARGET_AVX2
#define FUTUREOX_SCAN_TARGET_F16C
#endif
#endif

namespace {

inline uint32_t load_f32_bits(const float* ptr) noexcept {
    uint32_t bits = 0u;
    memcpy(&bits, ptr, sizeof(bits));
    return bits;
}

inline void store_f32_bits(float* ptr, uint32_t bits) noexcept {
    memcpy(ptr, &bits, sizeof(bits));
}

inline uint32_t count_leading_zeros_u32(uint32_t v) noexcept {
    if (v == 0u) {
        return 32u;
    }
#if defined(__GNUC__) || defined(__clang__)
    return static_cast<uint32_t>(__builtin_clz(v));
#elif defined(_MSC_VER)
    unsigned long idx = 0;
    _BitScanReverse(&idx, v);
    return 31u - static_cast<uint32_t>(idx);
#else
    uint32_t n = 0u;
    while ((v & 0x80000000u) == 0u) {
        v <<= 1;
        ++n;
    }
    return n;
#endif
}

inline int32_t finish_exponents_check(uint32_t max_bits, uint32_t min_m1_bits, int32_t window) noexcept {
    const uint32_t w_u32 = static_cast<uint32_t>(window);
    const uint32_t wm1 = w_u32 > 0u ? (w_u32 - 1u) : 0u;
    const uint32_t extra = 32u - count_leading_zeros_u32(wm1);
    const uint32_t min_nonzero = (min_m1_bits == UINT32_MAX) ? UINT32_MAX : (min_m1_bits + 1u);
    if (max_bits > 0x3f800000u || min_nonzero < 0x00800000u) {
        return 0;
    }
    const int64_t span =
        static_cast<int64_t>(max_bits >> 23) -
        static_cast<int64_t>(min_nonzero >> 23) +
        24 +
        static_cast<int64_t>(extra);
    return span <= 52 ? 1 : 0;
}

// =============================================================================
// 1. Exact exponent-span eligibility scanner
// =============================================================================

[[maybe_unused]] int32_t exact_line_exponents_scalar(
    const float* samples,
    size_t count,
    uint32_t* out_max,
    uint32_t* out_min_m1
) noexcept {
    uint32_t max_bits = 0u;
    uint32_t min_bits = UINT32_MAX;
    size_t i = 0;
    while (i + 64 <= count) {
        uint32_t hi0 = max_bits, hi1 = 0u, hi2 = 0u, hi3 = 0u;
        uint32_t lo0 = min_bits, lo1 = UINT32_MAX, lo2 = UINT32_MAX, lo3 = UINT32_MAX;
        for (size_t k = 0; k < 64; k += 4) {
            const uint32_t b0 = load_f32_bits(samples + i + k + 0);
            const uint32_t b1 = load_f32_bits(samples + i + k + 1);
            const uint32_t b2 = load_f32_bits(samples + i + k + 2);
            const uint32_t b3 = load_f32_bits(samples + i + k + 3);
            if (b0 > hi0) hi0 = b0;
            if (b1 > hi1) hi1 = b1;
            if (b2 > hi2) hi2 = b2;
            if (b3 > hi3) hi3 = b3;
            const uint32_t m0 = b0 - 1u;
            const uint32_t m1 = b1 - 1u;
            const uint32_t m2 = b2 - 1u;
            const uint32_t m3 = b3 - 1u;
            if (m0 < lo0) lo0 = m0;
            if (m1 < lo1) lo1 = m1;
            if (m2 < lo2) lo2 = m2;
            if (m3 < lo3) lo3 = m3;
        }
        max_bits = hi0 > hi1 ? hi0 : hi1;
        if (hi2 > max_bits) max_bits = hi2;
        if (hi3 > max_bits) max_bits = hi3;
        if (max_bits > 0x3f800000u) {
            return 0;
        }
        min_bits = lo0 < lo1 ? lo0 : lo1;
        if (lo2 < min_bits) min_bits = lo2;
        if (lo3 < min_bits) min_bits = lo3;
        i += 64;
    }
    for (; i < count; ++i) {
        const uint32_t b = load_f32_bits(samples + i);
        if (b > max_bits) max_bits = b;
        const uint32_t m = b - 1u;
        if (m < min_bits) min_bits = m;
    }
    *out_max = max_bits;
    *out_min_m1 = min_bits;
    return 1;
}

#if defined(FUTUREOX_SCAN_NEON) && !defined(FUTUREOX_SCAN_USE_AARCH64_ASM)
int32_t exact_line_exponents_neon(
    const float* samples,
    size_t count,
    uint32_t* out_max,
    uint32_t* out_min_m1
) noexcept {
    const uint32_t* words = reinterpret_cast<const uint32_t*>(samples);
    uint32x4_t hi = vdupq_n_u32(0u);
    uint32x4_t lo = vdupq_n_u32(UINT32_MAX);
    const uint32x4_t ones = vdupq_n_u32(1u);
    size_t i = 0;
    while (i + 64 <= count) {
        for (size_t k = 0; k < 64; k += 16) {
            const uint32x4_t a = vld1q_u32(words + i + k + 0);
            const uint32x4_t b = vld1q_u32(words + i + k + 4);
            const uint32x4_t c = vld1q_u32(words + i + k + 8);
            const uint32x4_t d = vld1q_u32(words + i + k + 12);
            hi = vmaxq_u32(hi, vmaxq_u32(vmaxq_u32(a, b), vmaxq_u32(c, d)));
            lo = vminq_u32(
                lo,
                vminq_u32(
                    vminq_u32(vsubq_u32(a, ones), vsubq_u32(b, ones)),
                    vminq_u32(vsubq_u32(c, ones), vsubq_u32(d, ones))
                )
            );
        }
        if (vmaxvq_u32(hi) > 0x3f800000u) {
            return 0;
        }
        i += 64;
    }
    for (; i + 4 <= count; i += 4) {
        const uint32x4_t v = vld1q_u32(words + i);
        hi = vmaxq_u32(hi, v);
        lo = vminq_u32(lo, vsubq_u32(v, ones));
    }
    uint32_t max_bits = vmaxvq_u32(hi);
    uint32_t min_bits = vminvq_u32(lo);
    for (; i < count; ++i) {
        const uint32_t b = load_f32_bits(samples + i);
        if (b > max_bits) max_bits = b;
        const uint32_t m = b - 1u;
        if (m < min_bits) min_bits = m;
    }
    *out_max = max_bits;
    *out_min_m1 = min_bits;
    return 1;
}
#endif

#if defined(FUTUREOX_SCAN_X86_64)
FUTUREOX_SCAN_TARGET_AVX2
int32_t exact_line_exponents_avx2(
    const float* samples,
    size_t count,
    uint32_t* out_max,
    uint32_t* out_min_m1
) noexcept {
    __m256i hi = _mm256_setzero_si256();
    __m256i lo = _mm256_set1_epi32(-1);
    const __m256i ones = _mm256_set1_epi32(1);
    size_t i = 0;
    while (i + 64 <= count) {
        for (size_t k = 0; k < 64; k += 16) {
            const __m256i a = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(samples + i + k));
            const __m256i b = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(samples + i + k + 8));
            hi = _mm256_max_epu32(hi, _mm256_max_epu32(a, b));
            lo = _mm256_min_epu32(lo, _mm256_min_epu32(_mm256_sub_epi32(a, ones), _mm256_sub_epi32(b, ones)));
        }
        const __m128i hi128 = _mm_max_epu32(_mm256_castsi256_si128(hi), _mm256_extracti128_si256(hi, 1));
        const __m128i hi64 = _mm_max_epu32(hi128, _mm_shuffle_epi32(hi128, _MM_SHUFFLE(1, 0, 3, 2)));
        const __m128i hi32 = _mm_max_epu32(hi64, _mm_shuffle_epi32(hi64, _MM_SHUFFLE(2, 3, 0, 1)));
        if (static_cast<uint32_t>(_mm_cvtsi128_si32(hi32)) > 0x3f800000u) {
            return 0;
        }
        i += 64;
    }
    for (; i + 8 <= count; i += 8) {
        const __m256i v = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(samples + i));
        hi = _mm256_max_epu32(hi, v);
        lo = _mm256_min_epu32(lo, _mm256_sub_epi32(v, ones));
    }
    __m128i hi128 = _mm_max_epu32(_mm256_castsi256_si128(hi), _mm256_extracti128_si256(hi, 1));
    hi128 = _mm_max_epu32(hi128, _mm_shuffle_epi32(hi128, _MM_SHUFFLE(1, 0, 3, 2)));
    hi128 = _mm_max_epu32(hi128, _mm_shuffle_epi32(hi128, _MM_SHUFFLE(2, 3, 0, 1)));
    uint32_t max_bits = static_cast<uint32_t>(_mm_cvtsi128_si32(hi128));

    __m128i lo128 = _mm_min_epu32(_mm256_castsi256_si128(lo), _mm256_extracti128_si256(lo, 1));
    lo128 = _mm_min_epu32(lo128, _mm_shuffle_epi32(lo128, _MM_SHUFFLE(1, 0, 3, 2)));
    lo128 = _mm_min_epu32(lo128, _mm_shuffle_epi32(lo128, _MM_SHUFFLE(2, 3, 0, 1)));
    uint32_t min_bits = static_cast<uint32_t>(_mm_cvtsi128_si32(lo128));

    for (; i < count; ++i) {
        const uint32_t b = load_f32_bits(samples + i);
        if (b > max_bits) max_bits = b;
        const uint32_t m = b - 1u;
        if (m < min_bits) min_bits = m;
    }
    *out_max = max_bits;
    *out_min_m1 = min_bits;
    return 1;
}

FUTUREOX_SCAN_TARGET_SSE41
int32_t exact_line_exponents_sse41(
    const float* samples,
    size_t count,
    uint32_t* out_max,
    uint32_t* out_min_m1
) noexcept {
    __m128i hi = _mm_setzero_si128();
    __m128i lo = _mm_set1_epi32(-1);
    const __m128i ones = _mm_set1_epi32(1);
    size_t i = 0;
    while (i + 64 <= count) {
        for (size_t k = 0; k < 64; k += 8) {
            const __m128i a = _mm_loadu_si128(reinterpret_cast<const __m128i*>(samples + i + k));
            const __m128i b = _mm_loadu_si128(reinterpret_cast<const __m128i*>(samples + i + k + 4));
            hi = _mm_max_epu32(hi, _mm_max_epu32(a, b));
            lo = _mm_min_epu32(lo, _mm_min_epu32(_mm_sub_epi32(a, ones), _mm_sub_epi32(b, ones)));
        }
        const __m128i hi64 = _mm_max_epu32(hi, _mm_shuffle_epi32(hi, _MM_SHUFFLE(1, 0, 3, 2)));
        const __m128i hi32 = _mm_max_epu32(hi64, _mm_shuffle_epi32(hi64, _MM_SHUFFLE(2, 3, 0, 1)));
        if (static_cast<uint32_t>(_mm_cvtsi128_si32(hi32)) > 0x3f800000u) {
            return 0;
        }
        i += 64;
    }
    for (; i + 4 <= count; i += 4) {
        const __m128i v = _mm_loadu_si128(reinterpret_cast<const __m128i*>(samples + i));
        hi = _mm_max_epu32(hi, v);
        lo = _mm_min_epu32(lo, _mm_sub_epi32(v, ones));
    }
    __m128i hi_r = _mm_max_epu32(hi, _mm_shuffle_epi32(hi, _MM_SHUFFLE(1, 0, 3, 2)));
    hi_r = _mm_max_epu32(hi_r, _mm_shuffle_epi32(hi_r, _MM_SHUFFLE(2, 3, 0, 1)));
    uint32_t max_bits = static_cast<uint32_t>(_mm_cvtsi128_si32(hi_r));

    __m128i lo_r = _mm_min_epu32(lo, _mm_shuffle_epi32(lo, _MM_SHUFFLE(1, 0, 3, 2)));
    lo_r = _mm_min_epu32(lo_r, _mm_shuffle_epi32(lo_r, _MM_SHUFFLE(2, 3, 0, 1)));
    uint32_t min_bits = static_cast<uint32_t>(_mm_cvtsi128_si32(lo_r));

    for (; i < count; ++i) {
        const uint32_t b = load_f32_bits(samples + i);
        if (b > max_bits) max_bits = b;
        const uint32_t m = b - 1u;
        if (m < min_bits) min_bits = m;
    }
    *out_max = max_bits;
    *out_min_m1 = min_bits;
    return 1;
}
#endif

// =============================================================================
// 2. Exact binary64 separable box-blur middle loops (RGBA & Alpha)
// =============================================================================

#if defined(FUTUREOX_SCAN_NEON) && !defined(FUTUREOX_SCAN_USE_AARCH64_ASM)
void box_blur_exact_rgba_middle_neon(
    double sum[4],
    const float* enter,
    const float* leave,
    float* dst,
    size_t count,
    double denom
) noexcept {
    float64x2_t s0 = vld1q_f64(sum + 0);
    float64x2_t s1 = vld1q_f64(sum + 2);
    const float64x2_t vd = vdupq_n_f64(denom);
    size_t i = 0;
    for (; i + 2 <= count; i += 2) {
        const float64x2_t q0a = vdivq_f64(s0, vd);
        const float64x2_t q0b = vdivq_f64(s1, vd);
        const float32x4_t e0 = vld1q_f32(enter + i * 4);
        const float32x4_t l0 = vld1q_f32(leave + i * 4);
        s0 = vsubq_f64(vaddq_f64(s0, vcvt_f64_f32(vget_low_f32(e0))), vcvt_f64_f32(vget_low_f32(l0)));
        s1 = vsubq_f64(vaddq_f64(s1, vcvt_high_f64_f32(e0)), vcvt_high_f64_f32(l0));

        const float64x2_t q1a = vdivq_f64(s0, vd);
        const float64x2_t q1b = vdivq_f64(s1, vd);
        const float32x4_t e1 = vld1q_f32(enter + (i + 1) * 4);
        const float32x4_t l1 = vld1q_f32(leave + (i + 1) * 4);
        s0 = vsubq_f64(vaddq_f64(s0, vcvt_f64_f32(vget_low_f32(e1))), vcvt_f64_f32(vget_low_f32(l1)));
        s1 = vsubq_f64(vaddq_f64(s1, vcvt_high_f64_f32(e1)), vcvt_high_f64_f32(l1));

        vst1q_f32(dst + i * 4, vcvt_high_f32_f64(vcvt_f32_f64(q0a), q0b));
        vst1q_f32(dst + (i + 1) * 4, vcvt_high_f32_f64(vcvt_f32_f64(q1a), q1b));
    }
    for (; i < count; ++i) {
        const float64x2_t qa = vdivq_f64(s0, vd);
        const float64x2_t qb = vdivq_f64(s1, vd);
        vst1q_f32(dst + i * 4, vcvt_high_f32_f64(vcvt_f32_f64(qa), qb));
        const float32x4_t e = vld1q_f32(enter + i * 4);
        const float32x4_t l = vld1q_f32(leave + i * 4);
        s0 = vsubq_f64(vaddq_f64(s0, vcvt_f64_f32(vget_low_f32(e))), vcvt_f64_f32(vget_low_f32(l)));
        s1 = vsubq_f64(vaddq_f64(s1, vcvt_high_f64_f32(e)), vcvt_high_f64_f32(l));
    }
    vst1q_f64(sum + 0, s0);
    vst1q_f64(sum + 2, s1);
}

void box_blur_exact_alpha_middle_neon(
    double* sum_ptr,
    const float* enter,
    const float* leave,
    float* dst,
    size_t count,
    double denom
) noexcept {
    double s = *sum_ptr;
    const float64x2_t vd = vdupq_n_f64(denom);
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const double s0 = s;
        s = (s + static_cast<double>(enter[i + 0])) - static_cast<double>(leave[i + 0]);
        const double s1 = s;
        s = (s + static_cast<double>(enter[i + 1])) - static_cast<double>(leave[i + 1]);
        const double s2 = s;
        s = (s + static_cast<double>(enter[i + 2])) - static_cast<double>(leave[i + 2]);
        const double s3 = s;
        s = (s + static_cast<double>(enter[i + 3])) - static_cast<double>(leave[i + 3]);
        const double pair0[2] = {s0, s1};
        const double pair1[2] = {s2, s3};
        const float64x2_t q0 = vdivq_f64(vld1q_f64(pair0), vd);
        const float64x2_t q1 = vdivq_f64(vld1q_f64(pair1), vd);
        vst1q_f32(dst + i, vcvt_high_f32_f64(vcvt_f32_f64(q0), q1));
    }
    for (; i < count; ++i) {
        dst[i] = static_cast<float>(s / denom);
        s = (s + static_cast<double>(enter[i])) - static_cast<double>(leave[i]);
    }
    *sum_ptr = s;
}
#endif

#if defined(FUTUREOX_SCAN_X86_64)
FUTUREOX_SCAN_TARGET_AVX
void box_blur_exact_rgba_middle_avx(
    double sum[4],
    const float* enter,
    const float* leave,
    float* dst,
    size_t count,
    double denom
) noexcept {
    __m256d s = _mm256_loadu_pd(sum);
    const __m256d vd = _mm256_set1_pd(denom);
    size_t i = 0;
    for (; i + 2 <= count; i += 2) {
        const __m256d q0 = _mm256_div_pd(s, vd);
        const __m256d d0 = _mm256_sub_pd(
            _mm256_cvtps_pd(_mm_loadu_ps(enter + i * 4)),
            _mm256_cvtps_pd(_mm_loadu_ps(leave + i * 4))
        );
        const __m256d d1 = _mm256_sub_pd(
            _mm256_cvtps_pd(_mm_loadu_ps(enter + (i + 1) * 4)),
            _mm256_cvtps_pd(_mm_loadu_ps(leave + (i + 1) * 4))
        );
        s = _mm256_add_pd(s, d0);
        const __m256d q1 = _mm256_div_pd(s, vd);
        s = _mm256_add_pd(s, d1);

        _mm_storeu_ps(dst + i * 4, _mm256_cvtpd_ps(q0));
        _mm_storeu_ps(dst + (i + 1) * 4, _mm256_cvtpd_ps(q1));
    }
    for (; i < count; ++i) {
        _mm_storeu_ps(dst + i * 4, _mm256_cvtpd_ps(_mm256_div_pd(s, vd)));
        const __m256d e = _mm256_cvtps_pd(_mm_loadu_ps(enter + i * 4));
        const __m256d l = _mm256_cvtps_pd(_mm_loadu_ps(leave + i * 4));
        s = _mm256_sub_pd(_mm256_add_pd(s, e), l);
    }
    _mm256_storeu_pd(sum, s);
}

FUTUREOX_SCAN_TARGET_AVX
void box_blur_exact_alpha_middle_avx(
    double* sum_ptr,
    const float* enter,
    const float* leave,
    float* dst,
    size_t count,
    double denom
) noexcept {
    double s = *sum_ptr;
    const __m256d vd = _mm256_set1_pd(denom);
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const __m256d d = _mm256_sub_pd(
            _mm256_cvtps_pd(_mm_loadu_ps(enter + i)),
            _mm256_cvtps_pd(_mm_loadu_ps(leave + i))
        );
        alignas(32) double dv[4];
        _mm256_store_pd(dv, d);
        const double d01 = dv[0] + dv[1];
        const double d23 = dv[2] + dv[3];
        const __m256d offsets = _mm256_set_pd(d01 + dv[2], d01, dv[0], 0.0);
        const __m256d vs = _mm256_add_pd(_mm256_set1_pd(s), offsets);
        s += d01 + d23;
        _mm_storeu_ps(dst + i, _mm256_cvtpd_ps(_mm256_div_pd(vs, vd)));
    }
    for (; i < count; ++i) {
        dst[i] = static_cast<float>(s / denom);
        s = (s + static_cast<double>(enter[i])) - static_cast<double>(leave[i]);
    }
    *sum_ptr = s;
}

void box_blur_exact_rgba_middle_sse2(
    double sum[4],
    const float* enter,
    const float* leave,
    float* dst,
    size_t count,
    double denom
) noexcept {
    __m128d s0 = _mm_loadu_pd(sum + 0);
    __m128d s1 = _mm_loadu_pd(sum + 2);
    const __m128d vd = _mm_set1_pd(denom);
    for (size_t i = 0; i < count; ++i) {
        const __m128 lo = _mm_cvtpd_ps(_mm_div_pd(s0, vd));
        const __m128 hi = _mm_cvtpd_ps(_mm_div_pd(s1, vd));
        _mm_storeu_ps(dst + i * 4, _mm_movelh_ps(lo, hi));
        const __m128 e = _mm_loadu_ps(enter + i * 4);
        const __m128 l = _mm_loadu_ps(leave + i * 4);
        s0 = _mm_sub_pd(_mm_add_pd(s0, _mm_cvtps_pd(e)), _mm_cvtps_pd(l));
        s1 = _mm_sub_pd(
            _mm_add_pd(s1, _mm_cvtps_pd(_mm_movehl_ps(e, e))),
            _mm_cvtps_pd(_mm_movehl_ps(l, l))
        );
    }
    _mm_storeu_pd(sum + 0, s0);
    _mm_storeu_pd(sum + 2, s1);
}

void box_blur_exact_alpha_middle_sse2(
    double* sum_ptr,
    const float* enter,
    const float* leave,
    float* dst,
    size_t count,
    double denom
) noexcept {
    double s = *sum_ptr;
    const __m128d vd = _mm_set1_pd(denom);
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const double s0 = s;
        s = (s + static_cast<double>(enter[i + 0])) - static_cast<double>(leave[i + 0]);
        const double s1 = s;
        s = (s + static_cast<double>(enter[i + 1])) - static_cast<double>(leave[i + 1]);
        const double s2 = s;
        s = (s + static_cast<double>(enter[i + 2])) - static_cast<double>(leave[i + 2]);
        const double s3 = s;
        s = (s + static_cast<double>(enter[i + 3])) - static_cast<double>(leave[i + 3]);
        const __m128 lo = _mm_cvtpd_ps(_mm_div_pd(_mm_set_pd(s1, s0), vd));
        const __m128 hi = _mm_cvtpd_ps(_mm_div_pd(_mm_set_pd(s3, s2), vd));
        _mm_storeu_ps(dst + i, _mm_movelh_ps(lo, hi));
    }
    for (; i < count; ++i) {
        dst[i] = static_cast<float>(s / denom);
        s = (s + static_cast<double>(enter[i])) - static_cast<double>(leave[i]);
    }
    *sum_ptr = s;
}
#endif

[[maybe_unused]] void box_blur_exact_rgba_middle_scalar(
    double sum[4],
    const float* enter,
    const float* leave,
    float* dst,
    size_t count,
    double denom
) noexcept {
    double s0 = sum[0], s1 = sum[1], s2 = sum[2], s3 = sum[3];
    for (size_t i = 0; i < count; ++i) {
        dst[i * 4 + 0] = static_cast<float>(s0 / denom);
        dst[i * 4 + 1] = static_cast<float>(s1 / denom);
        dst[i * 4 + 2] = static_cast<float>(s2 / denom);
        dst[i * 4 + 3] = static_cast<float>(s3 / denom);
        s0 = (s0 + static_cast<double>(enter[i * 4 + 0])) - static_cast<double>(leave[i * 4 + 0]);
        s1 = (s1 + static_cast<double>(enter[i * 4 + 1])) - static_cast<double>(leave[i * 4 + 1]);
        s2 = (s2 + static_cast<double>(enter[i * 4 + 2])) - static_cast<double>(leave[i * 4 + 2]);
        s3 = (s3 + static_cast<double>(enter[i * 4 + 3])) - static_cast<double>(leave[i * 4 + 3]);
    }
    sum[0] = s0;
    sum[1] = s1;
    sum[2] = s2;
    sum[3] = s3;
}

[[maybe_unused]] void box_blur_exact_alpha_middle_scalar(
    double* sum_ptr,
    const float* enter,
    const float* leave,
    float* dst,
    size_t count,
    double denom
) noexcept {
    double s = *sum_ptr;
    for (size_t i = 0; i < count; ++i) {
        dst[i] = static_cast<float>(s / denom);
        s = (s + static_cast<double>(enter[i])) - static_cast<double>(leave[i]);
    }
    *sum_ptr = s;
}

// =============================================================================
// 3. Bit-exact IEEE-754 float32 <-> float16 conversion
//    Exact scalar oracle matches `half::f16::from_f32_const` and `to_f32_const`
//    for every f32/f16 bit pattern (subnormals, ties-to-even, signed 0, Inf, NaN).
// =============================================================================

inline uint16_t f32_bits_to_f16_exact(uint32_t bits) noexcept {
    const uint32_t sign = (bits >> 16) & 0x8000u;
    const uint32_t magnitude = bits & 0x7fffffffu;
    if (magnitude > 0x7f800000u) {
        // NaN: quiet and preserve top 10 payload bits (exact `half::f16::from_f32_const`).
        return static_cast<uint16_t>(sign | 0x7e00u | ((bits & 0x007fffffu) >> 13));
    }
    if (magnitude >= 0x47800000u) {
        // Infinity or overflow beyond f16 max.
        return static_cast<uint16_t>(sign | 0x7c00u);
    }
    if (magnitude >= 0x38800000u) {
        // Normal f16 range (including 65520..65536 rounding to Inf).
        const uint32_t round_to_even = (magnitude >> 13) & 1u;
        const uint32_t shifted = (magnitude + 0x0fffu + round_to_even - 0x38000000u) >> 13;
        return static_cast<uint16_t>(sign | (shifted & 0xffffu));
    }
    if (magnitude < 0x33000000u) {
        // Strictly below half of smallest f16 subnormal -> signed zero.
        return static_cast<uint16_t>(sign);
    }
    // Subnormal f16 range: exponent in [102..112], shift in [14..24].
    const uint32_t exp = magnitude >> 23;
    const uint32_t mantissa = (magnitude & 0x007fffffu) | 0x00800000u;
    const uint32_t shift = 126u - exp; // 14..24
    const uint32_t sub = mantissa >> shift;
    const uint32_t rem_mask = (1u << shift) - 1u;
    const uint32_t rem = mantissa & rem_mask;
    const uint32_t halfway = 1u << (shift - 1u);
    const uint32_t round_up = (rem > halfway || (rem == halfway && (sub & 1u) != 0u)) ? 1u : 0u;
    return static_cast<uint16_t>(sign | (sub + round_up));
}

inline uint32_t f16_bits_to_f32_exact(uint16_t bits) noexcept {
    const uint32_t sign = static_cast<uint32_t>(bits & 0x8000u) << 16;
    const uint32_t exp = static_cast<uint32_t>(bits & 0x7c00u);
    const uint32_t mant = static_cast<uint32_t>(bits & 0x03ffu);
    if (exp == 0u) {
        if (mant == 0u) {
            return sign; // Signed zero.
        }
        // Normalize f16 subnormal into exact f32 normal.
        const uint32_t lz = count_leading_zeros_u32(mant) - 21u; // 1..10
        const uint32_t f32_exp = (113u - lz) << 23;
        const uint32_t f32_mant = ((mant << lz) & 0x03ffu) << 13;
        return sign | f32_exp | f32_mant;
    }
    if (exp == 0x7c00u) {
        if (mant == 0u) {
            return sign | 0x7f800000u; // Infinity.
        }
        // Exact `half::f16::to_f32_const`: quiets sNaNs and shifts the 10-bit
        // payload into the top mantissa bits of binary32.
        return sign | 0x7fc00000u | (mant << 13);
    }
    return sign | ((static_cast<uint32_t>(bits & 0x7fffu) << 13) + 0x38000000u);
}

#if defined(FUTUREOX_SCAN_NEON) && !defined(FUTUREOX_SCAN_USE_AARCH64_ASM)
// Portable C++17 NEON fast path (used when built without assembly dispatch,
// e.g. under ASan/UBSan or ARM64 Windows). Uses bit-exact normal/zero vector
// arithmetic with exact scalar delegation for subnormals/NaN/overflow.
void f32_to_f16_neon_portable(const float* src, uint16_t* dst, size_t count) noexcept {
    const uint32x4_t abs_mask = vdupq_n_u32(0x7fffffffu);
    const uint32x4_t norm_min = vdupq_n_u32(0x38800000u);
    const uint32x4_t norm_max = vdupq_n_u32(0x47800000u);
    const uint32x4_t zero_max = vdupq_n_u32(0x33000000u);
    const uint32x4_t round_bias = vdupq_n_u32(0x0fffu);
    const uint32x4_t half_bias = vdupq_n_u32(0x38000000u);
    const uint32x4_t one = vdupq_n_u32(1u);
    const uint32x4_t sign_mask = vdupq_n_u32(0x8000u);
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const uint32x4_t v = vld1q_u32(reinterpret_cast<const uint32_t*>(src + i));
        const uint32x4_t mag = vandq_u32(v, abs_mask);
        const uint32x4_t is_norm = vandq_u32(vcgeq_u32(mag, norm_min), vcltq_u32(mag, norm_max));
        const uint32x4_t is_zero = vcleq_u32(mag, zero_max);
        const uint32x4_t fast_ok = vorrq_u32(is_norm, is_zero);
        if (vminvq_u32(fast_ok) == UINT32_MAX) {
            const uint32x4_t rte = vandq_u32(vshrq_n_u32(mag, 13), one);
            const uint32x4_t shifted = vshrq_n_u32(
                vsubq_u32(vaddq_u32(vaddq_u32(mag, round_bias), rte), half_bias),
                13
            );
            const uint32x4_t sign = vandq_u32(vshrq_n_u32(v, 16), sign_mask);
            const uint32x4_t lanes = vorrq_u32(sign, vandq_u32(shifted, is_norm));
            vst1_u16(dst + i, vmovn_u32(lanes));
        } else {
            for (size_t k = 0; k < 4; ++k) {
                dst[i + k] = f32_bits_to_f16_exact(load_f32_bits(src + i + k));
            }
        }
    }
    for (; i < count; ++i) {
        dst[i] = f32_bits_to_f16_exact(load_f32_bits(src + i));
    }
}

void f16_to_f32_neon_portable(const uint16_t* src, float* dst, size_t count) noexcept {
    const uint32x4_t abs_mask = vdupq_n_u32(0x7fffu);
    const uint32x4_t exp_mask = vdupq_n_u32(0x7c00u);
    const uint32x4_t sign_mask = vdupq_n_u32(0x8000u);
    const uint32x4_t zero = vdupq_n_u32(0u);
    const uint32x4_t half_bias = vdupq_n_u32(0x38000000u);
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const uint32x4_t raw = vmovl_u16(vld1_u16(src + i));
        const uint32x4_t mag = vandq_u32(raw, abs_mask);
        const uint32x4_t exp = vandq_u32(mag, exp_mask);
        const uint32x4_t is_norm = vandq_u32(vmvnq_u32(vceqq_u32(exp, zero)), vmvnq_u32(vceqq_u32(exp, exp_mask)));
        const uint32x4_t is_zero = vceqq_u32(mag, zero);
        if (vminvq_u32(vorrq_u32(is_norm, is_zero)) == UINT32_MAX) {
            const uint32x4_t sign = vshlq_n_u32(vandq_u32(raw, sign_mask), 16);
            const uint32x4_t widened = vaddq_u32(vshlq_n_u32(mag, 13), half_bias);
            vst1q_u32(reinterpret_cast<uint32_t*>(dst + i), vorrq_u32(sign, vandq_u32(widened, is_norm)));
        } else {
            for (size_t k = 0; k < 4; ++k) {
                store_f32_bits(dst + i + k, f16_bits_to_f32_exact(src[i + k]));
            }
        }
    }
    for (; i < count; ++i) {
        store_f32_bits(dst + i, f16_bits_to_f32_exact(src[i]));
    }
}
#endif

#if defined(FUTUREOX_SCAN_X86_64)
FUTUREOX_SCAN_TARGET_F16C
void f32_to_f16_f16c(const float* src, uint16_t* dst, size_t count) noexcept {
    // Require standard MXCSR (FTZ=0, DAZ=0, RMode=RN(00)) for exact IEEE ties-to-even.
    const unsigned int csr = _mm_getcsr();
    if ((csr & 0xe040u) != 0u) {
        for (size_t i = 0; i < count; ++i) {
            dst[i] = f32_bits_to_f16_exact(load_f32_bits(src + i));
        }
        return;
    }
    size_t i = 0;
    for (; i + 8 <= count; i += 8) {
        const __m256 v = _mm256_loadu_ps(src + i);
        // Ordered self-equality is all-1 iff no lane is NaN.
        const __m256 ord = _mm256_cmp_ps(v, v, _CMP_ORD_Q);
        if (_mm256_movemask_ps(ord) == 0xff) {
            const __m128i h = _mm256_cvtps_ph(v, _MM_FROUND_TO_NEAREST_INT);
            _mm_storeu_si128(reinterpret_cast<__m128i*>(dst + i), h);
        } else {
            for (size_t k = 0; k < 8; ++k) {
                dst[i + k] = f32_bits_to_f16_exact(load_f32_bits(src + i + k));
            }
        }
    }
    for (; i < count; ++i) {
        dst[i] = f32_bits_to_f16_exact(load_f32_bits(src + i));
    }
}

FUTUREOX_SCAN_TARGET_F16C
void f16_to_f32_f16c(const uint16_t* src, float* dst, size_t count) noexcept {
    const unsigned int csr = _mm_getcsr();
    if ((csr & 0xe040u) != 0u) {
        for (size_t i = 0; i < count; ++i) {
            store_f32_bits(dst + i, f16_bits_to_f32_exact(src[i]));
        }
        return;
    }
    const __m128i abs_mask = _mm_set1_epi16(0x7fff);
    const __m128i inf_bits = _mm_set1_epi16(0x7c00);
    size_t i = 0;
    for (; i + 8 <= count; i += 8) {
        const __m128i h = _mm_loadu_si128(reinterpret_cast<const __m128i*>(src + i));
        const __m128i mag = _mm_and_si128(h, abs_mask);
        // Signed compare is exact because bit 15 is zero after masking with 0x7fff.
        const __m128i is_nan = _mm_cmpgt_epi16(mag, inf_bits);
        if (_mm_movemask_epi8(is_nan) == 0) {
            _mm256_storeu_ps(dst + i, _mm256_cvtph_ps(h));
        } else {
            for (size_t k = 0; k < 8; ++k) {
                store_f32_bits(dst + i + k, f16_bits_to_f32_exact(src[i + k]));
            }
        }
    }
    for (; i < count; ++i) {
        store_f32_bits(dst + i, f16_bits_to_f32_exact(src[i]));
    }
}
#endif

// =============================================================================
// 4. Masked solid-color Normal Source-Over & opaque-solid span shaders
// =============================================================================

inline bool is_positive_finite_f32(float x) noexcept {
    uint32_t bits = 0;
    memcpy(&bits, &x, sizeof(bits));
    return bits > 0u && bits < 0x7f800000u;
}

inline void shade_solid_pixel_scalar(float* dst, float alpha, const float color[4]) noexcept {
    const float s0 = color[0] * alpha;
    const float s1 = color[1] * alpha;
    const float s2 = color[2] * alpha;
    const float s3 = color[3] * alpha;
    if (!is_positive_finite_f32(s3)) {
        return;
    }
    if (!is_positive_finite_f32(dst[3])) {
        dst[0] = s0;
        dst[1] = s1;
        dst[2] = s2;
        dst[3] = s3;
        return;
    }
    const float inv = 1.0f - s3;
    dst[0] = s0 + dst[0] * inv;
    dst[1] = s1 + dst[1] * inv;
    dst[2] = s2 + dst[2] * inv;
    dst[3] = s3 + dst[3] * inv;
}

#if defined(FUTUREOX_SCAN_NEON) && !defined(FUTUREOX_SCAN_USE_AARCH64_ASM)
size_t shade_solid_normal_masked_neon(
    float* dst,
    const float* masks,
    size_t count,
    const float color[4]
) noexcept {
    const float32x4_t vc = vld1q_f32(color);
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    size_t shaded = 0;
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const float32x4_t vm = vld1q_f32(masks + i);
        const uint32x4_t le0 = vcleq_f32(vm, zero);
        if (vminvq_u32(le0) == UINT32_MAX) {
            continue;
        }
        uint32_t lane_le0[4];
        vst1q_u32(lane_le0, le0);
        float m_vals[4];
        vst1q_f32(m_vals, vm);
        for (size_t k = 0; k < 4; ++k) {
            if (lane_le0[k] != 0u) {
                continue;
            }
            ++shaded;
            const float32x4_t s = vmulq_n_f32(vc, m_vals[k]);
            const float sa = vgetq_lane_f32(s, 3);
            if (!is_positive_finite_f32(sa)) {
                continue;
            }
            float* dptr = dst + (i + k) * 4;
            const float32x4_t d = vld1q_f32(dptr);
            const float da = vgetq_lane_f32(d, 3);
            if (!is_positive_finite_f32(da)) {
                vst1q_f32(dptr, s);
            } else {
                const float32x4_t inv = vsubq_f32(one, vdupq_n_f32(sa));
                vst1q_f32(dptr, vaddq_f32(s, vmulq_f32(d, inv)));
            }
        }
    }
    for (; i < count; ++i) {
        const float m = masks[i];
        if (m <= 0.0f) {
            continue;
        }
        ++shaded;
        shade_solid_pixel_scalar(dst + i * 4, m, color);
    }
    return shaded;
}
#endif

#if defined(FUTUREOX_SCAN_X86_64)
size_t shade_solid_normal_masked_sse2(
    float* dst,
    const float* masks,
    size_t count,
    const float color[4]
) noexcept {
    const __m128 vc = _mm_loadu_ps(color);
    const __m128 zero = _mm_setzero_ps();
    const __m128 one = _mm_set1_ps(1.0f);
    size_t shaded = 0;
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const __m128 vm = _mm_loadu_ps(masks + i);
        const int le_mask = _mm_movemask_ps(_mm_cmple_ps(vm, zero));
        if (le_mask == 0xf) {
            continue;
        }
        for (size_t k = 0; k < 4; ++k) {
            if ((le_mask & (1 << k)) != 0) {
                continue;
            }
            ++shaded;
            const __m128 s = _mm_mul_ps(vc, _mm_set1_ps(masks[i + k]));
            const __m128 sa = _mm_shuffle_ps(s, s, _MM_SHUFFLE(3, 3, 3, 3));
            if (!is_positive_finite_f32(_mm_cvtss_f32(sa))) {
                continue;
            }
            float* dptr = dst + (i + k) * 4;
            const __m128 d = _mm_loadu_ps(dptr);
            const __m128 da = _mm_shuffle_ps(d, d, _MM_SHUFFLE(3, 3, 3, 3));
            if (!is_positive_finite_f32(_mm_cvtss_f32(da))) {
                _mm_storeu_ps(dptr, s);
            } else {
                const __m128 inv = _mm_sub_ps(one, sa);
                _mm_storeu_ps(dptr, _mm_add_ps(s, _mm_mul_ps(d, inv)));
            }
        }
    }
    for (; i < count; ++i) {
        const float m = masks[i];
        if (m <= 0.0f) {
            continue;
        }
        ++shaded;
        shade_solid_pixel_scalar(dst + i * 4, m, color);
    }
    return shaded;
}
FUTUREOX_SCAN_TARGET_AVX2
size_t fill_opaque_solid_masked_avx2(
    float* dst,
    const float* masks,
    size_t pixel_count,
    const float color[4]
) noexcept {
    const __m128 vc128 = _mm_loadu_ps(color);
    const __m256 vc256 = _mm256_insertf128_ps(_mm256_castps128_ps256(vc128), vc128, 1);
    const __m256 zero = _mm256_setzero_ps();
    const __m256 one = _mm256_set1_ps(1.0f);
    size_t shaded = 0;
    size_t i = 0;
    for (; i + 8 <= pixel_count; i += 8) {
        const __m256 vm = _mm256_loadu_ps(masks + i);
        if (_mm256_movemask_ps(_mm256_cmp_ps(vm, zero, _CMP_LE_OQ)) == 0xff) {
            continue;
        }
        if (_mm256_movemask_ps(_mm256_cmp_ps(vm, one, _CMP_EQ_OQ)) == 0xff) {
            _mm256_storeu_ps(dst + (i + 0) * 4, vc256);
            _mm256_storeu_ps(dst + (i + 2) * 4, vc256);
            _mm256_storeu_ps(dst + (i + 4) * 4, vc256);
            _mm256_storeu_ps(dst + (i + 6) * 4, vc256);
            shaded += 8;
            continue;
        }
        for (size_t k = 0; k < 8; ++k) {
            const float cov = masks[i + k];
            if (cov <= 0.0f) {
                continue;
            }
            ++shaded;
            if (cov == 1.0f) {
                _mm_storeu_ps(dst + (i + k) * 4, vc128);
            } else {
                shade_solid_pixel_scalar(dst + (i + k) * 4, cov, color);
            }
        }
    }
    for (; i < pixel_count; ++i) {
        const float cov = masks[i];
        if (cov <= 0.0f) {
            continue;
        }
        ++shaded;
        if (cov == 1.0f) {
            _mm_storeu_ps(dst + i * 4, vc128);
        } else {
            shade_solid_pixel_scalar(dst + i * 4, cov, color);
        }
    }
    return shaded;
}
#endif

} // namespace

extern "C" int32_t futureox_cpp_simd_exact_line_by_exponents(
    const float* samples,
    size_t count,
    int32_t window
) {
    if (count == 0) {
        return finish_exponents_check(0u, UINT32_MAX, window);
    }
    if (samples == nullptr) {
        return 0;
    }
    uint32_t max_bits = 0u;
    uint32_t min_m1_bits = UINT32_MAX;
    int32_t ok = 0;
#if defined(FUTUREOX_SCAN_USE_AARCH64_ASM)
    ok = futureox_asm_aarch64_exact_line_exponents(
        reinterpret_cast<const uint32_t*>(samples),
        count,
        &max_bits,
        &min_m1_bits
    );
#elif defined(FUTUREOX_SCAN_NEON)
    ok = exact_line_exponents_neon(samples, count, &max_bits, &min_m1_bits);
#elif defined(FUTUREOX_SCAN_X86_64)
    const uint64_t feats = futureox_cpu_features();
    if ((feats & FUTUREOX_CPU_X86_AVX2) != 0u) {
        ok = exact_line_exponents_avx2(samples, count, &max_bits, &min_m1_bits);
    } else if ((feats & FUTUREOX_CPU_X86_SSE41) != 0u) {
        ok = exact_line_exponents_sse41(samples, count, &max_bits, &min_m1_bits);
    } else {
        ok = exact_line_exponents_scalar(samples, count, &max_bits, &min_m1_bits);
    }
#else
    ok = exact_line_exponents_scalar(samples, count, &max_bits, &min_m1_bits);
#endif
    if (!ok) {
        return 0;
    }
    return finish_exponents_check(max_bits, min_m1_bits, window);
}

extern "C" void futureox_cpp_simd_box_blur_exact_rgba_f32x4(
    const float* src,
    float* dst,
    size_t len,
    size_t radius,
    int clamp_edges
) {
    if (src == nullptr || dst == nullptr || len == 0) {
        return;
    }
    const double denom = static_cast<double>(2u * static_cast<uint64_t>(radius) + 1u);
    double sum[4] = {0.0, 0.0, 0.0, 0.0};
    // Initial window at at = 0: samples 0..=radius.
    const size_t init_end = radius < len ? radius : (len - 1);
    for (size_t idx = 0; idx <= init_end; ++idx) {
        sum[0] += static_cast<double>(src[idx * 4 + 0]);
        sum[1] += static_cast<double>(src[idx * 4 + 1]);
        sum[2] += static_cast<double>(src[idx * 4 + 2]);
        sum[3] += static_cast<double>(src[idx * 4 + 3]);
    }
    if (clamp_edges) {
        if (radius >= len) {
            const double extra_right = static_cast<double>(radius - (len - 1));
            const size_t last = (len - 1) * 4;
            sum[0] += extra_right * static_cast<double>(src[last + 0]);
            sum[1] += extra_right * static_cast<double>(src[last + 1]);
            sum[2] += extra_right * static_cast<double>(src[last + 2]);
            sum[3] += extra_right * static_cast<double>(src[last + 3]);
        }
        const double extra_left = static_cast<double>(radius);
        sum[0] += extra_left * static_cast<double>(src[0]);
        sum[1] += extra_left * static_cast<double>(src[1]);
        sum[2] += extra_left * static_cast<double>(src[2]);
        sum[3] += extra_left * static_cast<double>(src[3]);
    }

    auto emit = [&](size_t at) {
        dst[at * 4 + 0] = static_cast<float>(sum[0] / denom);
        dst[at * 4 + 1] = static_cast<float>(sum[1] / denom);
        dst[at * 4 + 2] = static_cast<float>(sum[2] / denom);
        dst[at * 4 + 3] = static_cast<float>(sum[3] / denom);
    };
    auto step = [&](const float* enter, const float* leave) {
        sum[0] = (sum[0] + static_cast<double>(enter[0])) - static_cast<double>(leave[0]);
        sum[1] = (sum[1] + static_cast<double>(enter[1])) - static_cast<double>(leave[1]);
        sum[2] = (sum[2] + static_cast<double>(enter[2])) - static_cast<double>(leave[2]);
        sum[3] = (sum[3] + static_cast<double>(enter[3])) - static_cast<double>(leave[3]);
    };

    const float zeros[4] = {0.0f, 0.0f, 0.0f, 0.0f};
    const size_t leaving = radius < len ? radius : len;
    for (size_t at = 0; at < leaving; ++at) {
        emit(at);
        const size_t enter_idx = at + radius + 1;
        if (clamp_edges) {
            const size_t clamped = enter_idx < len ? enter_idx : (len - 1);
            step(src + clamped * 4, src);
        } else if (enter_idx < len) {
            step(src + enter_idx * 4, zeros);
        }
    }

    const size_t middle_end = len > (radius + 1) ? (len - (radius + 1)) : 0;
    if (middle_end > radius) {
        const size_t mid_count = middle_end - radius;
        const float* enter_ptr = src + (2 * radius + 1) * 4;
        const float* leave_ptr = src;
        float* dst_ptr = dst + radius * 4;
#if defined(FUTUREOX_SCAN_USE_AARCH64_ASM)
        futureox_asm_aarch64_box_blur_exact_rgba_middle(
            sum, enter_ptr, leave_ptr, dst_ptr, mid_count, denom
        );
#elif defined(FUTUREOX_SCAN_NEON)
        box_blur_exact_rgba_middle_neon(sum, enter_ptr, leave_ptr, dst_ptr, mid_count, denom);
#elif defined(FUTUREOX_SCAN_X86_64)
        if ((futureox_cpu_features() & FUTUREOX_CPU_X86_AVX) != 0u) {
            box_blur_exact_rgba_middle_avx(sum, enter_ptr, leave_ptr, dst_ptr, mid_count, denom);
        } else {
            box_blur_exact_rgba_middle_sse2(sum, enter_ptr, leave_ptr, dst_ptr, mid_count, denom);
        }
#else
        box_blur_exact_rgba_middle_scalar(sum, enter_ptr, leave_ptr, dst_ptr, mid_count, denom);
#endif
    }

    const size_t right_start = middle_end > leaving ? middle_end : leaving;
    const float* last_pixel = src + (len - 1) * 4;
    for (size_t at = right_start; at < len; ++at) {
        emit(at);
        const size_t leave_idx = at >= radius ? (at - radius) : 0;
        const float* leave_px = src + leave_idx * 4;
        if (clamp_edges) {
            step(last_pixel, leave_px);
        } else {
            sum[0] -= static_cast<double>(leave_px[0]);
            sum[1] -= static_cast<double>(leave_px[1]);
            sum[2] -= static_cast<double>(leave_px[2]);
            sum[3] -= static_cast<double>(leave_px[3]);
        }
    }
}

extern "C" void futureox_cpp_simd_box_blur_exact_alpha_f32(
    const float* src,
    float* dst,
    size_t len,
    size_t radius,
    int clamp_edges
) {
    if (src == nullptr || dst == nullptr || len == 0) {
        return;
    }
    const double denom = static_cast<double>(2u * static_cast<uint64_t>(radius) + 1u);
    double sum = 0.0;
    const size_t init_end = radius < len ? radius : (len - 1);
    for (size_t idx = 0; idx <= init_end; ++idx) {
        sum += static_cast<double>(src[idx]);
    }
    if (clamp_edges) {
        if (radius >= len) {
            sum += static_cast<double>(radius - (len - 1)) * static_cast<double>(src[len - 1]);
        }
        sum += static_cast<double>(radius) * static_cast<double>(src[0]);
    }

    const size_t leaving = radius < len ? radius : len;
    for (size_t at = 0; at < leaving; ++at) {
        dst[at] = static_cast<float>(sum / denom);
        const size_t enter_idx = at + radius + 1;
        if (clamp_edges) {
            const size_t clamped = enter_idx < len ? enter_idx : (len - 1);
            sum = (sum + static_cast<double>(src[clamped])) - static_cast<double>(src[0]);
        } else if (enter_idx < len) {
            sum += static_cast<double>(src[enter_idx]);
        }
    }

    const size_t middle_end = len > (radius + 1) ? (len - (radius + 1)) : 0;
    if (middle_end > radius) {
        const size_t mid_count = middle_end - radius;
        const float* enter_ptr = src + (2 * radius + 1);
        const float* leave_ptr = src;
        float* dst_ptr = dst + radius;
#if defined(FUTUREOX_SCAN_USE_AARCH64_ASM)
        futureox_asm_aarch64_box_blur_exact_alpha_middle(
            &sum, enter_ptr, leave_ptr, dst_ptr, mid_count, denom
        );
#elif defined(FUTUREOX_SCAN_NEON)
        box_blur_exact_alpha_middle_neon(&sum, enter_ptr, leave_ptr, dst_ptr, mid_count, denom);
#elif defined(FUTUREOX_SCAN_X86_64)
        if ((futureox_cpu_features() & FUTUREOX_CPU_X86_AVX) != 0u) {
            box_blur_exact_alpha_middle_avx(&sum, enter_ptr, leave_ptr, dst_ptr, mid_count, denom);
        } else {
            box_blur_exact_alpha_middle_sse2(&sum, enter_ptr, leave_ptr, dst_ptr, mid_count, denom);
        }
#else
        box_blur_exact_alpha_middle_scalar(&sum, enter_ptr, leave_ptr, dst_ptr, mid_count, denom);
#endif
    }

    const size_t right_start = middle_end > leaving ? middle_end : leaving;
    const double last_val = static_cast<double>(src[len - 1]);
    for (size_t at = right_start; at < len; ++at) {
        dst[at] = static_cast<float>(sum / denom);
        const size_t leave_idx = at >= radius ? (at - radius) : 0;
        const double leave_val = static_cast<double>(src[leave_idx]);
        if (clamp_edges) {
            sum = (sum + last_val) - leave_val;
        } else {
            sum -= leave_val;
        }
    }
}

extern "C" void futureox_cpp_simd_f32_to_f16(
    const float* src,
    uint16_t* dst,
    size_t count
) {
    if (src == nullptr || dst == nullptr || count == 0) {
        return;
    }
#if defined(FUTUREOX_SCAN_USE_AARCH64_ASM)
    size_t done = futureox_asm_aarch64_f32_to_f16(src, dst, count);
    while (done < count) {
        // Convert the guarded block/NaN element via the exact bit oracle, then
        // resume hardware conversion on the remainder if FPCR is standard.
        const size_t chunk = (count - done) < 16 ? (count - done) : 16;
        for (size_t k = 0; k < chunk; ++k) {
            dst[done + k] = f32_bits_to_f16_exact(load_f32_bits(src + done + k));
        }
        done += chunk;
        if (done < count) {
            const size_t advanced = futureox_asm_aarch64_f32_to_f16(src + done, dst + done, count - done);
            if (advanced == 0) {
                for (; done < count; ++done) {
                    dst[done] = f32_bits_to_f16_exact(load_f32_bits(src + done));
                }
                break;
            }
            done += advanced;
        }
    }
#elif defined(FUTUREOX_SCAN_NEON)
    f32_to_f16_neon_portable(src, dst, count);
#elif defined(FUTUREOX_SCAN_X86_64)
    if ((futureox_cpu_features() & FUTUREOX_CPU_X86_F16C) != 0u) {
        f32_to_f16_f16c(src, dst, count);
    } else {
        for (size_t i = 0; i < count; ++i) {
            dst[i] = f32_bits_to_f16_exact(load_f32_bits(src + i));
        }
    }
#else
    for (size_t i = 0; i < count; ++i) {
        dst[i] = f32_bits_to_f16_exact(load_f32_bits(src + i));
    }
#endif
}

extern "C" void futureox_cpp_simd_f16_to_f32(
    const uint16_t* src,
    float* dst,
    size_t count
) {
    if (src == nullptr || dst == nullptr || count == 0) {
        return;
    }
#if defined(FUTUREOX_SCAN_USE_AARCH64_ASM)
    size_t done = futureox_asm_aarch64_f16_to_f32(src, dst, count);
    while (done < count) {
        const size_t chunk = (count - done) < 16 ? (count - done) : 16;
        for (size_t k = 0; k < chunk; ++k) {
            store_f32_bits(dst + done + k, f16_bits_to_f32_exact(src[done + k]));
        }
        done += chunk;
        if (done < count) {
            const size_t advanced = futureox_asm_aarch64_f16_to_f32(src + done, dst + done, count - done);
            if (advanced == 0) {
                for (; done < count; ++done) {
                    store_f32_bits(dst + done, f16_bits_to_f32_exact(src[done]));
                }
                break;
            }
            done += advanced;
        }
    }
#elif defined(FUTUREOX_SCAN_NEON)
    f16_to_f32_neon_portable(src, dst, count);
#elif defined(FUTUREOX_SCAN_X86_64)
    if ((futureox_cpu_features() & FUTUREOX_CPU_X86_F16C) != 0u) {
        f16_to_f32_f16c(src, dst, count);
    } else {
        for (size_t i = 0; i < count; ++i) {
            store_f32_bits(dst + i, f16_bits_to_f32_exact(src[i]));
        }
    }
#else
    for (size_t i = 0; i < count; ++i) {
        store_f32_bits(dst + i, f16_bits_to_f32_exact(src[i]));
    }
#endif
}

extern "C" size_t futureox_cpp_simd_shade_solid_normal_masked_f32x4(
    float* dst,
    const float* masks,
    size_t pixel_count,
    const float color[4]
) {
    if (dst == nullptr || masks == nullptr || color == nullptr || pixel_count == 0) {
        return 0;
    }
#if defined(FUTUREOX_SCAN_USE_AARCH64_ASM)
    return futureox_asm_aarch64_shade_solid_normal_masked(dst, masks, pixel_count, color);
#elif defined(FUTUREOX_SCAN_NEON)
    return shade_solid_normal_masked_neon(dst, masks, pixel_count, color);
#elif defined(FUTUREOX_SCAN_X86_64)
    return shade_solid_normal_masked_sse2(dst, masks, pixel_count, color);
#else
    size_t shaded = 0;
    for (size_t i = 0; i < pixel_count; ++i) {
        const float m = masks[i];
        if (m <= 0.0f) {
            continue;
        }
        ++shaded;
        shade_solid_pixel_scalar(dst + i * 4, m, color);
    }
    return shaded;
#endif
}

extern "C" size_t futureox_cpp_simd_fill_opaque_solid_masked_f32x4(
    float* dst,
    const float* masks,
    size_t pixel_count,
    const float color[4]
) {
    if (dst == nullptr || masks == nullptr || color == nullptr || pixel_count == 0) {
        return 0;
    }
    size_t shaded = 0;
    size_t i = 0;
#if defined(FUTUREOX_SCAN_NEON)
    const float32x4_t vc = vld1q_f32(color);
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    for (; i + 4 <= pixel_count; i += 4) {
        const float32x4_t vm = vld1q_f32(masks + i);
        if (vminvq_u32(vcleq_f32(vm, zero)) == UINT32_MAX) {
            continue;
        }
        if (vminvq_u32(vceqq_f32(vm, one)) == UINT32_MAX) {
            vst1q_f32(dst + (i + 0) * 4, vc);
            vst1q_f32(dst + (i + 1) * 4, vc);
            vst1q_f32(dst + (i + 2) * 4, vc);
            vst1q_f32(dst + (i + 3) * 4, vc);
            shaded += 4;
            continue;
        }
        for (size_t k = 0; k < 4; ++k) {
            const float cov = masks[i + k];
            if (cov <= 0.0f) {
                continue;
            }
            ++shaded;
            if (cov == 1.0f) {
                vst1q_f32(dst + (i + k) * 4, vc);
            } else {
                shade_solid_pixel_scalar(dst + (i + k) * 4, cov, color);
            }
        }
    }
#elif defined(FUTUREOX_SCAN_X86_64)
    if (pixel_count >= 8 && (futureox_cpu_features() & FUTUREOX_CPU_X86_AVX2) != 0u) {
        return fill_opaque_solid_masked_avx2(dst, masks, pixel_count, color);
    }
    const __m128 vc = _mm_loadu_ps(color);
    const __m128 zero = _mm_setzero_ps();
    const __m128 one = _mm_set1_ps(1.0f);
    for (; i + 4 <= pixel_count; i += 4) {
        const __m128 vm = _mm_loadu_ps(masks + i);
        if (_mm_movemask_ps(_mm_cmple_ps(vm, zero)) == 0xf) {
            continue;
        }
        if (_mm_movemask_ps(_mm_cmpeq_ps(vm, one)) == 0xf) {
            _mm_storeu_ps(dst + (i + 0) * 4, vc);
            _mm_storeu_ps(dst + (i + 1) * 4, vc);
            _mm_storeu_ps(dst + (i + 2) * 4, vc);
            _mm_storeu_ps(dst + (i + 3) * 4, vc);
            shaded += 4;
            continue;
        }
        for (size_t k = 0; k < 4; ++k) {
            const float cov = masks[i + k];
            if (cov <= 0.0f) {
                continue;
            }
            ++shaded;
            if (cov == 1.0f) {
                _mm_storeu_ps(dst + (i + k) * 4, vc);
            } else {
                shade_solid_pixel_scalar(dst + (i + k) * 4, cov, color);
            }
        }
    }
#endif
    for (; i < pixel_count; ++i) {
        const float cov = masks[i];
        if (cov <= 0.0f) {
            continue;
        }
        ++shaded;
        if (cov == 1.0f) {
            memcpy(dst + i * 4, color, 4 * sizeof(float));
        } else {
            shade_solid_pixel_scalar(dst + i * 4, cov, color);
        }
    }
    return shaded;
}
