//! Font format parity tests (Figma/Sketch/PDF) and multi-font rendering
//! exactness + performance benchmark harness.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use futureox_design_kernel::{
    Engine, fig,
    font::{FontResource, Fonts},
    interop,
    scene::{Document, Node},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::time::Instant;

fn font_file(rel: &str) -> Vec<u8> {
    let path = format!(
        "{}/../../../frontend/design-client/public/fonts/{rel}",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read(&path).unwrap_or_else(|e| panic!("failed to read {path}: {e}"))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn font_resource(rel: &str, family: &str, postscript: &str) -> FontResource {
    FontResource {
        family: family.into(),
        data: STANDARD.encode(font_file(rel)).into(),
        index: 0,
        postscript: Some(postscript.into()),
        style: None,
    }
}

#[test]
fn fig_export_preserves_nine_weight_styles_and_variable_wght_axis() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "fig-var-weights",
        "name": "fig var weights",
        "pages": [{"id": "p1", "name": "Page 1", "children": ["t1", "t2"], "background": "#ffffff"}],
        "nodes": {
            "t1": {
                "id": "t1", "kind": "text", "name": "Heading",
                "text": "Roboto SemiBold & Italic",
                "fontSize": 24, "width": 320, "height": 40,
                "transform": [1, 0, 0, 1, 16, 16],
                "textStyle": { "fontId": "roboto-var", "weight": 600 },
                "textRuns": [
                    { "start": 0, "end": 15, "weight": 600 },
                    { "start": 16, "end": 24, "weight": 300, "italic": true }
                ],
                "fills": [{"kind": "solid", "color": "#111111"}]
            },
            "t2": {
                "id": "t2", "kind": "text", "name": "StaticFallback",
                "text": "Thin Weight",
                "fontSize": 18, "width": 200, "height": 30,
                "transform": [1, 0, 0, 1, 16, 72],
                "textStyle": { "fontId": "default", "weight": 100 },
                "fills": [{"kind": "solid", "color": "#222222"}]
            }
        },
        "fonts": {}
    }))
    .unwrap();
    doc.fonts.insert(
        "roboto-var".into(),
        font_resource("roboto/Roboto-Variable.ttf", "Roboto", "Roboto-Regular"),
    );

    let fig_bytes = fig::export_fig(&doc).unwrap();
    let (tree, _, _) = fig::read_fig(&fig_bytes).unwrap();
    let nodes = tree["nodeChanges"].as_array().unwrap();
    let t1 = nodes.iter().find(|n| n["name"] == "Heading").unwrap();
    assert_eq!(t1["fontName"]["family"], "Roboto");
    assert_eq!(t1["fontName"]["style"], "Semi Bold");
    let vars = t1["fontVariations"].as_array().unwrap();
    assert!(
        vars.iter()
            .any(|v| v["axisName"] == "wght" && v["value"].as_f64() == Some(600.0)),
        "expected wght=600 in fontVariations: {vars:?}"
    );
    let table = t1["textData"]["styleOverrideTable"].as_array().unwrap();
    let italic_entry = table
        .iter()
        .find(|e| e["fontName"]["style"] == "Light Italic")
        .expect("expected Light Italic style override entry");
    assert!(
        italic_entry["fontVariations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["axisName"] == "wght" && v["value"].as_f64() == Some(300.0))
    );

    let t2 = nodes
        .iter()
        .find(|n| n["name"] == "StaticFallback")
        .unwrap();
    assert_eq!(t2["fontName"]["style"], "Thin");

    // Re-importing the exported .fig recovers both run weight 300 and italic=true.
    let reopened = fig::import_fig_native(&fig_bytes).unwrap();
    let re_t1 = reopened
        .nodes
        .values()
        .find(|n| n.name == "Heading")
        .unwrap();
    assert_eq!(re_t1.text_style.as_ref().unwrap().weight, 600.);
    let re_italic = re_t1.text_runs.iter().find(|r| r.start == 16).unwrap();
    assert_eq!(re_italic.weight, Some(300.));
    assert_eq!(
        re_italic.italic,
        Some(true),
        "expected italic run to round-trip through .fig"
    );
}

