// Multi-architecture C++17 SIMD pixel, compositing, and color-matrix kernels
// for Futureox Design (`futureox-design-native-accel`).
//
// Strict rendering exactness contract (AGENTS.md Rule 1):
// - Every operation uses exact IEEE-754 single-precision operations without
//   FMA contraction or approximate reciprocal instructions (`vrecpeq_f32` /
//   `_mm_rcp_ps` are forbidden), matching the pure-Rust reference pipeline to
//   0 ULP / 0 byte difference across ARM64 NEON, x86_64 AVX-512/AVX2/SSE4.1/SSE2,
//   and portable C++17 scalar fallback.
// - Zero C++ standard library runtime allocations, exceptions, or RTTI.
#ifndef FUTUREOX_PIXEL_SIMD_HPP
#define FUTUREOX_PIXEL_SIMD_HPP

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Quantize premultiplied or straight float32 RGBA channels in-place to RGBA8
// grid steps: `(clamp(v, 0.0f, 1.0f) * 255.0f).round_ties_even() / 255.0f`,
// preserving NaN lanes identically to Rust `f32::clamp(0.0, 1.0)`.
void futureox_cpp_simd_quantize_rgba8_f32x4(float* rgba_f32, size_t pixel_count);

// Convert premultiplied float32 RGBA pixels (`[r*a, g*a, b*a, a]`) into
// straight RGBA8 bytes (`[r8, g8, b8, a8]`), matching `Pixel::straight_rgba8`
// bit-for-bit across opaque, transparent, translucent, out-of-range, and NaN
// inputs.
void futureox_cpp_simd_premul_f32_to_rgba8(
    const float* src_f32x4,
    uint8_t* dst_rgba8,
    size_t pixel_count
);

// Convert straight RGBA8 bytes (`[r8, g8, b8, a8]`) into premultiplied float32
// RGBA pixels (`[(r8/255)*a, (g8/255)*a, (b8/255)*a, a]` where `a = a8/255`).
void futureox_cpp_simd_rgba8_to_premul_f32(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
);

// Premultiplied Porter-Duff Source-Over scanline (`BlendMode::Normal`,
// `opacity == 1.0f`), matching `blend::over_mode(..., BlendMode::Normal)`
// bit-for-bit including `src.a <= 0`, `dst.a <= 0`, and `src.a == 1` fast
// lanes.
void futureox_cpp_simd_composite_over_normal_f32x4(
    float* dst_f32x4,
    const float* src_f32x4,
    size_t pixel_count
);

// Premultiplied Porter-Duff Source-Over scanline with uniform layer `opacity`
// (`over_mode(*dst, src.opacity(opacity), BlendMode::Normal)`), matching scalar
// Rust to 0 ULP across all alpha and extended-range regimes.
void futureox_cpp_simd_composite_over_normal_opacity_f32x4(
    float* dst_f32x4,
    const float* src_f32x4,
    size_t pixel_count,
    float opacity
);

// Premultiplied Porter-Duff Source-Over scanline with per-pixel `masks_f32[i]`
// multiplied by `opacity` (`over_mode(*dst, src.opacity(opacity * masks[i]), BlendMode::Normal)`),
// matching scalar Rust to 0 ULP.
void futureox_cpp_simd_composite_over_normal_masked_f32x4(
    float* dst_f32x4,
    const float* src_f32x4,
    const float* masks_f32,
    size_t pixel_count,
    float opacity
);

// Multiply all 4 channels of `pixel_count` float32 RGBA pixels by `factor`.
void futureox_cpp_simd_scale_f32x4(
    float* pixels_f32x4,
    size_t pixel_count,
    float factor
);

// Apply a row-major 3x3 color-space matrix `m[9]` to RGB channels of
// `pixel_count` float32 RGBA pixels in-place while leaving alpha bit-identical:
// `r' = (m[0]*r + m[1]*g) + m[2]*b`, matching left-to-right IEEE-754 addition
// with no FMA contraction. Processes 4 pixels/iteration on NEON, 2 pixels on
// AVX2, and 4 pixels on AVX-512 (runtime CPU-feature dispatch); tails and
// scalar fallbacks use the exact per-pixel IEEE-754 sequence.
void futureox_cpp_simd_color_matrix_3x3_f32x4(
    float* pixels_f32x4,
    size_t pixel_count,
    const float m[9]
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_PIXEL_SIMD_HPP
