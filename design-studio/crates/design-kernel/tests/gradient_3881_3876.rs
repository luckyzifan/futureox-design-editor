//! Pixel-level CPU/WASM regressions for:
//! - #3881: SVG/software gradient sampling at exact coincident stops takes the
//!   later stop of the equal-offset group (SVG 2 §14.2.4.3).
//! - #3876: imported Sketch angular gradients ignore `from`/`to`, center on
//!   the layer, sweep clockwise from three o'clock and keep angles even on
//!   screen on non-square layers.
//!
//! Every render goes through the Rust kernel `Engine` path shared by CPU and
//! WASM. Negative controls cover non-coincident stops and other gradient kinds.

use futureox_design_kernel::{
    Engine, RenderOptions, interop::import_sketch_source_window, math::Transform,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::f64::consts::TAU;

fn stops(items: &[(f64, &str)]) -> Value {
    Value::Array(
        items
            .iter()
            .map(|(offset, color)| json!({"offset": offset, "color": color}))
            .collect(),
    )
}

fn document(node: Value) -> Value {
    json!({
        "schemaVersion": 16,
        "id": "gradient-doc",
        "name": "gradient pixels",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["n"]}],
        "nodes": {"n": node}
    })
}

fn node(
    width: f64,
    height: f64,
    kind: &str,
    stops: Value,
    opacity: f64,
    transform: Option<Transform>,
) -> Value {
    let mut fill = json!({
        "kind": kind,
        "color": "#000000",
        "opacity": opacity,
        "stops": stops
    });
    if let Some(transform) = transform {
        fill["transform"] = json!(transform.0);
    }
    json!({
        "id": "n",
        "kind": "rectangle",
        "width": width,
        "height": height,
        "fills": [fill]
    })
}

fn render_json(doc: &Value, page_id: &str, width: u32, height: u32, transparent: bool) -> Vec<u8> {
    let mut engine = Engine::new();
    engine.load_document(&doc.to_string()).unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": page_id,
        "width": width,
        "height": height,
        "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
        "transparent": transparent,
        "rasterProfile": "analytic"
    }))
    .unwrap();
    engine.render(&options).unwrap()
}

fn render(
    width: f64,
    height: f64,
    kind: &str,
    stops: Value,
    opacity: f64,
    transform: Option<Transform>,
    transparent: bool,
) -> Vec<u8> {
    let doc = document(node(width, height, kind, stops, opacity, transform));
    render_json(&doc, "p", width as u32, height as u32, transparent)
}

fn pixel(bytes: &[u8], x: usize, y: usize, width: usize) -> [u8; 4] {
    let i = (y * width + x) * 4;
    [bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]
}

fn assert_close(actual: [u8; 4], expected: [u8; 4], max_delta: i32, label: &str) {
    for c in 0..4 {
        let delta = (i32::from(actual[c]) - i32::from(expected[c])).abs();
        assert!(
            delta <= max_delta,
            "{label}: channel {c} actual={actual:?} expected={expected:?} delta={delta}"
        );
    }
}

const BLUE: [u8; 4] = [34, 68, 136, 255];
const ORANGE: [u8; 4] = [238, 153, 17, 255];

fn coincident_blue_orange() -> Value {
    stops(&[
        (0.0, "#224488"),
        (0.5, "#224488"),
        (0.5, "#ee9911"),
        (1.0, "#ee9911"),
    ])
}

fn non_coincident_midpoint() -> Value {
    stops(&[
        (0.0, "#224488"),
        (0.4, "#224488"),
        (0.6, "#ee9911"),
        (1.0, "#ee9911"),
    ])
}

