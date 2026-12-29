use super::*;
use serde_json::json;

#[test]
fn sdr_glass_materializes_refraction_and_light_before_integer_source_over() {
    let mut backdrop = Surface::new(Rect::new(0, 0, 5, 5)).unwrap();
    backdrop.pixels.fill(Pixel::rgba(0.2, 0.4, 0.6, 0.5));
    let mut mask = Surface::new(backdrop.rect).unwrap();
    for y in 0..5 {
        for x in 1..4 {
            mask.pixels[y * 5 + x] = Pixel([1.; 4]);
        }
    }
    // At (1,2): distance=1, gradient=(2,0), factor=3/4, highlight=3/16.
    // Refraction materializes [26,51,76,128], light is white alpha=48.
    // Integer source-over is round((dst*207 + 48*255)/255).
    let actual = effects::glass_unmasked(
        &backdrop,
        &mask,
        crate::material::GlassMaterial {
            scale: 1.,
            depth: 4.,
            refraction: 0.,
            light: 1.,
            dispersion: 0.,
            direction: [0., 0.],
            splay: 0.,
            modern: false,
            sketch: false,
            center: [f32::NAN; 2],
            device_scale: 1.,
        },
        true,
    )
    .unwrap();
    assert_eq!(
        actual
            .at(1, 2)
            .0
            .map(|v| (v * 255.).round_ties_even() as u8),
        [69, 89, 110, 152]
    );
}

#[test]
fn sdr_image_interpolation_keeps_half_bytes_in_byte_space_until_opacity() {
    let mut image = Surface::new(Rect::new(0, 0, 1, 2)).unwrap();
    image.pixels[0] = Pixel([1., 0., 0., 1.]);
    image.pixels[1] = Pixel([0., 0., 80. / 255., 80. / 255.]);
    // Blue = 80 * 0.075 * 0.75 = 4.5, ties-to-even -> 4.
    assert_eq!(
        image
            .sample_rgba8_index(0., 0.075, 0.75)
            .0
            .map(|v| (v * 255.).round_ties_even() as u8),
        [177, 0, 4, 181]
    );
}

