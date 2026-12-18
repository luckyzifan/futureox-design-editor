#if defined(__clang__)
#pragma clang fp contract(off)
#endif

#include "cpu_features.h"
#include "pixel_simd.hpp"
#include <math.h>
#include <string.h>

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

#if defined(FUTUREOX_PIXEL_NEON)
// Branchless source-over selection for one planar 4-pixel group:
// `leave` lanes keep `dst`, `copy` lanes take `src`, and all other lanes take
// the already-computed general `s + d * (1 - sa)` result. `leave` wins where
// both masks are set, matching the scalar branch order. The bitwise select is
// exact for every payload (NaN, -0.0, +/-Infinity).
//
// `bit` inserts `insert` lanes where `mask` is all-ones and updates the data
// register in place, so the reused mask registers are never copied (clang
// otherwise lowers `vbslq_f32` to a `mov` + `bsl` per channel). MSVC has no
// inline assembly for ARM64 and keeps the portable `vbslq_f32` form.
inline float32x4_t select_over_neon(
    float32x4_t general,
    float32x4_t src,
    float32x4_t dst,
    uint32x4_t copy,
    uint32x4_t leave
) noexcept {
#if defined(__clang__) || defined(__GNUC__)
    __asm__("bit %0.16b, %1.16b, %2.16b" : "+w"(general) : "w"(src), "w"(copy));
    __asm__("bit %0.16b, %1.16b, %2.16b" : "+w"(general) : "w"(dst), "w"(leave));
    return general;
#else
    return vbslq_f32(leave, dst, vbslq_f32(copy, src, general));
#endif
}
#endif

#if defined(FUTUREOX_PIXEL_X86_64)
#if defined(__GNUC__) || defined(__clang__)
#define FUTUREOX_TARGET_SSSE3 __attribute__((target("ssse3")))
#define FUTUREOX_TARGET_AVX2 __attribute__((target("avx2,sse4.1")))
#else
#define FUTUREOX_TARGET_SSSE3
#define FUTUREOX_TARGET_AVX2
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

