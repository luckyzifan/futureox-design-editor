use super::{exact_sample_span, nonzero};

pub(super) fn filter_owned_line<const CHANNELS: usize>(
    source_line: &[[f32; CHANNELS]],
    dest: &mut [[f32; CHANNELS]],
    r: i32,
    kernel: &crate::rational_filter::RationalKernel,
    taps: &mut [f32],
    clamp_edges: bool,
    bounded: bool,
    skip: Option<(i32, i32)>,
) -> Result<(), String> {
    // Both paths write every output pixel, including skipped solid spans.
    debug_assert_eq!(source_line.len(), dest.len());
    // Exact sums do not depend on the order of the additions, and this path
    // ends in the same division and binary32 rounding as the one below.
    if skip.is_none() && exact_line_by_exponents(source_line, 2 * r + 2) {
        filter_exact_line(source_line, dest, r as usize, clamp_edges);
        return Ok(());
    }
    filter_certified_line(
        source_line,
        dest,
        r,
        kernel,
        taps,
        clamp_edges,
        bounded,
        skip,
    )
}

/// Sufficient condition for exact binary64 window sums on one line. Every
/// nonzero sample must be a non-negative normal no larger than 1. Each is then
/// `m * 2^(e - 150)` for a 24-bit integer `m`: an integer multiple of
/// `2^(min_e - 150)` below `2^(24 + max_e - min_e)`. A window holds at most
/// `2r + 2 <= 2^extra` samples while one enters before another leaves, so
/// every partial sum is an integer below `2^52` and no addition rounds. This
/// is narrower than [`exact_sample_span`], which also spends trailing zeros.
pub(super) fn exact_line_by_exponents<const CHANNELS: usize>(
    line: &[[f32; CHANNELS]],
    window: i32,
) -> bool {
    const BLOCK: usize = 64;
    let extra = 32 - ((window as u32).saturating_sub(1)).leading_zeros();
    // A zero word wraps to MAX and cannot lower the minimum. Restore
    // the original word after the reduction, keeping MAX for an all-zero
    // line. Signs, infinities and NaNs are rejected by the maximum.
    let mut hi = [0_u32; 4];
    let mut lo = [u32::MAX; 4];
    let (blocks, tail) = line.as_flattened().as_chunks::<BLOCK>();
    for block in blocks {
        let (chunks, _) = block.as_chunks::<4>();
        for chunk in chunks {
            for lane in 0..4 {
                let bits = chunk[lane].to_bits();
                hi[lane] = hi[lane].max(bits);
                lo[lane] = lo[lane].min(bits.wrapping_sub(1));
            }
        }
        if hi.iter().any(|&value| value > 0x3f80_0000) {
            return false;
        }
    }
    let mut max_bits = hi.into_iter().max().unwrap();
    let mut min_bits = lo.into_iter().min().unwrap();
    for value in tail {
        let bits = value.to_bits();
        max_bits = max_bits.max(bits);
        min_bits = min_bits.min(bits.wrapping_sub(1));
    }
    let min_nonzero_bits = min_bits.saturating_add(1);
    max_bits <= 0x3f80_0000
        && min_nonzero_bits >= 0x0080_0000
        && i64::from(max_bits >> 23) - i64::from(min_nonzero_bits >> 23) + 24 + i64::from(extra)
            <= 52
}

/// Exact lines only ([`exact_line_by_exponents`]). The window sums are exact,
/// so each pixel is the one binary64 division of the exact total followed by
/// the binary32 rounding, as in the certified single-division path. Sums lie
/// in `[0, 2r + 1]`, so the bounded clamp is the identity and is omitted.
/// Three phases keep the interior free of boundary tests.
fn filter_exact_line<const CHANNELS: usize>(
    source: &[[f32; CHANNELS]],
    dest: &mut [[f32; CHANNELS]],
    radius: usize,
    clamp_edges: bool,
) {
    if clamp_edges {
        filter_exact_edge_line::<true, CHANNELS>(source, dest, radius);
    } else {
        filter_exact_edge_line::<false, CHANNELS>(source, dest, radius);
    }
}

