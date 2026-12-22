//! Regression coverage for #4823: Sketch compatibility export must report every
//! silent loss through structured notices, allow mesh bake resolution changes,
//! and expose structured refusal codes without leaking raw layer UUIDs.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use futureox_design_kernel::font::FontResource;
use futureox_design_kernel::interop::{
    SketchExportOptions, export_sketch, export_sketch_report, export_sketch_report_with_options,
    read_zip_public,
};
use futureox_design_kernel::scene::Document;
use serde_json::{Value, json};

fn rich_document() -> Document {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42,
        "id": "doc-4823",
        "name": "Sketch export compatibility",
        "pages": [{
            "id": "page",
            "name": "Page",
            "background": "#ffffff",
            "children": ["mesh", "video", "noisy", "variable-stroke", "ready-frame"]
        }],
        "nodes": {
            "mesh": {
                "id": "mesh",
                "kind": "rectangle",
                "name": "Mesh Card",
                "width": 220,
                "height": 160,
                "transform": [1, 0, 0, 1, 0, 0],
                "fills": [{
                    "id": "mesh-fill",
                    "kind": "mesh",
                    "color": "#ff0000",
                    "mesh": {
                        "rows": 2,
                        "columns": 2,
                        "points": [
                            {"x": 0, "y": 0, "color": "#ff0000", "opacity": 1},
                            {"x": 1, "y": 0, "color": "#00ff00", "opacity": 1},
                            {"x": 0, "y": 1, "color": "#0000ff", "opacity": 1},
                            {"x": 1, "y": 1, "color": "#ffff00", "opacity": 1}
                        ]
                    }
                }]
            },
            "video": {
                "id": "video",
                "kind": "rectangle",
                "name": "Video Poster",
                "width": 120,
                "height": 80,
                "transform": [1, 0, 0, 1, 240, 0],
                "fills": [{
                    "id": "video-fill",
                    "kind": "image",
                    "color": "#000000",
                    "image": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
                    "video": "data:video/webm;base64,GkXfo0KChHdlYm0A"
                }]
            },
            "noisy": {
                "id": "noisy",
                "kind": "rectangle",
                "name": "Noise And Texture",
                "width": 100,
                "height": 100,
                "transform": [1, 0, 0, 1, 0, 180],
                "fills": [{"kind": "solid", "color": "#336699"}],
                "effects": [
                    {
                        "id": "noise-effect",
                        "kind": "noise",
                        "amount": 0.5,
                        "opacity": 0.5,
                        "color": "#000000",
                        "noise": {"mode": "monotone", "density": 0.5, "noiseSize": [4, 4], "seed": 7}
                    },
                    {
                        "id": "texture-effect",
                        "kind": "texture",
                        "visible": true,
                        "color": "#000000",
                        "texture": {"noiseSize": [8, 8], "clipToShape": true, "noise": "figma"}
                    }
                ]
            },
            "variable-stroke": {
                "id": "variable-stroke",
                "kind": "rectangle",
                "name": "Variable Stroke",
                "width": 100,
                "height": 60,
                "transform": [1, 0, 0, 1, 120, 180],
                "strokes": [{
                    "paint": {"kind": "solid", "color": "#000000"},
                    "width": 4,
                    "widthProfile": [
                        {"position": 0, "left": 0.5, "right": 0.5},
                        {"position": 0.5, "left": 1.0, "right": 1.0},
                        {"position": 1, "left": 0.5, "right": 0.5}
                    ]
                }]
            },
            "ready-frame": {
                "id": "ready-frame",
                "kind": "frame",
                "name": "Ready Frame",
                "width": 200,
                "height": 120,
                "devStatus": "ready",
                "transform": [1, 0, 0, 1, 260, 140]
            }
        },
        "reviews": [{
            "id": "comment-1",
            "pageId": "page",
            "nodeId": "mesh",
            "position": {"x": 10, "y": 10},
            "kind": "comment",
            "resolved": false,
            "messages": [{"id": "m1", "author": "Local", "text": "Check mesh", "createdAt": 1}]
        }],
        "designSystem": {
            "collections": {
                "theme": {
                    "name": "Theme",
                    "modes": ["Light", "Dark", "HighContrast"],
                    "defaultMode": "Light"
                }
            },
            "variables": {
                "spacing": {
                    "name": "Spacing",
                    "collection": "theme",
                    "kind": "number",
                    "values": {"Light": 8, "Dark": 12, "HighContrast": 16}
                }
            },
            "activeModes": {"theme": "Light"},
            "styles": {
                "noisy-style": {
                    "name": "Noisy Style",
                    "kind": "paint",
                    "value": [{"kind": "solid", "color": "#cccccc"}],
                    "effects": [{
                        "id": "style-noise",
                        "kind": "noise",
                        "amount": 0.5,
                        "opacity": 0.5,
                        "color": "#000000",
                        "noise": {"mode": "monotone", "density": 0.5, "noiseSize": [4, 4], "seed": 3}
                    }]
                }
            },
            "libraries": {}
        }
    }))
    .unwrap();
    let pose = futureox_design_kernel::animation::Pose::from(&doc.nodes["mesh"]);
    doc.animations = serde_json::from_value(json!([{
        "id": "clip-1",
        "name": "Motion",
        "pageId": "page",
        "durationMs": 1000,
        "delayMs": 0,
        "repeat": "once",
        "tracks": [{"nodeId": "mesh", "keyframes": [{"timeMs": 0, "value": pose}]}]
    }]))
    .unwrap();
    doc.validate().expect("fixture must validate");
    doc
}

