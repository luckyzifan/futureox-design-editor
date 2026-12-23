#if defined(__clang__)
#pragma clang fp contract(off)
#endif

#include "figma_gradient_simd.hpp"

#include <stddef.h>
#include <stdint.h>
#include <string.h>

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#endif

namespace {

inline bool f32_nonfinite(float value) noexcept {
    uint32_t bits = 0u;
    memcpy(&bits, &value, sizeof(bits));
    return (bits & 0x7F800000u) == 0x7F800000u;
}

inline float gradient_t(uint32_t direction, float u, float v) noexcept {
    const float one = 1.0f;
    const float half = 0.5f;
    switch (direction) {
        case 0u:
            return u;
        case 1u:
            return (u + v) * half;
        case 2u:
            return v;
        case 3u:
            return ((one - u) + v) * half;
        case 4u:
            return one - u;
        case 5u:
            return ((one - u) + (one - v)) * half;
        case 6u:
            return one - v;
        default:
            return (u + (one - v)) * half;
    }
}

} // namespace

extern "C" int futureox_cpp_simd_figma_gradient_dense_field(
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
) {
    if (width == 0u || height == 0u) {
        return 0;
    }
    for (size_t row = 0u; row < height; ++row) {
        const float v = v_values[row];
        const float* row_table = table + static_cast<size_t>(y_phases[row]) * table_side;
        float* dst = out_f32x4 + row * width * 4u;
        for (size_t col = 0u; col < width; ++col) {
            const float t = gradient_t(direction, u_values[col], v);
            const float noise = row_table[x_phases[col]];
            if (f32_nonfinite(t) || f32_nonfinite(noise)) {
                return 1;
            }
            dst[col * 4u] = t;
            dst[col * 4u + 1u] = noise;
            dst[col * 4u + 2u] = 0.0f;
            dst[col * 4u + 3u] = 0.0f;
        }
    }
    return 0;
}
