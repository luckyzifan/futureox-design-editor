use futureox_design_kernel::{
    Engine, RenderOptions,
    animation::{self, Clip, Easing, Keyframe, Pose, Repeat, Sample, Track},
    math::Transform,
    scene::Document,
};
use serde_json::json;
#[test]
fn named_easing_roundtrips_the_editor_wire_format() {
    for family in ["sine", "quad", "cubic", "quart", "quint", "expo", "circ"] {
        for direction in ["in", "out", "in-out"] {
            let value = json!({"kind":"named", "name":format!("ease-{direction}-{family}")});
            let easing: Easing = serde_json::from_value(value.clone()).unwrap();
            easing.validate().unwrap();
            assert_eq!(serde_json::to_value(&easing).unwrap(), value);
            assert_eq!(easing.sample(0., 1000.), 0.);
            assert_eq!(easing.sample(1., 1000.), 1.);
            assert!(easing.sample(0.25, 1000.).is_finite());
        }
    }
    let bad: Easing = serde_json::from_value(json!({"kind":"named","name":"unknown"})).unwrap();
    assert!(bad.validate().is_err());
}
fn document() -> Document {
    serde_json::from_value(json!({"schemaVersion":1,"id":"d","name":"animation","pages":[{"id":"p","name":"p","background":"#ffffff","children":["r"]}],"nodes":{"r":{"id":"r","kind":"rectangle","width":20,"height":16,"fills":[{"kind":"solid","color":"#4488cc"}],"transform":[1,0,0,1,12.125,9.375]}}})).unwrap()
}
fn animated() -> Document {
    let mut d = document();
    let a = Pose::from(&d.nodes["r"]);
    let mut b = a.clone();
    b.transform = Transform([-1., 0., 0., -1., 68.125, 48.375]);
    b.opacity = 0.25;
    b.fills[0].color = "#ee8844".into();
    b.radii = [4.; 4];
    d.animations = vec![Clip {
        id: "move".into(),
        name: "Move".into(),
        page_id: "p".into(),
        motion: None,
        motion_blur: None,
        duration_ms: 1000.,
        delay_ms: 0.,
        repeat: Repeat::Once,
        tracks: vec![Track {
            node_id: "r".into(),
            rotation_turns: 0,
            motion_path: None,
            keyframes: vec![
                Keyframe {
                    time_ms: 0.,
                    value: a,
                    easing: Easing::Linear,
                },
                Keyframe {
                    time_ms: 1000.,
                    value: b,
                    easing: Easing::Linear,
                },
            ],
        }],
    }];
    d
}

#[test]
fn compiled_tile_cache_isolated_by_animation_sample_and_restoration() {
    let source = serde_json::to_string(&animated()).unwrap();
    let mut cached = Engine::new();
    cached.load_document(&source).unwrap();
    let viewport = futureox_design_kernel::math::Rect::new(0, 0, 128, 96);
    for time in [Some(0.), Some(500.), Some(1000.), None] {
        let mut options: RenderOptions =
            serde_json::from_value(json!({"pageId":"p","width":128,"height":96,
            "view":{"x":0.,"y":0.,"zoom":1.},"rasterProfile":"figmaSubpixel"}))
            .unwrap();
        options.animation = time.map(|time_ms| Sample {
            clip_id: "move".into(),
            time_ms,
        });
        let actual = cached
            .compile_gpu_region(&options, viewport, Some(viewport))
            .unwrap()
            .into_packet()
            .unwrap();
        let mut fresh = Engine::new();
        fresh.load_document(&source).unwrap();
        let expected = fresh
            .compile_gpu_region(&options, viewport, None)
            .unwrap()
            .into_packet()
            .unwrap();
        assert!(
            actual == expected,
            "stale compiled geometry for sample {time:?}"
        );
    }
}
#[test]
fn cpu_cull_classification_follows_animation_samples_and_the_authored_view() {
    let mut document = animated();
    let offscreen = Transform([1., 0., 0., 1., -600., 9.]);
    let onscreen = Transform([1., 0., 0., 1., 12., 9.]);
    document.nodes.get_mut("r").unwrap().transform = offscreen;
    let first = Pose::from(&document.nodes["r"]);
    let keys = &mut document.animations[0].tracks[0].keyframes;
    keys[0].value = first.clone();
    keys[1].value = first;
    keys[1].value.transform = onscreen;
    let source = serde_json::to_string(&document).unwrap();
    let mut options: RenderOptions = serde_json::from_value(json!({
        "pageId":"p","width":64,"height":48,"view":{"x":0,"y":0,"zoom":1},
        "rasterProfile":"analytic","transparent":true
    }))
    .unwrap();
    let mut engine = Engine::new();
    engine.load_document(&source).unwrap();
    assert!(
        engine
            .render_unretained(&options)
            .unwrap()
            .iter()
            .all(|&value| value == 0)
    );
    options.animation = Some(Sample {
        clip_id: "move".into(),
        time_ms: 1000.,
    });
    let visible = engine.render_unretained(&options).unwrap();
    assert!(visible[(12 * 64 + 16) * 4 + 3] > 0);
    options.animation.as_mut().unwrap().time_ms = 0.;
    assert!(
        engine
            .render_unretained(&options)
            .unwrap()
            .iter()
            .all(|&value| value == 0)
    );
    options.animation = None;
    assert!(
        engine
            .render_unretained(&options)
            .unwrap()
            .iter()
            .all(|&value| value == 0)
    );
}

