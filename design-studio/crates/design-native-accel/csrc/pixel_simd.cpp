#if defined(__clang__)
#pragma clang fp contract(off)
#endif

#include "cpu_features.h"
#include "pixel_simd.hpp"
#include <math.h>
#include <string.h>

// Mirrors Rust `Pixel` (`#[repr(transparent)] struct Pixel([f32; 4])`):
// 16-byte stride and 4-byte alignment (NOT 16-byte alignment). Keep these
// assertions in sync with the const assertions in `src/pixel_simd.rs`.
static_assert(sizeof(float) == 4, "Futureox pixel kernels require 32-bit float");
static_assert(alignof(float) == 4, "Futureox pixel kernels require 4-byte float alignment");
static_assert(sizeof(float[4]) == 16, "Pixel stride must be 16 bytes");
static_assert(alignof(float[4]) == 4, "Pixel alignment must be 4 bytes, matching Rust Pixel");

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#define FUTUREOX_PIXEL_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#include <immintrin.h>
#include "unorm255_simd.hpp"
#if defined(__GNUC__) || defined(__clang__)
#include <cpuid.h>
#elif defined(_MSC_VER)
#include <intrin.h>
#endif
#define FUTUREOX_PIXEL_X86_64 1
#define FUTUREOX_BLEND_SSE2 1
#elif defined(_M_IX86) && _M_IX86_FP >= 2
#include <emmintrin.h>
#define FUTUREOX_BLEND_SSE2 1
#endif

namespace {

[[maybe_unused]] inline float clamp_unit_preserve_nan(float v) noexcept {
    if (isnan(v)) {
        return v;
    }
    if (v < 0.0f) {
        return 0.0f;
    }
    if (v > 1.0f) {
        return 1.0f;
    }
    return v;
}

// Exact scalar gradient-blur composite for one pixel. `b` comes from
// `fmaf(a, x, fmaf(b, y, c))` + Rust `f32::clamp`; every other product and
// sum stays separate (no FMA contraction) and the `b < 1` sharp pass-through
// happens before any pixel arithmetic.
[[maybe_unused]] inline void gradient_blur_composite_pixel_scalar(
    float* sharp,
    const float* blurred,
    float b,
    int smooth
) noexcept {
    if (b < 1.0f) {
        return;
    }
    const float d = b - 1.0f;
    const float q = d * d + (d + d);
    const float w = smooth ? q + q : q;
    const float wb = w * w;
    const float ws = b * b;
    const float total = wb + ws;
    for (int c = 0; c < 4; ++c) {
        sharp[c] = (wb * blurred[c] + ws * sharp[c]) / total;
    }
}

// Exact scalar endpoint mix: `left + (right - left) * t` in source order.
[[maybe_unused]] inline void gradient_endpoint_pixel_scalar(
    float* left,
    const float* right,
    float t
) noexcept {
    for (int c = 0; c < 4; ++c) {
        left[c] = left[c] + (right[c] - left[c]) * t;
    }
}

// Exact IEEE-754 round-ties-to-even for values in [-0.0f, 255.0f], preserving -0.0f.
[[maybe_unused]] inline float round_ties_even_255(float x) noexcept {
    if (x == 0.0f) {
        return x;
    }
    const float fl = floorf(x);
    const float diff = x - fl;
    if (diff < 0.5f) {
        return fl;
    }
    if (diff > 0.5f) {
        return fl + 1.0f;
    }
    const uint32_t iv = static_cast<uint32_t>(fl);
    return (iv & 1u) != 0u ? (fl + 1.0f) : fl;
}

// Matches `design_color::blend::quantize_unit` bit-for-bit, including NaN -> 0
// and the `0.5f` half-step guard before adding `0.5f`.
inline uint8_t quantize_unit_scalar(float v) noexcept {
    if (isnan(v) || v <= 0.0f) {
        return 0u;
    }
    const float clamped = v > 1.0f ? 1.0f : v;
    const float scaled = clamped * 255.0f;
    if (scaled >= 0.5f) {
        return static_cast<uint8_t>(scaled + 0.5f);
    }
    return 0u;
}

inline void premul_pixel_to_rgba8_scalar(const float p[4], uint8_t out[4]) noexcept {
    const uint8_t alpha = quantize_unit_scalar(p[3]);
    if (alpha == 0u) {
        out[0] = 0u;
        out[1] = 0u;
        out[2] = 0u;
        out[3] = 0u;
        return;
    }
    if (p[3] == 1.0f) {
        out[0] = quantize_unit_scalar(p[0]);
        out[1] = quantize_unit_scalar(p[1]);
        out[2] = quantize_unit_scalar(p[2]);
        out[3] = 255u;
        return;
    }
    if (p[3] <= 1e-10f) {
        out[0] = 0u;
        out[1] = 0u;
        out[2] = 0u;
        out[3] = alpha;
        return;
    }
    const float a = p[3];
    out[0] = quantize_unit_scalar(p[0] / a);
    out[1] = quantize_unit_scalar(p[1] / a);
    out[2] = quantize_unit_scalar(p[2] / a);
    out[3] = alpha;
}

inline void color_matrix_3x3_pixel_scalar(float* p, const float m[9]) noexcept {
    const float r = p[0];
    const float g = p[1];
    const float b = p[2];
    p[0] = (m[0] * r + m[1] * g) + m[2] * b;
    p[1] = (m[3] * r + m[4] * g) + m[5] * b;
    p[2] = (m[6] * r + m[7] * g) + m[8] * b;
}

inline void color_matrix_3x4_pixel_scalar(float* p, const float m[12]) noexcept {
    const float r = p[0];
    const float g = p[1];
    const float b = p[2];
    const float a = p[3];
    if (a == 0.0f) {
        return;
    }
    p[0] = ((m[0] * r + m[1] * g) + m[2] * b) + m[3] * a;
    p[1] = ((m[4] * r + m[5] * g) + m[6] * b) + m[7] * a;
    p[2] = ((m[8] * r + m[9] * g) + m[10] * b) + m[11] * a;
}

#if defined(FUTUREOX_PIXEL_NEON)
[[maybe_unused]] inline float32x4_t f32x4_clamp_unit_preserve_nan(float32x4_t v) noexcept {
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    const float32x4_t ge0 = vbslq_f32(vcltq_f32(v, zero), zero, v);
    return vbslq_f32(vcgtq_f32(ge0, one), one, ge0);
}

// Nonzero in lanes holding an infinity or NaN (exponent all ones).
[[maybe_unused]] inline uint32x4_t f32x4_nonfinite_lanes(float32x4_t v) noexcept {
    const uint32x4_t exponent = vandq_u32(
        vreinterpretq_u32_f32(v),
        vdupq_n_u32(0x7f800000u));
    return vceqq_u32(exponent, vdupq_n_u32(0x7f800000u));
}

[[maybe_unused]] inline float f32x4_lane(float32x4_t v, int lane) noexcept {
    switch (lane) {
    case 0: return vgetq_lane_f32(v, 0);
    case 1: return vgetq_lane_f32(v, 1);
    case 2: return vgetq_lane_f32(v, 2);
    default: return vgetq_lane_f32(v, 3);
    }
}

inline void color_matrix_3x3_pixel_neon(
    float* p,
    float32x4_t col0,
    float32x4_t col1,
    float32x4_t col2
) noexcept {
    // One 128-bit load supplies `[r, g, b, a]`; `vmulq_laneq_f32` broadcasts
    // the pixel's r/g/b lanes directly as multipliers (no scalar reloads and
    // no FMA), and lane 3 of the result is replaced with the original alpha.
    const float32x4_t px = vld1q_f32(p);
    const float32x4_t rgb = vaddq_f32(
        vaddq_f32(vmulq_laneq_f32(col0, px, 0), vmulq_laneq_f32(col1, px, 1)),
        vmulq_laneq_f32(col2, px, 2)
    );
    vst1q_f32(p, vsetq_lane_f32(vgetq_lane_f32(px, 3), rgb, 3));
}
inline void color_matrix_3x4_pixel_neon(
    float* p,
    float32x4_t col0,
    float32x4_t col1,
    float32x4_t col2,
    float32x4_t col3
) noexcept {
    const float32x4_t px = vld1q_f32(p);
    const float32x4_t alpha = vdupq_laneq_f32(px, 3);
    const float32x4_t rgb = vaddq_f32(
        vaddq_f32(
            vaddq_f32(vmulq_laneq_f32(col0, px, 0), vmulq_laneq_f32(col1, px, 1)),
            vmulq_laneq_f32(col2, px, 2)),
        vmulq_f32(col3, alpha));
    const float32x4_t with_alpha = vsetq_lane_f32(vgetq_lane_f32(px, 3), rgb, 3);
    const uint32x4_t zero_alpha = vceqq_f32(alpha, vdupq_n_f32(0.0f));
    vst1q_f32(p, vbslq_f32(zero_alpha, px, with_alpha));
}
#endif

#if defined(FUTUREOX_PIXEL_X86_64)
#if defined(__clang__)
#define FUTUREOX_TARGET_SSSE3 __attribute__((target("ssse3")))
#define FUTUREOX_TARGET_AVX2 __attribute__((target("avx2,sse4.1")))
#define FUTUREOX_TARGET_AVX2_FMA __attribute__((target("avx2,sse4.1,fma")))
#define FUTUREOX_TARGET_AVX512F __attribute__((target("avx512f,evex512")))
#define FUTUREOX_TARGET_FMA __attribute__((target("fma")))
#elif defined(__GNUC__)
#define FUTUREOX_TARGET_SSSE3 __attribute__((target("ssse3")))
#define FUTUREOX_TARGET_AVX2 __attribute__((target("avx2,sse4.1")))
#define FUTUREOX_TARGET_AVX2_FMA __attribute__((target("avx2,sse4.1,fma")))
#define FUTUREOX_TARGET_AVX512F __attribute__((target("avx512f")))
#define FUTUREOX_TARGET_FMA __attribute__((target("fma")))
#else
#define FUTUREOX_TARGET_SSSE3
#define FUTUREOX_TARGET_AVX2
#define FUTUREOX_TARGET_AVX2_FMA
#define FUTUREOX_TARGET_AVX512F
#define FUTUREOX_TARGET_FMA
#endif

inline __m128i pack4_u32_to_low_bytes(__m128i v) noexcept {
    const __m128i words = _mm_packs_epi32(v, v);
    return _mm_packus_epi16(words, words);
}

inline __m128 x86_select_ps(__m128 mask, __m128 keep, __m128 replace) noexcept {
    return _mm_or_ps(_mm_and_ps(mask, keep), _mm_andnot_ps(mask, replace));
}

FUTUREOX_TARGET_SSSE3
void rgba8_to_premul_f32_ssse3(const uint8_t* src, float* dst, size_t pixel_count) noexcept {
    const __m128 denom = _mm_set1_ps(255.0f);
    const __m128i r_shuf = _mm_setr_epi8(0, -1, -1, -1, 4, -1, -1, -1, 8, -1, -1, -1, 12, -1, -1, -1);
    const __m128i g_shuf = _mm_setr_epi8(1, -1, -1, -1, 5, -1, -1, -1, 9, -1, -1, -1, 13, -1, -1, -1);
    const __m128i b_shuf = _mm_setr_epi8(2, -1, -1, -1, 6, -1, -1, -1, 10, -1, -1, -1, 14, -1, -1, -1);
    const __m128i a_shuf = _mm_setr_epi8(3, -1, -1, -1, 7, -1, -1, -1, 11, -1, -1, -1, 15, -1, -1, -1);
    auto unorm = [&](__m128i u32) -> __m128 {
        return _mm_div_ps(_mm_cvtepi32_ps(u32), denom);
    };
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        const __m128i raw = _mm_loadu_si128(
            reinterpret_cast<const __m128i*>(src + i * 4));
        // Zero-extending pshufb de-interleaves 4 RGBA pixels into 4 u32 lanes.
        const __m128i r_u32 = _mm_shuffle_epi8(raw, r_shuf);
        const __m128i g_u32 = _mm_shuffle_epi8(raw, g_shuf);
        const __m128i b_u32 = _mm_shuffle_epi8(raw, b_shuf);
        const __m128i a_u32 = _mm_shuffle_epi8(raw, a_shuf);
        const __m128 a = unorm(a_u32);
        // Matches scalar special cases: alpha=0 -> +0, alpha=255 -> unit alpha.
        __m128 r = _mm_mul_ps(unorm(r_u32), a);
        __m128 g = _mm_mul_ps(unorm(g_u32), a);
        __m128 b = _mm_mul_ps(unorm(b_u32), a);
        __m128 av = a;
        _MM_TRANSPOSE4_PS(r, g, b, av);
        _mm_storeu_ps(dst + i * 4 + 0, r);
        _mm_storeu_ps(dst + i * 4 + 4, g);
        _mm_storeu_ps(dst + i * 4 + 8, b);
        _mm_storeu_ps(dst + i * 4 + 12, av);
    }
    for (; i < pixel_count; ++i) {
        const uint8_t* s = src + i * 4;
        float* d = dst + i * 4;
        const float a = static_cast<float>(s[3]) / 255.0f;
        d[0] = (static_cast<float>(s[0]) / 255.0f) * a;
        d[1] = (static_cast<float>(s[1]) / 255.0f) * a;
        d[2] = (static_cast<float>(s[2]) / 255.0f) * a;
        d[3] = a;
    }
}

FUTUREOX_TARGET_AVX2
void rgba8_to_premul_f32_avx2(const uint8_t* src, float* dst, size_t pixel_count) noexcept {
    const __m256 denom = _mm256_set1_ps(255.0f);
    const __m128i r_shuf128 = _mm_setr_epi8(0, -1, -1, -1, 4, -1, -1, -1, 8, -1, -1, -1, 12, -1, -1, -1);
    const __m128i g_shuf128 = _mm_setr_epi8(1, -1, -1, -1, 5, -1, -1, -1, 9, -1, -1, -1, 13, -1, -1, -1);
    const __m128i b_shuf128 = _mm_setr_epi8(2, -1, -1, -1, 6, -1, -1, -1, 10, -1, -1, -1, 14, -1, -1, -1);
    const __m128i a_shuf128 = _mm_setr_epi8(3, -1, -1, -1, 7, -1, -1, -1, 11, -1, -1, -1, 15, -1, -1, -1);
    const __m256i r_shuf = _mm256_broadcastsi128_si256(r_shuf128);
    const __m256i g_shuf = _mm256_broadcastsi128_si256(g_shuf128);
    const __m256i b_shuf = _mm256_broadcastsi128_si256(b_shuf128);
    const __m256i a_shuf = _mm256_broadcastsi128_si256(a_shuf128);
    size_t i = 0;
    for (; i + 8 <= pixel_count; i += 8) {
        const __m256i raw = _mm256_loadu_si256(
            reinterpret_cast<const __m256i*>(src + i * 4));
        // Each 128-bit lane holds four RGBA pixels; one broadcast pshufb mask
        // de-interleaves 8 pixels into 8 u32 lanes per channel.
        const __m256i r_u32 = _mm256_shuffle_epi8(raw, r_shuf);
        const __m256i g_u32 = _mm256_shuffle_epi8(raw, g_shuf);
        const __m256i b_u32 = _mm256_shuffle_epi8(raw, b_shuf);
        const __m256i a_u32 = _mm256_shuffle_epi8(raw, a_shuf);
        const __m256 a = _mm256_div_ps(_mm256_cvtepi32_ps(a_u32), denom);
        const __m256 r = _mm256_mul_ps(_mm256_div_ps(_mm256_cvtepi32_ps(r_u32), denom), a);
        const __m256 g = _mm256_mul_ps(_mm256_div_ps(_mm256_cvtepi32_ps(g_u32), denom), a);
        const __m256 b = _mm256_mul_ps(_mm256_div_ps(_mm256_cvtepi32_ps(b_u32), denom), a);
        __m128 r0 = _mm256_castps256_ps128(r);
        __m128 g0 = _mm256_castps256_ps128(g);
        __m128 b0 = _mm256_castps256_ps128(b);
        __m128 a0 = _mm256_castps256_ps128(a);
        _MM_TRANSPOSE4_PS(r0, g0, b0, a0);
        _mm_storeu_ps(dst + i * 4 + 0, r0);
        _mm_storeu_ps(dst + i * 4 + 4, g0);
        _mm_storeu_ps(dst + i * 4 + 8, b0);
        _mm_storeu_ps(dst + i * 4 + 12, a0);
        __m128 r1 = _mm256_extractf128_ps(r, 1);
        __m128 g1 = _mm256_extractf128_ps(g, 1);
        __m128 b1 = _mm256_extractf128_ps(b, 1);
        __m128 a1 = _mm256_extractf128_ps(a, 1);
        _MM_TRANSPOSE4_PS(r1, g1, b1, a1);
        _mm_storeu_ps(dst + (i + 4) * 4 + 0, r1);
        _mm_storeu_ps(dst + (i + 4) * 4 + 4, g1);
        _mm_storeu_ps(dst + (i + 4) * 4 + 8, b1);
        _mm_storeu_ps(dst + (i + 4) * 4 + 12, a1);
    }
    if (i < pixel_count) {
        rgba8_to_premul_f32_ssse3(
            src + i * 4, dst + i * 4, pixel_count - i);
    }
}

