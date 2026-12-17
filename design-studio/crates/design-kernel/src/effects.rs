use crate::fidelity::RasterProfile;
use crate::{
    blend::{Pixel, Surface},
    math::Rect,
};

#[derive(Clone, Copy)]
pub enum BlurFilter {
    Gaussian(f64),
    IntegratedTent(f64),
    PortableTent(f64),
    LinearTent(f64),
}
impl BlurFilter {
    pub fn apply(self, surface: &Surface) -> Result<Surface, String> {
        match self {
            Self::Gaussian(sigma) => blur(surface, sigma),
            Self::LinearTent(radius) => linear_tent_blur(surface, radius, false),
            Self::IntegratedTent(radius) => tent_blur(surface, radius),
            Self::PortableTent(radius) => portable_tent_blur_edge(surface, radius, false),
        }
    }

    pub(crate) fn apply_owned(self, surface: Surface) -> Result<Surface, String> {
        match self {
            Self::Gaussian(sigma) => blur_owned::<4>(surface, sigma),
            other => other.apply(&surface),
        }
    }
}

// Convolve a unit-area tent with the source and destination pixel boxes.
// Unlike point sampling, integrating both pixels preserves small-radius energy.
// This is a separable box-spline, not a Gaussian approximation. The finite
// support and edge response are inferred from our exported Figma blur fixtures.
pub fn tent_weight(radius: f64, distance: u32) -> f64 {
    if radius <= 0. {
        return f64::from(distance == 0);
    }
    // For r <= 1, the only side coefficient is integral_0^r
    // t*(r-t)/r^2 dt = r/6. Evaluating the cubic boundary formula
    // as ((1+r)-1)^3/(6*r*r) loses tiny radii and can produce 0/0.
    if radius <= 1. {
        return match distance {
            0 => 1. - radius / 3.,
            1 => radius / 6.,
            _ => 0.,
        };
    }
    if distance == 0 {
        return (radius - 1. / 3.) / (radius * radius);
    }
    let x = f64::from(distance);
    if x + 1. <= radius {
        return (radius - x) / (radius * radius);
    }
    // Only evaluate cubics at the support boundary to avoid cancellation of
    // large, almost equal values for wide filters.
    let cube = |v: f64| v.max(0.).powi(3);
    (cube(radius + 1. - x) - 2. * cube(radius - x)) / (6. * radius * radius)
}

/// Gradient-modulated blur compositing (the decoded two-tier shader
/// semantics, CPU side): `blurred` and `sharp` are the same layer's two
/// renders; each pixel blends by the gradient-projected strength using the
/// tier weight curves.  `inverse` maps device pixels back to node space.
pub fn gradient_blur_composite(
    target: &mut Surface,
    blurred: &Surface,
    inverse: &crate::math::Transform,
    params: &crate::scene::GradientBlurParameters,
) {
    gradient_blur_composite_at(
        target,
        blurred,
        inverse,
        params,
        crate::math::Point::default(),
    );
}

/// Captured backdrop pixels can have a fractional world-space origin.
pub fn gradient_blur_composite_at(
    target: &mut Surface,
    blurred: &Surface,
    inverse: &crate::math::Transform,
    params: &crate::scene::GradientBlurParameters,
    origin: crate::math::Point,
) {
    let field = crate::gradient_blur::CompositeField::new(inverse, params);
    for y in target.rect.y..target.rect.bottom() {
        for x in target.rect.x..target.rect.right() {
            let (ti, bi) = match (target.rect.index(x, y), blurred.rect.index(x, y)) {
                (Some(a), Some(b)) => (a, b),
                _ => continue,
            };
            target.pixels[ti].0 = field.composite(
                target.pixels[ti].0,
                blurred.pixels[bi].0,
                (x as f32 + 0.5) + origin.x as f32,
                (y as f32 + 0.5) + origin.y as f32,
            );
        }
    }
}

/// Background-blur progressive mode: `start` and `end` are the backdrop
/// filtered at the two authored radii (`radius * count`). `t` is the same
/// clamped segment projection as the layer-blur composite. The layer-blur
/// weight curve is not used here; it saturates both ends onto the larger
/// radius.
pub fn gradient_endpoint_mix_at(
    start: &mut Surface,
    end: &Surface,
    inverse: &crate::math::Transform,
    params: &crate::scene::GradientBlurParameters,
    origin: crate::math::Point,
) {
    let field = crate::gradient_blur::CompositeField::new(inverse, params);
    for y in start.rect.y..start.rect.bottom() {
        for x in start.rect.x..start.rect.right() {
            let (si, ei) = match (start.rect.index(x, y), end.rect.index(x, y)) {
                (Some(a), Some(b)) => (a, b),
                _ => continue,
            };
            let px = (x as f32 + 0.5) + origin.x as f32;
            let py = (y as f32 + 0.5) + origin.y as f32;
            let t = field
                .a
                .mul_add(px, field.b.mul_add(py, field.c))
                .clamp(0., 1.);
            let left = start.pixels[si].0;
            let right = end.pixels[ei].0;
            start.pixels[si].0 =
                std::array::from_fn(|channel| left[channel] + (right[channel] - left[channel]) * t);
        }
    }
}

/// One separable tent whose radius follows the two authored endpoints.
/// The pass along the segment runs first, so a row or column of one radius
/// matches `portable_tent_blur_edge` of that radius. A horizontal segment,
/// and an exact tie, keeps horizontal-then-vertical.
pub fn variable_endpoint_tent(
    source: &Surface,
    field: &crate::gradient_blur::CompositeField,
    start_radius: f64,
    end_radius: f64,
    origin: crate::math::Point,
    clamp_edges: bool,
) -> Result<Surface, String> {
    if !(0. ..=512.).contains(&start_radius) || !(0. ..=512.).contains(&end_radius) {
        return Err("Progressive background blur radius must be in [0, 512]".into());
    }
    let mut current = source.try_clone()?;
    current.quantize_rgba8();
    let r0 = start_radius as f32;
    let r1 = end_radius as f32;
    if current.pixels.is_empty() || (r0 == r1 && r0 <= 0.) {
        return Ok(current);
    }
    // The second pass reads pixels the first pass already filtered. Those
    // pixels share this pass's radius only when the first pass ran along the
    // segment. `|b| > |a|` is a vertical segment.
    let passes = if field.b.abs() > field.a.abs() {
        [false, true]
    } else {
        [true, false]
    };
    let max_scan = current.rect.w.max(current.rect.h) as usize;
    let _scanline = current.reserve_scratch::<Pixel>(max_scan)?;
    let _prefix = current.reserve_scratch::<[f64; 4]>((max_scan + 1) * 2)?;
    let mut line_pixels = vec![Pixel::default(); max_scan];
    let mut sums = vec![[0_f64; 4]; max_scan + 1];
    let mut moments = vec![[0_f64; 4]; max_scan + 1];
    for horizontal in passes {
        let rect = current.rect;
        let (lines, len) = if horizontal {
            (rect.h as i32, rect.w as i32)
        } else {
            (rect.w as i32, rect.h as i32)
        };
        for line in 0..lines {
            crate::render_cancellation::checkpoint()?;
            for at in 0..len {
                let pixel = if horizontal {
                    current.at(rect.x + at, rect.y + line)
                } else {
                    current.at(rect.x + line, rect.y + at)
                };
                line_pixels[at as usize] = Pixel(pixel.0.map(|v| (v * 255.).round_ties_even()));
            }
            let sample = |at: i32| {
                let at = if clamp_edges {
                    at.clamp(0, len - 1)
                } else {
                    at
                };
                if at < 0 || at >= len {
                    Pixel::default()
                } else {
                    line_pixels[at as usize]
                }
            };
            for at in 0..len {
                let value = sample(at);
                for channel in 0..4 {
                    sums[at as usize + 1][channel] =
                        sums[at as usize][channel] + f64::from(value.0[channel]);
                    moments[at as usize + 1][channel] =
                        moments[at as usize][channel] + f64::from(value.0[channel]) * f64::from(at);
                }
            }
            for at in 0..len {
                let (sx, sy) = if horizontal {
                    (rect.x + at, rect.y + line)
                } else {
                    (rect.x + line, rect.y + at)
                };
                let px = sx as f32 + 0.5 + origin.x as f32;
                let py = sy as f32 + 0.5 + origin.y as f32;
                let t = field
                    .a
                    .mul_add(px, field.b.mul_add(py, field.c))
                    .clamp(0., 1.);
                let radius = f64::from(r0 + (r1 - r0) * t);
                let index = if horizontal {
                    line as usize * rect.w as usize + at as usize
                } else {
                    at as usize * rect.w as usize + line as usize
                };
                if !(radius > 0.) {
                    let sharp = sample(at).0.map(|v| v / 255.);
                    current.pixels[index] = Pixel(sharp);
                    continue;
                }
                let integer = radius.fract() == 0. && radius <= 512.;
                let reach = radius.ceil() as i32;
                let interior = (radius.floor() as i32 - 1).max(0);
                let center = if integer {
                    6. * radius - 2.
                } else {
                    tent_weight(radius, 0)
                };
                let inv_square = if integer { 6. } else { 1. / (radius * radius) };
                let mut value = sample(at).0.map(|v| f64::from(v) * center);
                if interior > 0 {
                    let lo = (at - interior).max(0) as usize;
                    let mid = at as usize;
                    let right = (at + interior + 1).min(len) as usize;
                    for channel in 0..4 {
                        let left_sum = sums[mid][channel] - sums[lo][channel];
                        let left_moment = moments[mid][channel] - moments[lo][channel];
                        let right_sum = sums[right][channel] - sums[mid + 1][channel];
                        let right_moment = moments[right][channel] - moments[mid + 1][channel];
                        value[channel] += ((radius - f64::from(at)) * left_sum
                            + left_moment
                            + (radius + f64::from(at)) * right_sum
                            - right_moment)
                            * inv_square;
                    }
                    if clamp_edges {
                        let weight = |start: i32| {
                            let count = (interior - start + 1).max(0);
                            f64::from(count)
                                * (radius - f64::from(start + interior) / 2.)
                                * inv_square
                        };
                        let left = sample(0);
                        let right = sample(len - 1);
                        for (channel, value) in value.iter_mut().enumerate() {
                            *value += f64::from(left.0[channel]) * weight(at + 1)
                                + f64::from(right.0[channel]) * weight(len - at);
                        }
                    }
                }
                for offset in (interior + 1)..=reach {
                    let weight = if integer {
                        1.
                    } else {
                        tent_weight(radius, offset as u32)
                    };
                    let a = sample(at - offset);
                    let b = sample(at + offset);
                    for (channel, value) in value.iter_mut().enumerate() {
                        *value += (f64::from(a.0[channel]) + f64::from(b.0[channel])) * weight;
                    }
                }
                let bytes = value.map(|v| {
                    let byte = if integer {
                        v / (6. * radius * radius)
                    } else {
                        v
                    };
                    (byte.clamp(0., 255.).round_ties_even() / 255.) as f32
                });
                current.pixels[index] = Pixel(bytes);
            }
        }
    }
    Ok(current)
}

/// Analytic background blur is `blur` at `sigma = radius / 2`: three rational
/// boxes. A crossfade of the two endpoint blurs matches only the ends. The
/// composed separable kernel is that stack away from the crop, so an
/// axis-aligned ramp matches `blur` of the local sigma through the interior.
pub(crate) fn variable_endpoint_gaussian(
    source: &Surface,
    projection: [f64; 3],
    start_sigma: f64,
    end_sigma: f64,
    origin: crate::math::Point,
) -> Result<Surface, String> {
    if !(0. ..=512.).contains(&start_sigma) || !(0. ..=512.).contains(&end_sigma) {
        return Err("Progressive background blur sigma must be in [0, 512]".into());
    }
    if start_sigma == end_sigma || (projection[0] == 0. && projection[1] == 0.) {
        let t = projection[2].clamp(0., 1.);
        return blur(
            source,
            if projection[0] == 0. && projection[1] == 0. {
                start_sigma + (end_sigma - start_sigma) * t
            } else {
                start_sigma
            },
        );
    }
    gaussian_ramp_kernel(source, projection, start_sigma, end_sigma, origin)
}

fn gaussian_sigma_at(
    projection: [f64; 3],
    x: i32,
    y: i32,
    origin: crate::math::Point,
    start_sigma: f64,
    end_sigma: f64,
) -> f64 {
    let px = f64::from(x) + 0.5 + origin.x;
    let py = f64::from(y) + 0.5 + origin.y;
    let t = (projection[0] * px + projection[1] * py + projection[2]).clamp(0., 1.);
    start_sigma + (end_sigma - start_sigma) * t
}

fn gaussian_ramp_kernel(
    source: &Surface,
    projection: [f64; 3],
    start_sigma: f64,
    end_sigma: f64,
    origin: crate::math::Point,
) -> Result<Surface, String> {
    let mut current = source.try_clone()?;
    let passes = if projection[1].abs() > projection[0].abs() {
        [false, true]
    } else {
        [true, false]
    };
    let mut kernels: std::collections::HashMap<[u32; 3], Vec<f64>> =
        std::collections::HashMap::new();
    for horizontal in passes {
        let rect = current.rect;
        let (lines, len) = if horizontal {
            (rect.h as i32, rect.w as i32)
        } else {
            (rect.w as i32, rect.h as i32)
        };
        let mut next = current.new_like(rect)?;
        let mut line = vec![[0_f32; 4]; len.max(0) as usize];
        for scan in 0..lines {
            crate::render_cancellation::checkpoint()?;
            for at in 0..len {
                let pixel = if horizontal {
                    current.at(rect.x + at, rect.y + scan)
                } else {
                    current.at(rect.x + scan, rect.y + at)
                };
                line[at as usize] = pixel.0;
            }
            let sample = |at: i32| {
                if at < 0 || at >= len {
                    [0_f32; 4]
                } else {
                    line[at as usize]
                }
            };
            let mut previous = [u32::MAX; 3];
            let mut weights = vec![1_f64];
            for at in 0..len {
                let (sx, sy) = if horizontal {
                    (rect.x + at, rect.y + scan)
                } else {
                    (rect.x + scan, rect.y + at)
                };
                let sigma = gaussian_sigma_at(projection, sx, sy, origin, start_sigma, end_sigma);
                let radii = gaussian_box_radii(sigma)?;
                if radii != previous {
                    if let std::collections::hash_map::Entry::Vacant(entry) = kernels.entry(radii) {
                        entry.insert(compose_gaussian_kernel(radii));
                    }
                    weights.clone_from(kernels.get(&radii).expect("kernel cached"));
                    previous = radii;
                }
                let reach = (weights.len() / 2) as i32;
                let mut acc = [0_f64; 4];
                for (index, weight) in weights.iter().enumerate() {
                    let tap = sample(at + index as i32 - reach);
                    for channel in 0..4 {
                        acc[channel] += f64::from(tap[channel]) * weight;
                    }
                }
                let index = if horizontal {
                    scan as usize * rect.w as usize + at as usize
                } else {
                    at as usize * rect.w as usize + scan as usize
                };
                next.pixels[index] = Pixel(acc.map(|value| value.clamp(0., 1.) as f32));
            }
        }
        current = next;
    }
    Ok(current)
}

fn compose_gaussian_kernel(radii: [u32; 3]) -> Vec<f64> {
    let mut kernel = vec![1_f64];
    for radius in radii {
        if radius == 0 {
            continue;
        }
        let reach = kernel.len() / 2;
        let extra = radius as usize;
        let next_reach = reach + extra;
        let denom = f64::from(2 * radius + 1);
        let mut next = vec![0_f64; next_reach * 2 + 1];
        for (index, weight) in kernel.iter().enumerate() {
            let offset = index as isize - reach as isize;
            for tap in -(extra as isize)..=extra as isize {
                next[(offset + tap + next_reach as isize) as usize] += weight / denom;
            }
        }
        kernel = next;
    }
    kernel
}

pub fn tent_blur(surface: &Surface, radius: f64) -> Result<Surface, String> {
    tent_blur_edge(surface, radius, false)
}
pub fn tent_blur_edge(
    surface: &Surface,
    radius: f64,
    clamp_edges: bool,
) -> Result<Surface, String> {
    tent_blur_impl(
        surface.try_clone()?,
        radius,
        clamp_edges,
        false,
        false,
        [None; 2],
    )
}
pub const TENT_WEIGHT_SCALE: u32 = 1 << 24;
/// Symmetric Q24 coefficients with exact unit mass. The same bytes are uploaded
/// to both GPU APIs; shaders never independently approximate fractional weights.
pub fn quantized_tent_kernel(radius: f64) -> Result<Vec<u32>, String> {
    let radius = f64::from(radius as f32);
    if !radius.is_finite() || radius <= 0. || radius > 512. {
        return Err("Portable blur radius must be in (0, 512]".into());
    }
    let mut weights: Vec<u32> = (0..=radius.ceil() as u32)
        .map(|i| (tent_weight(radius, i) * f64::from(TENT_WEIGHT_SCALE)).round_ties_even() as u32)
        .collect();
    // At r <= 512 the center exceeds 32000 units, while all side-rounding
    // errors together are <= 512 units, so this subtraction cannot underflow.
    weights[0] = TENT_WEIGHT_SCALE - 2 * weights[1..].iter().sum::<u32>();
    Ok(weights)
}
pub fn portable_tent_blur_edge(
    surface: &Surface,
    radius: f64,
    clamp_edges: bool,
) -> Result<Surface, String> {
    portable_tent_blur_with_trailing_samples(surface.try_clone()?, radius, clamp_edges, [None; 2])
}

/// Portable 2× device-grid separable tent blur with Figma's Pass-2 Q19 folded
/// dither (`|v + noise|`, clamped to `[0, 1]`, opaque alpha preserved) applied
/// immediately before Pass-2 UNORM8 quantization.
pub(crate) fn figma_dithered_tent_blur(
    surface: Surface,
    radius: f64,
    profile: RasterProfile,
) -> Result<Surface, String> {
    let radius = f64::from(radius as f32);
    // Preserve the intermediate coverage of wide separable filters. Rounding
    // the horizontal pass to a byte biases the vertical edge and tail samples.
    let wide = radius > 4.;
    tent_blur_impl_core(
        surface,
        radius,
        false,
        !wide && radius.fract() != 0. && radius > 0.,
        wide,
        Some(profile),
        [None; 2],
    )
}

