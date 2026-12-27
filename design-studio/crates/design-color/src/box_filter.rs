//! Separable in-place box filtering shared by Gaussian blur, shadows, and
//! alpha morphology. Exact dyadic scanlines use a single certified division;
//! other scanlines fall back to the rational kernel. Parallel bands run only
//! on native targets through the bounded scanline pool.
#[cfg(any(test, feature = "test-support"))]
use crate::blend::Pixel;
use crate::{blend::Surface, math::Rect};

mod box_alpha;
mod box_line;
use box_alpha::{box_pass_unit_alpha, gather_filtered_columns, scatter_filtered_columns};
#[cfg(not(target_arch = "wasm32"))]
use box_alpha::{gather_vertical_band_columns, scatter_vertical_band_columns};
#[cfg(test)]
use box_line::{exact_line_by_exponents, filter_certified_line};
use box_line::{filter_owned_line, repeat_column, same_row};

/// One-channel alpha, clamped to the unit interval. Same sums and the same
/// rounding test as the generic pass, without a per-sample closure.
#[inline(always)]
fn unit_line_at(line: &[f32], at: i32) -> f32 {
    if at >= 0 && (at as usize) < line.len() {
        line[at as usize]
    } else {
        0.
    }
}

/// Proven dyadic scanlines retain the single-division fast path. Other lines
/// need the rounding interval and rational fallback, including tiny values
/// which a sliding sum can lose when a much larger sample leaves the window.
#[inline(always)]
fn certify_unit(
    sum: f64,
    steps: i32,
    window: f64,
    denominator: f64,
    exact_line: bool,
) -> Option<f32> {
    if !sum.is_finite() {
        return None;
    }
    if exact_line {
        return Some((sum / denominator).clamp(0., 1.) as f32);
    }
    let error = (window + 2. * f64::from(steps.max(0))) * f64::EPSILON * sum.abs().max(1.) * 8.;
    let low = ((sum - error) / denominator).clamp(0., 1.) as f32;
    let high = ((sum + error) / denominator).clamp(0., 1.) as f32;
    (low.to_bits() == high.to_bits()).then_some(low)
}

#[inline(always)]
fn nonzero(value: f32) -> bool {
    value.to_bits() & 0x7fff_ffff != 0
}

// Every source is an integer multiple of its least significant binary unit.
// Bound the window plus the add-before-remove temporary to 52 integer bits.
// Those sliding sums are exact in f64; the odd box divisor leaves enough
// separation from a binary32 midpoint to preserve the final rounding.
fn exact_unit_line(line: &[f32], window: i32) -> bool {
    // Fast SIMD sufficient condition (`exact_line_by_exponents`) handles the
    // common unit-interval normal case in ~10ns before falling back to the
    // bit-exact trailing-zero span check.
    futureox_design_native_accel::exact_line_by_exponents(line, window)
        || exact_sample_span(line.iter().copied(), window)
}

/// Same dyadic span as [`exact_unit_line`], over one channel of a packed line.
fn exact_sample_span(values: impl IntoIterator<Item = f32>, window: i32) -> bool {
    let (mut smallest, mut largest) = (i32::MAX, i32::MIN);
    for value in values {
        let bits = value.to_bits();
        let magnitude = bits & 0x7fff_ffff;
        if magnitude == 0 {
            continue;
        }
        if bits >> 31 != 0 || magnitude > 1_f32.to_bits() {
            return false;
        }
        let exponent = ((bits >> 23) & 255) as i32;
        let fraction = bits & 0x7f_ffff;
        let (unit, top) = if exponent == 0 {
            (
                -149 + fraction.trailing_zeros() as i32,
                -149 + (31 - fraction.leading_zeros()) as i32,
            )
        } else {
            (
                exponent - 150 + (fraction | 0x80_0000).trailing_zeros() as i32,
                exponent - 127,
            )
        };
        smallest = smallest.min(unit);
        largest = largest.max(top);
    }
    if smallest == i32::MAX {
        return true;
    }
    let extra = 32 - ((window as u32).saturating_sub(1)).leading_zeros();
    largest - smallest + 1 + extra as i32 <= 52
}

