//! Regression coverage for:
//! - #7766: Legacy Sketch 43/48.1 (5-char) and Sketch 95.2 (21-char non-UUID) page IDs
//! - #7936: Sketch 89 (v143) multi-page documents with external/foreign symbols,
//!   swatches, shared styles, and instance overrides failing with
//!   `Binding property does not exist`.
use futureox_design_kernel::{components, design_system, interop, scene::Document};
use serde_json::{Value, json};
use std::io::Write;

fn make_sketch_zip(document: Value, pages: &[(&str, Value)], meta: Value) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, payload) in [
        ("meta.json".to_owned(), serde_json::to_vec(&meta).unwrap()),
        (
            "document.json".to_owned(),
            serde_json::to_vec(&document).unwrap(),
        ),
    ]
    .into_iter()
    .chain(
        pages
            .iter()
            .map(|(id, page)| (format!("pages/{id}.json"), serde_json::to_vec(page).unwrap())),
    ) {
        zip.start_file(name, options).unwrap();
        zip.write_all(&payload).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn color_rgba(r: f64, g: f64, b: f64, a: f64, swatch_id: Option<&str>) -> Value {
    let mut obj = json!({
        "_class": "color",
        "red": r,
        "green": g,
        "blue": b,
        "alpha": a
    });
    if let Some(id) = swatch_id {
        obj["swatchID"] = json!(id);
    }
    obj
}

fn simple_rect(id: &str, name: &str, w: f64, h: f64, style: Value) -> Value {
    json!({
        "_class": "rectangle",
        "do_objectID": id,
        "name": name,
        "isVisible": true,
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": w, "height": h},
        "style": style
    })
}

fn swatch_text_layer(id: &str, name: &str, text: &str, runs: &[(usize, usize, &str)]) -> Value {
    let attrs: Vec<Value> = runs
        .iter()
        .map(|(loc, len, swatch)| {
            json!({
                "_class": "stringAttribute",
                "location": loc,
                "length": len,
                "attributes": {
                    "MSAttributedStringFontAttribute": {
                        "_class": "fontDescriptor",
                        "attributes": {"name": "Helvetica", "size": 14}
                    },
                    "MSAttributedStringColorAttribute": color_rgba(0.1, 0.2, 0.8, 1.0, Some(swatch))
                }
            })
        })
        .collect();
    json!({
        "_class": "text",
        "do_objectID": id,
        "name": name,
        "isVisible": true,
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 24},
        "attributedString": {
            "_class": "attributedString",
            "string": text,
            "attributes": attrs
        },
        "style": {"_class": "style", "fills": [], "borders": []}
    })
}

#[test]
fn issue_7766_legacy_short_and_non_uuid_sketch_page_ids_import_and_roundtrip() {
    let cases = [
        ("ab12c", 88u64, "43"),
        ("X9y8Z", 97u64, "48.1"),
        ("page_1234567890123456", 145u64, "95.2"),
    ];
    for (page_id, version, app_version) in cases {
        let document = json!({
            "_class": "document",
            "do_objectID": "D1000000-0000-4000-8000-000000000001",
            "currentPageIndex": 0,
            "pages": [{
                "_class": "MSJSONFileReference",
                "_ref_class": "MSImmutablePage",
                "_ref": format!("pages/{page_id}")
            }]
        });
        let page = json!({
            "_class": "page",
            "do_objectID": page_id,
            "name": format!("Page {app_version}"),
            "horizontalRulerData": {"_class": "rulerData", "base": 0, "guides": [16.0]},
            "layers": [simple_rect(
                "A1000000-0000-4000-8000-000000000010",
                "Card",
                120.0,
                80.0,
                json!({
                    "_class": "style",
                    "fills": [{"_class": "fill", "fillType": 0, "isEnabled": true, "color": color_rgba(0.2, 0.4, 0.9, 1.0, None)}],
                    "borders": []
                })
            )]
        });
        let bytes = make_sketch_zip(
            document,
            &[(page_id, page)],
            json!({"app": "com.bohemiancoding.sketch3", "appVersion": app_version, "version": version}),
        );
        let report = interop::import_sketch_report(&bytes).expect("import short/non-uuid page");
        let doc = report.document;
        doc.validate().expect("imported doc validates");
        assert_eq!(doc.pages.len(), 1);
        assert_eq!(doc.pages[0].id, page_id);
        assert_eq!(doc.pages[0].children.len(), 1);
        assert_eq!(doc.pages[0].guides.len(), 1);
        let exported = interop::export_sketch(&doc).expect("re-export succeeds");
        let reopened = interop::import_sketch_report(&exported)
            .expect("reopen succeeds")
            .document;
        reopened.validate().expect("reopened doc validates");
        assert_eq!(reopened.pages.len(), 1);
        assert_eq!(reopened.pages[0].children.len(), 1);
    }
}

