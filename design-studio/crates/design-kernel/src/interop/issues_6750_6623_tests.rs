//! Comprehensive regression tests for GitHub issues #6750 (Sketch 100.1 empty
//! symbol slots, bounded source-window font pruning, open shapePath corner
//! filleting) and #6623 (forged textRuns overrides, multi-fill text solid
//! color, generic symbolInstance fills, frame mixed cornerStyles, and official
//! MSExportFormat schema fields).
use crate::{
    Engine, components,
    interop::{
        export_sketch, export_sketch_report, import_sketch_report, read_zip_public,
    },
    scene::{CornerStyle, Document, ExportSetting, Node, Paint},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{Cursor, Read, Write},
};

fn write_sketch_zip(entries: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut out);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, data) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }
    out.into_inner()
}

fn sketch_archive(version: u32, layers: Value, extra_doc: Value) -> Vec<u8> {
    let mut doc = json!({
        "_class": "document",
        "do_objectID": "DOC-6750",
        "colorSpace": 1,
        "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/PAGE-1"}],
        "layerStyles": {"_class": "sharedStyleContainer", "objects": []},
        "layerTextStyles": {"_class": "sharedTextStyleContainer", "objects": []},
    });
    if let (Some(dst), Some(src)) = (doc.as_object_mut(), extra_doc.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    let page = json!({
        "_class": "page",
        "do_objectID": "PAGE-1",
        "name": "Page 1",
        "layers": layers
    });
    let meta = json!({
        "app": "com.bohemiancoding.sketch3",
        "version": version,
        "appVersion": if version >= 168 { "2026.4.2" } else { "100.1" }
    });
    write_sketch_zip(&[
        ("meta.json", serde_json::to_vec(&meta).unwrap()),
        ("document.json", serde_json::to_vec(&doc).unwrap()),
        ("pages/PAGE-1.json", serde_json::to_vec(&page).unwrap()),
    ])
}

fn read_zip_json(bytes: &[u8], member: &str) -> Value {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut file = archive.by_name(member).unwrap();
    let mut buf = String::new();
    file.read_to_string(&mut buf).unwrap();
    serde_json::from_str(&buf).unwrap()
}

fn first_page_json(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    let page_bytes = files
        .iter()
        .find(|(name, _)| name.starts_with("pages/") && name.ends_with(".json"))
        .unwrap()
        .1;
    serde_json::from_slice(page_bytes).unwrap()
}

fn render_doc(doc: &Document, w: u32, h: u32) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    let options = engine
        .parse_options(json!({
            "pageId": doc.pages[0].id,
            "width": w,
            "height": h,
            "view": {"x": 0, "y": 0, "zoom": 1},
            "transparent": false
        }))
        .unwrap();
    engine.render(&options).unwrap()
}

