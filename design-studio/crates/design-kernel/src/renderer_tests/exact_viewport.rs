use super::*;
use serde_json::json;

fn analytic(x: f64, width: u32, height: u32) -> RenderOptions {
    RenderOptions {
        page_id: "p".into(),
        width,
        height,
        view: View { x, y: 0., zoom: 1. },
        transparent: false,
        grid: false,
        pixel_preview: None,
        animation: None,
        raster_profile: crate::fidelity::RasterProfile::Analytic,
        interactive_effects: false,
        checkerboard: false,
    }
}

#[test]
fn exact_viewport_cache_keeps_two_recent_cameras_within_the_byte_budget() {
    let mut engine = Engine::new();
    let frame = vec![7u8; 2048 * 1024 * 4];
    for x in [0., -1., -2.] {
        engine.remember_exact_viewport(&analytic(x, 2048, 1024), &frame).unwrap();
    }
    assert_eq!(engine.exact_viewports.len(), 2);
    assert_eq!(engine.exact_viewport_bytes(), 2 * frame.len());
    assert!(engine.exact_viewport_bytes() <= EXACT_VIEWPORT_BYTES);
    assert!(engine.recall_exact_viewport(&analytic(0., 2048, 1024)).is_none());
    assert!(engine.recall_exact_viewport(&analytic(-1., 2048, 1024)).is_some());
    assert!(engine.recall_exact_viewport(&analytic(-2., 2048, 1024)).is_some());
}

#[test]
fn exact_viewport_cache_evicts_before_it_can_exceed_the_byte_budget() {
    let mut engine = Engine::new();
    let large = vec![1u8; 4096 * 1536 * 4];
    engine.remember_exact_viewport(&analytic(0., 4096, 1536), &large).unwrap();
    let small = vec![2u8; 3072 * 1024 * 4];
    engine.remember_exact_viewport(&analytic(-1., 3072, 1024), &small).unwrap();
    assert_eq!(engine.exact_viewports.len(), 1);
    assert_eq!(engine.exact_viewport_bytes(), small.len());
    assert!(engine.recall_exact_viewport(&analytic(0., 4096, 1536)).is_none());
    assert!(engine.recall_exact_viewport(&analytic(-1., 3072, 1024)).is_some());

    // A frame at the exact byte ceiling is admitted alone; a larger frame is
    // refused and leaves the previous frame untouched.
    let ceiling = vec![3u8; 8192 * 1024 * 4];
    engine.remember_exact_viewport(&analytic(-2., 8192, 1024), &ceiling).unwrap();
    assert_eq!(engine.exact_viewports.len(), 1);
    assert_eq!(engine.exact_viewport_bytes(), ceiling.len());
    let mut oversized = analytic(-3., 8192, 1024);
    oversized.height = 1025;
    engine.remember_exact_viewport(&oversized, &vec![4u8; 8192 * 1025 * 4]).unwrap();
    assert_eq!(engine.exact_viewports.len(), 1);
    assert_eq!(engine.exact_viewport_bytes(), ceiling.len());
}

#[test]
fn exact_viewport_cache_rejects_a_mismatched_or_edited_frame() {
    let mut engine = Engine::new();
    let options = analytic(0., 64, 48);
    engine.remember_exact_viewport(&options, &[9u8; 10]).unwrap();
    assert!(engine.exact_viewports.is_empty(), "a partial buffer is not a frame");
    let frame = vec![5u8; 64 * 48 * 4];
    engine.remember_exact_viewport(&options, &frame).unwrap();
    assert!(engine.recall_exact_viewport(&options).is_some());
    engine.geo_revision += 1;
    assert!(engine.recall_exact_viewport(&options).is_none(), "an edit invalidates the camera");
    engine.set_text_quantization(true);
    assert!(engine.exact_viewports.is_empty(), "quantisation changes glyph pixels without a revision");
}

