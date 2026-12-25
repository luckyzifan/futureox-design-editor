use base64::Engine as _;
use futureox_design_kernel::{
    Engine,
    font::{FontResource, Fonts, TextRun, TextStyle},
    scene::Node,
};
use serde_json::json;
use std::collections::BTreeMap;
fn font_bytes() -> Vec<u8> {
    std::fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf"),
    )
    .unwrap()
}
fn fonts() -> Fonts {
    let mut f = Fonts::new();
    f.load(&font_bytes()).unwrap();
    f
}
fn text(value: &str, width: f64) -> Node {
    serde_json::from_value(json!({"id":"t","kind":"text","text":value,"fontSize":20,"width":width,"height":30,"textStyle":{"wrap":true},"fills":[{"kind":"solid","color":"#000000"}]})).unwrap()
}
#[test]
fn chinese_wrap_uses_available_width_and_preserves_source_clusters() {
    let f = fonts();
    let n = text("中文排版换行测试", 40.);
    let layout = f.node_layout(&n, Some(n.width)).unwrap();
    assert_eq!(layout.lines.len(), 4);
    assert!(layout.lines.iter().all(|l| l.width <= 40.000001));
    assert_eq!(layout.height, 4. * 20. * 1.35);
    assert_eq!(
        layout
            .lines
            .iter()
            .map(|l| (l.start, l.end))
            .collect::<Vec<_>>(),
        vec![(0, 2), (2, 4), (4, 6), (6, 8)]
    );
    assert!(layout.glyphs.iter().all(|g| g.cluster_end > g.cluster));
    let wider = f.node_layout(&n, Some(80.)).unwrap();
    assert_eq!(wider.lines.len(), 2);
}

#[test]
fn display_case_changes_outlines_without_changing_authored_text_or_caret_indices() {
    use futureox_design_kernel::font::TextCase;
    let f = fonts();
    let mut source = text("aßz", 500.);
    source.text_style.as_mut().unwrap().text_case = TextCase::Upper;
    let upper = text("ASSZ", 500.);
    assert_eq!(
        f.node_path(&source).unwrap().svg_data(),
        f.node_path(&upper).unwrap().svg_data()
    );
    assert_eq!(source.text, "aßz");
    let layout = f.node_layout(&source, Some(500.)).unwrap();
    assert_eq!(layout.lines[0].end, 3);
    assert!(
        layout
            .glyphs
            .iter()
            .all(|g| g.cluster < 3 && g.cluster_end <= 3)
    );
    assert!(layout.glyphs.iter().filter(|g| g.cluster == 1).count() >= 2);
    assert!(f.caret_at(&source, 3).is_ok());
    assert!(f.caret_at(&source, 4).is_err());
    source.text_runs = vec![TextRun {
        start: 1,
        end: 2,
        text_case: Some(TextCase::Original),
        ..Default::default()
    }]
    .into();
    assert_eq!(
        f.node_path(&source).unwrap().svg_data(),
        f.node_path(&text("AßZ", 500.)).unwrap().svg_data()
    );
}
#[test]
fn trailing_newlines_and_blank_paragraphs_have_line_boxes() {
    let f = fonts();
    let mut n = text("A\r\n\n", 200.);
    let layout = f.node_layout(&n, Some(200.)).unwrap();
    assert_eq!(layout.lines.len(), 3);
    assert_eq!(layout.glyphs.len(), 1);
    n.text_style.as_mut().unwrap().line_height = 2.;
    assert_eq!(f.node_layout(&n, Some(200.)).unwrap().height, 120.);
}
#[test]
fn weight_and_styled_ranges_share_the_outline_and_measurement_pipeline() {
    let f = fonts();
    let mut n = text("设计 Text", 500.);
    let ordinary = f.node_path(&n).unwrap().svg_data();
    n.text_style.as_mut().unwrap().weight = 800.;
    assert_ne!(ordinary, f.node_path(&n).unwrap().svg_data());
    n.text_runs = vec![TextRun {
        start: 0,
        end: 2,
        font_id: None,
        font_size: Some(40.),
        weight: Some(600.),
        ..Default::default()
    }]
    .into();
    let layout = f.node_layout(&n, Some(500.)).unwrap();
    assert_eq!(layout.height, 54.);
    let measured = f.node_measure(&n, Some(500.)).unwrap();
    assert_eq!(
        (layout.width, layout.height),
        (measured.width, measured.height)
    );
    assert!(measured.path.commands.is_empty());
}
#[test]
fn italic_shears_ink_and_preserves_the_shaped_line() {
    let f = fonts();
    let mut n = text("H", 100.);
    let plain = f.node_layout(&n, Some(100.)).unwrap();
    n.text_runs = vec![TextRun {
        start: 0,
        end: 1,
        italic: Some(true),
        ..Default::default()
    }]
    .into();
    let italic = f.node_layout(&n, Some(100.)).unwrap();
    assert_eq!((italic.width, italic.height), (plain.width, plain.height));
    assert_eq!(
        (
            italic.glyphs[0].x,
            italic.glyphs[0].y,
            italic.glyphs[0].advance
        ),
        (
            plain.glyphs[0].x,
            plain.glyphs[0].y,
            plain.glyphs[0].advance
        )
    );
    assert_ne!(italic.path.svg_data(), plain.path.svg_data());
}