#[test]
fn sketch_export_omits_wght_variation_on_static_fonts_and_preserves_run_features() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "sketch-static-vs-var",
        "name": "sketch font parity",
        "pages": [{"id": "p1", "name": "Page 1", "children": ["t-static", "t-var"], "background": "#ffffff"}],
        "nodes": {
            "t-static": {
                "id": "t-static", "kind": "text", "name": "StaticPoppins",
                "text": "Poppins Bold 0123",
                "fontSize": 20, "width": 260, "height": 32,
                "transform": [1, 0, 0, 1, 10, 10],
                "textStyle": { "fontId": "poppins-bold", "weight": 700 },
                "textRuns": [
                    { "start": 0, "end": 12, "weight": 700 },
                    { "start": 13, "end": 17, "weight": 700, "features": ["ss01"] }
                ],
                "fills": [{"kind": "solid", "color": "#111111"}]
            },
            "t-var": {
                "id": "t-var", "kind": "text", "name": "VarRoboto",
                "text": "Roboto 650",
                "fontSize": 20, "width": 260, "height": 32,
                "transform": [1, 0, 0, 1, 10, 56],
                "textStyle": { "fontId": "roboto-var", "weight": 650 },
                "fills": [{"kind": "solid", "color": "#111111"}]
            }
        },
        "designSystem": {
            "styles": {
                "s-static": {
                    "name": "Static Bold Style",
                    "kind": "text",
                    "value": { "fontId": "poppins-bold", "weight": 700, "fontSize": 20 }
                }
            }
        },
        "fonts": {}
    }))
    .unwrap();
    doc.fonts.insert(
        "poppins-bold".into(),
        font_resource("poppins/Poppins-Bold.ttf", "Poppins Bold", "Poppins-Bold"),
    );
    doc.fonts.insert(
        "roboto-var".into(),
        font_resource("roboto/Roboto-Variable.ttf", "Roboto", "Roboto-Regular"),
    );

    let sketch_bytes = interop::export_sketch(&doc).unwrap();
    let files = interop::read_zip_public(&sketch_bytes).unwrap();
    let document_json: Value = serde_json::from_slice(&files["document.json"]).unwrap();

    // fontFamilyName should be the true typographic/family name ("Poppins"), not "Poppins Bold".
    let font_refs = document_json["fontReferences"].as_array().unwrap();
    let poppins_ref = font_refs
        .iter()
        .find(|r| {
            r["postscriptNames"]
                .as_array()
                .is_some_and(|ps| ps.iter().any(|p| p == "Poppins-Bold"))
        })
        .expect("Poppins fontReference");
    assert_eq!(poppins_ref["fontFamilyName"], "Poppins");

    // Shared text style using static Poppins-Bold must NOT emit variation["2003265652"].
    let shared_styles = document_json["layerTextStyles"]["objects"]
        .as_array()
        .unwrap();
    let static_style = &shared_styles[0]["value"]["textStyle"]["encodedAttributes"]["MSAttributedStringFontAttribute"]
        ["attributes"];
    assert!(
        static_style.pointer("/variation/2003265652").is_none(),
        "static font shared style must not emit wght variation: {static_style}"
    );

    let page_key = files.keys().find(|k| k.starts_with("pages/")).unwrap();
    let page_json: Value = serde_json::from_slice(&files[page_key]).unwrap();
    let layers = page_json["layers"].as_array().unwrap();
    let static_layer = layers
        .iter()
        .find(|l| l["name"] == "StaticPoppins")
        .unwrap();
    let static_attrs = static_layer["attributedString"]["attributes"]
        .as_array()
        .unwrap();
    for attr in static_attrs {
        let font_attr = &attr["attributes"]["MSAttributedStringFontAttribute"]["attributes"];
        assert!(
            font_attr.pointer("/variation/2003265652").is_none(),
            "static font run must not emit wght variation: {font_attr}"
        );
    }
    // Second run with features=["ss01"] must emit featureSettings on its Sketch fontDescriptor.
    let second_run_features = static_attrs
        .iter()
        .find(|a| a["location"].as_u64() == Some(13))
        .and_then(|a| {
            a.pointer("/attributes/MSAttributedStringFontAttribute/attributes/featureSettings")
        })
        .and_then(Value::as_array)
        .expect("per-run OpenType featureSettings on Sketch run");
    assert!(
        second_run_features
            .iter()
            .any(|s| s["CTFeatureTypeIdentifier"] == 35 && s["CTFeatureSelectorIdentifier"] == 2),
        "expected ss01 (35, 2) in featureSettings: {second_run_features:?}"
    );

    // Variable font Roboto at weight 650 MUST emit variation["2003265652"] = 650.
    let var_layer = layers.iter().find(|l| l["name"] == "VarRoboto").unwrap();
    let var_wght = var_layer["attributedString"]["attributes"][0]
        .pointer("/attributes/MSAttributedStringFontAttribute/attributes/variation/2003265652")
        .and_then(Value::as_f64);
    assert_eq!(var_wght, Some(650.0));
}

