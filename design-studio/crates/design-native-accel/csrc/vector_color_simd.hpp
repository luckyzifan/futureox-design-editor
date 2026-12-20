// Phase-2 multi-architecture C++17 SIMD, x86_64 AVX-512F/BW/VL + AVX2,
// ARMv9 FEAT_SVE2, and hand-written AArch64 NEON assembly kernels for
// Futureox Design (`futureox-design-native-accel`):
//
// 1. Batch 2D affine point transform, fused transformed control-hull bounds,
//    and batch cubic Bezier evaluation in IEEE-754 binary64 (0 ULP, no FMA
//    contraction).
// 2. Batch premultiplied sRGB8 -> RGBA32F (`premultiplied_srgb8`) and
//    `SdrStorage` opaque linear->sRGB8 quantization with hardware gather/LUT
//    and exact 0-ULP scalar delegation for translucent/NaN pixels.
// 3. Cache-blocked 4x4 / 8x8 SIMD matrix transpose gather/scatter for vertical
//    separable box-blur passes (RGBA `[f32; 4]` and alpha `f32`).
// 4. Runtime dynamic dispatch across x86_64 AVX-512F+VL / AVX2 / SSE2 and
//    AArch64 SVE2 / hand-written NEON assembly / portable NEON.
//
// Alignment contract:
// - `double*` promises 8-byte alignment, `float*` promises 4-byte alignment,
//   and `uint8_t*` promises 1-byte alignment. All SIMD memory ops are
//   unaligned-safe.
#ifndef FUTUREOX_VECTOR_COLOR_SIMD_HPP
#define FUTUREOX_VECTOR_COLOR_SIMD_HPP

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Content-free numeric dispatch tier codes for tests & capability checks.
#define FUTUREOX_PHASE2_TIER_SCALAR 0u
#define FUTUREOX_PHASE2_TIER_SSE2 1u
#define FUTUREOX_PHASE2_TIER_AVX2 2u
#define FUTUREOX_PHASE2_TIER_AVX512 3u
#define FUTUREOX_PHASE2_TIER_NEON 4u
#define FUTUREOX_PHASE2_TIER_AARCH64_ASM 5u
#define FUTUREOX_PHASE2_TIER_ARM_SVE2 6u

// Returns the active Phase-2 runtime SIMD dispatch tier for the current CPU.
uint32_t futureox_cpp_simd_phase2_tier(void);

// Batch 2D affine transform on interleaved `(x, y)` f64 point pairs:
//   x' = (m[0] * x + m[2] * y) + m[4]
//   y' = (m[1] * x + m[3] * y) + m[5]
// Supports in-place operation (`src_xy == dst_xy`). Matches Rust
// `Transform::point` to 0 ULP (no FMA contraction).
void futureox_cpp_simd_affine_transform_points_f64(
    const double* src_xy,
    double* dst_xy,
    size_t point_count,
    const double m[6]
);

// Single-pass transformed bounding box `[min_x, min_y, max_x, max_y]` over
// `point_count` interleaved `(x, y)` f64 points. Matches Rust `f64::min` /
// `f64::max` NaN semantics bit-for-bit. Returns 1 when `point_count > 0` and
// all four bounds are finite, or 0 otherwise.
int32_t futureox_cpp_simd_affine_bounds_f64(
    const double* src_xy,
    size_t point_count,
    const double m[6],
    double out_bounds[4]
);

// Batch cubic Bezier evaluation at `count` parameter values `ts[0..count]`
// using the exact cubic Bernstein polynomial with no FMA contraction:
//   u = 1.0 - t
//   B(t) = (((u*u*u)*p0 + (3*u*u*t)*p1) + (3*u*t*t)*p2) + (t*t*t)*p3
void futureox_cpp_simd_eval_cubic_batch_f64(
    const double p0[2],
    const double p1[2],
    const double p2[2],
    const double p3[2],
    const double* ts,
    double* out_xy,
    size_t count
);

// Batch `premultiplied_srgb8`: converts `pixel_count` straight RGBA8 pixels
// into premultiplied RGBA32F pixels matching `image_color::premultiplied_srgb8`
// bit-for-bit across all 65,536 (channel, alpha) pairs.
void futureox_cpp_simd_premultiplied_srgb8_batch(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
);

// Batch `SdrStorage::pixel` fast lane for opaque linear RGBA32F pixels
// (`alpha == 1.0f` and finite RGB). Writes exact `code / 255.0f` results for
// every opaque finite pixel (preserving `-0.0` verbatim) and marks translucent
// or NaN pixels in `fallback_flags[i] = 1` (caller-zeroed). Returns the number
// of flagged pixels requiring scalar `SdrStorage::pixel`.
size_t futureox_cpp_simd_sdr_storage_encode_f32x4(
    const float* src_f32x4,
    float* dst_f32x4,
    size_t pixel_count,
    const float thresholds[255],
    const uint8_t coarse[4096],
    uint8_t* fallback_flags
);

// Cache-blocked SIMD transpose gather of `cols` RGBA columns starting at
// `base_col` from row-major `src_rgba` (`src_stride_px` pixels per row,
// `height` rows) into column-major `dst_col_major` (`cols * height` RGBA pixels).
void futureox_cpp_simd_transpose_gather_rgba_f32x4(
    const float* src_rgba,
    size_t src_stride_px,
    size_t base_col,
    size_t cols,
    size_t height,
    float* dst_col_major
);

// Cache-blocked SIMD transpose scatter of `cols` column-major RGBA columns back
// into row-major `dst_rgba` starting at `base_col`.
void futureox_cpp_simd_transpose_scatter_rgba_f32x4(
    const float* src_col_major,
    size_t cols,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px,
    size_t base_col
);

// Cache-blocked 4x4/8x8 SIMD transpose gather of the alpha channel (`[3]`) of
// `cols` columns from row-major RGBA `src_rgba` into column-major `dst_alpha`.
void futureox_cpp_simd_transpose_gather_alpha_f32(
    const float* src_rgba,
    size_t src_stride_px,
    size_t base_col,
    size_t cols,
    size_t height,
    float* dst_alpha
);

// Cache-blocked 4x4/8x8 SIMD transpose scatter of `cols` column-major alpha
// columns back into the alpha channel (`[3]`) of row-major RGBA `dst_rgba`,
// leaving RGB channels bit-identical.
void futureox_cpp_simd_transpose_scatter_alpha_f32(
    const float* src_alpha,
    size_t cols,
    size_t height,
    float* dst_rgba,
    size_t dst_stride_px,
    size_t base_col
);

// Row-pointer-array variants for disjoint parallel column bands (`&[&[Pixel]]` /
// `&mut [&mut [Pixel]]`) with strict per-row pointer provenance. Each `rows[y]`
// points to pixel `0` of that row's band (already offset by `base_col`).
void futureox_cpp_simd_transpose_gather_rows_rgba_f32x4(
    const float* const* rows,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* dst_col_major
);
void futureox_cpp_simd_transpose_scatter_rows_rgba_f32x4(
    const float* src_col_major,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* const* rows
);
void futureox_cpp_simd_transpose_gather_rows_alpha_f32(
    const float* const* rows,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* dst_alpha
);
void futureox_cpp_simd_transpose_scatter_rows_alpha_f32(
    const float* src_alpha,
    size_t cols,
    size_t row_count,
    size_t col_stride_px,
    float* const* rows
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_VECTOR_COLOR_SIMD_HPP
