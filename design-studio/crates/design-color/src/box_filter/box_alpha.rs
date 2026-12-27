use super::{
    BOX_VERTICAL_BLOCK, Rect, Surface, certify_unit, exact_unit_line, nonzero, scanline_core_skip,
    scratch_admitted, unit_line_at,
};

/// Exact unit-alpha range filter on `[start..end)` starting from an exact
/// initial sliding window sum centered at `start`.
fn filter_exact_unit_alpha_range(
    source_line: &[f32],
    radius: usize,
    start: usize,
    end: usize,
    mut write: impl FnMut(usize, f32),
) {
    let len = source_line.len();
    if start >= end || start >= len {
        return;
    }
    let end = end.min(len);
    let denominator = f64::from(2 * radius as i32 + 1);
    let mut sum = 0_f64;
    let init_lo = start.saturating_sub(radius);
    let init_hi = (start + radius + 1).min(len);
    for &value in &source_line[init_lo..init_hi] {
        sum += f64::from(value);
    }
    let left_end = radius.min(end);
    for at in start..left_end {
        write(at, (sum / denominator) as f32);
        if let Some(&entering) = source_line.get(at + radius + 1) {
            sum += f64::from(entering);
        }
    }
    let mid_start = start.max(radius);
    let mid_end = end.min(len.saturating_sub(radius + 1));
    if mid_end > mid_start {
        let mut at = mid_start;
        for (&entering, &leaving_sample) in source_line
            [mid_start + radius + 1..mid_end + radius + 1]
            .iter()
            .zip(&source_line[mid_start - radius..mid_end - radius])
        {
            write(at, (sum / denominator) as f32);
            sum += f64::from(entering);
            sum -= f64::from(leaving_sample);
            at += 1;
        }
    }
    for at in start.max(mid_end.max(left_end))..end {
        write(at, (sum / denominator) as f32);
        if at >= radius {
            sum -= f64::from(source_line[at - radius]);
        }
    }
}

/// Three-phase branchless fast path for exact unit-alpha lines (`exact_unit_line`),
/// matching [`filter_unit_alpha_line`] bit-for-bit without per-pixel bounds checks,
/// certification arithmetic, or nonzero counters.
fn filter_exact_unit_alpha_line(source_line: &[f32], radius: usize, write: impl FnMut(usize, f32)) {
    filter_exact_unit_alpha_range(source_line, radius, 0, source_line.len(), write);
}

#[inline]
fn same_unit_alpha_row(row: &[crate::blend::Pixel], prev: &[f32]) -> bool {
    if row.len() != prev.len() || row.is_empty() {
        return false;
    }
    let mid = row.len() / 2;
    row[mid].0[3].to_bits() == prev[mid].to_bits()
        && row
            .iter()
            .zip(prev)
            .all(|(p, &v)| p.0[3].to_bits() == v.to_bits())
}

#[inline]
fn repeat_unit_alpha_column(
    source: &[f32],
    dest: &mut [f32],
    column: usize,
    height: usize,
) -> bool {
    if column == 0 || height == 0 {
        return false;
    }
    let start = column * height;
    let a = &source[start - height..start];
    let b = &source[start..start + height];
    if a[height / 2].to_bits() != b[height / 2].to_bits() {
        return false;
    }
    if !a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits()) {
        return false;
    }
    dest.copy_within(start - height..start, start);
    true
}

fn filter_unit_alpha_line(
    source_line: &[f32],
    r: i32,
    kernel: &crate::rational_filter::RationalKernel,
    taps: &mut [f32],
    skip: Option<(i32, i32)>,
    write: impl FnMut(usize, f32),
) -> Result<(), String> {
    let exact_line = exact_unit_line(source_line, 2 * r + 2);
    filter_unit_alpha_line_with_exact(source_line, r, kernel, taps, skip, exact_line, write)
}