#[test]
fn motion_path_and_text_sample_without_changing_static_pixels_or_roundtrip() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion":40,"id":"motion","name":"Motion",
        "pages":[{"id":"p","name":"Motion","background":"#ffffff","children":["line","closed","text"]}],
        "nodes":{
            "line":{"id":"line","kind":"line","transform":[1,0,0,1,12,12],"width":84,"height":0.01,
                "strokes":[{"paint":{"kind":"solid","color":"#ad0034"},"width":4,"align":"center"}]},
            "closed":{"id":"closed","kind":"vector","transform":[1,0,0,1,12,28],"width":40,"height":28,
                "vectorGeometry":{"fillRule":"nonzero","fill":[{"move":[0,0]},{"line":[40,0]},{"line":[40,28]},{"line":[0,28]},"close"]},
                "fills":[{"kind":"solid","color":"#2255ad"}],
                "strokes":[{"paint":{"kind":"solid","color":"#ffb020"},"width":4,"align":"center"}]},
            "text":{"id":"text","kind":"text","transform":[1,0,0,1,12,64],"width":136,"height":70,
                "fontSize":16,"text":"A é Word\nNew line","fills":[{"kind":"solid","color":"#182533"}]}
        }
    })).unwrap();
    let pose = Pose::from(&doc.nodes["line"]);
    doc.animations = vec![serde_json::from_value(json!({
        "id":"motion","name":"Motion","pageId":"p","durationMs":1000,
        "tracks":[{"nodeId":"line","keyframes":[{"timeMs":0,"value":pose}]}],
        "motion":{
            "pathTrims":[
                {"nodeId":"line","end":[{"timeMs":0,"value":0},{"timeMs":1000,"value":1}]},
                {"nodeId":"closed","start":[{"timeMs":0,"value":0.25},{"timeMs":1000,"value":0}],
                    "end":[{"timeMs":0,"value":0.25},{"timeMs":1000,"value":1}]}
            ],
            "textAnimations":[{"nodeId":"text","effects":[
                {"property":"opacity","unit":"character","amount":0,"durationMs":320,"staggerMs":45},
                {"property":"x","unit":"word","amount":-16,"durationMs":320,"staggerMs":90},
                {"property":"y","unit":"line","amount":6,"durationMs":420,"staggerMs":70},
                {"property":"x","unit":"paragraph","amount":8,"durationMs":240,"staggerMs":100,"reverse":true}
            ]}],
            "audioAssets":{"asset":{"format":"wav","durationMs":800,"data":"UklGRi4AAABXQVZF"}},
            "audio":[{"id":"audio","assetId":"asset","name":"Sound","startMs":30,"offsetMs":20,"durationMs":400,"volume":0.6}]
        }
    })).unwrap()];
    doc.validate().unwrap();
    let encoded = futureox_design_kernel::binfmt::encode(&doc);
    assert_eq!(
        futureox_design_kernel::binfmt::decode(&encoded).unwrap(),
        doc
    );
    let mut too_old = doc.clone();
    too_old.schema_version = 39;
    assert!(too_old.validate().unwrap_err().contains("schema 40"));
    let mut invalid = doc.clone();
    invalid.animations[0].motion.as_mut().unwrap().audio[0].offset_ms = 700.;
    assert!(
        invalid
            .validate()
            .unwrap_err()
            .contains("Invalid motion audio")
    );

    let mut engine = Engine::new();
    engine
        .load_font(include_bytes!(
            "../../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let mut options: RenderOptions = serde_json::from_value(json!({
        "pageId":"p","width":148,"height":140,"transparent":true,"view":{"x":0,"y":0,"zoom":1},
        "rasterProfile":"analytic"
    }))
    .unwrap();
    let reference = |pixels: &[u8], x: usize, y: usize| {
        let index = (y * 148 + x) * 4;
        [
            pixels[index],
            pixels[index + 1],
            pixels[index + 2],
            pixels[index + 3],
        ]
    };
    let unanimated = engine.render_unretained(&options).unwrap();
    let mut frames = Vec::new();
    for time_ms in [0., 500., 1000., 500.] {
        options.animation = Some(Sample {
            clip_id: "motion".into(),
            time_ms,
        });
        frames.push(engine.render_unretained(&options).unwrap());
    }
    assert_eq!(
        reference(&frames[0], 27, 40),
        reference(&unanimated, 27, 40)
    );
    assert_eq!(reference(&frames[0], 20, 12)[3], 0);
    assert_eq!(
        reference(&frames[1], 20, 12),
        reference(&unanimated, 20, 12)
    );
    assert_eq!(reference(&frames[1], 90, 12)[3], 0);
    assert_ne!(frames[0], frames[1]);
    assert_eq!(frames[2], unanimated);
    assert_eq!(frames[1], frames[3]);
    options.animation = None;
    assert_eq!(engine.render_unretained(&options).unwrap(), unanimated);
}

