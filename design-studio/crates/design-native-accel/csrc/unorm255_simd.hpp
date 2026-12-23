#ifndef FUTUREOX_UNORM255_SIMD_HPP
#define FUTUREOX_UNORM255_SIMD_HPP

// Exact binary32 conversion for integer operands in 0..=255.
//
// IEEE-754 f32(x) / 255.0f equals fl(x * (1/255) + x * r_lo) for every byte
// value x, where r_lo is the next float below the rounded reciprocal. The
// product x * r_lo is tiny and fixed before the fused multiply-add, so the
// result needs one fdiv-free multiply + FMA and is bit-identical to division.
// For general float lanes (x86 helpers), signed zero must stay signed
// (-0.0 / 255.0 == -0.0), so the zero lane keeps its input; all non-zero
// integer lanes have the exact result from the FMA. The NEON helper is only
// used for lanes converted from unsigned bytes (always +0.0, never -0.0), so
// the fused reciprocal correction needs no zero-lane blend there.
// These helpers only accept finite integer inputs (callers fall back to the
// divide path for NaN/Inf lanes whose bit payload must be preserved).
#if defined(__x86_64__) || defined(_M_X64)
#include <immintrin.h>
#endif
#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#endif

#if defined(__x86_64__) || defined(_M_X64)
#if defined(__clang__)
#define FUTUREOX_UNORM255_AVX_TARGET __attribute__((target("avx,fma")))
#define FUTUREOX_UNORM255_AVX2_TARGET __attribute__((target("avx2,sse4.1,fma")))
#define FUTUREOX_UNORM255_AVX512_TARGET __attribute__((target("avx512f,fma,evex512")))
#elif defined(__GNUC__)
#define FUTUREOX_UNORM255_AVX_TARGET __attribute__((target("avx,fma")))
#define FUTUREOX_UNORM255_AVX2_TARGET __attribute__((target("avx2,sse4.1,fma")))
#define FUTUREOX_UNORM255_AVX512_TARGET __attribute__((target("avx512f,fma")))
#else
#define FUTUREOX_UNORM255_AVX_TARGET
#define FUTUREOX_UNORM255_AVX2_TARGET
#define FUTUREOX_UNORM255_AVX512_TARGET
#endif

#endif

namespace futureox::unorm255 {

#if defined(__x86_64__) || defined(_M_X64)
inline FUTUREOX_UNORM255_AVX_TARGET __m128 f32x4_fma(__m128 x) noexcept {
    const __m128 r_hi = _mm_set1_ps(1.0f / 255.0f);
    const __m128 r_lo = _mm_set1_ps(-2.319175824e-10f);
    const __m128 fast = _mm_fmadd_ps(x, r_hi, _mm_mul_ps(x, r_lo));
    return _mm_blendv_ps(fast, x, _mm_cmpeq_ps(x, _mm_setzero_ps()));
}

inline FUTUREOX_UNORM255_AVX2_TARGET __m256 f32x8_fma(__m256 x) noexcept {
    const __m256 r_hi = _mm256_set1_ps(1.0f / 255.0f);
    const __m256 r_lo = _mm256_set1_ps(-2.319175824e-10f);
    const __m256 fast = _mm256_fmadd_ps(x, r_hi, _mm256_mul_ps(x, r_lo));
    return _mm256_blendv_ps(fast, x, _mm256_cmp_ps(x, _mm256_setzero_ps(), _CMP_EQ_OQ));
}

inline FUTUREOX_UNORM255_AVX512_TARGET __m512 f32x16_fma(__m512 x) noexcept {
    const __m512 r_hi = _mm512_set1_ps(1.0f / 255.0f);
    const __m512 r_lo = _mm512_set1_ps(-2.319175824e-10f);
    const __m512 fast = _mm512_fmadd_ps(x, r_hi, _mm512_mul_ps(x, r_lo));
    return _mm512_mask_mov_ps(fast, _mm512_cmp_ps_mask(x, _mm512_setzero_ps(), _CMP_EQ_OQ), x);
}
#endif

#if defined(__aarch64__) || defined(_M_ARM64)
// Inputs come from unsigned byte-to-float conversion (only +0.0, never -0.0),
// so the fused reciprocal correction needs no signed-zero blend.
inline float32x4_t f32x4_unorm8(float32x4_t x) noexcept {
    const float32x4_t r_hi = vdupq_n_f32(1.0f / 255.0f);
    const float32x4_t r_lo = vdupq_n_f32(-2.319175824e-10f);
    return vfmaq_f32(vmulq_f32(x, r_lo), x, r_hi);
}
#endif

} // namespace futureox::unorm255

#endif // FUTUREOX_UNORM255_SIMD_HPP