#[test]
fn pdf_export_merges_widths_across_multiple_nodes_and_outlines_variable_bold() {
    let mut engine = Engine::new();
    engine.load_font(&font_file("NotoSansSC.ttf")).unwrap();
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "pdf-multi-node",
        "name": "pdf multi node",
        "pages": [{"id": "p1", "name": "Page 1", "children": ["n1", "n2", "n3"], "background": "#ffffff"}],
        "nodes": {
            "n1": {
                "id": "n1", "kind": "text", "name": "NodeA",
                "text": "AAA", "fontSize": 20, "width": 200, "height": 32,
                "transform": [1, 0, 0, 1, 10, 10],
                "textStyle": { "fontId": "default", "weight": 400 },
                "fills": [{"kind": "solid", "color": "#111111"}]
            },
            "n2": {
                "id": "n2", "kind": "text", "name": "NodeZ",
                "text": "ZZZ", "fontSize": 20, "width": 200, "height": 32,
                "transform": [1, 0, 0, 1, 10, 50],
                "textStyle": { "fontId": "default", "weight": 400 },
                "fills": [{"kind": "solid", "color": "#111111"}]
            },
            "n3": {
                "id": "n3", "kind": "text", "name": "VarBold",
                "text": "BoldRoboto", "fontSize": 22, "width": 240, "height": 36,
                "transform": [1, 0, 0, 1, 10, 90],
                "textStyle": { "fontId": "roboto-var", "weight": 700 },
                "fills": [{"kind": "solid", "color": "#111111"}]
            }
        },
        "fonts": {}
    }))
    .unwrap();
    doc.fonts.insert(
        "roboto-var".into(),
        font_resource("roboto/Roboto-Variable.ttf", "Roboto", "Roboto-Regular"),
    );
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let pdf_options = engine
        .parse_options(json!({
            "pageId": "p1",
            "width": 300,
            "height": 160,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0}
        }))
        .unwrap();
    let pdf = engine.export_pdf_vector(&pdf_options).unwrap();
    let text = String::from_utf8_lossy(&pdf);
    assert!(
        text.contains("/CIDFontType2"),
        "regular default font keeps CIDFontType2"
    );
    // Both 'A' (from n1) and 'Z' (from n2) glyphs must appear in the merged /W table.
    let mut fonts = Fonts::new();
    fonts.load(&font_file("NotoSansSC.ttf")).unwrap();
    let n1: Node = doc.nodes["n1"].clone();
    let n2: Node = doc.nodes["n2"].clone();
    let gid_a = fonts.node_layout(&n1, Some(200.)).unwrap().glyphs[0].id;
    let gid_z = fonts.node_layout(&n2, Some(200.)).unwrap().glyphs[0].id;
    let w_start = text.find("/W [").expect("/W table in PDF");
    let w_end = text[w_start..].find(">>").unwrap() + w_start;
    let w_slice = &text[w_start..w_end];
    assert!(
        w_slice.contains(&format!(" {gid_a} [")) || w_slice.contains(&format!("{} [", gid_a)),
        "expected glyph A ({gid_a}) in merged /W table: {w_slice}"
    );
    assert!(
        w_slice.contains(&format!(" {gid_z} [")) || w_slice.contains(&format!("{} [", gid_z)),
        "expected glyph Z ({gid_z}) in merged /W table: {w_slice}"
    );
    // Bold Roboto (wght=700 != def 400) must fall back to outlines (not embedded as /FontName/Roboto).
    assert!(
        !text.contains("/FontName/Roboto"),
        "non-default variable wght must export as exact vector outlines, not unvaried FontFile2"
    );
}

