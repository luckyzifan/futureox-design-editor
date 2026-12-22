//! Regression coverage for issue #5150: Sketch gradient, tint, color-adjust,
//! dash, swatch-stop and shared-style fidelity.
use futureox_design_kernel::{
    interop::{export_sketch, import_sketch_report, read_zip_public},
    scene::Document,
};
use serde_json::{Value, json};
use std::io::Write;

fn sketch_zip(mut document: Value, page: Value) -> Vec<u8> {
    if document.get("pages").is_none() {
        document["pages"] = json!([
            {"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/PAGE-1"}
        ]);
    }
    let mut sink = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut sink);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, value) in [
            ("meta.json".to_string(), json!({"appVersion": "2026.4"})),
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
    let mut document = json!({
        "_class": "document",
        "do_objectID": "DOC-1",
        "colorSpace": 1,
        "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage",
                   "_ref": "pages/PAGE-1"}]
    });
    for (key, value) in extra {
        document[key] = value;
    }
    document
}

fn page_json(layers: Vec<Value>) -> Value {
    json!({"_class": "page", "do_objectID": "PAGE-1", "name": "Page 1", "layers": layers})
}

fn exported_page(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    let name = files
        .keys()
        .find(|name| name.starts_with("pages/") && name.ends_with(".json"))
        .unwrap()
        .clone();
    serde_json::from_slice(&files[&name]).unwrap()
}

fn exported_document(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    serde_json::from_slice(&files["document.json"]).unwrap()
}

fn point(value: &Value) -> [f64; 2] {
    let text = value.as_str().unwrap();
    let inner = text.strip_prefix('{').unwrap().strip_suffix('}').unwrap();
    let (x, y) = inner.split_once(',').unwrap();
    [x.trim().parse().unwrap(), y.trim().parse().unwrap()]
}

fn doc_with_paint(width: f64, height: f64, paint: Value) -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 42,
        "id": "doc-5150",
        "name": "issue 5150",
        "pages": [{"id": "p1", "name": "Page", "background": "#ffffff", "children": ["n1"]}],
        "nodes": {
            "n1": {
                "id": "n1", "kind": "rectangle", "name": "Shape",
                "width": width, "height": height,
                "transform": [1, 0, 0, 1, 0, 0],
                "fills": [paint]
            }
        }
    }))
    .unwrap()
}

#[test]
fn non_square_linear_gradient_export_uses_pixel_space_angle() {
    let doc = doc_with_paint(
        400.,
        100.,
        json!({
            "kind": "linear", "color": "#ff0000", "angle": 45,
            "stops": [
                {"offset": 0, "color": "#ff0000"},
                {"offset": 1, "color": "#0000ff"}
            ]
        }),
    );
    let page = exported_page(&export_sketch(&doc).unwrap());
    let gradient = &page["layers"][0]["style"]["fills"][0]["gradient"];
    let from = point(&gradient["from"]);
    let to = point(&gradient["to"]);
    let pixel_angle = ((to[1] - from[1]) * 100.)
        .atan2((to[0] - from[0]) * 400.)
        .to_degrees();
    let expected = (45_f64.to_radians().sin() / 100.)
        .atan2(45_f64.to_radians().cos() / 400.)
        .to_degrees();
    assert!(
        (pixel_angle - expected).abs() < 1e-6,
        "pixel angle {pixel_angle} expected {expected}, from={from:?} to={to:?}"
    );
    assert!(
        (pixel_angle - 14.036).abs() > 1.0,
        "UV endpoints would collapse to ~14° on a 400×100 layer"
    );
}

