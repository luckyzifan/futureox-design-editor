//! Focused differential coverage for the native C++ Source-Over SIMD kernels.
//!
//! `composite_over_normal_f32x4`, `..._opacity_f32x4` and `..._masked_f32x4`
//! are compared against their pure-Rust scalar references on large mixed rows
//! that exercise every four-pixel vector group, the four-pixel tail and the
//! scalar tail. Inputs cover opaque, transparent, translucent and out-of-range
//! alphas, NaN, -0.0, +/-Infinity, subnormals, masks 0/1/-0, several opacities
//! and lengths that are not multiples of four. The assertion is zero-ULP bit
//! equality; NaN payload bits are skipped exactly like the crate's existing
//! `pixel_simd` tests.

use futureox_design_native_accel::pixel_simd::{
    composite_over_normal_f32x4, composite_over_normal_masked_f32x4,
    composite_over_normal_opacity_f32x4, scalar_composite_over_normal_f32x4,
    scalar_composite_over_normal_masked_f32x4, scalar_composite_over_normal_opacity_f32x4,
};

/// Sentinel pixel written just outside the composited span. Its bit pattern is
/// preserved (including the NaN payload) unless a kernel writes out of bounds.
const GUARD: [f32; 4] = [f32::from_bits(0x7fc0_1234), 123.456, -0.0, f32::INFINITY];

const SPECIAL_CHANNELS: [f32; 16] = [
    0.0,
    -0.0,
    1.0,
    1.0 + f32::EPSILON,
    0.5,
    -0.5,
    2.0,
    -1.0,
    f32::NAN,
    f32::INFINITY,
    f32::NEG_INFINITY,
    f32::from_bits(1),
    f32::from_bits(0x8000_0001),
    f32::MIN_POSITIVE,
    f32::from_bits(0x7fc0_1234),
    f32::from_bits(0x7f80_0001),
];

const SPECIAL_ALPHAS: [f32; 16] = [
    0.0,
    -0.0,
    1.0,
    1.0 + f32::EPSILON,
    0.5,
    0.999_999_94,
    2.0,
    -0.25,
    f32::NAN,
    f32::INFINITY,
    f32::NEG_INFINITY,
    f32::from_bits(1),
    f32::from_bits(0x8000_0001),
    f32::MIN_POSITIVE,
    f32::from_bits(0x7fc0_1234),
    0.5 / 255.0,
];

const SPECIAL_MASKS: [f32; 13] = [
    0.0,
    -0.0,
    1.0,
    -1.0,
    2.0,
    0.5,
    f32::NAN,
    f32::INFINITY,
    f32::NEG_INFINITY,
    f32::from_bits(1),
    f32::MIN_POSITIVE,
    0.999_999_94,
    1.0 + f32::EPSILON,
];

const OPACITIES: [f32; 13] = [
    0.0,
    -0.0,
    1.0,
    0.375,
    0.8125,
    0.999_999_94,
    f32::from_bits(1),
    1e-30,
    1.5,
    -0.25,
    f32::NAN,
    f32::INFINITY,
    f32::NEG_INFINITY,
];

fn next_u64(state: &mut u64) -> u64 {
    let mut x = *state;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *state = x;
    x
}

fn unit(state: &mut u64) -> f32 {
    ((next_u64(state) >> 40) as f32) / 16_777_216.0
}

fn special_channel(state: &mut u64) -> f32 {
    SPECIAL_CHANNELS[(next_u64(state) as usize) % SPECIAL_CHANNELS.len()]
}

fn special_alpha(state: &mut u64) -> f32 {
    SPECIAL_ALPHAS[(next_u64(state) as usize) % SPECIAL_ALPHAS.len()]
}

