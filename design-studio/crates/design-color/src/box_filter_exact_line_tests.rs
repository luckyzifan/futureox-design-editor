//! Parity between the exact-line box pass and the certified general path.
//!
//! `filter_owned_line` takes the exact-line path only when
//! `exact_line_by_exponents` admits the line. These tests check that the
//! admission is sound and that both paths produce identical binary32 bits.
//! The general path is also held to the exact evaluator itself, pixel by
//! pixel, including the pixels its resynced sums cannot certify.

use super::{exact_line_by_exponents, exact_sample_span, filter_certified_line, filter_owned_line};
use crate::{
    blend::{Pixel, Surface},
    math::Rect,
    rational_filter::{RationalKernel, integer_means},
};

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
}

/// Nine sample classes: byte-quantized, full mantissa, small, arbitrary
/// magnitude, arbitrary bits, signed zeros, subnormals, values above 1 and
/// coarse dyadic values.
fn sample(rng: &mut Rng, kind: usize) -> f32 {
    match kind {
        0 => (rng.next() % 256) as f32 / 255.,
        1 => f32::from_bits(0x3f00_0000 | (rng.next() & 0x007f_ffff) as u32),
        2 => f32::from_bits(((rng.next() >> 20) % 0x3f80_0000) as u32).max(f32::MIN_POSITIVE),
        3 => f32::from_bits((rng.next() & 0x7fff_ffff) as u32),
        4 => f32::from_bits((rng.next() & 0xffff_ffff) as u32),
        5 => {
            if rng.next().is_multiple_of(4) {
                f32::from_bits(0x8000_0000)
            } else {
                (rng.next() % 256) as f32 / 256.
            }
        }
        6 => f32::from_bits(0x0040_0000 | (rng.next() & 0x003f_ffff) as u32),
        7 => f32::from_bits((rng.next() & 0x7fff_ffff) as u32 | 0x4000_0000),
        _ => (rng.next() % 65536) as f32 / 65536.,
    }
}

fn line<const CHANNELS: usize>(rng: &mut Rng, kind: usize, len: usize) -> Vec<[f32; CHANNELS]> {
    (0..len)
        .map(|_| std::array::from_fn(|_| sample(rng, kind)))
        .collect()
}

fn run<const CHANNELS: usize>(
    source: &[[f32; CHANNELS]],
    r: i32,
    clamp_edges: bool,
    bounded: bool,
    fast: bool,
) -> Result<Vec<[f32; CHANNELS]>, String> {
    let kernel = RationalKernel::uniform_box(r as u32)?;
    let mut taps = vec![0.; (2 * r + 1) as usize];
    let mut dest = source.to_vec();
    if fast {
        filter_owned_line(
            source,
            &mut dest,
            r,
            &kernel,
            &mut taps,
            clamp_edges,
            bounded,
            None,
        )?;
    } else {
        dest.copy_from_slice(source);
        filter_certified_line(
            source,
            &mut dest,
            r,
            &kernel,
            &mut taps,
            clamp_edges,
            bounded,
            None,
        )?;
    }
    Ok(dest)
}

fn same_bits<const CHANNELS: usize>(a: &[[f32; CHANNELS]], b: &[[f32; CHANNELS]]) -> bool {
    a.iter()
        .flatten()
        .zip(b.iter().flatten())
        .all(|(x, y)| x.to_bits() == y.to_bits())
}

#[test]
fn exact_line_fast_path_matches_the_certified_path() {
    let mut rng = Rng(0x9e37_77b9_7f4a_7c15);
    let (mut admitted, mut compared) = (0_usize, 0_usize);
    for trial in 0..12_000 {
        let r = 1 + (rng.next() % 200) as i32;
        let len = 1 + (rng.next() % 420) as usize;
        let kind = trial % 9;
        let source: Vec<[f32; 4]> = line(&mut rng, kind, len);
        let admitted_line = exact_line_by_exponents(&source, 2 * r + 2);
        // The admission is narrower than the certified exact-line test.
        if admitted_line {
            assert!((0..4).all(|c| exact_sample_span(source.iter().map(|p| p[c]), 2 * r + 2)));
            admitted += 1;
        }
        for clamp_edges in [false, true] {
            for bounded in [true, false] {
                // Non-finite taps are rejected before any write. An admitted
                // line holds only finite values, so only it must get here.
                let Ok(reference) = run(&source, r, clamp_edges, bounded, false) else {
                    assert!(!admitted_line);
                    continue;
                };
                let candidate = run(&source, r, clamp_edges, bounded, true).unwrap();
                assert!(
                    same_bits(&reference, &candidate),
                    "trial {trial} kind {kind} r {r} len {len} clamp {clamp_edges} bounded {bounded}"
                );
                compared += 1;
            }
        }
    }
    assert!(
        admitted > 3_000,
        "only {admitted} lines reached the fast path"
    );
    assert!(compared > 25_000, "only {compared} lines were compared");
}

