// Multi-architecture C++17 SIMD + AArch64 assembly kernels for exact certified
// binary64 4-channel RGBA bilinear interpolation and fused surface tint-atop.
#include "bilinear_tint_simd.hpp"
#include "cpu_features.h"

#include <cmath>
#include <cstdint>
#include <cstring>

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#define FUTUREOX_BT_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#include <immintrin.h>
#if defined(__GNUC__) || defined(__clang__) || defined(_MSC_VER)
#define FUTUREOX_BT_X86_RUNTIME 1
#endif
#define FUTUREOX_BT_SSE2 1
#endif

#if defined(FUTUREOX_BT_X86_RUNTIME)
#if defined(__clang__)
#define FUTUREOX_BT_TARGET_AVX __attribute__((target("avx")))
#define FUTUREOX_BT_TARGET_SSE41 __attribute__((target("sse4.1")))
#elif defined(__GNUC__)
#define FUTUREOX_BT_TARGET_AVX __attribute__((target("avx")))
#define FUTUREOX_BT_TARGET_SSE41 __attribute__((target("sse4.1")))
#else
#define FUTUREOX_BT_TARGET_AVX
#define FUTUREOX_BT_TARGET_SSE41
#endif
#endif

#if defined(FUTUREOX_HAVE_AARCH64_ASM)
extern "C" {
size_t futureox_asm_aarch64_bilinear_row_certified_f32x4(
    const float* top_row,
    const float* bot_row,
    uint64_t max_ix,
    const int32_t* ix_buf,
    const float* u_buf,
    size_t count,
    float* dst_rgba,
    uint8_t* retry_flags,
    double y,
    float opacity
);

void futureox_asm_aarch64_apply_tint_normal_f32x4(
    float* pixels_f32x4,
    size_t pixel_count,
    const float tint[4],
    int quantize_rgba8
);
}
#endif

