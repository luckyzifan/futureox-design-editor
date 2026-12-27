use super::*;
use crate::memory::Budget;

fn box_pass_in_place_domain<const CHANNELS: usize>(
    input: &mut Surface,
    r: i32,
    horizontal: bool,
    bounded: bool,
) -> Result<(), String> {
    box_pass_with_core::<CHANNELS>(input, r, horizontal, bounded, None, false)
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
                let expected = reference_box_pass(&source, radius, horizontal).unwrap();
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
            let expected = reference_box_pass(&proven, radius, horizontal).unwrap();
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
fn vertical_column_tiling_matches_reference_and_falls_back_on_tight_budget() {
    let rect = Rect::new(-5, 7, 41, 19);
    let mut source = Surface::new(rect).unwrap();
    for (i, pixel) in source.pixels.iter_mut().enumerate() {
        *pixel = Pixel(std::array::from_fn(|c| {
            let bits = [
                0.0_f32,
                1.,
                0.5,
                f32::from_bits(1),
                1. / 255.,
                0.12345679,
                -0.0,
            ];
            bits[(i * 7 + c * 3 + i / 5) % bits.len()]
        }));
    }
    let surface_bytes = rect.pixels() as usize * std::mem::size_of::<Pixel>();
    let columns = super::BOX_VERTICAL_BLOCK.min(rect.w as usize);
    for radius in [1, 2, 8, 32] {
        let expected = reference_box_pass(&source, radius, false).unwrap();
        let taps = (2 * radius as usize + 1) * std::mem::size_of::<f32>();
        let lines = 2 * rect.h as usize * std::mem::size_of::<[f32; 4]>();
        let mut tiled = source.try_clone().unwrap();
        box_pass_in_place_domain::<4>(&mut tiled, radius, false, true).unwrap();
        for (a, b) in tiled.pixels.iter().zip(&expected.pixels) {
            assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
        }
        let tight = Budget::new(surface_bytes + taps + lines);
        let mut fallback = Surface::new_in(rect, &tight).unwrap();
        fallback.pixels.copy_from_slice(&source.pixels);
        box_pass_in_place_domain::<4>(&mut fallback, radius, false, true).unwrap();
        for (a, b) in fallback.pixels.iter().zip(&expected.pixels) {
            assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
        }
        assert!(tight.usage().peak_bytes <= surface_bytes + taps + lines);
        let tiled_lines = lines * columns;
        let generous = Budget::new(surface_bytes + taps + tiled_lines);
        let mut budgeted = Surface::new_in(rect, &generous).unwrap();
        budgeted.pixels.copy_from_slice(&source.pixels);
        box_pass_in_place_domain::<4>(&mut budgeted, radius, false, true).unwrap();
        for (a, b) in budgeted.pixels.iter().zip(&expected.pixels) {
            assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
        }
        assert_eq!(
            generous.usage().peak_bytes,
            surface_bytes + taps + tiled_lines
        );

        let alpha_lines = 2 * rect.h as usize * std::mem::size_of::<f32>();
        let alpha_base = taps + rect.h as usize * std::mem::size_of::<f32>();
        let mut alpha = source.try_clone().unwrap();
        box_pass_in_place_domain::<1>(&mut alpha, radius, false, true).unwrap();
        for (a, b) in alpha.pixels.iter().zip(&expected.pixels) {
            assert_eq!(a.0[3].to_bits(), b.0[3].to_bits());
        }
        let tight_alpha = Budget::new(surface_bytes + alpha_base);
        let mut alpha_fallback = Surface::new_in(rect, &tight_alpha).unwrap();
        alpha_fallback.pixels.copy_from_slice(&source.pixels);
        box_pass_in_place_domain::<1>(&mut alpha_fallback, radius, false, true).unwrap();
        for (a, b) in alpha_fallback.pixels.iter().zip(&expected.pixels) {
            assert_eq!(a.0[3].to_bits(), b.0[3].to_bits());
        }
        assert!(tight_alpha.usage().peak_bytes <= surface_bytes + alpha_base);
        let tiled_alpha_lines = alpha_lines * columns;
        let generous_alpha = Budget::new(surface_bytes + taps + tiled_alpha_lines);
        let mut alpha_budgeted = Surface::new_in(rect, &generous_alpha).unwrap();
        alpha_budgeted.pixels.copy_from_slice(&source.pixels);
        box_pass_in_place_domain::<1>(&mut alpha_budgeted, radius, false, true).unwrap();
        for (a, b) in alpha_budgeted.pixels.iter().zip(&expected.pixels) {
            assert_eq!(a.0[3].to_bits(), b.0[3].to_bits());
        }
        assert_eq!(
            generous_alpha.usage().peak_bytes,
            surface_bytes + taps + tiled_alpha_lines
        );
    }
}

#[test]
fn parallel_vertical_tiling_falls_back_when_budget_only_admits_untiled_lines() {
    let rect = Rect::new(0, 0, 512, 512);
    if !crate::scanline_parallel::worth(u64::from(rect.w) * u64::from(rect.h), rect.h) {
        return;
    }
    let mut source = Surface::new(rect).unwrap();
    for (i, pixel) in source.pixels.iter_mut().enumerate() {
        let value = ((i * 23) % 251) as f32 / 255.;
        *pixel = Pixel([value, 1. - value, 0.25, if i % 9 == 0 { 0. } else { 1. }]);
    }
    let _serial = crate::scanline_parallel::ForceSerial::new();
    let mut expected = source.try_clone().unwrap();
    box_pass_in_place_domain::<4>(&mut expected, 2, false, true).unwrap();
    drop(_serial);

    let workers = crate::scanline_parallel::workers().min(rect.h as usize);
    let surface_bytes = rect.pixels() as usize * std::mem::size_of::<Pixel>();
    let scanlines = 2 * rect.h as usize * std::mem::size_of::<[f32; 4]>();
    let taps = (2 * 2 + 1) * std::mem::size_of::<f32>();
    let row_borrows = rect.h as usize * std::mem::size_of::<&mut [Pixel]>();
    let base_bytes = workers * (scanlines + taps + row_borrows);
    let budget = Budget::new(surface_bytes + base_bytes);
    let mut actual = Surface::new_in(rect, &budget).unwrap();
    actual.pixels.copy_from_slice(&source.pixels);
    box_pass_in_place_domain::<4>(&mut actual, 2, false, true).unwrap();
    for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
        assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
    }
    assert_eq!(budget.usage().peak_bytes, surface_bytes + base_bytes);
    assert_eq!(budget.usage().live_bytes, surface_bytes);
}

