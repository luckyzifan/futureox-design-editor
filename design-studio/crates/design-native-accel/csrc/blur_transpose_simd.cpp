#if defined(__clang__)
#pragma clang fp contract(off)
#endif

#include "cpu_features.h"
#include "vector_color_simd.hpp"

#include <stdint.h>

static_assert(sizeof(float) == 4 && alignof(float) == 4,
              "Blur transpose kernels require 32-bit float");
static_assert(sizeof(float[4]) == 16 && alignof(float[4]) == 4,
              "RGBA pixel layout must match Rust Pixel([f32; 4])");

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#define FUTUREOX_TRANSPOSE_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#include <immintrin.h>
#define FUTUREOX_TRANSPOSE_X86_64 1
#if defined(__clang__)
#define FUTUREOX_TRANSPOSE_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_TRANSPOSE_TARGET_AVX512 \
    __attribute__((target("avx2,avx512f,avx512bw,avx512vl,evex512")))
#elif defined(__GNUC__)
#define FUTUREOX_TRANSPOSE_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_TRANSPOSE_TARGET_AVX512 \
    __attribute__((target("avx2,avx512f,avx512bw,avx512vl")))
#else
#define FUTUREOX_TRANSPOSE_TARGET_AVX2
#define FUTUREOX_TRANSPOSE_TARGET_AVX512
#endif
#endif

#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__)
extern "C" {
void futureox_asm_aarch64_transpose_gather_alpha_4x4(
    const float* src_rgba,
    size_t src_stride_bytes,
    float* dst_col_major,
    size_t dst_col_stride_bytes,
    size_t height
);
void futureox_asm_aarch64_transpose_scatter_alpha_4x4(
    const float* src_col_major,
    size_t src_col_stride_bytes,
    float* dst_rgba,
    size_t dst_stride_bytes,
    size_t height
);
void futureox_asm_aarch64_transpose_gather_rgba_4x4(
    const float* src_rgba,
    size_t src_stride_bytes,
    float* dst_col_major,
    size_t dst_col_stride_bytes,
    size_t height
);
void futureox_asm_aarch64_transpose_scatter_rgba_4x4(
    const float* src_col_major,
    size_t src_col_stride_bytes,
    float* dst_rgba,
    size_t dst_stride_bytes,
    size_t height
);
}
#endif

