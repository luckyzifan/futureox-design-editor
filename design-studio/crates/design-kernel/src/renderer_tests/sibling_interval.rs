use super::*;
use serde_json::json;

fn document(mid_x: f64) -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 2, "id": "stack", "name": "stack",
        "pages": [{"id": "p", "name": "p", "children": ["frame", "other"], "background": "#eeeeee"}],
        "nodes": {
            "frame": {"id": "frame", "kind": "frame", "width": 180, "height": 120, "clip": true,
                "transform": [1, 0, 0, 1, 10, 10],
                "fills": [{"kind": "solid", "color": "#ffffff"}], "children": ["back", "mid", "front"]},
            "back": {"id": "back", "kind": "rectangle", "width": 70, "height": 70,
                "transform": [1, 0, 0, 1, 10, 10], "fills": [{"kind": "solid", "color": "#ff0000"}]},
            "mid": {"id": "mid", "kind": "rectangle", "width": 70, "height": 70,
                "transform": [1, 0, 0, 1, mid_x, 30], "fills": [{"kind": "solid", "color": "#00ff00"}]},
            "front": {"id": "front", "kind": "rectangle", "width": 70, "height": 70,
                "transform": [1, 0, 0, 1, 70, 20], "fills": [{"kind": "solid", "color": "#0000ff"}]},
            "other": {"id": "other", "kind": "rectangle", "width": 20, "height": 20,
                "transform": [1, 0, 0, 1, 200, 140], "fills": [{"kind": "solid", "color": "#ffff00"}]}
        }
    })).unwrap()
}

fn options() -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": "p", "width": 220, "height": 160,
        "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
        "transparent": true, "grid": false, "rasterProfile": "analytic"
    })).unwrap()
}