#[test]
fn byte_multiply_and_screen_match_independent_straight_color_equations() {
    for da in [1_u32, 17, 63, 128, 191, 254, 255] {
        for sa in [1_u32, 17, 63, 128, 191, 254, 255] {
            for db in [0, da / 3, da / 2, da] {
                for sb in [0, sa / 3, sa / 2, sa] {
                    for opacity in [0_f32, 0.125, 0.5, 0.75, 1.] {
                        for mode in ["normal", "multiply", "screen"] {
                            let dst = Pixel([db as f32 / 255.; 4]);
                            let dst = Pixel([dst.0[0], dst.0[0], dst.0[0], da as f32 / 255.]);
                            let src = Pixel([
                                sb as f32 / 255.,
                                sb as f32 / 255.,
                                sb as f32 / 255.,
                                sa as f32 / 255.,
                            ]);
                            let weight = f64::from((opacity * 65535.).round_ties_even()) / 65535.;
                            let a = f64::from(sa) / 255. * weight;
                            let b = f64::from(da) / 255.;
                            let cs = f64::from(sb) / f64::from(sa);
                            let cb = f64::from(db) / f64::from(da);
                            let mixed = match mode {
                                "multiply" => cs * cb,
                                "screen" => cb + cs - cb * cs,
                                _ => cs,
                            };
                            let channel = (1. - a) * b * cb + (1. - b) * a * cs + a * b * mixed;
                            let alpha = a + b * (1. - a);
                            let actual = dst
                                .over_rgba8_blend(src, opacity, mode)
                                .0
                                .map(|v| (v * 255.).round_ties_even() as u32);
                            assert_eq!(
                                actual,
                                [
                                    (channel * 255.).round() as u32,
                                    (channel * 255.).round() as u32,
                                    (channel * 255.).round() as u32,
                                    (alpha * 255.).round() as u32
                                ]
                            );
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn subpixel_tiles_preserve_a_single_sampling_grid_across_the_seam() {
    let mut engine = Engine::new();
    engine.load_document(&json!({"schemaVersion":4,"id":"d","name":"Subpixel seam",
        "pages":[{"id":"p","name":"p","children":["bg","a"],"background":"#ffffff"}],
        "nodes":{
            "bg":{"id":"bg","kind":"rectangle","width":1030,"height":48,"fills":[{"kind":"linear","color":"#000000","angle":17,"stops":[{"offset":0,"color":"#b56b90"},{"offset":1,"color":"#426c9b"}]}]},
            "a":{"id":"a","kind":"ellipse","width":53.25,"height":31.5,"transform":[1,0.125,0.25,1,490.375,6.125],"opacity":0.5,"blend":"screen","fills":[{"kind":"solid","color":"#75a1dd"}],"effects":[{"kind":"blur","radius":2.25,"color":"#000000"}]}
        }}).to_string()).unwrap();
    let opts: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":1025,"height":40,"rasterProfile":"figmaSubpixel","transparent":true,"view":{"x":0.125,"y":0.375,"zoom":1}})).unwrap();
    let actual = engine.render(&opts).unwrap();
    let viewport = Rect::new(0, 0, 1025, 40);
    let surfaces = engine.render_surfaces_at(&opts, true, viewport, 0).unwrap();
    let planes: Vec<_> = surfaces.iter().map(|s| s.rgba8(viewport)).collect();
    let expected =
        crate::fidelity::resolve_sample_planes([&planes[0], &planes[1], &planes[2], &planes[3]]);
    assert_eq!(actual, expected);
}

#[test]
fn buffer_ownership_counts_bytes_once_and_rejects_copies_before_allocation() {
    let budget = Budget::new(64);
    let surface = Arc::new(Surface::new_in(Rect::new(0, 0, 2, 1), &budget).unwrap());
    let shared = surface.clone();
    assert_eq!(budget.usage().live_bytes, 32);
    let copied = surface.try_clone().unwrap();
    assert_eq!(budget.usage().live_bytes, 64);
    assert!(surface.try_clone().is_err());
    assert_eq!(budget.usage().live_bytes, 64);
    assert_eq!(budget.usage().allocated_surface_pixels, 4);
    drop(copied);
    drop(surface);
    assert_eq!(budget.usage().live_bytes, 32);
    drop(shared);
    assert_eq!(budget.usage().live_bytes, 0);
}

#[test]
fn mixed_buffer_units_and_overflow_cannot_bypass_the_budget() {
    let budget = Budget::new(68);
    let pixels = Surface::new_in(Rect::new(0, 0, 2, 2), &budget).unwrap();
    let mask = pixels.reserve_scratch::<f32>(1).unwrap();
    assert_eq!(budget.usage().live_bytes, 68);
    assert!(pixels.reserve_scratch::<f32>(1).is_err());
    assert!(pixels.reserve_scratch::<Pixel>(usize::MAX).is_err());
    assert_eq!(budget.usage().live_bytes, 68);
    drop(mask);
    drop(pixels);
    assert_eq!(budget.usage().live_bytes, 0);
    assert_eq!(budget.usage().peak_bytes, 68);
}

#[test]
fn blur_and_morphology_reject_scratch_exhaustion_without_leaking_reservations() {
    for filter in [
        effects::BlurFilter::Gaussian(2.),
        effects::BlurFilter::IntegratedTent(2.),
        effects::BlurFilter::PortableTent(2.25),
        effects::BlurFilter::LinearTent(2.),
    ] {
        let budget = Budget::new(512);
        let source = Surface::new_in(Rect::new(0, 0, 4, 4), &budget).unwrap();
        assert!(filter.apply(&source).is_err());
        assert_eq!(budget.usage().live_bytes, 256);
        assert!(effects::morphology_alpha(&source, 2, true).is_err());
        assert_eq!(budget.usage().live_bytes, 256);
        drop(source);
        assert_eq!(budget.usage().live_bytes, 0);
    }
    // Two pixel copies fit; the prefix-moment scanline buffers do not.
    let budget = Budget::new(3 * 256);
    let source = Surface::new_in(Rect::new(0, 0, 4, 4), &budget).unwrap();
    assert!(effects::linear_tent_blur(&source, 2., false).is_err());
    assert_eq!(budget.usage().live_bytes, 256);
}

#[test]
fn glass_distance_fields_and_result_copy_share_the_same_budget() {
    let budget = Budget::new(768);
    let backdrop = Surface::new_in(Rect::new(0, 0, 4, 4), &budget).unwrap();
    let mask = backdrop.try_clone().unwrap();
    assert!(
        effects::glass_unmasked(
            &backdrop,
            &mask,
            crate::material::GlassMaterial {
                scale: 1.,
                depth: 4.,
                refraction: 1.,
                light: 1.,
                dispersion: 0.,
                direction: [0., 0.],
                splay: 0.,
                modern: false,
                sketch: false,
                center: [f32::NAN; 2],
                device_scale: 1.,
            },
            false
        )
        .is_err()
    );
    assert_eq!(budget.usage().peak_bytes, 768);
    assert_eq!(budget.usage().live_bytes, 512);
    drop(mask);
    drop(backdrop);
    assert_eq!(budget.usage().live_bytes, 0);
}

#[test]
fn render_failure_releases_all_planes_masks_and_effects_and_next_frame_is_unchanged() {
    let mut engine = Engine::new();
    engine.load_document(&json!({
        "schemaVersion":4,"id":"d","name":"Memory",
        "pages":[{"id":"p","name":"p","children":["g"],"background":"#ffffff"}],
        "nodes":{
            "g":{"id":"g","kind":"frame","width":24,"height":20,"clip":true,"opacity":0.8,"children":["m","a"]},
            "m":{"id":"m","kind":"ellipse","width":22,"height":18,"mask":true,"fills":[{"kind":"solid","color":"#ffffff","opacity":0.6}]},
            "a":{"id":"a","kind":"rectangle","width":20,"height":16,"fills":[{"kind":"solid","color":"#c070e0"}],"effects":[{"kind":"blur","radius":1.25,"color":"#000000","x":0,"y":0},{"kind":"shadow","radius":1,"x":1,"y":1,"color":"#000000"}]}
        }
    }).to_string()).unwrap();
    for synchronized in [false, true] {
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId":"p","width":24,"height":20,"transparent":true,
            "view":{"x":0,"y":0,"zoom":1},"rasterProfile":if synchronized {"figmaSubpixel"} else {"analytic"}
        })).unwrap();
        let viewport = Rect::new(0, 0, 24, 20);
        let generous = Budget::new(COMPOSITING_BYTES);
        let reference = engine
            .render_surfaces_with_budget(&options, synchronized, viewport, 0, generous.clone())
            .unwrap();
        let pixels: Vec<_> = reference.iter().map(|s| s.rgba8(viewport)).collect();
        let peak = generous.usage().peak_bytes;
        drop(reference);
        assert_eq!(generous.usage().live_bytes, 0);
        // Probe failures at different depths, including effect scratch, without
        // allocating hundreds of MB to exercise the production limit.
        for limit in [1, peak / 4, peak / 2, peak - 1] {
            let constrained = Budget::new(limit);
            assert!(
                engine
                    .render_surfaces_with_budget(
                        &options,
                        synchronized,
                        viewport,
                        0,
                        constrained.clone()
                    )
                    .is_err()
            );
            assert_eq!(constrained.usage().live_bytes, 0);
            assert!(constrained.usage().peak_bytes <= limit);
        }
        let repeated = engine
            .render_surfaces_with_budget(&options, synchronized, viewport, 0, generous.clone())
            .unwrap();
        assert_eq!(
            repeated
                .iter()
                .map(|s| s.rgba8(viewport))
                .collect::<Vec<_>>(),
            pixels
        );
        assert_eq!(engine.stats().peak_compositing_bytes, peak);
        drop(repeated);
        assert_eq!(generous.usage().live_bytes, 0);
    }
}

#[test]
fn bounded_backdrop_matches_full_domain_bits() {
    let mut engine = Engine::new();
    for (glass, fallback) in [(false, false), (true, false), (true, true)] {
        for nested in [0, 1, 2] {
            for rotation in [0_f64, 0.23] {
                let (sin, cos) = rotation.sin_cos();
                let effect = if glass {
                    json!({"kind":"glass","radius":3.7,"color":"#ffffff","glass":{"depth":8,"bevelSize":2,"refraction":0.7,"dispersion":0.8,"lightAngle":37,"lightIntensity":0.6}})
                } else {
                    json!({"kind":"background-blur","radius":3.7,"color":"#ffffff"})
                };
                let mut document = json!({"schemaVersion":5,"id":"d","name":"regions",
                "pages":[{"id":"p","name":"p","children":["a","b","c"],"background":"#234567"}],
                "nodes":{
                    "a":{"id":"a","kind":"rectangle","transform":[1,0,0,1,-15.3,-7.7],"width":39,"height":58,"fills":[{"kind":"solid","color":"#8765ab","opacity":0.5}]},
                    "b":{"id":"b","kind":"rectangle","transform":[cos,sin,-sin,cos,3.25,5.75],"width":49,"height":37,"opacity":0.7,"fills":[{"kind":"solid","color":"#b34789","opacity":0.125}],"effects":[effect.clone()]},
                    "c":{"id":"c","kind":if fallback {"ellipse"} else {"rectangle"},"radii":[3,3,3,3],"transform":[1,0,0,1,19.5,13.25],"width":43,"height":31,"effects":[effect]}
                }});
                if nested > 0 {
                    document["pages"][0]["children"] = json!(["g"]);
                    document["nodes"]["g"] = json!({"id":"g","kind":"frame","width":60,"height":44,"transform":[1,0,0,1,-2.25,1.75],"clip":true,"opacity":0.8,"blend":if nested == 1 {"pass-through"} else {"normal"},"children":["a","b","c"],"fills":[{"kind":"solid","color":"#13579b","opacity":0.25}]});
                }
                engine.load_document(&document.to_string()).unwrap();
                let options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":64,"height":48,"transparent":true,"rasterProfile":"analytic","view":{"zoom":1.3,"x":-3.25,"y":-7.75}})).unwrap();
                let viewport = Rect::new(0, 0, 64, 48);
                let full_budget = Budget::new(COMPOSITING_BYTES);
                let roi_budget = Budget::new(COMPOSITING_BYTES);
                let reference = engine
                    .render_surfaces_regions(
                        &options,
                        false,
                        viewport,
                        0,
                        full_budget.clone(),
                        false,
                    )
                    .unwrap();
                let actual = engine
                    .render_surfaces_regions(&options, false, viewport, 0, roi_budget.clone(), true)
                    .unwrap();
                if !fallback {
                    assert!(
                        roi_budget.usage().allocated_surface_pixels
                            < full_budget.usage().allocated_surface_pixels,
                        "ROI branch must reduce surface work: glass={glass} nested={nested} rotation={rotation} full={} roi={}",
                        full_budget.usage().allocated_surface_pixels,
                        roi_budget.usage().allocated_surface_pixels
                    );
                }
                save_bounded_oracle_fixture(
                    &format!(
                        "glass-{glass}-fallback-{fallback}-nested-{nested}-rotation-{rotation}"
                    ),
                    &document,
                    &options,
                    &actual[0].rgba8(viewport),
                );
                for y in 0..48 {
                    for x in 0..64 {
                        assert_eq!(
                            actual[0].at(x, y).0.map(f32::to_bits),
                            reference[0].at(x, y).0.map(f32::to_bits),
                            "glass={glass} fallback={fallback} nested={nested} rotation={rotation} ({x},{y})"
                        );
                    }
                }
            }
        }
    }
}

fn glass_32x(cx: i32, cy: i32) -> (Engine, RenderOptions) {
    let mut engine = Engine::new();
    engine.load_document(&json!({"schemaVersion":5,"id":"d","name":"Glass budget",
        "pages":[{"id":"p","name":"p","children":["a"],"background":"#ffffff"}],
        "nodes":{"a":{"id":"a","kind":"rectangle","transform":[1,0,0,1,70,80],"width":700,"height":570,
            "fills":[{"kind":"solid","color":"#8073dd","opacity":0.2}],
            "effects":[{"kind":"glass","radius":12,"color":"#172033","opacity":0.5,"amount":14,"glass":{"depth":8,"refraction":0.5,"dispersion":0.3,"lightAngle":45,"lightIntensity":0.5}}]}}
    }).to_string()).unwrap();
    let options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":640,"height":480,"transparent":false,"rasterProfile":"analytic","view":{"zoom":32,"x":320-cx*32,"y":240-cy*32}})).unwrap();
    (engine, options)
}

#[test]
fn bounded_glass_3200_percent_admission_and_crop() {
    for (cx, cy) in [(150, 140), (70, 100), (70, 80)] {
        let (mut engine, options) = glass_32x(cx, cy);
        let viewport = Rect::new(0, 0, 640, 480);
        let before = Budget::new(COMPOSITING_BYTES);
        let denied =
            engine.render_surfaces_regions(&options, false, viewport, 0, before.clone(), false);
        assert_eq!(
            denied.err().as_deref(),
            Some("Compositing memory budget exceeded")
        );
        assert_eq!(before.usage().live_bytes, 0);
        // The full Gaussian support and the output must fit together. A
        // second capture of the same expanded background exceeds this cap.
        let limit = 60 * 1024 * 1024;
        let after = Budget::new(limit);
        let actual = engine
            .render_surfaces_regions(&options, false, viewport, 0, after.clone(), true)
            .unwrap();
        assert_eq!(after.usage().rejections, 0);
        assert!(after.usage().peak_bytes <= limit);
        // Cover the lens interior, an edge and a corner on the same device lattice.
        for crop in [
            Rect::new(211, 151, 31, 29),
            Rect::new(310, 230, 31, 29),
            Rect::new(436, 362, 31, 29),
        ] {
            let budget = Budget::new(COMPOSITING_BYTES);
            let cropped = engine
                .render_surfaces_regions(&options, false, crop, 0, budget.clone(), true)
                .unwrap();
            for y in crop.y..crop.bottom() {
                for x in crop.x..crop.right() {
                    assert_eq!(
                        actual[0].at(x, y).0.map(f32::to_bits),
                        cropped[0].at(x, y).0.map(f32::to_bits),
                        "camera {cx},{cy}, pixel {x},{y}"
                    );
                }
            }
            drop(cropped);
            assert_eq!(budget.usage().live_bytes, 0);
            assert_eq!(budget.usage().rejections, 0);
        }
        drop(actual);
        assert_eq!(after.usage().live_bytes, 0);
    }
}

#[test]
fn bounded_planner_uses_boolean_render_children_and_skips_hidden_nodes() {
    let mut engine = Engine::new();
    engine.load_document(&json!({"schemaVersion":5,"id":"d","name":"Boolean regional admission",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["boolean","hidden","zero"]}],
        "nodes":{
            "boolean":{"id":"boolean","kind":"vector","width":48,"height":40,"booleanOperation":"union","children":["operand-a","operand-b"],"fills":[{"kind":"solid","color":"#8064d2"}]},
            "operand-a":{"id":"operand-a","kind":"rectangle","width":32,"height":32},
            "operand-b":{"id":"operand-b","kind":"rectangle","width":24,"height":24,"transform":[1,0,0,1,16,16]},
            "hidden":{"id":"hidden","kind":"rectangle","width":80,"height":80,"visible":false,"effects":[{"kind":"background-blur","radius":12,"color":"#ffffff"}]},
            "zero":{"id":"zero","kind":"rectangle","width":80,"height":80,"opacity":0,"effects":[{"kind":"background-blur","radius":12,"color":"#ffffff"}]}
        }}).to_string()).unwrap();
    assert!(
        !engine.doc.as_ref().unwrap().nodes["boolean"]
            .children
            .is_empty()
    );
    assert!(
        engine.doc.as_ref().unwrap().nodes["boolean"]
            .render_children()
            .is_empty()
    );
    let options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":48,"height":40,"rasterProfile":"analytic","view":{"zoom":1,"x":0,"y":0}})).unwrap();
    let viewport = Rect::new(0, 0, 48, 40);
    let full = engine
        .render_surfaces_regions(
            &options,
            false,
            viewport,
            0,
            Budget::new(COMPOSITING_BYTES),
            false,
        )
        .unwrap();
    let roi = engine
        .render_surfaces_regions(
            &options,
            false,
            viewport,
            0,
            Budget::new(COMPOSITING_BYTES),
            true,
        )
        .unwrap();
    assert_eq!(full[0].rgba8(viewport), roi[0].rgba8(viewport));
}

#[test]
fn bounded_glass_preserves_image_mip_and_gradient_coordinate_domains() {
    use base64::Engine as _;
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 64, 64);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        let pixels: Vec<u8> = (0..64 * 64)
            .flat_map(|i| {
                [
                    (i * 37 % 256) as u8,
                    (i * 71 % 256) as u8,
                    (i * 13 % 256) as u8,
                    ((i * 19 % 192) + 63) as u8,
                ]
            })
            .collect();
        writer.write_image_data(&pixels).unwrap();
    }
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    );
    for kind in ["image", "linear"] {
        let mut engine = Engine::new();
        let paint = if kind == "image" {
            json!({"kind":"image","color":"#ffffff","image":uri})
        } else {
            json!({"kind":"linear","color":"#ffffff","angle":37,"stops":[{"offset":0,"color":"#7132ef"},{"offset":1,"color":"#13dc95"}]})
        };
        engine.load_document(&json!({"schemaVersion":5,"id":"d","name":"Paint basis",
            "pages":[{"id":"p","name":"p","children":["background","lens"],"background":"#ffffff"}],
            "nodes":{
                "background":{"id":"background","kind":"rectangle","width":91,"height":71,"transform":[0.97,0.13,-0.13,0.97,-19.25,-13.75],"fills":[paint]},
                "lens":{"id":"lens","kind":"rectangle","width":52,"height":39,"radii":[3,3,3,3],"transform":[1,0,0,1,-2.25,3.5],"effects":[{"kind":"glass","radius":4,"color":"#ffffff","glass":{"depth":7,"refraction":0.8,"dispersion":0.7,"lightAngle":37,"lightIntensity":0.3}}]}
            }}).to_string()).unwrap();
        let options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":48,"height":40,"transparent":true,"rasterProfile":"analytic","view":{"zoom":0.51,"x":3.25,"y":-1.75}})).unwrap();
        let viewport = Rect::new(0, 0, 48, 40);
        let full_budget = Budget::new(COMPOSITING_BYTES);
        let roi_budget = Budget::new(COMPOSITING_BYTES);
        let full = engine
            .render_surfaces_regions(&options, false, viewport, 0, full_budget.clone(), false)
            .unwrap();
        let roi = engine
            .render_surfaces_regions(&options, false, viewport, 0, roi_budget.clone(), true)
            .unwrap();
        assert!(
            roi_budget.usage().allocated_surface_pixels
                < full_budget.usage().allocated_surface_pixels
        );
        save_bounded_oracle_fixture(
            &format!("paint-{kind}"),
            &serde_json::to_value(engine.doc.as_ref().unwrap()).unwrap(),
            &options,
            &roi[0].rgba8(viewport),
        );
        for y in 0..40 {
            for x in 0..48 {
                assert_eq!(
                    full[0].at(x, y).0.map(f32::to_bits),
                    roi[0].at(x, y).0.map(f32::to_bits),
                    "{kind} ({x},{y})"
                );
            }
        }
    }
}