#[test]
fn exact_line_fast_path_covers_one_channel_and_short_lines() {
    let mut rng = Rng(0x243f_6a88_85a3_08d3);
    let mut admitted = 0_usize;
    for r in [1_i32, 2, 3, 7, 31, 255, 512] {
        for len in [1_usize, 2, 3, 7, 63, 64, 65, 1000] {
            for kind in [0_usize, 1, 5, 8] {
                let source: Vec<[f32; 1]> = line(&mut rng, kind, len);
                for clamp_edges in [false, true] {
                    if !exact_line_by_exponents(&source, 2 * r + 2) {
                        continue;
                    }
                    admitted += 1;
                    let reference = run(&source, r, clamp_edges, false, false).unwrap();
                    let candidate = run(&source, r, clamp_edges, false, true).unwrap();
                    assert!(
                        same_bits(&reference, &candidate),
                        "r {r} len {len} kind {kind}"
                    );
                }
            }
        }
    }
    assert!(
        admitted > 100,
        "only {admitted} lines reached the fast path"
    );
}

#[test]
fn exact_line_admission_keeps_unsafe_lines_on_the_general_path() {
    let ones = [1_f32; 4];
    // 2^-20: 24 + 20 significant bits.
    let small_normal = f32::from_bits(0x3580_0000);
    for (source, window, expected) in [
        // Byte values across the whole unit interval.
        (vec![[0_f32; 4], ones, [0.5; 4]], 4, true),
        // A zero line needs no unit at all.
        (vec![[0_f32; 4]; 9], 1_026, true),
        // Signed zero, a negative, a value above 1, a subnormal and a NaN.
        (vec![[0_f32; 4], [-0.; 4]], 4, false),
        (vec![[0_f32; 4], [-1_f32 / 255.; 4]], 4, false),
        (vec![[0_f32; 4], [1.5; 4]], 4, false),
        (vec![[0_f32; 4], [f32::from_bits(0x0000_0001); 4]], 4, false),
        (vec![[0_f32; 4], [f32::NAN; 4]], 4, false),
        // The span of 1 and 2^-20 fits 3 taps but not 1,025 taps.
        (vec![ones, [small_normal; 4]], 4, true),
        (vec![ones, [small_normal; 4]], 1_026, false),
    ] {
        assert_eq!(exact_line_by_exponents(&source, window), expected);
    }
}

/// Serial one-pass driver mirroring `box_pass_in_place_domain_core::<4>`.
fn pass(
    surface: &mut Surface,
    r: i32,
    horizontal: bool,
    bounded: bool,
    clamp_edges: bool,
    fast: bool,
) {
    let rect = surface.rect;
    let (lines, len) = if horizontal {
        (rect.h as usize, rect.w as usize)
    } else {
        (rect.w as usize, rect.h as usize)
    };
    let kernel = RationalKernel::uniform_box(r as u32).unwrap();
    let mut taps = vec![0.; (2 * r + 1) as usize];
    let mut source_line = vec![[0_f32; 4]; len];
    let mut dest_line = vec![[0_f32; 4]; len];
    for line in 0..lines {
        for (at, value) in source_line.iter_mut().enumerate() {
            let index = if horizontal {
                line * rect.w as usize + at
            } else {
                at * rect.w as usize + line
            };
            *value = surface.pixels[index].0;
        }
        if fast {
            filter_owned_line(
                &source_line,
                &mut dest_line,
                r,
                &kernel,
                &mut taps,
                clamp_edges,
                bounded,
                None,
            )
            .unwrap();
        } else {
            dest_line.copy_from_slice(&source_line);
            filter_certified_line(
                &source_line,
                &mut dest_line,
                r,
                &kernel,
                &mut taps,
                clamp_edges,
                bounded,
                None,
            )
            .unwrap();
        }
        for (at, value) in dest_line.iter().enumerate() {
            let index = if horizontal {
                line * rect.w as usize + at
            } else {
                at * rect.w as usize + line
            };
            surface.pixels[index] = Pixel(*value);
        }
    }
}