namespace {

// 128.0 * DBL_EPSILON = 2^-45 (exact match to design-geometry/src/sampling.rs).
constexpr double kBilinearCertEps = 0x1p-45;

#if !defined(FUTUREOX_BT_NEON) && !defined(FUTUREOX_BT_SSE2)
inline uint32_t f32_to_bits(float v) noexcept {
    uint32_t bits = 0u;
    std::memcpy(&bits, &v, sizeof(bits));
    return bits;
}

inline bool f32_is_finite_bits(uint32_t bits) noexcept {
    return (bits & 0x7F800000u) != 0x7F800000u;
}
#endif

#if !defined(FUTUREOX_BT_NEON)
inline float clamp_unit_preserve_nan(float v) noexcept {
    if (v < 0.0f) {
        return 0.0f;
    }
    if (v > 1.0f) {
        return 1.0f;
    }
    return v;
}

// Exact IEEE-754 round-to-nearest-even for `scaled in [-0.0, 255.0]` without
// depending on runtime rounding mode changes or libm `rint`.
inline float round_ties_even_unit255(float scaled) noexcept {
    if (!(scaled == scaled)) {
        return scaled;
    }
    if (scaled == 0.0f) {
        // Preserves `-0.0f` and `+0.0f` identically to Rust `f32::round_ties_even`.
        return scaled;
    }
    const int32_t fl = static_cast<int32_t>(scaled);
    const float frac = scaled - static_cast<float>(fl);
    if (frac > 0.5f) {
        return static_cast<float>(fl + 1);
    }
    if (frac < 0.5f) {
        return static_cast<float>(fl);
    }
    return static_cast<float>((fl & 1) != 0 ? (fl + 1) : fl);
}

inline float quantize_rgba8_scalar(float v) noexcept {
    const float cv = clamp_unit_preserve_nan(v);
    if (!(cv == cv)) {
#if defined(_WIN32)
        // Pixel::rgba8_quantized sanitizes NaN only at this boundary.
        return 0.0f;
#else
        return cv;
#endif
    }
    return round_ties_even_unit255(cv * 255.0f) / 255.0f;
}
#endif

inline bool uv_in_unit_interval(float u, float v) noexcept {
    return (u >= 0.0f && u <= 1.0f) && (v >= 0.0f && v <= 1.0f);
}

#if !defined(FUTUREOX_BT_NEON) && !defined(FUTUREOX_BT_SSE2)
// Scalar 4-channel exact certified bilinear fallback.
inline uint32_t bilinear_certified_scalar(
    const float p0[4],
    const float p1[4],
    const float p2[4],
    const float p3[4],
    float u,
    float v,
    float out_rgba[4]
) noexcept {
    if (!uv_in_unit_interval(u, v)) {
        return 0u;
    }
    const double x = static_cast<double>(u);
    const double y = static_cast<double>(v);
    const double omx = 1.0 - x;
    const double omy = 1.0 - y;
    uint32_t mask = 0u;
    for (int c = 0; c < 4; ++c) {
        const float f0 = p0[c];
        const float f1 = p1[c];
        const float f2 = p2[c];
        const float f3 = p3[c];
        if (!f32_is_finite_bits(f32_to_bits(f0)) ||
            !f32_is_finite_bits(f32_to_bits(f1)) ||
            !f32_is_finite_bits(f32_to_bits(f2)) ||
            !f32_is_finite_bits(f32_to_bits(f3))) {
            continue;
        }
        const double a0 = (f0 == 0.0f) ? 0.0 : static_cast<double>(f0);
        const double a1 = (f1 == 0.0f) ? 0.0 : static_cast<double>(f1);
        const double a2 = (f2 == 0.0f) ? 0.0 : static_cast<double>(f2);
        const double a3 = (f3 == 0.0f) ? 0.0 : static_cast<double>(f3);
        const double left = a0 * omx + a1 * x;
        const double right = a2 * omx + a3 * x;
        const double approx = left * omy + right * y;
        double max_abs = std::fabs(a0);
        const double abs1 = std::fabs(a1);
        const double abs2 = std::fabs(a2);
        const double abs3 = std::fabs(a3);
        if (abs1 > max_abs) max_abs = abs1;
        if (abs2 > max_abs) max_abs = abs2;
        if (abs3 > max_abs) max_abs = abs3;
        const double bound = kBilinearCertEps * max_abs;
        const float lower = static_cast<float>(approx - bound);
        const float upper = static_cast<float>(approx + bound);
        if (f32_to_bits(lower) == f32_to_bits(upper)) {
            out_rgba[c] = lower;
            mask |= (1u << c);
        }
    }
    return mask;
}
#endif

#if defined(FUTUREOX_BT_NEON)
inline uint32_t bilinear_certified_neon(
    const float p0[4],
    const float p1[4],
    const float p2[4],
    const float p3[4],
    float u,
    float v,
    float out_rgba[4]
) noexcept {
    if (!uv_in_unit_interval(u, v)) {
        return 0u;
    }
    const uint32x4_t exp_mask = vdupq_n_u32(0x7F800000u);
    float32x4_t v0 = vld1q_f32(p0);
    float32x4_t v1 = vld1q_f32(p1);
    float32x4_t v2 = vld1q_f32(p2);
    float32x4_t v3 = vld1q_f32(p3);

    const uint32x4_t nf0 = vceqq_u32(vandq_u32(vreinterpretq_u32_f32(v0), exp_mask), exp_mask);
    const uint32x4_t nf1 = vceqq_u32(vandq_u32(vreinterpretq_u32_f32(v1), exp_mask), exp_mask);
    const uint32x4_t nf2 = vceqq_u32(vandq_u32(vreinterpretq_u32_f32(v2), exp_mask), exp_mask);
    const uint32x4_t nf3 = vceqq_u32(vandq_u32(vreinterpretq_u32_f32(v3), exp_mask), exp_mask);
    const uint32x4_t any_nf = vorrq_u32(vorrq_u32(nf0, nf1), vorrq_u32(nf2, nf3));

    // Canonicalize -0.0f -> +0.0f per lane.
    const float32x4_t z = vdupq_n_f32(0.0f);
    v0 = vbslq_f32(vceqq_f32(v0, z), z, v0);
    v1 = vbslq_f32(vceqq_f32(v1, z), z, v1);
    v2 = vbslq_f32(vceqq_f32(v2, z), z, v2);
    v3 = vbslq_f32(vceqq_f32(v3, z), z, v3);

    const float64x2_t vx = vdupq_n_f64(static_cast<double>(u));
    const float64x2_t vy = vdupq_n_f64(static_cast<double>(v));
    const float64x2_t vomx = vdupq_n_f64(1.0 - static_cast<double>(u));
    const float64x2_t vomy = vdupq_n_f64(1.0 - static_cast<double>(v));
    const float64x2_t veps = vdupq_n_f64(kBilinearCertEps);

    // Low 2 channels (R, G)
    const float64x2_t a0_lo = vcvt_f64_f32(vget_low_f32(v0));
    const float64x2_t a1_lo = vcvt_f64_f32(vget_low_f32(v1));
    const float64x2_t a2_lo = vcvt_f64_f32(vget_low_f32(v2));
    const float64x2_t a3_lo = vcvt_f64_f32(vget_low_f32(v3));
    const float64x2_t left_lo = vaddq_f64(vmulq_f64(a0_lo, vomx), vmulq_f64(a1_lo, vx));
    const float64x2_t right_lo = vaddq_f64(vmulq_f64(a2_lo, vomx), vmulq_f64(a3_lo, vx));
    const float64x2_t approx_lo = vaddq_f64(vmulq_f64(left_lo, vomy), vmulq_f64(right_lo, vy));
    const float64x2_t max_lo = vmaxq_f64(
        vmaxq_f64(vabsq_f64(a0_lo), vabsq_f64(a1_lo)),
        vmaxq_f64(vabsq_f64(a2_lo), vabsq_f64(a3_lo))
    );
    const float64x2_t bound_lo = vmulq_f64(veps, max_lo);
    const float32x2_t lo_min = vcvt_f32_f64(vsubq_f64(approx_lo, bound_lo));
    const float32x2_t lo_max = vcvt_f32_f64(vaddq_f64(approx_lo, bound_lo));

    // High 2 channels (B, A)
    const float64x2_t a0_hi = vcvt_high_f64_f32(v0);
    const float64x2_t a1_hi = vcvt_high_f64_f32(v1);
    const float64x2_t a2_hi = vcvt_high_f64_f32(v2);
    const float64x2_t a3_hi = vcvt_high_f64_f32(v3);
    const float64x2_t left_hi = vaddq_f64(vmulq_f64(a0_hi, vomx), vmulq_f64(a1_hi, vx));
    const float64x2_t right_hi = vaddq_f64(vmulq_f64(a2_hi, vomx), vmulq_f64(a3_hi, vx));
    const float64x2_t approx_hi = vaddq_f64(vmulq_f64(left_hi, vomy), vmulq_f64(right_hi, vy));
    const float64x2_t max_hi = vmaxq_f64(
        vmaxq_f64(vabsq_f64(a0_hi), vabsq_f64(a1_hi)),
        vmaxq_f64(vabsq_f64(a2_hi), vabsq_f64(a3_hi))
    );
    const float64x2_t bound_hi = vmulq_f64(veps, max_hi);
    const float32x4_t lower = vcvt_high_f32_f64(lo_min, vsubq_f64(approx_hi, bound_hi));
    const float32x4_t upper = vcvt_high_f32_f64(lo_max, vaddq_f64(approx_hi, bound_hi));

    const uint32x4_t eq = vceqq_u32(vreinterpretq_u32_f32(lower), vreinterpretq_u32_f32(upper));
    const uint32x4_t cert = vbicq_u32(eq, any_nf);
    vst1q_f32(out_rgba, lower);
    static constexpr uint32_t kLaneBits[4] = {1u, 2u, 4u, 8u};
    return vaddvq_u32(vandq_u32(cert, vld1q_u32(kLaneBits)));
}
#endif

#if defined(FUTUREOX_BT_X86_RUNTIME)
FUTUREOX_BT_TARGET_AVX
uint32_t bilinear_certified_avx(
    const float p0[4],
    const float p1[4],
    const float p2[4],
    const float p3[4],
    float u,
    float v,
    float out_rgba[4]
) noexcept {
    if (!uv_in_unit_interval(u, v)) {
        return 0u;
    }
    const __m128i exp_mask = _mm_set1_epi32(0x7F800000);
    __m128 f0 = _mm_loadu_ps(p0);
    __m128 f1 = _mm_loadu_ps(p1);
    __m128 f2 = _mm_loadu_ps(p2);
    __m128 f3 = _mm_loadu_ps(p3);
    const __m128i nf0 = _mm_cmpeq_epi32(_mm_and_si128(_mm_castps_si128(f0), exp_mask), exp_mask);
    const __m128i nf1 = _mm_cmpeq_epi32(_mm_and_si128(_mm_castps_si128(f1), exp_mask), exp_mask);
    const __m128i nf2 = _mm_cmpeq_epi32(_mm_and_si128(_mm_castps_si128(f2), exp_mask), exp_mask);
    const __m128i nf3 = _mm_cmpeq_epi32(_mm_and_si128(_mm_castps_si128(f3), exp_mask), exp_mask);
    const __m128i any_nf = _mm_or_si128(_mm_or_si128(nf0, nf1), _mm_or_si128(nf2, nf3));

    const __m128 z = _mm_setzero_ps();
    f0 = _mm_andnot_ps(_mm_cmpeq_ps(f0, z), f0);
    f1 = _mm_andnot_ps(_mm_cmpeq_ps(f1, z), f1);
    f2 = _mm_andnot_ps(_mm_cmpeq_ps(f2, z), f2);
    f3 = _mm_andnot_ps(_mm_cmpeq_ps(f3, z), f3);

    const __m256d a0 = _mm256_cvtps_pd(f0);
    const __m256d a1 = _mm256_cvtps_pd(f1);
    const __m256d a2 = _mm256_cvtps_pd(f2);
    const __m256d a3 = _mm256_cvtps_pd(f3);

    const __m256d vx = _mm256_set1_pd(static_cast<double>(u));
    const __m256d vy = _mm256_set1_pd(static_cast<double>(v));
    const __m256d vomx = _mm256_set1_pd(1.0 - static_cast<double>(u));
    const __m256d vomy = _mm256_set1_pd(1.0 - static_cast<double>(v));
    const __m256d veps = _mm256_set1_pd(kBilinearCertEps);
    const __m256d sign_clear = _mm256_castsi256_pd(_mm256_set1_epi64x(0x7FFFFFFFFFFFFFFFLL));

    const __m256d left = _mm256_add_pd(_mm256_mul_pd(a0, vomx), _mm256_mul_pd(a1, vx));
    const __m256d right = _mm256_add_pd(_mm256_mul_pd(a2, vomx), _mm256_mul_pd(a3, vx));
    const __m256d approx = _mm256_add_pd(_mm256_mul_pd(left, vomy), _mm256_mul_pd(right, vy));
    const __m256d max_abs = _mm256_max_pd(
        _mm256_max_pd(_mm256_and_pd(a0, sign_clear), _mm256_and_pd(a1, sign_clear)),
        _mm256_max_pd(_mm256_and_pd(a2, sign_clear), _mm256_and_pd(a3, sign_clear))
    );
    const __m256d bound = _mm256_mul_pd(veps, max_abs);
    const __m128 lower = _mm256_cvtpd_ps(_mm256_sub_pd(approx, bound));
    const __m128 upper = _mm256_cvtpd_ps(_mm256_add_pd(approx, bound));
    const __m128i eq = _mm_cmpeq_epi32(_mm_castps_si128(lower), _mm_castps_si128(upper));
    const __m128i cert = _mm_andnot_si128(any_nf, eq);
    _mm_storeu_ps(out_rgba, lower);
    return static_cast<uint32_t>(_mm_movemask_ps(_mm_castsi128_ps(cert)));
}

FUTUREOX_BT_TARGET_AVX
size_t bilinear_row_certified_avx(
    const float* top_row,
    const float* bot_row,
    uint64_t max_ix,
    const int32_t* ix_buf,
    const float* u_buf,
    size_t count,
    double y,
    float opacity,
    float* dst_rgba,
    uint8_t* retry_flags
) noexcept {
    const __m128i exp_mask = _mm_set1_epi32(0x7F800000);
    const __m128 z = _mm_setzero_ps();
    const __m128 vop = _mm_set1_ps(opacity);
    const __m256d vy = _mm256_set1_pd(y);
    const __m256d vomy = _mm256_set1_pd(1.0 - y);
    const __m256d veps = _mm256_set1_pd(kBilinearCertEps);
    const __m256d sign_clear = _mm256_castsi256_pd(_mm256_set1_epi64x(0x7FFFFFFFFFFFFFFFLL));
    size_t retries = 0u;
    for (size_t i = 0u; i < count; ++i) {
        const int64_t ix = static_cast<int64_t>(ix_buf[i]);
        const float u = u_buf[i];
        if (static_cast<uint64_t>(ix) >= max_ix || !(u >= 0.0f && u <= 1.0f)) {
            retry_flags[i] = 1u;
            ++retries;
            continue;
        }
        const size_t off = static_cast<size_t>(ix) * 4u;
        __m128 f0 = _mm_loadu_ps(top_row + off);
        __m128 f1 = _mm_loadu_ps(top_row + off + 4u);
        __m128 f2 = _mm_loadu_ps(bot_row + off);
        __m128 f3 = _mm_loadu_ps(bot_row + off + 4u);
        const __m128i nf = _mm_or_si128(
            _mm_or_si128(
                _mm_cmpeq_epi32(_mm_and_si128(_mm_castps_si128(f0), exp_mask), exp_mask),
                _mm_cmpeq_epi32(_mm_and_si128(_mm_castps_si128(f1), exp_mask), exp_mask)
            ),
            _mm_or_si128(
                _mm_cmpeq_epi32(_mm_and_si128(_mm_castps_si128(f2), exp_mask), exp_mask),
                _mm_cmpeq_epi32(_mm_and_si128(_mm_castps_si128(f3), exp_mask), exp_mask)
            )
        );
        if (_mm_movemask_epi8(nf) != 0) {
            retry_flags[i] = 1u;
            ++retries;
            continue;
        }
        f0 = _mm_andnot_ps(_mm_cmpeq_ps(f0, z), f0);
        f1 = _mm_andnot_ps(_mm_cmpeq_ps(f1, z), f1);
        f2 = _mm_andnot_ps(_mm_cmpeq_ps(f2, z), f2);
        f3 = _mm_andnot_ps(_mm_cmpeq_ps(f3, z), f3);

        const __m256d a0 = _mm256_cvtps_pd(f0);
        const __m256d a1 = _mm256_cvtps_pd(f1);
        const __m256d a2 = _mm256_cvtps_pd(f2);
        const __m256d a3 = _mm256_cvtps_pd(f3);
        const __m256d vx = _mm256_set1_pd(static_cast<double>(u));
        const __m256d vomx = _mm256_set1_pd(1.0 - static_cast<double>(u));
        const __m256d left = _mm256_add_pd(_mm256_mul_pd(a0, vomx), _mm256_mul_pd(a1, vx));
        const __m256d right = _mm256_add_pd(_mm256_mul_pd(a2, vomx), _mm256_mul_pd(a3, vx));
        const __m256d approx = _mm256_add_pd(_mm256_mul_pd(left, vomy), _mm256_mul_pd(right, vy));
        const __m256d max_abs = _mm256_max_pd(
            _mm256_max_pd(_mm256_and_pd(a0, sign_clear), _mm256_and_pd(a1, sign_clear)),
            _mm256_max_pd(_mm256_and_pd(a2, sign_clear), _mm256_and_pd(a3, sign_clear))
        );
        const __m256d bound = _mm256_mul_pd(veps, max_abs);
        const __m128 lower = _mm256_cvtpd_ps(_mm256_sub_pd(approx, bound));
        const __m128 upper = _mm256_cvtpd_ps(_mm256_add_pd(approx, bound));
        const __m128i eq = _mm_cmpeq_epi32(_mm_castps_si128(lower), _mm_castps_si128(upper));
        if (_mm_movemask_ps(_mm_castsi128_ps(eq)) != 0xF) {
            retry_flags[i] = 1u;
            ++retries;
            continue;
        }
        _mm_storeu_ps(dst_rgba + i * 4u, _mm_mul_ps(lower, vop));
        retry_flags[i] = 0u;
    }
    return retries;
}

FUTUREOX_BT_TARGET_SSE41
void apply_tint_sse41(
    float* pixels_f32x4,
    size_t pixel_count,
    const float tint[4],
    uint32_t mode,
    int quantize_rgba8
) noexcept {
    const __m128 vt = _mm_loadu_ps(tint);
    const __m128 vinv = _mm_set1_ps(1.0f - tint[3]);
    const __m128 vzero = _mm_setzero_ps();
    const __m128 vone = _mm_set1_ps(1.0f);
    const __m128 v255 = _mm_set1_ps(255.0f);
    for (size_t i = 0u; i < pixel_count; ++i) {
        float* ptr = pixels_f32x4 + i * 4u;
        const __m128 p = _mm_loadu_ps(ptr);
        const __m128 da = _mm_shuffle_ps(p, p, _MM_SHUFFLE(3, 3, 3, 3));
        const __m128 active = _mm_cmpgt_ps(da, vzero);
        if (_mm_movemask_ps(active) == 0) {
            continue;
        }
        __m128 tinted;
        if (mode == FUTUREOX_TINT_MODE_NORMAL) {
            tinted = _mm_add_ps(_mm_mul_ps(vt, da), _mm_mul_ps(p, vinv));
        } else {
            // PlusLighter: `min(p + tint * da, da)`. Since `da > 0`, `_mm_min_ps(sum, da)`
            // returns `da` when `sum` is NaN, matching Rust `f32::min` bit-for-bit.
            tinted = _mm_min_ps(_mm_add_ps(p, _mm_mul_ps(vt, da)), da);
        }
        // Keep alpha channel identical to `da` bit-for-bit.
        tinted = _mm_blend_ps(tinted, p, 0x8);
        if (quantize_rgba8 != 0) {
#if defined(_WIN32)
            // Ordered >= keeps signed zero. Negative and unordered lanes
            // become +0, matching Pixel::rgba8_quantized's sanitize_unit.
            const __m128 ge0 = _mm_and_ps(tinted, _mm_cmpge_ps(tinted, vzero));
#else
            const __m128 ge0 = _mm_blendv_ps(tinted, vzero, _mm_cmplt_ps(tinted, vzero));
#endif
            const __m128 clamped = _mm_blendv_ps(ge0, vone, _mm_cmpgt_ps(ge0, vone));
            const __m128 rounded = _mm_round_ps(
                _mm_mul_ps(clamped, v255),
                _MM_FROUND_TO_NEAREST_INT | _MM_FROUND_NO_EXC
            );
            tinted = _mm_div_ps(rounded, v255);
        }
        _mm_storeu_ps(ptr, tinted);
    }
}
#endif

#if defined(FUTUREOX_BT_SSE2)
inline uint32_t bilinear_certified_sse2(
    const float p0[4],
    const float p1[4],
    const float p2[4],
    const float p3[4],
    float u,
    float v,
    float out_rgba[4]
) noexcept {
    if (!uv_in_unit_interval(u, v)) {
        return 0u;
    }
    const __m128i exp_mask = _mm_set1_epi32(0x7F800000);
    __m128 f0 = _mm_loadu_ps(p0);
    __m128 f1 = _mm_loadu_ps(p1);
    __m128 f2 = _mm_loadu_ps(p2);
    __m128 f3 = _mm_loadu_ps(p3);
    const __m128i nf0 = _mm_cmpeq_epi32(_mm_and_si128(_mm_castps_si128(f0), exp_mask), exp_mask);
    const __m128i nf1 = _mm_cmpeq_epi32(_mm_and_si128(_mm_castps_si128(f1), exp_mask), exp_mask);
    const __m128i nf2 = _mm_cmpeq_epi32(_mm_and_si128(_mm_castps_si128(f2), exp_mask), exp_mask);
    const __m128i nf3 = _mm_cmpeq_epi32(_mm_and_si128(_mm_castps_si128(f3), exp_mask), exp_mask);
    const __m128i any_nf = _mm_or_si128(_mm_or_si128(nf0, nf1), _mm_or_si128(nf2, nf3));

    const __m128 z = _mm_setzero_ps();
    f0 = _mm_andnot_ps(_mm_cmpeq_ps(f0, z), f0);
    f1 = _mm_andnot_ps(_mm_cmpeq_ps(f1, z), f1);
    f2 = _mm_andnot_ps(_mm_cmpeq_ps(f2, z), f2);
    f3 = _mm_andnot_ps(_mm_cmpeq_ps(f3, z), f3);

    const __m128d vx = _mm_set1_pd(static_cast<double>(u));
    const __m128d vy = _mm_set1_pd(static_cast<double>(v));
    const __m128d vomx = _mm_set1_pd(1.0 - static_cast<double>(u));
    const __m128d vomy = _mm_set1_pd(1.0 - static_cast<double>(v));
    const __m128d veps = _mm_set1_pd(kBilinearCertEps);
    const __m128d sign_clear = _mm_castsi128_pd(_mm_set1_epi64x(0x7FFFFFFFFFFFFFFFLL));

    auto eval2 = [&](__m128d a0, __m128d a1, __m128d a2, __m128d a3, __m128& lo_out, __m128& hi_out) {
        const __m128d left = _mm_add_pd(_mm_mul_pd(a0, vomx), _mm_mul_pd(a1, vx));
        const __m128d right = _mm_add_pd(_mm_mul_pd(a2, vomx), _mm_mul_pd(a3, vx));
        const __m128d approx = _mm_add_pd(_mm_mul_pd(left, vomy), _mm_mul_pd(right, vy));
        const __m128d max_abs = _mm_max_pd(
            _mm_max_pd(_mm_and_pd(a0, sign_clear), _mm_and_pd(a1, sign_clear)),
            _mm_max_pd(_mm_and_pd(a2, sign_clear), _mm_and_pd(a3, sign_clear))
        );
        const __m128d bound = _mm_mul_pd(veps, max_abs);
        lo_out = _mm_cvtpd_ps(_mm_sub_pd(approx, bound));
        hi_out = _mm_cvtpd_ps(_mm_add_pd(approx, bound));
    };

    __m128 lo0, hi0, lo1, hi1;
    eval2(_mm_cvtps_pd(f0), _mm_cvtps_pd(f1), _mm_cvtps_pd(f2), _mm_cvtps_pd(f3), lo0, hi0);
    eval2(
        _mm_cvtps_pd(_mm_movehl_ps(f0, f0)),
        _mm_cvtps_pd(_mm_movehl_ps(f1, f1)),
        _mm_cvtps_pd(_mm_movehl_ps(f2, f2)),
        _mm_cvtps_pd(_mm_movehl_ps(f3, f3)),
        lo1,
        hi1
    );
    const __m128 lower = _mm_movelh_ps(lo0, lo1);
    const __m128 upper = _mm_movelh_ps(hi0, hi1);
    const __m128i eq = _mm_cmpeq_epi32(_mm_castps_si128(lower), _mm_castps_si128(upper));
    const __m128i cert = _mm_andnot_si128(any_nf, eq);
    _mm_storeu_ps(out_rgba, lower);
    return static_cast<uint32_t>(_mm_movemask_ps(_mm_castsi128_ps(cert)));
}
#endif

#if !defined(FUTUREOX_BT_NEON)
void apply_tint_scalar(
    float* pixels_f32x4,
    size_t pixel_count,
    const float tint[4],
    uint32_t mode,
    int quantize_rgba8
) noexcept {
    const float tr = tint[0];
    const float tg = tint[1];
    const float tb = tint[2];
    const float sa = tint[3];
    const float inv = 1.0f - sa;
    for (size_t i = 0u; i < pixel_count; ++i) {
        float* p = pixels_f32x4 + i * 4u;
        const float da = p[3];
        if (!(da > 0.0f)) {
            continue;
        }
        float out[4];
        if (mode == FUTUREOX_TINT_MODE_NORMAL) {
            out[0] = tr * da + p[0] * inv;
            out[1] = tg * da + p[1] * inv;
            out[2] = tb * da + p[2] * inv;
            out[3] = da;
        } else {
            const float r = p[0] + tr * da;
            const float g = p[1] + tg * da;
            const float b = p[2] + tb * da;
            out[0] = (r < da) ? r : da;
            out[1] = (g < da) ? g : da;
            out[2] = (b < da) ? b : da;
            out[3] = da;
        }
        if (quantize_rgba8 != 0) {
            out[0] = quantize_rgba8_scalar(out[0]);
            out[1] = quantize_rgba8_scalar(out[1]);
            out[2] = quantize_rgba8_scalar(out[2]);
            out[3] = quantize_rgba8_scalar(out[3]);
        }
        p[0] = out[0];
        p[1] = out[1];
        p[2] = out[2];
        p[3] = out[3];
    }
}
#endif

} // namespace

