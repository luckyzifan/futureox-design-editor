//! Regression tests for authored text `baselineOffset` (#5132):
//! - Schema 43 gate (rejected below 43, accepted at 43) and finite `[-1000, 1000]` bounds
//! - Cold `.fd` binary roundtrip preserving layer & per-run baseline offsets
//! - Real CPU glyph layout & pixel delta (positive raises / smaller Y, negative lowers / larger Y)
//!   while leaving `TextLine.baseline_offset` (line-box metric) undisturbed.
use futureox_design_kernel::{
    Engine, RenderOptions, View, binfmt,
    fidelity::RasterProfile,
    font::Fonts,
    scene::{Document, Node, TEXT_BASELINE_OFFSET_SCHEMA},
};
use serde_json::json;

fn font_bytes() -> Vec<u8> {
    std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap()
}

fn fonts() -> Fonts {
    let mut f = Fonts::new();
    f.load(&font_bytes()).unwrap();
    f
}

fn text_doc(schema: u32, text: &str, style_offset: f64, runs: serde_json::Value) -> Document {
    let mut style = json!({ "wrap": false });
    if style_offset != 0.0 {
        style["baselineOffset"] = json!(style_offset);
    }
    let node: Node = serde_json::from_value(json!({
        "id": "t",
        "kind": "text",
        "text": text,
        "fontSize": 24,
        "transform": [1, 0, 0, 1, 20, 40],
        "width": 200,
        "height": 64,
        "textStyle": style,
        "textRuns": runs,
        "fills": [{ "kind": "solid", "color": "#111111" }]
    }))
    .unwrap();
    serde_json::from_value(json!({
        "schemaVersion": schema,
        "id": "baseline-offset-5132",
        "name": "Baseline Offset 5132",
        "pages": [{
            "id": "p",
            "name": "Page 1",
            "background": "#ffffff",
            "children": ["t"]
        }],
        "nodes": { "t": node }
    }))
    .unwrap()
}

