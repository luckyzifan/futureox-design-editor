//! Safe wrappers for the C++17 exact tight-surface mipmap box downsample
//! kernels (`csrc/image_mipmap_simd.cpp`). The Rust scalar path in
//! `design-color::image_mipmap` remains the reference for offset surfaces and
//! WASM; native tightly packed surfaces take these kernels only after exact
//! dimension checks.

use futureox_design_foundation::pixel::Pixel;

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_cpp_simd_mipmap_byte_tight(
        src_f32x4: *const f32,
        src_w: u32,
        src_h: u32,
        dst_f32x4: *mut f32,
    ) -> i32;
    fn futureox_cpp_simd_mipmap_linear_tight(
        src_f32x4: *const f32,
        src_w: u32,
        src_h: u32,
        dst_f32x4: *mut f32,
    ) -> i32;
}

#[inline]
fn tight_dimensions(source: &[Pixel], src_w: u32, src_h: u32, dst: &[Pixel]) -> bool {
    if src_w == 0 || src_h == 0 {
        return false;
    }
    let out_w = src_w / 2 + (src_w & 1);
    let out_h = src_h / 2 + (src_h & 1);
    usize::try_from(src_w)
        .ok()
        .and_then(|w| usize::try_from(src_h).ok().and_then(|h| w.checked_mul(h)))
        == Some(source.len())
        && usize::try_from(out_w)
            .ok()
            .and_then(|w| usize::try_from(out_h).ok().and_then(|h| w.checked_mul(h)))
            == Some(dst.len())
}