FUTUREOX_TARGET_AVX2_FMA
void rgba8_to_premul_f32_avx2_fma(
    const uint8_t* src,
    float* dst,
    size_t pixel_count
) noexcept {
    const __m128i r_shuf128 = _mm_setr_epi8(0, -1, -1, -1, 4, -1, -1, -1, 8, -1, -1, -1, 12, -1, -1, -1);
    const __m128i g_shuf128 = _mm_setr_epi8(1, -1, -1, -1, 5, -1, -1, -1, 9, -1, -1, -1, 13, -1, -1, -1);
    const __m128i b_shuf128 = _mm_setr_epi8(2, -1, -1, -1, 6, -1, -1, -1, 10, -1, -1, -1, 14, -1, -1, -1);
    const __m128i a_shuf128 = _mm_setr_epi8(3, -1, -1, -1, 7, -1, -1, -1, 11, -1, -1, -1, 15, -1, -1, -1);
    const __m256i r_shuf = _mm256_broadcastsi128_si256(r_shuf128);
    const __m256i g_shuf = _mm256_broadcastsi128_si256(g_shuf128);
    const __m256i b_shuf = _mm256_broadcastsi128_si256(b_shuf128);
    const __m256i a_shuf = _mm256_broadcastsi128_si256(a_shuf128);
    size_t i = 0;
    for (; i + 8 <= pixel_count; i += 8) {
        const __m256i raw = _mm256_loadu_si256(
            reinterpret_cast<const __m256i*>(src + i * 4));
        const __m256i r_u32 = _mm256_shuffle_epi8(raw, r_shuf);
        const __m256i g_u32 = _mm256_shuffle_epi8(raw, g_shuf);
        const __m256i b_u32 = _mm256_shuffle_epi8(raw, b_shuf);
        const __m256i a_u32 = _mm256_shuffle_epi8(raw, a_shuf);
        const __m256 a = futureox::unorm255::f32x8_fma(_mm256_cvtepi32_ps(a_u32));
        const __m256 r = _mm256_mul_ps(
            futureox::unorm255::f32x8_fma(_mm256_cvtepi32_ps(r_u32)), a);
        const __m256 g = _mm256_mul_ps(
            futureox::unorm255::f32x8_fma(_mm256_cvtepi32_ps(g_u32)), a);
        const __m256 b = _mm256_mul_ps(
            futureox::unorm255::f32x8_fma(_mm256_cvtepi32_ps(b_u32)), a);
        __m128 r0 = _mm256_castps256_ps128(r);
        __m128 g0 = _mm256_castps256_ps128(g);
        __m128 b0 = _mm256_castps256_ps128(b);
        __m128 a0 = _mm256_castps256_ps128(a);
        _MM_TRANSPOSE4_PS(r0, g0, b0, a0);
        _mm_storeu_ps(dst + i * 4 + 0, r0);
        _mm_storeu_ps(dst + i * 4 + 4, g0);
        _mm_storeu_ps(dst + i * 4 + 8, b0);
        _mm_storeu_ps(dst + i * 4 + 12, a0);
        __m128 r1 = _mm256_extractf128_ps(r, 1);
        __m128 g1 = _mm256_extractf128_ps(g, 1);
        __m128 b1 = _mm256_extractf128_ps(b, 1);
        __m128 a1 = _mm256_extractf128_ps(a, 1);
        _MM_TRANSPOSE4_PS(r1, g1, b1, a1);
        _mm_storeu_ps(dst + (i + 4) * 4 + 0, r1);
        _mm_storeu_ps(dst + (i + 4) * 4 + 4, g1);
        _mm_storeu_ps(dst + (i + 4) * 4 + 8, b1);
        _mm_storeu_ps(dst + (i + 4) * 4 + 12, a1);
    }
    if (i < pixel_count) {
        rgba8_to_premul_f32_ssse3(
            src + i * 4, dst + i * 4, pixel_count - i);
    }
}

FUTUREOX_TARGET_AVX2_FMA
void quantize_rgba8_avx2_fma(float* rgba, size_t pixel_count) noexcept {
    const __m256 zero = _mm256_setzero_ps();
    const __m256 one = _mm256_set1_ps(1.0f);
    const __m256 c255 = _mm256_set1_ps(255.0f);
    size_t i = 0;
    for (; i + 2 <= pixel_count; i += 2) {
        float* ptr = rgba + i * 4;
        const __m256 v = _mm256_loadu_ps(ptr);
        const __m256 ge0 = _mm256_blendv_ps(v, zero, _mm256_cmp_ps(v, zero, _CMP_LT_OQ));
        const __m256 clamped = _mm256_blendv_ps(ge0, one, _mm256_cmp_ps(ge0, one, _CMP_GT_OQ));
        const __m256 scaled = _mm256_mul_ps(clamped, c255);
        const __m256 rounded =
            _mm256_round_ps(scaled, _MM_FROUND_TO_NEAREST_INT | _MM_FROUND_NO_EXC);
        const __m256 nonfinite = _mm256_cmp_ps(rounded, rounded, _CMP_UNORD_Q);
        const __m256 fast = futureox::unorm255::f32x8_fma(rounded);
        _mm256_storeu_ps(ptr, _mm256_blendv_ps(
            fast, _mm256_div_ps(rounded, c255), nonfinite));
    }
    for (; i < pixel_count; ++i) {
        float* p = rgba + i * 4;
        for (int c = 0; c < 4; ++c) {
            const float v = clamp_unit_preserve_nan(p[c]);
            p[c] = isnan(v) ? v : (round_ties_even_255(v * 255.0f) / 255.0f);
        }
    }
}

FUTUREOX_TARGET_AVX2
void quantize_rgba8_avx2(float* rgba, size_t pixel_count) noexcept {
    const __m256 zero = _mm256_setzero_ps();
    const __m256 one = _mm256_set1_ps(1.0f);
    const __m256 c255 = _mm256_set1_ps(255.0f);
    size_t i = 0;
    for (; i + 2 <= pixel_count; i += 2) {
        float* ptr = rgba + i * 4;
        const __m256 v = _mm256_loadu_ps(ptr);
        // Exact Rust `f32::clamp(0.0, 1.0)` semantics: preserves -0.0f and NaN bits.
        const __m256 ge0 = _mm256_blendv_ps(v, zero, _mm256_cmp_ps(v, zero, _CMP_LT_OQ));
        const __m256 clamped = _mm256_blendv_ps(ge0, one, _mm256_cmp_ps(ge0, one, _CMP_GT_OQ));
        const __m256 scaled = _mm256_mul_ps(clamped, c255);
        const __m256 rounded =
            _mm256_round_ps(scaled, _MM_FROUND_TO_NEAREST_INT | _MM_FROUND_NO_EXC);
        _mm256_storeu_ps(ptr, _mm256_div_ps(rounded, c255));
    }
    for (; i < pixel_count; ++i) {
        float* p = rgba + i * 4;
        for (int c = 0; c < 4; ++c) {
            const float v = clamp_unit_preserve_nan(p[c]);
            p[c] = isnan(v) ? v : (round_ties_even_255(v * 255.0f) / 255.0f);
        }
    }
}

FUTUREOX_TARGET_AVX2
void color_matrix_3x3_f32x4_avx2(
    float* pixels_f32x4,
    size_t pixel_count,
    const float m[9]
) noexcept {
    // Each 128-bit lane holds one RGBA pixel (2 pixels per 256-bit vector).
    // Broadcast column vectors `{m0c, m1c, m2c, 0}` into both lanes and form
    // `(col0 * r + col1 * g) + col2 * b` with exact non-FMA left-to-right order.
    const __m256 col0 = _mm256_setr_ps(
        m[0], m[3], m[6], 0.0f,
        m[0], m[3], m[6], 0.0f);
    const __m256 col1 = _mm256_setr_ps(
        m[1], m[4], m[7], 0.0f,
        m[1], m[4], m[7], 0.0f);
    const __m256 col2 = _mm256_setr_ps(
        m[2], m[5], m[8], 0.0f,
        m[2], m[5], m[8], 0.0f);
    const __m256i r_idx = _mm256_setr_epi32(0, 0, 0, 0, 4, 4, 4, 4);
    const __m256i g_idx = _mm256_setr_epi32(1, 1, 1, 1, 5, 5, 5, 5);
    const __m256i b_idx = _mm256_setr_epi32(2, 2, 2, 2, 6, 6, 6, 6);
    size_t i = 0;
    for (; i + 2 <= pixel_count; i += 2) {
        float* p = pixels_f32x4 + i * 4;
        const __m256 v = _mm256_loadu_ps(p);
        const __m256 r = _mm256_permutevar8x32_ps(v, r_idx);
        const __m256 g = _mm256_permutevar8x32_ps(v, g_idx);
        const __m256 b = _mm256_permutevar8x32_ps(v, b_idx);
        const __m256 rgb = _mm256_add_ps(
            _mm256_add_ps(_mm256_mul_ps(col0, r), _mm256_mul_ps(col1, g)),
            _mm256_mul_ps(col2, b)
        );
        // Lanes 3 and 7 carry alpha; keep them from the loaded pixel vector.
        _mm256_storeu_ps(p, _mm256_blend_ps(rgb, v, 0x88));
    }
    for (; i < pixel_count; ++i) {
        color_matrix_3x3_pixel_scalar(pixels_f32x4 + i * 4, m);
    }
}

FUTUREOX_TARGET_AVX512F
void color_matrix_3x3_f32x4_avx512(
    float* pixels_f32x4,
    size_t pixel_count,
    const float m[9]
) noexcept {
    // Each 128-bit lane holds one RGBA pixel (4 pixels per 512-bit vector).
    const __m512 col0 = _mm512_setr_ps(
        m[0], m[3], m[6], 0.0f,
        m[0], m[3], m[6], 0.0f,
        m[0], m[3], m[6], 0.0f,
        m[0], m[3], m[6], 0.0f);
    const __m512 col1 = _mm512_setr_ps(
        m[1], m[4], m[7], 0.0f,
        m[1], m[4], m[7], 0.0f,
        m[1], m[4], m[7], 0.0f,
        m[1], m[4], m[7], 0.0f);
    const __m512 col2 = _mm512_setr_ps(
        m[2], m[5], m[8], 0.0f,
        m[2], m[5], m[8], 0.0f,
        m[2], m[5], m[8], 0.0f,
        m[2], m[5], m[8], 0.0f);
    const __m512i r_idx = _mm512_setr_epi32(
        0, 0, 0, 0, 4, 4, 4, 4, 8, 8, 8, 8, 12, 12, 12, 12);
    const __m512i g_idx = _mm512_setr_epi32(
        1, 1, 1, 1, 5, 5, 5, 5, 9, 9, 9, 9, 13, 13, 13, 13);
    const __m512i b_idx = _mm512_setr_epi32(
        2, 2, 2, 2, 6, 6, 6, 6, 10, 10, 10, 10, 14, 14, 14, 14);
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        float* p = pixels_f32x4 + i * 4;
        const __m512 v = _mm512_loadu_ps(p);
        const __m512 r = _mm512_permutexvar_ps(r_idx, v);
        const __m512 g = _mm512_permutexvar_ps(g_idx, v);
        const __m512 b = _mm512_permutexvar_ps(b_idx, v);
        const __m512 rgb = _mm512_add_ps(
            _mm512_add_ps(_mm512_mul_ps(col0, r), _mm512_mul_ps(col1, g)),
            _mm512_mul_ps(col2, b)
        );
        // Lanes 3, 7, 11, 15 carry alpha; keep them from the loaded pixel vector.
        _mm512_storeu_ps(p, _mm512_mask_blend_ps(0x8888u, rgb, v));
    }
    for (; i < pixel_count; ++i) {
        color_matrix_3x3_pixel_scalar(pixels_f32x4 + i * 4, m);
    }
}

FUTUREOX_TARGET_AVX2
void color_matrix_3x4_f32x4_avx2(
    float* pixels_f32x4,
    size_t pixel_count,
    const float m[12]
) noexcept {
    const __m256 col0 = _mm256_setr_ps(
        m[0], m[4], m[8], 0.0f,
        m[0], m[4], m[8], 0.0f);
    const __m256 col1 = _mm256_setr_ps(
        m[1], m[5], m[9], 0.0f,
        m[1], m[5], m[9], 0.0f);
    const __m256 col2 = _mm256_setr_ps(
        m[2], m[6], m[10], 0.0f,
        m[2], m[6], m[10], 0.0f);
    const __m256 col3 = _mm256_setr_ps(
        m[3], m[7], m[11], 0.0f,
        m[3], m[7], m[11], 0.0f);
    const __m256i r_idx = _mm256_setr_epi32(0, 0, 0, 0, 4, 4, 4, 4);
    const __m256i g_idx = _mm256_setr_epi32(1, 1, 1, 1, 5, 5, 5, 5);
    const __m256i b_idx = _mm256_setr_epi32(2, 2, 2, 2, 6, 6, 6, 6);
    const __m256i a_idx = _mm256_setr_epi32(3, 3, 3, 3, 7, 7, 7, 7);
    const __m256 zero = _mm256_setzero_ps();
    size_t i = 0;
    for (; i + 2 <= pixel_count; i += 2) {
        float* p = pixels_f32x4 + i * 4;
        const __m256 v = _mm256_loadu_ps(p);
        const __m256 r = _mm256_permutevar8x32_ps(v, r_idx);
        const __m256 g = _mm256_permutevar8x32_ps(v, g_idx);
        const __m256 b = _mm256_permutevar8x32_ps(v, b_idx);
        const __m256 a = _mm256_permutevar8x32_ps(v, a_idx);
        const __m256 rgb = _mm256_add_ps(
            _mm256_add_ps(
                _mm256_add_ps(_mm256_mul_ps(col0, r), _mm256_mul_ps(col1, g)),
                _mm256_mul_ps(col2, b)),
            _mm256_mul_ps(col3, a));
        const __m256 with_alpha = _mm256_blend_ps(rgb, v, 0x88);
        const __m256 zero_alpha = _mm256_cmp_ps(a, zero, _CMP_EQ_OQ);
        _mm256_storeu_ps(p, _mm256_blendv_ps(with_alpha, v, zero_alpha));
    }
    for (; i < pixel_count; ++i) {
        color_matrix_3x4_pixel_scalar(pixels_f32x4 + i * 4, m);
    }
}

