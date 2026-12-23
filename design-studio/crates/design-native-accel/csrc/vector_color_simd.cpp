#if defined(__clang__)
#pragma clang fp contract(off)
#endif

#include "cpu_features.h"
#include "vector_color_simd.hpp"

#include <math.h>
#include <stdint.h>
#include <string.h>

static_assert(sizeof(double) == 8 && alignof(double) == 8,
              "Phase-2 geometry kernels require IEEE-754 binary64");
static_assert(sizeof(float) == 4 && alignof(float) == 4,
              "Phase-2 color/blur kernels require IEEE-754 binary32");
static_assert(sizeof(float[4]) == 16 && alignof(float[4]) == 4,
              "RGBA pixel layout must match Rust Pixel([f32; 4])");

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#define FUTUREOX_PHASE2_NEON 1
#if defined(__aarch64__) && !defined(_WIN32) && !defined(_MSC_VER) && \
    (defined(__clang__) || (defined(__GNUC__) && __GNUC__ >= 10)) && \
    defined(__has_include)
#if __has_include(<arm_sve.h>)
#include <arm_sve.h>
#define FUTUREOX_PHASE2_HAVE_SVE2 1
#define FUTUREOX_PHASE2_TARGET_SVE2 __attribute__((target("+sve2")))
#endif
#endif
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#include <immintrin.h>
#define FUTUREOX_PHASE2_X86_64 1
#if defined(__clang__)
#define FUTUREOX_PHASE2_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_PHASE2_TARGET_AVX512 \
    __attribute__((target("avx2,avx512f,avx512bw,avx512vl,evex512")))
#elif defined(__GNUC__)
#define FUTUREOX_PHASE2_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_PHASE2_TARGET_AVX512 \
    __attribute__((target("avx2,avx512f,avx512bw,avx512vl")))
#else
#define FUTUREOX_PHASE2_TARGET_AVX2
#define FUTUREOX_PHASE2_TARGET_AVX512
#endif
#endif

#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__)
extern "C" {
void futureox_asm_aarch64_affine_transform_points_f64(
    const double* src_xy,
    double* dst_xy,
    size_t point_count,
    const double m[6]
);
void futureox_asm_aarch64_affine_bounds_f64(
    const double* src_xy,
    size_t point_count,
    const double m[6],
    double out_bounds[4]
);
void futureox_asm_aarch64_premultiplied_srgb8_batch(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
);
}
#endif

namespace {

// 1 KB L1-resident exact unorm8 -> f32 LUT (`static_cast<float>(i) / 255.0f`).
alignas(64) constexpr float UNORM8_F32_LUT[256] = {
    0.0f / 255.0f,   1.0f / 255.0f,   2.0f / 255.0f,   3.0f / 255.0f,
    4.0f / 255.0f,   5.0f / 255.0f,   6.0f / 255.0f,   7.0f / 255.0f,
    8.0f / 255.0f,   9.0f / 255.0f,   10.0f / 255.0f,  11.0f / 255.0f,
    12.0f / 255.0f,  13.0f / 255.0f,  14.0f / 255.0f,  15.0f / 255.0f,
    16.0f / 255.0f,  17.0f / 255.0f,  18.0f / 255.0f,  19.0f / 255.0f,
    20.0f / 255.0f,  21.0f / 255.0f,  22.0f / 255.0f,  23.0f / 255.0f,
    24.0f / 255.0f,  25.0f / 255.0f,  26.0f / 255.0f,  27.0f / 255.0f,
    28.0f / 255.0f,  29.0f / 255.0f,  30.0f / 255.0f,  31.0f / 255.0f,
    32.0f / 255.0f,  33.0f / 255.0f,  34.0f / 255.0f,  35.0f / 255.0f,
    36.0f / 255.0f,  37.0f / 255.0f,  38.0f / 255.0f,  39.0f / 255.0f,
    40.0f / 255.0f,  41.0f / 255.0f,  42.0f / 255.0f,  43.0f / 255.0f,
    44.0f / 255.0f,  45.0f / 255.0f,  46.0f / 255.0f,  47.0f / 255.0f,
    48.0f / 255.0f,  49.0f / 255.0f,  50.0f / 255.0f,  51.0f / 255.0f,
    52.0f / 255.0f,  53.0f / 255.0f,  54.0f / 255.0f,  55.0f / 255.0f,
    56.0f / 255.0f,  57.0f / 255.0f,  58.0f / 255.0f,  59.0f / 255.0f,
    60.0f / 255.0f,  61.0f / 255.0f,  62.0f / 255.0f,  63.0f / 255.0f,
    64.0f / 255.0f,  65.0f / 255.0f,  66.0f / 255.0f,  67.0f / 255.0f,
    68.0f / 255.0f,  69.0f / 255.0f,  70.0f / 255.0f,  71.0f / 255.0f,
    72.0f / 255.0f,  73.0f / 255.0f,  74.0f / 255.0f,  75.0f / 255.0f,
    76.0f / 255.0f,  77.0f / 255.0f,  78.0f / 255.0f,  79.0f / 255.0f,
    80.0f / 255.0f,  81.0f / 255.0f,  82.0f / 255.0f,  83.0f / 255.0f,
    84.0f / 255.0f,  85.0f / 255.0f,  86.0f / 255.0f,  87.0f / 255.0f,
    88.0f / 255.0f,  89.0f / 255.0f,  90.0f / 255.0f,  91.0f / 255.0f,
    92.0f / 255.0f,  93.0f / 255.0f,  94.0f / 255.0f,  95.0f / 255.0f,
    96.0f / 255.0f,  97.0f / 255.0f,  98.0f / 255.0f,  99.0f / 255.0f,
    100.0f / 255.0f, 101.0f / 255.0f, 102.0f / 255.0f, 103.0f / 255.0f,
    104.0f / 255.0f, 105.0f / 255.0f, 106.0f / 255.0f, 107.0f / 255.0f,
    108.0f / 255.0f, 109.0f / 255.0f, 110.0f / 255.0f, 111.0f / 255.0f,
    112.0f / 255.0f, 113.0f / 255.0f, 114.0f / 255.0f, 115.0f / 255.0f,
    116.0f / 255.0f, 117.0f / 255.0f, 118.0f / 255.0f, 119.0f / 255.0f,
    120.0f / 255.0f, 121.0f / 255.0f, 122.0f / 255.0f, 123.0f / 255.0f,
    124.0f / 255.0f, 125.0f / 255.0f, 126.0f / 255.0f, 127.0f / 255.0f,
    128.0f / 255.0f, 129.0f / 255.0f, 130.0f / 255.0f, 131.0f / 255.0f,
    132.0f / 255.0f, 133.0f / 255.0f, 134.0f / 255.0f, 135.0f / 255.0f,
    136.0f / 255.0f, 137.0f / 255.0f, 138.0f / 255.0f, 139.0f / 255.0f,
    140.0f / 255.0f, 141.0f / 255.0f, 142.0f / 255.0f, 143.0f / 255.0f,
    144.0f / 255.0f, 145.0f / 255.0f, 146.0f / 255.0f, 147.0f / 255.0f,
    148.0f / 255.0f, 149.0f / 255.0f, 150.0f / 255.0f, 151.0f / 255.0f,
    152.0f / 255.0f, 153.0f / 255.0f, 154.0f / 255.0f, 155.0f / 255.0f,
    156.0f / 255.0f, 157.0f / 255.0f, 158.0f / 255.0f, 159.0f / 255.0f,
    160.0f / 255.0f, 161.0f / 255.0f, 162.0f / 255.0f, 163.0f / 255.0f,
    164.0f / 255.0f, 165.0f / 255.0f, 166.0f / 255.0f, 167.0f / 255.0f,
    168.0f / 255.0f, 169.0f / 255.0f, 170.0f / 255.0f, 171.0f / 255.0f,
    172.0f / 255.0f, 173.0f / 255.0f, 174.0f / 255.0f, 175.0f / 255.0f,
    176.0f / 255.0f, 177.0f / 255.0f, 178.0f / 255.0f, 179.0f / 255.0f,
    180.0f / 255.0f, 181.0f / 255.0f, 182.0f / 255.0f, 183.0f / 255.0f,
    184.0f / 255.0f, 185.0f / 255.0f, 186.0f / 255.0f, 187.0f / 255.0f,
    188.0f / 255.0f, 189.0f / 255.0f, 190.0f / 255.0f, 191.0f / 255.0f,
    192.0f / 255.0f, 193.0f / 255.0f, 194.0f / 255.0f, 195.0f / 255.0f,
    196.0f / 255.0f, 197.0f / 255.0f, 198.0f / 255.0f, 199.0f / 255.0f,
    200.0f / 255.0f, 201.0f / 255.0f, 202.0f / 255.0f, 203.0f / 255.0f,
    204.0f / 255.0f, 205.0f / 255.0f, 206.0f / 255.0f, 207.0f / 255.0f,
    208.0f / 255.0f, 209.0f / 255.0f, 210.0f / 255.0f, 211.0f / 255.0f,
    212.0f / 255.0f, 213.0f / 255.0f, 214.0f / 255.0f, 215.0f / 255.0f,
    216.0f / 255.0f, 217.0f / 255.0f, 218.0f / 255.0f, 219.0f / 255.0f,
    220.0f / 255.0f, 221.0f / 255.0f, 222.0f / 255.0f, 223.0f / 255.0f,
    224.0f / 255.0f, 225.0f / 255.0f, 226.0f / 255.0f, 227.0f / 255.0f,
    228.0f / 255.0f, 229.0f / 255.0f, 230.0f / 255.0f, 231.0f / 255.0f,
    232.0f / 255.0f, 233.0f / 255.0f, 234.0f / 255.0f, 235.0f / 255.0f,
    236.0f / 255.0f, 237.0f / 255.0f, 238.0f / 255.0f, 239.0f / 255.0f,
    240.0f / 255.0f, 241.0f / 255.0f, 242.0f / 255.0f, 243.0f / 255.0f,
    244.0f / 255.0f, 245.0f / 255.0f, 246.0f / 255.0f, 247.0f / 255.0f,
    248.0f / 255.0f, 249.0f / 255.0f, 250.0f / 255.0f, 251.0f / 255.0f,
    252.0f / 255.0f, 253.0f / 255.0f, 254.0f / 255.0f, 255.0f / 255.0f,
};

[[maybe_unused]] inline double rust_min_f64(double acc, double val) noexcept {
    // Matches Rust `f64::min` (IEEE-754 minNum): ignores NaN when acc is not NaN.
    if (isnan(val)) {
        return acc;
    }
    return val < acc ? val : acc;
}

[[maybe_unused]] inline double rust_max_f64(double acc, double val) noexcept {
    if (isnan(val)) {
        return acc;
    }
    return val > acc ? val : acc;
}

[[maybe_unused]] inline uint8_t premul_u8_exact(uint8_t c, uint8_t a) noexcept {
    const uint32_t t = static_cast<uint32_t>(c) * static_cast<uint32_t>(a) + 127u;
    return static_cast<uint8_t>((t + (t >> 8) + 1u) >> 8);
}

[[maybe_unused]] inline void affine_transform_points_scalar(
    const double* src_xy,
    double* dst_xy,
    size_t point_count,
    const double m[6]
) noexcept {
    const double m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3], m4 = m[4], m5 = m[5];
    for (size_t i = 0; i < point_count; ++i) {
        const double x = src_xy[i * 2];
        const double y = src_xy[i * 2 + 1];
        const double nx = (m0 * x + m2 * y) + m4;
        const double ny = (m1 * x + m3 * y) + m5;
        dst_xy[i * 2] = nx;
        dst_xy[i * 2 + 1] = ny;
    }
}

[[maybe_unused]] inline void affine_bounds_scalar(
    const double* src_xy,
    size_t point_count,
    const double m[6],
    double out_bounds[4]
) noexcept {
    double min_x = HUGE_VAL;
    double min_y = HUGE_VAL;
    double max_x = -HUGE_VAL;
    double max_y = -HUGE_VAL;
    const double m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3], m4 = m[4], m5 = m[5];
    for (size_t i = 0; i < point_count; ++i) {
        const double x = src_xy[i * 2];
        const double y = src_xy[i * 2 + 1];
        const double nx = (m0 * x + m2 * y) + m4;
        const double ny = (m1 * x + m3 * y) + m5;
        min_x = rust_min_f64(min_x, nx);
        min_y = rust_min_f64(min_y, ny);
        max_x = rust_max_f64(max_x, nx);
        max_y = rust_max_f64(max_y, ny);
    }
    out_bounds[0] = min_x;
    out_bounds[1] = min_y;
    out_bounds[2] = max_x;
    out_bounds[3] = max_y;
}

[[maybe_unused]] inline void eval_cubic_batch_scalar(
    const double p0[2],
    const double p1[2],
    const double p2[2],
    const double p3[2],
    const double* ts,
    double* out_xy,
    size_t count
) noexcept {
    const double p0x = p0[0], p0y = p0[1];
    const double p1x = p1[0], p1y = p1[1];
    const double p2x = p2[0], p2y = p2[1];
    const double p3x = p3[0], p3y = p3[1];
    for (size_t i = 0; i < count; ++i) {
        const double t = ts[i];
        const double u = 1.0 - t;
        const double u2 = u * u;
        const double t2 = t * t;
        const double b0 = u2 * u;
        const double b1 = (3.0 * u2) * t;
        const double b2 = (3.0 * u) * t2;
        const double b3 = t2 * t;
        out_xy[i * 2] = (((b0 * p0x + b1 * p1x) + b2 * p2x) + b3 * p3x);
        out_xy[i * 2 + 1] = (((b0 * p0y + b1 * p1y) + b2 * p2y) + b3 * p3y);
    }
}

[[maybe_unused]] inline void premultiplied_srgb8_scalar(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
) noexcept {
    for (size_t i = 0; i < pixel_count; ++i) {
        const uint8_t r = src_rgba8[i * 4];
        const uint8_t g = src_rgba8[i * 4 + 1];
        const uint8_t b = src_rgba8[i * 4 + 2];
        const uint8_t a = src_rgba8[i * 4 + 3];
        dst_f32x4[i * 4] = UNORM8_F32_LUT[premul_u8_exact(r, a)];
        dst_f32x4[i * 4 + 1] = UNORM8_F32_LUT[premul_u8_exact(g, a)];
        dst_f32x4[i * 4 + 2] = UNORM8_F32_LUT[premul_u8_exact(b, a)];
        dst_f32x4[i * 4 + 3] = UNORM8_F32_LUT[a];
    }
}

inline float sdr_encode_opaque_channel_scalar(
    float linear,
    const float thresholds[255],
    const uint8_t coarse[4096]
) noexcept {
    if (linear == 0.0f) {
        return linear; // Preserves -0.0f verbatim.
    }
    if (linear < 0.0f) {
        return 0.0f;
    }
    if (linear >= 1.0f) {
        return 1.0f;
    }
    uint32_t code = static_cast<uint32_t>(coarse[static_cast<size_t>(linear * 4096.0f)]);
    while (code < 255u && thresholds[code] <= linear) {
        ++code;
    }
    return UNORM8_F32_LUT[code];
}

