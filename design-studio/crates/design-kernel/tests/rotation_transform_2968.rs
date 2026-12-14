//! #2968: a committed rotation must reach the painted vertices of a frame and
//! its children. This is the kernel-side witness; the mounted Canvas test in
//! `rotation-realtime-chrome-2156.test.tsx` covers the client preview route.
use futureox_design_kernel::{Engine, RenderOptions, editing::DocumentPatch, math::Transform};
use serde_json::{Value, json};

const PAGE: &str = "page";
const WIDTH: u32 = 240;
const HEIGHT: u32 = 220;

fn solid(color: &str) -> Value {
    json!({"kind":"solid","color":color,"opacity":1,"visible":true,"stops":[],"blend":"normal"})
}

fn document(frame_transform: [f64; 6]) -> Value {
    json!({
        "schemaVersion": 1,
        "id": "rotation-2968",
        "name": "rotation 2968",
        "pages": [{"id": PAGE, "name": "Page", "background": "#f5f5f5", "children": ["frame"]}],
        "nodes": {
            "frame": {
                "id": "frame", "kind": "frame", "name": "F", "width": 200, "height": 160,
                "clip": true, "transform": frame_transform, "children": ["tile", "mark"],
                "fills": [], "strokes": [], "effects": [], "radii": [0, 0, 0, 0]
            },
            "tile": {
                "id": "tile", "kind": "rectangle", "width": 160, "height": 120,
                "transform": [1, 0, 0, 1, 20, 20], "fills": [solid("#3459D4")]
            },
            "mark": {
                "id": "mark", "kind": "rectangle", "width": 40, "height": 100,
                "transform": [1, 0, 0, 1, 130, 40], "fills": [solid("#ffffff")]
            }
        }
    })
}

fn options() -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": PAGE, "width": WIDTH, "height": HEIGHT,
        "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
        "transparent": false, "grid": false, "rasterProfile": "analytic"
    }))
    .unwrap()
}

fn render(document: &Value) -> Vec<u8> {
    let mut engine = Engine::new();
    engine.load_document(&document.to_string()).unwrap();
    engine.render_png(&options()).unwrap()
}

/// `center` in world space, the same anchor the client publishes for a gesture.
fn rotate_about(center: [f64; 2], degrees: f64) -> Transform {
    let radians = degrees.to_radians();
    let (sin, cos) = radians.sin_cos();
    Transform([
        cos,
        sin,
        -sin,
        cos,
        center[0] - cos * center[0] + sin * center[1],
        center[1] - sin * center[0] - cos * center[1],
    ])
}

/// Ink bounds excluding the opaque page fill.
fn ink_bounds(png: &[u8]) -> (u32, u32, u32, u32) {
    let image = image::load_from_memory(png).unwrap().into_rgba8();
    let background = [245u8, 245u8, 245u8];
    let (mut left, mut top, mut right, mut bottom) = (u32::MAX, u32::MAX, 0, 0);
    for (x, y, pixel) in image.enumerate_pixels() {
        let delta: u32 = (0..3)
            .map(|channel| pixel[channel].abs_diff(background[channel]) as u32)
            .sum();
        if delta > 24 {
            left = left.min(x);
            top = top.min(y);
            right = right.max(x);
            bottom = bottom.max(y);
        }
    }
    assert!(left != u32::MAX, "rotation fixture painted no ink");
    (left, top, right, bottom)
}

#[test]
fn committed_frame_rotation_paints_children_in_the_incremental_canvas_lane() {
    let upright = document([1., 0., 0., 1., 20., 20.]);
    let frame_world = Transform([1., 0., 0., 1., 20., 20.]);
    let rotated_transform = rotate_about([120., 100.], 35.).concat(frame_world);
    let mut rotated = upright.clone();
    rotated["nodes"]["frame"]["transform"] = json!(rotated_transform.0);

    let upright_png = render(&upright);
    let rotated_png = render(&rotated);
    assert_ne!(
        upright_png, rotated_png,
        "the committed frame rotation changed no pixels"
    );
    let (ul, ut, ur, ub) = ink_bounds(&upright_png);
    let (rl, rt, rr, rb) = ink_bounds(&rotated_png);
    assert_eq!(
        (ul, ut, ur, ub),
        (40, 40, 199, 159),
        "upright child footprint"
    );
    // A 35 degree rotation about the frame centre grows both ink axes. A frame
    // that stayed upright (or only translated) would keep this exact box.
    assert!(
        rl < ul && rt < ut && rr > ur && rb > ub,
        "rotated ink {rl},{rt}..{rr},{rb} vs {ul},{ut}..{ur},{ub}"
    );
    assert!(
        rr - rl > ur - ul + 8 && rb - rt > ub - ut + 8,
        "rotation did not turn the child vertices"
    );

    // The worker's preview/commit lane applies a transform-only patch against
    // an already loaded document. Its pixels must equal a fresh scene of the
    // same committed transform, or a retained tile would show the old pose.
    let mut incremental = Engine::new();
    incremental.load_document(&upright.to_string()).unwrap();
    incremental.render_png(&options()).unwrap();
    let patch: DocumentPatch = serde_json::from_value(json!({
        "nodes": {"frame": rotated["nodes"]["frame"].clone()}, "fields": {}
    }))
    .unwrap();
    let damage = incremental
        .apply_document_patch_with_damage(&patch)
        .unwrap();
    assert!(
        !damage.full,
        "a frame rotation should report a bounded damage"
    );
    let incremental_png = incremental.render_png(&options()).unwrap();
    assert_eq!(
        incremental_png, rotated_png,
        "incremental rotation differs from a fresh committed scene"
    );
}