#[test]
fn angular_gradient_rotation_export_shifts_stops_and_roundtrips_visually() {
    let paint = json!({
        "kind": "angular", "color": "#ff0000", "angle": 90,
        "stops": [
            {"offset": 0, "color": "#ff0000"},
            {"offset": 0.5, "color": "#00ff00"},
            {"offset": 1, "color": "#0000ff"}
        ]
    });
    let doc = doc_with_paint(200., 200., paint.clone());
    let bytes = export_sketch(&doc).unwrap();
    let page = exported_page(&bytes);
    let gradient = &page["layers"][0]["style"]["fills"][0]["gradient"];
    assert_eq!(gradient["gradientType"], 2);
    let stops = gradient["stops"].as_array().unwrap();
    let positions: Vec<f64> = stops
        .iter()
        .map(|s| s["position"].as_f64().unwrap())
        .collect();
    assert!(
        positions.iter().any(|p| (p - 0.25).abs() < 1e-9),
        "original 0/1 stops rotate to 0.25: {positions:?}"
    );
    assert!(
        positions.iter().any(|p| (p - 0.75).abs() < 1e-9),
        "original mid stop rotates to 0.75: {positions:?}"
    );
    assert!(
        positions.iter().any(|p| p.abs() < 1e-9) && positions.iter().any(|p| (p - 1.).abs() < 1e-9),
        "cyclic wrap inserts exact boundary stops: {positions:?}"
    );
    assert!(positions.windows(2).all(|pair| pair[0] <= pair[1]));

    let reopened = import_sketch_report(&bytes).unwrap().document;
    let reopened_paint = &reopened.nodes["n1"].fills[0];
    // Reimported stops are angle-zero but preserve the rotated seam and ramp.
    let render = |document: &Document| {
        let mut engine = futureox_design_kernel::Engine::new();
        engine
            .load_document(&serde_json::to_string(document).unwrap())
            .unwrap();
        let options: futureox_design_kernel::RenderOptions = serde_json::from_value(json!({
            "pageId": document.pages[0].id,
            "width": 32, "height": 32,
            "view": {"x": 0, "y": 0, "zoom": 1},
            "transparent": true,
            "rasterProfile": "analytic"
        }))
        .unwrap();
        engine.render(&options).unwrap()
    };
    let expected = render(&doc);
    let actual = render(&reopened);
    for (index, (a, b)) in expected.iter().zip(&actual).enumerate() {
        assert!(
            (i16::from(*a) - i16::from(*b)).abs() <= 3,
            "pixel byte {index} differs: original {a} reopened {b}; stops={:?}",
            reopened_paint
                .stops
                .iter()
                .map(|s| (s.offset, s.color.clone()))
                .collect::<Vec<_>>()
        );
    }
}

#[test]
fn dash_pattern_keeps_zero_length_round_dots_on_import_and_export() {
    for dash in [json!([0, 8]), json!([0, 6, 12, 6])] {
        let layer = json!({
            "_class": "rectangle", "do_objectID": "DOTS", "name": "Dots",
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 40},
            "style": {
                "_class": "style",
                "fills": [],
                "borders": [{
                    "_class": "border", "isEnabled": true, "fillType": 0,
                    "color": {"_class": "color", "red": 0, "green": 0, "blue": 0, "alpha": 1},
                    "thickness": 4, "position": 0
                }],
                "borderOptions": {
                    "_class": "borderOptions", "isEnabled": true,
                    "lineCapStyle": 1, "lineJoinStyle": 1, "dashPattern": dash
                }
            }
        });
        let archive = sketch_zip(document_json(vec![]), page_json(vec![layer]));
        let doc = import_sketch_report(&archive).unwrap().document;
        let stroke = &doc.nodes["DOTS"].strokes[0];
        let expected = dash
            .as_array()
            .unwrap()
            .iter()
            .map(|v| format!("{}", v.as_f64().unwrap()))
            .collect::<Vec<_>>()
            .join(",");
        assert_eq!(stroke.dash, expected);
        assert_eq!(stroke.cap, "round");
        let out = export_sketch(&doc).unwrap();
        let page = exported_page(&out);
        let exported: Vec<f64> = page["layers"][0]["style"]["borderOptions"]["dashPattern"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_f64().unwrap())
            .collect();
        let expected_values: Vec<f64> = dash
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_f64().unwrap())
            .collect();
        assert_eq!(exported, expected_values);
    }
}