fn render_and_centroid_y(doc: &Document) -> (Vec<u8>, f64, usize) {
    let mut engine = Engine::new();
    engine.load_font(&font_bytes()).unwrap();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    let frame = engine
        .render(&RenderOptions {
            page_id: doc.pages[0].id.clone(),
            width: 220,
            height: 120,
            view: View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap();
    let mut sum_y = 0.0;
    let mut sum_a = 0.0;
    let mut ink = 0usize;
    for y in 0..120usize {
        for x in 0..220usize {
            let a = frame[(y * 220 + x) * 4 + 3];
            if a > 0 {
                sum_y += y as f64 * a as f64;
                sum_a += a as f64;
                ink += 1;
            }
        }
    }
    (frame, if sum_a > 0. { sum_y / sum_a } else { -1. }, ink)
}

#[test]
fn baseline_offset_requires_schema_43_and_enforces_finite_bounds() {
    let at_42 = text_doc(42, "Hg", 4.0, json!([]));
    assert!(at_42.validate().is_err(), "schema 42 must reject textStyle.baselineOffset");

    let run_at_42 = text_doc(42, "Hg", 0.0, json!([{ "start": 0, "end": 1, "baselineOffset": 2.0 }]));
    assert!(run_at_42.validate().is_err(), "schema 42 must reject textRuns[].baselineOffset");

    let at_43 = text_doc(TEXT_BASELINE_OFFSET_SCHEMA, "Hg", 4.0, json!([]));
    at_43.validate().expect("schema 43 accepts valid baselineOffset");

    let too_large = text_doc(TEXT_BASELINE_OFFSET_SCHEMA, "Hg", 1000.5, json!([]));
    assert!(too_large.validate().is_err(), "out-of-range style baselineOffset must fail validation");

    let bad_run = text_doc(
        TEXT_BASELINE_OFFSET_SCHEMA,
        "Hg",
        0.0,
        json!([{ "start": 0, "end": 1, "baselineOffset": -1001.0 }]),
    );
    assert!(bad_run.validate().is_err(), "out-of-range run baselineOffset must fail validation");
}

#[test]
fn baseline_offset_shifts_cpu_pixels_and_survives_cold_fd_without_altering_line_metrics() {
    let f = fonts();
    let base_doc = text_doc(TEXT_BASELINE_OFFSET_SCHEMA, "Hg", 0.0, json!([]));
    let raised_doc = text_doc(TEXT_BASELINE_OFFSET_SCHEMA, "Hg", 8.0, json!([]));
    let lowered_doc = text_doc(TEXT_BASELINE_OFFSET_SCHEMA, "Hg", -8.0, json!([]));

    // Cold .fd binary roundtrip preserves layer & run baseline offsets.
    let cold_raised = binfmt::decode(&binfmt::encode(&raised_doc)).unwrap();
    let cold_lowered = binfmt::decode(&binfmt::encode(&lowered_doc)).unwrap();
    cold_raised.validate().unwrap();
    cold_lowered.validate().unwrap();
    assert_eq!(
        cold_raised.nodes["t"].text_style.as_ref().unwrap().baseline_offset,
        8.0
    );
    assert_eq!(
        cold_lowered.nodes["t"].text_style.as_ref().unwrap().baseline_offset,
        -8.0
    );

    // Line-box metric TextLine.baseline_offset must remain unchanged while glyph Y shifts.
    let base_layout = f.node_layout(&base_doc.nodes["t"], None).unwrap();
    let raised_layout = f.node_layout(&cold_raised.nodes["t"], None).unwrap();
    let lowered_layout = f.node_layout(&cold_lowered.nodes["t"], None).unwrap();
    assert_eq!(
        raised_layout.lines[0].baseline_offset,
        base_layout.lines[0].baseline_offset
    );
    assert_eq!(
        lowered_layout.lines[0].baseline_offset,
        base_layout.lines[0].baseline_offset
    );
    assert!((raised_layout.glyphs[0].y - (base_layout.glyphs[0].y - 8.0)).abs() < 1e-9);
    assert!((lowered_layout.glyphs[0].y - (base_layout.glyphs[0].y + 8.0)).abs() < 1e-9);

    // Real CPU raster pixels move UP for positive offset and DOWN for negative offset.
    let (base_px, base_cy, base_ink) = render_and_centroid_y(&base_doc);
    let (raised_px, raised_cy, raised_ink) = render_and_centroid_y(&cold_raised);
    let (lowered_px, lowered_cy, lowered_ink) = render_and_centroid_y(&cold_lowered);
    assert!(base_ink > 20 && raised_ink > 20 && lowered_ink > 20);
    assert_ne!(raised_px, base_px);
    assert_ne!(lowered_px, base_px);
    assert!(
        raised_cy < base_cy - 6.0 && raised_cy > base_cy - 10.0,
        "raised centroid {raised_cy} should sit ~8px above baseline {base_cy}"
    );
    assert!(
        lowered_cy > base_cy + 6.0 && lowered_cy < base_cy + 10.0,
        "lowered centroid {lowered_cy} should sit ~8px below baseline {base_cy}"
    );

    // UTF-16 mixed runs ("A😀B": 'A'=[0,1), '😀'=[1,3), 'B'=[3,4)) preserve per-run overrides.
    let mixed = text_doc(
        TEXT_BASELINE_OFFSET_SCHEMA,
        "A\u{1F600}B",
        2.0,
        json!([
            { "start": 1, "end": 3, "baselineOffset": 6.0, "weight": 700 },
            { "start": 3, "end": 4, "baselineOffset": -4.0 }
        ]),
    );
    let cold_mixed = binfmt::decode(&binfmt::encode(&mixed)).unwrap();
    cold_mixed.validate().unwrap();
    let mixed_layout = f.node_layout(&cold_mixed.nodes["t"], None).unwrap();
    let ga = mixed_layout.glyphs.iter().find(|g| g.cluster == 0).unwrap();
    let gb = mixed_layout.glyphs.iter().find(|g| g.cluster == 3).unwrap();
    // 'A' inherits layer +2.0 (y - 2), 'B' has -4.0 (y + 4) => delta is +6.0.
    assert!(((gb.y - ga.y) - 6.0).abs() < 1e-9, "ga.y={} gb.y={}", ga.y, gb.y);
}