inline size_t sdr_storage_encode_range_scalar(
    const float* src_f32x4,
    float* dst_f32x4,
    size_t start,
    size_t end,
    const float thresholds[255],
    const uint8_t coarse[4096],
    uint8_t* fallback_flags
) noexcept {
    size_t flagged = 0;
    for (size_t i = start; i < end; ++i) {
        const float r = src_f32x4[i * 4];
        const float g = src_f32x4[i * 4 + 1];
        const float b = src_f32x4[i * 4 + 2];
        const float a = src_f32x4[i * 4 + 3];
        if (a != 1.0f || isnan(r) || isnan(g) || isnan(b)) {
            fallback_flags[i] = 1u;
            ++flagged;
            continue;
        }
        dst_f32x4[i * 4] = sdr_encode_opaque_channel_scalar(r, thresholds, coarse);
        dst_f32x4[i * 4 + 1] = sdr_encode_opaque_channel_scalar(g, thresholds, coarse);
        dst_f32x4[i * 4 + 2] = sdr_encode_opaque_channel_scalar(b, thresholds, coarse);
        dst_f32x4[i * 4 + 3] = 1.0f;
    }
    return flagged;
}

// ============================================================================
// AArch64 NEON + ARMv9 FEAT_SVE2 implementations
// ============================================================================
#if defined(FUTUREOX_PHASE2_NEON)

[[maybe_unused]] inline void affine_transform_points_neon(
    const double* src_xy,
    double* dst_xy,
    size_t point_count,
    const double m[6]
) noexcept {
    const float64x2_t vm0 = vdupq_n_f64(m[0]);
    const float64x2_t vm1 = vdupq_n_f64(m[1]);
    const float64x2_t vm2 = vdupq_n_f64(m[2]);
    const float64x2_t vm3 = vdupq_n_f64(m[3]);
    const float64x2_t vm4 = vdupq_n_f64(m[4]);
    const float64x2_t vm5 = vdupq_n_f64(m[5]);
    size_t i = 0;
    for (; i + 2 <= point_count; i += 2) {
        const float64x2x2_t pts = vld2q_f64(src_xy + i * 2);
        const float64x2_t nx = vaddq_f64(
            vaddq_f64(vmulq_f64(vm0, pts.val[0]), vmulq_f64(vm2, pts.val[1])),
            vm4
        );
        const float64x2_t ny = vaddq_f64(
            vaddq_f64(vmulq_f64(vm1, pts.val[0]), vmulq_f64(vm3, pts.val[1])),
            vm5
        );
        const float64x2x2_t out = {{nx, ny}};
        vst2q_f64(dst_xy + i * 2, out);
    }
    if (i < point_count) {
        affine_transform_points_scalar(src_xy + i * 2, dst_xy + i * 2, point_count - i, m);
    }
}

[[maybe_unused]] inline void affine_bounds_neon(
    const double* src_xy,
    size_t point_count,
    const double m[6],
    double out_bounds[4]
) noexcept {
    const float64x2_t vm0 = vdupq_n_f64(m[0]);
    const float64x2_t vm1 = vdupq_n_f64(m[1]);
    const float64x2_t vm2 = vdupq_n_f64(m[2]);
    const float64x2_t vm3 = vdupq_n_f64(m[3]);
    const float64x2_t vm4 = vdupq_n_f64(m[4]);
    const float64x2_t vm5 = vdupq_n_f64(m[5]);
    float64x2_t vmin_x = vdupq_n_f64(HUGE_VAL);
    float64x2_t vmin_y = vdupq_n_f64(HUGE_VAL);
    float64x2_t vmax_x = vdupq_n_f64(-HUGE_VAL);
    float64x2_t vmax_y = vdupq_n_f64(-HUGE_VAL);
    size_t i = 0;
    for (; i + 2 <= point_count; i += 2) {
        const float64x2x2_t pts = vld2q_f64(src_xy + i * 2);
        const float64x2_t nx = vaddq_f64(
            vaddq_f64(vmulq_f64(vm0, pts.val[0]), vmulq_f64(vm2, pts.val[1])),
            vm4
        );
        const float64x2_t ny = vaddq_f64(
            vaddq_f64(vmulq_f64(vm1, pts.val[0]), vmulq_f64(vm3, pts.val[1])),
            vm5
        );
        vmin_x = vminnmq_f64(vmin_x, nx);
        vmin_y = vminnmq_f64(vmin_y, ny);
        vmax_x = vmaxnmq_f64(vmax_x, nx);
        vmax_y = vmaxnmq_f64(vmax_y, ny);
    }
    double min_x = vminnmvq_f64(vmin_x);
    double min_y = vminnmvq_f64(vmin_y);
    double max_x = vmaxnmvq_f64(vmax_x);
    double max_y = vmaxnmvq_f64(vmax_y);
    for (; i < point_count; ++i) {
        const double x = src_xy[i * 2];
        const double y = src_xy[i * 2 + 1];
        const double nx = (m[0] * x + m[2] * y) + m[4];
        const double ny = (m[1] * x + m[3] * y) + m[5];
        min_x = rust_min_f64(min_x, nx);
        min_y = rust_min_f64(min_y, ny);
        max_x = rust_max_f64(max_x, nx);
        max_y = rust_max_f64(max_y, ny);
    }
    out_bounds[0] = min_x;
    out_bounds[1] = min_y;
    out_bounds[2] = max_x;
    out_bounds[3] = max_y;
}

inline void eval_cubic_batch_neon(
    const double p0[2],
    const double p1[2],
    const double p2[2],
    const double p3[2],
    const double* ts,
    double* out_xy,
    size_t count
) noexcept {
    const float64x2_t v1 = vdupq_n_f64(1.0);
    const float64x2_t v3 = vdupq_n_f64(3.0);
    const float64x2_t vp0x = vdupq_n_f64(p0[0]);
    const float64x2_t vp0y = vdupq_n_f64(p0[1]);
    const float64x2_t vp1x = vdupq_n_f64(p1[0]);
    const float64x2_t vp1y = vdupq_n_f64(p1[1]);
    const float64x2_t vp2x = vdupq_n_f64(p2[0]);
    const float64x2_t vp2y = vdupq_n_f64(p2[1]);
    const float64x2_t vp3x = vdupq_n_f64(p3[0]);
    const float64x2_t vp3y = vdupq_n_f64(p3[1]);
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const float64x2_t t_a = vld1q_f64(ts + i);
        const float64x2_t t_b = vld1q_f64(ts + i + 2);
        const float64x2_t u_a = vsubq_f64(v1, t_a);
        const float64x2_t u_b = vsubq_f64(v1, t_b);
        const float64x2_t u2_a = vmulq_f64(u_a, u_a);
        const float64x2_t u2_b = vmulq_f64(u_b, u_b);
        const float64x2_t t2_a = vmulq_f64(t_a, t_a);
        const float64x2_t t2_b = vmulq_f64(t_b, t_b);

        const float64x2_t b0_a = vmulq_f64(u2_a, u_a);
        const float64x2_t b1_a = vmulq_f64(vmulq_f64(v3, u2_a), t_a);
        const float64x2_t b2_a = vmulq_f64(vmulq_f64(v3, u_a), t2_a);
        const float64x2_t b3_a = vmulq_f64(t2_a, t_a);

        const float64x2_t b0_b = vmulq_f64(u2_b, u_b);
        const float64x2_t b1_b = vmulq_f64(vmulq_f64(v3, u2_b), t_b);
        const float64x2_t b2_b = vmulq_f64(vmulq_f64(v3, u_b), t2_b);
        const float64x2_t b3_b = vmulq_f64(t2_b, t_b);

        const float64x2_t ox_a = vaddq_f64(
            vaddq_f64(
                vaddq_f64(vmulq_f64(b0_a, vp0x), vmulq_f64(b1_a, vp1x)),
                vmulq_f64(b2_a, vp2x)
            ),
            vmulq_f64(b3_a, vp3x)
        );
        const float64x2_t oy_a = vaddq_f64(
            vaddq_f64(
                vaddq_f64(vmulq_f64(b0_a, vp0y), vmulq_f64(b1_a, vp1y)),
                vmulq_f64(b2_a, vp2y)
            ),
            vmulq_f64(b3_a, vp3y)
        );
        const float64x2_t ox_b = vaddq_f64(
            vaddq_f64(
                vaddq_f64(vmulq_f64(b0_b, vp0x), vmulq_f64(b1_b, vp1x)),
                vmulq_f64(b2_b, vp2x)
            ),
            vmulq_f64(b3_b, vp3x)
        );
        const float64x2_t oy_b = vaddq_f64(
            vaddq_f64(
                vaddq_f64(vmulq_f64(b0_b, vp0y), vmulq_f64(b1_b, vp1y)),
                vmulq_f64(b2_b, vp2y)
            ),
            vmulq_f64(b3_b, vp3y)
        );
        const float64x2x2_t oa = {{ox_a, oy_a}};
        const float64x2x2_t ob = {{ox_b, oy_b}};
        vst2q_f64(out_xy + i * 2, oa);
        vst2q_f64(out_xy + (i + 2) * 2, ob);
    }
    for (; i + 2 <= count; i += 2) {
        const float64x2_t t = vld1q_f64(ts + i);
        const float64x2_t u = vsubq_f64(v1, t);
        const float64x2_t u2 = vmulq_f64(u, u);
        const float64x2_t t2 = vmulq_f64(t, t);
        const float64x2_t b0 = vmulq_f64(u2, u);
        const float64x2_t b1 = vmulq_f64(vmulq_f64(v3, u2), t);
        const float64x2_t b2 = vmulq_f64(vmulq_f64(v3, u), t2);
        const float64x2_t b3 = vmulq_f64(t2, t);
        const float64x2_t ox = vaddq_f64(
            vaddq_f64(
                vaddq_f64(vmulq_f64(b0, vp0x), vmulq_f64(b1, vp1x)),
                vmulq_f64(b2, vp2x)
            ),
            vmulq_f64(b3, vp3x)
        );
        const float64x2_t oy = vaddq_f64(
            vaddq_f64(
                vaddq_f64(vmulq_f64(b0, vp0y), vmulq_f64(b1, vp1y)),
                vmulq_f64(b2, vp2y)
            ),
            vmulq_f64(b3, vp3y)
        );
        const float64x2x2_t out = {{ox, oy}};
        vst2q_f64(out_xy + i * 2, out);
    }
    if (i < count) {
        eval_cubic_batch_scalar(p0, p1, p2, p3, ts + i, out_xy + i * 2, count - i);
    }
}

[[maybe_unused]] inline uint8x16_t premul_u8x16_neon(uint8x16_t c, uint8x16_t a) noexcept {
    const uint16x8_t v127 = vdupq_n_u16(127u);
    const uint16x8_t v1 = vdupq_n_u16(1u);
    uint16x8_t lo = vaddq_u16(vmull_u8(vget_low_u8(c), vget_low_u8(a)), v127);
    uint16x8_t hi = vaddq_u16(vmull_high_u8(c, a), v127);
    lo = vaddq_u16(vsraq_n_u16(lo, lo, 8), v1);
    hi = vaddq_u16(vsraq_n_u16(hi, hi, 8), v1);
    return vcombine_u8(vshrn_n_u16(lo, 8), vshrn_n_u16(hi, 8));
}

[[maybe_unused]] inline float32x4_t unorm8_u32x4_to_f32_neon(uint32x4_t u) noexcept {
    // Exact compensated multiply: fma(x, 1/255, x * r_lo) == f32(x)/255 for 0..=255.
    const float32x4_t r_hi = vdupq_n_f32(1.0f / 255.0f);
    const float32x4_t r_lo = vdupq_n_f32(-2.319175824e-10f);
    const float32x4_t x = vcvtq_f32_u32(u);
    return vfmaq_f32(vmulq_f32(x, r_lo), x, r_hi);
}

[[maybe_unused]] inline void premultiplied_srgb8_neon(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
) noexcept {
    size_t i = 0;
    for (; i + 16 <= pixel_count; i += 16) {
        const uint8x16x4_t rgba = vld4q_u8(src_rgba8 + i * 4);
        const uint8x16_t a = rgba.val[3];
        const uint8x16_t r = premul_u8x16_neon(rgba.val[0], a);
        const uint8x16_t g = premul_u8x16_neon(rgba.val[1], a);
        const uint8x16_t b = premul_u8x16_neon(rgba.val[2], a);

        const uint16x8_t r_lo = vmovl_u8(vget_low_u8(r));
        const uint16x8_t g_lo = vmovl_u8(vget_low_u8(g));
        const uint16x8_t b_lo = vmovl_u8(vget_low_u8(b));
        const uint16x8_t a_lo = vmovl_u8(vget_low_u8(a));

        float32x4x4_t q0 = {{
            unorm8_u32x4_to_f32_neon(vmovl_u16(vget_low_u16(r_lo))),
            unorm8_u32x4_to_f32_neon(vmovl_u16(vget_low_u16(g_lo))),
            unorm8_u32x4_to_f32_neon(vmovl_u16(vget_low_u16(b_lo))),
            unorm8_u32x4_to_f32_neon(vmovl_u16(vget_low_u16(a_lo))),
        }};
        vst4q_f32(dst_f32x4 + i * 4, q0);

        float32x4x4_t q1 = {{
            unorm8_u32x4_to_f32_neon(vmovl_high_u16(r_lo)),
            unorm8_u32x4_to_f32_neon(vmovl_high_u16(g_lo)),
            unorm8_u32x4_to_f32_neon(vmovl_high_u16(b_lo)),
            unorm8_u32x4_to_f32_neon(vmovl_high_u16(a_lo)),
        }};
        vst4q_f32(dst_f32x4 + (i + 4) * 4, q1);

        const uint16x8_t r_hi = vmovl_high_u8(r);
        const uint16x8_t g_hi = vmovl_high_u8(g);
        const uint16x8_t b_hi = vmovl_high_u8(b);
        const uint16x8_t a_hi = vmovl_high_u8(a);

        float32x4x4_t q2 = {{
            unorm8_u32x4_to_f32_neon(vmovl_u16(vget_low_u16(r_hi))),
            unorm8_u32x4_to_f32_neon(vmovl_u16(vget_low_u16(g_hi))),
            unorm8_u32x4_to_f32_neon(vmovl_u16(vget_low_u16(b_hi))),
            unorm8_u32x4_to_f32_neon(vmovl_u16(vget_low_u16(a_hi))),
        }};
        vst4q_f32(dst_f32x4 + (i + 8) * 4, q2);

        float32x4x4_t q3 = {{
            unorm8_u32x4_to_f32_neon(vmovl_high_u16(r_hi)),
            unorm8_u32x4_to_f32_neon(vmovl_high_u16(g_hi)),
            unorm8_u32x4_to_f32_neon(vmovl_high_u16(b_hi)),
            unorm8_u32x4_to_f32_neon(vmovl_high_u16(a_hi)),
        }};
        vst4q_f32(dst_f32x4 + (i + 12) * 4, q3);
    }
    if (i < pixel_count) {
        premultiplied_srgb8_scalar(src_rgba8 + i * 4, dst_f32x4 + i * 4, pixel_count - i);
    }
}

