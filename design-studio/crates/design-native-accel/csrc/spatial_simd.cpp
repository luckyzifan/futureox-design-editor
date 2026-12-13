#if defined(__clang__)
#pragma clang fp contract(off)
#elif defined(__GNUC__)
#pragma GCC optimize("no-fp-contract")
#endif

#include "spatial_simd.hpp"

#if defined(__aarch64__) || defined(_M_ARM64)
#include <arm_neon.h>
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

#if defined(FUTUREOX_SPATIAL_X86_64)
inline int atomic_load_relaxed(volatile long* slot) noexcept {
#if defined(_MSC_VER) && !defined(__clang__)
    return static_cast<int>(_InterlockedCompareExchange(slot, 0L, 0L));
#else
    return static_cast<int>(__atomic_load_n(slot, __ATOMIC_RELAXED));
#endif
}

inline void atomic_store_relaxed(volatile long* slot, int val) noexcept {
#if defined(_MSC_VER) && !defined(__clang__)
    _InterlockedExchange(slot, static_cast<long>(val));
#else
    __atomic_store_n(slot, static_cast<long>(val), __ATOMIC_RELAXED);
#endif
}

// Returns bitmask: bit 0 = AVX2, bit 1 = BMI2.
inline int x86_spatial_isa_flags() noexcept {
    static volatile long cached = -1L;
    const int state = atomic_load_relaxed(&cached);
    if (state >= 0) {
        return state;
    }
    int flags = 0;
#if defined(__GNUC__) || defined(__clang__)
    unsigned int eax = 0, ebx = 0, ecx = 0, edx = 0;
    if (__get_cpuid(1, &eax, &ebx, &ecx, &edx)) {
        const bool osxsave = (ecx & (1u << 27)) != 0u;
        const bool avx = (ecx & (1u << 28)) != 0u;
        unsigned int eax7 = 0, ebx7 = 0, ecx7 = 0, edx7 = 0;
        if (__get_cpuid_count(7, 0, &eax7, &ebx7, &ecx7, &edx7)) {
            if ((ebx7 & (1u << 8)) != 0u) {
                flags |= 2; // BMI2
            }
            if (osxsave && avx) {
                unsigned int xcr0_lo = 0, xcr0_hi = 0;
                __asm__ volatile("xgetbv" : "=a"(xcr0_lo), "=d"(xcr0_hi) : "c"(0));
                if ((xcr0_lo & 0x6u) == 0x6u && (ebx7 & (1u << 5)) != 0u) {
                    flags |= 1; // AVX2
                }
            }
        }
    }
#elif defined(_MSC_VER)
    int info[4] = {0, 0, 0, 0};
    __cpuid(info, 0);
    if (info[0] >= 7) {
        __cpuid(info, 1);
        const bool osxsave = (info[2] & (1 << 27)) != 0;
        const bool avx = (info[2] & (1 << 28)) != 0;
        int info7[4] = {0, 0, 0, 0};
        __cpuidex(info7, 7, 0);
        if ((info7[1] & (1 << 8)) != 0) {
            flags |= 2;
        }
        if (osxsave && avx && ((_xgetbv(0) & 0x6) == 0x6) && (info7[1] & (1 << 5)) != 0) {
            flags |= 1;
        }
    }
#endif
    atomic_store_relaxed(&cached, flags);
    return flags;
}

#if defined(__GNUC__) || defined(__clang__)
__attribute__((target("bmi2")))
#endif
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

#if defined(__GNUC__) || defined(__clang__)
__attribute__((target("avx2")))
#endif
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
#if defined(FUTUREOX_SPATIAL_X86_64)
    if ((x86_spatial_isa_flags() & 2) != 0) {
        morton_encode_2d_bmi2(xs, ys, out_codes, count);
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
    const float32x4_t qx0 = vdupq_n_f32(q_min_x);
    const float32x4_t qy0 = vdupq_n_f32(q_min_y);
    const float32x4_t qx1 = vdupq_n_f32(q_max_x);
    const float32x4_t qy1 = vdupq_n_f32(q_max_y);
    size_t written = 0;
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const float32x4_t x0 = vld1q_f32(min_x + i);
        const float32x4_t y0 = vld1q_f32(min_y + i);
        const float32x4_t x1 = vld1q_f32(max_x + i);
        const float32x4_t y1 = vld1q_f32(max_y + i);
        const uint32x4_t disj_x = vorrq_u32(vcltq_f32(x1, qx0), vcgtq_f32(x0, qx1));
        const uint32x4_t disj_y = vorrq_u32(vcltq_f32(y1, qy0), vcgtq_f32(y0, qy1));
        const uint32x4_t disj = vorrq_u32(disj_x, disj_y);
        // Fast skip when all 4 lanes are disjoint (`vminvq_u32(disj) == 0xFFFFFFFF`).
        if (vminvq_u32(disj) != 0u) {
            continue;
        }
        uint32_t lanes[4];
        vst1q_u32(lanes, disj);
        for (uint32_t lane = 0; lane < 4; ++lane) {
            if (lanes[lane] == 0u) {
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
#elif defined(FUTUREOX_SPATIAL_X86_64)
    if ((x86_spatial_isa_flags() & 1) != 0) {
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
