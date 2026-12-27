//! Regression tests for:
//! - #7938: FIG -> FD -> FIG text collapse across component overrides, variantValues, and InstanceSwap
//! - #8005: Sketch -> FD reopen fontSize shift on Sketch symbol instances
//! - #7671: FIG hidden internal page preservation across FD -> Sketch -> reopen -> FIG
//! - #7665: Text source font file SHA-1 digests preservation across FD -> Sketch -> reopen -> FIG
//! - #7734: FIG -> FD -> Sketch -> FIG compatibility report slugs (camelCase / Display P3 / JP2)

use futureox_design_kernel::{binfmt, components, fig, font::Fonts, interop, layout, scene::Document};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Write;

fn load_test_fonts() -> Fonts {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf");
    let mut fonts = Fonts::new();
    fonts.load(&std::fs::read(path).expect("NotoSansSC.ttf")).unwrap();
    fonts
}

fn resolve_full(doc: &mut Document, fonts: &Fonts) {
    components::resolve(doc).expect("components::resolve");
    layout::resolve(doc, fonts).expect("layout::resolve");
}

fn collect_texts_in_traversal_order(doc: &Document) -> Vec<String> {
    fn walk(doc: &Document, id: &str, out: &mut Vec<String>) {
        let Some(node) = doc.nodes.get(id) else {
            return;
        };
        if node.kind == "text" {
            out.push(node.text.clone());
        }
        for child in &node.children {
            walk(doc, child, out);
        }
    }
    let mut out = Vec::new();
    for page in &doc.pages {
        for child in &page.children {
            walk(doc, child, &mut out);
        }
    }
    out
}

fn text_multiset(texts: &[String]) -> BTreeMap<String, usize> {
    let mut counts = BTreeMap::new();
    for t in texts {
        *counts.entry(t.clone()).or_insert(0) += 1;
    }
    counts
}

