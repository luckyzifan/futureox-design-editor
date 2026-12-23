use super::super::*;

fn bundled(path: &str) -> Vec<u8> {
    std::fs::read(format!(
        "{}/../../../frontend/design-client/public/fonts/{path}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

fn fallback_document() -> String {
    serde_json::json!({
        "schemaVersion": 16,
        "id": "fallback-1263",
        "name": "fallback 1263",
        "pages": [{"id": "p", "name": "p", "children": ["missing", "glyphs"], "background": "#ffffff"}],
        "nodes": {
            "missing": {
                "id": "missing", "kind": "text", "text": "WIDEHEADLINE",
                "fontSize": 24, "width": 84, "height": 72,
                "transform": [1, 0, 0, 1, 8, 8],
                "textStyle": {
                    "fontId": "default", "wrap": true, "weight": 700,
                    "lineHeight": 1.0, "lineBoxBaseline": "sketch-fixed-advance"
                },
                "fills": [{"kind": "solid", "color": "#111111"}]
            },
            "glyphs": {
                "id": "glyphs", "kind": "text", "text": "AB中文CD",
                "fontSize": 24, "width": 260, "height": 48,
                "transform": [1, 0, 0, 1, 8, 120],
                "textStyle": {
                    "fontId": "default", "wrap": true, "lineHeight": 1.0,
                    "fallbacks": ["default"]
                },
                "fills": [{"kind": "solid", "color": "#111111"}]
            }
        },
        "designSystem": {"sketchContainers": {"nodeMetadata": {
            "missing": {"bindings": {"sketchSourceFonts": serde_json::json!({
                "style": "YouSheBiaoTiHei"
            }).to_string()}},
            "glyphs": {"bindings": {"sketchSourceFonts": serde_json::json!({
                "style": "ABeeZee-Regular"
            }).to_string()}}
        }}},
        "fonts": {}
    })
    .to_string()
}

fn fallback_payload() -> String {
    let b64 = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);
    let abeezee = bundled("abeezee/ABeeZee-Regular.ttf");
    let dejavu = bundled("dejavu/DejaVuSans.ttf");
    let noto = bundled("NotoSansSC.ttf");
    serde_json::json!([
        {
            "family": "ABeeZee",
            "postscript": "ABeeZee-Regular",
            "data": b64(&abeezee),
            "index": 0
        },
        {
            "family": "DejaVu Sans",
            "postscript": "DejaVuSans",
            "data": b64(&dejavu),
            "index": 0,
            "sketchSystemFallback": true
        },
        {
            "family": "Noto Sans SC",
            "postscript": "NotoSansSC-Regular",
            "data": b64(&noto),
            "index": 0,
            "sketchSystemFallback": true
        }
    ])
    .to_string()
}

fn analytic_options() -> crate::RenderOptions {
    serde_json::from_value(serde_json::json!({
        "pageId": "p",
        "width": 320,
        "height": 180,
        "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
        "grid": false,
        "transparent": false,
        "rasterProfile": "analytic"
    }))
    .unwrap()
}

#[test]
fn missing_commercial_sketch_source_face_uses_host_fallback_without_mutating_source_names() {
    let doc_json = fallback_document();
    let doc: crate::scene::Document = serde_json::from_str(&doc_json).unwrap();
    let noto = bundled("NotoSansSC.ttf");

    let mut portable = Fonts::new();
    portable.load(&noto).unwrap();
    assert!(portable.adopt_sketch_source_fonts(&doc));
    let before = portable
        .node_measure(&doc.nodes["missing"], Some(84.))
        .unwrap();
    assert!(before.glyphs.iter().all(|glyph| glyph.font_id == "default"));

    let mut wasm = Fonts::new();
    wasm.load(&noto).unwrap();
    assert!(wasm.adopt_sketch_source_fonts(&doc));
    assert!(wasm.install_local_fonts_json(&fallback_payload()).unwrap() >= 2);
    let abeezee_id = wasm
        .local_face_id("ABeeZee-Regular")
        .expect("ABeeZee source face")
        .to_owned();

    // Missing source face (layout fallback): the whole node lays out on the
    // host-owned fallback face and keeps the unbreakable token intact.
    assert!(wasm.uses_fallback_font_metrics(&doc.nodes["missing"]));
    let missing = wasm.node_measure(&doc.nodes["missing"], Some(84.)).unwrap();
    assert!(!missing.glyphs.is_empty());
    assert!(
        missing
            .glyphs
            .iter()
            .all(|glyph| glyph.font_id.starts_with(HOST_FONT_ID_PREFIX)
                && glyph.font_id != abeezee_id)
    );
    let missing_layout = wasm.node_layout(&doc.nodes["missing"], Some(84.)).unwrap();
    assert_eq!(
        missing_layout.lines.len(),
        1,
        "fallback metrics must not split an unbreakable token mid-word"
    );
    assert!(missing_layout.width > 84.);
    assert!(
        missing_layout.width.is_finite() && missing_layout.width < 84. * 4.,
        "fallback token width stays bounded: {}",
        missing_layout.width
    );
    assert!(
        missing_layout.height.is_finite()
            && missing_layout.height > 0.
            && missing_layout.height <= 24. * 4.
    );

    // Resolved source face with missing glyph coverage (glyph fallback): the
    // authored source face keeps layout metrics for Latin while only the
    // uncovered CJK clusters fall through to the document fallback.
    assert!(!wasm.uses_fallback_font_metrics(&doc.nodes["glyphs"]));
    let glyphs = wasm.node_measure(&doc.nodes["glyphs"], Some(260.)).unwrap();
    assert!(
        glyphs
            .glyphs
            .iter()
            .any(|glyph| glyph.font_id == abeezee_id && glyph.id != 0)
    );
    assert!(
        glyphs
            .glyphs
            .iter()
            .any(|glyph| glyph.font_id == "default" && glyph.id != 0)
    );

    // Authored source names and font ids stay untouched by runtime fallback.
    assert_eq!(
        doc.nodes["missing"].text_style.as_ref().unwrap().font_id,
        "default"
    );
    assert_eq!(
        doc.nodes["glyphs"].text_style.as_ref().unwrap().font_id,
        "default"
    );
    let sources = crate::text_model::sketch_source_names_by_node(&doc);
    assert_eq!(
        sources
            .get("missing")
            .and_then(|source| source.style.as_deref()),
        Some("YouSheBiaoTiHei")
    );
}

#[test]
fn wasm_host_fallback_changes_rendered_pixels_and_clears_with_empty_payload() {
    let doc_json = fallback_document();
    let noto = bundled("NotoSansSC.ttf");
    let options = analytic_options();
    let mut portable = crate::Engine::new();
    portable.load_font(&noto).unwrap();
    portable.load_document(&doc_json).unwrap();
    let portable_png = portable.render_png(&options).unwrap();

    let mut host = crate::Engine::new();
    host.load_font(&noto).unwrap();
    host.load_document(&doc_json).unwrap();
    host.fonts
        .install_local_fonts_json(&fallback_payload())
        .unwrap();
    let host_png = host.render_png(&options).unwrap();
    assert_ne!(host_png, portable_png);
    assert_eq!(
        host.doc.as_ref().unwrap().nodes["missing"]
            .text_style
            .as_ref()
            .unwrap()
            .font_id,
        "default"
    );

    host.fonts.install_local_fonts_json("[]").unwrap();
    let cleared = host
        .fonts
        .node_measure(&host.doc.as_ref().unwrap().nodes["missing"], Some(84.))
        .unwrap();
    assert!(
        cleared
            .glyphs
            .iter()
            .all(|glyph| glyph.font_id == "default")
    );
}
