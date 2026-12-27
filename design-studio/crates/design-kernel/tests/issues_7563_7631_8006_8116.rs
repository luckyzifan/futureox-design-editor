//! Regression tests for:
//! - #7563: FIG -> FD -> FIG shared text styles preserve original non-Inter font families & faces
//! - #7631: FIG omitted default blendMode preserves PASS_THROUGH (never forced to NORMAL)
//! - #8006: Exported compat FIG re-imports cleanly without `Invalid imported font identities`
//! - #8116: Materialized component/symbol absolute export settings validate cleanly, and
//!          invalid presets fail closed with content-free structured diagnostics

use futureox_design_kernel::{
    binfmt,
    design_system::FontSource,
    fig, interop,
    scene::{Document, ExportSetting},
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Write;

fn guid(local_id: u32) -> Value {
    json!({"sessionID": 1, "localID": local_id})
}

fn parent(local_id: u32, position: &str) -> Value {
    json!({"guid": guid(local_id), "position": position})
}

fn zip_sketch(entries: &[(&str, Value)]) -> Vec<u8> {
    let mut buf = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut buf);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, val) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(&serde_json::to_vec(val).unwrap()).unwrap();
        }
        zip.finish().unwrap();
    }
    buf.into_inner()
}

#[test]
fn issue_7563_fig_to_fd_to_fig_preserves_shared_text_style_font_families_and_faces() {
    let faces = [
        ("Body Regular", "Regular", "EuclidCircularA-Regular", 16.0),
        ("Caption Regular", "Regular", "EuclidCircularA-Regular", 12.0),
        ("Micro Regular", "Regular", "EuclidCircularA-Regular", 10.0),
        ("Label Light", "Light", "EuclidCircularA-Light", 14.0),
        ("Subhead Medium", "Medium", "EuclidCircularA-Medium", 18.0),
        ("Title SemiBold", "SemiBold", "EuclidCircularA-SemiBold", 24.0),
        ("Heading Bold", "Bold", "EuclidCircularA-Bold", 32.0),
        ("Quote Italic", "Italic", "EuclidCircularA-Italic", 16.0),
        ("Note Medium Italic", "Medium Italic", "EuclidCircularA-MediumItalic", 14.0),
        ("Display Bold Italic", "Bold Italic", "EuclidCircularA-BoldItalic", 28.0),
    ];

    let mut changes = vec![
        json!({"guid": guid(1), "type": "DOCUMENT", "name": "Doc", "documentColorProfile": "SRGB"}),
        json!({"guid": guid(2), "type": "CANVAS", "name": "Page 1", "parentIndex": parent(1, "a")}),
        json!({
            "guid": guid(3),
            "type": "TEXT",
            "name": "Headline",
            "parentIndex": parent(2, "a"),
            "size": {"x": 200, "y": 40},
            "fontSize": 24.0,
            "fontName": {"family": "Euclid Circular A", "style": "SemiBold", "postscript": "EuclidCircularA-SemiBold"},
            "styleIdForText": guid(105),
            "textData": {"characters": "Hello Euclid"}
        }),
    ];
    for (idx, (name, style, ps, size)) in faces.iter().enumerate() {
        let local_id = 100 + idx as u32;
        changes.push(json!({
            "guid": guid(local_id),
            "type": "NONE",
            "styleType": "TEXT",
            "name": name,
            "parentIndex": parent(1, &format!("s{idx:02}")),
            "fontSize": size,
            "fontName": {
                "family": "Euclid Circular A",
                "style": style,
                "postscript": ps
            }
        }));
    }

    let doc = fig::document_from_canvas(&json!({"nodeChanges": changes}), BTreeMap::new(), vec![])
        .expect("import FIG with 10 Euclid shared text styles");
    doc.validate().expect("imported doc validates");

    // Roundtrip through binary .fd format before exporting back to .fig.
    let fd_bytes = binfmt::encode(&doc);
    let from_fd = binfmt::decode(&fd_bytes).expect("decode .fd");
    from_fd.validate().expect("decoded .fd validates");

    let fig_bytes = fig::export_fig(&from_fd).expect("export .fig from .fd");
    let (tree, _, _) = fig::read_fig(&fig_bytes).expect("decode exported .fig");
    let exported_styles: Vec<&Value> = tree["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["styleType"] == "TEXT")
        .collect();
    assert_eq!(exported_styles.len(), faces.len(), "all 10 TEXT styles must export");

    for (name, expected_style, expected_ps, _) in faces {
        let row = exported_styles
            .iter()
            .find(|n| n["name"] == name)
            .unwrap_or_else(|| panic!("missing exported TEXT style {name}"));
        let font = row
            .get("fontName")
            .unwrap_or_else(|| panic!("TEXT style {name} dropped fontName: {row}"));
        assert_eq!(
            font["family"], "Euclid Circular A",
            "TEXT style {name} must not fall back to Inter: {font}"
        );
        assert_eq!(font["style"], expected_style, "style mismatch for {name}");
        assert_eq!(font["postscript"], expected_ps, "postscript mismatch for {name}");
    }

    // Re-importing the exported .fig must still keep all 10 style font identities.
    let reopened = fig::import_fig_native(&fig_bytes).expect("re-import exported .fig");
    reopened.validate().expect("reopened .fig validates");
    let sys = reopened.design_system.as_ref().expect("design_system");
    assert_eq!(
        sys.sketch_containers["figStyleFontFamilies"]
            .as_object()
            .unwrap()
            .len(),
        faces.len()
    );
    assert_eq!(
        sys.sketch_containers["figStyleFontFaces"]
            .as_object()
            .unwrap()
            .len(),
        faces.len()
    );

    // Negative control: once the user resolves/replaces a style's font, export
    // must follow the user's replacement rather than forcing the old source face.
    let mut edited = from_fd;
    let first_style_id = edited
        .design_system
        .as_ref()
        .unwrap()
        .styles
        .iter()
        .find(|(_, s)| s.name == "Body Regular")
        .map(|(id, _)| id.clone())
        .unwrap();
    let sys_mut = edited.design_system.as_mut().unwrap();
    if let Some(src) = sys_mut.font_sources.get_mut(&first_style_id)
        && let Some(orig) = src.style.clone()
    {
        src.resolved.insert(orig);
    }
    sys_mut
        .styles
        .get_mut(&first_style_id)
        .unwrap()
        .value["weight"] = json!(700.0);
    let edited_bytes = fig::export_fig(&edited).expect("export edited .fig");
    let (edited_tree, _, _) = fig::read_fig(&edited_bytes).unwrap();
    let edited_row = edited_tree["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["styleType"] == "TEXT" && n["name"] == "Body Regular")
        .unwrap();
    assert_eq!(edited_row["fontName"]["family"], "Inter");
    assert_eq!(edited_row["fontName"]["style"], "Bold");
}

#[test]
fn issue_7631_fig_omitted_blend_mode_preserves_pass_through_while_explicit_normal_stays_normal() {
    let canvas = json!({
        "nodeChanges": [
            {"guid": guid(1), "type": "DOCUMENT", "name": "Doc", "documentColorProfile": "SRGB"},
            {"guid": guid(2), "type": "CANVAS", "name": "Page", "parentIndex": parent(1, "a")},
            // Omitted blendMode on VECTOR, TEXT, RECTANGLE, FRAME -> must import as pass-through.
            {
                "guid": guid(10), "type": "VECTOR", "name": "OmittedVector",
                "parentIndex": parent(2, "a"), "size": {"x": 20, "y": 20},
                "fillPaints": [{"type": "SOLID", "color": {"r": 1, "g": 0, "b": 0, "a": 1}}]
            },
            {
                "guid": guid(11), "type": "TEXT", "name": "OmittedText",
                "parentIndex": parent(2, "b"), "size": {"x": 80, "y": 24},
                "fontSize": 14.0, "textData": {"characters": "Hi"}
            },
            {
                "guid": guid(12), "type": "RECTANGLE", "name": "OmittedRect",
                "parentIndex": parent(2, "c"), "size": {"x": 30, "y": 30},
                "fillPaints": [{"type": "SOLID", "color": {"r": 0, "g": 1, "b": 0, "a": 1}}]
            },
            {
                "guid": guid(13), "type": "FRAME", "name": "OmittedFrame",
                "parentIndex": parent(2, "d"), "size": {"x": 50, "y": 50},
                "fillPaints": []
            },
            // Explicit NORMAL, UNSET, and MULTIPLY must remain distinct.
            {
                "guid": guid(14), "type": "VECTOR", "name": "ExplicitNormalVector",
                "parentIndex": parent(2, "e"), "size": {"x": 20, "y": 20},
                "blendMode": "NORMAL",
                "fillPaints": [{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 1, "a": 1}}]
            },
            {
                "guid": guid(15), "type": "RECTANGLE", "name": "ExplicitUnsetRect",
                "parentIndex": parent(2, "f"), "size": {"x": 20, "y": 20},
                "blendMode": "UNSET",
                "fillPaints": [{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 1, "a": 1}}]
            },
            {
                "guid": guid(16), "type": "VECTOR", "name": "ExplicitMultiplyVector",
                "parentIndex": parent(2, "g"), "size": {"x": 20, "y": 20},
                "blendMode": "MULTIPLY",
                "fillPaints": [{"type": "SOLID", "color": {"r": 1, "g": 1, "b": 0, "a": 1}}]
            }
        ]
    });

    let doc = fig::document_from_canvas(&canvas, BTreeMap::new(), vec![]).unwrap();
    doc.validate().unwrap();
    for id in ["fig-1-10", "fig-1-11", "fig-1-12", "fig-1-13"] {
        assert_eq!(doc.nodes[id].blend, "pass-through", "{id} must default to pass-through");
    }
    assert_eq!(doc.nodes["fig-1-14"].blend, "normal");
    assert_eq!(doc.nodes["fig-1-15"].blend, "normal");
    assert_eq!(doc.nodes["fig-1-16"].blend, "multiply");

    // Roundtrip through .fd and back to .fig.
    let from_fd = binfmt::decode(&binfmt::encode(&doc)).unwrap();
    let exported = fig::export_fig(&from_fd).unwrap();
    let (tree, _, _) = fig::read_fig(&exported).unwrap();
    let find = |name: &str| {
        tree["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["name"] == name)
            .unwrap()
    };
    for name in ["OmittedVector", "OmittedText", "OmittedRect", "OmittedFrame"] {
        let bm = find(name).get("blendMode").and_then(Value::as_str);
        assert!(
            matches!(bm, None | Some("PASS_THROUGH")),
            "{name} must stay PASS_THROUGH on export, got {bm:?}"
        );
    }
    assert_eq!(find("ExplicitNormalVector")["blendMode"], "NORMAL");
    assert_eq!(find("ExplicitUnsetRect")["blendMode"], "NORMAL");
    assert_eq!(find("ExplicitMultiplyVector")["blendMode"], "MULTIPLY");

    let reopened = fig::import_fig_native(&exported).unwrap();
    reopened.validate().unwrap();
    for id in ["fig-1-10", "fig-1-11", "fig-1-12", "fig-1-13"] {
        assert_eq!(reopened.nodes[id].blend, "pass-through", "reopened {id}");
    }
    assert_eq!(reopened.nodes["fig-1-14"].blend, "normal");
    assert_eq!(reopened.nodes["fig-1-16"].blend, "multiply");
}

#[test]
fn issue_8006_compat_fig_export_reimports_without_invalid_imported_font_identities() {
    let digest_a = "0123456789abcdef0123456789abcdef01234567";
    let digest_b = "fedcba9876543210fedcba9876543210fedcba98";
    let oversized_style = "A".repeat(260); // > 200 bytes for retention, valid <= 512 in doc

    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "issue-8006-doc",
        "name": "Compat Font Identity Test",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["main", "inst", "txt-runs", "txt-long"]}],
        "nodes": {
            "main": {
                "id": "main", "name": "Main", "kind": "frame", "width": 100, "height": 100,
                "children": ["leaf"], "component": {}
            },
            "leaf": {
                "id": "leaf", "name": "Leaf", "kind": "rectangle", "width": 20, "height": 20
            },
            "inst": {
                "id": "inst", "name": "Instance", "kind": "frame", "width": 100, "height": 100,
                "instance": {
                    "componentId": "main",
                    "overrides": {
                        "0:9999": {"name": "UnresolvedGhost", "opacity": 0.5}
                    }
                }
            },
            "txt-runs": {
                "id": "txt-runs", "name": "MultiRunText", "kind": "text",
                "width": 160, "height": 32, "text": "Hello World!",
                "fontSize": 16,
                "textStyle": {"fontId": "default", "weight": 400, "lineHeight": 1.2, "letterSpacing": 0},
                "textRuns": [
                    {"start": 0, "end": 5, "fontId": "default", "weight": 400},
                    {"start": 5, "end": 6, "fontId": "default", "weight": 600},
                    {"start": 6, "end": 12, "fontId": "default", "weight": 700}
                ]
            },
            "txt-long": {
                "id": "txt-long", "name": "LongStyleFontText", "kind": "text",
                "width": 120, "height": 24, "text": "Long font name",
                "fontSize": 14,
                "textStyle": {"fontId": "default", "weight": 400, "lineHeight": 1.2, "letterSpacing": 0}
            }
        }
    }))
    .unwrap();
    let sys = doc.design_system.get_or_insert_with(Default::default);
    sys.font_sources.insert(
        "txt-runs".into(),
        FontSource {
            style: Some("CustomBrand-Regular".into()),
            runs: BTreeMap::from([
                ("0".into(), "CustomBrand-Regular".into()),
                ("1".into(), "CustomBrand-SemiBold".into()),
                ("2".into(), "CustomBrand-Bold".into()),
            ]),
            resolved: Default::default(),
            digest: Some(digest_a.into()),
            run_digests: BTreeMap::from([
                ("0".into(), digest_a.into()),
                ("1".into(), digest_b.into()),
                ("2".into(), digest_b.into()),
            ]),
        },
    );
    sys.font_sources.insert(
        "txt-long".into(),
        FontSource {
            style: Some(oversized_style),
            runs: BTreeMap::new(),
            resolved: Default::default(),
            digest: Some(digest_a.into()),
            run_digests: BTreeMap::new(),
        },
    );
    doc.validate().expect("source doc must validate");

    // Strict export must refuse the unresolved override; compat export succeeds.
    assert!(fig::export_fig(&doc).is_err());
    let (bytes, discarded) =
        fig::export_fig_relaxed(&doc, None).expect("compat export must succeed");
    assert!(
        discarded.contains("discarded-unresolved-component-override"),
        "{discarded:?}"
    );

    // Inspect meta.json futureox_font_sources invariants directly.
    let files = interop::read_zip_public(&bytes).unwrap();
    let meta: Value = serde_json::from_slice(&files["meta.json"]).unwrap();
    if let Some(entries) = meta.get("futureox_font_sources").and_then(Value::as_object) {
        for (key, entry) in entries {
            if entry.get("digest").is_some() {
                assert!(
                    entry.get("style").and_then(Value::as_str).is_some_and(|s| !s.is_empty()),
                    "entry {key} emitted digest without style: {entry}"
                );
            }
            if let Some(run_digests) = entry.get("runDigests").and_then(Value::as_object) {
                let runs = entry
                    .get("runs")
                    .and_then(Value::as_object)
                    .unwrap_or_else(|| panic!("entry {key} emitted runDigests without runs: {entry}"));
                for idx in run_digests.keys() {
                    assert!(
                        runs.contains_key(idx),
                        "entry {key} emitted runDigests[{idx}] missing from runs: {entry}"
                    );
                }
            }
        }
    }

    // Re-importing the exported compat FIG must pass full validation!
    let reopened = fig::import_fig_native(&bytes).expect("compat FIG must re-import cleanly");
    reopened
        .validate()
        .expect("reopened compat FIG must never fail Invalid imported font identities");

    // Hostile sidecar check: a Futureox archive whose meta.json has orphan `digest`
    // (without `style`) or orphan `runDigests` (for an absent run) must still sanitize
    // cleanly on re-import instead of tripping `Invalid imported font identities`.
    let mut bad_meta = meta.clone();
    let txt_guid = fig::read_fig(&bytes)
        .unwrap()
        .0["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"] == "LongStyleFontText")
        .map(|n| format!("{}:{}", n["guid"]["sessionID"], n["guid"]["localID"]))
        .unwrap();
    bad_meta["futureox_font_sources"] = json!({
        txt_guid: {
            "digest": digest_a,
            "runDigests": { "0": digest_b, "99": digest_a }
        }
    });
    let mut patched_zip = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut patched_zip);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in &files {
            zip.start_file(name, opts).unwrap();
            if name == "meta.json" {
                zip.write_all(&serde_json::to_vec(&bad_meta).unwrap()).unwrap();
            } else {
                zip.write_all(data).unwrap();
            }
        }
        zip.finish().unwrap();
    }
    let reopened_bad = fig::import_fig_native(&patched_zip.into_inner())
        .expect("hostile futureox_font_sources sidecar must sanitize cleanly");
    reopened_bad.validate().expect("sanitized sidecar doc validates");
}

