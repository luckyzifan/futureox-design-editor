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