inline float32x4_t sdr_encode_opaque_channel_x4_neon(
    float32x4_t v,
    const float thresholds[255],
    const uint8_t coarse[4096]
) noexcept {
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    const uint32x4_t gt0 = vcgtq_f32(v, zero);
    const uint32x4_t lt1 = vcltq_f32(v, one);
    const uint32x4_t in_range = vandq_u32(gt0, lt1);
    const uint32x4_t eq0 = vceqq_f32(v, zero);
    const uint32x4_t ge1 = vcgeq_f32(v, one);

    // Fast path for all-boundary spans (e.g. white 1.0 or black 0.0 backgrounds).
    if (vmaxvq_u32(in_range) == 0u) {
        return vbslq_f32(eq0, v, vbslq_f32(ge1, one, zero));
    }

    // Clamp out-of-range lanes to 0.0f so both coarse[] lookup and threshold
    // stepping terminate immediately for boundary lanes.
    const float32x4_t clamped = vbslq_f32(in_range, v, zero);
    const uint32x4_t idx = vcvtq_u32_f32(vmulq_n_f32(clamped, 4096.0f));
    alignas(16) uint32_t idx_lanes[4];
    alignas(16) float c_lanes[4];
    vst1q_u32(idx_lanes, idx);
    vst1q_f32(c_lanes, clamped);

    uint32_t c0 = coarse[idx_lanes[0]];
    uint32_t c1 = coarse[idx_lanes[1]];
    uint32_t c2 = coarse[idx_lanes[2]];
    uint32_t c3 = coarse[idx_lanes[3]];
    while (c0 < 255u && thresholds[c0] <= c_lanes[0]) {
        ++c0;
    }
    while (c1 < 255u && thresholds[c1] <= c_lanes[1]) {
        ++c1;
    }
    while (c2 < 255u && thresholds[c2] <= c_lanes[2]) {
        ++c2;
    }
    while (c3 < 255u && thresholds[c3] <= c_lanes[3]) {
        ++c3;
    }
    alignas(16) const uint32_t codes[4] = {c0, c1, c2, c3};
    const float32x4_t encoded = unorm8_u32x4_to_f32_neon(vld1q_u32(codes));

    // Boundary cases: v == 0.0f -> v (preserves -0.0f); v < 0.0f -> 0.0f; v >= 1.0f -> 1.0f.
    float32x4_t res = vbslq_f32(in_range, encoded, zero);
    res = vbslq_f32(ge1, one, res);
    res = vbslq_f32(eq0, v, res);
    return res;
}

inline size_t sdr_storage_encode_neon(
    const float* src_f32x4,
    float* dst_f32x4,
    size_t pixel_count,
    const float thresholds[255],
    const uint8_t coarse[4096],
    uint8_t* fallback_flags
) noexcept {
    const float32x4_t one = vdupq_n_f32(1.0f);
    size_t flagged = 0;
    size_t i = 0;
    for (; i + 4 <= pixel_count; i += 4) {
        const float32x4x4_t px = vld4q_f32(src_f32x4 + i * 4);
        const uint32x4_t ok_a = vceqq_f32(px.val[3], one);
        const uint32x4_t ok_r = vceqq_f32(px.val[0], px.val[0]);
        const uint32x4_t ok_g = vceqq_f32(px.val[1], px.val[1]);
        const uint32x4_t ok_b = vceqq_f32(px.val[2], px.val[2]);
        const uint32x4_t ok = vandq_u32(vandq_u32(ok_a, ok_r), vandq_u32(ok_g, ok_b));
        if (vminvq_u32(ok) == 0xFFFFFFFFu) {
            const float32x4x4_t out = {{
                sdr_encode_opaque_channel_x4_neon(px.val[0], thresholds, coarse),
                sdr_encode_opaque_channel_x4_neon(px.val[1], thresholds, coarse),
                sdr_encode_opaque_channel_x4_neon(px.val[2], thresholds, coarse),
                one,
            }};
            vst4q_f32(dst_f32x4 + i * 4, out);
        } else {
            flagged += sdr_storage_encode_range_scalar(
                src_f32x4, dst_f32x4, i, i + 4, thresholds, coarse, fallback_flags
            );
        }
    }
    if (i < pixel_count) {
        flagged += sdr_storage_encode_range_scalar(
            src_f32x4, dst_f32x4, i, pixel_count, thresholds, coarse, fallback_flags
        );
    }
    return flagged;
}

#if defined(FUTUREOX_PHASE2_HAVE_SVE2)

FUTUREOX_PHASE2_TARGET_SVE2
void affine_transform_points_sve2(
    const double* src_xy,
    double* dst_xy,
    size_t point_count,
    const double m[6]
) noexcept {
    const uint64_t vl = svcntd();
    const svfloat64_t vm0 = svdup_f64(m[0]);
    const svfloat64_t vm1 = svdup_f64(m[1]);
    const svfloat64_t vm2 = svdup_f64(m[2]);
    const svfloat64_t vm3 = svdup_f64(m[3]);
    const svfloat64_t vm4 = svdup_f64(m[4]);
    const svfloat64_t vm5 = svdup_f64(m[5]);
    for (size_t i = 0; i < point_count; i += static_cast<size_t>(vl)) {
        const svbool_t pg = svwhilelt_b64(static_cast<uint64_t>(i), static_cast<uint64_t>(point_count));
        const svfloat64x2_t pts = svld2_f64(pg, src_xy + i * 2);
        const svfloat64_t x = svget2_f64(pts, 0);
        const svfloat64_t y = svget2_f64(pts, 1);
        const svfloat64_t nx = svadd_f64_x(
            pg,
            svadd_f64_x(pg, svmul_f64_x(pg, vm0, x), svmul_f64_x(pg, vm2, y)),
            vm4
        );
        const svfloat64_t ny = svadd_f64_x(
            pg,
            svadd_f64_x(pg, svmul_f64_x(pg, vm1, x), svmul_f64_x(pg, vm3, y)),
            vm5
        );
        svst2_f64(pg, dst_xy + i * 2, svcreate2_f64(nx, ny));
    }
}

FUTUREOX_PHASE2_TARGET_SVE2
void affine_bounds_sve2(
    const double* src_xy,
    size_t point_count,
    const double m[6],
    double out_bounds[4]
) noexcept {
    const uint64_t vl = svcntd();
    const svfloat64_t vm0 = svdup_f64(m[0]);
    const svfloat64_t vm1 = svdup_f64(m[1]);
    const svfloat64_t vm2 = svdup_f64(m[2]);
    const svfloat64_t vm3 = svdup_f64(m[3]);
    const svfloat64_t vm4 = svdup_f64(m[4]);
    const svfloat64_t vm5 = svdup_f64(m[5]);
    svfloat64_t vmin_x = svdup_f64(HUGE_VAL);
    svfloat64_t vmin_y = svdup_f64(HUGE_VAL);
    svfloat64_t vmax_x = svdup_f64(-HUGE_VAL);
    svfloat64_t vmax_y = svdup_f64(-HUGE_VAL);
    for (size_t i = 0; i < point_count; i += static_cast<size_t>(vl)) {
        const svbool_t pg = svwhilelt_b64(static_cast<uint64_t>(i), static_cast<uint64_t>(point_count));
        const svfloat64x2_t pts = svld2_f64(pg, src_xy + i * 2);
        const svfloat64_t x = svget2_f64(pts, 0);
        const svfloat64_t y = svget2_f64(pts, 1);
        const svfloat64_t nx = svadd_f64_x(
            pg,
            svadd_f64_x(pg, svmul_f64_x(pg, vm0, x), svmul_f64_x(pg, vm2, y)),
            vm4
        );
        const svfloat64_t ny = svadd_f64_x(
            pg,
            svadd_f64_x(pg, svmul_f64_x(pg, vm1, x), svmul_f64_x(pg, vm3, y)),
            vm5
        );
        vmin_x = svminnm_f64_m(pg, vmin_x, nx);
        vmin_y = svminnm_f64_m(pg, vmin_y, ny);
        vmax_x = svmaxnm_f64_m(pg, vmax_x, nx);
        vmax_y = svmaxnm_f64_m(pg, vmax_y, ny);
    }
    const svbool_t all = svptrue_b64();
    out_bounds[0] = svminnmv_f64(all, vmin_x);
    out_bounds[1] = svminnmv_f64(all, vmin_y);
    out_bounds[2] = svmaxnmv_f64(all, vmax_x);
    out_bounds[3] = svmaxnmv_f64(all, vmax_y);
}

FUTUREOX_PHASE2_TARGET_SVE2
void eval_cubic_batch_sve2(
    const double p0[2],
    const double p1[2],
    const double p2[2],
    const double p3[2],
    const double* ts,
    double* out_xy,
    size_t count
) noexcept {
    const uint64_t vl = svcntd();
    const svfloat64_t v1 = svdup_f64(1.0);
    const svfloat64_t v3 = svdup_f64(3.0);
    const svfloat64_t vp0x = svdup_f64(p0[0]);
    const svfloat64_t vp0y = svdup_f64(p0[1]);
    const svfloat64_t vp1x = svdup_f64(p1[0]);
    const svfloat64_t vp1y = svdup_f64(p1[1]);
    const svfloat64_t vp2x = svdup_f64(p2[0]);
    const svfloat64_t vp2y = svdup_f64(p2[1]);
    const svfloat64_t vp3x = svdup_f64(p3[0]);
    const svfloat64_t vp3y = svdup_f64(p3[1]);
    for (size_t i = 0; i < count; i += static_cast<size_t>(vl)) {
        const svbool_t pg = svwhilelt_b64(static_cast<uint64_t>(i), static_cast<uint64_t>(count));
        const svfloat64_t t = svld1_f64(pg, ts + i);
        const svfloat64_t u = svsub_f64_x(pg, v1, t);
        const svfloat64_t u2 = svmul_f64_x(pg, u, u);
        const svfloat64_t t2 = svmul_f64_x(pg, t, t);
        const svfloat64_t b0 = svmul_f64_x(pg, u2, u);
        const svfloat64_t b1 = svmul_f64_x(pg, svmul_f64_x(pg, v3, u2), t);
        const svfloat64_t b2 = svmul_f64_x(pg, svmul_f64_x(pg, v3, u), t2);
        const svfloat64_t b3 = svmul_f64_x(pg, t2, t);
        const svfloat64_t ox = svadd_f64_x(
            pg,
            svadd_f64_x(
                pg,
                svadd_f64_x(pg, svmul_f64_x(pg, b0, vp0x), svmul_f64_x(pg, b1, vp1x)),
                svmul_f64_x(pg, b2, vp2x)
            ),
            svmul_f64_x(pg, b3, vp3x)
        );
        const svfloat64_t oy = svadd_f64_x(
            pg,
            svadd_f64_x(
                pg,
                svadd_f64_x(pg, svmul_f64_x(pg, b0, vp0y), svmul_f64_x(pg, b1, vp1y)),
                svmul_f64_x(pg, b2, vp2y)
            ),
            svmul_f64_x(pg, b3, vp3y)
        );
        svst2_f64(pg, out_xy + i * 2, svcreate2_f64(ox, oy));
    }
}

FUTUREOX_PHASE2_TARGET_SVE2
svfloat32_t premul_u32_to_f32_sve2(
    svbool_t pg,
    svuint32_t c,
    svuint32_t a,
    svfloat32_t r_hi,
    svfloat32_t r_lo
) noexcept {
    svuint32_t t = svadd_n_u32_x(pg, svmul_u32_x(pg, c, a), 127u);
    t = svadd_n_u32_x(pg, svadd_u32_x(pg, t, svlsr_n_u32_x(pg, t, 8)), 1u);
    const svuint32_t p = svlsr_n_u32_x(pg, t, 8);
    const svfloat32_t xf = svcvt_f32_u32_x(pg, p);
    return svmla_f32_x(pg, svmul_f32_x(pg, xf, r_lo), xf, r_hi);
}

FUTUREOX_PHASE2_TARGET_SVE2
void premultiplied_srgb8_sve2(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
) noexcept {
    const uint64_t vl_w = svcntw();
    const svfloat32_t r_hi = svdup_f32(1.0f / 255.0f);
    const svfloat32_t r_lo = svdup_f32(-2.319175824e-10f);
    const svuint32_t lane_idx = svindex_u32(0u, 4u);
    for (size_t i = 0; i < pixel_count; i += static_cast<size_t>(vl_w)) {
        const svbool_t pg = svwhilelt_b32(static_cast<uint64_t>(i), static_cast<uint64_t>(pixel_count));
        const uint8_t* base = src_rgba8 + i * 4;
        const svuint32_t r = svld1ub_gather_u32offset_u32(pg, base, lane_idx);
        const svuint32_t g = svld1ub_gather_u32offset_u32(pg, base + 1, lane_idx);
        const svuint32_t b = svld1ub_gather_u32offset_u32(pg, base + 2, lane_idx);
        const svuint32_t a = svld1ub_gather_u32offset_u32(pg, base + 3, lane_idx);
        const svfloat32_t fr = premul_u32_to_f32_sve2(pg, r, a, r_hi, r_lo);
        const svfloat32_t fg = premul_u32_to_f32_sve2(pg, g, a, r_hi, r_lo);
        const svfloat32_t fb = premul_u32_to_f32_sve2(pg, b, a, r_hi, r_lo);
        const svfloat32_t af = svcvt_f32_u32_x(pg, a);
        const svfloat32_t fa = svmla_f32_x(pg, svmul_f32_x(pg, af, r_lo), af, r_hi);
        svst4_f32(pg, dst_f32x4 + i * 4, svcreate4_f32(fr, fg, fb, fa));
    }
}

FUTUREOX_PHASE2_TARGET_SVE2
svfloat32_t sdr_encode_opaque_channel_sve2(
    svbool_t pg,
    svfloat32_t v,
    const float thresholds[255],
    const uint8_t coarse[4096],
    svfloat32_t r_hi,
    svfloat32_t r_lo
) noexcept {
    const svbool_t gt0 = svcmpgt_n_f32(pg, v, 0.0f);
    const svbool_t lt1 = svcmplt_n_f32(pg, v, 1.0f);
    const svbool_t in_range = svand_b_z(pg, gt0, lt1);
    const svuint32_t idx = svcvt_u32_f32_z(in_range, svmul_n_f32_z(in_range, v, 4096.0f));
    svuint32_t code = svld1ub_gather_u32offset_u32(in_range, coarse, idx);
    svbool_t active = in_range;
    while (svptest_any(in_range, active)) {
        const svbool_t under = svand_b_z(active, active, svcmplt_n_u32(active, code, 255u));
        if (!svptest_any(in_range, under)) {
            break;
        }
        const svfloat32_t thr = svld1_gather_u32index_f32(under, thresholds, code);
        const svbool_t inc = svcmple_f32(under, thr, v);
        if (!svptest_any(in_range, inc)) {
            break;
        }
        code = svadd_n_u32_m(inc, code, 1u);
        active = inc;
    }
    const svfloat32_t xf = svcvt_f32_u32_z(in_range, code);
    const svfloat32_t encoded = svmla_f32_x(in_range, svmul_f32_x(in_range, xf, r_lo), xf, r_hi);
    svfloat32_t res = svsel_f32(in_range, encoded, svdup_f32(0.0f));
    res = svsel_f32(svcmpge_n_f32(pg, v, 1.0f), svdup_f32(1.0f), res);
    res = svsel_f32(svcmpeq_n_f32(pg, v, 0.0f), v, res);
    return res;
}

