#if defined(__clang__)
#pragma clang fp contract(off)
#endif

#include "box_blur_simd.hpp"
#include "cpu_features.h"

static_assert(sizeof(float) == 4 && alignof(float) == 4, "Box blur SIMD requires 32-bit float");
static_assert(sizeof(double) == 8 && alignof(double) == 8, "Box blur SIMD requires 64-bit double");

#if defined(FUTUREOX_HAVE_AARCH64_ASM)
extern "C" {
void futureox_asm_aarch64_box_blur_exact_rgba_interior(
    const float* entering,
    const float* leaving,
    float* dst,
    size_t count,
    double* sum_inout,
    double denominator
);
void futureox_asm_aarch64_premultiplied_srgb8_to_f32(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
);
}
#endif

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#include "unorm255_simd.hpp"
#define FUTUREOX_BOXBLUR_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#include <immintrin.h>
#include "unorm255_simd.hpp"
#define FUTUREOX_BOXBLUR_X86_64 1
#endif

namespace {

#if !defined(FUTUREOX_HAVE_AARCH64_ASM)
inline uint8_t premul_byte_exact(uint8_t c, uint8_t a) noexcept {
    const uint32_t t = static_cast<uint32_t>(c) * static_cast<uint32_t>(a) + 128u;
    return static_cast<uint8_t>((t + (t >> 8)) >> 8);
}

inline void premultiplied_srgb8_scalar(
    const uint8_t* src,
    float* dst,
    size_t pixel_count
) noexcept {
    for (size_t i = 0; i < pixel_count; ++i) {
        const uint8_t r = src[i * 4u + 0u];
        const uint8_t g = src[i * 4u + 1u];
        const uint8_t b = src[i * 4u + 2u];
        const uint8_t a = src[i * 4u + 3u];
        dst[i * 4u + 0u] = static_cast<float>(premul_byte_exact(r, a)) / 255.0f;
        dst[i * 4u + 1u] = static_cast<float>(premul_byte_exact(g, a)) / 255.0f;
        dst[i * 4u + 2u] = static_cast<float>(premul_byte_exact(b, a)) / 255.0f;
        dst[i * 4u + 3u] = static_cast<float>(a) / 255.0f;
    }
}
#endif

#if defined(FUTUREOX_BOXBLUR_X86_64)
#if defined(__clang__) || defined(__GNUC__)
#define FUTUREOX_BOXBLUR_TARGET_AVX __attribute__((target("avx")))
#define FUTUREOX_BOXBLUR_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_BOXBLUR_TARGET_AVX2_FMA __attribute__((target("avx2,fma")))
#else
#define FUTUREOX_BOXBLUR_TARGET_AVX
#define FUTUREOX_BOXBLUR_TARGET_AVX2
#define FUTUREOX_BOXBLUR_TARGET_AVX2_FMA
#endif

FUTUREOX_BOXBLUR_TARGET_AVX
void box_blur_interior_avx(
    const float* entering,
    const float* leaving,
    float* dst,
    size_t count,
    double sum[4],
    double denominator
) noexcept {
    __m256d acc = _mm256_loadu_pd(sum);
    const __m256d denom = _mm256_set1_pd(denominator);
    size_t i = 0;
    // Unroll by 2 pixels so two 256-bit vdivpd instructions overlap in flight
    // while keeping the exact sequential binary64 sliding-sum update order.
    for (; i + 2u <= count; i += 2u) {
        const __m256d q0 = _mm256_div_pd(acc, denom);
        const __m256d e0 = _mm256_cvtps_pd(_mm_loadu_ps(entering + i * 4u));
        const __m256d l0 = _mm256_cvtps_pd(_mm_loadu_ps(leaving + i * 4u));
        acc = _mm256_sub_pd(_mm256_add_pd(acc, e0), l0);

        const __m256d q1 = _mm256_div_pd(acc, denom);
        const __m256d e1 = _mm256_cvtps_pd(_mm_loadu_ps(entering + (i + 1u) * 4u));
        const __m256d l1 = _mm256_cvtps_pd(_mm_loadu_ps(leaving + (i + 1u) * 4u));
        acc = _mm256_sub_pd(_mm256_add_pd(acc, e1), l1);

        _mm_storeu_ps(dst + i * 4u, _mm256_cvtpd_ps(q0));
        _mm_storeu_ps(dst + (i + 1u) * 4u, _mm256_cvtpd_ps(q1));
    }
    for (; i < count; ++i) {
        const __m256d q = _mm256_div_pd(acc, denom);
        _mm_storeu_ps(dst + i * 4u, _mm256_cvtpd_ps(q));
        const __m256d e = _mm256_cvtps_pd(_mm_loadu_ps(entering + i * 4u));
        const __m256d l = _mm256_cvtps_pd(_mm_loadu_ps(leaving + i * 4u));
        acc = _mm256_sub_pd(_mm256_add_pd(acc, e), l);
    }
    _mm256_storeu_pd(sum, acc);
}

FUTUREOX_BOXBLUR_TARGET_AVX2
void premultiplied_srgb8_avx2(
    const uint8_t* src,
    float* dst,
    size_t pixel_count
) noexcept {
    const __m256i c128 = _mm256_set1_epi16(128);
    const __m256i alpha_shuf = _mm256_setr_epi8(
        6, 7, 6, 7, 6, 7, 6, 7, 14, 15, 14, 15, 14, 15, 14, 15,
        6, 7, 6, 7, 6, 7, 6, 7, 14, 15, 14, 15, 14, 15, 14, 15
    );
    const __m256i keep_alpha_mask = _mm256_setr_epi16(
        0, 0, 0, -1, 0, 0, 0, -1,
        0, 0, 0, -1, 0, 0, 0, -1
    );
    const __m256 v255 = _mm256_set1_ps(255.0f);
    size_t i = 0;
    for (; i + 4u <= pixel_count; i += 4u) {
        const __m128i raw = _mm_loadu_si128(reinterpret_cast<const __m128i*>(src + i * 4u));
        const __m256i px16 = _mm256_cvtepu8_epi16(raw);
        const __m256i alpha16 = _mm256_shuffle_epi8(px16, alpha_shuf);
        const __m256i t = _mm256_add_epi16(_mm256_mullo_epi16(px16, alpha16), c128);
        const __m256i pm16 = _mm256_srli_epi16(_mm256_add_epi16(t, _mm256_srli_epi16(t, 8)), 8);
        // Preserve original alpha in every 4th 16-bit lane.
        const __m256i merged16 = _mm256_or_si256(
            _mm256_andnot_si256(keep_alpha_mask, pm16),
            _mm256_and_si256(keep_alpha_mask, px16)
        );
        const __m128i lo16 = _mm256_castsi256_si128(merged16);
        const __m128i hi16 = _mm256_extracti128_si256(merged16, 1);
        const __m256 f0 = _mm256_div_ps(_mm256_cvtepi32_ps(_mm256_cvtepu16_epi32(lo16)), v255);
        const __m256 f1 = _mm256_div_ps(_mm256_cvtepi32_ps(_mm256_cvtepu16_epi32(hi16)), v255);
        _mm256_storeu_ps(dst + i * 4u, f0);
        _mm256_storeu_ps(dst + i * 4u + 8u, f1);
    }
    premultiplied_srgb8_scalar(src + i * 4u, dst + i * 4u, pixel_count - i);
}

FUTUREOX_BOXBLUR_TARGET_AVX2_FMA
void premultiplied_srgb8_avx2_fma(
    const uint8_t* src,
    float* dst,
    size_t pixel_count
) noexcept {
    const __m256i c128 = _mm256_set1_epi16(128);
    const __m256i alpha_shuf = _mm256_setr_epi8(
        6, 7, 6, 7, 6, 7, 6, 7, 14, 15, 14, 15, 14, 15, 14, 15,
        6, 7, 6, 7, 6, 7, 6, 7, 14, 15, 14, 15, 14, 15, 14, 15
    );
    const __m256i keep_alpha_mask = _mm256_setr_epi16(
        0, 0, 0, -1, 0, 0, 0, -1,
        0, 0, 0, -1, 0, 0, 0, -1
    );
    size_t i = 0;
    for (; i + 4u <= pixel_count; i += 4u) {
        const __m128i raw = _mm_loadu_si128(reinterpret_cast<const __m128i*>(src + i * 4u));
        const __m256i px16 = _mm256_cvtepu8_epi16(raw);
        const __m256i alpha16 = _mm256_shuffle_epi8(px16, alpha_shuf);
        const __m256i t = _mm256_add_epi16(_mm256_mullo_epi16(px16, alpha16), c128);
        const __m256i pm16 = _mm256_srli_epi16(_mm256_add_epi16(t, _mm256_srli_epi16(t, 8)), 8);
        // Preserve original alpha in every 4th 16-bit lane.
        const __m256i merged16 = _mm256_or_si256(
            _mm256_andnot_si256(keep_alpha_mask, pm16),
            _mm256_and_si256(keep_alpha_mask, px16)
        );
        const __m128i lo16 = _mm256_castsi256_si128(merged16);
        const __m128i hi16 = _mm256_extracti128_si256(merged16, 1);
        const __m256 f0 = futureox::unorm255::f32x8_fma(
            _mm256_cvtepi32_ps(_mm256_cvtepu16_epi32(lo16)));
        const __m256 f1 = futureox::unorm255::f32x8_fma(
            _mm256_cvtepi32_ps(_mm256_cvtepu16_epi32(hi16)));
        _mm256_storeu_ps(dst + i * 4u, f0);
        _mm256_storeu_ps(dst + i * 4u + 8u, f1);
    }
    premultiplied_srgb8_scalar(src + i * 4u, dst + i * 4u, pixel_count - i);
}
#endif // FUTUREOX_BOXBLUR_X86_64

void box_blur_interior(
    const float* entering,
    const float* leaving,
    float* dst,
    size_t count,
    double sum[4],
    double denominator
) noexcept {
    if (count == 0u) {
        return;
    }
#if defined(FUTUREOX_HAVE_AARCH64_ASM)
    futureox_asm_aarch64_box_blur_exact_rgba_interior(
        entering, leaving, dst, count, sum, denominator
    );
#elif defined(FUTUREOX_BOXBLUR_NEON)
    float64x2_t s0 = vld1q_f64(sum + 0u);
    float64x2_t s1 = vld1q_f64(sum + 2u);
    const float64x2_t denom = vdupq_n_f64(denominator);
    size_t i = 0;
    for (; i + 2u <= count; i += 2u) {
        const float64x2_t q0_lo = vdivq_f64(s0, denom);
        const float64x2_t q0_hi = vdivq_f64(s1, denom);
        const float32x4_t e0 = vld1q_f32(entering + i * 4u);
        const float32x4_t l0 = vld1q_f32(leaving + i * 4u);
        s0 = vsubq_f64(vaddq_f64(s0, vcvt_f64_f32(vget_low_f32(e0))), vcvt_f64_f32(vget_low_f32(l0)));
        s1 = vsubq_f64(vaddq_f64(s1, vcvt_f64_f32(vget_high_f32(e0))), vcvt_f64_f32(vget_high_f32(l0)));

        const float64x2_t q1_lo = vdivq_f64(s0, denom);
        const float64x2_t q1_hi = vdivq_f64(s1, denom);
        const float32x4_t e1 = vld1q_f32(entering + (i + 1u) * 4u);
        const float32x4_t l1 = vld1q_f32(leaving + (i + 1u) * 4u);
        s0 = vsubq_f64(vaddq_f64(s0, vcvt_f64_f32(vget_low_f32(e1))), vcvt_f64_f32(vget_low_f32(l1)));
        s1 = vsubq_f64(vaddq_f64(s1, vcvt_f64_f32(vget_high_f32(e1))), vcvt_f64_f32(vget_high_f32(l1)));

        vst1q_f32(dst + i * 4u, vcombine_f32(vcvt_f32_f64(q0_lo), vcvt_f32_f64(q0_hi)));
        vst1q_f32(dst + (i + 1u) * 4u, vcombine_f32(vcvt_f32_f64(q1_lo), vcvt_f32_f64(q1_hi)));
    }
    for (; i < count; ++i) {
        const float64x2_t q_lo = vdivq_f64(s0, denom);
        const float64x2_t q_hi = vdivq_f64(s1, denom);
        vst1q_f32(dst + i * 4u, vcombine_f32(vcvt_f32_f64(q_lo), vcvt_f32_f64(q_hi)));
        const float32x4_t e = vld1q_f32(entering + i * 4u);
        const float32x4_t l = vld1q_f32(leaving + i * 4u);
        s0 = vsubq_f64(vaddq_f64(s0, vcvt_f64_f32(vget_low_f32(e))), vcvt_f64_f32(vget_low_f32(l)));
        s1 = vsubq_f64(vaddq_f64(s1, vcvt_f64_f32(vget_high_f32(e))), vcvt_f64_f32(vget_high_f32(l)));
    }
    vst1q_f64(sum + 0u, s0);
    vst1q_f64(sum + 2u, s1);
#elif defined(FUTUREOX_BOXBLUR_X86_64)
    if ((futureox_cpu_features() & FUTUREOX_CPU_X86_AVX) != 0u) {
        box_blur_interior_avx(entering, leaving, dst, count, sum, denominator);
        return;
    }
    __m128d s0 = _mm_loadu_pd(sum + 0u);
    __m128d s1 = _mm_loadu_pd(sum + 2u);
    const __m128d denom = _mm_set1_pd(denominator);
    for (size_t i = 0; i < count; ++i) {
        const __m128 q_lo = _mm_cvtpd_ps(_mm_div_pd(s0, denom));
        const __m128 q_hi = _mm_cvtpd_ps(_mm_div_pd(s1, denom));
        _mm_storeu_ps(dst + i * 4u, _mm_movelh_ps(q_lo, q_hi));
        const __m128 e = _mm_loadu_ps(entering + i * 4u);
        const __m128 l = _mm_loadu_ps(leaving + i * 4u);
        s0 = _mm_sub_pd(_mm_add_pd(s0, _mm_cvtps_pd(e)), _mm_cvtps_pd(l));
        s1 = _mm_sub_pd(
            _mm_add_pd(s1, _mm_cvtps_pd(_mm_movehl_ps(e, e))),
            _mm_cvtps_pd(_mm_movehl_ps(l, l))
        );
    }
    _mm_storeu_pd(sum + 0u, s0);
    _mm_storeu_pd(sum + 2u, s1);
#else
    for (size_t i = 0; i < count; ++i) {
        for (size_t c = 0; c < 4u; ++c) {
            dst[i * 4u + c] = static_cast<float>(sum[c] / denominator);
            sum[c] += static_cast<double>(entering[i * 4u + c]);
            sum[c] -= static_cast<double>(leaving[i * 4u + c]);
        }
    }
#endif
}

inline void emit_rgba_scalar(float* dst, const double sum[4], double denominator) noexcept {
    dst[0] = static_cast<float>(sum[0] / denominator);
    dst[1] = static_cast<float>(sum[1] / denominator);
    dst[2] = static_cast<float>(sum[2] / denominator);
    dst[3] = static_cast<float>(sum[3] / denominator);
}

inline void step_rgba_scalar(double sum[4], const float* entering, const float* leaving) noexcept {
    for (size_t c = 0; c < 4u; ++c) {
        sum[c] += static_cast<double>(entering[c]);
        sum[c] -= static_cast<double>(leaving[c]);
    }
}

} // namespace

