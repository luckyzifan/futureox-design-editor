#include "cpu_features.h"
#include "png_filter_simd.h"
#include <string.h>

_Static_assert(sizeof(float) == 4, "f32 bit scanner requires 32-bit IEEE-754 float");
_Static_assert(sizeof(uint32_t) == 4, "f32 bit scanner requires 32-bit uint32_t");

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#define FUTUREOX_PNG_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#define FUTUREOX_PNG_SSE2 1
#if defined(__GNUC__) || defined(__clang__) || defined(_MSC_VER)
#include <immintrin.h>
#define FUTUREOX_PNG_X86_DISPATCH 1
#endif
#endif

static inline uint32_t load_u32_unaligned(const uint8_t* p) {
    uint32_t v = 0;
    memcpy(&v, p, sizeof(v));
    return v;
}

static inline void store_u32_unaligned(uint8_t* p, uint32_t v) {
    memcpy(p, &v, sizeof(v));
}

static inline uint8_t paeth_scalar(uint8_t a_u8, uint8_t b_u8, uint8_t c_u8) {
    const int a = (int)a_u8;
    const int b = (int)b_u8;
    const int c = (int)c_u8;
    const int p = a + b - c;
    int pa = p - a;
    int pb = p - b;
    int pc = p - c;
    if (pa < 0) pa = -pa;
    if (pb < 0) pb = -pb;
    if (pc < 0) pc = -pc;
    if (pa <= pb && pa <= pc) {
        return a_u8;
    }
    if (pb <= pc) {
        return b_u8;
    }
    return c_u8;
}

#if defined(FUTUREOX_PNG_X86_DISPATCH)
#if defined(__clang__)
#define FUTUREOX_PNG_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_PNG_TARGET_SSE41 __attribute__((target("sse4.1")))
#elif defined(__GNUC__)
#define FUTUREOX_PNG_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_PNG_TARGET_SSE41 __attribute__((target("sse4.1")))
#else
#define FUTUREOX_PNG_TARGET_AVX2
#define FUTUREOX_PNG_TARGET_SSE41
#endif

static inline int png_cpu_has_avx2(void) {
    return (futureox_cpu_features() & FUTUREOX_CPU_X86_AVX2) != 0u;
}

static inline int png_cpu_has_sse41(void) {
    return (futureox_cpu_features() & FUTUREOX_CPU_X86_SSE41) != 0u;
}

FUTUREOX_PNG_TARGET_AVX2
static void unfilter_up_avx2(const uint8_t* src, const uint8_t* prev, uint8_t* dst, size_t len) {
    size_t i = 0;
    while (i + 64u <= len) {
        const __m256i s0 = _mm256_loadu_si256((const __m256i*)(src + i));
        const __m256i p0 = _mm256_loadu_si256((const __m256i*)(prev + i));
        const __m256i s1 = _mm256_loadu_si256((const __m256i*)(src + i + 32u));
        const __m256i p1 = _mm256_loadu_si256((const __m256i*)(prev + i + 32u));
        _mm256_storeu_si256((__m256i*)(dst + i), _mm256_add_epi8(s0, p0));
        _mm256_storeu_si256((__m256i*)(dst + i + 32u), _mm256_add_epi8(s1, p1));
        i += 64u;
    }
    while (i + 32u <= len) {
        const __m256i s = _mm256_loadu_si256((const __m256i*)(src + i));
        const __m256i p = _mm256_loadu_si256((const __m256i*)(prev + i));
        _mm256_storeu_si256((__m256i*)(dst + i), _mm256_add_epi8(s, p));
        i += 32u;
    }
    for (; i < len; ++i) {
        dst[i] = (uint8_t)(src[i] + prev[i]);
    }
}