fn build_sketch_zip(document: Value, pages: &[(&str, Value)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    zip.start_file("meta.json", options).unwrap();
    zip.write_all(
        &serde_json::to_vec(&json!({
            "app": "com.bohemiancoding.sketch3",
            "appVersion": "101",
            "version": 160,
            "compatibilityVersion": 99
        }))
        .unwrap(),
    )
    .unwrap();
    zip.start_file("document.json", options).unwrap();
    zip.write_all(&serde_json::to_vec(&document).unwrap())
        .unwrap();
    for (id, page) in pages {
        zip.start_file(format!("pages/{id}.json"), options).unwrap();
        zip.write_all(&serde_json::to_vec(page).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[test]
fn issue_7938_fig_fd_fig_preserves_override_text_equal_to_master_variant_values_and_instance_swap() {
    // Build a document combining all three #7938 text-collapse pathways:
    // 1. A component set with 14 variants whose set-level TEXT property default is
    //    a longer string ("Longer Shared Default Label"), while each variant has a
    //    distinct shorter text and instances carry explicit overrides matching their
    //    variant master text (plus per-variant variantValues).
    // 2. A nested instance whose inner override sets a longer string, while the outer
    //    instance explicitly overrides it back to the inner master's shorter text.
    // 3. An InstanceSwap component property swapping a nested badge to CustomBadge,
    //    with child text overrides ("badge/label") targeting the swapped badge's text.
    let mut nodes = serde_json::Map::new();
    let mut page_children: Vec<Value> = Vec::new();
    let mut set_children: Vec<Value> = Vec::new();
    let mut variant_targets = serde_json::Map::new();
    let mut variant_values = serde_json::Map::new();
    let mut set_y = 0.0;

    for i in 1..=14usize {
        let vid = format!("v-{i}");
        let tid = format!("vt-{i}");
        let label = format!("Item {i}");
        set_children.push(json!(vid));
        variant_targets.insert(vid.clone(), json!(["label"]));
        variant_values.insert(vid.clone(), json!(label));
        nodes.insert(
            tid.clone(),
            json!({
                "id": tid,
                "name": "Label",
                "kind": "text",
                "componentKey": "label",
                "width": 120.0,
                "height": 24.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "text": label,
                "fontSize": 14.0
            }),
        );
        nodes.insert(
            vid.clone(),
            json!({
                "id": vid,
                "name": format!("State=V{i}"),
                "kind": "frame",
                "width": 140.0,
                "height": 32.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, set_y],
                "component": {
                    "variants": { "State": format!("V{i}") },
                    "properties": {
                        "prop-label": {
                            "name": "Label",
                            "kind": "text",
                            "targetKey": "label",
                            "defaultValue": label
                        }
                    }
                },
                "children": [tid]
            }),
        );
        // Instance with explicit text override equal to variant master text (and no propertyValues)
        let inst_override_id = format!("inst-ov-{i}");
        nodes.insert(
            inst_override_id.clone(),
            json!({
                "id": inst_override_id,
                "name": format!("ChipOverride {i}"),
                "kind": "frame",
                "width": 140.0,
                "height": 32.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 200.0, set_y],
                "instance": {
                    "componentId": vid,
                    "overrides": {
                        "label": { "text": label }
                    },
                    "propertyValues": {}
                }
            }),
        );
        page_children.push(json!(inst_override_id));

        // Instance relying purely on per-variant variantValues (no overrides, no propertyValues)
        let inst_variant_id = format!("inst-var-{i}");
        nodes.insert(
            inst_variant_id.clone(),
            json!({
                "id": inst_variant_id,
                "name": format!("ChipVariant {i}"),
                "kind": "frame",
                "width": 140.0,
                "height": 32.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 360.0, set_y],
                "instance": {
                    "componentId": vid,
                    "overrides": {},
                    "propertyValues": {}
                }
            }),
        );
        page_children.push(json!(inst_variant_id));
        set_y += 40.0;
    }

    nodes.insert(
        "chip-set".into(),
        json!({
            "id": "chip-set",
            "name": "ChipSet",
            "kind": "frame",
            "width": 160.0,
            "height": set_y,
            "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            "componentSet": true,
            "componentSetProperties": {
                "prop-label": {
                    "name": "Label",
                    "kind": "text",
                    "targetKey": "label",
                    "variantTargets": variant_targets,
                    "variantValues": variant_values,
                    "defaultValue": "Longer Shared Default Label"
                }
            },
            "children": set_children
        }),
    );
    page_children.insert(0, json!("chip-set"));

    // Pathway 2: Nested instance resetting text back to inner master's shorter text.
    nodes.insert(
        "inner-text".into(),
        json!({
            "id": "inner-text", "name": "InnerText", "kind": "text", "componentKey": "inner-t",
            "width": 100.0, "height": 20.0, "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            "text": "Short Inner", "fontSize": 14.0
        }),
    );
    nodes.insert(
        "inner-comp".into(),
        json!({
            "id": "inner-comp", "name": "InnerComp", "kind": "frame",
            "width": 100.0, "height": 24.0, "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 700.0],
            "component": { "variants": {}, "properties": {} },
            "children": ["inner-text"]
        }),
    );
    nodes.insert(
        "nested-inst".into(),
        json!({
            "id": "nested-inst", "name": "NestedInst", "kind": "frame", "componentKey": "nested",
            "width": 100.0, "height": 24.0, "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            "instance": {
                "componentId": "inner-comp",
                "overrides": { "inner-t": { "text": "Longer Nested Override String" } },
                "propertyValues": {}
            }
        }),
    );
    nodes.insert(
        "outer-comp".into(),
        json!({
            "id": "outer-comp", "name": "OuterComp", "kind": "frame",
            "width": 120.0, "height": 32.0, "transform": [1.0, 0.0, 0.0, 1.0, 140.0, 700.0],
            "component": { "variants": {}, "properties": {} },
            "children": ["nested-inst"]
        }),
    );
    nodes.insert(
        "outer-inst".into(),
        json!({
            "id": "outer-inst", "name": "OuterInst", "kind": "frame",
            "width": 120.0, "height": 32.0, "transform": [1.0, 0.0, 0.0, 1.0, 280.0, 700.0],
            "instance": {
                "componentId": "outer-comp",
                "overrides": { "nested/inner-t": { "text": "Short Inner" } },
                "propertyValues": {}
            }
        }),
    );
    page_children.extend([json!("inner-comp"), json!("outer-comp"), json!("outer-inst")]);

    // Pathway 3: InstanceSwap property swapping nested badge + child text override.
    nodes.insert(
        "badge-a-txt".into(),
        json!({
            "id": "badge-a-txt", "name": "BadgeLabel", "kind": "text", "componentKey": "badge-label",
            "width": 80.0, "height": 20.0, "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            "text": "Default Badge A", "fontSize": 12.0
        }),
    );
    nodes.insert(
        "badge-a".into(),
        json!({
            "id": "badge-a", "name": "BadgeA", "kind": "frame",
            "width": 90.0, "height": 24.0, "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 760.0],
            "component": { "variants": {}, "properties": {} },
            "children": ["badge-a-txt"]
        }),
    );
    nodes.insert(
        "badge-b-txt".into(),
        json!({
            "id": "badge-b-txt", "name": "BadgeLabel", "kind": "text", "componentKey": "badge-label",
            "width": 80.0, "height": 20.0, "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            "text": "Longer Default Badge B Placeholder", "fontSize": 12.0
        }),
    );
    nodes.insert(
        "badge-b".into(),
        json!({
            "id": "badge-b", "name": "BadgeB", "kind": "frame",
            "width": 90.0, "height": 24.0, "transform": [1.0, 0.0, 0.0, 1.0, 120.0, 760.0],
            "component": { "variants": {}, "properties": {} },
            "children": ["badge-b-txt"]
        }),
    );
    nodes.insert(
        "card-badge-slot".into(),
        json!({
            "id": "card-badge-slot", "name": "SlotBadge", "kind": "frame", "componentKey": "badge",
            "width": 90.0, "height": 24.0, "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            "instance": { "componentId": "badge-a", "overrides": {}, "propertyValues": {} }
        }),
    );
    nodes.insert(
        "card-comp".into(),
        json!({
            "id": "card-comp", "name": "CardComp", "kind": "frame",
            "width": 120.0, "height": 40.0, "transform": [1.0, 0.0, 0.0, 1.0, 240.0, 760.0],
            "component": {
                "variants": {},
                "properties": {
                    "swap-badge": {
                        "name": "Badge",
                        "kind": "instance-swap",
                        "targetKey": "badge",
                        "defaultValue": "badge-a"
                    }
                }
            },
            "children": ["card-badge-slot"]
        }),
    );
    nodes.insert(
        "card-inst".into(),
        json!({
            "id": "card-inst", "name": "CardInst", "kind": "frame",
            "width": 120.0, "height": 40.0, "transform": [1.0, 0.0, 0.0, 1.0, 400.0, 760.0],
            "instance": {
                "componentId": "card-comp",
                "overrides": { "badge/badge-label": { "text": "Swapped Tag 7" } },
                "propertyValues": { "swap-badge": "badge-b" }
            }
        }),
    );
    page_children.extend([
        json!("badge-a"),
        json!("badge-b"),
        json!("card-comp"),
        json!("card-inst"),
    ]);

    let mut original: Document = serde_json::from_value(json!({
        "schemaVersion": 42,
        "id": "issue-7938",
        "name": "Issue 7938 Text Roundtrip",
        "pages": [{
            "id": "page-1",
            "name": "Page 1",
            "background": "#ffffff",
            "children": page_children
        }],
        "nodes": nodes
    }))
    .unwrap();
    original.validate().unwrap();
    let fonts = Fonts::default();
    resolve_full(&mut original, &fonts);
    let expected_order = collect_texts_in_traversal_order(&original);
    let expected_multiset = text_multiset(&expected_order);

    // FD (binfmt) roundtrip -> FIG export -> FIG reopen -> resolve_full.
    let fd_bytes = binfmt::encode(&original);
    let fd_doc = binfmt::decode(&fd_bytes).unwrap();
    let fig_bytes = fig::export_fig(&fd_doc).expect("export_fig");
    let mut reopened = fig::import_fig_native(&fig_bytes).expect("import_fig_native");
    reopened.validate().unwrap();
    resolve_full(&mut reopened, &fonts);

    let actual_order = collect_texts_in_traversal_order(&reopened);
    let actual_multiset = text_multiset(&actual_order);
    assert_eq!(actual_multiset, expected_multiset, "text multiset drifted across FIG->FD->FIG");
    assert_eq!(actual_order, expected_order, "text traversal order drifted across FIG->FD->FIG");

    // Relaxed export must not falsely discard valid InstanceSwap child overrides either.
    let (relaxed_bytes, discarded) = fig::export_fig_relaxed(&fd_doc, None).expect("relaxed export");
    assert!(
        !discarded.contains("discarded-unresolved-component-override"),
        "InstanceSwap child override was falsely discarded: {discarded:?}"
    );
    let mut relaxed_reopened = fig::import_fig_native(&relaxed_bytes).unwrap();
    resolve_full(&mut relaxed_reopened, &fonts);
    assert_eq!(
        collect_texts_in_traversal_order(&relaxed_reopened),
        expected_order
    );
}

