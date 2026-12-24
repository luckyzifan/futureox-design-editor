#if defined(__clang__)
#pragma clang fp contract(off)
#endif

#include "cpu_features.h"
#include "spatial_simd.hpp"

// SoA columns are 4-byte-aligned `float`/`uint32_t`/`uint64_t` arrays; NEON
// `vld1q_*`/`vst1q_*` and x86 `_mm*_loadu_*`/`_mm*_storeu_*` tolerate natural
// element alignment. Local lane scratch below is explicitly 16-byte aligned.
static_assert(sizeof(float) == 4 && alignof(float) == 4, "Spatial kernels require 32-bit float");
static_assert(sizeof(uint32_t) == 4 && alignof(uint32_t) == 4, "Spatial kernels require 32-bit uint32_t");
static_assert(sizeof(uint64_t) == 8, "Spatial kernels require 64-bit uint64_t");

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#define FUTUREOX_SPATIAL_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#include <immintrin.h>
#if defined(__GNUC__) || defined(__clang__)
#include <cpuid.h>
#elif defined(_MSC_VER)
#include <intrin.h>
#endif
#define FUTUREOX_SPATIAL_X86_64 1
#endif

namespace {

inline uint64_t part1by1_u32_scalar(uint32_t v) noexcept {
    uint64_t x = static_cast<uint64_t>(v);
    x = (x | (x << 16)) & 0x0000FFFF0000FFFFULL;
    x = (x | (x << 8)) & 0x00FF00FF00FF00FFULL;
    x = (x | (x << 4)) & 0x0F0F0F0F0F0F0F0FULL;
    x = (x | (x << 2)) & 0x3333333333333333ULL;
    x = (x | (x << 1)) & 0x5555555555555555ULL;
    return x;
}

inline uint64_t morton_2d_scalar(uint32_t x, uint32_t y) noexcept {
    return part1by1_u32_scalar(x) | (part1by1_u32_scalar(y) << 1);
}

inline bool aabb_overlaps_scalar(
    float x0,
    float y0,
    float x1,
    float y1,
    float qx0,
    float qy0,
    float qx1,
    float qy1
) noexcept {
    return !(x1 < qx0 || x0 > qx1 || y1 < qy0 || y0 > qy1);
}

#if defined(FUTUREOX_SPATIAL_NEON)
inline uint64x2_t part1by1_u32x2_neon(uint32x2_t v) noexcept {
    const uint64x2_t m16 = vdupq_n_u64(0x0000FFFF0000FFFFULL);
    const uint64x2_t m8 = vdupq_n_u64(0x00FF00FF00FF00FFULL);
    const uint64x2_t m4 = vdupq_n_u64(0x0F0F0F0F0F0F0F0FULL);
    const uint64x2_t m2 = vdupq_n_u64(0x3333333333333333ULL);
    const uint64x2_t m1 = vdupq_n_u64(0x5555555555555555ULL);
    uint64x2_t x = vmovl_u32(v);
    x = vandq_u64(vorrq_u64(x, vshlq_n_u64(x, 16)), m16);
    x = vandq_u64(vorrq_u64(x, vshlq_n_u64(x, 8)), m8);
    x = vandq_u64(vorrq_u64(x, vshlq_n_u64(x, 4)), m4);
    x = vandq_u64(vorrq_u64(x, vshlq_n_u64(x, 2)), m2);
    x = vandq_u64(vorrq_u64(x, vshlq_n_u64(x, 1)), m1);
    return x;
}

void morton_encode_2d_neon(
    const uint32_t* xs,
    const uint32_t* ys,
    uint64_t* out_codes,
    size_t count
) noexcept {
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const uint32x4_t vx = vld1q_u32(xs + i);
        const uint32x4_t vy = vld1q_u32(ys + i);
        const uint64x2_t x_lo = part1by1_u32x2_neon(vget_low_u32(vx));
        const uint64x2_t y_lo = part1by1_u32x2_neon(vget_low_u32(vy));
        const uint64x2_t x_hi = part1by1_u32x2_neon(vget_high_u32(vx));
        const uint64x2_t y_hi = part1by1_u32x2_neon(vget_high_u32(vy));
        vst1q_u64(out_codes + i, vorrq_u64(x_lo, vshlq_n_u64(y_lo, 1)));
        vst1q_u64(out_codes + i + 2, vorrq_u64(x_hi, vshlq_n_u64(y_hi, 1)));
    }
    for (; i + 2 <= count; i += 2) {
        const uint64x2_t x = part1by1_u32x2_neon(vld1_u32(xs + i));
        const uint64x2_t y = part1by1_u32x2_neon(vld1_u32(ys + i));
        vst1q_u64(out_codes + i, vorrq_u64(x, vshlq_n_u64(y, 1)));
    }
    for (; i < count; ++i) {
        out_codes[i] = morton_2d_scalar(xs[i], ys[i]);
    }
}
#endif // FUTUREOX_SPATIAL_NEON

