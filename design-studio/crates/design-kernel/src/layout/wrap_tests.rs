use super::*;
use crate::facet::sample_node;
use std::collections::BTreeMap;

fn wrap_doc(frame_w: f64, gap: f64, line_gap: f64, wrap: bool, justify: Align) -> Document {
    let mut doc = Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        schema_version: 1,
        color_management: None,
        raster_profile: None,
        id: "d".into(),
        name: "d".into(),
        pages: Vec::new(),
        nodes: Default::default(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    };
    let mut frame = sample_node("f", "frame");
    frame.width = frame_w;
    frame.height = 400.;
    frame.layout = Some(Box::new(Layout {
        mode: Flow::Horizontal,
        gap,
        line_gap,
        wrap,
        justify,
        padding: [0.; 4],
        ..Default::default()
    }));
    for (i, w) in [100., 100., 100.].iter().enumerate() {
        let mut c = sample_node(&format!("c{i}"), "rectangle");
        c.width = *w;
        c.height = 50.;
        frame.children.push(format!("c{i}"));
        doc.nodes.insert(format!("c{i}"), c);
    }
    doc.nodes.insert("f".into(), frame);
    doc.pages.push(crate::scene::Page {
        guides: vec![],
        id: "p".into(),
        name: "P".into(),
        children: vec!["f".into()],
        background: "#ffffff".into(),
        variable_modes: Default::default(),
    });
    doc
}

fn place_of(doc: &Document, id: &str) -> (f64, f64) {
    // Placed origin lives in the transform's translation column.
    let m = metrics(&doc.nodes[id], [0.; 4]);
    (
        doc.nodes[id].transform.0[4] + m[0],
        doc.nodes[id].transform.0[5] + m[1],
    )
}

#[test]
fn signed_flex_alignment_positions_the_whole_track_block_and_fixed_overflow() {
    let mut wrapped = wrap_doc(250., 10., 8., true, Align::UnsafeCenter);
    let frame = wrapped.nodes.get_mut("f").unwrap();
    frame.height = 200.;
    frame.layout.as_mut().unwrap().align = Align::UnsafeCenter;
    let layout = frame.layout.clone().unwrap();
    flex::<crate::font::Fonts>(&mut wrapped, "f", &layout, None).unwrap();
    // Two 50-high lines with an 8-unit gap leave 92 units to distribute.
    assert_eq!(place_of(&wrapped, "c0"), (20., 46.));
    assert_eq!(place_of(&wrapped, "c2"), (75., 104.));
    assert_eq!(
        distribution(Align::UnsafeCenter, -100., 3, 4., 10.),
        (-50., 4.)
    );
    assert_eq!(
        distribution(Align::UnsafeEnd, -100., 3, 4., 10.),
        (-100., 4.)
    );
}
#[test]
fn greedy_break_moves_third_child_to_second_line() {
    // capacity 250: c1(100)+gap+c2(100)=210 fits; c3 needs +110 → line 2.
    let mut doc = wrap_doc(250., 10., 20., true, Align::Start);
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let (x0, y0) = place_of(&doc, "c0");
    let (x1, y1) = place_of(&doc, "c1");
    let (x2, y2) = place_of(&doc, "c2");
    assert!(
        (x0 - 0.).abs() < 1e-9 && (x1 - 110.).abs() < 1e-9,
        "line1 {x0},{x1}"
    );
    assert!((y0 - y1).abs() < 1e-9, "same line");
    assert!(
        (x2 - 0.).abs() < 1e-9 && (y2 - 50. + 20.).abs() > -1.,
        "line2 resets x"
    );
    assert!(
        (y2 - 70.).abs() < 1e-9,
        "y2 {y2} = line height 50 + line_gap 20"
    );
}

#[test]
fn no_wrap_keeps_single_line_overflowing() {
    let mut doc = wrap_doc(150., 10., 20., false, Align::Start);
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let (_, y0) = place_of(&doc, "c0");
    let (_, y2) = place_of(&doc, "c2");
    assert!((y0 - y2).abs() < 1e-9, "no wrap: all children on one line");
}