FUTUREOX_PHASE2_TARGET_SVE2
size_t sdr_storage_encode_sve2(
    const float* src_f32x4,
    float* dst_f32x4,
    size_t pixel_count,
    const float thresholds[255],
    const uint8_t coarse[4096],
    uint8_t* fallback_flags
) noexcept {
    const uint64_t vl_w = svcntw();
    const svfloat32_t one = svdup_f32(1.0f);
    const svfloat32_t r_hi = svdup_f32(1.0f / 255.0f);
    const svfloat32_t r_lo = svdup_f32(-2.319175824e-10f);
    size_t flagged = 0;
    for (size_t i = 0; i < pixel_count; i += static_cast<size_t>(vl_w)) {
        const size_t end = (i + static_cast<size_t>(vl_w) < pixel_count)
            ? (i + static_cast<size_t>(vl_w))
            : pixel_count;
        const svbool_t pg = svwhilelt_b32(static_cast<uint64_t>(i), static_cast<uint64_t>(pixel_count));
        const svfloat32x4_t px = svld4_f32(pg, src_f32x4 + i * 4);
        const svfloat32_t r = svget4_f32(px, 0);
        const svfloat32_t g = svget4_f32(px, 1);
        const svfloat32_t b = svget4_f32(px, 2);
        const svfloat32_t a = svget4_f32(px, 3);
        const svbool_t ok_a = svcmpeq_n_f32(pg, a, 1.0f);
        const svbool_t ok_r = svcmpeq_f32(pg, r, r);
        const svbool_t ok_g = svcmpeq_f32(pg, g, g);
        const svbool_t ok_b = svcmpeq_f32(pg, b, b);
        const svbool_t ok = svand_b_z(pg, svand_b_z(pg, ok_a, ok_r), svand_b_z(pg, ok_g, ok_b));
        if (!svptest_any(pg, svnot_b_z(pg, ok))) {
            const svfloat32_t or_ = sdr_encode_opaque_channel_sve2(pg, r, thresholds, coarse, r_hi, r_lo);
            const svfloat32_t og = sdr_encode_opaque_channel_sve2(pg, g, thresholds, coarse, r_hi, r_lo);
            const svfloat32_t ob = sdr_encode_opaque_channel_sve2(pg, b, thresholds, coarse, r_hi, r_lo);
            svst4_f32(pg, dst_f32x4 + i * 4, svcreate4_f32(or_, og, ob, one));
        } else {
            flagged += sdr_storage_encode_range_scalar(
                src_f32x4, dst_f32x4, i, end, thresholds, coarse, fallback_flags
            );
        }
    }
    return flagged;
}

#endif // FUTUREOX_PHASE2_HAVE_SVE2
#endif // FUTUREOX_PHASE2_NEON

// ============================================================================
// x86_64 SSE2 + AVX2 + AVX-512F/BW/VL implementations
// ============================================================================
#if defined(FUTUREOX_PHASE2_X86_64)

inline void affine_transform_points_sse2(
    const double* src_xy,
    double* dst_xy,
    size_t point_count,
    const double m[6]
) noexcept {
    const __m128d vm0 = _mm_set1_pd(m[0]);
    const __m128d vm1 = _mm_set1_pd(m[1]);
    const __m128d vm2 = _mm_set1_pd(m[2]);
    const __m128d vm3 = _mm_set1_pd(m[3]);
    const __m128d vm4 = _mm_set1_pd(m[4]);
    const __m128d vm5 = _mm_set1_pd(m[5]);
    size_t i = 0;
    for (; i + 2 <= point_count; i += 2) {
        const __m128d p0 = _mm_loadu_pd(src_xy + i * 2);
        const __m128d p1 = _mm_loadu_pd(src_xy + i * 2 + 2);
        const __m128d x = _mm_unpacklo_pd(p0, p1);
        const __m128d y = _mm_unpackhi_pd(p0, p1);
        const __m128d nx = _mm_add_pd(
            _mm_add_pd(_mm_mul_pd(vm0, x), _mm_mul_pd(vm2, y)),
            vm4
        );
        const __m128d ny = _mm_add_pd(
            _mm_add_pd(_mm_mul_pd(vm1, x), _mm_mul_pd(vm3, y)),
            vm5
        );
        _mm_storeu_pd(dst_xy + i * 2, _mm_unpacklo_pd(nx, ny));
        _mm_storeu_pd(dst_xy + i * 2 + 2, _mm_unpackhi_pd(nx, ny));
    }
    if (i < point_count) {
        affine_transform_points_scalar(src_xy + i * 2, dst_xy + i * 2, point_count - i, m);
    }
}

FUTUREOX_PHASE2_TARGET_AVX2
void affine_transform_points_avx2(
    const double* src_xy,
    double* dst_xy,
    size_t point_count,
    const double m[6]
) noexcept {
    const __m256d vm0 = _mm256_set1_pd(m[0]);
    const __m256d vm1 = _mm256_set1_pd(m[1]);
    const __m256d vm2 = _mm256_set1_pd(m[2]);
    const __m256d vm3 = _mm256_set1_pd(m[3]);
    const __m256d vm4 = _mm256_set1_pd(m[4]);
    const __m256d vm5 = _mm256_set1_pd(m[5]);
    size_t i = 0;
    for (; i + 4 <= point_count; i += 4) {
        const __m256d a = _mm256_loadu_pd(src_xy + i * 2);
        const __m256d b = _mm256_loadu_pd(src_xy + i * 2 + 4);
        const __m256d x = _mm256_unpacklo_pd(a, b);
        const __m256d y = _mm256_unpackhi_pd(a, b);
        const __m256d nx = _mm256_add_pd(
            _mm256_add_pd(_mm256_mul_pd(vm0, x), _mm256_mul_pd(vm2, y)),
            vm4
        );
        const __m256d ny = _mm256_add_pd(
            _mm256_add_pd(_mm256_mul_pd(vm1, x), _mm256_mul_pd(vm3, y)),
            vm5
        );
        _mm256_storeu_pd(dst_xy + i * 2, _mm256_unpacklo_pd(nx, ny));
        _mm256_storeu_pd(dst_xy + i * 2 + 4, _mm256_unpackhi_pd(nx, ny));
    }
    if (i < point_count) {
        affine_transform_points_sse2(src_xy + i * 2, dst_xy + i * 2, point_count - i, m);
    }
}

FUTUREOX_PHASE2_TARGET_AVX512
void affine_transform_points_avx512(
    const double* src_xy,
    double* dst_xy,
    size_t point_count,
    const double m[6]
) noexcept {
    const __m512d vm0 = _mm512_set1_pd(m[0]);
    const __m512d vm1 = _mm512_set1_pd(m[1]);
    const __m512d vm2 = _mm512_set1_pd(m[2]);
    const __m512d vm3 = _mm512_set1_pd(m[3]);
    const __m512d vm4 = _mm512_set1_pd(m[4]);
    const __m512d vm5 = _mm512_set1_pd(m[5]);
    size_t i = 0;
    for (; i + 8 <= point_count; i += 8) {
        const __m512d a = _mm512_loadu_pd(src_xy + i * 2);
        const __m512d b = _mm512_loadu_pd(src_xy + i * 2 + 8);
        const __m512d x = _mm512_unpacklo_pd(a, b);
        const __m512d y = _mm512_unpackhi_pd(a, b);
        const __m512d nx = _mm512_add_pd(
            _mm512_add_pd(_mm512_mul_pd(vm0, x), _mm512_mul_pd(vm2, y)),
            vm4
        );
        const __m512d ny = _mm512_add_pd(
            _mm512_add_pd(_mm512_mul_pd(vm1, x), _mm512_mul_pd(vm3, y)),
            vm5
        );
        _mm512_storeu_pd(dst_xy + i * 2, _mm512_unpacklo_pd(nx, ny));
        _mm512_storeu_pd(dst_xy + i * 2 + 8, _mm512_unpackhi_pd(nx, ny));
    }
    if (i < point_count) {
        affine_transform_points_avx2(src_xy + i * 2, dst_xy + i * 2, point_count - i, m);
    }
}

inline void affine_bounds_sse2(
    const double* src_xy,
    size_t point_count,
    const double m[6],
    double out_bounds[4]
) noexcept {
    const __m128d vm0 = _mm_set1_pd(m[0]);
    const __m128d vm1 = _mm_set1_pd(m[1]);
    const __m128d vm2 = _mm_set1_pd(m[2]);
    const __m128d vm3 = _mm_set1_pd(m[3]);
    const __m128d vm4 = _mm_set1_pd(m[4]);
    const __m128d vm5 = _mm_set1_pd(m[5]);
    __m128d vmin_x = _mm_set1_pd(HUGE_VAL);
    __m128d vmin_y = _mm_set1_pd(HUGE_VAL);
    __m128d vmax_x = _mm_set1_pd(-HUGE_VAL);
    __m128d vmax_y = _mm_set1_pd(-HUGE_VAL);
    size_t i = 0;
    for (; i + 2 <= point_count; i += 2) {
        const __m128d p0 = _mm_loadu_pd(src_xy + i * 2);
        const __m128d p1 = _mm_loadu_pd(src_xy + i * 2 + 2);
        const __m128d x = _mm_unpacklo_pd(p0, p1);
        const __m128d y = _mm_unpackhi_pd(p0, p1);
        const __m128d nx = _mm_add_pd(
            _mm_add_pd(_mm_mul_pd(vm0, x), _mm_mul_pd(vm2, y)),
            vm4
        );
        const __m128d ny = _mm_add_pd(
            _mm_add_pd(_mm_mul_pd(vm1, x), _mm_mul_pd(vm3, y)),
            vm5
        );
        // Operand order (val, acc): x86 minpd/maxpd returns 2nd operand on NaN,
        // so acc (initialized finite/inf, never NaN) matches Rust f64::min/max.
        vmin_x = _mm_min_pd(nx, vmin_x);
        vmin_y = _mm_min_pd(ny, vmin_y);
        vmax_x = _mm_max_pd(nx, vmax_x);
        vmax_y = _mm_max_pd(ny, vmax_y);
    }
    alignas(16) double lx[2], ly[2], hx[2], hy[2];
    _mm_store_pd(lx, vmin_x);
    _mm_store_pd(ly, vmin_y);
    _mm_store_pd(hx, vmax_x);
    _mm_store_pd(hy, vmax_y);
    double min_x = rust_min_f64(lx[0], lx[1]);
    double min_y = rust_min_f64(ly[0], ly[1]);
    double max_x = rust_max_f64(hx[0], hx[1]);
    double max_y = rust_max_f64(hy[0], hy[1]);
    for (; i < point_count; ++i) {
        const double x = src_xy[i * 2];
        const double y = src_xy[i * 2 + 1];
        const double nx = (m[0] * x + m[2] * y) + m[4];
        const double ny = (m[1] * x + m[3] * y) + m[5];
        min_x = rust_min_f64(min_x, nx);
        min_y = rust_min_f64(min_y, ny);
        max_x = rust_max_f64(max_x, nx);
        max_y = rust_max_f64(max_y, ny);
    }
    out_bounds[0] = min_x;
    out_bounds[1] = min_y;
    out_bounds[2] = max_x;
    out_bounds[3] = max_y;
}

FUTUREOX_PHASE2_TARGET_AVX2
void affine_bounds_avx2(
    const double* src_xy,
    size_t point_count,
    const double m[6],
    double out_bounds[4]
) noexcept {
    const __m256d vm0 = _mm256_set1_pd(m[0]);
    const __m256d vm1 = _mm256_set1_pd(m[1]);
    const __m256d vm2 = _mm256_set1_pd(m[2]);
    const __m256d vm3 = _mm256_set1_pd(m[3]);
    const __m256d vm4 = _mm256_set1_pd(m[4]);
    const __m256d vm5 = _mm256_set1_pd(m[5]);
    __m256d vmin_x = _mm256_set1_pd(HUGE_VAL);
    __m256d vmin_y = _mm256_set1_pd(HUGE_VAL);
    __m256d vmax_x = _mm256_set1_pd(-HUGE_VAL);
    __m256d vmax_y = _mm256_set1_pd(-HUGE_VAL);
    size_t i = 0;
    for (; i + 4 <= point_count; i += 4) {
        const __m256d a = _mm256_loadu_pd(src_xy + i * 2);
        const __m256d b = _mm256_loadu_pd(src_xy + i * 2 + 4);
        const __m256d x = _mm256_unpacklo_pd(a, b);
        const __m256d y = _mm256_unpackhi_pd(a, b);
        const __m256d nx = _mm256_add_pd(
            _mm256_add_pd(_mm256_mul_pd(vm0, x), _mm256_mul_pd(vm2, y)),
            vm4
        );
        const __m256d ny = _mm256_add_pd(
            _mm256_add_pd(_mm256_mul_pd(vm1, x), _mm256_mul_pd(vm3, y)),
            vm5
        );
        vmin_x = _mm256_min_pd(nx, vmin_x);
        vmin_y = _mm256_min_pd(ny, vmin_y);
        vmax_x = _mm256_max_pd(nx, vmax_x);
        vmax_y = _mm256_max_pd(ny, vmax_y);
    }
    alignas(32) double lx[4], ly[4], hx[4], hy[4];
    _mm256_store_pd(lx, vmin_x);
    _mm256_store_pd(ly, vmin_y);
    _mm256_store_pd(hx, vmax_x);
    _mm256_store_pd(hy, vmax_y);
    double min_x = rust_min_f64(rust_min_f64(lx[0], lx[1]), rust_min_f64(lx[2], lx[3]));
    double min_y = rust_min_f64(rust_min_f64(ly[0], ly[1]), rust_min_f64(ly[2], ly[3]));
    double max_x = rust_max_f64(rust_max_f64(hx[0], hx[1]), rust_max_f64(hx[2], hx[3]));
    double max_y = rust_max_f64(rust_max_f64(hy[0], hy[1]), rust_max_f64(hy[2], hy[3]));
    for (; i < point_count; ++i) {
        const double x = src_xy[i * 2];
        const double y = src_xy[i * 2 + 1];
        const double nx = (m[0] * x + m[2] * y) + m[4];
        const double ny = (m[1] * x + m[3] * y) + m[5];
        min_x = rust_min_f64(min_x, nx);
        min_y = rust_min_f64(min_y, ny);
        max_x = rust_max_f64(max_x, nx);
        max_y = rust_max_f64(max_y, ny);
    }
    out_bounds[0] = min_x;
    out_bounds[1] = min_y;
    out_bounds[2] = max_x;
    out_bounds[3] = max_y;
}

