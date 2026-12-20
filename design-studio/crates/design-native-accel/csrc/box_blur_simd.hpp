// Multi-architecture C++17 SIMD exact binary64 RGBA sliding box blur and
// exact premultiplied sRGB8 -> RGBA32F batch kernels for
// `futureox-design-native-accel`.
//
// Strict rendering exactness contract (AGENTS.md Rule 2):
// - Compiled with `-ffp-contract=off` / `/fp:precise`: zero FMA contraction
//   outside explicitly proven compensated-multiply identities, matching the
//   pure-Rust reference loops to 0 ULP across ARM64 NEON/ASM, x86_64 AVX2/SSE2,
//   and portable scalar fallback.
// - Zero heap allocations, exceptions, or RTTI.
// - Alignment contract: `f32x4` pointers require only natural 4-byte alignment
//   and `rgba8` pointers require only 1-byte alignment; all SIMD loads/stores
//   are unaligned-safe.
#ifndef FUTUREOX_BOX_BLUR_SIMD_HPP
#define FUTUREOX_BOX_BLUR_SIMD_HPP

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Exact 4-channel RGBA binary64 sliding box blur on one scanline, matching
// `design_kernel::effects::box_line::filter_exact_edge_line::<CLAMP_EDGES, 4>`
// bit-for-bit across left-edge, interior, and right-edge phases.
//
// `src_f32x4` and `dst_f32x4` must be disjoint buffers of `len * 4` floats.
void futureox_cpp_simd_box_blur_exact_rgba_f32(
    const float* src_f32x4,
    float* dst_f32x4,
    size_t len,
    size_t radius,
    int clamp_edges
);

// Convert `pixel_count` straight RGBA8 bytes `[r, g, b, a]` into premultiplied
// RGBA8-quantized float32 pixels, matching `design_color::image_color::premultiplied_srgb8`
// bit-for-bit for all 65,536 `(channel, alpha)` pairs:
//   `pm = (u16(c) * u16(a) + 127) / 255`
//   `out = [f32(r_pm)/255, f32(g_pm)/255, f32(b_pm)/255, f32(a)/255]`.
void futureox_cpp_simd_premultiplied_srgb8_to_f32(
    const uint8_t* src_rgba8,
    float* dst_f32x4,
    size_t pixel_count
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_BOX_BLUR_SIMD_HPP