#[test]
fn oversized_child_takes_its_own_line() {
    // A child wider than capacity still lands on a (single-child) line;
    // the next child starts a fresh line instead of joining it.
    let mut doc = wrap_doc(120., 10., 5., true, Align::Start);
    // widen c1 past capacity
    doc.nodes.get_mut("c1").unwrap().width = 300.;
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let (_, y0) = place_of(&doc, "c0");
    let (_, y1) = place_of(&doc, "c1");
    let (_, y2) = place_of(&doc, "c2");
    assert!(
        y1 > y0,
        "oversized c1 drops to its own line (y0 {y0} y1 {y1})"
    );
    assert!(y2 > y1, "c2 wraps below the oversized line");
}

#[test]
fn per_line_justify_space_between() {
    // Each wrapped line justifies independently within the capacity.
    let mut doc = wrap_doc(250., 10., 20., true, Align::SpaceBetween);
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let (x0, _) = place_of(&doc, "c0");
    let (x1, _) = place_of(&doc, "c1");
    // line 1 free = 250-210 = 40 → gap grows by 40 → x1 = 100+50 = 150
    assert!((x0 - 0.).abs() < 1e-9, "x0 {x0}");
    assert!((x1 - 150.).abs() < 1e-9, "x1 {x1}");
}

#[test]
fn line_gap_separates_lines_with_default_heights() {
    let mut doc = wrap_doc(250., 0., 33., true, Align::Start);
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let (_, y0) = place_of(&doc, "c0");
    let (_, y2) = place_of(&doc, "c2");
    assert!((y2 - y0 - 50. - 33.).abs() < 1e-9, "y2 {y2} y0 {y0}");
}

#[test]
fn wrap_break_epsilon_boundary() {
    let mut stays = wrap_doc(100., 0., 0., true, Align::Start);
    // 60 + 40.00000005 = 100.00000005 ≤ capacity + 1e-7: stays.
    stays.nodes.get_mut("c0").unwrap().width = 60.;
    stays.nodes.get_mut("c1").unwrap().width = 40. + 5e-8;
    resolve(&mut stays, &crate::font::Fonts::default()).unwrap();
    let (_, y0) = place_of(&stays, "c0");
    let (_, y1) = place_of(&stays, "c1");
    assert!(
        (y0 - y1).abs() < 1e-9,
        "5e-8 overflow stays within the 1e-7 epsilon (y0 {y0} y1 {y1})"
    );
    let mut wraps = wrap_doc(100., 0., 0., true, Align::Start);
    // 60 + 40.0000005 = 100.0000005 > capacity + 1e-7: wraps.
    wraps.nodes.get_mut("c0").unwrap().width = 60.;
    wraps.nodes.get_mut("c1").unwrap().width = 40. + 5e-7;
    resolve(&mut wraps, &crate::font::Fonts::default()).unwrap();
    let (_, y0) = place_of(&wraps, "c0");
    let (_, y1) = place_of(&wraps, "c1");
    assert!(y1 > y0, "5e-7 overflow exceeds the epsilon and wraps");
}

/// Capacity clamps at zero: every child takes its own line and all
/// placements stay finite — the candidate search never fails.
#[test]
fn near_zero_capacity_still_places_every_child() {
    let mut doc = wrap_doc(1e-8, 0., 0., true, Align::Start);
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let mut last_y = f64::NEG_INFINITY;
    for i in 0..3 {
        let (x, y) = place_of(&doc, &format!("c{i}"));
        assert!(x.is_finite() && y.is_finite(), "c{i} placed at {x},{y}");
        assert!((x - 0.).abs() < 1e-9, "each line restarts at x=0");
        assert!(y > last_y, "c{i} occupies its own line (y {y})");
        last_y = y;
    }
}

