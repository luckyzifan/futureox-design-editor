//! #6040: Sketch Graphics default to excluding fills from exports while Frames
//! default to including them, and explicit Include fills as content survives
//! Sketch round trips and PNG/PDF export.
use futureox_design_kernel::{
    Engine,
    export::{ExportBounds, RegionRequest},
    fidelity::RasterProfile,
    interop::{export_sketch, import_sketch_report, read_zip_public},
    scene::Document,
};
use serde_json::{Value, json};
use std::io::Write;

fn sketch_zip(document: Value, page: Value) -> Vec<u8> {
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

fn archive(group_behavior: u64, include: Option<bool>) -> Vec<u8> {
    let mut layer = json!({
        "_class": "group", "do_objectID": "LAYER", "name": "Target",
        "groupBehavior": group_behavior, "clippingBehavior": 1,
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 40, "height": 30},
        "style": {
            "_class": "style",
            "fills": [{
                "_class": "fill", "isEnabled": true, "fillType": 0,
                "color": {"_class": "color", "red": 1, "green": 0, "blue": 0, "alpha": 1}
            }]
        },
        "layers": []
    });
    if let Some(include) = include {
        layer["includeBackgroundColorInExport"] = json!(include);
    }
    sketch_zip(
        json!({
            "_class": "document", "do_objectID": "DOC-1", "colorSpace": 1,
            "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage",
                       "_ref": "pages/PAGE-1"}]
        }),
        json!({"_class": "page", "do_objectID": "PAGE-1", "name": "Page 1", "layers": [layer]}),
    )
}

fn exported_page(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    let name = files
        .keys()
        .find(|name| name.starts_with("pages/") && name.ends_with(".json"))
        .unwrap();
    serde_json::from_slice(&files[name]).unwrap()
}

fn corner_pixel(doc: &Document, id: &str) -> [u8; 4] {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    let png = engine
        .render_region_png(&RegionRequest {
            page_id: doc.pages[0].id.clone(),
            bounds: ExportBounds {
                x: 0.,
                y: 0.,
                width: 40.,
                height: 30.,
            },
            scale: 1.,
            node_ids: Some(vec![id.to_owned()]),
            raster_profile: Some(RasterProfile::Analytic),
            color_output: None,
        })
        .unwrap();
    let image = image::load_from_memory(&png).unwrap().into_rgba8();
    let pixel = image.get_pixel(2, 2);
    pixel.0
}

#[test]
fn graphic_defaults_omit_fill_while_frame_defaults_include_and_flags_round_trip() {
    for (behavior, include, kind) in [
        (2, None, "graphic-default"),
        (2, Some(true), "graphic-included"),
        (2, Some(false), "graphic-omitted"),
        (1, None, "frame-default"),
        (1, Some(true), "frame-included"),
        (1, Some(false), "frame-omitted"),
    ] {
        let imported = import_sketch_report(&archive(behavior, include))
            .unwrap()
            .document;
        let id = imported.nodes.keys().next().unwrap().clone();
        let node = &imported.nodes[&id];
        assert_eq!(node.kind, "frame", "{kind}");
        assert_eq!(node.graphic, behavior == 2, "{kind}");
        let included = matches!(
            (behavior, include),
            (1, None | Some(true)) | (2, Some(true))
        );
        let pixel = corner_pixel(&imported, &id);
        if included {
            assert_eq!(pixel, [255, 0, 0, 255], "{kind} must export its fill");
        } else {
            assert_eq!(pixel[3], 0, "{kind} must omit its fill: {pixel:?}");
        }
        let exported = export_sketch(&imported).unwrap();
        let page = exported_page(&exported);
        assert_eq!(
            page["layers"][0]["includeBackgroundColorInExport"].as_bool(),
            Some(included),
            "{kind} must retain includeBackgroundColorInExport"
        );
    }
}