FUTUREOX_TARGET_AVX512F
void color_matrix_3x4_f32x4_avx512(
    float* pixels_f32x4,
    size_t pixel_count,
    const float m[12]
) noexcept {
    const __m512 col0 = _mm512_setr_ps(
        m[0], m[4], m[8], 0.0f, m[0], m[4], m[8], 0.0f,
        m[0], m[4], m[8], 0.0f, m[0], m[4], m[8], 0.0f);
    const __m512 col1 = _mm512_setr_ps(
        m[1], m[5], m[9], 0.0f, m[1], m[5], m[9], 0.0f,
        m[1], m[5], m[9], 0.0f, m[1], m[5], m[9], 0.0f);
    const __m512 col2 = _mm512_setr_ps(
        m[2], m[6], m[10], 0.0f, m[2], m[6], m[10], 0.0f,
        m[2], m[6], m[10], 0.0f, m[2], m[6], m[10], 0.0f);
    const __m512 col3 = _mm512_setr_ps(
        m[3], m[7], m[11], 0.0f, m[3], m[7], m[11], 0.0f,
        m[3], m[7], m[11], 0.0f, m[3], m[7], m[11], 0.0f);
    const __m512i r_idx = _mm512_setr_epi32(
        0, 0, 0, 0, 4, 4, 4, 4, 8, 8, 8, 8, 12, 12, 12, 12);
    const __m512i g_idx = _mm512_setr_epi32(
        1, 1, 1, 1, 5, 5, 5, 5, 9, 9, 9, 9, 13, 13, 13, 13);
    const __m512i b_idx = _mm512_setr_epi32(
        2, 2, 2, 2, 6, 6, 6, 6, 10, 10, 10, 10, 14, 14, 14, 14);
    const __m512i a_idx = _mm512_setr_epi32(
        3, 3, 3, 3, 7, 7, 7, 7, 11, 11, 11, 11, 15, 15, 15, 15);
    const __m512 zero = _mm512_setzero_ps();
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        float* p = pixels_f32x4 + i * 4;
        const __m512 v = _mm512_loadu_ps(p);
        const __m512 r = _mm512_permutexvar_ps(r_idx, v);
        const __m512 g = _mm512_permutexvar_ps(g_idx, v);
        const __m512 b = _mm512_permutexvar_ps(b_idx, v);
        const __m512 a = _mm512_permutexvar_ps(a_idx, v);
        const __m512 rgb = _mm512_add_ps(
            _mm512_add_ps(
                _mm512_add_ps(_mm512_mul_ps(col0, r), _mm512_mul_ps(col1, g)),
                _mm512_mul_ps(col2, b)),
            _mm512_mul_ps(col3, a));
        const __m512 with_alpha = _mm512_mask_blend_ps(0x8888u, rgb, v);
        const __mmask16 zero_alpha = _mm512_cmp_ps_mask(a, zero, _CMP_EQ_OQ);
        _mm512_storeu_ps(p, _mm512_mask_blend_ps(zero_alpha, with_alpha, v));
    }
    for (; i < pixel_count; ++i) {
        color_matrix_3x4_pixel_scalar(pixels_f32x4 + i * 4, m);
    }
}

FUTUREOX_TARGET_AVX2
void scale_f32x4_avx2(float* pixels, size_t pixel_count, float factor) noexcept {
    const __m256 f = _mm256_set1_ps(factor);
    size_t i = 0;
    for (; i + 2 <= pixel_count; i += 2) {
        float* ptr = pixels + i * 4;
        _mm256_storeu_ps(ptr, _mm256_mul_ps(_mm256_loadu_ps(ptr), f));
    }
    for (; i < pixel_count; ++i) {
        float* ptr = pixels + i * 4;
        const __m128 fv = _mm_set1_ps(factor);
        _mm_storeu_ps(ptr, _mm_mul_ps(_mm_loadu_ps(ptr), fv));
    }
}
#endif // FUTUREOX_PIXEL_X86_64

} // namespace

#if defined(FUTUREOX_PIXEL_NEON)
// Exact compensated multiply for integer operands 0..=255:
// fl(x * (1/255) + x * r_lo) is bit-identical to IEEE f32(x) / 255.0f for
// every x in 0..=255 (exhaustively verified), replacing a vector fdiv with
// fmul + fmla. Only call with exact integers 0..=255.
[[maybe_unused]] inline float32x4_t unorm255_f32x4_neon(float32x4_t x) noexcept {
    const float32x4_t r_hi = vdupq_n_f32(1.0f / 255.0f);
    const float32x4_t r_lo = vdupq_n_f32(-2.319175824e-10f);
    const float32x4_t fast = vfmaq_f32(vmulq_f32(x, r_lo), x, r_hi);
    // Signed zero must keep its sign (-0.0 / 255.0 == -0.0), which the fma
    // rounding to +0 would otherwise lose.
    return vbslq_f32(vceqq_f32(x, vdupq_n_f32(0.0f)), x, fast);
}

[[maybe_unused]] inline void neon_store_rgba4(
    uint8_t* dp,
    uint8x8_t r,
    uint8x8_t g,
    uint8x8_t b,
    uint8x8_t a
) noexcept {
    // Pack four planar channel quartets into one 16-byte RGBA8 pixel store.
    const uint8x8_t rg = vzip1_u8(r, g);
    const uint8x8_t ba = vzip1_u8(b, a);
    const uint16x8_t wide = vzip1q_u16(
        vreinterpretq_u16_u8(vcombine_u8(rg, rg)),
        vreinterpretq_u16_u8(vcombine_u8(ba, ba)));
    vst1q_u8(dp, vreinterpretq_u8_u16(wide));
}

[[maybe_unused]] inline void composite_over_normal_neon4(
    const float32x4x4_t& s,
    const float32x4x4_t& d,
    float32x4x4_t& out,
    float32x4_t zero,
    float32x4_t one,
    uint32x4_t copy
) noexcept {
    const uint32x4_t skip = vcleq_f32(s.val[3], zero);
    const float32x4_t inv = vsubq_f32(one, s.val[3]);
    for (int c = 0; c < 4; ++c) {
        // Separate multiply + add (never FMA) preserves the scalar IEEE-754 order.
        const float32x4_t mixed = vaddq_f32(s.val[c], vmulq_f32(d.val[c], inv));
        out.val[c] = vbslq_f32(skip, d.val[c], vbslq_f32(copy, s.val[c], mixed));
    }
}
#endif

extern "C" void futureox_cpp_simd_quantize_rgba8_f32x4(
    float* rgba_f32,
    size_t pixel_count
) {
    if (rgba_f32 == nullptr || pixel_count == 0) {
        return;
    }
#if defined(FUTUREOX_PIXEL_NEON)
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    const float32x4_t c255 = vdupq_n_f32(255.0f);
    const uint32x4_t exp_mask = vdupq_n_u32(0x7f800000u);
    size_t i = 0;
    // 4-pixel (64-byte cache line) unroll overlaps independent NEON pipes and
    // amortizes the cross-lane `vmaxvq_u32` non-finite guard 4x.
    for (; i + 4 <= pixel_count; i += 4) {
        float* p0 = rgba_f32 + (i + 0) * 4;
        float* p1 = rgba_f32 + (i + 1) * 4;
        float* p2 = rgba_f32 + (i + 2) * 4;
        float* p3 = rgba_f32 + (i + 3) * 4;
        const float32x4_t v0 = vld1q_f32(p0);
        const float32x4_t v1 = vld1q_f32(p1);
        const float32x4_t v2 = vld1q_f32(p2);
        const float32x4_t v3 = vld1q_f32(p3);
        const float32x4_t ge0 = vbslq_f32(vcltq_f32(v0, zero), zero, v0);
        const float32x4_t ge1 = vbslq_f32(vcltq_f32(v1, zero), zero, v1);
        const float32x4_t ge2 = vbslq_f32(vcltq_f32(v2, zero), zero, v2);
        const float32x4_t ge3 = vbslq_f32(vcltq_f32(v3, zero), zero, v3);
        const float32x4_t r0 = vrndnq_f32(vmulq_f32(vbslq_f32(vcgtq_f32(ge0, one), one, ge0), c255));
        const float32x4_t r1 = vrndnq_f32(vmulq_f32(vbslq_f32(vcgtq_f32(ge1, one), one, ge1), c255));
        const float32x4_t r2 = vrndnq_f32(vmulq_f32(vbslq_f32(vcgtq_f32(ge2, one), one, ge2), c255));
        const float32x4_t r3 = vrndnq_f32(vmulq_f32(vbslq_f32(vcgtq_f32(ge3, one), one, ge3), c255));
        const uint32x4_t nf = vorrq_u32(
            vorrq_u32(
                vceqq_u32(vandq_u32(vreinterpretq_u32_f32(r0), exp_mask), exp_mask),
                vceqq_u32(vandq_u32(vreinterpretq_u32_f32(r1), exp_mask), exp_mask)),
            vorrq_u32(
                vceqq_u32(vandq_u32(vreinterpretq_u32_f32(r2), exp_mask), exp_mask),
                vceqq_u32(vandq_u32(vreinterpretq_u32_f32(r3), exp_mask), exp_mask)));
        if (vmaxvq_u32(nf) == 0u) {
            vst1q_f32(p0, unorm255_f32x4_neon(r0));
            vst1q_f32(p1, unorm255_f32x4_neon(r1));
            vst1q_f32(p2, unorm255_f32x4_neon(r2));
            vst1q_f32(p3, unorm255_f32x4_neon(r3));
        } else {
            vst1q_f32(p0, vdivq_f32(r0, c255));
            vst1q_f32(p1, vdivq_f32(r1, c255));
            vst1q_f32(p2, vdivq_f32(r2, c255));
            vst1q_f32(p3, vdivq_f32(r3, c255));
        }
    }
    for (; i < pixel_count; ++i) {
        float* ptr = rgba_f32 + i * 4;
        const float32x4_t v = vld1q_f32(ptr);
        const float32x4_t ge0 = vbslq_f32(vcltq_f32(v, zero), zero, v);
        const float32x4_t clamped = vbslq_f32(vcgtq_f32(ge0, one), one, ge0);
        const float32x4_t rounded = vrndnq_f32(vmulq_f32(clamped, c255));
        const uint32x4_t nonfinite = vceqq_u32(
            vandq_u32(vreinterpretq_u32_f32(rounded), exp_mask),
            exp_mask);
        if (vmaxvq_u32(nonfinite) == 0u) {
            vst1q_f32(ptr, unorm255_f32x4_neon(rounded));
        } else {
            vst1q_f32(ptr, vdivq_f32(rounded, c255));
        }
    }
#elif defined(FUTUREOX_PIXEL_X86_64)
    const uint64_t features = futureox_cpu_features();
    if ((features &
         (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_SSE41 | FUTUREOX_CPU_X86_FMA)) ==
        (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_SSE41 | FUTUREOX_CPU_X86_FMA)) {
        quantize_rgba8_avx2_fma(rgba_f32, pixel_count);
        return;
    }
    if ((features &
         (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_SSE41)) ==
        (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_SSE41)) {
        quantize_rgba8_avx2(rgba_f32, pixel_count);
        return;
    }
    for (size_t i = 0; i < pixel_count; ++i) {
        float* ptr = rgba_f32 + i * 4;
        for (int c = 0; c < 4; ++c) {
            const float cv = clamp_unit_preserve_nan(ptr[c]);
            ptr[c] = isnan(cv) ? cv : (round_ties_even_255(cv * 255.0f) / 255.0f);
        }
    }
#else
    for (size_t i = 0; i < pixel_count; ++i) {
        float* ptr = rgba_f32 + i * 4;
        for (int c = 0; c < 4; ++c) {
            const float cv = clamp_unit_preserve_nan(ptr[c]);
            ptr[c] = isnan(cv) ? cv : (round_ties_even_255(cv * 255.0f) / 255.0f);
        }
    }
#endif
}

extern "C" void futureox_cpp_simd_premul_f32_to_rgba8(
    const float* src_f32x4,
    uint8_t* dst_rgba8,
    size_t pixel_count
) {
    if (src_f32x4 == nullptr || dst_rgba8 == nullptr || pixel_count == 0) {
        return;
    }
    size_t i = 0;
#if defined(FUTUREOX_PIXEL_NEON)
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    const float32x4_t c255 = vdupq_n_f32(255.0f);
    const float32x4_t half = vdupq_n_f32(0.5f);
    for (; i + 4 <= pixel_count; i += 4) {
        const float* sp = src_f32x4 + i * 4;
        uint8_t* dp = dst_rgba8 + i * 4;
        // De-interleave 4 RGBA pixels into planar R, G, B, A vectors.
        const float32x4x4_t rgba = vld4q_f32(sp);
        const float32x4_t a = rgba.val[3];

        // Fast lane 1: all 4 pixels are fully opaque (`a == 1.0f`).
        const uint32x4_t all_opaque = vceqq_f32(a, one);
        if (vminvq_u32(all_opaque) != 0u) {
            uint8x8_t out_channels[3];
            for (int c = 0; c < 3; ++c) {
                const float32x4_t ch = rgba.val[c];
                const uint32x4_t gt0 = vcgtq_f32(ch, zero);
                const float32x4_t pos = vreinterpretq_f32_u32(
                    vandq_u32(vreinterpretq_u32_f32(ch), gt0)
                );
                const float32x4_t clamped =
                    vbslq_f32(vcgtq_f32(pos, one), one, pos);
                const float32x4_t scaled = vmulq_f32(clamped, c255);
                const uint32x4_t ge_half = vcgeq_f32(scaled, half);
                const uint32x4_t u32 = vandq_u32(
                    vcvtq_u32_f32(vaddq_f32(scaled, half)),
                    ge_half
                );
                const uint16x4_t u16 = vmovn_u32(u32);
                out_channels[c] = vmovn_u16(vcombine_u16(u16, u16));
            }
            neon_store_rgba4(
                dp,
                out_channels[0],
                out_channels[1],
                out_channels[2],
                vdup_n_u8(255u));
            continue;
        }

        // Fast lane 2: all 4 pixels quantize to alpha == 0 (`!(a > 0 && a*255 >= 0.5)`).
        const uint32x4_t a_gt0 = vcgtq_f32(a, zero);
        const float32x4_t a_pos = vreinterpretq_f32_u32(
            vandq_u32(vreinterpretq_u32_f32(a), a_gt0)
        );
        const float32x4_t a_clamped =
            vbslq_f32(vcgtq_f32(a_pos, one), one, a_pos);
        const float32x4_t a_scaled = vmulq_f32(a_clamped, c255);
        const uint32x4_t a_nonzero = vcgeq_f32(a_scaled, half);
        if (vmaxvq_u32(a_nonzero) == 0u) {
            vst1q_u8(dp, vdupq_n_u8(0u));
            continue;
        }

        // General translucent path: quantize all 4 lanes in parallel using exact
        // IEEE-754 division (no reciprocal approximation) and the same
        // round-half-up guard as `quantize_unit_scalar`. Lanes whose alpha
        // quantizes to zero are masked off after division by a safe divisor.
        const uint32x4_t alpha_u32 = vandq_u32(
            vcvtq_u32_f32(vaddq_f32(a_scaled, half)),
            a_nonzero
        );
        const float32x4_t denom = vbslq_f32(a_nonzero, a, one);
        uint8x8_t out_channels[3];
        for (int c = 0; c < 3; ++c) {
            const float32x4_t ratio = vdivq_f32(rgba.val[c], denom);
            const uint32x4_t gt0 = vcgtq_f32(ratio, zero);
            const float32x4_t pos = vreinterpretq_f32_u32(
                vandq_u32(vreinterpretq_u32_f32(ratio), gt0)
            );
            const float32x4_t clamped =
                vbslq_f32(vcgtq_f32(pos, one), one, pos);
            const float32x4_t scaled = vmulq_f32(clamped, c255);
            const uint32x4_t ge_half = vcgeq_f32(scaled, half);
            const uint32x4_t u32 = vandq_u32(
                vcvtq_u32_f32(vaddq_f32(scaled, half)),
                vandq_u32(ge_half, a_nonzero)
            );
            const uint16x4_t u16 = vmovn_u32(u32);
            out_channels[c] = vmovn_u16(vcombine_u16(u16, u16));
        }
        const uint16x4_t a16 = vmovn_u32(alpha_u32);
        neon_store_rgba4(
            dp,
            out_channels[0],
            out_channels[1],
            out_channels[2],
            vmovn_u16(vcombine_u16(a16, a16)));
    }
#elif defined(FUTUREOX_PIXEL_X86_64)
    const __m128 zero = _mm_setzero_ps();
    const __m128 one = _mm_set1_ps(1.0f);
    const __m128 c255 = _mm_set1_ps(255.0f);
    const __m128 half = _mm_set1_ps(0.5f);
    for (; i + 4 <= pixel_count; i += 4) {
        const float* sp = src_f32x4 + i * 4;
        uint8_t* dp = dst_rgba8 + i * 4;
        __m128 r = _mm_loadu_ps(sp + 0);
        __m128 g = _mm_loadu_ps(sp + 4);
        __m128 b = _mm_loadu_ps(sp + 8);
        __m128 a = _mm_loadu_ps(sp + 12);
        _MM_TRANSPOSE4_PS(r, g, b, a);
        auto quantize_opaque = [&](__m128 v) -> __m128i {
            const __m128 gt0 = _mm_cmpgt_ps(v, zero);
            const __m128 pos = _mm_and_ps(v, gt0);
            const __m128 clamped = x86_select_ps(_mm_cmpgt_ps(pos, one), one, pos);
            const __m128 scaled = _mm_mul_ps(clamped, c255);
            const __m128 ge_half = _mm_cmpge_ps(scaled, half);
            return _mm_and_si128(
                _mm_cvttps_epi32(_mm_add_ps(scaled, half)),
                _mm_castps_si128(ge_half));
        };
        if (_mm_movemask_ps(_mm_cmpeq_ps(a, one)) == 0xF) {
            const __m128i rb = pack4_u32_to_low_bytes(quantize_opaque(r));
            const __m128i gb = pack4_u32_to_low_bytes(quantize_opaque(g));
            const __m128i bb = pack4_u32_to_low_bytes(quantize_opaque(b));
            const __m128i rg = _mm_unpacklo_epi8(rb, gb);
            const __m128i ba = _mm_unpacklo_epi8(bb, _mm_set1_epi8(-1));
            _mm_storeu_si128(
                reinterpret_cast<__m128i*>(dp),
                _mm_unpacklo_epi16(rg, ba));
            continue;
        }
        const __m128 a_gt0 = _mm_cmpgt_ps(a, zero);
        const __m128 a_pos = _mm_and_ps(a, a_gt0);
        const __m128 a_clamped = x86_select_ps(_mm_cmpgt_ps(a_pos, one), one, a_pos);
        const __m128 a_scaled = _mm_mul_ps(a_clamped, c255);
        const __m128 a_nonzero_ps = _mm_cmpge_ps(a_scaled, half);
        if (_mm_movemask_ps(a_nonzero_ps) == 0) {
            _mm_storeu_si128(reinterpret_cast<__m128i*>(dp), _mm_setzero_si128());
            continue;
        }
        const __m128i a_nonzero = _mm_castps_si128(a_nonzero_ps);
        const __m128i alpha_i = _mm_and_si128(
            _mm_cvttps_epi32(_mm_add_ps(a_scaled, half)),
            a_nonzero);
        const __m128 denom = x86_select_ps(a_nonzero_ps, a, one);
        auto quantize = [&](__m128 v) -> __m128i {
            const __m128 gt0 = _mm_cmpgt_ps(v, zero);
            const __m128 pos = _mm_and_ps(v, gt0);
            const __m128 clamped = x86_select_ps(_mm_cmpgt_ps(pos, one), one, pos);
            const __m128 scaled = _mm_mul_ps(clamped, c255);
            const __m128 ge_half = _mm_cmpge_ps(scaled, half);
            return _mm_and_si128(
                _mm_and_si128(_mm_cvttps_epi32(_mm_add_ps(scaled, half)), a_nonzero),
                _mm_castps_si128(ge_half));
        };
        const __m128i rq = quantize(_mm_div_ps(r, denom));
        const __m128i gq = quantize(_mm_div_ps(g, denom));
        const __m128i bq = quantize(_mm_div_ps(b, denom));
        const __m128i rb = pack4_u32_to_low_bytes(rq);
        const __m128i gb = pack4_u32_to_low_bytes(gq);
        const __m128i bb = pack4_u32_to_low_bytes(bq);
        const __m128i ab = pack4_u32_to_low_bytes(alpha_i);
        const __m128i rg = _mm_unpacklo_epi8(rb, gb);
        const __m128i ba = _mm_unpacklo_epi8(bb, ab);
        _mm_storeu_si128(
            reinterpret_cast<__m128i*>(dp),
            _mm_unpacklo_epi16(rg, ba));
    }
#endif
    for (; i < pixel_count; ++i) {
        premul_pixel_to_rgba8_scalar(src_f32x4 + i * 4, dst_rgba8 + i * 4);
    }
}

