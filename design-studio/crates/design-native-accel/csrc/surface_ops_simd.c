// Multi-architecture C11 SIMD kernels for surface alpha finiteness scanning,
// linear shadow alpha tinting, JPEG 8x8 RGB24 flat-block detection/fill, and
// exact binary64 8x8 separable DCT-II + quantization + zigzag encoding.
#if defined(__GNUC__) && !defined(__clang__)
// MinGW GCC ignores the standard pragma, even under -std=c11.
#pragma GCC optimize ("fp-contract=off")
#elif !defined(_MSC_VER)
#pragma STDC FP_CONTRACT OFF
#endif

#include "surface_ops_simd.h"
#include "cpu_features.h"

#include <string.h>

#if defined(FUTUREOX_HAVE_AARCH64_ASM)
extern void futureox_asm_aarch64_dct8x8_quantize_zigzag_f64(
    const double block[64],
    const double cos_tab[64],
    const double cos_tab_t[64],
    const uint8_t quant[64],
    int16_t out_zz[64]
);
#endif

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#define FUTUREOX_HAVE_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#if defined(__GNUC__) || defined(__clang__) || defined(_MSC_VER)
#include <immintrin.h>
#define FUTUREOX_HAVE_X86_RUNTIME_AVX 1
#endif
#define FUTUREOX_HAVE_SSE2 1
#endif

#if defined(FUTUREOX_HAVE_X86_RUNTIME_AVX)
#if defined(__clang__)
#define FUTUREOX_SURFACE_TARGET_AVX __attribute__((target("avx")))
#define FUTUREOX_SURFACE_TARGET_AVX2 __attribute__((target("avx2")))
#elif defined(__GNUC__)
#define FUTUREOX_SURFACE_TARGET_AVX __attribute__((target("avx")))
#define FUTUREOX_SURFACE_TARGET_AVX2 __attribute__((target("avx2")))
#else
#define FUTUREOX_SURFACE_TARGET_AVX
#define FUTUREOX_SURFACE_TARGET_AVX2
#endif
#endif

static inline uint32_t futureox_load_u32_unaligned(const void* ptr) {
    uint32_t v = 0u;
    memcpy(&v, ptr, sizeof(v));
    return v;
}

#if !defined(FUTUREOX_HAVE_NEON)
static inline void futureox_store_f32_unaligned(float* dst, float v) {
    memcpy(dst, &v, sizeof(v));
}

static inline float futureox_load_f32_unaligned(const float* src) {
    float v = 0.0f;
    memcpy(&v, src, sizeof(v));
    return v;
}
#endif

static inline int futureox_f32_bits_is_finite(uint32_t bits) {
    return (bits & 0x7F800000u) != 0x7F800000u;
}

// ============================================================================
// 1. Surface alpha finiteness scan (`rgba[i * 4 + 3].is_finite()`)
// ============================================================================

#if defined(FUTUREOX_HAVE_X86_RUNTIME_AVX)
FUTUREOX_SURFACE_TARGET_AVX2
static int futureox_alpha_all_finite_avx2(const uint8_t* bytes, size_t pixel_count) {
    // Lane mask selecting ONLY the alpha exponent bits (lane 3 & lane 7 of 8xf32).
    const __m256i exp_mask = _mm256_setr_epi32(
        0, 0, 0, 0x7F800000,
        0, 0, 0, 0x7F800000
    );
    const __m256i inf_mask = _mm256_setr_epi32(
        0x7F800000, 0x7F800000, 0x7F800000, 0x7F800000,
        0x7F800000, 0x7F800000, 0x7F800000, 0x7F800000
    );
    size_t i = 0u;
    while (i + 8u <= pixel_count) {
        const __m256i v0 = _mm256_loadu_si256((const __m256i*)(bytes + (i + 0u) * 16u));
        const __m256i v1 = _mm256_loadu_si256((const __m256i*)(bytes + (i + 2u) * 16u));
        const __m256i v2 = _mm256_loadu_si256((const __m256i*)(bytes + (i + 4u) * 16u));
        const __m256i v3 = _mm256_loadu_si256((const __m256i*)(bytes + (i + 6u) * 16u));
        const __m256i bad0 = _mm256_cmpeq_epi32(_mm256_and_si256(v0, exp_mask), inf_mask);
        const __m256i bad1 = _mm256_cmpeq_epi32(_mm256_and_si256(v1, exp_mask), inf_mask);
        const __m256i bad2 = _mm256_cmpeq_epi32(_mm256_and_si256(v2, exp_mask), inf_mask);
        const __m256i bad3 = _mm256_cmpeq_epi32(_mm256_and_si256(v3, exp_mask), inf_mask);
        const __m256i any_bad = _mm256_or_si256(_mm256_or_si256(bad0, bad1),
                                                _mm256_or_si256(bad2, bad3));
        if (!_mm256_testz_si256(any_bad, any_bad)) {
            return 0;
        }
        i += 8u;
    }
    while (i < pixel_count) {
        if (!futureox_f32_bits_is_finite(futureox_load_u32_unaligned(bytes + i * 16u + 12u))) {
            return 0;
        }
        ++i;
    }
    return 1;
}
#endif

