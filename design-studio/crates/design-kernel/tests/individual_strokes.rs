use futureox_design_kernel::{
    Engine, RenderOptions, binfmt, design_system, fig, geometry, hit_test,
    math::Point, scene::Document, svg_export,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn guid(session: u64, local: u64) -> Value {
    json!({ "sessionID": session, "localID": local })
}

fn pixel(rgba: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
    let idx = ((y * width + x) * 4) as usize;
    [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]]
}

fn render_doc_rgba(doc: &Document, page_id: &str, width: u32, height: u32) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).expect("serialize doc"))
        .expect("load document");
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": page_id,
        "width": width,
        "height": height,
        "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 }
    }))
    .expect("render options");
    engine.render(&options).expect("render rgba")
}

#[test]
fn fig_bottom_only_divider_renders_crisp_1px_band_without_touching_other_sides() {
    let changes = vec![
        json!({
            "guid": guid(0, 1),
            "type": "CANVAS",
            "name": "Page",
            "backgroundColor": { "r": 1.0, "g": 1.0, "b": 1.0, "a": 1.0 },
            "parentIndex": { "guid": guid(0, 0), "position": "!" }
        }),
        json!({
            "guid": guid(1, 2),
            "type": "FRAME",
            "name": "Header Row",
            "parentIndex": { "guid": guid(0, 1), "position": "a" },
            "size": { "x": 40.0, "y": 24.0 },
            "transform": { "m00": 1.0, "m01": 0.0, "m02": 4.0, "m10": 0.0, "m11": 1.0, "m12": 4.0 },
            "fillPaints": [{
                "type": "SOLID",
                "color": { "r": 1.0, "g": 1.0, "b": 1.0, "a": 1.0 },
                "opacity": 1.0,
                "visible": true
            }],
            "strokePaints": [{
                "type": "SOLID",
                "color": { "r": 0.0, "g": 0.0, "b": 0.0, "a": 1.0 },
                "opacity": 1.0,
                "visible": true
            }],
            "strokeAlign": "INSIDE",
            "strokeWeight": 1.0,
            "borderStrokeWeightsIndependent": true,
            "borderTopWeight": 0.0,
            "borderRightWeight": 0.0,
            "borderBottomWeight": 1.0,
            "borderLeftWeight": 0.0
        }),
    ];

    let doc = fig::document_from_canvas(&json!({ "nodeChanges": changes }), BTreeMap::new(), Vec::new())
        .expect("import bottom-only divider");
    assert_eq!(doc.schema_version, 38);
    doc.validate().expect("valid schema 38 document");

    let frame = &doc.nodes["fig-1-2"];
    assert_eq!(frame.stroke_weights.as_deref().copied(), Some([0.0, 0.0, 1.0, 0.0]));

    let rgba = render_doc_rgba(&doc, "fig-0-1", 48, 32);
    // Frame sits at [4..44, 4..28]. Inside bottom=1px occupies y=27 across x=4..43.
    for x in 4..44 {
        assert_eq!(pixel(&rgba, 48, x, 27), [0, 0, 0, 255], "bottom 1px band at x={x}");
        assert_eq!(pixel(&rgba, 48, x, 26), [255, 255, 255, 255], "row above bottom band at x={x}");
        assert_eq!(pixel(&rgba, 48, x, 4), [255, 255, 255, 255], "top edge untouched at x={x}");
    }
    for y in 4..27 {
        assert_eq!(pixel(&rgba, 48, 4, y), [255, 255, 255, 255], "left edge untouched at y={y}");
        assert_eq!(pixel(&rgba, 48, 43, y), [255, 255, 255, 255], "right edge untouched at y={y}");
    }

    // SVG and PDF export both emit the exact 1px bottom band path cleanly.
    let svg = svg_export::export_svg(&doc, "fig-0-1").expect("export svg");
    assert!(svg.contains("d=\"M 40 24 L 0 24 L 0 23 L 40 23 Z\""), "{svg}");
    assert!(!svg.contains("stroke-width="), "individual stroke exports as filled band: {svg}");

    let mut engine = Engine::new();
    engine.load_document(&serde_json::to_string(&doc).unwrap()).unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "fig-0-1",
        "width": 48,
        "height": 32,
        "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 }
    }))
    .unwrap();
    let pdf = engine.export_pdf_vector(&options).expect("export pdf");
    assert!(pdf.starts_with(b"%PDF-1.7"));
    let pdf_text = String::from_utf8_lossy(&pdf);
    assert!(pdf_text.contains("\nf\n") || pdf_text.contains(" f\n"), "{pdf_text}");

    // GPU scene compiles the pre-aligned band with align="center" so WebGPU applies no secondary fill clip.
    let gpu = engine.compile_gpu(&options).expect("compile gpu");
    let gpu_node = &gpu.nodes["fig-1-2"];
    assert_eq!(gpu_node.strokes.len(), 1);
    assert_eq!(gpu_node.strokes[0].align, "center");

    // .fd binary round-trip preserves stroke_weights and identical pixels.
    let encoded = binfmt::encode(&doc);
    let decoded = binfmt::decode(&encoded).expect("decode .fd");
    assert_eq!(decoded.schema_version, 38);
    assert_eq!(
        decoded.nodes["fig-1-2"].stroke_weights.as_deref().copied(),
        Some([0.0, 0.0, 1.0, 0.0])
    );
    let decoded_rgba = render_doc_rgba(&decoded, "fig-0-1", 48, 32);
    assert_eq!(rgba, decoded_rgba);
}

