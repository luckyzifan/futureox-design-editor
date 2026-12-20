// Exact 2x2 box mipmap downsampling for tightly packed premultiplied RGBA f32
// surfaces. Byte-domain and linear-domain reductions keep the frozen scalar
// summation order, ties-to-even rounding and NaN/infinity behavior.
#ifndef FUTUREOX_IMAGE_MIPMAP_SIMD_HPP
#define FUTUREOX_IMAGE_MIPMAP_SIMD_HPP

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Source has src_w * src_h RGBA f32 pixels in row-major order with stride
// src_w; destination has ceil(src_w / 2) * ceil(src_h / 2) pixels. Returns 1
// after writing every destination pixel, or 0 without writing if pointers or
// dimensions are invalid.
int futureox_cpp_simd_mipmap_byte_tight(
    const float* src_f32x4,
    uint32_t src_w,
    uint32_t src_h,
    float* dst_f32x4
);

int futureox_cpp_simd_mipmap_linear_tight(
    const float* src_f32x4,
    uint32_t src_w,
    uint32_t src_h,
    float* dst_f32x4
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_IMAGE_MIPMAP_SIMD_HPP
