// Multi-architecture C++17 SIMD & AArch64 assembly kernels for:
// 1. Exact binary64 separable box-blur exponent screening and line filtering
//    (`box_line.rs`), preserving 0-ULP IEEE-754 parity with the scalar Rust
//    reference across NEON/AArch64 asm, x86_64 AVX2/AVX/SSE4.1/SSE2, and
//    portable C++17 scalar fallbacks.
// 2. Hardware IEEE-754 float32 <-> float16 conversion (AArch64 `fcvtn`/`fcvtl`
//    assembly and x86_64 runtime F16C `vcvtps2ph`/`vcvtph2ps`, with exact NaN
//    and rounding-mode guards matching `half::f16::from_f32_const`/`to_f32_const`
//    bit-for-bit across all 65,536 f16 values and all f32 edge/NaN patterns).
// 3. Masked solid-color Normal Source-Over and opaque-span shading
//    (`painter/solid.rs`), matching `Pixel::over_normal(color.opacity(alpha))`
//    to 0 ULP with no FMA contraction.
//
// Alignment contract:
// - `float*` / `uint16_t*` buffers promise only natural element alignment
//   (4 bytes for `float`, 2 bytes for `uint16_t`). All SIMD loads/stores are
//   unaligned-safe.
#ifndef FUTUREOX_SCANLINE_SIMD_HPP
#define FUTUREOX_SCANLINE_SIMD_HPP

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Exact exponent-span eligibility check matching `box_line::exact_line_by_exponents`.
// Returns 1 when every sample in `samples[0..count]` is non-negative normal <= 1
// (or +0.0) and the maximum exponent span plus `window` headroom stays <= 52 bits,
// or 0 otherwise.
int32_t futureox_cpp_simd_exact_line_by_exponents(
    const float* samples,
    size_t count,
    int32_t window
);

// Exact binary64 sliding-window box filter for an RGBA (`[f32; 4]`) scanline
// already certified by `futureox_cpp_simd_exact_line_by_exponents`.
// `src` and `dst` each hold `len * 4` floats (non-overlapping).
void futureox_cpp_simd_box_blur_exact_rgba_f32x4(
    const float* src_f32x4,
    float* dst_f32x4,
    size_t len,
    size_t radius,
    int clamp_edges
);

// Exact binary64 sliding-window box filter for a 1-channel (`f32`) scanline
// already certified by `futureox_cpp_simd_exact_line_by_exponents`.
// `src` and `dst` each hold `len` floats (non-overlapping).
void futureox_cpp_simd_box_blur_exact_alpha_f32(
    const float* src_f32,
    float* dst_f32,
    size_t len,
    size_t radius,
    int clamp_edges
);

// Bit-exact f32 -> f16 slice conversion matching `half::f16::from_f32_const`.
void futureox_cpp_simd_f32_to_f16(
    const float* src,
    uint16_t* dst,
    size_t count
);

// Bit-exact f16 -> f32 slice conversion matching `half::f16::to_f32_const`.
void futureox_cpp_simd_f16_to_f32(
    const uint16_t* src,
    float* dst,
    size_t count
);

// Masked solid-color Normal Source-Over row shader matching
// `painter::solid::shade_normal_row` to 0 ULP (no FMA contraction).
// Returns the exact count of pixels where `!(masks[i] <= 0.0f)`.
size_t futureox_cpp_simd_shade_solid_normal_masked_f32x4(
    float* dst_f32x4,
    const float* masks_f32,
    size_t pixel_count,
    const float color_f32x4[4]
);

// Masked opaque-solid Normal row shader matching `painter::solid::fill_opaque_row`:
// `coverage <= 0.0f` skips, `coverage == 1.0f` stores `color` directly, and all
// other coverages blend with exact `dst.over_normal(color.opacity(coverage))`.
// Returns the exact count of shaded pixels (`!(masks[i] <= 0.0f)`).
size_t futureox_cpp_simd_fill_opaque_solid_masked_f32x4(
    float* dst_f32x4,
    const float* masks_f32,
    size_t pixel_count,
    const float color_f32x4[4]
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_SCANLINE_SIMD_HPP
