use crate::math::Rect;
pub use futureox_design_foundation::pixel::{BlendMode, Pixel, over, over_mode, valid_mode};
#[cfg(test)]
use futureox_design_foundation::pixel::{lum, sat, set_lum, set_sat};

#[cfg(test)]
mod surface_storage_tests {
    use super::{Pixel, Surface};
    use crate::{math::Rect, memory::Budget};

    #[test]
    fn sample_rgba8_interior_texels_match_scalar_lookup_bits() {
        let rect = Rect::new(-3, 2, 7, 5);
        let mut surface = Surface::new(rect).unwrap();
        for (i, pixel) in surface.pixels.iter_mut().enumerate() {
            *pixel = Pixel([
                ((i * 37) % 97) as f32 / 97.,
                ((i * 53 + 7) % 89) as f32 / 89.,
                ((i * 29 + 11) % 83) as f32 / 83.,
                ((i * 19 + 3) % 79) as f32 / 79.,
            ]);
        }
        let reference = |x: f64, y: f64| {
            let x = x - 0.5;
            let y = y - 0.5;
            let (fx, fy) = (x.floor(), y.floor());
            let (ix, iy, u, v) = (fx as i32, fy as i32, x - fx, y - fy);
            if u == 0. && v == 0. {
                return Pixel(
                    surface
                        .at(ix, iy)
                        .0
                        .map(|c| (c * 255.).round_ties_even() / 255.),
                );
            }
            let byte = |x: i32, y: i32| {
                surface
                    .at(x, y)
                    .0
                    .map(|c| f64::from((c * 255.).round_ties_even()))
            };
            let (a, b, c, d) = (
                byte(ix, iy),
                byte(ix + 1, iy),
                byte(ix, iy + 1),
                byte(ix + 1, iy + 1),
            );
            Pixel(std::array::from_fn(|i| {
                let top = a[i] * (1. - u) + b[i] * u;
                let bottom = c[i] * (1. - u) + d[i] * u;
                (top * (1. - v) + bottom * v).round_ties_even() as f32 / 255.
            }))
        };
        for yi in -2..12 {
            for xi in -5..10 {
                for (dx, dy) in [(0.0, 0.0), (0.25, 0.5), (0.5, 0.75), (0.99, 0.01)] {
                    let x = f64::from(xi) + dx;
                    let y = f64::from(yi) + dy;
                    assert_eq!(
                        surface.sample_rgba8(x, y).0.map(f32::to_bits),
                        reference(x, y).0.map(f32::to_bits),
                        "sample ({x}, {y})"
                    );
                }
            }
        }
    }

    #[test]
    fn byte_surfaces_charge_actual_storage_and_cumulative_surface_work() {
        let budget = Budget::new(64);
        let template = Surface::new_in(Rect::new(0, 0, 1, 1), &budget).unwrap();
        let bytes = template.reserve_surface::<[u8; 4]>(8).unwrap();
        let usage = budget.usage();
        assert_eq!(usage.live_bytes, size_of::<Pixel>() + 8 * 4);
        assert_eq!(usage.live_surface_pixels, 9);
        assert_eq!(usage.allocated_surface_pixels, 9);
        assert!(template.reserve_surface::<[u8; 4]>(5).is_err());
        drop(bytes);
        assert_eq!(budget.usage().live_bytes, size_of::<Pixel>());
        assert_eq!(budget.usage().allocated_surface_pixels, 9);

        let budget = Budget::new(256 * 1024 * 1024);
        let template = Surface::new_in(Rect::new(0, 0, 1, 1), &budget).unwrap();
        for _ in 0..19 {
            let reservation = template.reserve_surface::<[u8; 4]>(10_000_000).unwrap();
            drop(reservation);
        }
        assert!(template.reserve_surface::<[u8; 4]>(10_000_000).is_err());
        assert_eq!(budget.usage().live_bytes, size_of::<Pixel>());
    }

