use super::*;
fn ordinary() -> ([f64; 4], [f64; 4], Rect, Rect) {
    (
        [0.125, 0.25, 128., 128.],
        [31.125, 31.25, 97., 97.],
        Rect::new(-10, -10, 180, 180),
        Rect::new(0, 0, 150, 150),
    )
}
#[test]
fn real_117_coarse_capture_phase_keeps_both_complete_tent_supports() {
    assert!(backdrop_sample_phase_supported(
        [-2355.8828125, 964.162109375, 4775., 2415.],
        [-1182.8828125, 964.162109375, 2429., 1242.],
        Rect::new(-2355, -1395, 4774, 4774),
        Rect::new(-1797, -837, 3658, 3658),
        18.39398384094238 * 64.,
    ));
}
#[test]
fn exact_binary32_phase_bits_do_not_round_or_scale_authored_origins() {
    for (origin, bits) in [
        (0., 0),
        (-0., 0),
        (-17., 0),
        (0.5, 1),
        (1. / 512., 9),
        (1. / 1024., 10),
        (978.0810546875, 10),
        (-1178.44140625, 8),
        (1. / 65536., 16),
    ] {
        assert_eq!(backdrop_phase_fraction_bits(origin), Some(bits));
    }
    assert_eq!(
        backdrop_phase_fraction_bits(f64::from(f32::from_bits(1))),
        Some(149)
    );
    for origin in [0.1, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(backdrop_phase_fraction_bits(origin).is_none());
    }
}
#[test]
fn real_117_zoom32_phase_uses_a_stricter_1024_grid_domain() {
    let old: [f64; 4] = [-1178.44140625, 978.0810546875, 2421., 1216.];
    let new: [f64; 4] = [-592.44140625, 978.0810546875, 1249., 630.];
    assert_ne!((old[1] * 512.).fract(), 0.);
    assert_eq!((old[1] * 1024.).fract(), 0.);
    assert!(backdrop_sample_phase_supported(
        old,
        new,
        Rect::new(-1178, -218, 2420, 2420),
        Rect::new(-920, 40, 1904, 1904),
        18.39398384094238 * 32.
    ));
}
#[test]
fn finer_grids_tighten_global_taps_clamps_and_source_local_ranges() {
    for bits in [10, 11, 12, 16] {
        let limit = f64::from(1_u32 << (24 - bits));
        let fraction = 1. / f64::from(1_u32 << bits);
        let origin = limit - 18. + fraction;
        let a = Rect::new(limit as i32 - 30, 0, 20, 32);
        let b = Rect::new(limit as i32 - 29, 0, 19, 32);
        assert!(backdrop_sample_phase_supported(
            [origin, 0., 10., 16.],
            [origin + 1., 0., 9., 16.],
            a,
            b,
            4.25
        ));
        assert!(!backdrop_sample_phase_supported(
            [origin, 0., 10., 16.],
            [origin + 1., 0., 9., 16.],
            a,
            b,
            5.
        ));
        let negative = -limit + 7. + fraction;
        let a = Rect::new(-limit as i32 + 1, 0, 20, 32);
        let b = Rect::new(-limit as i32 + 2, 0, 19, 32);
        assert!(backdrop_sample_phase_supported(
            [negative, 0., 10., 16.],
            [negative + 1., 0., 9., 16.],
            a,
            b,
            4.25
        ));
        assert!(!backdrop_sample_phase_supported(
            [negative, 0., 10., 16.],
            [negative + 1., 0., 9., 16.],
            a,
            b,
            5.
        ));
        let source = Rect::new(-limit as i32, 0, 32, 32);
        assert!(
            !backdrop_sample_phase_supported(
                [fraction, 0., 16., 16.],
                [fraction + 1., 0., 15., 16.],
                source,
                b,
                3.25
            ),
            "an exact global origin does not prove a distant source subtraction"
        );
    }
    assert!(!backdrop_sample_phase_supported(
        [1. / 2048., 0., 128., 64.],
        [31. + 1. / 2048., 0., 97., 64.],
        Rect::new(0, 0, 10000, 64),
        Rect::new(0, 0, 150, 64),
        3.25
    ));
    assert!(!backdrop_sample_phase_supported(
        [f64::from(f32::from_bits(1)), 0., 16., 16.],
        [f64::from(f32::from_bits(1)), 0., 16., 16.],
        Rect::new(0, 0, 32, 32),
        Rect::new(0, 0, 32, 32),
        1.
    ));
}
#[test]
fn finer_admitted_phases_preserve_literal_binary32_bilinear_addresses() {
    for bits in [10, 11, 12] {
        let fraction = 1. / f64::from(1_u32 << bits);
        for origin in [-127, -31, 0, 64, 1024] {
            let old = f64::from(origin) + fraction;
            let new = old + 31.;
            assert!(backdrop_sample_phase_supported(
                [old, old, 128., 128.],
                [new, new, 97., 97.],
                Rect::new(origin - 10, origin - 10, 180, 180),
                Rect::new(origin, origin, 150, 150),
                3.25
            ));
            for pixel in origin + 40..origin + 90 {
                let p = pixel as f32 + 0.5;
                let a = (p - old as f32) - 0.5;
                let b = (p - new as f32) - 0.5;
                assert_eq!((a - a.floor()).to_bits(), (b - b.floor()).to_bits());
                assert_eq!(
                    (a.floor() + old as f32 + 0.5).to_bits(),
                    (b.floor() + new as f32 + 0.5).to_bits()
                );
            }
            for pixel in 0..64 {
                let a = old as f32 + (pixel as f32 + 31.5);
                let b = new as f32 + (pixel as f32 + 0.5);
                assert_eq!(a.to_bits(), b.to_bits());
                let qa = (a - (origin - 10) as f32) - 0.5;
                let qb = (b - origin as f32) - 0.5;
                assert_eq!((qa - qa.floor()).to_bits(), (qb - qb.floor()).to_bits());
            }
        }
    }
}
#[test]
fn a_512_grid_alone_does_not_authorize_crossing_global_f32_exponents() {
    let raw = 65535.00390625_f64;
    let cropped = raw + 5.;
    assert_eq!((raw * 512.).fract(), 0.);
    assert_eq!((cropped * 512.).fract(), 0.);
    assert_eq!(f64::from(raw as f32), raw);
    assert_ne!(f64::from(cropped as f32), cropped);
    assert!(!backdrop_sample_phase_supported(
        [raw, 0., 64., 64.],
        [cropped, 0., 59., 64.],
        Rect::new(65530, 0, 100, 100),
        Rect::new(65540, 0, 90, 90),
        1.,
    ));
    let (old, mut new, a, b) = ordinary();
    new[0] = 31. + 1. / 1024.;
    assert!(!backdrop_sample_phase_supported(old, new, a, b, 4.25));
}
#[test]
fn complete_outer_taps_and_bilinear_neighbours_stay_inside_the_exact_grid_domain() {
    let a = Rect::new(32740, 0, 20, 64);
    let b = Rect::new(32741, 0, 19, 64);
    let old = [32750., 0., 10., 64.];
    let new = [32751., 0., 9., 64.];
    assert!(backdrop_sample_phase_supported(old, new, a, b, 4.25));
    // Outward loop-bound conversion at radius five reserves its next tap;
    // the right neighbour then reaches 2^15 and must reject.
    assert!(!backdrop_sample_phase_supported(old, new, a, b, 5.));
    assert!(!backdrop_sample_phase_supported(
        old,
        new,
        a,
        b,
        5.000000000000001
    ));
    assert!(backdrop_sample_phase_supported(
        [-32760., 0., 10., 64.],
        [-32759., 0., 9., 64.],
        Rect::new(-32760, 0, 20, 64),
        Rect::new(-32759, 0, 19, 64),
        4.25
    ));
    assert!(!backdrop_sample_phase_supported(
        [-32760., 0., 10., 64.],
        [-32759., 0., 9., 64.],
        Rect::new(-32760, 0, 20, 64),
        Rect::new(-32759, 0, 19, 64),
        5.
    ));
}
#[test]
fn source_dimensions_union_and_invalid_metadata_do_not_escape_the_phase_domain() {
    let (old, new, a, b) = ordinary();
    assert!(backdrop_sample_phase_supported(
        old,
        new,
        Rect::new(0, 0, 8192, 64),
        b,
        4.25
    ));
    assert!(!backdrop_sample_phase_supported(
        old,
        new,
        Rect::new(0, 0, 8193, 64),
        b,
        4.25
    ));
    assert!(!backdrop_sample_phase_supported(
        [0., 0., 8193., 64.],
        new,
        a,
        b,
        4.25
    ));
    assert!(!backdrop_sample_phase_supported(
        old,
        new,
        Rect::new(-16000, 0, 8192, 64),
        Rect::new(16000, 0, 8192, 64),
        4.25
    ));
    assert!(
        !backdrop_sample_phase_supported(
            old,
            new,
            Rect::new(-1_000_000, 0, 180, 180),
            Rect::new(-999969, 0, 150, 150),
            4.25
        ),
        "small source span does not bound a distant capture's local q"
    );
    for radius in [f64::NAN, f64::INFINITY, -1.] {
        assert!(!backdrop_sample_phase_supported(old, new, a, b, radius));
    }
    let mut invalid = new;
    invalid[2] = 63.5;
    assert!(!backdrop_sample_phase_supported(old, invalid, a, b, 4.25));
}
#[test]
fn fine_rotated_phase_changes_the_same_global_bilinear_weight_after_integer_crop() {
    let old = -9.189306259155273_f32;
    let new = 26.810693740844727_f32;
    let q_old = (47.5_f32 - old) - 0.5;
    let q_new = (47.5_f32 - new) - 0.5;
    assert_ne!(
        (q_old - q_old.floor()).to_bits(),
        (q_new - q_new.floor()).to_bits()
    );
    assert!(!backdrop_sample_phase_supported(
        [f64::from(old), 11.749897003173828, 190., 158.],
        [f64::from(new), 18.749897003173828, 105., 98.],
        Rect::new(-32, -32, 232, 209),
        Rect::new(15, 7, 128, 121),
        15.640625,
    ));
}
#[test]
fn admitted_coarse_phases_preserve_capture_and_expand_addressing() {
    for origin in [-16000, -127, 0, 1024, 16000] {
        for fraction in [0., 1. / 512., 0.1171875, 0.162109375, 0.5] {
            let old = f64::from(origin) + fraction;
            let new = old + 31.;
            assert!(backdrop_sample_phase_supported(
                [old, old, 128., 128.],
                [new, new, 97., 97.],
                Rect::new(origin - 10, origin - 10, 180, 180),
                Rect::new(origin, origin, 150, 150),
                3.25
            ));
            for pixel in origin + 40..origin + 90 {
                let p = pixel as f32 + 0.5;
                let a = (p - old as f32) - 0.5;
                let b = (p - new as f32) - 0.5;
                assert_eq!((a - a.floor()).to_bits(), (b - b.floor()).to_bits());
                assert_eq!(
                    (a.floor() + old as f32 + 0.5).to_bits(),
                    (b.floor() + new as f32 + 0.5).to_bits()
                );
            }
            for pixel in 0..64 {
                let a = old as f32 + (pixel as f32 + 31.5);
                let b = new as f32 + (pixel as f32 + 0.5);
                assert_eq!(a.to_bits(), b.to_bits());
                let qa = (a - (origin - 10) as f32) - 0.5;
                let qb = (b - origin as f32) - 0.5;
                assert_eq!((qa - qa.floor()).to_bits(), (qb - qb.floor()).to_bits());
            }
        }
    }
}
