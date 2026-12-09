//! Bounded scale-space blur reduction for 111.sketch-style unmanaged Analytic
//! stroke-only & gradient wide blurs, plus bounded CPU degraded-display fallback
//! without altering exact export or default whole-surface admission.
use futureox_design_kernel::Engine;
use serde_json::json;

fn sketch_111_like_document() -> String {
    json!({
        "schemaVersion": 20,
        "id": "sketch-111-blurs",
        "name": "sketch-111-blurs",
        "pages": [{"id": "p", "name": "111", "children": ["wide_inner_shadow", "stroke_blur", "grad_blur"], "background": "#ffffff"}],
        "nodes": {
            "stroke_blur": {
                "id": "stroke_blur",
                "kind": "rectangle",
                "name": "Path",
                "width": 500.0,
                "height": 500.0,
                "fills": [],
                "strokes": [{"width": 20.0, "align": "center", "paint": {"kind": "solid", "color": "#4f8cff"}}],
                "effects": [{"kind": "gaussian-blur", "radius": 50.0, "color": "#000000"}]
            },
            "grad_blur": {
                "id": "grad_blur",
                "kind": "rectangle",
                "name": "Rectangle",
                "width": 1919.0,
                "height": 10.0,
                "fills": [{
                    "kind": "linear",
                    "color": "#ff4080",
                    "angle": 0.0,
                    "stops": [
                        {"offset": 0.0, "color": "#ff4080"},
                        {"offset": 1.0, "color": "#40d0ff"}
                    ]
                }],
                "effects": [{"kind": "gaussian-blur", "radius": 30.0, "color": "#000000"}]
            },
            "wide_inner_shadow": {
                "id": "wide_inner_shadow",
                "kind": "rectangle",
                "name": "FrameGlow",
                "width": 1920.0,
                "height": 1080.0,
                "fills": [{"kind": "solid", "color": "#94afca", "opacity": 0.004}],
                "effects": [{"kind": "inner-shadow", "radius": 83.0, "x": 0.0, "y": 1.0, "spread": 132.0, "color": "#003d6e", "opacity": 0.35}]
            }
        }
    })
    .to_string()
}

#[test]
fn unmanaged_analytic_wide_stroke_and_gradient_blurs_fit_bounded_source_filter_grid() {
    let mut engine = Engine::new();
    engine.load_document(&sketch_111_like_document()).expect("load");

    // Device zoom 16 (800% on Retina DPR 2): radius=50 => device sigma=800 (> 512, halo=2400).
    // 1. Default negative control without display scale-space opt-in still fails closed.
    let exact_req = json!({
        "pageId": "p",
        "width": 514,
        "height": 514,
        "view": {"x": 0.0, "y": 0.0, "zoom": 16.0},
        "rasterProfile": "analytic",
        "gpuViewport": {"x": 0, "y": 0, "w": 514, "h": 514}
    });
    let rejected = engine.compile_gpu_request(&exact_req.to_string());
    assert!(rejected.is_err(), "exact whole-surface path must keep its 16M pixel / 512 sigma guard");

    // 2. Display scale-space retry (`gpuGaussianRegions` + `gpuSourceFilterFields`)
    // compiles both stroke-only and gradient blurs into <= 524,288-pixel (<= 8 MiB) grids
    // with tile extent shrunk to viewport.expand(2).
    for zoom in [16.0, 32.0, 64.0] {
        let mut display_req = exact_req.clone();
        display_req["view"]["zoom"] = json!(zoom);
        display_req["gpuGaussianRegions"] = json!(true);
        display_req["gpuSourceFilterFields"] = json!(true);
        let scene = engine
            .compile_gpu_request(&display_req.to_string())
            .unwrap_or_else(|e| panic!("zoom {zoom} failed: {e}"));
        assert!(
            scene.extent.pixels() <= 520 * 520,
            "tile extent must stay tight, got {}x{}",
            scene.extent.w,
            scene.extent.h
        );
        let stroke_field = scene.nodes["stroke_blur"]
            .source_filter_field
            .as_ref()
            .expect("stroke-only blur gets bounded SourceFilter");
        assert!(stroke_field.gaussian);
        assert!(stroke_field.factor >= 4);
        assert!(stroke_field.radius <= 512.0);
        assert!(stroke_field.input.pixels() <= 524_288);

        let shadow_node = &scene.nodes["wide_inner_shadow"];
        let shadow_field = shadow_node
            .source_filter_field
            .as_ref()
            .expect("wide-spread inner shadow gets bounded SourceFilter even when spread > 2048px");
        assert!(shadow_field.input.pixels() <= 524_288);
        assert!(
            shadow_node.rect.pixels() <= 520 * 520,
            "wide-spread inner shadow node rect must stay bounded to tile, got {}x{}",
            shadow_node.rect.w,
            shadow_node.rect.h
        );
    }
}

#[test]
fn cpu_display_extreme_blur_zoom_paints_bounded_scale_space_while_export_stays_exact() {
    let mut engine = Engine::new();
    engine.load_document(&sketch_111_like_document()).expect("load");

    // 1. Exact / export unretained rendering must still fail closed rather than silently downsampling.
    let export_opts: futureox_design_kernel::renderer::RenderOptions = serde_json::from_value(json!({
        "pageId": "p",
        "width": 128,
        "height": 128,
        "view": {"x": 0.0, "y": 0.0, "zoom": 16.0},
        "rasterProfile": "figma",
        "transparent": false
    }))
    .unwrap();
    assert!(engine.render_unretained(&export_opts).is_err());

    // 2. Display render (`Analytic`) at extreme zoom (sigma=800 > 512) falls back to bounded <= 4 MiB
    // scale-space buffer and paints actual blurred stroke ink instead of returning blank background.
    let display_opts: futureox_design_kernel::renderer::RenderOptions = serde_json::from_value(json!({
        "pageId": "p",
        "width": 128,
        "height": 128,
        "view": {"x": 0.0, "y": 0.0, "zoom": 16.0},
        "rasterProfile": "analytic",
        "transparent": false
    }))
    .unwrap();
    let rgba = engine.render(&display_opts).expect("bounded scale-space display succeeds");
    assert_eq!(rgba.len(), 128 * 128 * 4);
    assert!(
        rgba.chunks_exact(4).any(|px| px != [255, 255, 255, 255]),
        "degraded display must paint actual blurred stroke ink, not an empty white background"
    );
}