#[test]
fn missing_fonts_and_split_grapheme_ranges_are_errors() {
    let f = fonts();
    let mut n = text("e\u{301}", 100.);
    n.text_runs = vec![TextRun {
        start: 0,
        end: 1,
        font_id: None,
        font_size: None,
        weight: Some(700.),
        ..Default::default()
    }]
    .into();
    assert!(f.node_layout(&n, Some(100.)).is_err());
    n.text_runs.clear();
    n.text_style = Some(Box::new(TextStyle {
        font_id: "missing".into(),
        ..TextStyle::default()
    }));
    // A vanished resource no longer fails the render: the cluster degrades to
    // the embedded default face (historically this hard error blanked whole
    // canvases when one font id went stale).
    let layout = f.node_path(&n).unwrap();
    assert!(!layout.commands.is_empty());
}
#[test]
fn document_fonts_are_portable_and_corrupt_fonts_do_not_replace_the_loaded_document() {
    let f = fonts();
    let mut resources = BTreeMap::new();
    resources.insert(
        "custom".into(),
        FontResource {
            family: "Portable Noto".into(),
            data: base64::engine::general_purpose::STANDARD
                .encode(font_bytes())
                .into(),
            index: 0,
            postscript: None,
            style: None,
        },
    );
    let n = text("设计", 100.);
    let ordinary = f.node_path(&n).unwrap().svg_data();
    let mut custom = n.clone();
    custom.text_style.as_mut().unwrap().font_id = "custom".into();
    assert_eq!(
        ordinary,
        f.with_resources(&resources)
            .unwrap()
            .node_path(&custom)
            .unwrap()
            .svg_data()
    );
    let mut doc = json!({"schemaVersion":1,"id":"d","name":"fonts","pages":[{"id":"p","name":"p","background":"#ffffff","children":["t"]}],"nodes":{"t":custom},"fonts":resources});
    let mut engine = Engine::new();
    engine.load_font(&font_bytes()).unwrap();
    engine.load_document(&doc.to_string()).unwrap();
    doc["fonts"]["custom"]["data"] = json!("YWJj");
    assert!(engine.load_document(&doc.to_string()).is_err());
    let options = serde_json::from_value(
        json!({"pageId":"p","width":100,"height":60,"view":{"x":0,"y":0,"zoom":1}}),
    )
    .unwrap();
    assert!(engine.render(&options).is_ok());
}