int futureox_simd_surface_alpha_all_finite_f32x4(
    const float* rgba_f32x4,
    size_t pixel_count
) {
    if (pixel_count == 0u) {
        return 1;
    }
    if (rgba_f32x4 == NULL) {
        return 0;
    }
    const uint8_t* bytes = (const uint8_t*)rgba_f32x4;
    size_t i = 0u;

#if defined(FUTUREOX_HAVE_NEON)
    const uint32x4_t exp_mask = vdupq_n_u32(0x7F800000u);
    while (i + 16u <= pixel_count) {
        const uint32x4x4_t g0 = vld4q_u32((const uint32_t*)(bytes + (i + 0u) * 16u));
        const uint32x4x4_t g1 = vld4q_u32((const uint32_t*)(bytes + (i + 4u) * 16u));
        const uint32x4x4_t g2 = vld4q_u32((const uint32_t*)(bytes + (i + 8u) * 16u));
        const uint32x4x4_t g3 = vld4q_u32((const uint32_t*)(bytes + (i + 12u) * 16u));
        const uint32x4_t b0 = vceqq_u32(vandq_u32(g0.val[3], exp_mask), exp_mask);
        const uint32x4_t b1 = vceqq_u32(vandq_u32(g1.val[3], exp_mask), exp_mask);
        const uint32x4_t b2 = vceqq_u32(vandq_u32(g2.val[3], exp_mask), exp_mask);
        const uint32x4_t b3 = vceqq_u32(vandq_u32(g3.val[3], exp_mask), exp_mask);
        const uint32x4_t any_bad = vorrq_u32(vorrq_u32(b0, b1), vorrq_u32(b2, b3));
        if (vmaxvq_u32(any_bad) != 0u) {
            return 0;
        }
        i += 16u;
    }
    while (i + 4u <= pixel_count) {
        const uint32x4x4_t g = vld4q_u32((const uint32_t*)(bytes + i * 16u));
        const uint32x4_t bad = vceqq_u32(vandq_u32(g.val[3], exp_mask), exp_mask);
        if (vmaxvq_u32(bad) != 0u) {
            return 0;
        }
        i += 4u;
    }
#elif defined(FUTUREOX_HAVE_SSE2)
#if defined(FUTUREOX_HAVE_X86_RUNTIME_AVX)
    if ((futureox_cpu_features() & FUTUREOX_CPU_X86_AVX2) != 0u && pixel_count >= 8u) {
        return futureox_alpha_all_finite_avx2(bytes, pixel_count);
    }
#endif
    const __m128i exp_mask = _mm_setr_epi32(0, 0, 0, 0x7F800000);
    const __m128i inf_mask = _mm_set1_epi32(0x7F800000);
    while (i + 4u <= pixel_count) {
        const __m128i v0 = _mm_loadu_si128((const __m128i*)(bytes + (i + 0u) * 16u));
        const __m128i v1 = _mm_loadu_si128((const __m128i*)(bytes + (i + 1u) * 16u));
        const __m128i v2 = _mm_loadu_si128((const __m128i*)(bytes + (i + 2u) * 16u));
        const __m128i v3 = _mm_loadu_si128((const __m128i*)(bytes + (i + 3u) * 16u));
        const __m128i b0 = _mm_cmpeq_epi32(_mm_and_si128(v0, exp_mask), inf_mask);
        const __m128i b1 = _mm_cmpeq_epi32(_mm_and_si128(v1, exp_mask), inf_mask);
        const __m128i b2 = _mm_cmpeq_epi32(_mm_and_si128(v2, exp_mask), inf_mask);
        const __m128i b3 = _mm_cmpeq_epi32(_mm_and_si128(v3, exp_mask), inf_mask);
        const __m128i any_bad = _mm_or_si128(_mm_or_si128(b0, b1), _mm_or_si128(b2, b3));
        if (_mm_movemask_epi8(any_bad) != 0) {
            return 0;
        }
        i += 4u;
    }
#endif

    while (i < pixel_count) {
        if (!futureox_f32_bits_is_finite(futureox_load_u32_unaligned(bytes + i * 16u + 12u))) {
            return 0;
        }
        ++i;
    }
    return 1;
}

// ============================================================================
// 2. Shadow alpha tint row (`dst[i] = paint * ((a == 0.0f) ? +0.0f : a)`)
// ============================================================================

