use crate::{
    math::{Point, Rect},
    path::Contour,
    render_cancellation::checkpoint,
};
use std::sync::Arc;
#[path = "raster_scan.rs"]
mod scan;
pub use scan::RasterWorkspace;

#[derive(Clone, Debug)]
pub struct Mask {
    pub rect: Rect,
    pub data: Vec<f32>,
}
impl Mask {
    pub fn at(&self, x: i32, y: i32) -> f32 {
        self.rect.index(x, y).map_or(0., |i| self.data[i])
    }

    #[inline]
    pub fn row_slice(&self, y: i32, origin_x: i32, len: usize) -> Option<&[f32]> {
        let right = self.rect.checked_right()?;
        let bottom = self.rect.checked_bottom()?;
        let end_x = i64::from(origin_x).checked_add(len as i64)?;
        if y < self.rect.y
            || y >= bottom
            || i64::from(origin_x) < i64::from(self.rect.x)
            || i64::from(origin_x) >= i64::from(right)
            || end_x > i64::from(right)
        {
            return None;
        }
        if len == 0 {
            return Some(&[]);
        }
        let start = self.rect.index(origin_x, y)?;
        self.data.get(start..start + len)
    }
}

/// Four independent binary sample planes packed into one byte per pixel.
/// No averaging, UNORM conversion, paint quantization or HDR conversion occurs.
#[derive(Clone, Debug)]
pub struct SampleMasks {
    pub rect: Rect,
    data: Arc<Vec<u8>>,
}
impl SampleMasks {
    pub fn try_plane(&self, sample: usize) -> Option<SamplePlane<'_>> {
        (sample < 4).then_some(SamplePlane {
            masks: self,
            sample,
        })
    }
    pub fn plane(&self, sample: usize) -> SamplePlane<'_> {
        SamplePlane {
            masks: self,
            sample,
        }
    }
    pub fn try_at(&self, sample: usize, x: i32, y: i32) -> Option<f32> {
        if sample >= 4 {
            return None;
        }
        Some(
            self.rect
                .index(x, y)
                .and_then(|i| self.data.get(i).copied())
                .map_or(0., |byte| f32::from((byte >> sample) & 1)),
        )
    }
    pub fn at(&self, sample: usize, x: i32, y: i32) -> f32 {
        self.try_at(sample, x, y).unwrap_or(0.)
    }
    pub fn storage_bytes(&self) -> usize {
        self.data.len()
    }
    pub fn intersect(&self, other: &Self) -> Self {
        let rect = self.rect.intersect(other.rect);
        let mut data = vec![0_u8; rect.pixels()];
        if rect.empty() {
            return Self {
                rect,
                data: Arc::new(data),
            };
        }
        let width = rect.w as usize;
        let self_x = (i64::from(rect.x) - i64::from(self.rect.x)) as usize;
        let other_x = (i64::from(rect.x) - i64::from(other.rect.x)) as usize;
        let self_stride = self.rect.w as usize;
        let other_stride = other.rect.w as usize;
        let self_y = i64::from(rect.y) - i64::from(self.rect.y);
        let other_y = i64::from(rect.y) - i64::from(other.rect.y);
        for row in 0..rect.h as usize {
            let out_start = row * width;
            let a_start = (self_y + row as i64) as usize * self_stride + self_x;
            let b_start = (other_y + row as i64) as usize * other_stride + other_x;
            let out = &mut data[out_start..out_start + width];
            let a = &self.data[a_start..a_start + width];
            let b = &other.data[b_start..b_start + width];
            for ((dst, &av), &bv) in out.iter_mut().zip(a).zip(b) {
                *dst = av & bv;
            }
        }
        Self {
            rect,
            data: Arc::new(data),
        }
    }
}