#[test]
fn custom_four_side_rounded_strokes_render_across_inside_center_outside_and_hit_test() {
    for (align, expected_top_y, expected_bottom_y) in [
        ("inside", 11u32, 47u32),
        ("center", 10u32, 50u32),
        ("outside", 9u32, 53u32),
    ] {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 38,
            "id": "00000000-0000-4000-8000-000000000001",
            "name": "Rounded Individual Strokes",
            "pages": [{
                "id": "00000000-0000-4000-8000-000000000002",
                "name": "Page 1",
                "background": "#ffffff",
                "children": ["00000000-0000-4000-8000-000000000003"]
            }],
            "nodes": {
                "00000000-0000-4000-8000-000000000003": {
                    "id": "00000000-0000-4000-8000-000000000003",
                    "name": "Card",
                    "kind": "rectangle",
                    "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 10.0],
                    "width": 60.0,
                    "height": 40.0,
                    "radii": [8.0, 10.0, 12.0, 6.0],
                    "smoothing": 0.6,
                    "fills": [],
                    "strokes": [{
                        "id": "s1",
                        "paint": { "id": "p1", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true, "angle": 0.0, "stops": [], "fit": "cover", "blend": "normal" },
                        "width": 2.0,
                        "align": align,
                        "cap": "butt",
                        "join": "round",
                        "dash": "",
                        "visible": true
                    }],
                    "strokeWeights": [2.0, 4.0, 6.0, 8.0],
                    "effects": [],
                    "children": [],
                    "visible": true,
                    "locked": false,
                    "opacity": 1.0,
                    "blend": "normal",
                    "clip": false,
                    "mask": false,
                    "points": 0,
                    "innerRadius": 0.0,
                    "text": "",
                    "fontSize": 16.0
                }
            }
        }))
        .expect("parse document");
        doc.validate().expect("valid rounded individual stroke document");

        let rgba = render_doc_rgba(&doc, "00000000-0000-4000-8000-000000000002", 84, 64);
        assert_eq!(
            pixel(&rgba, 84, 40, expected_top_y),
            [255, 0, 0, 255],
            "top stroke band painted for align={align}"
        );
        assert_eq!(
            pixel(&rgba, 84, 40, expected_bottom_y),
            [255, 0, 0, 255],
            "bottom stroke band painted for align={align}"
        );
        assert_eq!(
            pixel(&rgba, 84, 40, 30),
            [255, 255, 255, 255],
            "hollow interior stays unpainted for align={align}"
        );

        let card = &doc.nodes["00000000-0000-4000-8000-000000000003"];
        // Center of un-filled rectangle (local 30, 20) does not hit stroke; bottom band hits.
        assert!(!hit_test(card, Point::new(30.0, 20.0), 0.5).unwrap());
        let local_bottom_y = expected_bottom_y as f64 - 10.0 + 0.5;
        assert!(hit_test(card, Point::new(30.0, local_bottom_y), 0.5).unwrap());

        let outlined = geometry(&serde_json::to_string(&json!({
            "operation": "outline",
            "nodes": [card]
        })).unwrap())
        .expect("outline stroke geometry");
        let parsed: Vec<Vec<Vec<Point>>> = serde_json::from_str(&outlined).unwrap();
        assert_eq!(parsed.len(), 1);
        assert!(parsed[0].len() >= 2, "4-sided ring outlines into outer + inner contours");
    }
}

