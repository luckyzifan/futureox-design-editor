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
    #[cfg(target_arch = "wasm32")]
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
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (source, src_w, src_h, dst);
        false
    }
}