#if defined(FUTUREOX_HAVE_X86_RUNTIME_AVX)
FUTUREOX_SURFACE_TARGET_AVX
static void futureox_shadow_alpha_tint_avx(
    const float* src_alpha_rgba,
    float* dst_rgba,
    size_t pixel_count,
    const float paint[4]
) {
    const __m128 p128 = _mm_loadu_ps(paint);
    const __m256 p256 = _mm256_insertf128_ps(_mm256_castps128_ps256(p128), p128, 1);
    const __m256 zero = _mm256_setzero_ps();
    size_t i = 0u;
    while (i + 2u <= pixel_count) {
        // Load only each pixel's 4-byte alpha lane and broadcast it, skipping
        // the 12 unused RGB bytes per pixel (same bandwidth cut as NEON ld1r).
        const __m256 a = _mm256_insertf128_ps(
            _mm256_castps128_ps256(_mm_set1_ps(src_alpha_rgba[(i + 0u) * 4u + 3u])),
            _mm_set1_ps(src_alpha_rgba[(i + 1u) * 4u + 3u]), 1);
        // Canonicalize `-0.0f` to `+0.0f` (leaves NaN & all non-zero floats unchanged).
        const __m256 is_zero = _mm256_cmp_ps(a, zero, _CMP_EQ_OQ);
        const __m256 a_clean = _mm256_blendv_ps(a, zero, is_zero);
        const __m256 out = _mm256_mul_ps(p256, a_clean);
        _mm256_storeu_ps(dst_rgba + i * 4u, out);
        i += 2u;
    }
    if (i < pixel_count) {
        float a = futureox_load_f32_unaligned(src_alpha_rgba + i * 4u + 3u);
        if (a == 0.0f) {
            a = 0.0f;
        }
        futureox_store_f32_unaligned(dst_rgba + i * 4u + 0u, paint[0] * a);
        futureox_store_f32_unaligned(dst_rgba + i * 4u + 1u, paint[1] * a);
        futureox_store_f32_unaligned(dst_rgba + i * 4u + 2u, paint[2] * a);
        futureox_store_f32_unaligned(dst_rgba + i * 4u + 3u, paint[3] * a);
    }
}
#endif

void futureox_simd_shadow_alpha_tint_row_f32x4(
    const float* src_alpha_rgba,
    float* dst_rgba,
    size_t pixel_count,
    const float paint[4]
) {
    if (pixel_count == 0u || src_alpha_rgba == NULL || dst_rgba == NULL || paint == NULL) {
        return;
    }
    size_t i = 0u;

#if defined(FUTUREOX_HAVE_NEON)
    const float32x4_t vp = vld1q_f32(paint);
    const float32x4_t vzero = vdupq_n_f32(0.0f);
    // Load ONLY the 4-byte alpha scalar via `ld1r` (`vld1q_dup_f32`) instead of
    // fetching unused 12-byte RGB lanes, cutting source bandwidth by up to 4x.
    while (i + 4u <= pixel_count) {
        const float32x4_t a0 = vld1q_dup_f32(src_alpha_rgba + (i + 0u) * 4u + 3u);
        const float32x4_t a1 = vld1q_dup_f32(src_alpha_rgba + (i + 1u) * 4u + 3u);
        const float32x4_t a2 = vld1q_dup_f32(src_alpha_rgba + (i + 2u) * 4u + 3u);
        const float32x4_t a3 = vld1q_dup_f32(src_alpha_rgba + (i + 3u) * 4u + 3u);
        const float32x4_t c0 = vbslq_f32(vceqq_f32(a0, vzero), vzero, a0);
        const float32x4_t c1 = vbslq_f32(vceqq_f32(a1, vzero), vzero, a1);
        const float32x4_t c2 = vbslq_f32(vceqq_f32(a2, vzero), vzero, a2);
        const float32x4_t c3 = vbslq_f32(vceqq_f32(a3, vzero), vzero, a3);
        vst1q_f32(dst_rgba + (i + 0u) * 4u, vmulq_f32(vp, c0));
        vst1q_f32(dst_rgba + (i + 1u) * 4u, vmulq_f32(vp, c1));
        vst1q_f32(dst_rgba + (i + 2u) * 4u, vmulq_f32(vp, c2));
        vst1q_f32(dst_rgba + (i + 3u) * 4u, vmulq_f32(vp, c3));
        i += 4u;
    }
    while (i < pixel_count) {
        const float32x4_t a = vld1q_dup_f32(src_alpha_rgba + i * 4u + 3u);
        const float32x4_t c = vbslq_f32(vceqq_f32(a, vzero), vzero, a);
        vst1q_f32(dst_rgba + i * 4u, vmulq_f32(vp, c));
        ++i;
    }
    return;
#elif defined(FUTUREOX_HAVE_SSE2)
#if defined(FUTUREOX_HAVE_X86_RUNTIME_AVX)
    if ((futureox_cpu_features() & FUTUREOX_CPU_X86_AVX) != 0u && pixel_count >= 2u) {
        futureox_shadow_alpha_tint_avx(src_alpha_rgba, dst_rgba, pixel_count, paint);
        return;
    }
#endif
    const __m128 vp = _mm_loadu_ps(paint);
    const __m128 vzero = _mm_setzero_ps();
    while (i < pixel_count) {
        const __m128 a = _mm_set1_ps(src_alpha_rgba[i * 4u + 3u]);
        // If `a == 0.0f` (either +0.0f or -0.0f), clear sign bit via ANDNOT(is_zero, a).
        const __m128 is_zero = _mm_cmpeq_ps(a, vzero);
        const __m128 c = _mm_andnot_ps(is_zero, a);
        _mm_storeu_ps(dst_rgba + i * 4u, _mm_mul_ps(vp, c));
        ++i;
    }
#else
    const float p0 = paint[0];
    const float p1 = paint[1];
    const float p2 = paint[2];
    const float p3 = paint[3];
    while (i < pixel_count) {
        float a = futureox_load_f32_unaligned(src_alpha_rgba + i * 4u + 3u);
        if (a == 0.0f) {
            a = 0.0f;
        }
        futureox_store_f32_unaligned(dst_rgba + i * 4u + 0u, p0 * a);
        futureox_store_f32_unaligned(dst_rgba + i * 4u + 1u, p1 * a);
        futureox_store_f32_unaligned(dst_rgba + i * 4u + 2u, p2 * a);
        futureox_store_f32_unaligned(dst_rgba + i * 4u + 3u, p3 * a);
        ++i;
    }
#endif
}