fn px(rgba: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
    let i = ((y * w + x) * 4) as usize;
    [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
}

#[test]
fn issue_6750_empty_symbol_id_slot_admitted_and_roundtrips_while_missing_nonempty_blocks() {
    let bytes = sketch_archive(
        144,
        json!([
            {
                "_class": "symbolMaster",
                "do_objectID": "MASTER-1",
                "symbolID": "SYM-VALID-1",
                "name": "Button",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 80, "height": 32},
                "layers": [{
                    "_class": "rectangle",
                    "do_objectID": "BG-1",
                    "name": "Bg",
                    "frame": {"_class": "rect", "x": 0, "y": 0, "width": 80, "height": 32},
                    "style": {"_class": "style", "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                        "color": {"_class": "color", "red": 0.2, "green": 0.5, "blue": 0.9, "alpha": 1.0}}]}
                }]
            },
            {
                "_class": "symbolInstance",
                "do_objectID": "INST-VALID",
                "symbolID": "SYM-VALID-1",
                "name": "ValidButton",
                "isVisible": true,
                "frame": {"_class": "rect", "x": 100, "y": 0, "width": 80, "height": 32}
            },
            {
                "_class": "symbolInstance",
                "do_objectID": "INST-EMPTY-PLAIN",
                "symbolID": "",
                "name": "ui icon/more",
                "isVisible": false,
                "frame": {"_class": "rect", "x": 200, "y": 0, "width": 24, "height": 24}
            },
            {
                "_class": "symbolInstance",
                "do_objectID": "INST-EMPTY-WITH-OV",
                "symbolID": "",
                "name": "Action Icon",
                "isVisible": false,
                "frame": {"_class": "rect", "x": 240, "y": 0, "width": 24, "height": 24},
                "overrideValues": [{
                    "_class": "overrideValue",
                    "overrideName": "A54C1A2C-7806-4288-ABB3-E9CEB7500EF3_layerStyle",
                    "value": "266BDC61-6F0C-42EA-AB0C-B5B73D6F196B"
                }]
            }
        ]),
        json!({}),
    );

    let report = import_sketch_report(&bytes).expect("empty symbolID slots must not block import");
    assert!(
        report.warnings.is_empty(),
        "empty symbolID slots with dormant overrides must not emit spurious warnings: {:?}",
        report.warnings
    );
    let mut doc = report.document;
    doc.validate().expect("admitted document must validate");
    components::resolve(&mut doc).expect("components::resolve must succeed");
    assert!(doc.nodes["INST-VALID"].instance.is_some());
    assert!(doc.nodes["INST-EMPTY-PLAIN"].instance.is_none());
    assert!(!doc.nodes["INST-EMPTY-PLAIN"].visible);
    assert!(doc.nodes["INST-EMPTY-WITH-OV"].instance.is_none());

    // Round-trip export preserves empty symbolInstance slots + dormant overrideValues.
    let exported = export_sketch(&doc).unwrap();
    let page = first_page_json(&exported);
    let empty_exported = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["name"] == "Action Icon")
        .expect("exported empty symbolInstance slot");
    assert_eq!(empty_exported["_class"], json!("symbolInstance"));
    assert_eq!(empty_exported["symbolID"], json!(""));
    assert_eq!(
        empty_exported["overrideValues"][0]["overrideName"],
        json!("A54C1A2C-7806-4288-ABB3-E9CEB7500EF3_layerStyle")
    );
    let reopened = import_sketch_report(&exported).expect("re-import after round-trip succeeds");
    reopened.document.validate().unwrap();

    // Document containing ONLY an empty symbolID slot (no real masters) also imports cleanly.
    let only_empty = sketch_archive(
        144,
        json!([{
            "_class": "symbolInstance",
            "do_objectID": "SOLO-EMPTY",
            "symbolID": "",
            "name": "SoloEmptySlot",
            "isVisible": false,
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 20, "height": 20}
        }]),
        json!({}),
    );
    let solo = import_sketch_report(&only_empty).expect("solo empty slot must import");
    solo.document.validate().unwrap();
    assert!(solo.document.nodes["SOLO-EMPTY"].instance.is_none());

    // Negative control 1: non-empty missing symbolID MUST still hard-fail.
    let missing_nonempty = sketch_archive(
        144,
        json!([{
            "_class": "symbolInstance",
            "do_objectID": "INST-MISSING",
            "symbolID": "MISSING-EXTERNAL-MASTER-UUID",
            "name": "BrokenExternal",
            "isVisible": false,
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 20, "height": 20}
        }]),
        json!({}),
    );
    let err = import_sketch_report(&missing_nonempty)
        .err()
        .expect("non-empty missing symbolID must still fail closed")
        .to_string();
    assert!(
        err.contains("Sketch instance requires an embedded symbol master"),
        "unexpected error: {err}"
    );

    // Negative control 2: empty symbolID with malformed overrideValues MUST still fail closed.
    let malformed = sketch_archive(
        144,
        json!([{
            "_class": "symbolInstance",
            "do_objectID": "INST-BAD-OV",
            "symbolID": "",
            "name": "BadOv",
            "isVisible": false,
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 20, "height": 20},
            "overrideValues": "not-an-array"
        }]),
        json!({}),
    );
    assert!(
        import_sketch_report(&malformed).is_err(),
        "malformed overrideValues on empty symbolID slot must fail closed"
    );
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn issue_6750_source_window_prunes_unused_embedded_fonts_while_retaining_used_ones() {
    use crate::interop::{
        import_sketch_source_parts_with_pages, import_sketch_source_window,
        needed_sketch_font_archive_paths,
    };

    let font_a_bytes = include_bytes!("../../tests/fixtures/sketch-fonts/font-0.ttf").as_slice();
    let font_b_bytes = include_bytes!("../../tests/fixtures/sketch-fonts/font-1.ttf").as_slice();
    let ps_name = |bytes: &[u8]| {
        let face = ttf_parser::Face::parse(bytes, 0).unwrap();
        face.names()
            .into_iter()
            .filter(|n| n.name_id == ttf_parser::name_id::POST_SCRIPT_NAME)
            .find_map(|n| n.to_string())
            .unwrap()
    };
    let ps_a = ps_name(font_a_bytes);
    let ps_b = ps_name(font_b_bytes);
    assert_ne!(ps_a, ps_b);

    let sha_a = crate::native_accel::sha1_digest(font_a_bytes);
    let sha_b = crate::native_accel::sha1_digest(font_b_bytes);
    let ref_a = format!("fonts/{}", futureox_design_foundation::hex::encode_lower(&sha_a));
    let ref_b = format!("fonts/{}", futureox_design_foundation::hex::encode_lower(&sha_b));

    let document = json!({
        "_class": "document",
        "do_objectID": "DOC-FONTS",
        "colorSpace": 1,
        "pages": [{"_ref": "pages/P-NOTEXT"}, {"_ref": "pages/P-TEXTA"}, {"_ref": "pages/P-STYLEB"}],
        "fontReferences": [
            {
                "_class": "fontReference",
                "fontFamilyName": "FontA",
                "fontFileName": "font-a.ttf",
                "options": 0,
                "postscriptNames": [ps_a],
                "fontData": {
                    "_class": "MSJSONFileReference",
                    "_ref_class": "MSFontData",
                    "_ref": ref_a,
                    "sha1": {"_data": STANDARD.encode(sha_a)}
                }
            },
            {
                "_class": "fontReference",
                "fontFamilyName": "FontB",
                "fontFileName": "font-b.ttf",
                "options": 0,
                "postscriptNames": [ps_b],
                "fontData": {
                    "_class": "MSJSONOriginalDataReference",
                    "_ref_class": "MSFontData",
                    "_ref": ref_b,
                    "data": {"_data": STANDARD.encode(font_b_bytes)},
                    "sha1": {"_data": STANDARD.encode(sha_b)}
                }
            }
        ],
        "layerStyles": {"_class": "sharedStyleContainer", "objects": []},
        "layerTextStyles": {
            "_class": "sharedTextStyleContainer",
            "objects": [{
                "_class": "sharedStyle",
                "do_objectID": "TS-B",
                "name": "StyleB",
                "value": {
                    "_class": "style",
                    "textStyle": {
                        "_class": "textStyle",
                        "encodedAttributes": {
                            "MSAttributedStringFontAttribute": {
                                "_class": "fontDescriptor",
                                "attributes": {"name": ps_b, "size": 16}
                            }
                        }
                    }
                }
            }]
        }
    });
    let meta = json!({"version": 144, "appVersion": "100.1"});

    let page_no_text = json!({
        "_class": "page",
        "do_objectID": "P-NOTEXT",
        "name": "NoText",
        "layers": [{
            "_class": "rectangle",
            "do_objectID": "R1",
            "name": "Rect",
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 50, "height": 50}
        }]
    });
    let page_text_a = json!({
        "_class": "page",
        "do_objectID": "P-TEXTA",
        "name": "TextA",
        "layers": [{
            "_class": "text",
            "do_objectID": "T1",
            "name": "LabelA",
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 30},
            "attributedString": {
                "_class": "attributedString",
                "string": "Hello",
                "attributes": [{
                    "_class": "stringAttribute", "location": 0, "length": 5,
                    "attributes": {
                        "MSAttributedStringFontAttribute": {
                            "_class": "fontDescriptor",
                            "attributes": {"name": ps_a, "size": 16}
                        }
                    }
                }]
            }
        }]
    });
    let page_style_b = json!({
        "_class": "page",
        "do_objectID": "P-STYLEB",
        "name": "StyleB",
        "layers": [{
            "_class": "text",
            "do_objectID": "T2",
            "name": "LabelB",
            "sharedStyleID": "TS-B",
            "style": {"_class": "style"},
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 30},
            "attributedString": {
                "_class": "attributedString",
                "string": "World",
                "attributes": [{
                    "_class": "stringAttribute", "location": 0, "length": 5,
                    "attributes": {}
                }]
            }
        }]
    });

    // 1. Artboard with 0 text layers: needed archive paths is empty, even with empty `files`
    //    (unused file-backed font is not even required in memory!) and doc.fonts is EMPTY.
    let pages_no_text = BTreeMap::from([("P-NOTEXT".to_owned(), page_no_text.clone())]);
    let needed = needed_sketch_font_archive_paths(&document, &pages_no_text).unwrap();
    assert!(needed.is_empty(), "expected no needed fonts, got {needed:?}");
    let report_no_text = import_sketch_source_parts_with_pages(
        &BTreeMap::new(),
        &meta,
        &document,
        &pages_no_text,
        &json!([{"_ref": "pages/P-NOTEXT"}]),
    )
    .expect("0-text source window must succeed without unused file-backed fonts");
    assert!(
        report_no_text.document.fonts.is_empty(),
        "0-text window must prune all unused fonts: {:?}",
        report_no_text.document.fonts.keys().collect::<Vec<_>>()
    );

    // Also verify import_sketch_source_window prunes unused inline + file fonts.
    let mut single_page_doc = document.clone();
    single_page_doc["pages"] = json!([{"_ref": "pages/P-NOTEXT"}]);
    let window_files = BTreeMap::from([
        ("meta.json".into(), serde_json::to_vec(&meta).unwrap()),
        ("document.json".into(), serde_json::to_vec(&single_page_doc).unwrap()),
        ("pages/P-NOTEXT.json".into(), serde_json::to_vec(&page_no_text).unwrap()),
        (ref_a.clone(), font_a_bytes.to_vec()),
    ]);
    let win_report = import_sketch_source_window(&window_files).unwrap();
    assert!(win_report.document.fonts.is_empty());

    // 2. Artboard using ONLY Font A: needed archive paths has ONLY ref_a, doc.fonts has ONLY Font A.
    let pages_text_a = BTreeMap::from([("P-TEXTA".to_owned(), page_text_a.clone())]);
    let needed_a = needed_sketch_font_archive_paths(&document, &pages_text_a).unwrap();
    assert_eq!(needed_a.len(), 1);
    assert!(needed_a.contains(&ref_a));
    let files_a = BTreeMap::from([(ref_a.clone(), font_a_bytes.to_vec())]);
    let report_a = import_sketch_source_parts_with_pages(
        &files_a,
        &meta,
        &document,
        &pages_text_a,
        &json!([{"_ref": "pages/P-TEXTA"}]),
    )
    .unwrap();
    assert_eq!(report_a.document.fonts.len(), 1);
    assert!(report_a.document.fonts.contains_key(&ps_a));
    assert!(!report_a.document.fonts.contains_key(&ps_b));

    // 3. Artboard referencing Font B via sharedStyleID: retains ONLY Font B, drops Font A.
    let pages_style_b = BTreeMap::from([("P-STYLEB".to_owned(), page_style_b.clone())]);
    let report_b = import_sketch_source_parts_with_pages(
        &BTreeMap::new(),
        &meta,
        &document,
        &pages_style_b,
        &json!([{"_ref": "pages/P-STYLEB"}]),
    )
    .unwrap();
    assert_eq!(report_b.document.fonts.len(), 1);
    assert!(report_b.document.fonts.contains_key(&ps_b));

    // 4. Negative control: full-archive import_sketch_report STILL retains ALL embedded fonts.
    let full_bytes = write_sketch_zip(&[
        ("meta.json", serde_json::to_vec(&meta).unwrap()),
        ("document.json", serde_json::to_vec(&document).unwrap()),
        ("pages/P-NOTEXT.json", serde_json::to_vec(&page_no_text).unwrap()),
        ("pages/P-TEXTA.json", serde_json::to_vec(&page_text_a).unwrap()),
        ("pages/P-STYLEB.json", serde_json::to_vec(&page_style_b).unwrap()),
        (&ref_a, font_a_bytes.to_vec()),
    ]);
    let full = import_sketch_report(&full_bytes).unwrap();
    assert_eq!(full.document.fonts.len(), 2);
}

