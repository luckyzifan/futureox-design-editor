use super::{Pixel, shade};

#[test]
fn folded_glass_shader_addresses_reproduce_dense_field_words() {
    use super::*;
    let shape = GlassShape {
        size: [135., 89.],
        radius: 8.,
        radii: None,
    };
    let basis = Rect::new(-250, -190, 530, 390);
    let glass: GlassParameters = serde_json::from_value(serde_json::json!({
            "depth":5., "bevelSize":2., "refraction":0.9, "dispersion":1., "lightAngle":11., "lightIntensity":0.8
        })).unwrap();
    for matrix in [
        Transform([1., 0., 0., 1., -32.375, 2.125]),
        Transform([-0.75, 0., 0., 1.5, 84.5, -21.]),
        Transform([1., 0., 0., -1., -3., 68.]),
    ] {
        for sample in [None, Some(0), Some(1), Some(2), Some(3)] {
            for region in [Rect::new(-20, -10, 104, 71), Rect::new(6, 8, 37, 29)] {
                let p = GlassFieldProgram::new(basis, region, shape, matrix, glass.clone(), sample)
                    .unwrap()
                    .unwrap();
                let field = p.field().unwrap();
                let [ax, ay] = p.axes;
                let address = |i: u32, a: AxisFold| {
                    if i < a.start {
                        i
                    } else if i < a.split {
                        a.start
                    } else if i < a.end {
                        a.start + 1
                    } else {
                        i - a.removed
                    }
                };
                let dense =
                    field_region_with_raster(basis, region, shape, matrix, &glass, sample, false)
                        .unwrap();
                for y in 0..region.h {
                    for x in 0..region.w {
                        let slot = ((region.w - ax.removed) * address(y, ay) + address(x, ax))
                            as usize
                            * 4;
                        let original = (y * region.w + x) as usize * 4;
                        for c in 0..4 {
                            assert_eq!(field[slot + c].to_bits(), dense[original + c].to_bits());
                        }
                    }
                }
            }
        }
    }
    assert!(
        GlassFieldProgram::new(
            basis,
            basis,
            shape,
            Transform([1., 0.1, 0., 1., 0., 0.]),
            glass,
            None
        )
        .unwrap()
        .is_none()
    );
}

#[test]
fn sketch_glass_does_not_use_the_figma_axis_fold() {
    use super::*;
    let shape = GlassShape {
        size: [300., 100.],
        radius: 24.,
        radii: None,
    };
    let basis = Rect::new(0, 0, 300, 100);
    let sketch: GlassParameters = serde_json::from_value(serde_json::json!({
        "depth": 10., "refraction": 0.85, "dispersion": 0.15,
        "lightAngle": 45., "lightIntensity": 0.5, "material": "clear"
    }))
    .unwrap();
    let matrix = Transform::default();
    assert!(
        GlassFieldProgram::new(basis, basis, shape, matrix, sketch.clone(), None)
            .unwrap()
            .is_none(),
        "Sketch radial glass must not fold its varying straight-edge rays"
    );
    let mut figma = sketch;
    figma.material = None;
    assert!(
        GlassFieldProgram::new(basis, basis, shape, matrix, figma, None)
            .unwrap()
            .is_some(),
        "Figma glass keeps the axis-fold optimization"
    );
}