pub trait Coverage {
    fn rect(&self) -> Rect;
    fn at(&self, x: i32, y: i32) -> f32;
    #[inline]
    fn row_slice(&self, _y: i32, _origin_x: i32, _len: usize) -> Option<&[f32]> {
        None
    }
}
impl Coverage for Mask {
    fn rect(&self) -> Rect {
        self.rect
    }
    fn at(&self, x: i32, y: i32) -> f32 {
        self.at(x, y)
    }
    #[inline]
    fn row_slice(&self, y: i32, origin_x: i32, len: usize) -> Option<&[f32]> {
        self.row_slice(y, origin_x, len)
    }
}
pub struct SamplePlane<'a> {
    masks: &'a SampleMasks,
    sample: usize,
}
impl Coverage for SamplePlane<'_> {
    fn rect(&self) -> Rect {
        self.masks.rect
    }
    fn at(&self, x: i32, y: i32) -> f32 {
        self.masks.at(self.sample, x, y)
    }
}

fn validate_sample(sample: Option<usize>) -> Result<(), String> {
    if sample.is_some_and(|s| s >= 4) {
        Err("Invalid coverage sample".into())
    } else {
        Ok(())
    }
}

pub fn validate_points(cs: &[Contour]) -> Result<(), String> {
    for (i, p) in cs.iter().flat_map(|c| &c.points).enumerate() {
        if i % 256 == 0 {
            checkpoint()?;
        }
        if !p.finite() {
            return Err("Non-finite interval geometry".into());
        }
    }
    checkpoint()
}

/// Validate all input points, but only fillable contours contribute bounds.
/// Computing these together avoids a separate finite-point pass for CPU/GPU.
pub fn clipped_rect(cs: &[Contour], limit: Rect) -> Result<Rect, String> {
    checkpoint()?;
    clip_bounds(Rect::default(), limit)?;
    let mut min = Point::new(f64::INFINITY, f64::INFINITY);
    let mut max = Point::new(f64::NEG_INFINITY, f64::NEG_INFINITY);
    for c in cs {
        checkpoint()?;
        let fillable = c.closed && c.points.len() >= 3;
        for (i, p) in c.points.iter().enumerate() {
            if i % 256 == 0 {
                checkpoint()?;
            }
            if !p.finite() {
                return Err("Non-finite interval geometry".into());
            }
            if fillable {
                min.x = min.x.min(p.x);
                min.y = min.y.min(p.y);
                max.x = max.x.max(p.x);
                max.y = max.y.max(p.y);
            }
        }
    }
    let bounds = if min.finite() {
        Rect::from_points([min, max].into_iter()).expand(1)
    } else {
        Rect::default()
    };
    clip_bounds(bounds, limit)
}

pub fn clip_bounds(bounds: Rect, limit: Rect) -> Result<Rect, String> {
    bounds
        .checked_intersect(limit)
        .ok_or_else(|| "Invalid interval geometry limit".into())
}

fn buffer<T: Default + Clone>(rect: Rect) -> Result<Vec<T>, String> {
    let len = (rect.w as usize)
        .checked_mul(rect.h as usize)
        .ok_or("Raster allocation overflow")?;
    let bytes = len
        .checked_mul(std::mem::size_of::<T>())
        .ok_or("Raster allocation overflow")?;
    // Same ceiling as the CPU compositor; production also accounts aggregate live buffers.
    if bytes > crate::memory::COMPOSITING_BYTES {
        return Err("Compositing memory budget exceeded".into());
    }
    checkpoint()?;
    let mut data = Vec::new();
    data.try_reserve_exact(len)
        .map_err(|_| "Raster allocation failed")?;
    // Bound cancellation latency even when initializing a large mask.
    while data.len() < len {
        checkpoint()?;
        data.resize((data.len() + 16384).min(len), T::default());
    }
    Ok(data)
}