#if defined(FUTUREOX_SPATIAL_X86_64)
#if defined(__clang__)
#define FUTUREOX_SPATIAL_TARGET_BMI2 __attribute__((target("bmi2")))
#define FUTUREOX_SPATIAL_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_SPATIAL_TARGET_AVX512 __attribute__((target("avx512f,evex512")))
#elif defined(__GNUC__)
#define FUTUREOX_SPATIAL_TARGET_BMI2 __attribute__((target("bmi2")))
#define FUTUREOX_SPATIAL_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_SPATIAL_TARGET_AVX512 __attribute__((target("avx512f")))
#else
#define FUTUREOX_SPATIAL_TARGET_BMI2
#define FUTUREOX_SPATIAL_TARGET_AVX2
#define FUTUREOX_SPATIAL_TARGET_AVX512
#endif

inline unsigned popcount16(unsigned int mask) noexcept {
#if defined(_MSC_VER) && !defined(__clang__)
    return static_cast<unsigned>(__popcnt(mask));
#else
    return static_cast<unsigned>(__builtin_popcount(mask));
#endif
}

FUTUREOX_SPATIAL_TARGET_BMI2
void morton_encode_2d_bmi2(
    const uint32_t* xs,
    const uint32_t* ys,
    uint64_t* out_codes,
    size_t count
) noexcept {
    constexpr uint64_t EVEN_BITS = 0x5555555555555555ULL;
    constexpr uint64_t ODD_BITS = 0xAAAAAAAAAAAAAAAAULL;
    for (size_t i = 0; i < count; ++i) {
        out_codes[i] =
            _pdep_u64(static_cast<uint64_t>(xs[i]), EVEN_BITS) |
            _pdep_u64(static_cast<uint64_t>(ys[i]), ODD_BITS);
    }
}

FUTUREOX_SPATIAL_TARGET_AVX2
void morton_encode_2d_avx2(
    const uint32_t* xs,
    const uint32_t* ys,
    uint64_t* out_codes,
    size_t count
) noexcept {
    const __m256i m16 = _mm256_set1_epi64x(static_cast<long long>(0x0000FFFF0000FFFFULL));
    const __m256i m8 = _mm256_set1_epi64x(static_cast<long long>(0x00FF00FF00FF00FFULL));
    const __m256i m4 = _mm256_set1_epi64x(static_cast<long long>(0x0F0F0F0F0F0F0F0FULL));
    const __m256i m2 = _mm256_set1_epi64x(static_cast<long long>(0x3333333333333333ULL));
    const __m256i m1 = _mm256_set1_epi64x(static_cast<long long>(0x5555555555555555ULL));
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const __m128i vx32 = _mm_loadu_si128(reinterpret_cast<const __m128i*>(xs + i));
        const __m128i vy32 = _mm_loadu_si128(reinterpret_cast<const __m128i*>(ys + i));
        __m256i vx = _mm256_cvtepu32_epi64(vx32);
        vx = _mm256_and_si256(_mm256_or_si256(vx, _mm256_slli_epi64(vx, 16)), m16);
        vx = _mm256_and_si256(_mm256_or_si256(vx, _mm256_slli_epi64(vx, 8)), m8);
        vx = _mm256_and_si256(_mm256_or_si256(vx, _mm256_slli_epi64(vx, 4)), m4);
        vx = _mm256_and_si256(_mm256_or_si256(vx, _mm256_slli_epi64(vx, 2)), m2);
        vx = _mm256_and_si256(_mm256_or_si256(vx, _mm256_slli_epi64(vx, 1)), m1);

        __m256i vy = _mm256_cvtepu32_epi64(vy32);
        vy = _mm256_and_si256(_mm256_or_si256(vy, _mm256_slli_epi64(vy, 16)), m16);
        vy = _mm256_and_si256(_mm256_or_si256(vy, _mm256_slli_epi64(vy, 8)), m8);
        vy = _mm256_and_si256(_mm256_or_si256(vy, _mm256_slli_epi64(vy, 4)), m4);
        vy = _mm256_and_si256(_mm256_or_si256(vy, _mm256_slli_epi64(vy, 2)), m2);
        vy = _mm256_and_si256(_mm256_or_si256(vy, _mm256_slli_epi64(vy, 1)), m1);

        const __m256i code = _mm256_or_si256(vx, _mm256_slli_epi64(vy, 1));
        _mm256_storeu_si256(reinterpret_cast<__m256i*>(out_codes + i), code);
    }
    for (; i < count; ++i) {
        out_codes[i] = morton_2d_scalar(xs[i], ys[i]);
    }
}