#[test]
fn gradient_stop_swatch_bindings_import_bind_and_export_by_live_stop() {
    const SWATCH: &str = "11111111-1111-4111-8111-111111111111";
    let layer = json!({
        "_class": "rectangle", "do_objectID": "GRAD", "name": "Gradient",
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
        "style": {
            "_class": "style",
            "fills": [{
                "_class": "fill", "isEnabled": true, "fillType": 1,
                "gradient": {
                    "_class": "gradient", "gradientType": 0,
                    "from": "{0, 0.5}", "to": "{1, 0.5}", "elipseLength": 0,
                    "stops": [
                        {"_class": "gradientStop", "position": 0,
                         "color": {"_class": "color", "red": 1, "green": 0, "blue": 0, "alpha": 1, "swatchID": SWATCH}},
                        {"_class": "gradientStop", "position": 1,
                         "color": {"_class": "color", "red": 0, "green": 0, "blue": 1, "alpha": 1}}
                    ]
                }
            }],
            "borders": [], "shadows": []
        }
    });
    let swatches = json!({
        "_class": "swatchContainer",
        "objects": [{
            "_class": "swatch", "do_objectID": SWATCH, "name": "Brand/Red",
            "value": {"_class": "color", "red": 1, "green": 0, "blue": 0, "alpha": 1}
        }]
    });
    let archive = sketch_zip(
        document_json(vec![("sharedSwatches", swatches)]),
        page_json(vec![layer]),
    );
    let mut doc = import_sketch_report(&archive).unwrap().document;
    let node = doc.nodes.get_mut("GRAD").unwrap();
    assert_eq!(node.fills[0].stops[0].color, "#ff0000");
    assert_eq!(
        node.bindings
            .get("fills.0.stops.0.color")
            .map(String::as_str),
        Some(SWATCH)
    );

    // Simulate the repaint after flipping the gradient: the binding follows
    // the surviving stop to its new index and exports its swatch there.
    node.fills[0].stops.swap(0, 1);
    let binding = node.bindings.remove("fills.0.stops.0.color").unwrap();
    node.bindings
        .insert("fills.0.stops.1.color".into(), binding);
    let out = export_sketch(&doc).unwrap();
    let page = exported_page(&out);
    let stops = page["layers"][0]["style"]["fills"][0]["gradient"]["stops"]
        .as_array()
        .unwrap();
    assert!(stops[0]["color"].get("swatchID").is_none());
    assert_eq!(stops[1]["color"]["swatchID"], SWATCH);
}

#[test]
fn sketch_color_adjust_precedes_shadows_and_keeps_shadow_color_red() {
    let layer = json!({
        "_class": "rectangle", "do_objectID": "ADJ", "name": "Adjusted",
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 80, "height": 60},
        "style": {
            "_class": "style",
            "fills": [{
                "_class": "fill", "isEnabled": true, "fillType": 0,
                "color": {"_class": "color", "red": 1, "green": 1, "blue": 1, "alpha": 1}
            }],
            "borders": [],
            "shadows": [{
                "_class": "shadow", "isEnabled": true, "isInnerShadow": false,
                "blurRadius": 0, "offsetX": 10, "offsetY": 0, "spread": 0,
                "color": {"_class": "color", "red": 1, "green": 0, "blue": 0, "alpha": 1}
            }],
            "colorControls": {
                "_class": "colorControls", "isEnabled": true,
                "brightness": 0, "contrast": 1, "saturation": 0, "hue": 0
            }
        }
    });
    let archive = sketch_zip(document_json(vec![]), page_json(vec![layer]));
    let doc = import_sketch_report(&archive).unwrap().document;
    let effects = &doc.nodes["ADJ"].effects;
    let color_index = effects
        .iter()
        .position(|e| e.kind == "color-controls")
        .unwrap();
    let shadow_index = effects.iter().position(|e| e.kind == "shadow").unwrap();
    assert!(
        color_index < shadow_index,
        "color adjust must run before shadow"
    );
    let shadow = &effects[shadow_index];
    assert_eq!(shadow.color, "#ff0000");

    let mut engine = futureox_design_kernel::Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let options: futureox_design_kernel::RenderOptions = serde_json::from_value(json!({
        "pageId": doc.pages[0].id,
        "width": 100, "height": 60,
        "view": {"x": 0, "y": 0, "zoom": 1},
        "transparent": true,
        "rasterProfile": "analytic"
    }))
    .unwrap();
    let rgba = engine.render(&options).unwrap();
    // Shadow extends 10px to the right onto transparent pixels; it must stay red.
    let index = (30 * 100 + 85) * 4;
    assert!(
        rgba[index] > 200 && rgba[index + 1] < 30 && rgba[index + 2] < 30,
        "shadow pixel {:?}",
        &rgba[index..index + 4]
    );
}

