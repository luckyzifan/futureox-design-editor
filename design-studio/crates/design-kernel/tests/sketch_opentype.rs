use futureox_design_kernel::interop;
use serde_json::{Value, json};
use std::io::{Cursor, Write};

const FIELD: &str = "/attributes/MSAttributedStringFontAttribute/attributes/featureSettings";
const BASE: &str =
    "/style/textStyle/encodedAttributes/MSAttributedStringFontAttribute/attributes/featureSettings";
fn selector(kind: u16, value: u16) -> Value {
    json!({"CTFeatureTypeIdentifier":kind,"CTFeatureSelectorIdentifier":value})
}

fn layer(first: Value, second: Value) -> Value {
    let attributes = |v: &Value| {
        json!({"MSAttributedStringFontAttribute":{
            "_class":"fontDescriptor","attributes":{"size":20,"name":"Helvetica","featureSettings":v}
        }})
    };
    json!({"_class":"text","do_objectID":"T","name":"Sample","frame":{"x":0,"y":0,"width":128,"height":32},
      "style":{"textStyle":{"encodedAttributes":attributes(&first)}},
      "attributedString":{"_class":"attributedString","string":"A🙂BC","attributes":[
        {"_class":"stringAttribute","location":0,"length":3,"attributes":attributes(&first)},
        {"_class":"stringAttribute","location":3,"length":2,"attributes":attributes(&second)}
      ]}
    })
}

fn read(layer: Value) -> interop::SketchImportReport {
    read_many(vec![layer])
}

fn read_many(layers: Vec<Value>) -> interop::SketchImportReport {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, value) in [
        (
            "meta.json",
            json!({"version":197,"appVersion":"2026.4.1","build":238420}),
        ),
        (
            "document.json",
            json!({"_class":"document","do_objectID":"D","pages":[{"_class":"MSJSONFileReference","_ref":"pages/page"}]}),
        ),
        (
            "pages/page.json",
            json!({"_class":"page","do_objectID":"page","name":"Page","layers":layers}),
        ),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    interop::import_sketch_report(&zip.finish().unwrap().into_inner()).unwrap()
}

fn exported(report: &interop::SketchImportReport) -> Value {
    let files =
        interop::read_zip_public(&interop::export_sketch(&report.document).unwrap()).unwrap();
    let (_, page) = files
        .iter()
        .find(|(key, _)| key.starts_with("pages/"))
        .unwrap();
    serde_json::from_slice::<Value>(page).unwrap()["layers"][0].clone()
}

#[test]
fn whole_layer_native_switches_update_both_font_slots_and_can_be_cleared() {
    let original = json!([selector(35, 2), selector(1, 3), selector(35, 5)]);
    let mut report = read(layer(original.clone(), original));
    let text = report.document.nodes.get_mut("T").unwrap();
    let style = text.text_style.as_mut().unwrap();
    assert_eq!(style.features, ["ss01", "-liga", "-ss02"]);
    style.features = vec!["-ss20".into(), "liga".into()];
    let mut result = exported(&report);
    let changed = json!([selector(35, 41), selector(1, 2)]);
    assert_eq!(result.pointer(BASE), Some(&changed));
    for run in result["attributedString"]["attributes"]
        .as_array_mut()
        .unwrap()
    {
        assert_eq!(run.pointer(FIELD), Some(&changed));
        *run.pointer_mut(FIELD).unwrap() = json!([selector(36, 0)]);
    }
    // An external edit invalidates the old textModel receipt.
    *result.pointer_mut(BASE).unwrap() = json!([selector(36, 0)]);
    let after = read(result);
    let text = after
        .document
        .nodes
        .values()
        .find(|n| n.kind == "text")
        .unwrap();
    assert_eq!(text.text_style.as_ref().unwrap().features, ["calt"]);
    report
        .document
        .nodes
        .get_mut("T")
        .unwrap()
        .text_style
        .as_mut()
        .unwrap()
        .features
        .clear();
    let cleared = exported(&report);
    assert!(cleared.pointer(BASE).is_none());
    assert!(
        cleared["attributedString"]["attributes"][0]
            .pointer(FIELD)
            .is_none()
    );
}

#[test]
fn mixed_or_ambiguous_selectors_remain_only_on_unchanged_ranges() {
    let on = json!([selector(1, 2)]);
    let off = json!([selector(1, 3)]);
    let alias = json!([selector(4, 0)]); // VERT and VRT2 share this identifier.
    for (a, b) in [(on, off), (alias.clone(), alias)] {
        let mut report = read(layer(a.clone(), b.clone()));
        assert!(report.warnings.iter().any(|s| s.contains("OpenType")));
        let node = &report.document.nodes["T"];
        assert!(node.text_style.as_ref().unwrap().features.is_empty());
        let layer = exported(&report);
        assert_eq!(layer.pointer(BASE), Some(&a));
        assert_eq!(
            layer["attributedString"]["attributes"][0].pointer(FIELD),
            Some(&a)
        );
        assert_eq!(
            layer["attributedString"]["attributes"][1].pointer(FIELD),
            Some(&b)
        );
        report.document.nodes.get_mut("T").unwrap().text = "X🙂BC".into();
        let edited = exported(&report);
        assert!(edited.pointer(BASE).is_none());
        assert!(
            edited["attributedString"]["attributes"][0]
                .pointer(FIELD)
                .is_none()
        );
    }
}