fn sketch_wrapped(
    width: f64,
    height: f64,
    line_gap: f64,
    alignment: Align,
    child_sizing: &str,
) -> Document {
    serde_json::from_value(serde_json::json!({
        "schemaVersion": 38,
        "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "name": "Wrap", "kind": "frame",
                "width": width, "height": height,
                "bindings": {"sketchStack": "true"},
                "layout": {
                    "mode": "horizontal", "wrap": true, "gap": 0.0,
                    "lineGap": line_gap, "padding": [0.0, 0.0, 0.0, 0.0],
                    "sketchWrapAlignment": alignment
                },
                "children": ["a", "b"]
            },
            "a": {
                "id": "a", "name": "A", "kind": "rectangle",
                "width": 60.0, "height": 20.0,
                "sizing": {"width": "fixed", "height": child_sizing}
            },
            "b": {
                "id": "b", "name": "B", "kind": "rectangle",
                "width": 60.0, "height": 20.0,
                "sizing": {"width": "fixed", "height": child_sizing}
            }
        }
    }))
    .unwrap()
}

#[test]
fn sketch_wrap_space_around_and_evenly_ignore_fixed_line_gap() {
    let fonts = crate::font::Fonts::default();
    let mut around = sketch_wrapped(100., 60., 80., Align::SpaceAround, "fixed");
    // Force both children onto separate lines by making each wider than half.
    around.nodes.get_mut("a").unwrap().width = 80.;
    around.nodes.get_mut("b").unwrap().width = 80.;
    resolve(&mut around, &fonts).unwrap();
    let (_, a_y) = place_of(&around, "a");
    let (_, b_y) = place_of(&around, "b");
    assert!((a_y - 5.).abs() < 1e-6, "space-around line 1 y {a_y}");
    assert!((b_y - 35.).abs() < 1e-6, "space-around line 2 y {b_y}");
    assert!(b_y + 20. <= 60. + 1e-6, "lines stay inside the frame");

    let mut evenly = sketch_wrapped(100., 60., 80., Align::SpaceEvenly, "fixed");
    evenly.nodes.get_mut("a").unwrap().width = 80.;
    evenly.nodes.get_mut("b").unwrap().width = 80.;
    resolve(&mut evenly, &fonts).unwrap();
    let (_, a_y) = place_of(&evenly, "a");
    let (_, b_y) = place_of(&evenly, "b");
    assert!((a_y - 20. / 3.).abs() < 1e-6, "space-evenly line 1 y {a_y}");
    assert!(
        (b_y - 100. / 3.).abs() < 1e-6,
        "space-evenly line 2 y {b_y}"
    );
    assert!(
        b_y + 20. <= 60. + 1e-6,
        "evenly lines stay inside the frame"
    );
}

#[test]
fn sketch_wrapped_cross_fill_stretches_single_and_multi_line_children() {
    let fonts = crate::font::Fonts::default();
    // Single line with a Sketch wrap alignment (the state created by toggling
    // Wrap in SketchStackControls).
    let mut single = sketch_wrapped(200., 100., 0., Align::Start, "fill");
    single.nodes.get_mut("a").unwrap().width = 120.;
    single.nodes.get_mut("b").unwrap().visible = false;
    resolve(&mut single, &fonts).unwrap();
    assert!((single.nodes["a"].height - 100.).abs() < 1e-6);
    assert!((single.nodes["f"].height - 100.).abs() < 1e-6);

    // Two wrapped fill rows split the fixed cross axis instead of staying at
    // their authored 20px height.
    let mut multi = sketch_wrapped(100., 100., 0., Align::Start, "fill");
    multi.nodes.get_mut("a").unwrap().width = 80.;
    multi.nodes.get_mut("b").unwrap().width = 80.;
    resolve(&mut multi, &fonts).unwrap();
    assert!(
        (multi.nodes["a"].height - 50.).abs() < 1e-6,
        "a {}",
        multi.nodes["a"].height
    );
    assert!(
        (multi.nodes["b"].height - 50.).abs() < 1e-6,
        "b {}",
        multi.nodes["b"].height
    );
    let (_, a_y) = place_of(&multi, "a");
    let (_, b_y) = place_of(&multi, "b");
    assert!((a_y - 0.).abs() < 1e-6);
    assert!((b_y - 50.).abs() < 1e-6);
    let settled = multi.clone();
    resolve(&mut multi, &fonts).unwrap();
    assert_eq!(multi, settled, "wrapped cross fill stays idempotent");
}