FUTUREOX_PNG_TARGET_AVX2
static int f32_unit_exponent_bounds_avx2(
    const uint8_t* bytes,
    size_t count,
    uint32_t* out_max_bits,
    uint32_t* out_min_nonzero_bits
) {
    const __m256i ones = _mm256_set1_epi32(1);
    const __m256i limit = _mm256_set1_epi32(0x3F800000);
    __m256i hi0 = _mm256_setzero_si256();
    __m256i hi1 = _mm256_setzero_si256();
    __m256i lo0 = _mm256_set1_epi32(-1);
    __m256i lo1 = _mm256_set1_epi32(-1);

    size_t i = 0;
    while (i + 64u <= count) {
        for (size_t k = 0; k < 64u; k += 16u) {
            const __m256i v0 = _mm256_loadu_si256((const __m256i*)(bytes + (i + k) * 4u));
            const __m256i v1 = _mm256_loadu_si256((const __m256i*)(bytes + (i + k + 8u) * 4u));
            hi0 = _mm256_max_epu32(hi0, v0);
            hi1 = _mm256_max_epu32(hi1, v1);
            lo0 = _mm256_min_epu32(lo0, _mm256_sub_epi32(v0, ones));
            lo1 = _mm256_min_epu32(lo1, _mm256_sub_epi32(v1, ones));
        }
        const __m256i hi_all = _mm256_max_epu32(hi0, hi1);
        const __m256i clamped = _mm256_min_epu32(hi_all, limit);
        const __m256i eq = _mm256_cmpeq_epi32(hi_all, clamped);
        if ((uint32_t)_mm256_movemask_epi8(eq) != 0xFFFFFFFFu) {
            return 0;
        }
        i += 64u;
    }

    while (i + 8u <= count) {
        const __m256i v = _mm256_loadu_si256((const __m256i*)(bytes + i * 4u));
        hi0 = _mm256_max_epu32(hi0, v);
        lo0 = _mm256_min_epu32(lo0, _mm256_sub_epi32(v, ones));
        i += 8u;
    }

    _Alignas(32) uint32_t hi_lanes[8];
    _Alignas(32) uint32_t lo_lanes[8];
    _mm256_store_si256((__m256i*)hi_lanes, _mm256_max_epu32(hi0, hi1));
    _mm256_store_si256((__m256i*)lo_lanes, _mm256_min_epu32(lo0, lo1));

    uint32_t max_bits = 0u;
    uint32_t min_minus1 = 0xFFFFFFFFu;
    for (size_t lane = 0; lane < 8u; ++lane) {
        if (hi_lanes[lane] > max_bits) max_bits = hi_lanes[lane];
        if (lo_lanes[lane] < min_minus1) min_minus1 = lo_lanes[lane];
    }
    for (; i < count; ++i) {
        const uint32_t bits = load_u32_unaligned(bytes + i * 4u);
        if (bits > max_bits) max_bits = bits;
        const uint32_t m1 = bits - 1u;
        if (m1 < min_minus1) min_minus1 = m1;
    }
    if (max_bits > 0x3F800000u) {
        return 0;
    }
    *out_max_bits = max_bits;
    *out_min_nonzero_bits = (min_minus1 == 0xFFFFFFFFu) ? 0xFFFFFFFFu : (min_minus1 + 1u);
    return 1;
}

