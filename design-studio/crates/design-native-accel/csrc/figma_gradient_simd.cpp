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
#if defined(__aarch64__) || defined(_M_ARM64)
    const float32x4_t half = vdupq_n_f32(0.5f);
    const float32x4_t one = vdupq_n_f32(1.0f);
    const float32x4_t zero = vdupq_n_f32(0.0f);
    const uint32x4_t exponent_mask = vdupq_n_u32(0x7F800000u);
    for (size_t row = 0u; row < height; ++row) {
        const float v = v_values[row];
        const float32x4_t v4 = vdupq_n_f32(v);
        const float* row_table = table + static_cast<size_t>(y_phases[row]) * table_side;
        float* dst = out_f32x4 + row * width * 4u;
        auto emit = [&](size_t col, float32x4_t t) -> bool {
            const float n0 = row_table[x_phases[col]];
            const float n1 = row_table[x_phases[col + 1u]];
            const float n2 = row_table[x_phases[col + 2u]];
            const float n3 = row_table[x_phases[col + 3u]];
            float32x4_t noise = vdupq_n_f32(n0);
            noise = vsetq_lane_f32(n1, noise, 1);
            noise = vsetq_lane_f32(n2, noise, 2);
            noise = vsetq_lane_f32(n3, noise, 3);
            const uint32x4_t t_bits = vreinterpretq_u32_f32(t);
            const uint32x4_t n_bits = vreinterpretq_u32_f32(noise);
            const uint32x4_t bad = vorrq_u32(
                vceqq_u32(vandq_u32(t_bits, exponent_mask), exponent_mask),
                vceqq_u32(vandq_u32(n_bits, exponent_mask), exponent_mask));
            if (vmaxvq_u32(bad) != 0u) {
                return false;
            }
            const float32x4x4_t lanes = {t, noise, zero, zero};
            vst4q_f32(dst + col * 4u, lanes);
            return true;
        };
        size_t col = 0u;
        switch (direction) {
            case 0u:
                for (; col + 4u <= width; col += 4u) {
                    if (!emit(col, vld1q_f32(u_values + col))) return 1;
                }
                break;
            case 1u:
                for (; col + 4u <= width; col += 4u) {
                    const float32x4_t t = vmulq_f32(vaddq_f32(vld1q_f32(u_values + col), v4), half);
                    if (!emit(col, t)) return 1;
                }
                break;
            case 2u:
                for (; col + 4u <= width; col += 4u) {
                    if (!emit(col, v4)) return 1;
                }
                break;
            case 3u:
                for (; col + 4u <= width; col += 4u) {
                    const float32x4_t u = vld1q_f32(u_values + col);
                    const float32x4_t t = vmulq_f32(vaddq_f32(vsubq_f32(one, u), v4), half);
                    if (!emit(col, t)) return 1;
                }
                break;
            case 4u:
                for (; col + 4u <= width; col += 4u) {
                    const float32x4_t t = vsubq_f32(one, vld1q_f32(u_values + col));
                    if (!emit(col, t)) return 1;
                }
                break;
            case 5u:
                for (; col + 4u <= width; col += 4u) {
                    const float32x4_t u = vld1q_f32(u_values + col);
                    const float32x4_t t = vmulq_f32(
                        vaddq_f32(vsubq_f32(one, u), vsubq_f32(one, v4)), half);
                    if (!emit(col, t)) return 1;
                }
                break;
            case 6u: {
                const float32x4_t t = vsubq_f32(one, v4);
                for (; col + 4u <= width; col += 4u) {
                    if (!emit(col, t)) return 1;
                }
                break;
            }
            default:
                for (; col + 4u <= width; col += 4u) {
                    const float32x4_t u = vld1q_f32(u_values + col);
                    const float32x4_t t = vmulq_f32(vaddq_f32(u, vsubq_f32(one, v4)), half);
                    if (!emit(col, t)) return 1;
                }
                break;
        }
        for (; col < width; ++col) {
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
#else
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
#endif
}