#[test]
fn constant_interior_is_bit_exact_for_every_proved_pixel_and_sample() {
    use super::*;
    let shape = GlassShape {
        size: [120., 96.],
        radius: 7.,
        radii: None,
    };
    let mut glass:GlassParameters=serde_json::from_value(serde_json::json!({"depth":3.,"bevelSize":2.,"refraction":0.5,"dispersion":0.3,"lightAngle":225.,"lightIntensity":0.5})).unwrap();
    let mut proved = 0;
    for sx in [0.6, 1., 1.2, -1.2] {
        for tx in [-20.375, 0.125, 51.75] {
            for sample in [None, Some(0), Some(1), Some(2), Some(3)] {
                let matrix = Transform([sx, 0., 0., 1.2, tx, -13.375]);
                let basis = Rect::new(-200, -100, 512, 512);
                let geometry =
                    Geometry::with_raster(basis, shape, matrix, &glass, sample, false).unwrap();
                let plan = field_interior(basis, basis, shape, matrix, &glass, sample, false)
                    .unwrap()
                    .unwrap();
                for y in plan.interior.y..plan.interior.bottom() {
                    for x in plan.interior.x..plan.interior.right() {
                        assert_eq!(
                            plan.value.map(f32::to_bits),
                            geometry.at_impl(x, y, &glass, false).map(f32::to_bits)
                        );
                        proved += 1;
                    }
                }
            }
        }
    }
    assert!(proved > 100000);
    glass.light_intensity = -0.;
    let basis = Rect::new(-100, -100, 300, 300);
    let plan = field_interior(
        basis,
        basis,
        shape,
        Transform::default(),
        &glass,
        None,
        false,
    )
    .unwrap()
    .unwrap();
    assert_eq!(plan.value[2].to_bits(), (-0_f32).to_bits());
    for matrix in [
        Transform([1., 0.1, 0., 1., 0., 0.]),
        Transform([-0.71, 0.71, 0.71, 0.71, 46.25, -17.375]),
    ] {
        for sample in 0..4 {
            let plan = field_interior(basis, basis, shape, matrix, &glass, Some(sample), false)
                .unwrap()
                .unwrap();
            let g = Geometry::new(basis, shape, matrix, &glass, Some(sample)).unwrap();
            for y in plan.interior.y..plan.interior.bottom() {
                for x in plan.interior.x..plan.interior.right() {
                    assert_eq!(
                        plan.value.map(f32::to_bits),
                        g.at_impl(x, y, &glass, false).map(f32::to_bits)
                    );
                }
            }
        }
    }
}