#[test]
fn issue_6750_open_shapepath_corner_radius_modeled_rendered_and_roundtrips() {
    let bytes = sketch_archive(
        144,
        json!([
            {
                "_class": "shapePath",
                "do_objectID": "OPEN-CORNER-3",
                "name": "OpenCorner3",
                "frame": {"_class": "rect", "x": 10, "y": 10, "width": 80, "height": 80},
                "isClosed": false,
                "points": [
                    {"_class": "curvePoint", "point": "{0, 0}", "cornerRadius": 0.0, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                    {"_class": "curvePoint", "point": "{1, 0}", "cornerRadius": 30.0, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false},
                    {"_class": "curvePoint", "point": "{1, 1}", "cornerRadius": 0.0, "curveMode": 1, "hasCurveFrom": false, "hasCurveTo": false}
                ],
                "style": {
                    "_class": "style",
                    "borders": [{
                        "_class": "border", "isEnabled": true, "fillType": 0, "position": 0, "thickness": 6.0,
                        "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}
                    }]
                }
            },
            {
                "_class": "shapePath",
                "do_objectID": "OPEN-CORNER-4",
                "name": "OpenCorner4",
                "frame": {"_class": "rect", "x": 110, "y": 10, "width": 80, "height": 80},
                "isClosed": false,
                "points": [
                    {"_class": "curvePoint", "point": "{0, 1}", "cornerRadius": 0.0},
                    {"_class": "curvePoint", "point": "{0, 0}", "cornerRadius": 16.0},
                    {"_class": "curvePoint", "point": "{1, 0}", "cornerRadius": 16.0},
                    {"_class": "curvePoint", "point": "{1, 1}", "cornerRadius": 0.0}
                ],
                "style": {
                    "_class": "style",
                    "borders": [{
                        "_class": "border", "isEnabled": true, "fillType": 0, "position": 0, "thickness": 4.0,
                        "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}
                    }]
                }
            },
            {
                "_class": "shapePath",
                "do_objectID": "OPEN-2PT",
                "name": "OpenTwoPoint",
                "frame": {"_class": "rect", "x": 200, "y": 10, "width": 20, "height": 40},
                "isClosed": false,
                "points": [
                    {"_class": "curvePoint", "point": "{0, 0}", "cornerRadius": 0.0},
                    {"_class": "curvePoint", "point": "{1, 1}", "cornerRadius": 33.0}
                ],
                "style": {
                    "_class": "style",
                    "borders": [{
                        "_class": "border", "isEnabled": true, "fillType": 0, "position": 0, "thickness": 2.0,
                        "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}
                    }]
                }
            }
        ]),
        json!({}),
    );

    let report = import_sketch_report(&bytes).unwrap();
    let doc = report.document;
    for id in ["OPEN-CORNER-3", "OPEN-CORNER-4", "OPEN-2PT"] {
        let lossy = doc.nodes[id].bindings.get("importLossy");
        assert!(
            lossy.is_none_or(|v| !v.contains("shapepath-point-corner-radius-not-modeled")),
            "{id} unexpectedly flagged unmodeled corner radius: {lossy:?}"
        );
    }

    let n3 = &doc.nodes["OPEN-CORNER-3"];
    let net3 = n3.network.as_ref().expect("open rounded path network");
    assert_eq!(net3.edges.len() + 1, net3.vertices.len(), "open path edge count");
    assert!(
        net3.edges.iter().any(|e| e.c1.is_some() || e.c2.is_some()),
        "3-point open path must have curved fillet edge"
    );

    let n4 = &doc.nodes["OPEN-CORNER-4"];
    let net4 = n4.network.as_ref().expect("4-point open rounded path network");
    assert_eq!(net4.edges.len() + 1, net4.vertices.len());
    assert_eq!(
        net4.edges.iter().filter(|e| e.c1.is_some() || e.c2.is_some()).count(),
        2,
        "4-point open path must fillet both interior corners"
    );

    // Visual render check: sharp top-right apex (90, 10) must stay white (cut off by r=30),
    // while the quarter-circle arc point near (10 + 80 - 30 + 30*cos(45°), 10 + 30 - 30*sin(45°))
    // = (81, 19) must be painted red!
    let rgba = render_doc(&doc, 100, 100);
    assert_eq!(px(&rgba, 100, 90, 10), [255, 255, 255, 255], "sharp apex must be cut off");
    let arc_px = px(&rgba, 100, 81, 19);
    assert!(arc_px[0] > 200 && arc_px[1] < 80, "fillet arc must paint red at (81,19): {arc_px:?}");

    // Unedited export restores original 3-point & 4-point open curvePoints with cornerRadius verbatim.
    let exported = export_sketch(&doc).unwrap();
    let page = first_page_json(&exported);
    let layers = page["layers"].as_array().unwrap();
    assert_eq!(layers[0]["isClosed"], json!(false));
    assert_eq!(layers[0]["points"].as_array().unwrap().len(), 3);
    assert_eq!(layers[0]["points"][1]["cornerRadius"], json!(30.0));
    assert_eq!(layers[1]["isClosed"], json!(false));
    assert_eq!(layers[1]["points"].as_array().unwrap().len(), 4);
    assert_eq!(layers[1]["points"][1]["cornerRadius"], json!(16.0));
    assert_eq!(layers[1]["points"][2]["cornerRadius"], json!(16.0));
}

#[test]
fn issue_6623_text_override_export_does_not_forge_text_runs_override() {
    // Mirrors real foreign-consumer (1).sketch: symbolInstance carries a materialized
    // child whose text was overridden from "Updated source" (len 14) to "Local label" (len 11)
    // while keeping the master's color #cc1a33 and font.
    let bytes = sketch_archive(
        144,
        json!([
            {
                "_class": "symbolMaster",
                "do_objectID": "M-SYM",
                "symbolID": "SYM-TEXT-1",
                "name": "Library Symbol",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 200, "height": 40},
                "layers": [{
                    "_class": "text",
                    "do_objectID": "M-TXT",
                    "name": "Symbol label",
                    "frame": {"_class": "rect", "x": 0, "y": 0, "width": 200, "height": 30},
                    "attributedString": {
                        "_class": "attributedString",
                        "string": "Updated source",
                        "attributes": [{
                            "_class": "stringAttribute", "location": 0, "length": 14,
                            "attributes": {
                                "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "ArialMT", "size": 18}},
                                "MSAttributedStringColorAttribute": {"_class": "color", "red": 0.8, "green": 0.10196078431372549, "blue": 0.2, "alpha": 1.0}
                            }
                        }]
                    }
                }]
            },
            {
                "_class": "symbolInstance",
                "do_objectID": "I-SYM",
                "symbolID": "SYM-TEXT-1",
                "name": "Library Symbol",
                "frame": {"_class": "rect", "x": 0, "y": 60, "width": 200, "height": 40},
                "overrideValues": [{
                    "_class": "overrideValue",
                    "overrideName": "M-TXT_stringValue",
                    "value": "Local label"
                }],
                "layers": [{
                    "_class": "text",
                    "do_objectID": "I-TXT-MAT",
                    "name": "Symbol label",
                    "frame": {"_class": "rect", "x": 0, "y": 0, "width": 200, "height": 30},
                    "attributedString": {
                        "_class": "attributedString",
                        "string": "Local label",
                        "attributes": [{
                            "_class": "stringAttribute", "location": 0, "length": 11,
                            "attributes": {
                                "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "ArialMT", "size": 18}},
                                "MSAttributedStringColorAttribute": {"_class": "color", "red": 0.8, "green": 0.10196078431372549, "blue": 0.2, "alpha": 1.0}
                            }
                        }]
                    }
                }]
            }
        ]),
        json!({}),
    );

    let doc = import_sketch_report(&bytes).unwrap().document;
    let (exported, _) = export_sketch_report(&doc).unwrap();
    let page = first_page_json(&exported);
    let inst_json = &page["layers"][1];
    let ov_map = inst_json
        .pointer("/userInfo/com.futureox.design-kernel/instance/overrides")
        .and_then(Value::as_object)
        .expect("exported instance overrides");
    for fields in ov_map.values() {
        assert!(
            fields.get("textRuns").is_none(),
            "must not forge synthetic textRuns override: {ov_map:?}"
        );
    }

    // Re-import, update master text color to #00aa00, resolve -> instance MUST follow #00aa00!
    let mut reopened = import_sketch_report(&exported).unwrap().document;
    {
        let master_txt = reopened.nodes.get_mut("M-TXT").unwrap();
        for fill in &mut master_txt.fills {
            fill.color = "#00aa00".into();
        }
        for run in &mut master_txt.text_runs {
            run.color = Some("#00aa00".into());
        }
    }
    components::resolve(&mut reopened).unwrap();
    let resolved_child = reopened.nodes["I-SYM"]
        .children
        .iter()
        .map(|id| &reopened.nodes[id])
        .find(|n| n.kind == "text")
        .unwrap();
    assert_eq!(resolved_child.text, "Local label");
    assert_eq!(
        resolved_child.text_runs[0].color.as_deref(),
        Some("#00aa00"),
        "instance text run must inherit updated master color after round-trip"
    );

    // Negative control 1b: resolved instance (components::resolve) + export also never forges textRuns.
    let mut resolved_doc = import_sketch_report(&bytes).unwrap().document;
    components::resolve(&mut resolved_doc).unwrap();
    let (res_exported, _) = export_sketch_report(&resolved_doc).unwrap();
    let res_page = first_page_json(&res_exported);
    let res_ov = res_page["layers"][1]
        .pointer("/userInfo/com.futureox.design-kernel/instance/overrides")
        .and_then(Value::as_object)
        .unwrap();
    for fields in res_ov.values() {
        assert!(
            fields.get("textRuns").is_none(),
            "resolved instance export must not forge textRuns: {res_ov:?}"
        );
    }

    // Negative control: genuine authored per-run style override IS preserved.
    let mut custom = import_sketch_report(&bytes).unwrap().document;
    if let Some(child) = custom.nodes.get_mut("I-TXT-MAT") {
        child.text_runs[0].color = Some("#0000ff".into());
    }
    let (custom_exported, _) = export_sketch_report(&custom).unwrap();
    let custom_page = first_page_json(&custom_exported);
    let custom_ov = custom_page["layers"][1]
        .pointer("/userInfo/com.futureox.design-kernel/instance/overrides")
        .and_then(Value::as_object)
        .unwrap();
    assert!(
        custom_ov.values().any(|f| f.get("textRuns").is_some()),
        "genuine authored textRuns style override must still be preserved: {custom_ov:?}"
    );
}