fn save_bounded_oracle_fixture(
    name: &str,
    document: &serde_json::Value,
    options: &RenderOptions,
    rgba: &[u8],
) {
    let Some(directory) = std::env::var_os("DESIGN_ROI_ORACLE_DIR") else {
        return;
    };
    let directory = std::path::PathBuf::from(directory);
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(
        directory.join(format!("{name}.json")),
        serde_json::to_vec(&json!({"document":document,"options":options})).unwrap(),
    )
    .unwrap();
    std::fs::write(directory.join(format!("{name}.rgba")), rgba).unwrap();
}

#[test]
fn bounded_single_backdrop_tiles_match_direct_at_clipped_edges() {
    for nested in [false, true] {
        let mut engine = Engine::new();
        let mut document = json!({"schemaVersion":5,"id":"d","name":"Single consumer tile certificate",
        "pages":[{"id":"p","name":"p","background":"#334455","children":["background","lens"]}],
        "nodes":{
            "background":{"id":"background","kind":"rectangle","width":73,"height":67,"transform":[1,0,0,1,-9.25,-7.5],"fills":[{"kind":"solid","color":"#ce6589","opacity":0.6}]},
            "lens":{"id":"lens","kind":"rectangle","width":47,"height":39,"radii":[4,4,4,4],"transform":[0.98,0.13,-0.13,0.98,1.25,2.75],"effects":[{"kind":"glass","radius":3.7,"color":"#ffffff","glass":{"depth":8,"refraction":0.7,"dispersion":0.8,"lightAngle":37,"lightIntensity":0.6}}]}
        }});
        if nested {
            document["pages"][0]["children"] = json!(["parent"]);
            document["nodes"]["parent"] = json!({"id":"parent","kind":"frame","width":39,"height":33,"transform":[1,0,0,1,-2.25,1.75],"clip":true,"opacity":0.7,"blend":"pass-through","children":["background","lens"]});
        }
        engine.load_document(&document.to_string()).unwrap();
        let options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":64,"height":48,"transparent":true,"rasterProfile":"analytic","view":{"zoom":2,"x":-19,"y":-11}})).unwrap();
        assert_eq!(
            crate::export::backdrop_padding(&engine, &options, Rect::new(0, 0, 64, 48)).unwrap(),
            0
        );
        let direct = engine.render(&options).unwrap();
        let frame = engine.render_tiled_frame(&options, None).unwrap();
        assert_eq!(direct, frame.rgba, "nested={nested}");
    }
}