#[test]
fn issue_8116_inherited_absolute_export_settings_and_content_free_diagnostics() {
    // 1. FIG: SYMBOL master and child with absolute width/height export presets (scale=0),
    // instantiated by an INSTANCE (materialized children inherit export_settings without duplicating nodeMetadata).
    let fig_canvas = json!({
        "nodeChanges": [
            {"guid": guid(1), "type": "DOCUMENT", "name": "Doc", "documentColorProfile": "SRGB"},
            {"guid": guid(2), "type": "CANVAS", "name": "Page", "parentIndex": parent(1, "a")},
            {
                "guid": guid(10), "type": "SYMBOL", "name": "IconMaster",
                "parentIndex": parent(2, "a"), "size": {"x": 48, "y": 48},
                "exportSettings": [
                    {"imageType": "PNG", "suffix": "-120w", "constraint": {"type": "CONTENT_WIDTH", "value": 120}}
                ]
            },
            {
                "guid": guid(11), "type": "RECTANGLE", "name": "MasterGlyph",
                "parentIndex": parent(10, "a"), "size": {"x": 24, "y": 24},
                "fillPaints": [{"type": "SOLID", "color": {"r": 0.2, "g": 0.4, "b": 0.8, "a": 1}}],
                "exportSettings": [
                    {"imageType": "PNG", "suffix": "-64h", "constraint": {"type": "CONTENT_HEIGHT", "value": 64}}
                ]
            },
            {
                "guid": guid(12), "type": "INSTANCE", "name": "IconInstance",
                "parentIndex": parent(2, "b"), "size": {"x": 48, "y": 48},
                "symbolData": {"symbolID": guid(10)}
            }
        ]
    });
    let fig_doc = fig::document_from_canvas(&fig_canvas, BTreeMap::new(), vec![])
        .expect("FIG with SYMBOL absolute export presets must import");
    fig_doc
        .validate()
        .expect("materialized FIG instance inheriting absolute width/height export presets must validate");
    let exported = fig::export_fig(&fig_doc).expect("FIG re-export succeeds");
    let reopened = fig::import_fig_native(&exported).expect("FIG re-import succeeds");
    reopened.validate().expect("reopened FIG validates");

    // 2. Sketch: symbolMaster + child with absolute-size (scale=0, visibleScaleType=1/2) exportFormats,
    // instantiated by symbolInstance.
    let sketch_page = json!({
        "_class": "page", "do_objectID": "p1", "name": "Page 1",
        "frame": {"x": 0, "y": 0, "width": 500, "height": 500},
        "layers": [
            {
                "_class": "symbolMaster", "do_objectID": "sym-master", "symbolID": "SYM-1", "name": "CardMaster",
                "frame": {"x": 0, "y": 0, "width": 100, "height": 80},
                "exportOptions": {"_class": "exportOptions", "exportFormats": [
                    {"_class": "exportFormat", "absoluteSize": 200, "fileFormat": "png", "name": "-200w", "namingScheme": 0, "scale": 0, "visibleScaleType": 1}
                ]},
                "layers": [
                    {
                        "_class": "rectangle", "do_objectID": "sym-child", "name": "Badge",
                        "frame": {"x": 10, "y": 10, "width": 40, "height": 40},
                        "exportOptions": {"_class": "exportOptions", "exportFormats": [
                            {"_class": "exportFormat", "absoluteSize": 96, "fileFormat": "png", "name": "-96h", "namingScheme": 0, "scale": 0, "visibleScaleType": 2}
                        ]}
                    }
                ]
            },
            {
                "_class": "symbolInstance", "do_objectID": "sym-inst", "symbolID": "SYM-1", "name": "CardInstance",
                "frame": {"x": 150, "y": 0, "width": 100, "height": 80}
            }
        ]
    });
    let sketch_bytes = zip_sketch(&[
        ("document.json", json!({"_class": "document", "do_objectID": "doc", "pages": [{"_ref": "pages/p1"}]})),
        ("meta.json", json!({"app": "com.bohemiancoding.sketch3", "version": 144, "compatibilityVersion": 99})),
        ("pages/p1.json", sketch_page),
    ]);
    let sketch_report = interop::import_sketch_report(&sketch_bytes)
        .expect("Sketch with symbolMaster absolute exportFormats must import");
    sketch_report
        .document
        .validate()
        .expect("materialized Sketch symbolInstance inheriting absolute exportFormats must validate");

    // 3. Structured content-free diagnostics: every invalid preset reason is identified,
    // and private node names / node IDs are NEVER leaked into the error string.
    let base_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 10,
        "id": "diag-doc",
        "name": "Diag",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["secret-node-id-999"]}],
        "nodes": {
            "secret-node-id-999": {
                "id": "secret-node-id-999",
                "name": "TopSecretLayerName",
                "kind": "rectangle",
                "width": 50,
                "height": 50
            }
        }
    }))
    .unwrap();

    let make_setting = |id: &str, format: &str, scale: f64, suffix: &str| ExportSetting {
        id: id.into(),
        format: format.into(),
        scale,
        suffix: suffix.into(),
        include_bounding_box: None,
    };

    let cases: Vec<(Vec<ExportSetting>, &str)> = vec![
        (
            (0..17).map(|i| make_setting(&format!("p-{i}"), "png", 1.0, "")).collect(),
            "Invalid layer export settings (count > 16)",
        ),
        (
            vec![make_setting("", "png", 1.0, "")],
            "Invalid layer export settings (preset id)",
        ),
        (
            vec![make_setting("dup", "png", 1.0, ""), make_setting("dup", "svg", 1.0, "")],
            "Invalid layer export settings (duplicate preset id)",
        ),
        (
            vec![make_setting("p1", "ico", 1.0, "")],
            "Invalid layer export settings (unsupported format: ico)",
        ),
        (
            vec![make_setting("p1", "BAD/FMT!", 1.0, "")],
            "Invalid layer export settings (unsupported format)",
        ),
        (
            vec![make_setting("p1", "png", 256.0, "")],
            "Invalid layer export settings (scale out of range 0..=128)",
        ),
        (
            vec![make_setting("p1", "png", 0.0, "")],
            "Invalid layer export settings (scale=0 without absolute width/height constraint)",
        ),
        (
            vec![make_setting("p1", "png", 1.0, &"x".repeat(81))],
            "Invalid layer export settings (suffix exceeds 80 UTF-16 code units)",
        ),
        (
            vec![make_setting("p1", "png", 1.0, "../escape")],
            "Invalid layer export settings (suffix contains forbidden path or control character)",
        ),
    ];

    for (settings, expected_err) in cases {
        let mut d = base_doc.clone();
        d.nodes.get_mut("secret-node-id-999").unwrap().export_settings = settings.into();
        let err = d.validate().expect_err("expected validation failure");
        assert_eq!(err, expected_err);
        assert!(!err.contains("TopSecretLayerName"), "must not leak layer name: {err}");
        assert!(!err.contains("secret-node-id-999"), "must not leak node id: {err}");
    }
}
