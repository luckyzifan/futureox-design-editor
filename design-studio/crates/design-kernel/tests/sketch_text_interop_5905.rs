use futureox_design_kernel::{interop, scene::Document};
use serde_json::{Value, json};
use std::io::{Cursor, Write};

fn archive(meta: Value, layer: Value) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, value) in [
        ("meta.json", meta),
        (
            "document.json",
            json!({"_class": "document", "pages": [{"_ref": "pages/p"}]}),
        ),
        (
            "pages/p.json",
            json!({"_class": "page", "do_objectID": "p", "name": "Page", "layers": [layer]}),
        ),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn exported_layer(bytes: &[u8]) -> Value {
    let files = interop::read_zip_public(bytes).unwrap();
    let page = files
        .iter()
        .find(|(name, _)| name.starts_with("pages/"))
        .unwrap()
        .1;
    serde_json::from_slice::<Value>(page).unwrap()["layers"][0].clone()
}

fn text_layer() -> Value {
    json!({
        "_class": "text", "do_objectID": "T", "name": "Text",
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 30},
        "style": {"_class": "style", "fills": []},
        "attributedString": {
            "_class": "attributedString", "string": "14:37:30",
            "attributes": [{
                "_class": "stringAttribute", "location": 0, "length": 8,
                "attributes": {
                    "MSAttributedStringFontAttribute": {
                        "_class": "fontDescriptor",
                        "attributes": {"name": "Helvetica", "size": 14}
                    },
                    "MSAttributedStringColorAttribute": {
                        "_class": "color", "red": 0.5, "green": 0.6, "blue": 0.7, "alpha": 1.0
                    }
                }
            }]
        }
    })
}

#[test]
fn legacy_text_export_writes_sizing_and_ghent_keeps_absent_fields() {
    for (legacy, horizontal, vertical) in [
        (None, 1, 1),
        (Some(0), 1, 1),
        (Some(1), 0, 1),
        (Some(2), 0, 0),
    ] {
        let mut layer = text_layer();
        if let Some(code) = legacy {
            layer["textBehaviour"] = json!(code);
        }
        let doc = interop::import_sketch_report(&archive(
            json!({"version": 144, "appVersion": "93"}),
            layer,
        ))
        .unwrap()
        .document;
        let exported = exported_layer(&interop::export_sketch(&doc).unwrap());
        assert_eq!(
            exported["horizontalSizing"],
            json!(horizontal),
            "legacy {legacy:?}"
        );
        assert_eq!(
            exported["verticalSizing"],
            json!(vertical),
            "legacy {legacy:?}"
        );
    }
    let doc = interop::import_sketch_report(&archive(
        json!({"version": 197, "app": "com.bohemiancoding.sketch3", "appVersion": "2026.4.2"}),
        text_layer(),
    ))
    .unwrap()
    .document;
    let exported = exported_layer(&interop::export_sketch(&doc).unwrap());
    assert!(exported.get("horizontalSizing").is_none());
    assert!(exported.get("verticalSizing").is_none());
}

#[test]
fn new_text_without_sizing_writes_explicit_native_sizing() {
    for (binding, behaviour, horizontal, vertical) in [
        (None, 2, 0, 0),
        (Some("0"), 0, 1, 1),
        (Some("1"), 1, 0, 1),
        (Some("2"), 2, 0, 0),
    ] {
        let mut node = json!({
            "id": "t", "kind": "text", "name": "Text", "width": 120, "height": 30,
            "text": "14:37:30", "fontSize": 14,
            "fills": [{"kind": "solid", "color": "#808080"}]
        });
        if let Some(code) = binding {
            node["bindings"] = json!({concat!("sketch", "TextBehaviour"): code});
        }
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 40, "id": "d", "name": "Doc",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["t"]}],
            "nodes": {"t": node}
        }))
        .unwrap();
        let exported = exported_layer(&interop::export_sketch(&doc).unwrap());
        assert_eq!(exported["textBehaviour"], json!(behaviour), "{binding:?}");
        assert_eq!(
            exported["horizontalSizing"],
            json!(horizontal),
            "{binding:?}"
        );
        assert_eq!(exported["verticalSizing"], json!(vertical), "{binding:?}");
    }
}