#[test]
fn coincident_gradient_stops_take_later_stop_at_exact_pixel_centers() {
    // Linear 4x1 node with a paint transform placing t=0.5 exactly on the
    // center of pixel x=2: uv.x=2.5/4=0.625, paint.x=2*(uv.x-0.625)+0.5=0.5.
    let linear_transform = Transform([2.0, 0.0, 0.0, 1.0, -0.375, 0.0]);

    let coincident = render(
        4.0,
        1.0,
        "linear",
        coincident_blue_orange(),
        1.0,
        Some(linear_transform),
        true,
    );
    assert_eq!(pixel(&coincident, 0, 0, 4), BLUE, "linear t=0.125");
    assert_eq!(pixel(&coincident, 1, 0, 4), BLUE, "linear t=0.375");
    assert_eq!(
        pixel(&coincident, 2, 0, 4),
        ORANGE,
        "linear exact coincident t=0.5 must use the later stop"
    );
    assert_eq!(pixel(&coincident, 3, 0, 4), ORANGE, "linear t=0.625");

    // Reversing the stop order must still select the later stop at t=0.5.
    let reversed = render(
        4.0,
        1.0,
        "linear",
        stops(&[
            (0.0, "#ee9911"),
            (0.5, "#ee9911"),
            (0.5, "#224488"),
            (1.0, "#224488"),
        ]),
        1.0,
        Some(linear_transform),
        true,
    );
    assert_eq!(
        pixel(&reversed, 2, 0, 4),
        BLUE,
        "the later coincident stop wins regardless of its color"
    );

    // Half-transparent stops preserve the later color and alpha.
    let translucent = render(
        4.0,
        1.0,
        "linear",
        coincident_blue_orange(),
        0.5,
        Some(linear_transform),
        true,
    );
    assert_close(
        pixel(&translucent, 2, 0, 4),
        [238, 153, 17, 128],
        1,
        "translucent exact coincident stop",
    );

    // Negative control: moving the second stop off t=0.5 leaves the exact
    // boundary on the earlier blue segment instead of jumping early.
    let non_coincident = render(
        4.0,
        1.0,
        "linear",
        stops(&[
            (0.0, "#224488"),
            (0.5, "#224488"),
            (0.5001, "#ee9911"),
            (1.0, "#ee9911"),
        ]),
        1.0,
        Some(linear_transform),
        true,
    );
    assert_eq!(
        pixel(&non_coincident, 2, 0, 4),
        BLUE,
        "non-coincident later stop must not apply at t=0.5"
    );
    assert_eq!(pixel(&non_coincident, 3, 0, 4), ORANGE);

    // Negative control: separated stops interpolate at t=0.5.
    let interpolated = render(
        4.0,
        1.0,
        "linear",
        non_coincident_midpoint(),
        1.0,
        Some(linear_transform),
        true,
    );
    assert_close(
        pixel(&interpolated, 2, 0, 4),
        [136, 110, 77, 255],
        2,
        "non-coincident linear interpolation",
    );
}

#[test]
fn coincident_stops_apply_to_every_gradient_kind_and_negative_controls() {
    // Radial/angular/diamond 2x1 nodes put pixel centers at t=0.5 exactly for
    // pixel x=0 (and x=1 for radial/diamond); angular x=1 is t=0.
    let radial = render(
        2.0,
        1.0,
        "radial",
        coincident_blue_orange(),
        1.0,
        None,
        true,
    );
    assert_eq!(
        pixel(&radial, 0, 0, 2),
        ORANGE,
        "radial exact coincident t=0.5"
    );
    assert_eq!(pixel(&radial, 1, 0, 2), ORANGE);

    let angular = render(
        2.0,
        1.0,
        "angular",
        coincident_blue_orange(),
        1.0,
        None,
        true,
    );
    assert_eq!(
        pixel(&angular, 0, 0, 2),
        ORANGE,
        "angular exact coincident t=0.5"
    );
    assert_eq!(pixel(&angular, 1, 0, 2), BLUE, "angular t=0");

    let diamond = render(
        2.0,
        1.0,
        "diamond",
        coincident_blue_orange(),
        1.0,
        None,
        true,
    );
    assert_eq!(
        pixel(&diamond, 0, 0, 2),
        ORANGE,
        "diamond exact coincident t=0.5"
    );
    assert_eq!(pixel(&diamond, 1, 0, 2), ORANGE);

    // Coincident stop groups at offset 0 also take their later stop.
    let zero_group = render(
        2.0,
        1.0,
        "angular",
        stops(&[(0.0, "#224488"), (0.0, "#ee9911"), (1.0, "#ee9911")]),
        1.0,
        None,
        true,
    );
    assert_eq!(
        pixel(&zero_group, 1, 0, 2),
        ORANGE,
        "exact offset-0 group uses its later stop"
    );

    // Negative controls: non-coincident stops at t=0.5 interpolate instead of
    // taking a later step color for radial, angular and diamond.
    for kind in ["radial", "angular", "diamond"] {
        let control = render(2.0, 1.0, kind, non_coincident_midpoint(), 1.0, None, true);
        assert_close(
            pixel(&control, 0, 0, 2),
            [136, 110, 77, 255],
            2,
            &format!("{kind} non-coincident interpolation"),
        );
        assert_ne!(
            pixel(&control, 0, 0, 2),
            ORANGE,
            "{kind} must not take a later step for non-coincident stops"
        );
    }
}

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
                "_class": "page", "do_objectID": "p",
                "layers": [layer]
            }))
            .unwrap(),
        ),
    ])
}