#[test]
fn exact_line_fast_path_matches_blur_and_byte_backdrop_stacks() {
    // Whole three-box stacks: float blur and the byte backdrop with clamped edges.
    for (sigma, bounded, clamp_edges, quantize) in [
        (4_f64, true, false, false),
        (8., true, true, true),
        (32., true, false, true),
    ] {
        let mut rng = Rng(0xa409_3822_299f_31d0);
        for kind in [0_usize, 1, 5, 8] {
            let (width, height) = (37_u32, 23);
            let mut input = Surface::new(Rect::new(-3, 5, width, height)).unwrap();
            for pixel in input.pixels.iter_mut() {
                *pixel = Pixel(std::array::from_fn(|_| sample(&mut rng, kind)));
            }
            if quantize {
                input.quantize_rgba8();
            }
            let mut reference = input.try_clone().unwrap();
            let mut candidate = input.try_clone().unwrap();
            for radius in crate::box_filter::gaussian_box_radii(sigma).unwrap() {
                if radius == 0 {
                    continue;
                }
                for horizontal in [true, false] {
                    pass(
                        &mut reference,
                        radius as i32,
                        horizontal,
                        bounded,
                        clamp_edges,
                        false,
                    );
                    pass(
                        &mut candidate,
                        radius as i32,
                        horizontal,
                        bounded,
                        clamp_edges,
                        true,
                    );
                    if quantize {
                        reference.quantize_rgba8();
                        candidate.quantize_rgba8();
                    }
                }
            }
            let equal = reference
                .pixels
                .iter()
                .zip(&candidate.pixels)
                .all(|(a, b)| a.0.map(f32::to_bits) == b.0.map(f32::to_bits));
            assert!(equal, "sigma {sigma} kind {kind}");
        }
    }
}

/// The exact evaluator's mean of every window, pixel by pixel and channel by
/// channel. A skipped span is solid white. This is what the general path owes
/// each output, whether or not its resynced sums certify the pixel.
fn exact_means<const CHANNELS: usize>(
    source: &[[f32; CHANNELS]],
    r: i32,
    kernel: &RationalKernel,
    clamp_edges: bool,
    bounded: bool,
    skip: Option<(i32, i32)>,
) -> Result<Vec<[f32; CHANNELS]>, String> {
    let len = source.len() as i32;
    let mut taps = vec![0.; (2 * r + 1) as usize];
    let mut out = source.to_vec();
    for (at, pixel) in out.iter_mut().enumerate() {
        let at = at as i32;
        if skip.is_some_and(|(x0, x1)| (x0..x1).contains(&at)) {
            *pixel = [1.; CHANNELS];
            continue;
        }
        for (c, value) in pixel.iter_mut().enumerate() {
            for (i, tap) in taps.iter_mut().enumerate() {
                let index = at - r + i as i32;
                *tap = if clamp_edges {
                    source[index.clamp(0, len - 1) as usize][c]
                } else if (0..len).contains(&index) {
                    source[index as usize][c]
                } else {
                    0.
                };
            }
            let mean = f64::from(kernel.convolve(&taps)?);
            *value = (if bounded { mean.clamp(0., 1.) } else { mean }) as f32;
        }
    }
    Ok(out)
}

