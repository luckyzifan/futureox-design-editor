//! Schema 37 admits Sketch "fix position when scrolling" and keeps static
//! render plus Sketch archive export on the same document.
use futureox_design_kernel::{
    fidelity::RasterProfile, interop::{export_sketch, import_sketch_report, read_zip_public},
    scene::Document, Engine, RenderOptions, View,
};
use serde_json::{json, Value};
use std::io::Write;

fn document(version: u32, fixed: Option<bool>) -> Value {
    let mut header = json!({
        "id": "r",
        "kind": "rectangle",
        "name": "Header",
        "width": 80.0,
        "height": 24.0,
        "fills": [{ "kind": "solid", "color": "#2266cc", "opacity": 1.0 }]
    });
    if let Some(pinned) = fixed {
        header["fixedToViewport"] = json!(pinned);
    }
    json!({
        "schemaVersion": version,
        "id": "d",
        "name": "Fixed scroll",
        "pages": [{
            "id": "p",
            "name": "Page",
            "background": "#ffffff",
            "children": ["f"]
        }],
        "nodes": {
            "f": {
                "id": "f",
                "kind": "frame",
                "name": "Board",
                "width": 80.0,
                "height": 120.0,
                "prototypeOverflow": "vertical",
                "children": ["r"]
            },
            "r": header
        }
    })
}

fn parse(value: &Value) -> Document {
    serde_json::from_value(value.clone()).unwrap()
}

fn render(value: &Value) -> Vec<u8> {
    let mut engine = Engine::new();
    engine.load_document(&value.to_string()).unwrap();
    engine
        .render(&RenderOptions {
            page_id: "p".into(),
            width: 80,
            height: 40,
            view: View { x: 0., y: 0., zoom: 1. },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap()
}

fn sketch_archive(layer: Value) -> Vec<u8> {
    let document = json!({"_class": "document", "pages": [{"_ref": "pages/p"}]});
    let page = json!({"_class": "page", "do_objectID": "PAGE", "name": "Page", "layers": [layer]});
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    for (name, value) in [
        ("meta.json", json!({"app": "com.bohemiancoding.sketch3", "version": 136})),
        ("document.json", document),
        ("pages/p.json", page),
    ] {
        zip.start_file(name, options).unwrap();
        zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[test]
fn schema_36_renders_and_schema_37_fixed_position_matches_it() {
    let plain = document(36, None);
    assert!(futureox_design_kernel::validate_document_json(&plain.to_string()).is_ok());
    let baseline = render(&plain);
    let mut png = Engine::new();
    png.load_document(&plain.to_string()).unwrap();
    assert!(png
        .render_png(&RenderOptions {
            page_id: "p".into(),
            width: 80,
            height: 40,
            view: View { x: 0., y: 0., zoom: 1. },
            transparent: false,
            grid: true,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap()
        .starts_with(b"\x89PNG"));

    let rejected = document(36, Some(true));
    let message = futureox_design_kernel::validate_document_json(&rejected.to_string()).unwrap_err();
    assert!(
        message.contains("Fixed scrolling position requires document schema 37"),
        "{message}"
    );
    assert!(!message.contains("Document limits exceeded"), "{message}");
    let mut engine = Engine::new();
    assert!(engine.load_document(&rejected.to_string()).is_err());

    let pinned = document(37, Some(true));
    futureox_design_kernel::validate_document_json(&pinned.to_string()).unwrap();
    assert_eq!(render(&pinned), baseline);
    let explicit_false = document(37, Some(false));
    futureox_design_kernel::validate_document_json(&explicit_false.to_string()).unwrap();
    futureox_design_kernel::validate_document_json(&document(38, Some(true)).to_string()).unwrap();
    let newer = document(u32::MAX, None);
    let message = futureox_design_kernel::validate_document_json(&newer.to_string()).unwrap_err();
    assert!(
        message.contains("Document schema version is newer than this application supports"),
        "{message}"
    );
}

#[test]
fn fixed_position_round_trips_through_native_json_and_sketch_archive() {
    let pinned = document(37, Some(true));
    let encoded = futureox_design_kernel::binfmt::encode_authored_json(&pinned.to_string()).unwrap();
    let reopened: Document = serde_json::from_str(
        &futureox_design_kernel::binfmt::decode_authored_json(&encoded).unwrap(),
    )
    .unwrap();
    assert_eq!(reopened.schema_version, 37);
    assert_eq!(reopened.nodes["r"].fixed_to_viewport, Some(true));
    assert_eq!(reopened.nodes["f"].fixed_to_viewport, None);
    reopened.validate().unwrap();

    let bytes = export_sketch(&parse(&pinned)).unwrap();
    let files = read_zip_public(&bytes).unwrap();
    let archived = files
        .values()
        .filter_map(|file| std::str::from_utf8(file).ok())
        .find(|text| text.contains("isFixedToViewport"))
        .expect("sketch page");
    assert!(archived.contains("\"isFixedToViewport\":true"), "{archived}");
    let imported = import_sketch_report(&bytes).unwrap().document;
    assert!(imported.schema_version >= 37, "{}", imported.schema_version);
    let header = imported
        .nodes
        .values()
        .find(|node| node.name == "Header")
        .expect("header");
    assert_eq!(header.fixed_to_viewport, Some(true));
    imported.validate().unwrap();

    let source = sketch_archive(json!({
        "_class": "rectangle",
        "do_objectID": "HEADER",
        "name": "Pinned",
        "frame": {"_class": "rect", "x": 4.0, "y": 6.0, "width": 40.0, "height": 16.0},
        "isFixedToViewport": true,
        "isVisible": true
    }));
    let native = import_sketch_report(&source).unwrap().document;
    assert!(native.schema_version >= 37, "{}", native.schema_version);
    let layer = native.nodes.values().find(|node| node.name == "Pinned").unwrap();
    assert_eq!(layer.fixed_to_viewport, Some(true));
    native.validate().unwrap();
    let again = export_sketch(&native).unwrap();
    let page = read_zip_public(&again)
        .unwrap()
        .into_iter()
        .find(|(name, _)| name.ends_with(".json"))
        .map(|(_, bytes)| String::from_utf8(bytes).unwrap())
        .unwrap_or_default();
    assert!(
        read_zip_public(&again)
            .unwrap()
            .values()
            .any(|file| std::str::from_utf8(file).is_ok_and(|text| text.contains("\"isFixedToViewport\":true"))),
        "{page}"
    );
}