    #[test]
    fn straight_rgba8_zeroes_rgb_when_quantized_alpha_is_zero() {
        // Sub-1/510 premultiplied alpha quantizes to 0u8 and must not emit
        // non-zero straight RGB fringes such as [255, 255, 255, 0].
        let sub_byte = Pixel([0.0005, 0.0005, 0.0005, 0.0005]);
        assert_eq!(sub_byte.straight_rgba8(), [0, 0, 0, 0]);
        let opaque_min = Pixel([1.0 / 255.0, 0.5 / 255.0, 0.0, 1.0 / 255.0]);
        assert_eq!(opaque_min.straight_rgba8(), [255, 128, 0, 1]);
    }
}
pub struct Surface {
    pub rect: Rect,
    pub pixels: Vec<Pixel>,
    allocation: Option<crate::memory::Allocation>,
    /// The compatible painter byte-rounds a node target after every composite.
    /// Set once the whole surface has been rounded; each later composite then
    /// rounds only the pixels it wrote.
    byte_rounded: bool,
}
pub fn sample_rgba8_index_from(
    x: f32,
    y: f32,
    opacity: f32,
    at: impl Fn(i32, i32) -> Pixel,
) -> Pixel {
    let (fx, fy) = (x.floor(), y.floor());
    let (ix, iy) = (fx as i32, fy as i32);
    let (u, v) = (x - fx, y - fy);
    let byte = |x, y| at(x, y).0.map(|c| (c * 255.).round_ties_even());
    let (a, b, c, d) = (
        byte(ix, iy),
        byte(ix + 1, iy),
        byte(ix, iy + 1),
        byte(ix + 1, iy + 1),
    );
    Pixel(std::array::from_fn(|i| {
        let top = a[i] * (1. - u) + b[i] * u;
        let bottom = c[i] * (1. - u) + d[i] * u;
        ((top * (1. - v) + bottom * v) * opacity).round_ties_even() / 255.
    }))
}
pub fn sample_from(x: f64, y: f64, at: impl Fn(i32, i32) -> Pixel) -> Pixel {
    let x = x - 0.5;
    let y = y - 0.5;
    let (fx, fy) = (x.floor(), y.floor());
    let (ix, iy) = (fx as i32, fy as i32);
    let (u, v) = ((x - fx) as f32, (y - fy) as f32);
    let ps = [
        at(ix, iy),
        at(ix + 1, iy),
        at(ix, iy + 1),
        at(ix + 1, iy + 1),
    ];
    let ws = [(1. - u) * (1. - v), u * (1. - v), (1. - u) * v, u * v];
    let mut out = [0.; 4];
    for (p, w) in ps.into_iter().zip(ws) {
        for (i, c) in out.iter_mut().enumerate() {
            *c += p.0[i] * w;
        }
    }
    Pixel(out)
}
/// Bilinearly interpolate four premultiplied texels with the exact per-channel
/// rounding shared by every software/GPU-compatible sampler.
pub fn sample_bilinear_texels(p: [Pixel; 4], u: f32, v: f32) -> Pixel {
    let (mut out, mask) = futureox_design_native_accel::bilinear_certified_rgba(p, u, v);
    if mask == 0xF {
        return out;
    }
    for channel in 0..4 {
        if (mask & (1u32 << channel)) == 0 {
            out.0[channel] = crate::sampling::bilinear(p.map(|pixel| pixel.0[channel]), u, v);
        }
    }
    out
}

/// Exact bilinear interpolation for callers that have proved finite colors
/// and fractions in `[0, 1]`. Certified channels use the native RGBA kernel;
/// uncertified or exceptional channels keep the exact `bilinear_finite`
/// expression, including its handling of non-finite values.
#[inline]
pub fn sample_bilinear_finite_texels(p: [Pixel; 4], u: f32, v: f32) -> Pixel {
    let (mut out, mask) = futureox_design_native_accel::bilinear_certified_rgba(p, u, v);
    if mask == 0xF {
        return out;
    }
    for channel in 0..4 {
        if (mask & (1u32 << channel)) == 0 {
            out.0[channel] =
                crate::sampling::bilinear_finite(p.map(|pixel| pixel.0[channel]), u, v);
        }
    }
    out
}