FUTUREOX_PNG_TARGET_SSE41
static int f32_unit_exponent_bounds_sse41(
    const uint8_t* bytes,
    size_t count,
    uint32_t* out_max_bits,
    uint32_t* out_min_nonzero_bits
) {
    const __m128i ones = _mm_set1_epi32(1);
    const __m128i limit = _mm_set1_epi32(0x3F800000);
    __m128i hi0 = _mm_setzero_si128();
    __m128i hi1 = _mm_setzero_si128();
    __m128i lo0 = _mm_set1_epi32(-1);
    __m128i lo1 = _mm_set1_epi32(-1);

    size_t i = 0;
    while (i + 64u <= count) {
        for (size_t k = 0; k < 64u; k += 8u) {
            const __m128i v0 = _mm_loadu_si128((const __m128i*)(bytes + (i + k) * 4u));
            const __m128i v1 = _mm_loadu_si128((const __m128i*)(bytes + (i + k + 4u) * 4u));
            hi0 = _mm_max_epu32(hi0, v0);
            hi1 = _mm_max_epu32(hi1, v1);
            lo0 = _mm_min_epu32(lo0, _mm_sub_epi32(v0, ones));
            lo1 = _mm_min_epu32(lo1, _mm_sub_epi32(v1, ones));
        }
        const __m128i hi_all = _mm_max_epu32(hi0, hi1);
        const __m128i eq = _mm_cmpeq_epi32(hi_all, _mm_min_epu32(hi_all, limit));
        if (_mm_movemask_epi8(eq) != 0xFFFF) {
            return 0;
        }
        i += 64u;
    }

    while (i + 4u <= count) {
        const __m128i v = _mm_loadu_si128((const __m128i*)(bytes + i * 4u));
        hi0 = _mm_max_epu32(hi0, v);
        lo0 = _mm_min_epu32(lo0, _mm_sub_epi32(v, ones));
        i += 4u;
    }

    _Alignas(16) uint32_t hi_lanes[4];
    _Alignas(16) uint32_t lo_lanes[4];
    _mm_store_si128((__m128i*)hi_lanes, _mm_max_epu32(hi0, hi1));
    _mm_store_si128((__m128i*)lo_lanes, _mm_min_epu32(lo0, lo1));

    uint32_t max_bits = 0u;
    uint32_t min_minus1 = 0xFFFFFFFFu;
    for (size_t lane = 0; lane < 4u; ++lane) {
        if (hi_lanes[lane] > max_bits) max_bits = hi_lanes[lane];
        if (lo_lanes[lane] < min_minus1) min_minus1 = lo_lanes[lane];
    }
    for (; i < count; ++i) {
        const uint32_t bits = load_u32_unaligned(bytes + i * 4u);
        if (bits > max_bits) max_bits = bits;
        const uint32_t m1 = bits - 1u;
        if (m1 < min_minus1) min_minus1 = m1;
    }
    if (max_bits > 0x3F800000u) {
        return 0;
    }
    *out_max_bits = max_bits;
    *out_min_nonzero_bits = (min_minus1 == 0xFFFFFFFFu) ? 0xFFFFFFFFu : (min_minus1 + 1u);
    return 1;
}
#endif

static void unfilter_sub_row(const uint8_t* src, uint8_t* dst, size_t width, size_t bpp) {
    if (bpp == 4u) {
        size_t i = 0;
#if defined(FUTUREOX_PNG_NEON)
        const uint8x16_t zero = vdupq_n_u8(0u);
        uint32x4_t carry = vdupq_n_u32(0u);
        while (i + 16u <= width) {
            uint8x16_t v = vld1q_u8(src + i);
            // 4-pixel Kogge-Stone byte-wise prefix sum with stride 4 bytes.
            v = vaddq_u8(v, vextq_u8(zero, v, 12));
            v = vaddq_u8(v, vextq_u8(zero, v, 8));
            v = vaddq_u8(v, vreinterpretq_u8_u32(carry));
            vst1q_u8(dst + i, v);
            carry = vdupq_laneq_u32(vreinterpretq_u32_u8(v), 3);
            i += 16u;
        }
        uint8x8_t left = vdup_n_u8(0u);
        if (i >= 4u) {
            left = vreinterpret_u8_u32(vdup_n_u32(load_u32_unaligned(dst + i - 4u)));
        }
        while (i + 4u <= width) {
            const uint8x8_t cur = vreinterpret_u8_u32(vdup_n_u32(load_u32_unaligned(src + i)));
            left = vadd_u8(cur, left);
            store_u32_unaligned(dst + i, vget_lane_u32(vreinterpret_u32_u8(left), 0));
            i += 4u;
        }
        for (; i < width; ++i) {
            dst[i] = (uint8_t)(src[i] + (i >= 4u ? dst[i - 4u] : 0u));
        }
        return;
#elif defined(FUTUREOX_PNG_SSE2)
        __m128i carry = _mm_setzero_si128();
        while (i + 16u <= width) {
            __m128i v = _mm_loadu_si128((const __m128i*)(src + i));
            v = _mm_add_epi8(v, _mm_slli_si128(v, 4));
            v = _mm_add_epi8(v, _mm_slli_si128(v, 8));
            v = _mm_add_epi8(v, carry);
            _mm_storeu_si128((__m128i*)(dst + i), v);
            carry = _mm_shuffle_epi32(v, _MM_SHUFFLE(3, 3, 3, 3));
            i += 16u;
        }
        for (; i < width; ++i) {
            dst[i] = (uint8_t)(src[i] + (i >= 4u ? dst[i - 4u] : 0u));
        }
        return;
#endif
    }
    const size_t head = bpp < width ? bpp : width;
    memcpy(dst, src, head);
    if (bpp == 3u) {
        uint8_t r = dst[0];
        uint8_t g = (width > 1u) ? dst[1] : 0u;
        uint8_t b = (width > 2u) ? dst[2] : 0u;
        size_t i = 3u;
        for (; i + 3u <= width; i += 3u) {
            r = (uint8_t)(src[i] + r);
            g = (uint8_t)(src[i + 1u] + g);
            b = (uint8_t)(src[i + 2u] + b);
            dst[i] = r;
            dst[i + 1u] = g;
            dst[i + 2u] = b;
        }
        for (; i < width; ++i) {
            dst[i] = (uint8_t)(src[i] + dst[i - 3u]);
        }
        return;
    }
    if (bpp == 1u) {
        uint8_t acc = dst[0];
        for (size_t i = 1u; i < width; ++i) {
            acc = (uint8_t)(src[i] + acc);
            dst[i] = acc;
        }
        return;
    }
    for (size_t i = head; i < width; ++i) {
        dst[i] = (uint8_t)(src[i] + dst[i - bpp]);
    }
}