/// Byte-domain box downsample on a tightly packed surface. Returns `false`
/// when the target has no verified native kernel or dimensions do not match,
/// without touching `dst`; callers then keep the scalar Rust reduction.
#[inline]
pub fn downsample_byte_tight(source: &[Pixel], src_w: u32, src_h: u32, dst: &mut [Pixel]) -> bool {
    if !tight_dimensions(source, src_w, src_h, dst) {
        return false;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: Every slice length matches src_w * src_h and the kernel's
        // output dimensions; both pointers are valid for the kernel's writes.
        unsafe {
            futureox_cpp_simd_mipmap_byte_tight(
                source.as_ptr().cast::<f32>(),
                src_w,
                src_h,
                dst.as_mut_ptr().cast::<f32>(),
            ) != 0
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_mipmap_simd::downsample_tight(source, src_w, src_h, dst, true);
        true
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        let _ = (source, src_w, src_h, dst);
        false
    }
}

/// Linear-light box downsample on a tightly packed surface.
#[inline]
pub fn downsample_linear_tight(
    source: &[Pixel],
    src_w: u32,
    src_h: u32,
    dst: &mut [Pixel],
) -> bool {
    if !tight_dimensions(source, src_w, src_h, dst) {
        return false;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        // SAFETY: Same length and pointer contract as `downsample_byte_tight`.
        unsafe {
            futureox_cpp_simd_mipmap_linear_tight(
                source.as_ptr().cast::<f32>(),
                src_w,
                src_h,
                dst.as_mut_ptr().cast::<f32>(),
            ) != 0
        }
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        wasm_mipmap_simd::downsample_tight(source, src_w, src_h, dst, false);
        true
    }
    #[cfg(all(target_arch = "wasm32", not(target_feature = "simd128")))]
    {
        let _ = (source, src_w, src_h, dst);
        false
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod wasm_mipmap_simd {
    use core::arch::wasm32::{
        f32x4_add, f32x4_div, f32x4_gt, f32x4_lt, f32x4_mul, f32x4_nearest, f32x4_splat, v128,
        v128_bitselect, v128_load, v128_store,
    };
    use futureox_design_foundation::pixel::Pixel;

    #[inline(always)]
    fn load_sample(px: &Pixel, byte_domain: bool, zero: v128, one: v128, c255: v128) -> v128 {
        // SAFETY: `Pixel` is `#[repr(transparent)]` over `[f32; 4]`.
        let v = unsafe { v128_load(px.0.as_ptr().cast::<v128>()) };
        if byte_domain {
            let ge0 = v128_bitselect(zero, v, f32x4_lt(v, zero));
            let clamped = v128_bitselect(one, ge0, f32x4_gt(ge0, one));
            f32x4_nearest(f32x4_mul(clamped, c255))
        } else {
            v
        }
    }

    pub fn downsample_tight(
        source: &[Pixel],
        src_w: u32,
        src_h: u32,
        dst: &mut [Pixel],
        byte_domain: bool,
    ) {
        let w = src_w as usize;
        let h = src_h as usize;
        let out_w = w / 2 + (w & 1);
        let out_h = h / 2 + (h & 1);
        let zero = f32x4_splat(0.0);
        let one = f32x4_splat(1.0);
        let c255 = f32x4_splat(255.0);
        let quarter = f32x4_splat(0.25);
        for y in 0..out_h {
            let sy = y * 2;
            let row0 = sy * w;
            let has_row1 = sy + 1 < h;
            let row1 = row0 + w;
            let dst_row = y * out_w;
            for x in 0..out_w {
                let sx = x * 2;
                let has_col1 = sx + 1 < w;
                let (sum, scale) = if has_row1 && has_col1 {
                    let s00 = load_sample(&source[row0 + sx], byte_domain, zero, one, c255);
                    let s01 = load_sample(&source[row0 + sx + 1], byte_domain, zero, one, c255);
                    let s10 = load_sample(&source[row1 + sx], byte_domain, zero, one, c255);
                    let s11 = load_sample(&source[row1 + sx + 1], byte_domain, zero, one, c255);
                    let acc = f32x4_add(f32x4_add(f32x4_add(s00, s01), s10), s11);
                    (acc, quarter)
                } else {
                    let mut acc = load_sample(&source[row0 + sx], byte_domain, zero, one, c255);
                    let mut count = 1u32;
                    if has_col1 {
                        acc = f32x4_add(
                            acc,
                            load_sample(&source[row0 + sx + 1], byte_domain, zero, one, c255),
                        );
                        count += 1;
                    }
                    if has_row1 {
                        acc = f32x4_add(
                            acc,
                            load_sample(&source[row1 + sx], byte_domain, zero, one, c255),
                        );
                        count += 1;
                        if has_col1 {
                            acc = f32x4_add(
                                acc,
                                load_sample(&source[row1 + sx + 1], byte_domain, zero, one, c255),
                            );
                            count += 1;
                        }
                    }
                    (acc, f32x4_splat(1.0_f32 / count as f32))
                };
                let avg = f32x4_mul(sum, scale);
                let out = if byte_domain {
                    f32x4_div(f32x4_nearest(avg), c255)
                } else {
                    avg
                };
                // SAFETY: `dst[dst_row + x]` is within verified tight dimensions.
                unsafe {
                    v128_store(dst[dst_row + x].0.as_mut_ptr().cast::<v128>(), out);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futureox_design_foundation::pixel::Pixel;

    fn scalar_mipmap(src: &[Pixel], width: u32, height: u32, byte_domain: bool) -> Vec<Pixel> {
        let out_w = width / 2 + (width & 1);
        let out_h = height / 2 + (height & 1);
        let mut out = vec![Pixel([0.0; 4]); (out_w * out_h) as usize];
        for y in 0..out_h {
            for x in 0..out_w {
                let sy = 2 * y;
                let sx = 2 * x;
                let mut sum = [0.0_f32; 4];
                let mut count = 0u32;
                let mut add = |px: Pixel| {
                    count += 1;
                    for c in 0..4 {
                        let v = px.0[c];
                        if byte_domain {
                            let clamped = if v < 0.0 { 0.0 } else if v > 1.0 { 1.0 } else { v };
                            sum[c] += (clamped * 255.0).round_ties_even();
                        } else {
                            sum[c] += v;
                        }
                    }
                };
                add(src[(sy * width + sx) as usize]);
                if sx + 1 < width {
                    add(src[(sy * width + sx + 1) as usize]);
                }
                if sy + 1 < height {
                    add(src[((sy + 1) * width + sx) as usize]);
                    if sx + 1 < width {
                        add(src[((sy + 1) * width + sx + 1) as usize]);
                    }
                }
                let scale = 1.0_f32 / count as f32;
                for c in 0..4 {
                    let average = sum[c] * scale;
                    out[(y * out_w + x) as usize].0[c] = if byte_domain {
                        average.round_ties_even() / 255.0
                    } else {
                        average
                    };
                }
            }
        }
        out
    }

    #[test]
    fn tight_byte_and_linear_downsample_match_scalar_across_sizes_and_tails() {
        let mut seed = 0x9e37_79b9_u32;
        for (width, height) in [(1, 1), (2, 1), (1, 2), (2, 2), (3, 2), (2, 3), (5, 5), (7, 4), (8, 9), (17, 13), (32, 24)] {
            let mut src = vec![Pixel([0.0; 4]); (width * height) as usize];
            for pixel in &mut src {
                pixel.0 = std::array::from_fn(|_| {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    let value = ((seed >> 16) % 1024) as f32 / 768.0 - 0.1;
                    value
                });
            }
            let out_w = width / 2 + (width & 1);
            let out_h = height / 2 + (height & 1);
            for byte_domain in [false, true] {
                let expected = scalar_mipmap(&src, width, height, byte_domain);
                let mut actual = vec![Pixel([7.0; 4]); (out_w * out_h) as usize];
                let ok = if byte_domain {
                    downsample_byte_tight(&src, width, height, &mut actual)
                } else {
                    downsample_linear_tight(&src, width, height, &mut actual)
                };
                assert!(ok, "native path must accept tight dimensions {width}x{height}");
                for (i, (a, e)) in actual.iter().zip(&expected).enumerate() {
                    for c in 0..4 {
                        assert_eq!(a.0[c].to_bits(), e.0[c].to_bits(), "byte={byte_domain} {width}x{height} pixel {i} lane {c}");
                    }
                }
            }
        }
    }

    #[test]
    fn tight_dimension_mismatch_leaves_destination_untouched() {
        let src = vec![Pixel([0.25; 4]); 4];
        let mut dst = vec![Pixel([3.0; 4]); 1];
        assert!(!downsample_byte_tight(&src, 2, 1, &mut dst));
        assert!(!downsample_linear_tight(&src, 0, 2, &mut dst));
        assert_eq!(dst[0].0, [3.0; 4]);
    }
}
