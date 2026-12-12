//! Regression tests for issue #2086: drop shadow rendering on CPU for
//! `testing/fixtures/design/figma-materials-native-2026-10-08.fig` across
//! exact, PNG, and degraded-display (`Engine::render`) paths.
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::json;

fn sample_rgba(rgba: &[u8], width: u32, height: u32, x: i32, y: i32) -> [u8; 4] {
    assert!(x >= 0 && y >= 0 && x < width as i32 && y < height as i32);
    let idx = (y as usize * width as usize + x as usize) * 4;
    [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]]
}

#[test]
fn materials_fixture_drop_shadow_renders_visibly_on_cpu_exact_and_png() {
    let bytes = include_bytes!("../../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig");
    let doc = futureox_design_kernel::fig::import_fig_native(bytes).expect("import materials .fig");
    let page1_id = doc.pages[0].id.clone();

    let shadow_frame = doc
        .nodes
        .values()
        .find(|n| n.name == "Forma-QA-MCP-shadow")
        .expect("Forma-QA-MCP-shadow frame");
    let target = &doc.nodes[&shadow_frame.children[0]];
    assert_eq!(target.name, "effect target");
    assert_eq!(target.effects.len(), 1);
    let fx = &target.effects[0];
    assert_eq!(fx.kind, "shadow");
    assert!(fx.visible);
    assert_eq!(fx.radius, 4.0);
    assert_eq!(fx.x, 0.0);
    assert_eq!(fx.y, 4.0);
    assert_eq!(fx.opacity, 0.25);
    assert_eq!(fx.show_shadow_behind_node, Some(false));

    let doc_json = serde_json::to_string(&doc).unwrap();
    let mut engine = Engine::new();
    engine.load_document(&doc_json).unwrap();

    // Crop directly onto the 128x128 Forma-QA-MCP-shadow frame (world origin 224, 0).
    // `effect target` spans local x=32..96, y=32..80; drop shadow sits below y=80.
    for profile in ["analytic", "figma"] {
        let opts: RenderOptions = serde_json::from_value(json!({
            "pageId": page1_id,
            "width": 128,
            "height": 128,
            "transparent": false,
            "grid": false,
            "rasterProfile": profile,
            "interactiveEffects": false,
            "view": { "x": -224.0, "y": 0.0, "zoom": 1.0 }
        }))
        .unwrap();
        let rgba = engine.render(&opts).unwrap();
        let inside = sample_rgba(&rgba, 128, 128, 64, 56);
        assert_eq!(inside, [68, 119, 221, 255], "{profile}: blue fill inside effect target");

        let below_1 = sample_rgba(&rgba, 128, 128, 64, 81);
        let below_2 = sample_rgba(&rgba, 128, 128, 64, 82);
        let below_4 = sample_rgba(&rgba, 128, 128, 64, 84);
        let clear = sample_rgba(&rgba, 128, 128, 64, 110);
        assert_eq!(clear, [255, 255, 255, 255], "{profile}: frame white background outside shadow");
        for (dy, px) in [(1, below_1), (2, below_2), (4, below_4)] {
            assert!(
                px[0] < 245 && px[1] < 245 && px[2] < 245 && px[3] == 255,
                "{profile}: expected visible drop shadow at y=80+{dy}, got {px:?}"
            );
            assert_eq!(px[0], px[1], "{profile}: neutral shadow gray at y=80+{dy}: {px:?}");
            assert_eq!(px[1], px[2], "{profile}: neutral shadow gray at y=80+{dy}: {px:?}");
        }
        assert!(
            below_1[0] <= below_2[0] && below_2[0] < below_4[0],
            "{profile}: shadow penumbra must fade outward ({below_1:?}, {below_2:?}, {below_4:?})"
        );

        let png = engine.render_png(&opts).unwrap();
        let decoded = image::load_from_memory(&png).unwrap().into_rgba8();
        assert_eq!(decoded.dimensions(), (128, 128));
        let png_below = decoded.get_pixel(64, 82).0;
        assert!(
            png_below[0] < 245 && png_below[3] == 255,
            "{profile}: render_png drop shadow missing at (64, 82), got {png_below:?}"
        );
    }
}

