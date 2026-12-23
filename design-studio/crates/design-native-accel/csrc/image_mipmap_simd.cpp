#if defined(__clang__)
#pragma clang fp contract(off)
#endif

#include "image_mipmap_simd.hpp"
#include <stddef.h>
#include <stdint.h>
#include <string.h>

static_assert(sizeof(float) == 4 && alignof(float) == 4, "mipmap kernels require 32-bit float");
static_assert(sizeof(float[4]) == 16 && alignof(float[4]) == 4,
              "Pixel has 16-byte stride and 4-byte alignment");

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#define FUTUREOX_MIPMAP_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#define FUTUREOX_MIPMAP_X86_64 1
#endif

namespace {

inline uint32_t float_bits(float value) noexcept {
    uint32_t bits = 0;
    memcpy(&bits, &value, sizeof(bits));
    return bits;
}

inline bool float_finite(float value) noexcept {
    return (float_bits(value) & 0x7f800000u) != 0x7f800000u;
}

inline float clamp_unit(float value) noexcept {
    if (value < 0.0f) return 0.0f;
    if (value > 1.0f) return 1.0f;
    return value;
}

// Round to nearest integer, ties to even, without relying on libm or the
// current floating-point rounding mode. Preserves NaN/Infinity bits and -0.0.
inline float round_ties_even_scalar(float value) noexcept {
    const uint32_t bits = float_bits(value);
    if ((bits & 0x7f800000u) == 0x7f800000u) return value;
    const uint32_t magnitude = bits & 0x7fffffffu;
    if (magnitude >= 0x4b000000u) return value; // |value| >= 2^23 is integral.
    if (magnitude == 0u) return value;
    const int32_t truncated = static_cast<int32_t>(value);
    float integer = static_cast<float>(truncated);
    const float fraction = value - integer;
    if (fraction > 0.5f || (fraction == 0.5f && (truncated & 1) != 0)) {
        integer += 1.0f;
    } else if (fraction < -0.5f || (fraction == -0.5f && (truncated & 1) != 0)) {
        integer -= 1.0f;
    }
    if (integer == 0.0f) {
        return (bits & 0x80000000u) != 0u ? -0.0f : 0.0f;
    }
    return integer;
}

inline float quantized_byte_scalar(float value) noexcept {
    const float q = round_ties_even_scalar(clamp_unit(value) * 255.0f);
    if (float_finite(q)) return q;
    // Match `quantized_byte`: only non-finite values take the legacy second
    // scale/round step, preserving the original exceptional bit paths.
    return round_ties_even_scalar((q / 255.0f) * 255.0f);
}

inline void mipmap_byte_scalar(const float* const points[4], int count, float* out) noexcept {
    float sum[4] = {0.0f, 0.0f, 0.0f, 0.0f};
    for (int p = 0; p < count; ++p) {
        for (int c = 0; c < 4; ++c) {
            sum[c] += quantized_byte_scalar(points[p][c]);
        }
    }
    const float scale = 1.0f / static_cast<float>(count);
    for (int c = 0; c < 4; ++c) {
        out[c] = round_ties_even_scalar(sum[c] * scale) / 255.0f;
    }
}

inline void mipmap_linear_scalar(const float* const points[4], int count, float* out) noexcept {
    float sum[4] = {0.0f, 0.0f, 0.0f, 0.0f};
    for (int p = 0; p < count; ++p) {
        for (int c = 0; c < 4; ++c) {
            sum[c] += points[p][c];
        }
    }
    const float scale = 1.0f / static_cast<float>(count);
    for (int c = 0; c < 4; ++c) {
        out[c] = sum[c] * scale;
    }
}

#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__)
extern "C" int futureox_asm_aarch64_mipmap_byte_2x2(
    const float* top,
    const float* bottom,
    float* dst,
    size_t pair_count
);
#endif

#if defined(FUTUREOX_MIPMAP_NEON)
using v4 = float32x4_t;

inline v4 v_load(const float* p) noexcept { return vld1q_f32(p); }
inline void v_store(float* p, v4 value) noexcept { vst1q_f32(p, value); }
inline v4 v_add(v4 a, v4 b) noexcept { return vaddq_f32(a, b); }
inline v4 v_mul(v4 a, v4 b) noexcept { return vmulq_f32(a, b); }
inline v4 v_splat(float value) noexcept { return vdupq_n_f32(value); }
inline bool v_all_finite(v4 value) noexcept {
    const uint32x4_t exponent = vandq_u32(
        vreinterpretq_u32_f32(value), vdupq_n_u32(0x7f800000u));
    const uint32x4_t nonfinite = vceqq_u32(exponent, vdupq_n_u32(0x7f800000u));
    return vmaxvq_u32(nonfinite) == 0u;
}
inline v4 v_clamp_unit(v4 value) noexcept {
    const v4 zero = v_splat(0.0f);
    const v4 one = v_splat(1.0f);
    const v4 ge0 = vbslq_f32(vcltq_f32(value, zero), zero, value);
    return vbslq_f32(vcgtq_f32(ge0, one), one, ge0);
}
inline v4 v_round_even(v4 value) noexcept { return vrndnq_f32(value); }
// Exact for integer lanes 0..=255: compensated multiply is bit-identical to
// IEEE f32(x)/255.0f for every byte value while avoiding a vector fdiv.
// Exact for integer lanes 0..=255: compensated multiply is bit-identical to
// IEEE f32(x)/255.0f for every byte value while avoiding a vector fdiv.
inline v4 v_unorm255(v4 x) noexcept {
    const v4 r_hi = v_splat(1.0f / 255.0f);
    const v4 r_lo = v_splat(-2.319175824e-10f);
    const v4 fast = vfmaq_f32(v_mul(x, r_lo), x, r_hi);
    // Preserve signed zero: -0.0 / 255.0 == -0.0.
    return vbslq_f32(vceqq_f32(x, v_splat(0.0f)), x, fast);
}

inline bool mipmap_byte_pixel(const float* const points[4], int count, float* out) noexcept {
    v4 sum = v_splat(0.0f);
    for (int p = 0; p < count; ++p) {
        const v4 value = v_load(points[p]);
        if (!v_all_finite(value)) return false;
        sum = v_add(sum, v_round_even(v_mul(v_clamp_unit(value), v_splat(255.0f))));
    }
    const v4 average = v_mul(sum, v_splat(1.0f / static_cast<float>(count)));
    v_store(out, v_unorm255(v_round_even(average)));
    return true;
}

inline bool mipmap_linear_pixel(const float* const points[4], int count, float* out) noexcept {
    v4 sum = v_splat(0.0f);
    for (int p = 0; p < count; ++p) {
        const v4 value = v_load(points[p]);
        if (!v_all_finite(value)) return false;
        sum = v_add(sum, value);
    }
    if (!v_all_finite(sum)) return false;
    v_store(out, v_mul(sum, v_splat(1.0f / static_cast<float>(count))));
    return true;
}
#elif defined(FUTUREOX_MIPMAP_X86_64)
using v4 = __m128;

inline v4 v_load(const float* p) noexcept { return _mm_loadu_ps(p); }
inline void v_store(float* p, v4 value) noexcept { _mm_storeu_ps(p, value); }
inline v4 v_add(v4 a, v4 b) noexcept { return _mm_add_ps(a, b); }
inline v4 v_mul(v4 a, v4 b) noexcept { return _mm_mul_ps(a, b); }
inline v4 v_div(v4 a, v4 b) noexcept { return _mm_div_ps(a, b); }
inline v4 v_splat(float value) noexcept { return _mm_set1_ps(value); }
inline bool v_all_finite(v4 value) noexcept {
    const __m128i exponent = _mm_and_si128(
        _mm_castps_si128(value), _mm_set1_epi32(0x7f800000));
    const __m128i nonfinite =
        _mm_cmpeq_epi32(exponent, _mm_set1_epi32(0x7f800000));
    return _mm_movemask_epi8(nonfinite) == 0;
}
inline v4 v_clamp_unit(v4 value) noexcept {
    const v4 zero = v_splat(0.0f);
    const v4 one = v_splat(1.0f);
    return _mm_max_ps(zero, _mm_min_ps(one, value));
}
// SSE2 has no round-to-nearest-even instruction, so compute floor for the
// finite [0,255] inputs with truncation and resolve the half-step explicitly.
inline v4 v_round_even(v4 value) noexcept {
    const __m128i truncated = _mm_cvttps_epi32(value);
    const v4 integer = _mm_cvtepi32_ps(truncated);
    const v4 fraction = _mm_sub_ps(value, integer);
    const v4 half = v_splat(0.5f);
    const v4 above_half = _mm_cmpgt_ps(fraction, half);
    const v4 at_half = _mm_cmpeq_ps(fraction, half);
    const __m128i odd = _mm_and_si128(truncated, _mm_set1_epi32(1));
    const __m128i even = _mm_cmpeq_epi32(odd, _mm_setzero_si128());
    const v4 tie_round_up = _mm_and_ps(at_half, _mm_xor_ps(_mm_castsi128_ps(even), _mm_castsi128_ps(_mm_set1_epi32(-1))));
    const v4 increment = _mm_and_ps(_mm_or_ps(above_half, tie_round_up), v_splat(1.0f));
    return _mm_add_ps(integer, increment);
}

inline bool mipmap_byte_pixel(const float* const points[4], int count, float* out) noexcept {
    v4 sum = v_splat(0.0f);
    for (int p = 0; p < count; ++p) {
        const v4 value = v_load(points[p]);
        if (!v_all_finite(value)) return false;
        sum = v_add(sum, v_round_even(v_mul(v_clamp_unit(value), v_splat(255.0f))));
    }
    const v4 average = v_mul(sum, v_splat(1.0f / static_cast<float>(count)));
    v_store(out, v_div(v_round_even(average), v_splat(255.0f)));
    return true;
}

inline bool mipmap_linear_pixel(const float* const points[4], int count, float* out) noexcept {
    v4 sum = v_splat(0.0f);
    for (int p = 0; p < count; ++p) {
        const v4 value = v_load(points[p]);
        if (!v_all_finite(value)) return false;
        sum = v_add(sum, value);
    }
    if (!v_all_finite(sum)) return false;
    v_store(out, v_mul(sum, v_splat(1.0f / static_cast<float>(count))));
    return true;
}
#endif

template <bool BYTE_DOMAIN>
int mipmap_tight(
    const float* src,
    uint32_t src_w,
    uint32_t src_h,
    float* dst
) noexcept {
    if (src == nullptr || dst == nullptr || src_w == 0u || src_h == 0u) {
        return 0;
    }
    const uint32_t out_w = src_w / 2u + (src_w & 1u);
    const uint32_t out_h = src_h / 2u + (src_h & 1u);
    const uint64_t src_pixels = static_cast<uint64_t>(src_w) * src_h;
    const uint64_t dst_pixels = static_cast<uint64_t>(out_w) * out_h;
    if (src_pixels > static_cast<uint64_t>(SIZE_MAX) / (4u * sizeof(float)) ||
        dst_pixels > static_cast<uint64_t>(SIZE_MAX) / (4u * sizeof(float))) {
        return 0;
    }
    uint32_t done_rows = 0u;
    uint32_t done_cols = 0u;
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__)
    if constexpr (BYTE_DOMAIN) {
        const uint32_t full_rows = src_h / 2u;
        const uint32_t pairs = (src_w / 2u) / 2u;
        if (full_rows > 0u && pairs > 0u) {
            bool ok = true;
            for (uint32_t y = 0; y < full_rows; ++y) {
                const size_t top = static_cast<size_t>(2u * y) * src_w * 4u;
                const float* top_row = src + top;
                const float* bottom_row = top_row + static_cast<size_t>(src_w) * 4u;
                float* out_row = dst + static_cast<size_t>(y) * out_w * 4u;
                if (futureox_asm_aarch64_mipmap_byte_2x2(
                        top_row, bottom_row, out_row, pairs) != 0) {
                    ok = false;
                    break;
                }
            }
            if (ok) {
                done_rows = full_rows;
                done_cols = pairs * 2u;
            }
        }
    }
#endif
    const auto write_pixel = [&](uint32_t x, uint32_t y) {
        const uint32_t sy = 2u * y;
        const bool has_bottom = sy + 1u < src_h;
        const uint32_t sx = 2u * x;
        const bool has_right = sx + 1u < src_w;
        const float* points[4];
        int count = 0;
        const size_t top = static_cast<size_t>(sy) * src_w + sx;
        points[count++] = src + top * 4u;
        if (has_right) points[count++] = src + (top + 1u) * 4u;
        if (has_bottom) {
            const size_t bottom = static_cast<size_t>(sy + 1u) * src_w + sx;
            points[count++] = src + bottom * 4u;
            if (has_right) points[count++] = src + (bottom + 1u) * 4u;
        }
        float* out = dst + (static_cast<size_t>(y) * out_w + x) * 4u;
#if defined(FUTUREOX_MIPMAP_NEON) || defined(FUTUREOX_MIPMAP_X86_64)
        const bool handled = BYTE_DOMAIN
            ? mipmap_byte_pixel(points, count, out)
            : mipmap_linear_pixel(points, count, out);
        if (handled) return;
#endif
        if (BYTE_DOMAIN) {
            mipmap_byte_scalar(points, count, out);
        } else {
            mipmap_linear_scalar(points, count, out);
        }
    };
    for (uint32_t y = 0; y < out_h; ++y) {
        const uint32_t first_x = y < done_rows ? done_cols : 0u;
        for (uint32_t x = first_x; x < out_w; ++x) {
            write_pixel(x, y);
        }
    }
    return 1;
}

} // namespace

extern "C" int futureox_cpp_simd_mipmap_byte_tight(
    const float* src_f32x4,
    uint32_t src_w,
    uint32_t src_h,
    float* dst_f32x4
) {
    return mipmap_tight<true>(src_f32x4, src_w, src_h, dst_f32x4);
}

extern "C" int futureox_cpp_simd_mipmap_linear_tight(
    const float* src_f32x4,
    uint32_t src_w,
    uint32_t src_h,
    float* dst_f32x4
) {
    return mipmap_tight<false>(src_f32x4, src_w, src_h, dst_f32x4);
}
