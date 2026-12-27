//! Deterministic image mip chains, mirroring Sketch's offline
//! `MSImageDataMipMap` box-filter pipeline: each level halves with a 2×2 box
//! average and the chain stops once both extents reach one texel.
//!
//! Two averaging domains match the existing sampling contracts exactly:
//! - SDR surfaces hold premultiplied, sRGB-encoded values quantized to the
//!   1/255 grid, so levels average recovered bytes with a single
//!   ties-to-even rounding — the same boundary `Surface::sample_rgba8_index`
//!   interpolates in.
//! - Managed/HDR surfaces hold premultiplied linear-light floats, where a
//!   plain average is physically correct.
//!
//! Both loops fix the summation order; the outputs are frozen bit-for-bit in
//! the module tests so the CPU reference and every GPU backend agree.

use crate::blend::{Pixel, Surface};
use crate::math::Rect;

fn halve(v: u32) -> u32 {
    v.div_ceil(2)
}

/// Number of levels a full chain holds for base dimensions: the base plus one
/// level per ceil-halving until both extents are a single texel.
pub fn mip_levels(image: [u32; 2]) -> u32 {
    if image.contains(&0) {
        return 1;
    }
    let mut dims = image;
    let mut levels = 1;
    while dims[0] > 1 || dims[1] > 1 {
        dims = [halve(dims[0]), halve(dims[1])];
        levels += 1;
    }
    levels
}

/// Level-`level` dimensions for base dimensions (ceil halving per step).
pub fn level_dimensions(image: [u32; 2], level: u32) -> [u32; 2] {
    let mut dims = image;
    for _ in 0..level {
        if dims[0] <= 1 && dims[1] <= 1 {
            break;
        }
        dims = [halve(dims[0]), halve(dims[1])];
    }
    dims
}

/// Recover the premultiplied byte for one channel. `rgba8_quantized`
/// followed by scaling back to bytes computes `round(round(v*255)/255*255)`.
/// For the resulting finite integer `q` in 0..=255, dividing by 255 and
/// multiplying by 255 in f32 perturbs `q` by at most `q * 2^-23 < 0.5`, so
/// both roundings return the same `q` without the extra divide and round.
/// NaN keeps the original second-step path so exceptional bit patterns stay
/// unchanged.
#[inline(always)]
fn quantized_byte(v: f32) -> f32 {
    let q = (v.clamp(0., 1.) * 255.).round_ties_even();
    if q.is_finite() {
        q
    } else {
        (q / 255. * 255.).round_ties_even()
    }
}

/// SDR box downsample: average recovered premultiplied bytes, one
/// ties-to-even rounding per channel. Contributor counts per level are 1 or 2
/// per axis (so 1, 2 or 4 texels); the divisor stays a power of two.
pub fn downsample_byte(source: &Surface) -> Result<Surface, String> {
    downsample(source, true, |values, count| {
        let mut sum = [0f32; 4];
        for p in values {
            let bytes = p.0.map(quantized_byte);
            for (s, b) in sum.iter_mut().zip(bytes) {
                *s += b;
            }
        }
        let scale = 1. / count as f32;
        Pixel(sum.map(|s| (s * scale).round_ties_even() / 255.))
    })
}

/// Managed linear-light box downsample: accumulate premultiplied f32 values in
/// row-major contributor order, then divide by the power-of-two count.
pub fn downsample_linear(source: &Surface) -> Result<Surface, String> {
    downsample(source, false, |values, count| {
        let mut sum = [0f32; 4];
        for p in values {
            for (s, c) in sum.iter_mut().zip(p.0) {
                *s += c;
            }
        }
        let scale = 1. / count as f32;
        Pixel(sum.map(|s| s * scale))
    })
}

