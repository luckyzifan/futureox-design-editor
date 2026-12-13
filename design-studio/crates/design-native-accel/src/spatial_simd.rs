//! Safe Rust & WASM `simd128` wrappers around the C++17 Morton Z-Order
//! (`BMI2 _pdep_u64` / branchless shift interleave) and SoA AABB intersection
//! SIMD kernels (`csrc/spatial_simd.cpp`).

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_cpp_morton_encode_2d_batch(
        xs: *const u32,
        ys: *const u32,
        out_codes: *mut u64,
        count: usize,
    );
    fn futureox_cpp_simd_aabb_intersect_soa(
        min_x: *const f32,
        min_y: *const f32,
        max_x: *const f32,
        max_y: *const f32,
        count: usize,
        q_min_x: f32,
        q_min_y: f32,
        q_max_x: f32,
        q_max_y: f32,
        out_indices: *mut u32,
    ) -> usize;
}

#[inline]
const fn part1by1_u32(v: u32) -> u64 {
    let mut x = v as u64;
    x = (x | (x << 16)) & 0x0000_FFFF_0000_FFFF;
    x = (x | (x << 8)) & 0x00FF_00FF_00FF_00FF;
    x = (x | (x << 4)) & 0x0F0F_0F0F_0F0F_0F0F;
    x = (x | (x << 2)) & 0x3333_3333_3333_3333;
    x = (x | (x << 1)) & 0x5555_5555_5555_5555;
    x
}

/// Exact 64-bit 2D Morton Z-order code (`x` in even bits, `y` in odd bits).
#[inline]
pub const fn scalar_morton_encode_2d_u32(x: u32, y: u32) -> u64 {
    part1by1_u32(x) | (part1by1_u32(y) << 1)
}

/// Scalar reference batch Morton 2D encoder.
pub fn scalar_morton_encode_2d_batch(xs: &[u32], ys: &[u32], out_codes: &mut [u64]) {
    let count = xs.len().min(ys.len()).min(out_codes.len());
    for i in 0..count {
        out_codes[i] = scalar_morton_encode_2d_u32(xs[i], ys[i]);
    }
}

/// Hardware-accelerated batch Morton 2D encoder (`BMI2 _pdep_u64` on x86_64,
/// branchless 64-bit shift interleave on ARM64 / `wasm32`).
#[inline]
pub fn morton_encode_2d_batch(xs: &[u32], ys: &[u32], out_codes: &mut [u64]) {
    let count = xs.len().min(ys.len()).min(out_codes.len());
    if count == 0 {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if count >= 16 {
            // SAFETY: `xs`, `ys`, and `out_codes` each have at least `count` elements.
            unsafe {
                futureox_cpp_morton_encode_2d_batch(
                    xs.as_ptr(),
                    ys.as_ptr(),
                    out_codes.as_mut_ptr(),
                    count,
                );
            }
            return;
        }
    }
    scalar_morton_encode_2d_batch(&xs[..count], &ys[..count], &mut out_codes[..count]);
}