#[test]
fn issue_8005_sketch_to_fd_reopen_preserves_symbol_text_font_size_and_geometry() {
    let text_layer = |id: &str, string: &str, size: f64, width: f64, height: f64| {
        json!({
            "_class": "text",
            "do_objectID": id,
            "name": id,
            "frame": { "x": 10, "y": 8, "width": width, "height": height },
            "textBehaviour": 0,
            "resizingConstraint": 45,
            "attributedString": {
                "_class": "attributedString",
                "string": string,
                "attributes": [{
                    "_class": "stringAttribute",
                    "location": 0,
                    "length": string.encode_utf16().count(),
                    "attributes": {
                        "MSAttributedStringFontAttribute": {
                            "_class": "fontDescriptor",
                            "attributes": { "name": "Helvetica", "size": size }
                        }
                    }
                }]
            },
            "style": {
                "_class": "style",
                "textStyle": {
                    "_class": "textStyle",
                    "encodedAttributes": {
                        "MSAttributedStringFontAttribute": {
                            "_class": "fontDescriptor",
                            "attributes": { "name": "Helvetica", "size": size }
                        }
                    }
                }
            }
        })
    };

    // Master 1: Smart Layout button (width 100, height 36, fontSize 12)
    let master_smart = json!({
        "_class": "symbolMaster",
        "do_objectID": "M-SMART",
        "symbolID": "SYM-SMART",
        "name": "SmartButton",
        "frame": { "x": 0, "y": 0, "width": 100, "height": 36 },
        "groupLayout": {
            "_class": "MSImmutableInferredGroupLayout",
            "axis": 0,
            "layoutAnchor": 0
        },
        "layers": [
            {
                "_class": "rectangle",
                "do_objectID": "M-SMART-BG",
                "name": "Bg",
                "frame": { "x": 0, "y": 0, "width": 100, "height": 36 }
            },
            text_layer("M-SMART-TXT", "Short", 12.0, 40.0, 16.0)
        ]
    });

    // Master 2: Plain symbol resized 2x (delta 12 if scaled!) and aspect-ratio ~1.415225x (delta ~4.982699!)
    let master_plain = json!({
        "_class": "symbolMaster",
        "do_objectID": "M-PLAIN",
        "symbolID": "SYM-PLAIN",
        "name": "Badge",
        "frame": { "x": 0, "y": 60, "width": 100, "height": 40 },
        "layers": [
            text_layer("M-PLAIN-TXT", "Label", 12.0, 60.0, 16.0)
        ]
    });

    // Instance 1: Smart Layout instance starting at master size (100x36) with long text override
    // so Pass 1 widens it, flipping placement_differs on Pass 2 (FD reopen).
    let inst_smart = json!({
        "_class": "symbolInstance",
        "do_objectID": "I-SMART",
        "symbolID": "SYM-SMART",
        "name": "SmartInstance",
        "frame": { "x": 200, "y": 0, "width": 100, "height": 36 },
        "overrideValues": [{
            "_class": "overrideValue",
            "overrideName": "M-SMART-TXT_stringValue",
            "value": "A Much Wider Smart Layout Button Label"
        }]
    });

    // Instance 2: Explicitly resized 2x Sketch symbol instance (200x80 vs 100x40).
    let inst_2x = json!({
        "_class": "symbolInstance",
        "do_objectID": "I-2X",
        "symbolID": "SYM-PLAIN",
        "name": "Badge2x",
        "frame": { "x": 200, "y": 60, "width": 200, "height": 80 }
    });

    // Instance 3: Non-uniformly resized Sketch symbol instance (200x40 vs 100x40, sqrt(2*1) ≈ 1.4142).
    let inst_aspect = json!({
        "_class": "symbolInstance",
        "do_objectID": "I-ASPECT",
        "symbolID": "SYM-PLAIN",
        "name": "BadgeAspect",
        "frame": { "x": 200, "y": 160, "width": 200, "height": 40 }
    });

    let sketch_bytes = build_sketch_zip(
        json!({
            "_class": "document",
            "do_objectID": "DOC-8005",
            "pages": [{ "_ref": "pages/P1" }]
        }),
        &[(
            "P1",
            json!({
                "_class": "page",
                "do_objectID": "P1",
                "name": "Page 1",
                "layers": [master_smart, master_plain, inst_smart, inst_2x, inst_aspect]
            }),
        )],
    );

    let fonts = load_test_fonts();
    let mut pass1 = interop::import_sketch_report(&sketch_bytes)
        .expect("import_sketch_report")
        .document;
    resolve_full(&mut pass1, &fonts);

    // Every generated text layer inside Sketch symbol instances must stay at authored fontSize 12.
    let mut pass1_texts: BTreeMap<String, (f64, Vec<Option<f64>>, f64, f64, [f64; 6])> =
        BTreeMap::new();
    for (id, node) in &pass1.nodes {
        if node.kind == "text" {
            assert!(
                (node.font_size - 12.0).abs() < 1e-9,
                "Pass 1 drifted font_size on {id}: {}",
                node.font_size
            );
            for run in &node.text_runs {
                if let Some(sz) = run.font_size {
                    assert!(
                        (sz - 12.0).abs() < 1e-9,
                        "Pass 1 drifted run font_size on {id}: {sz}"
                    );
                }
            }
            pass1_texts.insert(
                id.clone(),
                (
                    node.font_size,
                    node.text_runs.iter().map(|r| r.font_size).collect(),
                    node.width,
                    node.height,
                    node.transform.0,
                ),
            );
        }
    }
    assert!(pass1_texts.len() >= 5, "expected master + 3 instance texts");

    // Direct FD binary save -> reopen -> resolve_full (zero edits).
    let fd_bytes = binfmt::encode(&pass1);
    let mut pass2 = binfmt::decode(&fd_bytes).expect("binfmt::decode");
    resolve_full(&mut pass2, &fonts);

    let mut pass2_texts: BTreeMap<String, (f64, Vec<Option<f64>>, f64, f64, [f64; 6])> =
        BTreeMap::new();
    for (id, node) in &pass2.nodes {
        if node.kind == "text" {
            pass2_texts.insert(
                id.clone(),
                (
                    node.font_size,
                    node.text_runs.iter().map(|r| r.font_size).collect(),
                    node.width,
                    node.height,
                    node.transform.0,
                ),
            );
        }
    }
    assert_eq!(
        pass2_texts, pass1_texts,
        "FD reopen drifted text fontSize, run fontSize, or geometry"
    );
}