#[test]
fn per_side_stroke_float_variables_resolve_across_modes_and_schema_gates_reject_legacy() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 37,
        "id": "00000000-0000-4000-8000-000000000010",
        "name": "Variable Stroke Weights",
        "designSystem": {
            "collections": {
                "col-1": { "name": "Density", "modes": ["Compact", "Spacious"], "defaultMode": "Compact" }
            },
            "variables": {
                "var-bottom": {
                    "name": "border/bottom",
                    "collection": "col-1",
                    "kind": "number",
                    "scopes": ["STROKE_FLOAT"],
                    "values": { "Compact": 1.0, "Spacious": 4.0 }
                }
            },
            "activeModes": { "col-1": "Compact" },
            "styles": {},
            "libraries": {}
        },
        "pages": [{
            "id": "00000000-0000-4000-8000-000000000011",
            "name": "Page 1",
            "background": "#ffffff",
            "children": ["00000000-0000-4000-8000-000000000012"]
        }],
        "nodes": {
            "00000000-0000-4000-8000-000000000012": {
                "id": "00000000-0000-4000-8000-000000000012",
                "name": "Row",
                "kind": "frame",
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "width": 32.0,
                "height": 20.0,
                "radii": [0.0, 0.0, 0.0, 0.0],
                "smoothing": 0.0,
                "fills": [],
                "strokes": [{
                    "id": "s1",
                    "paint": { "id": "p1", "kind": "solid", "color": "#000000", "opacity": 1.0, "visible": true, "angle": 0.0, "stops": [], "fit": "cover", "blend": "normal" },
                    "width": 0.0,
                    "align": "inside",
                    "cap": "butt",
                    "join": "miter",
                    "dash": "",
                    "visible": true
                }],
                "strokeWeights": [0.0, 0.0, 1.0, 0.0],
                "bindings": { "strokeWeights.2": "var-bottom" },
                "effects": [],
                "children": [],
                "visible": true,
                "locked": false,
                "opacity": 1.0,
                "blend": "normal",
                "clip": true,
                "mask": false,
                "points": 0,
                "innerRadius": 0.0,
                "text": "",
                "fontSize": 16.0
            }
        }
    }))
    .unwrap();

    // Schema 37 must reject individual stroke weights / bindings.
    assert!(doc.validate().is_err());
    doc.schema_version = 38;
    doc.validate().expect("schema 38 admits per-side bindings");
    assert!(design_system::scope_allows(
        Some(&["STROKE_FLOAT".to_string()]),
        "strokeWeights.2"
    ));

    let mut compact = doc.clone();
    design_system::resolve(&mut compact).unwrap();
    assert_eq!(
        compact.nodes["00000000-0000-4000-8000-000000000012"]
            .stroke_weights
            .as_deref()
            .copied(),
        Some([0.0, 0.0, 1.0, 0.0])
    );

    let mut spacious = doc.clone();
    spacious
        .design_system
        .as_mut()
        .unwrap()
        .active_modes
        .insert("col-1".into(), "Spacious".into());
    design_system::resolve(&mut spacious).unwrap();
    assert_eq!(
        spacious.nodes["00000000-0000-4000-8000-000000000012"]
            .stroke_weights
            .as_deref()
            .copied(),
        Some([0.0, 0.0, 4.0, 0.0])
    );
    let spacious_rgba = render_doc_rgba(&spacious, "00000000-0000-4000-8000-000000000011", 32, 20);
    // Bottom 4px band occupies y=16..19; y=15 stays white.
    for y in 16..20 {
        assert_eq!(pixel(&spacious_rgba, 32, 16, y), [0, 0, 0, 255]);
    }
    assert_eq!(pixel(&spacious_rgba, 32, 16, 15), [255, 255, 255, 255]);
}

