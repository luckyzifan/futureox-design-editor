use super::{quantized_tent_kernel, tent_weight};
use crate::blend::{Pixel, Surface};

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
                if !integer {
                    // The GPU's portable fractional tent uses one Q24 kernel
                    // whose rounded side weights are corrected through the
                    // center. Binary64 weights differ by at most half a Q24
                    // unit per tap; resolve values near a byte rounding tie
                    // with that exact integer kernel so CPU and GPU round the
                    // same side.
                    let arithmetic_error = 64.
                        * f64::EPSILON
                        * 255.
                        * (f64::from(len + reach) + 1.).powi(2)
                        * inv_square.max(1.);
                    let q24_error = 255. * f64::from(reach) / 8_388_608.;
                    let error = arithmetic_error + q24_error;
                    let uncertain = value.iter().any(|&v| {
                        let byte = v.clamp(0., 255.);
                        ((byte - byte.floor()) - 0.5).abs() <= error
                    });
                    if uncertain {
                        let weights =
                            quantized_tent_kernel(radius).expect("bounded finite portable radius");
                        let center_bytes = sample(at).0;
                        let mut exact = center_bytes.map(|v| v as u32 * weights[0]);
                        for (offset, &weight) in weights.iter().enumerate().skip(1) {
                            let a = sample(at - offset as i32).0;
                            let b = sample(at + offset as i32).0;
                            for channel in 0..4 {
                                exact[channel] += (a[channel] as u32 + b[channel] as u32) * weight;
                            }
                        }
                        current.pixels[index] = Pixel(exact.map(|n| {
                            let q = n >> 24;
                            let r = n & 0xffffff;
                            let rounded =
                                q + u32::from(r > 0x800000 || (r == 0x800000 && q % 2 == 1));
                            rounded as f32 / 255.
                        }));
                        continue;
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