#[test]
fn negative_gap_hug_envelope_keeps_the_largest_child_floor() {
    let mut doc = wrap_doc(0., -200., 0., false, Align::Start);
    doc.nodes.get_mut("f").unwrap().sizing = Some(crate::layout::Sizing {
        width: crate::layout::SizeMode::Hug,
        height: crate::layout::SizeMode::Hug,
        ..Default::default()
    });
    doc.nodes.get_mut("f").unwrap().height = 400.;
    doc.nodes.get_mut("c2").unwrap().visible = false;
    doc.nodes.get_mut("f").unwrap().width = 0.;
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    // Two 100px children with gap=-200 span [-100, 100] = 200px true envelope (#4939).
    assert!(
        (doc.nodes["f"].width - 200.).abs() < 1e-9,
        "negative gap Hug envelope got {}",
        doc.nodes["f"].width
    );
    // Keeping the floor keeps a later wrapped pass from collapsing to 0.01px.
    doc.nodes
        .get_mut("f")
        .unwrap()
        .layout
        .as_mut()
        .unwrap()
        .wrap = true;
    doc.nodes.get_mut("c2").unwrap().visible = true;
    let mut wrapped = doc.clone();
    resolve(&mut wrapped, &crate::font::Fonts::default()).unwrap();
    assert!(wrapped.nodes["f"].width >= 100. - 1e-9);
}

#[test]
fn negative_line_gap_hug_cross_axis_does_not_collapse() {
    let mut doc = sketch_wrapped(100., 0., -80., Align::Start, "fixed");
    doc.nodes.get_mut("f").unwrap().width = 100.;
    doc.nodes.get_mut("a").unwrap().width = 80.;
    doc.nodes.get_mut("b").unwrap().width = 80.;
    doc.nodes
        .get_mut("f")
        .unwrap()
        .layout
        .as_mut()
        .unwrap()
        .sketch_wrap_alignment = None;
    doc.nodes.get_mut("f").unwrap().sizing = Some(crate::layout::Sizing {
        width: crate::layout::SizeMode::Fixed,
        height: crate::layout::SizeMode::Hug,
        ..Default::default()
    });
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    // Two 20px rows with line_gap=-80 span [-60, 20] = 80px true envelope (#4939).
    assert!(
        (doc.nodes["f"].height - 80.).abs() < 1e-9,
        "negative line gap Hug envelope got {}",
        doc.nodes["f"].height
    );
}

#[test]
fn wrapped_hug_frame_measures_fill_height_child_from_current_height() {
    let mut doc: Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 1, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "name": "Auto layout", "kind": "frame",
                "width": 80.0, "height": 29.434059143066406,
                "layout": {
                    "mode": "horizontal", "wrap": true, "gap": 499.0,
                    "lineGap": 12.0, "padding": [0.0, 0.0, 0.0, 0.0]
                },
                "sizing": {"width": "fixed", "height": "hug"},
                "children": ["rect3", "rect4"]
            },
            "rect3": {
                "id": "rect3", "name": "rect3", "kind": "rectangle",
                "width": 33.44486618041992, "height": 19.43405914306641
            },
            "rect4": {
                "id": "rect4", "name": "rect4", "kind": "rectangle",
                "width": 33.44486618041992, "height": 29.434059143066406,
                "transform": [-1.0, 0.0, 0.0, 1.0, 33.44486618041992, 0.0],
                "sizing": {"width": "fixed", "height": "fill", "minHeight": 0.01}
            }
        }
    }))
    .unwrap();
    let fonts = crate::font::Fonts::default();
    resolve(&mut doc, &fonts).unwrap();
    assert!((doc.nodes["f"].height - (19.43405914306641 + 12. + 29.434059143066406)).abs() < 1e-6);
    assert!((doc.nodes["rect4"].height - 29.434059143066406).abs() < 1e-6);
    let (x, y) = place_of(&doc, "rect4");
    assert!((x - 0.).abs() < 1e-6 && (y - (19.43405914306641 + 12.)).abs() < 1e-6);
    let settled = doc.clone();
    resolve(&mut doc, &fonts).unwrap();
    assert_eq!(doc, settled, "wrapped hug/fill solve remains idempotent");

    let mut padded = settled;
    padded
        .nodes
        .get_mut("f")
        .unwrap()
        .layout
        .as_mut()
        .unwrap()
        .padding = [16.; 4];
    resolve(&mut padded, &fonts).unwrap();
    assert!(
        (padded.nodes["f"].height - (19.43405914306641 + 12. + 29.434059143066406 + 32.)).abs()
            < 1e-6
    );
    assert!((place_of(&padded, "rect4").1 - (16. + 19.43405914306641 + 12.)).abs() < 1e-6);
}