pub fn rasterize_sample(
    cs: &[Contour],
    limit: Rect,
    even_odd: bool,
    sample: Option<usize>,
) -> Mask {
    try_rasterize_sample(cs, limit, even_odd, sample).unwrap_or_else(|_| Mask {
        rect: Rect::default(),
        data: Vec::new(),
    })
}
pub fn rasterize_sample_linear(
    cs: &[Contour],
    limit: Rect,
    even_odd: bool,
    sample: Option<usize>,
) -> Mask {
    try_rasterize_sample_linear(cs, limit, even_odd, sample).unwrap_or_else(|_| Mask {
        rect: Rect::default(),
        data: Vec::new(),
    })
}
pub fn rasterize(cs: &[Contour], limit: Rect, even_odd: bool) -> Mask {
    try_rasterize(cs, limit, even_odd).unwrap_or_else(|_| Mask {
        rect: Rect::default(),
        data: Vec::new(),
    })
}
pub fn try_rasterize_sample(
    cs: &[Contour],
    limit: Rect,
    even_odd: bool,
    sample: Option<usize>,
) -> Result<Mask, String> {
    RasterWorkspace::default().sample(cs, limit, even_odd, sample, true)
}
pub fn try_rasterize_sample_linear(
    cs: &[Contour],
    limit: Rect,
    even_odd: bool,
    sample: Option<usize>,
) -> Result<Mask, String> {
    RasterWorkspace::default().sample(cs, limit, even_odd, sample, false)
}
pub fn try_rasterize(cs: &[Contour], limit: Rect, even_odd: bool) -> Result<Mask, String> {
    RasterWorkspace::default().area(cs, limit, even_odd)
}

fn stamp_horizontal_pixel_bars(cs: &[Contour], mask: &mut Mask) -> Result<bool, String> {
    if cs.is_empty() {
        return Ok(true);
    }
    let rect = mask.rect;
    let mut bars = Vec::with_capacity(cs.len());
    for (i, contour) in cs.iter().enumerate() {
        if i % 256 == 0 {
            checkpoint()?;
        }
        // Curve outlines have more than four corners. Reject them before
        // the rectangle walk so ordinary fills do not pay for this path.
        if !(4..=5).contains(&contour.points.len()) {
            return Ok(false);
        }
        let Some([x0, y0, x1, y1]) = crate::coverage::rectangle(std::slice::from_ref(contour))
        else {
            return Ok(false);
        };
        let width = x1 - x0;
        if y0.fract() != 0. || x0.fract() != 0. || y1 != y0 + 1. || !(width > 0. && width <= 1.) {
            return Ok(false);
        }
        let x = x0 as i32;
        let y = y0 as i32;
        if x < rect.x || y < rect.y || x >= rect.right() || y >= rect.bottom() {
            return Ok(false);
        }
        let Some(index) = rect.index(x, y) else {
            return Ok(false);
        };
        bars.push((index, width));
    }
    for (i, (index, width)) in bars.iter().enumerate() {
        if i % 256 == 0 {
            checkpoint()?;
        }
        if mask.data[*index] != 0. {
            mask.data.fill(0.);
            return Ok(false);
        }
        // Same eight additions the scanline accumulator performs.
        let step = (*width / 8.) as f32;
        let mut coverage = 0f32;
        for _ in 0..8 {
            coverage += step;
        }
        mask.data[*index] = coverage;
    }
    Ok(true)
}

fn pixel_span(rect: Rect, row: u32, left: f64, right: f64) -> std::ops::Range<usize> {
    let sx = crate::sampling::SAMPLE_OFFSETS[(row % 4) as usize].0;
    let start = ((left - sx).ceil() as i32).clamp(rect.x, rect.right());
    let end = ((right - sx).ceil() as i32).clamp(start, rect.right());
    let base = (row / 4) as usize * rect.w as usize;
    base + (start - rect.x) as usize..base + (end - rect.x) as usize
}

/// Exact quantization for the dyadic 4-sample coverage domain. Zero/one and
/// the three quarter values skip multiply/round/divide; other values (overlap,
/// NaN, out-of-range) keep the original expression.
#[inline]
fn quantize_coverage(value: f32) -> f32 {
    if value == 0. || value == 1. {
        return value;
    }
    match value {
        0.25 => 64. / 255.,
        0.5 => 128. / 255.,
        0.75 => 191. / 255.,
        _ => (value * 255.).round_ties_even() / 255.,
    }
}