fn filter_exact_edge_line<const CLAMP_EDGES: bool, const CHANNELS: usize>(
    source: &[[f32; CHANNELS]],
    dest: &mut [[f32; CHANNELS]],
    radius: usize,
) {
    let len = source.len();
    if len == 0 {
        return;
    }
    let denominator = f64::from(2 * radius as i32 + 1);
    let mut sum = [0_f64; CHANNELS];
    // Window at 0: samples 0..=radius, bounded by the line or by its edge.
    // All samples satisfy `exact_line_by_exponents`, so multiplying an edge
    // sample by its exact replication count is exact in binary64 (O(1)).
    let direct_end = (radius + 1).min(len);
    for pixel in &source[..direct_end] {
        for (s, value) in sum.iter_mut().zip(pixel) {
            *s += f64::from(*value);
        }
    }
    if CLAMP_EDGES {
        if radius + 1 > len {
            let tail_repeat = f64::from((radius + 1 - len) as u32);
            for (s, value) in sum.iter_mut().zip(&source[len - 1]) {
                *s += tail_repeat * f64::from(*value);
            }
        }
        // A replicated boundary also counts the `radius` samples before 0.
        let lead_repeat = f64::from(radius as u32);
        for (s, value) in sum.iter_mut().zip(&source[0]) {
            *s += lead_repeat * f64::from(*value);
        }
    }
    let emit = |out: &mut [f32; CHANNELS], sum: &[f64; CHANNELS]| {
        *out = std::array::from_fn(|i| (sum[i] / denominator) as f32);
    };
    let step =
        |sum: &mut [f64; CHANNELS], entering: &[f32; CHANNELS], leaving: &[f32; CHANNELS]| {
            for i in 0..CHANNELS {
                sum[i] += f64::from(entering[i]);
                sum[i] -= f64::from(leaving[i]);
            }
        };
    // Leaving side still outside the line: a replicated first sample leaves,
    // or nothing does.
    let leaving = radius.min(len);
    for at in 0..leaving {
        emit(&mut dest[at], &sum);
        if CLAMP_EDGES {
            step(
                &mut sum,
                &source[(at + radius + 1).min(len - 1)],
                &source[0],
            );
        } else if let Some(entering) = source.get(at + radius + 1) {
            step(&mut sum, entering, &[0_f32; CHANNELS]);
        }
    }
    // Both sides inside the line.
    let middle_end = len.saturating_sub(radius + 1);
    if middle_end > radius {
        for ((out, entering), leaving_sample) in dest[radius..middle_end]
            .iter_mut()
            .zip(&source[2 * radius + 1..len])
            .zip(&source[..middle_end - radius])
        {
            emit(out, &sum);
            step(&mut sum, entering, leaving_sample);
        }
    }
    // Entering side beyond the line: zero outside, or the last sample.
    for (at, out) in dest.iter_mut().enumerate().skip(middle_end.max(leaving)) {
        emit(out, &sum);
        let leaving_sample = &source[at.saturating_sub(radius)];
        if CLAMP_EDGES {
            step(&mut sum, &source[len - 1], leaving_sample);
        } else {
            for (s, value) in sum.iter_mut().zip(leaving_sample) {
                *s -= f64::from(*value);
            }
        }
    }
}