fn png_dimensions(bytes: &[u8]) -> (u32, u32) {
    assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
    (
        u32::from_be_bytes(bytes[16..20].try_into().unwrap()),
        u32::from_be_bytes(bytes[20..24].try_into().unwrap()),
    )
}

#[test]
fn sketch_report_reports_all_lossy_features_and_mesh_bake_resolution() {
    let doc = rich_document();
    let (bytes, notes) = export_sketch_report(&doc).expect("Sketch export");
    let joined = notes.join("\n");
    for expected in [
        "Sketch: fill-mesh-rasterized:512x512",
        "Sketch: video-fill-exported-as-static-poster",
        "Sketch: effect-noise-omitted",
        "Sketch: effect-texture-omitted",
        "Sketch: stroke-variable-width-flattened",
        "Sketch: document-animation-timeline-omitted",
        "Sketch: document-reviews-and-comments-omitted",
        "Sketch: dev-status-omitted",
        "Sketch: document-non-swatch-variables-omitted",
        "Sketch: document-variable-modes-projected",
    ] {
        assert!(
            notes.iter().any(|note| note == expected),
            "missing {expected} in {joined}"
        );
    }
    // Shared style losses are no longer dropped from the summary.
    assert!(
        notes
            .iter()
            .filter(|note| note.as_str() == "Sketch: effect-noise-omitted")
            .count()
            == 1
            && joined.contains("effect-noise-omitted"),
        "shared style loss must be included: {joined}"
    );
    let files = read_zip_public(&bytes).unwrap();
    let mesh_png = files
        .iter()
        .find(|(name, bytes)| name.starts_with("images/") && bytes.starts_with(b"\x89PNG"))
        .expect("baked mesh image")
        .1;
    assert_eq!(png_dimensions(mesh_png), (512, 512));

    let options = SketchExportOptions::from_json(r#"{"meshRasterSize":128}"#).unwrap();
    let (small_bytes, small_notes) = export_sketch_report_with_options(&doc, options).unwrap();
    assert!(
        small_notes
            .iter()
            .any(|note| note == "Sketch: fill-mesh-rasterized:128x128")
    );
    let files = read_zip_public(&small_bytes).unwrap();
    let mesh_png = files
        .iter()
        .find(|(name, bytes)| name.starts_with("images/") && bytes.starts_with(b"\x89PNG"))
        .expect("baked mesh image")
        .1;
    assert_eq!(png_dimensions(mesh_png), (128, 128));

    // Shared style carries the same lossy ledger for re-import diagnostics.
    let document: Value = serde_json::from_slice(files.get("document.json").unwrap()).unwrap();
    let shared = &document["layerStyles"]["objects"][0];
    assert!(
        shared["userInfo"]["com.futureox.design-kernel"]["lossy"]
            .as_array()
            .is_some_and(|list| list.iter().any(|note| note == "effect-noise-omitted"))
    );
}

#[test]
fn sketch_refusals_are_structured_and_localizable() {
    let mut doc = rich_document();
    doc.nodes.get_mut("mesh").unwrap().spatial = Some(
        serde_json::from_value(json!({
            "pose": {
                "rotateX": 20.0, "rotateY": 0.0, "rotateZ": 0.0, "depth": 0.0,
                "origin": [0.5, 0.5], "backfaceVisible": true, "visible": true
            }
        }))
        .unwrap(),
    );
    let error = export_sketch(&doc).unwrap_err().to_string();
    assert!(
        error.contains("[sketch-refusal:spatial-3d-effects]"),
        "missing structured refusal code: {error}"
    );
    assert!(error.contains("Sketch export cannot preserve editable 3D effects"));
}

fn duplicate_font_document() -> Document {
    let first = include_bytes!(
        "../../../../frontend/design-client/public/fonts/poppins/Poppins-Regular.ttf"
    );
    let second = include_bytes!(
        "../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Regular.ttf"
    );
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42,
        "id": "doc-5142",
        "name": "Duplicate embedded fonts",
        "pages": [{
            "id": "page",
            "name": "Page",
            "background": "#ffffff",
            "children": ["text-a", "text-b"]
        }],
        "nodes": {
            "text-a": {
                "id": "text-a", "kind": "text", "name": "A", "text": "Hello",
                "width": 160, "height": 40, "fontSize": 16,
                "transform": [1, 0, 0, 1, 0, 0],
                "textStyle": {"fontId": "poppins-a"}
            },
            "text-b": {
                "id": "text-b", "kind": "text", "name": "B", "text": "World",
                "width": 160, "height": 40, "fontSize": 16,
                "transform": [1, 0, 0, 1, 0, 60],
                "textStyle": {"fontId": "poppins-b"}
            }
        }
    }))
    .unwrap();
    for (id, bytes) in [
        ("poppins-a", first.as_slice()),
        ("poppins-b", second.as_slice()),
    ] {
        doc.fonts.insert(
            id.into(),
            FontResource {
                family: "Poppins".into(),
                data: STANDARD.encode(bytes).into(),
                index: 0,
                postscript: Some("Poppins-Regular".into()),
            },
        );
    }
    doc.validate()
        .expect("duplicate-font fixture must validate");
    doc
}

