use super::{BlendMode, Pixel, Surface, over_mode};
use crate::math::Rect;
use std::cell::RefCell;

const NATIVE_MODES: [&str; 12] = [
    "multiply",
    "screen",
    "overlay",
    "darken",
    "lighten",
    "hard-light",
    "difference",
    "exclusion",
    "linear-burn",
    "plus-darker",
    "linear-dodge",
    "plus-lighter",
];

const SCALAR_MODES: [&str; 8] = [
    "normal",
    "hue",
    "saturation",
    "color",
    "luminosity",
    "color-dodge",
    "color-burn",
    "soft-light",
];

fn test_next(state: &mut u32) -> u32 {
    *state ^= *state << 13;
    *state ^= *state >> 17;
    *state ^= *state << 5;
    *state
}

fn test_unit(state: &mut u32) -> f32 {
    (test_next(state) >> 8) as f32 / 16_777_216.0
}

fn test_channel(state: &mut u32) -> f32 {
    test_unit(state) * 4.0 - 1.5
}

fn test_finite_pixels(count: usize, seed: u32) -> Vec<Pixel> {
    let mut state = seed | 1;
    (0..count)
        .map(|index| {
            let alpha = match index % 14 {
                0 => 0.0,
                1 => -0.0,
                2 => 1.0,
                3 => 1e-12,
                4 => 1e-10,
                5 => 1e-8,
                6 => 0.5,
                7 => -0.25,
                8 => 2.0,
                9 => f32::MIN_POSITIVE,
                10 => -f32::MIN_POSITIVE,
                11 => 0.999_999_94,
                12 => 1.000_000_1,
                _ => test_unit(&mut state),
            };
            let premul = if index % 3 == 0 { alpha } else { 1.0 };
            Pixel([
                test_channel(&mut state) * premul,
                test_channel(&mut state) * premul,
                test_channel(&mut state) * premul,
                alpha,
            ])
        })
        .collect()
}

fn fill_surface(surface: &mut Surface, seed: u32) {
    let pixels = test_finite_pixels(surface.pixels.len(), seed);
    surface.pixels.clone_from_slice(&pixels);
}

fn mask_value(x: i32, y: i32) -> f32 {
    ((x.wrapping_mul(3).wrapping_add(y.wrapping_mul(5))).rem_euclid(7)) as f32 / 6.0
}

fn scalar_unmasked(target: &mut Surface, source: &Surface, mode: &str, opacity: f32) {
    let r = target.rect.intersect(source.rect);
    let blend_mode = BlendMode::from_name(mode);
    for y in r.y..r.bottom() {
        for x in r.x..r.right() {
            let i = target.rect.index(x, y).expect("intersection");
            target.pixels[i] = over_mode(
                target.pixels[i],
                source.at(x, y).opacity(opacity),
                blend_mode,
            );
        }
    }
}

fn scalar_masked(
    target: &mut Surface,
    source: &Surface,
    mode: &str,
    opacity: f32,
    mask: impl Fn(i32, i32) -> f32,
) {
    let r = target.rect.intersect(source.rect);
    let blend_mode = BlendMode::from_name(mode);
    for y in r.y..r.bottom() {
        for x in r.x..r.right() {
            let i = target.rect.index(x, y).expect("intersection");
            target.pixels[i] = over_mode(
                target.pixels[i],
                source.at(x, y).opacity(opacity * mask(x, y)),
                blend_mode,
            );
        }
    }
}

fn assert_surface_bits_eq(actual: &Surface, expected: &Surface, context: &str) {
    assert_eq!(
        actual.pixels.len(),
        expected.pixels.len(),
        "{context}: length"
    );
    for (index, (a, e)) in actual.pixels.iter().zip(&expected.pixels).enumerate() {
        for channel in 0..4 {
            let (av, ev) = (a.0[channel], e.0[channel]);
            if av.is_nan() && ev.is_nan() {
                continue;
            }
            assert_eq!(
                av.to_bits(),
                ev.to_bits(),
                "{context}: pixel {index} channel {channel}: {av:?} vs {ev:?}"
            );
        }
    }
}

#[test]
fn native_blend_modes_match_scalar_for_tails_alpha_and_clipping() {
    let widths = [1usize, 2, 3, 4, 5, 7, 8, 9, 15, 16, 17, 19, 20];
    for mode in NATIVE_MODES {
        #[cfg(not(target_arch = "wasm32"))]
        assert!(
            futureox_design_native_accel::blend_mode_code(BlendMode::from_name(mode)).is_some(),
            "{mode}"
        );
        for opacity in [1.0_f32, 0.73] {
            for &width in &widths {
                let seed = 0x9e37_79b9u32
                    ^ (width as u32).wrapping_mul(0x45d9_f3b)
                    ^ (opacity.to_bits() >> 5);
                let mut target = Surface::new(Rect::new(-1, -2, width as u32 + 3, 4)).unwrap();
                let mut source = Surface::new(Rect::new(1, 0, width as u32, 2)).unwrap();
                fill_surface(&mut target, seed);
                fill_surface(&mut source, seed.rotate_left(7) ^ 0x51ed_2701);
                let mut expected = target.try_clone().unwrap();
                scalar_unmasked(&mut expected, &source, mode, opacity);
                target.composite_unmasked(&source, mode, opacity);
                assert_surface_bits_eq(
                    &target,
                    &expected,
                    &format!("unmasked {mode} opacity {opacity} width {width}"),
                );
            }
        }
    }
}