/// General path: sliding sums with Higham's error bound and the exact rational
/// fallback. Non-exact lines, solid cores and every reference comparison use it.
pub(super) fn filter_certified_line<const CHANNELS: usize>(
    source_line: &[[f32; CHANNELS]],
    dest: &mut [[f32; CHANNELS]],
    r: i32,
    kernel: &crate::rational_filter::RationalKernel,
    taps: &mut [f32],
    clamp_edges: bool,
    bounded: bool,
    skip: Option<(i32, i32)>,
) -> Result<(), String> {
    let len = source_line.len() as i32;
    let domain = |value: f64| if bounded { value.clamp(0., 1.) } else { value };
    let denominator = f64::from(2 * r + 1);
    let window = f64::from(2 * r + 1);
    let exact_line = (0..CHANNELS).all(|channel| {
        exact_sample_span(source_line.iter().map(|pixel| pixel[channel]), 2 * r + 2)
    });
    let sample = |at: i32| {
        if clamp_edges && len != 0 {
            source_line[at.clamp(0, len - 1) as usize]
        } else if at >= 0 && at < len {
            source_line[at as usize]
        } else {
            [0.; CHANNELS]
        }
    };
    let certified =
        |sum: &[f64; CHANNELS], steps: i32, exact_line: bool| -> Option<[f32; CHANNELS]> {
            if exact_line {
                return Some(std::array::from_fn(|c| domain(sum[c] / denominator) as f32));
            }
            let steps = f64::from(steps.max(0));
            let mut out = [0_f32; CHANNELS];
            for c in 0..CHANNELS {
                let err = (window + 2. * steps) * f64::EPSILON * sum[c].abs().max(1.) * 8.;
                let center = sum[c] / denominator;
                let lo = domain(center - err / denominator) as f32;
                let hi = domain(center + err / denominator) as f32;
                if lo.to_bits() != hi.to_bits() {
                    return None;
                }
                out[c] = lo;
            }
            Some(out)
        };
    let mut sum = [0_f64; CHANNELS];
    let mut nonzeros = 0_usize;
    for k in -r..=r {
        let p = sample(k);
        nonzeros += usize::from(p.iter().any(|&v| nonzero(v)));
        for (i, s) in sum.iter_mut().enumerate() {
            *s += f64::from(p[i]);
        }
    }
    let mut since_sync = 0_i32;
    let mut at = 0;
    while at < len {
        if let Some((x0, x1)) = skip {
            if at == x0 {
                for fill in at..x1 {
                    dest[fill as usize] = [1.; CHANNELS];
                }
                at = x1;
                if at >= len {
                    break;
                }
                sum = [0.; CHANNELS];
                nonzeros = 0;
                for k in -r..=r {
                    let p = sample(at + k);
                    nonzeros += usize::from(p.iter().any(|&v| nonzero(v)));
                    for (i, s) in sum.iter_mut().enumerate() {
                        *s += f64::from(p[i]);
                    }
                }
                since_sync = 0;
                continue;
            }
        }
        let written = if nonzeros == 0 {
            sum = [0.; CHANNELS];
            since_sync = 0;
            Some([0_f32; CHANNELS])
        } else if let Some(values) = certified(&sum, since_sync, exact_line) {
            Some(values)
        } else {
            sum = [0.; CHANNELS];
            for k in -r..=r {
                let p = sample(at + k);
                for (i, s) in sum.iter_mut().enumerate() {
                    *s += f64::from(p[i]);
                }
            }
            since_sync = 0;
            certified(&sum, 0, exact_line)
        };
        if let Some(values) = written {
            dest[at as usize] = values;
        } else {
            for c in 0..CHANNELS {
                for (i, tap) in taps.iter_mut().enumerate() {
                    *tap = sample(at - r + i as i32)[c];
                }
                dest[at as usize][c] = domain(f64::from(kernel.convolve(taps)?)) as f32;
            }
        }
        let remove = sample(at - r);
        let add = sample(at + r + 1);
        nonzeros = nonzeros + usize::from(add.iter().any(|&v| nonzero(v)))
            - usize::from(remove.iter().any(|&v| nonzero(v)));
        for (i, s) in sum.iter_mut().enumerate() {
            *s += f64::from(add[i]);
            *s -= f64::from(remove[i]);
        }
        since_sync += 1;
        at += 1;
    }
    Ok(())
}

/// A pass has one kernel and edge policy. After the cancellation check, an
/// identical source line may reuse the already completed result. Callers
/// decline this path when a solid-core interval could depend on line position.
pub(super) fn same_row<const C: usize>(
    pixels: &[crate::blend::Pixel],
    previous: &[[f32; C]],
) -> bool {
    if pixels.len() != previous.len() || pixels.is_empty() {
        return false;
    }
    let matches = |p: &crate::blend::Pixel, prior: &[f32; C]| {
        (0..C).all(|ch| p.0[4 - C + ch].to_bits() == prior[ch].to_bits())
    };
    // Reject different interiors before walking a shared transparent margin.
    let mid = pixels.len() / 2;
    matches(&pixels[mid], &previous[mid]) && pixels.iter().zip(previous).all(|(p, v)| matches(p, v))
}

pub(super) fn repeat_column<const C: usize>(
    source: &[[f32; C]],
    dest: &mut [[f32; C]],
    column: usize,
    height: usize,
) -> bool {
    if column == 0 || height == 0 {
        return false;
    }
    let start = column * height;
    let a = &source[start - height..start];
    let b = &source[start..start + height];
    let bits = |row: &[f32; C]| row.map(f32::to_bits);
    if bits(&a[height / 2]) != bits(&b[height / 2])
        || bytemuck::cast_slice::<f32, u32>(a.as_flattened())
            != bytemuck::cast_slice::<f32, u32>(b.as_flattened())
    {
        return false;
    }
    dest.copy_within(start - height..start, start);
    true
}