FUTUREOX_PHASE2_TARGET_AVX512
void affine_bounds_avx512(
    const double* src_xy,
    size_t point_count,
    const double m[6],
    double out_bounds[4]
) noexcept {
    const __m512d vm0 = _mm512_set1_pd(m[0]);
    const __m512d vm1 = _mm512_set1_pd(m[1]);
    const __m512d vm2 = _mm512_set1_pd(m[2]);
    const __m512d vm3 = _mm512_set1_pd(m[3]);
    const __m512d vm4 = _mm512_set1_pd(m[4]);
    const __m512d vm5 = _mm512_set1_pd(m[5]);
    __m512d vmin_x = _mm512_set1_pd(HUGE_VAL);
    __m512d vmin_y = _mm512_set1_pd(HUGE_VAL);
    __m512d vmax_x = _mm512_set1_pd(-HUGE_VAL);
    __m512d vmax_y = _mm512_set1_pd(-HUGE_VAL);
    size_t i = 0;
    for (; i + 8 <= point_count; i += 8) {
        const __m512d a = _mm512_loadu_pd(src_xy + i * 2);
        const __m512d b = _mm512_loadu_pd(src_xy + i * 2 + 8);
        const __m512d x = _mm512_unpacklo_pd(a, b);
        const __m512d y = _mm512_unpackhi_pd(a, b);
        const __m512d nx = _mm512_add_pd(
            _mm512_add_pd(_mm512_mul_pd(vm0, x), _mm512_mul_pd(vm2, y)),
            vm4
        );
        const __m512d ny = _mm512_add_pd(
            _mm512_add_pd(_mm512_mul_pd(vm1, x), _mm512_mul_pd(vm3, y)),
            vm5
        );
        vmin_x = _mm512_min_pd(nx, vmin_x);
        vmin_y = _mm512_min_pd(ny, vmin_y);
        vmax_x = _mm512_max_pd(nx, vmax_x);
        vmax_y = _mm512_max_pd(ny, vmax_y);
    }
    alignas(64) double lx[8], ly[8], hx[8], hy[8];
    _mm512_store_pd(lx, vmin_x);
    _mm512_store_pd(ly, vmin_y);
    _mm512_store_pd(hx, vmax_x);
    _mm512_store_pd(hy, vmax_y);
    double min_x = HUGE_VAL, min_y = HUGE_VAL, max_x = -HUGE_VAL, max_y = -HUGE_VAL;
    for (int k = 0; k < 8; ++k) {
        min_x = rust_min_f64(min_x, lx[k]);
        min_y = rust_min_f64(min_y, ly[k]);
        max_x = rust_max_f64(max_x, hx[k]);
        max_y = rust_max_f64(max_y, hy[k]);
    }
    for (; i < point_count; ++i) {
        const double x = src_xy[i * 2];
        const double y = src_xy[i * 2 + 1];
        const double nx = (m[0] * x + m[2] * y) + m[4];
        const double ny = (m[1] * x + m[3] * y) + m[5];
        min_x = rust_min_f64(min_x, nx);
        min_y = rust_min_f64(min_y, ny);
        max_x = rust_max_f64(max_x, nx);
        max_y = rust_max_f64(max_y, ny);
    }
    out_bounds[0] = min_x;
    out_bounds[1] = min_y;
    out_bounds[2] = max_x;
    out_bounds[3] = max_y;
}

inline void eval_cubic_batch_sse2(
    const double p0[2],
    const double p1[2],
    const double p2[2],
    const double p3[2],
    const double* ts,
    double* out_xy,
    size_t count
) noexcept {
    const __m128d v1 = _mm_set1_pd(1.0);
    const __m128d v3 = _mm_set1_pd(3.0);
    const __m128d vp0x = _mm_set1_pd(p0[0]);
    const __m128d vp0y = _mm_set1_pd(p0[1]);
    const __m128d vp1x = _mm_set1_pd(p1[0]);
    const __m128d vp1y = _mm_set1_pd(p1[1]);
    const __m128d vp2x = _mm_set1_pd(p2[0]);
    const __m128d vp2y = _mm_set1_pd(p2[1]);
    const __m128d vp3x = _mm_set1_pd(p3[0]);
    const __m128d vp3y = _mm_set1_pd(p3[1]);
    size_t i = 0;
    for (; i + 2 <= count; i += 2) {
        const __m128d t = _mm_loadu_pd(ts + i);
        const __m128d u = _mm_sub_pd(v1, t);
        const __m128d u2 = _mm_mul_pd(u, u);
        const __m128d t2 = _mm_mul_pd(t, t);
        const __m128d b0 = _mm_mul_pd(u2, u);
        const __m128d b1 = _mm_mul_pd(_mm_mul_pd(v3, u2), t);
        const __m128d b2 = _mm_mul_pd(_mm_mul_pd(v3, u), t2);
        const __m128d b3 = _mm_mul_pd(t2, t);
        const __m128d ox = _mm_add_pd(
            _mm_add_pd(
                _mm_add_pd(_mm_mul_pd(b0, vp0x), _mm_mul_pd(b1, vp1x)),
                _mm_mul_pd(b2, vp2x)
            ),
            _mm_mul_pd(b3, vp3x)
        );
        const __m128d oy = _mm_add_pd(
            _mm_add_pd(
                _mm_add_pd(_mm_mul_pd(b0, vp0y), _mm_mul_pd(b1, vp1y)),
                _mm_mul_pd(b2, vp2y)
            ),
            _mm_mul_pd(b3, vp3y)
        );
        _mm_storeu_pd(out_xy + i * 2, _mm_unpacklo_pd(ox, oy));
        _mm_storeu_pd(out_xy + i * 2 + 2, _mm_unpackhi_pd(ox, oy));
    }
    if (i < count) {
        eval_cubic_batch_scalar(p0, p1, p2, p3, ts + i, out_xy + i * 2, count - i);
    }
}

FUTUREOX_PHASE2_TARGET_AVX2
void eval_cubic_batch_avx2(
    const double p0[2],
    const double p1[2],
    const double p2[2],
    const double p3[2],
    const double* ts,
    double* out_xy,
    size_t count
) noexcept {
    const __m256d v1 = _mm256_set1_pd(1.0);
    const __m256d v3 = _mm256_set1_pd(3.0);
    const __m256d vp0x = _mm256_set1_pd(p0[0]);
    const __m256d vp0y = _mm256_set1_pd(p0[1]);
    const __m256d vp1x = _mm256_set1_pd(p1[0]);
    const __m256d vp1y = _mm256_set1_pd(p1[1]);
    const __m256d vp2x = _mm256_set1_pd(p2[0]);
    const __m256d vp2y = _mm256_set1_pd(p2[1]);
    const __m256d vp3x = _mm256_set1_pd(p3[0]);
    const __m256d vp3y = _mm256_set1_pd(p3[1]);
    size_t i = 0;
    for (; i + 4 <= count; i += 4) {
        const __m256d t = _mm256_loadu_pd(ts + i);
        const __m256d u = _mm256_sub_pd(v1, t);
        const __m256d u2 = _mm256_mul_pd(u, u);
        const __m256d t2 = _mm256_mul_pd(t, t);
        const __m256d b0 = _mm256_mul_pd(u2, u);
        const __m256d b1 = _mm256_mul_pd(_mm256_mul_pd(v3, u2), t);
        const __m256d b2 = _mm256_mul_pd(_mm256_mul_pd(v3, u), t2);
        const __m256d b3 = _mm256_mul_pd(t2, t);
        const __m256d ox = _mm256_add_pd(
            _mm256_add_pd(
                _mm256_add_pd(_mm256_mul_pd(b0, vp0x), _mm256_mul_pd(b1, vp1x)),
                _mm256_mul_pd(b2, vp2x)
            ),
            _mm256_mul_pd(b3, vp3x)
        );
        const __m256d oy = _mm256_add_pd(
            _mm256_add_pd(
                _mm256_add_pd(_mm256_mul_pd(b0, vp0y), _mm256_mul_pd(b1, vp1y)),
                _mm256_mul_pd(b2, vp2y)
            ),
            _mm256_mul_pd(b3, vp3y)
        );
        const __m256d lo = _mm256_unpacklo_pd(ox, oy);
        const __m256d hi = _mm256_unpackhi_pd(ox, oy);
        _mm256_storeu_pd(out_xy + i * 2, _mm256_permute2f128_pd(lo, hi, 0x20));
        _mm256_storeu_pd(out_xy + i * 2 + 4, _mm256_permute2f128_pd(lo, hi, 0x31));
    }
    if (i < count) {
        eval_cubic_batch_sse2(p0, p1, p2, p3, ts + i, out_xy + i * 2, count - i);
    }
}

FUTUREOX_PHASE2_TARGET_AVX512
void eval_cubic_batch_avx512(
    const double p0[2],
    const double p1[2],
    const double p2[2],
    const double p3[2],
    const double* ts,
    double* out_xy,
    size_t count
) noexcept {
    const __m512d v1 = _mm512_set1_pd(1.0);
    const __m512d v3 = _mm512_set1_pd(3.0);
    const __m512d vp0x = _mm512_set1_pd(p0[0]);
    const __m512d vp0y = _mm512_set1_pd(p0[1]);
    const __m512d vp1x = _mm512_set1_pd(p1[0]);
    const __m512d vp1y = _mm512_set1_pd(p1[1]);
    const __m512d vp2x = _mm512_set1_pd(p2[0]);
    const __m512d vp2y = _mm512_set1_pd(p2[1]);
    const __m512d vp3x = _mm512_set1_pd(p3[0]);
    const __m512d vp3y = _mm512_set1_pd(p3[1]);
    const __m512i idx_lo = _mm512_setr_epi64(0, 8, 1, 9, 2, 10, 3, 11);
    const __m512i idx_hi = _mm512_setr_epi64(4, 12, 5, 13, 6, 14, 7, 15);
    size_t i = 0;
    for (; i + 8 <= count; i += 8) {
        const __m512d t = _mm512_loadu_pd(ts + i);
        const __m512d u = _mm512_sub_pd(v1, t);
        const __m512d u2 = _mm512_mul_pd(u, u);
        const __m512d t2 = _mm512_mul_pd(t, t);
        const __m512d b0 = _mm512_mul_pd(u2, u);
        const __m512d b1 = _mm512_mul_pd(_mm512_mul_pd(v3, u2), t);
        const __m512d b2 = _mm512_mul_pd(_mm512_mul_pd(v3, u), t2);
        const __m512d b3 = _mm512_mul_pd(t2, t);
        const __m512d ox = _mm512_add_pd(
            _mm512_add_pd(
                _mm512_add_pd(_mm512_mul_pd(b0, vp0x), _mm512_mul_pd(b1, vp1x)),
                _mm512_mul_pd(b2, vp2x)
            ),
            _mm512_mul_pd(b3, vp3x)
        );
        const __m512d oy = _mm512_add_pd(
            _mm512_add_pd(
                _mm512_add_pd(_mm512_mul_pd(b0, vp0y), _mm512_mul_pd(b1, vp1y)),
                _mm512_mul_pd(b2, vp2y)
            ),
            _mm512_mul_pd(b3, vp3y)
        );
        _mm512_storeu_pd(out_xy + i * 2, _mm512_permutex2var_pd(ox, idx_lo, oy));
        _mm512_storeu_pd(out_xy + i * 2 + 8, _mm512_permutex2var_pd(ox, idx_hi, oy));
    }
    if (i < count) {
        eval_cubic_batch_avx2(p0, p1, p2, p3, ts + i, out_xy + i * 2, count - i);
    }
}

FUTUREOX_PHASE2_TARGET_AVX2
inline __m256i premul_u32x8_avx2(__m256i ch, __m256i a, __m256i c127, __m256i c1) noexcept {
    const __m256i t = _mm256_add_epi32(_mm256_mullo_epi32(ch, a), c127);
    const __m256i s = _mm256_add_epi32(_mm256_add_epi32(t, _mm256_srli_epi32(t, 8)), c1);
    return _mm256_srli_epi32(s, 8);
}

FUTUREOX_PHASE2_TARGET_AVX2
void premultiplied_srgb8_avx2(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
) noexcept {
    const __m256i mask_ff = _mm256_set1_epi32(0xFF);
    const __m256i c127 = _mm256_set1_epi32(127);
    const __m256i c1 = _mm256_set1_epi32(1);
    size_t i = 0;
    for (; i + 8 <= pixel_count; i += 8) {
        const __m256i px = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(src_rgba8 + i * 4));
        const __m256i r = _mm256_and_si256(px, mask_ff);
        const __m256i g = _mm256_and_si256(_mm256_srli_epi32(px, 8), mask_ff);
        const __m256i b = _mm256_and_si256(_mm256_srli_epi32(px, 16), mask_ff);
        const __m256i a = _mm256_srli_epi32(px, 24);

        const __m256 fr = _mm256_i32gather_ps(UNORM8_F32_LUT, premul_u32x8_avx2(r, a, c127, c1), 4);
        const __m256 fg = _mm256_i32gather_ps(UNORM8_F32_LUT, premul_u32x8_avx2(g, a, c127, c1), 4);
        const __m256 fb = _mm256_i32gather_ps(UNORM8_F32_LUT, premul_u32x8_avx2(b, a, c127, c1), 4);
        const __m256 fa = _mm256_i32gather_ps(UNORM8_F32_LUT, a, 4);

        // Interleave 8 pixels [fr, fg, fb, fa] into 4 x __m256 (32 floats).
        const __m256 rg_lo = _mm256_unpacklo_ps(fr, fg); // [r0,g0,r1,g1 | r4,g4,r5,g5]
        const __m256 rg_hi = _mm256_unpackhi_ps(fr, fg); // [r2,g2,r3,g3 | r6,g6,r7,g7]
        const __m256 ba_lo = _mm256_unpacklo_ps(fb, fa); // [b0,a0,b1,a1 | b4,a4,b5,a5]
        const __m256 ba_hi = _mm256_unpackhi_ps(fb, fa); // [b2,a2,b3,a3 | b6,a6,b7,a7]

        const __m256 p04 = _mm256_shuffle_ps(rg_lo, ba_lo, _MM_SHUFFLE(1, 0, 1, 0)); // [p0 | p4]
        const __m256 p15 = _mm256_shuffle_ps(rg_lo, ba_lo, _MM_SHUFFLE(3, 2, 3, 2)); // [p1 | p5]
        const __m256 p26 = _mm256_shuffle_ps(rg_hi, ba_hi, _MM_SHUFFLE(1, 0, 1, 0)); // [p2 | p6]
        const __m256 p37 = _mm256_shuffle_ps(rg_hi, ba_hi, _MM_SHUFFLE(3, 2, 3, 2)); // [p3 | p7]

        _mm256_storeu_ps(dst_f32x4 + i * 4, _mm256_permute2f128_ps(p04, p15, 0x20));
        _mm256_storeu_ps(dst_f32x4 + i * 4 + 8, _mm256_permute2f128_ps(p26, p37, 0x20));
        _mm256_storeu_ps(dst_f32x4 + i * 4 + 16, _mm256_permute2f128_ps(p04, p15, 0x31));
        _mm256_storeu_ps(dst_f32x4 + i * 4 + 24, _mm256_permute2f128_ps(p26, p37, 0x31));
    }
    if (i < pixel_count) {
        premultiplied_srgb8_scalar(src_rgba8 + i * 4, dst_f32x4 + i * 4, pixel_count - i);
    }
}

