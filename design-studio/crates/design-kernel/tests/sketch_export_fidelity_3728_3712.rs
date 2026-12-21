//! Sketch export fidelity regressions for #3728 and #3712.
//!
//! - #3728: ordinary canvas-space outer shadows inside a mirrored parent must
//!   be written in the exported layer's local space so Sketch/read-back keeps
//!   the same pixels; native Sketch shadow offsets stay authored.
//! - #3712: exact modern `style.corners.smoothing` is preserved without a
//!   false "quantized" export warning, while real lossy export notes still
//!   propagate through the re-import report.

use futureox_design_kernel::facet::sample_node;
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::interop::{export_sketch, import_sketch_report, read_zip_public};
use futureox_design_kernel::math::Transform;
use futureox_design_kernel::scene::{Document, Effect, Node, Paint};
use futureox_design_kernel::{Engine, RenderOptions, View};
use serde_json::{Value, json};

fn solid(color: &str) -> Paint {
    serde_json::from_value(json!({
        "id": "fill",
        "kind": "solid",
        "color": color,
        "opacity": 1,
        "visible": true,
        "blend": "normal"
    }))
    .unwrap()
}

fn shadow(x: f64, y: f64, sketch_shadow_offset: bool) -> Effect {
    let mut effect: Effect = serde_json::from_value(json!({
        "id": "shadow",
        "kind": "shadow",
        "visible": true,
        "radius": 5.0,
        "x": x,
        "y": y,
        "spread": 0.0,
        "color": "#000000",
        "opacity": 0.6,
        "blend": "normal"
    }))
    .unwrap();
    effect.sketch_shadow_offset = sketch_shadow_offset;
    effect
}

fn document(nodes: Vec<Node>, roots: &[&str], schema_version: u32) -> Document {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": schema_version,
        "id": "sketch-export-fidelity-3728-3712",
        "name": "Sketch export fidelity 3728 3712",
        "pages": [{
            "id": "page",
            "name": "Page",
            "background": "#ffffff",
            "children": roots
        }],
        "nodes": {}
    }))
    .unwrap();
    for node in nodes {
        doc.nodes.insert(node.id.clone(), node);
    }
    doc.validate().expect("source document must validate");
    doc
}

fn mirrored_scene(parent_transform: Transform, shadow_x: f64, native_offset: bool) -> Document {
    let mut board = sample_node("board", "frame");
    board.name = "Board".into();
    board.width = 240.;
    board.height = 180.;
    board.transform = parent_transform;
    board.clip = true;
    board.children = vec!["inner".into()];

    let mut inner = sample_node("inner", "frame");
    inner.name = "Inner".into();
    inner.width = 200.;
    inner.height = 140.;
    inner.transform = Transform([1., 0., 0., 1., 20., 10.]);
    inner.clip = false;
    inner.children = vec!["rect".into()];

    let mut rect = sample_node("rect", "rectangle");
    rect.name = "ShadowedRect".into();
    rect.width = 100.;
    rect.height = 70.;
    rect.transform = Transform([1., 0., 0., 1., 40., 30.]);
    rect.fills = vec![solid("#336699")];
    rect.effects = vec![shadow(shadow_x, 3., native_offset)];

    document(vec![board, inner, rect], &["board"], 16)
}

fn render(doc: &Document, width: u32, height: u32, zoom: f64) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    engine
        .render(&RenderOptions {
            page_id: doc.pages[0].id.clone(),
            width,
            height,
            view: View { x: 0., y: 0., zoom },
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

fn exported_page(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    let page = files
        .iter()
        .find(|(name, _)| name.starts_with("pages/") && name.ends_with(".json"))
        .expect("exported page")
        .1;
    serde_json::from_slice(page).unwrap()
}

fn find_layer<'a>(layers: &'a [Value], name: &str) -> Option<&'a Value> {
    for layer in layers {
        if layer["name"] == name {
            return Some(layer);
        }
        if let Some(children) = layer["layers"].as_array()
            && let Some(found) = find_layer(children, name)
        {
            return Some(found);
        }
    }
    None
}