// Vertical passes gather a bounded block of adjacent columns per row pass;
// eight columns measured best among 4/8/16 and bounds the added scratch.
const BOX_VERTICAL_BLOCK: usize = 8;

fn scratch_admitted(input: &Surface, bytes: usize) -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        input.admits_scratch(bytes)
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (input, bytes);
        false
    }
}

fn scanline_core_skip(
    rect: Rect,
    solid_core: Option<Rect>,
    horizontal: bool,
    line: i32,
    len: i32,
) -> Option<(i32, i32)> {
    let core = solid_core?;
    if len <= 0 || core.w == 0 || core.h == 0 {
        return None;
    }
    let core_x0 = i64::from(core.x);
    let core_x1 = core_x0 + i64::from(core.w);
    let core_y0 = i64::from(core.y);
    let core_y1 = core_y0 + i64::from(core.h);
    let rect_x = i64::from(rect.x);
    let rect_y = i64::from(rect.y);
    let line = i64::from(line);
    let len = i64::from(len);
    if horizontal {
        let y = rect_y + line;
        if y < core_y0 || y >= core_y1 {
            return None;
        }
        let x0 = (core_x0 - rect_x).clamp(0, len) as i32;
        let x1 = (core_x1 - rect_x).clamp(0, len) as i32;
        (x0 < x1).then_some((x0, x1))
    } else {
        let x = rect_x + line;
        if x < core_x0 || x >= core_x1 {
            return None;
        }
        let y0 = (core_y0 - rect_y).clamp(0, len) as i32;
        let y1 = (core_y1 - rect_y).clamp(0, len) as i32;
        (y0 < y1).then_some((y0, y1))
    }
}

fn store_filtered_line<const CHANNELS: usize>(
    pixels: &mut [crate::blend::Pixel],
    values: &[[f32; CHANNELS]],
) {
    for (pixel, value) in pixels.iter_mut().zip(values) {
        for c in 0..CHANNELS {
            pixel.0[4 - CHANNELS + c] = value[c];
        }
    }
}