fn sample(d: &Document, t: f64) -> Document {
    animation::sample(
        d,
        &Sample {
            clip_id: "move".into(),
            time_ms: t,
        },
    )
    .unwrap()
    .0
}
#[test]
fn transform_interpolation_preserves_rotation_and_base_document() {
    let d = animated();
    let original = d.clone();
    let mid = sample(&d, 500.);
    let m = mid.nodes["r"].transform.0;
    assert!(
        m[0].abs() < 1e-12
            && (m[1] - 1.).abs() < 1e-12
            && (m[2] + 1.).abs() < 1e-12
            && m[3].abs() < 1e-12
    );
    assert!(mid.nodes["r"].transform.inverse().is_ok());
    assert_eq!(mid.nodes["r"].opacity, 0.625);
    assert_eq!(d, original);
    assert_eq!(
        Pose::from(&sample(&d, 0.).nodes["r"]),
        d.animations[0].tracks[0].keyframes[0].value
    );
    assert_eq!(
        Pose::from(&sample(&d, 1000.).nodes["r"]),
        d.animations[0].tracks[0].keyframes[1].value
    );
    assert_eq!(sample(&d, 375.), sample(&d, 375.));
}

#[test]
fn unmanaged_srgb_alpha_animation_preserves_transparency_without_parsing_as_hex() {
    let mut doc = animated();
    doc.animations[0].tracks[0].keyframes[0].value.fills[0].color =
        "color(srgb 1 0 0 / 0.25)".into();
    doc.animations[0].tracks[0].keyframes[1].value.fills[0].color = "#ff0000".into();
    let sampled = sample(&doc, 500.);
    let color =
        futureox_design_kernel::color::unmanaged_straight(&sampled.nodes["r"].fills[0].color)
            .unwrap();
    assert_eq!(color, [1., 0., 0., 0.625]);
    assert!(sampled.color_management.is_none());
}
#[test]
fn easing_curves_are_absolute_time_and_handle_all_damping_regimes() {
    let linear = Easing::Cubic {
        x1: 0.,
        y1: 0.,
        x2: 1.,
        y2: 1.,
    };
    for t in [0.01, 0.1, 0.3, 0.7, 0.99] {
        assert!((linear.sample(t, 1000.) - t).abs() < 1e-12);
    }
    let ease = Easing::Cubic {
        x1: 0.42,
        y1: 0.,
        x2: 0.58,
        y2: 1.,
    };
    assert!((ease.sample(0.5, 1000.) - 0.5).abs() < 1e-12);
    assert!(ease.sample(0.25, 1000.) < 0.25);
    for damping in [0., 10., 20., 40., 100000.] {
        let e = Easing::Spring {
            mass: 1.,
            stiffness: 100.,
            damping,
            velocity: 0.,
        };
        e.validate().unwrap();
        assert_eq!(e.sample(0., 1000.), 0.);
        assert_eq!(e.sample(1., 1000.), 1.);
        for i in 1..100 {
            assert!(e.sample(i as f64 / 100., 1000.).is_finite());
        }
    }
    assert!(
        Easing::Spring {
            mass: 1.,
            stiffness: 100.,
            damping: 10.,
            velocity: 0.
        }
        .sample(0.4, 1000.)
            > 1.
    );
    assert_eq!(Easing::Hold.sample(0.99, 1000.), 0.);
    assert_eq!(Easing::Hold.sample(1., 1000.), 1.);
}
#[test]
fn delay_loop_and_alternate_have_defined_boundary_samples() {
    let mut d = animated();
    d.animations[0].delay_ms = 200.;
    assert_eq!(sample(&d, 100.), sample(&d, 200.));
    let end = sample(&d, 1200.);
    d.animations[0].repeat = Repeat::Alternate;
    assert_eq!(
        Pose::from(&sample(&d, 1200.).nodes["r"]),
        Pose::from(&end.nodes["r"])
    );
    assert_eq!(sample(&d, 700.), sample(&d, 1700.));
    assert_eq!(sample(&d, 2200.), sample(&d, 200.));
    d.animations[0].repeat = Repeat::Loop;
    assert_eq!(sample(&d, 200.), sample(&d, 1200.));
    assert_eq!(sample(&d, 700.), sample(&d, 2700.));
}
#[test]
fn invalid_tracks_and_incompatible_topology_are_rejected() {
    let base = animated();
    for mutate in [0, 1, 2, 3, 4, 5, 6] {
        let mut d = base.clone();
        match mutate {
            0 => d.animations[0].tracks[0].keyframes[1].time_ms = 0.,
            1 => d.animations[0].tracks[0].node_id = "missing".into(),
            2 => d.animations[0].duration_ms = 0.,
            3 => {
                d.animations[0].tracks[0].keyframes[1].value.transform =
                    Transform([0., 0., 0., 0., 0., 0.])
            }
            4 => d.animations[0].tracks[0].rotation_turns = i32::MIN,
            5 => {
                d.animations[0].tracks[0].keyframes[0].easing = Easing::Cubic {
                    x1: 2.,
                    y1: 0.,
                    x2: 1.,
                    y2: 1.,
                }
            }
            _ => d.animations[0].tracks[0].keyframes[1].value.effects.push(
                serde_json::from_value(json!({"kind":"blur","color":"#000000","radius":2}))
                    .unwrap(),
            ),
        };
        assert!(d.validate().is_err(), "case {mutate}");
    }
    assert!(
        animation::sample(
            &base,
            &Sample {
                clip_id: "move".into(),
                time_ms: f64::NAN
            }
        )
        .is_err()
    );
}
#[test]
fn renderer_seek_stop_and_error_recovery_restore_geometry() {
    let d = animated();
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&d).unwrap())
        .unwrap();
    let mut options:RenderOptions=serde_json::from_value(json!({"pageId":"p","width":96,"height":72,"transparent":true,"view":{"x":0,"y":0,"zoom":1},"rasterProfile":"figma"})).unwrap();
    let initial = engine.render(&options).unwrap();
    for time in [0., 1000., 500., 250., 750., 0.] {
        options.animation = Some(Sample {
            clip_id: "move".into(),
            time_ms: time,
        });
        let pixels = engine.render(&options).unwrap();
        let mut other = Engine::new();
        let mut sampled = sample(&d, time);
        sampled.animations.clear();
        other
            .load_document(&serde_json::to_string(&sampled).unwrap())
            .unwrap();
        let mut plain = options.clone();
        plain.animation = None;
        assert_eq!(pixels, other.render(&plain).unwrap());
    }
    options.animation = Some(Sample {
        clip_id: "missing".into(),
        time_ms: 0.,
    });
    assert!(engine.render(&options).is_err());
    options.animation = None;
    assert_eq!(initial, engine.render(&options).unwrap());
    engine
        .load_document(&serde_json::to_string(&document()).unwrap())
        .unwrap();
    assert_eq!(initial, engine.render(&options).unwrap());
}

