//! Test-only Wasm entry points for scripts/check-wasm-shadow.mjs.
//! Keep these probes outside the shipped kernel and its JS binding surface.
#[cfg(target_arch = "wasm32")]
mod probe {
    use futureox_design_foundation::pixel::Pixel;
    use futureox_design_native_accel::surface_ops_simd::{
        scalar_shadow_alpha_tint_row, scalar_surface_alpha_all_finite, shadow_alpha_tint_rows,
        surface_alpha_all_finite,
    };
    use std::cell::RefCell;

    const CAP: usize = 65536;
    const PAINT: Pixel = Pixel([-0.25, 0.125, 1.5, 0.75]);
    thread_local! {
        static SRC: RefCell<Vec<Pixel>> = RefCell::new(vec![Pixel([0.; 4]); CAP]);
        static DST: RefCell<Vec<Pixel>> = RefCell::new(vec![Pixel([0.; 4]); CAP]);
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn pixels(dst: bool) -> usize {
        let buffer = if dst { &DST } else { &SRC };
        buffer.with_borrow_mut(|p| p.as_mut_ptr() as usize)
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn finite(count: usize, scalar: bool) -> bool {
        SRC.with_borrow(|src| {
            if scalar {
                scalar_surface_alpha_all_finite(&src[..count])
            } else {
                surface_alpha_all_finite(&src[..count])
            }
        })
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn tint(width: usize, rows: usize, stride: usize, scalar: bool) {
        SRC.with_borrow(|src| {
            DST.with_borrow_mut(|dst| {
                if scalar {
                    for row in 0..rows {
                        let span = row * stride..row * stride + width;
                        scalar_shadow_alpha_tint_row(&src[span.clone()], &mut dst[span], PAINT);
                    }
                } else {
                    shadow_alpha_tint_rows(src, dst, stride, stride, rows, width, PAINT);
                }
            })
        })
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn simd_enabled() -> bool {
        cfg!(target_feature = "simd128")
    }
}