extern "C" void futureox_cpp_simd_box_blur_exact_rgba_f32(
    const float* src_f32x4,
    float* dst_f32x4,
    size_t len,
    size_t radius,
    int clamp_edges
) {
    if (len == 0u || src_f32x4 == nullptr || dst_f32x4 == nullptr) {
        return;
    }
    const double denominator = static_cast<double>(2u * radius + 1u);
    double sum[4] = {0.0, 0.0, 0.0, 0.0};

    // Initial window at pixel 0: samples 0..=radius.
    for (size_t index = 0; index <= radius; ++index) {
        const float* pixel = nullptr;
        if (clamp_edges) {
            const size_t clamped = (index < len) ? index : (len - 1u);
            pixel = src_f32x4 + clamped * 4u;
        } else if (index < len) {
            pixel = src_f32x4 + index * 4u;
        } else {
            break;
        }
        sum[0] += static_cast<double>(pixel[0]);
        sum[1] += static_cast<double>(pixel[1]);
        sum[2] += static_cast<double>(pixel[2]);
        sum[3] += static_cast<double>(pixel[3]);
    }
    // Replicated left boundary counts `radius` copies of sample 0.
    if (clamp_edges) {
        for (size_t k = 0; k < radius; ++k) {
            sum[0] += static_cast<double>(src_f32x4[0]);
            sum[1] += static_cast<double>(src_f32x4[1]);
            sum[2] += static_cast<double>(src_f32x4[2]);
            sum[3] += static_cast<double>(src_f32x4[3]);
        }
    }

    const float zeros[4] = {0.0f, 0.0f, 0.0f, 0.0f};
    const size_t leaving = radius < len ? radius : len;
    for (size_t at = 0; at < leaving; ++at) {
        emit_rgba_scalar(dst_f32x4 + at * 4u, sum, denominator);
        const size_t enter_idx = at + radius + 1u;
        if (clamp_edges) {
            const size_t clamped = enter_idx < len ? enter_idx : (len - 1u);
            step_rgba_scalar(sum, src_f32x4 + clamped * 4u, src_f32x4);
        } else if (enter_idx < len) {
            step_rgba_scalar(sum, src_f32x4 + enter_idx * 4u, zeros);
        }
    }

    // Both entering and leaving endpoints strictly inside `[0, len)`.
    const size_t middle_end = len > (radius + 1u) ? (len - radius - 1u) : 0u;
    if (middle_end > radius) {
        const size_t interior_count = middle_end - radius;
        box_blur_interior(
            src_f32x4 + (2u * radius + 1u) * 4u,
            src_f32x4,
            dst_f32x4 + radius * 4u,
            interior_count,
            sum,
            denominator
        );
    }

    // Right edge phase: entering side reaches or passes `len`.
    const size_t right_start = middle_end > leaving ? middle_end : leaving;
    const float* last_pixel = src_f32x4 + (len - 1u) * 4u;
    for (size_t at = right_start; at < len; ++at) {
        emit_rgba_scalar(dst_f32x4 + at * 4u, sum, denominator);
        const size_t leave_idx = at >= radius ? (at - radius) : 0u;
        const float* leave_pixel = src_f32x4 + leave_idx * 4u;
        if (clamp_edges) {
            step_rgba_scalar(sum, last_pixel, leave_pixel);
        } else {
            sum[0] -= static_cast<double>(leave_pixel[0]);
            sum[1] -= static_cast<double>(leave_pixel[1]);
            sum[2] -= static_cast<double>(leave_pixel[2]);
            sum[3] -= static_cast<double>(leave_pixel[3]);
        }
    }
}