fn text_with_fills(fills: Value, run_alpha: f64) -> Value {
    let mut layer = text_layer();
    layer["textBehaviour"] = json!(0);
    layer["style"] = json!({"_class": "style", "fills": fills});
    layer["attributedString"]["attributes"][0]["attributes"]["MSAttributedStringColorAttribute"]
        ["alpha"] = json!(run_alpha);
    layer
}

#[test]
fn solid_text_fills_are_omitted_while_gradient_and_blend_fills_survive() {
    let solid = json!([{
        "_class": "fill", "isEnabled": true, "fillType": 0,
        "color": {"_class": "color", "red": 0.5, "green": 0.6, "blue": 0.7, "alpha": 0.502}
    }]);
    let doc = interop::import_sketch_report(&archive(
        json!({"version": 160}),
        text_with_fills(solid, 0.502),
    ))
    .unwrap()
    .document;
    let exported = exported_layer(&interop::export_sketch(&doc).unwrap());
    assert_eq!(exported["style"]["fills"].as_array().unwrap().len(), 0);
    let color = &exported["attributedString"]["attributes"][0]["attributes"]["MSAttributedStringColorAttribute"];
    assert!((color["alpha"].as_f64().unwrap() - 0.502).abs() < 1e-9);
    assert!((color["red"].as_f64().unwrap() - 0.5).abs() < 1e-9);
    assert!((color["green"].as_f64().unwrap() - 0.6).abs() < 1e-9);
    assert!((color["blue"].as_f64().unwrap() - 0.7).abs() < 1e-9);

    let gradient = json!([{
        "_class": "fill", "isEnabled": true, "fillType": 1,
        "gradient": {
            "_class": "gradient", "gradientType": 0,
            "from": "{0, 0.5}", "to": "{1, 0.5}",
            "stops": [
                {"_class": "gradientStop", "position": 0.0,
                 "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}},
                {"_class": "gradientStop", "position": 1.0,
                 "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}}
            ]
        }
    }]);
    let doc = interop::import_sketch_report(&archive(
        json!({"version": 160}),
        text_with_fills(gradient, 1.0),
    ))
    .unwrap()
    .document;
    let exported = exported_layer(&interop::export_sketch(&doc).unwrap());
    let fills = exported["style"]["fills"].as_array().unwrap();
    assert_eq!(fills.len(), 1);
    assert_eq!(fills[0]["fillType"], 1);

    let blended = json!([{
        "_class": "fill", "isEnabled": true, "fillType": 0,
        "color": {"_class": "color", "red": 0.5, "green": 0.6, "blue": 0.7, "alpha": 1.0},
        "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 2, "opacity": 1.0}
    }]);
    let doc = interop::import_sketch_report(&archive(
        json!({"version": 160}),
        text_with_fills(blended, 1.0),
    ))
    .unwrap()
    .document;
    let exported = exported_layer(&interop::export_sketch(&doc).unwrap());
    let fills = exported["style"]["fills"].as_array().unwrap();
    assert_eq!(fills.len(), 1);
    assert_eq!(fills[0]["contextSettings"]["blendMode"], 2);
}

fn kerning_layer(runs: Value, encoded_kerning: Option<f64>) -> Value {
    let mut layer = text_layer();
    layer["textBehaviour"] = json!(0);
    layer["attributedString"]["string"] = json!("ABCD");
    layer["attributedString"]["attributes"] = runs;
    if let Some(value) = encoded_kerning {
        layer["style"]["textStyle"] = json!({"encodedAttributes": {"kerning": value}});
    }
    layer
}

#[test]
fn explicit_zero_kerning_round_trips_while_absent_kerning_stays_absent() {
    let runs = json!([
        {"_class": "stringAttribute", "location": 0, "length": 2,
         "attributes": {
            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor",
                "attributes": {"name": "Helvetica", "size": 14}},
            "kerning": 0
         }},
        {"_class": "stringAttribute", "location": 2, "length": 2,
         "attributes": {
            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor",
                "attributes": {"name": "Helvetica", "size": 14}}
         }}
    ]);
    let doc =
        interop::import_sketch_report(&archive(json!({"version": 160}), kerning_layer(runs, None)))
            .unwrap()
            .document;
    let exported = exported_layer(&interop::export_sketch(&doc).unwrap());
    let attrs = exported["attributedString"]["attributes"]
        .as_array()
        .unwrap();
    assert_eq!(attrs.len(), 2);
    assert_eq!(attrs[0]["attributes"]["kerning"].as_f64(), Some(0.));
    assert!(attrs[1]["attributes"].get("kerning").is_none());

    let doc = interop::import_sketch_report(&archive(
        json!({"version": 160}),
        kerning_layer(json!([]), Some(0.)),
    ))
    .unwrap()
    .document;
    let exported = exported_layer(&interop::export_sketch(&doc).unwrap());
    let attrs = exported["attributedString"]["attributes"]
        .as_array()
        .unwrap();
    assert_eq!(attrs.len(), 1);
    assert_eq!(attrs[0]["attributes"]["kerning"].as_f64(), Some(0.));

    let runs = json!([{
        "_class": "stringAttribute", "location": 0, "length": 4,
        "attributes": {
            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor",
                "attributes": {"name": "Helvetica", "size": 14}}
        }
    }]);
    let doc =
        interop::import_sketch_report(&archive(json!({"version": 160}), kerning_layer(runs, None)))
            .unwrap()
            .document;
    let exported = exported_layer(&interop::export_sketch(&doc).unwrap());
    let attrs = exported["attributedString"]["attributes"]
        .as_array()
        .unwrap();
    assert!(attrs[0]["attributes"].get("kerning").is_none());
}