#[test]
fn issue_7671_fig_hidden_internal_page_stays_hidden_across_fd_sketch_fig_roundtrip() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42,
        "id": "issue-7671",
        "name": "Internal Page Roundtrip",
        "pages": [
            {
                "id": "11111111-1111-4111-8111-111111111111",
                "name": "Main Page",
                "background": "#ffffff",
                "children": ["rect-1"]
            },
            {
                "id": "22222222-2222-4222-8222-222222222222",
                "name": "Internal Only Canvas",
                "background": "#ffffff",
                "children": []
            }
        ],
        "nodes": {
            "rect-1": {
                "id": "rect-1",
                "name": "Card",
                "kind": "rectangle",
                "width": 120.0,
                "height": 80.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 20.0],
                "fills": [{ "id": "f1", "kind": "solid", "color": "#2266ee", "opacity": 1.0, "visible": true }]
            }
        },
        "designSystem": {
            "sketchContainers": {
                "figDocument": {
                    "source": "figma",
                    "internalPages": ["22222222-2222-4222-8222-222222222222"]
                }
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();

    // FD -> Sketch -> reopen
    let fd_doc = binfmt::decode(&binfmt::encode(&doc)).unwrap();
    let sketch_bytes = interop::export_sketch(&fd_doc).expect("export_sketch");
    let reopened = interop::import_sketch_report(&sketch_bytes)
        .expect("import_sketch_report")
        .document;
    reopened.validate().unwrap();

    assert_eq!(reopened.pages.len(), 2);
    let internal_pages = reopened
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("figDocument"))
        .and_then(|fig_doc| fig_doc.get("internalPages"))
        .and_then(Value::as_array)
        .expect("figDocument.internalPages preserved after Sketch roundtrip");
    assert_eq!(
        internal_pages,
        &vec![json!("22222222-2222-4222-8222-222222222222")]
    );

    // Continue Sketch -> FIG -> reopen FIG
    let fig_bytes = fig::export_fig(&reopened).expect("export_fig after sketch roundtrip");
    let fig_reopened = fig::import_fig_native(&fig_bytes).expect("import_fig_native");
    assert_eq!(fig_reopened.pages.len(), 2);
    let fig_internal = fig_reopened
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("figDocument"))
        .and_then(|fig_doc| fig_doc.get("internalPages"))
        .and_then(Value::as_array)
        .expect("figDocument.internalPages preserved after Sketch -> FIG");
    assert_eq!(fig_internal.len(), 1);

    // Negative control: hostile Sketch userInfo marking ALL pages internal is rejected fail-closed.
    let hostile = build_sketch_zip(
        json!({
            "_class": "document",
            "do_objectID": "DOC-HOSTILE",
            "pages": [{ "_ref": "pages/P1" }],
            "userInfo": {
                "com.futureox.design-kernel": {
                    "figInternalPages": ["P1", "missing-page", "bad\u{0000}id"]
                }
            }
        }),
        &[(
            "P1",
            json!({ "_class": "page", "do_objectID": "P1", "name": "Only Page", "layers": [] }),
        )],
    );
    let hostile_doc = interop::import_sketch_report(&hostile).unwrap().document;
    let hostile_internal = hostile_doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get("figDocument"))
        .and_then(|f| f.get("internalPages"));
    assert!(
        hostile_internal.is_none(),
        "must never hide every page in the document"
    );
}