#[test]
fn glass_capture_keeps_translucent_backdrop_and_later_siblings_bit_exact() {
    let viewport = Rect::new(0, 0, 193, 127);
    let (mut engine, mut options) = glass_32x(70, 80);
    options.width = viewport.w;
    options.height = viewport.h;
    options.view.x = 83.25 - 70. * 32.;
    options.view.y = 54.5 - 80. * 32.;
    options.transparent = true;
    let mut scene = serde_json::to_value(engine.authored_document().unwrap()).unwrap();
    scene["pages"][0]["children"] = json!(["ink", "a", "top"]);
    scene["nodes"]["ink"] = json!({
        "id":"ink","kind":"ellipse","transform":[1,0,0,1,65,75],
        "width":12.25,"height":13.5,"opacity":0.7,
        "fills":[{"kind":"solid","color":"#ce562b"}]
    });
    scene["nodes"]["top"] = json!({
        "id":"top","kind":"rectangle","transform":[1,0,0,1,70.75,80.25],
        "width":1.25,"height":3.5,"opacity":0.4,
        "fills":[{"kind":"solid","color":"#3366ff"}]
    });
    engine.load_document(&scene.to_string()).unwrap();
    let reduced = Budget::new(COMPOSITING_BYTES);
    let actual = engine
        .render_surfaces_regions(&options, false, viewport, 0, reduced.clone(), true)
        .unwrap();

    // A transparent pass-through parent keeps the same background samples
    // but cannot surrender the page target. This exercises the copy path.
    scene["pages"][0]["children"] = json!(["ink", "parent", "top"]);
    scene["nodes"]["parent"] = json!({
        "id":"parent","kind":"group","width":900,"height":800,
        "blend":"pass-through","children":["a"]
    });
    let mut reference = Engine::new();
    reference.load_document(&scene.to_string()).unwrap();
    let copied = Budget::new(COMPOSITING_BYTES);
    let expected = reference
        .render_surfaces_regions(&options, false, viewport, 0, copied.clone(), true)
        .unwrap();
    assert!(reduced.usage().peak_bytes < copied.usage().peak_bytes);
    for y in viewport.y..viewport.bottom() {
        for x in viewport.x..viewport.right() {
            assert_eq!(
                actual[0].at(x, y).0.map(f32::to_bits),
                expected[0].at(x, y).0.map(f32::to_bits),
                "glass pixel ({x}, {y})"
            );
        }
    }
    drop((actual, expected));
    assert_eq!(reduced.usage().live_bytes, 0);
    assert_eq!(copied.usage().live_bytes, 0);
}

#[test]
fn glass_capture_failure_and_cancellation_release_both_surfaces() {
    let (mut engine, options) = glass_32x(70, 80);
    let viewport = Rect::new(0, 0, options.width, options.height);
    let render = |e: &mut Engine, budget: &Budget| {
        e.render_surfaces_regions(&options, false, viewport, 0, budget.clone(), true)
    };
    let small = Budget::new(52 * 1024 * 1024);
    assert_eq!(
        render(&mut engine, &small).err().as_deref(),
        Some("Compositing memory budget exceeded")
    );
    assert_eq!(small.usage().live_bytes, 0);
    let bounded = Budget::new(60 * 1024 * 1024);
    let meter = bounded.clone();
    // Cancel after the destination has been reserved, during the in-place filter.
    let cancelled = crate::render_cancellation::with_probe(
        move || meter.usage().allocated_surface_pixels > 11 * viewport.pixels(),
        || render(&mut engine, &bounded),
    );
    assert_eq!(
        cancelled.err().as_deref(),
        Some(crate::error_codes::PREVIEW_CANCELLED)
    );
    assert_eq!(bounded.usage().live_bytes, 0);
    let retry = Budget::new(60 * 1024 * 1024);
    let restored = render(&mut engine, &retry).unwrap();
    let expected = glass_32x(70, 80).0.render_unretained(&options).unwrap();
    assert_pixels(
        "retry after cancelled glass",
        &restored[0].rgba8(viewport),
        &expected,
    );
    drop(restored);
    assert_eq!(retry.usage().live_bytes, 0);
}

#[test]
fn bounded_glass_3200_percent_real_tiles_match_direct() {
    let (mut engine, options) = glass_32x(70, 80);
    let viewport = Rect::new(0, 0, 640, 480);
    assert_eq!(
        crate::export::backdrop_padding(&engine, &options, viewport).unwrap(),
        0
    );

    // A fresh engine and the strict, uncached route are independent of
    // display-pressure decisions and all viewport/tile cache hits.
    let expected = glass_32x(70, 80).0.render_unretained(&options).unwrap();
    let direct = engine.render(&options).unwrap();
    assert_pixels("direct", &direct, &expected);
    let settled = glass_32x(70, 80)
        .0
        .render_tiled_frame(&options, None)
        .unwrap();
    assert!(settled.exact_viewport);
    assert_eq!(settled.visible_tiles, 0);
    assert_pixels("settled viewport", &settled.rgba, &expected);

    // The settled API deliberately returns the viewport for a backdrop.
    // Ask the tile renderer for actual world-tile payloads and blit them.
    let tiles = engine.update_tiled_frame(&options, None).unwrap();
    assert_eq!(tiles.level_scale, options.view.zoom);
    assert!(tiles.tiles.len() > 1);
    let assembled = crate::tiled_renderer::assemble_rgba(&tiles, &options);
    assert_pixels("resident tiles", &assembled, &expected);
    let ledger = engine.compositing_ledger();
    assert_eq!(ledger.budget_rejections, 0);
    assert!(ledger.scene_peak_bytes <= COMPOSITING_BYTES);
}

fn assert_pixels(label: &str, actual: &[u8], expected: &[u8]) {
    assert_eq!(actual.len(), expected.len(), "{label}");
    if let Some(i) = actual.iter().zip(expected).position(|(a, b)| a != b) {
        panic!(
            "{label}: first different byte at {i}, {} != {}",
            actual[i], expected[i]
        );
    }
}