extern "C" void futureox_cpp_simd_rgba8_to_premul_f32(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
) {
    if (src_rgba8 == nullptr || dst_f32x4 == nullptr || pixel_count == 0) {
        return;
    }
    size_t i = 0;
#if defined(FUTUREOX_PIXEL_NEON)
    auto unorm = [&](uint32x4_t u32) -> float32x4_t {
        return unorm255_f32x4_neon(vcvtq_f32_u32(u32));
    };
    // `vld4_u8` de-interleaves 8 RGBA pixels at once. The compensated multiply
    // is bit-identical to IEEE division for every byte value 0..=255.
    for (; i + 8 <= pixel_count; i += 8) {
        const uint8x8x4_t bytes = vld4_u8(src_rgba8 + i * 4);
        uint16x8_t r16 = vmovl_u8(bytes.val[0]);
        uint16x8_t g16 = vmovl_u8(bytes.val[1]);
        uint16x8_t b16 = vmovl_u8(bytes.val[2]);
        uint16x8_t a16 = vmovl_u8(bytes.val[3]);
        {
            const float32x4_t a = unorm(vmovl_u16(vget_low_u16(a16)));
            const float32x4_t r = vmulq_f32(unorm(vmovl_u16(vget_low_u16(r16))), a);
            const float32x4_t g = vmulq_f32(unorm(vmovl_u16(vget_low_u16(g16))), a);
            const float32x4_t b = vmulq_f32(unorm(vmovl_u16(vget_low_u16(b16))), a);
            const float32x4x4_t out = {r, g, b, a};
            vst4q_f32(dst_f32x4 + i * 4, out);
        }
        {
            const float32x4_t a = unorm(vmovl_u16(vget_high_u16(a16)));
            const float32x4_t r = vmulq_f32(unorm(vmovl_u16(vget_high_u16(r16))), a);
            const float32x4_t g = vmulq_f32(unorm(vmovl_u16(vget_high_u16(g16))), a);
            const float32x4_t b = vmulq_f32(unorm(vmovl_u16(vget_high_u16(b16))), a);
            const float32x4x4_t out = {r, g, b, a};
            vst4q_f32(dst_f32x4 + (i + 4) * 4, out);
        }
    }
#elif defined(FUTUREOX_PIXEL_X86_64)
    const uint64_t x86_features = futureox_cpu_features();
    if (pixel_count >= 8 &&
        (x86_features &
         (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_SSSE3 | FUTUREOX_CPU_X86_FMA)) ==
        (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_SSSE3 | FUTUREOX_CPU_X86_FMA)) {
        rgba8_to_premul_f32_avx2_fma(src_rgba8, dst_f32x4, pixel_count);
        return;
    }
    if (pixel_count >= 8 &&
        (x86_features &
         (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_SSSE3)) ==
        (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_SSSE3)) {
        rgba8_to_premul_f32_avx2(src_rgba8, dst_f32x4, pixel_count);
        return;
    }
    if (pixel_count >= 4 && (x86_features & FUTUREOX_CPU_X86_SSSE3) != 0u) {
        rgba8_to_premul_f32_ssse3(src_rgba8, dst_f32x4, pixel_count);
        return;
    }
#endif
    for (; i < pixel_count; ++i) {
        const uint8_t* s = src_rgba8 + i * 4;
        float* d = dst_f32x4 + i * 4;
        // The branch-free general formula matches both special cases bit-for-bit:
        // alpha=0 yields `(c/255)*+0 = +0`, and alpha=255 yields `(c/255)*1`.
        const float a = static_cast<float>(s[3]) / 255.0f;
        d[0] = (static_cast<float>(s[0]) / 255.0f) * a;
        d[1] = (static_cast<float>(s[1]) / 255.0f) * a;
        d[2] = (static_cast<float>(s[2]) / 255.0f) * a;
        d[3] = a;
    }
}

extern "C" void futureox_cpp_simd_composite_over_normal_f32x4(
    float* dst_f32x4,
    const float* src_f32x4,
    size_t pixel_count
) {
    if (dst_f32x4 == nullptr || src_f32x4 == nullptr || pixel_count == 0) {
        return;
    }
#if defined(FUTUREOX_PIXEL_NEON)
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        const float32x4x4_t s = vld4q_f32(src_f32x4 + i * 4);
        if (vminvq_u32(vcleq_f32(s.val[3], zero)) != 0u) {
            continue;
        }
        if (vminvq_u32(vceqq_f32(s.val[3], one)) != 0u) {
            vst4q_f32(dst_f32x4 + i * 4, s);
            continue;
        }
        const float32x4x4_t d = vld4q_f32(dst_f32x4 + i * 4);
        const uint32x4_t copy = vorrq_u32(
            vceqq_f32(s.val[3], one),
            vcleq_f32(d.val[3], zero));
        float32x4x4_t out;
        composite_over_normal_neon4(s, d, out, zero, one, copy);
        vst4q_f32(dst_f32x4 + i * 4, out);
    }
    for (; i < pixel_count; ++i) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float sa = sp[3];
        if (sa <= 0.0f) {
            continue;
        }
        if (sa == 1.0f || dp[3] <= 0.0f) {
            vst1q_f32(dp, vld1q_f32(sp));
            continue;
        }
        const float32x4_t s = vld1q_f32(sp);
        const float32x4_t d = vld1q_f32(dp);
        const float32x4_t inv = vdupq_n_f32(1.0f - sa);
        // Separate vmulq_f32 + vaddq_f32 (never vfmaq_f32) matches Rust IEEE-754 rounding.
        vst1q_f32(dp, vaddq_f32(s, vmulq_f32(d, inv)));
    }
#elif defined(FUTUREOX_PIXEL_X86_64)
    const __m128 zero = _mm_setzero_ps();
    const __m128 one = _mm_set1_ps(1.0f);
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        __m128 sr = _mm_loadu_ps(sp), sg = _mm_loadu_ps(sp + 4), sb = _mm_loadu_ps(sp + 8), sa = _mm_loadu_ps(sp + 12);
        _MM_TRANSPOSE4_PS(sr, sg, sb, sa);
        if (_mm_movemask_ps(_mm_cmple_ps(sa, zero)) == 0xF) {
            continue;
        }
        if (_mm_movemask_ps(_mm_cmpeq_ps(sa, one)) == 0xF) {
            memcpy(dp, sp, 16 * sizeof(float));
            continue;
        }
        __m128 dr = _mm_loadu_ps(dp), dg = _mm_loadu_ps(dp + 4), db = _mm_loadu_ps(dp + 8), da = _mm_loadu_ps(dp + 12);
        _MM_TRANSPOSE4_PS(dr, dg, db, da);
        const __m128 skip = _mm_cmple_ps(sa, zero);
        const __m128 copy = _mm_or_ps(_mm_cmpeq_ps(sa, one), _mm_cmple_ps(da, zero));
        const __m128 inv = _mm_sub_ps(one, sa);
        __m128 orr = x86_select_ps(skip, dr, x86_select_ps(copy, sr, _mm_add_ps(sr, _mm_mul_ps(dr, inv))));
        __m128 og = x86_select_ps(skip, dg, x86_select_ps(copy, sg, _mm_add_ps(sg, _mm_mul_ps(dg, inv))));
        __m128 ob = x86_select_ps(skip, db, x86_select_ps(copy, sb, _mm_add_ps(sb, _mm_mul_ps(db, inv))));
        __m128 oa = x86_select_ps(skip, da, x86_select_ps(copy, sa, _mm_add_ps(sa, _mm_mul_ps(da, inv))));
        _MM_TRANSPOSE4_PS(orr, og, ob, oa);
        _mm_storeu_ps(dp, orr); _mm_storeu_ps(dp + 4, og); _mm_storeu_ps(dp + 8, ob); _mm_storeu_ps(dp + 12, oa);
    }
    for (; i < pixel_count; ++i) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float sa = sp[3];
        if (sa <= 0.0f) {
            continue;
        }
        if (sa == 1.0f || dp[3] <= 0.0f) {
            _mm_storeu_ps(dp, _mm_loadu_ps(sp));
            continue;
        }
        const __m128 s = _mm_loadu_ps(sp);
        const __m128 d = _mm_loadu_ps(dp);
        const __m128 inv = _mm_set1_ps(1.0f - sa);
        _mm_storeu_ps(dp, _mm_add_ps(s, _mm_mul_ps(d, inv)));
    }
#else
    for (size_t i = 0; i < pixel_count; ++i) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float sa = sp[3];
        if (sa <= 0.0f) {
            continue;
        }
        if (sa == 1.0f || dp[3] <= 0.0f) {
            memcpy(dp, sp, 4 * sizeof(float));
            continue;
        }
        const float inv = 1.0f - sa;
        dp[0] = sp[0] + dp[0] * inv;
        dp[1] = sp[1] + dp[1] * inv;
        dp[2] = sp[2] + dp[2] * inv;
        dp[3] = sp[3] + dp[3] * inv;
    }
#endif
}

extern "C" void futureox_cpp_simd_composite_over_normal_opacity_f32x4(
    float* dst_f32x4,
    const float* src_f32x4,
    size_t pixel_count,
    float opacity
) {
    if (dst_f32x4 == nullptr || src_f32x4 == nullptr || pixel_count == 0) {
        return;
    }
#if defined(FUTUREOX_PIXEL_NEON)
    const float32x4_t op_v = vdupq_n_f32(opacity);
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        const float32x4x4_t raw = vld4q_f32(src_f32x4 + i * 4);
        float32x4x4_t s;
        for (int c = 0; c < 4; ++c) {
            s.val[c] = vmulq_f32(raw.val[c], op_v);
        }
        if (vminvq_u32(vcleq_f32(s.val[3], zero)) != 0u) {
            continue;
        }
        const float32x4x4_t d = vld4q_f32(dst_f32x4 + i * 4);
        float32x4x4_t out;
        composite_over_normal_neon4(s, d, out, zero, one, vcleq_f32(d.val[3], zero));
        vst4q_f32(dst_f32x4 + i * 4, out);
    }
    for (; i < pixel_count; ++i) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float32x4_t s = vmulq_f32(vld1q_f32(sp), op_v);
        const float sa = vgetq_lane_f32(s, 3);
        if (sa <= 0.0f) {
            continue;
        }
        if (dp[3] <= 0.0f) {
            vst1q_f32(dp, s);
            continue;
        }
        const float32x4_t d = vld1q_f32(dp);
        const float32x4_t inv = vdupq_n_f32(1.0f - sa);
        vst1q_f32(dp, vaddq_f32(s, vmulq_f32(d, inv)));
    }
#elif defined(FUTUREOX_PIXEL_X86_64)
    const __m128 op_v = _mm_set1_ps(opacity);
    const __m128 zero = _mm_setzero_ps();
    const __m128 one = _mm_set1_ps(1.0f);
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        __m128 sr = _mm_mul_ps(_mm_loadu_ps(sp), op_v), sg = _mm_mul_ps(_mm_loadu_ps(sp + 4), op_v);
        __m128 sb = _mm_mul_ps(_mm_loadu_ps(sp + 8), op_v), sa = _mm_mul_ps(_mm_loadu_ps(sp + 12), op_v);
        _MM_TRANSPOSE4_PS(sr, sg, sb, sa);
        if (_mm_movemask_ps(_mm_cmple_ps(sa, zero)) == 0xF) {
            continue;
        }
        __m128 dr = _mm_loadu_ps(dp), dg = _mm_loadu_ps(dp + 4), db = _mm_loadu_ps(dp + 8), da = _mm_loadu_ps(dp + 12);
        _MM_TRANSPOSE4_PS(dr, dg, db, da);
        const __m128 skip = _mm_cmple_ps(sa, zero);
        const __m128 copy = _mm_cmple_ps(da, zero);
        const __m128 inv = _mm_sub_ps(one, sa);
        __m128 orr = x86_select_ps(skip, dr, x86_select_ps(copy, sr, _mm_add_ps(sr, _mm_mul_ps(dr, inv))));
        __m128 og = x86_select_ps(skip, dg, x86_select_ps(copy, sg, _mm_add_ps(sg, _mm_mul_ps(dg, inv))));
        __m128 ob = x86_select_ps(skip, db, x86_select_ps(copy, sb, _mm_add_ps(sb, _mm_mul_ps(db, inv))));
        __m128 oa = x86_select_ps(skip, da, x86_select_ps(copy, sa, _mm_add_ps(sa, _mm_mul_ps(da, inv))));
        _MM_TRANSPOSE4_PS(orr, og, ob, oa);
        _mm_storeu_ps(dp, orr); _mm_storeu_ps(dp + 4, og); _mm_storeu_ps(dp + 8, ob); _mm_storeu_ps(dp + 12, oa);
    }
    for (; i < pixel_count; ++i) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const __m128 s = _mm_mul_ps(_mm_loadu_ps(sp), op_v);
        const float sa = sp[3] * opacity;
        if (sa <= 0.0f) {
            continue;
        }
        if (dp[3] <= 0.0f) {
            _mm_storeu_ps(dp, s);
            continue;
        }
        const __m128 d = _mm_loadu_ps(dp);
        const __m128 inv = _mm_set1_ps(1.0f - sa);
        _mm_storeu_ps(dp, _mm_add_ps(s, _mm_mul_ps(d, inv)));
    }