#[test]
fn issue_7665_sketch_roundtrip_preserves_40_text_source_font_digests_through_fig() {
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    let mut font_sources = serde_json::Map::new();
    let mut expected_digests = BTreeMap::new();

    for i in 0..40usize {
        let id = format!("t-{i:02}");
        let digest = format!("{i:040x}");
        let font_name = if i % 2 == 0 {
            "BrandSans-SemiBold"
        } else {
            "BrandSans-Regular"
        };
        children.push(json!(id));
        nodes.insert(
            id.clone(),
            json!({
                "id": id,
                "name": format!("Text {i}"),
                "kind": "text",
                "width": 160.0,
                "height": 24.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, (i as f64) * 28.0],
                "text": format!("Sample Copy {i}"),
                "fontSize": 14.0,
                "textStyle": { "fontId": "default", "weight": if i % 2 == 0 { 600.0 } else { 400.0 } },
                "textRuns": [{ "start": 0, "end": format!("Sample Copy {i}").len(), "fontId": "default" }]
            }),
        );
        font_sources.insert(
            id.clone(),
            json!({
                "style": font_name,
                "digest": digest,
                "runs": { "0": font_name },
                "runDigests": { "0": digest }
            }),
        );
        expected_digests.insert(id, digest);
    }

    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42,
        "id": "issue-7665",
        "name": "Font Digests Roundtrip",
        "pages": [{
            "id": "p-main",
            "name": "Page 1",
            "background": "#ffffff",
            "children": children
        }],
        "nodes": nodes,
        "designSystem": {
            "fontSources": font_sources
        }
    }))
    .unwrap();
    doc.validate().unwrap();

    // FD -> Sketch -> reopen
    let fd_doc = binfmt::decode(&binfmt::encode(&doc)).unwrap();
    let sketch_bytes = interop::export_sketch(&fd_doc).expect("export_sketch");
    let reopened = interop::import_sketch_report(&sketch_bytes)
        .expect("import_sketch_report")
        .document;
    reopened.validate().unwrap();

    let restored_sources = &reopened
        .design_system
        .as_ref()
        .expect("design_system restored")
        .font_sources;
    assert_eq!(restored_sources.len(), 40);
    for (id, digest) in &expected_digests {
        let src = restored_sources
            .get(id)
            .unwrap_or_else(|| panic!("missing font_sources entry for {id}"));
        assert_eq!(src.digest.as_deref(), Some(digest.as_str()));
        assert_eq!(src.run_digests.get("0").map(String::as_str), Some(digest.as_str()));
    }

    // Continue Sketch -> FIG -> reopen FIG: all 40 digests must survive.
    let fig_bytes = fig::export_fig(&reopened).expect("export_fig");
    let fig_reopened = fig::import_fig_native(&fig_bytes).expect("import_fig_native");
    fig_reopened.validate().unwrap();
    let fig_digests: Vec<String> = fig_reopened
        .design_system
        .as_ref()
        .expect("fig design_system")
        .font_sources
        .values()
        .filter_map(|s| s.digest.clone())
        .collect();
    assert_eq!(fig_digests.len(), 40, "expected all 40 font digests after Sketch->FIG");

    // Negative control: malformed digest in Sketch userInfo is ignored without failing validation.
    let hostile = build_sketch_zip(
        json!({
            "_class": "document",
            "do_objectID": "DOC-BAD-FONT",
            "pages": [{ "_ref": "pages/P1" }],
            "userInfo": {
                "com.futureox.design-kernel": {
                    "fontSources": {
                        "T1": { "style": "BadFont", "digest": "not-a-sha1" }
                    }
                }
            }
        }),
        &[(
            "P1",
            json!({
                "_class": "page",
                "do_objectID": "P1",
                "name": "P1",
                "layers": [{
                    "_class": "text",
                    "do_objectID": "T1",
                    "name": "T1",
                    "frame": { "x": 0, "y": 0, "width": 80, "height": 20 },
                    "attributedString": { "_class": "attributedString", "string": "Hi", "attributes": [] }
                }]
            }),
        )],
    );
    let hostile_doc = interop::import_sketch_report(&hostile).unwrap().document;
    hostile_doc.validate().unwrap();
    assert!(
        hostile_doc
            .design_system
            .as_ref()
            .is_none_or(|s| s.font_sources.is_empty()),
        "malformed digest must not be admitted"
    );
}