#[test]
fn parallel_unit_alpha_matches_serial_bits_and_tight_budget_falls_back() {
    let rect = Rect::new(0, 0, 512, 512);
    if !crate::scanline_parallel::worth(u64::from(rect.w) * u64::from(rect.h), rect.h) {
        return;
    }
    let mut source = Surface::new(rect).unwrap();
    for (i, pixel) in source.pixels.iter_mut().enumerate() {
        let value = ((i * 29 + 7) % 251) as f32 / 255.;
        *pixel = Pixel([value, 1. - value, 0.25, if i % 13 == 0 { 0. } else { value }]);
    }
    for horizontal in [true, false] {
        let _serial = crate::scanline_parallel::ForceSerial::new();
        let mut expected = source.try_clone().unwrap();
        box_pass_in_place_domain::<1>(&mut expected, 2, horizontal, true).unwrap();
        drop(_serial);
        let mut actual = source.try_clone().unwrap();
        box_pass_in_place_domain::<1>(&mut actual, 2, horizontal, true).unwrap();
        for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
            assert_eq!(a.0[3].to_bits(), b.0[3].to_bits());
        }
    }
    let workers = crate::scanline_parallel::workers().min(rect.h as usize);
    let surface_bytes = rect.pixels() as usize * std::mem::size_of::<Pixel>();
    let scanlines = 2 * rect.h as usize * std::mem::size_of::<f32>();
    let taps = (2 * 2 + 1) * std::mem::size_of::<f32>();
    let row_borrows = rect.h as usize * std::mem::size_of::<&mut [Pixel]>();
    let base_bytes = workers * (scanlines + taps + row_borrows);
    let budget = Budget::new(surface_bytes + base_bytes);
    let mut actual = Surface::new_in(rect, &budget).unwrap();
    actual.pixels.copy_from_slice(&source.pixels);
    box_pass_in_place_domain::<1>(&mut actual, 2, false, true).unwrap();
    assert_eq!(budget.usage().peak_bytes, surface_bytes + base_bytes);
    assert_eq!(budget.usage().live_bytes, surface_bytes);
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
            let reference = reference_box_pass(&source, radius, true).unwrap();
            let mut actual = source.try_clone().unwrap();
            box_pass_in_place_domain::<1>(&mut actual, radius, true, true).unwrap();
            for (a, b) in actual.pixels.iter().zip(&reference.pixels) {
                assert_eq!(a.0[3].to_bits(), b.0[3].to_bits());
            }
        }
    }
}