#else
    for (size_t i = 0; i < pixel_count; ++i) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float s0 = sp[0] * opacity;
        const float s1 = sp[1] * opacity;
        const float s2 = sp[2] * opacity;
        const float sa = sp[3] * opacity;
        if (sa <= 0.0f) {
            continue;
        }
        if (dp[3] <= 0.0f) {
            dp[0] = s0;
            dp[1] = s1;
            dp[2] = s2;
            dp[3] = sa;
            continue;
        }
        const float inv = 1.0f - sa;
        dp[0] = s0 + dp[0] * inv;
        dp[1] = s1 + dp[1] * inv;
        dp[2] = s2 + dp[2] * inv;
        dp[3] = sa + dp[3] * inv;
    }
#endif
}

extern "C" void futureox_cpp_simd_composite_over_normal_masked_f32x4(
    float* dst_f32x4,
    const float* src_f32x4,
    const float* masks_f32,
    size_t pixel_count,
    float opacity
) {
    if (dst_f32x4 == nullptr || src_f32x4 == nullptr || masks_f32 == nullptr || pixel_count == 0) {
        return;
    }
#if defined(FUTUREOX_PIXEL_NEON)
    const float32x4_t op_v = vdupq_n_f32(opacity);
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        const float32x4_t alpha = vmulq_f32(op_v, vld1q_f32(masks_f32 + i));
        const float32x4x4_t raw = vld4q_f32(src_f32x4 + i * 4);
        float32x4x4_t s;
        for (int c = 0; c < 4; ++c) {
            s.val[c] = vmulq_f32(raw.val[c], alpha);
        }
        if (vminvq_u32(vcleq_f32(s.val[3], zero)) != 0u) {
            continue;
        }
        const float32x4x4_t d = vld4q_f32(dst_f32x4 + i * 4);
        float32x4x4_t out;
        composite_over_normal_neon4(s, d, out, zero, one, vcleq_f32(d.val[3], zero));
        vst4q_f32(dst_f32x4 + i * 4, out);
    }
    for (; i < pixel_count; ++i) {
        const float alpha = opacity * masks_f32[i];
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float32x4_t s = vmulq_n_f32(vld1q_f32(sp), alpha);
        const float sa = vgetq_lane_f32(s, 3);
        if (sa <= 0.0f) {
            continue;
        }
        if (dp[3] <= 0.0f) {
            vst1q_f32(dp, s);
            continue;
        }
        const float32x4_t d = vld1q_f32(dp);
        const float32x4_t inv = vdupq_n_f32(1.0f - sa);
        vst1q_f32(dp, vaddq_f32(s, vmulq_f32(d, inv)));
    }
#elif defined(FUTUREOX_PIXEL_X86_64)
    const __m128 op_v = _mm_set1_ps(opacity);
    const __m128 zero = _mm_setzero_ps();
    const __m128 one = _mm_set1_ps(1.0f);
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const __m128 alpha = _mm_mul_ps(op_v, _mm_loadu_ps(masks_f32 + i));
        __m128 sr = _mm_loadu_ps(sp), sg = _mm_loadu_ps(sp + 4), sb = _mm_loadu_ps(sp + 8), sa = _mm_loadu_ps(sp + 12);
        _MM_TRANSPOSE4_PS(sr, sg, sb, sa);
        sr = _mm_mul_ps(sr, alpha); sg = _mm_mul_ps(sg, alpha);
        sb = _mm_mul_ps(sb, alpha); sa = _mm_mul_ps(sa, alpha);
        if (_mm_movemask_ps(_mm_cmple_ps(sa, zero)) == 0xF) {
            continue;
        }
        __m128 dr = _mm_loadu_ps(dp), dg = _mm_loadu_ps(dp + 4), db = _mm_loadu_ps(dp + 8), da = _mm_loadu_ps(dp + 12);
        _MM_TRANSPOSE4_PS(dr, dg, db, da);
        const __m128 skip = _mm_cmple_ps(sa, zero);
        const __m128 copy = _mm_cmple_ps(da, zero);
        const __m128 inv = _mm_sub_ps(one, sa);
        __m128 orr = x86_select_ps(skip, dr, x86_select_ps(copy, sr, _mm_add_ps(sr, _mm_mul_ps(dr, inv))));
        __m128 og = x86_select_ps(skip, dg, x86_select_ps(copy, sg, _mm_add_ps(sg, _mm_mul_ps(dg, inv))));
        __m128 ob = x86_select_ps(skip, db, x86_select_ps(copy, sb, _mm_add_ps(sb, _mm_mul_ps(db, inv))));
        __m128 oa = x86_select_ps(skip, da, x86_select_ps(copy, sa, _mm_add_ps(sa, _mm_mul_ps(da, inv))));
        _MM_TRANSPOSE4_PS(orr, og, ob, oa);
        _mm_storeu_ps(dp, orr); _mm_storeu_ps(dp + 4, og); _mm_storeu_ps(dp + 8, ob); _mm_storeu_ps(dp + 12, oa);
    }
    for (; i < pixel_count; ++i) {
        const float alpha = opacity * masks_f32[i];
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const __m128 s = _mm_mul_ps(_mm_loadu_ps(sp), _mm_set1_ps(alpha));
        const float sa = sp[3] * alpha;
        if (sa <= 0.0f) {
            continue;
        }
        if (dp[3] <= 0.0f) {
            _mm_storeu_ps(dp, s);
            continue;
        }
        const __m128 d = _mm_loadu_ps(dp);
        const __m128 inv = _mm_set1_ps(1.0f - sa);
        _mm_storeu_ps(dp, _mm_add_ps(s, _mm_mul_ps(d, inv)));
    }
#else
    for (size_t i = 0; i < pixel_count; ++i) {
        const float alpha = opacity * masks_f32[i];
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float s0 = sp[0] * alpha;
        const float s1 = sp[1] * alpha;
        const float s2 = sp[2] * alpha;
        const float sa = sp[3] * alpha;
        if (sa <= 0.0f) {
            continue;
        }
        if (dp[3] <= 0.0f) {
            dp[0] = s0;
            dp[1] = s1;
            dp[2] = s2;
            dp[3] = sa;
            continue;
        }
        const float inv = 1.0f - sa;
        dp[0] = s0 + dp[0] * inv;
        dp[1] = s1 + dp[1] * inv;
        dp[2] = s2 + dp[2] * inv;
        dp[3] = sa + dp[3] * inv;
    }
#endif
}

extern "C" void futureox_cpp_simd_scale_f32x4(
    float* pixels_f32x4,
    size_t pixel_count,
    float factor
) {
    if (pixels_f32x4 == nullptr || pixel_count == 0) {
        return;
    }
#if defined(FUTUREOX_PIXEL_NEON)
    const float32x4_t f = vdupq_n_f32(factor);
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        float* p = pixels_f32x4 + i * 4;
        vst1q_f32(p + 0, vmulq_f32(vld1q_f32(p + 0), f));
        vst1q_f32(p + 4, vmulq_f32(vld1q_f32(p + 4), f));
        vst1q_f32(p + 8, vmulq_f32(vld1q_f32(p + 8), f));
        vst1q_f32(p + 12, vmulq_f32(vld1q_f32(p + 12), f));
    }
    for (; i < pixel_count; ++i) {
        float* p = pixels_f32x4 + i * 4;
        vst1q_f32(p, vmulq_f32(vld1q_f32(p), f));
    }
#elif defined(FUTUREOX_PIXEL_X86_64)
    if ((futureox_cpu_features() &
         (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_SSE41)) ==
        (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_SSE41)) {
        scale_f32x4_avx2(pixels_f32x4, pixel_count, factor);
        return;
    }
    const __m128 f = _mm_set1_ps(factor);
    for (size_t i = 0; i < pixel_count; ++i) {
        float* p = pixels_f32x4 + i * 4;
        _mm_storeu_ps(p, _mm_mul_ps(_mm_loadu_ps(p), f));
    }
#else
    for (size_t i = 0; i < pixel_count * 4; ++i) {
        pixels_f32x4[i] *= factor;
    }
#endif
}

extern "C" void futureox_cpp_simd_color_matrix_3x3_f32x4(
    float* pixels_f32x4,
    size_t pixel_count,
    const float m[9]
) {
    if (pixels_f32x4 == nullptr || m == nullptr || pixel_count == 0) {
        return;
    }
#if defined(FUTUREOX_PIXEL_NEON)
    // Column vectors `{m0c, m1c, m2c, 0}` compute all 3 output channels per
    // pixel with exact non-FMA left-to-right IEEE-754 order. Unrolling 4
    // pixels lets the core pair full-pixel loads/stores (`ldp`/`stp`) and
    // overlap the independent row chains; measured faster on Apple Silicon
    // than a `vld4q_f32`/`vst4q_f32` planar transpose (which spends more time
    // on de-interleave/interleave memory ops than it saves in arithmetic).
    alignas(16) const float c0_arr[4] = {m[0], m[3], m[6], 0.0f};
    alignas(16) const float c1_arr[4] = {m[1], m[4], m[7], 0.0f};
    alignas(16) const float c2_arr[4] = {m[2], m[5], m[8], 0.0f};
    const float32x4_t col0 = vld1q_f32(c0_arr);
    const float32x4_t col1 = vld1q_f32(c1_arr);
    const float32x4_t col2 = vld1q_f32(c2_arr);
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        float* p = pixels_f32x4 + i * 4;
        color_matrix_3x3_pixel_neon(p + 0, col0, col1, col2);
        color_matrix_3x3_pixel_neon(p + 4, col0, col1, col2);
        color_matrix_3x3_pixel_neon(p + 8, col0, col1, col2);
        color_matrix_3x3_pixel_neon(p + 12, col0, col1, col2);
    }
    for (; i < pixel_count; ++i) {
        color_matrix_3x3_pixel_scalar(pixels_f32x4 + i * 4, m);
    }
#elif defined(FUTUREOX_PIXEL_X86_64)
    const uint32_t x86_features = futureox_cpu_features();
    if (pixel_count >= 4 && (x86_features & FUTUREOX_CPU_X86_AVX512F) != 0u) {
        color_matrix_3x3_f32x4_avx512(pixels_f32x4, pixel_count, m);
        return;
    }
    if (pixel_count >= 2 && (x86_features & FUTUREOX_CPU_X86_AVX2) != 0u) {
        color_matrix_3x3_f32x4_avx2(pixels_f32x4, pixel_count, m);
        return;
    }
    const __m128 col0 = _mm_setr_ps(m[0], m[3], m[6], 0.0f);
    const __m128 col1 = _mm_setr_ps(m[1], m[4], m[7], 0.0f);
    const __m128 col2 = _mm_setr_ps(m[2], m[5], m[8], 0.0f);
    for (size_t i = 0; i < pixel_count; ++i) {
        float* p = pixels_f32x4 + i * 4;
        const float a = p[3];
        const __m128 r = _mm_set1_ps(p[0]);
        const __m128 g = _mm_set1_ps(p[1]);
        const __m128 b = _mm_set1_ps(p[2]);
        const __m128 rgb = _mm_add_ps(
            _mm_add_ps(_mm_mul_ps(col0, r), _mm_mul_ps(col1, g)),
            _mm_mul_ps(col2, b)
        );
        _mm_storeu_ps(p, rgb);
        p[3] = a;
    }
#else
    for (size_t i = 0; i < pixel_count; ++i) {
        color_matrix_3x3_pixel_scalar(pixels_f32x4 + i * 4, m);
    }
#endif
}

extern "C" void futureox_cpp_simd_color_matrix_3x4_f32x4(
    float* pixels_f32x4,
    size_t pixel_count,
    const float m[12]
) {
    if (pixels_f32x4 == nullptr || m == nullptr || pixel_count == 0) {
        return;
    }
#if defined(FUTUREOX_PIXEL_NEON)
    alignas(16) const float c0_arr[4] = {m[0], m[4], m[8], 0.0f};
    alignas(16) const float c1_arr[4] = {m[1], m[5], m[9], 0.0f};
    alignas(16) const float c2_arr[4] = {m[2], m[6], m[10], 0.0f};
    alignas(16) const float c3_arr[4] = {m[3], m[7], m[11], 0.0f};
    const float32x4_t col0 = vld1q_f32(c0_arr);
    const float32x4_t col1 = vld1q_f32(c1_arr);
    const float32x4_t col2 = vld1q_f32(c2_arr);
    const float32x4_t col3 = vld1q_f32(c3_arr);
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        float* p = pixels_f32x4 + i * 4;
        color_matrix_3x4_pixel_neon(p + 0, col0, col1, col2, col3);
        color_matrix_3x4_pixel_neon(p + 4, col0, col1, col2, col3);
        color_matrix_3x4_pixel_neon(p + 8, col0, col1, col2, col3);
        color_matrix_3x4_pixel_neon(p + 12, col0, col1, col2, col3);
    }
    for (; i < pixel_count; ++i) {
        color_matrix_3x4_pixel_scalar(pixels_f32x4 + i * 4, m);
    }
#elif defined(FUTUREOX_PIXEL_X86_64)
    const uint32_t x86_features = futureox_cpu_features();
    if (pixel_count >= 4 && (x86_features & FUTUREOX_CPU_X86_AVX512F) != 0u) {
        color_matrix_3x4_f32x4_avx512(pixels_f32x4, pixel_count, m);
        return;
    }
    if (pixel_count >= 2 && (x86_features & FUTUREOX_CPU_X86_AVX2) != 0u) {
        color_matrix_3x4_f32x4_avx2(pixels_f32x4, pixel_count, m);
        return;
    }
    const __m128 col0 = _mm_setr_ps(m[0], m[4], m[8], 0.0f);
    const __m128 col1 = _mm_setr_ps(m[1], m[5], m[9], 0.0f);
    const __m128 col2 = _mm_setr_ps(m[2], m[6], m[10], 0.0f);
    const __m128 col3 = _mm_setr_ps(m[3], m[7], m[11], 0.0f);
    for (size_t i = 0; i < pixel_count; ++i) {
        float* p = pixels_f32x4 + i * 4;
        const float a = p[3];
        if (a == 0.0f) {
            continue;
        }
        const __m128 r = _mm_set1_ps(p[0]);
        const __m128 g = _mm_set1_ps(p[1]);
        const __m128 b = _mm_set1_ps(p[2]);
        const __m128 av = _mm_set1_ps(a);
        const __m128 rgb = _mm_add_ps(
            _mm_add_ps(
                _mm_add_ps(_mm_mul_ps(col0, r), _mm_mul_ps(col1, g)),
                _mm_mul_ps(col2, b)),
            _mm_mul_ps(col3, av));
        _mm_storeu_ps(p, rgb);
        p[3] = a;
    }
#else
    for (size_t i = 0; i < pixel_count; ++i) {
        color_matrix_3x4_pixel_scalar(pixels_f32x4 + i * 4, m);
    }
#endif
}