#[test]
fn sketch_font_conflict_refuses_by_default_and_resolves_on_explicit_continue() {
    let doc = duplicate_font_document();
    let before = serde_json::to_value(&doc).unwrap();
    let error = export_sketch(&doc).unwrap_err().to_string();
    assert!(
        error.contains("[sketch-refusal:font-conflict]"),
        "missing structured font conflict: {error}"
    );
    assert!(
        error.contains("Conflicting embedded fonts share Sketch PostScript name `Poppins-Regular`"),
        "{error}"
    );

    let options = SketchExportOptions::from_json(r#"{"resolveFontConflicts":true}"#).unwrap();
    assert!(options.resolve_font_conflicts);
    let (bytes, notes) = export_sketch_report_with_options(&doc, options).unwrap();
    assert!(
        notes
            .iter()
            .any(|note| note == "Sketch: duplicate-embedded-font-dropped:Poppins-Regular"),
        "missing duplicate-font diagnostic: {notes:?}"
    );
    let files = read_zip_public(&bytes).unwrap();
    let document: Value = serde_json::from_slice(files.get("document.json").unwrap()).unwrap();
    let references = document["fontReferences"].as_array().unwrap();
    assert_eq!(references.len(), 1);
    assert_eq!(references[0]["postscriptNames"], json!(["Poppins-Regular"]));
    let reopened = futureox_design_kernel::interop::import_sketch_report(&bytes).unwrap();
    assert_eq!(reopened.document.fonts.len(), 1);
    assert_eq!(serde_json::to_value(&doc).unwrap(), before);
    assert!(export_sketch_report_with_options(&doc, SketchExportOptions::default()).is_err());
}

#[test]
fn sketch_export_options_reject_invalid_mesh_resolution() {
    assert!(SketchExportOptions::from_json(r#"{"meshRasterSize":4096}"#).is_err());
    assert!(SketchExportOptions::from_json(r#"{"resolveFontConflicts":"yes"}"#).is_err());
    assert!(SketchExportOptions::from_json("not json").is_err());
    assert!(
        SketchExportOptions::from_json(r#"{"meshRasterSize":256}"#)
            .is_ok_and(|options| options.mesh_raster_size == 256)
    );
    assert!(
        SketchExportOptions::from_json(r#"{"resolveFontConflicts":true}"#)
            .is_ok_and(|options| options.resolve_font_conflicts)
    );
}