// Keep GPU-scene compilation outside CPU-only acceptance runs.
#[test]
fn gpu_compile_animation_then_document_reload_restores_geometry() {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&animated()).unwrap())
        .unwrap();
    let mut options: RenderOptions = serde_json::from_value(json!({"pageId":"p","width":96,"height":72,"transparent":true,"view":{"x":0,"y":0,"zoom":1},"rasterProfile":"figma"})).unwrap();
    let initial = engine.render(&options).unwrap();
    options.animation = Some(Sample {
        clip_id: "move".into(),
        time_ms: 500.,
    });
    engine.compile_gpu(&options).unwrap();
    engine
        .load_document(&serde_json::to_string(&document()).unwrap())
        .unwrap();
    options.animation = None;
    assert_eq!(initial, engine.render(&options).unwrap());
}

fn spacing_document() -> (Document, Pose, Pose) {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 37,
        "id": "d",
        "name": "spacing",
        "pages": [{"id":"p","name":"p","background":"#ffffff","children":["board"]}],
        "nodes": {
            "board": {
                "id":"board","kind":"frame","name":"Board","width":392,"height":96,
                "transform":[1,0,0,1,-109,0],
                "layout":{"mode":"horizontal","gap":24,"lineGap":0,"padding":[0,0,0,0],"justify":"start","align":"start"},
                "fills":[{"kind":"solid","color":"#ffffff"}],
                "children":["a","b","c"]
            },
            "a":{"id":"a","kind":"rectangle","width":40,"height":40,"fills":[{"kind":"solid","color":"#2244aa"}]},
            "b":{"id":"b","kind":"rectangle","width":40,"height":40,"fills":[{"kind":"solid","color":"#cc3344"}]},
            "c":{"id":"c","kind":"rectangle","width":20,"height":40,"fills":[{"kind":"solid","color":"#22aa66"}]}
        }
    })).unwrap();
    let fonts = futureox_design_kernel::font::Fonts::new();
    futureox_design_kernel::layout::resolve(&mut doc, &fonts).unwrap();
    assert!((doc.nodes["board"].transform.0[4] + 109.).abs() < 1e-6);
    assert!(
        (doc.nodes["b"].transform.0[4] - 64.).abs() < 1e-6,
        "gap 24 places the second child"
    );
    let start = Pose::from(&doc.nodes["board"]);
    doc.nodes.get_mut("board").unwrap().transform.0[4] = -69.;
    let layout = doc.nodes.get_mut("board").unwrap().layout.as_mut().unwrap();
    layout.gap = 72.;
    // [top, right, bottom, left]. Left inset stays static while gap is keyed.
    layout.padding = [0., 0., 0., 5.];
    futureox_design_kernel::layout::resolve(&mut doc, &fonts).unwrap();
    let middle = Pose::from(&doc.nodes["board"]);
    assert_eq!(start.layout_gap, Some(24.));
    assert_eq!(middle.layout_gap, Some(72.));
    assert_ne!(middle.layout_gap, start.layout_gap);
    doc.animations = vec![Clip {
        id: "move".into(),
        name: "Move".into(),
        page_id: "p".into(),
        motion: None,
        motion_blur: None,
        duration_ms: 1000.,
        delay_ms: 0.,
        repeat: Repeat::Once,
        tracks: vec![Track {
            node_id: "board".into(),
            rotation_turns: 0,
            motion_path: None,
            keyframes: vec![
                Keyframe {
                    time_ms: 0.,
                    value: start.clone(),
                    easing: Easing::Linear,
                },
                Keyframe {
                    time_ms: 500.,
                    value: middle.clone(),
                    easing: Easing::Linear,
                },
                Keyframe {
                    time_ms: 1000.,
                    value: start.clone(),
                    easing: Easing::Linear,
                },
            ],
        }],
    }];
    doc.validate().unwrap();
    (doc, start, middle)
}