#[test]
fn repeated_scanlines_require_bit_identical_samples() {
    let mut rows = [[0.25, 0.0, 0.5, 1.0]; 18];
    let pixels = rows[..9].iter().copied().map(Pixel).collect::<Vec<_>>();
    let mut output = [[0.25, 0.0, 0.5, 1.0]; 18];
    output[9..].fill([0.; 4]);
    assert!(same_row(&pixels, &rows[9..]));
    assert!(repeat_column(&rows, &mut output, 1, 9));
    assert_eq!(output[..9], output[9..]);
    for offset in [0, 3, 4, 8] {
        for value in [-0.0, f32::from_bits(1)] {
            rows[9 + offset][1] = value;
            assert!(!same_row(&pixels, &rows[9..]));
            assert!(!repeat_column(&rows, &mut output, 1, 9));
            rows[9 + offset][1] = 0.0;
        }
    }
}

#[test]
fn repeated_bands_with_a_one_pixel_change_match_the_reference() {
    let rect = Rect::new(-3, -12, 97, 73);
    let mut surface = Surface::new(rect).unwrap();
    for (i, pixel) in surface.pixels.iter_mut().enumerate() {
        if (17..62).contains(&(i / 97)) && (9..86).contains(&(i % 97)) {
            *pixel = Pixel([0.125, 0.25, 0.75, 1.0]);
        }
    }
    surface.pixels[32 * 97 + 19].0[0] = 0.126;
    for horizontal in [false, true] {
        for radius in [1, 7, 24] {
            let expected = reference_box_pass(&surface, radius, horizontal).unwrap();
            let mut actual = surface.try_clone().unwrap();
            box_pass_in_place_domain::<4>(&mut actual, radius, horizontal, true).unwrap();
            for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
                assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
            }
        }
    }
}

#[test]
fn single_channel_clamp_edges_matches_four_channel_rejects_negative_r_and_guards_core_overflow() {
    let rect = Rect::new(0, 0, 17, 13);
    let mut one_ch = Surface::new(rect).unwrap();
    one_ch.pixels.fill(Pixel([0., 0., 0., 1.0]));
    let mut four_ch = one_ch.try_clone().unwrap();
    for horizontal in [true, false] {
        box_pass_with_core::<1>(&mut one_ch, 3, horizontal, true, None, true).unwrap();
        box_pass_with_core::<4>(&mut four_ch, 3, horizontal, true, None, true).unwrap();
    }
    for (a, b) in one_ch.pixels.iter().zip(&four_ch.pixels) {
        assert_eq!(a.0[3].to_bits(), b.0[3].to_bits());
        assert!((a.0[3] - 1.0).abs() <= 1e-6, "uniform clamped alpha must stay 1.0, got {}", a.0[3]);
    }
    // Negative control: clamp_edges=false still darkens borders via zero padding.
    let mut zero_padded = Surface::new(rect).unwrap();
    zero_padded.pixels.fill(Pixel([0., 0., 0., 1.0]));
    box_pass_with_core::<1>(&mut zero_padded, 3, true, true, None, false).unwrap();
    assert!(zero_padded.pixels[0].0[3] < 0.9, "zero-padded edge must darken");

    // Negative radius and overflow radius must fail closed with Err.
    let mut target = Surface::new(Rect::new(0, 0, 8, 8)).unwrap();
    for bad_r in [-1, -100, i32::MIN, i32::MAX] {
        assert!(box_pass_with_core::<1>(&mut target, bad_r, true, true, None, false).is_err());
        assert!(box_pass_with_core::<4>(&mut target, bad_r, false, false, None, true).is_err());
        assert!(reference_box_pass(&target, bad_r, true).is_err());
    }

    // Extreme solid_core coordinates near i32::MAX / i32::MIN must never panic on overflow.
    let mut extreme = Surface::new(Rect::new(0, 0, 12, 6)).unwrap();
    for (i, p) in extreme.pixels.iter_mut().enumerate() {
        *p = Pixel([0.25, 0.5, 0.75, (i % 5) as f32 * 0.2]);
    }
    let expected = reference_box_pass(&extreme, 2, true).unwrap();
    for core in [
        Rect::new(i32::MAX, 0, 2, 1),
        Rect::new(i32::MIN, 0, 2, 1),
        Rect::new(0, i32::MAX, 1, 2),
        Rect::new(0, i32::MIN, 1, 2),
    ] {
        let mut actual = extreme.try_clone().unwrap();
        box_pass_with_core::<4>(&mut actual, 2, true, true, Some(core), false).unwrap();
        for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
            assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
        }
    }
}
