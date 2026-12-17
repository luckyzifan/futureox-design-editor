//! Regression coverage for the wave-1218 vector/SVG lane.
//!
//! - #3804 Sketch angular gradients measure their sweep in layer pixels, so the
//!   imported paint transform must stay a similarity in pixel space.
//! - #3773 / #3720 stay deferred: they need one Sketch layer per contour.

use futureox_design_kernel::{
    interop::{export_sketch, import_sketch_source_window, read_zip_public},
    math::Point,
    scene::Document,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn sketch_files(layer: Value) -> BTreeMap<String, Vec<u8>> {
    BTreeMap::from([
        ("meta.json".into(), br#"{"version":136}"#.to_vec()),
        (
            "document.json".into(),
            br#"{"colorSpace":1,"pages":[{"_ref":"pages/p"}]}"#.to_vec(),
        ),
        (
            "pages/p.json".into(),
            serde_json::to_vec(&json!({
                "_class": "page", "do_objectID": "p", "layers": [layer]
            }))
            .unwrap(),
        ),
    ])
}

fn angular_layer(width: f64, height: f64, rotation: f64) -> Value {
    json!({
        "_class": "rectangle",
        "do_objectID": "r1",
        "name": "Angular",
        "rotation": rotation,
        "frame": {"x": 0, "y": 0, "width": width, "height": height},
        "style": {
            "fills": [{
                "isEnabled": true,
                "fillType": 1,
                "color": {"red": 0, "green": 0, "blue": 0, "alpha": 1},
                "gradient": {
                    "gradientType": 2,
                    "from": "{1, 0}",
                    "to": "{0, 1}",
                    "elipseLength": 0,
                    "stops": [
                        {"position": 0, "color": {"red": 1, "green": 0, "blue": 1, "alpha": 1}},
                        {"position": 0.25, "color": {"red": 0, "green": 1, "blue": 0, "alpha": 1}},
                        {"position": 0.5, "color": {"red": 0, "green": 0, "blue": 1, "alpha": 1}},
                        {"position": 0.75, "color": {"red": 1, "green": 1, "blue": 0, "alpha": 1}}
                    ]
                }
            }]
        }
    })
}

fn imported_angular(width: f64, height: f64, rotation: f64) -> (Document, Value) {
    let files = sketch_files(angular_layer(width, height, rotation));
    let layer =
        serde_json::from_slice::<Value>(&files["pages/p.json"]).unwrap()["layers"][0].clone();
    (import_sketch_source_window(&files).unwrap().document, layer)
}

/// #3804 / #3876: Sketch angular gradients ignore `from`/`to` and sweep
/// clockwise from three o'clock about the layer center, measured evenly in
/// layer pixels. On a non-square layer the paint transform must map the paint
/// unit circle to a pixel-space similarity (equal-length perpendicular
/// columns), otherwise the color bands shear toward a diagonal.
#[test]
fn sketch_angular_gradient_transform_is_conformal_in_layer_pixels() {
    let (doc, _) = imported_angular(200., 100., 90.);
    let node = doc.nodes.values().find(|n| n.name == "Angular").unwrap();
    assert_eq!(node.fills[0].kind, "angular");
    let t = node.fills[0].transform.expect("angular paint transform");
    let center = t.point(Point::new(0.5, 0.5));
    assert!(
        (center.x - 0.5).abs() < 1e-9 && (center.y - 0.5).abs() < 1e-9,
        "center={center:?}"
    );
    // Paint axes converted to layer pixels: (x,y) normalized times (w,h).
    let u = (t.0[0] * 200., t.0[1] * 100.);
    let v = (t.0[2] * 200., t.0[3] * 100.);
    let u_len = u.0.hypot(u.1);
    let v_len = v.0.hypot(v.1);
    assert!(
        (u_len - v_len).abs() <= 1e-9 * u_len.max(v_len),
        "u={u:?} v={v:?}"
    );
    let dot = u.0 * v.0 + u.1 * v.1;
    assert!(
        dot.abs() <= 1e-9 * u_len * v_len,
        "not perpendicular in pixels: u={u:?} v={v:?} dot={dot}"
    );
    // The zero-angle ray is +x in layer pixels, independent of authored ends.
    assert!(
        u.0 > 0. && u.1.abs() <= 1e-9 * u_len,
        "ray not along layer +x: u={u:?}"
    );

    // A square layer keeps the isotropic mapping (reference control).
    let (square, _) = imported_angular(100., 100., 0.);
    let sq = square.nodes.values().find(|n| n.name == "Angular").unwrap();
    let st = sq.fills[0].transform.expect("square transform");
    assert_eq!(st.0, [1., 0., 0., 1., 0., 0.]);
}

/// #3876: the easing-gradient demo card stores `{1,0}` -> `{0,1}` on a
/// rotation-90 square layer. Sketch still centers the sweep and starts at +x;
/// the layer rotation then makes the seam vertical (local +x maps to page up).
#[test]
fn sketch_angular_gradient_ignores_authored_ends_and_rotates_with_layer() {
    let (doc, _) = imported_angular(320., 320., 90.);
    let node = doc.nodes.values().find(|n| n.name == "Angular").unwrap();
    let t = node.fills[0].transform.expect("angular paint transform");
    let center = t.point(Point::new(0.5, 0.5));
    assert!((center.x - 0.5).abs() < 1e-12 && (center.y - 0.5).abs() < 1e-12);
    // Difference between the +x unit point and center in layer pixels.
    let edge = t.point(Point::new(1.0, 0.5));
    let local = [(edge.x - center.x) * 320., (edge.y - center.y) * 320.];
    let m = node.transform.0;
    let page = [
        m[0] * local[0] + m[2] * local[1],
        m[1] * local[0] + m[3] * local[1],
    ];
    assert!(
        page[0].abs() < 1e-9 && page[1] < -1.,
        "layer rotation must turn the +x sweep ray vertical: {page:?}"
    );
}

#[test]
fn sketch_angular_gradient_export_round_trips_the_ray() {
    let (doc, _) = imported_angular(200., 100., 90.);
    let bytes = export_sketch(&doc).expect("export");
    let files = read_zip_public(&bytes).expect("zip");
    let (_, page) = files
        .iter()
        .find(|(name, _)| name.starts_with("pages/"))
        .unwrap();
    let page: Value = serde_json::from_slice(page).unwrap();
    let layer = &page["layers"][0];
    let gradient = &layer["style"]["fills"][0]["gradient"];
    assert_eq!(gradient["gradientType"], 2);
    assert_eq!(gradient["from"], "{1, 0}");
    assert_eq!(gradient["to"], "{0, 1}");
}