#[test]
fn recorded_layout_spacing_reflows_children_and_survives_reopen() {
    let (doc, start, middle) = spacing_document();
    let original = doc.clone();
    let at = |time: f64| sample(&doc, time);
    let at0 = at(0.);
    let at250 = at(250.);
    let at500 = at(500.);
    let at1000 = at(1000.);
    assert_eq!(
        doc, original,
        "sampling must not rewrite the static document"
    );
    assert!((doc.nodes["board"].layout.as_ref().unwrap().gap - 72.).abs() < 1e-9);
    assert_eq!(
        doc.nodes["board"].layout.as_ref().unwrap().padding,
        [0., 0., 0., 5.]
    );
    // Static padding stays on the node. Only the keyframed gap changes.
    for sampled in [&at0, &at250, &at500, &at1000] {
        let layout = sampled.nodes["board"].layout.as_ref().unwrap();
        assert_eq!(layout.padding, [0., 0., 0., 5.]);
        assert_eq!(
            layout.mode,
            futureox_design_kernel::layout::Flow::Horizontal
        );
    }
    let child_x = |doc: &Document| doc.nodes["b"].transform.0[4];
    assert!(
        (child_x(&at0) - 69.).abs() < 1e-6,
        "gap 24 plus static padding"
    );
    assert!((child_x(&at250) - 93.).abs() < 1e-6, "interpolated gap 48");
    assert!((child_x(&at500) - 117.).abs() < 1e-6, "gap 72");
    assert!((child_x(&at1000) - 69.).abs() < 1e-6);
    assert!((at0.nodes["board"].transform.0[4] + 109.).abs() < 1e-6);
    assert!((at250.nodes["board"].transform.0[4] + 89.).abs() < 1e-6);
    assert!((at500.nodes["board"].transform.0[4] + 69.).abs() < 1e-6);
    assert_eq!(Pose::from(&at0.nodes["board"]), start);
    assert_eq!(Pose::from(&at500.nodes["board"]), middle);
    let bytes = futureox_design_kernel::binfmt::encode(&doc);
    let reopened = futureox_design_kernel::binfmt::decode(&bytes).unwrap();
    let gaps: Vec<_> = reopened.animations[0].tracks[0]
        .keyframes
        .iter()
        .map(|key| key.value.layout_gap)
        .collect();
    assert_eq!(gaps, vec![Some(24.), Some(72.), Some(24.)]);
    assert!((reopened.nodes["board"].layout.as_ref().unwrap().gap - 72.).abs() < 1e-9);
    let authored = serde_json::to_string(&doc).unwrap();
    let portable = futureox_design_kernel::binfmt::encode_authored_json(&authored).unwrap();
    let restored: Document = serde_json::from_str(
        &futureox_design_kernel::binfmt::decode_authored_json(&portable).unwrap(),
    )
    .unwrap();
    assert_eq!(
        restored.animations[0].tracks[0].keyframes[1]
            .value
            .layout_gap,
        Some(72.)
    );
    let mut legacy = doc.clone();
    for key in &mut legacy.animations[0].tracks[0].keyframes {
        key.value.layout_gap = None;
    }
    let held = sample(&legacy, 0.);
    assert!(
        (held.nodes["b"].transform.0[4] - doc.nodes["b"].transform.0[4]).abs() < 1e-6,
        "clips without spacing keep the resolved static layout"
    );
    assert!((held.nodes["board"].layout.as_ref().unwrap().gap - 72.).abs() < 1e-9);
    assert!((held.nodes["board"].transform.0[4] + 109.).abs() < 1e-6);
    let mut too_old = doc.clone();
    too_old.schema_version = 36;
    assert!(too_old.validate().unwrap_err().contains("schema 37"));
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let mut options: RenderOptions = serde_json::from_value(json!({
        "pageId":"p","width":480,"height":120,"transparent":true,
        "view":{"x":-160.,"y":-16.,"zoom":1.},"rasterProfile":"figma"
    }))
    .unwrap();
    let mut pixels_at = |time: f64| {
        options.animation = Some(Sample {
            clip_id: "move".into(),
            time_ms: time,
        });
        engine.render(&options).unwrap()
    };
    let preview_start = pixels_at(0.);
    let preview_mid = pixels_at(500.);
    assert_ne!(
        preview_start, preview_mid,
        "preview time must move the spaced children"
    );
    let mut sampled = at(0.);
    sampled.animations.clear();
    let mut other = Engine::new();
    other
        .load_document(&serde_json::to_string(&sampled).unwrap())
        .unwrap();
    let mut plain = options.clone();
    plain.animation = None;
    assert_eq!(preview_start, other.render(&plain).unwrap());
}