FUTUREOX_SPATIAL_TARGET_AVX2
size_t aabb_intersect_avx2(
    const float* min_x,
    const float* min_y,
    const float* max_x,
    const float* max_y,
    size_t count,
    float q_min_x,
    float q_min_y,
    float q_max_x,
    float q_max_y,
    uint32_t* out_indices
) noexcept {
    const __m256 qx0 = _mm256_set1_ps(q_min_x);
    const __m256 qy0 = _mm256_set1_ps(q_min_y);
    const __m256 qx1 = _mm256_set1_ps(q_max_x);
    const __m256 qy1 = _mm256_set1_ps(q_max_y);
    size_t written = 0;
    size_t i = 0;
    for (; i + 8 <= count; i += 8) {
        const __m256 x0 = _mm256_loadu_ps(min_x + i);
        const __m256 y0 = _mm256_loadu_ps(min_y + i);
        const __m256 x1 = _mm256_loadu_ps(max_x + i);
        const __m256 y1 = _mm256_loadu_ps(max_y + i);
        const __m256 disj_x = _mm256_or_ps(
            _mm256_cmp_ps(x1, qx0, _CMP_LT_OQ),
            _mm256_cmp_ps(x0, qx1, _CMP_GT_OQ)
        );
        const __m256 disj_y = _mm256_or_ps(
            _mm256_cmp_ps(y1, qy0, _CMP_LT_OQ),
            _mm256_cmp_ps(y0, qy1, _CMP_GT_OQ)
        );
        const unsigned int disj_mask =
            static_cast<unsigned int>(_mm256_movemask_ps(_mm256_or_ps(disj_x, disj_y)));
        unsigned int hit_mask = (~disj_mask) & 0xFFu;
        while (hit_mask != 0u) {
#if defined(_MSC_VER) && !defined(__clang__)
            unsigned long lane = 0;
            _BitScanForward(&lane, hit_mask);
#else
            const unsigned int lane = static_cast<unsigned int>(__builtin_ctz(hit_mask));
#endif
            out_indices[written++] = static_cast<uint32_t>(i + lane);
            hit_mask &= (hit_mask - 1u);
        }
    }
    for (; i < count; ++i) {
        if (aabb_overlaps_scalar(
                min_x[i], min_y[i], max_x[i], max_y[i], q_min_x, q_min_y, q_max_x, q_max_y)) {
            out_indices[written++] = static_cast<uint32_t>(i);
        }
    }
    return written;
}