#[test]
fn baseline_offset_round_trips_per_run_and_absent_stays_absent() {
    let mut layer = text_layer();
    layer["attributedString"]["string"] = json!("x2x2");
    layer["attributedString"]["attributes"] = json!([
        {"_class": "stringAttribute", "location": 0, "length": 1,
         "attributes": {
            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor",
                "attributes": {"name": "Helvetica", "size": 14}}
         }},
        {"_class": "stringAttribute", "location": 1, "length": 1,
         "attributes": {
            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor",
                "attributes": {"name": "Helvetica", "size": 14}},
            "NSBaselineOffset": 4.5
         }},
        {"_class": "stringAttribute", "location": 2, "length": 1,
         "attributes": {
            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor",
                "attributes": {"name": "Helvetica", "size": 14}},
            "NSBaselineOffset": -2.25
         }},
        {"_class": "stringAttribute", "location": 3, "length": 1,
         "attributes": {
            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor",
                "attributes": {"name": "Helvetica", "size": 14}},
            "NSBaselineOffset": 0
         }}
    ]);
    let doc = interop::import_sketch_report(&archive(json!({"version": 160}), layer))
        .unwrap()
        .document;
    let exported = exported_layer(&interop::export_sketch(&doc).unwrap());
    let attrs = exported["attributedString"]["attributes"]
        .as_array()
        .unwrap();
    assert_eq!(attrs.len(), 4);
    assert!(attrs[0]["attributes"].get("NSBaselineOffset").is_none());
    assert_eq!(attrs[1]["attributes"]["NSBaselineOffset"].as_f64(), Some(4.5));
    assert_eq!(attrs[2]["attributes"]["NSBaselineOffset"].as_f64(), Some(-2.25));
    assert_eq!(attrs[3]["attributes"]["NSBaselineOffset"].as_f64(), Some(0.));

    // Out-of-range values are not admitted into the authored baseline slot.
    let mut invalid = text_layer();
    invalid["attributedString"]["test"] = json!("x");
    invalid["attributedString"]["attributes"][0]["attributes"]["NSBaselineOffset"] = json!(99999);
    let doc = interop::import_sketch_report(&archive(json!({"version": 160}), invalid))
        .unwrap()
        .document;
    let exported = exported_layer(&interop::export_sketch(&doc).unwrap());
    assert!(exported["attributedString"]["attributes"][0]["attributes"]
        .get("NSBaselineOffset")
        .is_none());
}