fn viewport_engine() -> Engine {
    let mut engine = Engine::new();
    engine
        .load_document(
            &json!({
                "schemaVersion": 1, "id": "d", "name": "gates",
                "pages": [{"id": "p", "name": "p", "children": ["r"], "background": "#ffffff"}],
                "nodes": {"r": {"id": "r", "kind": "rectangle",
                    "transform": [1, 0, 0, 1, 8., 8.], "width": 32., "height": 24.,
                    "fills": [{"kind": "solid", "color": "#3366aa"}]}}
            })
            .to_string(),
        )
        .unwrap();
    engine
}

#[test]
fn small_analytic_png_keeps_the_exact_viewport() {
    let options = analytic(-12., 128, 96);
    let mut engine = viewport_engine();
    let oracle = viewport_engine().render_unretained(&options).unwrap();
    let png = engine.render_png(&options).unwrap();
    assert_eq!(png, crate::export::encode_rgba(options.width, options.height, &oracle).unwrap());
    assert!(engine.tiled_renderer().is_none(), "PNG export must keep the viewport path");

    let mut engine = viewport_engine();
    assert_eq!(engine.render(&options).unwrap(), oracle);
    assert!(engine.tiled_renderer().is_none(), "display tiling requires an explicit opt-in");

    #[cfg(not(target_arch = "wasm32"))]
    {
        assert_eq!(engine.render_display_with_tiles(&options).unwrap(), oracle);
        assert!(engine.tiled_renderer().is_some());
        assert_eq!(engine.render_png(&options).unwrap(), png);
    }
}

#[test]
fn backdrop_viewport_matches_full_render_and_cancel_keeps_the_last_frame() {
    let mut engine = Engine::new();
    engine.load_document(&json!({
        "schemaVersion": 1, "id": "d", "name": "backdrop",
        "pages": [{"id": "p", "name": "p", "children": ["ink", "blur"], "background": "#ffffff"}],
        "nodes": {
            "ink": {"id": "ink", "kind": "rectangle", "width": 25, "height": 58,
                "fills": [{"kind": "solid", "color": "#3366aa"}]},
            "blur": {"id": "blur", "kind": "rectangle", "width": 44, "height": 36,
                "transform": [1, 0, 0, 1, 13, 6], "fills": [],
                "effects": [{"kind": "background-blur", "radius": 6, "color": "#000000", "visible": true}]}
        }
    }).to_string()).unwrap();
    let first = analytic(0., 64, 64);
    let pan = analytic(-9., 64, 64);
    let expected = engine.render_unretained(&first).unwrap();
    let assembled = engine.render_tiled_frame(&first, None).unwrap();
    assert!(assembled.exact_viewport);
    assert_eq!(assembled.visible_tiles, 0);
    assert_eq!(assembled.rgba, expected);
    assert_eq!(engine.recall_exact_viewport(&first), Some(expected));
    let reply = crate::render_cancellation::with_probe(|| true,
        || engine.render_tiled_frame(&pan, Some(&[])));
    assert_eq!(reply.err().as_deref(), Some("PREVIEW_CANCELLED"));
    assert_eq!(engine.exact_viewports.len(), 1);
    let expected_pan = engine.render_unretained(&pan).unwrap();
    assert_eq!(engine.render_exact(&pan).unwrap(), expected_pan);
    assert_eq!(engine.render_tiled_frame(&pan, None).unwrap().rgba, expected_pan);
}

#[test]
fn exact_viewport_path_is_limited_to_integer_analytic_cameras() {
    let mut engine = viewport_engine();
    assert!(engine.integer_bucket_residency(&analytic(0., 128, 96)));

    let mut figma = analytic(0., 128, 96);
    figma.raster_profile = crate::fidelity::RasterProfile::FigmaSubpixel;
    engine.render_exact(&figma).unwrap();
    assert!(engine.exact_viewports.is_empty(), "Figma subpixel keeps the tiled batch");

    assert!(!engine.integer_bucket_residency(&analytic(0.5, 128, 96)));
    let mut checkerboard = analytic(0., 128, 96);
    checkerboard.checkerboard = true;
    assert!(!engine.integer_bucket_residency(&checkerboard));
    assert!(!engine.integer_bucket_residency(&analytic(0., 8192, 1025)));
    assert!(engine.integer_bucket_residency(&analytic(0., 8192, 1024)));
}