FUTUREOX_SPATIAL_TARGET_AVX512
size_t aabb_intersect_avx512(
    const float* min_x,
    const float* min_y,
    const float* max_x,
    const float* max_y,
    size_t count,
    float q_min_x,
    float q_min_y,
    float q_max_x,
    float q_max_y,
    uint32_t* out_indices
) noexcept {
    const __m512 qx0 = _mm512_set1_ps(q_min_x);
    const __m512 qy0 = _mm512_set1_ps(q_min_y);
    const __m512 qx1 = _mm512_set1_ps(q_max_x);
    const __m512 qy1 = _mm512_set1_ps(q_max_y);
    const __m512i step = _mm512_set1_epi32(16);
    __m512i idx_vec = _mm512_setr_epi32(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
    size_t written = 0;
    size_t i = 0;
    for (; i + 16 <= count; i += 16) {
        const __m512 x0 = _mm512_loadu_ps(min_x + i);
        const __m512 y0 = _mm512_loadu_ps(min_y + i);
        const __m512 x1 = _mm512_loadu_ps(max_x + i);
        const __m512 y1 = _mm512_loadu_ps(max_y + i);
        const __mmask16 disj =
            _mm512_cmp_ps_mask(x1, qx0, _CMP_LT_OQ) |
            _mm512_cmp_ps_mask(x0, qx1, _CMP_GT_OQ) |
            _mm512_cmp_ps_mask(y1, qy0, _CMP_LT_OQ) |
            _mm512_cmp_ps_mask(y0, qy1, _CMP_GT_OQ);
        const __mmask16 hit = static_cast<__mmask16>(~disj);
        if (hit != 0u) {
            _mm512_mask_compressstoreu_epi32(out_indices + written, hit, idx_vec);
            written += popcount16(static_cast<unsigned int>(hit));
        }
        idx_vec = _mm512_add_epi32(idx_vec, step);
    }
    for (; i < count; ++i) {
        if (aabb_overlaps_scalar(
                min_x[i], min_y[i], max_x[i], max_y[i], q_min_x, q_min_y, q_max_x, q_max_y)) {
            out_indices[written++] = static_cast<uint32_t>(i);
        }
    }
    return written;
}
#endif // FUTUREOX_SPATIAL_X86_64

} // namespace

extern "C" void futureox_cpp_morton_encode_2d_batch(
    const uint32_t* xs,
    const uint32_t* ys,
    uint64_t* out_codes,
    size_t count
) {
    if (xs == nullptr || ys == nullptr || out_codes == nullptr || count == 0) {
        return;
    }
#if defined(FUTUREOX_SPATIAL_NEON)
    morton_encode_2d_neon(xs, ys, out_codes, count);
    return;
#elif defined(FUTUREOX_SPATIAL_X86_64)
    const uint64_t x86_features = futureox_cpu_features();
    if ((x86_features & FUTUREOX_CPU_X86_BMI2) != 0u) {
        morton_encode_2d_bmi2(xs, ys, out_codes, count);
        return;
    }
    if ((x86_features & FUTUREOX_CPU_X86_AVX2) != 0u) {
        morton_encode_2d_avx2(xs, ys, out_codes, count);
        return;
    }
#endif
    for (size_t i = 0; i < count; ++i) {
        out_codes[i] = morton_2d_scalar(xs[i], ys[i]);
    }
}

extern "C" size_t futureox_cpp_simd_aabb_intersect_soa(
    const float* min_x,
    const float* min_y,
    const float* max_x,
    const float* max_y,
    size_t count,
    float q_min_x,
    float q_min_y,
    float q_max_x,
    float q_max_y,
    uint32_t* out_indices
) {
    if (min_x == nullptr || min_y == nullptr || max_x == nullptr || max_y == nullptr ||
        out_indices == nullptr || count == 0) {
        return 0;
    }
#if defined(FUTUREOX_SPATIAL_NEON)
    // Branchless NEON 4-lane hit compaction via bitmask + 16-entry LUT
    // (Hacker's Delight / Algorithms for Modern Hardware). Because `written <= i`
    // and `i + 4 <= count`, `written + 4 <= count` always holds so the 16-byte
    // store never writes past `out_indices[count - 1]`.
    alignas(16) static constexpr uint32_t BIT_WEIGHTS[4] = {1u, 2u, 4u, 8u};
    alignas(16) static constexpr uint32_t COMPACT_OFFSETS[16][4] = {
        {0u, 0u, 0u, 0u}, {0u, 0u, 0u, 0u}, {1u, 0u, 0u, 0u}, {0u, 1u, 0u, 0u},
        {2u, 0u, 0u, 0u}, {0u, 2u, 0u, 0u}, {1u, 2u, 0u, 0u}, {0u, 1u, 2u, 0u},
        {3u, 0u, 0u, 0u}, {0u, 3u, 0u, 0u}, {1u, 3u, 0u, 0u}, {0u, 1u, 3u, 0u},
        {2u, 3u, 0u, 0u}, {0u, 2u, 3u, 0u}, {1u, 2u, 3u, 0u}, {0u, 1u, 2u, 3u},
    };
    static constexpr uint8_t POPCOUNT4[16] = {
        0u, 1u, 1u, 2u, 1u, 2u, 2u, 3u,
        1u, 2u, 2u, 3u, 2u, 3u, 3u, 4u,
    };
    const float32x4_t qx0 = vdupq_n_f32(q_min_x);
    const float32x4_t qy0 = vdupq_n_f32(q_min_y);
    const float32x4_t qx1 = vdupq_n_f32(q_max_x);
    const float32x4_t qy1 = vdupq_n_f32(q_max_y);
    const uint32x4_t weights = vld1q_u32(BIT_WEIGHTS);
    size_t written = 0;
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const float32x4_t x0 = vld1q_f32(min_x + i);
        const float32x4_t y0 = vld1q_f32(min_y + i);
        const float32x4_t x1 = vld1q_f32(max_x + i);
        const float32x4_t y1 = vld1q_f32(max_y + i);
        const uint32x4_t disj_x = vorrq_u32(vcltq_f32(x1, qx0), vcgtq_f32(x0, qx1));
        const uint32x4_t disj_y = vorrq_u32(vcltq_f32(y1, qy0), vcgtq_f32(y0, qy1));
        const uint32x4_t hit = vmvnq_u32(vorrq_u32(disj_x, disj_y));
        const uint32_t mask = vaddvq_u32(vandq_u32(hit, weights));
        if (mask == 0u) {
            continue;
        }
        const uint32x4_t packed = vaddq_u32(
            vdupq_n_u32(static_cast<uint32_t>(i)),
            vld1q_u32(COMPACT_OFFSETS[mask])
        );
        vst1q_u32(out_indices + written, packed);
        written += POPCOUNT4[mask];
    }
    for (; i < count; ++i) {
        if (aabb_overlaps_scalar(
                min_x[i], min_y[i], max_x[i], max_y[i], q_min_x, q_min_y, q_max_x, q_max_y)) {
            out_indices[written++] = static_cast<uint32_t>(i);
        }
    }
    return written;