#[test]
fn partial_coverage_and_conflicting_descriptors_never_set_global_features() {
    let on = json!([selector(1, 2)]);
    let mut partial = layer(on.clone(), on.clone());
    partial["attributedString"]["attributes"][0]["length"] = json!(1);
    let mut different_style = layer(on.clone(), on);
    *different_style.pointer_mut(BASE).unwrap() = json!([selector(1, 3)]);
    let both = json!([selector(1, 2), selector(1, 3)]);
    let invalid = json!([[1, 2]]);
    for input in [
        partial,
        different_style,
        layer(both.clone(), both),
        layer(invalid.clone(), invalid),
    ] {
        let report = read(input);
        assert!(report.warnings.iter().any(|s| s.contains("OpenType")));
        assert!(
            report.document.nodes["T"]
                .text_style
                .as_ref()
                .unwrap()
                .features
                .is_empty()
        );
    }
}

#[test]
fn an_unknown_selector_does_not_cross_a_postscript_face_change() {
    let alias = json!([selector(4, 0)]);
    let mut report = read(layer(alias.clone(), alias.clone()));
    assert_eq!(exported(&report).pointer(BASE), Some(&alias));
    let system = report.document.design_system.as_mut().unwrap();
    let source = system.sketch_containers["nodeMetadata"]["T"]["bindings"]["sketchSourceFonts"]
        .as_str()
        .unwrap();
    let mut faces: futureox_design_kernel::design_system::FontSource =
        serde_json::from_str(source).unwrap();
    faces.runs.insert("1".into(), "Times-Roman".into());
    system.font_sources.insert("T".into(), faces);
    let changed = exported(&report);
    let run = &changed["attributedString"]["attributes"][1];
    assert_eq!(
        run["attributes"]["MSAttributedStringFontAttribute"]["attributes"]["name"],
        "Times-Roman"
    );
    assert!(run.pointer(FIELD).is_none());
    assert!(changed.pointer(BASE).is_none());
}

#[test]
fn opaque_numeric_receipts_share_one_budget_without_blocking_text_import() {
    let layers = (0..32)
        .map(|i| {
            let values = json!((0..256).map(|s| selector(100 + i, s)).collect::<Vec<_>>());
            let mut item = layer(values.clone(), values);
            item["do_objectID"] = json!(format!("T{i}"));
            item
        })
        .collect();
    let report = read_many(layers);
    assert_eq!(report.document.nodes.len(), 32);
    assert!(report.warnings.iter().any(|w| w.contains("storage limit")));
    let metadata = report
        .document
        .design_system
        .as_ref()
        .unwrap()
        .sketch_containers["nodeMetadata"]
        .as_object()
        .unwrap();
    let mut saved = 0;
    let mut count = 0;
    for n in metadata.values() {
        let b = &n["bindings"];
        assert!(
            !b["sketchSourceStyleFontDescriptor"]
                .as_str()
                .unwrap()
                .contains("featureSettings")
        );
        if let Some(raw) = b["sketchSourceOpenTypeRanges"].as_str() {
            assert!(raw.len() <= 64 * 1024);
            saved += raw.len();
            count += 1;
        }
    }
    assert!(saved <= 1024 * 1024 && count > 0 && count < 32);
}

#[test]
fn issue_2657_sketch_round_trips_native_aat_exclusive_and_slashed_zero_features() {
    // 1. Native CoreText featureSettings (even after stripping Futureox userInfo) round-trip
    // all AAT-representable UI OpenType tags (tnum/pnum/lnum/onum/zero/frac/smcp/c2sc/sups/subs).
    for expected in [
        vec!["tnum", "onum", "zero", "frac", "smcp", "sups", "ss01", "-liga"],
        vec!["pnum", "lnum", "c2sc", "subs", "dlig", "clig", "ss04"],
    ] {
        let mut doc: futureox_design_kernel::scene::Document = serde_json::from_value(json!({
            "schemaVersion": 21, "id": "d", "name": "Sketch OT",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["T"]}],
            "nodes": {"T": {
                "id": "T", "kind": "text", "name": "Sample", "width": 200, "height": 40,
                "text": "01234 fi", "fontSize": 20,
                "textStyle": {
                    "fontId": "default", "weight": 400, "align": "start", "direction": "auto",
                    "lineHeight": 1.2, "letterSpacing": 0, "wrap": false,
                    "features": expected
                }
            }}
        }))
        .unwrap();
        doc.validate().unwrap();
        let exported_zip = interop::export_sketch(&doc).unwrap();
        let files = interop::read_zip_public(&exported_zip).unwrap();
        let (_, page) = files.iter().find(|(k, _)| k.starts_with("pages/")).unwrap();
        let mut exported_layer = serde_json::from_slice::<Value>(page).unwrap()["layers"][0].clone();
        // Strip userInfo to prove native Sketch featureSettings carry all AAT tags.
        exported_layer.as_object_mut().unwrap().remove("userInfo");
        let native_reopened = read(exported_layer);
        let actual = &native_reopened
            .document
            .nodes
            .values()
            .find(|n| n.kind == "text")
            .unwrap()
            .text_style
            .as_ref()
            .unwrap()
            .features;
        for tag in &expected {
            assert!(
                actual.iter().any(|f| f == tag),
                "expected native Sketch featureSettings to round-trip '{tag}', got {actual:?}"
            );
        }

        // 2. Full .sketch round-trip with userInfo intact also preserves -kern and per-run features.
        doc.nodes.get_mut("T").unwrap().text_style.as_mut().unwrap().features.push("-kern".into());
        let full_zip = interop::export_sketch(&doc).unwrap();
        let full_reopened = interop::import_sketch_report(&full_zip).unwrap();
        let full_actual = &full_reopened
            .document
            .nodes
            .values()
            .find(|n| n.kind == "text")
            .unwrap()
            .text_style
            .as_ref()
            .unwrap()
            .features;
        assert!(
            full_actual.iter().any(|f| f == "-kern"),
            "full .sketch round-trip must preserve -kern, got {full_actual:?}"
        );
    }
}