#[test]
fn issue_7227_text_run_italic_option_inherits_layer_italic_and_honors_explicit_false() {
    let f = fonts();
    let render_text = |node_value: serde_json::Value| -> Vec<u8> {
        let doc = json!({
            "schemaVersion": 27,
            "id": "italic-7227",
            "name": "Italic inheritance",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["t"]}],
            "nodes": {"t": node_value}
        });
        let mut engine = Engine::new();
        engine.load_font(&font_bytes()).unwrap();
        engine.load_document(&doc.to_string()).unwrap();
        let options = serde_json::from_value(json!({
            "pageId": "p", "width": 240, "height": 80,
            "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        engine.render(&options).unwrap()
    };
    let diff_pixels = |a: &[u8], b: &[u8]| -> usize {
        a.chunks_exact(4)
            .zip(b.chunks_exact(4))
            .filter(|(x, y)| x != y)
            .count()
    };

    // 1. All-italic reference layer (no runs).
    let base_node = |runs: serde_json::Value| {
        json!({
            "id": "t", "kind": "text", "name": "T",
            "transform": [1, 0, 0, 1, 12, 16], "width": 220, "height": 56,
            "text": "Hello World", "fontSize": 28,
            "fills": [{"kind": "solid", "color": "#111111"}],
            "textStyle": {
                "fontId": "default", "fallbacks": [], "weight": 400, "italic": true,
                "lineHeight": 1.35, "letterSpacing": 0, "wrap": false,
                "align": "start", "direction": "auto"
            },
            "textRuns": runs
        })
    };
    let all_italic = render_text(base_node(json!([])));

    // 2. Run omitting `italic` (e.g. local fontSize/color/link edit or post-applyWholeTextStyle)
    //    MUST inherit `textStyle.italic = true` and render bit-identical to all-italic.
    let size_only_run = render_text(base_node(json!([{"start": 6, "end": 11, "fontSize": 28}])));
    assert_eq!(
        diff_pixels(&size_only_run, &all_italic),
        0,
        "TextRun omitting italic must inherit textStyle.italic=true"
    );

    // 3. Explicit `italic: true` on the run matches all-italic too.
    let explicit_true = render_text(base_node(
        json!([{"start": 6, "end": 11, "fontSize": 28, "italic": true}]),
    ));
    assert_eq!(diff_pixels(&explicit_true, &all_italic), 0);

    // 4. Explicit `italic: false` overrides `textStyle.italic = true` to upright for "World".
    let explicit_false = render_text(base_node(
        json!([{"start": 6, "end": 11, "fontSize": 28, "italic": false}]),
    ));
    assert!(
        diff_pixels(&explicit_false, &all_italic) > 20,
        "TextRun with explicit italic:false must render upright even on an italic layer"
    );

    // 5. Path-level check: None inherits layer italic; Some(false) yields upright outline.
    let mut inherited = text("Hello World", 220.);
    inherited.font_size = 28.;
    inherited.text_style.as_mut().unwrap().italic = true;
    let ref_svg = f.node_path(&inherited).unwrap().svg_data();
    inherited.text_runs = vec![TextRun {
        start: 6,
        end: 11,
        font_size: Some(28.),
        ..Default::default()
    }]
    .into();
    assert_eq!(f.node_path(&inherited).unwrap().svg_data(), ref_svg);
    inherited.text_runs[0].italic = Some(false);
    assert_ne!(f.node_path(&inherited).unwrap().svg_data(), ref_svg);

    // 6. Three-state JSON serde contract: None omits field, Some(true/false) preserves it.
    let omitted: TextRun = serde_json::from_value(json!({"start": 0, "end": 5})).unwrap();
    assert_eq!(omitted.italic, None);
    assert!(serde_json::to_value(&omitted).unwrap().get("italic").is_none());
    let forced_off: TextRun =
        serde_json::from_value(json!({"start": 0, "end": 5, "italic": false})).unwrap();
    assert_eq!(forced_off.italic, Some(false));
    assert_eq!(serde_json::to_value(&forced_off).unwrap()["italic"], json!(false));
    let forced_on: TextRun =
        serde_json::from_value(json!({"start": 0, "end": 5, "italic": true})).unwrap();
    assert_eq!(forced_on.italic, Some(true));
    assert_eq!(serde_json::to_value(&forced_on).unwrap()["italic"], json!(true));

    // 7. Native .fig export/import roundtrip preserves inherited italic (`None`)
    //    for color/size-only runs AND explicit upright (`Some(false)`) override.
    let fig_source: futureox_design_kernel::scene::Document = serde_json::from_value(json!({
        "schemaVersion": 27,
        "id": "fig-italic-7227",
        "name": "FIG italic runs",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["t"]}],
        "nodes": {
            "t": {
                "id": "t", "kind": "text", "name": "ItalicRich",
                "transform": [1, 0, 0, 1, 10, 10], "width": 240, "height": 48,
                "text": "Hello World Plain", "fontSize": 24,
                "fills": [{"kind": "solid", "color": "#111111"}],
                "textStyle": {
                    "fontId": "default", "fallbacks": [], "weight": 400, "italic": true,
                    "lineHeight": 1.35, "letterSpacing": 0, "wrap": false,
                    "align": "start", "direction": "auto"
                },
                "textRuns": [
                    {"start": 6, "end": 11, "color": "#dc2626"},
                    {"start": 12, "end": 17, "italic": false}
                ]
            }
        }
    }))
    .unwrap();
    let fig_bytes = futureox_design_kernel::fig::export_fig(&fig_source).unwrap();
    let reopened = futureox_design_kernel::fig::import_fig_native(&fig_bytes).unwrap();
    let re_node = reopened
        .nodes
        .values()
        .find(|n| n.kind == "text")
        .expect("reopened text");
    assert!(re_node.text_style.as_ref().unwrap().italic);
    let color_run = re_node
        .text_runs
        .iter()
        .find(|r| r.start == 6 && r.end == 11)
        .expect("color-only run");
    assert_eq!(
        color_run.italic, None,
        "color-only run on italic layer must remain None (inherited) across .fig roundtrip"
    );
    let plain_run = re_node
        .text_runs
        .iter()
        .find(|r| r.start == 12 && r.end == 17)
        .expect("explicit upright run");
    assert_eq!(
        plain_run.italic,
        Some(false),
        "explicit upright run on italic layer must round-trip as Some(false)"
    );
}