#[test]
fn spacing_reflow_moves_tracked_children_with_the_sampled_gap() {
    let (mut doc, _, _) = spacing_document();
    let tracked = Pose::from(&doc.nodes["b"]);
    // Recording descendants creates position tracks for flow children too.
    // Those tracks must not restore static coordinates over the gap reflow.
    assert!((tracked.transform.0[4] - 117.).abs() < 1e-6);
    doc.animations[0].tracks.push(Track {
        node_id: "b".into(),
        rotation_turns: 0,
        motion_path: None,
        keyframes: vec![
            Keyframe {
                time_ms: 0.,
                value: tracked.clone(),
                easing: Easing::Linear,
            },
            Keyframe {
                time_ms: 500.,
                value: tracked.clone(),
                easing: Easing::Linear,
            },
            Keyframe {
                time_ms: 1000.,
                value: tracked,
                easing: Easing::Linear,
            },
        ],
    });
    doc.validate().unwrap();
    let at0 = sample(&doc, 0.);
    let at500 = sample(&doc, 500.);
    assert!((at0.nodes["b"].transform.0[4] - 69.).abs() < 1e-6);
    assert!((at500.nodes["b"].transform.0[4] - 117.).abs() < 1e-6);
    assert!((at0.nodes["c"].transform.0[4] - 133.).abs() < 1e-6);
    assert!((at500.nodes["c"].transform.0[4] - 229.).abs() < 1e-6);
    assert!((doc.nodes["b"].transform.0[4] - 117.).abs() < 1e-6);
}

#[test]
fn spacing_reflow_updates_hug_frame_size_with_tracked_children() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 37,
        "id": "d",
        "name": "hug-spacing",
        "pages": [{"id":"p","name":"p","background":"#ffffff","children":["board"]}],
        "nodes": {
            "board": {
                "id":"board","kind":"frame","name":"Board","width":148,"height":40,
                "transform":[1,0,0,1,0,0],
                "layout":{"mode":"horizontal","gap":24,"lineGap":0,"padding":[0,0,0,0],"justify":"start","align":"start"},
                "sizing":{"width":"hug","height":"hug"},
                "fills":[],"children":["a","b"]
            },
            "a":{"id":"a","kind":"rectangle","width":40,"height":40,"fills":[{"kind":"solid","color":"#2244aa"}]},
            "b":{"id":"b","kind":"rectangle","width":40,"height":40,"fills":[{"kind":"solid","color":"#cc3344"}]}
        }
    })).unwrap();
    let fonts = futureox_design_kernel::font::Fonts::new();
    futureox_design_kernel::layout::resolve(&mut doc, &fonts).unwrap();
    assert!((doc.nodes["board"].width - 104.).abs() < 1e-6);
    let start = Pose::from(&doc.nodes["board"]);
    let mut middle = start.clone();
    middle.layout_gap = Some(64.);
    doc.animations = vec![Clip {
        id: "move".into(),
        name: "Spacing".into(),
        page_id: "p".into(),
        motion: None,
        motion_blur: None,
        duration_ms: 1000.,
        delay_ms: 0.,
        repeat: Repeat::Once,
        tracks: vec![
            Track {
                node_id: "board".into(),
                rotation_turns: 0,
                motion_path: None,
                keyframes: vec![
                    Keyframe { time_ms: 0., value: start, easing: Easing::Linear },
                    Keyframe { time_ms: 1000., value: middle, easing: Easing::Linear },
                ],
            },
            Track {
                node_id: "b".into(),
                rotation_turns: 0,
                motion_path: None,
                keyframes: vec![
                    Keyframe { time_ms: 0., value: Pose::from(&doc.nodes["b"]), easing: Easing::Linear },
                    Keyframe { time_ms: 1000., value: Pose::from(&doc.nodes["b"]), easing: Easing::Linear },
                ],
            },
        ],
    }];
    doc.validate().unwrap();
    let at0 = sample(&doc, 0.);
    let at500 = sample(&doc, 500.);
    assert!((at0.nodes["board"].width - 104.).abs() < 1e-6);
    assert!((at500.nodes["board"].width - 124.).abs() < 1e-6, "Hug width follows gap 44");
    assert!((at500.nodes["b"].transform.0[4] - 84.).abs() < 1e-6, "tracked child follows Hug layout");
}