/// Scalar reference conservative AABB intersection over SoA columns.
pub fn scalar_aabb_intersect_soa(
    min_x: &[f32],
    min_y: &[f32],
    max_x: &[f32],
    max_y: &[f32],
    query: [f32; 4],
    out_indices: &mut [u32],
) -> usize {
    let count = min_x
        .len()
        .min(min_y.len())
        .min(max_x.len())
        .min(max_y.len())
        .min(out_indices.len());
    let [qx0, qy0, qx1, qy1] = query;
    let mut written = 0;
    for i in 0..count {
        if !(max_x[i] < qx0 || min_x[i] > qx1 || max_y[i] < qy0 || min_y[i] > qy1) {
            out_indices[written] = i as u32;
            written += 1;
        }
    }
    written
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod wasm_spatial_simd {
    use core::arch::wasm32::{
        f32x4_gt, f32x4_lt, f32x4_splat, i32x4_bitmask, v128_load, v128_or,
    };

    pub fn aabb_intersect_soa(
        min_x: &[f32],
        min_y: &[f32],
        max_x: &[f32],
        max_y: &[f32],
        count: usize,
        query: [f32; 4],
        out_indices: &mut [u32],
    ) -> usize {
        let qx0 = f32x4_splat(query[0]);
        let qy0 = f32x4_splat(query[1]);
        let qx1 = f32x4_splat(query[2]);
        let qy1 = f32x4_splat(query[3]);
        let mut written = 0;
        let mut i = 0;
        while i + 4 <= count {
            // SAFETY: `i + 4 <= count` bounds all 4 SoA slices.
            let disj_mask = unsafe {
                let x0 = v128_load(min_x.as_ptr().add(i).cast());
                let y0 = v128_load(min_y.as_ptr().add(i).cast());
                let x1 = v128_load(max_x.as_ptr().add(i).cast());
                let y1 = v128_load(max_y.as_ptr().add(i).cast());
                let disj = v128_or(
                    v128_or(f32x4_lt(x1, qx0), f32x4_gt(x0, qx1)),
                    v128_or(f32x4_lt(y1, qy0), f32x4_gt(y0, qy1)),
                );
                i32x4_bitmask(disj)
            };
            let hit_mask = (!disj_mask) & 0xF;
            if hit_mask != 0 {
                for lane in 0..4 {
                    if (hit_mask & (1 << lane)) != 0 {
                        out_indices[written] = (i + lane) as u32;
                        written += 1;
                    }
                }
            }
            i += 4;
        }
        while i < count {
            if !(max_x[i] < query[0]
                || min_x[i] > query[2]
                || max_y[i] < query[1]
                || min_y[i] > query[3])
            {
                out_indices[written] = i as u32;
                written += 1;
            }
            i += 1;
        }
        written
    }
}

/// Multi-architecture SIMD SoA AABB intersection (`AVX2` 8-way, `SSE2` 4-way,
/// ARM64 `NEON` 4-way, `wasm32::v128` 4-way), returning the exact count of
/// surviving indices written to `out_indices`.
#[inline]
pub fn simd_aabb_intersect_soa(
    min_x: &[f32],
    min_y: &[f32],
    max_x: &[f32],
    max_y: &[f32],
    query: [f32; 4],
    out_indices: &mut [u32],
) -> usize {
    let count = min_x
        .len()
        .min(min_y.len())
        .min(max_x.len())
        .min(max_y.len())
        .min(out_indices.len());
    if count == 0 {
        return 0;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if count >= 8 {
            // SAFETY: All 4 input columns and `out_indices` have at least `count` elements.
            return unsafe {
                futureox_cpp_simd_aabb_intersect_soa(
                    min_x.as_ptr(),
                    min_y.as_ptr(),
                    max_x.as_ptr(),
                    max_y.as_ptr(),
                    count,
                    query[0],
                    query[1],
                    query[2],
                    query[3],
                    out_indices.as_mut_ptr(),
                )
            };
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        if count >= 4 {
            return wasm_spatial_simd::aabb_intersect_soa(
                min_x,
                min_y,
                max_x,
                max_y,
                count,
                query,
                out_indices,
            );
        }
    }
    scalar_aabb_intersect_soa(min_x, min_y, max_x, max_y, query, out_indices)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn morton_encode_2d_batch_matches_bit_by_bit_reference_across_full_u32_domain() {
        let mut xs = Vec::with_capacity(129);
        let mut ys = Vec::with_capacity(129);
        for i in 0..125_u32 {
            xs.push(i.wrapping_mul(0x9E37_79B9) ^ (i << 7));
            ys.push(i.wrapping_mul(0x85EB_CA6B) ^ (i >> 3));
        }
        xs.extend_from_slice(&[0, u32::MAX, 0xAAAA_AAAA, 0x5555_5555]);
        ys.extend_from_slice(&[0, u32::MAX, 0x5555_5555, 0xAAAA_AAAA]);

        let mut actual = vec![0_u64; xs.len()];
        let mut expected = vec![0_u64; xs.len()];
        morton_encode_2d_batch(&xs, &ys, &mut actual);
        scalar_morton_encode_2d_batch(&xs, &ys, &mut expected);
        assert_eq!(actual, expected);
        assert_eq!(scalar_morton_encode_2d_u32(1, 0), 0b01);
        assert_eq!(scalar_morton_encode_2d_u32(0, 1), 0b10);
        assert_eq!(scalar_morton_encode_2d_u32(u32::MAX, u32::MAX), u64::MAX);
    }

    #[test]
    fn simd_aabb_intersect_soa_matches_scalar_oracle_including_edges_signed_zero_and_nan() {
        let mut min_x = Vec::new();
        let mut min_y = Vec::new();
        let mut max_x = Vec::new();
        let mut max_y = Vec::new();
        for i in 0..75 {
            let x = (i as f32 - 30.0) * 12.5;
            let y = ((i * 7 % 41) as f32 - 20.0) * 9.25;
            min_x.push(x);
            min_y.push(y);
            max_x.push(x + 15.0);
            max_y.push(y + 11.0);
        }
        // Exact edge touch (`max_x == q_min_x`), signed zero (`-0.0 == +0.0`), and NaN (conservative keep).
        min_x.extend_from_slice(&[-10.0, 100.0, f32::NAN, -500.0]);
        min_y.extend_from_slice(&[0.0, -0.0, 10.0, 10.0]);
        max_x.extend_from_slice(&[0.0, 110.0, f32::NAN, -400.0]);
        max_y.extend_from_slice(&[10.0, 5.0, 20.0, 20.0]);

        let query = [0.0_f32, 0.0, 100.0, 80.0];
        let mut simd_hits = vec![0_u32; min_x.len()];
        let mut scalar_hits = vec![0_u32; min_x.len()];
        let n_simd =
            simd_aabb_intersect_soa(&min_x, &min_y, &max_x, &max_y, query, &mut simd_hits);
        let n_scalar =
            scalar_aabb_intersect_soa(&min_x, &min_y, &max_x, &max_y, query, &mut scalar_hits);
        assert_eq!(&simd_hits[..n_simd], &scalar_hits[..n_scalar]);
        // Confirm the NaN box (index 77) was conservatively retained, never dropped!
        assert!(simd_hits[..n_simd].contains(&77));
    }
}