#[test]
fn issue_7936_sketch89_foreign_symbols_swatches_styles_and_overrides_resolve_without_binding_error() {
    const SWATCH_PRIMARY: &str = "11111111-1111-4111-8111-111111111111";
    const SWATCH_ACCENT: &str = "22222222-2222-4222-8222-222222222222";
    const FOREIGN_LIB: &str = "33333333-3333-4333-8333-333333333333";
    const FOREIGN_SYM_ID: &str = "44444444-4444-4444-8444-444444444444";
    const FOREIGN_MASTER_ID: &str = "44444444-4444-4444-8444-444444444445";
    const FOREIGN_SHAPE_ID: &str = "44444444-4444-4444-8444-444444444446";
    const FOREIGN_TEXT_ID: &str = "44444444-4444-4444-8444-444444444447";
    const BG_SYM_ID: &str = "55555555-5555-4555-8555-555555555555";
    const BG_MASTER_ID: &str = "55555555-5555-4555-8555-555555555556";
    const OUTLINE_STYLE_ID: &str = "66666666-6666-4666-8666-666666666666";
    const BORDER_STYLE_ID: &str = "77777777-7777-4777-8777-777777777777";
    const PAGE_1: &str = "88888888-8888-4888-8888-888888888881";
    const PAGE_2: &str = "88888888-8888-4888-8888-888888888882";

    let document = json!({
        "_class": "document",
        "do_objectID": "99999999-9999-4999-8999-999999999999",
        "currentPageIndex": 0,
        "sharedSwatches": {
            "_class": "swatchContainer",
            "objects": [
                {"_class": "swatch", "do_objectID": SWATCH_PRIMARY, "name": "Brand/Primary", "value": color_rgba(0.1, 0.3, 0.9, 1.0, None)},
                {"_class": "swatch", "do_objectID": SWATCH_ACCENT, "name": "Brand/Accent", "value": color_rgba(0.9, 0.2, 0.3, 1.0, None)}
            ]
        },
        "layerStyles": {
            "_class": "sharedStyleContainer",
            "objects": [
                {
                    "_class": "sharedStyle",
                    "do_objectID": OUTLINE_STYLE_ID,
                    "name": "Button/Outline",
                    "value": {
                        "_class": "style",
                        "fills": [],
                        "borders": [{"_class": "border", "isEnabled": true, "thickness": 2.0, "position": 1, "color": color_rgba(0.2, 0.2, 0.2, 1.0, None)}]
                    }
                },
                {
                    "_class": "sharedStyle",
                    "do_objectID": BORDER_STYLE_ID,
                    "name": "Card/SingleBorder",
                    "value": {
                        "_class": "style",
                        "fills": [{"_class": "fill", "fillType": 0, "isEnabled": true, "color": color_rgba(1.0, 1.0, 1.0, 1.0, None)}],
                        "borders": [{"_class": "border", "isEnabled": true, "thickness": 1.0, "position": 1, "color": color_rgba(0.8, 0.8, 0.8, 1.0, None)}]
                    }
                }
            ]
        },
        "foreignSymbols": [{
            "_class": "MSImmutableForeignSymbol",
            "do_objectID": "44444444-4444-4444-8444-444444444400",
            "libraryID": FOREIGN_LIB,
            "sourceLibraryName": "Design System",
            "originalMaster": {
                "_class": "symbolMaster",
                "do_objectID": "44444444-4444-4444-8444-444444444401",
                "symbolID": FOREIGN_SYM_ID,
                "name": "Badge",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 40},
                "layers": []
            },
            "symbolMaster": {
                "_class": "symbolMaster",
                "do_objectID": FOREIGN_MASTER_ID,
                "symbolID": FOREIGN_SYM_ID,
                "name": "Badge",
                "isVisible": true,
                "hasBackgroundColor": false,
                "includeBackgroundColorInInstance": false,
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 40},
                "style": {"_class": "style", "fills": [], "borders": []},
                "layers": [
                    simple_rect(
                        FOREIGN_SHAPE_ID,
                        "Surface",
                        120.0,
                        40.0,
                        json!({
                            "_class": "style",
                            "fills": [{"_class": "fill", "fillType": 0, "isEnabled": true, "color": color_rgba(0.1, 0.3, 0.9, 1.0, Some(SWATCH_PRIMARY))}],
                            "borders": []
                        })
                    ),
                    swatch_text_layer(
                        FOREIGN_TEXT_ID,
                        "Label",
                        "Hello World",
                        &[(0, 6, SWATCH_PRIMARY), (6, 5, SWATCH_ACCENT)]
                    )
                ]
            }
        }],
        "pages": [
            {"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": format!("pages/{PAGE_1}")},
            {"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": format!("pages/{PAGE_2}")}
        ]
    });

    // Page 1: instances exercising every Sketch 89 binding/override edge case.
    let page1 = json!({
        "_class": "page",
        "do_objectID": PAGE_1,
        "name": "Screens",
        "layers": [
            // 1. Instance with swatch-bound tint fill & border swatch while foreign master has empty fills/borders.
            //    Also overrides multi-run swatch text to plain single-run stringValue, and overrides swatch-bound
            //    shape's layerStyle to 0-fill Outline style!
            {
                "_class": "symbolInstance",
                "do_objectID": "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
                "name": "Tinted Badge",
                "symbolID": FOREIGN_SYM_ID,
                "isVisible": true,
                "frame": {"_class": "rect", "x": 10, "y": 10, "width": 120, "height": 40},
                "style": {
                    "_class": "style",
                    "fills": [{"_class": "fill", "fillType": 0, "isEnabled": true, "color": color_rgba(0.9, 0.2, 0.3, 1.0, Some(SWATCH_ACCENT))}],
                    "borders": [{"_class": "border", "isEnabled": true, "thickness": 1.0, "position": 1, "color": color_rgba(0.1, 0.3, 0.9, 1.0, Some(SWATCH_PRIMARY))}]
                },
                "overrideValues": [
                    {"_class": "overrideValue", "overrideName": format!("{FOREIGN_TEXT_ID}_stringValue"), "value": "Short"},
                    {"_class": "overrideValue", "overrideName": format!("{FOREIGN_SHAPE_ID}_layerStyle"), "value": OUTLINE_STYLE_ID}
                ]
            },
            // 2. Instance overriding swatch-bound multi-run text to empty string "" (0 runs).
            {
                "_class": "symbolInstance",
                "do_objectID": "BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB",
                "name": "Cleared Badge",
                "symbolID": FOREIGN_SYM_ID,
                "isVisible": true,
                "frame": {"_class": "rect", "x": 150, "y": 10, "width": 120, "height": 40},
                "style": {"_class": "style", "fills": [], "borders": []},
                "overrideValues": [
                    {"_class": "overrideValue", "overrideName": format!("{FOREIGN_TEXT_ID}_stringValue"), "value": ""}
                ]
            },
            // 3. Instance of master with swatch-bound background fill & includeBackgroundColorInInstance = false.
            {
                "_class": "symbolInstance",
                "do_objectID": "CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC",
                "name": "Excluded Bg Instance",
                "symbolID": BG_SYM_ID,
                "isVisible": true,
                "frame": {"_class": "rect", "x": 10, "y": 70, "width": 80, "height": 40},
                "style": {"_class": "style", "fills": [], "borders": []},
                "overrideValues": []
            },
            // 4. Authored node referencing shared layer style (1 border) while local copy has 2 borders with swatch on border 1.
            {
                "_class": "rectangle",
                "do_objectID": "DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDDD",
                "name": "Styled Card",
                "isVisible": true,
                "sharedStyleID": BORDER_STYLE_ID,
                "frame": {"_class": "rect", "x": 10, "y": 130, "width": 100, "height": 50},
                "style": {
                    "_class": "style",
                    "fills": [{"_class": "fill", "fillType": 0, "isEnabled": true, "color": color_rgba(1.0, 1.0, 1.0, 1.0, None)}],
                    "borders": [
                        {"_class": "border", "isEnabled": true, "thickness": 1.0, "position": 1, "color": color_rgba(0.8, 0.8, 0.8, 1.0, None)},
                        {"_class": "border", "isEnabled": true, "thickness": 2.0, "position": 1, "color": color_rgba(0.9, 0.2, 0.3, 1.0, Some(SWATCH_ACCENT))}
                    ]
                }
            }
        ]
    });

    // Page 2: local symbol master with swatch-bound background excluded in instances.
    let page2 = json!({
        "_class": "page",
        "do_objectID": PAGE_2,
        "name": "Symbols",
        "layers": [{
            "_class": "symbolMaster",
            "do_objectID": BG_MASTER_ID,
            "symbolID": BG_SYM_ID,
            "name": "Master With Swatch Bg",
            "isVisible": true,
            "hasBackgroundColor": true,
            "includeBackgroundColorInInstance": false,
            "backgroundColor": color_rgba(0.1, 0.3, 0.9, 1.0, Some(SWATCH_PRIMARY)),
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 80, "height": 40},
            "style": {
                "_class": "style",
                "fills": [{"_class": "fill", "fillType": 0, "isEnabled": true, "color": color_rgba(0.1, 0.3, 0.9, 1.0, Some(SWATCH_PRIMARY))}],
                "borders": []
            },
            "layers": []
        }]
    });

    let bytes = make_sketch_zip(
        document,
        &[(PAGE_1, page1), (PAGE_2, page2)],
        json!({"app": "com.bohemiancoding.sketch3", "appVersion": "89", "version": 143}),
    );

    let mut doc = interop::import_sketch_report(&bytes)
        .expect("Sketch 89 document must import cleanly")
        .document;
    doc.validate().expect("imported Sketch 89 doc validates");

    // First full design-system + component resolution (mirrors prepareDocumentForEditing / kernelLayout).
    design_system::resolve(&mut doc).expect("design_system::resolve must succeed without Binding property does not exist");
    doc.validate().expect("resolved doc validates");

    // Second resolution must be idempotent and never fail with dangling bindings.
    let snapshot = doc.clone();
    design_system::resolve(&mut doc).expect("re-resolving materialized doc must succeed");
    assert_eq!(doc, snapshot);

    // Verify the tinted instance kept its swatch-bound tint fill live.
    let tinted = &doc.nodes["AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"];
    assert_eq!(tinted.fills.len(), 1);
    assert_eq!(tinted.bindings.get("fills.0.color").map(String::as_str), Some(SWATCH_ACCENT));

    // Verify the excluded-background instance cleared its fills AND bindings cleanly.
    let excluded = &doc.nodes["CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC"];
    assert!(excluded.fills.is_empty());
    assert!(!excluded.bindings.keys().any(|k| k.starts_with("fills.")));

    // Verify explicit components::resolve succeeds idempotently as well.
    let mut expanded = doc.clone();
    components::resolve(&mut expanded).expect("components::resolve must succeed");
    expanded.validate().expect("expanded doc validates");
    assert_eq!(expanded, doc);
}

#[test]
fn issue_7936_negative_control_invalid_standalone_binding_still_fails_closed() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42,
        "id": "neg-binding",
        "name": "Invalid Binding Negative Control",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["r"]}],
        "nodes": {
            "r": {
                "id": "r",
                "kind": "rectangle",
                "name": "Rect",
                "width": 40.0,
                "height": 40.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "fills": [{"id": "f0", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true}],
                "bindings": {"fills.5.color": "c1"}
            }
        },
        "designSystem": {
            "collections": {"col": {"name": "Colors", "modes": ["Default"], "defaultMode": "Default"}},
            "activeModes": {"col": "Default"},
            "variables": {"c1": {"name": "Brand", "collection": "col", "kind": "color", "values": {"Default": "#0055ff"}}},
            "styles": {}
        }
    }))
    .unwrap();
    let err = design_system::resolve(&mut doc).unwrap_err();
    assert_eq!(err, "Binding property does not exist");
}