static void unfilter_up_row(const uint8_t* src, const uint8_t* prev, uint8_t* dst, size_t width) {
    if (prev == NULL) {
        memcpy(dst, src, width);
        return;
    }
    size_t i = 0;
#if defined(FUTUREOX_PNG_NEON)
    while (i + 64u <= width) {
        const uint8x16_t r0 = vaddq_u8(vld1q_u8(src + i), vld1q_u8(prev + i));
        const uint8x16_t r1 = vaddq_u8(vld1q_u8(src + i + 16u), vld1q_u8(prev + i + 16u));
        const uint8x16_t r2 = vaddq_u8(vld1q_u8(src + i + 32u), vld1q_u8(prev + i + 32u));
        const uint8x16_t r3 = vaddq_u8(vld1q_u8(src + i + 48u), vld1q_u8(prev + i + 48u));
        vst1q_u8(dst + i, r0);
        vst1q_u8(dst + i + 16u, r1);
        vst1q_u8(dst + i + 32u, r2);
        vst1q_u8(dst + i + 48u, r3);
        i += 64u;
    }
    while (i + 16u <= width) {
        vst1q_u8(dst + i, vaddq_u8(vld1q_u8(src + i), vld1q_u8(prev + i)));
        i += 16u;
    }
#elif defined(FUTUREOX_PNG_SSE2)
#if defined(FUTUREOX_PNG_X86_DISPATCH)
    if (width >= 32u && png_cpu_has_avx2()) {
        unfilter_up_avx2(src, prev, dst, width);
        return;
    }
#endif
    while (i + 16u <= width) {
        const __m128i s = _mm_loadu_si128((const __m128i*)(src + i));
        const __m128i p = _mm_loadu_si128((const __m128i*)(prev + i));
        _mm_storeu_si128((__m128i*)(dst + i), _mm_add_epi8(s, p));
        i += 16u;
    }
#endif
    for (; i < width; ++i) {
        dst[i] = (uint8_t)(src[i] + prev[i]);
    }
}