fn pixel(buf: &[u8], x: u32, y: u32) -> [u8; 4] {
    let i = ((y * 220 + x) * 4) as usize;
    [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
}

fn over(dst: &mut [u8], src: &[u8], clip: Option<(i32, i32, i32, i32)>) {
    for y in 0..160 {
        for x in 0..220 {
            if let Some((left, top, right, bottom)) = clip {
                if x < left || y < top || x >= right || y >= bottom { continue; }
            }
            let i = ((y * 220 + x) * 4) as usize;
            let sa = src[i + 3] as f32 / 255.;
            let da = dst[i + 3] as f32 / 255.;
            let out_a = sa + da * (1. - sa);
            for channel in 0..3 {
                let s = src[i + channel] as f32 / 255.;
                let d = dst[i + channel] as f32 / 255.;
                let mixed = if out_a == 0. { 0. } else { (s * sa + d * da * (1. - sa)) / out_a };
                dst[i + channel] = (mixed * 255.).round() as u8;
            }
            dst[i + 3] = (out_a * 255.).round() as u8;
        }
    }
}

fn slice(engine: &Engine, start: usize, end: usize, paint: bool, clip: bool) -> Vec<u8> {
    engine.snapshot_sibling_interval("p", "frame", start, end, paint, clip).unwrap()
        .render(&options()).unwrap()
}

/// Below and above stay on the gesture-start engine. Only the moving slice
/// comes from the live pose, then the frame clip is applied in the compositor.
fn live_stack(rest: &Engine, moving: &Engine) -> Vec<u8> {
    let below = slice(rest, 0, 1, true, true);
    let moving = slice(moving, 1, 2, false, false);
    let above = slice(rest, 2, 3, false, true);
    // The other page root is its own layer. An interval of the frame must not include it.
    let other = rest.snapshot_render_roots("p", &["other".into()], false).unwrap().render(&options()).unwrap();
    let mut image = vec![0; below.len()];
    over(&mut image, &below, None);
    over(&mut image, &moving, Some((10, 10, 190, 130)));
    over(&mut image, &above, None);
    over(&mut image, &other, None);
    image
}

fn expect_pixels(buf: &[u8], samples: &[(&str, u32, u32, [u8; 4])]) {
    for (name, x, y, expected) in samples {
        assert_eq!(pixel(buf, *x, *y), *expected, "{name}");
    }
}

#[test]
fn dragged_sibling_stays_between_overlapping_layers_and_inside_the_frame() {
    let original = document(40.);
    let mut engine = Engine::new();
    engine.install_document(original.clone()).unwrap();
    let reference = engine.render(&options()).unwrap();
    let stacked = live_stack(&engine, &engine);
    let rest = [
        ("fill", 15, 15, [255, 255, 255, 255]),
        ("back", 30, 50, [255, 0, 0, 255]),
        ("mid between back and front", 55, 55, [0, 255, 0, 255]),
        ("front covers mid", 100, 50, [0, 0, 255, 255]),
        ("outside the frame", 5, 5, [0, 0, 0, 0]),
        ("other root", 205, 145, [255, 255, 0, 255]),
    ];
    expect_pixels(&reference, &rest);
    expect_pixels(&stacked, &rest);
    assert_eq!(engine.render(&options()).unwrap(), reference, "interval snapshots must not change the source");

    // Local x 80 -> world x 90. The green rect still passes under the blue one.
    let shifted = document(80.);
    let mut shifted_engine = Engine::new();
    shifted_engine.install_document(shifted.clone()).unwrap();
    let shifted_reference = shifted_engine.render(&options()).unwrap();
    let shifted_live = live_stack(&engine, &shifted_engine);
    let shifted_samples = [
        ("old mid uncovers the back layer", 55, 55, [255, 0, 0, 255]),
        ("front stays above the moved mid", 120, 60, [0, 0, 255, 255]),
        ("moved mid is above the fill", 155, 60, [0, 255, 0, 255]),
        ("other root does not follow the drag", 205, 145, [255, 255, 0, 255]),
    ];
    expect_pixels(&shifted_reference, &shifted_samples);
    expect_pixels(&shifted_live, &shifted_samples);

    // Local x 140 -> world x 150, and the rect runs past the frame's right edge.
    let overflow = document(140.);
    let mut overflow_engine = Engine::new();
    overflow_engine.install_document(overflow).unwrap();
    let overflow_reference = overflow_engine.render(&options()).unwrap();
    let overflow_live = live_stack(&engine, &overflow_engine);
    let overflow_samples = [
        ("visible part stays inside the frame", 170, 55, [0, 255, 0, 255]),
        ("overflow is clipped to the frame", 200, 55, [0, 0, 0, 0]),
        ("front is unchanged", 100, 50, [0, 0, 255, 255]),
    ];
    expect_pixels(&overflow_reference, &overflow_samples);
    expect_pixels(&overflow_live, &overflow_samples);

    let mut rotated = original;
    rotated.nodes.get_mut("frame").unwrap().transform = Transform([0., 1., -1., 0., 10., 10.]);
    let mut rotated_engine = Engine::new();
    rotated_engine.install_document(rotated).unwrap();
    assert!(rotated_engine.snapshot_sibling_interval("p", "frame", 1, 2, false, false).is_err());
}

#[test]
fn full_frame_opaque_rect_shape_mask_matches_parent_clip_across_sibling_intervals() {
    let mut doc = document(40.);
    doc.schema_version = 9;
    let mask: Node = serde_json::from_value(json!({
        "id": "mask", "kind": "rectangle", "width": 180, "height": 120,
        "mask": true, "maskType": "shape",
        "transform": [1, 0, 0, 1, 0, 0],
        "fills": [{"kind": "solid", "color": "#091423"}]
    })).unwrap();
    doc.nodes.insert("mask".into(), mask);
    doc.nodes.get_mut("frame").unwrap().children = vec!["mask".into(), "back".into(), "mid".into(), "front".into()];

    let mut engine = Engine::new();
    engine.install_document(doc.clone()).unwrap();
    let reference = engine.render(&options()).unwrap();
    let below = slice(&engine, 0, 2, true, true);
    let moving = slice(&engine, 2, 3, false, false);
    let above = slice(&engine, 3, 4, false, true);
    let other = engine.snapshot_render_roots("p", &["other".into()], false).unwrap().render(&options()).unwrap();
    let mut stacked = vec![0; below.len()];
    over(&mut stacked, &below, None);
    over(&mut stacked, &moving, Some((10, 10, 190, 130)));
    over(&mut stacked, &above, None);
    over(&mut stacked, &other, None);
    assert_eq!(stacked, reference, "redundant full-frame shape mask sibling intervals must match exact full render");

    // Isolating the mask itself or shrinking the mask below parent bounds must still fail closed.
    assert!(engine.snapshot_sibling_interval("p", "frame", 0, 1, false, false).is_err());
    let mut partial_mask = doc.clone();
    partial_mask.nodes.get_mut("mask").unwrap().width = 90.;
    let mut partial_engine = Engine::new();
    partial_engine.install_document(partial_mask).unwrap();
    assert!(partial_engine.snapshot_sibling_interval("p", "frame", 2, 3, false, false).is_err());
}

#[test]
fn nested_split_matches_full_reference_across_deep_groups_clips_and_multiple_roots() {
    let make = |moving_x: f64| -> Document {
        serde_json::from_value(json!({
            "schemaVersion": 16, "id": "deep", "name": "deep",
            "pages": [{"id": "p", "name": "p", "children": ["under-root", "artboard", "over-root"], "background": "#eeeeee"}],
            "nodes": {
                "under-root": {"id": "under-root", "kind": "rectangle", "width": 200, "height": 140,
                    "transform": [1, 0, 0, 1, 0, 0], "fills": [{"kind": "solid", "color": "#cccccc"}]},
                "artboard": {"id": "artboard", "kind": "frame", "width": 160, "height": 120, "clip": true,
                    "transform": [1, 0, 0, 1, 20, 15],
                    "fills": [{"kind": "solid", "color": "#ffffff"}], "children": ["ab-back", "grp", "ab-front"]},
                "ab-back": {"id": "ab-back", "kind": "rectangle", "width": 80, "height": 80,
                    "transform": [1, 0, 0, 1, 5, 5], "fills": [{"kind": "solid", "color": "#ff0000"}]},
                "grp": {"id": "grp", "kind": "group", "blend": "pass-through", "width": 120, "height": 100,
                    "transform": [1, 0, 0, 1, 10, 10], "children": ["g-back", "target", "g-front"]},
                "g-back": {"id": "g-back", "kind": "rectangle", "width": 60, "height": 60,
                    "transform": [1, 0, 0, 1, 0, 0], "fills": [{"kind": "solid", "color": "#aa00aa"}]},
                "target": {"id": "target", "kind": "rectangle", "width": 50, "height": 50,
                    "transform": [1, 0, 0, 1, moving_x, 10], "fills": [{"kind": "solid", "color": "#00ff00"}]},
                "g-front": {"id": "g-front", "kind": "rectangle", "width": 40, "height": 60,
                    "transform": [1, 0, 0, 1, 45, 5], "fills": [{"kind": "solid", "color": "#0000ff"}]},
                "ab-front": {"id": "ab-front", "kind": "rectangle", "width": 30, "height": 90,
                    "transform": [1, 0, 0, 1, 110, 10], "fills": [{"kind": "solid", "color": "#ff8800"}]},
                "over-root": {"id": "over-root", "kind": "rectangle", "width": 30, "height": 30,
                    "transform": [1, 0, 0, 1, 160, 20], "fills": [{"kind": "solid", "color": "#00aaaa"}]}
            }
        })).unwrap()
    };
    let base_doc = make(10.);
    let mut base = Engine::new();
    base.install_document(base_doc.clone()).unwrap();
    let below = base.snapshot_nested_split("p", "target", NestedSplitPart::Below, &[]).unwrap().render(&options()).unwrap();
    let above = base.snapshot_nested_split("p", "target", NestedSplitPart::Above, &[]).unwrap().render(&options()).unwrap();
    for moving_x in [10., 50., 130.] {
        let mut moved = Engine::new();
        moved.install_document(make(moving_x)).unwrap();
        let reference = moved.render(&options()).unwrap();
        let moving = moved.snapshot_nested_split("p", "target", NestedSplitPart::Moving, &[]).unwrap().render(&options()).unwrap();
        let mut composed = vec![0u8; below.len()];
        over(&mut composed, &below, None);
        // Artboard world clip is (20, 15, 180, 135)
        over(&mut composed, &moving, Some((20, 15, 180, 135)));
        over(&mut composed, &above, None);
        assert_eq!(composed, reference, "nested split mismatch at moving_x={moving_x}");
    }
    // Disjoint Above backdrop-blur sibling via exclude_above matches full reference bit-exact
    let mut blur_doc = make(10.);
    let blur_sib: crate::scene::Node = serde_json::from_value(json!({
        "id": "ab-blur", "kind": "rectangle", "width": 50, "height": 20,
        "transform": [1, 0, 0, 1, 5, 95],
        "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.4}],
        "effects": [{"kind": "background-blur", "color": "#000000", "radius": 3, "visible": true}]
    })).unwrap();
    blur_doc.nodes.insert("ab-blur".into(), blur_sib);
    blur_doc.nodes.get_mut("artboard").unwrap().children.push("ab-blur".into());
    let mut blur_base = Engine::new();
    blur_base.install_document(blur_doc.clone()).unwrap();
    let excl = vec!["ab-blur".to_owned()];
    let blur_below = blur_base.snapshot_nested_split("p", "target", NestedSplitPart::Below, &excl).unwrap().render(&options()).unwrap();
    let blur_above = blur_base.snapshot_nested_split("p", "target", NestedSplitPart::Above, &excl).unwrap().render(&options()).unwrap();
    let blur_moving = blur_base.snapshot_nested_split("p", "target", NestedSplitPart::Moving, &excl).unwrap().render(&options()).unwrap();
    let blur_ref = blur_base.render(&options()).unwrap();
    let mut blur_comp = vec![0u8; blur_below.len()];
    over(&mut blur_comp, &blur_below, None);
    over(&mut blur_comp, &blur_moving, Some((20, 15, 180, 135)));
    over(&mut blur_comp, &blur_above, None);
    assert_eq!(blur_comp, blur_ref, "nested split with disjoint excludeAbove backdrop blur must match full reference");
    // Invalid excludeAbove (targeting Moving or a Below sibling) must fail closed
    assert!(blur_base.snapshot_nested_split("p", "target", NestedSplitPart::Below, &["target".into()]).is_err());
    assert!(blur_base.snapshot_nested_split("p", "target", NestedSplitPart::Below, &["ab-back".into()]).is_err());
    // Rounded clipping ancestor must fail closed
    let mut rounded = base_doc;
    rounded.nodes.get_mut("artboard").unwrap().radii = [12.; 4];
    let mut rounded_engine = Engine::new();
    rounded_engine.install_document(rounded).unwrap();
    assert!(rounded_engine.snapshot_nested_split("p", "target", NestedSplitPart::Moving, &[]).is_err());
}