#[test]
fn cancelled_exact_cache_hits_keep_the_last_valid_viewport() {
    use crate::render_cancellation::with_probe;
    use std::{cell::Cell, rc::Rc};

    let mut engine = viewport_engine();
    let camera = analytic(0., 64, 64);
    let expected = engine.render(&camera).unwrap();
    assert_eq!(expected.len(), 64 * 64 * 4);
    assert_eq!(engine.exact_viewports.len(), 1);

    for cancel_at in [1, 2] {
        // Keep a completed render's nonzero work visible until a cache replay succeeds.
        engine.render_unretained(&analytic(0., 32, 24)).unwrap();
        assert!(engine.stats().allocated_layer_pixels > 0);
        let previous_stats = serde_json::to_value(engine.stats()).unwrap();
        // The second check is after copying the already-rendered bytes.
        let count = Rc::new(Cell::new(0));
        let reply = with_probe(
            {
                let count = Rc::clone(&count);
                move || {
                    let previous = count.get();
                    count.set(previous + 1);
                    previous + 1 >= cancel_at
                }
            },
            || engine.render(&camera),
        );
        assert_eq!(reply.err().as_deref(), Some("PREVIEW_CANCELLED"));
        assert_eq!(count.get(), cancel_at);
        assert_eq!(serde_json::to_value(engine.stats()).unwrap(), previous_stats);
        assert_eq!(engine.exact_viewports.len(), 1);
        assert_eq!(engine.exact_viewports[0].bytes, expected);
        assert_eq!(engine.render(&camera).unwrap(), expected);
        assert_eq!(engine.stats().allocated_layer_pixels, 0);
    }
}

#[test]
fn cancelling_a_cold_exact_viewport_does_not_publish_or_evict() {
    use crate::render_cancellation::with_probe;
    use std::{cell::Cell, rc::Rc};

    // A third successful camera would evict the oldest live viewport. An
    // integer pan reuses the previous exact frame, so its checkpoint count is
    // the pan path, not a cold unretained raster. Cancelling any of those
    // checkpoints must not publish the new camera or evict a live one.
    let first = analytic(0., 64, 64);
    let second = analytic(-4., 64, 64);
    let cold = analytic(-8., 64, 64);
    let mut oracle = viewport_engine();
    let first_pixels = oracle.render(&first).unwrap();
    let second_pixels = oracle.render(&second).unwrap();
    let cold_pixels = oracle.render_unretained(&cold).unwrap();
    let pan_checks = Rc::new(Cell::new(0));
    {
        let mut warmed = viewport_engine();
        warmed.render(&first).unwrap();
        warmed.render(&second).unwrap();
        with_probe(
            {
                let pan_checks = Rc::clone(&pan_checks);
                move || {
                    pan_checks.set(pan_checks.get() + 1);
                    false
                }
            },
            || warmed.render(&cold),
        )
        .unwrap();
    }
    assert!(pan_checks.get() >= 2, "pan publish still has a checkpoint before the store");
    assert_ne!(first_pixels, second_pixels);
    assert_ne!(second_pixels, cold_pixels);

    for (phase, cancel_at) in [
        ("before raster", 1),
        ("before publishing staged bytes", pan_checks.get()),
    ] {
        let mut engine = viewport_engine();
        assert_eq!(engine.render(&first).unwrap(), first_pixels);
        assert_eq!(engine.render(&second).unwrap(), second_pixels);
        assert_eq!(engine.exact_viewports.len(), 2);
        let steps = Rc::new(Cell::new(0));
        let reply = with_probe(
            {
                let steps = Rc::clone(&steps);
                move || {
                    steps.set(steps.get() + 1);
                    steps.get() >= cancel_at
                }
            },
            || engine.render(&cold),
        );
        assert_eq!(reply.err().as_deref(), Some("PREVIEW_CANCELLED"), "{phase}");
        assert_eq!(steps.get(), cancel_at, "{phase}");
        assert_eq!(engine.exact_viewports.len(), 2, "{phase}");
        assert_eq!(engine.recall_exact_viewport(&first).as_ref(), Some(&first_pixels));
        assert_eq!(engine.recall_exact_viewport(&second).as_ref(), Some(&second_pixels));
        assert!(engine.recall_exact_viewport(&cold).is_none(), "{phase}");

        assert_eq!(engine.render(&cold).unwrap(), cold_pixels);
        assert!(engine.recall_exact_viewport(&first).is_none());
        assert_eq!(engine.recall_exact_viewport(&cold).as_ref(), Some(&cold_pixels));
    }
}