FUTUREOX_PHASE2_TARGET_AVX512
inline __m512i premul_u32x16_avx512(__m512i ch, __m512i a, __m512i c127, __m512i c1) noexcept {
    const __m512i t = _mm512_add_epi32(_mm512_mullo_epi32(ch, a), c127);
    const __m512i s = _mm512_add_epi32(_mm512_add_epi32(t, _mm512_srli_epi32(t, 8)), c1);
    return _mm512_srli_epi32(s, 8);
}

FUTUREOX_PHASE2_TARGET_AVX512
void premultiplied_srgb8_avx512(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
) noexcept {
    const __m512i mask_ff = _mm512_set1_epi32(0xFF);
    const __m512i c127 = _mm512_set1_epi32(127);
    const __m512i c1 = _mm512_set1_epi32(1);
    size_t i = 0;
    for (; i + 16 <= pixel_count; i += 16) {
        const __m512i px = _mm512_loadu_si512(reinterpret_cast<const void*>(src_rgba8 + i * 4));
        const __m512i r = _mm512_and_si512(px, mask_ff);
        const __m512i g = _mm512_and_si512(_mm512_srli_epi32(px, 8), mask_ff);
        const __m512i b = _mm512_and_si512(_mm512_srli_epi32(px, 16), mask_ff);
        const __m512i a = _mm512_srli_epi32(px, 24);

        const __m512 fr = _mm512_i32gather_ps(premul_u32x16_avx512(r, a, c127, c1), UNORM8_F32_LUT, 4);
        const __m512 fg = _mm512_i32gather_ps(premul_u32x16_avx512(g, a, c127, c1), UNORM8_F32_LUT, 4);
        const __m512 fb = _mm512_i32gather_ps(premul_u32x16_avx512(b, a, c127, c1), UNORM8_F32_LUT, 4);
        const __m512 fa = _mm512_i32gather_ps(a, UNORM8_F32_LUT, 4);

        const __m512 rg_lo = _mm512_unpacklo_ps(fr, fg);
        const __m512 rg_hi = _mm512_unpackhi_ps(fr, fg);
        const __m512 ba_lo = _mm512_unpacklo_ps(fb, fa);
        const __m512 ba_hi = _mm512_unpackhi_ps(fb, fa);

        // Each 128-bit lane k holds one pixel from group {0,4,8,12} etc.
        const __m512 g0 = _mm512_shuffle_ps(rg_lo, ba_lo, _MM_SHUFFLE(1, 0, 1, 0)); // [p0, p4, p8, p12]
        const __m512 g1 = _mm512_shuffle_ps(rg_lo, ba_lo, _MM_SHUFFLE(3, 2, 3, 2)); // [p1, p5, p9, p13]
        const __m512 g2 = _mm512_shuffle_ps(rg_hi, ba_hi, _MM_SHUFFLE(1, 0, 1, 0)); // [p2, p6, p10, p14]
        const __m512 g3 = _mm512_shuffle_ps(rg_hi, ba_hi, _MM_SHUFFLE(3, 2, 3, 2)); // [p3, p7, p11, p15]

        const __m512 q01_lo = _mm512_shuffle_f32x4(g0, g1, _MM_SHUFFLE(1, 0, 1, 0)); // [p0, p4, p1, p5]
        const __m512 q23_lo = _mm512_shuffle_f32x4(g2, g3, _MM_SHUFFLE(1, 0, 1, 0)); // [p2, p6, p3, p7]
        const __m512 q01_hi = _mm512_shuffle_f32x4(g0, g1, _MM_SHUFFLE(3, 2, 3, 2)); // [p8, p12, p9, p13]
        const __m512 q23_hi = _mm512_shuffle_f32x4(g2, g3, _MM_SHUFFLE(3, 2, 3, 2)); // [p10, p14, p11, p15]

        _mm512_storeu_ps(dst_f32x4 + i * 4,      _mm512_shuffle_f32x4(q01_lo, q23_lo, _MM_SHUFFLE(2, 0, 2, 0)));
        _mm512_storeu_ps(dst_f32x4 + i * 4 + 16, _mm512_shuffle_f32x4(q01_lo, q23_lo, _MM_SHUFFLE(3, 1, 3, 1)));
        _mm512_storeu_ps(dst_f32x4 + i * 4 + 32, _mm512_shuffle_f32x4(q01_hi, q23_hi, _MM_SHUFFLE(2, 0, 2, 0)));
        _mm512_storeu_ps(dst_f32x4 + i * 4 + 48, _mm512_shuffle_f32x4(q01_hi, q23_hi, _MM_SHUFFLE(3, 1, 3, 1)));
    }
    if (i < pixel_count) {
        premultiplied_srgb8_avx2(src_rgba8 + i * 4, dst_f32x4 + i * 4, pixel_count - i);
    }
}

FUTUREOX_PHASE2_TARGET_AVX2
__m256 sdr_encode_opaque_channel_x8_avx2(
    __m256 v,
    const float thresholds[255],
    const uint8_t coarse[4096]
) noexcept {
    const __m256 zero = _mm256_setzero_ps();
    const __m256 one = _mm256_set1_ps(1.0f);
    const __m256 gt0 = _mm256_cmp_ps(v, zero, _CMP_GT_OQ);
    const __m256 lt1 = _mm256_cmp_ps(v, one, _CMP_LT_OQ);
    const __m256 in_range = _mm256_and_ps(gt0, lt1);
    const __m256 clamped = _mm256_and_ps(in_range, v);
    const __m256i idx = _mm256_cvttps_epi32(_mm256_mul_ps(clamped, _mm256_set1_ps(4096.0f)));

    // Safe 4-byte word gather inside coarse[0..4095] (idx>>2 in 0..1023, zero OOB read).
    const __m256i word_idx = _mm256_srli_epi32(idx, 2);
    const __m256i byte_shift = _mm256_slli_epi32(_mm256_and_si256(idx, _mm256_set1_epi32(3)), 3);
    const __m256i words = _mm256_i32gather_epi32(
        reinterpret_cast<const int*>(coarse), word_idx, 4
    );
    __m256i code = _mm256_and_si256(_mm256_srlv_epi32(words, byte_shift), _mm256_set1_epi32(0xFF));

    const __m256i c254 = _mm256_set1_epi32(254);
    const __m256i c255 = _mm256_set1_epi32(255);
    const __m256i c1 = _mm256_set1_epi32(1);
    for (;;) {
        const __m256i under = _mm256_cmpgt_epi32(c255, code);
        const __m256i safe_idx = _mm256_min_epi32(code, c254);
        const __m256 thr = _mm256_i32gather_ps(thresholds, safe_idx, 4);
        const __m256 le = _mm256_cmp_ps(thr, v, _CMP_LE_OQ);
        const __m256 inc_f = _mm256_and_ps(
            in_range, _mm256_and_ps(_mm256_castsi256_ps(under), le)
        );
        if (_mm256_movemask_ps(inc_f) == 0) {
            break;
        }
        const __m256i inc = _mm256_and_si256(_mm256_castps_si256(inc_f), c1);
        code = _mm256_add_epi32(code, inc);
    }

    const __m256 encoded = _mm256_i32gather_ps(UNORM8_F32_LUT, code, 4);
    __m256 res = _mm256_blendv_ps(zero, encoded, in_range);
    res = _mm256_blendv_ps(res, one, _mm256_cmp_ps(v, one, _CMP_GE_OQ));
    res = _mm256_blendv_ps(res, v, _mm256_cmp_ps(v, zero, _CMP_EQ_OQ));
    return res;
}

FUTUREOX_PHASE2_TARGET_AVX2
size_t sdr_storage_encode_avx2(
    const float* src_f32x4,
    float* dst_f32x4,
    size_t pixel_count,
    const float thresholds[255],
    const uint8_t coarse[4096],
    uint8_t* fallback_flags
) noexcept {
    if ((reinterpret_cast<uintptr_t>(coarse) & 3u) != 0u) {
        return sdr_storage_encode_range_scalar(
            src_f32x4, dst_f32x4, 0, pixel_count, thresholds, coarse, fallback_flags
        );
    }
    const __m256 one = _mm256_set1_ps(1.0f);
    size_t flagged = 0;
    size_t i = 0;
    for (; i + 8 <= pixel_count; i += 8) {
        // Load 8 RGBA pixels (32 floats) and deinterleave to SoA r, g, b, a (8-wide).
        const __m256 v0 = _mm256_loadu_ps(src_f32x4 + i * 4);
        const __m256 v1 = _mm256_loadu_ps(src_f32x4 + i * 4 + 8);
        const __m256 v2 = _mm256_loadu_ps(src_f32x4 + i * 4 + 16);
        const __m256 v3 = _mm256_loadu_ps(src_f32x4 + i * 4 + 24);

        const __m256 p04 = _mm256_permute2f128_ps(v0, v2, 0x20); // [p0 | p4]
        const __m256 p15 = _mm256_permute2f128_ps(v0, v2, 0x31); // [p1 | p5]
        const __m256 p26 = _mm256_permute2f128_ps(v1, v3, 0x20); // [p2 | p6]
        const __m256 p37 = _mm256_permute2f128_ps(v1, v3, 0x31); // [p3 | p7]

        const __m256 t0 = _mm256_unpacklo_ps(p04, p15);
        const __m256 t1 = _mm256_unpackhi_ps(p04, p15);
        const __m256 t2 = _mm256_unpacklo_ps(p26, p37);
        const __m256 t3 = _mm256_unpackhi_ps(p26, p37);

        const __m256 r = _mm256_shuffle_ps(t0, t2, _MM_SHUFFLE(1, 0, 1, 0));
        const __m256 g = _mm256_shuffle_ps(t0, t2, _MM_SHUFFLE(3, 2, 3, 2));
        const __m256 b = _mm256_shuffle_ps(t1, t3, _MM_SHUFFLE(1, 0, 1, 0));
        const __m256 a = _mm256_shuffle_ps(t1, t3, _MM_SHUFFLE(3, 2, 3, 2));

        const __m256 ok_a = _mm256_cmp_ps(a, one, _CMP_EQ_OQ);
        const __m256 ok_r = _mm256_cmp_ps(r, r, _CMP_ORD_Q);
        const __m256 ok_g = _mm256_cmp_ps(g, g, _CMP_ORD_Q);
        const __m256 ok_b = _mm256_cmp_ps(b, b, _CMP_ORD_Q);
        const __m256 ok = _mm256_and_ps(_mm256_and_ps(ok_a, ok_r), _mm256_and_ps(ok_g, ok_b));
        if (_mm256_movemask_ps(ok) == 0xFF) {
            const __m256 or_ = sdr_encode_opaque_channel_x8_avx2(r, thresholds, coarse);
            const __m256 og = sdr_encode_opaque_channel_x8_avx2(g, thresholds, coarse);
            const __m256 ob = sdr_encode_opaque_channel_x8_avx2(b, thresholds, coarse);

            const __m256 rg_lo = _mm256_unpacklo_ps(or_, og);
            const __m256 rg_hi = _mm256_unpackhi_ps(or_, og);
            const __m256 ba_lo = _mm256_unpacklo_ps(ob, one);
            const __m256 ba_hi = _mm256_unpackhi_ps(ob, one);
            const __m256 o04 = _mm256_shuffle_ps(rg_lo, ba_lo, _MM_SHUFFLE(1, 0, 1, 0));
            const __m256 o15 = _mm256_shuffle_ps(rg_lo, ba_lo, _MM_SHUFFLE(3, 2, 3, 2));
            const __m256 o26 = _mm256_shuffle_ps(rg_hi, ba_hi, _MM_SHUFFLE(1, 0, 1, 0));
            const __m256 o37 = _mm256_shuffle_ps(rg_hi, ba_hi, _MM_SHUFFLE(3, 2, 3, 2));

            _mm256_storeu_ps(dst_f32x4 + i * 4, _mm256_permute2f128_ps(o04, o15, 0x20));
            _mm256_storeu_ps(dst_f32x4 + i * 4 + 8, _mm256_permute2f128_ps(o26, o37, 0x20));
            _mm256_storeu_ps(dst_f32x4 + i * 4 + 16, _mm256_permute2f128_ps(o04, o15, 0x31));
            _mm256_storeu_ps(dst_f32x4 + i * 4 + 24, _mm256_permute2f128_ps(o26, o37, 0x31));
        } else {
            flagged += sdr_storage_encode_range_scalar(
                src_f32x4, dst_f32x4, i, i + 8, thresholds, coarse, fallback_flags
            );
        }
    }
    if (i < pixel_count) {
        flagged += sdr_storage_encode_range_scalar(
            src_f32x4, dst_f32x4, i, pixel_count, thresholds, coarse, fallback_flags
        );
    }
    return flagged;
}

FUTUREOX_PHASE2_TARGET_AVX512
__m512 sdr_encode_opaque_channel_x16_avx512(
    __m512 v,
    const float thresholds[255],
    const uint8_t coarse[4096]
) noexcept {
    const __m512 zero = _mm512_setzero_ps();
    const __m512 one = _mm512_set1_ps(1.0f);
    const __mmask16 gt0 = _mm512_cmp_ps_mask(v, zero, _CMP_GT_OQ);
    const __mmask16 lt1 = _mm512_cmp_ps_mask(v, one, _CMP_LT_OQ);
    const __mmask16 in_range = static_cast<__mmask16>(gt0 & lt1);

    const __m512 clamped = _mm512_maskz_mov_ps(in_range, v);
    const __m512i idx = _mm512_cvttps_epi32(_mm512_mul_ps(clamped, _mm512_set1_ps(4096.0f)));
    const __m512i word_idx = _mm512_srli_epi32(idx, 2);
    const __m512i byte_shift = _mm512_slli_epi32(_mm512_and_si512(idx, _mm512_set1_epi32(3)), 3);
    const __m512i words = _mm512_mask_i32gather_epi32(
        _mm512_setzero_si512(), in_range, word_idx, reinterpret_cast<const int*>(coarse), 4
    );
    __m512i code = _mm512_and_si512(_mm512_srlv_epi32(words, byte_shift), _mm512_set1_epi32(0xFF));

    const __m512i c255 = _mm512_set1_epi32(255);
    const __m512i c1 = _mm512_set1_epi32(1);
    __mmask16 active = in_range;
    while (active != 0) {
        const __mmask16 under = _mm512_mask_cmpgt_epi32_mask(active, c255, code);
        if (under == 0) {
            break;
        }
        const __m512 thr = _mm512_mask_i32gather_ps(zero, under, code, thresholds, 4);
        const __mmask16 inc = _mm512_mask_cmp_ps_mask(under, thr, v, _CMP_LE_OQ);
        if (inc == 0) {
            break;
        }
        code = _mm512_mask_add_epi32(code, inc, code, c1);
        active = inc;
    }

    const __m512 encoded = _mm512_mask_i32gather_ps(zero, in_range, code, UNORM8_F32_LUT, 4);
    __m512 res = _mm512_mask_mov_ps(encoded, _mm512_cmp_ps_mask(v, one, _CMP_GE_OQ), one);
    res = _mm512_mask_mov_ps(res, _mm512_cmp_ps_mask(v, zero, _CMP_EQ_OQ), v);
    return res;
}