namespace {

inline void transpose_gather_rgba_cols_scalar(
    const float* src_rgba,
    size_t src_stride_px,
    size_t base_col,
    size_t col_start,
    size_t col_end,
    size_t height,
    float* dst_col_major
) noexcept {
    for (size_t c = col_start; c < col_end; ++c) {
        float* dst_col = dst_col_major + c * height * 4;
        const size_t x = base_col + c;
        for (size_t y = 0; y < height; ++y) {
            const float* src = src_rgba + (y * src_stride_px + x) * 4;
            float* dst = dst_col + y * 4;
            dst[0] = src[0];
            dst[1] = src[1];
            dst[2] = src[2];
            dst[3] = src[3];
        }
    }
}

inline void transpose_scatter_rgba_cols_scalar(
    const float* src_col_major,
    size_t col_start,
    size_t col_end,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px,
    size_t base_col
) noexcept {
    for (size_t c = col_start; c < col_end; ++c) {
        const float* src_col = src_col_major + c * height * 4;
        const size_t x = base_col + c;
        for (size_t y = 0; y < height; ++y) {
            const float* src = src_col + y * 4;
            float* dst = dst_rgba + (y * dst_stride_px + x) * 4;
            dst[0] = src[0];
            dst[1] = src[1];
            dst[2] = src[2];
            dst[3] = src[3];
        }
    }
}

inline void transpose_gather_alpha_cols_scalar(
    const float* src_rgba,
    size_t src_stride_px,
    size_t base_col,
    size_t col_start,
    size_t col_end,
    size_t height,
    float* dst_alpha
) noexcept {
    for (size_t c = col_start; c < col_end; ++c) {
        float* dst_col = dst_alpha + c * height;
        const size_t x = base_col + c;
        for (size_t y = 0; y < height; ++y) {
            dst_col[y] = src_rgba[(y * src_stride_px + x) * 4 + 3];
        }
    }
}

inline void transpose_scatter_alpha_cols_scalar(
    const float* src_alpha,
    size_t col_start,
    size_t col_end,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px,
    size_t base_col
) noexcept {
    for (size_t c = col_start; c < col_end; ++c) {
        const float* src_col = src_alpha + c * height;
        const size_t x = base_col + c;
        for (size_t y = 0; y < height; ++y) {
            dst_rgba[(y * dst_stride_px + x) * 4 + 3] = src_col[y];
        }
    }
}

inline void transpose_gather_rows_rgba_cols_scalar(
    const float* const* rows,
    size_t col_start,
    size_t col_end,
    size_t row_count,
    size_t col_stride_px,
    float* dst_col_major
) noexcept {
    for (size_t c = col_start; c < col_end; ++c) {
        float* dst_col = dst_col_major + c * col_stride_px * 4;
        for (size_t y = 0; y < row_count; ++y) {
            const float* src = rows[y] + c * 4;
            float* dst = dst_col + y * 4;
            dst[0] = src[0];
            dst[1] = src[1];
            dst[2] = src[2];
            dst[3] = src[3];
        }
    }
}

inline void transpose_scatter_rows_rgba_cols_scalar(
    const float* src_col_major,
    size_t col_start,
    size_t col_end,
    size_t row_count,
    size_t col_stride_px,
    float* const* rows
) noexcept {
    for (size_t c = col_start; c < col_end; ++c) {
        const float* src_col = src_col_major + c * col_stride_px * 4;
        for (size_t y = 0; y < row_count; ++y) {
            const float* src = src_col + y * 4;
            float* dst = rows[y] + c * 4;
            dst[0] = src[0];
            dst[1] = src[1];
            dst[2] = src[2];
            dst[3] = src[3];
        }
    }
}

inline void transpose_gather_rows_alpha_cols_scalar(
    const float* const* rows,
    size_t col_start,
    size_t col_end,
    size_t row_count,
    size_t col_stride_px,
    float* dst_alpha
) noexcept {
    for (size_t c = col_start; c < col_end; ++c) {
        float* dst_col = dst_alpha + c * col_stride_px;
        for (size_t y = 0; y < row_count; ++y) {
            dst_col[y] = rows[y][c * 4 + 3];
        }
    }
}

inline void transpose_scatter_rows_alpha_cols_scalar(
    const float* src_alpha,
    size_t col_start,
    size_t col_end,
    size_t row_count,
    size_t col_stride_px,
    float* const* rows
) noexcept {
    for (size_t c = col_start; c < col_end; ++c) {
        const float* src_col = src_alpha + c * col_stride_px;
        for (size_t y = 0; y < row_count; ++y) {
            rows[y][c * 4 + 3] = src_col[y];
        }
    }
}

#if defined(FUTUREOX_TRANSPOSE_NEON)

inline void transpose_4x4_f32_neon(
    float32x4_t& r0,
    float32x4_t& r1,
    float32x4_t& r2,
    float32x4_t& r3
) noexcept {
    const float32x4_t t0 = vtrn1q_f32(r0, r1);
    const float32x4_t t1 = vtrn2q_f32(r0, r1);
    const float32x4_t t2 = vtrn1q_f32(r2, r3);
    const float32x4_t t3 = vtrn2q_f32(r2, r3);
    r0 = vreinterpretq_f32_f64(vzip1q_f64(vreinterpretq_f64_f32(t0), vreinterpretq_f64_f32(t2)));
    r1 = vreinterpretq_f32_f64(vzip1q_f64(vreinterpretq_f64_f32(t1), vreinterpretq_f64_f32(t3)));
    r2 = vreinterpretq_f32_f64(vzip2q_f64(vreinterpretq_f64_f32(t0), vreinterpretq_f64_f32(t2)));
    r3 = vreinterpretq_f32_f64(vzip2q_f64(vreinterpretq_f64_f32(t1), vreinterpretq_f64_f32(t3)));
}

[[maybe_unused]] inline void transpose_gather_alpha_4x4_neon(
    const float* src_rgba,
    size_t src_stride_px,
    float* dst_col0,
    size_t col_stride_px,
    size_t height
) noexcept {
    const size_t row_stride = src_stride_px * 4;
    float* d0 = dst_col0;
    float* d1 = d0 + col_stride_px;
    float* d2 = d1 + col_stride_px;
    float* d3 = d2 + col_stride_px;
    size_t y = 0;
    for (; y + 4 <= height; y += 4) {
        const float* r0 = src_rgba + y * row_stride;
        float32x4_t a0 = vld4q_f32(r0).val[3];
        float32x4_t a1 = vld4q_f32(r0 + row_stride).val[3];
        float32x4_t a2 = vld4q_f32(r0 + row_stride * 2).val[3];
        float32x4_t a3 = vld4q_f32(r0 + row_stride * 3).val[3];
        transpose_4x4_f32_neon(a0, a1, a2, a3);
        vst1q_f32(d0 + y, a0);
        vst1q_f32(d1 + y, a1);
        vst1q_f32(d2 + y, a2);
        vst1q_f32(d3 + y, a3);
    }
    for (; y < height; ++y) {
        const float* r = src_rgba + y * row_stride;
        d0[y] = r[3];
        d1[y] = r[7];
        d2[y] = r[11];
        d3[y] = r[15];
    }
}

[[maybe_unused]] inline void transpose_scatter_alpha_4x4_neon(
    const float* src_col0,
    size_t col_stride_px,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px
) noexcept {
    const size_t row_stride = dst_stride_px * 4;
    const float* s0 = src_col0;
    const float* s1 = s0 + col_stride_px;
    const float* s2 = s1 + col_stride_px;
    const float* s3 = s2 + col_stride_px;
    size_t y = 0;
    for (; y + 4 <= height; y += 4) {
        float32x4_t r0 = vld1q_f32(s0 + y);
        float32x4_t r1 = vld1q_f32(s1 + y);
        float32x4_t r2 = vld1q_f32(s2 + y);
        float32x4_t r3 = vld1q_f32(s3 + y);
        transpose_4x4_f32_neon(r0, r1, r2, r3);
        float* d0 = dst_rgba + y * row_stride;
        float* d1 = d0 + row_stride;
        float* d2 = d1 + row_stride;
        float* d3 = d2 + row_stride;
        d0[3] = vgetq_lane_f32(r0, 0); d0[7] = vgetq_lane_f32(r0, 1);
        d0[11] = vgetq_lane_f32(r0, 2); d0[15] = vgetq_lane_f32(r0, 3);
        d1[3] = vgetq_lane_f32(r1, 0); d1[7] = vgetq_lane_f32(r1, 1);
        d1[11] = vgetq_lane_f32(r1, 2); d1[15] = vgetq_lane_f32(r1, 3);
        d2[3] = vgetq_lane_f32(r2, 0); d2[7] = vgetq_lane_f32(r2, 1);
        d2[11] = vgetq_lane_f32(r2, 2); d2[15] = vgetq_lane_f32(r2, 3);
        d3[3] = vgetq_lane_f32(r3, 0); d3[7] = vgetq_lane_f32(r3, 1);
        d3[11] = vgetq_lane_f32(r3, 2); d3[15] = vgetq_lane_f32(r3, 3);
    }
    for (; y < height; ++y) {
        float* d = dst_rgba + y * row_stride;
        d[3] = s0[y]; d[7] = s1[y]; d[11] = s2[y]; d[15] = s3[y];
    }
}

[[maybe_unused]] inline void transpose_gather_rgba_4x4_neon(
    const float* src_rgba,
    size_t src_stride_px,
    float* dst_col0,
    size_t col_stride_px,
    size_t height
) noexcept {
    const size_t row_stride = src_stride_px * 4;
    const size_t col_stride = col_stride_px * 4;
    float* d0 = dst_col0;
    float* d1 = d0 + col_stride;
    float* d2 = d1 + col_stride;
    float* d3 = d2 + col_stride;
    size_t y = 0;
    for (; y + 4 <= height; y += 4) {
        const float* r0 = src_rgba + y * row_stride;
        const float* r1 = r0 + row_stride;
        const float* r2 = r1 + row_stride;
        const float* r3 = r2 + row_stride;
        const float32x4_t p00 = vld1q_f32(r0), p01 = vld1q_f32(r0 + 4),
                          p02 = vld1q_f32(r0 + 8), p03 = vld1q_f32(r0 + 12);
        const float32x4_t p10 = vld1q_f32(r1), p11 = vld1q_f32(r1 + 4),
                          p12 = vld1q_f32(r1 + 8), p13 = vld1q_f32(r1 + 12);
        const float32x4_t p20 = vld1q_f32(r2), p21 = vld1q_f32(r2 + 4),
                          p22 = vld1q_f32(r2 + 8), p23 = vld1q_f32(r2 + 12);
        const float32x4_t p30 = vld1q_f32(r3), p31 = vld1q_f32(r3 + 4),
                          p32 = vld1q_f32(r3 + 8), p33 = vld1q_f32(r3 + 12);
        const size_t o = y * 4;
        vst1q_f32(d0 + o, p00); vst1q_f32(d0 + o + 4, p10);
        vst1q_f32(d0 + o + 8, p20); vst1q_f32(d0 + o + 12, p30);
        vst1q_f32(d1 + o, p01); vst1q_f32(d1 + o + 4, p11);
        vst1q_f32(d1 + o + 8, p21); vst1q_f32(d1 + o + 12, p31);
        vst1q_f32(d2 + o, p02); vst1q_f32(d2 + o + 4, p12);
        vst1q_f32(d2 + o + 8, p22); vst1q_f32(d2 + o + 12, p32);
        vst1q_f32(d3 + o, p03); vst1q_f32(d3 + o + 4, p13);
        vst1q_f32(d3 + o + 8, p23); vst1q_f32(d3 + o + 12, p33);
    }
    for (; y < height; ++y) {
        const float* r = src_rgba + y * row_stride;
        const size_t o = y * 4;
        vst1q_f32(d0 + o, vld1q_f32(r));
        vst1q_f32(d1 + o, vld1q_f32(r + 4));
        vst1q_f32(d2 + o, vld1q_f32(r + 8));
        vst1q_f32(d3 + o, vld1q_f32(r + 12));
    }
}

[[maybe_unused]] inline void transpose_scatter_rgba_4x4_neon(
    const float* src_col0,
    size_t col_stride_px,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px
) noexcept {
    const size_t row_stride = dst_stride_px * 4;
    const size_t col_stride = col_stride_px * 4;
    const float* s0 = src_col0;
    const float* s1 = s0 + col_stride;
    const float* s2 = s1 + col_stride;
    const float* s3 = s2 + col_stride;
    size_t y = 0;
    for (; y + 4 <= height; y += 4) {
        const size_t o = y * 4;
        const float32x4_t p00 = vld1q_f32(s0 + o), p10 = vld1q_f32(s0 + o + 4),
                          p20 = vld1q_f32(s0 + o + 8), p30 = vld1q_f32(s0 + o + 12);
        const float32x4_t p01 = vld1q_f32(s1 + o), p11 = vld1q_f32(s1 + o + 4),
                          p21 = vld1q_f32(s1 + o + 8), p31 = vld1q_f32(s1 + o + 12);
        const float32x4_t p02 = vld1q_f32(s2 + o), p12 = vld1q_f32(s2 + o + 4),
                          p22 = vld1q_f32(s2 + o + 8), p32 = vld1q_f32(s2 + o + 12);
        const float32x4_t p03 = vld1q_f32(s3 + o), p13 = vld1q_f32(s3 + o + 4),
                          p23 = vld1q_f32(s3 + o + 8), p33 = vld1q_f32(s3 + o + 12);
        float* d0 = dst_rgba + y * row_stride;
        float* d1 = d0 + row_stride;
        float* d2 = d1 + row_stride;
        float* d3 = d2 + row_stride;
        vst1q_f32(d0, p00); vst1q_f32(d0 + 4, p01); vst1q_f32(d0 + 8, p02); vst1q_f32(d0 + 12, p03);
        vst1q_f32(d1, p10); vst1q_f32(d1 + 4, p11); vst1q_f32(d1 + 8, p12); vst1q_f32(d1 + 12, p13);
        vst1q_f32(d2, p20); vst1q_f32(d2 + 4, p21); vst1q_f32(d2 + 8, p22); vst1q_f32(d2 + 12, p23);
        vst1q_f32(d3, p30); vst1q_f32(d3 + 4, p31); vst1q_f32(d3 + 8, p32); vst1q_f32(d3 + 12, p33);
    }
    for (; y < height; ++y) {
        const size_t o = y * 4;
        float* d = dst_rgba + y * row_stride;
        vst1q_f32(d, vld1q_f32(s0 + o));
        vst1q_f32(d + 4, vld1q_f32(s1 + o));
        vst1q_f32(d + 8, vld1q_f32(s2 + o));
        vst1q_f32(d + 12, vld1q_f32(s3 + o));
    }
}

inline void transpose_gather_rows_rgba_neon(
    const float* const* rows,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* dst_col_major
) noexcept {
    const size_t col_stride = col_stride_px * 4;
    size_t c = 0;
    for (; c + 4 <= cols; c += 4) {
        float* d0 = dst_col_major + c * col_stride;
        float* d1 = d0 + col_stride;
        float* d2 = d1 + col_stride;
        float* d3 = d2 + col_stride;
        const size_t x_off = c * 4;
        size_t y = 0;
        for (; y + 4 <= row_count; y += 4) {
            const float* r0 = rows[y] + x_off;
            const float* r1 = rows[y + 1] + x_off;
            const float* r2 = rows[y + 2] + x_off;
            const float* r3 = rows[y + 3] + x_off;
            const size_t o = y * 4;
            const float32x4_t p00 = vld1q_f32(r0), p01 = vld1q_f32(r0 + 4),
                              p02 = vld1q_f32(r0 + 8), p03 = vld1q_f32(r0 + 12);
            const float32x4_t p10 = vld1q_f32(r1), p11 = vld1q_f32(r1 + 4),
                              p12 = vld1q_f32(r1 + 8), p13 = vld1q_f32(r1 + 12);
            const float32x4_t p20 = vld1q_f32(r2), p21 = vld1q_f32(r2 + 4),
                              p22 = vld1q_f32(r2 + 8), p23 = vld1q_f32(r2 + 12);
            const float32x4_t p30 = vld1q_f32(r3), p31 = vld1q_f32(r3 + 4),
                              p32 = vld1q_f32(r3 + 8), p33 = vld1q_f32(r3 + 12);
            vst1q_f32(d0 + o, p00); vst1q_f32(d0 + o + 4, p10);
            vst1q_f32(d0 + o + 8, p20); vst1q_f32(d0 + o + 12, p30);
            vst1q_f32(d1 + o, p01); vst1q_f32(d1 + o + 4, p11);
            vst1q_f32(d1 + o + 8, p21); vst1q_f32(d1 + o + 12, p31);
            vst1q_f32(d2 + o, p02); vst1q_f32(d2 + o + 4, p12);
            vst1q_f32(d2 + o + 8, p22); vst1q_f32(d2 + o + 12, p32);
            vst1q_f32(d3 + o, p03); vst1q_f32(d3 + o + 4, p13);
            vst1q_f32(d3 + o + 8, p23); vst1q_f32(d3 + o + 12, p33);
        }
        for (; y < row_count; ++y) {
            const float* r = rows[y] + x_off;
            const size_t o = y * 4;
            vst1q_f32(d0 + o, vld1q_f32(r));
            vst1q_f32(d1 + o, vld1q_f32(r + 4));
            vst1q_f32(d2 + o, vld1q_f32(r + 8));
            vst1q_f32(d3 + o, vld1q_f32(r + 12));
        }
    }
    if (c < cols) {
        transpose_gather_rows_rgba_cols_scalar(rows, c, cols, row_count, col_stride_px, dst_col_major);
    }
}

inline void transpose_scatter_rows_rgba_neon(
    const float* src_col_major,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* const* rows
) noexcept {
    const size_t col_stride = col_stride_px * 4;
    size_t c = 0;
    for (; c + 4 <= cols; c += 4) {
        const float* s0 = src_col_major + c * col_stride;
        const float* s1 = s0 + col_stride;
        const float* s2 = s1 + col_stride;
        const float* s3 = s2 + col_stride;
        const size_t x_off = c * 4;
        size_t y = 0;
        for (; y + 4 <= row_count; y += 4) {
            const size_t o = y * 4;
            const float32x4_t p00 = vld1q_f32(s0 + o), p10 = vld1q_f32(s0 + o + 4),
                              p20 = vld1q_f32(s0 + o + 8), p30 = vld1q_f32(s0 + o + 12);
            const float32x4_t p01 = vld1q_f32(s1 + o), p11 = vld1q_f32(s1 + o + 4),
                              p21 = vld1q_f32(s1 + o + 8), p31 = vld1q_f32(s1 + o + 12);
            const float32x4_t p02 = vld1q_f32(s2 + o), p12 = vld1q_f32(s2 + o + 4),
                              p22 = vld1q_f32(s2 + o + 8), p32 = vld1q_f32(s2 + o + 12);
            const float32x4_t p03 = vld1q_f32(s3 + o), p13 = vld1q_f32(s3 + o + 4),
                              p23 = vld1q_f32(s3 + o + 8), p33 = vld1q_f32(s3 + o + 12);
            float* d0 = rows[y] + x_off;
            float* d1 = rows[y + 1] + x_off;
            float* d2 = rows[y + 2] + x_off;
            float* d3 = rows[y + 3] + x_off;
            vst1q_f32(d0, p00); vst1q_f32(d0 + 4, p01); vst1q_f32(d0 + 8, p02); vst1q_f32(d0 + 12, p03);
            vst1q_f32(d1, p10); vst1q_f32(d1 + 4, p11); vst1q_f32(d1 + 8, p12); vst1q_f32(d1 + 12, p13);
            vst1q_f32(d2, p20); vst1q_f32(d2 + 4, p21); vst1q_f32(d2 + 8, p22); vst1q_f32(d2 + 12, p23);
            vst1q_f32(d3, p30); vst1q_f32(d3 + 4, p31); vst1q_f32(d3 + 8, p32); vst1q_f32(d3 + 12, p33);
        }
        for (; y < row_count; ++y) {
            const size_t o = y * 4;
            float* d = rows[y] + x_off;
            vst1q_f32(d, vld1q_f32(s0 + o));
            vst1q_f32(d + 4, vld1q_f32(s1 + o));
            vst1q_f32(d + 8, vld1q_f32(s2 + o));
            vst1q_f32(d + 12, vld1q_f32(s3 + o));
        }
    }
    if (c < cols) {
        transpose_scatter_rows_rgba_cols_scalar(src_col_major, c, cols, row_count, col_stride_px, rows);
    }
}

inline void transpose_gather_rows_alpha_neon(
    const float* const* rows,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* dst_alpha
) noexcept {
    size_t c = 0;
    for (; c + 4 <= cols; c += 4) {
        float* d0 = dst_alpha + c * col_stride_px;
        float* d1 = d0 + col_stride_px;
        float* d2 = d1 + col_stride_px;
        float* d3 = d2 + col_stride_px;
        const size_t x_off = c * 4;
        size_t y = 0;
        for (; y + 4 <= row_count; y += 4) {
            float32x4_t a0 = vld4q_f32(rows[y] + x_off).val[3];
            float32x4_t a1 = vld4q_f32(rows[y + 1] + x_off).val[3];
            float32x4_t a2 = vld4q_f32(rows[y + 2] + x_off).val[3];
            float32x4_t a3 = vld4q_f32(rows[y + 3] + x_off).val[3];
            transpose_4x4_f32_neon(a0, a1, a2, a3);
            vst1q_f32(d0 + y, a0);
            vst1q_f32(d1 + y, a1);
            vst1q_f32(d2 + y, a2);
            vst1q_f32(d3 + y, a3);
        }
        for (; y < row_count; ++y) {
            const float* r = rows[y] + x_off;
            d0[y] = r[3]; d1[y] = r[7]; d2[y] = r[11]; d3[y] = r[15];
        }
    }
    if (c < cols) {
        transpose_gather_rows_alpha_cols_scalar(rows, c, cols, row_count, col_stride_px, dst_alpha);
    }
}

inline void transpose_scatter_rows_alpha_neon(
    const float* src_alpha,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* const* rows
) noexcept {
    size_t c = 0;
    for (; c + 4 <= cols; c += 4) {
        const float* s0 = src_alpha + c * col_stride_px;
        const float* s1 = s0 + col_stride_px;
        const float* s2 = s1 + col_stride_px;
        const float* s3 = s2 + col_stride_px;
        const size_t x_off = c * 4;
        size_t y = 0;
        for (; y + 4 <= row_count; y += 4) {
            float32x4_t r0 = vld1q_f32(s0 + y);
            float32x4_t r1 = vld1q_f32(s1 + y);
            float32x4_t r2 = vld1q_f32(s2 + y);
            float32x4_t r3 = vld1q_f32(s3 + y);
            transpose_4x4_f32_neon(r0, r1, r2, r3);
            float* d0 = rows[y] + x_off;
            float* d1 = rows[y + 1] + x_off;
            float* d2 = rows[y + 2] + x_off;
            float* d3 = rows[y + 3] + x_off;
            d0[3] = vgetq_lane_f32(r0, 0); d0[7] = vgetq_lane_f32(r0, 1);
            d0[11] = vgetq_lane_f32(r0, 2); d0[15] = vgetq_lane_f32(r0, 3);
            d1[3] = vgetq_lane_f32(r1, 0); d1[7] = vgetq_lane_f32(r1, 1);
            d1[11] = vgetq_lane_f32(r1, 2); d1[15] = vgetq_lane_f32(r1, 3);
            d2[3] = vgetq_lane_f32(r2, 0); d2[7] = vgetq_lane_f32(r2, 1);
            d2[11] = vgetq_lane_f32(r2, 2); d2[15] = vgetq_lane_f32(r2, 3);
            d3[3] = vgetq_lane_f32(r3, 0); d3[7] = vgetq_lane_f32(r3, 1);
            d3[11] = vgetq_lane_f32(r3, 2); d3[15] = vgetq_lane_f32(r3, 3);
        }
        for (; y < row_count; ++y) {
            float* d = rows[y] + x_off;
            d[3] = s0[y]; d[7] = s1[y]; d[11] = s2[y]; d[15] = s3[y];
        }
    }
    if (c < cols) {
        transpose_scatter_rows_alpha_cols_scalar(src_alpha, c, cols, row_count, col_stride_px, rows);
    }
}

#endif // FUTUREOX_TRANSPOSE_NEON

#if defined(FUTUREOX_TRANSPOSE_X86_64)

FUTUREOX_TRANSPOSE_TARGET_AVX2
inline void transpose_8x8_ps_avx2(
    __m256& r0, __m256& r1, __m256& r2, __m256& r3,
    __m256& r4, __m256& r5, __m256& r6, __m256& r7
) noexcept {
    const __m256 t0 = _mm256_unpacklo_ps(r0, r1);
    const __m256 t1 = _mm256_unpackhi_ps(r0, r1);
    const __m256 t2 = _mm256_unpacklo_ps(r2, r3);
    const __m256 t3 = _mm256_unpackhi_ps(r2, r3);
    const __m256 t4 = _mm256_unpacklo_ps(r4, r5);
    const __m256 t5 = _mm256_unpackhi_ps(r4, r5);
    const __m256 t6 = _mm256_unpacklo_ps(r6, r7);
    const __m256 t7 = _mm256_unpackhi_ps(r6, r7);

    const __m256 s0 = _mm256_shuffle_ps(t0, t2, _MM_SHUFFLE(1, 0, 1, 0));
    const __m256 s1 = _mm256_shuffle_ps(t0, t2, _MM_SHUFFLE(3, 2, 3, 2));
    const __m256 s2 = _mm256_shuffle_ps(t1, t3, _MM_SHUFFLE(1, 0, 1, 0));
    const __m256 s3 = _mm256_shuffle_ps(t1, t3, _MM_SHUFFLE(3, 2, 3, 2));
    const __m256 s4 = _mm256_shuffle_ps(t4, t6, _MM_SHUFFLE(1, 0, 1, 0));
    const __m256 s5 = _mm256_shuffle_ps(t4, t6, _MM_SHUFFLE(3, 2, 3, 2));
    const __m256 s6 = _mm256_shuffle_ps(t5, t7, _MM_SHUFFLE(1, 0, 1, 0));
    const __m256 s7 = _mm256_shuffle_ps(t5, t7, _MM_SHUFFLE(3, 2, 3, 2));

    r0 = _mm256_permute2f128_ps(s0, s4, 0x20);
    r1 = _mm256_permute2f128_ps(s1, s5, 0x20);
    r2 = _mm256_permute2f128_ps(s2, s6, 0x20);
    r3 = _mm256_permute2f128_ps(s3, s7, 0x20);
    r4 = _mm256_permute2f128_ps(s0, s4, 0x31);
    r5 = _mm256_permute2f128_ps(s1, s5, 0x31);
    r6 = _mm256_permute2f128_ps(s2, s6, 0x31);
    r7 = _mm256_permute2f128_ps(s3, s7, 0x31);
}

FUTUREOX_TRANSPOSE_TARGET_AVX2
inline __m256 load_8_alphas_avx2(const float* row, __m256i perm) noexcept {
    const __m256 a01 = _mm256_loadu_ps(row);
    const __m256 a23 = _mm256_loadu_ps(row + 8);
    const __m256 a45 = _mm256_loadu_ps(row + 16);
    const __m256 a67 = _mm256_loadu_ps(row + 24);
    const __m256 u0 = _mm256_shuffle_ps(a01, a23, _MM_SHUFFLE(3, 3, 3, 3));
    const __m256 u1 = _mm256_shuffle_ps(a45, a67, _MM_SHUFFLE(3, 3, 3, 3));
    const __m256 m = _mm256_shuffle_ps(u0, u1, _MM_SHUFFLE(2, 0, 2, 0));
    return _mm256_permutevar8x32_ps(m, perm);
}

FUTUREOX_TRANSPOSE_TARGET_AVX512
inline __m256 load_8_alphas_avx512(const float* row, __m512i alpha_idx) noexcept {
    const __m512 p03 = _mm512_loadu_ps(row);
    const __m512 p47 = _mm512_loadu_ps(row + 16);
    return _mm512_castps512_ps256(_mm512_permutex2var_ps(p03, alpha_idx, p47));
}

FUTUREOX_TRANSPOSE_TARGET_AVX512
inline void store_8_alphas_avx512(
    float* dst,
    __m256 alphas,
    __m512i rep03,
    __m512i rep47,
    __mmask16 alpha_mask
) noexcept {
    const __m512 v = _mm512_castps256_ps512(alphas);
    _mm512_mask_storeu_ps(dst, alpha_mask, _mm512_permutexvar_ps(rep03, v));
    _mm512_mask_storeu_ps(dst + 16, alpha_mask, _mm512_permutexvar_ps(rep47, v));
}

FUTUREOX_TRANSPOSE_TARGET_AVX2
void transpose_gather_alpha_avx2(
    const float* src_rgba,
    size_t src_stride_px,
    size_t base_col,
    size_t cols,
    size_t height,
    float* dst_alpha
) noexcept {
    const size_t row_stride = src_stride_px * 4;
    const __m256i perm = _mm256_setr_epi32(0, 4, 1, 5, 2, 6, 3, 7);
    size_t c = 0;
    for (; c + 8 <= cols; c += 8) {
        const float* base = src_rgba + (base_col + c) * 4;
        float* d0 = dst_alpha + c * height;
        float* d1 = d0 + height; float* d2 = d1 + height; float* d3 = d2 + height;
        float* d4 = d3 + height; float* d5 = d4 + height; float* d6 = d5 + height; float* d7 = d6 + height;
        size_t y = 0;
        for (; y + 8 <= height; y += 8) {
            const float* row = base + y * row_stride;
            __m256 r0 = load_8_alphas_avx2(row, perm);
            __m256 r1 = load_8_alphas_avx2(row + row_stride, perm);
            __m256 r2 = load_8_alphas_avx2(row + row_stride * 2, perm);
            __m256 r3 = load_8_alphas_avx2(row + row_stride * 3, perm);
            __m256 r4 = load_8_alphas_avx2(row + row_stride * 4, perm);
            __m256 r5 = load_8_alphas_avx2(row + row_stride * 5, perm);
            __m256 r6 = load_8_alphas_avx2(row + row_stride * 6, perm);
            __m256 r7 = load_8_alphas_avx2(row + row_stride * 7, perm);
            transpose_8x8_ps_avx2(r0, r1, r2, r3, r4, r5, r6, r7);
            _mm256_storeu_ps(d0 + y, r0); _mm256_storeu_ps(d1 + y, r1);
            _mm256_storeu_ps(d2 + y, r2); _mm256_storeu_ps(d3 + y, r3);
            _mm256_storeu_ps(d4 + y, r4); _mm256_storeu_ps(d5 + y, r5);
            _mm256_storeu_ps(d6 + y, r6); _mm256_storeu_ps(d7 + y, r7);
        }
        for (; y < height; ++y) {
            const float* row = base + y * row_stride;
            d0[y] = row[3]; d1[y] = row[7]; d2[y] = row[11]; d3[y] = row[15];
            d4[y] = row[19]; d5[y] = row[23]; d6[y] = row[27]; d7[y] = row[31];
        }
    }
    if (c < cols) {
        transpose_gather_alpha_cols_scalar(src_rgba, src_stride_px, base_col, c, cols, height, dst_alpha);
    }
}

FUTUREOX_TRANSPOSE_TARGET_AVX2
void transpose_scatter_alpha_avx2(
    const float* src_alpha,
    size_t cols,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px,
    size_t base_col
) noexcept {
    const size_t row_stride = dst_stride_px * 4;
    size_t c = 0;
    for (; c + 8 <= cols; c += 8) {
        const float* s0 = src_alpha + c * height;
        const float* s1 = s0 + height; const float* s2 = s1 + height; const float* s3 = s2 + height;
        const float* s4 = s3 + height; const float* s5 = s4 + height; const float* s6 = s5 + height; const float* s7 = s6 + height;
        float* base = dst_rgba + (base_col + c) * 4;
        size_t y = 0;
        for (; y + 8 <= height; y += 8) {
            __m256 r0 = _mm256_loadu_ps(s0 + y), r1 = _mm256_loadu_ps(s1 + y);
            __m256 r2 = _mm256_loadu_ps(s2 + y), r3 = _mm256_loadu_ps(s3 + y);
            __m256 r4 = _mm256_loadu_ps(s4 + y), r5 = _mm256_loadu_ps(s5 + y);
            __m256 r6 = _mm256_loadu_ps(s6 + y), r7 = _mm256_loadu_ps(s7 + y);
            transpose_8x8_ps_avx2(r0, r1, r2, r3, r4, r5, r6, r7);
            alignas(32) float tmp[8][8];
            _mm256_store_ps(tmp[0], r0); _mm256_store_ps(tmp[1], r1);
            _mm256_store_ps(tmp[2], r2); _mm256_store_ps(tmp[3], r3);
            _mm256_store_ps(tmp[4], r4); _mm256_store_ps(tmp[5], r5);
            _mm256_store_ps(tmp[6], r6); _mm256_store_ps(tmp[7], r7);
            for (size_t k = 0; k < 8; ++k) {
                float* dst = base + (y + k) * row_stride;
                dst[3] = tmp[k][0]; dst[7] = tmp[k][1]; dst[11] = tmp[k][2]; dst[15] = tmp[k][3];
                dst[19] = tmp[k][4]; dst[23] = tmp[k][5]; dst[27] = tmp[k][6]; dst[31] = tmp[k][7];
            }
        }
        for (; y < height; ++y) {
            float* dst = base + y * row_stride;
            dst[3] = s0[y]; dst[7] = s1[y]; dst[11] = s2[y]; dst[15] = s3[y];
            dst[19] = s4[y]; dst[23] = s5[y]; dst[27] = s6[y]; dst[31] = s7[y];
        }
    }
    if (c < cols) {
        transpose_scatter_alpha_cols_scalar(src_alpha, c, cols, height, dst_rgba, dst_stride_px, base_col);
    }
}

FUTUREOX_TRANSPOSE_TARGET_AVX512
void transpose_gather_alpha_avx512(
    const float* src_rgba,
    size_t src_stride_px,
    size_t base_col,
    size_t cols,
    size_t height,
    float* dst_alpha
) noexcept {
    const size_t row_stride = src_stride_px * 4;
    const __m512i alpha_idx = _mm512_setr_epi32(
        3, 7, 11, 15, 19, 23, 27, 31, 0, 0, 0, 0, 0, 0, 0, 0
    );
    size_t c = 0;
    for (; c + 8 <= cols; c += 8) {
        const float* base = src_rgba + (base_col + c) * 4;
        float* d0 = dst_alpha + c * height;
        float* d1 = d0 + height; float* d2 = d1 + height; float* d3 = d2 + height;
        float* d4 = d3 + height; float* d5 = d4 + height; float* d6 = d5 + height; float* d7 = d6 + height;
        size_t y = 0;
        for (; y + 8 <= height; y += 8) {
            const float* row = base + y * row_stride;
            __m256 r0 = load_8_alphas_avx512(row, alpha_idx);
            __m256 r1 = load_8_alphas_avx512(row + row_stride, alpha_idx);
            __m256 r2 = load_8_alphas_avx512(row + row_stride * 2, alpha_idx);
            __m256 r3 = load_8_alphas_avx512(row + row_stride * 3, alpha_idx);
            __m256 r4 = load_8_alphas_avx512(row + row_stride * 4, alpha_idx);
            __m256 r5 = load_8_alphas_avx512(row + row_stride * 5, alpha_idx);
            __m256 r6 = load_8_alphas_avx512(row + row_stride * 6, alpha_idx);
            __m256 r7 = load_8_alphas_avx512(row + row_stride * 7, alpha_idx);
            transpose_8x8_ps_avx2(r0, r1, r2, r3, r4, r5, r6, r7);
            _mm256_storeu_ps(d0 + y, r0); _mm256_storeu_ps(d1 + y, r1);
            _mm256_storeu_ps(d2 + y, r2); _mm256_storeu_ps(d3 + y, r3);
            _mm256_storeu_ps(d4 + y, r4); _mm256_storeu_ps(d5 + y, r5);
            _mm256_storeu_ps(d6 + y, r6); _mm256_storeu_ps(d7 + y, r7);
        }
        for (; y < height; ++y) {
            const float* row = base + y * row_stride;
            d0[y] = row[3]; d1[y] = row[7]; d2[y] = row[11]; d3[y] = row[15];
            d4[y] = row[19]; d5[y] = row[23]; d6[y] = row[27]; d7[y] = row[31];
        }
    }
    if (c < cols) {
        transpose_gather_alpha_cols_scalar(src_rgba, src_stride_px, base_col, c, cols, height, dst_alpha);
    }
}

FUTUREOX_TRANSPOSE_TARGET_AVX512
void transpose_scatter_alpha_avx512(
    const float* src_alpha,
    size_t cols,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px,
    size_t base_col
) noexcept {
    const size_t row_stride = dst_stride_px * 4;
    const __m512i rep03 = _mm512_setr_epi32(0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3);
    const __m512i rep47 = _mm512_setr_epi32(4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 7, 7);
    const __mmask16 alpha_mask = static_cast<__mmask16>(0x8888u);
    size_t c = 0;
    for (; c + 8 <= cols; c += 8) {
        const float* s0 = src_alpha + c * height;
        const float* s1 = s0 + height; const float* s2 = s1 + height; const float* s3 = s2 + height;
        const float* s4 = s3 + height; const float* s5 = s4 + height; const float* s6 = s5 + height; const float* s7 = s6 + height;
        float* base = dst_rgba + (base_col + c) * 4;
        size_t y = 0;
        for (; y + 8 <= height; y += 8) {
            __m256 r0 = _mm256_loadu_ps(s0 + y), r1 = _mm256_loadu_ps(s1 + y);
            __m256 r2 = _mm256_loadu_ps(s2 + y), r3 = _mm256_loadu_ps(s3 + y);
            __m256 r4 = _mm256_loadu_ps(s4 + y), r5 = _mm256_loadu_ps(s5 + y);
            __m256 r6 = _mm256_loadu_ps(s6 + y), r7 = _mm256_loadu_ps(s7 + y);
            transpose_8x8_ps_avx2(r0, r1, r2, r3, r4, r5, r6, r7);
            float* d = base + y * row_stride;
            store_8_alphas_avx512(d, r0, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(d + row_stride, r1, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(d + row_stride * 2, r2, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(d + row_stride * 3, r3, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(d + row_stride * 4, r4, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(d + row_stride * 5, r5, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(d + row_stride * 6, r6, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(d + row_stride * 7, r7, rep03, rep47, alpha_mask);
        }
        for (; y < height; ++y) {
            float* dst = base + y * row_stride;
            dst[3] = s0[y]; dst[7] = s1[y]; dst[11] = s2[y]; dst[15] = s3[y];
            dst[19] = s4[y]; dst[23] = s5[y]; dst[27] = s6[y]; dst[31] = s7[y];
        }
    }
    if (c < cols) {
        transpose_scatter_alpha_cols_scalar(src_alpha, c, cols, height, dst_rgba, dst_stride_px, base_col);
    }
}

FUTUREOX_TRANSPOSE_TARGET_AVX2
void transpose_gather_rgba_avx2(
    const float* src_rgba,
    size_t src_stride_px,
    size_t base_col,
    size_t cols,
    size_t height,
    float* dst_col_major
) noexcept {
    const size_t row_stride = src_stride_px * 4;
    const size_t col_stride = height * 4;
    size_t c = 0;
    for (; c + 4 <= cols; c += 4) {
        const float* base = src_rgba + (base_col + c) * 4;
        float* d0 = dst_col_major + c * col_stride;
        float* d1 = d0 + col_stride; float* d2 = d1 + col_stride; float* d3 = d2 + col_stride;
        size_t y = 0;
        for (; y + 4 <= height; y += 4) {
            const float* r0 = base + y * row_stride;
            const float* r1 = r0 + row_stride;
            const float* r2 = r1 + row_stride;
            const float* r3 = r2 + row_stride;
            const __m256 p0_01 = _mm256_loadu_ps(r0), p0_23 = _mm256_loadu_ps(r0 + 8);
            const __m256 p1_01 = _mm256_loadu_ps(r1), p1_23 = _mm256_loadu_ps(r1 + 8);
            const __m256 p2_01 = _mm256_loadu_ps(r2), p2_23 = _mm256_loadu_ps(r2 + 8);
            const __m256 p3_01 = _mm256_loadu_ps(r3), p3_23 = _mm256_loadu_ps(r3 + 8);
            const size_t o = y * 4;
            _mm256_storeu_ps(d0 + o, _mm256_permute2f128_ps(p0_01, p1_01, 0x20));
            _mm256_storeu_ps(d0 + o + 8, _mm256_permute2f128_ps(p2_01, p3_01, 0x20));
            _mm256_storeu_ps(d1 + o, _mm256_permute2f128_ps(p0_01, p1_01, 0x31));
            _mm256_storeu_ps(d1 + o + 8, _mm256_permute2f128_ps(p2_01, p3_01, 0x31));
            _mm256_storeu_ps(d2 + o, _mm256_permute2f128_ps(p0_23, p1_23, 0x20));
            _mm256_storeu_ps(d2 + o + 8, _mm256_permute2f128_ps(p2_23, p3_23, 0x20));
            _mm256_storeu_ps(d3 + o, _mm256_permute2f128_ps(p0_23, p1_23, 0x31));
            _mm256_storeu_ps(d3 + o + 8, _mm256_permute2f128_ps(p2_23, p3_23, 0x31));
        }
        for (; y < height; ++y) {
            const float* r = base + y * row_stride;
            const size_t o = y * 4;
            _mm_storeu_ps(d0 + o, _mm_loadu_ps(r));
            _mm_storeu_ps(d1 + o, _mm_loadu_ps(r + 4));
            _mm_storeu_ps(d2 + o, _mm_loadu_ps(r + 8));
            _mm_storeu_ps(d3 + o, _mm_loadu_ps(r + 12));
        }
    }
    if (c < cols) {
        transpose_gather_rgba_cols_scalar(src_rgba, src_stride_px, base_col, c, cols, height, dst_col_major);
    }
}

FUTUREOX_TRANSPOSE_TARGET_AVX2
void transpose_scatter_rgba_avx2(
    const float* src_col_major,
    size_t cols,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px,
    size_t base_col
) noexcept {
    const size_t row_stride = dst_stride_px * 4;
    const size_t col_stride = height * 4;
    size_t c = 0;
    for (; c + 4 <= cols; c += 4) {
        const float* s0 = src_col_major + c * col_stride;
        const float* s1 = s0 + col_stride; const float* s2 = s1 + col_stride; const float* s3 = s2 + col_stride;
        float* base = dst_rgba + (base_col + c) * 4;
        size_t y = 0;
        for (; y + 4 <= height; y += 4) {
            const size_t o = y * 4;
            const __m256 c0_01 = _mm256_loadu_ps(s0 + o), c0_23 = _mm256_loadu_ps(s0 + o + 8);
            const __m256 c1_01 = _mm256_loadu_ps(s1 + o), c1_23 = _mm256_loadu_ps(s1 + o + 8);
            const __m256 c2_01 = _mm256_loadu_ps(s2 + o), c2_23 = _mm256_loadu_ps(s2 + o + 8);
            const __m256 c3_01 = _mm256_loadu_ps(s3 + o), c3_23 = _mm256_loadu_ps(s3 + o + 8);
            float* d0 = base + y * row_stride;
            float* d1 = d0 + row_stride; float* d2 = d1 + row_stride; float* d3 = d2 + row_stride;
            _mm256_storeu_ps(d0, _mm256_permute2f128_ps(c0_01, c1_01, 0x20));
            _mm256_storeu_ps(d0 + 8, _mm256_permute2f128_ps(c2_01, c3_01, 0x20));
            _mm256_storeu_ps(d1, _mm256_permute2f128_ps(c0_01, c1_01, 0x31));
            _mm256_storeu_ps(d1 + 8, _mm256_permute2f128_ps(c2_01, c3_01, 0x31));
            _mm256_storeu_ps(d2, _mm256_permute2f128_ps(c0_23, c1_23, 0x20));
            _mm256_storeu_ps(d2 + 8, _mm256_permute2f128_ps(c2_23, c3_23, 0x20));
            _mm256_storeu_ps(d3, _mm256_permute2f128_ps(c0_23, c1_23, 0x31));
            _mm256_storeu_ps(d3 + 8, _mm256_permute2f128_ps(c2_23, c3_23, 0x31));
        }
        for (; y < height; ++y) {
            const size_t o = y * 4;
            float* d = base + y * row_stride;
            _mm_storeu_ps(d, _mm_loadu_ps(s0 + o));
            _mm_storeu_ps(d + 4, _mm_loadu_ps(s1 + o));
            _mm_storeu_ps(d + 8, _mm_loadu_ps(s2 + o));
            _mm_storeu_ps(d + 12, _mm_loadu_ps(s3 + o));
        }
    }
    if (c < cols) {
        transpose_scatter_rgba_cols_scalar(src_col_major, c, cols, height, dst_rgba, dst_stride_px, base_col);
    }
}

inline void transpose_gather_rgba_sse2(
    const float* src_rgba,
    size_t src_stride_px,
    size_t base_col,
    size_t cols,
    size_t height,
    float* dst_col_major
) noexcept {
    const size_t row_stride = src_stride_px * 4;
    const size_t col_stride = height * 4;
    size_t c = 0;
    for (; c + 4 <= cols; c += 4) {
        const float* base = src_rgba + (base_col + c) * 4;
        float* d0 = dst_col_major + c * col_stride;
        float* d1 = d0 + col_stride; float* d2 = d1 + col_stride; float* d3 = d2 + col_stride;
        for (size_t y = 0; y < height; ++y) {
            const float* r = base + y * row_stride;
            const size_t o = y * 4;
            _mm_storeu_ps(d0 + o, _mm_loadu_ps(r));
            _mm_storeu_ps(d1 + o, _mm_loadu_ps(r + 4));
            _mm_storeu_ps(d2 + o, _mm_loadu_ps(r + 8));
            _mm_storeu_ps(d3 + o, _mm_loadu_ps(r + 12));
        }
    }
    if (c < cols) {
        transpose_gather_rgba_cols_scalar(src_rgba, src_stride_px, base_col, c, cols, height, dst_col_major);
    }
}

inline void transpose_scatter_rgba_sse2(
    const float* src_col_major,
    size_t cols,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px,
    size_t base_col
) noexcept {
    const size_t row_stride = dst_stride_px * 4;
    const size_t col_stride = height * 4;
    size_t c = 0;
    for (; c + 4 <= cols; c += 4) {
        const float* s0 = src_col_major + c * col_stride;
        const float* s1 = s0 + col_stride; const float* s2 = s1 + col_stride; const float* s3 = s2 + col_stride;
        float* base = dst_rgba + (base_col + c) * 4;
        for (size_t y = 0; y < height; ++y) {
            const size_t o = y * 4;
            float* d = base + y * row_stride;
            _mm_storeu_ps(d, _mm_loadu_ps(s0 + o));
            _mm_storeu_ps(d + 4, _mm_loadu_ps(s1 + o));
            _mm_storeu_ps(d + 8, _mm_loadu_ps(s2 + o));
            _mm_storeu_ps(d + 12, _mm_loadu_ps(s3 + o));
        }
    }
    if (c < cols) {
        transpose_scatter_rgba_cols_scalar(src_col_major, c, cols, height, dst_rgba, dst_stride_px, base_col);
    }
}

inline void transpose_gather_alpha_sse2(
    const float* src_rgba,
    size_t src_stride_px,
    size_t base_col,
    size_t cols,
    size_t height,
    float* dst_alpha
) noexcept {
    const size_t row_stride = src_stride_px * 4;
    size_t c = 0;
    for (; c + 4 <= cols; c += 4) {
        const float* base = src_rgba + (base_col + c) * 4;
        float* d0 = dst_alpha + c * height;
        float* d1 = d0 + height; float* d2 = d1 + height; float* d3 = d2 + height;
        size_t y = 0;
        for (; y + 4 <= height; y += 4) {
            const float* r0 = base + y * row_stride;
            const float* r1 = r0 + row_stride;
            const float* r2 = r1 + row_stride;
            const float* r3 = r2 + row_stride;
            __m128 a0 = _mm_set_ps(r0[15], r0[11], r0[7], r0[3]);
            __m128 a1 = _mm_set_ps(r1[15], r1[11], r1[7], r1[3]);
            __m128 a2 = _mm_set_ps(r2[15], r2[11], r2[7], r2[3]);
            __m128 a3 = _mm_set_ps(r3[15], r3[11], r3[7], r3[3]);
            _MM_TRANSPOSE4_PS(a0, a1, a2, a3);
            _mm_storeu_ps(d0 + y, a0); _mm_storeu_ps(d1 + y, a1);
            _mm_storeu_ps(d2 + y, a2); _mm_storeu_ps(d3 + y, a3);
        }
        for (; y < height; ++y) {
            const float* r = base + y * row_stride;
            d0[y] = r[3]; d1[y] = r[7]; d2[y] = r[11]; d3[y] = r[15];
        }
    }
    if (c < cols) {
        transpose_gather_alpha_cols_scalar(src_rgba, src_stride_px, base_col, c, cols, height, dst_alpha);
    }
}

inline void transpose_scatter_alpha_sse2(
    const float* src_alpha,
    size_t cols,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px,
    size_t base_col
) noexcept {
    const size_t row_stride = dst_stride_px * 4;
    size_t c = 0;
    for (; c + 4 <= cols; c += 4) {
        const float* s0 = src_alpha + c * height;
        const float* s1 = s0 + height; const float* s2 = s1 + height; const float* s3 = s2 + height;
        float* base = dst_rgba + (base_col + c) * 4;
        size_t y = 0;
        for (; y + 4 <= height; y += 4) {
            __m128 r0 = _mm_loadu_ps(s0 + y), r1 = _mm_loadu_ps(s1 + y);
            __m128 r2 = _mm_loadu_ps(s2 + y), r3 = _mm_loadu_ps(s3 + y);
            _MM_TRANSPOSE4_PS(r0, r1, r2, r3);
            alignas(16) float tmp[4][4];
            _mm_store_ps(tmp[0], r0); _mm_store_ps(tmp[1], r1);
            _mm_store_ps(tmp[2], r2); _mm_store_ps(tmp[3], r3);
            for (size_t k = 0; k < 4; ++k) {
                float* d = base + (y + k) * row_stride;
                d[3] = tmp[k][0]; d[7] = tmp[k][1]; d[11] = tmp[k][2]; d[15] = tmp[k][3];
            }
        }
        for (; y < height; ++y) {
            float* d = base + y * row_stride;
            d[3] = s0[y]; d[7] = s1[y]; d[11] = s2[y]; d[15] = s3[y];
        }
    }
    if (c < cols) {
        transpose_scatter_alpha_cols_scalar(src_alpha, c, cols, height, dst_rgba, dst_stride_px, base_col);
    }
}

FUTUREOX_TRANSPOSE_TARGET_AVX2
void transpose_gather_rows_rgba_avx2(
    const float* const* rows,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* dst_col_major
) noexcept {
    const size_t col_stride = col_stride_px * 4;
    size_t c = 0;
    for (; c + 4 <= cols; c += 4) {
        float* d0 = dst_col_major + c * col_stride;
        float* d1 = d0 + col_stride; float* d2 = d1 + col_stride; float* d3 = d2 + col_stride;
        const size_t x_off = c * 4;
        size_t y = 0;
        for (; y + 4 <= row_count; y += 4) {
            const float* r0 = rows[y] + x_off;
            const float* r1 = rows[y + 1] + x_off;
            const float* r2 = rows[y + 2] + x_off;
            const float* r3 = rows[y + 3] + x_off;
            const __m256 p0_01 = _mm256_loadu_ps(r0), p0_23 = _mm256_loadu_ps(r0 + 8);
            const __m256 p1_01 = _mm256_loadu_ps(r1), p1_23 = _mm256_loadu_ps(r1 + 8);
            const __m256 p2_01 = _mm256_loadu_ps(r2), p2_23 = _mm256_loadu_ps(r2 + 8);
            const __m256 p3_01 = _mm256_loadu_ps(r3), p3_23 = _mm256_loadu_ps(r3 + 8);
            const size_t o = y * 4;
            _mm256_storeu_ps(d0 + o, _mm256_permute2f128_ps(p0_01, p1_01, 0x20));
            _mm256_storeu_ps(d0 + o + 8, _mm256_permute2f128_ps(p2_01, p3_01, 0x20));
            _mm256_storeu_ps(d1 + o, _mm256_permute2f128_ps(p0_01, p1_01, 0x31));
            _mm256_storeu_ps(d1 + o + 8, _mm256_permute2f128_ps(p2_01, p3_01, 0x31));
            _mm256_storeu_ps(d2 + o, _mm256_permute2f128_ps(p0_23, p1_23, 0x20));
            _mm256_storeu_ps(d2 + o + 8, _mm256_permute2f128_ps(p2_23, p3_23, 0x20));
            _mm256_storeu_ps(d3 + o, _mm256_permute2f128_ps(p0_23, p1_23, 0x31));
            _mm256_storeu_ps(d3 + o + 8, _mm256_permute2f128_ps(p2_23, p3_23, 0x31));
        }
        for (; y < row_count; ++y) {
            const float* r = rows[y] + x_off;
            const size_t o = y * 4;
            _mm_storeu_ps(d0 + o, _mm_loadu_ps(r));
            _mm_storeu_ps(d1 + o, _mm_loadu_ps(r + 4));
            _mm_storeu_ps(d2 + o, _mm_loadu_ps(r + 8));
            _mm_storeu_ps(d3 + o, _mm_loadu_ps(r + 12));
        }
    }
    if (c < cols) {
        transpose_gather_rows_rgba_cols_scalar(rows, c, cols, row_count, col_stride_px, dst_col_major);
    }
}

FUTUREOX_TRANSPOSE_TARGET_AVX2
void transpose_scatter_rows_rgba_avx2(
    const float* src_col_major,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* const* rows
) noexcept {
    const size_t col_stride = col_stride_px * 4;
    size_t c = 0;
    for (; c + 4 <= cols; c += 4) {
        const float* s0 = src_col_major + c * col_stride;
        const float* s1 = s0 + col_stride; const float* s2 = s1 + col_stride; const float* s3 = s2 + col_stride;
        const size_t x_off = c * 4;
        size_t y = 0;
        for (; y + 4 <= row_count; y += 4) {
            const size_t o = y * 4;
            const __m256 c0_01 = _mm256_loadu_ps(s0 + o), c0_23 = _mm256_loadu_ps(s0 + o + 8);
            const __m256 c1_01 = _mm256_loadu_ps(s1 + o), c1_23 = _mm256_loadu_ps(s1 + o + 8);
            const __m256 c2_01 = _mm256_loadu_ps(s2 + o), c2_23 = _mm256_loadu_ps(s2 + o + 8);
            const __m256 c3_01 = _mm256_loadu_ps(s3 + o), c3_23 = _mm256_loadu_ps(s3 + o + 8);
            float* d0 = rows[y] + x_off;
            float* d1 = rows[y + 1] + x_off;
            float* d2 = rows[y + 2] + x_off;
            float* d3 = rows[y + 3] + x_off;
            _mm256_storeu_ps(d0, _mm256_permute2f128_ps(c0_01, c1_01, 0x20));
            _mm256_storeu_ps(d0 + 8, _mm256_permute2f128_ps(c2_01, c3_01, 0x20));
            _mm256_storeu_ps(d1, _mm256_permute2f128_ps(c0_01, c1_01, 0x31));
            _mm256_storeu_ps(d1 + 8, _mm256_permute2f128_ps(c2_01, c3_01, 0x31));
            _mm256_storeu_ps(d2, _mm256_permute2f128_ps(c0_23, c1_23, 0x20));
            _mm256_storeu_ps(d2 + 8, _mm256_permute2f128_ps(c2_23, c3_23, 0x20));
            _mm256_storeu_ps(d3, _mm256_permute2f128_ps(c0_23, c1_23, 0x31));
            _mm256_storeu_ps(d3 + 8, _mm256_permute2f128_ps(c2_23, c3_23, 0x31));
        }
        for (; y < row_count; ++y) {
            const size_t o = y * 4;
            float* d = rows[y] + x_off;
            _mm_storeu_ps(d, _mm_loadu_ps(s0 + o));
            _mm_storeu_ps(d + 4, _mm_loadu_ps(s1 + o));
            _mm_storeu_ps(d + 8, _mm_loadu_ps(s2 + o));
            _mm_storeu_ps(d + 12, _mm_loadu_ps(s3 + o));
        }
    }
    if (c < cols) {
        transpose_scatter_rows_rgba_cols_scalar(src_col_major, c, cols, row_count, col_stride_px, rows);
    }
}

FUTUREOX_TRANSPOSE_TARGET_AVX2
void transpose_gather_rows_alpha_avx2(
    const float* const* rows,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* dst_alpha
) noexcept {
    const __m256i perm = _mm256_setr_epi32(0, 4, 1, 5, 2, 6, 3, 7);
    size_t c = 0;
    for (; c + 8 <= cols; c += 8) {
        float* d0 = dst_alpha + c * col_stride_px;
        float* d1 = d0 + col_stride_px; float* d2 = d1 + col_stride_px; float* d3 = d2 + col_stride_px;
        float* d4 = d3 + col_stride_px; float* d5 = d4 + col_stride_px; float* d6 = d5 + col_stride_px; float* d7 = d6 + col_stride_px;
        const size_t x_off = c * 4;
        size_t y = 0;
        for (; y + 8 <= row_count; y += 8) {
            __m256 r0 = load_8_alphas_avx2(rows[y] + x_off, perm);
            __m256 r1 = load_8_alphas_avx2(rows[y + 1] + x_off, perm);
            __m256 r2 = load_8_alphas_avx2(rows[y + 2] + x_off, perm);
            __m256 r3 = load_8_alphas_avx2(rows[y + 3] + x_off, perm);
            __m256 r4 = load_8_alphas_avx2(rows[y + 4] + x_off, perm);
            __m256 r5 = load_8_alphas_avx2(rows[y + 5] + x_off, perm);
            __m256 r6 = load_8_alphas_avx2(rows[y + 6] + x_off, perm);
            __m256 r7 = load_8_alphas_avx2(rows[y + 7] + x_off, perm);
            transpose_8x8_ps_avx2(r0, r1, r2, r3, r4, r5, r6, r7);
            _mm256_storeu_ps(d0 + y, r0); _mm256_storeu_ps(d1 + y, r1);
            _mm256_storeu_ps(d2 + y, r2); _mm256_storeu_ps(d3 + y, r3);
            _mm256_storeu_ps(d4 + y, r4); _mm256_storeu_ps(d5 + y, r5);
            _mm256_storeu_ps(d6 + y, r6); _mm256_storeu_ps(d7 + y, r7);
        }
        for (; y < row_count; ++y) {
            const float* r = rows[y] + x_off;
            d0[y] = r[3]; d1[y] = r[7]; d2[y] = r[11]; d3[y] = r[15];
            d4[y] = r[19]; d5[y] = r[23]; d6[y] = r[27]; d7[y] = r[31];
        }
    }
    if (c < cols) {
        transpose_gather_rows_alpha_cols_scalar(rows, c, cols, row_count, col_stride_px, dst_alpha);
    }
}

FUTUREOX_TRANSPOSE_TARGET_AVX2
void transpose_scatter_rows_alpha_avx2(
    const float* src_alpha,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* const* rows
) noexcept {
    size_t c = 0;
    for (; c + 8 <= cols; c += 8) {
        const float* s0 = src_alpha + c * col_stride_px;
        const float* s1 = s0 + col_stride_px; const float* s2 = s1 + col_stride_px; const float* s3 = s2 + col_stride_px;
        const float* s4 = s3 + col_stride_px; const float* s5 = s4 + col_stride_px; const float* s6 = s5 + col_stride_px; const float* s7 = s6 + col_stride_px;
        const size_t x_off = c * 4;
        size_t y = 0;
        for (; y + 8 <= row_count; y += 8) {
            __m256 r0 = _mm256_loadu_ps(s0 + y), r1 = _mm256_loadu_ps(s1 + y);
            __m256 r2 = _mm256_loadu_ps(s2 + y), r3 = _mm256_loadu_ps(s3 + y);
            __m256 r4 = _mm256_loadu_ps(s4 + y), r5 = _mm256_loadu_ps(s5 + y);
            __m256 r6 = _mm256_loadu_ps(s6 + y), r7 = _mm256_loadu_ps(s7 + y);
            transpose_8x8_ps_avx2(r0, r1, r2, r3, r4, r5, r6, r7);
            alignas(32) float tmp[8][8];
            _mm256_store_ps(tmp[0], r0); _mm256_store_ps(tmp[1], r1);
            _mm256_store_ps(tmp[2], r2); _mm256_store_ps(tmp[3], r3);
            _mm256_store_ps(tmp[4], r4); _mm256_store_ps(tmp[5], r5);
            _mm256_store_ps(tmp[6], r6); _mm256_store_ps(tmp[7], r7);
            for (size_t k = 0; k < 8; ++k) {
                float* d = rows[y + k] + x_off;
                d[3] = tmp[k][0]; d[7] = tmp[k][1]; d[11] = tmp[k][2]; d[15] = tmp[k][3];
                d[19] = tmp[k][4]; d[23] = tmp[k][5]; d[27] = tmp[k][6]; d[31] = tmp[k][7];
            }
        }
        for (; y < row_count; ++y) {
            float* d = rows[y] + x_off;
            d[3] = s0[y]; d[7] = s1[y]; d[11] = s2[y]; d[15] = s3[y];
            d[19] = s4[y]; d[23] = s5[y]; d[27] = s6[y]; d[31] = s7[y];
        }
    }
    if (c < cols) {
        transpose_scatter_rows_alpha_cols_scalar(src_alpha, c, cols, row_count, col_stride_px, rows);
    }
}

FUTUREOX_TRANSPOSE_TARGET_AVX512
void transpose_gather_rows_alpha_avx512(
    const float* const* rows,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* dst_alpha
) noexcept {
    const __m512i alpha_idx = _mm512_setr_epi32(
        3, 7, 11, 15, 19, 23, 27, 31, 0, 0, 0, 0, 0, 0, 0, 0
    );
    size_t c = 0;
    for (; c + 8 <= cols; c += 8) {
        float* d0 = dst_alpha + c * col_stride_px;
        float* d1 = d0 + col_stride_px; float* d2 = d1 + col_stride_px; float* d3 = d2 + col_stride_px;
        float* d4 = d3 + col_stride_px; float* d5 = d4 + col_stride_px; float* d6 = d5 + col_stride_px; float* d7 = d6 + col_stride_px;
        const size_t x_off = c * 4;
        size_t y = 0;
        for (; y + 8 <= row_count; y += 8) {
            __m256 r0 = load_8_alphas_avx512(rows[y] + x_off, alpha_idx);
            __m256 r1 = load_8_alphas_avx512(rows[y + 1] + x_off, alpha_idx);
            __m256 r2 = load_8_alphas_avx512(rows[y + 2] + x_off, alpha_idx);
            __m256 r3 = load_8_alphas_avx512(rows[y + 3] + x_off, alpha_idx);
            __m256 r4 = load_8_alphas_avx512(rows[y + 4] + x_off, alpha_idx);
            __m256 r5 = load_8_alphas_avx512(rows[y + 5] + x_off, alpha_idx);
            __m256 r6 = load_8_alphas_avx512(rows[y + 6] + x_off, alpha_idx);
            __m256 r7 = load_8_alphas_avx512(rows[y + 7] + x_off, alpha_idx);
            transpose_8x8_ps_avx2(r0, r1, r2, r3, r4, r5, r6, r7);
            _mm256_storeu_ps(d0 + y, r0); _mm256_storeu_ps(d1 + y, r1);
            _mm256_storeu_ps(d2 + y, r2); _mm256_storeu_ps(d3 + y, r3);
            _mm256_storeu_ps(d4 + y, r4); _mm256_storeu_ps(d5 + y, r5);
            _mm256_storeu_ps(d6 + y, r6); _mm256_storeu_ps(d7 + y, r7);
        }
        for (; y < row_count; ++y) {
            const float* r = rows[y] + x_off;
            d0[y] = r[3]; d1[y] = r[7]; d2[y] = r[11]; d3[y] = r[15];
            d4[y] = r[19]; d5[y] = r[23]; d6[y] = r[27]; d7[y] = r[31];
        }
    }
    if (c < cols) {
        transpose_gather_rows_alpha_cols_scalar(rows, c, cols, row_count, col_stride_px, dst_alpha);
    }
}

FUTUREOX_TRANSPOSE_TARGET_AVX512
void transpose_scatter_rows_alpha_avx512(
    const float* src_alpha,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* const* rows
) noexcept {
    const __m512i rep03 = _mm512_setr_epi32(0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3);
    const __m512i rep47 = _mm512_setr_epi32(4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 7, 7);
    const __mmask16 alpha_mask = static_cast<__mmask16>(0x8888u);
    size_t c = 0;
    for (; c + 8 <= cols; c += 8) {
        const float* s0 = src_alpha + c * col_stride_px;
        const float* s1 = s0 + col_stride_px; const float* s2 = s1 + col_stride_px; const float* s3 = s2 + col_stride_px;
        const float* s4 = s3 + col_stride_px; const float* s5 = s4 + col_stride_px; const float* s6 = s5 + col_stride_px; const float* s7 = s6 + col_stride_px;
        const size_t x_off = c * 4;
        size_t y = 0;
        for (; y + 8 <= row_count; y += 8) {
            __m256 r0 = _mm256_loadu_ps(s0 + y), r1 = _mm256_loadu_ps(s1 + y);
            __m256 r2 = _mm256_loadu_ps(s2 + y), r3 = _mm256_loadu_ps(s3 + y);
            __m256 r4 = _mm256_loadu_ps(s4 + y), r5 = _mm256_loadu_ps(s5 + y);
            __m256 r6 = _mm256_loadu_ps(s6 + y), r7 = _mm256_loadu_ps(s7 + y);
            transpose_8x8_ps_avx2(r0, r1, r2, r3, r4, r5, r6, r7);
            store_8_alphas_avx512(rows[y] + x_off, r0, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(rows[y + 1] + x_off, r1, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(rows[y + 2] + x_off, r2, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(rows[y + 3] + x_off, r3, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(rows[y + 4] + x_off, r4, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(rows[y + 5] + x_off, r5, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(rows[y + 6] + x_off, r6, rep03, rep47, alpha_mask);
            store_8_alphas_avx512(rows[y + 7] + x_off, r7, rep03, rep47, alpha_mask);
        }
        for (; y < row_count; ++y) {
            float* d = rows[y] + x_off;
            d[3] = s0[y]; d[7] = s1[y]; d[11] = s2[y]; d[15] = s3[y];
            d[19] = s4[y]; d[23] = s5[y]; d[27] = s6[y]; d[31] = s7[y];
        }
    }
    if (c < cols) {
        transpose_scatter_rows_alpha_cols_scalar(src_alpha, c, cols, row_count, col_stride_px, rows);
    }
}

[[maybe_unused]] inline bool has_x86_avx512_transpose(uint64_t features) noexcept {
    constexpr uint64_t REQ =
        FUTUREOX_CPU_X86_AVX512F | FUTUREOX_CPU_X86_AVX512BW | FUTUREOX_CPU_X86_AVX512VL;
    return (features & REQ) == REQ;
}

[[maybe_unused]] inline bool has_x86_avx2_transpose(uint64_t features) noexcept {
    return (features & FUTUREOX_CPU_X86_AVX2) != 0u;
}

#endif // FUTUREOX_TRANSPOSE_X86_64

} // namespace

extern "C" {

void futureox_cpp_simd_transpose_gather_rgba_f32x4(
    const float* src_rgba,
    size_t src_stride_px,
    size_t base_col,
    size_t cols,
    size_t height,
    float* dst_col_major
) {
    if (src_rgba == nullptr || dst_col_major == nullptr || cols == 0 || height == 0 ||
        src_stride_px == 0) {
        return;
    }
#if defined(FUTUREOX_TRANSPOSE_NEON)
    // 8-row tile matches 8-way L1D associativity on worst-case power-of-2 row strides (e.g. 1024px = 16 KiB).
    constexpr size_t TILE_Y = 8;
    const size_t src_stride_bytes = src_stride_px * 16;
    const size_t col_stride_bytes = height * 16;
    const size_t full_cols = cols & ~static_cast<size_t>(3);
    for (size_t y0 = 0; y0 < height; y0 += TILE_Y) {
        const size_t tile_h = (y0 + TILE_Y <= height) ? TILE_Y : (height - y0);
        for (size_t c = 0; c < full_cols; c += 4) {
            const float* src_base = src_rgba + (y0 * src_stride_px + base_col + c) * 4;
            float* dst_base = dst_col_major + (c * height + y0) * 4;
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__)
            futureox_asm_aarch64_transpose_gather_rgba_4x4(
                src_base, src_stride_bytes, dst_base, col_stride_bytes, tile_h
            );
#else
            (void)src_stride_bytes;
            (void)col_stride_bytes;
            transpose_gather_rgba_4x4_neon(src_base, src_stride_px, dst_base, height, tile_h);
#endif
        }
    }
    if (full_cols < cols) {
        transpose_gather_rgba_cols_scalar(src_rgba, src_stride_px, base_col, full_cols, cols, height, dst_col_major);
    }
#elif defined(FUTUREOX_TRANSPOSE_X86_64)
    if (has_x86_avx2_transpose(futureox_cpu_features())) {
        transpose_gather_rgba_avx2(src_rgba, src_stride_px, base_col, cols, height, dst_col_major);
        return;
    }
    transpose_gather_rgba_sse2(src_rgba, src_stride_px, base_col, cols, height, dst_col_major);
#else
    transpose_gather_rgba_cols_scalar(src_rgba, src_stride_px, base_col, 0, cols, height, dst_col_major);
#endif
}

void futureox_cpp_simd_transpose_scatter_rgba_f32x4(
    const float* src_col_major,
    size_t cols,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px,
    size_t base_col
) {
    if (src_col_major == nullptr || dst_rgba == nullptr || cols == 0 || height == 0 ||
        dst_stride_px == 0) {
        return;
    }
#if defined(FUTUREOX_TRANSPOSE_NEON)
    // 8-row tile matches 8-way L1D associativity on worst-case power-of-2 row strides (e.g. 1024px = 16 KiB).
    constexpr size_t TILE_Y = 8;
    const size_t dst_stride_bytes = dst_stride_px * 16;
    const size_t col_stride_bytes = height * 16;
    const size_t full_cols = cols & ~static_cast<size_t>(3);
    for (size_t y0 = 0; y0 < height; y0 += TILE_Y) {
        const size_t tile_h = (y0 + TILE_Y <= height) ? TILE_Y : (height - y0);
        for (size_t c = 0; c < full_cols; c += 4) {
            const float* src_base = src_col_major + (c * height + y0) * 4;
            float* dst_base = dst_rgba + (y0 * dst_stride_px + base_col + c) * 4;
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__)
            futureox_asm_aarch64_transpose_scatter_rgba_4x4(
                src_base, col_stride_bytes, dst_base, dst_stride_bytes, tile_h
            );
#else
            (void)dst_stride_bytes;
            (void)col_stride_bytes;
            transpose_scatter_rgba_4x4_neon(src_base, height, tile_h, dst_base, dst_stride_px);
#endif
        }
    }
    if (full_cols < cols) {
        transpose_scatter_rgba_cols_scalar(src_col_major, full_cols, cols, height, dst_rgba, dst_stride_px, base_col);
    }
#elif defined(FUTUREOX_TRANSPOSE_X86_64)
    if (has_x86_avx2_transpose(futureox_cpu_features())) {
        transpose_scatter_rgba_avx2(src_col_major, cols, height, dst_rgba, dst_stride_px, base_col);
        return;
    }
    transpose_scatter_rgba_sse2(src_col_major, cols, height, dst_rgba, dst_stride_px, base_col);
#else
    transpose_scatter_rgba_cols_scalar(src_col_major, 0, cols, height, dst_rgba, dst_stride_px, base_col);
#endif
}

void futureox_cpp_simd_transpose_gather_alpha_f32(
    const float* src_rgba,
    size_t src_stride_px,
    size_t base_col,
    size_t cols,
    size_t height,
    float* dst_alpha
) {
    if (src_rgba == nullptr || dst_alpha == nullptr || cols == 0 || height == 0 ||
        src_stride_px == 0) {
        return;
    }
#if defined(FUTUREOX_TRANSPOSE_NEON)
    // 8-row tile matches 8-way L1D associativity on worst-case power-of-2 row strides (e.g. 1024px = 16 KiB).
    constexpr size_t TILE_Y = 8;
    const size_t src_stride_bytes = src_stride_px * 16;
    const size_t col_stride_bytes = height * 4;
    const size_t full_cols = cols & ~static_cast<size_t>(3);
    for (size_t y0 = 0; y0 < height; y0 += TILE_Y) {
        const size_t tile_h = (y0 + TILE_Y <= height) ? TILE_Y : (height - y0);
        for (size_t c = 0; c < full_cols; c += 4) {
            const float* src_base = src_rgba + (y0 * src_stride_px + base_col + c) * 4;
            float* dst_base = dst_alpha + c * height + y0;
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__)
            futureox_asm_aarch64_transpose_gather_alpha_4x4(
                src_base, src_stride_bytes, dst_base, col_stride_bytes, tile_h
            );
#else
            (void)src_stride_bytes;
            (void)col_stride_bytes;
            transpose_gather_alpha_4x4_neon(src_base, src_stride_px, dst_base, height, tile_h);
#endif
        }
    }
    if (full_cols < cols) {
        transpose_gather_alpha_cols_scalar(src_rgba, src_stride_px, base_col, full_cols, cols, height, dst_alpha);
    }
#elif defined(FUTUREOX_TRANSPOSE_X86_64)
    const uint64_t features = futureox_cpu_features();
    if (has_x86_avx512_transpose(features)) {
        transpose_gather_alpha_avx512(src_rgba, src_stride_px, base_col, cols, height, dst_alpha);
        return;
    }
    if (has_x86_avx2_transpose(features)) {
        transpose_gather_alpha_avx2(src_rgba, src_stride_px, base_col, cols, height, dst_alpha);
        return;
    }
    transpose_gather_alpha_sse2(src_rgba, src_stride_px, base_col, cols, height, dst_alpha);
#else
    transpose_gather_alpha_cols_scalar(src_rgba, src_stride_px, base_col, 0, cols, height, dst_alpha);
#endif
}

void futureox_cpp_simd_transpose_scatter_alpha_f32(
    const float* src_alpha,
    size_t cols,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px,
    size_t base_col
) {
    if (src_alpha == nullptr || dst_rgba == nullptr || cols == 0 || height == 0 ||
        dst_stride_px == 0) {
        return;
    }
#if defined(FUTUREOX_TRANSPOSE_NEON)
    // 8-row tile matches 8-way L1D associativity on worst-case power-of-2 row strides (e.g. 1024px = 16 KiB).
    constexpr size_t TILE_Y = 8;
    const size_t dst_stride_bytes = dst_stride_px * 16;
    const size_t col_stride_bytes = height * 4;
    const size_t full_cols = cols & ~static_cast<size_t>(3);
    for (size_t y0 = 0; y0 < height; y0 += TILE_Y) {
        const size_t tile_h = (y0 + TILE_Y <= height) ? TILE_Y : (height - y0);
        for (size_t c = 0; c < full_cols; c += 4) {
            const float* src_base = src_alpha + c * height + y0;
            float* dst_base = dst_rgba + (y0 * dst_stride_px + base_col + c) * 4;
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__)
            futureox_asm_aarch64_transpose_scatter_alpha_4x4(
                src_base, col_stride_bytes, dst_base, dst_stride_bytes, tile_h
            );
#else
            (void)dst_stride_bytes;
            (void)col_stride_bytes;
            transpose_scatter_alpha_4x4_neon(src_base, height, tile_h, dst_base, dst_stride_px);
#endif
        }
    }
    if (full_cols < cols) {
        transpose_scatter_alpha_cols_scalar(src_alpha, full_cols, cols, height, dst_rgba, dst_stride_px, base_col);
    }
#elif defined(FUTUREOX_TRANSPOSE_X86_64)
    const uint64_t features = futureox_cpu_features();
    if (has_x86_avx512_transpose(features)) {
        transpose_scatter_alpha_avx512(src_alpha, cols, height, dst_rgba, dst_stride_px, base_col);
        return;
    }
    if (has_x86_avx2_transpose(features)) {
        transpose_scatter_alpha_avx2(src_alpha, cols, height, dst_rgba, dst_stride_px, base_col);
        return;
    }
    transpose_scatter_alpha_sse2(src_alpha, cols, height, dst_rgba, dst_stride_px, base_col);
#else
    transpose_scatter_alpha_cols_scalar(src_alpha, 0, cols, height, dst_rgba, dst_stride_px, base_col);
#endif
}

void futureox_cpp_simd_transpose_gather_rows_rgba_f32x4(
    const float* const* rows,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* dst_col_major
) {
    if (rows == nullptr || dst_col_major == nullptr || cols == 0 || row_count == 0 ||
        col_stride_px < row_count) {
        return;
    }
#if defined(FUTUREOX_TRANSPOSE_NEON)
    transpose_gather_rows_rgba_neon(rows, cols, row_count, col_stride_px, dst_col_major);
#elif defined(FUTUREOX_TRANSPOSE_X86_64)
    if (has_x86_avx2_transpose(futureox_cpu_features())) {
        transpose_gather_rows_rgba_avx2(rows, cols, row_count, col_stride_px, dst_col_major);
        return;
    }
    transpose_gather_rows_rgba_cols_scalar(rows, 0, cols, row_count, col_stride_px, dst_col_major);
#else
    transpose_gather_rows_rgba_cols_scalar(rows, 0, cols, row_count, col_stride_px, dst_col_major);
#endif
}

void futureox_cpp_simd_transpose_scatter_rows_rgba_f32x4(
    const float* src_col_major,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* const* rows
) {
    if (src_col_major == nullptr || rows == nullptr || cols == 0 || row_count == 0 ||
        col_stride_px < row_count) {
        return;
    }
#if defined(FUTUREOX_TRANSPOSE_NEON)
    transpose_scatter_rows_rgba_neon(src_col_major, cols, row_count, col_stride_px, rows);
#elif defined(FUTUREOX_TRANSPOSE_X86_64)
    if (has_x86_avx2_transpose(futureox_cpu_features())) {
        transpose_scatter_rows_rgba_avx2(src_col_major, cols, row_count, col_stride_px, rows);
        return;
    }
    transpose_scatter_rows_rgba_cols_scalar(src_col_major, 0, cols, row_count, col_stride_px, rows);
#else
    transpose_scatter_rows_rgba_cols_scalar(src_col_major, 0, cols, row_count, col_stride_px, rows);
#endif
}

void futureox_cpp_simd_transpose_gather_rows_alpha_f32(
    const float* const* rows,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* dst_alpha
) {
    if (rows == nullptr || dst_alpha == nullptr || cols == 0 || row_count == 0 ||
        col_stride_px < row_count) {
        return;
    }
#if defined(FUTUREOX_TRANSPOSE_NEON)
    transpose_gather_rows_alpha_neon(rows, cols, row_count, col_stride_px, dst_alpha);
#elif defined(FUTUREOX_TRANSPOSE_X86_64)
    const uint64_t features = futureox_cpu_features();
    if (has_x86_avx512_transpose(features)) {
        transpose_gather_rows_alpha_avx512(rows, cols, row_count, col_stride_px, dst_alpha);
        return;
    }
    if (has_x86_avx2_transpose(features)) {
        transpose_gather_rows_alpha_avx2(rows, cols, row_count, col_stride_px, dst_alpha);
        return;
    }
    transpose_gather_rows_alpha_cols_scalar(rows, 0, cols, row_count, col_stride_px, dst_alpha);
#else
    transpose_gather_rows_alpha_cols_scalar(rows, 0, cols, row_count, col_stride_px, dst_alpha);
#endif
}

void futureox_cpp_simd_transpose_scatter_rows_alpha_f32(
    const float* src_alpha,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* const* rows
) {
    if (src_alpha == nullptr || rows == nullptr || cols == 0 || row_count == 0 ||
        col_stride_px < row_count) {
        return;
    }
#if defined(FUTUREOX_TRANSPOSE_NEON)
    transpose_scatter_rows_alpha_neon(src_alpha, cols, row_count, col_stride_px, rows);
#elif defined(FUTUREOX_TRANSPOSE_X86_64)
    const uint64_t features = futureox_cpu_features();
    if (has_x86_avx512_transpose(features)) {
        transpose_scatter_rows_alpha_avx512(src_alpha, cols, row_count, col_stride_px, rows);
        return;
    }
    if (has_x86_avx2_transpose(features)) {
        transpose_scatter_rows_alpha_avx2(src_alpha, cols, row_count, col_stride_px, rows);
        return;
    }
    transpose_scatter_rows_alpha_cols_scalar(src_alpha, 0, cols, row_count, col_stride_px, rows);
#else
    transpose_scatter_rows_alpha_cols_scalar(src_alpha, 0, cols, row_count, col_stride_px, rows);
#endif
}

} // extern "C"