#[test]
fn cancellable_exact_cache_staging_respects_the_existing_byte_budget() {
    use crate::render_cancellation::with_probe;

    let mut engine = viewport_engine();
    let large_camera = analytic(0., 8192, 1024);
    let large_frame = vec![42; EXACT_VIEWPORT_BYTES];
    engine.remember_exact_viewport(&large_camera, &large_frame).unwrap();
    let camera = analytic(-4., 64, 64);
    let expected = viewport_engine().render_unretained(&camera).unwrap();

    let observed = with_probe(|| false, || engine.render(&camera)).unwrap();
    assert_eq!(observed, expected);
    assert_eq!(engine.exact_viewports.len(), 1);
    assert_eq!(engine.exact_viewports[0].bytes, large_frame);
    assert!(engine.recall_exact_viewport(&camera).is_none());

    assert_eq!(engine.render(&camera).unwrap(), expected);
    assert!(engine.recall_exact_viewport(&large_camera).is_none());
    assert_eq!(engine.recall_exact_viewport(&camera).as_ref(), Some(&expected));
}

#[test]
fn an_over_budget_exact_viewport_falls_back_to_the_tiled_batch() {
    let mut engine = Engine::new();
    engine
        .load_document(
            &json!({
                "schemaVersion": 5, "id": "d", "name": "Budget topology",
                "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["a"]}],
                "nodes": {"a": {"id": "a", "kind": "rectangle",
                    "transform": [1, 0, 0, 1, 20., 20.], "width": 48., "height": 48.,
                    "fills": [{"kind": "solid", "color": "#cc2244"}],
                    "effects": [{"kind": "blur", "radius": 800., "color": "#000000"}]}}
            })
            .to_string(),
        )
        .unwrap();
    let options = RenderOptions {
        view: View { x: 0., y: 0., zoom: 2. },
        ..analytic(0., 256, 256)
    };
    assert!(engine.integer_bucket_residency(&options));
    // This halo cannot fit a tile either, so both routes refuse. The tiled
    // renderer must still have been opened by the exact route's fallback, and
    // no refused frame may enter the exact cache.
    let error = engine.render_exact(&options).unwrap_err();
    assert!(
        error.contains("halo exceeds") || error == "Compositing memory budget exceeded",
        "{error}"
    );
    assert!(engine.tiled_renderer().is_some(), "the exact route must try the tiled batch");
    assert!(engine.exact_viewports.is_empty(), "a fallback frame is not certified exact");
}