pub fn sample_linear_from(x: f64, y: f64, at: impl Fn(i32, i32) -> Pixel) -> Pixel {
    let (x, y) = (x - 0.5, y - 0.5);
    let (fx, fy) = (x.floor(), y.floor());
    let (ix, iy) = (fx as i32, fy as i32);
    let (u, v) = ((x - fx) as f32, (y - fy) as f32);
    sample_bilinear_texels(
        [
            at(ix, iy),
            at(ix + 1, iy),
            at(ix, iy + 1),
            at(ix + 1, iy + 1),
        ],
        u,
        v,
    )
}
impl Surface {
    pub fn quantize_rgba8(&mut self) {
        futureox_design_native_accel::quantize_pixels_rgba8(&mut self.pixels);
    }
    /// Byte-round a node target after one compatible composite of `source`.
    /// Every composite writes exactly the target/source intersection, and
    /// nothing else writes a node target between composites, so after the
    /// first composite rounded the whole surface only that intersection can
    /// hold unrounded values. Pixels are identical to rounding the whole
    /// target after every node.
    pub fn quantize_rgba8_after_composite(&mut self, source: Rect) {
        if !self.byte_rounded {
            self.quantize_rgba8();
            self.byte_rounded = true;
            return;
        }
        let r = self.rect.intersect(source);
        if r.empty() {
            return;
        }
        for y in r.y..r.bottom() {
            let first = self.rect.index(r.x, y).expect("intersection");
            futureox_design_native_accel::quantize_pixels_rgba8(
                &mut self.pixels[first..first + r.w as usize],
            );
        }
    }
    pub fn apply_tint(&mut self, tint: Pixel, mode: &str, quantize_rgba8: bool) {
        if tint.0[3] <= 0. {
            return;
        }
        let mode = BlendMode::from_name(mode);
        if tint.0[3] > 0.
            && futureox_design_native_accel::apply_tint_pixels(
                &mut self.pixels,
                tint,
                mode,
                quantize_rgba8,
            )
        {
            return;
        }
        for p in &mut self.pixels {
            if p.0[3] > 0. {
                let tinted = p.tint_atop(tint, mode);
                *p = if quantize_rgba8 {
                    tinted.rgba8_quantized()
                } else {
                    tinted
                };
            }
        }
    }
    pub fn new(rect: Rect) -> Result<Self, String> {
        Self::new_accounted(rect, None, Pixel::default())
    }
    pub fn new_in(rect: Rect, budget: &crate::memory::Budget) -> Result<Self, String> {
        Self::new_accounted(rect, Some(budget), Pixel::default())
    }
    /// Storage starts at `background`: identical bytes to `new_in` followed by
    /// `pixels.fill(background)`, with one initialisation pass instead of two.
    pub fn new_in_filled(
        rect: Rect,
        background: Pixel,
        budget: &crate::memory::Budget,
    ) -> Result<Self, String> {
        Self::new_accounted(rect, Some(budget), background)
    }
    fn new_accounted(
        rect: Rect,
        budget: Option<&crate::memory::Budget>,
        fill: Pixel,
    ) -> Result<Self, String> {
        if rect.pixels() > 16_777_216 {
            return Err("Layer surface exceeds 16 million pixels".into());
        }
        let allocation = budget
            .map(|b| b.reserve(rect.pixels(), size_of::<Pixel>(), true))
            .transpose()?;
        let mut pixels = Vec::new();
        pixels
            .try_reserve_exact(rect.pixels())
            .map_err(|_| "Could not allocate layer surface")?;
        pixels.resize(rect.pixels(), fill);
        Ok(Self {
            rect,
            pixels,
            allocation,
            byte_rounded: false,
        })
    }
    pub fn new_like(&self, rect: Rect) -> Result<Self, String> {
        Self::new_accounted(
            rect,
            self.allocation.as_ref().map(|a| &a.budget),
            Pixel::default(),
        )
    }
    pub fn try_clone(&self) -> Result<Self, String> {
        let mut out = self.new_like(self.rect)?;
        out.pixels.clone_from_slice(&self.pixels);
        Ok(out)
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub fn admits_scratch(&self, bytes: usize) -> bool {
        self.allocation
            .as_ref()
            .is_none_or(|allocation| allocation.budget.admits(bytes, 0))
    }
    pub fn reserve_scratch<T>(
        &self,
        count: usize,
    ) -> Result<Option<crate::memory::Allocation>, String> {
        self.allocation
            .as_ref()
            .map(|a| a.budget.reserve(count, size_of::<T>(), false))
            .transpose()
    }
    /// Alternative pixel storage still consumes the frame's surface-work
    /// allowance, but charges the bytes actually retained by each pixel.
    pub fn reserve_surface<T>(
        &self,
        count: usize,
    ) -> Result<Option<crate::memory::Allocation>, String> {
        self.allocation
            .as_ref()
            .map(|a| a.budget.reserve(count, size_of::<T>(), true))
            .transpose()
    }
    #[inline]
    fn interior_texels(&self, ix: i32, iy: i32) -> Option<[Pixel; 4]> {
        if self.rect.w == 0 || self.rect.h == 0 || ix < self.rect.x || iy < self.rect.y {
            return None;
        }
        let dx = ix as i64 - self.rect.x as i64;
        let dy = iy as i64 - self.rect.y as i64;
        let w = self.rect.w as i64;
        let h = self.rect.h as i64;
        if dx + 1 >= w || dy + 1 >= h {
            return None;
        }
        let stride = self.rect.w as usize;
        let top = usize::try_from(dy)
            .ok()?
            .checked_mul(stride)?
            .checked_add(usize::try_from(dx).ok()?)?;
        let bottom = top.checked_add(stride)?.checked_add(1)?;
        if bottom >= self.pixels.len() {
            return None;
        }
        Some([
            self.pixels[top],
            self.pixels[top + 1],
            self.pixels[top + stride],
            self.pixels[top + stride + 1],
        ])
    }
    pub fn sample_rgba8_index(&self, x: f32, y: f32, opacity: f32) -> Pixel {
        let (fx, fy) = (x.floor(), y.floor());
        let (ix, iy) = (fx as i32, fy as i32);
        let (u, v) = (x - fx, y - fy);
        if let Some(ps) = self.interior_texels(ix, iy) {
            let byte = |p: Pixel| p.0.map(|c| (c * 255.).round_ties_even());
            let (a, b, c, d) = (byte(ps[0]), byte(ps[1]), byte(ps[2]), byte(ps[3]));
            return Pixel(std::array::from_fn(|i| {
                let top = a[i] * (1. - u) + b[i] * u;
                let bottom = c[i] * (1. - u) + d[i] * u;
                ((top * (1. - v) + bottom * v) * opacity).round_ties_even() / 255.
            }));
        }
        sample_rgba8_index_from(x, y, opacity, |x, y| self.at(x, y))
    }
    pub fn at(&self, x: i32, y: i32) -> Pixel {
        self.rect
            .index(x, y)
            .map_or(Pixel::default(), |i| self.pixels[i])
    }
    pub fn sample(&self, x: f64, y: f64) -> Pixel {
        let (sx, sy) = (x - 0.5, y - 0.5);
        let (fx, fy) = (sx.floor(), sy.floor());
        let (ix, iy) = (fx as i32, fy as i32);
        if let Some(ps) = self.interior_texels(ix, iy) {
            let (u, v) = ((sx - fx) as f32, (sy - fy) as f32);
            let ws = [(1. - u) * (1. - v), u * (1. - v), (1. - u) * v, u * v];
            let mut out = [0.; 4];
            for (p, w) in ps.into_iter().zip(ws) {
                for (i, c) in out.iter_mut().enumerate() {
                    *c += p.0[i] * w;
                }
            }
            return Pixel(out);
        }
        sample_from(x, y, |x, y| self.at(x, y))
    }
    /// Managed linear-light sampling: exact bilinear expression, one f32 RNE.
    /// Geometry selects the texel cell in f64; interpolation fractions are f32.
    pub fn sample_linear(&self, x: f64, y: f64) -> Pixel {
        let (sx, sy) = (x - 0.5, y - 0.5);
        let (fx, fy) = (sx.floor(), sy.floor());
        let (ix, iy) = (fx as i32, fy as i32);
        if let Some(ps) = self.interior_texels(ix, iy) {
            let (u, v) = ((sx - fx) as f32, (sy - fy) as f32);
            return sample_bilinear_texels(ps, u, v);
        }
        sample_linear_from(x, y, |x, y| self.at(x, y))
    }

    /// Batched exact linear-light scanline sampling at fixed vertical coordinate
    /// `y` and horizontal coordinates `xs`, matching `self.sample_linear(xs[i], y)`
    /// bit-for-bit while routing certified interior spans through native SIMD /
    /// AArch64 assembly.
    pub fn sample_linear_row(&self, xs: &[f64], y: f64, dst: &mut [Pixel]) {
        assert_eq!(xs.len(), dst.len(), "sample_linear_row length mismatch");
        if xs.is_empty() {
            return;
        }
        let sy = y - 0.5;
        let fy = sy.floor();
        let rel_y = (fy as i32 as i64) - i64::from(self.rect.y);
        let w = self.rect.w as usize;
        let h = self.rect.h as usize;
        let v = (sy - fy) as f32;
        if w >= 2
            && h >= 2
            && sy.is_finite()
            && rel_y >= 0
            && (rel_y as usize) + 1 < h
            && (0.0..=1.0).contains(&v)
        {
            let iy = rel_y as i32;
            let origin_x = i64::from(self.rect.x);
            let max_ix = (w - 1) as i64;
            // Fixed-stack chunking keeps zero heap allocation per scanline.
            const CHUNK: usize = 256;
            let mut ix_buf = [0i32; CHUNK];
            let mut u_buf = [0.0f32; CHUNK];
            let mut retry_flags = [0u8; CHUNK];
            let mut offset = 0usize;
            while offset < xs.len() {
                let n = (xs.len() - offset).min(CHUNK);
                for i in 0..n {
                    let sx = xs[offset + i] - 0.5;
                    if !sx.is_finite() {
                        ix_buf[i] = -1;
                        u_buf[i] = f32::NAN;
                    } else {
                        let fx = sx.floor();
                        let rel_x = (fx as i32 as i64) - origin_x;
                        if rel_x < 0 || rel_x >= max_ix {
                            ix_buf[i] = -1;
                            u_buf[i] = 0.0;
                        } else {
                            ix_buf[i] = rel_x as i32;
                            u_buf[i] = (sx - fx) as f32;
                        }
                    }
                }
                let retries = futureox_design_native_accel::bilinear_row_certified(
                    futureox_design_native_accel::BilinearRowSource {
                        pixels: &self.pixels,
                        width: w,
                        height: h,
                    },
                    futureox_design_native_accel::BilinearRowCoords {
                        iy,
                        v,
                        ix: &ix_buf[..n],
                        u: &u_buf[..n],
                    },
                    1.0,
                    &mut dst[offset..offset + n],
                    &mut retry_flags[..n],
                );
                if retries != 0 {
                    for i in 0..n {
                        if retry_flags[i] != 0 {
                            dst[offset + i] = self.sample_linear(xs[offset + i], y);
                        }
                    }
                }
                offset += n;
            }
            return;
        }
        for (slot, &x) in dst.iter_mut().zip(xs.iter()) {
            *slot = self.sample_linear(x, y);
        }
    }

    /// Allocation-free variant of [`Self::sample_linear_row`] for unit-stepped
    /// pixel centers `x_start + col + 0.5` along fixed vertical `y`.
    pub fn sample_linear_unit_span(&self, x_start: f64, y: f64, dst: &mut [Pixel]) {
        const CHUNK: usize = 256;
        let mut xs = [0.0f64; CHUNK];
        let mut offset = 0usize;
        while offset < dst.len() {
            let n = (dst.len() - offset).min(CHUNK);
            for i in 0..n {
                xs[i] = x_start + f64::from((offset + i) as u32) + 0.5;
            }
            self.sample_linear_row(&xs[..n], y, &mut dst[offset..offset + n]);
            offset += n;
        }
    }

    /// Allocation-free variant of [`Self::sample_linear_row`] for clamped
    /// backdrop resolve coordinates `(px + 0.5 - origin_x).clamp(min_x, max_x)`.
    pub fn sample_linear_clamped_span(
        &self,
        start_px: i32,
        origin_x: f64,
        min_x: f64,
        max_x: f64,
        y: f64,
        dst: &mut [Pixel],
    ) {
        const CHUNK: usize = 256;
        let mut xs = [0.0f64; CHUNK];
        let mut offset = 0usize;
        while offset < dst.len() {
            let n = (dst.len() - offset).min(CHUNK);
            for i in 0..n {
                let px = start_px + (offset + i) as i32;
                xs[i] = (f64::from(px) + 0.5 - origin_x).clamp(min_x, max_x);
            }
            self.sample_linear_row(&xs[..n], y, &mut dst[offset..offset + n]);
            offset += n;
        }
    }
    /// Bilinear resampling at an RGBA8 filter boundary. Interpolate byte values
    /// before normalizing so binary UNORM representations cannot move exact
    /// half-byte results to opposite sides of a ties-to-even rounding boundary.
    pub fn sample_rgba8(&self, x: f64, y: f64) -> Pixel {
        let (x, y) = (x - 0.5, y - 0.5);
        let (fx, fy) = (x.floor(), y.floor());
        let (ix, iy) = (fx as i32, fy as i32);
        let (u, v) = (x - fx, y - fy);
        if u == 0. && v == 0. {
            return Pixel(
                self.at(ix, iy)
                    .0
                    .map(|channel| (channel * 255.).round_ties_even() / 255.),
            );
        }
        let (a, b, c, d) = if let Some(ps) = self.interior_texels(ix, iy) {
            let byte = |p: Pixel| p.0.map(|c| f64::from((c * 255.).round_ties_even()));
            (byte(ps[0]), byte(ps[1]), byte(ps[2]), byte(ps[3]))
        } else {
            let byte = |x, y| {
                self.at(x, y)
                    .0
                    .map(|c| f64::from((c * 255.).round_ties_even()))
            };
            (
                byte(ix, iy),
                byte(ix + 1, iy),
                byte(ix, iy + 1),
                byte(ix + 1, iy + 1),
            )
        };
        Pixel(std::array::from_fn(|i| {
            let top = a[i] * (1. - u) + b[i] * u;
            let bottom = c[i] * (1. - u) + d[i] * u;
            (top * (1. - v) + bottom * v).round_ties_even() as f32 / 255.
        }))
    }
    fn paint_rows<F>(&mut self, source: &Self, region: Rect, row: F) -> bool
    where
        F: Fn(i32, &mut [Pixel], &[Pixel]) + Sync,
    {
        if region.w == 0
            || region.h == 0
            || !crate::scanline_parallel::worth(
                u64::from(region.w).saturating_mul(u64::from(region.h)),
                region.h,
            )
        {
            return false;
        }
        let stride = self.rect.w as usize;
        let src_stride = source.rect.w as usize;
        let y0 = (region.y - self.rect.y) as usize;
        let src_y0 = (region.y - source.rect.y) as usize;
        let x_off = (region.x - self.rect.x) as usize;
        let src_x = (region.x - source.rect.x) as usize;
        let width = region.w as usize;
        let height = region.h as usize;
        let end = y0
            .saturating_mul(stride)
            .saturating_add(height.saturating_mul(stride));
        let src_end = src_y0
            .saturating_mul(src_stride)
            .saturating_add(height.saturating_mul(src_stride));
        if stride == 0
            || src_stride == 0
            || x_off + width > stride
            || src_x + width > src_stride
            || end > self.pixels.len()
            || src_end > source.pixels.len()
        {
            return false;
        }
        let src_pixels = source.pixels.as_slice();
        let rows = &mut self.pixels[y0 * stride..end];
        crate::scanline_parallel::map_rows(rows, stride, |local, dest| {
            let y = region.y + local as i32;
            let src = &src_pixels[(src_y0 + local) * src_stride + src_x
                ..(src_y0 + local) * src_stride + src_x + width];
            row(y, &mut dest[x_off..x_off + width], src);
            Ok::<(), String>(())
        })
        .is_ok()
    }
    pub fn composite(
        &mut self,
        source: &Self,
        mode: &str,
        opacity: f32,
        mask: impl Fn(i32, i32) -> f32,
    ) {
        let r = self.rect.intersect(source.rect);
        if r.empty() {
            return;
        }
        let mode = BlendMode::from_name(mode);
        if mode == BlendMode::Normal {
            let width = r.w as usize;
            let mut masks = [0.0_f32; 256];
            for y in r.y..r.bottom() {
                let dst_index = self.rect.index(r.x, y).expect("intersection");
                let src_index = source.rect.index(r.x, y).expect("intersection");
                let dst = &mut self.pixels[dst_index..dst_index + width];
                let src = &source.pixels[src_index..src_index + width];
                let mut offset = 0;
                while offset < width {
                    let count = (width - offset).min(masks.len());
                    for (index, value) in masks[..count].iter_mut().enumerate() {
                        *value = mask(r.x + (offset + index) as i32, y);
                    }
                    futureox_design_native_accel::composite_pixels_over_normal_masked(
                        &mut dst[offset..offset + count],
                        &src[offset..offset + count],
                        &masks[..count],
                        opacity,
                    );
                    offset += count;
                }
            }
            return;
        }
        if let Some(code) = futureox_design_native_accel::blend_mode_code(mode) {
            let width = r.w as usize;
            let mut masks = [0.0_f32; 256];
            for y in r.y..r.bottom() {
                let dst_index = self.rect.index(r.x, y).expect("intersection");
                let src_index = source.rect.index(r.x, y).expect("intersection");
                let dst = &mut self.pixels[dst_index..dst_index + width];
                let src = &source.pixels[src_index..src_index + width];
                let mut offset = 0;
                while offset < width {
                    let count = (width - offset).min(masks.len());
                    for (index, value) in masks[..count].iter_mut().enumerate() {
                        *value = mask(r.x + (offset + index) as i32, y);
                    }
                    futureox_design_native_accel::composite_pixels_over_mode_masked(
                        &mut dst[offset..offset + count],
                        &src[offset..offset + count],
                        &masks[..count],
                        code,
                        opacity,
                    );
                    offset += count;
                }
            }
            return;
        }
        for y in r.y..r.bottom() {
            let dst = self.rect.index(r.x, y).expect("intersection");
            let src = source.rect.index(r.x, y).expect("intersection");
            for (x, (dst, src)) in (r.x..r.right()).zip(
                self.pixels[dst..dst + r.w as usize]
                    .iter_mut()
                    .zip(&source.pixels[src..src + r.w as usize]),
            ) {
                let s = src.opacity(opacity * mask(x, y));
                *dst = over_mode(*dst, s, mode);
            }
        }
    }
    /// Source-over of a layer whose mask is identically one. Same `over_mode`
    /// formula as `composite`. A Normal, fully opaque source run is the source
    /// pixel, so those spans are copied.
    pub fn composite_unmasked(&mut self, source: &Self, mode: &str, opacity: f32) {
        let r = self.rect.intersect(source.rect);
        if r.empty() {
            return;
        }
        let mode = BlendMode::from_name(mode);
        let width = r.w as usize;
        if mode == BlendMode::Normal {
            if opacity == 1. {
                if self.paint_rows(source, r, |_y, dst, src| {
                    futureox_design_native_accel::composite_pixels_over_normal(dst, src);
                }) {
                    return;
                }
                for y in r.y..r.bottom() {
                    let dst = self.rect.index(r.x, y).expect("intersection");
                    let src = source.rect.index(r.x, y).expect("intersection");
                    futureox_design_native_accel::composite_pixels_over_normal(
                        &mut self.pixels[dst..dst + width],
                        &source.pixels[src..src + width],
                    );
                }
                return;
            }
            if self.paint_rows(source, r, |_y, dst, src| {
                futureox_design_native_accel::composite_pixels_over_normal_opacity(
                    dst, src, opacity,
                );
            }) {
                return;
            }
            for y in r.y..r.bottom() {
                let dst = self.rect.index(r.x, y).expect("intersection");
                let src = source.rect.index(r.x, y).expect("intersection");
                futureox_design_native_accel::composite_pixels_over_normal_opacity(
                    &mut self.pixels[dst..dst + width],
                    &source.pixels[src..src + width],
                    opacity,
                );
            }
            return;
        }
        if let Some(code) = futureox_design_native_accel::blend_mode_code(mode) {
            if self.paint_rows(source, r, |_y, dst, src| {
                futureox_design_native_accel::composite_pixels_over_mode(dst, src, code, opacity);
            }) {
                return;
            }
            for y in r.y..r.bottom() {
                let dst = self.rect.index(r.x, y).expect("intersection");
                let src = source.rect.index(r.x, y).expect("intersection");
                futureox_design_native_accel::composite_pixels_over_mode(
                    &mut self.pixels[dst..dst + width],
                    &source.pixels[src..src + width],
                    code,
                    opacity,
                );
            }
            return;
        }
        if self.paint_rows(source, r, |_y, dst, src| {
            for (dst, src) in dst.iter_mut().zip(src) {
                *dst = over_mode(*dst, src.opacity(opacity), mode);
            }
        }) {
            return;
        }
        for y in r.y..r.bottom() {
            let dst = self.rect.index(r.x, y).expect("intersection");
            let src = source.rect.index(r.x, y).expect("intersection");
            for (dst, src) in self.pixels[dst..dst + width]
                .iter_mut()
                .zip(&source.pixels[src..src + width])
            {
                *dst = over_mode(*dst, src.opacity(opacity), mode);
            }
        }
    }
    pub fn composite_rgba8(&mut self, source: &Self, opacity: f32, mask: impl Fn(i32, i32) -> f32) {
        let r = self.rect.intersect(source.rect);
        if r.empty() {
            return;
        }
        for y in r.y..r.bottom() {
            let dst = self.rect.index(r.x, y).expect("intersection");
            let src = source.rect.index(r.x, y).expect("intersection");
            for (x, (dst, src)) in (r.x..r.right()).zip(
                self.pixels[dst..dst + r.w as usize]
                    .iter_mut()
                    .zip(&source.pixels[src..src + r.w as usize]),
            ) {
                *dst = dst.over_rgba8(*src, opacity * mask(x, y));
            }
        }
    }
    pub fn interpolate(&mut self, source: &Self, amount: impl Fn(i32, i32) -> f32, rgba8: bool) {
        let r = self.rect.intersect(source.rect);
        if r.empty() {
            return;
        }
        for y in r.y..r.bottom() {
            let dst = self.rect.index(r.x, y).expect("intersection");
            let src = source.rect.index(r.x, y).expect("intersection");
            for (x, (dst, src)) in (r.x..r.right()).zip(
                self.pixels[dst..dst + r.w as usize]
                    .iter_mut()
                    .zip(&source.pixels[src..src + r.w as usize]),
            ) {
                *dst = dst.interpolate(*src, amount(x, y), rgba8);
            }
        }
    }
    pub fn rgba8(&self, crop: Rect) -> Vec<u8> {
        let mut out = Vec::with_capacity(crop.pixels() * 4);
        // Contained crops can walk contiguous rows without repeating the
        // coordinate/bounds lookup for every pixel. Keep the scalar conversion
        // unchanged, including unpremultiplication and its rounding contract.
        let rows = (|| {
            if crop.empty() || self.rect.empty() {
                return None;
            }
            let right = self.rect.x.checked_add(i32::try_from(self.rect.w).ok()?)?;
            let bottom = self.rect.y.checked_add(i32::try_from(self.rect.h).ok()?)?;
            let crop_right = crop.x.checked_add(i32::try_from(crop.w).ok()?)?;
            let crop_bottom = crop.y.checked_add(i32::try_from(crop.h).ok()?)?;
            if crop.x < self.rect.x
                || crop.y < self.rect.y
                || crop_right > right
                || crop_bottom > bottom
            {
                return None;
            }
            let stride = usize::try_from(self.rect.w).ok()?;
            let height = usize::try_from(crop.h).ok()?;
            let width = usize::try_from(crop.w).ok()?;
            let storage = stride.checked_mul(usize::try_from(self.rect.h).ok()?)?;
            if self.pixels.len() != storage {
                return None;
            }
            let x = usize::try_from(crop.x.checked_sub(self.rect.x)?).ok()?;
            let y = usize::try_from(crop.y.checked_sub(self.rect.y)?).ok()?;
            let start = y.checked_mul(stride)?.checked_add(x)?;
            let end = start
                .checked_add((height - 1).checked_mul(stride)?)?
                .checked_add(width)?;
            (end <= storage).then_some((start, stride, width, height))
        })();
        if let Some((start, stride, width, height)) = rows
            && let Some(bytes) = width.checked_mul(height).and_then(|n| n.checked_mul(4))
        {
            let base = out.len();
            out.resize(base + bytes, 0);
            let row_bytes = width * 4;
            let parallel = row_bytes > 0
                && crate::scanline_parallel::worth((width * height) as u64, height as u32);
            if parallel {
                let band_rows = height.div_ceil(crate::scanline_parallel::workers().min(height));
                let bands: Vec<(usize, &mut [u8])> = out[base..base + bytes]
                    .chunks_mut(band_rows * row_bytes)
                    .enumerate()
                    .map(|(idx, slice)| (idx * band_rows, slice))
                    .collect();
                let pixels = &self.pixels;
                let _ = crate::scanline_parallel::run_bands(
                    bands,
                    true,
                    |_band_idx, (row_start, dst_band), _is_caller| {
                        for (local_row, dst_row) in dst_band.chunks_exact_mut(row_bytes).enumerate()
                        {
                            let offset = start + (row_start + local_row) * stride;
                            encode_straight_row(&pixels[offset..offset + width], dst_row);
                        }
                        Ok::<(), ()>(())
                    },
                );
                return out;
            }
            for row in 0..height {
                // The checked last-row endpoint above bounds every row here.
                let offset = start + row * stride;
                let dest = base + row * row_bytes;
                encode_straight_row(
                    &self.pixels[offset..offset + width],
                    &mut out[dest..dest + row_bytes],
                );
            }
            return out;
        }
        for y in crop.y..crop.bottom() {
            for x in crop.x..crop.right() {
                let p = self.at(x, y);
                out.extend(p.straight_rgba8());
            }
        }
        out
    }
}

#[cfg(any(
    test,
    all(feature = "fast-rgba8", target_os = "macos", target_arch = "aarch64")
))]
#[path = "rgba8_rows.rs"]
mod rgba8_rows;

#[cfg(all(feature = "fast-rgba8", target_os = "macos", target_arch = "aarch64"))]
use rgba8_rows::encode_straight_row;

#[cfg(not(all(feature = "fast-rgba8", target_os = "macos", target_arch = "aarch64")))]
#[inline(always)]
fn encode_straight_row(pixels: &[Pixel], dest: &mut [u8]) {
    futureox_design_native_accel::pixels_to_straight_rgba8(pixels, dest);
}

#[cfg(test)]
#[path = "blend_prepared_tests.rs"]
mod prepared_blend_tests;

#[cfg(test)]
#[path = "blend_simd_tests.rs"]
mod blend_simd_tests;