#[test]
fn bounded_planner_skips_descendants_of_geometry_culled_frames() {
    let mut engine = Engine::new();
    engine.load_document(&json!({"schemaVersion":5,"id":"d","name":"Culled subtree",
        "pages":[{"id":"p","name":"p","background":"#234567","children":["root"]}],
        "nodes":{
            "root":{"id":"root","kind":"frame","width":64,"height":48,"clip":true,"children":["visible","offscreen"]},
            "visible":{"id":"visible","kind":"rectangle","width":32,"height":32,"fills":[{"kind":"solid","color":"#8064d2"}]},
            "offscreen":{"id":"offscreen","kind":"frame","width":24,"height":24,"clip":true,"transform":[1,0,0,1,1000,1000],"children":["unprepared"]},
            "unprepared":{"id":"unprepared","kind":"rectangle","width":24,"height":24,"fills":[{"kind":"solid","color":"#ff0000"}]}
        }}).to_string()).unwrap();
    let options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":64,"height":48,"rasterProfile":"analytic","view":{"zoom":1,"x":0,"y":0}})).unwrap();
    let viewport = Rect::new(0, 0, 64, 48);
    let full = engine
        .render_surfaces_regions(
            &options,
            false,
            viewport,
            0,
            Budget::new(COMPOSITING_BYTES),
            false,
        )
        .unwrap();
    let roi = engine
        .render_surfaces_regions(
            &options,
            false,
            viewport,
            0,
            Budget::new(COMPOSITING_BYTES),
            true,
        )
        .unwrap();
    assert_eq!(full[0].rgba8(viewport), roi[0].rgba8(viewport));
}

#[test]
fn extreme_zoom_halo_keeps_layer_content_instead_of_failing_the_frame() {
    let mut engine = Engine::new();
    // radius 80 at 32x is a 5120px device halo, past the 2048 combined limit.
    engine.load_document(&json!({"schemaVersion":5,"id":"d","name":"Halo degrade",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["a"]}],
        "nodes":{"a":{"id":"a","kind":"rectangle","transform":[1,0,0,1,0.25,0.25],"width":1,"height":1,
            "fills":[{"kind":"solid","color":"#cc2244"}],
            "effects":[{"kind":"blur","radius":80,"color":"#000000"}]}}
    }).to_string()).unwrap();
    let options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":64,"height":48,"transparent":false,"rasterProfile":"analytic","view":{"zoom":32,"x":0,"y":0}})).unwrap();
    let exact = engine.render_surfaces_regions(
        &options,
        false,
        Rect::new(0, 0, 64, 48),
        0,
        Budget::new(COMPOSITING_BYTES),
        true,
    );
    assert_eq!(
        exact.err().as_deref(),
        Some("Combined filter dependency halo exceeds 2048 device pixels")
    );
    assert!(
        engine.render_png(&options).is_err(),
        "an exact PNG must never contain the pressure preview"
    );
    let bytes = engine
        .render(&options)
        .expect("degraded display keeps the frame");
    assert_eq!(bytes.len(), 64 * 48 * 4);
    // World (0.25, 0.25) at 32x is device pixel 8. The fill must survive
    // even though the blur halo cannot be admitted.
    let pixel = |x: usize, y: usize| {
        let i = (y * 64 + x) * 4;
        [bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]
    };
    let inside = pixel(16, 16);
    assert!(
        inside[0] > 140 && inside[1] < 80 && inside[2] < 120,
        "fill retained, got {inside:?}"
    );
    let outside = pixel(1, 1);
    assert_eq!(outside, [255, 255, 255, 255]);
}

#[test]
fn device_rect_halo_keeps_the_fill_instead_of_failing_the_tile() {
    let mut engine = Engine::new();
    engine.load_document(&json!({"schemaVersion":5,"id":"d","name":"Tile halo",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["a"]}],
        "nodes":{"a":{"id":"a","kind":"rectangle","transform":[1,0,0,1,0.25,0.25],"width":1,"height":1,
            "fills":[{"kind":"solid","color":"#cc2244"}],
            "effects":[{"kind":"blur","radius":80,"color":"#000000"}]}}
    }).to_string()).unwrap();
    let mut options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":64,"height":48,"transparent":false,"rasterProfile":"analytic","view":{"zoom":32,"x":0,"y":0}})).unwrap();
    let exact = engine.render_surfaces_regions(
        &options,
        false,
        Rect::new(0, 0, 64, 48),
        0,
        Budget::new(COMPOSITING_BYTES),
        true,
    );
    assert_eq!(
        exact.err().as_deref(),
        Some("Combined filter dependency halo exceeds 2048 device pixels")
    );
    assert!(engine.render_device_rect(&options, 0, 0, 64, 48).is_err());
    options.interactive_effects = true;
    let bytes = engine
        .render_device_rect(&options, 0, 0, 64, 48)
        .expect("tile degrade keeps the fill");
    assert_eq!(bytes.len(), 64 * 48 * 4);
    let pixel = |x: usize, y: usize| {
        let i = (y * 64 + x) * 4;
        [bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]
    };
    let inside = pixel(16, 16);
    assert!(
        inside[0] > 140 && inside[1] < 80 && inside[2] < 120,
        "fill retained, got {inside:?}"
    );
    let outside = pixel(1, 1);
    assert_eq!(outside, [255, 255, 255, 255]);
}

#[test]
fn small_analytic_frame_matches_exact_surfaces() {
    let mut engine = Engine::new();
    engine
        .load_document(
            &json!({"schemaVersion":5,"id":"d","name":"Small",
                "pages":[{"id":"p","name":"p","background":"#ffffff","children":["a"]}],
                "nodes":{"a":{"id":"a","kind":"rectangle","width":8,"height":8,
                    "fills":[{"kind":"solid","color":"#2244cc"}]}}
            })
            .to_string(),
        )
        .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":16,"height":16,"transparent":false,"rasterProfile":"analytic","view":{"zoom":1,"x":0,"y":0}})).unwrap();
    let exact = engine
        .render_surfaces_regions(
            &options,
            false,
            Rect::new(0, 0, 16, 16),
            0,
            Budget::new(COMPOSITING_BYTES),
            true,
        )
        .unwrap();
    let bytes = engine.render(&options).unwrap();
    assert_eq!(bytes, exact[0].rgba8(Rect::new(0, 0, 16, 16)));
}

#[test]
fn oversized_analytic_blur_keeps_fill_when_the_frame_cannot_fit() {
    let mut engine = Engine::new();
    // The analytic blur uses sigma=radius/2: radius 800 at 2x has a 2402px
    // Gaussian outset. Keep the case beyond the existing exact-frame guard.
    // The exact frame reports
    // the halo/budget error. Degraded tiles keep the fill and the page color.
    engine.load_document(&json!({"schemaVersion":5,"id":"d","name":"Budget topology",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["a"]}],
        "nodes":{"a":{"id":"a","kind":"rectangle","transform":[1,0,0,1,20,20],"width":48,"height":48,
            "fills":[{"kind":"solid","color":"#cc2244"}],
            "effects":[{"kind":"blur","radius":800,"color":"#000000"}]}}
    }).to_string()).unwrap();
    let options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":256,"height":256,"transparent":false,"rasterProfile":"analytic","view":{"zoom":2,"x":0,"y":0}})).unwrap();
    let exact = engine.render_surfaces_regions(
        &options,
        false,
        Rect::new(0, 0, 256, 256),
        0,
        Budget::new(COMPOSITING_BYTES),
        true,
    );
    let error = match exact {
        Err(error) => error,
        Ok(_) => panic!("full frame must not admit this blur stack"),
    };
    assert!(
        error == "Compositing memory budget exceeded"
            || error.contains("halo exceeds 2048")
            || error == "Layer surface exceeds 16 million pixels"
            || error == "Frame compositing work budget exceeded",
        "{error}"
    );
    let bytes = engine
        .render(&options)
        .expect("degraded display keeps the frame");
    assert_eq!(bytes.len(), 256 * 256 * 4);
    let pixel = |x: usize, y: usize| {
        let i = (y * 256 + x) * 4;
        [bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]
    };
    let inside = pixel(64, 64);
    assert!(
        inside[0] > 140 && inside[1] < 120 && inside[2] < 140,
        "fill retained, got {inside:?}"
    );
    let outside = pixel(4, 4);
    assert_eq!(outside, [255, 255, 255, 255]);
}