#[test]
fn animated_spatial_schema_survives_node_removal_and_round_trips() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 24,
        "id": "d",
        "name": "spatial-schema",
        "pages": [{"id":"p","name":"p","background":"#ffffff","children":["r"]}],
        "nodes": {"r":{"id":"r","kind":"frame","width":100,"height":80,
            "spatial":{"pose":{"rotateX":0,"rotateY":20,"rotateZ":0,"depth":0,
                "origin":[0.5,0.5],"backfaceVisible":true,"visible":true}}}}
    })).unwrap();
    let pose = Pose::from(&doc.nodes["r"]);
    assert!(pose.spatial.is_some());
    doc.animations = vec![Clip {
        id: "move".into(),
        name: "Move".into(),
        page_id: "p".into(),
        motion: None,
        motion_blur: None,
        duration_ms: 1000.,
        delay_ms: 0.,
        repeat: Repeat::Once,
        tracks: vec![Track {
            node_id: "r".into(),
            rotation_turns: 0,
            motion_path: None,
            keyframes: vec![
                Keyframe { time_ms: 0., value: pose.clone(), easing: Easing::Linear },
                Keyframe { time_ms: 1000., value: pose, easing: Easing::Linear },
            ],
        }],
    }];
    // Deleting the last layer's spatial effect leaves the animated pose behind.
    doc.nodes.get_mut("r").unwrap().spatial = None;
    doc.validate().unwrap();
    assert_eq!(doc.spatial_schema_version(), 24);
    assert!(!doc.normalize_spatial_schema());
    assert_eq!(doc.schema_version, 24);
    let encoded = futureox_design_kernel::binfmt::encode(&doc);
    let decoded = futureox_design_kernel::binfmt::decode(&encoded).unwrap();
    assert_eq!(decoded.schema_version, 24);
    decoded.validate().unwrap();
    doc.animations.clear();
    assert!(doc.normalize_spatial_schema());
    assert_eq!(doc.schema_version, 23);
}

#[test]
fn flip_keyframes_interpolate_through_a_collapsed_axis_and_keep_invertible_samples() {
    let mut d = document();
    let a = Pose::from(&d.nodes["r"]);
    let mut b = a.clone();
    b.transform = Transform([-1., 0., 0., 1., 32.125, 9.375]);
    d.animations = vec![Clip {
        id: "flip".into(),
        name: "Flip".into(),
        page_id: "p".into(),
        motion: None,
        motion_blur: None,
        duration_ms: 1000.,
        delay_ms: 0.,
        repeat: Repeat::Once,
        tracks: vec![Track {
            node_id: "r".into(),
            rotation_turns: 0,
            motion_path: None,
            keyframes: vec![
                Keyframe {
                    time_ms: 0.,
                    value: a.clone(),
                    easing: Easing::Linear,
                },
                Keyframe {
                    time_ms: 1000.,
                    value: b.clone(),
                    easing: Easing::Linear,
                },
            ],
        }],
    }];
    d.validate().unwrap();
    let at = |time_ms: f64| {
        animation::sample(
            &d,
            &Sample {
                clip_id: "flip".into(),
                time_ms,
            },
        )
        .unwrap()
        .0
    };
    // The flip is continuous and reaches the exact authored endpoint.
    let quarter = at(250.);
    assert!((quarter.nodes["r"].transform.0[0] - 0.5).abs() < 1e-6);
    let midpoint = at(500.);
    assert!(midpoint.nodes["r"].transform.0[0].abs() < 1e-3);
    let three_quarter = at(750.);
    assert!((three_quarter.nodes["r"].transform.0[0] + 0.5).abs() < 1e-6);
    assert_eq!(at(1000.).nodes["r"].transform.0, b.transform.0);
}