fn load_filtered_line<const CHANNELS: usize>(
    pixels: &[crate::blend::Pixel],
    values: &mut [[f32; CHANNELS]],
) {
    for (pixel, value) in pixels.iter().zip(values.iter_mut()) {
        *value = std::array::from_fn(|c| pixel.0[4 - CHANNELS + c]);
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn horizontal_band<const CHANNELS: usize>(
    pixels: &mut [crate::blend::Pixel],
    stride: usize,
    start_line: i32,
    radius: i32,
    rect: Rect,
    bounded: bool,
    solid_core: Option<Rect>,
    clamp_edges: bool,
    kernel: &crate::rational_filter::RationalKernel,
    cancel: &std::sync::atomic::AtomicBool,
    caller: bool,
) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    let mut source_line = vec![[0_f32; CHANNELS]; stride];
    let mut dest_line = vec![[0_f32; CHANNELS]; stride];
    let mut taps = vec![0_f32; (2 * radius + 1) as usize];
    for (offset, row) in pixels.chunks_exact_mut(stride).enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err(futureox_design_foundation::error_codes::PREVIEW_CANCELLED.into());
        }
        if caller && crate::render_cancellation::checkpoint().is_err() {
            cancel.store(true, Ordering::Release);
            return Err(futureox_design_foundation::error_codes::PREVIEW_CANCELLED.into());
        }
        let line = start_line + offset as i32;
        load_filtered_line::<CHANNELS>(row, &mut source_line);
        let skip = scanline_core_skip(rect, solid_core, true, line, stride as i32);
        filter_owned_line::<CHANNELS>(
            &source_line,
            &mut dest_line,
            radius,
            kernel,
            &mut taps,
            clamp_edges,
            bounded,
            skip,
        )?;
        store_filtered_line::<CHANNELS>(row, &dest_line);
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
fn parallel_box_lines<const CHANNELS: usize>(
    input: &mut Surface,
    radius: i32,
    horizontal: bool,
    bounded: bool,
    solid_core: Option<Rect>,
    clamp_edges: bool,
    kernel: &crate::rational_filter::RationalKernel,
    worker_count: usize,
    vertical_block: usize,
) -> Result<(), String> {
    use std::sync::atomic::AtomicBool;
    let rect = input.rect;
    let width = rect.w as usize;
    let height = rect.h as usize;
    let line_count = if horizontal { height } else { width };
    let band = line_count.div_ceil(worker_count);
    let cancel = AtomicBool::new(false);
    if horizontal {
        let bands: Vec<_> = input.pixels.chunks_mut(band * width).collect();
        return crate::scanline_parallel::run_bands(
            bands,
            true,
            |band_index, band_pixels, is_caller| {
                horizontal_band::<CHANNELS>(
                    band_pixels,
                    width,
                    (band_index * band) as i32,
                    radius,
                    rect,
                    bounded,
                    solid_core,
                    clamp_edges,
                    kernel,
                    &cancel,
                    is_caller,
                )
            },
        );
    }
    // One independent column band per worker. Splitting every row borrows
    // disjoint regions without cloning either the source or the result surface.
    let mut bands: Vec<_> = (0..line_count.div_ceil(band))
        .map(|_| Vec::with_capacity(height))
        .collect();
    for row in input.pixels.chunks_exact_mut(width) {
        for (rows, block) in bands.iter_mut().zip(row.chunks_mut(band)) {
            rows.push(block);
        }
    }
    crate::scanline_parallel::run_bands(bands, true, |index, mut rows, is_caller| {
        vertical_band::<CHANNELS>(
            &mut rows,
            index * band,
            vertical_block,
            radius,
            rect,
            bounded,
            solid_core,
            clamp_edges,
            kernel,
            &cancel,
            is_caller,
        )
    })
}

#[cfg(not(target_arch = "wasm32"))]
fn vertical_band<const CHANNELS: usize>(
    rows: &mut [&mut [crate::blend::Pixel]],
    start: usize,
    column_block: usize,
    radius: i32,
    rect: Rect,
    bounded: bool,
    solid_core: Option<Rect>,
    clamp_edges: bool,
    kernel: &crate::rational_filter::RationalKernel,
    cancel: &std::sync::atomic::AtomicBool,
    caller: bool,
) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    let length = rows.len();
    let columns = rows[0].len();
    let capacity = column_block * length;
    let mut source_lines = vec![[0_f32; CHANNELS]; capacity];
    let mut dest_lines = vec![[0_f32; CHANNELS]; capacity];
    let mut taps = vec![0_f32; (2 * radius + 1) as usize];
    let check_cancel = |caller: bool| -> Result<(), String> {
        if cancel.load(Ordering::Relaxed) {
            return Err(futureox_design_foundation::error_codes::PREVIEW_CANCELLED.into());
        }
        if caller && crate::render_cancellation::checkpoint().is_err() {
            cancel.store(true, Ordering::Release);
            return Err(futureox_design_foundation::error_codes::PREVIEW_CANCELLED.into());
        }
        Ok(())
    };
    let mut base = 0;
    while base < columns {
        let count = column_block.min(columns - base);
        check_cancel(caller)?;
        gather_vertical_band_columns(rows, base, count, length, &mut source_lines);
        for c in 0..count {
            if c > 0
                && let Err(error) = check_cancel(caller)
            {
                scatter_vertical_band_columns(rows, base, c, length, &dest_lines);
                return Err(error);
            }
            if solid_core.is_none() && repeat_column(&source_lines, &mut dest_lines, c, length) {
                continue;
            }
            let line = (start + base + c) as i32;
            let skip = scanline_core_skip(rect, solid_core, false, line, length as i32);
            let result = {
                let source = &source_lines[c * length..(c + 1) * length];
                let dest = &mut dest_lines[c * length..(c + 1) * length];
                filter_owned_line::<CHANNELS>(
                    source,
                    dest,
                    radius,
                    kernel,
                    &mut taps,
                    clamp_edges,
                    bounded,
                    skip,
                )
            };
            if let Err(error) = result {
                scatter_vertical_band_columns(rows, base, c, length, &dest_lines);
                return Err(error);
            }
        }
        scatter_vertical_band_columns(rows, base, count, length, &dest_lines);
        base += count;
    }
    Ok(())
}

