// Multi-architecture C11 SIMD kernels for surface alpha finiteness scanning,
// linear shadow alpha tinting, JPEG 8x8 RGB24 flat-block detection/fill, and
// exact binary64 8x8 separable DCT-II + quantization + zigzag encoding.
//
// Strict exactness & safety contract (AGENTS.md Rules 2 & 4):
// - Compiled with `-ffp-contract=off` / `/fp:precise` on every target so
//   floating-point operation order matches the pure-Rust reference bit-for-bit
//   (0 ULP / 0 byte difference).
// - Zero heap allocations; float buffers require natural 4-byte (`f32`) or
//   8-byte (`f64`) alignment and byte buffers require 1-byte alignment.
// - All SIMD loads/stores are unaligned-safe and respect C11 strict aliasing.
#ifndef FUTUREOX_SURFACE_OPS_SIMD_H
#define FUTUREOX_SURFACE_OPS_SIMD_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Return `1` iff every pixel's alpha channel (`rgba_f32x4[i * 4 + 3]`) is
// finite (neither NaN nor +/-Inf), or `0` on the first non-finite alpha.
int futureox_simd_surface_alpha_all_finite_f32x4(
    const float* rgba_f32x4,
    size_t pixel_count
);

// Evaluate `dst[i] = paint * ((a == 0.0f) ? +0.0f : a)` for `i in 0..pixel_count`
// where `a = src_alpha_rgba[i * 4 + 3]`. Preserves `-0.0f` canonicalization on
// `a` and negative-zero sign on negative extended-range `paint` channels when
// multiplied by `+0.0f`.
void futureox_simd_shadow_alpha_tint_row_f32x4(
    const float* src_alpha_rgba,
    float* dst_rgba,
    size_t pixel_count,
    const float paint[4]
);

// Return `1` iff every pixel in a `rows x cols` RGB24 block starting at
// `block_rgb` (with row stride `stride_bytes >= cols * 3`) equals the top-left
// pixel `(block_rgb[0], block_rgb[1], block_rgb[2])`, or `0` otherwise.
// Returns `0` fail-closed on invalid/empty dimensions or NULL pointer.
int futureox_simd_rgb24_block_is_flat(
    const uint8_t* block_rgb,
    size_t stride_bytes,
    size_t rows,
    size_t cols
);

// Fill a `rows x cols` RGB24 block starting at `block_rgb` (row stride
// `stride_bytes >= cols * 3`) with the 3-byte pixel `rgb[0..3]`.
void futureox_simd_rgb24_fill_block(
    uint8_t* block_rgb,
    size_t stride_bytes,
    size_t rows,
    size_t cols,
    const uint8_t rgb[3]
);

// Exact binary64 8x8 separable orthonormal DCT-II + quantization + zigzag
// order, matching `design_formats::jpeg::encode_progressive_jpeg`'s
// `dct_quantize` bit-for-bit:
//   tmp[r*8 + u]    = sum_{x=0..8} block[r*8 + x] * cos_tab[u*8 + x]
//   coeff[v*8 + u]  = round_ties_away(sum_{y=0..8} tmp[y*8 + u] * cos_tab[v*8 + y] / q[v*8 + u])
//                     clamped to [-1023, 1023]
//   out_zz[i]       = coeff[ZIGZAG[i]]
//
// `cos_tab_t` is the pre-transposed basis (`cos_tab_t[x*8 + u] == cos_tab[u*8 + x]`),
// computed once per image so the hot block loop performs zero per-block transpose.
// On AArch64 macOS/iOS/Linux/Android the call dispatches to the hand-written
// `aarch64_dct_kernels.S` leaf kernel; C11 NEON / AVX / SSE2 / scalar paths
// remain the portable fallback and differential oracle.
void futureox_simd_dct8x8_quantize_zigzag_f64(
    const double block[64],
    const double cos_tab[64],
    const double cos_tab_t[64],
    const uint8_t quant[64],
    int16_t out_zz[64]
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_SURFACE_OPS_SIMD_H