/// The first tap across a flush frame edge may sample backing coverage.
/// Taps farther away retain the usual cropped-capture extension.
pub(crate) fn portable_tent_blur_with_trailing_samples(
    surface: Surface,
    radius: f64,
    clamp_edges: bool,
    trailing_samples: [Option<&[Pixel]>; 2],
) -> Result<Surface, String> {
    let radius = f64::from(radius as f32);
    tent_blur_impl(
        surface,
        radius,
        clamp_edges,
        radius > 0. && radius <= 512. && radius.fract() != 0.,
        false,
        trailing_samples,
    )
}
pub fn linear_tent_blur(
    surface: &Surface,
    radius: f64,
    clamp_edges: bool,
) -> Result<Surface, String> {
    crate::rational_filter::blur(surface, radius, clamp_edges)
}
pub(crate) fn linear_tent_blur_owned(
    surface: Surface,
    radius: f64,
    clamp_edges: bool,
) -> Result<Surface, String> {
    crate::rational_filter::blur_owned(surface, radius, clamp_edges)
}
fn tent_blur_impl(
    current: Surface,
    radius: f64,
    clamp_edges: bool,
    portable: bool,
    linear: bool,
    trailing_samples: [Option<&[Pixel]>; 2],
) -> Result<Surface, String> {
    tent_blur_impl_core(
        current,
        radius,
        clamp_edges,
        portable,
        linear,
        None,
        trailing_samples,
    )
}
fn tent_blur_impl_core(
    mut current: Surface,
    radius: f64,
    clamp_edges: bool,
    portable: bool,
    linear: bool,
    dither_pass2: Option<RasterProfile>,
    trailing_samples: [Option<&[Pixel]>; 2],
) -> Result<Surface, String> {
    if radius <= 0. || current.pixels.is_empty() {
        return Ok(current);
    }
    let reach = radius.ceil() as i32;
    let interior = (radius.floor() as i32 - 1).max(0);
    // At integer radii the integrated coefficients have the exact common
    // denominator 6*r*r: center 6*r-2, interior 6*(r-i), endpoints 1.
    // UNORM8 input and integer-valued moments avoid half-way float drift, and
    // agree with the integer accumulator used by both GPU shaders.
    let integer = !linear && radius.fract() == 0. && radius <= 512.;
    let kernel =
        portable.then(|| quantized_tent_kernel(radius).expect("bounded finite portable radius"));
    let (center_error, side_error) = kernel.as_ref().map_or((0., 0.), |weights| {
        let delta = |i: usize| {
            (f64::from(weights[i]) / f64::from(TENT_WEIGHT_SCALE) - tent_weight(radius, i as u32))
                .abs()
        };
        (
            delta(0),
            (1..weights.len()).map(delta).fold(0_f64, f64::max),
        )
    });
    let center = if integer {
        6. * radius - 2.
    } else {
        tent_weight(radius, 0)
    };
    let inv_square = if integer { 6. } else { 1. / (radius * radius) };
    let boundary: Vec<_> = ((interior + 1)..=reach)
        .map(|i| {
            (
                i,
                if integer {
                    1.
                } else {
                    tent_weight(radius, i as u32)
                },
            )
        })
        .collect();
    // The caller owns this plane. A second full clone, then another
    // destination, is what pushed a radius-64 shadow past the ledger.
    if !linear {
        current.quantize_rgba8();
    }
    // Both passes share one scanline snapshot and write back in place.
    // Prefix index 0 stays zero; the fill loop rewrites 1..=len each pass.
    let max_scan = current.rect.w.max(current.rect.h) as usize;
    let _scanline = current.reserve_scratch::<Pixel>(max_scan)?;
    let _prefix = current.reserve_scratch::<[f64; 4]>((max_scan + 1) * 2)?;
    let mut line_pixels = vec![Pixel::default(); max_scan];
    let mut sums = vec![[0_f64; 4]; max_scan + 1];
    let mut moments = vec![[0_f64; 4]; max_scan + 1];
    let sample_value = |p: Pixel| {
        if integer || portable {
            Pixel(p.0.map(|v| (v * 255.).round_ties_even()))
        } else {
            p
        }
    };
    for horizontal in [true, false] {
        let output_profile = if horizontal { None } else { dither_pass2 };
        let rect = current.rect;
        let (lines, len) = if horizontal {
            (rect.h as i32, rect.w as i32)
        } else {
            (rect.w as i32, rect.h as i32)
        };
        // Conservative rounding guard: only pixels whose nearest half-byte lies
        // inside this conservative error interval need the exact integer dot
        // product. The common path retains O(1) prefix moments per pixel.
        let arithmetic_error =
            64. * f64::EPSILON * 255. * (f64::from(len + reach) + 1.).powi(2) * inv_square.max(1.);
        let coarse_error =
            255. * (center_error + 2. * f64::from(reach) * side_error) + arithmetic_error;
        // The tent is linear away from its center/support boundary. Prefix sums
        // of color and its first moment integrate that entire interval in O(1).
        // f64 prevents cancellation from the first moments on long scanlines.
        // Scratch is O(scanline length); work no longer grows with blur radius.
        for line in 0..lines {
            crate::render_cancellation::checkpoint()?;
            for at in 0..len {
                let pixel = if horizontal {
                    current.at(rect.x + at, rect.y + line)
                } else {
                    current.at(rect.x + line, rect.y + at)
                };
                line_pixels[at as usize] = sample_value(pixel);
            }
            let sample = |at: i32| {
                let at = if clamp_edges {
                    at.clamp(0, len - 1)
                } else {
                    at
                };
                if at < 0 || at >= len {
                    Pixel::default()
                } else {
                    line_pixels[at as usize]
                }
            };
            let guard = trailing_samples[usize::from(!horizontal)]
                .and_then(|edge| edge.get(line as usize))
                .copied()
                .map(sample_value);
            for at in 0..len {
                let value = sample(at);
                let i = at as usize;
                for c in 0..4 {
                    sums[i + 1][c] = sums[i][c] + f64::from(value.0[c]);
                    moments[i + 1][c] = moments[i][c] + f64::from(value.0[c]) * f64::from(at);
                }
            }
            for at in 0..len {
                let mut value = sample(at).0.map(|v| f64::from(v) * center);
                if interior > 0 {
                    let lo = (at - interior).max(0) as usize;
                    let mid = at as usize;
                    let right = (at + interior + 1).min(len) as usize;
                    for c in 0..4 {
                        let left_sum = sums[mid][c] - sums[lo][c];
                        let left_moment = moments[mid][c] - moments[lo][c];
                        let right_sum = sums[right][c] - sums[mid + 1][c];
                        let right_moment = moments[right][c] - moments[mid + 1][c];
                        value[c] += ((radius - f64::from(at)) * left_sum
                            + left_moment
                            + (radius + f64::from(at)) * right_sum
                            - right_moment)
                            * inv_square;
                    }
                    if clamp_edges {
                        let weight = |start: i32| {
                            let count = (interior - start + 1).max(0);
                            f64::from(count)
                                * (radius - f64::from(start + interior) / 2.)
                                * inv_square
                        };
                        let left = sample(0);
                        let right = sample(len - 1);
                        for (c, value) in value.iter_mut().enumerate() {
                            *value += f64::from(left.0[c]) * weight(at + 1)
                                + f64::from(right.0[c]) * weight(len - at);
                        }
                    }
                }
                for &(offset, weight) in &boundary {
                    let a = sample(at - offset);
                    let b = sample(at + offset);
                    for (c, v) in value.iter_mut().enumerate() {
                        *v += (f64::from(a.0[c]) + f64::from(b.0[c])) * weight;
                    }
                }
                if let Some(guard) = guard
                    && len - at <= reach
                {
                    let offset = len - at;
                    let weight = if integer {
                        if offset == reach {
                            1.
                        } else {
                            6. * (radius - f64::from(offset))
                        }
                    } else {
                        tent_weight(radius, offset as u32)
                    };
                    let border = sample(len);
                    for (c, value) in value.iter_mut().enumerate() {
                        *value += (f64::from(guard.0[c]) - f64::from(border.0[c])) * weight;
                    }
                }
                let index = if horizontal {
                    line as usize * rect.w as usize + at as usize
                } else {
                    at as usize * rect.w as usize + line as usize
                };
                if linear {
                    let filtered = Pixel(value.map(|v| v as f32));
                    current.pixels[index] = if let Some(profile) = output_profile {
                        figma_dithered_pixel(filtered, rect.x + line, rect.y + at, profile)?
                    } else {
                        filtered
                    };
                    continue;
                }
                let bytes = value.map(|v| {
                    let byte = if integer {
                        v / (6. * radius * radius)
                    } else if portable {
                        v
                    } else {
                        v * 255.
                    };
                    byte.clamp(0., 255.)
                });
                let uncertain = kernel.is_some()
                    && bytes.iter().enumerate().any(|(c, b)| {
                        let distance = ((b - b.floor()) - 0.5).abs();
                        if distance > coarse_error {
                            return false;
                        }
                        // Nonnegative byte inputs let prefix sums bound the weight
                        // error using actual signal mass, not 255 at every tap.
                        let center = f64::from(sample(at).0[c]);
                        let lo = (at - reach).max(0) as usize;
                        let hi = (at + reach + 1).min(len) as usize;
                        let mut sides = sums[hi][c] - sums[lo][c] - center;
                        if clamp_edges {
                            sides += f64::from((reach - at).max(0)) * f64::from(sample(0).0[c]);
                            sides += f64::from((at + reach + 1 - len).max(0))
                                * f64::from(sample(len - 1).0[c]);
                        }
                        if let Some(guard) = guard
                            && len - at <= reach
                        {
                            sides += f64::from((guard.0[c] - sample(len).0[c]).max(0.));
                        }
                        distance <= center_error * center + side_error * sides + arithmetic_error
                    });
                if let Some(weights) = kernel.as_ref().filter(|_| uncertain) {
                    let center = sample(at).0;
                    let mut exact = center.map(|v| v as u32 * weights[0]);
                    for (offset, weight) in weights.iter().enumerate().skip(1) {
                        let a = sample(at - offset as i32).0;
                        let right = at + offset as i32;
                        let b = if right == len {
                            guard.unwrap_or_else(|| sample(right))
                        } else {
                            sample(right)
                        }
                        .0;
                        for c in 0..4 {
                            exact[c] += (a[c] as u32 + b[c] as u32) * weight;
                        }
                    }
                    if let Some(profile) = output_profile {
                        let scale = 255. * f64::from(TENT_WEIGHT_SCALE);
                        let unit = exact.map(|n| (f64::from(n) / scale) as f32);
                        current.pixels[index] =
                            figma_dithered_pixel(Pixel(unit), rect.x + line, rect.y + at, profile)?;
                    } else {
                        // sum(weights) == 2^24; max total == 255*2^24 < u32::MAX.
                        current.pixels[index] = Pixel(exact.map(|n| {
                            let q = n >> 24;
                            let r = n & 0xffffff;
                            (q + u32::from(r > 0x800000 || (r == 0x800000 && q % 2 == 1))) as f32
                                / 255.
                        }));
                    }
                } else if let Some(profile) = output_profile {
                    let unit = bytes.map(|b| (b / 255.) as f32);
                    current.pixels[index] =
                        figma_dithered_pixel(Pixel(unit), rect.x + line, rect.y + at, profile)?;
                } else {
                    current.pixels[index] = Pixel(bytes.map(|b| b.round_ties_even() as f32 / 255.));
                }
            }
        }
    }
    Ok(current)
}

pub(crate) fn figma_dithered_pixel(
    pixel: Pixel,
    px: i32,
    py: i32,
    profile: RasterProfile,
) -> Result<Pixel, String> {
    let alpha = pixel.0[3];
    if !(alpha > 0.) {
        return Ok(Pixel::default());
    }
    let phase = [px.rem_euclid(512) as u32, py.rem_euclid(512) as u32];
    // The exporters use the same 2× lattice and folding rule, but different
    // sine arithmetic. Coverage, filter weights and UNORM rounding are shared.
    let noise = if profile == RasterProfile::FigmaMcp {
        crate::figma_gradient::software_dither_offset(phase)
    } else {
        crate::figma_gradient::dither_offset(phase).map_err(|error| error.to_string())?
    };
    let mut rgba = pixel
        .0
        .map(|value| (value.clamp(0., 1.) + noise).abs().min(1.));
    if alpha >= 1. {
        rgba[3] = 1.;
    }
    let mut codes = rgba.map(crate::figma_sampling::encode_unorm8);
    let alpha_code = codes[3];
    for color in &mut codes[..3] {
        *color = (*color).min(alpha_code);
    }
    Ok(Pixel(codes.map(|code| f32::from(code) / 255.)))
}

/// Apply Figma's 2× device-lattice folded Q19 dither to complete 2×2 export
/// pairs whose entire `(2*reach + 2) × (2*reach + 2)` tent support in `source`
/// is opaque (`alpha == 1`) and constant. Runs in `O(width * height)` time.
pub(crate) fn apply_figma_uniform_opaque_dither(
    source: &Surface,
    target: &mut Surface,
    radius: f64,
    profile: RasterProfile,
) -> Result<(), String> {
    let rect = source.rect;
    debug_assert_eq!(rect, target.rect);
    let reach = (radius as f32).ceil().max(0.) as i32;
    let span = (2 * reach + 2) as usize;
    let w = rect.w.max(0) as usize;
    let h = rect.h.max(0) as usize;
    if w < span || h < span {
        return Ok(());
    }
    let _scratch = source.reserve_scratch::<(u32, [f32; 4])>(w)?;
    let mut v_run = vec![0_u32; w];
    let mut prev_color = vec![[0_f32; 4]; w];
    for ry in 0..h {
        crate::render_cancellation::checkpoint()?;
        let row = &source.pixels[ry * w..(ry + 1) * w];
        let mut h_run = 0_usize;
        for rx in 0..w {
            let p = row[rx].0;
            if p[3] == 1. {
                h_run = if rx > 0 && p == row[rx - 1].0 {
                    h_run + 1
                } else {
                    1
                };
            } else {
                h_run = 0;
            }
            if rx + 1 < span {
                continue;
            }
            let start_rx = rx + 1 - span;
            if h_run >= span {
                v_run[start_rx] = if ry > 0 && v_run[start_rx] > 0 && prev_color[start_rx] == p {
                    v_run[start_rx] + 1
                } else {
                    1
                };
                prev_color[start_rx] = p;
            } else {
                v_run[start_rx] = 0;
            }
            if ry + 1 >= span && v_run[start_rx] as usize >= span {
                let start_ry = ry + 1 - span;
                let px0 = rect.x + (start_rx + reach as usize) as i32;
                let py0 = rect.y + (start_ry + reach as usize) as i32;
                if px0.rem_euclid(2) == 0 && py0.rem_euclid(2) == 0 {
                    let base = Pixel(p);
                    for (px, py) in [
                        (px0, py0),
                        (px0 + 1, py0),
                        (px0, py0 + 1),
                        (px0 + 1, py0 + 1),
                    ] {
                        let index = rect.index(px, py).expect("complete export pair");
                        target.pixels[index] = figma_dithered_pixel(base, px, py, profile)?;
                    }
                }
            }
        }
    }
    Ok(())
}

/// Frozen Figma exports of an opaque rectangle at device radius 4 and above
/// match the Q24 tent evaluated 7/256 of a device pixel shorter. That dyadic
/// step is exact in binary32. It moves the radius-4, 5 and 8 column
/// majorities onto the export and leaves radii 16 and 32, which already
/// match, on their current codes. Radii below 4 stay exact: shrinking them
/// flips measured half-codes the other way. Group blurs do not use this;
/// the same shift moves those frozen exports farther away.
pub(crate) fn figma_export_tent_radius(device_radius: f64) -> f64 {
    if !(device_radius.is_finite() && device_radius >= 4.) {
        return device_radius;
    }
    let adjusted = (device_radius as f32) - (7_f32 / 256.);
    if adjusted > 0. {
        f64::from(adjusted)
    } else {
        device_radius
    }
}

/// Device PNG layer filters quantize before sibling paint and clipping.
/// Native and reference compositors must agree on the radius, sample ties
/// and dither coordinates. Masks only use the radius correction.
#[derive(Clone, Copy)]
pub struct DeviceLayerBlur {
    profile: RasterProfile,
    rectangle: bool,
    uniform_dither: bool,
}

impl DeviceLayerBlur {
    pub(crate) fn for_node(
        node: &crate::scene::Node,
        profile: RasterProfile,
        compatible: bool,
    ) -> Option<Self> {
        (compatible && profile.is_device_export()).then_some(Self {
            profile,
            rectangle: node.kind == "rectangle",
            uniform_dither: node.blend != "pass-through" && node.opacity == 1.,
        })
    }

    pub fn radius(self, authored: f64) -> f64 {
        if self.rectangle {
            figma_export_tent_radius(authored)
        } else {
            authored
        }
    }

    pub fn apply(
        self,
        source: Surface,
        authored: f64,
        fixes: &mut Vec<crate::fidelity::FalseHalfFix>,
    ) -> Result<Surface, String> {
        if authored == 1. {
            return figma_portable_layer_blur(source, self.profile);
        }
        let radius = self.radius(authored);
        if self.rectangle && authored >= 4. {
            return figma_dithered_tent_blur(source, radius, self.profile);
        }
        // Record ties against the sharp layer. Final resolve may apply
        // them only if all four composited planes still have these samples.
        let means = figma_false_half_means(&source, radius);
        let mut blurred = portable_tent_blur_edge(&source, radius, false)?;
        if self.uniform_dither {
            apply_figma_uniform_opaque_dither(&source, &mut blurred, radius, self.profile)?;
        }
        if !means.is_empty() {
            fixes.extend(figma_false_half_fixes(&means, &blurred, self.profile)?);
        }
        Ok(blurred)
    }
}

/// One device-pixel tent has separable integer weights [1, 4, 1]/6.
/// The two byte-rounded passes can lose an exact half-code before the 2×2
/// export resolve. Lift those ties only when the resolved byte then equals
/// the half-up mean of the unrounded tent. Keep separate samples for clips
/// and later paint, which can cover any subset of the 2×2 group.
pub(crate) fn figma_portable_layer_blur(
    source: Surface,
    profile: RasterProfile,
) -> Result<Surface, String> {
    let mut quantized = portable_tent_blur_edge(&source, 1., false)?;
    let rect = source.rect;
    let pair_start = |edge: i32| edge + edge.rem_euclid(2);
    let bytes = |pixel: Pixel| {
        pixel
            .0
            .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() as u32)
    };
    let tent =
        |a: [u32; 4], b: [u32; 4], c: [u32; 4]| std::array::from_fn(|i| a[i] + 4 * b[i] + c[i]);
    let resolve =
        |sum| crate::figma_sampling::encode_unorm8(crate::figma_sampling::normalize_q4(sum * 4));
    for y in (pair_start(rect.y)..rect.bottom() - 1).step_by(2) {
        crate::render_cancellation::checkpoint()?;
        for x in (pair_start(rect.x)..rect.right() - 1).step_by(2) {
            let taps = [-1, 0, 1, 2].map(|dy| [-1, 0, 1, 2].map(|dx| source.at(x + dx, y + dy)));
            // A uniform neighborhood stays at its exact byte in both tent passes.
            if taps.iter().flatten().all(|p| p.0 == taps[0][0].0) {
                if taps[0][0].0[3] == 1. {
                    // Opaque uniform footprints retain folded Q19 RGB dither on
                    // the 2× export device lattice while keeping opaque alpha.
                    let base = taps[0][0];
                    for (px, py) in [(x, y), (x + 1, y), (x, y + 1), (x + 1, y + 1)] {
                        let index = rect.index(px, py).expect("complete export pair");
                        quantized.pixels[index] = figma_dithered_pixel(base, px, py, profile)?;
                    }
                }
                continue;
            }
            let [above, top, bottom, below] = taps.map(|row| {
                let [a, b, c, d] = row.map(bytes);
                [tent(a, b, c), tent(b, c, d)]
            });
            let numerators = [
                tent(above[0], top[0], bottom[0]),
                tent(above[1], top[1], bottom[1]),
                tent(top[0], bottom[0], below[0]),
                tent(top[1], bottom[1], below[1]),
            ];
            let indices = [(x, y), (x + 1, y), (x, y + 1), (x + 1, y + 1)]
                .map(|(px, py)| rect.index(px, py).expect("complete export pair"));
            let original = indices.map(|i| bytes(quantized.pixels[i]));
            let mut corrected = original;
            for channel in 0..4 {
                let exact = numerators.map(|n| n[channel]);
                let rounded = original.map(|b| b[channel]);
                let lift = std::array::from_fn::<_, 4, _>(|i| {
                    u32::from(exact[i] % 72 == 18 && rounded[i] == exact[i] / 36)
                });
                let added = lift.iter().sum::<u32>();
                if added == 0 {
                    continue;
                }
                let target = ((exact.iter().sum::<u32>() + 72) / 144) as u8;
                let sum = rounded.iter().sum::<u32>();
                if resolve(sum) < target && resolve(sum + added) == target {
                    for (pixel, increment) in corrected.iter_mut().zip(lift) {
                        pixel[channel] += increment;
                    }
                }
            }
            for (i, (before, mut after)) in
                indices.into_iter().zip(original.into_iter().zip(corrected))
            {
                if after != before {
                    let alpha = after[3];
                    for color in &mut after[..3] {
                        *color = (*color).min(alpha);
                    }
                    quantized.pixels[i] = Pixel(after.map(|code| code as f32 / 255.));
                }
            }
        }
    }
    Ok(quantized)
}

