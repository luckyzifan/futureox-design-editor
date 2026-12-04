//! Figma Desktop paints a Sketch artboard from `hasBackgroundColor` and
//! `backgroundColor`. Official Sketch paints `style.fills`. A clipped frame
//! whose only fill is `#EEF3FA` must keep that fill in both places, stay one
//! editable fill when this editor reads the archive back, and must not gain
//! an `isClosed` flag on an unrelated rectangle.
use futureox_design_kernel::{
    fidelity::RasterProfile, interop, scene::Document, sketch, Engine, RenderOptions, View,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{Cursor, Write};

fn document(fills: Value) -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "orbit",
        "name": "Orbit",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["frame"]}],
        "nodes": {
            "frame": {
                "id": "frame", "kind": "frame", "name": "Render reference",
                "width": 480, "height": 150, "clip": true,
                "fills": fills,
                "children": ["card"]
            },
            "card": {
                "id": "card", "kind": "rectangle", "name": "Card",
                "width": 106, "height": 109,
                "transform": [1, 0, 0, 1, 300, 20],
                "fills": [{"kind": "solid", "color": "#ffffff"}]
            }
        }
    }))
    .unwrap()
}

fn page_bytes(archive: &[u8]) -> (BTreeMap<String, Vec<u8>>, String, Value) {
    let files = interop::read_zip_public(archive).unwrap();
    let name = files
        .keys()
        .find(|name| name.starts_with("pages/"))
        .unwrap()
        .clone();
    let page: Value = serde_json::from_slice(&files[&name]).unwrap();
    (files, name, page)
}

fn write_zip(files: BTreeMap<String, Vec<u8>>) -> Vec<u8> {
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, contents) in files {
        archive
            .start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        archive.write_all(&contents).unwrap();
    }
    archive.finish().unwrap().into_inner()
}

fn frame_layer(page: &Value) -> &Value {
    page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["name"] == "Render reference")
        .unwrap()
}

fn byte(color: &Value, channel: &str) -> u8 {
    (color[channel].as_f64().unwrap() * 255.).round() as u8
}

fn pixel(document: &Document, page: &str, width: u32, height: u32, x: u32, y: u32) -> [u8; 4] {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(document).unwrap())
        .unwrap();
    let rgba = engine
        .render(&RenderOptions {
            page_id: page.into(),
            width,
            height,
            view: View { x: 0., y: 0., zoom: 1. },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap();
    let index = ((y * width + x) * 4) as usize;
    rgba[index..index + 4].try_into().unwrap()
}

fn named<'a>(document: &'a Document, name: &str) -> &'a futureox_design_kernel::scene::Node {
    document.nodes.values().find(|node| node.name == name).unwrap()
}