extern "C" uint32_t futureox_cpp_simd_bilinear_certified_rgba_f32(
    const float p0[4],
    const float p1[4],
    const float p2[4],
    const float p3[4],
    float u,
    float v,
    float out_rgba[4]
) {
    if (p0 == nullptr || p1 == nullptr || p2 == nullptr || p3 == nullptr || out_rgba == nullptr) {
        return 0u;
    }
#if defined(FUTUREOX_BT_NEON)
    return bilinear_certified_neon(p0, p1, p2, p3, u, v, out_rgba);
#elif defined(FUTUREOX_BT_SSE2)
#if defined(FUTUREOX_BT_X86_RUNTIME)
    if ((futureox_cpu_features() & FUTUREOX_CPU_X86_AVX) != 0u) {
        return bilinear_certified_avx(p0, p1, p2, p3, u, v, out_rgba);
    }
#endif
    return bilinear_certified_sse2(p0, p1, p2, p3, u, v, out_rgba);
#else
    return bilinear_certified_scalar(p0, p1, p2, p3, u, v, out_rgba);
#endif
}

extern "C" size_t futureox_cpp_simd_bilinear_row_certified_f32x4(
    const float* src_rgba,
    size_t src_width,
    size_t src_height,
    int32_t iy,
    float v,
    const int32_t* ix_buf,
    const float* u_buf,
    size_t count,
    float opacity,
    float* dst_rgba,
    uint8_t* retry_flags
) {
    if (count == 0u) {
        return 0u;
    }
    if (src_rgba == nullptr || ix_buf == nullptr || u_buf == nullptr ||
        dst_rgba == nullptr || retry_flags == nullptr) {
        return count;
    }
    // Fail-closed: boundary rows, degenerate source sizes, or invalid `v` flag all pixels.
    if (src_width < 2u || src_height < 2u || iy < 0 ||
        static_cast<size_t>(iy) + 1u >= src_height || !(v >= 0.0f && v <= 1.0f)) {
        std::memset(retry_flags, 1, count);
        return count;
    }
    const size_t row_floats = src_width * 4u;
    const float* top_row = src_rgba + static_cast<size_t>(iy) * row_floats;
    const float* bot_row = top_row + row_floats;
    const uint64_t max_ix = static_cast<uint64_t>(src_width - 1u);

#if defined(FUTUREOX_HAVE_AARCH64_ASM)
    return futureox_asm_aarch64_bilinear_row_certified_f32x4(
        top_row,
        bot_row,
        max_ix,
        ix_buf,
        u_buf,
        count,
        dst_rgba,
        retry_flags,
        static_cast<double>(v),
        opacity
    );
#elif defined(FUTUREOX_BT_X86_RUNTIME)
    if ((futureox_cpu_features() & FUTUREOX_CPU_X86_AVX) != 0u) {
        return bilinear_row_certified_avx(
            top_row,
            bot_row,
            max_ix,
            ix_buf,
            u_buf,
            count,
            static_cast<double>(v),
            opacity,
            dst_rgba,
            retry_flags
        );
    }
#endif

    size_t retries = 0u;
    for (size_t i = 0u; i < count; ++i) {
        const int64_t ix = static_cast<int64_t>(ix_buf[i]);
        if (static_cast<uint64_t>(ix) >= max_ix) {
            retry_flags[i] = 1u;
            ++retries;
            continue;
        }
        const size_t off = static_cast<size_t>(ix) * 4u;
        float sample[4];
        const uint32_t mask = futureox_cpp_simd_bilinear_certified_rgba_f32(
            top_row + off,
            top_row + off + 4u,
            bot_row + off,
            bot_row + off + 4u,
            u_buf[i],
            v,
            sample
        );
        if (mask != 0xFu) {
            retry_flags[i] = 1u;
            ++retries;
            continue;
        }
        dst_rgba[i * 4u + 0u] = sample[0] * opacity;
        dst_rgba[i * 4u + 1u] = sample[1] * opacity;
        dst_rgba[i * 4u + 2u] = sample[2] * opacity;
        dst_rgba[i * 4u + 3u] = sample[3] * opacity;
        retry_flags[i] = 0u;
    }
    return retries;
}