// #5529: a pressure fallback must never return the page background as holes
// over content when one tile fails; it prefers the complete reduced frame and
// otherwise fails closed with the tile error.
#[test]
fn degraded_display_fails_closed_instead_of_leaving_page_colored_tile_holes() {
    let mut engine = Engine::new();
    engine.load_document(&json!({"schemaVersion":5,"id":"d","name":"Degrade atomic",
        "pages":[{"id":"p","name":"p","background":"#00ff00","children":["pressure","bad"]}],
        "nodes":{
            "pressure":{"id":"pressure","kind":"rectangle","transform":[1,0,0,1,20,20],
                "width":48,"height":48,"fills":[{"kind":"solid","color":"#cc2244"}],
                "effects":[{"kind":"blur","radius":800,"color":"#000000"}]},
            "bad":{"id":"bad","kind":"rectangle","transform":[1,0,0,1,700,700],
                "width":20,"height":20,"fills":[{"kind":"solid","color":"#2244cc"}],
                "effects":[{"kind":"unsupported-effect","visible":true,"radius":1,"color":"#000000"}]}
        }}).to_string()).unwrap();
    let options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":1600,"height":1600,
        "transparent":false,"rasterProfile":"analytic","view":{"zoom":2,"x":0,"y":0}})).unwrap();
    let exact = engine.render_surfaces_regions(
        &options,
        false,
        Rect::new(0, 0, 1600, 1600),
        0,
        Budget::new(COMPOSITING_BYTES),
        true,
    );
    let exact = match exact {
        Err(error) => error,
        Ok(_) => panic!("the fixture must exceed the exact display budget"),
    };
    assert!(
        exact == "Compositing memory budget exceeded"
            || exact.contains("halo exceeds")
            || exact == "Layer surface exceeds 16 million pixels"
            || exact == "Frame compositing work budget exceeded",
        "{exact}"
    );
    let error = match engine.render(&options) {
        Err(error) => error,
        Ok(bytes) => panic!(
            "a failed degraded tile must never return a partial page ({} bytes)",
            bytes.len()
        ),
    };
    assert!(error.contains("unsupported-effect"), "{error}");
}