/// Mixed source pixel: special/extended values, opaque, transparent with
/// non-zero RGB (so "leave dst" is distinguishable), translucent and arbitrary
/// finite channels with mixed alpha regimes.
fn mixed_source_pixel(state: &mut u64) -> [f32; 4] {
    let pick = next_u64(state) % 100;
    if pick < 22 {
        [
            special_channel(state),
            special_channel(state),
            special_channel(state),
            special_alpha(state),
        ]
    } else if pick < 42 {
        let scale = if next_u64(state) % 8 == 0 { 1.5 } else { 1.0 };
        [
            unit(state) * scale,
            unit(state) * scale,
            unit(state) * scale,
            1.0,
        ]
    } else if pick < 62 {
        let alpha = if next_u64(state) % 2 == 0 { 0.0 } else { -0.0 };
        [unit(state), unit(state), unit(state), alpha]
    } else if pick < 80 {
        let alpha = if next_u64(state) % 4 == 0 {
            unit(state) * 1e-6
        } else {
            unit(state)
        };
        [
            unit(state) * alpha,
            unit(state) * alpha,
            unit(state) * alpha,
            alpha,
        ]
    } else {
        let alpha = match next_u64(state) % 3 {
            0 => 0.0,
            1 => 1.0,
            _ => unit(state),
        };
        [
            unit(state) * 2.0 - 0.5,
            unit(state) * 2.0 - 0.5,
            unit(state) * 2.0 - 0.5,
            alpha,
        ]
    }
}

/// Mixed destination pixel: special/extended values, transparent with non-zero
/// RGB, opaque and translucent.
fn mixed_destination_pixel(state: &mut u64) -> [f32; 4] {
    let pick = next_u64(state) % 100;
    if pick < 25 {
        [
            special_channel(state),
            special_channel(state),
            special_channel(state),
            special_alpha(state),
        ]
    } else if pick < 50 {
        let alpha = if next_u64(state) % 2 == 0 { 0.0 } else { -0.0 };
        [unit(state), unit(state), unit(state), alpha]
    } else {
        let alpha = if next_u64(state) % 4 == 0 {
            1.0
        } else {
            unit(state)
        };
        [
            unit(state) * alpha,
            unit(state) * alpha,
            unit(state) * alpha,
            alpha,
        ]
    }
}

fn mixed_mask(state: &mut u64) -> f32 {
    let pick = next_u64(state) % 100;
    if pick < 35 {
        SPECIAL_MASKS[(next_u64(state) as usize) % SPECIAL_MASKS.len()]
    } else if pick < 60 {
        if next_u64(state) % 2 == 0 { 0.0 } else { -0.0 }
    } else if pick < 75 {
        1.0
    } else {
        unit(state) * 1.5 - 0.25
    }
}

fn assert_f32x4_bits_eq(actual: &[[f32; 4]], expected: &[[f32; 4]], label: &str) {
    assert_eq!(actual.len(), expected.len(), "{label}: length mismatch");
    for (index, (a, b)) in actual.iter().zip(expected).enumerate() {
        for channel in 0..4 {
            if a[channel].is_nan() && b[channel].is_nan() {
                continue;
            }
            assert_eq!(
                a[channel].to_bits(),
                b[channel].to_bits(),
                "{label}: ULP mismatch at pixel {index} channel {channel}: got {} ({:#010x}) vs expected {} ({:#010x})",
                a[channel],
                a[channel].to_bits(),
                b[channel],
                b[channel].to_bits()
            );
        }
    }
}

fn assert_guards_intact(buffer: &[[f32; 4]], len: usize, label: &str) {
    assert_eq!(
        buffer[0].map(f32::to_bits),
        GUARD.map(f32::to_bits),
        "{label}: leading guard pixel modified"
    );
    assert_eq!(
        buffer[len + 1].map(f32::to_bits),
        GUARD.map(f32::to_bits),
        "{label}: trailing guard pixel modified"
    );
}

fn make_rows(state: &mut u64, len: usize) -> (Vec<[f32; 4]>, Vec<[f32; 4]>, Vec<f32>) {
    let src = (0..len).map(|_| mixed_source_pixel(state)).collect();
    let dst = (0..len).map(|_| mixed_destination_pixel(state)).collect();
    let masks = (0..len).map(|_| mixed_mask(state)).collect();
    (src, dst, masks)
}