#[test]
fn quarter_turn_relative_children_keep_visual_width_and_height_ratios() {
    for transform in [
        serde_json::json!([0., 1., -1., 0., 100., 50.]),
        serde_json::json!([0., -1., 1., 0., 100., 50.]),
    ] {
        let mut doc: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 38, "id": "d", "name": "RotRel",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["frame"]}],
            "nodes": {
                "frame": {
                    "id": "frame", "kind": "frame", "width": 200., "height": 100.,
                    "children": ["child"]
                },
                "child": {
                    "id": "child", "kind": "rectangle", "width": 40., "height": 50.,
                    "transform": transform,
                    "sizing": {
                        "width": "relative", "widthRatio": 0.25,
                        "height": "relative", "heightRatio": 0.4
                    },
                    "constraints": {
                        "horizontal": "scale", "vertical": "scale",
                        "referenceWidth": 200., "referenceHeight": 100.
                    }
                }
            }
        }))
        .unwrap();
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        assert!(
            (doc.nodes["child"].width - 40.).abs() < 1e-6,
            "{}",
            doc.nodes["child"].width
        );
        assert!(
            (doc.nodes["child"].height - 50.).abs() < 1e-6,
            "{}",
            doc.nodes["child"].height
        );
        // Doubling parent width alone doubles visual X (local height) and keeps visual Y (local width) fixed (#4941, #4947).
        doc.nodes.get_mut("frame").unwrap().width = 400.;
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        assert!(
            (doc.nodes["child"].width - 40.).abs() < 1e-6,
            "local width (visual Y) must not double: {}",
            doc.nodes["child"].width
        );
        assert!(
            (doc.nodes["child"].height - 100.).abs() < 1e-6,
            "local height (visual X) should double: {}",
            doc.nodes["child"].height
        );
    }
}

#[test]
fn wrapped_negative_line_gap_fill_does_not_collapse_or_escape_frame() {
    let mut doc: Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 1, "id": "d", "name": "d",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "kind": "frame", "width": 100.0, "height": 100.0,
                "layout": {
                    "mode": "horizontal", "wrap": true, "gap": 10.0,
                    "lineGap": -200.0, "padding": [0.0, 0.0, 0.0, 0.0]
                },
                "children": ["a", "b"]
            },
            "a": {
                "id": "a", "kind": "rectangle", "width": 80.0, "height": 40.0,
                "sizing": {"width": "fixed", "height": "fill"}
            },
            "b": {
                "id": "b", "kind": "rectangle", "width": 80.0, "height": 40.0,
                "sizing": {"width": "fixed", "height": "fill"}
            }
        }
    }))
    .unwrap();
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    for id in ["a", "b"] {
        let (_, y) = place_of(&doc, id);
        assert!((doc.nodes[id].height - 100.).abs() < 1e-6, "{id} height {}", doc.nodes[id].height);
        assert!(
            y >= -1e-6 && y + doc.nodes[id].height <= 100. + 1e-6,
            "{id} escapes frame: y={y} h={}",
            doc.nodes[id].height
        );
    }
    let settled = doc.clone();
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    assert_eq!(doc, settled, "wrapped negative line gap stays idempotent");
}