impl RasterWorkspace {
    pub fn samples(
        &mut self,
        cs: &[Contour],
        limit: Rect,
        even_odd: bool,
    ) -> Result<SampleMasks, String> {
        let rect = clipped_rect(cs, limit)?;
        let mut data = buffer::<u8>(rect)?;
        if !rect.empty() {
            self.sample_spans(cs, rect, even_odd, None, |row, l, r| {
                let bit = 1 << (row % 4);
                for (ci, chunk) in data[pixel_span(rect, row, l, r)]
                    .chunks_mut(4096)
                    .enumerate()
                {
                    if ci > 0 {
                        checkpoint()?;
                    }
                    for value in chunk {
                        *value |= bit;
                    }
                }
                Ok(true)
            })?;
        }
        Ok(SampleMasks {
            rect,
            data: Arc::new(data),
        })
    }

    pub fn sample(
        &mut self,
        cs: &[Contour],
        limit: Rect,
        even_odd: bool,
        sample: Option<usize>,
        quantize: bool,
    ) -> Result<Mask, String> {
        validate_sample(sample)?;
        let rect = clipped_rect(cs, limit)?;
        let mut mask = Mask {
            rect,
            data: buffer(rect)?,
        };
        if rect.empty() {
            return Ok(mask);
        }
        let fuse_quantize = quantize && sample.is_none();
        let mut dirty_min = usize::MAX;
        let mut dirty_max = 0usize;
        self.sample_spans(cs, rect, even_odd, sample, |row, l, r| {
            let span = pixel_span(rect, row, l, r);
            if fuse_quantize && !span.is_empty() {
                dirty_min = dirty_min.min(span.start);
                dirty_max = dirty_max.max(span.end);
            }
            let delta = if sample.is_some() { 1. } else { 0.25 };
            for (ci, chunk) in mask.data[span].chunks_mut(4096).enumerate() {
                if ci > 0 {
                    checkpoint()?;
                }
                for value in chunk {
                    *value += delta;
                }
            }
            Ok(true)
        })?;
        // Individual planes are binary: quantization is an exact no-op.
        // Keeping the tight `[dirty_min..dirty_max]` slice lets LLVM auto-vectorize
        // `quantize_coverage` with NEON/AVX while skipping untouched margins.
        if fuse_quantize && dirty_min < dirty_max {
            for chunk in mask.data[dirty_min..dirty_max].chunks_mut(4096) {
                checkpoint()?;
                for value in chunk {
                    let quantized = quantize_coverage(*value);
                    if quantized != *value {
                        *value = quantized;
                    }
                }
            }
        }
        Ok(mask)
    }