#[test]
fn issue_6623_multifill_text_preserves_solid_fills_while_single_solid_omits() {
    // 1. Multi-fill [solid #222222, linear 0.8] and [solid, solid] must export ALL fills.
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "doc-mf",
        "name": "MultiFillText",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["t-mix", "t-two-solid", "t-single"]}],
        "nodes": {
            "t-mix": {
                "id": "t-mix", "kind": "text", "name": "Mix", "width": 120, "height": 30,
                "text": "Hello", "fontSize": 18,
                "fills": [
                    {"kind": "solid", "color": "#222222", "opacity": 1.0, "visible": true},
                    {"kind": "linear", "color": "#ff0000", "opacity": 0.8, "visible": true,
                     "stops": [{"offset": 0.0, "color": "#ff0000"}, {"offset": 1.0, "color": "#0000ff"}]}
                ]
            },
            "t-two-solid": {
                "id": "t-two-solid", "kind": "text", "name": "TwoSolid", "width": 120, "height": 30,
                "text": "World", "fontSize": 18,
                "fills": [
                    {"kind": "solid", "color": "#3366cc", "opacity": 1.0, "visible": true},
                    {"kind": "solid", "color": "#cc1a33", "opacity": 1.0, "visible": true}
                ]
            },
            "t-single": {
                "id": "t-single", "kind": "text", "name": "SingleSolid", "width": 120, "height": 30,
                "text": "RedBlue", "fontSize": 18,
                "fills": [{"kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true}],
                "textRuns": [
                    {"start": 0, "end": 3, "color": "#ff0000"},
                    {"start": 3, "end": 7, "color": "#0000ff"}
                ]
            }
        }
    }))
    .unwrap();

    let exported = export_sketch(&doc).unwrap();
    let page = first_page_json(&exported);
    let layers = page["layers"].as_array().unwrap();
    assert_eq!(layers[0]["style"]["fills"].as_array().unwrap().len(), 2);
    assert_eq!(layers[0]["style"]["fills"][0]["fillType"], json!(0));
    assert_eq!(layers[0]["style"]["fills"][1]["fillType"], json!(1));
    assert_eq!(layers[1]["style"]["fills"].as_array().unwrap().len(), 2);
    // Negative control: single solid normal fill still omitted so per-run colors survive (#4658).
    assert_eq!(layers[2]["style"]["fills"].as_array().unwrap().len(), 0);

    let reopened = import_sketch_report(&exported).unwrap().document;
    assert_eq!(reopened.nodes["t-mix"].fills.len(), 2);
    assert_eq!(reopened.nodes["t-mix"].fills[0].kind, "solid");
    assert_eq!(reopened.nodes["t-mix"].fills[1].kind, "linear");
    assert_eq!(reopened.nodes["t-two-solid"].fills.len(), 2);
}

