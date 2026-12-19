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
#include <arm_neon.h>
#define FUTUREOX_PIXEL_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#include <immintrin.h>
#if defined(__GNUC__) || defined(__clang__)
#include <cpuid.h>
#elif defined(_MSC_VER)
#include <intrin.h>
#endif
#define FUTUREOX_PIXEL_X86_64 1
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

#if defined(FUTUREOX_PIXEL_NEON)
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
#endif

#if defined(FUTUREOX_PIXEL_X86_64)
#if defined(__clang__)
#define FUTUREOX_TARGET_SSSE3 __attribute__((target("ssse3")))
#define FUTUREOX_TARGET_AVX2 __attribute__((target("avx2,sse4.1")))
#define FUTUREOX_TARGET_AVX512F __attribute__((target("avx512f,evex512")))
#elif defined(__GNUC__)
#define FUTUREOX_TARGET_SSSE3 __attribute__((target("ssse3")))
#define FUTUREOX_TARGET_AVX2 __attribute__((target("avx2,sse4.1")))
#define FUTUREOX_TARGET_AVX512F __attribute__((target("avx512f")))
#else
#define FUTUREOX_TARGET_SSSE3
#define FUTUREOX_TARGET_AVX2
#define FUTUREOX_TARGET_AVX512F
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
    for (size_t i = 0; i < pixel_count; ++i) {
        float* ptr = rgba_f32 + i * 4;
        const float32x4_t v = vld1q_f32(ptr);
        // `vcltq_f32` / `vcgtq_f32` preserve both -0.0f and NaN lanes identically to Rust `f32::clamp`.
        const float32x4_t ge0 = vbslq_f32(vcltq_f32(v, zero), zero, v);
        const float32x4_t clamped = vbslq_f32(vcgtq_f32(ge0, one), one, ge0);
        const float32x4_t rounded = vrndnq_f32(vmulq_f32(clamped, c255));
        vst1q_f32(ptr, vdivq_f32(rounded, c255));
    }
#elif defined(FUTUREOX_PIXEL_X86_64)
    if ((futureox_cpu_features() &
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
            const uint8x8x4_t packed = {
                out_channels[0],
                out_channels[1],
                out_channels[2],
                vdup_n_u8(255u)
            };
            // Store lower 4 pixels (16 bytes) by interleaving 4 lanes.
            vst4_lane_u8(dp + 0, packed, 0);
            vst4_lane_u8(dp + 4, packed, 1);
            vst4_lane_u8(dp + 8, packed, 2);
            vst4_lane_u8(dp + 12, packed, 3);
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
        const uint8x8x4_t packed = {
            out_channels[0],
            out_channels[1],
            out_channels[2],
            vmovn_u16(vcombine_u16(a16, a16))
        };
        vst4_lane_u8(dp + 0, packed, 0);
        vst4_lane_u8(dp + 4, packed, 1);
        vst4_lane_u8(dp + 8, packed, 2);
        vst4_lane_u8(dp + 12, packed, 3);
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
        const __m128 a_gt0 = _mm_cmpgt_ps(a, zero);
        const __m128 a_pos = _mm_and_ps(a, a_gt0);
        const __m128 a_clamped = x86_select_ps(_mm_cmpgt_ps(a_pos, one), one, a_pos);
        const __m128 a_scaled = _mm_mul_ps(a_clamped, c255);
        const __m128 a_nonzero_ps = _mm_cmpge_ps(a_scaled, half);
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
    const float32x4_t denom = vdupq_n_f32(255.0f);
    auto unorm = [&](uint32x4_t u32) -> float32x4_t {
        return vdivq_f32(vcvtq_f32_u32(u32), denom);
    };
    // `vld4_u8` de-interleaves 8 RGBA pixels at once. Exact IEEE division
    // preserves correctly rounded UNORM conversion for every byte value.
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
    const uint32_t x86_features = futureox_cpu_features();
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
    for (size_t i = 0; i < pixel_count; ++i) {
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
    for (size_t i = 0; i < pixel_count; ++i) {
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
    for (size_t i = 0; i < pixel_count; ++i) {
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
    for (size_t i = 0; i < pixel_count; ++i) {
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
    for (size_t i = 0; i < pixel_count; ++i) {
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
    for (size_t i = 0; i < pixel_count; ++i) {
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