fn downsample(
    source: &Surface,
    reduce_is_byte: bool,
    reduce: impl Fn(&[Pixel], u32) -> Pixel,
) -> Result<Surface, String> {
    if source.rect.w == 0 || source.rect.h == 0 {
        return Err("Cannot downsample an empty image".into());
    }
    if source.rect.checked_right().is_none() || source.rect.checked_bottom().is_none() {
        return Err("Source image rectangle overflows coordinates".into());
    }
    if source.rect.w == 1 && source.rect.h == 1 {
        return Err("Image mip chain already reached one texel".into());
    }
    let w = halve(source.rect.w);
    let h = halve(source.rect.h);
    let mut out = Surface::new(Rect::new(0, 0, w, h))?;
    // For a tightly packed image, visit the same contributors in the same
    // order without rebuilding a Vec and checking each source coordinate.
    // Offset surfaces retain the existing Surface::at coordinate semantics.
    let stride = source.rect.w as usize;
    if source.rect.x == 0
        && source.rect.y == 0
        && stride.checked_mul(source.rect.h as usize) == Some(source.pixels.len())
    {
        let reduced = if reduce_is_byte {
            futureox_design_native_accel::image_mipmap_simd::downsample_byte_tight(
                &source.pixels,
                source.rect.w,
                source.rect.h,
                &mut out.pixels,
            )
        } else {
            futureox_design_native_accel::image_mipmap_simd::downsample_linear_tight(
                &source.pixels,
                source.rect.w,
                source.rect.h,
                &mut out.pixels,
            )
        };
        if reduced {
            return Ok(out);
        }
        for (rows, dst) in source
            .pixels
            .chunks(2 * stride)
            .zip(out.pixels.chunks_mut(w as usize))
        {
            let (top, bottom) = rows.split_at(stride);
            for (x, (pair, pixel)) in top.chunks(2).zip(dst).enumerate() {
                *pixel = match (pair, bottom.get(2 * x..2 * x + pair.len())) {
                    ([a, b], Some([c, d])) => reduce(&[*a, *b, *c, *d], 4),
                    ([a], Some([c])) => reduce(&[*a, *c], 2),
                    _ => reduce(pair, pair.len() as u32),
                };
            }
        }
        return Ok(out);
    }
    let mut values = Vec::new();
    for y in 0..h {
        for x in 0..w {
            values.clear();
            for dy in 0..2u32 {
                for dx in 0..2u32 {
                    let sx = 2 * x + dx;
                    let sy = 2 * y + dy;
                    if sx < source.rect.w
                        && sy < source.rect.h
                        && let (Ok(sx_i32), Ok(sy_i32)) = (i32::try_from(sx), i32::try_from(sy))
                        && let (Some(px), Some(py)) = (
                            source.rect.x.checked_add(sx_i32),
                            source.rect.y.checked_add(sy_i32),
                        )
                    {
                        values.push(source.at(px, py));
                    }
                }
            }
            let index = out
                .rect
                .index(x as i32, y as i32)
                .expect("output within bounds");
            out.pixels[index] = reduce(&values, values.len() as u32);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn surface(w: u32, h: u32, fill: impl Fn(u32, u32) -> Pixel) -> Surface {
        let mut s = Surface::new(Rect::new(0, 0, w, h)).unwrap();
        for y in 0..h {
            for x in 0..w {
                s.pixels[s.rect.index(x as i32, y as i32).unwrap()] = fill(x, y);
            }
        }
        s
    }

    #[test]
    fn mip_levels_count_halving_to_one_texel() {
        assert_eq!(mip_levels([1, 1]), 1);
        assert_eq!(mip_levels([2, 2]), 2);
        assert_eq!(mip_levels([4, 3]), 3);
        assert_eq!(mip_levels([5, 3]), 4);
        assert_eq!(mip_levels([8192, 1]), 14);
        assert_eq!(mip_levels([0, 5]), 1);
    }

    #[test]
    fn level_dimensions_ceil_halving() {
        assert_eq!(level_dimensions([8, 8], 1), [4, 4]);
        assert_eq!(level_dimensions([5, 3], 1), [3, 2]);
        assert_eq!(level_dimensions([5, 3], 2), [2, 1]);
        assert_eq!(level_dimensions([5, 3], 8), [1, 1]);
        assert_eq!(level_dimensions([16, 16], 4), [1, 1]);
    }

    #[test]
    fn byte_domain_averages_recovered_bytes_with_ties_even() {
        // Bytes 1,2,3,4 average to 2.5 which must round to even 2.
        let s = surface(2, 2, |x, y| {
            Pixel([(x + y * 2 + 1) as f32 / 255., 0., 0., 1.])
        });
        let out = downsample_byte(&s).unwrap();
        assert_eq!((out.at(0, 0).0[0] * 255.) as i32, 2);
        // Odd widths keep the trailing texel as its own level texel.
        let s = surface(3, 1, |x, _| Pixel([(x + 2) as f32 / 255., 0., 0., 1.]));
        let out = downsample_byte(&s).unwrap();
        assert_eq!(out.rect.w, 2);
        assert_eq!((out.at(0, 0).0[0] * 255.) as i32, 2);
        assert_eq!((out.at(1, 0).0[0] * 255.) as i32, 4);
    }

    #[test]
    fn linear_domain_averages_in_order() {
        // Bytes 0,1,2,3: the linear average keeps 1.5/255 while the byte
        // domain would round the 1.5 tie to 2 — the two domains differ here.
        let s = surface(2, 2, |x, y| Pixel([(x + y * 2) as f32 / 255., 0., 0., 1.]));
        let out = downsample_linear(&s).unwrap();
        assert_eq!((out.at(0, 0).0[0] * 255.) as i32, 1);
        let byte = downsample_byte(&s).unwrap();
        assert_eq!((byte.at(0, 0).0[0] * 255.) as i32, 2);
    }

    #[test]
    fn byte_channel_recovery_matches_quantized_round_trip() {
        let legacy = |v: f32| {
            let q = (v.clamp(0., 1.) * 255.).round_ties_even() / 255.;
            (q * 255.).round_ties_even()
        };
        let mut values = vec![
            -0.0,
            0.0,
            -1.,
            1.,
            1.5,
            0.5 / 255.,
            1.5 / 255.,
            254.5 / 255.,
            f32::NAN,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::from_bits(0x7f80_0001),
            f32::from_bits(0xffc0_0001),
        ];
        for n in 0..=255 {
            let tie = (n as f32 + 0.5) / 255.;
            for bits in tie.to_bits() - 2..=tie.to_bits() + 2 {
                values.push(f32::from_bits(bits));
            }
        }
        let mut seed = 0x1234_5678u32;
        for _ in 0..100_000 {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            values.push(f32::from_bits(seed));
        }
        for v in values {
            assert_eq!(
                quantized_byte(v).to_bits(),
                legacy(v).to_bits(),
                "{v:?} {:08x}",
                v.to_bits()
            );
        }
    }

    #[test]
    fn byte_levels_are_bit_frozen() {
        let s = surface(3, 2, |x, y| {
            Pixel([
                (x * 40 + y * 10) as f32 / 255.,
                (255 - x * 30) as f32 / 255.,
                (y * 60) as f32 / 255.,
                1.,
            ])
        });
        let l1 = downsample_byte(&s).unwrap();
        let bytes: Vec<u8> = l1
            .pixels
            .iter()
            .flat_map(|p| p.0.map(|c| (c * 255.) as u8))
            .collect();
        assert_eq!(bytes, vec![25, 240, 30, 255, 85, 195, 30, 255]);
    }

    #[test]
    fn packed_rows_match_coordinate_walk_including_odd_edges_and_one_pixel_axes() {
        for w in 1..=11 {
            for h in 1..=11 {
                if w == 1 && h == 1 {
                    continue;
                }
                let src = surface(w, h, |x, y| {
                    let v = (x + 17 * y) as f32;
                    Pixel([v * 0.03125 - 1., 1. / (v + 1.), v * 0.003, (v % 5.) * 0.25])
                });
                for linear in [false, true] {
                    let out = if linear {
                        downsample_linear(&src)
                    } else {
                        downsample_byte(&src)
                    }
                    .unwrap();
                    for y in 0..out.rect.h {
                        for x in 0..out.rect.w {
                            let mut sum = [0f32; 4];
                            let mut count = 0;
                            for sy in 2 * y..(2 * y + 2).min(h) {
                                for sx in 2 * x..(2 * x + 2).min(w) {
                                    let p = src.at(sx as i32, sy as i32);
                                    let terms = if linear {
                                        p.0
                                    } else {
                                        p.rgba8_quantized().0.map(|c| (c * 255.).round_ties_even())
                                    };
                                    for (s, t) in sum.iter_mut().zip(terms) {
                                        *s += t;
                                    }
                                    count += 1;
                                }
                            }
                            let expected = sum.map(|v| {
                                let mean = v / count as f32;
                                if linear {
                                    mean
                                } else {
                                    mean.round_ties_even() / 255.
                                }
                            });
                            assert_eq!(
                                out.at(x as i32, y as i32).0.map(f32::to_bits),
                                expected.map(f32::to_bits),
                                "linear={linear} {w}x{h} at {x},{y}"
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn tight_native_mipmap_matches_scalar_reference_for_special_bits() {
        let specials = [
            0.0_f32,
            -0.0,
            1.0,
            -1.0,
            0.5,
            0.5 / 255.,
            1.5 / 255.,
            254.5 / 255.,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NAN,
            f32::from_bits(0x7fc0_0001),
            f32::from_bits(0xffc0_1234),
            f32::from_bits(0x7f80_0001),
            f32::from_bits(0x0000_0001),
            f32::from_bits(0x007f_ffff),
        ];
        let mut seed = 0x9e37_79b9u32;
        for linear in [false, true] {
            for (w, h) in [
                (1u32, 2u32),
                (2, 1),
                (2, 2),
                (3, 2),
                (2, 3),
                (5, 5),
                (7, 4),
                (8, 9),
            ] {
                let mut tight = Surface::new(Rect::new(0, 0, w, h)).unwrap();
                for idx in 0..tight.pixels.len() {
                    tight.pixels[idx] = Pixel(std::array::from_fn(|c| {
                        if (idx * 4 + c) % 13 == 0 {
                            specials[(idx + c) % specials.len()]
                        } else {
                            seed ^= seed << 13;
                            seed ^= seed >> 17;
                            seed ^= seed << 5;
                            if seed % 23 == 0 {
                                specials[seed as usize % specials.len()]
                            } else {
                                f32::from_bits((seed & 0x3f7f_ffff) | ((seed % 3) << 28))
                            }
                        }
                    }));
                }
                let actual = if linear {
                    downsample_linear(&tight).unwrap()
                } else {
                    downsample_byte(&tight).unwrap()
                };
                for y in 0..actual.rect.h {
                    for x in 0..actual.rect.w {
                        let mut sum = [0f32; 4];
                        let mut count = 0u32;
                        for sy in 2 * y..(2 * y + 2).min(h) {
                            for sx in 2 * x..(2 * x + 2).min(w) {
                                let p = tight.at(sx as i32, sy as i32);
                                let terms = if linear { p.0 } else { p.0.map(quantized_byte) };
                                for (s, t) in sum.iter_mut().zip(terms) {
                                    *s += t;
                                }
                                count += 1;
                            }
                        }
                        let expected = sum.map(|v| {
                            let mean = v / count as f32;
                            if linear {
                                mean
                            } else {
                                mean.round_ties_even() / 255.
                            }
                        });
                        assert_eq!(
                            actual.at(x as i32, y as i32).0.map(f32::to_bits),
                            expected.map(f32::to_bits),
                            "linear={linear} {w}x{h} at {x},{y}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn chain_stops_at_one_texel() {
        let mut s = surface(5, 3, |x, y| Pixel([x as f32, y as f32, 0., 1.]));
        let mut levels = 1;
        while s.rect.w > 1 || s.rect.h > 1 {
            s = downsample_byte(&s).unwrap();
            levels += 1;
        }
        assert_eq!(levels, mip_levels([5, 3]));
    }

    #[test]
    fn offset_surface_downsamples_identically_to_origin_surface() {
        for (ox, oy, w, h) in [(10, 20, 4u32, 4u32), (-7, -3, 5, 3), (100, -50, 3, 2)] {
            let origin = surface(w, h, |x, y| {
                Pixel([
                    ((x * 53 + y * 29 + 17) % 256) as f32 / 255.,
                    ((x * 13 + y * 71 + 41) % 256) as f32 / 255.,
                    ((x * 31 + y * 19 + 83) % 256) as f32 / 255.,
                    1.,
                ])
            });
            let mut offset = Surface::new(Rect::new(ox, oy, w, h)).unwrap();
            offset.pixels.copy_from_slice(&origin.pixels);

            let expected_byte = downsample_byte(&origin).unwrap();
            let actual_byte = downsample_byte(&offset).unwrap();
            assert_eq!(actual_byte.rect, expected_byte.rect);
            for (a, b) in actual_byte.pixels.iter().zip(&expected_byte.pixels) {
                assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
            }

            let expected_lin = downsample_linear(&origin).unwrap();
            let actual_lin = downsample_linear(&offset).unwrap();
            assert_eq!(actual_lin.rect, expected_lin.rect);
            for (a, b) in actual_lin.pixels.iter().zip(&expected_lin.pixels) {
                assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
            }
        }
    }

    #[test]
    fn level_dimensions_preserves_zero_axes_and_terminates_early_for_large_levels() {
        assert_eq!(level_dimensions([0, 5], 0), [0, 5]);
        assert_eq!(level_dimensions([0, 5], 1), [0, 3]);
        assert_eq!(level_dimensions([0, 5], u32::MAX), [0, 1]);
        assert_eq!(level_dimensions([5, 0], u32::MAX), [1, 0]);
        assert_eq!(level_dimensions([0, 0], u32::MAX), [0, 0]);
        assert_eq!(level_dimensions([5, 3], u32::MAX), [1, 1]);
        assert_eq!(level_dimensions([u32::MAX, u32::MAX], u32::MAX), [1, 1]);
    }
}