/// Multi-font rendering exactness + performance benchmark.
/// Run in release mode with `-- --nocapture` to inspect before/after timings and pixel SHA-256.
#[test]
fn multi_font_rendering_exactness_and_perf_benchmark() {
    let font_specs: &[(&str, &str, &str, &str)] = &[
        (
            "roboto",
            "roboto/Roboto-Variable.ttf",
            "Roboto",
            "Roboto-Regular",
        ),
        (
            "roboto-i",
            "roboto/Roboto-Italic.ttf",
            "Roboto Italic",
            "Roboto-Italic",
        ),
        (
            "inter",
            "inter/Inter-SemiBold.ttf",
            "Inter SemiBold",
            "Inter-SemiBold",
        ),
        (
            "opensans",
            "opensans/OpenSans-Variable.ttf",
            "Open Sans",
            "OpenSans-Regular",
        ),
        (
            "montserrat",
            "montserrat/Montserrat-Variable.ttf",
            "Montserrat",
            "Montserrat-Thin",
        ),
        (
            "dmsans",
            "dmsans/DMSans-Variable.ttf",
            "DM Sans",
            "DMSans-Regular",
        ),
        (
            "jetbrains",
            "jetbrainsmono/JetBrainsMono-Variable.ttf",
            "JetBrains Mono",
            "JetBrainsMono-Regular",
        ),
        (
            "playfair",
            "playfairdisplay/PlayfairDisplay-Variable.ttf",
            "Playfair Display",
            "PlayfairDisplay-Regular",
        ),
        ("lora", "lora/Lora-Variable.ttf", "Lora", "Lora-Regular"),
        (
            "poppins-r",
            "poppins/Poppins-Regular.ttf",
            "Poppins Regular",
            "Poppins-Regular",
        ),
        (
            "poppins-b",
            "poppins/Poppins-Bold.ttf",
            "Poppins Bold",
            "Poppins-Bold",
        ),
        (
            "abeezee",
            "abeezee/ABeeZee-Regular.ttf",
            "ABeeZee",
            "ABeeZee-Regular",
        ),
    ];

    let mut resources: BTreeMap<String, FontResource> = BTreeMap::new();
    for &(id, rel, family, ps) in font_specs {
        resources.insert(id.into(), font_resource(rel, family, ps));
    }

    let mut base_fonts = Fonts::new();
    base_fonts.load(&font_file("NotoSansSC.ttf")).unwrap();

    // Workload A: Fonts::with_resources() called repeatedly with unchanged resources.
    let loaded_fonts = base_fonts.with_resources(&resources).unwrap();
    let t0 = Instant::now();
    let mut cur_fonts = loaded_fonts.clone();
    for _ in 0..30 {
        cur_fonts = cur_fonts.with_resources(&resources).unwrap();
    }
    let with_resources_ms = t0.elapsed().as_secs_f64() * 1000.0;

    // Build a realistic 24-node multi-font document (variable + static + italic + CJK + runs).
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    let samples: &[(&str, f64, &str, f64, bool)] = &[
        (
            "roboto",
            700.,
            "Design System Typography — 设计系统字体排版",
            22.,
            false,
        ),
        (
            "roboto-i",
            400.,
            "Italic subheading with smooth kerning & ligatures",
            16.,
            false,
        ),
        (
            "inter",
            600.,
            "Inter UI SemiBold 1234567890 KPI Dashboard",
            18.,
            false,
        ),
        (
            "opensans",
            500.,
            "Open Sans Medium paragraph body copy wraps cleanly across multiple lines for layout measurement.",
            14.,
            true,
        ),
        (
            "montserrat",
            800.,
            "MONTSERRAT EXTRA BOLD HERO TITLE",
            20.,
            false,
        ),
        (
            "dmsans",
            500.,
            "DM Sans clean geometric headings and labels",
            15.,
            false,
        ),
        (
            "jetbrains",
            400.,
            "const render = (fps: number) => fps >= 60 ? 'ok' : 'slow';",
            13.,
            false,
        ),
        (
            "playfair",
            700.,
            "Playfair Display Editorial Serif Headline",
            22.,
            false,
        ),
        (
            "lora",
            500.,
            "Lora balanced editorial body typography for long reading.",
            14.,
            true,
        ),
        (
            "poppins-r",
            400.,
            "Poppins Regular static font sample text",
            15.,
            false,
        ),
        (
            "poppins-b",
            700.,
            "Poppins Bold static font call-to-action button",
            15.,
            false,
        ),
        (
            "abeezee",
            400.,
            "ABeeZee friendly display captions",
            15.,
            false,
        ),
    ];

    for repeat in 0..2 {
        for (i, &(font_id, weight, text, size, wrap)) in samples.iter().enumerate() {
            let idx = repeat * samples.len() + i;
            let id = format!("t{idx}");
            let x = 20.0 + (repeat as f64) * 440.0;
            let y = 20.0 + (i as f64) * 52.0;
            let mut node = json!({
                "id": id,
                "kind": "text",
                "name": format!("Text {idx}"),
                "text": text,
                "fontSize": size,
                "width": 410.0,
                "height": 46.0,
                "transform": [1, 0, 0, 1, x, y],
                "textStyle": {
                    "fontId": font_id,
                    "weight": weight,
                    "wrap": wrap,
                    "lineHeight": 1.3
                },
                "fills": [{"kind": "solid", "color": "#18181b"}]
            });
            if i == 0 {
                node["textRuns"] = json!([
                    {"start": 0, "end": 13, "weight": 800, "color": "#2563eb"},
                    {"start": 14, "end": 24, "weight": 400, "italic": true, "underline": true}
                ]);
            }
            children.push(json!(id));
            nodes.insert(id, node);
        }
    }

    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "multi-font-bench",
        "name": "Multi Font Benchmark",
        "pages": [{"id": "p1", "name": "Page 1", "children": children, "background": "#ffffff"}],
        "nodes": nodes,
        "fonts": {}
    }))
    .unwrap();
    doc.fonts = resources.clone();
    let doc_json = serde_json::to_string(&doc).unwrap();

    // Workload B: Repeated caret_at + hit_caret + node_measure across all 24 text nodes.
    let bench_nodes: Vec<Node> = (0..24)
        .map(|i| doc.nodes[&format!("t{i}")].clone())
        .collect();
    let t1 = Instant::now();
    let mut layout_hasher = Sha256::new();
    for iter in 0..5 {
        for n in &bench_nodes {
            let m = cur_fonts.node_measure(n, Some(n.width)).unwrap();
            let c = cur_fonts
                .caret_at(n, 5.min(n.text.encode_utf16().count()))
                .unwrap();
            let h = cur_fonts.hit_caret(n, 48.0, 10.0).unwrap();
            if iter == 0 {
                layout_hasher.update(
                    serde_json::to_vec(&(
                        m.width,
                        m.height,
                        m.lines.len(),
                        m.glyphs.len(),
                        c.x,
                        c.y,
                        h,
                    ))
                    .unwrap(),
                );
            }
        }
    }
    let measure_caret_ms = t1.elapsed().as_secs_f64() * 1000.0;
    let layout_digest = layout_hasher.finalize();
    let layout_sha: String = layout_digest.iter().map(|b| format!("{b:02x}")).collect();

    // Workload C: Full multi-font Engine load + cold analytic render + warm patch re-render.
    let mut engine = Engine::new();
    engine.load_font(&font_file("NotoSansSC.ttf")).unwrap();
    let t_load = Instant::now();
    engine.load_document(&doc_json).unwrap();
    let load_doc_ms = t_load.elapsed().as_secs_f64() * 1000.0;

    let options = engine
        .parse_options(json!({
            "pageId": "p1",
            "width": 900,
            "height": 680,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
            "rasterProfile": "analytic"
        }))
        .unwrap();

    let t_cold = Instant::now();
    let rgba_cold = engine.render(&options).unwrap();
    let cold_render_ms = t_cold.elapsed().as_secs_f64() * 1000.0;
    let rgba_sha = sha256_hex(&rgba_cold);

    // Simulate 10 non-font document reloads (e.g. moving a text node while fonts stay unchanged).
    let t_warm = Instant::now();
    for step in 1..=10 {
        let mut moved = doc.clone();
        moved.nodes.get_mut("t3").unwrap().transform.0[4] += step as f64;
        engine
            .load_document(&serde_json::to_string(&moved).unwrap())
            .unwrap();
        let _ = engine.render(&options).unwrap();
    }
    let warm_10_reloads_ms = t_warm.elapsed().as_secs_f64() * 1000.0;

    eprintln!(
        "FONT_PERF_BENCH with_resources_30x_ms={with_resources_ms:.2} measure_caret_5x24_ms={measure_caret_ms:.2} load_doc_ms={load_doc_ms:.2} cold_render_ms={cold_render_ms:.2} warm_10_reloads_ms={warm_10_reloads_ms:.2} layout_sha={layout_sha} rgba_sha={rgba_sha}"
    );
    // Bit-exact baseline digests for `harfrust` 0.16.2 + `skrifa` 0.50.0
    // OpenType 1.9 fixed-point HVAR/gvar evaluation (#2655, #2657).
    assert_eq!(
        layout_sha, "fae63606647e72f06144f8d5e2e642b13e2816a4a059f9d42192cea521ed63c4",
        "layout geometry/caret metrics drifted from baseline"
    );
    assert_eq!(
        rgba_sha, "651ccd147dd7ba5d991b5cdcff8cad626d8790bedcee424010511a9394aa96df",
        "analytic RGBA pixels drifted from baseline"
    );
}