fn shadow_fixture(effects: serde_json::Value) -> String {
    json!({
        "schemaVersion": 4,
        "id": "f17e8186-bd9b-4281-b6be-a88781cea764",
        "rasterProfile": "figma",
        "colorManagement": {"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000},
        "name": "Minimal shadow 64",
        "pages": [{"id":"p","name":"drop","children":["frame"],"background":"#ffffff"}],
        "nodes": {
            "frame": {"id":"frame","kind":"frame","width":256,"height":256,"children":["rect"],
                "blend":"normal","opacity":1,"clip":false,
                "fills":[{"kind":"solid","color":"#ffffff","opacity":1,"visible":true}]},
            "rect": {"id":"rect","kind":"rectangle","width":96,"height":64,
                "transform":[1,0,0,1,80,88],"blend":"normal","opacity":1,
                "fills":[{"kind":"solid","color":"#bfcce6","opacity":1,"visible":true}],
                "effects": effects}
        }
    }).to_string()
}
fn shadow_effect(kind: &str, radius: f64) -> serde_json::Value {
    json!({"kind":kind,"visible":true,"radius":radius,"x":0,"y":10,"spread":0,"color":"#000000","opacity":0.35})
}
fn export_view(scale: f64) -> RenderOptions {
    let side = (256. * scale).round() as u32;
    serde_json::from_value(
        json!({"pageId":"p","width":side,"height":side,"transparent":false,
        "rasterProfile":"figma","view":{"x":0,"y":0,"zoom":scale}}),
    )
    .unwrap()
}
fn render_shadow(effects: serde_json::Value, scale: f64) -> (Vec<crate::blend::Pixel>, usize) {
    let mut engine = Engine::new();
    engine
        .load_document(&shadow_fixture(effects.clone()))
        .unwrap();
    if let Some(radius) = effects
        .get(0)
        .and_then(|effect| effect.get("radius"))
        .and_then(|value| value.as_f64())
    {
        assert_eq!(
            engine.source_doc.as_ref().unwrap().nodes["rect"].effects[0].radius,
            radius
        );
    }
    let pixels = engine.render_linear(&export_view(scale)).unwrap();
    let peak = engine.stats().peak_compositing_bytes;
    assert!(peak <= 256 * 1024 * 1024, "peak {peak} scale {scale}");
    assert_eq!(engine.compositing_ledger().budget_rejections, 0);
    (pixels, peak)
}
fn sample(pixels: &[crate::blend::Pixel], side: u32, x: u32, y: u32) -> [u32; 4] {
    pixels[(y * side + x) as usize].0.map(f32::to_bits)
}

#[test]
fn wide_drop_shadow_exports_inside_the_existing_compositing_budget() {
    let plain = render_shadow(json!([]), 2.).0;
    let narrow = render_shadow(json!([shadow_effect("shadow", 4.)]), 2.).0;
    let (wide, _) = render_shadow(json!([shadow_effect("shadow", 64.)]), 2.);
    let side = 512u32;
    let center = sample(&wide, side, 256, 240);
    assert_eq!(
        center,
        sample(&plain, side, 256, 240),
        "opaque fill must cover the shadow"
    );
    let near = sample(&wide, side, 112, 240);
    assert_ne!(
        near,
        sample(&plain, side, 112, 240),
        "radius 64 must remain visible"
    );
    assert_ne!(
        near,
        sample(&narrow, side, 112, 240),
        "radius 64 must reach farther than radius 4"
    );
    for scale in [1., 3.] {
        let _ = render_shadow(json!([shadow_effect("shadow", 64.)]), scale);
    }
    let _ = render_shadow(json!([shadow_effect("inner-shadow", 64.)]), 2.);
    let _ = render_shadow(
        json!([
            shadow_effect("shadow", 64.),
            shadow_effect("inner-shadow", 8.)
        ]),
        2.,
    );
    let mut engine = Engine::new();
    engine
        .load_document(&shadow_fixture(json!([shadow_effect("shadow", 64.)])))
        .unwrap();
    let opts = export_view(2.);
    let png = engine
        .render_color_png(&opts, crate::color::ColorOutput::default())
        .unwrap();
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    let mut other = Engine::new();
    other
        .load_document(&shadow_fixture(json!([shadow_effect("shadow", 64.)])))
        .unwrap();
    let explicit = crate::color::ColorOutput {
        space: crate::color::ColorSpace::Srgb,
        tone_map: crate::color::ToneMap::Clip,
    };
    assert_eq!(png, other.render_color_png(&opts, explicit).unwrap());
    assert_eq!(
        engine.source_doc.as_ref().unwrap().nodes["rect"].effects[0].radius,
        64.
    );
}

#[test]
fn selected_frame_radius_64_exports_512_png_inside_the_worker_deadline() {
    // The worker rejects an export that is still running after 30s. This is
    // the product entry: the selected 256 frame, explicit sRGB, scale 2.
    let started = std::time::Instant::now();
    let mut engine = Engine::new();
    engine
        .load_document(&shadow_fixture(json!([shadow_effect("shadow", 64.)])))
        .unwrap();
    let request = crate::export::RegionRequest {
        page_id: "p".into(),
        bounds: crate::export::ExportBounds {
            x: 0.,
            y: 0.,
            width: 256.,
            height: 256.,
        },
        scale: 2.,
        node_ids: Some(vec!["frame".into()]),
        raster_profile: Some(crate::fidelity::RasterProfile::Figma),
        color_output: Some(crate::color::ColorOutput {
            space: crate::color::ColorSpace::Srgb,
            tone_map: crate::color::ToneMap::Clip,
        }),
    };
    let png = engine.render_region_png(&request).unwrap();
    let elapsed = started.elapsed();
    assert!(
        elapsed.as_millis() < 20_000,
        "selected 512 export took {elapsed:?}"
    );
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    let ledger = engine.compositing_ledger();
    assert_eq!(ledger.budget_rejections, 0, "{ledger:?}");
    assert!(
        ledger.scene_peak_bytes <= COMPOSITING_BYTES && ledger.scene_peak_bytes > 0,
        "peak {}",
        ledger.scene_peak_bytes
    );
    assert_eq!(
        engine.source_doc.as_ref().unwrap().nodes["rect"].effects[0].radius,
        64.
    );
    let image = image::load_from_memory(&png).unwrap().into_rgba8();
    assert_eq!(image.dimensions(), (512, 512));
    let mut bare = Engine::new();
    bare.load_document(&shadow_fixture(json!([]))).unwrap();
    let plain = image::load_from_memory(&bare.render_region_png(&request).unwrap())
        .unwrap()
        .into_rgba8();
    let shadow = image.get_pixel(112, 240).0;
    let background = plain.get_pixel(112, 240).0;
    assert_ne!(shadow, background, "radius 64 did not change the frame");
    assert!(
        shadow[0] < background[0],
        "shadow {shadow:?} background {background:?}"
    );
    let fill = image.get_pixel(256, 240).0;
    assert!(fill[2] > fill[0] && fill[3] == 255, "fill {fill:?}");
}

#[test]
fn degraded_display_budget_does_not_double_expand_already_padded_shadow_surface() {
    let shadow: crate::scene::Effect = serde_json::from_value(json!({
        "kind": "shadow",
        "visible": true,
        "radius": 4.0,
        "x": 0.0,
        "y": 4.0,
        "spread": 0.0,
        "color": "#000000",
        "opacity": 0.25,
        "showShadowBehindNode": false
    }))
    .unwrap();
    // On a 128x128 degraded tile at 32x, the 384px shadow halo is already
    // included in `layer` (896x896 = 802,816 px <= 2,097,152 cap).
    assert!(!effect_exceeds_display_budget(
        &shadow,
        32.0,
        Rect::new(0, 0, 896, 896)
    ));
    // At 64x, `fitted_display_halo` keeps 660px (1448x1448 = 2,096,704 px <= cap).
    let halo_64 = fitted_display_halo(Rect::new(0, 0, 128, 128), 768);
    assert_eq!(halo_64, 660);
    let tile_extent = Rect::new(0, 0, 128, 128).expand(halo_64);
    assert!(!effect_exceeds_display_budget(&shadow, 64.0, tile_extent));
    // Negative controls still fail closed on oversized surfaces or halos.
    assert!(effect_exceeds_display_budget(
        &shadow,
        32.0,
        Rect::new(0, 0, 1600, 1600)
    ));
    assert!(effect_exceeds_display_budget(
        &shadow,
        256.0,
        Rect::new(0, 0, 128, 128)
    ));
    assert_eq!(fitted_display_halo(Rect::new(0, 0, 2000, 2000), 128), 0);
}

#[test]
fn backdrop_pan_retains_the_start_until_release_without_adding_a_cache_slot() {
    let document = json!({"schemaVersion":1,"id":"pan","name":"pan",
    "pages":[{"id":"p","name":"p","children":["ink","blur"],"background":"#f7f4ee"}],
    "nodes":{
      "ink":{"id":"ink","kind":"rectangle","width":220,"height":80,"transform":[1,0,0,1,-20,8],
        "fills":[{"kind":"solid","color":"#d4532b"}]},
      "blur":{"id":"blur","kind":"rectangle","width":90,"height":48,"transform":[1,0,0,1,24,18],
        "fills":[{"kind":"solid","color":"#ffffff","opacity":0.2}],
        "effects":[{"kind":"background-blur","radius":6,"color":"#000000"}]}
    }})
    .to_string();
    let mut engine = Engine::new();
    let mut oracle = Engine::new();
    engine.load_document(&document).unwrap();
    oracle.load_document(&document).unwrap();
    let view = |x: f64| -> RenderOptions {
        serde_json::from_value(json!({
            "pageId":"p","width":160,"height":96,"transparent":false,
            "view":{"x":x,"y":4,"zoom":1},"rasterProfile":"analytic"
        }))
        .unwrap()
    };
    let start = view(0.);
    let original = oracle.render_unretained(&start).unwrap();
    for x in [0., 8., 16., 24., 16., 8., 0.] {
        let camera = view(x);
        let frame = engine.render_tiled_frame(&camera, None).unwrap();
        assert!(frame.exact_viewport);
        assert_pixels(
            "pan",
            &frame.rgba,
            &oracle.render_unretained(&camera).unwrap(),
        );
        assert!(engine.exact_viewports.len() <= 2);
        assert!(engine.exact_viewport_bytes() <= EXACT_VIEWPORT_BYTES);
        assert_pixels(
            "origin",
            &engine.recall_exact_viewport(&start).unwrap(),
            &original,
        );
    }
    let cached: Vec<_> = engine
        .exact_viewports
        .iter()
        .map(|f| f.bytes.clone())
        .collect();
    let cancelled = crate::render_cancellation::with_probe(
        || true,
        || engine.render_tiled_frame(&view(32.), None),
    );
    assert_eq!(
        cancelled.err().as_deref(),
        Some(crate::error_codes::PREVIEW_CANCELLED)
    );
    assert_eq!(
        engine
            .exact_viewports
            .iter()
            .map(|f| f.bytes.clone())
            .collect::<Vec<_>>(),
        cached
    );
    engine.set_text_quantization(true);
    assert!(engine.recall_exact_viewport(&start).is_none());
}

#[test]
fn required_regional_glass_extent_keeps_exact_tile_allocation() {
    let mut engine = Engine::new();
    engine
        .load_document(
            &json!({"schemaVersion": 5, "id": "d", "name": "Required glass",
                "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["lens"]}],
                "nodes": {"lens": {"id": "lens", "kind": "rectangle", "width": 1920, "height": 1080,
                    "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.1}],
                    "effects": [{"kind": "glass", "radius": 8, "color": "#000000", "glass": {
                        "depth": 8, "refraction": 0.5, "dispersion": 0.3,
                        "lightAngle": 45, "lightIntensity": 0.5}}]}}
            })
            .to_string(),
        )
        .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 1920, "height": 1080, "transparent": true,
        "view": {"x": 0, "y": 0, "zoom": 1}, "rasterProfile": "analytic"
    }))
    .unwrap();
    let viewport = Rect::new(0, 0, 1920, 256);
    // The admitted dependency rectangle is larger than the four-surface ledger.
    // The certified regional glass painter still allocates only the tile and its
    // exact capture instead of rejecting the export before that proof runs.
    let required = Rect::new(0, 0, 4096, 2048);
    let result = engine.render_surfaces_planned(
        &options,
        false,
        viewport,
        ExportPadding::Required(required),
        Budget::new(COMPOSITING_BYTES),
        true,
        None,
        false,
    );
    assert!(result.is_ok(), "{:?}", result.err());
    let ledger = engine.compositing_ledger();
    assert_eq!(ledger.budget_rejections, 0, "{ledger:?}");
    assert!(ledger.scene_peak_bytes <= COMPOSITING_BYTES);
}