namespace {

[[maybe_unused]] inline bool gradient_f32_is_finite(float v) noexcept {
    uint32_t bits = 0;
    memcpy(&bits, &v, sizeof(bits));
    return (bits & 0x7f800000u) != 0x7f800000u;
}

#if defined(FUTUREOX_PIXEL_X86_64)
constexpr float kGradientBlurX86Limit = 1.0e6f;

[[maybe_unused]] inline bool gradient_blur_x86_bounded(float v) noexcept {
    // False for NaN/infinity, so this also proves the vector path stays finite
    // (including the `b`-derived weights) for the bounded x86_64 kernel.
    return fabsf(v) <= kGradientBlurX86Limit;
}

[[maybe_unused]] inline bool gradient_blur_x86_scan_bounded(
    const float* a,
    const float* b,
    size_t float_count
) noexcept {
    for (size_t i = 0; i < float_count; ++i) {
        if (!gradient_blur_x86_bounded(a[i]) || !gradient_blur_x86_bounded(b[i])) {
            return false;
        }
    }
    return true;
}

[[maybe_unused]] inline bool gradient_blur_x86_bounds_ok(
    int32_t rect_x,
    int32_t rect_y,
    uint32_t width,
    uint32_t height,
    float origin_x,
    float origin_y,
    float a,
    float b,
    float c
) noexcept {
    if (!gradient_blur_x86_bounded(origin_x) ||
        !gradient_blur_x86_bounded(origin_y) ||
        !gradient_blur_x86_bounded(a) ||
        !gradient_blur_x86_bounded(b) ||
        !gradient_blur_x86_bounded(c)) {
        return false;
    }
    const int64_t x0 = rect_x;
    const int64_t y0 = rect_y;
    return x0 >= -1000000 && x0 + static_cast<int64_t>(width) <= 1000000 &&
        y0 >= -1000000 && y0 + static_cast<int64_t>(height) <= 1000000;
}

FUTUREOX_TARGET_FMA
int gradient_blur_composite_f32x4_x86(
    float* target,
    const float* blurred,
    size_t pixel_count,
    uint32_t width,
    uint32_t height,
    int32_t rect_x,
    int32_t rect_y,
    float origin_x,
    float origin_y,
    float field_a,
    float field_b,
    float field_c,
    float start_count,
    float end_count,
    int smooth
) noexcept {
    if (!gradient_blur_x86_bounds_ok(
            rect_x, rect_y, width, height, origin_x, origin_y,
            field_a, field_b, field_c) ||
        !gradient_blur_x86_bounded(start_count) ||
        !gradient_blur_x86_bounded(end_count) ||
        !gradient_blur_x86_scan_bounded(target, blurred, pixel_count * 4)) {
        return 0;
    }
    const float count_span = end_count - start_count;
    for (uint32_t row = 0; row < height; ++row) {
        const int32_t y = rect_y + static_cast<int32_t>(row);
        const float py = (static_cast<float>(y) + 0.5f) + origin_y;
        const float inner = fmaf(field_b, py, field_c);
        for (uint32_t col = 0; col < width; ++col) {
            const int32_t x = rect_x + static_cast<int32_t>(col);
            const float px = (static_cast<float>(x) + 0.5f) + origin_x;
            const float t = clamp_unit_preserve_nan(
                fmaf(field_a, px, inner));
            const float b = start_count + count_span * t;
            if (b < 1.0f) {
                continue;
            }
            const size_t index = static_cast<size_t>(row) * width + col;
            float* dst = target + index * 4;
            const float* br = blurred + index * 4;
            const float d = b - 1.0f;
            const float q = d * d + (d + d);
            const float w = smooth ? q + q : q;
            const float wb = w * w;
            const float ws = b * b;
            const float total = wb + ws;
            const __m128 sharp = _mm_loadu_ps(dst);
            const __m128 blur = _mm_loadu_ps(br);
            _mm_storeu_ps(dst, _mm_div_ps(
                _mm_add_ps(
                    _mm_mul_ps(_mm_set1_ps(wb), blur),
                    _mm_mul_ps(_mm_set1_ps(ws), sharp)),
                _mm_set1_ps(total)));
        }
    }
    return 1;
}

FUTUREOX_TARGET_FMA
int gradient_endpoint_mix_f32x4_x86(
    float* left,
    const float* right,
    size_t pixel_count,
    uint32_t width,
    uint32_t height,
    int32_t rect_x,
    int32_t rect_y,
    float origin_x,
    float origin_y,
    float field_a,
    float field_b,
    float field_c
) noexcept {
    if (!gradient_blur_x86_bounds_ok(
            rect_x, rect_y, width, height, origin_x, origin_y,
            field_a, field_b, field_c) ||
        !gradient_blur_x86_scan_bounded(left, right, pixel_count * 4)) {
        return 0;
    }
    for (uint32_t row = 0; row < height; ++row) {
        const int32_t y = rect_y + static_cast<int32_t>(row);
        const float py = (static_cast<float>(y) + 0.5f) + origin_y;
        const float inner = fmaf(field_b, py, field_c);
        for (uint32_t col = 0; col < width; ++col) {
            const int32_t x = rect_x + static_cast<int32_t>(col);
            const float px = (static_cast<float>(x) + 0.5f) + origin_x;
            const float t = clamp_unit_preserve_nan(
                fmaf(field_a, px, inner));
            const size_t index = static_cast<size_t>(row) * width + col;
            float* dst = left + index * 4;
            const float* src = right + index * 4;
            const __m128 l = _mm_loadu_ps(dst);
            const __m128 r = _mm_loadu_ps(src);
            const __m128 tv = _mm_set1_ps(t);
            _mm_storeu_ps(dst, _mm_add_ps(
                l, _mm_mul_ps(_mm_sub_ps(r, l), tv)));
        }
    }
    return 1;
}
#endif

} // namespace

extern "C" int futureox_cpp_simd_gradient_blur_composite_f32x4(
    float* target_f32x4,
    const float* blurred_f32x4,
    size_t pixel_count,
    uint32_t width,
    uint32_t height,
    int32_t rect_x,
    int32_t rect_y,
    float origin_x,
    float origin_y,
    float field_a,
    float field_b,
    float field_c,
    float start_count,
    float end_count,
    int smooth
) {
    if (target_f32x4 == nullptr || blurred_f32x4 == nullptr || pixel_count == 0 ||
        width == 0 || height == 0 ||
        static_cast<uint64_t>(width) * static_cast<uint64_t>(height) !=
            static_cast<uint64_t>(pixel_count) ||
        static_cast<int64_t>(rect_x) + static_cast<int64_t>(width) > INT32_MAX ||
        static_cast<int64_t>(rect_y) + static_cast<int64_t>(height) > INT32_MAX ||
        !gradient_f32_is_finite(origin_x) || !gradient_f32_is_finite(origin_y) ||
        !gradient_f32_is_finite(field_a) || !gradient_f32_is_finite(field_b) ||
        !gradient_f32_is_finite(field_c) ||
        !gradient_f32_is_finite(start_count) ||
        !gradient_f32_is_finite(end_count)) {
        return 0;
    }
#if defined(FUTUREOX_PIXEL_NEON)
    const float32x4_t one = vdupq_n_f32(1.0f);
    const float32x4_t half = vdupq_n_f32(0.5f);
    const float32x4_t origin_x_v = vdupq_n_f32(origin_x);
    const float32x4_t field_a_v = vdupq_n_f32(field_a);
    const float count_span = end_count - start_count;
    const float32x4_t start_count_v = vdupq_n_f32(start_count);
    const float32x4_t count_span_v = vdupq_n_f32(count_span);
    const uint32x4_t smooth_mask =
        vdupq_n_u32(smooth ? 0xffffffffu : 0u);
    alignas(16) const int32_t lane_offsets[4] = {0, 1, 2, 3};
    const int32x4_t lane_offsets_v = vld1q_s32(lane_offsets);
    size_t index = 0;
    for (uint32_t row = 0; row < height; ++row) {
        const int32_t y = rect_y + static_cast<int32_t>(row);
        const float py = (static_cast<float>(y) + 0.5f) + origin_y;
        const float inner_scalar = fmaf(field_b, py, field_c);
        const float32x4_t inner = vdupq_n_f32(inner_scalar);
        uint32_t col = 0;
        for (; col + 4 <= width; col += 4) {
            const int32x4_t xi = vaddq_s32(
                vdupq_n_s32(rect_x + static_cast<int32_t>(col)),
                lane_offsets_v);
            const float32x4_t px = vaddq_f32(
                vaddq_f32(vcvtq_f32_s32(xi), half), origin_x_v);
            const float32x4_t t = f32x4_clamp_unit_preserve_nan(
                vfmaq_f32(inner, field_a_v, px));
            const float32x4_t b = vaddq_f32(
                start_count_v, vmulq_f32(count_span_v, t));
            const uint32x4_t keep_sharp = vcltq_f32(b, one);
            if (vminvq_u32(keep_sharp) == 0xffffffffu) {
                index += 4;
                continue;
            }
            float* dst = target_f32x4 + index * 4;
            const float* br = blurred_f32x4 + index * 4;
            const float32x4x4_t sharp = vld4q_f32(dst);
            const float32x4x4_t blur = vld4q_f32(br);
            uint32x4_t bad = vdupq_n_u32(0u);
            for (int c = 0; c < 4; ++c) {
                bad = vorrq_u32(bad, f32x4_nonfinite_lanes(sharp.val[c]));
                bad = vorrq_u32(bad, f32x4_nonfinite_lanes(blur.val[c]));
            }
            if (vmaxvq_u32(bad) != 0u) {
                for (int lane = 0; lane < 4; ++lane) {
                    gradient_blur_composite_pixel_scalar(
                        dst + lane * 4,
                        br + lane * 4,
                        f32x4_lane(b, lane),
                        smooth);
                }
                index += 4;
                continue;
            }
            const float32x4_t d = vsubq_f32(b, one);
            const float32x4_t q = vaddq_f32(
                vmulq_f32(d, d), vaddq_f32(d, d));
            const float32x4_t w = vbslq_f32(
                smooth_mask, vaddq_f32(q, q), q);
            const float32x4_t wb = vmulq_f32(w, w);
            const float32x4_t ws = vmulq_f32(b, b);
            const float32x4_t total = vaddq_f32(wb, ws);
            float32x4_t out[4];
            for (int c = 0; c < 4; ++c) {
                out[c] = vbslq_f32(
                    keep_sharp,
                    sharp.val[c],
                    vdivq_f32(
                        vaddq_f32(
                            vmulq_f32(wb, blur.val[c]),
                            vmulq_f32(ws, sharp.val[c])),
                        total));
            }
            const float32x4x4_t packed = {out[0], out[1], out[2], out[3]};
            vst4q_f32(dst, packed);
            index += 4;
        }
        for (; col < width; ++col) {
            const int32_t x = rect_x + static_cast<int32_t>(col);
            const float px = (static_cast<float>(x) + 0.5f) + origin_x;
            const float t = clamp_unit_preserve_nan(
                fmaf(field_a, px, inner_scalar));
            const float b = start_count + count_span * t;
            gradient_blur_composite_pixel_scalar(
                target_f32x4 + index * 4,
                blurred_f32x4 + index * 4,
                b,
                smooth);
            ++index;
        }
    }
    return 1;
#elif defined(FUTUREOX_PIXEL_X86_64)
    if ((futureox_cpu_features() & FUTUREOX_CPU_X86_FMA) == 0u) {
        return 0;
    }
    return gradient_blur_composite_f32x4_x86(
        target_f32x4, blurred_f32x4, pixel_count, width, height,
        rect_x, rect_y, origin_x, origin_y,
        field_a, field_b, field_c, start_count, end_count, smooth);
#else
    return 0;
#endif
}

extern "C" int futureox_cpp_simd_gradient_endpoint_mix_f32x4(
    float* left_f32x4,
    const float* right_f32x4,
    size_t pixel_count,
    uint32_t width,
    uint32_t height,
    int32_t rect_x,
    int32_t rect_y,
    float origin_x,
    float origin_y,
    float field_a,
    float field_b,
    float field_c
) {
    if (left_f32x4 == nullptr || right_f32x4 == nullptr || pixel_count == 0 ||
        width == 0 || height == 0 ||
        static_cast<uint64_t>(width) * static_cast<uint64_t>(height) !=
            static_cast<uint64_t>(pixel_count) ||
        static_cast<int64_t>(rect_x) + static_cast<int64_t>(width) > INT32_MAX ||
        static_cast<int64_t>(rect_y) + static_cast<int64_t>(height) > INT32_MAX ||
        !gradient_f32_is_finite(origin_x) || !gradient_f32_is_finite(origin_y) ||
        !gradient_f32_is_finite(field_a) || !gradient_f32_is_finite(field_b) ||
        !gradient_f32_is_finite(field_c)) {
        return 0;
    }
#if defined(FUTUREOX_PIXEL_NEON)
    const float32x4_t half = vdupq_n_f32(0.5f);
    const float32x4_t origin_x_v = vdupq_n_f32(origin_x);
    const float32x4_t field_a_v = vdupq_n_f32(field_a);
    alignas(16) const int32_t lane_offsets[4] = {0, 1, 2, 3};
    const int32x4_t lane_offsets_v = vld1q_s32(lane_offsets);
    size_t index = 0;
    for (uint32_t row = 0; row < height; ++row) {
        const int32_t y = rect_y + static_cast<int32_t>(row);
        const float py = (static_cast<float>(y) + 0.5f) + origin_y;
        const float inner_scalar = fmaf(field_b, py, field_c);
        const float32x4_t inner = vdupq_n_f32(inner_scalar);
        uint32_t col = 0;
        for (; col + 4 <= width; col += 4) {
            const int32x4_t xi = vaddq_s32(
                vdupq_n_s32(rect_x + static_cast<int32_t>(col)),
                lane_offsets_v);
            const float32x4_t px = vaddq_f32(
                vaddq_f32(vcvtq_f32_s32(xi), half), origin_x_v);
            const float32x4_t t = f32x4_clamp_unit_preserve_nan(
                vfmaq_f32(inner, field_a_v, px));
            float* dst = left_f32x4 + index * 4;
            const float* src = right_f32x4 + index * 4;
            const float32x4x4_t left = vld4q_f32(dst);
            const float32x4x4_t right = vld4q_f32(src);
            uint32x4_t bad = vdupq_n_u32(0u);
            for (int c = 0; c < 4; ++c) {
                bad = vorrq_u32(bad, f32x4_nonfinite_lanes(left.val[c]));
                bad = vorrq_u32(bad, f32x4_nonfinite_lanes(right.val[c]));
            }
            if (vmaxvq_u32(bad) != 0u) {
                for (int lane = 0; lane < 4; ++lane) {
                    gradient_endpoint_pixel_scalar(
                        dst + lane * 4,
                        src + lane * 4,
                        f32x4_lane(t, lane));
                }
                index += 4;
                continue;
            }
            float32x4_t out[4];
            for (int c = 0; c < 4; ++c) {
                out[c] = vaddq_f32(
                    left.val[c],
                    vmulq_f32(
                        vsubq_f32(right.val[c], left.val[c]), t));
            }
            const float32x4x4_t packed = {out[0], out[1], out[2], out[3]};
            vst4q_f32(dst, packed);
            index += 4;
        }
        for (; col < width; ++col) {
            const int32_t x = rect_x + static_cast<int32_t>(col);
            const float px = (static_cast<float>(x) + 0.5f) + origin_x;
            const float t = clamp_unit_preserve_nan(
                fmaf(field_a, px, inner_scalar));
            gradient_endpoint_pixel_scalar(
                left_f32x4 + index * 4,
                right_f32x4 + index * 4,
                t);
            ++index;
        }
    }
    return 1;
#elif defined(FUTUREOX_PIXEL_X86_64)
    if ((futureox_cpu_features() & FUTUREOX_CPU_X86_FMA) == 0u) {
        return 0;
    }
    return gradient_endpoint_mix_f32x4_x86(
        left_f32x4, right_f32x4, pixel_count, width, height,
        rect_x, rect_y, origin_x, origin_y,
        field_a, field_b, field_c);
#else
    return 0;
#endif
}

// ---------------------------------------------------------------------------
// Source-over kernels for common non-Normal blend modes.
//
// Every formula mirrors the operand order of `design-foundation/src/pixel.rs`
// (`2. * b * s` is `(2 * b) * s`, `b + s - b * s` is `(b + s) - (b * s)`,
// etc.) and never contracts into FMA. The vector masks select between the
// same branch bodies the scalar reference uses. Min/max operands that are
// NaN, or equal values with different bit patterns (signed-zero ties, whose
// Rust result is target-dependent), mark the pixel group as unsafe. Unsafe
// pixel groups are left untouched and reported through `retry_flags`; the
// Rust wrapper recomputes them with the scalar `over_mode` oracle.
// ---------------------------------------------------------------------------

