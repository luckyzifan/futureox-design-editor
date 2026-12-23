//! Row bands for paints whose sampling never touches shared mutable state.
//! Solid and gradient sampling is shared by every helper. A decoded bitmap is
//! read-only, so each band owns an equal sampler instead. Streamed source rows
//! and mesh fills keep their caches on the calling thread and stay on the
//! per-pixel loop in `Painter::paint_region`.
use super::solid::shade_normal_row;
use super::{Coverage, Painter, Point, Rect, Sampler, Surface};
use crate::blend::{BlendMode, Pixel};
use std::sync::atomic::{AtomicUsize, Ordering};

pub(super) struct SharedShade {
    pub(super) blend_mode: BlendMode,
    pub(super) software: bool,
    pub(super) compatible: bool,
    pub(super) sample: Option<usize>,
    pub(super) direct_constant: Option<Pixel>,
    pub(super) quantized_solid: Option<Pixel>,
    pub(super) solid: Option<Pixel>,
}

pub(super) fn shade_shared_row(
    mask: &(impl Coverage + Sync),
    shared: &crate::paint::SharedPaint<'_>,
    flags: &SharedShade,
    y: i32,
    origin_x: i32,
    row: &mut [Pixel],
) -> usize {
    if !flags.compatible
        && flags.blend_mode == BlendMode::Normal
        && let Some(color) = flags.solid
    {
        return shade_normal_row(mask, y, origin_x, row, color);
    }
    let mut shaded = 0usize;
    for (local, pixel) in row.iter_mut().enumerate() {
        let x = origin_x + local as i32;
        let alpha = mask.at(x, y);
        if alpha <= 0. {
            continue;
        }
        if (0. ..=1.).contains(&alpha)
            && let Some(source) = flags.direct_constant
        {
            let source = source.opacity(alpha);
            if flags.software {
                *pixel = Pixel(crate::software_raster::over(pixel.0, source.0));
            } else {
                let factor = 1. - source.0[3];
                *pixel = Pixel(std::array::from_fn(|c| {
                    let value = pixel.0[c].mul_add(factor, source.0[c]);
                    f32::from(crate::figma_sampling::encode_unorm8(value.clamp(0., 1.))) / 255.
                }));
            }
            shaded += 1;
            continue;
        }
        let painted = if let Some(painted) = flags.quantized_solid.filter(|_| alpha == 1.) {
            painted
        } else {
            let (sx, sy) = flags
                .sample
                .map_or((0.5, 0.5), |i| crate::fidelity::SAMPLE_OFFSETS[i]);
            let mut painted = if let Some(solid) = flags.solid {
                solid
            } else {
                let point = Point::new(x as f64 + sx, y as f64 + sy);
                if flags.compatible && flags.sample.is_some() && alpha == 1. {
                    shared.at_rgba8(point)
                } else {
                    shared.at(point)
                }
            }
            .opacity(alpha);
            if flags.compatible && flags.sample.is_some() {
                painted = painted.rgba8_quantized();
            }
            painted
        };
        *pixel = crate::blend::over_mode(*pixel, painted, flags.blend_mode);
        if flags.compatible {
            *pixel = pixel.rgba8_quantized();
        }
        shaded += 1;
    }
    shaded
}

/// One row of a decoded bitmap. This mirrors the image branch of the per-pixel
/// loop in `Painter::paint_region`; keep the two identical.
fn shade_image_row(
    mask: &(impl Coverage + Sync),
    sampler: &Sampler,
    flags: &SharedShade,
    y: i32,
    origin_x: i32,
    row: &mut [Pixel],
) -> usize {
    let (sx, sy) = flags
        .sample
        .map_or((0.5, 0.5), |i| crate::fidelity::SAMPLE_OFFSETS[i]);
    let mut shaded = 0usize;
    for (local, pixel) in row.iter_mut().enumerate() {
        let x = origin_x + local as i32;
        let alpha = mask.at(x, y);
        if alpha <= 0. {
            continue;
        }
        let point = Point::new(x as f64 + sx, y as f64 + sy);
        let mut painted = if flags.compatible && flags.sample.is_some() && alpha == 1. {
            sampler.at_rgba8(point)
        } else {
            sampler.at(point)
        }
        .opacity(alpha);
        if flags.compatible && flags.sample.is_some() {
            painted = painted.rgba8_quantized();
        }
        *pixel = crate::blend::over_mode(*pixel, painted, flags.blend_mode);
        if flags.compatible {
            *pixel = pixel.rgba8_quantized();
        }
        shaded += 1;
    }
    shaded
}

impl Painter<'_> {
    /// Shade `area` in whole row bands. Returns `false` when the paint must
    /// stay on the per-pixel loop: a small area, a bitmap that streams its
    /// rows, or a paint this path does not shade.
    pub(super) fn paint_row_bands(
        &mut self,
        sampler: &Sampler,
        mask: &(impl Coverage + Sync),
        layer: &mut Surface,
        area: Rect,
        flags: SharedShade,
    ) -> Result<bool, String> {
        if area.w == 0 || area.h == 0 {
            return Ok(false);
        }
        let shared = sampler.shared_paint();
        if shared.is_none()
            && (flags.direct_constant.is_some()
                || flags.quantized_solid.is_some()
                || flags.solid.is_some()
                || !sampler.decoded_bitmap())
        {
            return Ok(false);
        }
        let stride = layer.rect.w as usize;
        let y0 = (area.y - layer.rect.y) as usize;
        let x_off = (area.x - layer.rect.x) as usize;
        let width = area.w as usize;
        let height = area.h as usize;
        let end = y0
            .saturating_mul(stride)
            .saturating_add(height.saturating_mul(stride));
        if stride == 0 || x_off + width > stride || end > layer.pixels.len() {
            return Ok(false);
        }
        let rows = &mut layer.pixels[y0 * stride..end];
        let shaded = AtomicUsize::new(0);
        if let Some(shared) = shared {
            crate::scanline_parallel::map_rows(rows, stride, |local, row| {
                let y = area.y + local as i32;
                let count = shade_shared_row(
                    mask,
                    &shared,
                    &flags,
                    y,
                    area.x,
                    &mut row[x_off..x_off + width],
                );
                shaded.fetch_add(count, Ordering::Relaxed);
                Ok::<(), String>(())
            })?;
            self.stats.shaded_pixels += shaded.load(Ordering::Relaxed);
            return Ok(true);
        }
        // Waking the helpers repays only a large area. Below that threshold
        // nothing changes, including the single-threaded WASM host.
        if !crate::scanline_parallel::worth(u64::from(area.w) * u64::from(area.h), area.h) {
            return Ok(false);
        }
        crate::scanline_parallel::map_rows_with(
            rows,
            stride,
            || sampler.decoded_copy(),
            |local, state, row| {
                let Some(sampler) = state else {
                    return Err(String::from("Decoded bitmap band lost its sampler"));
                };
                let count = shade_image_row(
                    mask,
                    sampler,
                    &flags,
                    area.y + local as i32,
                    area.x,
                    &mut row[x_off..x_off + width],
                );
                shaded.fetch_add(count, Ordering::Relaxed);
                Ok::<(), String>(())
            },
        )?;
        self.stats.shaded_pixels += shaded.load(Ordering::Relaxed);
        Ok(true)
    }
}