#[test]
fn deep_nested_regional_planner_matches_full_extent_pixels() {
    let depth = 40;
    let mut nodes = serde_json::Map::new();
    for level in (0..depth).rev() {
        let a = format!("a{level}");
        let b = format!("b{level}");
        let mut children = vec![a.clone(), b.clone()];
        nodes.insert(
            a.clone(),
            json!({
                "id": a, "kind": "rectangle", "width": 6, "height": 5,
                "transform": [1, 0, 0, 1, 2, 2],
                "fills": [{"kind": "solid", "color": "#4477dd"}]
            }),
        );
        nodes.insert(
            b.clone(),
            json!({
                "id": b, "kind": "ellipse", "width": 7, "height": 4,
                "transform": [1, 0, 0, 1, 12, 9], "opacity": 0.75,
                "fills": [{"kind": "solid", "color": "#dd7744"}]
            }),
        );
        if level + 1 == depth {
            children.push("lens".into());
            children.push("hidden-lens".into());
        } else {
            children.push(format!("g{}", level + 1));
        }
        nodes.insert(
            format!("g{level}"),
            json!({
                "id": format!("g{level}"), "kind": "group", "width": 32, "height": 24,
                "blend": if level % 2 == 0 { "pass-through" } else { "normal" },
                "children": children
            }),
        );
    }
    nodes.insert(
        "lens".into(),
        json!({
            "id": "lens", "kind": "rectangle", "width": 8, "height": 7,
            "transform": [1, 0, 0, 1, 8, 6],
            "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.35}],
            "effects": [{"kind": "background-blur", "radius": 2, "color": "#000000"}]
        }),
    );
    nodes.insert(
        "hidden-lens".into(),
        json!({
            "id": "hidden-lens", "kind": "rectangle", "width": 8, "height": 7,
            "visible": false, "transform": [1, 0, 0, 1, 8, 6],
            "effects": [{"kind": "background-blur", "radius": 2, "color": "#000000"}]
        }),
    );
    nodes.insert(
        "masked".into(),
        json!({
            "id": "masked", "kind": "group", "width": 16, "height": 16,
            "children": ["mask", "masked-ink"]
        }),
    );
    nodes.insert(
        "mask".into(),
        json!({
            "id": "mask", "kind": "rectangle", "width": 16, "height": 16,
            "mask": true, "maskType": "shape",
            "fills": [{"kind": "solid", "color": "#ffffff"}]
        }),
    );
    nodes.insert(
        "masked-ink".into(),
        json!({
            "id": "masked-ink", "kind": "rectangle", "width": 16, "height": 16,
            "fills": [{"kind": "solid", "color": "#22aa66"}]
        }),
    );
    let doc = json!({
        "schemaVersion": 20, "id": "deep-regional", "name": "deep regional",
        "pages": [{
            "id": "p", "name": "p", "background": "#ffffff",
            "children": ["g0", "masked"]
        }],
        "nodes": nodes
    });
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 32, "height": 24,
        "view": {"x": 0, "y": 0, "zoom": 1}, "rasterProfile": "analytic"
    }))
    .unwrap();
    let viewport = Rect::new(0, 0, 32, 24);
    let full = engine
        .render_surfaces_regions(
            &options,
            false,
            viewport,
            0,
            Budget::new(COMPOSITING_BYTES),
            false,
        )
        .unwrap();
    let regions = engine
        .render_surfaces_regions(
            &options,
            false,
            viewport,
            0,
            Budget::new(COMPOSITING_BYTES),
            true,
        )
        .unwrap();
    assert_eq!(full.len(), regions.len());
    for (a, b) in full.iter().zip(&regions) {
        assert_eq!(a.rgba8(viewport), b.rgba8(viewport));
    }
}

#[cfg(all(feature = "document-interop", not(target_arch = "wasm32")))]
#[test]
fn managed_fig_png_2x_recovers_a_dense_tile_after_sketch_fd_roundtrip_7685() {
    use crate::export::{ExportBounds, RegionRequest};
    use crate::interop::{export_sketch, import_fig, import_sketch_report};
    // FIG readback requests four correlated planes on a doubled sample grid.
    // Opacity requires isolation all the way to the innermost painted layer.
    let mut doc = json!({
        "schemaVersion": 43, "id": "d", "name": "Nested frames",
        "colorManagement": {"documentSpace":"display-p3","compositingSpace":"display-p3",
            "referenceWhiteNits":203,"peakLuminanceNits":1000},
        "pages": [{"id":"p","name":"p","background":"#ffffff","children":["n0"]}],
        "nodes": {"n17": {"id":"n17","name":"Ink","kind":"ellipse","width":128,"height":128,
            "fills":[{"kind":"solid","color":"#157ec2"}]}}
    });
    for i in 0..17 {
        let id = format!("n{i}");
        doc["nodes"][&id] = json!({
            "id":id,"name":id,"kind":"frame","width":128,"height":128,
            "opacity":0.97,"blend":"normal","children":[format!("n{}",i+1)]
        });
    }
    let authored: Document = serde_json::from_value(doc).unwrap();
    let sketch = import_sketch_report(&export_sketch(&authored).unwrap())
        .unwrap()
        .document;
    let fd = crate::binfmt::decode(&crate::binfmt::encode(&sketch)).unwrap();
    authored.validate().expect("input");
    sketch.validate().expect("sketch");
    fd.validate().expect("fd");
    let (bytes, discarded) = crate::fig::export_fig_relaxed(&fd, None).unwrap();
    assert!(discarded.contains("discarded-display-p3-compositing-space"));
    let fig = import_fig(&bytes).unwrap();
    assert_eq!(fig.nodes.len(), fd.nodes.len());
    let region = |doc: &Document| RegionRequest {
        page_id: doc.pages[0].id.clone(),
        bounds: ExportBounds {
            x: 0.,
            y: 0.,
            width: 128.,
            height: 128.,
        },
        scale: 2.,
        node_ids: None,
        raster_profile: None,
        color_output: None,
    };
    let mut engine = Engine::new();
    engine.install_document(fd.clone()).unwrap();
    let mut control = region(&fd);
    control.scale = 1.;
    engine.render_region_png(&control).expect("FD at 1x");
    engine.install_document(fig.clone()).unwrap();
    let options = engine
        .parse_options(json!({
            "pageId":fig.pages[0].id, "width":256,"height":256,"transparent":true,
            "view":{"x":0,"y":0,"zoom":2}
        }))
        .unwrap();
    assert_eq!(
        options.raster_profile,
        crate::fidelity::RasterProfile::Figma
    );
    assert_eq!(
        engine.render_linear(&options).err().as_deref(),
        Some("Compositing memory budget exceeded")
    );
    // Compose an independent reference in strips that do not meet on the retry seam.
    let mut reference = vec![Pixel::default(); 256 * 256];
    for (x, width) in [(0, 93), (93, 91), (184, 72)] {
        let column = engine
            .linear_rect_pixels(&options, x, 0, width, 256)
            .unwrap();
        for (y, row) in column.chunks_exact(width as usize).enumerate() {
            let offset = y * 256 + x as usize;
            reference[offset..offset + row.len()].copy_from_slice(row);
        }
    }
    assert!(reference[128 * 256 + 128].0[3] > 0.);
    assert_eq!(reference[0].0[3], 0.);
    let request = region(&fig);
    for depth in [8, 16] {
        let rejections = engine.compositing_ledger().budget_rejections;
        let png = engine
            .render_region_png_with_depth(&request, Some(depth))
            .expect("managed PNG should retry the failed tile");
        let expected = crate::export::encode_color_png_with_density(
            256,
            256,
            &reference,
            fig.color_management.unwrap(),
            Default::default(),
            crate::export::png_pixel_dims(2.),
            depth,
        )
        .unwrap();
        assert!(
            png == expected,
            "{depth}-bit PNG differs from the original sample grid"
        );
        let ledger = engine.compositing_ledger();
        assert_eq!(ledger.budget_rejections, rejections + 1);
        assert!(ledger.scene_peak_bytes <= COMPOSITING_BYTES);
    }
    assert_eq!(
        engine.render_linear(&options).err().as_deref(),
        Some("Compositing memory budget exceeded")
    );
}

#[test]
fn png_retry_keeps_odd_edges_and_propagates_terminal_failures_7685() {
    use crate::export::split_png_tile;
    let memory = "Compositing memory budget exceeded";
    let tile = Rect::new(37, 61, 35, 41);
    let [top, bottom] = split_png_tile(tile, memory.into()).unwrap();
    assert_eq!(top, Rect::new(37, 61, 35, 20));
    assert_eq!(bottom, Rect::new(37, 81, 35, 21));
    let [left, right] = split_png_tile(bottom, memory.into()).unwrap();
    assert_eq!(left, Rect::new(37, 81, 17, 21));
    assert_eq!(right, Rect::new(54, 81, 18, 21));
    assert_eq!(split_png_tile(right, memory.into()).unwrap_err(), memory);
    for error in [
        "Frame compositing work budget exceeded",
        "PNG export compositing work budget exceeded",
        "PREVIEW_CANCELLED",
    ] {
        assert_eq!(split_png_tile(tile, error.into()).unwrap_err(), error);
    }
}