// Branchless SSE2 selection for the composite kernels: leave -> dst, copy ->
// src, otherwise the general `s + d * inv` result. The comparison masks are
// all-ones/all-zeros, so these bitwise selects preserve exact payloads.
inline __m128 select_over_f32x4(
    __m128 leave,
    __m128 copy,
    __m128 s,
    __m128 d,
    __m128 general
) noexcept {
    const __m128 copy_or_general =
        _mm_or_ps(_mm_and_ps(copy, s), _mm_andnot_ps(copy, general));
    return _mm_or_ps(_mm_and_ps(leave, d), _mm_andnot_ps(leave, copy_or_general));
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
        const __m128 qmask = _mm_castsi128_ps(a_nonzero);
        auto quantize = [&](__m128 v) -> __m128i {
            const __m128 gt0 = _mm_cmpgt_ps(v, zero);
            const __m128 pos = _mm_and_ps(v, gt0);
            const __m128 clamped = x86_select_ps(_mm_cmpgt_ps(pos, one), one, pos);
            const __m128 scaled = _mm_mul_ps(clamped, c255);
            const __m128 ge_half = _mm_cmpge_ps(scaled, half);
            return _mm_and_si128(
                _mm_and_si128(_mm_cvttps_epi32(_mm_add_ps(scaled, half)), qmask),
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
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    size_t i = 0;
    // Four pixels per vld4q/vst4q group, planar RGBA lanes, branchless
    // selection. The main loop is unrolled to two groups (8 pixels) so the
    // structure loads of the second group overlap the first group's math.
    // Scalar semantics: `sa <= 0` leaves dst untouched; `sa == 1 || da <= 0`
    // copies src; otherwise `s + d * (1 - sa)` with separate mul then add.
    // The bitwise select in `select_over_neon` is exact for every payload
    // (NaN, -0.0, Inf included) even though the general formula is computed
    // for skipped lanes too.
    for (; i + 8 <= pixel_count; i += 8) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float32x4x4_t sA = vld4q_f32(sp);
        const float32x4x4_t dA = vld4q_f32(dp);
        const float32x4x4_t sB = vld4q_f32(sp + 16);
        const float32x4x4_t dB = vld4q_f32(dp + 16);
        const uint32x4_t leaveA = vcleq_f32(sA.val[3], zero);
        const uint32x4_t copyA =
            vorrq_u32(vceqq_f32(sA.val[3], one), vcleq_f32(dA.val[3], zero));
        const uint32x4_t leaveB = vcleq_f32(sB.val[3], zero);
        const uint32x4_t copyB =
            vorrq_u32(vceqq_f32(sB.val[3], one), vcleq_f32(dB.val[3], zero));
        const float32x4_t invA = vsubq_f32(one, sA.val[3]);
        const float32x4_t invB = vsubq_f32(one, sB.val[3]);
        float32x4_t outA[4];
        float32x4_t outB[4];
        for (int c = 0; c < 4; ++c) {
            const float32x4_t generalA = vaddq_f32(sA.val[c], vmulq_f32(dA.val[c], invA));
            const float32x4_t generalB = vaddq_f32(sB.val[c], vmulq_f32(dB.val[c], invB));
            outA[c] = select_over_neon(generalA, sA.val[c], dA.val[c], copyA, leaveA);
            outB[c] = select_over_neon(generalB, sB.val[c], dB.val[c], copyB, leaveB);
        }
        const float32x4x4_t packedA = {outA[0], outA[1], outA[2], outA[3]};
        const float32x4x4_t packedB = {outB[0], outB[1], outB[2], outB[3]};
        vst4q_f32(dp, packedA);
        vst4q_f32(dp + 16, packedB);
    }
    for (; i + 4 <= pixel_count; i += 4) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float32x4x4_t s = vld4q_f32(sp);
        const float32x4x4_t d = vld4q_f32(dp);
        const float32x4_t sa = s.val[3];
        const float32x4_t da = d.val[3];
        const uint32x4_t leave = vcleq_f32(sa, zero);
        const uint32x4_t copy = vorrq_u32(vceqq_f32(sa, one), vcleq_f32(da, zero));
        const float32x4_t inv = vsubq_f32(one, sa);
        float32x4_t out[4];
        for (int c = 0; c < 4; ++c) {
            const float32x4_t general = vaddq_f32(s.val[c], vmulq_f32(d.val[c], inv));
            out[c] = select_over_neon(general, s.val[c], d.val[c], copy, leave);
        }
        const float32x4x4_t packed = {out[0], out[1], out[2], out[3]};
        vst4q_f32(dp, packed);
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
    // Four pixels per iteration: transpose to planar R/G/B/A, branchless
    // select with SSE2 bitwise masks, transpose back to interleaved pixels.
    for (; i + 4 <= pixel_count; i += 4) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        __m128 s0 = _mm_loadu_ps(sp + 0);
        __m128 s1 = _mm_loadu_ps(sp + 4);
        __m128 s2 = _mm_loadu_ps(sp + 8);
        __m128 s3 = _mm_loadu_ps(sp + 12);
        __m128 d0 = _mm_loadu_ps(dp + 0);
        __m128 d1 = _mm_loadu_ps(dp + 4);
        __m128 d2 = _mm_loadu_ps(dp + 8);
        __m128 d3 = _mm_loadu_ps(dp + 12);
        _MM_TRANSPOSE4_PS(s0, s1, s2, s3);
        _MM_TRANSPOSE4_PS(d0, d1, d2, d3);
        const __m128 leave = _mm_cmple_ps(s3, zero);
        const __m128 copy = _mm_or_ps(_mm_cmpeq_ps(s3, one), _mm_cmple_ps(d3, zero));
        const __m128 inv = _mm_sub_ps(one, s3);
        const __m128 g0 = _mm_add_ps(s0, _mm_mul_ps(d0, inv));
        const __m128 g1 = _mm_add_ps(s1, _mm_mul_ps(d1, inv));
        const __m128 g2 = _mm_add_ps(s2, _mm_mul_ps(d2, inv));
        const __m128 g3 = _mm_add_ps(s3, _mm_mul_ps(d3, inv));
        __m128 r0 = select_over_f32x4(leave, copy, s0, d0, g0);
        __m128 r1 = select_over_f32x4(leave, copy, s1, d1, g1);
        __m128 r2 = select_over_f32x4(leave, copy, s2, d2, g2);
        __m128 r3 = select_over_f32x4(leave, copy, s3, d3, g3);
        _MM_TRANSPOSE4_PS(r0, r1, r2, r3);
        _mm_storeu_ps(dp + 0, r0);
        _mm_storeu_ps(dp + 4, r1);
        _mm_storeu_ps(dp + 8, r2);
        _mm_storeu_ps(dp + 12, r3);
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
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    const float32x4_t op_v = vdupq_n_f32(opacity);
    size_t i = 0;
    // Note: unlike `normal`, scalar has no `sa == 1` fast path here, so the
    // general `s + d * (1 - sa)` formula (which may turn `d * 0` into NaN) is
    // preserved for `sa == 1` lanes.
    for (; i + 8 <= pixel_count; i += 8) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float32x4x4_t rawA = vld4q_f32(sp);
        const float32x4x4_t dA = vld4q_f32(dp);
        const float32x4x4_t rawB = vld4q_f32(sp + 16);
        const float32x4x4_t dB = vld4q_f32(dp + 16);
        float32x4_t sA[4];
        float32x4_t sB[4];
        for (int c = 0; c < 4; ++c) {
            sA[c] = vmulq_f32(rawA.val[c], op_v);
            sB[c] = vmulq_f32(rawB.val[c], op_v);
        }
        const uint32x4_t leaveA = vcleq_f32(sA[3], zero);
        const uint32x4_t copyA = vcleq_f32(dA.val[3], zero);
        const uint32x4_t leaveB = vcleq_f32(sB[3], zero);
        const uint32x4_t copyB = vcleq_f32(dB.val[3], zero);
        const float32x4_t invA = vsubq_f32(one, sA[3]);
        const float32x4_t invB = vsubq_f32(one, sB[3]);
        float32x4_t outA[4];
        float32x4_t outB[4];
        for (int c = 0; c < 4; ++c) {
            const float32x4_t generalA = vaddq_f32(sA[c], vmulq_f32(dA.val[c], invA));
            const float32x4_t generalB = vaddq_f32(sB[c], vmulq_f32(dB.val[c], invB));
            outA[c] = select_over_neon(generalA, sA[c], dA.val[c], copyA, leaveA);
            outB[c] = select_over_neon(generalB, sB[c], dB.val[c], copyB, leaveB);
        }
        const float32x4x4_t packedA = {outA[0], outA[1], outA[2], outA[3]};
        const float32x4x4_t packedB = {outB[0], outB[1], outB[2], outB[3]};
        vst4q_f32(dp, packedA);
        vst4q_f32(dp + 16, packedB);
    }
    for (; i + 4 <= pixel_count; i += 4) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float32x4x4_t raw = vld4q_f32(sp);
        const float32x4x4_t d = vld4q_f32(dp);
        float32x4_t s[4];
        for (int c = 0; c < 4; ++c) {
            s[c] = vmulq_f32(raw.val[c], op_v);
        }
        const float32x4_t sa = s[3];
        const uint32x4_t leave = vcleq_f32(sa, zero);
        const uint32x4_t copy = vcleq_f32(d.val[3], zero);
        const float32x4_t inv = vsubq_f32(one, sa);
        float32x4_t out[4];
        for (int c = 0; c < 4; ++c) {
            const float32x4_t general = vaddq_f32(s[c], vmulq_f32(d.val[c], inv));
            out[c] = select_over_neon(general, s[c], d.val[c], copy, leave);
        }
        const float32x4x4_t packed = {out[0], out[1], out[2], out[3]};
        vst4q_f32(dp, packed);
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
    const __m128 zero = _mm_setzero_ps();
    const __m128 one = _mm_set1_ps(1.0f);
    const __m128 op_v = _mm_set1_ps(opacity);
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        __m128 s0 = _mm_loadu_ps(sp + 0);
        __m128 s1 = _mm_loadu_ps(sp + 4);
        __m128 s2 = _mm_loadu_ps(sp + 8);
        __m128 s3 = _mm_loadu_ps(sp + 12);
        __m128 d0 = _mm_loadu_ps(dp + 0);
        __m128 d1 = _mm_loadu_ps(dp + 4);
        __m128 d2 = _mm_loadu_ps(dp + 8);
        __m128 d3 = _mm_loadu_ps(dp + 12);
        _MM_TRANSPOSE4_PS(s0, s1, s2, s3);
        _MM_TRANSPOSE4_PS(d0, d1, d2, d3);
        s0 = _mm_mul_ps(s0, op_v);
        s1 = _mm_mul_ps(s1, op_v);
        s2 = _mm_mul_ps(s2, op_v);
        s3 = _mm_mul_ps(s3, op_v);
        const __m128 leave = _mm_cmple_ps(s3, zero);
        const __m128 copy = _mm_cmple_ps(d3, zero);
        const __m128 inv = _mm_sub_ps(one, s3);
        const __m128 g0 = _mm_add_ps(s0, _mm_mul_ps(d0, inv));
        const __m128 g1 = _mm_add_ps(s1, _mm_mul_ps(d1, inv));
        const __m128 g2 = _mm_add_ps(s2, _mm_mul_ps(d2, inv));
        const __m128 g3 = _mm_add_ps(s3, _mm_mul_ps(d3, inv));
        __m128 r0 = select_over_f32x4(leave, copy, s0, d0, g0);
        __m128 r1 = select_over_f32x4(leave, copy, s1, d1, g1);
        __m128 r2 = select_over_f32x4(leave, copy, s2, d2, g2);
        __m128 r3 = select_over_f32x4(leave, copy, s3, d3, g3);
        _MM_TRANSPOSE4_PS(r0, r1, r2, r3);
        _mm_storeu_ps(dp + 0, r0);
        _mm_storeu_ps(dp + 4, r1);
        _mm_storeu_ps(dp + 8, r2);
        _mm_storeu_ps(dp + 12, r3);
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
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    const float32x4_t op_v = vdupq_n_f32(opacity);
    size_t i = 0;
    // `alpha = opacity * mask` in that exact operand order, then `s = src * alpha`.
    for (; i + 8 <= pixel_count; i += 8) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float32x4_t alphaA = vmulq_f32(op_v, vld1q_f32(masks_f32 + i));
        const float32x4_t alphaB = vmulq_f32(op_v, vld1q_f32(masks_f32 + i + 4));
        const float32x4x4_t rawA = vld4q_f32(sp);
        const float32x4x4_t dA = vld4q_f32(dp);
        const float32x4x4_t rawB = vld4q_f32(sp + 16);
        const float32x4x4_t dB = vld4q_f32(dp + 16);
        float32x4_t sA[4];
        float32x4_t sB[4];
        for (int c = 0; c < 4; ++c) {
            sA[c] = vmulq_f32(rawA.val[c], alphaA);
            sB[c] = vmulq_f32(rawB.val[c], alphaB);
        }
        const uint32x4_t leaveA = vcleq_f32(sA[3], zero);
        const uint32x4_t copyA = vcleq_f32(dA.val[3], zero);
        const uint32x4_t leaveB = vcleq_f32(sB[3], zero);
        const uint32x4_t copyB = vcleq_f32(dB.val[3], zero);
        const float32x4_t invA = vsubq_f32(one, sA[3]);
        const float32x4_t invB = vsubq_f32(one, sB[3]);
        float32x4_t outA[4];
        float32x4_t outB[4];
        for (int c = 0; c < 4; ++c) {
            const float32x4_t generalA = vaddq_f32(sA[c], vmulq_f32(dA.val[c], invA));
            const float32x4_t generalB = vaddq_f32(sB[c], vmulq_f32(dB.val[c], invB));
            outA[c] = select_over_neon(generalA, sA[c], dA.val[c], copyA, leaveA);
            outB[c] = select_over_neon(generalB, sB[c], dB.val[c], copyB, leaveB);
        }
        const float32x4x4_t packedA = {outA[0], outA[1], outA[2], outA[3]};
        const float32x4x4_t packedB = {outB[0], outB[1], outB[2], outB[3]};
        vst4q_f32(dp, packedA);
        vst4q_f32(dp + 16, packedB);
    }
    for (; i + 4 <= pixel_count; i += 4) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const float32x4_t mask = vld1q_f32(masks_f32 + i);
        const float32x4_t alpha = vmulq_f32(op_v, mask);
        const float32x4x4_t raw = vld4q_f32(sp);
        const float32x4x4_t d = vld4q_f32(dp);
        float32x4_t s[4];
        for (int c = 0; c < 4; ++c) {
            s[c] = vmulq_f32(raw.val[c], alpha);
        }
        const float32x4_t sa = s[3];
        const uint32x4_t leave = vcleq_f32(sa, zero);
        const uint32x4_t copy = vcleq_f32(d.val[3], zero);
        const float32x4_t inv = vsubq_f32(one, sa);
        float32x4_t out[4];
        for (int c = 0; c < 4; ++c) {
            const float32x4_t general = vaddq_f32(s[c], vmulq_f32(d.val[c], inv));
            out[c] = select_over_neon(general, s[c], d.val[c], copy, leave);
        }
        const float32x4x4_t packed = {out[0], out[1], out[2], out[3]};
        vst4q_f32(dp, packed);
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
    const __m128 zero = _mm_setzero_ps();
    const __m128 one = _mm_set1_ps(1.0f);
    const __m128 op_v = _mm_set1_ps(opacity);
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        const float* sp = src_f32x4 + i * 4;
        float* dp = dst_f32x4 + i * 4;
        const __m128 alpha = _mm_mul_ps(op_v, _mm_loadu_ps(masks_f32 + i));
        __m128 s0 = _mm_loadu_ps(sp + 0);
        __m128 s1 = _mm_loadu_ps(sp + 4);
        __m128 s2 = _mm_loadu_ps(sp + 8);
        __m128 s3 = _mm_loadu_ps(sp + 12);
        __m128 d0 = _mm_loadu_ps(dp + 0);
        __m128 d1 = _mm_loadu_ps(dp + 4);
        __m128 d2 = _mm_loadu_ps(dp + 8);
        __m128 d3 = _mm_loadu_ps(dp + 12);
        _MM_TRANSPOSE4_PS(s0, s1, s2, s3);
        _MM_TRANSPOSE4_PS(d0, d1, d2, d3);
        s0 = _mm_mul_ps(s0, alpha);
        s1 = _mm_mul_ps(s1, alpha);
        s2 = _mm_mul_ps(s2, alpha);
        s3 = _mm_mul_ps(s3, alpha);
        const __m128 leave = _mm_cmple_ps(s3, zero);
        const __m128 copy = _mm_cmple_ps(d3, zero);
        const __m128 inv = _mm_sub_ps(one, s3);
        const __m128 g0 = _mm_add_ps(s0, _mm_mul_ps(d0, inv));
        const __m128 g1 = _mm_add_ps(s1, _mm_mul_ps(d1, inv));
        const __m128 g2 = _mm_add_ps(s2, _mm_mul_ps(d2, inv));
        const __m128 g3 = _mm_add_ps(s3, _mm_mul_ps(d3, inv));
        __m128 r0 = select_over_f32x4(leave, copy, s0, d0, g0);
        __m128 r1 = select_over_f32x4(leave, copy, s1, d1, g1);
        __m128 r2 = select_over_f32x4(leave, copy, s2, d2, g2);
        __m128 r3 = select_over_f32x4(leave, copy, s3, d3, g3);
        _MM_TRANSPOSE4_PS(r0, r1, r2, r3);
        _mm_storeu_ps(dp + 0, r0);
        _mm_storeu_ps(dp + 4, r1);
        _mm_storeu_ps(dp + 8, r2);
        _mm_storeu_ps(dp + 12, r3);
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
    // Column vectors `{m0c, m1c, m2c, 0}` with alpha column `{0, 0, 0, 1}`
    // compute `(col0 * r + col1 * g) + col2 * b + col3 * a` with exact non-FMA
    // left-to-right IEEE-754 order.
    const float c0_arr[4] = {m[0], m[3], m[6], 0.0f};
    const float c1_arr[4] = {m[1], m[4], m[7], 0.0f};
    const float c2_arr[4] = {m[2], m[5], m[8], 0.0f};
    const float32x4_t col0 = vld1q_f32(c0_arr);
    const float32x4_t col1 = vld1q_f32(c1_arr);
    const float32x4_t col2 = vld1q_f32(c2_arr);
    for (size_t i = 0; i < pixel_count; ++i) {
        float* p = pixels_f32x4 + i * 4;
        const float r = p[0];
        const float g = p[1];
        const float b = p[2];
        const float a = p[3];
        const float32x4_t t0 = vmulq_n_f32(col0, r);
        const float32x4_t t1 = vmulq_n_f32(col1, g);
        const float32x4_t t2 = vmulq_n_f32(col2, b);
        float32x4_t out = vaddq_f32(vaddq_f32(t0, t1), t2);
        out = vsetq_lane_f32(a, out, 3);
        vst1q_f32(p, out);
    }
#elif defined(FUTUREOX_PIXEL_X86_64)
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
        float* p = pixels_f32x4 + i * 4;
        const float r = p[0];
        const float g = p[1];
        const float b = p[2];
        p[0] = (m[0] * r + m[1] * g) + m[2] * b;
        p[1] = (m[3] * r + m[4] * g) + m[5] * b;
        p[2] = (m[6] * r + m[7] * g) + m[8] * b;
    }
#endif
}
