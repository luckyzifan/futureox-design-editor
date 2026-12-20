// Multi-architecture C++17 SIMD + AArch64 assembly kernels for exact certified
// binary64 4-channel RGBA bilinear interpolation and fused surface tint-atop
// (with optional exact RGBA8 round-ties-even quantization).
//
// Strict rendering exactness contract (AGENTS.md Rule 2):
// - Compiled with `-ffp-contract=off` / `/fp:precise`: zero FMA contraction.
// - Certified bilinear interpolation accepts a channel ONLY when the binary64
//   interval `[approx - 128*DBL_EPSILON*max_abs, approx + 128*DBL_EPSILON*max_abs]`
//   rounds both endpoints to the identical IEEE-754 binary32 bit pattern,
//   guaranteeing 0-ULP agreement with the exact 19-limb rational accumulator.
// - Fused surface tint matches `Pixel::tint_atop` (+ optional `rgba8_quantized`)
//   bit-for-bit across `-0.0`, `+0.0`, NaN, +/-Inf, and extended-range pixels.
// - Zero heap allocations, exceptions, or RTTI; all float loads/stores are
//   unaligned-safe for natural 4-byte `Pixel` alignment.
#ifndef FUTUREOX_BILINEAR_TINT_SIMD_HPP
#define FUTUREOX_BILINEAR_TINT_SIMD_HPP

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Mode codes for `futureox_cpp_simd_apply_tint_f32x4`.
#define FUTUREOX_TINT_MODE_NORMAL 0u
#define FUTUREOX_TINT_MODE_PLUS_LIGHTER 1u

// Evaluate exact certified 4-channel RGBA bilinear interpolation of the four
// corner texels `(p0, p1, p2, p3)` at fractions `(u, v)`.
//
// Returns a 4-bit `certified_mask` (`bit c` set iff channel `c` is certified
// 0-ULP exact and written into `out_rgba[c]`). Uncertified lanes (non-finite
// inputs, out-of-range `(u, v)`, or rounding-tie/cancellation intervals) have
// their bit cleared so the caller invokes the exact 19-limb fallback for ONLY
// those lanes.
uint32_t futureox_cpp_simd_bilinear_certified_rgba_f32(
    const float p0[4],
    const float p1[4],
    const float p2[4],
    const float p3[4],
    float u,
    float v,
    float out_rgba[4]
);

// Batch-sample one interior scanline of RGBA32F bilinear pixels from a source
// surface of size `src_width x src_height` at fixed integer row `iy` (with
// `0 <= iy && iy + 1 < src_height`) and vertical fraction `v`, using per-pixel
// horizontal base indices `ix_buf[i]` and fractions `u_buf[i]`.
//
// Each pixel whose 2x2 footprint lies strictly inside the surface and whose
// 4 channels all certify 0-ULP exactness has its interpolated RGBA scaled by
// `opacity` written to `dst_rgba[i*4 .. i*4+4]` and `retry_flags[i] = 0`.
// Any boundary, non-finite, or uncertified pixel is left for the exact scalar
// fallback with `retry_flags[i] = 1`.
//
// Returns the total count of pixels flagged for exact scalar fallback.
size_t futureox_cpp_simd_bilinear_row_certified_f32x4(
    const float* src_rgba,
    size_t src_width,
    size_t src_height,
    int32_t iy,
    float v,
    const int32_t* ix_buf,
    const float* u_buf,
    size_t count,
    float opacity,
    float* dst_rgba,
    uint8_t* retry_flags
);

// Apply uniform `tint[4]` atop every pixel with `p.a > 0.0f` in-place using
// `mode` (`FUTUREOX_TINT_MODE_NORMAL` or `FUTUREOX_TINT_MODE_PLUS_LIGHTER`),
// optionally fusing `Pixel::rgba8_quantized` in the same pass when
// `quantize_rgba8 != 0`.
//
// Pixels with `!(p.a > 0.0f)` (including `0.0`, `-0.0`, negative, and NaN)
// are left untouched bit-for-bit. Returns `1` if handled, or `0` for an
// unsupported mode code (leaving `pixels_f32x4` untouched).
int futureox_cpp_simd_apply_tint_f32x4(
    float* pixels_f32x4,
    size_t pixel_count,
    const float tint[4],
    uint32_t mode,
    int quantize_rgba8
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_BILINEAR_TINT_SIMD_HPP