static void unfilter_avg_row(
    const uint8_t* src,
    const uint8_t* prev,
    uint8_t* dst,
    size_t width,
    size_t bpp
) {
    if (prev == NULL) {
        const size_t head = bpp < width ? bpp : width;
        memcpy(dst, src, head);
        for (size_t i = head; i < width; ++i) {
            dst[i] = (uint8_t)(src[i] + (dst[i - bpp] >> 1));
        }
        return;
    }
    if (bpp == 4u && width >= 4u) {
        size_t i = 0;
#if defined(FUTUREOX_PNG_NEON)
        uint8x8_t left = vdup_n_u8(0u);
        for (; i + 4u <= width; i += 4u) {
            const uint8x8_t cur = vreinterpret_u8_u32(vdup_n_u32(load_u32_unaligned(src + i)));
            const uint8x8_t up = vreinterpret_u8_u32(vdup_n_u32(load_u32_unaligned(prev + i)));
            // `vhadd_u8` computes exact floor((left + up) / 2) per lane.
            left = vadd_u8(cur, vhadd_u8(left, up));
            store_u32_unaligned(dst + i, vget_lane_u32(vreinterpret_u32_u8(left), 0));
        }
        for (; i < width; ++i) {
            const unsigned avg = ((unsigned)dst[i - 4u] + (unsigned)prev[i]) >> 1;
            dst[i] = (uint8_t)(src[i] + avg);
        }
        return;
#elif defined(FUTUREOX_PNG_SSE2)
        const __m128i mask_fe = _mm_set1_epi8((char)0xFE);
        __m128i left = _mm_setzero_si128();
        for (; i + 4u <= width; i += 4u) {
            const __m128i cur = _mm_cvtsi32_si128((int)load_u32_unaligned(src + i));
            const __m128i up = _mm_cvtsi32_si128((int)load_u32_unaligned(prev + i));
            // Exact floor((left + up) / 2) without overflow: (a & b) + ((a ^ b) >> 1).
            const __m128i x = _mm_and_si128(_mm_xor_si128(left, up), mask_fe);
            const __m128i avg = _mm_add_epi8(
                _mm_and_si128(left, up),
                _mm_srli_epi16(x, 1)
            );
            left = _mm_add_epi8(cur, avg);
            store_u32_unaligned(dst + i, (uint32_t)_mm_cvtsi128_si32(left));
        }
        for (; i < width; ++i) {
            const unsigned avg = ((unsigned)dst[i - 4u] + (unsigned)prev[i]) >> 1;
            dst[i] = (uint8_t)(src[i] + avg);
        }
        return;
#endif
    }
    const size_t head = bpp < width ? bpp : width;
    for (size_t i = 0; i < head; ++i) {
        dst[i] = (uint8_t)(src[i] + (prev[i] >> 1));
    }
    for (size_t i = head; i < width; ++i) {
        const unsigned avg = ((unsigned)dst[i - bpp] + (unsigned)prev[i]) >> 1;
        dst[i] = (uint8_t)(src[i] + avg);
    }
}

static void unfilter_paeth_row(
    const uint8_t* src,
    const uint8_t* prev,
    uint8_t* dst,
    size_t width,
    size_t bpp
) {
    // On the first row (up = upper_left = 0), paeth(left, 0, 0) === left for
    // every left in 0..=255, so Paeth reduces identically to Sub.
    if (prev == NULL) {
        unfilter_sub_row(src, dst, width, bpp);
        return;
    }
    if (bpp == 4u && width >= 4u) {
        size_t i = 0;
#if defined(FUTUREOX_PNG_NEON)
        const int16x4_t mask_ff = vdup_n_s16(0x00FF);
        int16x4_t a = vdup_n_s16(0);
        int16x4_t c = vdup_n_s16(0);
        for (; i + 4u <= width; i += 4u) {
            const uint8x8_t cur8 = vreinterpret_u8_u32(vdup_n_u32(load_u32_unaligned(src + i)));
            const uint8x8_t up8 = vreinterpret_u8_u32(vdup_n_u32(load_u32_unaligned(prev + i)));
            const int16x4_t cur = vreinterpret_s16_u16(vget_low_u16(vmovl_u8(cur8)));
            const int16x4_t b = vreinterpret_s16_u16(vget_low_u16(vmovl_u8(up8)));
            const int16x4_t db = vsub_s16(b, c);
            const int16x4_t da = vsub_s16(a, c);
            const int16x4_t dc = vadd_s16(da, db);
            const int16x4_t pa = vabs_s16(db);
            const int16x4_t pb = vabs_s16(da);
            const int16x4_t pc = vabs_s16(dc);
            const uint16x4_t ma = vand_u16(vcle_s16(pa, pb), vcle_s16(pa, pc));
            const uint16x4_t mb = vcle_s16(pb, pc);
            const int16x4_t pred = vbsl_s16(ma, a, vbsl_s16(mb, b, c));
            a = vand_s16(vadd_s16(cur, pred), mask_ff);
            c = b;
            const uint8x8_t packed = vmovn_u16(vreinterpretq_u16_s16(vcombine_s16(a, a)));
            store_u32_unaligned(dst + i, vget_lane_u32(vreinterpret_u32_u8(packed), 0));
        }
        for (; i < width; ++i) {
            dst[i] = (uint8_t)(src[i] + paeth_scalar(dst[i - 4u], prev[i], prev[i - 4u]));
        }
        return;
#elif defined(FUTUREOX_PNG_SSE2)
        const __m128i zero = _mm_setzero_si128();
        const __m128i mask_ff = _mm_set1_epi16(0x00FF);
        __m128i a = zero;
        __m128i c = zero;
        for (; i + 4u <= width; i += 4u) {
            const __m128i cur = _mm_unpacklo_epi8(
                _mm_cvtsi32_si128((int)load_u32_unaligned(src + i)),
                zero
            );
            const __m128i b = _mm_unpacklo_epi8(
                _mm_cvtsi32_si128((int)load_u32_unaligned(prev + i)),
                zero
            );
            const __m128i db = _mm_sub_epi16(b, c);
            const __m128i da = _mm_sub_epi16(a, c);
            const __m128i dc = _mm_add_epi16(da, db);
            const __m128i pa = _mm_max_epi16(db, _mm_sub_epi16(zero, db));
            const __m128i pb = _mm_max_epi16(da, _mm_sub_epi16(zero, da));
            const __m128i pc = _mm_max_epi16(dc, _mm_sub_epi16(zero, dc));
            const __m128i not_a = _mm_or_si128(_mm_cmpgt_epi16(pa, pb), _mm_cmpgt_epi16(pa, pc));
            const __m128i not_b = _mm_cmpgt_epi16(pb, pc);
            const __m128i bc = _mm_or_si128(
                _mm_andnot_si128(not_b, b),
                _mm_and_si128(not_b, c)
            );
            const __m128i pred = _mm_or_si128(
                _mm_andnot_si128(not_a, a),
                _mm_and_si128(not_a, bc)
            );
            a = _mm_and_si128(_mm_add_epi16(cur, pred), mask_ff);
            c = b;
            store_u32_unaligned(dst + i, (uint32_t)_mm_cvtsi128_si32(_mm_packus_epi16(a, zero)));
        }
        for (; i < width; ++i) {
            dst[i] = (uint8_t)(src[i] + paeth_scalar(dst[i - 4u], prev[i], prev[i - 4u]));
        }
        return;
#endif
    }
    const size_t head = bpp < width ? bpp : width;
    for (size_t i = 0; i < head; ++i) {
        dst[i] = (uint8_t)(src[i] + prev[i]);
    }
    for (size_t i = head; i < width; ++i) {
        dst[i] = (uint8_t)(src[i] + paeth_scalar(dst[i - bpp], prev[i], prev[i - bpp]));
    }
}