#[test]
fn materials_fixture_degraded_display_preserves_drop_shadow_alongside_sibling_blurs() {
    let bytes = include_bytes!("../../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig");
    let doc = futureox_design_kernel::fig::import_fig_native(bytes).expect("import materials .fig");
    let doc_json = serde_json::to_string(&doc).unwrap();
    let page1_id = doc.pages[0].id.clone();

    // Two degraded-display configurations where `exact_display_exceeds_budget`
    // routes `Engine::render` through `render_degraded_display`:
    // 1. 1920x1080 @ 32x: shadow halo = 384px ((1920+768)*(1080+768) > 4.19M px).
    //    Previously double-expanded 896x896 by 384px -> 1664x1664 > 2.097M cap,
    //    dropping ONLY the drop shadow while sibling 256px blurs stayed drawn.
    // 2. 640x640 @ 64x: shadow halo = 768px ((640+1536)^2 > 4.19M px), also
    //    exercising `fitted_display_halo` so the 128x128 tile retains 660px halo
    //    instead of halving down to 384px.
    for (w, h, zoom) in [(1920u32, 1080u32, 32.0_f64), (640u32, 640u32, 64.0_f64)] {
        let mut engine = Engine::new();
        engine.load_document(&doc_json).unwrap();

        let vx = (f64::from(w) / 2.0 - 288.0 * zoom).round();
        let vy = (f64::from(h) / 2.0 - 80.0 * zoom).round();
        let shadow_opts: RenderOptions = serde_json::from_value(json!({
            "pageId": page1_id,
            "width": w,
            "height": h,
            "transparent": false,
            "grid": false,
            "rasterProfile": "analytic",
            "interactiveEffects": false,
            "view": { "x": vx, "y": vy, "zoom": zoom }
        }))
        .unwrap();
        let rgba = engine.render(&shadow_opts).expect("degraded display render succeeds");
        let ledger = engine.compositing_ledger();
        assert_eq!(ledger.budget_rejections, 0, "{w}x{h} z={zoom}: unexpected budget rejections");
        assert!(
            ledger.scene_peak_bytes <= 256 * 1024 * 1024,
            "{w}x{h} z={zoom}: peak {} exceeds 256 MiB",
            ledger.scene_peak_bytes
        );

        let sx = (vx + 288.0 * zoom).floor() as i32;
        let in_y = (vy + 78.0 * zoom).floor() as i32;
        let below_y = (vy + 82.0 * zoom).floor() as i32;
        let inside = sample_rgba(&rgba, w, h, sx, in_y);
        let below = sample_rgba(&rgba, w, h, sx, below_y);
        assert_eq!(inside, [68, 119, 221, 255], "{w}x{h} z={zoom}: fill inside rect");
        assert!(
            below[0] <= 215 && below[0] == below[1] && below[1] == below[2] && below[3] == 255,
            "{w}x{h} z={zoom}: drop shadow must stay drawn on CPU degraded display, got {below:?}"
        );

        // Sibling layer blur must also remain drawn at the same viewport/zoom.
        let lvx = (f64::from(w) / 2.0 - 464.0 * zoom).round();
        let lvy = (f64::from(h) / 2.0 - 80.0 * zoom).round();
        let blur_opts: RenderOptions = serde_json::from_value(json!({
            "pageId": page1_id,
            "width": w,
            "height": h,
            "transparent": false,
            "grid": false,
            "rasterProfile": "analytic",
            "interactiveEffects": false,
            "view": { "x": lvx, "y": lvy, "zoom": zoom }
        }))
        .unwrap();
        let blur_rgba = engine.render(&blur_opts).expect("degraded layer blur render succeeds");
        let lsx = (lvx + 464.0 * zoom).floor() as i32;
        let lsy = (lvy + 81.0 * zoom).floor() as i32;
        let blur_below = sample_rgba(&blur_rgba, w, h, lsx, lsy);
        assert!(
            blur_below[2] > blur_below[0] && blur_below[0] < 240 && blur_below[3] == 255,
            "{w}x{h} z={zoom}: sibling layer blur must stay drawn, got {blur_below:?}"
        );
    }
}