#[test]
fn certified_path_returns_the_exact_mean_of_every_window() {
    let mut rng = Rng(0xbb67_ae85_84ca_a73b);
    let (mut compared, mut tie_channels) = (0_usize, 0_usize);
    // Non-negative classes only. A signed line can cancel in its sliding
    // sums, and a cancelled sum is outside what their error bound covers.
    for trial in 0..3_000 {
        let r = 1 + (rng.next() % 64) as i32;
        let len = 1 + (rng.next() % 300) as usize;
        let kind = [0_usize, 1, 2, 6, 8, 9][trial % 6];
        let mut source: Vec<[f32; 4]> = line(&mut rng, kind, len);
        if kind == 9 {
            // Full mantissas in the two binades above 1, four values per
            // channel. The window sums carry 25 significant bits, so a mean
            // lands exactly between two binary32 values for about one window
            // in two tap counts.
            let values: [f32; 4] = std::array::from_fn(|_| {
                f32::from_bits(
                    0x3f80_0001 | (rng.next() & 0x007f_0000) as u32 | (rng.next() as u32 & 1) << 23,
                )
            });
            for pixel in &mut source {
                *pixel = std::array::from_fn(|_| values[(rng.next() & 3) as usize]);
            }
        }
        // A non-finite tap is rejected from a pixel that needs the exact
        // evaluator only. That rejection has its own test.
        if source.iter().flatten().any(|v| !v.is_finite()) {
            continue;
        }
        let skip = (len > 8 && trial % 3 == 0).then_some((3, len as i32 - 2));
        let kernel = RationalKernel::uniform_box(r as u32).unwrap();
        for clamp_edges in [false, true] {
            for bounded in [true, false] {
                let mut taps = vec![0.; (2 * r + 1) as usize];
                let mut candidate = source.clone();
                let before = integer_means();
                filter_certified_line(
                    &source,
                    &mut candidate,
                    r,
                    &kernel,
                    &mut taps,
                    clamp_edges,
                    bounded,
                    skip,
                )
                .unwrap();
                tie_channels += integer_means() - before;
                let reference =
                    exact_means(&source, r, &kernel, clamp_edges, bounded, skip).unwrap();
                assert!(
                    same_bits(&reference, &candidate),
                    "trial {trial} kind {kind} r {r} len {len} clamp {clamp_edges} bounded {bounded} skip {skip:?}"
                );
                compared += 1;
            }
        }
    }
    assert!(compared > 10_000, "only {compared} lines were compared");
    // Most windows the line certificate declines still pass the cheaper
    // certificate inside `convolve`. The means that lie exactly between two
    // binary32 values go on to the integer division.
    assert!(
        tie_channels > 200,
        "only {tie_channels} windows took the integer mean"
    );
}

#[test]
fn non_finite_channel_of_an_uncertified_pixel_is_rejected() {
    // Eighteen samples of 1 and one sample a binade below make the mean of the
    // first channel `((18 · 2^25 + 2^23 + 1) / 19) · 2^-25`: an odd multiple
    // of `2^-25` in [0.5, 1), so the pixel needs the exact evaluator.
    let r = 9_i32;
    let kernel = RationalKernel::uniform_box(r as u32).unwrap();
    let below = f32::from_bits((125 << 23) | 1);
    let mut source = vec![[1_f32; 4]; 2 * r as usize + 2];
    source[0][0] = below;
    // Outside every window that holds `below`. It keeps the line off the
    // exact-line evaluation, which has no exact-evaluator fallback.
    source[2 * r as usize + 1][2] = 2.;
    let mut taps = vec![0.; (2 * r + 1) as usize];
    let mut candidate = source.clone();
    let before = integer_means();
    filter_certified_line(
        &source,
        &mut candidate,
        r,
        &kernel,
        &mut taps,
        false,
        false,
        None,
    )
    .unwrap();
    assert_eq!(candidate[r as usize][0].to_bits() & 1, 0);
    assert_eq!(integer_means() - before, 1);
    // The same pixel with a non-finite tap in another channel fails closed.
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        source[r as usize][1] = bad;
        let mut candidate = source.clone();
        let run = filter_certified_line(
            &source,
            &mut candidate,
            r,
            &kernel,
            &mut taps,
            false,
            false,
            None,
        );
        assert!(run.is_err(), "{bad}");
    }
}

#[test]
fn block_exponents_match_scalar_bounds_including_partial_blocks() {
    let cases = [
        0_u32,
        0x8000_0000,
        1,
        0x007f_ffff,
        0x0080_0000,
        0x3f80_0000,
        0x3f80_0001,
        0x7f80_0000,
        0x7fc0_0017,
        0xffff_ffff,
    ];
    for len in [0, 1, 3, 4, 63, 64, 65, 127, 128, 129, 512] {
        let mut line = vec![[0_f32]; len];
        assert!(exact_line_by_exponents(&line, 64));
        if len == 0 {
            continue;
        }
        line.fill([1.0]);
        for word in cases.into_iter().chain((1..=127).map(|e| e << 23)) {
            for pos in [0, len / 2, len - 1] {
                line[pos][0] = f32::from_bits(word);
                let max = line.iter().map(|v| v[0].to_bits()).max().unwrap();
                let min = line
                    .iter()
                    .map(|v| v[0].to_bits())
                    .filter(|&x| x != 0)
                    .min()
                    .unwrap_or(u32::MAX);
                let expected = max <= 0x3f80_0000
                    && min >= 0x0080_0000
                    && (max >> 23) as i32 - (min >> 23) as i32 + 24 + 6 <= 52;
                assert_eq!(exact_line_by_exponents(&line, 64), expected);
                line[pos][0] = 1.0;
            }
        }
    }
}