#[test]
fn normal_composite_matches_scalar_zero_ulp_across_lengths_and_edge_pixels() {
    let mut state = 0x243f_6a88_85a3_08d3u64;
    // Cover every small tail shape, every length around the 4- and 8-pixel
    // vector boundaries, and large rows dominated by vector groups.
    let lengths = [
        0usize, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 23, 31, 32, 33, 63, 64, 65,
        127, 128, 129, 255, 256, 257, 4095, 4096, 4097, 65_537, 1_000_003,
    ];
    for &len in &lengths {
        let (src, base, _) = make_rows(&mut state, len);
        let mut actual = vec![GUARD; len + 2];
        actual[1..1 + len].copy_from_slice(&base);
        let mut expected = base;
        composite_over_normal_f32x4(&mut actual[1..1 + len], &src);
        scalar_composite_over_normal_f32x4(&mut expected, &src);
        let label = format!("composite_over_normal_f32x4 len={len}");
        assert_f32x4_bits_eq(&actual[1..1 + len], &expected, &label);
        assert_guards_intact(&actual, len, &label);
    }
}

#[test]
fn opacity_and_masked_composites_match_scalar_zero_ulp_across_opacities() {
    let mut state = 0x1319_8a2e_0370_7344u64;
    let lengths = [
        0usize, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 31, 32, 33, 63, 64, 65, 255,
        256, 257, 4099, 65_537,
    ];
    for &len in &lengths {
        let (src, base, masks) = make_rows(&mut state, len);
        for &opacity in &OPACITIES {
            let mut actual = vec![GUARD; len + 2];
            actual[1..1 + len].copy_from_slice(&base);
            let mut expected = base.clone();
            composite_over_normal_opacity_f32x4(&mut actual[1..1 + len], &src, opacity);
            scalar_composite_over_normal_opacity_f32x4(&mut expected, &src, opacity);
            let label = format!("composite_over_normal_opacity_f32x4 len={len} opacity={opacity}");
            assert_f32x4_bits_eq(&actual[1..1 + len], &expected, &label);
            assert_guards_intact(&actual, len, &label);

            let mut actual = vec![GUARD; len + 2];
            actual[1..1 + len].copy_from_slice(&base);
            let mut expected = base.clone();
            composite_over_normal_masked_f32x4(&mut actual[1..1 + len], &src, &masks, opacity);
            scalar_composite_over_normal_masked_f32x4(&mut expected, &src, &masks, opacity);
            let label = format!("composite_over_normal_masked_f32x4 len={len} opacity={opacity}");
            assert_f32x4_bits_eq(&actual[1..1 + len], &expected, &label);
            assert_guards_intact(&actual, len, &label);
        }
    }
}

#[test]
fn large_mixed_rows_match_scalar_zero_ulp_for_all_three_kernels() {
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    let len = 1_000_003usize;
    let (src, base, masks) = make_rows(&mut state, len);

    let mut actual = vec![GUARD; len + 2];
    actual[1..1 + len].copy_from_slice(&base);
    let mut expected = base.clone();
    composite_over_normal_f32x4(&mut actual[1..1 + len], &src);
    scalar_composite_over_normal_f32x4(&mut expected, &src);
    assert_f32x4_bits_eq(
        &actual[1..1 + len],
        &expected,
        "large composite_over_normal_f32x4",
    );
    assert_guards_intact(&actual, len, "large composite_over_normal_f32x4");

    for opacity in [0.375_f32, 0.73, 1.0, f32::NAN] {
        let mut actual = vec![GUARD; len + 2];
        actual[1..1 + len].copy_from_slice(&base);
        let mut expected = base.clone();
        composite_over_normal_opacity_f32x4(&mut actual[1..1 + len], &src, opacity);
        scalar_composite_over_normal_opacity_f32x4(&mut expected, &src, opacity);
        let label = format!("large composite_over_normal_opacity_f32x4 opacity={opacity}");
        assert_f32x4_bits_eq(&actual[1..1 + len], &expected, &label);
        assert_guards_intact(&actual, len, &label);

        let mut actual = vec![GUARD; len + 2];
        actual[1..1 + len].copy_from_slice(&base);
        let mut expected = base.clone();
        composite_over_normal_masked_f32x4(&mut actual[1..1 + len], &src, &masks, opacity);
        scalar_composite_over_normal_masked_f32x4(&mut expected, &src, &masks, opacity);
        let label = format!("large composite_over_normal_masked_f32x4 opacity={opacity}");
        assert_f32x4_bits_eq(&actual[1..1 + len], &expected, &label);
        assert_guards_intact(&actual, len, &label);
    }
}