fn lossy_notes(layer: &Value) -> Vec<String> {
    layer["userInfo"]["com.futureox.design-kernel"]["lossy"]
        .as_array()
        .map(|notes| {
            notes
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn issue_3728_mirrored_parent_transforms_ordinary_shadow_offset_and_roundtrips_pixels() {
    let cases = [
        ("unmirrored control", Transform::default(), 4.0, 4.0),
        (
            "horizontal mirror +x",
            Transform([-1., 0., 0., 1., 240., 0.]),
            4.0,
            -4.0,
        ),
        (
            "horizontal mirror -x",
            Transform([-1., 0., 0., 1., 240., 0.]),
            -4.0,
            4.0,
        ),
        (
            "horizontal mirror zero x",
            Transform([-1., 0., 0., 1., 240., 0.]),
            0.0,
            0.0,
        ),
        (
            "vertical mirror",
            Transform([1., 0., 0., -1., 0., 180.]),
            4.0,
            4.0,
        ),
    ];
    for (label, parent, shadow_x, expected_x) in cases {
        let doc = mirrored_scene(parent, shadow_x, false);
        let bytes = export_sketch(&doc).unwrap();
        let page = exported_page(&bytes);
        let layers = page["layers"].as_array().expect("page layers");
        let rect = find_layer(layers, "ShadowedRect").expect("exported rectangle");
        let shadow = &rect["style"]["shadows"][0];
        assert_eq!(
            shadow["offsetX"].as_f64(),
            Some(expected_x),
            "{label}: exported offsetX must be in local layer space"
        );
        assert_eq!(
            shadow["offsetY"].as_f64(),
            Some(if label == "vertical mirror" {
                -3.0
            } else {
                3.0
            }),
            "{label}: exported offsetY"
        );

        let reopened = import_sketch_report(&bytes).unwrap().document;
        reopened.validate().unwrap();
        let imported = reopened
            .nodes
            .values()
            .find(|node| node.name == "ShadowedRect")
            .expect("re-imported rectangle");
        assert!(imported.effects[0].sketch_shadow_offset, "{label}");
        for (width, height, zoom) in [(240, 180, 1.), (480, 360, 2.)] {
            assert_eq!(
                render(&doc, width, height, zoom),
                render(&reopened, width, height, zoom),
                "{label}: {width}x{height} pixels changed after Sketch round-trip"
            );
        }
    }
}

#[test]
fn issue_3728_native_sketch_shadow_offset_is_preserved_under_a_mirrored_parent() {
    let doc = mirrored_scene(Transform([-1., 0., 0., 1., 240., 0.]), 4., true);
    let bytes = export_sketch(&doc).unwrap();
    let page = exported_page(&bytes);
    let rect = find_layer(page["layers"].as_array().unwrap(), "ShadowedRect").unwrap();
    let shadow = &rect["style"]["shadows"][0];
    assert_eq!(
        shadow["offsetX"].as_f64(),
        Some(4.),
        "native Sketch offset is already layer-space and must stay authored"
    );
    assert_eq!(shadow["offsetY"].as_f64(), Some(3.));

    let reopened = import_sketch_report(&bytes).unwrap().document;
    let imported = reopened
        .nodes
        .values()
        .find(|node| node.name == "ShadowedRect")
        .unwrap();
    let effect = &imported.effects[0];
    assert!(effect.sketch_shadow_offset);
    assert_eq!((effect.x, effect.y), (4., 3.));
    assert_eq!(
        render(&doc, 240, 180, 1.),
        render(&reopened, 240, 180, 1.),
        "native Sketch shadow pixels changed after round-trip"
    );
}

#[test]
fn issue_3712_exact_corner_smoothing_has_no_quantization_warning_and_roundtrips() {
    for radii in [[12.; 4], [0.; 4], [28., 17., 7., 0.]] {
        for smoothing in [0.0, 0.2, 0.6, 1.0] {
            let mut rect = sample_node("rounded", "rectangle");
            rect.name = "Rounded".into();
            rect.width = 81.;
            rect.height = 63.;
            rect.radii = radii;
            rect.smoothing = smoothing;
            rect.fills = vec![solid("#ff0000")];
            let doc = document(vec![rect], &["rounded"], 16);

            let bytes = export_sketch(&doc).unwrap();
            let page = exported_page(&bytes);
            let layer = find_layer(page["layers"].as_array().unwrap(), "Rounded").unwrap();
            let corners = &layer["style"]["corners"];
            if smoothing > 0. {
                assert_eq!(corners["style"], 1, "radii {radii:?} smoothing {smoothing}");
                assert_eq!(
                    corners["smoothing"].as_f64(),
                    Some(smoothing),
                    "modern smoothing field must keep the authored value"
                );
            }
            let notes = lossy_notes(layer);
            assert!(
                !notes
                    .iter()
                    .any(|note| note == "corner-smoothing-quantized-to-sketch-smooth"),
                "radii {radii:?} smoothing {smoothing}: false quantized warning: {notes:?}"
            );

            let report = import_sketch_report(&bytes).unwrap();
            assert!(
                !report
                    .warnings
                    .iter()
                    .any(|warning| warning.contains("corner-smoothing-quantized-to-sketch-smooth")),
                "radii {radii:?} smoothing {smoothing}: report carried false warning: {:?}",
                report.warnings
            );
            let reopened = report
                .document
                .nodes
                .values()
                .find(|node| node.name == "Rounded")
                .unwrap();
            assert_eq!(reopened.smoothing, smoothing);
            assert_eq!(reopened.radii, radii);
            let imported_lossy = reopened
                .bindings
                .get("sketchExportLossy")
                .cloned()
                .unwrap_or_default();
            assert!(!imported_lossy.contains("corner-smoothing-quantized-to-sketch-smooth"));
            if smoothing > 0. {
                assert_eq!(
                    render(&doc, 100, 80, 1.),
                    render(&report.document, 100, 80, 1.),
                    "radii {radii:?} smoothing {smoothing}: pixels changed after round-trip"
                );
            }
        }
    }
}

#[test]
fn issue_3712_real_lossy_export_warning_still_reports_alongside_exact_smoothing() {
    let mut rounded = sample_node("rounded", "rectangle");
    rounded.name = "Rounded".into();
    rounded.width = 81.;
    rounded.height = 63.;
    rounded.radii = [12.; 4];
    rounded.smoothing = 0.2;
    rounded.fills = vec![solid("#ff0000")];

    let mut blurred = sample_node("blurred", "rectangle");
    blurred.name = "TwoBlurs".into();
    blurred.width = 80.;
    blurred.height = 60.;
    blurred.fills = vec![solid("#336699")];
    blurred.effects = vec![
        serde_json::from_value(json!({
            "id": "b1", "kind": "blur", "visible": true,
            "radius": 4.0, "color": "#000000"
        }))
        .unwrap(),
        serde_json::from_value(json!({
            "id": "b2", "kind": "blur", "visible": true,
            "radius": 8.0, "color": "#000000"
        }))
        .unwrap(),
    ];

    // #4826: Sketch 2026.4.2 supports stacked blurs through style.blurs[].
    let doc = document(vec![rounded, blurred], &["rounded", "blurred"], 16);
    let bytes = export_sketch(&doc).unwrap();
    let report = import_sketch_report(&bytes).unwrap();
    assert!(
        !report
            .warnings
            .iter()
            .any(|warning| warning == "Sketch: effect-multiple-blurs-collapsed"),
        "stacked blurs must not collapse: {:?}",
        report.warnings
    );
    assert!(
        !report
            .warnings
            .iter()
            .any(|warning| warning.contains("corner-smoothing-quantized-to-sketch-smooth")),
        "exact smoothing must stay warning-free: {:?}",
        report.warnings
    );
    let page = exported_page(&bytes);
    let layers = page["layers"].as_array().unwrap();
    let notes = lossy_notes(find_layer(layers, "Rounded").unwrap());
    assert!(
        notes.is_empty(),
        "exact smoothing introduced notes: {notes:?}"
    );
    let blur_layer = find_layer(layers, "TwoBlurs").unwrap();
    assert_eq!(blur_layer["style"]["blurs"].as_array().map(Vec::len), Some(2));
    let blur_notes = lossy_notes(blur_layer);
    assert!(
        !blur_notes
            .iter()
            .any(|note| note == "effect-multiple-blurs-collapsed"),
        "stacked blur control must not report collapsed: {blur_notes:?}"
    );
    let reopened = report
        .document
        .nodes
        .values()
        .find(|node| node.name == "TwoBlurs")
        .unwrap();
    assert_eq!(reopened.effects.len(), 2);
}
