use futureox_design_kernel::facet::sample_node;
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::interop::{
    export_fig, export_sketch, import_fig, import_sketch_report, read_zip_public,
};
use futureox_design_kernel::scene::Document;
use futureox_design_kernel::{Engine, RenderOptions, View};
use serde_json::{Value, json};
use std::io::Write;

fn document(kind: &str, corner_radius: f64) -> Document {
    let mut shape = sample_node("shape", kind);
    shape.name = "Shape".into();
    shape.width = 80.;
    shape.height = 80.;
    shape.points = 3;
    shape.inner_radius = 0.4;
    shape.corner_radius = corner_radius;
    shape.fills = vec![
        serde_json::from_value(json!({
            "kind": "solid",
            "color": "#000000",
            "opacity": 1
        }))
        .unwrap(),
    ];
    let mut document: Document = serde_json::from_value(json!({
        "schemaVersion": 7,
        "id": "issue-3791",
        "name": "Sketch parametric corners",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["shape"]}],
        "nodes": {}
    }))
    .unwrap();
    document.nodes.insert(shape.id.clone(), shape);
    document.validate().unwrap();
    document
}

fn render(document: &Document) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(document).unwrap())
        .unwrap();
    engine
        .render(&RenderOptions {
            page_id: document.pages[0].id.clone(),
            width: 80,
            height: 80,
            view: View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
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

fn alpha_difference(before: &[u8], after: &[u8]) -> (usize, u8) {
    let mut changed = 0;
    let mut maximum = 0;
    for (a, b) in before.chunks_exact(4).zip(after.chunks_exact(4)) {
        let delta = a[3].abs_diff(b[3]);
        changed += usize::from(delta != 0);
        maximum = maximum.max(delta);
    }
    (changed, maximum)
}

fn exported_layer(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    let page = files
        .iter()
        .find(|(name, _)| name.starts_with("pages/") && name.ends_with(".json"))
        .unwrap();
    serde_json::from_slice::<Value>(page.1).unwrap()["layers"][0].clone()
}

fn imported_sketch_bindings(document: &Document) -> &Value {
    &document.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"]["shape"]["bindings"]
}

fn rewrite_exported_layer(bytes: &[u8], mut mutate: impl FnMut(&mut Value)) -> Vec<u8> {
    let files = read_zip_public(bytes).unwrap();
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, bytes) in files {
        let bytes = if name.starts_with("pages/") && name.ends_with(".json") {
            let mut page: Value = serde_json::from_slice(&bytes).unwrap();
            mutate(&mut page["layers"][0]);
            serde_json::to_vec(&page).unwrap()
        } else {
            bytes
        };
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn check_uniform_roundtrip(kind: &str) {
    let source = document(kind, 5.);
    let expected = render(&source);
    let archive = export_sketch(&source).unwrap();
    let layer = exported_layer(&archive);
    let points = layer["points"].as_array().unwrap();
    assert_eq!(layer["edited"], false);
    assert_eq!(points.len(), if kind == "star" { 6 } else { 3 });
    assert!(points.iter().all(|point| point["cornerRadius"] == 5.));

    let reopened = import_sketch_report(&archive).unwrap().document;
    let actual = render(&reopened);
    let difference = alpha_difference(&expected, &actual);
    eprintln!(
        "issue-3791 {kind}: alpha changed={} max={}",
        difference.0, difference.1
    );

    let fd: Document = serde_json::from_str(&serde_json::to_string(&source).unwrap()).unwrap();
    assert_eq!(render(&fd), expected, "FD control changed for {kind}");
    let fig = import_fig(&export_fig(&source).unwrap()).unwrap();
    let fig_shape = fig
        .nodes
        .values()
        .find(|node| node.name == "Shape")
        .unwrap();
    assert_eq!(fig_shape.corner_radius, 5.);
    assert_eq!(render(&fig), expected, "FIG control changed for {kind}");

    let shape = &reopened.nodes["shape"];
    assert_eq!(shape.kind, kind);
    assert_eq!(shape.points, 3);
    if kind == "star" {
        assert_eq!(shape.inner_radius, 0.4);
    }
    assert_eq!(shape.corner_radius, 5.);
    assert!(shape.network.is_none());
    assert_eq!(
        actual, expected,
        "{kind} Sketch roundtrip changed {} alpha pixels, maximum {}",
        difference.0, difference.1
    );
}

#[test]
fn issue_3791_polygon_uniform_corner_radius_restores_identity_and_pixels() {
    check_uniform_roundtrip("polygon");
}

#[test]
fn issue_3791_star_uniform_corner_radius_restores_identity_and_pixels() {
    check_uniform_roundtrip("star");
}

#[test]
fn issue_3791_sharp_and_other_sketch_shape_controls_stay_exact() {
    for kind in ["polygon", "star"] {
        let source = document(kind, 0.);
        let reopened = import_sketch_report(&export_sketch(&source).unwrap())
            .unwrap()
            .document;
        assert_eq!(reopened.nodes["shape"].kind, kind);
        assert_eq!(reopened.nodes["shape"].corner_radius, 0.);
        assert_eq!(render(&reopened), render(&source), "sharp {kind} control");
    }

    let rectangle = document("rectangle", 0.);
    let reopened = import_sketch_report(&export_sketch(&rectangle).unwrap())
        .unwrap()
        .document;
    assert_eq!(reopened.nodes["shape"].kind, "rectangle");
    assert_eq!(reopened.nodes["shape"].radii, [0.; 4]);
    assert_eq!(render(&reopened), render(&rectangle));

    let oval = document("ellipse", 0.);
    let reopened = import_sketch_report(&export_sketch(&oval).unwrap())
        .unwrap()
        .document;
    assert_eq!(reopened.nodes["shape"].kind, "ellipse");
    assert_eq!(reopened.nodes["shape"].corner_radius, 0.);
    assert_eq!(render(&reopened), render(&oval));
}

#[test]
fn issue_3791_non_scalar_radii_use_an_explicit_lossy_path() {
    let archive = export_sketch(&document("polygon", 5.)).unwrap();
    let nonuniform = rewrite_exported_layer(&archive, |layer| {
        layer["points"][1]["cornerRadius"] = json!(2.);
    });
    let reopened = import_sketch_report(&nonuniform).unwrap().document;
    let shape = &reopened.nodes["shape"];
    assert_eq!(shape.kind, "vector");
    assert_eq!(shape.corner_radius, 0.);
    let bindings = imported_sketch_bindings(&reopened);
    let radii: Vec<f64> =
        serde_json::from_str(bindings["sketchPointCornerRadii"].as_str().unwrap()).unwrap();
    assert_eq!(radii, [5., 2., 5.]);
    assert!(
        bindings["sketchImportLossy"]
            .as_str()
            .unwrap()
            .contains("parametric-corner-radius-not-scalar")
    );
    let exported = exported_layer(&export_sketch(&reopened).unwrap());
    assert_eq!(exported["_class"], "shapePath");
    let radii: Vec<f64> = exported["points"]
        .as_array()
        .unwrap()
        .iter()
        .map(|point| point["cornerRadius"].as_f64().unwrap())
        .collect();
    assert_eq!(radii, [5., 2., 5.]);

    let invalid = rewrite_exported_layer(&archive, |layer| {
        layer["points"][1]["cornerRadius"] = json!("5");
    });
    let reopened = import_sketch_report(&invalid).unwrap().document;
    let shape = &reopened.nodes["shape"];
    assert_eq!(shape.kind, "vector");
    assert_eq!(shape.corner_radius, 0.);
    assert!(
        imported_sketch_bindings(&reopened)["sketchImportLossy"]
            .as_str()
            .unwrap()
            .contains("parametric-corner-radius-not-scalar")
    );
}