#[test]
fn issue_6623_generic_symbol_instance_fill_exported_as_ghent_container_fill() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "doc-inst-fill",
        "name": "InstFill",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["master-empty", "inst-red", "master-white", "inst-inherited"]}],
        "nodes": {
            "master-empty": {
                "id": "master-empty", "kind": "frame", "name": "MasterEmpty", "width": 100, "height": 100,
                "component": {"description": "", "properties": {}},
                "children": ["dot"]
            },
            "dot": {
                "id": "dot", "kind": "ellipse", "name": "Dot", "width": 40, "height": 40,
                "transform": [1, 0, 0, 1, 30, 30],
                "fills": [{"kind": "solid", "color": "#000000"}]
            },
            "inst-red": {
                "id": "inst-red", "kind": "frame", "name": "InstRed", "width": 100, "height": 100,
                "transform": [1, 0, 0, 1, 120, 0],
                "fills": [{"id": "user-fill-1", "kind": "solid", "color": "#ff0000"}],
                "instance": {"componentId": "master-empty", "overrides": {}}
            },
            "master-white": {
                "id": "master-white", "kind": "frame", "name": "MasterWhite", "width": 100, "height": 100,
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "component": {"description": "", "properties": {}},
                "children": []
            },
            "inst-inherited": {
                "id": "inst-inherited", "kind": "frame", "name": "InstInherited", "width": 100, "height": 100,
                "transform": [1, 0, 0, 1, 240, 0],
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "instance": {"componentId": "master-white", "overrides": {}}
            }
        }
    }))
    .unwrap();

    let exported = export_sketch(&doc).unwrap();
    let meta = read_zip_json(&exported, "meta.json");
    assert!(
        meta["version"].as_u64().unwrap_or(0) >= 197,
        "generic symbolInstance container fill must tag Ghent version >= 197: {meta}"
    );
    let page = first_page_json(&exported);
    let layers = page["layers"].as_array().unwrap();
    let inst_red = layers.iter().find(|l| l["name"] == "InstRed").unwrap();
    assert_eq!(inst_red["style"]["fills"].as_array().unwrap().len(), 1);
    let inst_inh = layers.iter().find(|l| l["name"] == "InstInherited").unwrap();
    assert_eq!(
        inst_inh["style"]["fills"].as_array().unwrap().len(),
        0,
        "un-overridden inherited master background must stay omitted (#3782)"
    );

    // Round-trip renders red background behind black dot (NOT tinting dot red).
    let reopened = import_sketch_report(&exported).unwrap().document;
    assert_eq!(reopened.nodes["inst-red"].fills.len(), 1);
    assert_ne!(reopened.nodes["inst-red"].fills[0].id, "sketch-instance-tint");
    let rgba = render_doc(&reopened, 240, 110);
    assert_eq!(px(&rgba, 240, 130, 10), [255, 0, 0, 255], "container background must be red");
    assert_eq!(px(&rgba, 240, 170, 50), [0, 0, 0, 255], "child dot must remain black");
}