FUTUREOX_PHASE2_TARGET_AVX512
size_t sdr_storage_encode_avx512(
    const float* src_f32x4,
    float* dst_f32x4,
    size_t pixel_count,
    const float thresholds[255],
    const uint8_t coarse[4096],
    uint8_t* fallback_flags
) noexcept {
    if ((reinterpret_cast<uintptr_t>(coarse) & 3u) != 0u) {
        return sdr_storage_encode_range_scalar(
            src_f32x4, dst_f32x4, 0, pixel_count, thresholds, coarse, fallback_flags
        );
    }
    const __m512 one = _mm512_set1_ps(1.0f);
    size_t flagged = 0;
    size_t i = 0;
    for (; i + 16 <= pixel_count; i += 16) {
        const __m512 v0 = _mm512_loadu_ps(src_f32x4 + i * 4);
        const __m512 v1 = _mm512_loadu_ps(src_f32x4 + i * 4 + 16);
        const __m512 v2 = _mm512_loadu_ps(src_f32x4 + i * 4 + 32);
        const __m512 v3 = _mm512_loadu_ps(src_f32x4 + i * 4 + 48);

        // Regroup 16 pixels into 4 vectors where 128-bit lane k holds {p[k*4 + c]}.
        const __m512 q01_lo = _mm512_shuffle_f32x4(v0, v1, _MM_SHUFFLE(2, 0, 2, 0)); // [p0,p2, p4,p6]
        const __m512 q01_hi = _mm512_shuffle_f32x4(v0, v1, _MM_SHUFFLE(3, 1, 3, 1)); // [p1,p3, p5,p7]
        const __m512 q23_lo = _mm512_shuffle_f32x4(v2, v3, _MM_SHUFFLE(2, 0, 2, 0)); // [p8,p10, p12,p14]
        const __m512 q23_hi = _mm512_shuffle_f32x4(v2, v3, _MM_SHUFFLE(3, 1, 3, 1)); // [p9,p11, p13,p15]

        const __m512 g0 = _mm512_shuffle_f32x4(q01_lo, q23_lo, _MM_SHUFFLE(2, 0, 2, 0)); // [p0, p4, p8, p12]
        const __m512 g1 = _mm512_shuffle_f32x4(q01_hi, q23_hi, _MM_SHUFFLE(2, 0, 2, 0)); // [p1, p5, p9, p13]
        const __m512 g2 = _mm512_shuffle_f32x4(q01_lo, q23_lo, _MM_SHUFFLE(3, 1, 3, 1)); // [p2, p6, p10, p14]
        const __m512 g3 = _mm512_shuffle_f32x4(q01_hi, q23_hi, _MM_SHUFFLE(3, 1, 3, 1)); // [p3, p7, p11, p15]

        const __m512 t0 = _mm512_unpacklo_ps(g0, g1);
        const __m512 t1 = _mm512_unpackhi_ps(g0, g1);
        const __m512 t2 = _mm512_unpacklo_ps(g2, g3);
        const __m512 t3 = _mm512_unpackhi_ps(g2, g3);

        const __m512 r = _mm512_shuffle_ps(t0, t2, _MM_SHUFFLE(1, 0, 1, 0));
        const __m512 g = _mm512_shuffle_ps(t0, t2, _MM_SHUFFLE(3, 2, 3, 2));
        const __m512 b = _mm512_shuffle_ps(t1, t3, _MM_SHUFFLE(1, 0, 1, 0));
        const __m512 a = _mm512_shuffle_ps(t1, t3, _MM_SHUFFLE(3, 2, 3, 2));

        const __mmask16 ok = static_cast<__mmask16>(
            _mm512_cmp_ps_mask(a, one, _CMP_EQ_OQ) &
            _mm512_cmp_ps_mask(r, r, _CMP_ORD_Q) &
            _mm512_cmp_ps_mask(g, g, _CMP_ORD_Q) &
            _mm512_cmp_ps_mask(b, b, _CMP_ORD_Q)
        );
        if (ok == 0xFFFFu) {
            const __m512 or_ = sdr_encode_opaque_channel_x16_avx512(r, thresholds, coarse);
            const __m512 og = sdr_encode_opaque_channel_x16_avx512(g, thresholds, coarse);
            const __m512 ob = sdr_encode_opaque_channel_x16_avx512(b, thresholds, coarse);

            const __m512 rg_lo = _mm512_unpacklo_ps(or_, og);
            const __m512 rg_hi = _mm512_unpackhi_ps(or_, og);
            const __m512 ba_lo = _mm512_unpacklo_ps(ob, one);
            const __m512 ba_hi = _mm512_unpackhi_ps(ob, one);

            const __m512 og0 = _mm512_shuffle_ps(rg_lo, ba_lo, _MM_SHUFFLE(1, 0, 1, 0));
            const __m512 og1 = _mm512_shuffle_ps(rg_lo, ba_lo, _MM_SHUFFLE(3, 2, 3, 2));
            const __m512 og2 = _mm512_shuffle_ps(rg_hi, ba_hi, _MM_SHUFFLE(1, 0, 1, 0));
            const __m512 og3 = _mm512_shuffle_ps(rg_hi, ba_hi, _MM_SHUFFLE(3, 2, 3, 2));

            const __m512 oq01_lo = _mm512_shuffle_f32x4(og0, og1, _MM_SHUFFLE(1, 0, 1, 0));
            const __m512 oq23_lo = _mm512_shuffle_f32x4(og2, og3, _MM_SHUFFLE(1, 0, 1, 0));
            const __m512 oq01_hi = _mm512_shuffle_f32x4(og0, og1, _MM_SHUFFLE(3, 2, 3, 2));
            const __m512 oq23_hi = _mm512_shuffle_f32x4(og2, og3, _MM_SHUFFLE(3, 2, 3, 2));

            _mm512_storeu_ps(dst_f32x4 + i * 4,      _mm512_shuffle_f32x4(oq01_lo, oq23_lo, _MM_SHUFFLE(2, 0, 2, 0)));
            _mm512_storeu_ps(dst_f32x4 + i * 4 + 16, _mm512_shuffle_f32x4(oq01_lo, oq23_lo, _MM_SHUFFLE(3, 1, 3, 1)));
            _mm512_storeu_ps(dst_f32x4 + i * 4 + 32, _mm512_shuffle_f32x4(oq01_hi, oq23_hi, _MM_SHUFFLE(2, 0, 2, 0)));
            _mm512_storeu_ps(dst_f32x4 + i * 4 + 48, _mm512_shuffle_f32x4(oq01_hi, oq23_hi, _MM_SHUFFLE(3, 1, 3, 1)));
        } else {
            flagged += sdr_storage_encode_range_scalar(
                src_f32x4, dst_f32x4, i, i + 16, thresholds, coarse, fallback_flags
            );
        }
    }
    if (i < pixel_count) {
        flagged += sdr_storage_encode_avx2(
            src_f32x4 + i * 4,
            dst_f32x4 + i * 4,
            pixel_count - i,
            thresholds,
            coarse,
            fallback_flags + i
        );
    }
    return flagged;
}

#endif // FUTUREOX_PHASE2_X86_64

[[maybe_unused]] inline bool has_x86_avx512_phase2(uint64_t features) noexcept {
    constexpr uint64_t REQ =
        FUTUREOX_CPU_X86_AVX512F | FUTUREOX_CPU_X86_AVX512BW | FUTUREOX_CPU_X86_AVX512VL;
    return (features & REQ) == REQ;
}

[[maybe_unused]] inline bool has_x86_avx2_phase2(uint64_t features) noexcept {
    return (features & FUTUREOX_CPU_X86_AVX2) != 0u;
}

[[maybe_unused]] inline bool has_arm_sve2_phase2(uint64_t features) noexcept {
    return (features & FUTUREOX_CPU_ARM_SVE2) != 0u;
}

#if defined(FUTUREOX_PHASE2_NEON)
inline void store_rgba4_neon(
    uint8_t* dp,
    uint8x8_t r,
    uint8x8_t g,
    uint8x8_t b,
    uint8x8_t a
) noexcept {
    const uint8x8_t rg = vzip1_u8(r, g);
    const uint8x8_t ba = vzip1_u8(b, a);
    const uint16x8_t wide = vzip1q_u16(
        vreinterpretq_u16_u8(vcombine_u8(rg, rg)),
        vreinterpretq_u16_u8(vcombine_u8(ba, ba)));
    vst1q_u8(dp, vreinterpretq_u8_u16(wide));
}
#endif

[[maybe_unused]] inline void preview_q12_pixel_scalar(uint8_t* p) noexcept {
    const uint32_t alpha = p[3];
    for (int c = 0; c < 3; ++c) {
        if (alpha == 0u) {
            p[c] = 0u;
        } else {
            const uint32_t value = (uint32_t(p[c]) * 510u + alpha) / (alpha * 2u);
            p[c] = static_cast<uint8_t>(value < 255u ? value : 255u);
        }
    }
}

#if defined(FUTUREOX_PHASE2_NEON)
inline void preview_q12_neon(uint8_t* rgba, size_t pixel_count) noexcept {
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t limit = vdupq_n_f32(255.0f);
    const float32x4_t scale = vdupq_n_f32(510.0f);
    size_t i = 0;
    for (; i + 8 <= pixel_count; i += 8) {
        uint8_t* p = rgba + i * 4;
        const uint8x8x4_t px = vld4_u8(p);
        const uint16x8_t a16 = vmovl_u8(px.val[3]);
        const float32x4_t a_lo = vcvtq_f32_u32(vmovl_u16(vget_low_u16(a16)));
        const float32x4_t a_hi = vcvtq_f32_u32(vmovl_u16(vget_high_u16(a16)));
        const float32x4_t den_lo = vaddq_f32(a_lo, a_lo);
        const float32x4_t den_hi = vaddq_f32(a_hi, a_hi);
        const uint32x4_t zero_a_lo = vceqq_f32(a_lo, zero);
        const uint32x4_t zero_a_hi = vceqq_f32(a_hi, zero);
        uint8x8x4_t out;
        for (int c = 0; c < 3; ++c) {
            const uint16x8_t c16 = vmovl_u8(px.val[c]);
            const float32x4_t c_lo = vcvtq_f32_u32(vmovl_u16(vget_low_u16(c16)));
            const float32x4_t c_hi = vcvtq_f32_u32(vmovl_u16(vget_high_u16(c16)));
            const float32x4_t num_lo = vaddq_f32(a_lo, vmulq_f32(c_lo, scale));
            const float32x4_t num_hi = vaddq_f32(a_hi, vmulq_f32(c_hi, scale));
            const float32x4_t q_lo = vminq_f32(vrndmq_f32(vdivq_f32(num_lo, den_lo)), limit);
            const float32x4_t q_hi = vminq_f32(vrndmq_f32(vdivq_f32(num_hi, den_hi)), limit);
            const uint32x4_t r_lo = vcvtq_u32_f32(vbslq_f32(zero_a_lo, zero, q_lo));
            const uint32x4_t r_hi = vcvtq_u32_f32(vbslq_f32(zero_a_hi, zero, q_hi));
            out.val[c] = vmovn_u16(vcombine_u16(vmovn_u32(r_lo), vmovn_u32(r_hi)));
        }
        out.val[3] = px.val[3];
        vst4_u8(p, out);
    }
    for (; i < pixel_count; ++i) {
        preview_q12_pixel_scalar(rgba + i * 4);
    }
}
#endif

#if defined(FUTUREOX_PHASE2_X86_64)
inline void preview_q12_x86(uint8_t* rgba, size_t pixel_count) noexcept {
    const __m128 zero = _mm_setzero_ps();
    const __m128 one = _mm_set1_ps(1.0f);
    const __m128 limit = _mm_set1_ps(255.0f);
    const __m128 scale = _mm_set1_ps(510.0f);
    const __m128i zero_i = _mm_setzero_si128();
    const __m128i keep_alpha = _mm_set_epi32(-1, 0, 0, 0);
    for (size_t i = 0; i < pixel_count; ++i) {
        uint8_t* p = rgba + i * 4;
        uint32_t word = 0;
        memcpy(&word, p, sizeof(word));
        const __m128i bytes = _mm_cvtsi32_si128(static_cast<int>(word));
        const __m128i u32 = _mm_unpacklo_epi16(_mm_unpacklo_epi8(bytes, zero_i), zero_i);
        const __m128 f = _mm_cvtepi32_ps(u32);
        const __m128 a = _mm_shuffle_ps(f, f, _MM_SHUFFLE(3, 3, 3, 3));
        const __m128 den = _mm_add_ps(a, a);
        const __m128 zero_a = _mm_cmpeq_ps(a, zero);
        const __m128 den_safe = _mm_or_ps(_mm_and_ps(zero_a, one), _mm_andnot_ps(zero_a, den));
        const __m128 quotient = _mm_div_ps(_mm_add_ps(a, _mm_mul_ps(f, scale)), den_safe);
        const __m128i q = _mm_andnot_si128(
            _mm_castps_si128(zero_a),
            _mm_cvttps_epi32(_mm_min_ps(quotient, limit)));
        const __m128i result = _mm_or_si128(
            _mm_and_si128(keep_alpha, u32), _mm_andnot_si128(keep_alpha, q));
        const __m128i packed = _mm_packus_epi16(_mm_packs_epi32(result, zero_i), zero_i);
        const int out = _mm_cvtsi128_si32(packed);
        memcpy(p, &out, sizeof(out));
    }
}
#endif

} // namespace

extern "C" {

uint32_t futureox_cpp_simd_phase2_tier(void) {
    const uint64_t features = futureox_cpu_features();
#if defined(FUTUREOX_PHASE2_NEON)
#if defined(FUTUREOX_PHASE2_HAVE_SVE2)
    if (has_arm_sve2_phase2(features)) {
        return FUTUREOX_PHASE2_TIER_ARM_SVE2;
    }
#endif
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__)
    (void)features;
    return FUTUREOX_PHASE2_TIER_AARCH64_ASM;
#else
    (void)features;
    return FUTUREOX_PHASE2_TIER_NEON;
#endif
#elif defined(FUTUREOX_PHASE2_X86_64)
    if (has_x86_avx512_phase2(features)) {
        return FUTUREOX_PHASE2_TIER_AVX512;
    }
    if (has_x86_avx2_phase2(features)) {
        return FUTUREOX_PHASE2_TIER_AVX2;
    }
    return FUTUREOX_PHASE2_TIER_SSE2;
#else
    (void)features;
    return FUTUREOX_PHASE2_TIER_SCALAR;
#endif
}

void futureox_cpp_simd_affine_transform_points_f64(
    const double* src_xy,
    double* dst_xy,
    size_t point_count,
    const double m[6]
) {
    if (src_xy == nullptr || dst_xy == nullptr || m == nullptr || point_count == 0) {
        return;
    }
    const uint64_t features = futureox_cpu_features();
#if defined(FUTUREOX_PHASE2_NEON)
#if defined(FUTUREOX_PHASE2_HAVE_SVE2)
    if (has_arm_sve2_phase2(features)) {
        affine_transform_points_sve2(src_xy, dst_xy, point_count, m);
        return;
    }
#endif
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__)
    (void)features;
    futureox_asm_aarch64_affine_transform_points_f64(src_xy, dst_xy, point_count, m);
    return;