fn filter_unit_alpha_line_with_exact(
    source_line: &[f32],
    r: i32,
    kernel: &crate::rational_filter::RationalKernel,
    taps: &mut [f32],
    skip: Option<(i32, i32)>,
    exact_line: bool,
    mut write: impl FnMut(usize, f32),
) -> Result<(), String> {
    let len = source_line.len() as i32;
    let denominator = f64::from(2 * r + 1);
    let window = denominator;
    if exact_line && r > 0 {
        if let Some((x0, x1)) = skip {
            let x0 = x0.max(0) as usize;
            let x1 = (x1.max(0) as usize).min(source_line.len());
            if x0 < x1 {
                filter_exact_unit_alpha_range(source_line, r as usize, 0, x0, &mut write);
                for at in x0..x1 {
                    write(at, 1.);
                }
                filter_exact_unit_alpha_range(
                    source_line,
                    r as usize,
                    x1,
                    source_line.len(),
                    &mut write,
                );
                return Ok(());
            }
        }
        filter_exact_unit_alpha_line(source_line, r as usize, write);
        return Ok(());
    }
    let mut sum = 0_f64;
    let mut nonzeros = 0_usize;
    for k in -r..=r {
        let value = unit_line_at(source_line, k);
        sum += f64::from(value);
        nonzeros += usize::from(nonzero(value));
    }
    let mut since_sync = 0_i32;
    let mut at = 0;
    while at < len {
        if let Some((x0, x1)) = skip {
            if at == x0 {
                for fill in at..x1 {
                    write(fill as usize, 1.);
                }
                at = x1;
                if at >= len {
                    break;
                }
                sum = 0.;
                nonzeros = 0;
                for k in -r..=r {
                    let value = unit_line_at(source_line, at + k);
                    sum += f64::from(value);
                    nonzeros += usize::from(nonzero(value));
                }
                since_sync = 0;
                continue;
            }
        }
        let written = if nonzeros == 0 {
            sum = 0.;
            since_sync = 0;
            Some(0_f32)
        } else if let Some(value) = certify_unit(sum, since_sync, window, denominator, exact_line) {
            Some(value)
        } else {
            sum = 0.;
            for k in -r..=r {
                sum += f64::from(unit_line_at(source_line, at + k));
            }
            since_sync = 0;
            certify_unit(sum, 0, window, denominator, exact_line)
        };
        if let Some(value) = written {
            write(at as usize, value);
        } else {
            for (i, tap) in taps.iter_mut().enumerate() {
                *tap = unit_line_at(source_line, at - r + i as i32);
            }
            let value = f64::from(kernel.convolve(taps)?).clamp(0., 1.) as f32;
            write(at as usize, value);
        }
        let add = unit_line_at(source_line, at + r + 1);
        let remove = unit_line_at(source_line, at - r);
        nonzeros = nonzeros + usize::from(nonzero(add)) - usize::from(nonzero(remove));
        sum += f64::from(add);
        sum -= f64::from(remove);
        since_sync += 1;
        at += 1;
    }
    Ok(())
}

pub(super) fn gather_filtered_columns<const CHANNELS: usize>(
    pixels: &[crate::blend::Pixel],
    width: usize,
    base: usize,
    columns: usize,
    height: usize,
    values: &mut [[f32; CHANNELS]],
) {
    if CHANNELS == 4 {
        futureox_design_native_accel::transpose_gather_pixels_rgba(
            pixels,
            width,
            base,
            columns,
            height,
            values.as_flattened_mut(),
        );
        return;
    }
    if CHANNELS == 1 {
        futureox_design_native_accel::transpose_gather_pixels_alpha(
            pixels,
            width,
            base,
            columns,
            height,
            values.as_flattened_mut(),
        );
        return;
    }
    for row in 0..height {
        let start = row * width + base;
        for c in 0..columns {
            values[c * height + row] =
                std::array::from_fn(|ch| pixels[start + c].0[4 - CHANNELS + ch]);
        }
    }
}

