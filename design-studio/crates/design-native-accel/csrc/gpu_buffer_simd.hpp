#ifndef FUTUREOX_GPU_BUFFER_SIMD_HPP
#define FUTUREOX_GPU_BUFFER_SIMD_HPP

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Alignment contract: byte buffers may be 1-byte aligned, and `float`/`uint32_t`
// word buffers are naturally 4-byte aligned (Rust slice guarantees). SIMD loops
// use unaligned-safe loads/stores, so callers never need 16/32-byte alignment.
//
// Find the minimal 4-byte-aligned dirty byte range `[out_start, out_end)` within
// `new_buf[0..new_len]` that differs from `old_buf[0..old_len]`, matching
// `design_gpu::device::resident_upload_span` bit-for-bit.
// Returns 1 when a non-empty dirty span exists (`*out_start < *out_end`), or 0 when
// `new_buf` is already an exact prefix of `old_buf`.
int futureox_simd_diff_span_4b(
    const uint8_t* old_buf,
    size_t old_len,
    const uint8_t* new_buf,
    size_t new_len,
    size_t* out_start,
    size_t* out_end
);

// Find the minimal dirty 32-bit word range `[out_first, out_end)` comparing the
// resident IEEE-754 bit mirror `mirror[0..mirror_len]` against `next[0..next_len]`.
// Returns 1 when `*out_first < *out_end`, or 0 when all `next` words match `mirror`.
int futureox_simd_diff_f32_words(
    const uint32_t* mirror,
    size_t mirror_len,
    const float* next,
    size_t next_len,
    size_t* out_first,
    size_t* out_end
);

// Exact 0-ULP IEEE-754 `float(src[i]) / 255.0f` conversion across `count` lanes.
void futureox_simd_unorm8_to_f32(const uint8_t* src, float* dst, size_t count);

// Copy `rows` strided rows (`row_bytes` valid bytes per `src_stride` padded row)
// into a dense contiguous `dst` buffer (`rows * row_bytes` bytes).
void futureox_simd_pack_strided_rows(
    const uint8_t* src,
    size_t src_stride,
    size_t row_bytes,
    size_t rows,
    uint8_t* dst
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_GPU_BUFFER_SIMD_HPP