fn sketch_layer(
    width: f64,
    height: f64,
    rotation: f64,
    gradient_type: u32,
    from: &str,
    to: &str,
) -> Value {
    let stops = if gradient_type == 2 {
        // Eight hard 45° sectors with distinct colors. The pixel oracle below
        // classifies sectors from the documented sweep angle, avoiding any
        // dependence on the color-interpolation pipeline.
        let colors = [
            (1., 0., 0.),
            (0., 1., 0.),
            (0., 0., 1.),
            (1., 1., 1.),
            (1., 0., 1.),
            (0., 1., 1.),
            (1., 1., 0.),
            (0., 0., 0.),
        ];
        let mut entries = vec![(0.0, colors[0])];
        for i in 1..8 {
            let position = i as f64 / 8.0;
            entries.push((position, colors[i - 1]));
            entries.push((position, colors[i]));
        }
        entries.push((1.0, colors[7]));
        entries
            .into_iter()
            .map(|(position, (red, green, blue))| {
                json!({
                    "position": position,
                    "color": {"red": red, "green": green, "blue": blue, "alpha": 1}
                })
            })
            .collect()
    } else {
        vec![
            json!({"position": 0, "color": {"red": 0, "green": 0, "blue": 0, "alpha": 1}}),
            json!({"position": 1, "color": {"red": 1, "green": 1, "blue": 1, "alpha": 1}}),
        ]
    };
    json!({
        "_class": "rectangle",
        "do_objectID": "r1",
        "name": "Gradient",
        "rotation": rotation,
        "frame": {"x": 0, "y": 0, "width": width, "height": height},
        "style": {
            "fills": [{
                "isEnabled": true,
                "fillType": 1,
                "color": {"red": 0, "green": 0, "blue": 0, "alpha": 1},
                "gradient": {
                    "gradientType": gradient_type,
                    "from": from,
                    "to": to,
                    "elipseLength": 1,
                    "stops": stops
                }
            }]
        }
    })
}

fn render_sketch(
    width: f64,
    height: f64,
    rotation: f64,
    gradient_type: u32,
    from: &str,
    to: &str,
) -> Vec<u8> {
    let files = sketch_files(sketch_layer(
        width,
        height,
        rotation,
        gradient_type,
        from,
        to,
    ));
    let doc = import_sketch_source_window(&files).unwrap().document;
    let page_id = doc.pages[0].id.clone();
    let doc = serde_json::to_value(&doc).unwrap();
    render_json(&doc, &page_id, width as u32, height as u32, true)
}

const SECTORS: [[u8; 4]; 8] = [
    [255, 0, 0, 255],
    [0, 255, 0, 255],
    [0, 0, 255, 255],
    [255, 255, 255, 255],
    [255, 0, 255, 255],
    [0, 255, 255, 255],
    [255, 255, 0, 255],
    [0, 0, 0, 255],
];

fn assert_sector_oracle(bytes: &[u8], width: u32, height: u32, expected: impl Fn(f64, f64) -> f64) {
    for y in 0..height {
        for x in 0..width {
            let px = pixel(bytes, x as usize, y as usize, width as usize);
            let t = expected(f64::from(x) + 0.5, f64::from(y) + 0.5);
            let scaled = t.clamp(0., 1.) * 8.;
            let base = (scaled.floor() as usize).min(7);
            // Away from an exact sector boundary the hard step has one color.
            // A pixel within binary64 noise of a boundary may land on either
            // adjacent side because the imported paint transform multiplies
            // normalized coordinates.
            let near = (scaled - scaled.round()).abs() < 1e-6;
            let mut matches = vec![base];
            if near {
                matches.push(base.saturating_sub(1).min(7));
            }
            assert!(
                matches.iter().any(|i| {
                    SECTORS[*i]
                        .iter()
                        .zip(px)
                        .all(|(a, b)| (*a).abs_diff(b) <= 1)
                }),
                "pixel {x},{y} t={t} color={px:?} expected sector {base}"
            );
            assert_eq!(px[3], 255, "alpha at {x},{y}");
        }
    }
}