/// Separable tent sample in channel units of 0..255, with no byte rounding
/// between the two passes. Matches `tent_blur_impl(..., linear: true)`.
fn unrounded_tent_pixel(source: &Surface, radius: f64, x: i32, y: i32) -> [f64; 4] {
    let reach = radius.ceil() as i32;
    let horizontal = |at_x: i32, at_y: i32| {
        let mut acc = [0.0; 4];
        for distance in 0..=reach {
            let weight = tent_weight(radius, distance as u32);
            if weight == 0.0 {
                continue;
            }
            let sample = |px: i32| source.at(px, at_y).0.map(|value| f64::from(value));
            let add = if distance == 0 {
                sample(at_x)
            } else {
                let left = sample(at_x - distance);
                let right = sample(at_x + distance);
                std::array::from_fn(|channel| left[channel] + right[channel])
            };
            for channel in 0..4 {
                acc[channel] += add[channel] * weight;
            }
        }
        acc
    };
    let mut acc = [0.0; 4];
    for distance in 0..=reach {
        let weight = tent_weight(radius, distance as u32);
        if weight == 0.0 {
            continue;
        }
        let add = if distance == 0 {
            horizontal(x, y)
        } else {
            let above = horizontal(x, y - distance);
            let below = horizontal(x, y + distance);
            std::array::from_fn(|channel| above[channel] + below[channel])
        };
        for channel in 0..4 {
            acc[channel] += add[channel] * weight;
        }
    }
    acc
}

fn unorm_byte(value: f32) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round_ties_even() as u8
}

fn half_up_byte(mean: f64) -> u8 {
    (mean.clamp(0.0, 255.0) + 0.5).floor() as u8
}

/// `k + 0.5` in byte units. Those pairs already follow the export's ties-even
/// (and the radius-1 half-up lift). A mean that is only near a half because
/// each device pixel was rounded first is not this case.
fn exact_byte_half(mean: f64) -> bool {
    let doubled = mean * 2.0;
    let nearest = doubled.round();
    (doubled - nearest).abs() < 1.0e-3 && (nearest as i64) % 2 != 0
}

/// Straight RGBA8 of a premultiplied layer pixel after source-over onto
/// opaque black. That is the byte the export plane holds when no later
/// sibling, clip, or non-black backdrop has replaced it.
fn opaque_black_straight(pixel: Pixel) -> [u8; 4] {
    [
        unorm_byte(pixel.0[0]),
        unorm_byte(pixel.0[1]),
        unorm_byte(pixel.0[2]),
        255,
    ]
}

/// Straight RGBA8 of a pure-black premultiplied layer pixel `[0, 0, 0, a]`
/// after source-over onto opaque white.
fn opaque_white_black_alpha_straight(pixel: Pixel) -> [u8; 4] {
    let v = 255_u8.saturating_sub(unorm_byte(pixel.0[3]));
    [v, v, v, 255]
}

pub(crate) struct FalseHalfMean {
    x: i32,
    y: i32,
    means: [f64; 4],
    samples: [[f64; 4]; 4],
    single_rounded: [[u8; 4]; 4],
}

/// Unrounded 2×2 means for pairs inside the source support expanded by the
/// tent reach. Reads `source` only, so the byte blur can run afterwards
/// without a second surface on the compositing budget. Uniform neighborhoods
/// are skipped in `O(1)` so `2×`/`4×` exports evaluate only boundary pairs.
pub(crate) fn figma_false_half_means(source: &Surface, radius: f64) -> Vec<FalseHalfMean> {
    let radius = f64::from(radius as f32);
    let rect = source.rect;
    if !(radius > 0.0) || rect.empty() {
        return Vec::new();
    }
    let reach = radius.ceil() as i32;
    let mut content: Option<Rect> = None;
    for y in rect.y..rect.bottom() {
        for x in rect.x..rect.right() {
            let pixel = source.at(x, y);
            if pixel.0.iter().any(|value| *value != 0.0) {
                let dot = Rect::new(x, y, 1, 1);
                content = Some(content.map_or(dot, |bounds| bounds.union(dot)));
            }
        }
    }
    let Some(content) = content else {
        return Vec::new();
    };
    let region = content.expand(reach + 1).intersect(rect);
    if region.empty() {
        return Vec::new();
    }
    let w = rect.w.max(0) as usize;
    let h = rect.h.max(0) as usize;
    let span = (2 * reach + 2).max(1) as usize;
    // Mark top-left `(rx, ry)` cells in `source` whose complete `span × span`
    // in-bounds block has identical pixels; those pairs cannot vary under a tent.
    let mut uniform_block = vec![false; w * h];
    if w >= span && h >= span {
        let mut v_run = vec![0_u32; w];
        let mut prev_color = vec![[0_f32; 4]; w];
        for ry in 0..h {
            let row = &source.pixels[ry * w..(ry + 1) * w];
            let mut h_run = 0_usize;
            for rx in 0..w {
                let p = row[rx].0;
                h_run = if rx > 0 && p == row[rx - 1].0 {
                    h_run + 1
                } else {
                    1
                };
                if rx + 1 < span {
                    continue;
                }
                let start_rx = rx + 1 - span;
                if h_run >= span {
                    v_run[start_rx] = if ry > 0 && v_run[start_rx] > 0 && prev_color[start_rx] == p
                    {
                        v_run[start_rx] + 1
                    } else {
                        1
                    };
                    prev_color[start_rx] = p;
                } else {
                    v_run[start_rx] = 0;
                }
                if ry + 1 >= span && v_run[start_rx] as usize >= span {
                    let start_ry = ry + 1 - span;
                    uniform_block[start_ry * w + start_rx] = true;
                }
            }
        }
    }
    let pair_start = |edge: i32| edge + edge.rem_euclid(2);
    let step_cost = (reach.max(1) as usize).saturating_mul(reach.max(1) as usize);
    let mut work = 0_usize;
    let mut means = Vec::new();
    let mut y = pair_start(region.y);
    while y + 1 < region.bottom() {
        let mut x = pair_start(region.x);
        while x + 1 < region.right() {
            if rect.index(x, y).is_some()
                && rect.index(x + 1, y).is_some()
                && rect.index(x, y + 1).is_some()
                && rect.index(x + 1, y + 1).is_some()
            {
                let sx = x - reach - rect.x;
                let sy = y - reach - rect.y;
                let in_uniform = sx >= 0
                    && sy >= 0
                    && (sx as usize) + span <= w
                    && (sy as usize) + span <= h
                    && uniform_block[sy as usize * w + sx as usize];
                if !in_uniform {
                    work = work.saturating_add(step_cost);
                    if work > 500_000 {
                        return Vec::new();
                    }
                    let samples = [(x, y), (x + 1, y), (x, y + 1), (x + 1, y + 1)]
                        .map(|(px, py)| unrounded_tent_pixel(source, radius, px, py));
                    if samples.iter().flatten().all(|value| value.is_finite()) {
                        let mut average = [0.0; 4];
                        for sample in samples {
                            for channel in 0..4 {
                                average[channel] += sample[channel] * 255.0 * 0.25;
                            }
                        }
                        let non_uniform = samples[1..].iter().any(|sample| {
                            (0..4).any(|channel| {
                                (sample[channel] - samples[0][channel]).abs() > 1.0e-6
                            })
                        });
                        if non_uniform {
                            let single_rounded = samples.map(|sample| {
                                opaque_black_straight(Pixel(sample.map(|value| value as f32)))
                            });
                            means.push(FalseHalfMean {
                                x,
                                y,
                                means: average,
                                samples,
                                single_rounded,
                            });
                        }
                    }
                }
            }
            x += 2;
        }
        y += 2;
    }
    means
}

/// Pairs whose per-pixel byte rounding invented a half the unrounded tent
/// does not have, or whose unrounded mean sits on an exact half-code broken by
/// Figma's Pass-2 folded Q19 dither. The layer bytes stay as they are: a later
/// overlay, clip, or split coverage still composites with those samples.
pub(crate) fn figma_false_half_fixes(
    means: &[FalseHalfMean],
    quantized: &Surface,
    profile: RasterProfile,
) -> Result<Vec<crate::fidelity::FalseHalfFix>, String> {
    let mut fixes = Vec::new();
    for sample in means {
        let coords = [
            (sample.x, sample.y),
            (sample.x + 1, sample.y),
            (sample.x, sample.y + 1),
            (sample.x + 1, sample.y + 1),
        ];
        let Some(quantized_pixels) = coords
            .into_iter()
            .map(|(x, y)| {
                quantized
                    .rect
                    .index(x, y)
                    .map(|index| quantized.pixels[index])
            })
            .collect::<Option<Vec<_>>>()
        else {
            continue;
        };
        if quantized_pixels.len() != 4 {
            continue;
        }
        let quantized_pixels = [
            quantized_pixels[0],
            quantized_pixels[1],
            quantized_pixels[2],
            quantized_pixels[3],
        ];
        let varied = quantized_pixels
            .iter()
            .any(|pixel| pixel.0 != quantized_pixels[0].0);
        if !varied {
            continue;
        }
        let black_alpha_only = quantized_pixels
            .iter()
            .all(|p| p.0[0] == 0.0 && p.0[1] == 0.0 && p.0[2] == 0.0)
            && sample.means[0] == 0.0
            && sample.means[1] == 0.0
            && sample.means[2] == 0.0;
        if black_alpha_only && exact_byte_half(sample.means[3]) {
            let expected = quantized_pixels.map(opaque_white_black_alpha_straight);
            let current = crate::fidelity::export_pair_straight(expected);
            let mut dithered = [[0_u8; 4]; 4];
            for (idx, ((px, py), raw)) in coords.into_iter().zip(sample.samples).enumerate() {
                let dp = figma_dithered_pixel(Pixel(raw.map(|v| v as f32)), px, py, profile)?;
                dithered[idx] = opaque_white_black_alpha_straight(dp);
            }
            let output = crate::fidelity::export_pair_straight(dithered);
            if output != current {
                fixes.push(crate::fidelity::FalseHalfFix {
                    x: sample.x,
                    y: sample.y,
                    expected,
                    output,
                });
            }
            continue;
        }
        let rows = quantized_pixels[0].0 == quantized_pixels[2].0
            && quantized_pixels[1].0 == quantized_pixels[3].0;
        let half =
            unorm_byte(quantized_pixels[0].0[0]) % 2 != unorm_byte(quantized_pixels[1].0[0]) % 2;
        if rows && !half {
            continue;
        }
        let expected = quantized_pixels.map(opaque_black_straight);
        let current = crate::fidelity::export_pair_straight(expected);
        let gray = (sample.means[0] - sample.means[1]).abs() < 1.0e-3
            && (sample.means[1] - sample.means[2]).abs() < 1.0e-3
            && (sample.means[0] - sample.means[3]).abs() < 1.0e-3
            && current[0] == current[1]
            && current[1] == current[2]
            && current[3] == 255;
        // White columns are the measured layer-blur contract. A colored pair
        // can move one channel the other way, so it keeps the byte average.
        if !gray {
            continue;
        }
        let output = if sample.means.iter().any(|mean| exact_byte_half(*mean)) {
            let mut dithered = [[0_u8; 4]; 4];
            for (idx, ((px, py), raw)) in coords.into_iter().zip(sample.samples).enumerate() {
                let dp = figma_dithered_pixel(Pixel(raw.map(|v| v as f32)), px, py, profile)?;
                dithered[idx] = opaque_black_straight(dp);
            }
            crate::fidelity::export_pair_straight(dithered)
        } else if rows || (f64::from(current[0]) - sample.means[0]).abs() > 0.75 {
            [
                half_up_byte(sample.means[0]),
                half_up_byte(sample.means[1]),
                half_up_byte(sample.means[2]),
                255,
            ]
        } else {
            let sr = crate::fidelity::export_pair_straight(sample.single_rounded);
            if (f64::from(sr[0]) - sample.means[0]).abs() + 1.0e-6
                < (f64::from(current[0]) - sample.means[0]).abs()
            {
                sr
            } else {
                current
            }
        };
        if output != current {
            fixes.push(crate::fidelity::FalseHalfFix {
                x: sample.x,
                y: sample.y,
                expected,
                output,
            });
        }
    }
    Ok(fixes)
}

// Shadow inputs have zero RGB. The one-channel specialization uses exactly
// the same sums, rounding proof and rational fallback for their alpha.
fn box_pass_in_place_domain<const CHANNELS: usize>(
    input: &mut Surface,
    r: i32,
    horizontal: bool,
    bounded: bool,
) -> Result<(), String> {
    box_pass_in_place_domain_core::<CHANNELS>(input, r, horizontal, bounded, None, false)
}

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
    exact_sample_span(line.iter().copied(), window)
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

fn box_pass_unit_alpha(
    input: &mut Surface,
    r: i32,
    horizontal: bool,
    solid_core: Option<Rect>,
) -> Result<(), String> {
    let rect = input.rect;
    if r <= 0 {
        return Ok(());
    }
    let (lines, len) = if horizontal {
        (rect.h as i32, rect.w as i32)
    } else {
        (rect.w as i32, rect.h as i32)
    };
    let denominator = f64::from(2 * r + 1);
    let window = denominator;
    let kernel = crate::rational_filter::RationalKernel::uniform_box(r as u32)?;
    let _scratch = input.reserve_scratch::<f32>((2 * r + 1) as usize)?;
    let mut taps = vec![0.; (2 * r + 1) as usize];
    let _line_allocation = input.reserve_scratch::<f32>(len as usize)?;
    let mut source_line = vec![0_f32; len as usize];
    let width = rect.w as usize;
    for line in 0..lines {
        crate::render_cancellation::checkpoint()?;
        let skip = solid_core.and_then(|core| {
            if horizontal {
                let y = rect.y + line;
                if y < core.y || y >= core.bottom() {
                    return None;
                }
                let x0 = (core.x - rect.x).clamp(0, len);
                let x1 = (core.right() - rect.x).clamp(0, len);
                (x0 < x1).then_some((x0, x1))
            } else {
                let x = rect.x + line;
                if x < core.x || x >= core.right() {
                    return None;
                }
                let y0 = (core.y - rect.y).clamp(0, len);
                let y1 = (core.bottom() - rect.y).clamp(0, len);
                (y0 < y1).then_some((y0, y1))
            }
        });
        // The proved core is exact alpha 1 on every pass. A horizontal line
        // can paint that span into the scratch without reading it back.
        if horizontal {
            let row = line as usize * width;
            if let Some((x0, x1)) = skip {
                for at in 0..x0 as usize {
                    source_line[at] = input.pixels[row + at].0[3];
                }
                source_line[x0 as usize..x1 as usize].fill(1.);
                for at in x1 as usize..len as usize {
                    source_line[at] = input.pixels[row + at].0[3];
                }
            } else {
                for at in 0..len as usize {
                    source_line[at] = input.pixels[row + at].0[3];
                }
            }
        } else {
            for at in 0..len as usize {
                source_line[at] = input.pixels[at * width + line as usize].0[3];
            }
        }
        let exact_line = exact_unit_line(&source_line, 2 * r + 2);
        let mut sum = 0_f64;
        let mut nonzeros = 0_usize;
        for k in -r..=r {
            let value = unit_line_at(&source_line, k);
            sum += f64::from(value);
            nonzeros += usize::from(nonzero(value));
        }
        let mut since_sync = 0_i32;
        let mut at = 0;
        while at < len {
            if let Some((x0, x1)) = skip {
                if at == x0 {
                    for fill in at..x1 {
                        let index = if horizontal {
                            line as usize * width + fill as usize
                        } else {
                            fill as usize * width + line as usize
                        };
                        input.pixels[index].0[3] = 1.;
                    }
                    at = x1;
                    if at >= len {
                        break;
                    }
                    sum = 0.;
                    nonzeros = 0;
                    for k in -r..=r {
                        let value = unit_line_at(&source_line, at + k);
                        sum += f64::from(value);
                        nonzeros += usize::from(nonzero(value));
                    }
                    since_sync = 0;
                    continue;
                }
            }
            let index = if horizontal {
                line as usize * width + at as usize
            } else {
                at as usize * width + line as usize
            };
            let written = if nonzeros == 0 {
                sum = 0.;
                since_sync = 0;
                Some(0_f32)
            } else if let Some(value) =
                certify_unit(sum, since_sync, window, denominator, exact_line)
            {
                Some(value)
            } else {
                sum = 0.;
                for k in -r..=r {
                    sum += f64::from(unit_line_at(&source_line, at + k));
                }
                since_sync = 0;
                certify_unit(sum, 0, window, denominator, exact_line)
            };
            if let Some(value) = written {
                input.pixels[index].0[3] = value;
            } else {
                for (i, tap) in taps.iter_mut().enumerate() {
                    *tap = unit_line_at(&source_line, at - r + i as i32);
                }
                input.pixels[index].0[3] = f64::from(kernel.convolve(&taps)?).clamp(0., 1.) as f32;
            }
            let add = unit_line_at(&source_line, at + r + 1);
            let remove = unit_line_at(&source_line, at - r);
            nonzeros = nonzeros + usize::from(nonzero(add)) - usize::from(nonzero(remove));
            sum += f64::from(add);
            sum -= f64::from(remove);
            since_sync += 1;
            at += 1;
        }
    }
    Ok(())
}
fn scanline_core_skip(
    rect: Rect,
    solid_core: Option<Rect>,
    horizontal: bool,
    line: i32,
    len: i32,
) -> Option<(i32, i32)> {
    let core = solid_core?;
    if horizontal {
        let y = rect.y + line;
        if y < core.y || y >= core.bottom() {
            return None;
        }
        let x0 = (core.x - rect.x).clamp(0, len);
        let x1 = (core.right() - rect.x).clamp(0, len);
        (x0 < x1).then_some((x0, x1))
    } else {
        let x = rect.x + line;
        if x < core.x || x >= core.right() {
            return None;
        }
        let y0 = (core.y - rect.y).clamp(0, len);
        let y1 = (core.bottom() - rect.y).clamp(0, len);
        (y0 < y1).then_some((y0, y1))
    }
}

fn filter_owned_line<const CHANNELS: usize>(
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
    dest.copy_from_slice(source_line);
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
            return Err("PREVIEW_CANCELLED".into());
        }
        if caller && crate::render_cancellation::checkpoint().is_err() {
            cancel.store(true, Ordering::Release);
            return Err("PREVIEW_CANCELLED".into());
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
    let mut source_line = vec![[0_f32; CHANNELS]; length];
    let mut dest_line = vec![[0_f32; CHANNELS]; length];
    let mut taps = vec![0_f32; (2 * radius + 1) as usize];
    for column in 0..rows[0].len() {
        if cancel.load(Ordering::Relaxed) {
            return Err("PREVIEW_CANCELLED".into());
        }
        if caller && crate::render_cancellation::checkpoint().is_err() {
            cancel.store(true, Ordering::Release);
            return Err("PREVIEW_CANCELLED".into());
        }
        for (row, source) in rows.iter().zip(&mut source_line) {
            *source = std::array::from_fn(|c| row[column].0[4 - CHANNELS + c]);
        }
        let line = (start + column) as i32;
        let skip = scanline_core_skip(rect, solid_core, false, line, length as i32);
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
        for (row, values) in rows.iter_mut().zip(&dest_line) {
            row[column].0[4 - CHANNELS..].copy_from_slice(values);
        }
    }
    Ok(())
}