    /// Eight vertical samples plus exact horizontal interval coverage.
    pub fn area(&mut self, cs: &[Contour], limit: Rect, even_odd: bool) -> Result<Mask, String> {
        let rect = clipped_rect(cs, limit)?;
        let mut mask = Mask {
            rect,
            data: buffer(rect)?,
        };
        if rect.empty() {
            return Ok(mask);
        }
        // Device-pixel bars from a FreeType mask. The eight-span integral of a
        // bar [x, x + a] × [y, y + 1] is exactly `a`, so stamp that coverage
        // instead of walking every span. Any other shape keeps the scan.
        if stamp_horizontal_pixel_bars(cs, &mut mask)? {
            return Ok(mask);
        }
        if let Some(bounds) = crate::coverage::rectangle(cs) {
            let [x0, y0, x1, y1] = bounds;
            let rect_x = i64::from(rect.x);
            let rect_y = i64::from(rect.y);
            let rect_right = rect_x + i64::from(rect.w);
            let rect_bottom = rect_y + i64::from(rect.h);
            let y_lo = y0.floor().clamp(rect_y as f64, rect_bottom as f64) as i64;
            let y_hi = y1.ceil().clamp(rect_y as f64, rect_bottom as f64) as i64;
            let x_lo = x0.floor().clamp(rect_x as f64, rect_right as f64) as i64;
            let x_hi = x1.ceil().clamp(rect_x as f64, rect_right as f64) as i64;
            // rectangle_pixel is 1 exactly when the pixel square sits inside the edges:
            // [x, x + 1] ⊆ [x0, x1] ⇔ x >= ceil(x0) && x < floor(x1).
            let full_y0 = y0.ceil().clamp(rect_y as f64, rect_bottom as f64) as i64;
            let full_y1_excl = y1.floor().clamp(rect_y as f64, rect_bottom as f64) as i64;
            let full_x0 = x0.ceil().clamp(rect_x as f64, rect_right as f64) as i64;
            let full_x1_excl = x1.floor().clamp(rect_x as f64, rect_right as f64) as i64;
            for y in y_lo..y_hi {
                checkpoint()?;
                let row = (y - rect_y) as usize * rect.w as usize;
                if y >= full_y0 && y < full_y1_excl && full_x0 < full_x1_excl {
                    let mid_lo = full_x0.clamp(x_lo, x_hi);
                    let mid_hi = full_x1_excl.clamp(mid_lo, x_hi);
                    for x in x_lo..mid_lo {
                        let i = row + (x - rect_x) as usize;
                        mask.data[i] =
                            crate::coverage::rectangle_pixel(bounds, x as f64, y as f64) as f32;
                    }
                    if mid_lo < mid_hi {
                        let i0 = row + (mid_lo - rect_x) as usize;
                        mask.data[i0..i0 + (mid_hi - mid_lo) as usize].fill(1.);
                    }
                    for x in mid_hi..x_hi {
                        let i = row + (x - rect_x) as usize;
                        mask.data[i] =
                            crate::coverage::rectangle_pixel(bounds, x as f64, y as f64) as f32;
                    }
                } else {
                    for x in x_lo..x_hi {
                        let i = row + (x - rect_x) as usize;
                        mask.data[i] =
                            crate::coverage::rectangle_pixel(bounds, x as f64, y as f64) as f32;
                    }
                }
            }
            return Ok(mask);
        }
        let width = rect.w as usize;
        let rect_x = i64::from(rect.x);
        let rect_right = rect_x + i64::from(rect.w);
        let mut dirty_min = usize::MAX;
        let mut dirty_max = 0usize;
        self.area_spans(cs, rect, even_odd, |row, left, right| {
            let row_base = (row / 8) as usize * width;
            let start = left.floor().clamp(rect_x as f64, rect_right as f64) as i64;
            let end = right.ceil().clamp(rect_x as f64, rect_right as f64) as i64;
            if start < end {
                let s_idx = row_base + (start - rect_x) as usize;
                let e_idx = row_base + (end - rect_x) as usize;
                dirty_min = dirty_min.min(s_idx);
                dirty_max = dirty_max.max(e_idx);
            }
            // A pixel square is covered exactly when left <= px and px + 1 <= right.
            let full_lo = left.ceil().clamp(start as f64, end as f64) as i64;
            let full_hi_excl = right.floor().clamp(full_lo as f64, end as f64) as i64;
            let mut px = start;
            while px < end && px < full_lo {
                let coverage =
                    (right.min(px as f64 + 1.) - left.max(px as f64)).max(0.) / 8.;
                mask.data[row_base + (px - rect_x) as usize] += coverage as f32;
                px += 1;
            }
            if full_lo < full_hi_excl {
                let i0 = row_base + (full_lo - rect_x) as usize;
                let count = (full_hi_excl - full_lo) as usize;
                for sample in &mut mask.data[i0..i0 + count] {
                    *sample += 0.125;
                }
                px = full_hi_excl;
            }
            while px < end {
                let coverage =
                    (right.min(px as f64 + 1.) - left.max(px as f64)).max(0.) / 8.;
                mask.data[row_base + (px - rect_x) as usize] += coverage as f32;
                px += 1;
            }
            Ok(true)
        })?;
        if dirty_min < dirty_max {
            for chunk in mask.data[dirty_min..dirty_max].chunks_mut(4096) {
                checkpoint()?;
                for a in chunk {
                    *a = a.clamp(0., 1.);
                }
            }
        }
        Ok(mask)
    }
}