namespace {

enum FutureoxBlendMode : uint32_t {
    FUTUREOX_BLEND_MULTIPLY = 1,
    FUTUREOX_BLEND_SCREEN = 2,
    FUTUREOX_BLEND_OVERLAY = 3,
    FUTUREOX_BLEND_DARKEN = 4,
    FUTUREOX_BLEND_LIGHTEN = 5,
    FUTUREOX_BLEND_HARD_LIGHT = 6,
    FUTUREOX_BLEND_DIFFERENCE = 7,
    FUTUREOX_BLEND_EXCLUSION = 8,
    FUTUREOX_BLEND_LINEAR_BURN = 9,
    FUTUREOX_BLEND_LINEAR_DODGE = 10,
    FUTUREOX_BLEND_PLUS_LIGHTER = 11,
    FUTUREOX_BLEND_COLOR_DODGE = 12,
    FUTUREOX_BLEND_COLOR_BURN = 13,
    FUTUREOX_BLEND_SOFT_LIGHT = 14
};

inline bool futureox_blend_mode_known(uint32_t mode) noexcept {
    return mode >= FUTUREOX_BLEND_MULTIPLY && mode <= FUTUREOX_BLEND_SOFT_LIGHT;
}

inline bool blend_same_bits(float a, float b) noexcept {
    uint32_t ua = 0;
    uint32_t ub = 0;
    memcpy(&ua, &a, sizeof(ua));
    memcpy(&ub, &b, sizeof(ub));
    return ua == ub;
}

inline float blend_abs_bits(float v) noexcept {
    uint32_t u = 0;
    memcpy(&u, &v, sizeof(u));
    u &= 0x7fffffffu;
    float out = 0.0f;
    memcpy(&out, &u, sizeof(out));
    return out;
}

inline bool blend_is_finite(float v) noexcept {
    return v < INFINITY && v > -INFINITY;
}

inline float blend_min_checked(float a, float b, bool& retry) noexcept {
    if (!(a == a) || !(b == b) || (a == b && !blend_same_bits(a, b))) {
        retry = true;
    }
    return a < b ? a : b;
}

inline float blend_max_checked(float a, float b, bool& retry) noexcept {
    if (!(a == a) || !(b == b) || (a == b && !blend_same_bits(a, b))) {
        retry = true;
    }
    return a > b ? a : b;
}

inline void blend_scalar_rgb_of(const float* p, float out[3]) noexcept {
    const float a = p[3];
    if (a <= 1e-10f) {
        out[0] = 0.0f;
        out[1] = 0.0f;
        out[2] = 0.0f;
        return;
    }
    out[0] = p[0] / a;
    out[1] = p[1] / a;
    out[2] = p[2] / a;
}

inline float blend_scalar_channel(float b, float s, uint32_t mode, bool& retry) noexcept {
    switch (mode) {
    case FUTUREOX_BLEND_MULTIPLY:
        return b * s;
    case FUTUREOX_BLEND_SCREEN:
        return b + s - b * s;
    case FUTUREOX_BLEND_OVERLAY:
        if (b <= 0.5f) {
            return 2.0f * b * s;
        }
        return 1.0f - 2.0f * (1.0f - b) * (1.0f - s);
    case FUTUREOX_BLEND_DARKEN:
        return blend_min_checked(b, s, retry);
    case FUTUREOX_BLEND_LIGHTEN:
        return blend_max_checked(b, s, retry);
    case FUTUREOX_BLEND_COLOR_DODGE:
        if (b <= 0.0f) {
            return b;
        }
        if (s >= 1.0f) {
            return blend_max_checked(b, s, retry);
        }
        if (b > 1.0f) {
            return b / (1.0f - s);
        }
        return blend_min_checked(b / (1.0f - s), 1.0f, retry);
    case FUTUREOX_BLEND_COLOR_BURN:
        if (b >= 1.0f) {
            return b;
        }
        if (s <= 0.0f) {
            return blend_min_checked(b, 0.0f, retry);
        }
        if (b < 0.0f) {
            return 1.0f - (1.0f - b) / s;
        }
        return 1.0f - blend_min_checked((1.0f - b) / s, 1.0f, retry);
    case FUTUREOX_BLEND_HARD_LIGHT:
        if (s <= 0.5f) {
            return 2.0f * b * s;
        }
        return 1.0f - 2.0f * (1.0f - b) * (1.0f - s);
    case FUTUREOX_BLEND_SOFT_LIGHT: {
        if (b <= 0.0f || b >= 1.0f) {
            return b;
        }
        if (s <= 0.5f) {
            return b - (1.0f - 2.0f * s) * b * (1.0f - b);
        }
        const float d = b <= 0.25f
            ? ((16.0f * b - 12.0f) * b + 4.0f) * b
            : sqrtf(b);
        return b + (2.0f * s - 1.0f) * (d - b);
    }
    case FUTUREOX_BLEND_DIFFERENCE:
        return blend_abs_bits(b - s);
    case FUTUREOX_BLEND_EXCLUSION:
        return b + s - 2.0f * b * s;
    case FUTUREOX_BLEND_LINEAR_BURN:
        return blend_max_checked(
            b + s - 1.0f,
            blend_min_checked(blend_min_checked(b, s, retry), 0.0f, retry),
            retry
        );
    case FUTUREOX_BLEND_LINEAR_DODGE:
        if (b > 1.0f || s > 1.0f) {
            return b + s;
        }
        return blend_min_checked(b + s, 1.0f, retry);
    default:
        retry = true;
        return s;
    }
}

inline void blend_scalar_finite_check(const float d[4], bool& retry) noexcept {
    for (int c = 0; c < 4; ++c) {
        if (!blend_is_finite(d[c])) {
            retry = true;
        }
    }
}

// Apply `over_mode(*dst, src.opacity(alpha), mode)` to one pixel.
inline void blend_scalar_pixel(
    float* d,
    const float* src_raw,
    uint32_t mode,
    float alpha,
    bool& retry
) noexcept {
    // Win32 scalar expressions can carry extra precision through a binary32
    // overflow. Return extreme/invalid tails to Rust before modifying dst.
    if (!(fabsf(alpha) <= 65536.0f)) {
        retry = true;
        return;
    }
    for (int c = 0; c < 4; ++c) {
        if (!(fabsf(d[c]) <= 65536.0f && fabsf(src_raw[c]) <= 65536.0f)) {
            retry = true;
            return;
        }
    }
    float s[4];
    s[0] = src_raw[0] * alpha;
    s[1] = src_raw[1] * alpha;
    s[2] = src_raw[2] * alpha;
    s[3] = src_raw[3] * alpha;

    if (!(s[3] > 0.0f) || !blend_is_finite(s[3])) {
        return;
    }
    if (!(d[3] > 0.0f) || !blend_is_finite(d[3])) {
        d[0] = s[0];
        d[1] = s[1];
        d[2] = s[2];
        d[3] = s[3];
        blend_scalar_finite_check(d, retry);
        return;
    }
    if (mode == FUTUREOX_BLEND_PLUS_LIGHTER) {
        float out[4];
        for (int c = 0; c < 3; ++c) {
            const float sum = s[c] + d[c];
            if (s[c] > 1.0f || d[c] > 1.0f) {
                out[c] = sum;
            } else {
                out[c] = blend_min_checked(sum, 1.0f, retry);
            }
        }
        out[3] = blend_min_checked(s[3] + d[3], 1.0f, retry);
        d[0] = out[0];
        d[1] = out[1];
        d[2] = out[2];
        d[3] = out[3];
        blend_scalar_finite_check(d, retry);
        return;
    }

    float br[3];
    float sr[3];
    blend_scalar_rgb_of(d, br);
    blend_scalar_rgb_of(s, sr);
    float mixed[3];
    mixed[0] = blend_scalar_channel(br[0], sr[0], mode, retry);
    mixed[1] = blend_scalar_channel(br[1], sr[1], mode, retry);
    mixed[2] = blend_scalar_channel(br[2], sr[2], mode, retry);

    const float sa = s[3];
    const float da = d[3];
    const float inv_da = 1.0f - da;
    const float inv_sa = 1.0f - sa;
    const float sa_da = sa * da;
    float out[4];
    out[0] = (s[0] * inv_da + sa_da * mixed[0]) + d[0] * inv_sa;
    out[1] = (s[1] * inv_da + sa_da * mixed[1]) + d[1] * inv_sa;
    out[2] = (s[2] * inv_da + sa_da * mixed[2]) + d[2] * inv_sa;
    out[3] = sa + da * inv_sa;
    d[0] = out[0];
    d[1] = out[1];
    d[2] = out[2];
    d[3] = out[3];
    blend_scalar_finite_check(d, retry);
}

#if defined(FUTUREOX_PIXEL_NEON)
using blend_v4f = float32x4_t;
using blend_v4m = uint32x4_t;

static inline blend_v4f bv_splat(float v) noexcept { return vdupq_n_f32(v); }
static inline blend_v4f bv_load(const float* p) noexcept { return vld1q_f32(p); }
static inline blend_v4f bv_add(blend_v4f a, blend_v4f b) noexcept { return vaddq_f32(a, b); }
static inline blend_v4f bv_sub(blend_v4f a, blend_v4f b) noexcept { return vsubq_f32(a, b); }
static inline blend_v4f bv_mul(blend_v4f a, blend_v4f b) noexcept { return vmulq_f32(a, b); }
static inline blend_v4f bv_div(blend_v4f a, blend_v4f b) noexcept { return vdivq_f32(a, b); }
static inline blend_v4f bv_sqrt(blend_v4f v) noexcept { return vsqrtq_f32(v); }
static inline blend_v4f bv_abs(blend_v4f v) noexcept {
    return vreinterpretq_f32_u32(vandq_u32(vreinterpretq_u32_f32(v), vdupq_n_u32(0x7fffffffu)));
}
static inline blend_v4m bv_lt(blend_v4f a, blend_v4f b) noexcept { return vcltq_f32(a, b); }
static inline blend_v4m bv_le(blend_v4f a, blend_v4f b) noexcept { return vcleq_f32(a, b); }
static inline blend_v4m bv_gt(blend_v4f a, blend_v4f b) noexcept { return vcgtq_f32(a, b); }
static inline blend_v4m bv_eq(blend_v4f a, blend_v4f b) noexcept { return vceqq_f32(a, b); }
static inline blend_v4m bv_eq_bits(blend_v4f a, blend_v4f b) noexcept {
    return vceqq_u32(vreinterpretq_u32_f32(a), vreinterpretq_u32_f32(b));
}
static inline blend_v4m bv_false_mask() noexcept { return vdupq_n_u32(0u); }
static inline blend_v4m bv_and(blend_v4m a, blend_v4m b) noexcept { return vandq_u32(a, b); }
static inline blend_v4m bv_or(blend_v4m a, blend_v4m b) noexcept { return vorrq_u32(a, b); }
static inline blend_v4m bv_not(blend_v4m m) noexcept {
    return veorq_u32(m, vdupq_n_u32(0xffffffffu));
}
static inline blend_v4f bv_select(blend_v4m m, blend_v4f when_true, blend_v4f when_false) noexcept {
    return vbslq_f32(m, when_true, when_false);
}
static inline bool bv_any(blend_v4m m) noexcept {
    return vmaxvq_u32(m) != 0u;
}
static inline bool bv_all(blend_v4m m) noexcept {
    return vminvq_u32(m) != 0u;
}
static inline void bv_load_pixels4(
    const float* p,
    blend_v4f& r,
    blend_v4f& g,
    blend_v4f& b,
    blend_v4f& a
) noexcept {
    const float32x4x4_t t = vld4q_f32(p);
    r = t.val[0];
    g = t.val[1];
    b = t.val[2];
    a = t.val[3];
}
static inline void bv_store_pixels4(
    float* p,
    blend_v4f r,
    blend_v4f g,
    blend_v4f b,
    blend_v4f a
) noexcept {
    float32x4x4_t t;
    t.val[0] = r;
    t.val[1] = g;
    t.val[2] = b;
    t.val[3] = a;
    vst4q_f32(p, t);
}
#elif defined(FUTUREOX_BLEND_SSE2)
using blend_v4f = __m128;
using blend_v4m = __m128;

static inline blend_v4f bv_splat(float v) noexcept { return _mm_set1_ps(v); }
static inline blend_v4f bv_load(const float* p) noexcept { return _mm_loadu_ps(p); }
static inline blend_v4f bv_add(blend_v4f a, blend_v4f b) noexcept { return _mm_add_ps(a, b); }
static inline blend_v4f bv_sub(blend_v4f a, blend_v4f b) noexcept { return _mm_sub_ps(a, b); }
static inline blend_v4f bv_mul(blend_v4f a, blend_v4f b) noexcept { return _mm_mul_ps(a, b); }
static inline blend_v4f bv_div(blend_v4f a, blend_v4f b) noexcept { return _mm_div_ps(a, b); }
static inline blend_v4f bv_sqrt(blend_v4f v) noexcept { return _mm_sqrt_ps(v); }
static inline blend_v4f bv_abs(blend_v4f v) noexcept {
    return _mm_and_ps(v, _mm_castsi128_ps(_mm_set1_epi32(0x7fffffff)));
}
static inline blend_v4m bv_lt(blend_v4f a, blend_v4f b) noexcept { return _mm_cmplt_ps(a, b); }
static inline blend_v4m bv_le(blend_v4f a, blend_v4f b) noexcept { return _mm_cmple_ps(a, b); }
static inline blend_v4m bv_gt(blend_v4f a, blend_v4f b) noexcept { return _mm_cmpgt_ps(a, b); }
static inline blend_v4m bv_eq(blend_v4f a, blend_v4f b) noexcept { return _mm_cmpeq_ps(a, b); }
static inline blend_v4m bv_eq_bits(blend_v4f a, blend_v4f b) noexcept {
    return _mm_castsi128_ps(_mm_cmpeq_epi32(_mm_castps_si128(a), _mm_castps_si128(b)));
}
static inline blend_v4m bv_false_mask() noexcept { return _mm_setzero_ps(); }
static inline blend_v4m bv_and(blend_v4m a, blend_v4m b) noexcept { return _mm_and_ps(a, b); }
static inline blend_v4m bv_or(blend_v4m a, blend_v4m b) noexcept { return _mm_or_ps(a, b); }
static inline blend_v4m bv_not(blend_v4m m) noexcept {
    return _mm_xor_ps(m, _mm_castsi128_ps(_mm_set1_epi32(-1)));
}
static inline blend_v4f bv_select(blend_v4m m, blend_v4f when_true, blend_v4f when_false) noexcept {
    return _mm_or_ps(_mm_and_ps(m, when_true), _mm_andnot_ps(m, when_false));
}
static inline bool bv_any(blend_v4m m) noexcept { return _mm_movemask_ps(m) != 0; }
static inline bool bv_all(blend_v4m m) noexcept { return _mm_movemask_ps(m) == 0xF; }
static inline void bv_load_pixels4(
    const float* p,
    blend_v4f& r,
    blend_v4f& g,
    blend_v4f& b,
    blend_v4f& a
) noexcept {
    r = _mm_loadu_ps(p);
    g = _mm_loadu_ps(p + 4);
    b = _mm_loadu_ps(p + 8);
    a = _mm_loadu_ps(p + 12);
    _MM_TRANSPOSE4_PS(r, g, b, a);
}
static inline void bv_store_pixels4(
    float* p,
    blend_v4f r,
    blend_v4f g,
    blend_v4f b,
    blend_v4f a
) noexcept {
    _MM_TRANSPOSE4_PS(r, g, b, a);
    _mm_storeu_ps(p, r);
    _mm_storeu_ps(p + 4, g);
    _mm_storeu_ps(p + 8, b);
    _mm_storeu_ps(p + 12, a);
}
#endif

#if defined(FUTUREOX_PIXEL_NEON) || defined(FUTUREOX_BLEND_SSE2)

static inline blend_v4f bv_min_checked(blend_v4f a, blend_v4f b, blend_v4m& retry) noexcept {
    // Signed-zero ties and NaN operands have target-dependent Rust lowering;
    // flag them so the Rust wrapper re-runs the group through `over_mode`.
    const blend_v4m eq = bv_eq(a, b);
    retry = bv_or(retry, bv_and(eq, bv_not(bv_eq_bits(a, b))));
    blend_v4f out = bv_select(bv_lt(a, b), a, b);
    out = bv_select(bv_not(bv_eq(a, a)), b, out);
    out = bv_select(bv_not(bv_eq(b, b)), a, out);
    return out;
}

static inline blend_v4f bv_max_checked(blend_v4f a, blend_v4f b, blend_v4m& retry) noexcept {
    const blend_v4m eq = bv_eq(a, b);
    retry = bv_or(retry, bv_and(eq, bv_not(bv_eq_bits(a, b))));
    blend_v4f out = bv_select(bv_gt(a, b), a, b);
    out = bv_select(bv_not(bv_eq(a, a)), b, out);
    out = bv_select(bv_not(bv_eq(b, b)), a, out);
    return out;
}

static inline blend_v4f bv_unpremul(blend_v4f c, blend_v4f a) noexcept {
    // Rust: alpha <= 1e-10 -> 0; alpha == 1 with finite RGB -> raw RGB
    // (division by 1.0 is bit-identical); otherwise component / alpha.
    const blend_v4m use_divide = bv_not(bv_le(a, bv_splat(1e-10f)));
    return bv_select(use_divide, bv_div(c, a), bv_splat(0.0f));
}

static inline blend_v4f bv_blend_channel(
    blend_v4f b,
    blend_v4f s,
    uint32_t mode,
    blend_v4m& retry
) noexcept {
    const blend_v4f zero = bv_splat(0.0f);
    const blend_v4f one = bv_splat(1.0f);
    const blend_v4f two = bv_splat(2.0f);
    switch (mode) {
    case FUTUREOX_BLEND_MULTIPLY:
        return bv_mul(b, s);
    case FUTUREOX_BLEND_SCREEN:
        return bv_sub(bv_add(b, s), bv_mul(b, s));
    case FUTUREOX_BLEND_OVERLAY: {
        const blend_v4m low = bv_le(b, bv_splat(0.5f));
        const blend_v4f lo = bv_mul(bv_mul(two, b), s);
        const blend_v4f hi = bv_sub(
            one,
            bv_mul(bv_mul(two, bv_sub(one, b)), bv_sub(one, s))
        );
        return bv_select(low, lo, hi);
    }
    case FUTUREOX_BLEND_DARKEN:
        return bv_min_checked(b, s, retry);
    case FUTUREOX_BLEND_LIGHTEN:
        return bv_max_checked(b, s, retry);
    case FUTUREOX_BLEND_COLOR_DODGE: {
        const blend_v4f divided = bv_div(b, bv_sub(one, s));
        const blend_v4f clamped = bv_min_checked(divided, one, retry);
        const blend_v4f large = bv_select(bv_gt(b, one), divided, clamped);
        const blend_v4f high_s = bv_select(
            bv_le(one, s), bv_max_checked(b, s, retry), large
        );
        return bv_select(bv_le(b, zero), b, high_s);
    }
    case FUTUREOX_BLEND_COLOR_BURN: {
        const blend_v4f one_minus_b = bv_sub(one, b);
        const blend_v4f divided = bv_div(one_minus_b, s);
        const blend_v4f positive = bv_sub(one, bv_min_checked(divided, one, retry));
        const blend_v4f negative = bv_sub(one, divided);
        const blend_v4f by_backdrop = bv_select(bv_lt(b, zero), negative, positive);
        const blend_v4f inner = bv_select(
            bv_le(s, zero), bv_min_checked(b, zero, retry), by_backdrop
        );
        return bv_select(bv_le(one, b), b, inner);
    }
    case FUTUREOX_BLEND_HARD_LIGHT: {
        const blend_v4m low = bv_le(s, bv_splat(0.5f));
        const blend_v4f lo = bv_mul(bv_mul(two, b), s);
        const blend_v4f hi = bv_sub(
            one,
            bv_mul(bv_mul(two, bv_sub(one, b)), bv_sub(one, s))
        );
        return bv_select(low, lo, hi);
    }
    case FUTUREOX_BLEND_SOFT_LIGHT: {
        const blend_v4f two_s = bv_mul(two, s);
        const blend_v4f low = bv_sub(
            b,
            bv_mul(
                bv_mul(bv_sub(one, two_s), b),
                bv_sub(one, b)
            )
        );
        const blend_v4f poly = bv_mul(
            bv_add(
                bv_mul(bv_sub(bv_mul(bv_splat(16.0f), b), bv_splat(12.0f)), b),
                bv_splat(4.0f)
            ),
            b
        );
        const blend_v4f d = bv_select(
            bv_le(b, bv_splat(0.25f)), poly, bv_sqrt(b)
        );
        const blend_v4f high = bv_add(
            b, bv_mul(bv_sub(two_s, one), bv_sub(d, b))
        );
        const blend_v4f branch = bv_select(
            bv_le(s, bv_splat(0.5f)), low, high
        );
        return bv_select(
            bv_or(bv_le(b, zero), bv_le(one, b)), b, branch
        );
    }
    case FUTUREOX_BLEND_DIFFERENCE:
        return bv_abs(bv_sub(b, s));
    case FUTUREOX_BLEND_EXCLUSION:
        return bv_sub(bv_add(b, s), bv_mul(bv_mul(two, b), s));
    case FUTUREOX_BLEND_LINEAR_BURN: {
        const blend_v4f q = bv_min_checked(bv_min_checked(b, s, retry), bv_splat(0.0f), retry);
        return bv_max_checked(bv_sub(bv_add(b, s), one), q, retry);
    }
    case FUTUREOX_BLEND_LINEAR_DODGE: {
        const blend_v4f sum = bv_add(b, s);
        const blend_v4m wide = bv_or(bv_gt(b, one), bv_gt(s, one));
        return bv_select(wide, sum, bv_min_checked(sum, one, retry));
    }
    default:
        retry = bv_or(retry, bv_not(bv_false_mask()));
        return s;
    }
}

template <bool MASKED, uint32_t MODE>
static unsigned composite_over_mode_specialized(
    float* dst,
    const float* src,
    const float* masks,
    size_t count,
    float opacity,
    uint8_t* retry_flags
) noexcept {
    const blend_v4f one = bv_splat(1.0f);
    const blend_v4f zero = bv_splat(0.0f);
    const blend_v4f infinity = bv_splat(INFINITY);
    const blend_v4f opacity_v = bv_splat(opacity);
    bool any_retry = false;
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        blend_v4f sr, sg, sb, sa;
        bv_load_pixels4(src + i * 4, sr, sg, sb, sa);
        blend_v4f alpha = opacity_v;
        if constexpr (MASKED) {
            alpha = bv_mul(opacity_v, bv_load(masks + i));
        }
        sa = bv_mul(sa, alpha);
        // Fast skip: when all 4 source alphas are <= 0, `over_mode` returns
        // `dst` untouched without loading or inspecting `dst`.
        const blend_v4m src_zero = bv_le(sa, zero);
        if (bv_all(src_zero)) {
            continue;
        }
        sr = bv_mul(sr, alpha);
        sg = bv_mul(sg, alpha);
        sb = bv_mul(sb, alpha);

        blend_v4f dr, dg, db, da;
        bv_load_pixels4(dst + i * 4, dr, dg, db, da);
        const blend_v4m dst_zero = bv_le(da, zero);
        // Fast copy: when all 4 destination pixels are transparent and all 4
        // source pixels are active and finite, copy `src` directly and skip
        // 6 FP divisions + blend math.
        if (!bv_any(src_zero) && bv_all(dst_zero)) {
            blend_v4m nonfinite = bv_not(bv_lt(bv_abs(sr), infinity));
            nonfinite = bv_or(nonfinite, bv_not(bv_lt(bv_abs(sg), infinity)));
            nonfinite = bv_or(nonfinite, bv_not(bv_lt(bv_abs(sb), infinity)));
            nonfinite = bv_or(nonfinite, bv_not(bv_lt(bv_abs(sa), infinity)));
            if (!bv_any(nonfinite)) {
                bv_store_pixels4(dst + i * 4, sr, sg, sb, sa);
                continue;
            }
        }

        blend_v4m group_retry = bv_false_mask();
        blend_v4f out_r;
        blend_v4f out_g;
        blend_v4f out_b;
        blend_v4f out_a;
        if constexpr (MODE == FUTUREOX_BLEND_PLUS_LIGHTER) {
            const blend_v4f sum_r = bv_add(sr, dr);
            const blend_v4f sum_g = bv_add(sg, dg);
            const blend_v4f sum_b = bv_add(sb, db);
            out_r = bv_select(
                bv_or(bv_gt(sr, one), bv_gt(dr, one)),
                sum_r,
                bv_min_checked(sum_r, one, group_retry)
            );
            out_g = bv_select(
                bv_or(bv_gt(sg, one), bv_gt(dg, one)),
                sum_g,
                bv_min_checked(sum_g, one, group_retry)
            );
            out_b = bv_select(
                bv_or(bv_gt(sb, one), bv_gt(db, one)),
                sum_b,
                bv_min_checked(sum_b, one, group_retry)
            );
            out_a = bv_min_checked(bv_add(sa, da), one, group_retry);
        } else {
            const blend_v4f br = bv_unpremul(dr, da);
            const blend_v4f bg = bv_unpremul(dg, da);
            const blend_v4f bb = bv_unpremul(db, da);
            const blend_v4f srr = bv_unpremul(sr, sa);
            const blend_v4f srg = bv_unpremul(sg, sa);
            const blend_v4f srb = bv_unpremul(sb, sa);
            const blend_v4f mr = bv_blend_channel(br, srr, MODE, group_retry);
            const blend_v4f mg = bv_blend_channel(bg, srg, MODE, group_retry);
            const blend_v4f mb = bv_blend_channel(bb, srb, MODE, group_retry);
            const blend_v4f inv_da = bv_sub(one, da);
            const blend_v4f inv_sa = bv_sub(one, sa);
            const blend_v4f sa_da = bv_mul(sa, da);
            out_r = bv_add(
                bv_add(bv_mul(sr, inv_da), bv_mul(sa_da, mr)),
                bv_mul(dr, inv_sa)
            );
            out_g = bv_add(
                bv_add(bv_mul(sg, inv_da), bv_mul(sa_da, mg)),
                bv_mul(dg, inv_sa)
            );
            out_b = bv_add(
                bv_add(bv_mul(sb, inv_da), bv_mul(sa_da, mb)),
                bv_mul(db, inv_sa)
            );
            out_a = bv_add(sa, bv_mul(da, inv_sa));
        }

        out_r = bv_select(src_zero, dr, bv_select(dst_zero, sr, out_r));
        out_g = bv_select(src_zero, dg, bv_select(dst_zero, sg, out_g));
        out_b = bv_select(src_zero, db, bv_select(dst_zero, sb, out_b));
        out_a = bv_select(src_zero, da, bv_select(dst_zero, sa, out_a));

        group_retry = bv_or(group_retry, bv_not(bv_lt(bv_abs(sa), infinity)));
        group_retry = bv_or(group_retry, bv_not(bv_lt(bv_abs(da), infinity)));
        group_retry = bv_or(group_retry, bv_not(bv_lt(bv_abs(out_r), infinity)));
        group_retry = bv_or(group_retry, bv_not(bv_lt(bv_abs(out_g), infinity)));
        group_retry = bv_or(group_retry, bv_not(bv_lt(bv_abs(out_b), infinity)));
        group_retry = bv_or(group_retry, bv_not(bv_lt(bv_abs(out_a), infinity)));

        if (bv_any(group_retry)) {
            any_retry = true;
            retry_flags[i] = 1u;
            retry_flags[i + 1] = 1u;
            retry_flags[i + 2] = 1u;
            retry_flags[i + 3] = 1u;
        } else {
            bv_store_pixels4(dst + i * 4, out_r, out_g, out_b, out_a);
        }
    }
    for (; i < count; ++i) {
        const float alpha = MASKED ? opacity * masks[i] : opacity;
        float* d = dst + i * 4;
        const float d0 = d[0];
        const float d1 = d[1];
        const float d2 = d[2];
        const float d3 = d[3];
        bool retry = false;
        blend_scalar_pixel(d, src + i * 4, MODE, alpha, retry);
        if (retry) {
            d[0] = d0;
            d[1] = d1;
            d[2] = d2;
            d[3] = d3;
            retry_flags[i] = 1u;
            any_retry = true;
        }
    }
    return any_retry ? 1u : 0u;
}