#[test]
fn sketch_angular_gradient_matches_documented_clockwise_pixel_angles() {
    // Reproduction of the easing-gradient-demo card geometry: 320x320 (scaled
    // to 32x32), rotation=90, gradientType=2, diagonal archived ends. Sketch
    // ignores those ends: the sweep centers on the layer and starts at three
    // o'clock in the layer frame, so rotation 90 puts the 0-ray at the top
    // edge and splits left (near 1) from right (near 0) vertically.
    let rotated = render_sketch(32., 32., 90., 2, "{1, 0}", "{0, 1}");
    let center = 16.0;
    assert_sector_oracle(&rotated, 32, 32, |px, py| {
        let dx_device = px - center;
        let dy_device = py - center;
        // Sketch rotation=90 maps local (x,y) -> device (y, 32-x).
        let dx_local = -dy_device;
        let dy_local = dx_device;
        dy_local.atan2(dx_local).rem_euclid(TAU) / TAU
    });
    let top_left = pixel(&rotated, 15, 4, 32);
    let top_right = pixel(&rotated, 16, 4, 32);
    assert_eq!(top_left, SECTORS[7], "left of top split is near t=1");
    assert_eq!(top_right, SECTORS[0], "right of top split is near t=0");

    // Archived from/to anchors are ignored and render bit-identically.
    let alternate = render_sketch(32., 32., 90., 2, "{0.2, 0.8}", "{0.9, 0.1}");
    assert_eq!(
        alternate, rotated,
        "angular gradient must ignore Sketch from/to"
    );

    // Non-square 64x32 layer: pixel angles stay circular in layer pixels, so
    // the sweep cannot collapse into stretched diagonal quadrant tiles.
    let non_square = render_sketch(64., 32., 0., 2, "{1, 0}", "{0, 1}");
    assert_sector_oracle(&non_square, 64, 32, |px, py| {
        let dx = px - 32.0;
        let dy = py - 16.0;
        dy.atan2(dx).rem_euclid(TAU) / TAU
    });
    // At pixel center (48.5,24.5) the true pixel angle is ~27°, red sector;
    // the stretched unit-square angle was ~45.9°, green sector.
    assert_eq!(
        pixel(&non_square, 48, 24, 64),
        SECTORS[0],
        "non-square angular sweep must keep pixel-space angles"
    );
    // The mirrored lower-left pixel stays in the magenta sector.
    assert_eq!(pixel(&non_square, 15, 8, 64), SECTORS[4]);
}

#[test]
fn sketch_linear_and_radial_imports_keep_their_archived_ends() {
    // Negative controls: the angular ignores-ends correction must not change
    // linear or radial Sketch gradient semantics.
    let linear = render_sketch(32., 32., 0., 0, "{0, 0.5}", "{1, 0.5}");
    let left = pixel(&linear, 2, 16, 32)[0];
    let right = pixel(&linear, 29, 16, 32)[0];
    assert!(
        left < right,
        "linear gradient direction changed: left={left} right={right}"
    );

    let radial = render_sketch(32., 32., 0., 1, "{0.5, 0.5}", "{1, 0.5}");
    // Center is dark; the right radius midpoint and corners are progressively
    // brighter because the radial from/to pair is still honored.
    let center_px = pixel(&radial, 16, 16, 32)[0];
    let right_mid = pixel(&radial, 28, 16, 32)[0];
    let corner = pixel(&radial, 31, 31, 32)[0];
    assert!(
        center_px < right_mid && right_mid < corner,
        "radial from/to ordering changed: center={center_px} mid={right_mid} corner={corner}"
    );

    // Imported rectangle fills expose the aspect-only angular transform while
    // linear/radial transforms still derive from their anchors.
    let files = sketch_files(sketch_layer(200., 100., 0., 2, "{0.2, 0.8}", "{0.9, 0.1}"));
    let angular_doc = import_sketch_source_window(&files).unwrap().document;
    let angular_node = angular_doc
        .nodes
        .values()
        .find(|n| n.name == "Gradient")
        .unwrap();
    let transform = angular_node.fills[0].transform.unwrap();
    assert_eq!(
        transform.0,
        [1., 0., 0., 2., 0., -0.5],
        "angular transform only squares layer pixels"
    );

    let files = sketch_files(sketch_layer(200., 100., 0., 0, "{0.2, 0.8}", "{0.9, 0.1}"));
    let linear_doc = import_sketch_source_window(&files).unwrap().document;
    let linear_node = linear_doc
        .nodes
        .values()
        .find(|n| n.name == "Gradient")
        .unwrap();
    assert_ne!(
        linear_node.fills[0].transform,
        Some(transform),
        "linear transform must still depend on archived ends"
    );
}
