//! Issue #284. Radius-4 outer shadow versus the frozen Figma browser PNG.
//! The reference bytes stay the oracle. Figma export still resolves 2× coverage
//! with the official byte average. The shadow tent integrates one destination
//! cell on the output grid after resolving the coverage samples.
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn shadow_case() -> Value {
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../../../frontend/design-client/public/fidelity/browser-2026-10-07/cases.json"
    ))
    .unwrap();
    cases
        .into_iter()
        .find(|case| case["id"] == "shadow")
        .unwrap()
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn gap(actual: &[u8], expected: &[u8]) -> (usize, u8) {
    let mut pixels = 0usize;
    let mut max = 0u8;
    for (a, b) in actual.chunks_exact(4).zip(expected.chunks_exact(4)) {
        let delta = a
            .iter()
            .zip(b)
            .map(|(a, b)| a.abs_diff(*b))
            .max()
            .unwrap_or(0);
        if delta != 0 {
            pixels += 1;
            max = max.max(delta);
        }
    }
    (pixels, max)
}

#[test]
fn radius4_outer_shadow_integrates_one_output_cell() {
    let case = shadow_case();
    let reference_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../frontend/design-client/public/fidelity/browser-2026-10-07")
        .join(case["reference"].as_str().unwrap());
    let png = std::fs::read(&reference_path).unwrap();
    assert_eq!(
        sha256(&png),
        case["referenceSha256"].as_str().unwrap(),
        "frozen shadow.png"
    );
    let mut engine = Engine::new();
    engine.load_document(&case["document"].to_string()).unwrap();
    let mut options = case["options"].clone();
    options["rasterProfile"] = json!("figma");
    let rendered: RenderOptions = serde_json::from_value(options).unwrap();
    let actual = engine.render(&rendered).unwrap();
    let expected = image::open(reference_path).unwrap().into_rgba8().into_raw();
    let (pixels, max) = gap(&actual, &expected);
    eprintln!(
        "issue284 shadow figma pixels={pixels} max={max} rgba={}",
        sha256(&actual)
    );
    // The previous output-grid tent integrated both cells and left 429 pixels
    // different. The destination-cell integral brings that down to 307.
    assert_eq!(
        (pixels, max),
        (307, 1),
        "measured remainder against the frozen browser PNG"
    );
    assert_eq!(
        sha256(&actual),
        "6b49319c86f3c0fa094866f490dd5c76abd1212627f9509ffc8250d2ff445d3e"
    );
    let at = |x: usize, y: usize| {
        let i = (y * 128 + x) * 4;
        [actual[i], actual[i + 1], actual[i + 2], actual[i + 3]]
    };
    assert_eq!(at(48, 48), [68, 119, 221, 255], "opaque fill");
    assert_eq!(at(64, 81), [196, 196, 196, 255], "lower penumbra center");
    assert_eq!(at(64, 85), [243, 243, 243, 255], "lower tail");
}

#[test]
fn offset_outer_shadow_viewport_matches_the_same_full_frame_pixels() {
    let case = shadow_case();
    let document = case["document"].to_string();
    let mut options = case["options"].clone();
    options["rasterProfile"] = json!("figma");
    let options: RenderOptions = serde_json::from_value(options).unwrap();
    let mut full_engine = Engine::new();
    full_engine.load_document(&document).unwrap();
    let full = full_engine.render(&options).unwrap();
    assert_eq!(
        sha256(&full),
        "6b49319c86f3c0fa094866f490dd5c76abd1212627f9509ffc8250d2ff445d3e",
        "full output must retain the frozen pre-fix bytes"
    );

    let (x, y, width, height) = (19, 31, 90, 61);
    let mut cropped = options.clone();
    cropped.width = width;
    cropped.height = height;
    cropped.view.x -= f64::from(x);
    cropped.view.y -= f64::from(y);
    let mut crop_engine = Engine::new();
    crop_engine.load_document(&document).unwrap();
    let actual = crop_engine.render(&cropped).unwrap();
    let expected = (y..y + height)
        .flat_map(|row| {
            let start = ((row * options.width + x) * 4) as usize;
            full[start..start + (width * 4) as usize].iter().copied()
        })
        .collect::<Vec<_>>();
    assert_eq!(actual.len(), expected.len());
    assert_eq!(gap(&actual, &expected), (0, 0));
    let ledger = crop_engine.compositing_ledger();
    assert_eq!(ledger.budget_rejections, 0);
    assert!(ledger.scene_peak_bytes <= full_engine.compositing_ledger().scene_peak_bytes);
}