#[test]
fn integer_device_pan_matches_an_unretained_frame_at_the_same_sample_phase() {
    let document = json!({
        "schemaVersion": 1, "id": "pan", "name": "pan",
        "pages": [{"id": "p", "name": "p", "background": "#f4f1ea", "children": ["a", "b", "c"]}],
        "nodes": {
            "a": {"id": "a", "kind": "rectangle", "transform": [1, 0, 0, 1, -4., 6.],
                "width": 28., "height": 18.,
                "fills": [{"kind": "solid", "color": "#d4532b"}],
                "effects": [{"kind": "shadow", "radius": 6, "x": 4, "y": 3, "color": "#172033", "opacity": 0.45}]},
            "b": {"id": "b", "kind": "ellipse", "transform": [1, 0, 0, 1, 30., 8.],
                "width": 22., "height": 16.,
                "fills": [{"kind": "solid", "color": "#2f6fdd", "opacity": 0.7}],
                "strokes": [{"width": 2, "align": "center", "paint": {"kind": "solid", "color": "#102040"}}]},
            "c": {"id": "c", "kind": "rectangle", "transform": [1, 0, 0, 1, 48., 20.],
                "width": 40., "height": 30., "fills": [{"kind": "solid", "color": "#f2c14e"}]}
        }
    }).to_string();
    let mut live = Engine::new();
    let mut oracle = Engine::new();
    live.load_document(&document).unwrap();
    oracle.load_document(&document).unwrap();
    let camera = |x: f64, y: f64| RenderOptions {
        view: View { x, y, zoom: 1. },
        ..analytic(0., 96, 64)
    };
    for (x, y) in [(10.25, 4.75), (14.25, 4.75), (14.25, 1.75), (6.25, 8.75), (6.75, 8.75), (80.25, 40.75)] {
        let options = camera(x, y);
        let actual = live.render(&options).unwrap();
        let expected = oracle.render_unretained(&options).unwrap();
        assert_eq!(actual, expected, "camera {x},{y}");
        assert_eq!(live.stats().nodes, oracle.stats().nodes, "camera {x},{y} layer count");
    }
}

#[test]
fn in_place_viewport_shift_matches_the_allocating_shift() {
    for (w, h) in [(1_u32, 1_u32), (2, 3), (7, 5), (13, 9), (32, 16)] {
        let len = (w as usize) * (h as usize) * 4;
        let previous: Vec<u8> = (0..len).map(|i| (i * 37 + 11) as u8).collect();
        for dx in [-(w as i32) + 1, -1, 0, 1, w as i32 - 1] {
            for dy in [-(h as i32) + 1, -1, 0, 1, h as i32 - 1] {
                let expected = shift_viewport_bytes(&previous, w, h, dx, dy);
                let mut actual = previous.clone();
                assert!(
                    shift_viewport_bytes_in_place(&mut actual, w, h, dx, dy),
                    "w {w} h {h} dx {dx} dy {dy}"
                );
                assert_eq!(actual, expected, "w {w} h {h} dx {dx} dy {dy}");
            }
        }
    }
    // A frame that no longer describes its stride is left untouched.
    let mut wrong = vec![9_u8; 15];
    assert!(!shift_viewport_bytes_in_place(&mut wrong, 2, 2, 1, 0));
    assert_eq!(wrong, vec![9_u8; 15]);
}

#[test]
fn integer_pan_across_a_background_blur_matches_the_unretained_frame() {
    let document = json!({
        "schemaVersion": 1, "id": "blur-pan", "name": "blur-pan",
        "pages": [{"id": "p", "name": "p", "background": "#f7f4ee", "children": ["back", "lens"]}],
        "nodes": {
            "back": {"id": "back", "kind": "rectangle", "transform": [1, 0, 0, 1, -20., 8.],
                "width": 220., "height": 80.,
                "fills": [{"kind": "solid", "color": "#d4532b"}]},
            "lens": {"id": "lens", "kind": "rectangle", "transform": [1, 0, 0, 1, 24., 18.],
                "width": 90., "height": 48.,
                "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.2}],
                "effects": [{"kind": "background-blur", "radius": 6, "color": "#000000"}]}
        }
    }).to_string();
    let mut live = Engine::new();
    let mut oracle = Engine::new();
    let mut tiled = Engine::new();
    live.load_document(&document).unwrap();
    oracle.load_document(&document).unwrap();
    tiled.load_document(&document).unwrap();
    let camera = |x: f64| RenderOptions {
        view: View { x, y: 4., zoom: 1. },
        ..analytic(0., 160, 96)
    };
    let halo = live.pan_translation_halo(&camera(8.), 8, 0).unwrap();
    assert!(halo.is_some_and(|px| (1..=256).contains(&px)), "blur pan halo {halo:?}");
    for x in [0., 8., 16., 24., 24.5, 8.5, -12.] {
        let options = camera(x);
        let actual = live.render(&options).unwrap();
        let expected = oracle.render_unretained(&options).unwrap();
        assert_eq!(actual, expected, "render camera {x}");
        let assembled = tiled.render_tiled_frame(&options, None).unwrap();
        assert!(assembled.exact_viewport, "backdrop camera {x} stays on the exact viewport");
        assert_eq!(assembled.rgba, expected, "tiled camera {x}");
    }
}