#else
    (void)features;
    affine_transform_points_neon(src_xy, dst_xy, point_count, m);
    return;
#endif
#elif defined(FUTUREOX_PHASE2_X86_64)
    if (has_x86_avx512_phase2(features)) {
        affine_transform_points_avx512(src_xy, dst_xy, point_count, m);
        return;
    }
    if (has_x86_avx2_phase2(features)) {
        affine_transform_points_avx2(src_xy, dst_xy, point_count, m);
        return;
    }
    affine_transform_points_sse2(src_xy, dst_xy, point_count, m);
#else
    (void)features;
    affine_transform_points_scalar(src_xy, dst_xy, point_count, m);
#endif
}

int32_t futureox_cpp_simd_affine_bounds_f64(
    const double* src_xy,
    size_t point_count,
    const double m[6],
    double out_bounds[4]
) {
    if (src_xy == nullptr || m == nullptr || out_bounds == nullptr || point_count == 0) {
        if (out_bounds != nullptr) {
            out_bounds[0] = HUGE_VAL;
            out_bounds[1] = HUGE_VAL;
            out_bounds[2] = -HUGE_VAL;
            out_bounds[3] = -HUGE_VAL;
        }
        return 0;
    }
    const uint64_t features = futureox_cpu_features();
#if defined(FUTUREOX_PHASE2_NEON)
#if defined(FUTUREOX_PHASE2_HAVE_SVE2)
    if (has_arm_sve2_phase2(features)) {
        affine_bounds_sve2(src_xy, point_count, m, out_bounds);
    } else
#endif
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__)
    {
        (void)features;
        futureox_asm_aarch64_affine_bounds_f64(src_xy, point_count, m, out_bounds);
    }
#else
    {
        (void)features;
        affine_bounds_neon(src_xy, point_count, m, out_bounds);
    }
#endif
#elif defined(FUTUREOX_PHASE2_X86_64)
    if (has_x86_avx512_phase2(features)) {
        affine_bounds_avx512(src_xy, point_count, m, out_bounds);
    } else if (has_x86_avx2_phase2(features)) {
        affine_bounds_avx2(src_xy, point_count, m, out_bounds);
    } else {
        affine_bounds_sse2(src_xy, point_count, m, out_bounds);
    }
#else
    (void)features;
    affine_bounds_scalar(src_xy, point_count, m, out_bounds);
#endif
    return (isfinite(out_bounds[0]) && isfinite(out_bounds[1]) &&
            isfinite(out_bounds[2]) && isfinite(out_bounds[3]))
        ? 1
        : 0;
}

void futureox_cpp_simd_eval_cubic_batch_f64(
    const double p0[2],
    const double p1[2],
    const double p2[2],
    const double p3[2],
    const double* ts,
    double* out_xy,
    size_t count
) {
    if (p0 == nullptr || p1 == nullptr || p2 == nullptr || p3 == nullptr ||
        ts == nullptr || out_xy == nullptr || count == 0) {
        return;
    }
    const uint64_t features = futureox_cpu_features();
#if defined(FUTUREOX_PHASE2_NEON)
#if defined(FUTUREOX_PHASE2_HAVE_SVE2)
    if (has_arm_sve2_phase2(features)) {
        eval_cubic_batch_sve2(p0, p1, p2, p3, ts, out_xy, count);
        return;
    }
#endif
    (void)features;
    eval_cubic_batch_neon(p0, p1, p2, p3, ts, out_xy, count);
#elif defined(FUTUREOX_PHASE2_X86_64)
    if (has_x86_avx512_phase2(features)) {
        eval_cubic_batch_avx512(p0, p1, p2, p3, ts, out_xy, count);
        return;
    }
    if (has_x86_avx2_phase2(features)) {
        eval_cubic_batch_avx2(p0, p1, p2, p3, ts, out_xy, count);
        return;
    }
    eval_cubic_batch_sse2(p0, p1, p2, p3, ts, out_xy, count);
#else
    (void)features;
    eval_cubic_batch_scalar(p0, p1, p2, p3, ts, out_xy, count);
#endif
}

void futureox_cpp_simd_premultiplied_srgb8_batch(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
) {
    if (src_rgba8 == nullptr || dst_f32x4 == nullptr || pixel_count == 0) {
        return;
    }
    const uint64_t features = futureox_cpu_features();
#if defined(FUTUREOX_PHASE2_NEON)
#if defined(FUTUREOX_PHASE2_HAVE_SVE2)
    if (has_arm_sve2_phase2(features)) {
        premultiplied_srgb8_sve2(src_rgba8, dst_f32x4, pixel_count);
        return;
    }
#endif
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__)
    (void)features;
    futureox_asm_aarch64_premultiplied_srgb8_batch(src_rgba8, dst_f32x4, pixel_count);
    return;
#else
    (void)features;
    premultiplied_srgb8_neon(src_rgba8, dst_f32x4, pixel_count);
    return;
#endif
#elif defined(FUTUREOX_PHASE2_X86_64)
    if (has_x86_avx512_phase2(features)) {
        premultiplied_srgb8_avx512(src_rgba8, dst_f32x4, pixel_count);
        return;
    }
    if (has_x86_avx2_phase2(features)) {
        premultiplied_srgb8_avx2(src_rgba8, dst_f32x4, pixel_count);
        return;
    }
    premultiplied_srgb8_scalar(src_rgba8, dst_f32x4, pixel_count);
#else
    (void)features;
    premultiplied_srgb8_scalar(src_rgba8, dst_f32x4, pixel_count);
#endif
}

size_t futureox_cpp_simd_sdr_storage_encode_f32x4(
    const float* src_f32x4,
    float* dst_f32x4,
    size_t pixel_count,
    const float thresholds[255],
    const uint8_t coarse[4096],
    uint8_t* fallback_flags
) {
    if (src_f32x4 == nullptr || dst_f32x4 == nullptr || thresholds == nullptr ||
        coarse == nullptr || fallback_flags == nullptr || pixel_count == 0) {
        return 0;
    }
    const uint64_t features = futureox_cpu_features();
#if defined(FUTUREOX_PHASE2_NEON)
#if defined(FUTUREOX_PHASE2_HAVE_SVE2)
    if (has_arm_sve2_phase2(features)) {
        return sdr_storage_encode_sve2(
            src_f32x4, dst_f32x4, pixel_count, thresholds, coarse, fallback_flags
        );
    }
#endif
    (void)features;
    return sdr_storage_encode_neon(
        src_f32x4, dst_f32x4, pixel_count, thresholds, coarse, fallback_flags
    );
#elif defined(FUTUREOX_PHASE2_X86_64)
    if (has_x86_avx512_phase2(features)) {
        return sdr_storage_encode_avx512(
            src_f32x4, dst_f32x4, pixel_count, thresholds, coarse, fallback_flags
        );
    }
    if (has_x86_avx2_phase2(features)) {
        return sdr_storage_encode_avx2(
            src_f32x4, dst_f32x4, pixel_count, thresholds, coarse, fallback_flags
        );
    }
    return sdr_storage_encode_range_scalar(
        src_f32x4, dst_f32x4, 0, pixel_count, thresholds, coarse, fallback_flags
    );
#else
    (void)features;
    return sdr_storage_encode_range_scalar(
        src_f32x4, dst_f32x4, 0, pixel_count, thresholds, coarse, fallback_flags
    );
#endif
}

void futureox_cpp_simd_preview_q12_rgba8(uint8_t* rgba, size_t pixel_count) {
    if (rgba == nullptr || pixel_count == 0) {
        return;
    }
#if defined(FUTUREOX_PHASE2_NEON)
    preview_q12_neon(rgba, pixel_count);
#elif defined(FUTUREOX_PHASE2_X86_64)
    preview_q12_x86(rgba, pixel_count);
#else
    for (size_t i = 0; i < pixel_count; ++i) {
        preview_q12_pixel_scalar(rgba + i * 4);
    }
#endif
}

inline uint8_t straight_rgba8_channel_scalar(float value) noexcept {
    if (!(value > 0.0f)) {
        return 0u;
    }
    if (value >= 1.0f) {
        return 255u;
    }
    const float rounded = roundf(value * 255.0f);
    return static_cast<uint8_t>(rounded);
}

int32_t futureox_cpp_simd_f32_straight_rgba8(
    const float* values,
    uint8_t* dst,
    size_t value_count
) {
    if (value_count == 0u) {
        return 1;
    }
    if (values == nullptr || dst == nullptr) {
        return 0;
    }
    size_t i = 0;
#if defined(FUTUREOX_PHASE2_NEON)
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    const float32x4_t c255 = vdupq_n_f32(255.0f);
    const uint32x4_t exp_mask = vdupq_n_u32(0x7f800000u);
    const size_t pixels = value_count / 4u;
    for (; i + 4 <= pixels; i += 4) {
        const float32x4x4_t v = vld4q_f32(values + i * 4);
        uint32x4_t bad = vceqq_u32(vandq_u32(vreinterpretq_u32_f32(v.val[0]), exp_mask), exp_mask);
        bad = vorrq_u32(bad, vceqq_u32(vandq_u32(vreinterpretq_u32_f32(v.val[1]), exp_mask), exp_mask));
        bad = vorrq_u32(bad, vceqq_u32(vandq_u32(vreinterpretq_u32_f32(v.val[2]), exp_mask), exp_mask));
        bad = vorrq_u32(bad, vceqq_u32(vandq_u32(vreinterpretq_u32_f32(v.val[3]), exp_mask), exp_mask));
        if (vmaxvq_u32(bad) != 0u) {
            return 0;
        }
        uint8x8_t out[4];
        for (int c = 0; c < 4; ++c) {
            const float32x4_t clamped = vminq_f32(vmaxq_f32(v.val[c], zero), one);
            const uint32x4_t u32 = vcvtq_u32_f32(vrndaq_f32(vmulq_f32(clamped, c255)));
            const uint16x4_t u16 = vmovn_u32(u32);
            out[c] = vmovn_u16(vcombine_u16(u16, u16));
        }
        store_rgba4_neon(dst + i * 4, out[0], out[1], out[2], out[3]);
    }
    i *= 4;
#elif defined(FUTUREOX_PHASE2_X86_64)
    const size_t pixels = value_count / 4u;
    const __m128 zero = _mm_setzero_ps();
    const __m128 one = _mm_set1_ps(1.0f);
    const __m128 c255 = _mm_set1_ps(255.0f);
    const __m128 half = _mm_set1_ps(0.5f);
    const __m128i exp_mask = _mm_set1_epi32(0x7f800000);
    for (; i < pixels; ++i) {
        const __m128 v = _mm_loadu_ps(values + i * 4);
        const __m128i exp = _mm_and_si128(_mm_castps_si128(v), exp_mask);
        if (_mm_movemask_ps(_mm_castsi128_ps(_mm_cmpeq_epi32(exp, exp_mask))) != 0) {
            return 0;
        }
        const __m128 ge0 = _mm_max_ps(v, zero);
        const __m128 clamped = _mm_min_ps(ge0, one);
        // Ties-away round for nonnegative clamped values: truncate, then add one
        // when the exact fractional part is >= 0.5. Adding 0.5 before truncation
        // rounds 0.49999997 up to 1 due to f32 addition rounding.
        const __m128 scaled = _mm_mul_ps(clamped, c255);
        const __m128i base = _mm_cvttps_epi32(scaled);
        const __m128 fraction = _mm_sub_ps(scaled, _mm_cvtepi32_ps(base));
        const __m128i round_up = _mm_castps_si128(_mm_cmpge_ps(fraction, half));
        const __m128i rounded = _mm_add_epi32(base, _mm_and_si128(round_up, _mm_set1_epi32(1)));
        const __m128i packed = _mm_packus_epi16(_mm_packs_epi32(rounded, _mm_setzero_si128()), _mm_setzero_si128());
        const uint32_t out = static_cast<uint32_t>(_mm_cvtsi128_si32(packed));
        memcpy(dst + i * 4, &out, sizeof(out));
    }
    i = pixels * 4;
#else
    const size_t pixels = value_count / 4u;
    for (; i < pixels; ++i) {
        for (int c = 0; c < 4; ++c) {
            uint32_t bits = 0;
            memcpy(&bits, values + i * 4 + c, sizeof(bits));
            if ((bits & 0x7f800000u) == 0x7f800000u) {
                return 0;
            }
        }
        for (int c = 0; c < 4; ++c) {
            dst[i * 4 + c] = straight_rgba8_channel_scalar(values[i * 4 + c]);
        }
    }
    i *= 4;
#endif
    for (; i < value_count; ++i) {
        uint32_t bits = 0;
        memcpy(&bits, values + i, sizeof(bits));
        if ((bits & 0x7f800000u) == 0x7f800000u) {
            return 0;
        }
        dst[i] = straight_rgba8_channel_scalar(values[i]);
    }
    return 1;
}

int32_t futureox_cpp_simd_f32_all_finite(const float* values, size_t count) {
    if (values == nullptr) {
        return count == 0 ? 1 : 0;
    }
    size_t i = 0;
#if defined(FUTUREOX_PHASE2_NEON)
    const uint32x4_t exp_mask = vdupq_n_u32(0x7f800000u);
    for (; i + 16 <= count; i += 16) {
        const uint32x4_t v0 = vld1q_u32(reinterpret_cast<const uint32_t*>(values + i));
        const uint32x4_t v1 = vld1q_u32(reinterpret_cast<const uint32_t*>(values + i + 4));
        const uint32x4_t v2 = vld1q_u32(reinterpret_cast<const uint32_t*>(values + i + 8));
        const uint32x4_t v3 = vld1q_u32(reinterpret_cast<const uint32_t*>(values + i + 12));
        const uint32x4_t b0 = vceqq_u32(vandq_u32(v0, exp_mask), exp_mask);
        const uint32x4_t b1 = vceqq_u32(vandq_u32(v1, exp_mask), exp_mask);
        const uint32x4_t b2 = vceqq_u32(vandq_u32(v2, exp_mask), exp_mask);
        const uint32x4_t b3 = vceqq_u32(vandq_u32(v3, exp_mask), exp_mask);
        if (vmaxvq_u32(vorrq_u32(vorrq_u32(b0, b1), vorrq_u32(b2, b3))) != 0u) {
            return 0;
        }
    }
#elif defined(FUTUREOX_PHASE2_X86_64)
    const __m128i exp_mask = _mm_set1_epi32(0x7f800000);
    for (; i + 4 <= count; i += 4) {
        const __m128i v = _mm_loadu_si128(reinterpret_cast<const __m128i*>(values + i));
        const __m128i bad = _mm_cmpeq_epi32(_mm_and_si128(v, exp_mask), exp_mask);
        if (_mm_movemask_epi8(bad) != 0) {
            return 0;
        }
    }
#endif
    for (; i < count; ++i) {
        uint32_t bits = 0;
        memcpy(&bits, values + i, sizeof(bits));
        if ((bits & 0x7f800000u) == 0x7f800000u) {
            return 0;
        }
    }
    return 1;
}

} // extern "C"