fn box_pass_in_place_domain_core<const CHANNELS: usize>(
    input: &mut Surface,
    r: i32,
    horizontal: bool,
    bounded: bool,
    solid_core: Option<Rect>,
    clamp_edges: bool,
) -> Result<(), String> {
    if CHANNELS == 1 && bounded {
        return box_pass_unit_alpha(input, r, horizontal, solid_core);
    }
    let rect = input.rect;
    if r <= 0 {
        return Ok(());
    }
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
        let bytes = workers * (scanlines + taps + row_borrows);
        if input.admits_scratch(bytes) {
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
            );
        }
    }
    // Every pass preserves only the scanline it is about to overwrite.
    let _scratch = input.reserve_scratch::<f32>(tap_count)?;
    let mut taps = vec![0.; tap_count];
    let _line_allocation = input.reserve_scratch::<[f32; CHANNELS]>(2 * len as usize)?;
    let mut source_line = vec![[0.; CHANNELS]; len as usize];
    let mut dest_line = vec![[0.; CHANNELS]; len as usize];
    let width = rect.w as usize;
    for line in 0..lines {
        crate::render_cancellation::checkpoint()?;
        if horizontal {
            let row = line as usize * width;
            load_filtered_line::<CHANNELS>(
                &input.pixels[row..row + len as usize],
                &mut source_line[..len as usize],
            );
        } else {
            for at in 0..len as usize {
                source_line[at] = std::array::from_fn(|c| {
                    input.pixels[at * width + line as usize].0[4 - CHANNELS + c]
                });
            }
        }
        let skip = scanline_core_skip(rect, solid_core, horizontal, line, len);
        filter_owned_line::<CHANNELS>(
            &source_line[..len as usize],
            &mut dest_line[..len as usize],
            r,
            &kernel,
            &mut taps,
            clamp_edges,
            bounded,
            skip,
        )?;
        if horizontal {
            let row = line as usize * width;
            store_filtered_line::<CHANNELS>(
                &mut input.pixels[row..row + len as usize],
                &dest_line[..len as usize],
            );
        } else {
            for at in 0..len as usize {
                for c in 0..CHANNELS {
                    input.pixels[at * width + line as usize].0[4 - CHANNELS + c] = dest_line[at][c];
                }
            }
        }
    }
    Ok(())
}
#[cfg(test)]
fn box_pass_reference(input: &Surface, r: i32, horizontal: bool) -> Result<Surface, String> {
    let rect = input.rect;
    if r <= 0 {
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
// Authoritative binary64 three-box radius selection, shared with both browsers.
pub fn gaussian_box_radii(sigma: f64) -> Result<[u32; 3], String> {
    gaussian_box_radii_bounded(sigma, 512.)
}
/// Native streamed display plans have a separate, bounded six-pass domain.
/// This does not widen the ordinary whole-surface or export admission.
pub(crate) fn gaussian_box_radii_region(sigma: f64) -> Result<[u32; 3], String> {
    gaussian_box_radii_bounded(sigma, 1024.)
}
#[test]
fn regional_gaussian_keeps_original_radius_math_and_separate_admission() {
    for sigma in [0., 0.05, 0.1, 0.3, 4., 32., 128.125, 511.999, 512.] {
        assert_eq!(gaussian_box_radii_region(sigma), gaussian_box_radii(sigma));
    }
    for sigma in [512.0000000000001, 9.564871788024902 * 64., 1024.] {
        assert!(gaussian_box_radii(sigma).is_err());
        let radii = gaussian_box_radii_region(sigma).unwrap();
        assert!(radii.iter().all(|r| *r <= 1024));
        assert!(radii.iter().map(|r| f64::from(*r)).sum::<f64>() > 1533.);
    }
    for sigma in [-1., f64::NAN, f64::INFINITY, 1024.0000000000002] {
        assert!(gaussian_box_radii_region(sigma).is_err());
    }
}
pub(crate) fn gaussian_box_radii_bounded(sigma: f64, limit: f64) -> Result<[u32; 3], String> {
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
pub(crate) fn gaussian_box_radii_for_lattice(sigma: f64) -> Result<[u32; 3], String> {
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
// Premultiplied three-box Gaussian; certified sliding sums, exact tie fallback.
pub fn blur(surface: &Surface, sigma: f64) -> Result<Surface, String> {
    blur_owned::<4>(surface.try_clone()?, sigma)
}
/// Explicit layer Gaussian preserves extended linear values. The historical
/// Gaussian helper remains bounded for existing callers and alpha masks.
pub fn gaussian_surface(surface: &Surface, sigma: f64, byte: bool) -> Result<Surface, String> {
    gaussian_surface_owned(surface.try_clone()?, sigma, byte)
}

pub(crate) fn gaussian_backdrop(
    mut surface: Surface,
    sigma: f64,
    byte: bool,
) -> Result<Surface, String> {
    for radius in gaussian_box_radii(sigma)? {
        if radius == 0 {
            continue;
        }
        for horizontal in [true, false] {
            box_pass_in_place_domain_core::<4>(
                &mut surface,
                radius as i32,
                horizontal,
                byte,
                None,
                true,
            )?;
            if byte {
                surface.quantize_rgba8();
            }
        }
    }
    Ok(surface)
}

/// Sketch's layer Gaussian matches `sigma = radius` on the three-box path.
/// Radii 5, 10 and 20 on `sketch-spatial-blur-modern` stay within a few
/// codes of that sigma, so those stacks are not rescaled.
///
/// Device sigma in `[0.1, 2]` is where the integer stack collapses (radius 1
/// is a single box and stays opaque one pixel inside the corner). The
/// pixel-integrated Gaussian at `sigma = radius` rounds that corner to 222.
/// Sketch 2025.1.3's published 1× sample is alpha 210 at the same pixel.
/// `2/sqrt(π)` is the scale inside that one-code window. It is applied only
/// to this small-device kernel, including its three-sigma support.
fn sketch_small_gaussian_sigma(sigma: f64) -> f64 {
    sigma * 2. / std::f64::consts::PI.sqrt()
}

/// At small device sigmas a stack of integer boxes can reduce to a single
/// uniform window. Integrate the calibrated Gaussian over each pixel instead.
/// Historical tent, shadow, background and large Gaussian paths keep their kernels.
pub fn small_gaussian_reach(sigma: f64) -> Option<u32> {
    (0.1..=2.)
        .contains(&sigma)
        .then(|| (3. * sketch_small_gaussian_sigma(sigma)).ceil() as u32)
}

fn small_gaussian_weights(sigma: f64) -> Option<Vec<u32>> {
    let reach = small_gaussian_reach(sigma)?;
    let sigma = sketch_small_gaussian_sigma(sigma);
    // Three-point Gaussian quadrature over one device pixel.
    let offset = (3_f64 / 5.).sqrt() / 2.;
    let weight_at = |offset: f64| (-0.5 * (offset / sigma).powi(2)).exp();
    let masses = (0..=reach)
        .map(|distance| {
            let x = f64::from(distance);
            (5. * (weight_at(x - offset) + weight_at(x + offset)) + 8. * weight_at(x)) / 18.
        })
        .collect::<Vec<_>>();
    let total = masses[0] + 2. * masses[1..].iter().sum::<f64>();
    let mut weights = masses
        .iter()
        .map(|mass| (mass / total * f64::from(TENT_WEIGHT_SCALE)).round_ties_even() as u32)
        .collect::<Vec<_>>();
    weights[0] = TENT_WEIGHT_SCALE - 2 * weights[1..].iter().sum::<u32>();
    Some(weights)
}

/// Byte targets use packed Q24 weights. Float targets use the same coefficients
/// in the existing exact rational packet and keep extended values.
pub fn small_gaussian_kernel(sigma: f64, byte: bool) -> Option<Vec<u8>> {
    let weights = small_gaussian_weights(sigma)?;
    Some(if byte {
        weights.into_iter().flat_map(u32::to_le_bytes).collect()
    } else {
        crate::rational_filter::RationalKernel::from_q24(&weights).encoded()
    })
}

pub(crate) fn gaussian_surface_owned(
    mut out: Surface,
    sigma: f64,
    byte: bool,
) -> Result<Surface, String> {
    if let Some(weights) = small_gaussian_weights(sigma) {
        return small_gaussian_owned(out, &weights, byte);
    }
    for r in gaussian_box_radii(sigma)? {
        if r == 0 {
            continue;
        }
        for horizontal in [true, false] {
            box_pass_in_place_domain::<4>(&mut out, r as i32, horizontal, byte)?;
            if byte {
                out.quantize_rgba8();
            }
        }
    }
    Ok(out)
}

fn small_gaussian_owned(mut out: Surface, weights: &[u32], byte: bool) -> Result<Surface, String> {
    if out.pixels.is_empty() {
        return Ok(out);
    }
    let [width, height] = [out.rect.w as usize, out.rect.h as usize];
    let reach = weights.len() - 1;
    let kernel = (!byte).then(|| crate::rational_filter::RationalKernel::from_q24(weights));
    // Authored sigma 2 scales by 2/sqrt(π); ceil(6.770…) is 7, so 15 taps.
    let mut taps = [0_f32; 15];
    assert!(
        2 * reach + 1 <= taps.len(),
        "small Gaussian support exceeds its tap buffer"
    );
    let max_scan = width.max(height) + 2 * reach;
    let _scratch = out.reserve_scratch::<Pixel>(max_scan)?;
    let mut line = vec![Pixel::default(); max_scan];
    for horizontal in [true, false] {
        let (lines, len) = if horizontal {
            (height, width)
        } else {
            (width, height)
        };
        // The shorter pass can inherit samples in its transparent tail.
        line[len + reach..len + 2 * reach].fill(Pixel::default());
        for scan in 0..lines {
            crate::render_cancellation::checkpoint()?;
            let index = |i| {
                if horizontal {
                    scan * width + i
                } else {
                    i * width + scan
                }
            };
            for i in 0..len {
                line[i + reach] = out.pixels[index(i)];
            }
            for i in 0..len {
                let mut result = [0.; 4];
                for (channel, value) in result.iter_mut().enumerate() {
                    let samples = line[i..i + 2 * reach + 1]
                        .iter()
                        .map(|pixel| pixel.0[channel]);
                    *value = if let Some(kernel) = &kernel {
                        let taps = &mut taps[..2 * reach + 1];
                        for (tap, sample) in taps.iter_mut().zip(samples) {
                            *tap = sample;
                        }
                        kernel.convolve(taps)?
                    } else {
                        let sum: u32 = samples
                            .enumerate()
                            .map(|(tap, sample)| {
                                let byte = (sample.clamp(0., 1.) * 255.).round_ties_even() as u32;
                                byte * weights[tap.abs_diff(reach)]
                            })
                            .sum();
                        let whole = sum / TENT_WEIGHT_SCALE;
                        let remainder = sum % TENT_WEIGHT_SCALE;
                        let up = remainder > TENT_WEIGHT_SCALE / 2
                            || remainder == TENT_WEIGHT_SCALE / 2 && whole & 1 == 1;
                        (whole + u32::from(up)) as f32 / 255.
                    };
                }
                out.pixels[index(i)] = Pixel(result);
            }
        }
    }
    Ok(out)
}

#[test]
fn small_gaussian_spreads_an_impulse_without_losing_extended_values() {
    for sigma in [0.1, 0.5, 1., 1.5, 2.] {
        let weights = small_gaussian_weights(sigma).unwrap();
        assert_eq!(
            weights[0] + 2 * weights[1..].iter().sum::<u32>(),
            TENT_WEIGHT_SCALE
        );
        assert!(weights.windows(2).all(|pair| pair[0] >= pair[1]));
    }
    let mut input = Surface::new(Rect::new(-6, -4, 13, 9)).unwrap();
    input.pixels[input.rect.index(0, 0).unwrap()] = Pixel([16., -4., 0., 1.]);
    let blurred = gaussian_surface(&input, 1., false).unwrap();
    assert!(blurred.at(0, 0).0[0] > 1.);
    assert!(blurred.at(0, 0).0[1] < 0.);
    assert!(blurred.at(0, 0).0[3] > blurred.at(1, 0).0[3]);
    assert!(blurred.at(2, 0).0[3] > 0.);
    assert!(blurred.at(4, 0).0[3] > 0.);
    assert_eq!(blurred.at(5, 0), Pixel::default());
    assert_eq!(small_gaussian_reach(1.), Some(4));
    assert_eq!(small_gaussian_reach(2.), Some(7));
    let reverse = gaussian_surface(&input, 1., true).unwrap();
    assert_eq!(reverse.at(1, 2), reverse.at(-1, -2));
    assert_eq!(reverse.at(0, 0).0[1], 0.);
    assert!(small_gaussian_reach(2.0000000000000004).is_none());
}

#[test]
fn small_gaussian_reused_scanline_preserves_transparent_rectangular_edges() {
    let weights = small_gaussian_weights(1.).unwrap();
    for (width, height) in [(13, 3), (3, 13)] {
        for byte in [false, true] {
            let mut rect = Surface::new(Rect::new(0, 0, width, height)).unwrap();
            let mut square = Surface::new(Rect::new(0, 0, 13, 13)).unwrap();
            let sample = if byte {
                Pixel([0.25, 0.5, 0., 1.])
            } else {
                Pixel([2., 0.5, 0., 1.])
            };
            for y in 0..height as i32 {
                for x in 0..width as i32 {
                    let rectangular_index = rect.rect.index(x, y).unwrap();
                    let square_index = square.rect.index(x, y).unwrap();
                    rect.pixels[rectangular_index] = sample;
                    square.pixels[square_index] = sample;
                }
            }
            let rect = small_gaussian_owned(rect, &weights, byte).unwrap();
            let square = small_gaussian_owned(square, &weights, byte).unwrap();
            for y in 0..height as i32 {
                for x in 0..width as i32 {
                    assert_eq!(
                        rect.at(x, y),
                        square.at(x, y),
                        "({x}, {y}) in {width}×{height}"
                    );
                }
            }
        }
    }
}

#[test]
fn reused_blur_scratch_is_not_reserved_for_an_empty_surface() {
    use crate::{gradient_blur::CompositeField, memory::Budget};

    let budget = Budget::new(0);
    let rect = Rect::new(0, 0, 65_536, 0);
    let input = Surface::new_in(rect, &budget).unwrap();
    let field = CompositeField {
        a: 0.25,
        b: 0.,
        c: 0.,
        start_count: 4.,
        end_count: 1.,
        smooth: false,
    };
    let origin = crate::math::Point { x: 0., y: 0. };
    let blurred = [
        tent_blur(&input, 3.).unwrap(),
        variable_endpoint_tent(&input, &field, 1., 3., origin, false).unwrap(),
        gaussian_surface(&input, 1., true).unwrap(),
    ];
    for surface in blurred {
        assert_eq!(surface.rect, rect);
        assert!(surface.pixels.is_empty());
    }
}

fn blur_owned<const CHANNELS: usize>(mut out: Surface, sigma: f64) -> Result<Surface, String> {
    for radius in gaussian_box_radii(sigma)? {
        if radius == 0 {
            continue;
        }
        box_pass_in_place_domain::<CHANNELS>(&mut out, radius as i32, true, true)?;
        box_pass_in_place_domain::<CHANNELS>(&mut out, radius as i32, false, true)?;
    }
    Ok(out)
}
// Compact into the start of the same allocation. Each row moves towards
// the start of the buffer, so no write reaches an unread source row.
fn retain_blur_rect(surface: &mut Surface, rect: Rect) -> Result<(), String> {
    let original = surface.rect;
    if rect == original {
        return Ok(());
    }
    let offset = original
        .index(rect.x, rect.y)
        .ok_or("Invalid Gaussian crop origin")?;
    let stride = original.w as usize;
    let width = rect.w as usize;
    if width == stride {
        crate::render_cancellation::checkpoint()?;
        surface
            .pixels
            .copy_within(offset..offset + rect.pixels(), 0);
    } else {
        for row in 0..rect.h as usize {
            crate::render_cancellation::checkpoint()?;
            let src = offset + row * stride;
            surface.pixels.copy_within(src..src + width, row * width);
        }
    }
    surface.pixels.truncate(rect.pixels());
    surface.rect = rect;
    Ok(())
}

// The sample rectangle needs only the input of the remaining box passes.
// Removing exhausted support after each pass preserves the original filter
// boundary and the exact per-pass rounding for every retained pixel.
pub(crate) fn blur_owned_capture(
    mut out: Surface,
    samples: Rect,
    sigma: f64,
) -> Result<Surface, String> {
    let samples = samples.intersect(out.rect);
    if samples.empty() || samples == out.rect {
        return blur_owned::<4>(out, sigma);
    }
    let capture = out.rect;
    let radii = gaussian_box_radii(sigma)?;
    let mut x_support = radii.into_iter().sum::<u32>() as i32;
    let mut y_support = x_support;
    let required = |x_support, y_support| {
        let x = samples.x.saturating_sub(x_support).max(capture.x);
        let y = samples.y.saturating_sub(y_support).max(capture.y);
        let right = samples
            .right()
            .saturating_add(x_support)
            .min(capture.right());
        let bottom = samples
            .bottom()
            .saturating_add(y_support)
            .min(capture.bottom());
        Rect::new(x, y, (right - x) as u32, (bottom - y) as u32)
    };
    for radius in radii {
        let radius = radius as i32;
        if radius == 0 {
            continue;
        }
        box_pass_in_place_domain::<4>(&mut out, radius, true, true)?;
        x_support -= radius;
        retain_blur_rect(&mut out, required(x_support, y_support))?;

        box_pass_in_place_domain::<4>(&mut out, radius, false, true)?;
        y_support -= radius;
        retain_blur_rect(&mut out, required(x_support, y_support))?;
    }
    retain_blur_rect(&mut out, samples)?;
    Ok(out)
}

/// Gaussian region with the same transparent boundary and binary32 result as
/// full-domain evaluation. Each pass is a correctly rounded rational box;
/// therefore cropping cannot change accumulation rounding. The summed support
/// shields requested pixels from every artificial intermediate boundary.
pub(crate) fn gaussian_region(
    source: &Surface,
    domain: Rect,
    output: Rect,
    sigma: f64,
) -> Result<Surface, String> {
    let support: u32 = gaussian_box_radii(sigma)?.into_iter().sum();
    let capture = output.expand(support as i32).intersect(domain);
    blur_owned::<4>(copy_region(source, capture)?, sigma)
}

pub fn morphology_alpha(input: &Surface, r: i32, dilate: bool) -> Result<Surface, String> {
    use std::collections::VecDeque;
    let capacity = (2 * r + 2).max(0) as usize;
    let _scratch = input.reserve_scratch::<(i32, f32)>(capacity)?;
    let mut deque: VecDeque<(i32, f32)> = VecDeque::with_capacity(capacity);
    let mut src = input.try_clone()?;
    for horizontal in [true, false] {
        let rect = src.rect;
        let mut dst = src.try_clone()?;
        let (lines, len) = if horizontal {
            (rect.h as i32, rect.w as i32)
        } else {
            (rect.w as i32, rect.h as i32)
        };
        for line in 0..lines {
            deque.clear();
            let sample = |at: i32| {
                if horizontal {
                    src.at(rect.x + at, rect.y + line).0[3]
                } else {
                    src.at(rect.x + line, rect.y + at).0[3]
                }
            };
            for at in -r..len + r {
                let value = sample(at);
                while deque
                    .back()
                    .is_some_and(|(_, v)| if dilate { *v <= value } else { *v >= value })
                {
                    deque.pop_back();
                }
                deque.push_back((at, value));
                while deque.front().is_some_and(|(i, _)| *i < at - 2 * r) {
                    deque.pop_front();
                }
                let x = at - r;
                if x >= 0 && x < len {
                    let a = deque.front().map_or(0., |v| v.1);
                    let index = if horizontal {
                        line as usize * rect.w as usize + x as usize
                    } else {
                        x as usize * rect.w as usize + line as usize
                    };
                    dst.pixels[index] = Pixel([0., 0., 0., a]);
                }
            }
        }
        src = dst;
    }
    Ok(src)
}
pub fn shadow(
    surface: &Surface,
    color: Pixel,
    sigma: f64,
    spread: f64,
    dx: f64,
    dy: f64,
    inner: bool,
) -> Result<Surface, String> {
    shadow_with_filter(
        surface,
        color,
        BlurFilter::Gaussian(sigma),
        spread,
        dx,
        dy,
        inner,
    )
}
pub(crate) fn shadow_with_filter(
    surface: &Surface,
    color: Pixel,
    filter: BlurFilter,
    spread: f64,
    dx: f64,
    dy: f64,
    inner: bool,
) -> Result<Surface, String> {
    let alpha = shadow_alpha(surface, filter, spread, inner)?;
    color_shadow_linear_owned(surface, alpha, color, dx, dy, inner)
}

// Only the painter may use this variant: its next operation composites the
// unchanged source normally over the returned outer shadow. Opaque source
// pixels then prove that the hidden shadow texel cannot affect the result.
pub(crate) fn shadow_with_filter_for_composite(
    surface: &Surface,
    color: Pixel,
    filter: BlurFilter,
    spread: f64,
    dx: f64,
    dy: f64,
    inner: bool,
) -> Result<Surface, String> {
    let alpha = shadow_alpha(surface, filter, spread, inner)?;
    color_shadow_linear_owned_impl(surface, alpha, color, dx, dy, inner, true)
}

pub(crate) fn shadow_alpha(
    surface: &Surface,
    filter: BlurFilter,
    spread: f64,
    inner: bool,
) -> Result<Surface, String> {
    let alpha = shadow_alpha_plane(surface, spread, inner)?;
    blur_shadow_alpha(alpha, filter)
}

pub(crate) fn knock_out_shadow(shadow: &mut Surface, silhouette: &Surface, paint_alpha: f32) {
    debug_assert_eq!(shadow.rect, silhouette.rect);
    // The shape is source-over this shadow, so it already hides
    // (1 - shape_alpha) of it. Scaling by (1 - coverage) as well squares
    // that term and thins antialiased edges. Keep the visible weight at
    // (1 - coverage): a translucent fill's interior still goes to zero,
    // and an opaque edge keeps the uncovered fraction of the shadow.
    let paint_alpha = paint_alpha.max(1e-6);
    for (pixel, shape) in shadow.pixels.iter_mut().zip(&silhouette.pixels) {
        let shape_a = shape.0[3];
        if !(shape_a > 0.) {
            continue;
        }
        if shape_a >= 1. {
            *pixel = Pixel::default();
            continue;
        }
        let coverage = (shape_a / paint_alpha).min(1.);
        *pixel = pixel.opacity((1. - coverage) / (1. - shape_a));
    }
}

/// Knock out outer shadow behind a node's explicit geometric fill silhouette
/// (for clipped frames, containers with children, and non-solid/gradient fills
/// with `showShadowBehindNode: false`).
pub(crate) fn knock_out_shadow_with_coverage(
    shadow: &mut Surface,
    basis: &Surface,
    coverage_at: impl Fn(i32, i32) -> f32,
) {
    debug_assert_eq!(shadow.rect, basis.rect);
    let rect = shadow.rect;
    for y in rect.y..rect.bottom() {
        for x in rect.x..rect.right() {
            let i = rect.index(x, y).expect("knockout index");
            let shape_a = basis.pixels[i].0[3];
            let coverage = coverage_at(x, y).max(shape_a).clamp(0., 1.);
            if !(coverage > 0.) {
                continue;
            }
            if coverage >= 1. || shape_a >= 1. {
                shadow.pixels[i] = Pixel::default();
                continue;
            }
            shadow.pixels[i] = shadow.pixels[i].opacity((1. - coverage) / (1. - shape_a));
        }
    }
}

pub(crate) fn sketch_shadow_alpha(
    surface: &Surface,
    sigma: f64,
    spread: f64,
    opacity: f32,
) -> Result<Surface, String> {
    // Quartz casts the shadow from the silhouette and applies the paint
    // alpha when it draws the fill. Recover that silhouette for a uniformly
    // translucent paint. Opaque or mixed paints keep their measured alpha.
    if opacity >= 1. || opacity <= 0. {
        return shadow_alpha(surface, BlurFilter::Gaussian(sigma), spread, false);
    }
    let mut alpha = surface.new_like(surface.rect)?;
    for (p, src) in alpha.pixels.iter_mut().zip(&surface.pixels) {
        let a = (src.0[3] / opacity).min(1.);
        *p = Pixel([a; 4]);
    }
    if spread.abs() >= 0.5 {
        alpha = morphology_alpha(&alpha, spread.abs().round() as i32, spread > 0.)?;
    }
    blur_shadow_alpha(alpha, BlurFilter::Gaussian(sigma))
}

/// Filter the resolved coverage samples over an output-pixel footprint. The
/// input samples already represent coverage over their cells, so integrate
/// only the destination cell. The resulting alpha is shared by its 2×2 samples.
pub(crate) fn shadow_alpha_output_grid(surface: &Surface, radius: i32) -> Result<Surface, String> {
    let mut alpha = downsample_alpha_pairs(surface)?;
    let rect = alpha.rect;
    let denominator = (8 * radius * radius) as f32;
    // A unit-width box integral of an integer-radius tent has weights
    // 8*r-2 at the center, 8*(r-distance) in the interior, and 1 at the tip.
    let weights = (1..radius).map(|distance| (8 * (radius - distance)) as u32);
    let weights: Vec<_> = std::iter::once((8 * radius - 2) as u32)
        .chain(weights)
        .chain(std::iter::once(1))
        .collect();
    for (dx, dy) in [(1, 0), (0, 1)] {
        let mut filtered = alpha.new_like(rect)?;
        for y in rect.y..rect.bottom() {
            crate::render_cancellation::checkpoint()?;
            for x in rect.x..rect.right() {
                let mut sum = alpha_byte(alpha.at(x, y)) * weights[0];
                for distance in 1..=radius {
                    let a = alpha_byte(alpha.at(x - dx * distance, y - dy * distance));
                    let b = alpha_byte(alpha.at(x + dx * distance, y + dy * distance));
                    sum += (a + b) * weights[distance as usize];
                }
                let index = rect.index(x, y).expect("filtered shadow grid");
                filtered.pixels[index].0[3] = (sum as f32 / denominator).round_ties_even() / 255.;
            }
        }
        alpha = filtered;
    }
    upsample_alpha_pairs(&alpha, surface)
}

fn shadow_alpha_plane(surface: &Surface, spread: f64, inner: bool) -> Result<Surface, String> {
    let mut alpha = surface.new_like(surface.rect)?;
    for (dst, src) in alpha.pixels.iter_mut().zip(&surface.pixels) {
        dst.0[3] = src.0[3];
    }
    if spread.abs() >= 0.5 {
        alpha = morphology_alpha(
            &alpha,
            spread.abs().round() as i32,
            if inner { spread < 0. } else { spread > 0. },
        )?;
    }
    Ok(alpha)
}

pub(crate) fn blur_shadow_alpha(alpha: Surface, filter: BlurFilter) -> Result<Surface, String> {
    match filter {
        // Alpha is no longer needed after filtering. Consume it rather than
        // retaining an additional full surface through all six Gaussian passes.
        BlurFilter::Gaussian(sigma) => blur_alpha_outside_solid_core(alpha, sigma),
        // Same coefficients as BlurFilter::apply. Consuming the alpha plane
        // avoids the tent's extra full-frame clone.
        BlurFilter::PortableTent(radius) => {
            let radius = f64::from(radius as f32);
            tent_blur_impl(
                alpha,
                radius,
                false,
                radius > 0. && radius <= 512. && radius.fract() != 0.,
                false,
                [None; 2],
            )
        }
        BlurFilter::IntegratedTent(radius) => {
            tent_blur_impl(alpha, radius, false, false, false, [None; 2])
        }
        BlurFilter::LinearTent(radius) => linear_tent_blur_owned(alpha, radius, false),
    }
}

fn output_pair_rect(rect: Rect) -> Result<Rect, String> {
    if rect.empty() {
        return Ok(Rect::new(rect.x, rect.y, 0, 0));
    }
    let x0 = rect.x.div_euclid(2);
    let y0 = rect.y.div_euclid(2);
    let x1 = (rect.right() - 1).div_euclid(2) + 1;
    let y1 = (rect.bottom() - 1).div_euclid(2) + 1;
    let w = u32::try_from(x1 - x0).map_err(|_| "Shadow output grid is too wide")?;
    let h = u32::try_from(y1 - y0).map_err(|_| "Shadow output grid is too tall")?;
    Ok(Rect::new(x0, y0, w, h))
}

fn alpha_byte(pixel: Pixel) -> u32 {
    (pixel.0[3] * 255.).round_ties_even() as u32
}

/// One output pixel per even/odd device pair. A full pair uses the same
/// `(sum + 2) / 4` byte mean as the coherent plane resolve. Missing samples
/// outside the surface are zero, which is the shadow mask's exterior.
fn downsample_alpha_pairs(alpha: &Surface) -> Result<Surface, String> {
    let rect = output_pair_rect(alpha.rect)?;
    let mut half = alpha.new_like(rect)?;
    if rect.empty() {
        return Ok(half);
    }
    for oy in rect.y..rect.bottom() {
        crate::render_cancellation::checkpoint()?;
        for ox in rect.x..rect.right() {
            let mut sum = 0u32;
            for dy in 0..2 {
                for dx in 0..2 {
                    let x = ox * 2 + dx;
                    let y = oy * 2 + dy;
                    if alpha.rect.index(x, y).is_some() {
                        sum += alpha_byte(alpha.at(x, y));
                    }
                }
            }
            let byte = (sum + 2) / 4;
            let index = half.rect.index(ox, oy).expect("output shadow grid");
            half.pixels[index].0[3] = byte as f32 / 255.;
        }
    }
    Ok(half)
}

fn upsample_alpha_pairs(half: &Surface, silhouette: &Surface) -> Result<Surface, String> {
    let rect = silhouette.rect;
    let mut out = half.new_like(rect)?;
    if rect.empty() {
        return Ok(out);
    }
    for y in rect.y..rect.bottom() {
        crate::render_cancellation::checkpoint()?;
        let oy = y.div_euclid(2);
        let py = oy * 2;
        for x in rect.x..rect.right() {
            let ox = x.div_euclid(2);
            let px = ox * 2;
            let a00 = alpha_byte(silhouette.at(px, py));
            let a10 = alpha_byte(silhouette.at(px + 1, py));
            let a01 = alpha_byte(silhouette.at(px, py + 1));
            let a11 = alpha_byte(silhouette.at(px + 1, py + 1));
            let x_symmetric = a00 == a10 && a01 == a11;
            let y_symmetric = a00 == a01 && a10 == a11;
            let value = if x_symmetric && y_symmetric {
                half.at(ox, oy).0[3]
            } else {
                let sx = if x_symmetric {
                    f64::from(ox) + 0.5
                } else {
                    (f64::from(x) + 0.5) * 0.5
                };
                let sy = if y_symmetric {
                    f64::from(oy) + 0.5
                } else {
                    (f64::from(y) + 0.5) * 0.5
                };
                half.sample_rgba8(sx, sy).0[3]
            };
            let index = out.rect.index(x, y).expect("upsampled shadow grid");
            out.pixels[index].0[3] = value;
        }
    }
    Ok(out)
}

/// A square of exact ones stays one through every box pass. Blur only the
/// band that can see a non-one sample, and write the proved interior as one.
fn blur_alpha_outside_solid_core(alpha: Surface, sigma: f64) -> Result<Surface, String> {
    let support = match gaussian_box_radii(sigma) {
        Ok(radii) => radii.into_iter().sum::<u32>() as i32,
        Err(_) => return blur_owned::<1>(alpha, sigma),
    };
    let pixels = alpha.rect.pixels();
    if support <= 0 || pixels < 160 * 120 {
        return blur_owned::<1>(alpha, sigma);
    }
    let Some(core) = solid_alpha_core(&alpha, support) else {
        return blur_owned::<1>(alpha, sigma);
    };
    if core.pixels() < pixels / 2 {
        return blur_owned::<1>(alpha, sigma);
    }
    let mut out = alpha;
    for radius in gaussian_box_radii(sigma)? {
        if radius == 0 {
            continue;
        }
        box_pass_in_place_domain_core::<1>(&mut out, radius as i32, true, true, Some(core), false)?;
        box_pass_in_place_domain_core::<1>(
            &mut out,
            radius as i32,
            false,
            true,
            Some(core),
            false,
        )?;
    }
    Ok(out)
}

/// Largest axis-aligned block whose square neighborhood of radius `support`
/// is exact alpha 1, including samples outside the surface as zero.
///
/// A silhouette with one exact-1 run per row is the shadow this pass cares
/// about. Its safe set is one interval per row, so the rectangle comes from
/// those intervals instead of a full-frame histogram.
fn solid_alpha_core(alpha: &Surface, support: i32) -> Option<Rect> {
    let rect = alpha.rect;
    if rect.w == 0 || rect.h == 0 || support < 0 {
        return None;
    }
    if rect.w <= 1200 && rect.h <= 1200 {
        if let Ok(found) = solid_span_core(alpha, support) {
            return found;
        }
    }
    solid_histogram_core(alpha, support)
}

fn solid_span_core(alpha: &Surface, support: i32) -> Result<Option<Rect>, ()> {
    let rect = alpha.rect;
    let w = rect.w as i32;
    let h = rect.h as i32;
    if support >= w || support >= h {
        return Ok(None);
    }
    let width = rect.w as usize;
    let mut clear_lo = vec![0i32; rect.h as usize];
    let mut clear_hi = vec![0i32; rect.h as usize];
    for y in 0..h {
        let row = y as usize * width;
        let mut start = -1i32;
        let mut end = -1i32;
        for x in 0..w {
            if alpha.pixels[row + x as usize].0[3] != 1. {
                continue;
            }
            if start >= 0 && end != x {
                return Err(());
            }
            if start < 0 {
                start = x;
            }
            end = x + 1;
        }
        if start >= 0 {
            let lo = start + support;
            let hi = end - support;
            if lo < hi {
                clear_lo[y as usize] = lo;
                clear_hi[y as usize] = hi;
            }
        }
    }
    let mut safe_lo = vec![0i32; rect.h as usize];
    let mut safe_hi = vec![0i32; rect.h as usize];
    for y in support..h - support {
        let mut lo = i32::MIN;
        let mut hi = i32::MAX;
        let mut open = true;
        for yy in (y - support)..=(y + support) {
            let (a, b) = (clear_lo[yy as usize], clear_hi[yy as usize]);
            if a >= b {
                open = false;
                break;
            }
            lo = lo.max(a);
            hi = hi.min(b);
            if lo >= hi {
                open = false;
                break;
            }
        }
        if open {
            safe_lo[y as usize] = lo;
            safe_hi[y as usize] = hi;
        }
    }
    let mut best_area = 0u64;
    let mut best: Option<(i32, i32, u32, u32)> = None;
    for y0 in 0..h {
        if safe_lo[y0 as usize] >= safe_hi[y0 as usize] {
            continue;
        }
        let mut lo = safe_lo[y0 as usize];
        let mut hi = safe_hi[y0 as usize];
        for y1 in y0..h {
            if safe_lo[y1 as usize] >= safe_hi[y1 as usize] {
                break;
            }
            lo = lo.max(safe_lo[y1 as usize]);
            hi = hi.min(safe_hi[y1 as usize]);
            if lo >= hi {
                break;
            }
            let area = (hi - lo) as u64 * (y1 - y0 + 1) as u64;
            if area > best_area {
                best_area = area;
                best = Some((
                    rect.x + lo,
                    rect.y + y0,
                    (hi - lo) as u32,
                    (y1 - y0 + 1) as u32,
                ));
            }
        }
    }
    Ok(best
        .filter(|_| best_area > 0)
        .map(|(x, y, w, h)| Rect::new(x, y, w, h)))
}

fn solid_histogram_core(alpha: &Surface, support: i32) -> Option<Rect> {
    let rect = alpha.rect;
    let w = rect.w as usize;
    let h = rect.h as usize;
    if w == 0 || h == 0 || support < 0 {
        return None;
    }
    let mut row_clear = vec![false; w * h];
    let mut dist = vec![0i32; w];
    for y in 0..h {
        let row = y * w;
        let mut last = -1i32;
        for x in 0..w {
            if alpha.pixels[row + x].0[3] != 1. {
                last = x as i32;
            }
            dist[x] = x as i32 - last;
        }
        let mut next = w as i32;
        for x in (0..w).rev() {
            if alpha.pixels[row + x].0[3] != 1. {
                next = x as i32;
            }
            row_clear[row + x] = dist[x].min(next - x as i32) > support;
        }
    }
    let mut safe = vec![false; w * h];
    let mut prefix = vec![0i32; h + 1];
    for x in 0..w {
        for y in 0..h {
            prefix[y + 1] = prefix[y] + i32::from(row_clear[y * w + x]);
        }
        for y in 0..h {
            let y_i = y as i32;
            if y_i < support || y_i + support >= h as i32 {
                continue;
            }
            let lo = (y_i - support) as usize;
            let hi = (y_i + support) as usize;
            safe[y * w + x] = prefix[hi + 1] - prefix[lo] == (hi - lo + 1) as i32;
        }
    }
    let mut height = vec![0u32; w];
    let mut stack = Vec::<usize>::new();
    let mut best_area = 0u64;
    let mut best: Option<(i32, i32, u32, u32)> = None;
    for y in 0..h {
        for x in 0..w {
            height[x] = if safe[y * w + x] { height[x] + 1 } else { 0 };
        }
        stack.clear();
        for x in 0..=w {
            let current = if x == w { 0 } else { height[x] };
            while let Some(&top) = stack.last() {
                if height[top] <= current {
                    break;
                }
                stack.pop();
                let bar = height[top] as u64;
                let left = stack.last().map(|i| i + 1).unwrap_or(0);
                let width = (x - left) as u64;
                let area = bar * width;
                if area > best_area {
                    best_area = area;
                    best = Some((
                        rect.x + left as i32,
                        rect.y + y as i32 - height[top] as i32 + 1,
                        width as u32,
                        height[top],
                    ));
                }
            }
            if x < w {
                stack.push(x);
            }
        }
    }
    best.filter(|_| best_area > 0)
        .map(|(x, y, w, h)| Rect::new(x, y, w, h))
}

/// Keep the filter boundary in byte space until the final quantization. Going
/// byte -> UNORM float -> opacity -> byte can move exact half-byte alpha to
/// opposite sides of a rounding boundary after GPU algebra simplification.
pub(crate) fn color_shadow_rgba8(
    surface: &Surface,
    alpha: &Surface,
    rgb: [f32; 3],
    opacity: f32,
    dx: f64,
    dy: f64,
    inner: bool,
) -> Result<Surface, String> {
    let mut out = surface.new_like(surface.rect)?;
    let sample = |x: f32, y: f32| {
        let x = x - alpha.rect.x as f32 - 0.5;
        let y = y - alpha.rect.y as f32 - 0.5;
        let (ix, iy) = (
            x.floor() as i32 + alpha.rect.x,
            y.floor() as i32 + alpha.rect.y,
        );
        let (u, v) = (x - x.floor(), y - y.floor());
        let byte = |x, y| (alpha.at(x, y).0[3] * 255.).round_ties_even();
        let top = byte(ix, iy) * (1. - u) + byte(ix + 1, iy) * u;
        let bottom = byte(ix, iy + 1) * (1. - u) + byte(ix + 1, iy + 1) * u;
        top * (1. - v) + bottom * v
    };
    for y in out.rect.y..out.rect.bottom() {
        for x in out.rect.x..out.rect.right() {
            let b = sample(x as f32 + 0.5 - dx as f32, y as f32 + 0.5 - dy as f32);
            let coverage = if inner {
                (surface.at(x, y).0[3] * 255.).round_ties_even() * (1. - b / 255.)
            } else {
                b
            };
            let alpha_fixed =
                ((opacity * coverage).clamp(0., 255.) * 65536.).round_ties_even() as u32;
            // 255 * (255 * 65536) = 4_261_478_400, safely below u32::MAX.
            // Q16 byte alpha avoids reassociation of RGB * opacity * coverage.
            let channels =
                [rgb[0], rgb[1], rgb[2], 1.].map(|c| (c * 255.).round_ties_even() as u32);
            const DENOMINATOR: u32 = 255 * 65536;
            out.pixels[out.rect.index(x, y).expect("shadow bounds")] = Pixel(channels.map(|c| {
                let numerator = c * alpha_fixed;
                let q = numerator / DENOMINATOR;
                let r = numerator % DENOMINATOR;
                (q + u32::from(r * 2 > DENOMINATOR || (r * 2 == DENOMINATOR && q % 2 == 1))) as f32
                    / 255.
            }));
        }
    }
    Ok(out)
}

fn sample_delta(offset: f64) -> (i32, f32) {
    let shifted = -offset;
    let base = shifted.floor();
    (base as i32, (shifted - base) as f32)
}

#[inline(always)]
fn shadow_tap(alpha: &Surface, x: i32, y: i32) -> f32 {
    let rect = alpha.rect;
    if x < rect.x || y < rect.y || x >= rect.right() || y >= rect.bottom() {
        return 0.;
    }
    alpha.pixels[(y - rect.y) as usize * rect.w as usize + (x - rect.x) as usize].0[3]
}

// The alpha buffer has no further readers in shadow_with_filter. Traverse
// against the vertical translation so all nonzero bilinear taps are still
// original alpha. Stage a complete output row before overwriting any horizontal
// taps. This preserves the existing sampler, including fractional offsets.
fn color_shadow_linear_owned(
    surface: &Surface,
    alpha: Surface,
    color: Pixel,
    dx: f64,
    dy: f64,
    inner: bool,
) -> Result<Surface, String> {
    color_shadow_linear_owned_impl(surface, alpha, color, dx, dy, inner, false)
}
pub(crate) fn color_shadow_linear_owned_impl(
    surface: &Surface,
    mut alpha: Surface,
    color: Pixel,
    dx: f64,
    dy: f64,
    inner: bool,
    occluded: bool,
) -> Result<Surface, String> {
    debug_assert_eq!(surface.rect, alpha.rect);
    let rect = alpha.rect;
    let width = rect.w as usize;
    let _scratch = alpha.reserve_scratch::<Pixel>(width)?;
    let mut row = vec![Pixel::default(); width];
    // Every integer pixel center shares one bilinear offset.
    let (x_delta, u) = sample_delta(dx);
    let (y_delta, v) = sample_delta(dy);
    for line in 0..rect.h as i32 {
        let y = if dy > 0. {
            rect.bottom() - 1 - line
        } else {
            rect.y + line
        };
        let src_row = (y - rect.y) as usize * width;
        let iy = y + y_delta;
        row.copy_from_slice(&surface.pixels[src_row..src_row + width]);
        for (at, pixel) in row.iter_mut().enumerate() {
            // Outer shadow is painted under the source. An opaque source pixel
            // hides that shadow, so the copied source pixel stays.
            if occluded && !inner && pixel.0[3] == 1. {
                continue;
            }
            let src_a = pixel.0[3];
            let ix = rect.x + at as i32 + x_delta;
            // A zero horizontal fraction ignores the two right taps. Matching
            // vertical samples cancel to that value, including the exact-zero
            // case bilinear otherwise sends through the integer accumulator.
            let b = if u == 0. {
                let above = shadow_tap(&alpha, ix, iy);
                let below = shadow_tap(&alpha, ix, iy + 1);
                if above.to_bits() == below.to_bits() {
                    if above == 0. { 0. } else { above }
                } else {
                    crate::sampling::bilinear(
                        [
                            above,
                            shadow_tap(&alpha, ix + 1, iy),
                            below,
                            shadow_tap(&alpha, ix + 1, iy + 1),
                        ],
                        u,
                        v,
                    )
                }
            } else {
                crate::sampling::bilinear(
                    [
                        shadow_tap(&alpha, ix, iy),
                        shadow_tap(&alpha, ix + 1, iy),
                        shadow_tap(&alpha, ix, iy + 1),
                        shadow_tap(&alpha, ix + 1, iy + 1),
                    ],
                    u,
                    v,
                )
            };
            let coverage = if inner { src_a * (1. - b) } else { b };
            *pixel = color.opacity(coverage);
        }
        alpha.pixels[src_row..src_row + width].copy_from_slice(&row);
    }
    Ok(alpha)
}

pub(crate) fn color_shadow_linear(
    surface: &Surface,
    alpha: &Surface,
    color: Pixel,
    dx: f64,
    dy: f64,
    inner: bool,
) -> Result<Surface, String> {
    let mut out = surface.new_like(surface.rect)?;
    for y in out.rect.y..out.rect.bottom() {
        for x in out.rect.x..out.rect.right() {
            let b = alpha
                .sample_linear(f64::from(x) + 0.5 - dx, f64::from(y) + 0.5 - dy)
                .0[3];
            let coverage = if inner {
                surface.at(x, y).0[3] * (1. - b)
            } else {
                b
            };
            out.pixels[out.rect.index(x, y).expect("shadow")] = color.opacity(coverage);
        }
    }
    Ok(out)
}
pub fn noise(x: i32, y: i32, seed: u32) -> f32 {
    let mut h = (x as u32).wrapping_mul(0x9e3779b1) ^ (y as u32).wrapping_mul(0x85ebca77) ^ seed;
    h ^= h >> 16;
    h = h.wrapping_mul(0x7feb352d);
    h ^= h >> 15;
    h = h.wrapping_mul(0x846ca68b);
    h ^= h >> 16;
    (h & 0x00ffffff) as f32 / 0x00ffffff as f32
}
pub fn texture(
    input: &Surface,
    amount: f64,
    transform: crate::math::Transform,
) -> Result<Surface, String> {
    texture_impl(input, amount, transform, false)
}
pub fn texture_linear(
    input: &Surface,
    amount: f64,
    transform: crate::math::Transform,
) -> Result<Surface, String> {
    texture_impl(input, amount, transform, true)
}
/// Color-independent sample-address field for managed GPU displacement. The
/// same binary64 coordinate compiler is used by native and WASM. Each texel
/// stores relative integer cell x/y and separately rounded binary32 fractions;
/// GPU backends still fetch and interpolate their own rendered color surfaces.
/// This avoids JSON payloads, f32 inverse matrices and a coordinate round trip
/// through a single f32 value. It is not a CPU color-render fallback.
pub fn texture_sampling_grid(
    rect: Rect,
    amount: f64,
    transform: crate::math::Transform,
) -> Result<Vec<f32>, String> {
    if !amount.is_finite() {
        return Err("Nonfinite texture displacement".into());
    }
    let inverse = transform.inverse_composed(rect)?;
    crate::sampling::coordinate_grid(rect, rect, |x, y| {
        Some(texture_location(x, y, amount, transform, inverse))
    })
}
fn texture_location(
    x: i32,
    y: i32,
    amount: f64,
    transform: crate::math::Transform,
    inverse: crate::math::Transform,
) -> crate::math::Point {
    let local = inverse.point(crate::math::Point::new(
        f64::from(x) + 0.5,
        f64::from(y) + 0.5,
    ));
    let nx = local.x.floor() as i32;
    let ny = local.y.floor() as i32;
    let dx = (f64::from(noise(nx, ny, 13)) - 0.5) * amount;
    let dy = (f64::from(noise(nx, ny, 29)) - 0.5) * amount;
    transform.point(local + crate::math::Point::new(dx, dy))
}
fn texture_impl(
    input: &Surface,
    amount: f64,
    transform: crate::math::Transform,
    linear: bool,
) -> Result<Surface, String> {
    if amount == 0. {
        return input.try_clone();
    }
    let mut out = input.try_clone()?;
    let inverse = transform.inverse_composed(input.rect)?;
    for y in out.rect.y..out.rect.bottom() {
        for x in out.rect.x..out.rect.right() {
            let index = out.rect.index(x, y).expect("bounds");
            let original = input.pixels[index];
            // The effect halo keeps room for the displacement lookup, but a
            // texel the shape did not paint is not a sample destination.
            // Writing it would grow an integer rectangle by the noise reach.
            if original.0[3] <= 0. {
                continue;
            }
            let sample = texture_location(x, y, amount, transform, inverse);
            if !sample.finite() {
                return Err("Nonfinite texture sample coordinate".into());
            }
            let shifted = if linear {
                input.sample_linear(sample.x, sample.y)
            } else {
                input.sample(sample.x, sample.y)
            };
            // The missing weight of a displaced edge sample must not reveal
            // the backdrop through a fully covered texel. Keep partial
            // coverage and all fully covered lookups on their original paths.
            out.pixels[index] = if original.0[3] == 1. && shifted.0[3] < 1. {
                crate::blend::over(original, shifted, "normal")
            } else {
                shifted
            };
        }
    }
    Ok(out)
}
pub fn copy_region(input: &Surface, rect: Rect) -> Result<Surface, String> {
    let mut out = input.new_like(rect)?;
    if rect.x >= input.rect.x
        && rect.y >= input.rect.y
        && rect.right() <= input.rect.right()
        && rect.bottom() <= input.rect.bottom()
    {
        let width = rect.w as usize;
        for y in rect.y..rect.bottom() {
            let src = input.rect.index(rect.x, y).expect("contained source");
            let dst = rect.index(rect.x, y).expect("output rect");
            out.pixels[dst..dst + width].copy_from_slice(&input.pixels[src..src + width]);
        }
        return Ok(out);
    }
    for y in rect.y..rect.bottom() {
        for x in rect.x..rect.right() {
            out.pixels[rect.index(x, y).expect("bounds")] = input.at(x, y);
        }
    }
    Ok(out)
}

/// The same ordered jump-flood distance field used by the GPU glass shader.
/// The result is unmasked; each geometric sample applies its own coverage later.
pub(crate) fn glass_unmasked(
    backdrop: &Surface,
    mask: &Surface,
    material: crate::material::GlassMaterial,
    rgba8: bool,
) -> Result<Surface, String> {
    let depth = material.depth;
    let refraction = material.refraction;
    let light = material.light;
    let r = backdrop.rect;
    let w = r.w as usize;
    let w_i = r.w as i32;
    let h_i = r.h as i32;
    let _scratch = backdrop.reserve_scratch::<[i32; 2]>(r.pixels() * 2)?;
    let mut field = vec![[-1_i32; 2]; r.pixels()];
    for y in 0..r.h as i32 {
        for x in 0..r.w as i32 {
            if mask.at(r.x + x, r.y + y).0[3] <= 0.5 {
                field[y as usize * r.w as usize + x as usize] = [x, y];
            }
        }
    }
    let mut step = r.w.max(r.h).max(1).next_power_of_two() / 2;
    let mut next = vec![[-1_i32; 2]; r.pixels()];
    while step >= 1 {
        let offset = step as i32;
        for y in 0..h_i {
            let has_m = y >= offset;
            let has_p = y + offset < h_i;
            let row_m = if has_m { (y - offset) as usize * w } else { 0 };
            let row_0 = y as usize * w;
            let row_p = if has_p { (y + offset) as usize * w } else { 0 };
            for x in 0..w_i {
                let idx = row_0 + x as usize;
                let own = field[idx];
                if own[0] == x && own[1] == y {
                    next[idx] = own;
                    continue;
                }
                let has_xm = x >= offset;
                let has_xp = x + offset < w_i;
                let xm = if has_xm { (x - offset) as usize } else { 0 };
                let x0 = x as usize;
                let xp = if has_xp { (x + offset) as usize } else { 0 };
                let mut best = [-1, -1];
                let mut score = f32::INFINITY;
                macro_rules! consider {
                    ($idx:expr) => {{
                        let p = field[$idx];
                        if p[0] >= 0 {
                            let a = (x - p[0]) as f32;
                            let b = (y - p[1]) as f32;
                            let d = a * a + b * b;
                            if d < score {
                                score = d;
                                best = p;
                            }
                        }
                    }};
                }
                if has_m {
                    if has_xm {
                        consider!(row_m + xm);
                    }
                    consider!(row_m + x0);
                    if has_xp {
                        consider!(row_m + xp);
                    }
                }
                if has_xm {
                    consider!(row_0 + xm);
                }
                consider!(row_0 + x0);
                if has_xp {
                    consider!(row_0 + xp);
                }
                if has_p {
                    if has_xm {
                        consider!(row_p + xm);
                    }
                    consider!(row_p + x0);
                    if has_xp {
                        consider!(row_p + xp);
                    }
                }
                next[idx] = best;
                let _ = score;
            }
        }
        std::mem::swap(&mut field, &mut next);
        step /= 2;
    }
    let h = h_i;
    let distance_at = |field: &[[i32; 2]], x: i32, y: i32| {
        let p = if x < 0 || y < 0 || x >= w_i || y >= h {
            [0, 0]
        } else {
            field[y as usize * w + x as usize]
        };
        if p[0] < 0 {
            return 1_000_000_f32;
        }
        let a = (x - p[0]) as f32;
        let b = (y - p[1]) as f32;
        (a * a + b * b).sqrt()
    };
    // The JFA scratch is idle after the last pass; reuse it to hold the
    // per-pixel nearest-seed distance bits rather than allocating another
    // surface-sized buffer or changing the charged scratch allowance.
    for y in 0..h {
        let row = y as usize * w;
        for x in 0..w_i {
            next[row + x as usize] = [distance_at(&field, x, y).to_bits() as i32, 0];
        }
    }
    let distance = |x: i32, y: i32| {
        if x < 0 || y < 0 || x >= w_i || y >= h {
            let p = [0, 0];
            let a = (x - p[0]) as f32;
            let b = (y - p[1]) as f32;
            (a * a + b * b).sqrt()
        } else {
            f32::from_bits(next[y as usize * w + x as usize][0] as u32)
        }
    };
    let mut result = backdrop.try_clone()?;
    for y in 0..h {
        for x in 0..w_i {
            let d = distance(x, y);
            let gx = distance(x + 1, y) - distance(x - 1, y);
            let gy = distance(x, y + 1) - distance(x, y - 1);
            if material.modern {
                let pixel = crate::material::glass_pixel(
                    backdrop,
                    [r.x + x, r.y + y],
                    d,
                    [gx, gy],
                    material,
                    !rgba8,
                );
                result.pixels[y as usize * r.w as usize + x as usize] = if rgba8 {
                    pixel.rgba8_quantized()
                } else {
                    pixel
                };
                continue;
            }
            let len = (gx * gx + gy * gy).sqrt().max(1e-5);
            let factor = (1. - d / depth.max(4.)).clamp(0., 1.);
            let px = (r.x + x) as f32 + 0.5 + gx / len * refraction * factor * factor;
            let py = (r.y + y) as f32 + 0.5 + gy / len * refraction * factor * factor;
            let highlight = (gx - gy).abs() / len * factor * light * 0.25;
            if rgba8 {
                // Refraction and lighting are separate SDR materialization
                // boundaries, followed by exact byte source-over. Do not let
                // a driver's contraction of lighting into interpolation choose
                // the final half-byte direction.
                let sampled = backdrop.sample_rgba8(f64::from(px), f64::from(py));
                let light = Pixel::rgba(1., 1., 1., highlight).rgba8_quantized();
                result.pixels[y as usize * r.w as usize + x as usize] =
                    sampled.over_rgba8(light, 1.);
                continue;
            }
            let pixel = crate::blend::over(
                backdrop.sample_linear(f64::from(px), f64::from(py)),
                Pixel::rgba(1., 1., 1., highlight),
                "normal",
            );
            // Only legacy SDR intermediates use byte storage. Managed glass
            // must preserve extended linear RGB and unquantized alpha.
            result.pixels[y as usize * r.w as usize + x as usize] = pixel;
        }
    }
    Ok(result)
}

#[cfg(test)]
mod gradient_blur_pipeline_tests {
    use super::*;
    use crate::math::Transform;

    fn surface(rect: Rect, fill: fn(i32, i32) -> [f32; 4]) -> Surface {
        let mut s = Surface::new(rect).unwrap();
        for y in rect.y..rect.bottom() {
            for x in rect.x..rect.right() {
                if let Some(i) = rect.index(x, y) {
                    s.pixels[i] = crate::blend::Pixel(fill(x, y));
                }
            }
        }
        s
    }

    #[test]
    fn composite_blends_blur_end_and_passes_sharp_end_through() {
        // 40x1 strip, gradient along x 0→40, strength 0→8 (smooth tier).
        let rect = Rect::new(0, 0, 40, 1);
        let mut target = surface(rect, |_, _| [0., 1., 0., 1.]); // sharp green
        let blurred = surface(rect, |_, _| [1., 0., 0., 1.]); // blurred red
        let params = crate::scene::GradientBlurParameters {
            start: [0., 0.],
            end: [40., 0.],
            start_count: 0.,
            end_count: 8.,
            smooth: true,
            sketch: None,
        };
        gradient_blur_composite(&mut target, &blurred, &Transform::default(), &params);
        let px = |x: i32| target.pixels[rect.index(x, 0).unwrap()].0;
        // t≈0 (x=0): strength < 1 → sharp passes through untouched.
        assert_eq!(px(0), [0., 1., 0., 1.]);
        // t=1 (x=39): heavy blur dominates → strongly red.
        assert!(px(39)[0] > 0.9 && px(39)[1] < 0.1, "end {:#?}", px(39));
        // monotone ramp along the gradient.
        let mid = px(20)[0];
        assert!(
            mid > px(5)[0] && mid < px(35)[0],
            "ramp {} < {} < {}",
            px(5)[0],
            mid,
            px(35)[0]
        );
    }

    #[test]
    fn variable_gaussian_matches_uniform_sigma_on_axis_aligned_columns() {
        let rect = Rect::new(0, 0, 96, 48);
        let mut source = Surface::new(rect).unwrap();
        for y in 0..48 {
            for x in 0..96 {
                let on = (x / 8) % 2 == 0;
                let color = if on { 17. / 255. } else { 238. / 255. };
                source.pixels[rect.index(x, y).unwrap()] = Pixel([color, color, color, 1.]);
            }
        }
        let horizontal = [1. / 95., 0., -0.5 / 95.];
        let code = |pixel: Pixel| (pixel.0[0] * 255.).round() as i16;
        let filtered =
            variable_endpoint_gaussian(&source, horizontal, 2., 6., crate::math::Point::default())
                .unwrap();
        for x in [16_i32, 32, 48, 64, 80] {
            let t = (horizontal[0] * (f64::from(x) + 0.5) + horizontal[2]).clamp(0., 1.);
            let sigma = 2. + 4. * t;
            let uniform = blur(&source, sigma).unwrap();
            for y in 16..32 {
                assert_eq!(
                    code(filtered.at(x, y)),
                    code(uniform.at(x, y)),
                    "x={x} y={y} sigma={sigma}"
                );
            }
        }
        let vertical = [0., 1. / 47., -0.5 / 47.];
        let down =
            variable_endpoint_gaussian(&source, vertical, 2., 6., crate::math::Point::default())
                .unwrap();
        for y in [16_i32, 24, 32] {
            let t = (vertical[1] * (f64::from(y) + 0.5) + vertical[2]).clamp(0., 1.);
            let sigma = 2. + 4. * t;
            let uniform = blur(&source, sigma).unwrap();
            for x in 16..80 {
                assert_eq!(
                    code(down.at(x, y)),
                    code(uniform.at(x, y)),
                    "vertical y={y} x={x}"
                );
            }
        }
        let flat = variable_endpoint_gaussian(
            &source,
            [0., 0., 0.],
            4.,
            4.,
            crate::math::Point::default(),
        )
        .unwrap();
        assert_eq!(flat.pixels, blur(&source, 4.).unwrap().pixels);
    }

    #[test]
    fn variable_tent_matches_a_uniform_integer_radius() {
        let rect = Rect::new(2, -3, 24, 16);
        let mut source = Surface::new(rect).unwrap();
        for (i, pixel) in source.pixels.iter_mut().enumerate() {
            let on = (i / 3) % 2 == 0;
            pixel.0 = if on {
                [0.07, 0.13, 0.91, 1.]
            } else {
                [0.86, 0.84, 0.11, 1.]
            };
        }
        let field = crate::gradient_blur::CompositeField {
            a: 0.,
            b: 0.,
            c: 0.,
            start_count: 0.,
            end_count: 0.,
            smooth: true,
        };
        for radius in [1., 4., 12.] {
            let uniform = portable_tent_blur_edge(&source, radius, true).unwrap();
            let varying = variable_endpoint_tent(
                &source,
                &field,
                radius,
                radius + 3.,
                crate::math::Point::default(),
                true,
            )
            .unwrap();
            assert_eq!(
                varying.pixels.len(),
                uniform.pixels.len(),
                "radius {radius}"
            );
            for (index, (left, right)) in varying.pixels.iter().zip(&uniform.pixels).enumerate() {
                assert_eq!(
                    left.0, right.0,
                    "radius {radius} pixel {index}: {:?} vs {:?}",
                    left.0, right.0
                );
            }
        }
    }

    #[test]
    fn vertical_ramp_rows_match_the_uniform_radius() {
        let rect = Rect::new(0, 0, 96, 80);
        let mut source = Surface::new(rect).unwrap();
        for y in 0..80 {
            for x in 0..96 {
                let on = (x / 8) % 2 == 0;
                let color = if on { 17. / 255. } else { 238. / 255. };
                source.pixels[rect.index(x, y).unwrap()] = Pixel([color, color, color, 1.]);
            }
        }
        let code = |pixel: Pixel| pixel.0.map(|value| (value * 255.).round() as i16);
        let delta = |left: Pixel, right: Pixel| {
            let (left, right) = (code(left), code(right));
            (0..4)
                .map(|channel| (left[channel] - right[channel]).abs())
                .max()
                .unwrap()
        };
        let at = |image: &Surface, x: i32, y: i32| image.pixels[rect.index(x, y).unwrap()];
        let vertical = crate::gradient_blur::CompositeField {
            a: 0.,
            b: 1. / 31.,
            c: -16.5 / 31.,
            start_count: 0.,
            end_count: 0.,
            smooth: true,
        };
        let horizontal = crate::gradient_blur::CompositeField {
            a: 1. / 63.,
            b: 0.,
            c: -16.5 / 63.,
            start_count: 0.,
            end_count: 0.,
            smooth: true,
        };
        let filtered = variable_endpoint_tent(
            &source,
            &vertical,
            4.,
            12.,
            crate::math::Point::default(),
            true,
        )
        .unwrap();
        let across = variable_endpoint_tent(
            &source,
            &horizontal,
            4.,
            12.,
            crate::math::Point::default(),
            true,
        )
        .unwrap();
        for y in 16..48 {
            let t = vertical.b.mul_add(y as f32 + 0.5, vertical.c).clamp(0., 1.);
            let radius = f64::from(4. + (12. - 4.) * t);
            let uniform = portable_tent_blur_edge(&source, radius, true).unwrap();
            let gap = (0..96)
                .map(|x| delta(at(&filtered, x, y), at(&uniform, x, y)))
                .max()
                .unwrap();
            assert_eq!(
                gap, 0,
                "row {y} radius {radius} differs from the uniform tent"
            );
        }
        for x in [16, 79] {
            let t = horizontal
                .a
                .mul_add(x as f32 + 0.5, horizontal.c)
                .clamp(0., 1.);
            let radius = f64::from(4. + (12. - 4.) * t);
            let uniform = portable_tent_blur_edge(&source, radius, true).unwrap();
            for y in 0..80 {
                assert_eq!(
                    delta(at(&across, x, y), at(&uniform, x, y)),
                    0,
                    "column {x} y {y} radius {radius}"
                );
            }
        }
    }

    /// `vector.wgsl` `tentSideQ24` is this limb routine. Fractional progressive
    /// taps must use the portable Q24 kernel, not an f32 tent approximation.
    #[test]
    fn rational_q24_matches_the_portable_kernel() {
        fn q24(numer: u128, denom: u128) -> u32 {
            if denom == 0 || numer == 0 {
                return 0;
            }
            let q = numer / denom;
            let r = numer % denom;
            let up = r > denom - r || (r == denom - r && q % 2 == 1);
            q as u32 + u32::from(up)
        }
        fn shift(value: u128, power: i32) -> (u128, u128) {
            if power >= 0 {
                (value << power, 1)
            } else {
                (value, 1u128 << (-power) as u32)
            }
        }
        fn side(radius: f32, offset: u32) -> u32 {
            if !(radius > 0.) || offset == 0 {
                return 0;
            }
            let bits = radius.to_bits();
            let biased = ((bits >> 23) & 255) as i32;
            if biased == 0 || biased == 255 {
                return 0;
            }
            let sig = ((bits & 0x7fffff) | 0x800000) as u128;
            let exp = biased - 150;
            let x = u128::from(offset);
            let square = sig * sig;
            if radius <= 1. {
                if offset != 1 {
                    return 0;
                }
                let (n, d) = shift(sig, exp + 24);
                return q24(n, d * 6);
            }
            let within = if exp >= 0 {
                u128::from(offset) + 1 <= sig << exp
            } else {
                (u128::from(offset) + 1) << (-exp) as u32 <= sig
            };
            if within {
                if exp >= 0 {
                    let gap = (sig << exp) - x;
                    let (n, d) = shift(gap, 24 - 2 * exp);
                    return q24(n, square * d);
                }
                let k = (-exp) as u32;
                return q24((sig - (x << k)) << (k + 24), square);
            }
            let cube = |v: u128| v * v * v;
            if exp >= 0 {
                let whole = sig << exp;
                let edge = |delta: i128| {
                    let raw = whole as i128 + delta;
                    if raw > 0 { cube(raw as u128) } else { 0 }
                };
                let numer = edge(1 - x as i128).saturating_sub(2 * edge(-(x as i128)));
                let (n, d) = shift(numer, 24 - 2 * exp);
                return q24(n, square * d * 6);
            }
            let k = (-exp) as u32;
            let edge = |delta: i128| {
                let raw = sig as i128 + delta * (1u128 << k) as i128;
                if raw > 0 { cube(raw as u128) } else { 0 }
            };
            let numer = edge(1 - x as i128).saturating_sub(2 * edge(-(x as i128)));
            let (n, d) = shift(numer, 24 - (k as i32));
            q24(n, square * d * 6)
        }
        fn shl128(a: [u32; 4], shift: u32) -> [u32; 4] {
            if shift == 0 {
                return a;
            }
            if shift >= 128 {
                return [0; 4];
            }
            let words = (shift >> 5) as usize;
            let bits = shift & 31;
            let mut out = [0u32; 4];
            for i in words..4 {
                let src = i - words;
                out[i] = a[src] << bits;
                if bits != 0 && src > 0 {
                    out[i] |= a[src - 1] >> (32 - bits);
                }
            }
            out
        }
        fn sub128(a: [u32; 4], b: [u32; 4]) -> [u32; 4] {
            let mut out = [0u32; 4];
            let mut borrow = 0u32;
            for i in 0..4 {
                let (d1, b1) = a[i].overflowing_sub(b[i]);
                let (d2, b2) = d1.overflowing_sub(borrow);
                out[i] = d2;
                borrow = u32::from(b1 || b2);
            }
            out
        }
        fn ge128(a: [u32; 4], b: [u32; 4]) -> bool {
            for i in (0..4).rev() {
                if a[i] != b[i] {
                    return a[i] > b[i];
                }
            }
            true
        }
        fn q24_limb(numer: [u32; 4], den_lo: u32, den_hi: u32) -> u32 {
            if den_lo == 0 && den_hi == 0 {
                return 0;
            }
            let den = [den_lo, den_hi, 0, 0];
            let mut rem = numer;
            let mut q = 0u32;
            for bit in (0..24).rev() {
                let trial = shl128(den, bit);
                if ge128(rem, trial) {
                    rem = sub128(rem, trial);
                    q |= 1 << bit;
                }
            }
            let twice = shl128(rem, 1);
            if !ge128(den, twice) || (twice == den && q % 2 == 1) {
                q += 1;
            }
            q
        }
        fn split(value: u128) -> (u32, u32) {
            (value as u32, (value >> 32) as u32)
        }
        fn side_limb(radius: f32, offset: u32) -> u32 {
            if !(radius > 0.) || offset == 0 {
                return 0;
            }
            let bits = radius.to_bits();
            let biased = ((bits >> 23) & 255) as i32;
            if biased == 0 || biased == 255 {
                return 0;
            }
            let sig = (bits & 0x7fffff) | 0x800000;
            let exp = biased - 150;
            let square = (sig as u64) * (sig as u64);
            let (sq_lo, sq_hi) = (square as u32, (square >> 32) as u32);
            if radius <= 1. {
                if offset != 1 {
                    return 0;
                }
                let power = exp + 24;
                let (n, d) = if power >= 0 {
                    (shl128([sig, 0, 0, 0], power as u32), 6u128)
                } else {
                    ([sig, 0, 0, 0], 6u128 << (-power) as u32)
                };
                let (d_lo, d_hi) = split(d);
                return q24_limb(n, d_lo, d_hi);
            }
            let k = (-exp) as u32;
            let within = ((u64::from(offset) + 1) << k) <= u64::from(sig);
            if within {
                let gap = u64::from(sig) - (u64::from(offset) << k);
                let (g_lo, g_hi) = (gap as u32, (gap >> 32) as u32);
                return q24_limb(shl128([g_lo, g_hi, 0, 0], k + 24), sq_lo, sq_hi);
            }
            let cube = |raw: u128| raw * raw * raw;
            let edge = |delta: i64| {
                let raw = sig as i64 + delta * (1i64 << k);
                if raw > 0 { cube(raw as u128) } else { 0 }
            };
            let numer = edge(1 - offset as i64).saturating_sub(2 * edge(-(offset as i64)));
            let power = 24 - k as i32;
            let (n, d) = if power >= 0 {
                (
                    shl128(
                        [
                            numer as u32,
                            (numer >> 32) as u32,
                            (numer >> 64) as u32,
                            (numer >> 96) as u32,
                        ],
                        power as u32,
                    ),
                    u128::from(square) * 6,
                )
            } else {
                let packed = [
                    numer as u32,
                    (numer >> 32) as u32,
                    (numer >> 64) as u32,
                    (numer >> 96) as u32,
                ];
                (packed, (u128::from(square) * 6) << (-power) as u32)
            };
            let (d_lo, d_hi) = split(d);
            q24_limb(n, d_lo, d_hi)
        }
        for step in 1..512u32 {
            for &radius in &[
                step as f32 / 32.,
                step as f32 * 0.125,
                0.015625,
                1.5,
                12.25,
                20.5,
            ] {
                if !(radius > 0. && radius <= 64.) {
                    continue;
                }
                let kernel = quantized_tent_kernel(f64::from(radius)).unwrap();
                for (i, weight) in kernel.iter().enumerate().skip(1) {
                    assert_eq!(
                        side(radius, i as u32),
                        *weight,
                        "radius {radius} offset {i}"
                    );
                    assert_eq!(
                        side_limb(radius, i as u32),
                        *weight,
                        "limb radius {radius} offset {i}"
                    );
                }
            }
        }
    }

    #[test]
    fn endpoint_mix_keeps_each_authored_radius_image() {
        let rect = Rect::new(0, 0, 8, 1);
        let mut start = surface(rect, |_, _| [0.25, 0., 0., 1.]);
        let end = surface(rect, |_, _| [0., 0.75, 0., 1.]);
        let params = crate::scene::GradientBlurParameters {
            start: [0.5, 0.],
            end: [7.5, 0.],
            start_count: 4.,
            end_count: 12.,
            smooth: true,
            sketch: None,
        };
        gradient_endpoint_mix_at(
            &mut start,
            &end,
            &Transform::default(),
            &params,
            crate::math::Point::default(),
        );
        assert_eq!(
            start.pixels[rect.index(0, 0).unwrap()].0,
            [0.25, 0., 0., 1.]
        );
        assert_eq!(
            start.pixels[rect.index(7, 0).unwrap()].0,
            [0., 0.75, 0., 1.]
        );
        let mid = start.pixels[rect.index(4, 0).unwrap()].0;
        assert!(
            mid[0] > 0.05 && mid[0] < 0.2 && mid[1] > 0.3 && mid[1] < 0.6,
            "{mid:?}"
        );
    }

    #[test]
    fn off_axis_projection_clamps_to_segment() {
        let rect = Rect::new(0, 0, 10, 10);
        let mut target = surface(rect, |_, _| [0., 1., 0., 1.]);
        let blurred = surface(rect, |_, _| [1., 0., 0., 1.]);
        let params = crate::scene::GradientBlurParameters {
            start: [0., 5.],
            end: [10., 5.],
            start_count: 0.,
            end_count: 8.,
            smooth: true,
            sketch: None,
        };
        gradient_blur_composite(&mut target, &blurred, &Transform::default(), &params);
        // same x ⇒ same strength regardless of y (projection semantics)
        let a = target.pixels[rect.index(5, 1).unwrap()].0;
        let b = target.pixels[rect.index(5, 9).unwrap()].0;
        assert_eq!(a, b);
    }
}

#[cfg(test)]
mod gaussian_scanline_memory_tests {
    use super::*;
    use crate::memory::Budget;

    #[test]
    fn gaussian_region_matches_full_domain_bits_at_edges_and_negative_origins() {
        let domain = Rect::new(-19, -27, 71, 63);
        let mut source = Surface::new(domain).unwrap();
        for (i, p) in source.pixels.iter_mut().enumerate() {
            *p = Pixel(std::array::from_fn(|c| {
                ((i * 73 + c * 19) % 1024) as f32 / 1023.
            }));
        }
        for sigma in [0., 0.09, 0.5, 1., 2.25, 7.5] {
            let reference = blur(&source, sigma).unwrap();
            for output in [
                Rect::new(-19, -27, 13, 11),
                Rect::new(-3, -4, 17, 19),
                Rect::new(40, 29, 12, 7),
            ] {
                let actual = gaussian_region(&source, domain, output, sigma).unwrap();
                let owned = copy_region(&source, actual.rect).unwrap();
                let capacity = owned.pixels.capacity();
                let owned = blur_owned_capture(owned, output, sigma).unwrap();
                assert_eq!(owned.rect, output);
                assert_eq!(owned.pixels.capacity(), capacity);
                for y in output.y..output.bottom() {
                    for x in output.x..output.right() {
                        let expected = reference.at(x, y).0.map(f32::to_bits);
                        assert_eq!(actual.at(x, y).0.map(f32::to_bits), expected);
                        assert_eq!(
                            owned.at(x, y).0.map(f32::to_bits),
                            expected,
                            "sigma={sigma} ({x},{y})",
                        );
                    }
                }
            }
        }
    }

    #[test]
    #[ignore = "large real CPU high-zoom regression; run explicitly"]
    fn high_zoom_shadow_renders_at_3200_percent_under_production_budget() {
        use crate::renderer::{Engine, RenderOptions};
        use serde_json::json;
        let mut engine = Engine::new();
        engine.load_document(&json!({
            "schemaVersion":5,"id":"d","name":"Shadow budget",
            "pages":[{"id":"p","name":"p","children":["a"],"background":"#ffffff"}],
            "nodes":{"a":{"id":"a","kind":"rectangle","transform":[1,0,0,1,70,80],
                "width":700,"height":570,"fills":[{"kind":"solid","color":"#8073dd"}],
                "effects":[{"kind":"shadow","radius":8,"x":0,"y":8,"spread":0,"color":"#172033","opacity":0.25}]}}
        }).to_string()).unwrap();
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId":"p","width":640,"height":480,"transparent":false,
            "rasterProfile":"analytic","view":{"zoom":32,"x":320-150*32,"y":240-140*32}
        }))
        .unwrap();
        let pixels = engine.render(&options).unwrap();
        assert_eq!(pixels.len(), 640 * 480 * 4);
        let ledger = engine.compositing_ledger();
        assert_eq!(ledger.budget_rejections, 0);
        assert!(ledger.scene_peak_bytes <= crate::memory::COMPOSITING_BYTES);
        eprintln!("3200% direct peak={} bytes", ledger.scene_peak_bytes);
        let crop = engine
            .render_device_rect(&options, 213, 157, 31, 27)
            .unwrap();
        for row in 0..27 {
            assert_eq!(
                &crop[row * 31 * 4..(row + 1) * 31 * 4],
                &pixels[((row + 157) * 640 + 213) * 4..((row + 157) * 640 + 244) * 4]
            );
        }
        let _frame = engine.render_tiled_frame(&options, None).unwrap();
        assert_eq!(engine.compositing_ledger().budget_rejections, 0);
    }

    #[test]
    fn consuming_shadow_color_matches_bilinear_reference_for_all_directions() {
        let mut source = Surface::new(Rect::new(-7, 13, 19, 17)).unwrap();
        for (i, p) in source.pixels.iter_mut().enumerate() {
            *p = Pixel([0., 0., 0., ((i * 71) % 256) as f32 / 255.]);
        }
        for dx in [-23., -1.25, -0.2, 0., 0.125, 2., 37.] {
            for dy in [-20., -2., -0.125, 0., f64::MIN_POSITIVE, 0.2, 1.25, 21.] {
                for inner in [false, true] {
                    let color = Pixel::rgba(0.1, 0.7, 0.3, 0.37);
                    let expected =
                        color_shadow_linear(&source, &source, color, dx, dy, inner).unwrap();
                    let actual = color_shadow_linear_owned(
                        &source,
                        source.try_clone().unwrap(),
                        color,
                        dx,
                        dy,
                        inner,
                    )
                    .unwrap();
                    for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
                        assert_eq!(
                            a.0.map(f32::to_bits),
                            b.0.map(f32::to_bits),
                            "dx={dx}, dy={dy}, inner={inner}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn opaque_shadow_shortcut_preserves_the_painters_normal_source_over() {
        let mut source = Surface::new(Rect::new(-7, 13, 19, 17)).unwrap();
        for (i, p) in source.pixels.iter_mut().enumerate() {
            let a = if i % 7 == 0 {
                1.
            } else {
                ((i * 71) % 256) as f32 / 255.
            };
            *p = Pixel([0.13 * a, 0.57 * a, 0.91 * a, a]);
        }
        let color = Pixel::rgba(0.1, 0.7, 0.3, 0.37);
        for (dx, dy) in [
            (-23., -20.),
            (-1.25, 2.),
            (0., 0.),
            (0.125, -0.2),
            (37., 21.),
        ] {
            let alpha = source.try_clone().unwrap();
            let mut expected = color_shadow_linear(&source, &alpha, color, dx, dy, false).unwrap();
            let mut actual =
                color_shadow_linear_owned_impl(&source, alpha, color, dx, dy, false, true).unwrap();
            expected.composite_unmasked(&source, "normal", 1.);
            actual.composite_unmasked(&source, "normal", 1.);
            for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
                assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
            }
        }
    }

    #[test]
    fn in_place_box_matches_original_bits_including_edges_and_ties() {
        for (w, h) in [(1, 1), (1, 17), (19, 1), (13, 11)] {
            let mut source = Surface::new(Rect::new(-17, 23, w, h)).unwrap();
            for (i, pixel) in source.pixels.iter_mut().enumerate() {
                *pixel = Pixel(std::array::from_fn(|c| {
                    let bits = [0.0_f32, 1., 0.5, f32::from_bits(1), 1. / 255., 0.12345679];
                    bits[(i * 7 + c * 3 + i / 3) % bits.len()]
                }));
            }
            for radius in [1, 2, 8, 32, 128] {
                for horizontal in [false, true] {
                    let expected = box_pass_reference(&source, radius, horizontal).unwrap();
                    let mut actual = source.try_clone().unwrap();
                    box_pass_in_place_domain::<4>(&mut actual, radius, horizontal, true).unwrap();
                    let mut alpha = source.try_clone().unwrap();
                    box_pass_in_place_domain::<1>(&mut alpha, radius, horizontal, true).unwrap();
                    for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
                        assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
                    }
                    for (a, b) in alpha.pixels.iter().zip(&expected.pixels) {
                        assert_eq!(a.0[3].to_bits(), b.0[3].to_bits());
                    }
                }
            }
        }
        // The dyadic fast path: every channel stays inside the unit proof,
        // so the sliding sum replaces the rational kernel and must keep its bits.
        let mut proven = Surface::new(Rect::new(-4, 9, 24, 15)).unwrap();
        for (i, pixel) in proven.pixels.iter_mut().enumerate() {
            *pixel = Pixel(std::array::from_fn(|c| {
                let bits = [0.0_f32, 1., 0.5, 1. / 255., 0.12345679];
                bits[(i * 5 + c) % bits.len()]
            }));
        }
        for radius in [1, 8, 17, 32] {
            for horizontal in [true, false] {
                let expected = box_pass_reference(&proven, radius, horizontal).unwrap();
                let mut actual = proven.try_clone().unwrap();
                box_pass_in_place_domain::<4>(&mut actual, radius, horizontal, false).unwrap();
                for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
                    assert_eq!(
                        a.0.map(f32::to_bits),
                        b.0.map(f32::to_bits),
                        "radius={radius} horizontal={horizontal}"
                    );
                }
            }
        }
    }

    #[test]
    fn unit_box_rounding_handles_widely_separated_exponents_and_keeps_the_proven_fast_path() {
        assert!(exact_unit_line(&[0., 1., 1. / 255., 0.12345679], 1026));
        assert!(!exact_unit_line(&[1., f32::from_bits(1)], 1026));
        assert!(exact_unit_line(&[f32::from_bits(1)], 1026));
        let mut seed = 17_u32;
        for _ in 0..40 {
            let mut source = Surface::new(Rect::new(-13, 7, 37, 1)).unwrap();
            for p in &mut source.pixels {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                let exponent = (seed >> 24) % 128;
                let bits = if seed % 7 == 0 {
                    1_f32.to_bits()
                } else {
                    exponent << 23 | (seed & 0x7f_ffff)
                };
                *p = Pixel([0., 0., 0., f32::from_bits(bits)]);
            }
            for radius in [1, 8, 128] {
                let reference = box_pass_reference(&source, radius, true).unwrap();
                let mut actual = source.try_clone().unwrap();
                box_pass_in_place_domain::<1>(&mut actual, radius, true, true).unwrap();
                for (a, b) in actual.pixels.iter().zip(&reference.pixels) {
                    assert_eq!(a.0[3].to_bits(), b.0[3].to_bits());
                }
            }
        }
    }

    #[test]
    fn shadow_gaussian_fits_two_surfaces_plus_scanline_without_quality_change() {
        let rect = Rect::new(-31, 11, 64, 48);
        let surface_bytes = 64 * 48 * std::mem::size_of::<Pixel>();
        let largest_radius = gaussian_box_radii(4.).unwrap().into_iter().max().unwrap() as usize;
        let limit = 2 * surface_bytes + (64 + 2 * largest_radius + 1) * size_of::<f32>();
        let budget = Budget::new(limit);
        let mut source = Surface::new_in(rect, &budget).unwrap();
        for (i, p) in source.pixels.iter_mut().enumerate() {
            *p = Pixel([0.2, 0.1, 0.3, ((i * 17) % 256) as f32 / 255.]);
        }
        // The original clone + out-of-place pass cannot fit this bound.
        let alpha = source.try_clone().unwrap();
        assert!(box_pass_reference(&alpha, 8, true).is_err());
        drop(alpha);
        let actual = shadow_alpha(&source, BlurFilter::Gaussian(4.), 0., false).unwrap();
        let mut expected = Surface::new(rect).unwrap();
        for (dst, src) in expected.pixels.iter_mut().zip(&source.pixels) {
            *dst = Pixel([0., 0., 0., src.0[3]]);
        }
        for radius in gaussian_box_radii(4.).unwrap() {
            expected = box_pass_reference(&expected, radius as i32, true).unwrap();
            expected = box_pass_reference(&expected, radius as i32, false).unwrap();
        }
        for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
            assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
        }
        assert!(budget.usage().peak_bytes <= limit);
        drop(actual);
        drop(source);
        assert_eq!(budget.usage().live_bytes, 0);
    }

    #[test]
    fn tent_on_content_union_matches_padded_halo_inside_the_viewport() {
        let viewport = Rect::new(0, 0, 48, 40);
        let content = Rect::new(10, 12, 16, 10);
        let padded = content.expand(30);
        let mut full = Surface::new(padded).unwrap();
        for y in content.y..content.bottom() {
            for x in content.x..content.right() {
                full.pixels[full.rect.index(x, y).unwrap()] = Pixel([0.2, 0.3, 0.4, 1.]);
            }
        }
        let blurred = linear_tent_blur(&full, 18.5, false).unwrap();
        let union = content.union(viewport);
        let mut tight = Surface::new(union).unwrap();
        for y in content.y..content.bottom() {
            for x in content.x..content.right() {
                tight.pixels[tight.rect.index(x, y).unwrap()] = Pixel([0.2, 0.3, 0.4, 1.]);
            }
        }
        let blurred_tight = linear_tent_blur(&tight, 18.5, false).unwrap();
        for y in viewport.y..viewport.bottom() {
            for x in viewport.x..viewport.right() {
                assert_eq!(
                    blurred.at(x, y).0.map(f32::to_bits),
                    blurred_tight.at(x, y).0.map(f32::to_bits),
                    "{x},{y}"
                );
            }
        }
    }
}

#[cfg(test)]
mod figma_layer_half_up_tests {
    use super::*;

    #[test]
    fn constant_half_code_rounds_up_and_a_varying_pair_stays_split() {
        let mut source = Surface::new(Rect::new(0, 0, 6, 8)).unwrap();
        for y in 0..8 {
            for x in 2..4 {
                source.pixels[source.rect.index(x, y).unwrap()] = Pixel::rgba(1., 1., 1., 1.);
            }
        }
        let out = figma_portable_layer_blur(source, RasterProfile::Figma).unwrap();
        let byte = |x: i32, y: i32, channel: usize| -> u8 {
            (out.at(x, y).0[channel] * 255.).round() as u8
        };
        // Device pixels, before the export 2×2 resolve. The center pair is the
        // constant 212.5 half-code and stores 213. The side pairs are 0 and
        // 42.5; they stay 0 and 42 so a later clip can still see each sample.
        assert_eq!((byte(0, 4, 0), byte(1, 4, 0)), (0, 42));
        assert_eq!((byte(2, 4, 0), byte(3, 4, 0)), (213, 213));
        assert_eq!((byte(4, 4, 0), byte(5, 4, 0)), (42, 0));
        assert!(out.pixels.iter().all(|pixel| {
            pixel.0.iter().all(|value| value.is_finite())
                && pixel.0[0] == pixel.0[1]
                && pixel.0[1] == pixel.0[2]
                && pixel.0[2] == pixel.0[3]
        }));
    }

    #[test]
    fn false_half_above_radius_one_rounds_the_unrounded_pair() {
        let mut source = Surface::new(Rect::new(0, 0, 16, 8)).unwrap();
        for y in 0..8 {
            for x in 6..10 {
                source.pixels[source.rect.index(x, y).unwrap()] = Pixel::rgba(1., 1., 1., 1.);
            }
        }
        let radius = 1.0039999485015869;
        let quantized = portable_tent_blur_edge(&source, radius, false).unwrap();
        let fixes = figma_false_half_fixes(
            &figma_false_half_means(&source, radius),
            &quantized,
            RasterProfile::Figma,
        )
        .unwrap();
        let at = |x: i32| {
            fixes
                .iter()
                .find(|fix| fix.x == x && fix.y == 4)
                .map(|fix| fix.output)
        };
        // Device pair (4,5) is outside the bar and the shoulder. Byte rounding
        // makes 0 and 43, whose export half is 22. The unrounded mean is 21.3.
        assert_eq!(at(4), Some([21, 21, 21, 255]));
        // 212 beside 255 is the odd half the export already resolves to 234.
        assert_eq!(at(6), None);
    }

    #[test]
    fn export_tent_bias_is_seven_256ths_only_at_radius_four_and_above() {
        assert_eq!(figma_export_tent_radius(1.), 1.);
        assert_eq!(figma_export_tent_radius(2.), 2.);
        assert_eq!(figma_export_tent_radius(3.984375), 3.984375);
        let adjusted = figma_export_tent_radius(4.);
        assert!((adjusted - (4. - 7. / 256.)).abs() < 1e-5, "{adjusted}");
        // Eight white device pixels. The biased Q24 tent's 2×2 means are the
        // BlurThreshold-0p5-4x column majority: 10, 74, 181, 245.
        let mut source = Surface::new(Rect::new(0, 0, 32, 24)).unwrap();
        for y in 0..24 {
            for x in 12..20 {
                source.pixels[source.rect.index(x, y).unwrap()] = Pixel::rgba(1., 1., 1., 1.);
            }
        }
        let out = portable_tent_blur_edge(&source, adjusted, false).unwrap();
        let byte = |x: i32| (out.at(x, 12).0[0] * 255.).round() as u8;
        let mut pairs = Vec::new();
        for x in (8..24).step_by(2) {
            pairs.push(((u16::from(byte(x)) + u16::from(byte(x + 1)) + 1) / 2) as u8);
        }
        assert_eq!(pairs, vec![10, 74, 181, 245, 245, 181, 74, 10]);
    }

    #[test]
    fn direct_tent_matches_the_linear_pass() {
        let mut source = Surface::new(Rect::new(0, 0, 16, 8)).unwrap();
        for y in 0..8 {
            for x in 6..10 {
                source.pixels[source.rect.index(x, y).unwrap()] = Pixel::rgba(1., 1., 1., 1.);
            }
        }
        for radius in [1.0, 1.0039999485015869, 1.332, 2.0, 4.0] {
            let linear = tent_blur_impl(
                source.try_clone().unwrap(),
                radius,
                false,
                false,
                true,
                [None; 2],
            )
            .unwrap();
            for y in 0..8 {
                for x in 0..16 {
                    let got = unrounded_tent_pixel(&source, radius, x, y);
                    for channel in 0..4 {
                        let expect = f64::from(linear.at(x, y).0[channel]);
                        assert!(
                            (got[channel] - expect).abs() < 1.0e-6,
                            "r={radius} {x},{y} c={channel} {got:?} vs {expect}"
                        );
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tent_scanline_budget_tests {
    use super::*;
    #[test]
    fn scanline_storage_is_charged_before_filtering() {
        let width = 1024usize;
        let surface_bytes = width * std::mem::size_of::<Pixel>();
        let prefix_bytes = (width + 1) * 2 * std::mem::size_of::<[f64; 4]>();
        let budget = crate::memory::Budget::new(surface_bytes * 2 + prefix_bytes);
        let source = Surface::new_in(Rect::new(0, 0, width as u32, 1), &budget).unwrap();
        let result = tent_blur_edge(&source, 2.0, false);
        assert!(
            result.is_err(),
            "two surfaces and prefix storage leave no room for a full scanline"
        );
        assert_eq!(budget.usage().live_bytes, surface_bytes);
    }
}

#[cfg(test)]
mod glass_jfa_parity_tests {
    use super::*;

    fn reference_glass_unmasked(
        backdrop: &Surface,
        mask: &Surface,
        material: crate::material::GlassMaterial,
        rgba8: bool,
    ) -> Surface {
        let depth = material.depth;
        let refraction = material.refraction;
        let light = material.light;
        let r = backdrop.rect;
        let mut field = vec![[-1_i32; 2]; r.pixels()];
        for y in 0..r.h as i32 {
            for x in 0..r.w as i32 {
                if mask.at(r.x + x, r.y + y).0[3] <= 0.5 {
                    field[y as usize * r.w as usize + x as usize] = [x, y];
                }
            }
        }
        let mut step = r.w.max(r.h).max(1).next_power_of_two() / 2;
        let mut next = field.clone();
        while step >= 1 {
            for y in 0..r.h as i32 {
                for x in 0..r.w as i32 {
                    let mut best = [-1, -1];
                    let mut score = f32::INFINITY;
                    for dy in [-1, 0, 1] {
                        for dx in [-1, 0, 1] {
                            let (sx, sy) = (x + dx * step as i32, y + dy * step as i32);
                            if sx < 0 || sy < 0 || sx >= r.w as i32 || sy >= r.h as i32 {
                                continue;
                            }
                            let p = field[sy as usize * r.w as usize + sx as usize];
                            if p[0] < 0 {
                                continue;
                            }
                            let a = (x - p[0]) as f32;
                            let b = (y - p[1]) as f32;
                            let d = a * a + b * b;
                            if d < score {
                                score = d;
                                best = p;
                            }
                        }
                    }
                    next[y as usize * r.w as usize + x as usize] = best;
                }
            }
            std::mem::swap(&mut field, &mut next);
            step /= 2;
        }
        let distance = |x: i32, y: i32| {
            let p = if x < 0 || y < 0 || x >= r.w as i32 || y >= r.h as i32 {
                [0, 0]
            } else {
                field[y as usize * r.w as usize + x as usize]
            };
            if p[0] < 0 {
                return 1_000_000_f32;
            }
            let a = (x - p[0]) as f32;
            let b = (y - p[1]) as f32;
            (a * a + b * b).sqrt()
        };
        let mut result = backdrop.try_clone().unwrap();
        for y in 0..r.h as i32 {
            for x in 0..r.w as i32 {
                let d = distance(x, y);
                let gx = distance(x + 1, y) - distance(x - 1, y);
                let gy = distance(x, y + 1) - distance(x, y - 1);
                if material.modern {
                    let pixel = crate::material::glass_pixel(
                        backdrop,
                        [r.x + x, r.y + y],
                        d,
                        [gx, gy],
                        material,
                        !rgba8,
                    );
                    result.pixels[y as usize * r.w as usize + x as usize] = if rgba8 {
                        pixel.rgba8_quantized()
                    } else {
                        pixel
                    };
                    continue;
                }
                let len = (gx * gx + gy * gy).sqrt().max(1e-5);
                let factor = (1. - d / depth.max(4.)).clamp(0., 1.);
                let px = (r.x + x) as f32 + 0.5 + gx / len * refraction * factor * factor;
                let py = (r.y + y) as f32 + 0.5 + gy / len * refraction * factor * factor;
                let highlight = (gx - gy).abs() / len * factor * light * 0.25;
                if rgba8 {
                    let sampled = backdrop.sample_rgba8(f64::from(px), f64::from(py));
                    let light = Pixel::rgba(1., 1., 1., highlight).rgba8_quantized();
                    result.pixels[y as usize * r.w as usize + x as usize] =
                        sampled.over_rgba8(light, 1.);
                    continue;
                }
                let pixel = crate::blend::over(
                    backdrop.sample_linear(f64::from(px), f64::from(py)),
                    Pixel::rgba(1., 1., 1., highlight),
                    "normal",
                );
                result.pixels[y as usize * r.w as usize + x as usize] = pixel;
            }
        }
        result
    }

    fn bits(surface: &Surface) -> Vec<[u32; 4]> {
        surface
            .pixels
            .iter()
            .map(|p| p.0.map(f32::to_bits))
            .collect()
    }

    #[test]
    fn optimized_jump_flood_and_distance_map_match_the_scalar_reference_bits() {
        let materials = [
            crate::material::GlassMaterial {
                scale: 3.5,
                depth: 8.,
                refraction: 12.,
                light: 0.65,
                dispersion: 0.,
                direction: [0., 0.],
                splay: 0.,
                modern: false,
            },
            crate::material::GlassMaterial {
                scale: 2.25,
                depth: 7.,
                refraction: 0.8,
                light: 0.3,
                dispersion: 0.16,
                direction: [0.6, -0.8],
                splay: 0.25,
                modern: true,
            },
        ];
        for (w, h, origin) in [(17, 13, (-3, 5)), (32, 19, (11, -7)), (9, 9, (0, 0))] {
            for mask_case in 0..4 {
                for rgba8 in [false, true] {
                    let rect = Rect::new(origin.0, origin.1, w, h);
                    let mut backdrop = Surface::new(rect).unwrap();
                    let pixels = backdrop.pixels.len().max(1);
                    for (i, p) in backdrop.pixels.iter_mut().enumerate() {
                        let t = i as f32 / (pixels - 1) as f32;
                        *p = Pixel([
                            (0.05 + 0.8 * t).clamp(0., 1.),
                            (0.85 - 0.6 * t).clamp(0., 1.),
                            (0.2 + 0.55 * ((i * 29 % 97) as f32 / 96.)).clamp(0., 1.),
                            if i % 11 == 0 { 0.75 } else { 1. },
                        ]);
                    }
                    let mut mask = Surface::new(rect).unwrap();
                    for y in 0..h as i32 {
                        for x in 0..w as i32 {
                            let inside = match mask_case {
                                0 => {
                                    (x as f32 - w as f32 / 2.).powi(2)
                                        + (y as f32 - h as f32 / 2.).powi(2)
                                        < (w.min(h) as f32 / 2.4).powi(2)
                                }
                                1 => true,
                                2 => (x + y) % 3 != 0,
                                _ => false,
                            };
                            mask.pixels[y as usize * w as usize + x as usize] =
                                Pixel([inside as u8 as f32; 4]);
                        }
                    }
                    for (mi, material) in materials.iter().enumerate() {
                        let expected = reference_glass_unmasked(&backdrop, &mask, *material, rgba8);
                        let actual = glass_unmasked(&backdrop, &mask, *material, rgba8).unwrap();
                        assert_eq!(
                            bits(&actual),
                            bits(&expected),
                            "size={w}x{h} origin={origin:?} mask={mask_case} rgba8={rgba8} material={mi}"
                        );
                    }
                }
            }
        }
    }
}