#[test]
fn visibility_keyframes_are_compatible_and_step_at_the_next_keyframe() {
    let mut d = document();
    let node = d.nodes.get_mut("r").unwrap();
    node.strokes = serde_json::from_value(json!([{
        "paint":{"kind":"solid","color":"#331122","visible":false},"width":2
    }]))
    .unwrap();
    node.effects = serde_json::from_value(json!([{
        "kind":"shadow","color":"#000000","visible":false,"radius":4
    }]))
    .unwrap();
    let a = Pose::from(&d.nodes["r"]);
    let mut b = a.clone();
    b.fills[0].visible = false;
    b.strokes[0].visible = false;
    b.strokes[0].paint.visible = true;
    b.effects[0].visible = true;
    b.opacity = 0.5;
    d.animations = vec![Clip {
        id: "fade".into(),
        name: "Fade".into(),
        page_id: "p".into(),
        motion: None,
        motion_blur: None,
        duration_ms: 1000.,
        delay_ms: 0.,
        repeat: Repeat::Once,
        tracks: vec![Track {
            node_id: "r".into(),
            rotation_turns: 0,
            motion_path: None,
            keyframes: vec![
                Keyframe {
                    time_ms: 0.,
                    value: a,
                    easing: Easing::Linear,
                },
                Keyframe {
                    time_ms: 1000.,
                    value: b,
                    easing: Easing::Linear,
                },
            ],
        }],
    }];
    d.validate().unwrap();
    let before = animation::sample(
        &d,
        &Sample {
            clip_id: "fade".into(),
            time_ms: 999.,
        },
    )
    .unwrap()
    .0;
    assert_eq!(before.nodes["r"].fills[0].visible, true);
    assert!(before.nodes["r"].strokes[0].visible);
    assert!(!before.nodes["r"].strokes[0].paint.visible);
    assert!(!before.nodes["r"].effects[0].visible);
    assert!((before.nodes["r"].opacity - 0.5005).abs() < 1e-3);
    let after = animation::sample(
        &d,
        &Sample {
            clip_id: "fade".into(),
            time_ms: 1000.,
        },
    )
    .unwrap()
    .0;
    assert_eq!(after.nodes["r"].fills[0].visible, false);
    assert!(!after.nodes["r"].strokes[0].visible);
    assert!(after.nodes["r"].strokes[0].paint.visible);
    assert!(after.nodes["r"].effects[0].visible);
    assert!((after.nodes["r"].opacity - 0.5).abs() < 1e-6);
}

#[test]
fn patch_while_animation_preview_active_rebases_on_edited_document() {
    let d = animated();
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&d).unwrap())
        .unwrap();
    let mut options: RenderOptions = serde_json::from_value(json!({
        "pageId":"p","width":96,"height":72,"transparent":true,
        "view":{"x":0,"y":0,"zoom":1},"rasterProfile":"analytic"
    }))
    .unwrap();
    let initial = engine.render(&options).unwrap();
    options.animation = Some(Sample {
        clip_id: "move".into(),
        time_ms: 500.,
    });
    let preview = engine.render(&options).unwrap();
    assert_ne!(preview, initial);

    let mut edited = d.clone();
    edited.nodes.get_mut("r").unwrap().transform.0[4] = 40.125;
    edited.nodes.get_mut("r").unwrap().fills[0].color = "#22cc88".into();
    edited.animations[0].tracks[0].keyframes[1].value.opacity = 0.45;
    let patch = futureox_design_kernel::editing::DocumentPatch::between(&d, &edited).unwrap();
    engine.apply_document_patch_with_damage(&patch).unwrap();

    options.animation = None;
    let stopped = engine.render(&options).unwrap();
    let mut fresh_edited = Engine::new();
    fresh_edited
        .load_document(&serde_json::to_string(&edited).unwrap())
        .unwrap();
    assert_eq!(stopped, fresh_edited.render(&options).unwrap());

    options.animation = Some(Sample {
        clip_id: "move".into(),
        time_ms: 500.,
    });
    let resumed = engine.render(&options).unwrap();
    let mut fresh_preview = Engine::new();
    fresh_preview
        .load_document(&serde_json::to_string(&edited).unwrap())
        .unwrap();
    assert_eq!(resumed, fresh_preview.render(&options).unwrap());

    let mut removed = edited.clone();
    removed.animations.clear();
    let remove_patch =
        futureox_design_kernel::editing::DocumentPatch::between(&edited, &removed).unwrap();
    engine.apply_document_patch_with_damage(&remove_patch).unwrap();
    assert!(engine.render(&options).is_err());
    options.animation = None;
    let mut fresh_removed = Engine::new();
    fresh_removed
        .load_document(&serde_json::to_string(&removed).unwrap())
        .unwrap();
    assert_eq!(
        engine.render(&options).unwrap(),
        fresh_removed.render(&options).unwrap()
    );
}

#[test]
fn animation_page_mismatch_error_recovers_after_clearing_request() {
    let mut d = animated();
    let mut second = d.pages[0].clone();
    second.id = "p2".into();
    second.children.clear();
    d.pages.push(second);
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&d).unwrap())
        .unwrap();
    let mut options: RenderOptions = serde_json::from_value(json!({
        "pageId":"p2","width":64,"height":48,"transparent":true,
        "view":{"x":0,"y":0,"zoom":1},"rasterProfile":"analytic"
    }))
    .unwrap();
    let before = engine.render(&options).unwrap();
    options.animation = Some(Sample {
        clip_id: "move".into(),
        time_ms: 250.,
    });
    let error = engine.render(&options).unwrap_err();
    assert!(error.contains("another page"), "{error}");
    options.animation = None;
    assert_eq!(engine.render(&options).unwrap(), before);
}
