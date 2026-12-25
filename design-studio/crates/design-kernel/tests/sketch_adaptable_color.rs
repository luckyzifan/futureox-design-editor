//! P0-4: MSAdaptableColor light/dark adaptive colors + updatableColors fidelity
//! (05-style.md §3, 24-c1-c11-completion.md C9: driven by updatableColors, no
//! standalone resolvedColor). Dual raw values ride bindings (light feeds Paint/text)
//! and restore per slot on export.
use futureox_design_kernel::interop::{export_sketch, import_sketch, read_zip_public};
use serde_json::{Value, json};
use std::io::Write;

fn sketch_zip(document: Value, page: Value) -> Vec<u8> {
    let mut sink = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut sink);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, value) in [
            ("meta.json".to_string(), json!({"appVersion": "99.1"})),
            ("document.json".to_string(), document),
            ("pages/PAGE-1.json".to_string(), page),
        ] {
            zip.start_file(name, options).unwrap();
            zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
        }
        zip.finish().unwrap();
    }
    sink.into_inner()
}

fn document_json(extra: Vec<(&str, Value)>) -> Value {
    let mut doc = json!({
        "_class": "document",
        "do_objectID": "DOC-1",
        "colorSpace": 1,
        "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage",
                   "_ref": "pages/PAGE-1"}]
    });
    for (key, value) in extra {
        doc[key] = value;
    }
    doc
}

fn page_json(layers: Vec<Value>) -> Value {
    json!({"_class": "page", "do_objectID": "PAGE-1", "name": "Page 1", "layers": layers})
}

fn read_page(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    let name = files
        .keys()
        .find(|n| n.starts_with("pages/"))
        .unwrap()
        .clone();
    serde_json::from_slice(&files[&name]).unwrap()
}

fn adaptable_fill_color() -> Value {
    json!({
        "_class": "MSAdaptableColor",
        "swatchID": "SW-UUID-1",
        "light": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0},
        "dark": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 0.8}
    })
}

