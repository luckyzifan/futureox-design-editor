// Hardware Morton Z-Order (`BMI2 _pdep_u64` / branchless 64-bit interleave) and
// multi-architecture SoA AABB intersection SIMD kernels (`AVX2` 8-way, `SSE2`
// 4-way, ARM64 `NEON` 4-way) for Futureox Design (`futureox-design-native-accel`).
#ifndef FUTUREOX_SPATIAL_SIMD_HPP
#define FUTUREOX_SPATIAL_SIMD_HPP

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Alignment contract: input columns and output index/word buffers follow their
// natural Rust element alignment (4 bytes for `uint32_t`/`float`, 8 bytes for
// `uint64_t`). SIMD paths use unaligned-safe loads/stores and impose no
// 16/32-byte alignment precondition on callers.
//
// Batch-encode `count` 32-bit `(xs[i], ys[i])` grid coordinates into 64-bit
// Z-order Morton codes (`x` in even bits `0, 2, 4, ...`, `y` in odd bits
// `1, 3, 5, ...`). Dispatches to x86_64 `BMI2` `_pdep_u64` when supported at
// runtime and matches the portable branchless 64-bit shift interleave bit-for-bit.
void futureox_cpp_morton_encode_2d_batch(
    const uint32_t* xs,
    const uint32_t* ys,
    uint64_t* out_codes,
    size_t count
);

// Test `count` contiguous SoA AABBs `(min_x[i], min_y[i], max_x[i], max_y[i])`
// against closed query box `[q_min_x, q_min_y, q_max_x, q_max_y]`, writing all
// surviving indices `0..count` in ascending order into `out_indices`.
//
// Conservative exactness contract (`AGENTS.md` Rule 1):
// Uses IEEE-754 ordered disjointness `!(max_x < q_min_x || min_x > q_max_x ||
// max_y < q_min_y || min_y > q_max_y)`, so boundary-touching boxes and `NaN`
// (unknown optical support) bounds are NEVER falsely culled.
size_t futureox_cpp_simd_aabb_intersect_soa(
    const float* min_x,
    const float* min_y,
    const float* max_x,
    const float* max_y,
    size_t count,
    float q_min_x,
    float q_min_y,
    float q_max_x,
    float q_max_y,
    uint32_t* out_indices
);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_SPATIAL_SIMD_HPP