// Geometry-only consumers validate once before entering these scanners.
pub fn visit_sample_spans_with(
    workspace: &mut RasterWorkspace,
    cs: &[Contour],
    rect: Rect,
    even_odd: bool,
    sample: Option<usize>,
    mut emit: impl FnMut(u32, f64, f64) -> bool,
) -> Result<bool, String> {
    workspace.sample_spans(cs, rect, even_odd, sample, |row, l, r| Ok(emit(row, l, r)))
}
pub fn visit_sample_spans(
    cs: &[Contour],
    rect: Rect,
    even_odd: bool,
    sample: Option<usize>,
    emit: impl FnMut(u32, f64, f64) -> bool,
) -> Result<bool, String> {
    RasterWorkspace::with_thread_local(|ws| {
        visit_sample_spans_with(ws, cs, rect, even_odd, sample, emit)
    })
}
pub fn visit_spans_with(
    workspace: &mut RasterWorkspace,
    cs: &[Contour],
    rect: Rect,
    even_odd: bool,
    mut emit: impl FnMut(u32, f64, f64) -> bool,
) -> Result<bool, String> {
    workspace.area_spans(cs, rect, even_odd, |row, l, r| Ok(emit(row, l, r)))
}
pub fn visit_spans(
    cs: &[Contour],
    rect: Rect,
    even_odd: bool,
    emit: impl FnMut(u32, f64, f64) -> bool,
) -> Result<bool, String> {
    RasterWorkspace::with_thread_local(|ws| visit_spans_with(ws, cs, rect, even_odd, emit))
}
#[cfg(test)]
pub use scan::check_work;
#[cfg(test)]
#[path = "raster_bucket_tests.rs"]
mod bucket_tests;

#[cfg(test)]
mod mask_bar_tests {
    use super::*;

    fn bar(width: f64) -> Contour {
        Contour {
            closed: true,
            points: vec![
                Point::new(0., 0.),
                Point::new(width, 0.),
                Point::new(width, 1.),
                Point::new(0., 1.),
            ],
        }
    }

    #[test]
    fn mask_byte_bars_match_the_eight_span_integral() {
        // The CPU stamps 8 * f32(width/8). Official WebGPU adds the same
        // rounded span eight times. These must be the same bits for every
        // FreeType coverage byte, including two adjacent partial pixels.
        let mut workspace = RasterWorkspace::default();
        for coverage in 1u16..=255 {
            let width = f64::from(coverage) / 255.;
            let contour = bar(width);
            let stamped =
                try_rasterize(std::slice::from_ref(&contour), Rect::new(0, 0, 1, 1), false)
                    .unwrap()
                    .data[0];
            let mut scanned = 0f32;
            workspace
                .area_spans(
                    std::slice::from_ref(&contour),
                    Rect::new(0, 0, 1, 1),
                    false,
                    |_row, left, right| {
                        scanned += ((right.min(1.) - left.max(0.)).max(0.) / 8.) as f32;
                        Ok(true)
                    },
                )
                .unwrap();
            assert_eq!(
                stamped.to_bits(),
                scanned.to_bits(),
                "coverage {coverage} stamp {stamped} scan {scanned}"
            );
        }
        let pair = [bar(40. / 255.), {
            let mut contour = bar(200. / 255.);
            for point in &mut contour.points {
                point.x += 1.;
            }
            contour
        }];
        let stamped = try_rasterize(&pair, Rect::new(0, 0, 2, 1), false).unwrap();
        let mut scanned = [0f32; 2];
        workspace
            .area_spans(&pair, Rect::new(0, 0, 2, 1), false, |_row, left, right| {
                for (pixel, sample) in scanned.iter_mut().enumerate() {
                    let x = pixel as f64;
                    *sample += ((right.min(x + 1.) - left.max(x)).max(0.) / 8.) as f32;
                }
                Ok(true)
            })
            .unwrap();
        assert_eq!(stamped.data[0].to_bits(), scanned[0].to_bits());
        assert_eq!(stamped.data[1].to_bits(), scanned[1].to_bits());
    }