#[test]
fn single_shadow_cropped_viewports_are_exact_subrects_across_profiles_radii_zoom_and_spread() {
    let base_case = shadow_case();
    let variants = [
        // Non-8 device radius on figma profile (previously had read = 0!).
        ("figma-r6-offset", "figma", 1.0, false, 6.0, 0.0, 5.0, 7.0),
        // 2× zoom on radius-4 outer shadow (device radius = 16 != 8).
        ("figma-r4-2x", "figma", 2.0, false, 4.0, 0.0, 0.0, 4.0),
        // figmaSoftware profile (previously skipped uses_figma_shadow_output_grid).
        ("software-r4", "figmaSoftware", 1.0, false, 4.0, 0.0, 0.0, 4.0),
        // Nonzero positive spread + offset on cropped viewport.
        ("figma-r4-spread3", "figma", 1.0, false, 4.0, 3.0, 3.0, 5.0),
        // Inner shadow with nonzero offset on cropped viewport.
        ("figma-inner-r4", "figma", 1.0, true, 4.0, 0.0, 3.0, 5.0),
    ];

    for (label, profile, zoom, inner, radius, spread, dx, dy) in variants {
        let mut doc = base_case["document"].clone();
        doc["nodes"]["a"]["effects"] = json!([{
            "kind": if inner { "inner-shadow" } else { "shadow" },
            "radius": radius,
            "spread": spread,
            "x": dx,
            "y": dy,
            "color": "#000000",
            "opacity": 0.25
        }]);
        let doc_str = doc.to_string();
        let full_w = (128.0 * zoom) as u32;
        let full_h = (128.0 * zoom) as u32;
        let full_opts: RenderOptions = serde_json::from_value(json!({
            "pageId": "p",
            "width": full_w,
            "height": full_h,
            "view": { "x": 0.0, "y": 0.0, "zoom": zoom },
            "transparent": false,
            "rasterProfile": profile
        }))
        .unwrap();
        let mut full_engine = Engine::new();
        full_engine.load_document(&doc_str).unwrap();
        let full = full_engine.render(&full_opts).unwrap();

        // Crop directly across the upper/left shadow penumbra and offset read window.
        let crop_doc_x = 19u32;
        let crop_doc_y = 31u32;
        let crop_doc_w = 90u32;
        let crop_doc_h = 61u32;
        let px_x = (f64::from(crop_doc_x) * zoom) as u32;
        let px_y = (f64::from(crop_doc_y) * zoom) as u32;
        let px_w = (f64::from(crop_doc_w) * zoom) as u32;
        let px_h = (f64::from(crop_doc_h) * zoom) as u32;

        let crop_opts: RenderOptions = serde_json::from_value(json!({
            "pageId": "p",
            "width": px_w,
            "height": px_h,
            "view": {
                "x": -f64::from(px_x),
                "y": -f64::from(px_y),
                "zoom": zoom
            },
            "transparent": false,
            "rasterProfile": profile
        }))
        .unwrap();
        let mut crop_engine = Engine::new();
        crop_engine.load_document(&doc_str).unwrap();
        let actual = crop_engine.render(&crop_opts).unwrap();

        let expected = (px_y..px_y + px_h)
            .flat_map(|row| {
                let start = ((row * full_w + px_x) * 4) as usize;
                full[start..start + (px_w * 4) as usize].iter().copied()
            })
            .collect::<Vec<_>>();
        assert_eq!(gap(&actual, &expected), (0, 0), "{label} crop diverged from full render");
        assert!(
            crop_engine.compositing_ledger().scene_peak_bytes
                <= full_engine.compositing_ledger().scene_peak_bytes,
            "{label} crop exceeded full scene peak bytes"
        );
    }
}

#[test]
fn png_shadow_regions_use_the_same_sampling_lattice_as_the_visual_frame() {
    let case = shadow_case();
    let mut document = case["document"].clone();
    let mut engine = Engine::new();
    // One opaque caster crosses the halfway mark of the first export and
    // the column and row tile boundaries of the second one.
    for (profile, width, height, scale, x, y) in [
        ("figma", 128, 128, 1, 32, 32),
        ("figmaBrowser", 128, 128, 2, 32, 32),
        ("figmaSoftware", 288, 144, 2, 236, 52),
    ] {
        let origin = (-319, 193);
        document["nodes"]["frame"]["width"] = json!(width);
        document["nodes"]["frame"]["height"] = json!(height);
        document["nodes"]["frame"]["transform"] = json!([1, 0, 0, 1, origin.0, origin.1]);
        document["nodes"]["a"]["transform"] = json!([1, 0, 0, 1, x, y]);
        engine.load_document(&document.to_string()).unwrap();
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": width * scale, "height": height * scale,
            "transparent": true, "grid": false, "rasterProfile": profile,
            "view": { "x": -origin.0 * scale, "y": -origin.1 * scale, "zoom": scale }
        }))
        .unwrap();
        let expected = engine.render(&options).unwrap();
        let region = serde_json::from_value(json!({
            "pageId": "p", "nodeIds": ["frame"], "scale": scale, "rasterProfile": profile,
            "bounds": { "x": origin.0, "y": origin.1, "width": width, "height": height }
        }))
        .unwrap();
        let png = engine.render_region_png(&region).unwrap();
        let actual = image::load_from_memory(&png).unwrap().to_rgba8();
        assert_eq!(actual.dimensions(), (options.width, options.height));
        assert_eq!(
            gap(actual.as_raw(), &expected), (0, 0),
            "{profile} {width}x{height} @{scale}"
        );
    }
}