template <bool MASKED>
static unsigned composite_over_mode_impl(
    float* dst,
    const float* src,
    const float* masks,
    size_t count,
    uint32_t mode,
    float opacity,
    uint8_t* retry_flags
) noexcept {
    switch (mode) {
    case FUTUREOX_BLEND_MULTIPLY:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_MULTIPLY>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_SCREEN:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_SCREEN>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_OVERLAY:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_OVERLAY>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_DARKEN:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_DARKEN>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_LIGHTEN:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_LIGHTEN>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_HARD_LIGHT:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_HARD_LIGHT>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_DIFFERENCE:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_DIFFERENCE>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_EXCLUSION:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_EXCLUSION>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_LINEAR_BURN:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_LINEAR_BURN>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_LINEAR_DODGE:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_LINEAR_DODGE>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_PLUS_LIGHTER:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_PLUS_LIGHTER>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_COLOR_DODGE:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_COLOR_DODGE>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_COLOR_BURN:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_COLOR_BURN>(dst, src, masks, count, opacity, retry_flags);
    case FUTUREOX_BLEND_SOFT_LIGHT:
        return composite_over_mode_specialized<MASKED, FUTUREOX_BLEND_SOFT_LIGHT>(dst, src, masks, count, opacity, retry_flags);
    default:
        return 1u;
    }
}

#endif // FUTUREOX_PIXEL_NEON || FUTUREOX_BLEND_SSE2

template <bool MASKED>
static unsigned composite_over_mode_scalar_impl(
    float* dst,
    const float* src,
    const float* masks,
    size_t count,
    uint32_t mode,
    float opacity,
    uint8_t* retry_flags
) noexcept {
    bool any_retry = false;
    for (size_t i = 0; i < count; ++i) {
        const float alpha = MASKED ? opacity * masks[i] : opacity;
        float* d = dst + i * 4;
        const float d0 = d[0];
        const float d1 = d[1];
        const float d2 = d[2];
        const float d3 = d[3];
        bool retry = false;
        blend_scalar_pixel(d, src + i * 4, mode, alpha, retry);
        if (retry) {
            d[0] = d0;
            d[1] = d1;
            d[2] = d2;
            d[3] = d3;
            retry_flags[i] = 1u;
            any_retry = true;
        }
    }
    return any_retry ? 1u : 0u;
}

} // namespace

extern "C" unsigned futureox_cpp_simd_composite_over_mode_f32x4(
    float* dst_f32x4,
    const float* src_f32x4,
    size_t pixel_count,
    uint32_t mode,
    float opacity,
    uint8_t* retry_flags
) {
    if (pixel_count == 0) {
        return 0u;
    }
    if (dst_f32x4 == nullptr || src_f32x4 == nullptr || retry_flags == nullptr ||
        !futureox_blend_mode_known(mode)) {
        return 1u;
    }
#if defined(FUTUREOX_PIXEL_NEON) || defined(FUTUREOX_BLEND_SSE2)
    return composite_over_mode_impl<false>(
        dst_f32x4, src_f32x4, nullptr, pixel_count, mode, opacity, retry_flags
    );
#else
    return composite_over_mode_scalar_impl<false>(
        dst_f32x4, src_f32x4, nullptr, pixel_count, mode, opacity, retry_flags
    );
#endif
}

extern "C" unsigned futureox_cpp_simd_composite_over_mode_masked_f32x4(
    float* dst_f32x4,
    const float* src_f32x4,
    const float* masks_f32,
    size_t pixel_count,
    uint32_t mode,
    float opacity,
    uint8_t* retry_flags
) {
    if (pixel_count == 0) {
        return 0u;
    }
    if (dst_f32x4 == nullptr || src_f32x4 == nullptr || masks_f32 == nullptr ||
        retry_flags == nullptr || !futureox_blend_mode_known(mode)) {
        return 1u;
    }
#if defined(FUTUREOX_PIXEL_NEON) || defined(FUTUREOX_BLEND_SSE2)
    return composite_over_mode_impl<true>(
        dst_f32x4, src_f32x4, masks_f32, pixel_count, mode, opacity, retry_flags
    );
#else
    return composite_over_mode_scalar_impl<true>(
        dst_f32x4, src_f32x4, masks_f32, pixel_count, mode, opacity, retry_flags
    );
#endif
}
