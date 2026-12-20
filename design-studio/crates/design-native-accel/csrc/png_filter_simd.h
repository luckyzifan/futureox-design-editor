// Multi-architecture C11 SIMD PNG row unfilter (RFC 2083 / PDF Predictor 10-15)
// and IEEE-754 unit-exponent scan kernels for `futureox-design-native-accel`.
//
// Alignment & aliasing contract:
// - Byte buffers (`src`, `dst`) require only 1-byte alignment; `const float*`
//   buffers require natural 4-byte alignment and are loaded through `uint8_t*`
//   or unaligned vector loads to respect C11 strict aliasing and UBSan.
// - Zero heap allocations; all bounds are checked before reading or writing.
#ifndef FUTUREOX_PNG_FILTER_SIMD_H
#define FUTUREOX_PNG_FILTER_SIMD_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Undo PNG row filters (`0=None, 1=Sub, 2=Up, 3=Average, 4=Paeth`) across all
// rows in `src` (each row is `1 + row_bytes` bytes: `[filter_byte, payload...]`)
// into `dst` (each row is `row_bytes` bytes).
//
// Preconditions validated fail-closed:
// - `row_bytes > 0`, `bpp > 0`, `src_len > 0`, `src_len % (row_bytes + 1) == 0`,
//   and `dst_len == (src_len / (row_bytes + 1)) * row_bytes`.
// - Every filter byte must be in `0..=4`.
//
// Returns `0` on success, or `-1` on invalid arguments or an unsupported filter
// byte (`> 4`).
int futureox_simd_png_unfilter_rows(
    const uint8_t* src,
    size_t src_len,
    size_t row_bytes,
    size_t bpp,
    uint8_t* dst,
    size_t dst_len
);

// Scan `count` IEEE-754 single-precision floats as raw unsigned 32-bit words to
// check whether every sample lies in `[+0.0, 1.0]` (`bits <= 0x3F800000u`),
// outputting the maximum raw word (`*out_max_bits`, 0 when empty) and the
// minimum non-zero raw word (`*out_min_nonzero_bits`, `0xFFFFFFFFu` when every
// sample is `+0.0`).
//
// Returns `1` iff every sample satisfies `bits <= 0x3F800000u` (no negative
// values including `-0.0`, no values > 1.0, no Inf/NaN), or `0` on early exit.
int futureox_simd_f32_unit_exponent_bounds(
    const float* data,
    size_t count,
    uint32_t* out_max_bits,
    uint32_t* out_min_nonzero_bits
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_PNG_FILTER_SIMD_H