#[test]
fn issue_6623_frame_mixed_corner_styles_reports_lossy_and_roundtrips_userinfo() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "doc-corners",
        "name": "Corners",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f-mixed", "f-uniform", "r-mixed"]}],
        "nodes": {
            "f-mixed": {
                "id": "f-mixed", "kind": "frame", "name": "MixedFrame", "width": 120, "height": 80,
                "radii": [12, 12, 12, 12],
                "fills": [{"kind": "solid", "color": "#cccccc"}]
            },
            "f-uniform": {
                "id": "f-uniform", "kind": "frame", "name": "UniformFrame", "width": 120, "height": 80,
                "radii": [12, 12, 12, 12],
                "fills": [{"kind": "solid", "color": "#dddddd"}]
            },
            "r-mixed": {
                "id": "r-mixed", "kind": "rectangle", "name": "MixedRect", "width": 120, "height": 80,
                "radii": [12, 12, 12, 12],
                "fills": [{"kind": "solid", "color": "#eeeeee"}]
            }
        }
    }))
    .unwrap();
    let mixed = [
        Some(CornerStyle::Rounded),
        Some(CornerStyle::Angled),
        Some(CornerStyle::InsideSquare),
        Some(CornerStyle::InsideArc),
    ];
    doc.nodes.get_mut("f-mixed").unwrap().corner_styles = Some(Box::new(mixed));
    doc.nodes.get_mut("f-uniform").unwrap().corner_styles =
        Some(Box::new([Some(CornerStyle::Angled); 4]));
    doc.nodes.get_mut("r-mixed").unwrap().corner_styles = Some(Box::new(mixed));

    let (exported, notes) = export_sketch_report(&doc).unwrap();
    assert!(
        notes
            .iter()
            .any(|n| n.contains("frame-mixed-corner-styles-collapsed")),
        "mixed frame cornerStyles must emit explicit compatibility note: {notes:?}"
    );
    let page = first_page_json(&exported);
    let layers = page["layers"].as_array().unwrap();
    assert_eq!(layers[0]["style"]["corners"]["style"], json!(0));
    assert_eq!(layers[1]["style"]["corners"]["style"], json!(2));

    // Re-importing restores mixed cornerStyles on frame via userInfo.
    let reopened = import_sketch_report(&exported).unwrap().document;
    assert_eq!(
        reopened.nodes["f-mixed"].corner_styles.as_deref(),
        Some(&mixed)
    );
    assert_eq!(
        reopened.nodes["f-uniform"].corner_style,
        Some(CornerStyle::Angled)
    );

    // Negative control: document with ONLY uniform frame + mixed rectangle has NO frame-mixed note.
    let mut clean_doc = doc.clone();
    clean_doc.nodes.get_mut("f-mixed").unwrap().corner_styles = None;
    let (_, clean_notes) = export_sketch_report(&clean_doc).unwrap();
    assert!(
        !clean_notes
            .iter()
            .any(|n| n.contains("frame-mixed-corner-styles-collapsed")),
        "uniform frame and mixed rectangle must not emit frame-mixed note: {clean_notes:?}"
    );
}