// Authoritative binary64 three-box radius selection, shared with both browsers.
pub fn gaussian_box_radii(sigma: f64) -> Result<[u32; 3], String> {
    gaussian_box_radii_bounded(sigma, 512.)
}

/// Native streamed display plans have a separate, bounded six-pass domain.
/// This does not widen the ordinary whole-surface or export admission.
pub fn gaussian_box_radii_region(sigma: f64) -> Result<[u32; 3], String> {
    gaussian_box_radii_bounded(sigma, 1024.)
}

pub fn gaussian_box_radii_bounded(sigma: f64, limit: f64) -> Result<[u32; 3], String> {
    if !sigma.is_finite() || !(0. ..=limit).contains(&sigma) {
        return Err(format!("Gaussian sigma must be in [0,{limit}]"));
    }
    let radii = gaussian_box_radii_for_lattice(sigma)?;
    if radii.iter().any(|r| f64::from(*r) > limit) {
        return Err("Gaussian box radius exceeds its surface policy".into());
    }
    Ok(radii)
}

/// Select the same three boxes without an allocation policy. The image
/// projection integrates these weights directly on the device lattice.
pub fn gaussian_box_radii_for_lattice(sigma: f64) -> Result<[u32; 3], String> {
    if !sigma.is_finite() || sigma < 0. {
        return Err("Invalid Gaussian sigma".into());
    }
    if sigma < 0.1 {
        return Ok([0; 3]);
    }
    let ideal = (4. * sigma * sigma + 1.).sqrt();
    if ideal > (2 * i64::from(u32::MAX) + 1) as f64 {
        return Err("Gaussian radius cannot be represented on the device lattice".into());
    }
    let mut lower = ideal.floor() as i64;
    if lower % 2 == 0 {
        lower -= 1;
    }
    let lower = lower.max(1);
    let upper = lower + 2;
    let width = lower as f64;
    let m = ((12. * sigma * sigma - 3. * (width * width) - 12. * width - 9.) / (-4. * width - 4.))
        .round()
        .clamp(0., 3.) as u8;
    let low = (lower - 1) / 2;
    if m == 3 {
        return Ok([low as u32; 3]);
    }
    let high = u32::try_from((upper - 1) / 2)
        .map_err(|_| "Gaussian radius cannot be represented on the device lattice")?;
    Ok(std::array::from_fn(|i| {
        if i < usize::from(m) { low as u32 } else { high }
    }))
}