// Batch multiple strided rows behind one FFI call; each row keeps the exact
// pixel arithmetic and signed-zero rules of the single-row kernel above.
void futureox_simd_shadow_alpha_tint_rows_f32x4(
    const float* src_alpha_rgba,
    float* dst_rgba,
    size_t row_count,
    size_t pixel_count,
    size_t src_stride_pixels,
    size_t dst_stride_pixels,
    const float paint[4]
) {
    if (row_count == 0u || pixel_count == 0u || src_alpha_rgba == NULL || dst_rgba == NULL ||
        paint == NULL || src_stride_pixels < pixel_count || dst_stride_pixels < pixel_count) {
        return;
    }
    for (size_t row = 0u; row < row_count; ++row) {
        futureox_simd_shadow_alpha_tint_row_f32x4(
            src_alpha_rgba + row * src_stride_pixels * 4u,
            dst_rgba + row * dst_stride_pixels * 4u,
            pixel_count,
            paint
        );
    }
}

// ============================================================================
// 3. JPEG 8x8 RGB24 flat-block detection and fill
// ============================================================================

int futureox_simd_rgb24_block_is_flat(
    const uint8_t* block_rgb,
    size_t stride_bytes,
    size_t rows,
    size_t cols
) {
    if (block_rgb == NULL || rows == 0u || cols == 0u || stride_bytes < cols * 3u) {
        return 0;
    }
    const uint8_t r0 = block_rgb[0];
    const uint8_t g0 = block_rgb[1];
    const uint8_t b0 = block_rgb[2];

#if defined(FUTUREOX_HAVE_NEON)
    if (cols == 8u) {
        // 8 RGB24 pixels = 24 bytes per row: compare [0..16) and [8..24).
        const uint8_t pat_lo[16] = {
            r0, g0, b0, r0, g0, b0, r0, g0,
            b0, r0, g0, b0, r0, g0, b0, r0
        };
        const uint8_t pat_hi[16] = {
            b0, r0, g0, b0, r0, g0, b0, r0,
            g0, b0, r0, g0, b0, r0, g0, b0
        };
        const uint8x16_t vlo = vld1q_u8(pat_lo);
        const uint8x16_t vhi = vld1q_u8(pat_hi);
        uint8x16_t acc = vdupq_n_u8(0u);
        for (size_t y = 0u; y < rows; ++y) {
            const uint8_t* row = block_rgb + y * stride_bytes;
            const uint8x16_t a = vld1q_u8(row);
            const uint8x16_t b = vld1q_u8(row + 8u);
            acc = vorrq_u8(acc, vorrq_u8(veorq_u8(a, vlo), veorq_u8(b, vhi)));
        }
        return vmaxvq_u8(acc) == 0u ? 1 : 0;
    }
#elif defined(FUTUREOX_HAVE_SSE2)
    if (cols == 8u) {
        const uint8_t pat_lo[16] = {
            r0, g0, b0, r0, g0, b0, r0, g0,
            b0, r0, g0, b0, r0, g0, b0, r0
        };
        const uint8_t pat_hi[16] = {
            b0, r0, g0, b0, r0, g0, b0, r0,
            g0, b0, r0, g0, b0, r0, g0, b0
        };
        const __m128i vlo = _mm_loadu_si128((const __m128i*)pat_lo);
        const __m128i vhi = _mm_loadu_si128((const __m128i*)pat_hi);
        __m128i acc = _mm_setzero_si128();
        for (size_t y = 0u; y < rows; ++y) {
            const uint8_t* row = block_rgb + y * stride_bytes;
            const __m128i a = _mm_loadu_si128((const __m128i*)row);
            const __m128i b = _mm_loadu_si128((const __m128i*)(row + 8u));
            acc = _mm_or_si128(acc, _mm_or_si128(_mm_xor_si128(a, vlo), _mm_xor_si128(b, vhi)));
        }
        return _mm_movemask_epi8(_mm_cmpeq_epi8(acc, _mm_setzero_si128())) == 0xFFFF ? 1 : 0;
    }
#endif

    for (size_t y = 0u; y < rows; ++y) {
        const uint8_t* row = block_rgb + y * stride_bytes;
        for (size_t x = 0u; x < cols; ++x) {
            const size_t p = x * 3u;
            if (row[p + 0u] != r0 || row[p + 1u] != g0 || row[p + 2u] != b0) {
                return 0;
            }
        }
    }
    return 1;
}