#[test]
fn issue_6623_export_format_emits_official_sketch_fields() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "doc-ef",
        "name": "ExportFormat",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["r"]}],
        "nodes": {
            "r": {
                "id": "r", "kind": "rectangle", "name": "Rect", "width": 100, "height": 50,
                "fills": [{"kind": "solid", "color": "#112233"}]
            }
        }
    }))
    .unwrap();
    let node: &mut Node = doc.nodes.get_mut("r").unwrap();
    node.export_settings.push(ExportSetting {
        id: "e1".into(),
        format: "png".into(),
        scale: 2.0,
        suffix: "@2x".into(),
        include_bounding_box: None,
    });
    let _ = Paint::blank("solid");

    let exported = export_sketch(&doc).unwrap();
    let page = first_page_json(&exported);
    let fmt = &page["layers"][0]["exportOptions"]["exportFormats"][0];
    assert_eq!(fmt["_class"], json!("exportFormat"));
    assert_eq!(fmt["absoluteSize"], json!(0));
    assert_eq!(fmt["fileFormat"], json!("png"));
    assert_eq!(fmt["name"], json!("@2x"));
    assert_eq!(fmt["namingScheme"], json!(0));
    assert_eq!(fmt["scale"], json!(2.0));
    assert_eq!(fmt["visibleScaleType"], json!(0));
    assert!(
        fmt.get("relativeAvailabilityMethod").is_none(),
        "must not emit non-official relativeAvailabilityMethod: {fmt}"
    );
    assert!(
        fmt.get("visible").is_none(),
        "must not emit non-official visible field: {fmt}"
    );
}

fn solid_png_data_uri(rgba: [u8; 4]) -> String {
    let img = image::RgbaImage::from_pixel(2, 2, image::Rgba(rgba));
    let mut bytes = Vec::new();
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Png)
        .unwrap();
    format!("data:image/png;base64,{}", STANDARD.encode(bytes))
}

fn find_layer_by_name<'a>(layers: &'a [Value], name: &str) -> Option<&'a Value> {
    for layer in layers {
        if layer.get("name").and_then(Value::as_str) == Some(name) {
            return Some(layer);
        }
        if let Some(children) = layer.get("layers").and_then(Value::as_array)
            && let Some(found) = find_layer_by_name(children, name)
        {
            return Some(found);
        }
    }
    None
}

fn decode_zip_image_first_pixel(archive: &[u8], member_ref: &str) -> [u8; 4] {
    let files = read_zip_public(archive).unwrap();
    let bytes = files
        .get(member_ref)
        .or_else(|| files.get(&format!("{member_ref}.png")))
        .unwrap_or_else(|| panic!("missing image member `{member_ref}` in archive"));
    let rgba = image::load_from_memory(bytes).unwrap().to_rgba8();
    assert_eq!(rgba.dimensions(), (2, 2));
    rgba.get_pixel(0, 0).0
}