/// Separable in-place rectangular box pass over premultiplied four-channel
/// pixels (`CHANNELS = 4`) or the one-channel alpha specialization
/// (`CHANNELS = 1`). `bounded` clamps every sample to the unit interval;
/// `solid_core` skips a proven constant interior on every scanline;
/// `clamp_edges` repeats the edge sample instead of extending with transparent
/// black. Exact dyadic scanlines use one division, and uncertified sums fall
/// back to the rational kernel, matching the reference evaluation bit for bit.
pub fn box_pass_with_core<const CHANNELS: usize>(
    input: &mut Surface,
    r: i32,
    horizontal: bool,
    bounded: bool,
    solid_core: Option<Rect>,
    clamp_edges: bool,
) -> Result<(), String> {
    if r < 0 || r.checked_mul(2).and_then(|v| v.checked_add(1)).is_none() {
        return Err("Invalid box blur radius".into());
    }
    if r == 0 {
        return Ok(());
    }
    if CHANNELS == 1 && bounded && !clamp_edges {
        return box_pass_unit_alpha(input, r, horizontal, solid_core);
    }
    let rect = input.rect;
    let (lines, len) = if horizontal {
        (rect.h as i32, rect.w as i32)
    } else {
        (rect.w as i32, rect.h as i32)
    };
    let kernel = crate::rational_filter::RationalKernel::uniform_box(r as u32)?;
    let tap_count = (2 * r + 1) as usize;
    #[cfg(not(target_arch = "wasm32"))]
    if lines > 0
        && len > 0
        && crate::scanline_parallel::worth(u64::from(rect.w) * u64::from(rect.h), lines as u32)
    {
        let workers = crate::scanline_parallel::workers().min(lines as usize);
        let scanlines = 2 * len as usize * std::mem::size_of::<[f32; CHANNELS]>();
        let taps = tap_count * std::mem::size_of::<f32>();
        let row_borrows = if horizontal {
            0
        } else {
            rect.h as usize * std::mem::size_of::<&mut [crate::blend::Pixel]>()
        };
        let band = (lines as usize).div_ceil(workers);
        let want = if horizontal {
            1
        } else {
            BOX_VERTICAL_BLOCK.min(band).max(1)
        };
        let base_bytes = workers * (scanlines + taps + row_borrows);
        let mut vertical_block = 1;
        let mut bytes = base_bytes;
        if want > 1 {
            let tiled_bytes = workers * (want * scanlines + taps + row_borrows);
            if scratch_admitted(input, tiled_bytes) {
                vertical_block = want;
                bytes = tiled_bytes;
            }
        }
        if scratch_admitted(input, bytes) {
            let _scratch = input.reserve_scratch::<u8>(bytes)?;
            return parallel_box_lines::<CHANNELS>(
                input,
                r,
                horizontal,
                bounded,
                solid_core,
                clamp_edges,
                &kernel,
                workers,
                vertical_block,
            );
        }
    }
    // Every pass preserves only the scanline it is about to overwrite.
    let _scratch = input.reserve_scratch::<f32>(tap_count)?;
    let mut taps = vec![0.; tap_count];
    let _line_allocation = input.reserve_scratch::<[f32; CHANNELS]>(2 * len as usize)?;
    let mut vertical_block = 1_usize;
    let mut _block_lines = None;
    if !horizontal && lines > 0 && len > 0 {
        let want = BOX_VERTICAL_BLOCK.min(lines as usize);
        if want > 1 {
            let extra_columns = 2 * (want - 1) * len as usize;
            let extra_bytes = extra_columns.saturating_mul(std::mem::size_of::<[f32; CHANNELS]>());
            if scratch_admitted(input, extra_bytes) {
                _block_lines = input.reserve_scratch::<[f32; CHANNELS]>(extra_columns)?;
                vertical_block = want;
            }
        }
    }
    let capacity = vertical_block * len as usize;
    let mut source_lines = vec![[0.; CHANNELS]; capacity];
    let mut dest_lines = vec![[0.; CHANNELS]; capacity];
    let width = rect.w as usize;
    if horizontal {
        for line in 0..lines {
            crate::render_cancellation::checkpoint()?;
            let row = line as usize * width;
            let pixels = &mut input.pixels[row..row + width];
            if line == 0 || solid_core.is_some() || !same_row(pixels, &source_lines) {
                load_filtered_line::<CHANNELS>(pixels, &mut source_lines);
                let skip = scanline_core_skip(rect, solid_core, true, line, len);
                filter_owned_line::<CHANNELS>(
                    &source_lines,
                    &mut dest_lines,
                    r,
                    &kernel,
                    &mut taps,
                    clamp_edges,
                    bounded,
                    skip,
                )?;
            }
            store_filtered_line::<CHANNELS>(pixels, &dest_lines);
        }
        return Ok(());
    }
    let height = len as usize;
    let columns = lines as usize;
    let mut base = 0;
    while base < columns {
        let count = vertical_block.min(columns - base);
        crate::render_cancellation::checkpoint()?;
        gather_filtered_columns(&input.pixels, width, base, count, height, &mut source_lines);
        for c in 0..count {
            if c > 0
                && let Err(error) = crate::render_cancellation::checkpoint()
            {
                scatter_filtered_columns(&mut input.pixels, width, base, c, height, &dest_lines);
                return Err(error);
            }
            if solid_core.is_none() && repeat_column(&source_lines, &mut dest_lines, c, height) {
                continue;
            }
            let line = (base + c) as i32;
            let skip = scanline_core_skip(rect, solid_core, false, line, len);
            let result = {
                let source = &source_lines[c * height..(c + 1) * height];
                let dest = &mut dest_lines[c * height..(c + 1) * height];
                filter_owned_line::<CHANNELS>(
                    source,
                    dest,
                    r,
                    &kernel,
                    &mut taps,
                    clamp_edges,
                    bounded,
                    skip,
                )
            };
            if let Err(error) = result {
                scatter_filtered_columns(&mut input.pixels, width, base, c, height, &dest_lines);
                return Err(error);
            }
        }
        scatter_filtered_columns(&mut input.pixels, width, base, count, height, &dest_lines);
        base += count;
    }
    Ok(())
}
#[cfg(any(test, feature = "test-support"))]
pub fn reference_box_pass(input: &Surface, r: i32, horizontal: bool) -> Result<Surface, String> {
    let rect = input.rect;
    if r < 0 || r.checked_mul(2).and_then(|v| v.checked_add(1)).is_none() {
        return Err("Invalid box blur radius".into());
    }
    if r == 0 {
        return input.try_clone();
    }
    let mut out = input.new_like(rect)?;
    let (lines, len) = if horizontal {
        (rect.h as i32, rect.w as i32)
    } else {
        (rect.w as i32, rect.h as i32)
    };
    let denominator = f64::from(2 * r + 1);
    let kernel = crate::rational_filter::RationalKernel::uniform_box(r as u32)?;
    let _scratch = input.reserve_scratch::<f32>((2 * r + 1) as usize)?;
    let mut taps = vec![0.; (2 * r + 1) as usize];
    for line in 0..lines {
        let sample = |at: i32| {
            if horizontal {
                input.at(rect.x + at, rect.y + line)
            } else {
                input.at(rect.x + line, rect.y + at)
            }
        };
        // Higham's gamma_n bound for an ordered sum: at most n operations
        // over n terms of magnitude <= M. 8*eps*n^2*M also encloses the
        // endpoint/division rounding below. Accept only when both interval
        // endpoints round to the same binary32; otherwise use exact rationals.
        let magnitude = (0..len).fold([0_f64; 4], |mut m, at| {
            for (c, value) in sample(at).0.iter().enumerate() {
                m[c] = m[c].max(f64::from(*value).abs());
            }
            m
        });
        let operations = f64::from(2 * r + 1 + 2 * len);
        let error = magnitude.map(|m| 8. * f64::EPSILON * operations * operations * m);
        let mut sum = [0_f64; 4];
        for k in -r..=r {
            let p = sample(k);
            for (i, s) in sum.iter_mut().enumerate() {
                *s += f64::from(p.0[i]);
            }
        }
        for at in 0..len {
            let index = if horizontal {
                line as usize * rect.w as usize + at as usize
            } else {
                at as usize * rect.w as usize + line as usize
            };
            let mut channels = [0.; 4];
            for c in 0..4 {
                let lo = ((sum[c] - error[c]) / denominator).clamp(0., 1.) as f32;
                let hi = ((sum[c] + error[c]) / denominator).clamp(0., 1.) as f32;
                channels[c] = if lo.to_bits() == hi.to_bits() {
                    lo
                } else {
                    for (i, tap) in taps.iter_mut().enumerate() {
                        *tap = sample(at - r + i as i32).0[c];
                    }
                    kernel.convolve(&taps)?.clamp(0., 1.)
                };
            }
            out.pixels[index] = Pixel(channels);
            let remove = sample(at - r);
            let add = sample(at + r + 1);
            for (i, s) in sum.iter_mut().enumerate() {
                *s += f64::from(add.0[i]);
                *s -= f64::from(remove.0[i]);
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
#[path = "box_filter_exact_line_tests.rs"]
mod exact_line_box_tests;

#[cfg(test)]
#[path = "box_filter_extra_tests.rs"]
mod box_filter_tests;