int futureox_simd_png_unfilter_rows(
    const uint8_t* src,
    size_t src_len,
    size_t row_bytes,
    size_t bpp,
    uint8_t* dst,
    size_t dst_len
) {
    if (src == NULL || dst == NULL || row_bytes == 0u || bpp == 0u || src_len == 0u) {
        return -1;
    }
    if (row_bytes == SIZE_MAX) {
        return -1;
    }
    const size_t src_stride = row_bytes + 1u;
    if ((src_len % src_stride) != 0u) {
        return -1;
    }
    const size_t rows = src_len / src_stride;
    if (rows == 0u || dst_len / row_bytes != rows || (dst_len % row_bytes) != 0u) {
        return -1;
    }

    for (size_t r = 0; r < rows; ++r) {
        const uint8_t* srow = src + r * src_stride;
        const uint8_t filter = srow[0];
        const uint8_t* payload = srow + 1u;
        const uint8_t* prev = (r == 0u) ? NULL : (dst + (r - 1u) * row_bytes);
        uint8_t* drow = dst + r * row_bytes;
        switch (filter) {
            case 0u:
                memcpy(drow, payload, row_bytes);
                break;
            case 1u:
                unfilter_sub_row(payload, drow, row_bytes, bpp);
                break;
            case 2u:
                unfilter_up_row(payload, prev, drow, row_bytes);
                break;
            case 3u:
                unfilter_avg_row(payload, prev, drow, row_bytes, bpp);
                break;
            case 4u:
                unfilter_paeth_row(payload, prev, drow, row_bytes, bpp);
                break;
            default:
                return -1;
        }
    }
    return 0;
}