    #[test]
    fn clipped_smooth_fill_preserves_full_polygon_winding_and_coverage() {
        use crate::math::{Rect, Transform};
        use crate::path::Path;
        let path = Path::superellipse_rectangle(4000., 4000., [2000.; 4], 1.);
        for m in [
            Transform([32., 0., 0., 32., -119400.25, -7900.375]),
            Transform([-32., 8., 15., 4., 115500.25, -34300.375]),
            Transform([1., 0., 0., 1., -1970.125, -1970.375]),
        ] {
            let full = path.flatten(m, 1. / 64.).unwrap();
            for guard in [
                Rect::new(0, 0, 64, 64),
                Rect::new(-64, -64, 128, 128),
                Rect::new(47, -21, 64, 64),
            ] {
                let clipped = path.flatten_for_fill(m, 1. / 64., guard, false).unwrap();
                for evenodd in [true, false] {
                    let expected = rasterize(&full, guard, evenodd);
                    let actual = rasterize(&clipped, guard, evenodd);
                    assert_eq!(
                        actual.data, expected.data,
                        "{m:?}, {guard:?}, evenodd={evenodd}"
                    );
                }
                assert!(clipped[0].points.len() < 100);
                assert!(full[0].points.len() > 100);
            }
        }
    }

    #[test]
    fn clipped_compound_smooth_contours_preserve_holes_in_all_quadrants() {
        use crate::math::{Point, Rect, Transform};
        use crate::path::{Command, Path};
        let mut path = Path::superellipse_rectangle(4000., 4000., [2000.; 4], 1.);
        let mut inner = Path::superellipse_rectangle(3000., 3000., [1500.; 4], 1.);
        for command in &mut inner.commands {
            match command {
                Command::Move(p) | Command::Line(p) => *p = *p + Point::new(500., 500.),
                Command::SmoothCorner(corner) => {
                    corner.center = corner.center + Point::new(500., 500.)
                }
                _ => {}
            }
        }
        path.commands.extend(inner.commands);
        let diagonal = 1500. * 2_f64.powf(-0.2);
        for offset in [
            Point::new(diagonal, diagonal),
            Point::new(-diagonal, diagonal),
            Point::new(-diagonal, -diagonal),
            Point::new(diagonal, -diagonal),
        ] {
            let center = Point::new(2000., 2000.) + offset;
            let m = Transform([
                32.,
                0.,
                0.,
                32.,
                31.5 - center.x * 32.,
                31.5 - center.y * 32.,
            ]);
            let guard = Rect::new(0, 0, 64, 64);
            let full = path.flatten(m, 1. / 64.).unwrap();
            let clipped = path.flatten_for_fill(m, 1. / 64., guard, false).unwrap();
            for evenodd in [true, false] {
                assert_eq!(
                    rasterize(&full, guard, evenodd).data,
                    rasterize(&clipped, guard, evenodd).data
                );
            }
        }
    }
}

#[cfg(test)]
mod intersect_tests {
    use super::*;
    use std::sync::Arc;
    fn mask(rect: Rect, f: impl Fn(i32, i32) -> u8) -> SampleMasks {
        let mut data = Vec::with_capacity(rect.pixels());
        for y in rect.y..rect.bottom() {
            for x in rect.x..rect.right() {
                data.push(f(x, y));
            }
        }
        SampleMasks {
            rect,
            data: Arc::new(data),
        }
    }
    fn reference(a: &SampleMasks, b: &SampleMasks) -> SampleMasks {
        let rect = a.rect.intersect(b.rect);
        let mut data = vec![0_u8; rect.pixels()];
        for y in rect.y..rect.bottom() {
            for x in rect.x..rect.right() {
                if let (Some(out), Some(ai), Some(bi)) =
                    (rect.index(x, y), a.rect.index(x, y), b.rect.index(x, y))
                {
                    data[out] = a.data[ai] & b.data[bi];
                }
            }
        }
        SampleMasks {
            rect,
            data: Arc::new(data),
        }
    }
    #[test]
    fn intersect_matches_reference_across_origins_and_overlaps() {
        let cases = [
            (Rect::new(-100, -50, 64, 48), Rect::new(-80, -20, 50, 60)),
            (Rect::new(0, 0, 10, 10), Rect::new(20, 0, 5, 5)),
            (Rect::new(-5, -5, 10, 12), Rect::new(-5, -5, 10, 12)),
            (Rect::new(7, -9, 33, 17), Rect::new(-4, -3, 80, 40)),
            (Rect::new(0, 0, 1, 9), Rect::new(0, 4, 1, 5)),
        ];
        for (ar, br) in cases {
            let a = mask(ar, |x, y| {
                (x as u8).wrapping_mul(37) ^ (y as u8).wrapping_mul(11)
            });
            let b = mask(br, |x, y| (x as u8).wrapping_mul(17).wrapping_add(y as u8));
            let expected = reference(&a, &b);
            let actual = a.intersect(&b);
            assert_eq!(actual.rect, expected.rect);
            assert_eq!(*actual.data, *expected.data);
        }
    }
}