#elif defined(FUTUREOX_SPATIAL_X86_64)
    const uint64_t x86_features = futureox_cpu_features();
    if (count >= 16 && (x86_features & FUTUREOX_CPU_X86_AVX512F) != 0u) {
        return aabb_intersect_avx512(
            min_x, min_y, max_x, max_y, count, q_min_x, q_min_y, q_max_x, q_max_y, out_indices);
    }
    if ((x86_features & FUTUREOX_CPU_X86_AVX2) != 0u) {
        return aabb_intersect_avx2(
            min_x, min_y, max_x, max_y, count, q_min_x, q_min_y, q_max_x, q_max_y, out_indices);
    }
    const __m128 qx0 = _mm_set1_ps(q_min_x);
    const __m128 qy0 = _mm_set1_ps(q_min_y);
    const __m128 qx1 = _mm_set1_ps(q_max_x);
    const __m128 qy1 = _mm_set1_ps(q_max_y);
    size_t written = 0;
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const __m128 x0 = _mm_loadu_ps(min_x + i);
        const __m128 y0 = _mm_loadu_ps(min_y + i);
        const __m128 x1 = _mm_loadu_ps(max_x + i);
        const __m128 y1 = _mm_loadu_ps(max_y + i);
        const __m128 disj = _mm_or_ps(
            _mm_or_ps(_mm_cmplt_ps(x1, qx0), _mm_cmpgt_ps(x0, qx1)),
            _mm_or_ps(_mm_cmplt_ps(y1, qy0), _mm_cmpgt_ps(y0, qy1))
        );
        const unsigned int hit_mask = (~static_cast<unsigned int>(_mm_movemask_ps(disj))) & 0xFu;
        for (unsigned int lane = 0; lane < 4; ++lane) {
            if ((hit_mask & (1u << lane)) != 0u) {
                out_indices[written++] = static_cast<uint32_t>(i + lane);
            }
        }
    }
    for (; i < count; ++i) {
        if (aabb_overlaps_scalar(
                min_x[i], min_y[i], max_x[i], max_y[i], q_min_x, q_min_y, q_max_x, q_max_y)) {
            out_indices[written++] = static_cast<uint32_t>(i);
        }
    }
    return written;
#else
    size_t written = 0;
    for (size_t i = 0; i < count; ++i) {
        if (aabb_overlaps_scalar(
                min_x[i], min_y[i], max_x[i], max_y[i], q_min_x, q_min_y, q_max_x, q_max_y)) {
            out_indices[written++] = static_cast<uint32_t>(i);
        }
    }
    return written;
#endif
}