int futureox_simd_f32_unit_exponent_bounds(
    const float* data,
    size_t count,
    uint32_t* out_max_bits,
    uint32_t* out_min_nonzero_bits
) {
    if (out_max_bits == NULL || out_min_nonzero_bits == NULL) {
        return 0;
    }
    if (count == 0u) {
        *out_max_bits = 0u;
        *out_min_nonzero_bits = 0xFFFFFFFFu;
        return 1;
    }
    if (data == NULL) {
        return 0;
    }

    const uint8_t* bytes = (const uint8_t*)data;

#if defined(FUTUREOX_PNG_NEON)
    const uint32x4_t ones = vdupq_n_u32(1u);
    uint32x4_t hi0 = vdupq_n_u32(0u);
    uint32x4_t hi1 = vdupq_n_u32(0u);
    uint32x4_t hi2 = vdupq_n_u32(0u);
    uint32x4_t hi3 = vdupq_n_u32(0u);
    uint32x4_t lo0 = vdupq_n_u32(0xFFFFFFFFu);
    uint32x4_t lo1 = vdupq_n_u32(0xFFFFFFFFu);
    uint32x4_t lo2 = vdupq_n_u32(0xFFFFFFFFu);
    uint32x4_t lo3 = vdupq_n_u32(0xFFFFFFFFu);

    size_t i = 0;
    while (i + 64u <= count) {
        for (size_t k = 0; k < 64u; k += 16u) {
            const uint32x4_t v0 = vreinterpretq_u32_u8(vld1q_u8(bytes + (i + k) * 4u));
            const uint32x4_t v1 = vreinterpretq_u32_u8(vld1q_u8(bytes + (i + k + 4u) * 4u));
            const uint32x4_t v2 = vreinterpretq_u32_u8(vld1q_u8(bytes + (i + k + 8u) * 4u));
            const uint32x4_t v3 = vreinterpretq_u32_u8(vld1q_u8(bytes + (i + k + 12u) * 4u));
            hi0 = vmaxq_u32(hi0, v0);
            hi1 = vmaxq_u32(hi1, v1);
            hi2 = vmaxq_u32(hi2, v2);
            hi3 = vmaxq_u32(hi3, v3);
            lo0 = vminq_u32(lo0, vsubq_u32(v0, ones));
            lo1 = vminq_u32(lo1, vsubq_u32(v1, ones));
            lo2 = vminq_u32(lo2, vsubq_u32(v2, ones));
            lo3 = vminq_u32(lo3, vsubq_u32(v3, ones));
        }
        const uint32x4_t hi_all = vmaxq_u32(vmaxq_u32(hi0, hi1), vmaxq_u32(hi2, hi3));
        if (vmaxvq_u32(hi_all) > 0x3F800000u) {
            return 0;
        }
        i += 64u;
    }

    while (i + 4u <= count) {
        const uint32x4_t v = vreinterpretq_u32_u8(vld1q_u8(bytes + i * 4u));
        hi0 = vmaxq_u32(hi0, v);
        lo0 = vminq_u32(lo0, vsubq_u32(v, ones));
        i += 4u;
    }

    const uint32x4_t hi_merged = vmaxq_u32(vmaxq_u32(hi0, hi1), vmaxq_u32(hi2, hi3));
    const uint32x4_t lo_merged = vminq_u32(vminq_u32(lo0, lo1), vminq_u32(lo2, lo3));
    uint32_t max_bits = vmaxvq_u32(hi_merged);
    uint32_t min_minus1 = vminvq_u32(lo_merged);
    for (; i < count; ++i) {
        const uint32_t bits = load_u32_unaligned(bytes + i * 4u);
        if (bits > max_bits) max_bits = bits;
        const uint32_t m1 = bits - 1u;
        if (m1 < min_minus1) min_minus1 = m1;
    }
    if (max_bits > 0x3F800000u) {
        return 0;
    }
    *out_max_bits = max_bits;
    *out_min_nonzero_bits = (min_minus1 == 0xFFFFFFFFu) ? 0xFFFFFFFFu : (min_minus1 + 1u);
    return 1;
#elif defined(FUTUREOX_PNG_SSE2)
#if defined(FUTUREOX_PNG_X86_DISPATCH)
    if (count >= 16u && png_cpu_has_avx2()) {
        return f32_unit_exponent_bounds_avx2(bytes, count, out_max_bits, out_min_nonzero_bits);
    }
    if (count >= 8u && png_cpu_has_sse41()) {
        return f32_unit_exponent_bounds_sse41(bytes, count, out_max_bits, out_min_nonzero_bits);
    }
#endif
    // Portable SSE2 unsigned u32 min/max via sign-bit flip (`x ^ 0x80000000`).
    const __m128i bias = _mm_set1_epi32((int)0x80000000u);
    const __m128i ones = _mm_set1_epi32(1);
    const __m128i limit_biased = _mm_set1_epi32((int)(0x3F800000u ^ 0x80000000u));
    __m128i hi_b = _mm_set1_epi32((int)0x80000000u); // biased 0u
    __m128i lo_b = _mm_set1_epi32((int)0x7FFFFFFFu); // biased 0xFFFFFFFFu

    size_t i = 0;
    while (i + 64u <= count) {
        for (size_t k = 0; k < 64u; k += 4u) {
            const __m128i v = _mm_loadu_si128((const __m128i*)(bytes + (i + k) * 4u));
            const __m128i vb = _mm_xor_si128(v, bias);
            const __m128i gt = _mm_cmpgt_epi32(vb, hi_b);
            hi_b = _mm_or_si128(_mm_and_si128(gt, vb), _mm_andnot_si128(gt, hi_b));

            const __m128i mb = _mm_xor_si128(_mm_sub_epi32(v, ones), bias);
            const __m128i lt = _mm_cmpgt_epi32(lo_b, mb);
            lo_b = _mm_or_si128(_mm_and_si128(lt, mb), _mm_andnot_si128(lt, lo_b));
        }
        if (_mm_movemask_epi8(_mm_cmpgt_epi32(hi_b, limit_biased)) != 0) {
            return 0;
        }
        i += 64u;
    }

    while (i + 4u <= count) {
        const __m128i v = _mm_loadu_si128((const __m128i*)(bytes + i * 4u));
        const __m128i vb = _mm_xor_si128(v, bias);
        const __m128i gt = _mm_cmpgt_epi32(vb, hi_b);
        hi_b = _mm_or_si128(_mm_and_si128(gt, vb), _mm_andnot_si128(gt, hi_b));

        const __m128i mb = _mm_xor_si128(_mm_sub_epi32(v, ones), bias);
        const __m128i lt = _mm_cmpgt_epi32(lo_b, mb);
        lo_b = _mm_or_si128(_mm_and_si128(lt, mb), _mm_andnot_si128(lt, lo_b));
        i += 4u;
    }

    _Alignas(16) uint32_t hi_lanes[4];
    _Alignas(16) uint32_t lo_lanes[4];
    _mm_store_si128((__m128i*)hi_lanes, _mm_xor_si128(hi_b, bias));
    _mm_store_si128((__m128i*)lo_lanes, _mm_xor_si128(lo_b, bias));

    uint32_t max_bits = 0u;
    uint32_t min_minus1 = 0xFFFFFFFFu;
    for (size_t lane = 0; lane < 4u; ++lane) {
        if (hi_lanes[lane] > max_bits) max_bits = hi_lanes[lane];
        if (lo_lanes[lane] < min_minus1) min_minus1 = lo_lanes[lane];
    }
    for (; i < count; ++i) {
        const uint32_t bits = load_u32_unaligned(bytes + i * 4u);
        if (bits > max_bits) max_bits = bits;
        const uint32_t m1 = bits - 1u;
        if (m1 < min_minus1) min_minus1 = m1;
    }
    if (max_bits > 0x3F800000u) {
        return 0;
    }
    *out_max_bits = max_bits;
    *out_min_nonzero_bits = (min_minus1 == 0xFFFFFFFFu) ? 0xFFFFFFFFu : (min_minus1 + 1u);
    return 1;
#else
    uint32_t max_bits = 0u;
    uint32_t min_minus1 = 0xFFFFFFFFu;
    for (size_t i = 0; i < count; ++i) {
        const uint32_t bits = load_u32_unaligned(bytes + i * 4u);
        if (bits > max_bits) max_bits = bits;
        const uint32_t m1 = bits - 1u;
        if (m1 < min_minus1) min_minus1 = m1;
        if (((i + 1u) & 63u) == 0u && max_bits > 0x3F800000u) {
            return 0;
        }
    }
    if (max_bits > 0x3F800000u) {
        return 0;
    }
    *out_max_bits = max_bits;
    *out_min_nonzero_bits = (min_minus1 == 0xFFFFFFFFu) ? 0xFFFFFFFFu : (min_minus1 + 1u);
    return 1;
#endif
}