#[test]
fn issue_7734_fig_sketch_fig_compatibility_report_tokens_stay_valid_and_bounded() {
    // Display P3 + baselineOffset + stackingOrder + unsupported export format (JP2)
    // through FD -> Sketch -> reopen -> FIG relaxed export.
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 43,
        "id": "issue-7734",
        "name": "Issue 7734 Compat Report",
        "colorManagement": {
            "documentSpace": "display-p3",
            "referenceWhiteNits": 203.0,
            "peakLuminanceNits": 1000.0,
            "compositingSpace": "display-p3"
        },
        "pages": [{
            "id": "p1",
            "name": "Page 1",
            "background": "#ffffff",
            "children": ["stack-1"]
        }],
        "nodes": {
            "stack-1": {
                "id": "stack-1",
                "name": "Stack",
                "kind": "frame",
                "width": 200.0,
                "height": 100.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "layout": {
                    "mode": "horizontal",
                    "gap": 8.0,
                    "stackingOrder": "first-on-top"
                },
                "exportSettings": [
                    { "id": "es-webp", "format": "webp", "scale": 2.0, "suffix": "@2x" }
                ],
                "children": ["txt-1"]
            },
            "txt-1": {
                "id": "txt-1",
                "name": "Baseline",
                "kind": "text",
                "width": 120.0,
                "height": 24.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "text": "Hello P3",
                "fontSize": 16.0,
                "textRuns": [{ "start": 0, "end": 8, "baselineOffset": 2.5 }]
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();

    let sketch_bytes = interop::export_sketch(&doc).expect("export_sketch");
    let reopened = interop::import_sketch_report(&sketch_bytes)
        .expect("import_sketch_report")
        .document;
    let (fig_bytes, discarded) = fig::export_fig_relaxed(&reopened, None)
        .expect("FIG relaxed export after Sketch roundtrip must succeed");
    assert!(!fig_bytes.is_empty());
    assert!(
        discarded.contains("discarded-display-p3-compositing-space"),
        "expected Display P3 discarded slug, got {discarded:?}"
    );
    // Every discarded token must match the worker's alphanumeric-hyphen contract.
    for slug in &discarded {
        assert!(
            !slug.is_empty()
                && slug.len() <= 96
                && slug.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                && slug.bytes().next().is_some_and(|b| b.is_ascii_alphanumeric()),
            "invalid discarded token: {slug:?}"
        );
    }
}