extern "C" int futureox_cpp_simd_apply_tint_f32x4(
    float* pixels_f32x4,
    size_t pixel_count,
    const float tint[4],
    uint32_t mode,
    int quantize_rgba8
) {
    if (mode != FUTUREOX_TINT_MODE_NORMAL && mode != FUTUREOX_TINT_MODE_PLUS_LIGHTER) {
        return 0;
    }
    if (pixel_count == 0u) {
        return 1;
    }
    if (pixels_f32x4 == nullptr || tint == nullptr) {
        return 0;
    }
    // Match `Surface::apply_tint`: non-positive or NaN tint alpha is a no-op.
    if (!(tint[3] > 0.0f)) {
        return 1;
    }

#if defined(FUTUREOX_HAVE_AARCH64_ASM)
    if (mode == FUTUREOX_TINT_MODE_NORMAL) {
        futureox_asm_aarch64_apply_tint_normal_f32x4(
            pixels_f32x4,
            pixel_count,
            tint,
            quantize_rgba8
        );
        return 1;
    }
#endif

#if defined(FUTUREOX_BT_NEON)
    // Exact for integer lanes 0..=255: compensated multiply is bit-identical to
    // IEEE f32(x)/255.0f for every byte value while avoiding a vector fdiv.
    auto unorm255 = [](float32x4_t x) noexcept -> float32x4_t {
        const float32x4_t r_hi = vdupq_n_f32(1.0f / 255.0f);
        const float32x4_t r_lo = vdupq_n_f32(-2.319175824e-10f);
        const float32x4_t fast = vfmaq_f32(vmulq_f32(x, r_lo), x, r_hi);
        // Preserve signed zero: -0.0 / 255.0 == -0.0.
        return vbslq_f32(vceqq_f32(x, vdupq_n_f32(0.0f)), x, fast);
    };
    const float32x4_t vt = vld1q_f32(tint);
    const float32x4_t vinv = vdupq_n_f32(1.0f - tint[3]);
    const float32x4_t vzero = vdupq_n_f32(0.0f);
    const float32x4_t vone = vdupq_n_f32(1.0f);
    const float32x4_t v255 = vdupq_n_f32(255.0f);
    for (size_t i = 0u; i < pixel_count; ++i) {
        float* ptr = pixels_f32x4 + i * 4u;
        const float32x4_t p = vld1q_f32(ptr);
        const float32x4_t da = vdupq_laneq_f32(p, 3);
        const uint32x4_t active = vcgtq_f32(da, vzero);
        if (vgetq_lane_u32(active, 0) == 0u) {
            continue;
        }
        float32x4_t tinted;
        if (mode == FUTUREOX_TINT_MODE_NORMAL) {
            tinted = vaddq_f32(vmulq_f32(vt, da), vmulq_f32(p, vinv));
        } else {
            // Since `da > 0.0f`, `vminnmq_f32(sum, da)` returns `da` on NaN sum,
            // matching Rust `f32::min` bit-for-bit.
            tinted = vminnmq_f32(vaddq_f32(p, vmulq_f32(vt, da)), da);
        }
        tinted = vsetq_lane_f32(vgetq_lane_f32(p, 3), tinted, 3);
        if (quantize_rgba8 != 0) {
#if defined(_WIN32)
            const float32x4_t ge0 = vbslq_f32(vcgeq_f32(tinted, vzero), tinted, vzero);
#else
            const float32x4_t ge0 = vbslq_f32(vcltq_f32(tinted, vzero), vzero, tinted);
#endif
            const float32x4_t clamped = vbslq_f32(vcgtq_f32(ge0, vone), vone, ge0);
            const float32x4_t rounded = vrndnq_f32(vmulq_f32(clamped, v255));
            tinted = unorm255(rounded);
        }
        vst1q_f32(ptr, tinted);
    }
    return 1;
#elif defined(FUTUREOX_BT_X86_RUNTIME)
    if ((futureox_cpu_features() & FUTUREOX_CPU_X86_SSE41) != 0u) {
        apply_tint_sse41(pixels_f32x4, pixel_count, tint, mode, quantize_rgba8);
        return 1;
    }
    apply_tint_scalar(pixels_f32x4, pixel_count, tint, mode, quantize_rgba8);
    return 1;
#else
    apply_tint_scalar(pixels_f32x4, pixel_count, tint, mode, quantize_rgba8);
    return 1;
#endif
}