#[test]
fn optical_interior_shortcut_matches_full_arithmetic_including_zero_signs() {
    use super::*;
    let rect = Rect {
        x: -80,
        y: -70,
        w: 180,
        h: 160,
    };
    let shape = GlassShape {
        size: [140., 120.],
        radius: 8.,
        radii: None,
    };
    let glass: GlassParameters = serde_json::from_value(serde_json::json!({
        "depth":8.,"refraction":0.5,"dispersion":0.3,"lightAngle":225.,"lightIntensity":0.5
    }))
    .unwrap();
    let mut signed = glass.clone();
    signed.light_intensity = -0.;
    let g = Geometry::with_raster(
        rect,
        shape,
        Transform([1., 0., 0., 1., -60.125, -50.375]),
        &signed,
        None,
        false,
    )
    .unwrap();
    assert_eq!(
        g.at_impl(10, 10, &signed, true).map(f32::to_bits),
        g.at_impl(10, 10, &signed, false).map(f32::to_bits)
    );
    for m in [
        Transform([1., 0., 0., 1., -60.125, -50.375]),
        Transform([-1., 0.125, 0.25, -0.95, 70.25, 60.125]),
    ] {
        for software in [false, true] {
            for sample in [None, Some(0), Some(1), Some(2), Some(3)] {
                let g = Geometry::with_raster(rect, shape, m, &glass, sample, software).unwrap();
                for y in rect.y..rect.y + rect.h as i32 {
                    for x in rect.x..rect.x + rect.w as i32 {
                        assert_eq!(
                            g.at_impl(x, y, &glass, true).map(f32::to_bits),
                            g.at_impl(x, y, &glass, false).map(f32::to_bits)
                        );
                    }
                }
            }
        }
    }
}
#[test]
fn cropped_fields_preserve_every_bit_of_the_original_sampling_domain() {
    use super::*;
    let basis = Rect {
        x: -37,
        y: 19,
        w: 83,
        h: 71,
    };
    let crop = Rect {
        x: -21,
        y: 28,
        w: 27,
        h: 39,
    };
    let shape = GlassShape {
        size: [58., 47.],
        radius: 6.,
        radii: None,
    };
    let glass: GlassParameters = serde_json::from_value(serde_json::json!({
        "depth":12.,"refraction":1.2,"dispersion":0.3,"lightAngle":37.,"lightIntensity":0.6,
        "bevelSize":4.
    }))
    .unwrap();
    for software in [false, true] {
        for sample in [None, Some(0), Some(1), Some(2), Some(3)] {
            let m = Transform([1.2, 0.125, -0.25, 0.95, -30.375, 24.125]);
            let all = field_with_raster(basis, shape, m, &glass, sample, software).unwrap();
            let part =
                field_region_with_raster(basis, crop, shape, m, &glass, sample, software).unwrap();
            for y in 0..crop.h as usize {
                for x in 0..crop.w as usize {
                    for c in 0..4 {
                        let old = (((y + (crop.y - basis.y) as usize) * basis.w as usize)
                            + x
                            + (crop.x - basis.x) as usize)
                            * 4
                            + c;
                        assert_eq!(
                            all[old].to_bits(),
                            part[(y * crop.w as usize + x) * 4 + c].to_bits()
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn captured_spectrum_matches_every_independent_q4_dawn_mean() {
    let oracle: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../testing/fixtures/design/spectral-q4-natural-vectors.json"
    ))
    .unwrap();
    let inputs = oracle["inputBits"].as_array().unwrap();
    let means = oracle["expectedMeanBits"].as_array().unwrap();
    assert_eq!(inputs.len(), 4081);
    assert_eq!(means.len(), inputs.len());
    for (q, (input, expected)) in inputs.iter().zip(means).enumerate() {
        let input = f32::from_bits(input.as_u64().unwrap() as u32);
        assert_eq!(
            input.to_bits(),
            crate::figma_sampling::normalize_q4(q as u32).to_bits()
        );
        let result = shade([0.; 4], 0.2, true, |_| Pixel([input, input, input, 1.]));
        let expected = expected.as_u64().unwrap() as u32;
        assert_eq!(
            result.0.map(f32::to_bits),
            [expected, expected, expected, 1_f32.to_bits()]
        );
    }
}

#[test]
fn issue_2638_liquid_glass_transparent_png_preserves_specular_highlights() {
    // Specular highlight on fully transparent pixel must lift alpha while keeping
    // fully opaque pixels bit-identical.
    let on_transparent = super::illuminate(Pixel([0., 0., 0., 0.]), 0.5);
    assert!(
        on_transparent.0[3] > 0.49 && on_transparent.0[0] > 0.49,
        "transparent pixel specular highlight must lift alpha: {on_transparent:?}"
    );
    let on_opaque = super::illuminate(Pixel([0.2, 0.3, 0.4, 1.0]), 0.5);
    assert_eq!(on_opaque.0[3], 1.0);

    let doc_json = serde_json::json!({
            "schemaVersion": 25,
            "id": "glass-transparent-2638",
            "name": "glass-transparent-2638",
            "pages": [{ "id": "p", "name": "p", "children": ["g"], "background": "#ffffff" }],
            "nodes": {
                "g": {
                    "id": "g",
                    "kind": "rectangle",
                    "width": 120.0,
                    "height": 120.0,
                    "radii": [24.0, 24.0, 24.0, 24.0],
                    "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 20.0],
                    "fills": [{ "kind": "solid", "color": "#ffffff", "opacity": 1.0, "visible": false }],
                    "effects": [{
                        "kind": "glass",
                        "visible": true,
                        "color": "#ffffff",
                        "radius": 4.0,
                        "glass": {
                            "depth": 20.0,
                            "refraction": 0.8,
                            "dispersion": 0.2,
                            "lightAngle": 45.0,
                            "lightIntensity": 0.9,
                            "bevelSize": 16.0
                        }
                    }]
                }
            }
        })
        .to_string();
    let mut engine = crate::Engine::new();
    engine.load_document(&doc_json).unwrap();
    let opts: crate::RenderOptions = serde_json::from_value(serde_json::json!({
        "pageId": "p",
        "width": 160,
        "height": 160,
        "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
        "transparent": true,
        "grid": false,
        "rasterProfile": "analytic"
    }))
    .unwrap();
    let png = engine.render_png(&opts).unwrap();
    let decoded = image::load_from_memory(&png).unwrap().into_rgba8();
    let nonzero_alpha_pixels = decoded.pixels().filter(|p| p.0[3] > 0).count();
    assert!(
        nonzero_alpha_pixels > 50,
        "transparent PNG liquid glass must preserve bevel specular highlights, got {nonzero_alpha_pixels} visible pixels"
    );
}

#[test]
fn styled_corners_route_to_contour_optics_mixed_radii_stay_smooth_and_mirrored_light_preserves_direction()
 {
    use super::*;
    // 1. corner_style and corner_styles must bypass analytic rounded-rect GlassShape.
    let styled: Node = serde_json::from_value(serde_json::json!({
        "id": "g1", "kind": "rectangle", "width": 100., "height": 100.,
        "radii": [30., 30., 30., 30.], "cornerStyle": "inside-square"
    }))
    .unwrap();
    assert!(GlassShape::from_node(&styled).is_none());
    let per_corner: Node = serde_json::from_value(serde_json::json!({
        "id": "g2", "kind": "rectangle", "width": 100., "height": 100.,
        "radii": [30., 30., 30., 30.], "cornerStyles": [null, "angled", null, null]
    }))
    .unwrap();
    assert!(GlassShape::from_node(&per_corner).is_none());

    // 2. Mixed radii [60, 0, 0, 0] on 100x60 must have no midline discontinuity at x=49..50.
    let mixed: Node = serde_json::from_value(serde_json::json!({
        "id": "m", "kind": "rectangle", "width": 100., "height": 60.,
        "radii": [60., 0., 0., 0.]
    }))
    .unwrap();
    let shape = GlassShape::from_node(&mixed).expect("mixed rounded shape");
    let glass: GlassParameters = serde_json::from_value(serde_json::json!({
        "depth": 8., "bevelSize": 4., "refraction": 0.5, "dispersion": 0.3,
        "lightAngle": 45., "lightIntensity": 0.8
    }))
    .unwrap();
    let rect = Rect::new(0, 0, 100, 60);
    let g = Geometry::new(rect, shape, Transform::default(), &glass, None).unwrap();
    let left = g.at(49, 8, &glass);
    let right = g.at(50, 8, &glass);
    assert!(
        (left[0] - right[0]).abs() < 0.75
            && (left[1] - right[1]).abs() < 0.75
            && (left[2] - right[2]).abs() < 0.12,
        "midline discontinuity across x=49..50: left={left:?} right={right:?}"
    );

    // 3. Horizontally mirrored glass (scaleX = -1) must keep specular highlight at screen top-right.
    let sq = GlassShape {
        size: [100., 100.],
        radius: 20.,
        radii: None,
    };
    let rect_sq = Rect::new(0, 0, 100, 100);
    let normal_g = Geometry::new(rect_sq, sq, Transform::default(), &glass, None).unwrap();
    let mirrored_g = Geometry::new(
        rect_sq,
        sq,
        Transform([-1., 0., 0., 1., 100., 0.]),
        &glass,
        None,
    )
    .unwrap();
    // Compare screen top-right (93, 6) vs screen bottom-right (93, 93) light channel.
    let normal_tr = normal_g.at(93, 6, &glass)[2];
    let normal_br = normal_g.at(93, 93, &glass)[2];
    let mirror_tr = mirrored_g.at(93, 6, &glass)[2];
    let mirror_br = mirrored_g.at(93, 93, &glass)[2];
    assert!(
        (mirror_tr - normal_tr).abs() < 1e-4 && (mirror_br - normal_br).abs() < 1e-4,
        "mirrored light flipped: normal=(TR:{normal_tr}, BR:{normal_br}) mirror=(TR:{mirror_tr}, BR:{mirror_br})"
    );
}