pub(super) fn scatter_filtered_columns<const CHANNELS: usize>(
    pixels: &mut [crate::blend::Pixel],
    width: usize,
    base: usize,
    columns: usize,
    height: usize,
    values: &[[f32; CHANNELS]],
) {
    if CHANNELS == 4 {
        futureox_design_native_accel::transpose_scatter_pixels_rgba(
            values.as_flattened(),
            columns,
            height,
            pixels,
            width,
            base,
        );
        return;
    }
    if CHANNELS == 1 {
        futureox_design_native_accel::transpose_scatter_pixels_alpha(
            values.as_flattened(),
            columns,
            height,
            pixels,
            width,
            base,
        );
        return;
    }
    for row in 0..height {
        let start = row * width + base;
        for c in 0..columns {
            pixels[start + c].0[4 - CHANNELS..].copy_from_slice(&values[c * height + row]);
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn gather_vertical_band_columns<const CHANNELS: usize>(
    rows: &[&mut [crate::blend::Pixel]],
    base: usize,
    columns: usize,
    length: usize,
    values: &mut [[f32; CHANNELS]],
) {
    if CHANNELS == 4 {
        futureox_design_native_accel::transpose_gather_row_slices_rgba(
            rows,
            base,
            columns,
            values.as_flattened_mut(),
        );
        return;
    }
    if CHANNELS == 1 {
        futureox_design_native_accel::transpose_gather_row_slices_alpha(
            rows,
            base,
            columns,
            values.as_flattened_mut(),
        );
        return;
    }
    for (at, row) in rows.iter().enumerate() {
        let pixels = &row[base..base + columns];
        for (c, pixel) in pixels.iter().enumerate() {
            values[c * length + at] =
                std::array::from_fn(|channel| pixel.0[4 - CHANNELS + channel]);
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn scatter_vertical_band_columns<const CHANNELS: usize>(
    rows: &mut [&mut [crate::blend::Pixel]],
    base: usize,
    columns: usize,
    length: usize,
    values: &[[f32; CHANNELS]],
) {
    if CHANNELS == 4 {
        futureox_design_native_accel::transpose_scatter_row_slices_rgba(
            values.as_flattened(),
            columns,
            rows,
            base,
        );
        return;
    }
    if CHANNELS == 1 {
        futureox_design_native_accel::transpose_scatter_row_slices_alpha(
            values.as_flattened(),
            columns,
            rows,
            base,
        );
        return;
    }
    for (at, row) in rows.iter_mut().enumerate() {
        for c in 0..columns {
            row[base + c].0[4 - CHANNELS..].copy_from_slice(&values[c * length + at]);
        }
    }
}

fn scatter_unit_alpha_block(
    input: &mut Surface,
    width: usize,
    base: usize,
    columns: usize,
    height: usize,
    values: &[f32],
) {
    futureox_design_native_accel::transpose_scatter_pixels_alpha(
        values,
        columns,
        height,
        &mut input.pixels,
        width,
        base,
    );
}

#[cfg(not(target_arch = "wasm32"))]
struct UnitAlphaBand<'a> {
    r: i32,
    rect: Rect,
    solid_core: Option<Rect>,
    kernel: &'a crate::rational_filter::RationalKernel,
    cancel: &'a std::sync::atomic::AtomicBool,
}

#[cfg(not(target_arch = "wasm32"))]
fn check_unit_alpha_cancel(
    cancel: &std::sync::atomic::AtomicBool,
    caller: bool,
) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    if cancel.load(Ordering::Relaxed) {
        return Err(futureox_design_foundation::error_codes::PREVIEW_CANCELLED.into());
    }
    if caller && crate::render_cancellation::checkpoint().is_err() {
        cancel.store(true, Ordering::Release);
        return Err(futureox_design_foundation::error_codes::PREVIEW_CANCELLED.into());
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
fn horizontal_unit_alpha_band(
    row_pixels: &mut [crate::blend::Pixel],
    width: usize,
    start_line: i32,
    band: &UnitAlphaBand<'_>,
    caller: bool,
) -> Result<(), String> {
    let len = width as i32;
    let mut source_line = vec![0_f32; width];
    let mut dest_line = vec![0_f32; width];
    let mut taps = vec![0_f32; (2 * band.r + 1) as usize];
    let mut prev_skip: Option<Option<(i32, i32)>> = None;
    for (offset, row) in row_pixels.chunks_exact_mut(width).enumerate() {
        check_unit_alpha_cancel(band.cancel, caller)?;
        let line = start_line + offset as i32;
        let skip = scanline_core_skip(band.rect, band.solid_core, true, line, len);
        if prev_skip == Some(skip) && same_unit_alpha_row(row, &source_line) {
            for (px, &val) in row.iter_mut().zip(&dest_line) {
                px.0[3] = val;
            }
            continue;
        }
        if let Some((x0, x1)) = skip {
            for at in 0..x0 as usize {
                source_line[at] = row[at].0[3];
            }
            source_line[x0 as usize..x1 as usize].fill(1.);
            for at in x1 as usize..width {
                source_line[at] = row[at].0[3];
            }
        } else {
            for at in 0..width {
                source_line[at] = row[at].0[3];
            }
        }
        filter_unit_alpha_line(
            &source_line,
            band.r,
            band.kernel,
            &mut taps,
            skip,
            |at, value| {
                dest_line[at] = value;
            },
        )?;
        for (px, &val) in row.iter_mut().zip(&dest_line) {
            px.0[3] = val;
        }
        prev_skip = Some(skip);
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
fn vertical_unit_alpha_band(
    rows: &mut [&mut [crate::blend::Pixel]],
    start: usize,
    column_block: usize,
    band: &UnitAlphaBand<'_>,
    caller: bool,
) -> Result<(), String> {
    let length = rows.len();
    if length == 0 {
        return Ok(());
    }
    let columns = rows[0].len();
    let capacity = column_block * length;
    let mut source_lines = vec![0_f32; capacity];
    let mut dest_lines = vec![0_f32; capacity];
    let mut taps = vec![0_f32; (2 * band.r + 1) as usize];
    let mut base = 0;
    while base < columns {
        let count = column_block.min(columns - base);
        check_unit_alpha_cancel(band.cancel, caller)?;
        futureox_design_native_accel::transpose_gather_row_slices_alpha(
            rows,
            base,
            count,
            &mut source_lines,
        );
        let mut prev_skip: Option<Option<(i32, i32)>> = None;
        for c in 0..count {
            if c > 0 {
                check_unit_alpha_cancel(band.cancel, caller)?;
            }
            let line = (start + base + c) as i32;
            let skip = scanline_core_skip(band.rect, band.solid_core, false, line, length as i32);
            if prev_skip == Some(skip)
                && repeat_unit_alpha_column(&source_lines, &mut dest_lines, c, length)
            {
                continue;
            }
            let source = &source_lines[c * length..(c + 1) * length];
            let dest = &mut dest_lines[c * length..(c + 1) * length];
            filter_unit_alpha_line(source, band.r, band.kernel, &mut taps, skip, |at, value| {
                dest[at] = value;
            })?;
            prev_skip = Some(skip);
        }
        futureox_design_native_accel::transpose_scatter_row_slices_alpha(
            &dest_lines,
            count,
            rows,
            base,
        );
        base += count;
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
fn parallel_unit_alpha(
    input: &mut Surface,
    r: i32,
    horizontal: bool,
    solid_core: Option<Rect>,
    kernel: &crate::rational_filter::RationalKernel,
    worker_count: usize,
    vertical_block: usize,
) -> Result<(), String> {
    let rect = input.rect;
    let width = rect.w as usize;
    let height = rect.h as usize;
    let line_count = if horizontal { height } else { width };
    let band = line_count.div_ceil(worker_count);
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let ctx = UnitAlphaBand {
        r,
        rect,
        solid_core,
        kernel,
        cancel: &cancel,
    };
    if horizontal {
        let bands: Vec<_> = input.pixels.chunks_mut(band * width).collect();
        return crate::scanline_parallel::run_bands(
            bands,
            true,
            |band_index, band_pixels, is_caller| {
                horizontal_unit_alpha_band(
                    band_pixels,
                    width,
                    (band_index * band) as i32,
                    &ctx,
                    is_caller,
                )
            },
        );
    }
    let mut bands: Vec<_> = (0..line_count.div_ceil(band))
        .map(|_| Vec::with_capacity(height))
        .collect();
    for row in input.pixels.chunks_exact_mut(width) {
        for (rows, block) in bands.iter_mut().zip(row.chunks_mut(band)) {
            rows.push(block);
        }
    }
    crate::scanline_parallel::run_bands(bands, true, |index, mut rows, is_caller| {
        vertical_unit_alpha_band(&mut rows, index * band, vertical_block, &ctx, is_caller)
    })
}

pub(super) fn box_pass_unit_alpha(
    input: &mut Surface,
    r: i32,
    horizontal: bool,
    solid_core: Option<Rect>,
) -> Result<(), String> {
    let rect = input.rect;
    if r <= 0 || rect.empty() {
        return Ok(());
    }
    // Fail closed and atomically before mutating any pixels if any alpha sample is non-finite.
    if input.pixels.iter().any(|p| !p.0[3].is_finite()) {
        return Err("Non-finite filter sample".into());
    }
    let (lines, len) = if horizontal {
        (rect.h as i32, rect.w as i32)
    } else {
        (rect.w as i32, rect.h as i32)
    };
    let kernel = crate::rational_filter::RationalKernel::uniform_box(r as u32)?;
    #[cfg(not(target_arch = "wasm32"))]
    if lines > 0
        && len > 0
        && crate::scanline_parallel::worth(u64::from(rect.w) * u64::from(rect.h), lines as u32)
    {
        let workers = crate::scanline_parallel::workers().min(lines as usize);
        let scanlines = 2 * len as usize * std::mem::size_of::<f32>();
        let taps_bytes = (2 * r + 1) as usize * std::mem::size_of::<f32>();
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
        let base_bytes = workers * (scanlines + taps_bytes + row_borrows);
        let mut vertical_block = 1;
        let mut bytes = base_bytes;
        if want > 1 {
            let tiled_bytes = workers * (want * scanlines + taps_bytes + row_borrows);
            if scratch_admitted(input, tiled_bytes) {
                vertical_block = want;
                bytes = tiled_bytes;
            }
        }
        if scratch_admitted(input, bytes) {
            let _scratch = input.reserve_scratch::<u8>(bytes)?;
            return parallel_unit_alpha(
                input,
                r,
                horizontal,
                solid_core,
                &kernel,
                workers,
                vertical_block,
            );
        }
    }
    let _scratch = input.reserve_scratch::<f32>((2 * r + 1) as usize)?;
    let mut taps = vec![0.; (2 * r + 1) as usize];
    let _line_allocation = input.reserve_scratch::<f32>(len as usize)?;
    let mut vertical_block = 1_usize;
    let mut _block_allocation = None;
    if !horizontal && lines > 0 && len > 0 {
        let want = BOX_VERTICAL_BLOCK.min(lines as usize);
        if want > 1 {
            let extra = (2 * want - 1) * len as usize;
            let extra_bytes = extra.saturating_mul(std::mem::size_of::<f32>());
            if scratch_admitted(input, extra_bytes) {
                _block_allocation = input.reserve_scratch::<f32>(extra)?;
                vertical_block = want;
            }
        }
    }
    let capacity = vertical_block * len as usize;
    let mut source_lines = vec![0_f32; capacity];
    let mut dest_lines = if vertical_block > 1 {
        vec![0_f32; capacity]
    } else {
        Vec::new()
    };
    let width = rect.w as usize;
    if horizontal {
        let row_bytes = (len as usize).saturating_mul(std::mem::size_of::<f32>());
        let mut _dest_row_allocation = None;
        let mut dest_row = if scratch_admitted(input, row_bytes) {
            _dest_row_allocation = input.reserve_scratch::<f32>(len as usize)?;
            vec![0_f32; len as usize]
        } else {
            Vec::new()
        };
        let mut prev_skip: Option<Option<(i32, i32)>> = None;
        for line in 0..lines {
            crate::render_cancellation::checkpoint()?;
            let skip = scanline_core_skip(rect, solid_core, true, line, len);
            let row = line as usize * width;
            if !dest_row.is_empty()
                && prev_skip == Some(skip)
                && same_unit_alpha_row(
                    &input.pixels[row..row + len as usize],
                    &source_lines[..len as usize],
                )
            {
                for at in 0..len as usize {
                    input.pixels[row + at].0[3] = dest_row[at];
                }
                continue;
            }
            // The proved core is exact alpha 1 on every pass. A horizontal line
            // can paint that span into the scratch without reading it back.
            if let Some((x0, x1)) = skip {
                for at in 0..x0 as usize {
                    source_lines[at] = input.pixels[row + at].0[3];
                }
                source_lines[x0 as usize..x1 as usize].fill(1.);
                for at in x1 as usize..len as usize {
                    source_lines[at] = input.pixels[row + at].0[3];
                }
            } else {
                for at in 0..len as usize {
                    source_lines[at] = input.pixels[row + at].0[3];
                }
            }
            if dest_row.is_empty() {
                filter_unit_alpha_line(
                    &source_lines[..len as usize],
                    r,
                    &kernel,
                    &mut taps,
                    skip,
                    |at, value| {
                        input.pixels[row + at].0[3] = value;
                    },
                )?;
            } else {
                filter_unit_alpha_line(
                    &source_lines[..len as usize],
                    r,
                    &kernel,
                    &mut taps,
                    skip,
                    |at, value| {
                        dest_row[at] = value;
                    },
                )?;
                for at in 0..len as usize {
                    input.pixels[row + at].0[3] = dest_row[at];
                }
            }
            prev_skip = Some(skip);
        }
        return Ok(());
    }
    if vertical_block == 1 {
        for line in 0..lines {
            crate::render_cancellation::checkpoint()?;
            for at in 0..len as usize {
                source_lines[at] = input.pixels[at * width + line as usize].0[3];
            }
            let skip = scanline_core_skip(rect, solid_core, false, line, len);
            filter_unit_alpha_line(
                &source_lines[..len as usize],
                r,
                &kernel,
                &mut taps,
                skip,
                |at, value| {
                    input.pixels[at * width + line as usize].0[3] = value;
                },
            )?;
        }
        return Ok(());
    }
    let height = len as usize;
    let columns = lines as usize;
    let mut base = 0;
    while base < columns {
        let count = vertical_block.min(columns - base);
        crate::render_cancellation::checkpoint()?;
        futureox_design_native_accel::transpose_gather_pixels_alpha(
            &input.pixels,
            width,
            base,
            count,
            height,
            &mut source_lines,
        );
        let mut prev_skip: Option<Option<(i32, i32)>> = None;
        for c in 0..count {
            if c > 0 {
                crate::render_cancellation::checkpoint()?;
            }
            let line = (base + c) as i32;
            let skip = scanline_core_skip(rect, solid_core, false, line, len);
            if prev_skip == Some(skip)
                && repeat_unit_alpha_column(&source_lines, &mut dest_lines, c, height)
            {
                continue;
            }
            let source = &source_lines[c * height..(c + 1) * height];
            let dest = &mut dest_lines[c * height..(c + 1) * height];
            filter_unit_alpha_line(source, r, &kernel, &mut taps, skip, |at, value| {
                dest[at] = value;
            })?;
            prev_skip = Some(skip);
        }
        scatter_unit_alpha_block(input, width, base, count, height, &dest_lines);
        base += count;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        exact_unit_line, filter_exact_unit_alpha_line, filter_unit_alpha_line,
        filter_unit_alpha_line_with_exact,
    };

    #[test]
    fn exact_unit_alpha_fast_path_matches_certified_reference_bit_for_bit() {
        for (len, radius) in [(1, 1), (5, 3), (32, 4), (128, 12), (257, 25)] {
            let line: Vec<f32> = (0..len)
                .map(|i| ((i * 37 + 11) % 256) as f32 / 255.)
                .collect();
            assert!(exact_unit_line(&line, 2 * radius + 2));
            let mut fast = vec![0_f32; len];
            filter_exact_unit_alpha_line(&line, radius as usize, |at, v| fast[at] = v);

            let kernel =
                crate::rational_filter::RationalKernel::uniform_box(radius as u32).unwrap();
            let mut taps = vec![0_f32; (2 * radius + 1) as usize];
            let mut reference = vec![0_f32; len];
            filter_unit_alpha_line_with_exact(
                &line,
                radius,
                &kernel,
                &mut taps,
                None,
                false,
                |at, v| reference[at] = v,
            )
            .unwrap();
            for i in 0..len {
                assert_eq!(
                    fast[i].to_bits(),
                    reference[i].to_bits(),
                    "len={len} radius={radius} idx={i}: fast={} ref={}",
                    fast[i],
                    reference[i]
                );
            }
            let len_i32 = len as i32;
            let skips = [(0, 1), (1, 4), (4, len_i32 - 1), (len_i32 - 3, len_i32)]
                .into_iter()
                .filter(|(x0, x1)| *x0 >= 0 && *x0 < *x1 && *x1 <= len_i32);
            for (x0, x1) in skips {
                let mut got = vec![0_f32; len];
                let mut want = vec![0_f32; len];
                let mut direct = vec![0_f32; len];
                filter_unit_alpha_line(
                    &line,
                    radius,
                    &kernel,
                    &mut taps,
                    Some((x0, x1)),
                    |at, v| got[at] = v,
                )
                .unwrap();
                filter_unit_alpha_line_with_exact(
                    &line,
                    radius,
                    &kernel,
                    &mut taps,
                    Some((x0, x1)),
                    false,
                    |at, v| want[at] = v,
                )
                .unwrap();
                filter_exact_unit_alpha_line(&line, radius as usize, |at, v| direct[at] = v);
                for i in 0..len {
                    let expected = if (i as i32) >= x0 && (i as i32) < x1 {
                        1_f32
                    } else {
                        direct[i]
                    };
                    assert_eq!(
                        got[i].to_bits(),
                        expected.to_bits(),
                        "skip fast len={len} radius={radius} skip=({x0},{x1}) idx={i}"
                    );
                    assert_eq!(
                        got[i].to_bits(),
                        want[i].to_bits(),
                        "skip ref len={len} radius={radius} skip=({x0},{x1}) idx={i}"
                    );
                }
            }
        }
    }

    #[test]
    fn serial_horizontal_unit_alpha_charges_dest_row_to_budget() {
        let rect = crate::math::Rect::new(0, 0, 64, 4);
        let radius = 3;
        let surface_bytes = rect.pixels() * std::mem::size_of::<crate::blend::Pixel>();
        let taps_bytes = (2 * radius as usize + 1) * std::mem::size_of::<f32>();
        let one_row_bytes = rect.w as usize * std::mem::size_of::<f32>();

        // Insufficient room for taps + source_lines must fail closed.
        let too_small = crate::memory::Budget::new(surface_bytes + taps_bytes + one_row_bytes - 1);
        let mut s_small = crate::blend::Surface::new_in(rect, &too_small).unwrap();
        for (i, p) in s_small.pixels.iter_mut().enumerate() {
            *p = crate::blend::Pixel([0., 0., 0., ((i * 17) % 256) as f32 / 255.]);
        }
        assert!(super::box_pass_unit_alpha(&mut s_small, radius, true, None).is_err());
        assert_eq!(too_small.usage().live_bytes, surface_bytes);

        // Room for taps + source_lines only falls back to streaming without allocating dest_row.
        let tight = crate::memory::Budget::new(surface_bytes + taps_bytes + one_row_bytes);
        let mut s_tight = crate::blend::Surface::new_in(rect, &tight).unwrap();
        s_tight.pixels.copy_from_slice(&s_small.pixels);
        super::box_pass_unit_alpha(&mut s_tight, radius, true, None).unwrap();
        assert_eq!(
            tight.usage().peak_bytes,
            surface_bytes + taps_bytes + one_row_bytes
        );
        assert_eq!(tight.usage().live_bytes, surface_bytes);

        // Room for taps + source_lines + dest_row reserves and accounts both row buffers.
        let exact = crate::memory::Budget::new(surface_bytes + taps_bytes + 2 * one_row_bytes);
        let mut s_exact = crate::blend::Surface::new_in(rect, &exact).unwrap();
        s_exact.pixels.copy_from_slice(&s_small.pixels);
        super::box_pass_unit_alpha(&mut s_exact, radius, true, None).unwrap();
        assert_eq!(
            exact.usage().peak_bytes,
            surface_bytes + taps_bytes + 2 * one_row_bytes
        );
        assert_eq!(exact.usage().live_bytes, surface_bytes);
        for (a, b) in s_tight.pixels.iter().zip(&s_exact.pixels) {
            assert_eq!(a.0[3].to_bits(), b.0[3].to_bits());
        }
    }

    #[test]
    fn unit_alpha_vertical_and_horizontal_error_leaves_surface_unmutated() {
        for (w, h, bad_col) in [(6u32, 6u32, 3usize), (12, 6, 10)] {
            for horizontal in [false, true] {
                let rect = crate::math::Rect::new(0, 0, w, h);
                let mut surface = crate::blend::Surface::new(rect).unwrap();
                for (i, p) in surface.pixels.iter_mut().enumerate() {
                    *p = crate::blend::Pixel([0.2, 0.3, 0.4, ((i * 29 + 5) % 251) as f32 / 255.]);
                }
                surface.pixels[2 * w as usize + bad_col].0[3] = f32::NAN;
                let before: Vec<[u32; 4]> =
                    surface.pixels.iter().map(|p| p.0.map(f32::to_bits)).collect();

                let err = super::box_pass_unit_alpha(&mut surface, 2, horizontal, None);
                assert!(err.is_err(), "w={w} h={h} horizontal={horizontal}");
                let after: Vec<[u32; 4]> =
                    surface.pixels.iter().map(|p| p.0.map(f32::to_bits)).collect();
                assert_eq!(
                    after, before,
                    "failed pass must not partially mutate surface pixels (w={w} h={h} horizontal={horizontal})"
                );
            }
        }
    }
}