void futureox_simd_rgb24_fill_block(
    uint8_t* block_rgb,
    size_t stride_bytes,
    size_t rows,
    size_t cols,
    const uint8_t rgb[3]
) {
    if (block_rgb == NULL || rgb == NULL || rows == 0u || cols == 0u || stride_bytes < cols * 3u) {
        return;
    }
    const uint8_t r = rgb[0];
    const uint8_t g = rgb[1];
    const uint8_t b = rgb[2];
    if (cols == 8u) {
        const uint8_t row24[24] = {
            r, g, b, r, g, b, r, g, b, r, g, b,
            r, g, b, r, g, b, r, g, b, r, g, b
        };
        for (size_t y = 0u; y < rows; ++y) {
            memcpy(block_rgb + y * stride_bytes, row24, 24u);
        }
        return;
    }
    for (size_t y = 0u; y < rows; ++y) {
        uint8_t* row = block_rgb + y * stride_bytes;
        for (size_t x = 0u; x < cols; ++x) {
            row[x * 3u + 0u] = r;
            row[x * 3u + 1u] = g;
            row[x * 3u + 2u] = b;
        }
    }
}

// ============================================================================
// 4. Exact binary64 8x8 separable DCT-II + quantization + zigzag
// ============================================================================

#if !defined(FUTUREOX_HAVE_AARCH64_ASM)
static const uint8_t FUTUREOX_JPEG_ZIGZAG[64] = {
     0u,  1u,  8u, 16u,  9u,  2u,  3u, 10u,
    17u, 24u, 32u, 25u, 18u, 11u,  4u,  5u,
    12u, 19u, 26u, 33u, 40u, 48u, 41u, 34u,
    27u, 20u, 13u,  6u,  7u, 14u, 21u, 28u,
    35u, 42u, 49u, 56u, 57u, 50u, 43u, 36u,
    29u, 22u, 15u, 23u, 30u, 37u, 44u, 51u,
    58u, 59u, 52u, 45u, 38u, 31u, 39u, 46u,
    53u, 60u, 61u, 54u, 47u, 55u, 62u, 63u
};
#endif

#if !defined(FUTUREOX_HAVE_NEON)
// Exact headerless C11 mirror of Rust `(x).round().clamp(-1023.0, 1023.0) as i16`
// (ties away from zero, NaN -> 0, exact even at 0.5 - 1 ULP by Sterbenz's Lemma).
static inline int16_t futureox_round_clamp_i16(double x) {
    if (!(x == x)) {
        return 0;
    }
    if (x >= 1023.0) {
        return 1023;
    }
    if (x <= -1023.0) {
        return -1023;
    }
    const int32_t t = (int32_t)x;
    const double frac = x - (double)t;
    if (frac >= 0.5) {
        return (int16_t)(t + 1);
    }
    if (frac <= -0.5) {
        return (int16_t)(t - 1);
    }
    return (int16_t)t;
}
#endif