#[cfg(test)]
mod coverage_quantize_tests {
    use super::quantize_coverage;

    #[test]
    fn dyadic_quantization_matches_original_formula_bit_for_bit() {
        for value in [
            0.0f32,
            -0.0,
            0.25,
            0.5,
            0.75,
            1.0,
            0.125,
            0.3,
            0.9,
            1.25,
            -0.25,
            f32::NAN,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::MIN_POSITIVE,
        ] {
            let expected = (value * 255.).round_ties_even() / 255.;
            assert_eq!(
                quantize_coverage(value).to_bits(),
                expected.to_bits(),
                "{value:?}"
            );
        }
    }

    #[test]
    fn area_rectangle_extreme_coords_mask_row_slice_and_safe_sample_queries_do_not_panic() {
        use super::*;
        // Partial vertical coverage row with x0 = i32::MIN and extreme min bound must not underflow.
        let x0 = f64::from(i32::MIN);
        let contour = Contour {
            closed: true,
            points: vec![
                Point::new(x0, 0.25),
                Point::new(4.0, 0.25),
                Point::new(4.0, 0.75),
                Point::new(x0, 0.75),
            ],
        };
        let limit = Rect::new(0, 0, 4, 1);
        let mask = try_rasterize(&[contour], limit, false).expect("extreme-left rectangle");
        assert_eq!(mask.rect, limit);
        for x in 0..4 {
            assert!((mask.data[x] - 0.5).abs() < 1e-6, "x={x} val={}", mask.data[x]);
        }

        // Mask::row_slice with len == 0 still checks bounds inside self.rect, including at i32::MIN.
        let min_mask = Mask {
            rect: Rect::new(i32::MIN, 0, 4, 1),
            data: vec![0.5; 4],
        };
        assert_eq!(min_mask.row_slice(999_999, 999_999, 0), None);
        assert_eq!(min_mask.row_slice(0, i32::MIN + 4, 0), None);
        assert_eq!(min_mask.row_slice(0, i32::MIN, 0), Some(&[][..]));
        assert_eq!(min_mask.row_slice(0, i32::MIN, 4), Some(&[0.5; 4][..]));

        // SampleMasks::at / plane and try_at / try_plane fail closed without panicking.
        let samples = RasterWorkspace::default()
            .samples(&[], Rect::new(0, 0, 2, 2), false)
            .unwrap();
        assert_eq!(samples.at(4, 0, 0), 0.0);
        assert_eq!(samples.try_at(4, 0, 0), None);
        assert!(samples.try_plane(4).is_none());
        assert_eq!(samples.plane(4).at(0, 0), 0.0);
        assert!(samples.try_plane(0).is_some());

        // Public rasterize fails closed to empty Mask on non-finite contours without panicking.
        let bad = Contour {
            closed: true,
            points: vec![
                Point::new(f64::NAN, 0.),
                Point::new(10., 0.),
                Point::new(10., 10.),
            ],
        };
        assert!(try_rasterize(&[bad.clone()], Rect::new(0, 0, 10, 10), false).is_err());
        let empty = rasterize(&[bad], Rect::new(0, 0, 10, 10), false);
        assert!(empty.rect.empty() && empty.data.is_empty());
    }
}
