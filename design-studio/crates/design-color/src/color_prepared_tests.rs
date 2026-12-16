use super::*;
fn legacy_from_working(settings: &ColorSettings, rgb: [f64; 3], space: ColorSpace) -> [f64; 3] {
    if space == ColorSpace::LinearSrgb {
        return rgb;
    }
    if space == ColorSpace::Srgb {
        return rgb.map(srgb_encode);
    }
    let mut xyz = mul(SRGB, rgb);
    if d50(space) {
        xyz = mul(inverse(D50_TO_D65), xyz);
    }
    let mut v = mul(inverse(matrix(space)), xyz);
    if space == ColorSpace::Pq {
        v = v.map(|c| c * settings.reference_white_nits / 10000.);
    }
    if space == ColorSpace::Hlg {
        v = v.map(|c| c * settings.reference_white_nits / settings.peak_luminance_nits);
        let y = mul(REC2020, v)[1].max(0.);
        let gamma = 1.2 + 0.42 * (settings.peak_luminance_nits / 1000.).log10();
        let gain = if y > 0. { y.powf(1. / gamma - 1.) } else { 0. };
        v = v.map(|c| c * gain);
    }
    v.map(|c| encode(c, space))
}

fn legacy_output(settings: &ColorSettings, p: Pixel, out: ColorOutput) -> [f32; 4] {
    let mut rgb = p.rgb().map(f64::from);
    // Reinhard et al. (2002), equation 4, global white-point operator.
    // https://www-old.cs.utah.edu/docs/techreports/2002/pdf/UUCS-02-001.pdf
    // No automatic exposure or local dodging/burning is implied here.
    if out.tone_map == ToneMap::Reinhard {
        let y = mul(SRGB, rgb)[1].max(0.);
        let white = settings.peak_luminance_nits / settings.reference_white_nits;
        let gain = (1. + y / (white * white)) / (1. + y);
        rgb = rgb.map(|c| c * gain);
    }
    let mut v = legacy_from_working(settings, rgb, out.space);
    if out.tone_map != ToneMap::None {
        v = v.map(|c| c.clamp(0., 1.));
    }
    [v[0] as f32, v[1] as f32, v[2] as f32, p.0[3].clamp(0., 1.)]
}
#[test]
fn prepared_output_matches_original_word_for_word() {
    let spaces = [
        ColorSpace::Srgb,
        ColorSpace::LinearSrgb,
        ColorSpace::DisplayP3,
        ColorSpace::LinearP3,
        ColorSpace::Rec2020,
        ColorSpace::LinearRec2020,
        ColorSpace::A98,
        ColorSpace::ProPhoto,
        ColorSpace::XyzD50,
        ColorSpace::XyzD65,
    ];
    let values = [-2., -0.25, -0.0, 0., 0.0031308, 0.04045, 0.125, 0.5, 1., 2.];
    for settings in [
        ColorSettings::default(),
        ColorSettings {
            document_space: ColorSpace::DisplayP3,
            reference_white_nits: 100.,
            peak_luminance_nits: 400.,
            ..Default::default()
        },
    ] {
        for space in spaces {
            let transform = settings.prepare_from_working(space);
            for &r in &values {
                for &g in &values {
                    for &b in &values {
                        let rgb = [r, g, b];
                        assert_eq!(
                            transform.apply(rgb).map(f64::to_bits),
                            legacy_from_working(&settings, rgb, space).map(f64::to_bits)
                        );
                        for tone_map in [ToneMap::Clip, ToneMap::None, ToneMap::Reinhard] {
                            let output = ColorOutput { space, tone_map };
                            let prepared = settings.prepare_output(output);
                            for alpha in [0., 1e-11, 0.125, 0.7, 1.] {
                                let pixel = Pixel::rgba(r as f32, g as f32, b as f32, alpha);
                                assert_eq!(
                                    prepared.apply(pixel).map(f32::to_bits),
                                    legacy_output(&settings, pixel, output).map(f32::to_bits)
                                );
                            }
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn encoded_p3_composites_before_converting_to_the_output_space() {
    let settings = ColorSettings {
        document_space: ColorSpace::DisplayP3,
        compositing_space: Some(ColorSpace::DisplayP3),
        ..Default::default()
    };
    let white = settings.parse("color(display-p3 1 1 1)", 1.).unwrap();
    let shadow = settings.parse("color(display-p3 0 0 0 / .35)", 1.).unwrap();
    let shaded = Pixel(std::array::from_fn(|i| {
        shadow.0[i] + white.0[i] * (1. - shadow.0[3])
    }));
    let srgb = settings.output(
        shaded,
        ColorOutput {
            space: ColorSpace::Srgb,
            tone_map: ToneMap::Clip,
        },
    );
    assert_eq!(srgb.map(|v| (v * 255.).round() as u8), [166, 166, 166, 255]);

    let p3 = [1.5, -0.25, 0.25];
    let linear = ColorSettings::default().to_working(p3, ColorSpace::DisplayP3);
    assert_eq!(settings.from_working(p3, ColorSpace::DisplayP3), p3);
    assert_eq!(settings.from_working(p3, ColorSpace::LinearSrgb), linear);
}

#[test]
fn prepared_to_working_matches_original_word_for_word() {
    let spaces = [
        ColorSpace::Srgb,
        ColorSpace::LinearSrgb,
        ColorSpace::DisplayP3,
        ColorSpace::LinearP3,
        ColorSpace::Rec2020,
        ColorSpace::LinearRec2020,
        ColorSpace::Pq,
        ColorSpace::Hlg,
        ColorSpace::A98,
        ColorSpace::ProPhoto,
        ColorSpace::XyzD50,
        ColorSpace::XyzD65,
    ];
    let settings_list = [
        ColorSettings::default(),
        ColorSettings {
            document_space: ColorSpace::DisplayP3,
            compositing_space: Some(ColorSpace::DisplayP3),
            ..Default::default()
        },
        ColorSettings {
            reference_white_nits: 100.,
            peak_luminance_nits: 400.,
            ..Default::default()
        },
    ];
    let values = [-2., -0.25, -0.0, 0., 0.0031308, 0.04045, 0.125, 0.5, 1., 2.];
    for settings in settings_list {
        for space in spaces {
            let transform = settings.prepare_to_working(space);
            for &r in &values {
                for &g in &values {
                    for &b in &values {
                        let rgb = [r, g, b];
                        assert_eq!(
                            transform.apply(rgb).map(f64::to_bits),
                            settings.to_working(rgb, space).map(f64::to_bits)
                        );
                        assert_eq!(
                            transform.apply_linear_srgb(rgb).map(f64::to_bits),
                            settings.linear_srgb_to_working(rgb).map(f64::to_bits)
                        );
                    }
                }
            }
        }
    }
}