#[test]
fn off_bucket_analytic_tiled_frame_caches_and_invalidates_on_edit() {
    use crate::tiled_renderer::UpdateStatus;

    let mut engine = viewport_engine();
    let options = RenderOptions {
        view: View { x: -4., y: -3., zoom: 1.25 },
        ..analytic(0., 160, 112)
    };
    assert!(!engine.integer_bucket_residency(&options), "1.25x stays off-bucket");
    assert!(engine.analytic_exact_display(&options), "1.25x analytic admits exact viewport residency");
    assert!(!engine.exact_viewport_residency(&RenderOptions {
        view: View { x: 0., y: 0., zoom: 0. },
        ..options.clone()
    }));
    assert!(!engine.exact_viewport_residency(&RenderOptions {
        view: View { x: 0., y: 0., zoom: -1.25 },
        ..options.clone()
    }));

    let expected = engine.render_unretained(&options).unwrap();
    let first = engine.render_tiled_frame(&options, None).unwrap();
    assert!(first.exact_viewport);
    assert!(!first.exact_viewport_reused, "first frame must rasterise");
    assert_eq!(first.visible_tiles, 0);
    assert_eq!(first.rgba, expected);
    assert_eq!(engine.recall_exact_viewport(&options).as_ref(), Some(&expected));

    let second = engine.render_tiled_frame(&options, None).unwrap();
    assert!(second.exact_viewport);
    assert!(second.exact_viewport_reused, "stationary 1.25x repeat must reuse cached exact viewport");
    assert_eq!(second.status, UpdateStatus::NoChange);
    assert_eq!(engine.stats().allocated_layer_pixels, 0);
    assert_eq!(second.rgba, expected);

    // A document edit invalidates the cached exact viewport and re-rasterises once.
    let original = (*engine.source_doc.as_ref().unwrap().0).clone();
    let mut edited = original.clone();
    edited.nodes.get_mut("r").unwrap().fills[0].color = "#cc4422".into();
    let patch = crate::editing::DocumentPatch::between(&original, &edited).unwrap();
    engine.apply_document_patch(&patch).unwrap();
    assert!(engine.recall_exact_viewport(&options).is_none());

    let expected_edited = engine.render_unretained(&options).unwrap();
    assert_ne!(expected_edited, expected);
    let after_edit = engine.render_tiled_frame(&options, None).unwrap();
    assert!(after_edit.exact_viewport);
    assert!(!after_edit.exact_viewport_reused, "edited document must re-rasterise");
    assert_eq!(after_edit.rgba, expected_edited);

    let repeat_after_edit = engine.render_tiled_frame(&options, None).unwrap();
    assert!(repeat_after_edit.exact_viewport);
    assert!(repeat_after_edit.exact_viewport_reused, "post-edit stationary repeat must reuse cache");
    assert_eq!(repeat_after_edit.status, UpdateStatus::NoChange);
    assert_eq!(repeat_after_edit.rgba, expected_edited);
}