#[test]
fn masked_native_blend_modes_preserve_mask_order_and_values() {
    for mode in NATIVE_MODES {
        for (width, height) in [(1usize, 1usize), (5, 3), (17, 4), (257, 2), (300, 2)] {
            let mut target =
                Surface::new(Rect::new(-2, 1, width as u32 + 4, height as u32 + 2)).unwrap();
            let mut source = Surface::new(Rect::new(0, 0, width as u32, height as u32)).unwrap();
            fill_surface(&mut target, 0x1234_5679 ^ width as u32);
            fill_surface(&mut source, 0x9876_5431 ^ (width as u32).rotate_left(3));
            let mut expected = target.try_clone().unwrap();
            scalar_masked(&mut expected, &source, mode, 0.73, mask_value);

            let calls = RefCell::new(Vec::new());
            target.composite(&source, mode, 0.73, |x, y| {
                calls.borrow_mut().push((x, y));
                mask_value(x, y)
            });
            let r = target.rect.intersect(source.rect);
            let expected_calls: Vec<(i32, i32)> = (r.y..r.bottom())
                .flat_map(|y| (r.x..r.right()).map(move |x| (x, y)))
                .collect();
            assert_eq!(
                *calls.borrow(),
                expected_calls,
                "mask order {mode} {width}x{height}"
            );
            assert_surface_bits_eq(
                &target,
                &expected,
                &format!("masked {mode} {width}x{height}"),
            );

            let empty = Surface::new(Rect::new(10_000, 10_000, 1, 1)).unwrap();
            target.composite(&empty, mode, 0.73, |_, _| panic!("empty clip"));
        }
    }
}

#[test]
fn uncovered_modes_remain_on_the_scalar_reference_path() {
    for mode in SCALAR_MODES.iter().chain(&["unknown"]) {
        #[cfg(not(target_arch = "wasm32"))]
        assert!(
            futureox_design_native_accel::blend_mode_code(BlendMode::from_name(mode)).is_none(),
            "{mode}"
        );
        let mut target = Surface::new(Rect::new(-3, 5, 19, 17)).unwrap();
        let mut source = Surface::new(Rect::new(0, 0, 15, 19)).unwrap();
        fill_surface(&mut target, 0x1122_3345);
        fill_surface(&mut source, 0x5566_7789);
        let mut expected = target.try_clone().unwrap();
        scalar_unmasked(&mut expected, &source, mode, 0.63);
        target.composite_unmasked(&source, mode, 0.63);
        assert_surface_bits_eq(&target, &expected, &format!("scalar unmasked {mode}"));

        let mut expected = target.try_clone().unwrap();
        scalar_masked(&mut expected, &source, mode, 1.0, mask_value);
        target.composite(&source, mode, 1.0, mask_value);
        assert_surface_bits_eq(&target, &expected, &format!("scalar masked {mode}"));
    }
}

#[test]
fn native_blend_modes_match_scalar_for_nonfinite_inputs() {
    let specials = [
        0.0_f32,
        -0.0,
        1.0,
        -1.0,
        0.5,
        f32::MAX,
        f32::MIN,
        f32::MIN_POSITIVE,
        -f32::MIN_POSITIVE,
        f32::from_bits(1),
        1e-11,
        1e-10,
        f32::INFINITY,
        f32::NEG_INFINITY,
        f32::NAN,
        f32::from_bits(0x7fc0_0001),
        f32::from_bits(0xffc0_1234),
        1e30,
        -1e30,
    ];
    let mut state = 0x1357_9bdfu32;
    for mode in NATIVE_MODES {
        let mut target = Surface::new(Rect::new(0, 0, 31, 2)).unwrap();
        let mut source = Surface::new(Rect::new(0, 0, 31, 2)).unwrap();
        for pixel in target.pixels.iter_mut().chain(source.pixels.iter_mut()) {
            let mut pick = || specials[(test_next(&mut state) as usize) % specials.len()];
            *pixel = Pixel([pick(), pick(), pick(), pick()]);
        }
        let mut expected = target.try_clone().unwrap();
        scalar_unmasked(&mut expected, &source, mode, 0.73);
        target.composite_unmasked(&source, mode, 0.73);
        assert_surface_bits_eq(&target, &expected, &format!("nonfinite unmasked {mode}"));

        let mut expected = target.try_clone().unwrap();
        scalar_masked(&mut expected, &source, mode, f32::NAN, mask_value);
        target.composite(&source, mode, f32::NAN, mask_value);
        assert_surface_bits_eq(&target, &expected, &format!("nonfinite masked {mode}"));
    }
}

#[test]
fn native_unmasked_blend_rows_match_serial_and_parallel_results() {
    let (width, height) = (4096u32, 64u32);
    let mut target = Surface::new(Rect::new(0, 0, width, height)).unwrap();
    let mut source = Surface::new(Rect::new(0, 0, width, height)).unwrap();
    fill_surface(&mut target, 0x0bad_f00d);
    fill_surface(&mut source, 0xfeed_beef);
    let base = target.try_clone().unwrap();

    let mut serial = base.try_clone().unwrap();
    {
        let _force = crate::scanline_parallel::ForceSerial::new();
        serial.composite_unmasked(&source, "overlay", 0.73);
    }
    let mut parallel = base.try_clone().unwrap();
    parallel.composite_unmasked(&source, "overlay", 0.73);
    assert_surface_bits_eq(&serial, &parallel, "serial vs parallel overlay rows");

    let mut expected = base;
    scalar_unmasked(&mut expected, &source, "overlay", 0.73);
    assert_surface_bits_eq(&serial, &expected, "serial native vs scalar overlay");
}