fn rect_layer_with_adaptable_fill() -> Value {
    json!({
        "_class": "rectangle",
        "do_objectID": "LAYER-1",
        "name": "Adaptive Card",
        "frame": {"_class": "rect", "x": 0.0, "y": 0.0, "width": 100.0, "height": 60.0},
        "updatableColors": [{"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}],
        "style": {
            "_class": "style",
            "updatableColors": [{"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 0.8}],
            "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                       "color": adaptable_fill_color()}],
            "borders": [],
            "shadows": [],
            "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1.0}
        }
    })
}

#[test]
fn adaptable_fill_imports_light_value_and_keeps_raw_dual_values() {
    let bytes = sketch_zip(
        document_json(vec![]),
        page_json(vec![rect_layer_with_adaptable_fill()]),
    );
    let doc = import_sketch(&bytes).unwrap();
    let node = doc.nodes.get("LAYER-1").expect("layer imported");

    // Default appearance (light value) feeds Paint.color.
    assert_eq!(node.fills.len(), 1);
    assert_eq!(node.fills[0].kind, "solid");
    assert_eq!(node.fills[0].color, "#ff0000");
    assert!((node.fills[0].opacity - 1.0).abs() < 1e-9);

    // Raw dual-value color rides bindings with swatchID preserved.
    let raw = node
        .bindings
        .get("sketchAdaptableColor.fill.0")
        .expect("adaptable raw kept");
    let raw: Value = serde_json::from_str(raw).unwrap();
    assert_eq!(raw, adaptable_fill_color());
    assert_eq!(
        raw["dark"]["blue"], 1.0,
        "dark appearance value survives verbatim"
    );
    assert_eq!(
        node.bindings
            .get("sketchSwatchID.fill.0")
            .map(String::as_str),
        Some("SW-UUID-1")
    );

    // Layer and style updatableColors are also preserved verbatim.
    assert!(
        node.bindings
            .contains_key("sketchAdaptableColor.updatableColors")
    );
    assert!(
        node.bindings
            .contains_key("sketchAdaptableColor.styleUpdatableColors")
    );

    // Dark value is not rendered by the kernel; recorded explicitly as lossy.
    let lossy = node
        .bindings
        .get("sketchImportLossy")
        .expect("degradation reported");
    assert!(lossy.contains("adaptable-color"), "{lossy}");
}

#[test]
fn adaptable_fill_round_trips_verbatim() {
    let bytes = sketch_zip(
        document_json(vec![]),
        page_json(vec![rect_layer_with_adaptable_fill()]),
    );
    let doc = import_sketch(&bytes).unwrap();
    let out = export_sketch(&doc).unwrap();
    let page = read_page(&out);
    let layer = &page["layers"][0];

    // Raw adaptive color (including dark value) restores to the fill color slot.
    assert_eq!(layer["style"]["fills"][0]["color"], adaptable_fill_color());
    // Layer and style updatableColors restore verbatim.
    assert_eq!(
        layer["updatableColors"],
        json!([{"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}])
    );
    assert_eq!(
        layer["style"]["updatableColors"],
        json!([{"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 0.8}])
    );
}

#[test]
fn adaptable_text_run_color_imports_and_round_trips() {
    // 0.2/0.4/0.6 maps exactly to #336699.
    let run_color = json!({
        "_class": "MSAdaptableColor",
        "light": {"_class": "color", "red": 0.2, "green": 0.4, "blue": 0.6, "alpha": 1.0},
        "dark": {"_class": "color", "red": 0.9, "green": 0.9, "blue": 0.95, "alpha": 1.0}
    });
    let text_layer = json!({
        "_class": "text",
        "do_objectID": "TEXT-1",
        "name": "Caption",
        "frame": {"_class": "rect", "x": 0.0, "y": 0.0, "width": 200.0, "height": 24.0},
        "attributedString": {
            "_class": "attributedString",
            "string": "Hello",
            "attributes": [{
                "_class": "stringAttribute", "location": 0, "length": 5,
                "attributes": {
                    "MSAttributedStringFontAttribute": {"_class": "fontDescriptor",
                        "attributes": {"name": "HelveticaNeue", "size": 20.0}},
                    "MSAttributedStringColorAttribute": run_color
                }
            }]
        }
    });
    let bytes = sketch_zip(document_json(vec![]), page_json(vec![text_layer]));
    let doc = import_sketch(&bytes).unwrap();
    let node = doc.nodes.get("TEXT-1").expect("text imported");

    // Light value feeds the text color path (run color + first-run default fill).
    assert_eq!(node.text_runs.len(), 1);
    assert_eq!(node.text_runs[0].color.as_deref(), Some("#336699"));
    assert_eq!(node.fills[0].color, "#336699");
    let raw: Value = serde_json::from_str(
        node.bindings
            .get("sketchAdaptableColor.run.0")
            .expect("run color raw kept"),
    )
    .unwrap();
    assert_eq!(raw, run_color);

    let out = export_sketch(&doc).unwrap();
    let page = read_page(&out);
    assert_eq!(
        page["layers"][0]["attributedString"]["attributes"][0]["attributes"]["MSAttributedStringColorAttribute"],
        run_color
    );
}

#[test]
fn shared_style_adaptable_colors_ride_container_fidelity() {
    // Shared styles in document.json layerStyles may also carry adaptive colors
    // and updatableColors; slots are archived by style id in sketch_containers.
    let style_color = adaptable_fill_color();
    let bytes = sketch_zip(
        document_json(vec![(
            "layerStyles",
            json!({"_class": "sharedStyleContainer", "objects": [{
                "do_objectID": "STYLE-1",
                "name": "Brand Fill",
                "style": {
                    "_class": "style",
                    "updatableColors": [{"_class": "color", "red": 1.0, "green": 0.0,
                                         "blue": 0.0, "alpha": 1.0}],
                    "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0,
                               "color": style_color}],
                    "borders": [], "shadows": []
                }
            }]}),
        )]),
        page_json(vec![rect_layer_with_adaptable_fill()]),
    );
    let doc = import_sketch(&bytes).unwrap();
    let system = doc.design_system.as_ref().expect("design system");
    let shared = system.styles.get("STYLE-1").expect("shared style");
    // Light value feeds the shared style's Paint value.
    assert_eq!(shared.value[0]["color"], "#ff0000");
    // Raw adaptive color is archived by style id.
    let fidelity = &system.sketch_containers["sharedStyleFidelity"]["STYLE-1"];
    assert_eq!(fidelity["colors"]["fill.0"], style_color);
    assert_eq!(fidelity["swatchID"]["fill.0"], "SW-UUID-1");
    assert_eq!(
        fidelity["updatableColors"],
        json!([{"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}])
    );

    let out = export_sketch(&doc).unwrap();
    let files = read_zip_public(&out).unwrap();
    let document: Value = serde_json::from_slice(&files["document.json"]).unwrap();
    let style = &document["layerStyles"]["objects"][0]["value"];
    assert_eq!(style["fills"][0]["color"], style_color);
    assert_eq!(
        style["updatableColors"],
        json!([{"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}])
    );
}

#[test]
fn edited_adaptable_fill_is_never_overwritten_by_imported_light_value() {
    let mut doc = import_sketch(&sketch_zip(
        document_json(vec![]),
        page_json(vec![rect_layer_with_adaptable_fill()]),
    ))
    .unwrap();
    doc.nodes.get_mut("LAYER-1").unwrap().fills[0].color = "#00ff00".into();
    let out = export_sketch(&doc).unwrap();
    let reopened = import_sketch(&out).unwrap();
    assert_eq!(reopened.nodes["LAYER-1"].fills[0].color, "#00ff00");
}

#[test]
fn disabled_style_parts_keep_order_visibility_and_blend_on_reopen() {
    let mut layer = rect_layer_with_adaptable_fill();
    layer["style"]["fills"] = json!([
        {"isEnabled":false,"fillType":0,"color":{"red":1,"green":0,"blue":0,"alpha":1},"contextSettings":{"blendMode":16,"opacity":0.3}},
        {"isEnabled":true,"fillType":0,"color":{"red":0,"green":1,"blue":0,"alpha":1},"contextSettings":{"blendMode":17,"opacity":1}}]);
    layer["style"]["borders"] = json!([{ "isEnabled":false,"fillType":0,"thickness":2,"color":{"red":0,"green":0,"blue":1,"alpha":1}}]);
    layer["style"]["shadows"] = json!([{ "isEnabled":false,"blurRadius":3,"color":{"red":0,"green":0,"blue":0,"alpha":0.4}}]);
    let doc = import_sketch(&sketch_zip(document_json(vec![]), page_json(vec![layer]))).unwrap();
    for doc in [&doc, &import_sketch(&export_sketch(&doc).unwrap()).unwrap()] {
        let n = &doc.nodes["LAYER-1"];
        assert_eq!(n.fills.len(), 2);
        assert!(!n.fills[0].visible);
        assert!(n.fills[1].visible);
        assert_eq!(n.fills[0].blend, "plus-darker");
        assert_eq!(n.fills[1].blend, "plus-lighter");
        assert_eq!(n.strokes.len(), 1);
        assert!(!n.strokes[0].visible);
        assert_eq!(n.effects.len(), 1);
        assert!(!n.effects[0].visible);
    }
}