#[test]
fn issue_7226_sketch_instance_image_override_prefers_visible_image_fill() {
    let blue = solid_png_data_uri([0, 0, 255, 255]);
    let green = solid_png_data_uri([0, 255, 0, 255]);
    let red = solid_png_data_uri([255, 0, 0, 255]);
    let yellow = solid_png_data_uri([255, 255, 0, 255]);

    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 43,
        "id": "doc-7226",
        "name": "Issue 7226",
        "designSystem": {
            "collections": {},
            "activeModes": {},
            "variables": {},
            "styles": {},
            "sketchContainers": {
                "nodeMetadata": {
                    "avatar": {
                        "bindings": {"sketchSourceBitmap": "true"},
                        "styleRefs": {}
                    }
                }
            }
        },
        "pages": [{
            "id": "p1",
            "name": "Page 1",
            "background": "#ffffff",
            "children": [
                "master",
                "target-inst",
                "control-inst",
                "visible-first-inst",
                "stacked-visible-inst",
                "zero-opacity-top-inst",
                "all-hidden-inst"
            ]
        }],
        "nodes": {
            "master": {
                "id": "master", "kind": "frame", "name": "Master",
                "width": 80.0, "height": 80.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "component": {"variants": {}, "properties": {}},
                "children": ["avatar"]
            },
            "avatar": {
                "id": "avatar", "kind": "rectangle", "name": "Avatar",
                "componentKey": "avatar-key",
                "width": 80.0, "height": 80.0,
                "fills": [
                    {"id": "f0", "kind": "image", "color": "#000000", "visible": false, "opacity": 1.0, "image": blue, "fit": "cover"},
                    {"id": "f1", "kind": "image", "color": "#000000", "visible": true, "opacity": 1.0, "image": green, "fit": "cover"}
                ]
            },
            "target-inst": {
                "id": "target-inst", "kind": "frame", "name": "Target",
                "width": 80.0, "height": 80.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 100.0, 0.0],
                "instance": {
                    "componentId": "master",
                    "overrides": {
                        "avatar-key": {
                            "fills": [
                                {"id": "f0", "kind": "image", "color": "#000000", "visible": false, "opacity": 1.0, "image": blue, "fit": "cover"},
                                {"id": "f1", "kind": "image", "color": "#000000", "visible": true, "opacity": 1.0, "image": red, "fit": "cover"}
                            ]
                        }
                    },
                    "propertyValues": {}
                }
            },
            "control-inst": {
                "id": "control-inst", "kind": "frame", "name": "Control",
                "width": 80.0, "height": 80.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 200.0, 0.0],
                "instance": {
                    "componentId": "master",
                    "overrides": {},
                    "propertyValues": {}
                }
            },
            "visible-first-inst": {
                "id": "visible-first-inst", "kind": "frame", "name": "VisibleFirst",
                "width": 80.0, "height": 80.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 300.0, 0.0],
                "instance": {
                    "componentId": "master",
                    "overrides": {
                        "avatar-key": {
                            "fills": [
                                {"id": "f1", "kind": "image", "color": "#000000", "visible": true, "opacity": 1.0, "image": red, "fit": "cover"},
                                {"id": "f0", "kind": "image", "color": "#000000", "visible": false, "opacity": 1.0, "image": blue, "fit": "cover"}
                            ]
                        }
                    },
                    "propertyValues": {}
                }
            },
            "stacked-visible-inst": {
                "id": "stacked-visible-inst", "kind": "frame", "name": "StackedVisible",
                "width": 80.0, "height": 80.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 100.0],
                "instance": {
                    "componentId": "master",
                    "overrides": {
                        "avatar-key": {
                            "fills": [
                                {"id": "f0", "kind": "image", "color": "#000000", "visible": true, "opacity": 1.0, "image": green, "fit": "cover"},
                                {"id": "f1", "kind": "image", "color": "#000000", "visible": true, "opacity": 1.0, "image": yellow, "fit": "cover"}
                            ]
                        }
                    },
                    "propertyValues": {}
                }
            },
            "zero-opacity-top-inst": {
                "id": "zero-opacity-top-inst", "kind": "frame", "name": "ZeroOpacityTop",
                "width": 80.0, "height": 80.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 100.0, 100.0],
                "instance": {
                    "componentId": "master",
                    "overrides": {
                        "avatar-key": {
                            "fills": [
                                {"id": "f0", "kind": "image", "color": "#000000", "visible": true, "opacity": 1.0, "image": red, "fit": "cover"},
                                {"id": "f1", "kind": "image", "color": "#000000", "visible": true, "opacity": 0.0, "image": blue, "fit": "cover"}
                            ]
                        }
                    },
                    "propertyValues": {}
                }
            },
            "all-hidden-inst": {
                "id": "all-hidden-inst", "kind": "frame", "name": "AllHidden",
                "width": 80.0, "height": 80.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 200.0, 100.0],
                "instance": {
                    "componentId": "master",
                    "overrides": {
                        "avatar-key": {
                            "fills": [
                                {"id": "f0", "kind": "image", "color": "#000000", "visible": false, "opacity": 1.0, "image": blue, "fit": "cover"}
                            ]
                        }
                    },
                    "propertyValues": {}
                }
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();

    // 1. Verify authored CPU rendered pixels: Master=green, Target=red, Control=green.
    let rendered = render_doc(&doc, 400, 80);
    assert_eq!(px(&rendered, 400, 40, 40), [0, 255, 0, 255]);
    assert_eq!(px(&rendered, 400, 140, 40), [255, 0, 0, 255]);
    assert_eq!(px(&rendered, 400, 240, 40), [0, 255, 0, 255]);

    // 2. Export native .sketch ZIP and inspect each instance's native `_image` override asset.
    let (archive, _notices) = export_sketch_report(&doc).unwrap();
    let page = first_page_json(&archive);
    let layers = page["layers"].as_array().unwrap();

    let image_override_pixel = |instance_name: &str| -> [u8; 4] {
        let inst = find_layer_by_name(layers, instance_name)
            .unwrap_or_else(|| panic!("missing instance {instance_name}"));
        assert_eq!(inst["_class"], "symbolInstance");
        let ovs: Vec<&Value> = inst["overrideValues"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|ov| {
                ov.get("overrideName")
                    .and_then(Value::as_str)
                    .is_some_and(|name| name.ends_with("_image"))
            })
            .collect();
        assert_eq!(
            ovs.len(),
            1,
            "{instance_name} expected exactly 1 _image override: {ovs:?}"
        );
        let member_ref = ovs[0]["value"]["_ref"].as_str().unwrap();
        decode_zip_image_first_pixel(&archive, member_ref)
    };

    assert_eq!(
        image_override_pixel("Target"),
        [255, 0, 0, 255],
        "Target with hidden blue at fills[0] must export visible red in native _image override"
    );
    assert_eq!(
        image_override_pixel("VisibleFirst"),
        [255, 0, 0, 255],
        "VisibleFirst control must export visible red"
    );
    assert_eq!(
        image_override_pixel("StackedVisible"),
        [255, 255, 0, 255],
        "StackedVisible must export topmost visible yellow image fill"
    );
    assert_eq!(
        image_override_pixel("ZeroOpacityTop"),
        [255, 0, 0, 255],
        "ZeroOpacityTop must skip zero-opacity blue fill and export visible red"
    );
    assert_eq!(
        image_override_pixel("AllHidden"),
        [0, 0, 255, 255],
        "AllHidden must preserve historical fallback to first image fill"
    );
    let control = find_layer_by_name(layers, "Control").unwrap();
    assert!(
        control["overrideValues"]
            .as_array()
            .unwrap()
            .iter()
            .all(|ov| !ov["overrideName"].as_str().unwrap_or("").ends_with("_image")),
        "Control instance must not gain a synthetic _image override"
    );

    // 3. Verify cold reopen validates and preserves Master/Target/Control CPU rendered pixels.
    let reopened = import_sketch_report(&archive).unwrap().document;
    reopened.validate().unwrap();
    let cold_rendered = render_doc(&reopened, 400, 80);
    assert_eq!(px(&cold_rendered, 400, 40, 40), [0, 255, 0, 255]);
    assert_eq!(px(&cold_rendered, 400, 140, 40), [255, 0, 0, 255]);
    assert_eq!(px(&cold_rendered, 400, 240, 40), [0, 255, 0, 255]);
}