#if defined(FUTUREOX_HAVE_X86_RUNTIME_AVX)
FUTUREOX_SURFACE_TARGET_AVX
static void futureox_dct8x8_quantize_zigzag_avx(
    const double block[64],
    const double cos_tab[64],
    const double cos_tab_t[64],
    const uint8_t quant[64],
    int16_t out_zz[64]
) {
    double tmp[64];
    for (size_t r = 0u; r < 8u; ++r) {
        const double* row = block + r * 8u;
        __m256d s0 = _mm256_setzero_pd();
        __m256d s1 = _mm256_setzero_pd();
        for (size_t x = 0u; x < 8u; ++x) {
            const __m256d b = _mm256_set1_pd(row[x]);
            const __m256d c0 = _mm256_loadu_pd(cos_tab_t + x * 8u + 0u);
            const __m256d c1 = _mm256_loadu_pd(cos_tab_t + x * 8u + 4u);
            s0 = _mm256_add_pd(s0, _mm256_mul_pd(b, c0));
            s1 = _mm256_add_pd(s1, _mm256_mul_pd(b, c1));
        }
        _mm256_storeu_pd(tmp + r * 8u + 0u, s0);
        _mm256_storeu_pd(tmp + r * 8u + 4u, s1);
    }

    int16_t coeffs[64];
    for (size_t v = 0u; v < 8u; ++v) {
        const double* cv = cos_tab + v * 8u;
        __m256d s0 = _mm256_setzero_pd();
        __m256d s1 = _mm256_setzero_pd();
        for (size_t y = 0u; y < 8u; ++y) {
            const __m256d w = _mm256_set1_pd(cv[y]);
            const __m256d t0 = _mm256_loadu_pd(tmp + y * 8u + 0u);
            const __m256d t1 = _mm256_loadu_pd(tmp + y * 8u + 4u);
            s0 = _mm256_add_pd(s0, _mm256_mul_pd(t0, w));
            s1 = _mm256_add_pd(s1, _mm256_mul_pd(t1, w));
        }
        const uint8_t* qrow = quant + v * 8u;
        const __m256d q0 = _mm256_setr_pd(
            (double)qrow[0], (double)qrow[1], (double)qrow[2], (double)qrow[3]);
        const __m256d q1 = _mm256_setr_pd(
            (double)qrow[4], (double)qrow[5], (double)qrow[6], (double)qrow[7]);
        double scaled[8];
        _mm256_storeu_pd(scaled + 0u, _mm256_div_pd(s0, q0));
        _mm256_storeu_pd(scaled + 4u, _mm256_div_pd(s1, q1));
        for (size_t u = 0u; u < 8u; ++u) {
            coeffs[v * 8u + u] = futureox_round_clamp_i16(scaled[u]);
        }
    }

    for (size_t i = 0u; i < 64u; ++i) {
        out_zz[i] = coeffs[FUTUREOX_JPEG_ZIGZAG[i]];
    }
}
#endif