extern "C" void futureox_cpp_simd_premultiplied_srgb8_to_f32(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
) {
    if (pixel_count == 0u || src_rgba8 == nullptr || dst_f32x4 == nullptr) {
        return;
    }
#if defined(FUTUREOX_HAVE_AARCH64_ASM)
    futureox_asm_aarch64_premultiplied_srgb8_to_f32(src_rgba8, dst_f32x4, pixel_count);
#elif defined(FUTUREOX_BOXBLUR_NEON)
    const uint16x8_t c128 = vdupq_n_u16(128u);
    size_t i = 0;
    for (; i + 16u <= pixel_count; i += 16u) {
        const uint8x16x4_t in = vld4q_u8(src_rgba8 + i * 4u);
        const uint8x16_t a = in.val[3];
        uint8x16_t channels[4];
        channels[3] = a;
        for (size_t ch = 0; ch < 3u; ++ch) {
            const uint16x8_t lo = vaddq_u16(vmull_u8(vget_low_u8(in.val[ch]), vget_low_u8(a)), c128);
            const uint16x8_t hi = vaddq_u16(vmull_u8(vget_high_u8(in.val[ch]), vget_high_u8(a)), c128);
            const uint8x8_t p_lo = vshrn_n_u16(vaddq_u16(lo, vshrq_n_u16(lo, 8)), 8);
            const uint8x8_t p_hi = vshrn_n_u16(vaddq_u16(hi, vshrq_n_u16(hi, 8)), 8);
            channels[ch] = vcombine_u8(p_lo, p_hi);
        }
        uint16x8_t lo16[4];
        uint16x8_t hi16[4];
        for (size_t ch = 0; ch < 4u; ++ch) {
            lo16[ch] = vmovl_u8(vget_low_u8(channels[ch]));
            hi16[ch] = vmovl_u8(vget_high_u8(channels[ch]));
        }
        float32x4x4_t out0;
        float32x4x4_t out1;
        float32x4x4_t out2;
        float32x4x4_t out3;
        for (size_t ch = 0; ch < 4u; ++ch) {
            out0.val[ch] = futureox::unorm255::f32x4_unorm8(vcvtq_f32_u32(vmovl_u16(vget_low_u16(lo16[ch]))));
            out1.val[ch] = futureox::unorm255::f32x4_unorm8(vcvtq_f32_u32(vmovl_u16(vget_high_u16(lo16[ch]))));
            out2.val[ch] = futureox::unorm255::f32x4_unorm8(vcvtq_f32_u32(vmovl_u16(vget_low_u16(hi16[ch]))));
            out3.val[ch] = futureox::unorm255::f32x4_unorm8(vcvtq_f32_u32(vmovl_u16(vget_high_u16(hi16[ch]))));
        }
        vst4q_f32(dst_f32x4 + (i + 0u) * 4u, out0);
        vst4q_f32(dst_f32x4 + (i + 4u) * 4u, out1);
        vst4q_f32(dst_f32x4 + (i + 8u) * 4u, out2);
        vst4q_f32(dst_f32x4 + (i + 12u) * 4u, out3);
    }
    premultiplied_srgb8_scalar(src_rgba8 + i * 4u, dst_f32x4 + i * 4u, pixel_count - i);
#elif defined(FUTUREOX_BOXBLUR_X86_64)
    const uint64_t features = futureox_cpu_features();
    if (pixel_count >= 4u &&
        (features & (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_FMA)) ==
        (FUTUREOX_CPU_X86_AVX2 | FUTUREOX_CPU_X86_FMA)) {
        premultiplied_srgb8_avx2_fma(src_rgba8, dst_f32x4, pixel_count);
        return;
    }
    if (pixel_count >= 4u && (features & FUTUREOX_CPU_X86_AVX2) != 0u) {
        premultiplied_srgb8_avx2(src_rgba8, dst_f32x4, pixel_count);
        return;
    }
    const __m128i zero = _mm_setzero_si128();
    const __m128i c128 = _mm_set1_epi16(128);
    const __m128i keep_alpha_mask = _mm_setr_epi16(0, 0, 0, -1, 0, 0, 0, -1);
    const __m128 v255 = _mm_set1_ps(255.0f);
    size_t i = 0;
    for (; i + 2u <= pixel_count; i += 2u) {
        const __m128i raw = _mm_loadl_epi64(reinterpret_cast<const __m128i*>(src_rgba8 + i * 4u));
        const __m128i px16 = _mm_unpacklo_epi8(raw, zero);
        const __m128i a_lo = _mm_shufflelo_epi16(px16, _MM_SHUFFLE(3, 3, 3, 3));
        const __m128i alpha16 = _mm_shufflehi_epi16(a_lo, _MM_SHUFFLE(3, 3, 3, 3));
        const __m128i t = _mm_add_epi16(_mm_mullo_epi16(px16, alpha16), c128);
        const __m128i pm16 = _mm_srli_epi16(_mm_add_epi16(t, _mm_srli_epi16(t, 8)), 8);
        const __m128i merged16 = _mm_or_si128(
            _mm_andnot_si128(keep_alpha_mask, pm16),
            _mm_and_si128(keep_alpha_mask, px16)
        );
        const __m128 f0 = _mm_div_ps(_mm_cvtepi32_ps(_mm_unpacklo_epi16(merged16, zero)), v255);
        const __m128 f1 = _mm_div_ps(_mm_cvtepi32_ps(_mm_unpackhi_epi16(merged16, zero)), v255);
        _mm_storeu_ps(dst_f32x4 + i * 4u, f0);
        _mm_storeu_ps(dst_f32x4 + i * 4u + 4u, f1);
    }
    premultiplied_srgb8_scalar(src_rgba8 + i * 4u, dst_f32x4 + i * 4u, pixel_count - i);
#else
    premultiplied_srgb8_scalar(src_rgba8, dst_f32x4, pixel_count);
#endif
}