#[test]
fn shared_style_fade_markers_and_inline_inner_shadow_fidelity_roundtrip() {
    const SW_OUTER: &str = "22222222-2222-4222-8222-222222222222";
    const SW_INNER: &str = "33333333-3333-4333-8333-333333333333";
    let outer_color = json!({
        "_class": "MSAdaptableColor", "swatchID": SW_OUTER,
        "light": {"_class": "color", "red": 1, "green": 0, "blue": 0, "alpha": 1},
        "dark": {"_class": "color", "red": 0.5, "green": 0, "blue": 0, "alpha": 1}
    });
    let inner_color = json!({
        "_class": "MSAdaptableColor", "swatchID": SW_INNER,
        "light": {"_class": "color", "red": 0, "green": 0, "blue": 1, "alpha": 1},
        "dark": {"_class": "color", "red": 0, "green": 0, "blue": 0.5, "alpha": 1}
    });
    let fade_gradient = json!({
        "_class": "gradient", "gradientType": 0, "colorInterpolation": 0, "elipseLength": 0,
        "from": "{0, 0.5}", "to": "{1, 0.5}",
        "stops": [
            {"_class": "gradientStop", "position": 0,
             "color": {"_class": "color", "red": 1, "green": 1, "blue": 1, "alpha": 1}},
            {"_class": "gradientStop", "position": 1,
             "color": {"_class": "color", "red": 1, "green": 1, "blue": 1, "alpha": 0}}
        ]
    });
    let style_object = json!({
        "_class": "style",
        "fills": [],
        "borders": [{
            "_class": "border", "isEnabled": true, "fillType": 0, "thickness": 2, "position": 0,
            "color": {"_class": "color", "red": 0, "green": 0, "blue": 0, "alpha": 1}
        }],
        "shadows": [
            {"_class": "shadow", "isEnabled": true, "isInnerShadow": false,
             "blurRadius": 4, "offsetX": 2, "offsetY": 2, "spread": 0, "color": outer_color},
            {"_class": "shadow", "isEnabled": true, "isInnerShadow": true,
             "blurRadius": 6, "offsetX": 1, "offsetY": 1, "spread": 0, "color": inner_color}
        ],
        "innerShadows": [],
        "startMarkerType": 1,
        "endMarkerType": 2,
        "borderOptions": {
            "_class": "borderOptions", "isEnabled": true, "lineCapStyle": 0,
            "lineJoinStyle": 0, "dashPattern": [], "startMarkerType": 1, "endMarkerType": 2
        },
        "contextSettings": {
            "_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1,
            "isProgressive": true, "gradient": fade_gradient
        }
    });
    let swatches = json!({
        "_class": "swatchContainer",
        "objects": [
            {"_class": "swatch", "do_objectID": SW_OUTER, "name": "Shadow/Outer",
             "value": {"_class": "color", "red": 1, "green": 0, "blue": 0, "alpha": 1}},
            {"_class": "swatch", "do_objectID": SW_INNER, "name": "Shadow/Inner",
             "value": {"_class": "color", "red": 0, "green": 0, "blue": 1, "alpha": 1}}
        ]
    });
    let archive = sketch_zip(
        document_json(vec![
            ("sharedSwatches", swatches),
            (
                "layerStyles",
                json!({
                    "_class": "sharedStyleContainer",
                    "objects": [{
                        "do_objectID": "STYLE-1", "name": "Faded Style", "style": style_object
                    }]
                }),
            ),
        ]),
        page_json(vec![]),
    );
    let doc = import_sketch_report(&archive).unwrap().document;
    let system = doc.design_system.as_ref().expect("design system");
    let fades = system.sketch_containers.get("sharedStyleFades").unwrap();
    assert_eq!(fades["STYLE-1"]["enabled"], true);
    assert_eq!(fades["STYLE-1"]["stops"][1]["alpha"], 0.0);
    let fidelity = &system.sketch_containers["sharedStyleFidelity"]["STYLE-1"];
    assert!(fidelity.get("sketchSourceFade").is_none());

    let out = export_sketch(&doc).unwrap();
    let document = exported_document(&out);
    let value = &document["layerStyles"]["objects"][0]["value"];
    assert_eq!(value["startMarkerType"], 1);
    assert_eq!(value["endMarkerType"], 2);
    assert_eq!(value["contextSettings"]["isProgressive"], true);
    assert_eq!(
        value["contextSettings"]["gradient"]["stops"][1]["color"]["alpha"],
        0.0
    );
    let shadows = value["shadows"].as_array().unwrap();
    assert_eq!(shadows.len(), 2);
    assert_eq!(shadows[0]["isInnerShadow"], false);
    assert_eq!(shadows[0]["color"]["_class"], "MSAdaptableColor");
    assert_eq!(shadows[0]["color"]["swatchID"], SW_OUTER);
    assert_eq!(shadows[1]["isInnerShadow"], true);
    assert_eq!(shadows[1]["color"]["_class"], "MSAdaptableColor");
    assert_eq!(shadows[1]["color"]["swatchID"], SW_INNER);
    let inner = &value["innerShadows"][0];
    assert_eq!(inner["color"]["_class"], "MSAdaptableColor");
    assert_eq!(inner["color"]["swatchID"], SW_INNER);
}