#[test]
fn explicit_single_side_survives_zero_width_fd_roundtrip_and_schema_gate() {
    let document: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "00000000-0000-4000-8000-000000000020",
        "name": "Zero Width Side",
        "pages": [{
            "id": "00000000-0000-4000-8000-000000000021",
            "name": "Page 1",
            "background": "#ffffff",
            "children": ["00000000-0000-4000-8000-000000000022"]
        }],
        "nodes": {
            "00000000-0000-4000-8000-000000000022": {
                "id": "00000000-0000-4000-8000-000000000022",
                "name": "Card",
                "kind": "rectangle",
                "width": 40.0,
                "height": 24.0,
                "fills": [],
                "strokes": [{
                    "id": "s1",
                    "paint": { "id": "p1", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true, "angle": 0.0, "stops": [], "fit": "cover", "blend": "normal" },
                    "width": 0.0,
                    "align": "inside",
                    "cap": "butt",
                    "join": "miter",
                    "dash": "",
                    "visible": true,
                    "strokeSide": "top"
                }],
                "strokeWeights": [0.0, 0.0, 0.0, 0.0],
                "effects": [],
                "children": [],
                "visible": true,
                "locked": false,
                "opacity": 1.0,
                "blend": "normal",
                "clip": true,
                "mask": false,
                "points": 0,
                "innerRadius": 0.0,
                "text": "",
                "fontSize": 16.0
            }
        }
    }))
    .unwrap();
    document.validate().expect("schema 38 admits explicit side");

    let encoded = binfmt::encode(&document);
    let decoded = binfmt::decode(&encoded).expect("decode fd");
    assert_eq!(
        decoded.nodes["00000000-0000-4000-8000-000000000022"]
            .strokes[0]
            .stroke_side,
        Some(futureox_design_kernel::individual_stroke::StrokeSide::Top)
    );
    assert_eq!(
        decoded.nodes["00000000-0000-4000-8000-000000000022"]
            .stroke_weights
            .as_deref()
            .copied(),
        Some([0.0, 0.0, 0.0, 0.0])
    );
    // All-zero weights still paint nothing; the explicit side only guides a later width edit.
    let clear = render_doc_rgba(&decoded, "00000000-0000-4000-8000-000000000021", 40, 24);
    assert!(clear.chunks_exact(4).all(|pixel| pixel == [255, 255, 255, 255]));

    let mut legacy = document.clone();
    legacy.schema_version = 37;
    assert!(
        legacy
            .validate()
            .unwrap_err()
            .contains("Individual stroke weights require document schema 38")
    );
    let mut orphan: Value = serde_json::to_value(&document).unwrap();
    orphan["nodes"]["00000000-0000-4000-8000-000000000022"]
        .as_object_mut()
        .unwrap()
        .remove("strokeWeights");
    let orphan: Document = serde_json::from_value(orphan).unwrap();
    assert!(
        orphan
            .validate()
            .unwrap_err()
            .contains("Individual stroke side requires individual stroke weights")
    );
}