#[test]
fn clipped_frame_color_is_mirrored_for_figma_without_doubling_the_fill() {
    let doc = document(json!([{"kind": "solid", "color": "#EEF3FA", "opacity": 1}]));
    doc.validate().unwrap();
    assert_eq!(pixel(&doc, "page", 480, 150, 0, 0), [238, 243, 250, 255]);

    let archive = interop::export_sketch(&doc).unwrap();
    let (_, _, page) = page_bytes(&archive);
    let layer = frame_layer(&page);
    assert_eq!(layer["_class"], "artboard");
    assert_eq!(layer["frame"]["width"], 480.);
    assert_eq!(layer["frame"]["height"], 150.);
    assert_eq!(layer["clippingBehavior"], 1);
    assert_eq!(layer["hasBackgroundColor"], true);
    let fill = &layer["style"]["fills"][0];
    assert_eq!(fill["isEnabled"], true);
    assert_eq!(fill["fillType"], 0);
    assert_eq!(byte(&fill["color"], "red"), 238);
    assert_eq!(byte(&fill["color"], "green"), 243);
    assert_eq!(byte(&fill["color"], "blue"), 250);
    assert_eq!(byte(&fill["color"], "alpha"), 255);
    assert_eq!(layer["backgroundColor"], fill["color"]);
    assert_eq!(
        layer["userInfo"]["com.futureox.design-kernel"]["sketchFrameBackgroundMirrored"],
        true
    );
    let card = layer["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|child| child["name"] == "Card")
        .unwrap();
    assert_eq!(card["_class"], "rectangle");
    assert!(card.get("isClosed").is_none(), "rectangle closure is unchanged");

    let reopened = interop::import_sketch_report(&archive).unwrap().document;
    let frame = &reopened.nodes["frame"];
    assert_eq!(frame.kind, "frame");
    assert!(frame.clip);
    assert_eq!((frame.width, frame.height), (480., 150.));
    assert_eq!(frame.fills.len(), 1);
    assert_eq!(frame.fills[0].color.to_ascii_lowercase(), "#eef3fa");
    assert_eq!(frame.fills[0].opacity, 1.);
    assert_eq!(pixel(&reopened, "page", 480, 150, 0, 0), [238, 243, 250, 255]);
    assert_eq!(pixel(&reopened, "page", 480, 150, 8, 8), [238, 243, 250, 255]);

    let native = sketch::Document::from_sketch(&archive).unwrap();
    let page_id = native.pages()[0].root().id().to_string();
    let session = sketch::Session::new(native, "frame-background".into(), 1).unwrap();
    let preview = sketch::preview::display_snapshot(&session, &page_id).unwrap();
    let projected = named(&preview.document, "Render reference");
    assert_eq!(projected.fills.len(), 1);
    assert!(projected.clip);
    assert_eq!((projected.width, projected.height), (480., 150.));
    assert_eq!(
        pixel(&preview.document, &preview.page_id, 480, 150, 0, 0),
        [238, 243, 250, 255]
    );

    let again = interop::export_sketch(&reopened).unwrap();
    let (_, _, second) = page_bytes(&again);
    let layer = frame_layer(&second);
    assert_eq!(layer["hasBackgroundColor"], true);
    assert_eq!(layer["backgroundColor"], layer["style"]["fills"][0]["color"]);
    assert_eq!(layer["style"]["fills"].as_array().unwrap().len(), 1);
    let third = interop::import_sketch_report(&again).unwrap().document;
    assert_eq!(third.nodes["frame"].fills.len(), 1);

    let fig = interop::import_fig(&interop::export_fig(&doc).unwrap()).unwrap();
    let fig_frame = named(&fig, "Render reference");
    assert_eq!(fig_frame.kind, "frame");
    assert!(fig_frame.clip);
    assert_eq!((fig_frame.width, fig_frame.height), (480., 150.));
    assert_eq!(fig_frame.fills.len(), 1);
    assert_eq!(
        pixel(&fig, &fig.pages[0].id, 480, 150, 0, 0),
        [238, 243, 250, 255]
    );
}

#[test]
fn a_changed_background_color_stays_distinct_from_the_style_fill() {
    let archive = interop::export_sketch(&document(json!([
        {"kind": "solid", "color": "#EEF3FA"}
    ]))).unwrap();
    let (mut files, name, mut page) = page_bytes(&archive);
    let layer = page["layers"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|layer| layer["name"] == "Render reference")
        .unwrap();
    layer["backgroundColor"]["red"] = json!(0.);
    layer["backgroundColor"]["green"] = json!(1.);
    layer["backgroundColor"]["blue"] = json!(0.);
    files.insert(name, serde_json::to_vec(&page).unwrap());
    let reopened = interop::import_sketch_report(&write_zip(files)).unwrap().document;
    let fills = &reopened.nodes["frame"].fills;
    assert_eq!(fills.len(), 2, "an edited background is not dropped");
    assert_eq!(fills[0].color.to_ascii_lowercase(), "#00ff00");
    assert_eq!(fills[1].color.to_ascii_lowercase(), "#eef3fa");
}

#[test]
fn frames_without_a_normal_solid_keep_the_disabled_white_background() {
    for fills in [
        json!([]),
        json!([{"kind": "solid", "color": "#EEF3FA", "visible": false}]),
        json!([{"kind": "solid", "color": "#EEF3FA", "blend": "multiply"}]),
        json!([{
            "kind": "linear",
            "color": "#EEF3FA",
            "stops": [{"offset": 0, "color": "#ffffff"}, {"offset": 1, "color": "#EEF3FA"}]
        }]),
    ] {
        let archive = interop::export_sketch(&document(fills)).unwrap();
        let (_, _, page) = page_bytes(&archive);
        let layer = frame_layer(&page);
        assert_eq!(layer["hasBackgroundColor"], false, "{layer}");
        assert_eq!(layer["backgroundColor"]["red"], 1.);
        assert_eq!(layer["backgroundColor"]["alpha"], 0.);
        assert!(layer["userInfo"]["com.futureox.design-kernel"].get("sketchFrameBackgroundMirrored").is_none());
    }
}

#[test]
fn translucent_frame_background_roundtrips_as_one_fill() {
    let doc = document(json!([{"kind": "solid", "color": "#EEF3FA", "opacity": 0.45}]));
    let before = pixel(&doc, "page", 64, 40, 4, 4);
    let archive = interop::export_sketch(&doc).unwrap();
    let (_, _, page) = page_bytes(&archive);
    let layer = frame_layer(&page);
    assert_eq!(layer["hasBackgroundColor"], true);
    assert_eq!(layer["backgroundColor"], layer["style"]["fills"][0]["color"]);
    assert!((layer["backgroundColor"]["alpha"].as_f64().unwrap() - 0.45).abs() < 1e-9);
    let reopened = interop::import_sketch_report(&archive).unwrap().document;
    assert_eq!(reopened.nodes["frame"].fills.len(), 1);
    assert!((reopened.nodes["frame"].fills[0].opacity - 0.45).abs() < 1e-9);
    // The frame is 480×150; sample inside the authored fill, not the child card.
    assert_eq!(pixel(&reopened, "page", 64, 40, 4, 4), before);
}