void futureox_simd_dct8x8_quantize_zigzag_f64(
    const double block[64],
    const double cos_tab[64],
    const double cos_tab_t[64],
    const uint8_t quant[64],
    int16_t out_zz[64]
) {
    if (block == NULL || cos_tab == NULL || cos_tab_t == NULL || quant == NULL || out_zz == NULL) {
        return;
    }

#if defined(FUTUREOX_HAVE_AARCH64_ASM)
    // Leaf AArch64 assembly fast path: 4-row/4-v register-blocked exact
    // binary64 dot products with fcvtas/saturating-narrow quantization and
    // vector TBL zigzag packing. Keeps the C NEON path as the portable
    // AArch64 fallback (e.g. MSVC ARM64) and the differential reference.
    futureox_asm_aarch64_dct8x8_quantize_zigzag_f64(
        block, cos_tab, cos_tab_t, quant, out_zz
    );
#elif defined(FUTUREOX_HAVE_NEON)
    // Pre-load `cos_tab_t` rows on demand without transposing per block; each
    // `x = 0..8` step updates all 8 independent output frequencies `u = 0..7`
    // in exact summation order.
    double tmp[64];
    for (size_t r = 0u; r < 8u; ++r) {
        const double* row = block + r * 8u;
        float64x2_t s0 = vdupq_n_f64(0.0);
        float64x2_t s1 = vdupq_n_f64(0.0);
        float64x2_t s2 = vdupq_n_f64(0.0);
        float64x2_t s3 = vdupq_n_f64(0.0);
        for (size_t x = 0u; x < 8u; ++x) {
            const float64x2_t b = vdupq_n_f64(row[x]);
            const double* cx = cos_tab_t + x * 8u;
            // Strict non-FMA multiply + add preserves 0-ULP parity with Rust.
            s0 = vaddq_f64(s0, vmulq_f64(b, vld1q_f64(cx + 0u)));
            s1 = vaddq_f64(s1, vmulq_f64(b, vld1q_f64(cx + 2u)));
            s2 = vaddq_f64(s2, vmulq_f64(b, vld1q_f64(cx + 4u)));
            s3 = vaddq_f64(s3, vmulq_f64(b, vld1q_f64(cx + 6u)));
        }
        vst1q_f64(tmp + r * 8u + 0u, s0);
        vst1q_f64(tmp + r * 8u + 2u, s1);
        vst1q_f64(tmp + r * 8u + 4u, s2);
        vst1q_f64(tmp + r * 8u + 6u, s3);
    }

    const float64x2_t vmin_c = vdupq_n_f64(-1023.0);
    const float64x2_t vmax_c = vdupq_n_f64(1023.0);
    int16_t coeffs[64];
    for (size_t v = 0u; v < 8u; ++v) {
        const double* cv = cos_tab + v * 8u;
        float64x2_t s0 = vdupq_n_f64(0.0);
        float64x2_t s1 = vdupq_n_f64(0.0);
        float64x2_t s2 = vdupq_n_f64(0.0);
        float64x2_t s3 = vdupq_n_f64(0.0);
        for (size_t y = 0u; y < 8u; ++y) {
            const float64x2_t w = vdupq_n_f64(cv[y]);
            const double* ty = tmp + y * 8u;
            s0 = vaddq_f64(s0, vmulq_f64(vld1q_f64(ty + 0u), w));
            s1 = vaddq_f64(s1, vmulq_f64(vld1q_f64(ty + 2u), w));
            s2 = vaddq_f64(s2, vmulq_f64(vld1q_f64(ty + 4u), w));
            s3 = vaddq_f64(s3, vmulq_f64(vld1q_f64(ty + 6u), w));
        }
        const uint8_t* qrow = quant + v * 8u;
        const uint8x8_t q8 = vld1_u8(qrow);
        const uint16x8_t q16 = vmovl_u8(q8);
        const uint32x4_t q32_lo = vmovl_u16(vget_low_u16(q16));
        const uint32x4_t q32_hi = vmovl_u16(vget_high_u16(q16));
        const float64x2_t qd0 = vcvtq_f64_u64(vmovl_u32(vget_low_u32(q32_lo)));
        const float64x2_t qd1 = vcvtq_f64_u64(vmovl_high_u32(q32_lo));
        const float64x2_t qd2 = vcvtq_f64_u64(vmovl_u32(vget_low_u32(q32_hi)));
        const float64x2_t qd3 = vcvtq_f64_u64(vmovl_high_u32(q32_hi));

        // Hardware `frinta.2d` (`vrndaq_f64`) matches Rust `f64::round()` (ties
        // away from zero) to 0 ULP; NaN lanes mask to 0 identically to `as i16`.
        const float64x2_t r0 = vrndaq_f64(vdivq_f64(s0, qd0));
        const float64x2_t r1 = vrndaq_f64(vdivq_f64(s1, qd1));
        const float64x2_t r2 = vrndaq_f64(vdivq_f64(s2, qd2));
        const float64x2_t r3 = vrndaq_f64(vdivq_f64(s3, qd3));
        const int64x2_t i0 = vandq_s64(
            vcvtq_s64_f64(vminnmq_f64(vmaxnmq_f64(r0, vmin_c), vmax_c)),
            vreinterpretq_s64_u64(vceqq_f64(r0, r0)));
        const int64x2_t i1 = vandq_s64(
            vcvtq_s64_f64(vminnmq_f64(vmaxnmq_f64(r1, vmin_c), vmax_c)),
            vreinterpretq_s64_u64(vceqq_f64(r1, r1)));
        const int64x2_t i2 = vandq_s64(
            vcvtq_s64_f64(vminnmq_f64(vmaxnmq_f64(r2, vmin_c), vmax_c)),
            vreinterpretq_s64_u64(vceqq_f64(r2, r2)));
        const int64x2_t i3 = vandq_s64(
            vcvtq_s64_f64(vminnmq_f64(vmaxnmq_f64(r3, vmin_c), vmax_c)),
            vreinterpretq_s64_u64(vceqq_f64(r3, r3)));
        const int32x4_t w01 = vmovn_high_s64(vmovn_s64(i0), i1);
        const int32x4_t w23 = vmovn_high_s64(vmovn_s64(i2), i3);
        const int16x8_t packed = vmovn_high_s32(vmovn_s32(w01), w23);
        vst1q_s16(coeffs + v * 8u, packed);
    }

    for (size_t i = 0u; i < 64u; ++i) {
        out_zz[i] = coeffs[FUTUREOX_JPEG_ZIGZAG[i]];
    }
#elif defined(FUTUREOX_HAVE_SSE2)
#if defined(FUTUREOX_HAVE_X86_RUNTIME_AVX)
    if ((futureox_cpu_features() & FUTUREOX_CPU_X86_AVX) != 0u) {
        futureox_dct8x8_quantize_zigzag_avx(block, cos_tab, cos_tab_t, quant, out_zz);
        return;
    }
#endif
    double tmp[64];
    for (size_t r = 0u; r < 8u; ++r) {
        const double* row = block + r * 8u;
        __m128d s0 = _mm_setzero_pd();
        __m128d s1 = _mm_setzero_pd();
        __m128d s2 = _mm_setzero_pd();
        __m128d s3 = _mm_setzero_pd();
        for (size_t x = 0u; x < 8u; ++x) {
            const __m128d b = _mm_set1_pd(row[x]);
            const double* cx = cos_tab_t + x * 8u;
            s0 = _mm_add_pd(s0, _mm_mul_pd(b, _mm_loadu_pd(cx + 0u)));
            s1 = _mm_add_pd(s1, _mm_mul_pd(b, _mm_loadu_pd(cx + 2u)));
            s2 = _mm_add_pd(s2, _mm_mul_pd(b, _mm_loadu_pd(cx + 4u)));
            s3 = _mm_add_pd(s3, _mm_mul_pd(b, _mm_loadu_pd(cx + 6u)));
        }
        _mm_storeu_pd(tmp + r * 8u + 0u, s0);
        _mm_storeu_pd(tmp + r * 8u + 2u, s1);
        _mm_storeu_pd(tmp + r * 8u + 4u, s2);
        _mm_storeu_pd(tmp + r * 8u + 6u, s3);
    }
    int16_t coeffs[64];
    for (size_t v = 0u; v < 8u; ++v) {
        const double* cv = cos_tab + v * 8u;
        __m128d s0 = _mm_setzero_pd();
        __m128d s1 = _mm_setzero_pd();
        __m128d s2 = _mm_setzero_pd();
        __m128d s3 = _mm_setzero_pd();
        for (size_t y = 0u; y < 8u; ++y) {
            const __m128d w = _mm_set1_pd(cv[y]);
            const double* ty = tmp + y * 8u;
            s0 = _mm_add_pd(s0, _mm_mul_pd(_mm_loadu_pd(ty + 0u), w));
            s1 = _mm_add_pd(s1, _mm_mul_pd(_mm_loadu_pd(ty + 2u), w));
            s2 = _mm_add_pd(s2, _mm_mul_pd(_mm_loadu_pd(ty + 4u), w));
            s3 = _mm_add_pd(s3, _mm_mul_pd(_mm_loadu_pd(ty + 6u), w));
        }
        const uint8_t* qrow = quant + v * 8u;
        double scaled[8];
        _mm_storeu_pd(scaled + 0u, _mm_div_pd(s0, _mm_setr_pd((double)qrow[0], (double)qrow[1])));
        _mm_storeu_pd(scaled + 2u, _mm_div_pd(s1, _mm_setr_pd((double)qrow[2], (double)qrow[3])));
        _mm_storeu_pd(scaled + 4u, _mm_div_pd(s2, _mm_setr_pd((double)qrow[4], (double)qrow[5])));
        _mm_storeu_pd(scaled + 6u, _mm_div_pd(s3, _mm_setr_pd((double)qrow[6], (double)qrow[7])));
        for (size_t u = 0u; u < 8u; ++u) {
            coeffs[v * 8u + u] = futureox_round_clamp_i16(scaled[u]);
        }
    }
    for (size_t i = 0u; i < 64u; ++i) {
        out_zz[i] = coeffs[FUTUREOX_JPEG_ZIGZAG[i]];
    }
#else
    double tmp[64];
    for (size_t r = 0u; r < 8u; ++r) {
        const size_t row = r * 8u;
        for (size_t u = 0u; u < 8u; ++u) {
            double sum = 0.0;
            for (size_t x = 0u; x < 8u; ++x) {
                sum += block[row + x] * cos_tab[u * 8u + x];
            }
            tmp[row + u] = sum;
        }
    }
    int16_t coeffs[64];
    for (size_t v = 0u; v < 8u; ++v) {
        for (size_t u = 0u; u < 8u; ++u) {
            double sum = 0.0;
            for (size_t y = 0u; y < 8u; ++y) {
                sum += tmp[y * 8u + u] * cos_tab[v * 8u + y];
            }
            const size_t idx = v * 8u + u;
            coeffs[idx] = futureox_round_clamp_i16(sum / (double)quant[idx]);
        }
    }
    for (size_t i = 0u; i < 64u; ++i) {
        out_zz[i] = coeffs[FUTUREOX_JPEG_ZIGZAG[i]];
    }
#endif
}