#[test]
fn integer_device_pan_at_off_bucket_zoom_matches_unretained() {
    let document = json!({
        "schemaVersion": 1, "id": "pan-125", "name": "pan-125",
        "pages": [{"id": "p", "name": "p", "background": "#f4f1ea", "children": ["a", "b", "c", "lens"]}],
        "nodes": {
            "a": {"id": "a", "kind": "rectangle", "transform": [1, 0, 0, 1, -4., 6.],
                "width": 28., "height": 18.,
                "fills": [{"kind": "solid", "color": "#d4532b"}],
                "effects": [{"kind": "shadow", "radius": 6, "x": 4, "y": 3, "color": "#172033", "opacity": 0.45}]},
            "b": {"id": "b", "kind": "ellipse", "transform": [1, 0, 0, 1, 30., 8.],
                "width": 22., "height": 16.,
                "fills": [{"kind": "solid", "color": "#2f6fdd", "opacity": 0.7}],
                "strokes": [{"width": 2, "align": "center", "paint": {"kind": "solid", "color": "#102040"}}]},
            "c": {"id": "c", "kind": "rectangle", "transform": [1, 0, 0, 1, 48., 20.],
                "width": 40., "height": 30., "fills": [{"kind": "solid", "color": "#f2c14e"}]},
            "lens": {"id": "lens", "kind": "rectangle", "transform": [1, 0, 0, 1, 18., 14.],
                "width": 38., "height": 26.,
                "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.2}],
                "effects": [{"kind": "background-blur", "radius": 5, "color": "#000000"}]}
        }
    })
    .to_string();
    let mut live = Engine::new();
    let mut tiled = Engine::new();
    let mut oracle = Engine::new();
    live.load_document(&document).unwrap();
    tiled.load_document(&document).unwrap();
    oracle.load_document(&document).unwrap();

    let camera = |x: f64, y: f64| RenderOptions {
        view: View { x, y, zoom: 1.25 },
        ..analytic(0., 128, 88)
    };
    let sequence = [
        (10., 4., false),
        (18., 4., false),
        (18., 10., false),
        (10., 4., true),
        (10.25, 4.75, false),
        (14.25, 4.75, false),
        (14.25, 4.75, true),
    ];
    for (x, y, expect_reused) in sequence {
        let options = camera(x, y);
        let expected = oracle.render_unretained(&options).unwrap();
        let actual = live.render(&options).unwrap();
        assert_eq!(actual, expected, "render at 1.25x camera {x},{y}");
        let assembled = tiled.render_tiled_frame(&options, None).unwrap();
        assert!(assembled.exact_viewport, "1.25x camera {x},{y}");
        assert_eq!(
            assembled.exact_viewport_reused, expect_reused,
            "1.25x camera {x},{y} reuse flag"
        );
        assert_eq!(assembled.rgba, expected, "tiled at 1.25x camera {x},{y}");
    }

    // Also verify off-bucket integer pan without backdrop blur (takes publish_settled_bucket).
    let plain_doc = json!({
        "schemaVersion": 1, "id": "pan-125-plain", "name": "pan-125-plain",
        "pages": [{"id": "p", "name": "p", "background": "#f4f1ea", "children": ["a", "b"]}],
        "nodes": {
            "a": {"id": "a", "kind": "rectangle", "transform": [1, 0, 0, 1, 4., 6.],
                "width": 36., "height": 22.,
                "fills": [{"kind": "solid", "color": "#d4532b"}],
                "effects": [{"kind": "shadow", "radius": 5, "x": 3, "y": 2, "color": "#172033", "opacity": 0.45}]},
            "b": {"id": "b", "kind": "ellipse", "transform": [1, 0, 0, 1, 34., 10.],
                "width": 28., "height": 20.,
                "fills": [{"kind": "solid", "color": "#2f6fdd", "opacity": 0.7}]}
        }
    })
    .to_string();
    let mut plain_tiled = Engine::new();
    let mut plain_oracle = Engine::new();
    plain_tiled.load_document(&plain_doc).unwrap();
    plain_oracle.load_document(&plain_doc).unwrap();
    for (x, y, expect_reused) in [(0., 0., false), (-12., 0., false), (-12., 0., true), (0., 0., true)] {
        let options = camera(x, y);
        let expected = plain_oracle.render_unretained(&options).unwrap();
        let assembled = plain_tiled.render_tiled_frame(&options, None).unwrap();
        assert!(assembled.exact_viewport, "plain 1.25x camera {x},{y}");
        assert_eq!(assembled.exact_viewport_reused, expect_reused, "plain 1.25x camera {x},{y}");
        assert_eq!(assembled.rgba, expected, "plain 1.25x camera {x},{y}");
    }
}
