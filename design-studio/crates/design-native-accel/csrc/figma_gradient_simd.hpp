// Dense measured-linear-gradient parameter field writer for
// `futureox-design-native-accel` (`figma_gradient_simd.cpp`).
//
// The Rust caller precomputes column/row f32 gradient parameters and dither
// phase indices; this C++ leaf writes the interleaved `[t, noise, 0, 0]`
// field with the exact same binary32 operation order and no nonfinite
// parameter acceptance. It performs no allocations, exceptions, or RTTI.
#ifndef FUTUREOX_FIGMA_GRADIENT_SIMD_HPP
#define FUTUREOX_FIGMA_GRADIENT_SIMD_HPP

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Returns 0 on success and 1 when any written parameter is nonfinite.
// `u_values` has `width` entries, `v_values`/`y_phases` have `height`
// entries, `x_phases` has `width` entries, and `table` has at least
// `table_side * table_side` finite entries. `direction` is 0..=7.
int futureox_cpp_simd_figma_gradient_dense_field(
    float* out_f32x4,
    size_t width,
    size_t height,
    uint32_t direction,
    const float* u_values,
    const float* v_values,
    const uint32_t* x_phases,
    const uint32_t* y_phases,
    const float* table,
    size_t table_side
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_FIGMA_GRADIENT_SIMD_HPP
