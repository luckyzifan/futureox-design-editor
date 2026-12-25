use super::*;
use crate::facet::sample_node;
use std::collections::BTreeMap;

fn grid_doc(
    columns: usize,
    gap: f64,
    line_gap: f64,
    specs: &[(f64, f64, usize, usize)],
) -> Document {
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
    frame.width = 400.;
    frame.height = 500.;
    frame.layout = Some(Box::new(Layout {
        mode: Flow::Grid,
        gap,
        line_gap,
        columns,
        padding: [0.; 4],
        ..Default::default()
    }));
    for (i, (w, h, cspan, rspan)) in specs.iter().enumerate() {
        let mut c = sample_node(&format!("c{i}"), "rectangle");
        c.width = *w;
        c.height = *h;
        if *cspan > 1 || *rspan > 1 {
            c.sizing = Some(Sizing {
                column_span: *cspan,
                row_span: *rspan,
                ..Default::default()
            });
        }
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

fn origin(doc: &Document, id: &str) -> (f64, f64) {
    (doc.nodes[id].transform.0[4], doc.nodes[id].transform.0[5])
}

#[test]
fn row_major_placement_with_uniform_cells() {
    // 2 columns, width 400, gap 10 → cell 195; heights 60,80,50 → rows 80,50.
    let mut doc = grid_doc(
        2,
        10.,
        8.,
        &[(60., 60., 1, 1), (60., 80., 1, 1), (60., 50., 1, 1)],
    );
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let (x0, y0) = origin(&doc, "c0");
    let (x1, y1) = origin(&doc, "c1");
    let (x2, y2) = origin(&doc, "c2");
    assert!(
        (x0 - 0.).abs() < 1e-9 && (x1 - 205.).abs() < 1e-9,
        "cols {x0},{x1}"
    );
    assert!((y0 - 0.).abs() < 1e-9 && (y1 - 0.).abs() < 1e-9, "row 1");
    assert!(
        (x2 - 0.).abs() < 1e-9 && (y2 - 88.).abs() < 1e-9,
        "row 2 at {x2},{y2}"
    );
}

#[test]
fn column_span_widens_cell_extent() {
    // c0 spans 2 columns with Fill width: extent covers 195+10+195 = 400.
    let mut doc = grid_doc(
        2,
        10.,
        8.,
        &[(60., 60., 2, 1), (60., 60., 1, 1), (60., 60., 1, 1)],
    );
    doc.nodes.get_mut("c0").unwrap().sizing = Some(Sizing {
        width: SizeMode::Fill,
        column_span: 2,
        ..Default::default()
    });
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    assert!(
        (doc.nodes["c0"].width - 400.).abs() < 1e-9,
        "span width {}",
        doc.nodes["c0"].width
    );
    let (x1, _) = origin(&doc, "c1");
    assert!((x1 - 0.).abs() < 1e-9, "c1 starts the next row");
}

#[test]
fn row_span_pushes_later_children_around() {
    // c0 spans 2 rows: c1 takes (row0,col1), c2 must avoid both → row2.
    let mut doc = grid_doc(
        2,
        10.,
        8.,
        &[(60., 60., 1, 2), (60., 60., 1, 1), (60., 60., 1, 1)],
    );
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let (_, y2) = origin(&doc, "c2");
    assert!(y2 > 0., "c2 avoids the spanned area (y {y2})");
}

#[test]
fn explicit_hug_tracks_keep_spanning_fixed_children_intrinsic_across_resolves() {
    let mut doc = grid_doc(2, 0., 0., &[(10., 12., 1, 1), (20., 100., 1, 2)]);
    doc.schema_version = 38;
    let layout = doc.nodes.get_mut("f").unwrap().layout.as_mut().unwrap();
    layout.grid_rows = vec![GridTrack::Hug, GridTrack::Hug];
    layout.align = Align::Stretch;
    doc.nodes.get_mut("c0").unwrap().sizing = Some(Sizing {
        height: SizeMode::Fill,
        min_height: 8.,
        column_start: Some(1),
        row_start: Some(1),
        ..Sizing::default()
    });
    doc.nodes.get_mut("c1").unwrap().sizing = Some(Sizing {
        row_span: 2,
        column_start: Some(2),
        row_start: Some(1),
        ..Sizing::default()
    });
    for _ in 0..3 {
        resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        assert_eq!(grid_tracks(&doc, "f").unwrap().1, vec![54., 46.]);
        assert_eq!(doc.nodes["c0"].height, 54.);
        // Align::Stretch stretches c1 across its 200-wide column track while keeping
        // its spanned Hug row height intrinsic at 100 across repeated resolves.
        assert_eq!(
            (doc.nodes["c1"].width, doc.nodes["c1"].height),
            (200., 100.)
        );
    }
}

#[test]
fn full_width_grid_span_blocks_all_64_columns() {
    let mut doc = grid_doc(64, 0., 8., &[(60., 60., 64, 2), (20., 20., 1, 1)]);
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let (x, y) = origin(&doc, "c1");
    assert_eq!(x, 0.);
    assert!(
        y > 60.,
        "the second item must start after both occupied rows"
    );
}

#[test]
fn hug_grid_sums_rows_and_gaps() {
    let mut doc = grid_doc(
        2,
        10.,
        8.,
        &[(60., 60., 1, 1), (60., 80., 1, 1), (60., 50., 1, 1)],
    );
    doc.nodes.get_mut("f").unwrap().sizing = Some(Sizing {
        width: SizeMode::Fixed,
        height: SizeMode::Hug,
        ..Default::default()
    });
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    // rows 80 + 50 + line_gap 8 = 138
    assert!(
        (doc.nodes["f"].height - 138.).abs() < 1e-9,
        "hug height {}",
        doc.nodes["f"].height
    );
}

#[test]
fn placement_budget_guards_degenerate_layouts() {
    // A span wider than the grid must not loop forever.
    let mut doc = grid_doc(2, 10., 8., &[(60., 60., 3, 1)]);
    doc.nodes.get_mut("c0").unwrap().sizing = Some(Sizing {
        column_span: 3,
        ..Default::default()
    });
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    assert_eq!(&doc.nodes["c0"].transform.0[4..], &[0., 0.]);
    assert_eq!(doc.nodes["c0"].width, 60.);
    assert_eq!(doc.nodes["c0"].height, 60.);
    // The authored span stays intact; placement clamps to two columns.
    assert_eq!(doc.nodes["c0"].sizing_value().column_span, 3);
}

#[test]
fn hug_grid_fill_child_expands_container_to_minimum_and_stays_stable() {
    // Explicit Flex column track: Fill child minWidth grows the Hug frame.
    let mut doc = grid_doc(1, 0., 0., &[(80., 40., 1, 1)]);
    doc.schema_version = 38;
    doc.nodes.get_mut("f").unwrap().layout.as_mut().unwrap().grid_columns =
        vec![GridTrack::Flex { value: 1. }];
    let frame = doc.nodes.get_mut("f").unwrap();
    frame.width = 50.;
    frame.height = 100.;
    frame.sizing = Some(Sizing {
        width: SizeMode::Hug,
        height: SizeMode::Fixed,
        ..Default::default()
    });
    doc.nodes.get_mut("c0").unwrap().sizing = Some(Sizing {
        width: SizeMode::Fill,
        min_width: 200.,
        ..Default::default()
    });
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    assert!((doc.nodes["f"].width - 200.).abs() < 1e-6, "{}", doc.nodes["f"].width);
    assert!((doc.nodes["c0"].width - 200.).abs() < 1e-6, "{}", doc.nodes["c0"].width);
    assert_eq!(doc.nodes["f"].sizing_value().width, SizeMode::Hug);
    let settled = doc.clone();
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    assert_eq!(doc, settled, "Hug grid Fill expansion stays idempotent");

    // When authored size already covers the Fill minimum, the cycle keeps it.
    doc.nodes.get_mut("f").unwrap().width = 300.;
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    assert!((doc.nodes["f"].width - 300.).abs() < 1e-6);
    assert!((doc.nodes["c0"].width - 300.).abs() < 1e-6);

    // Explicit Flex row track: Fill child minHeight grows the Hug frame.
    let mut row = grid_doc(1, 0., 0., &[(80., 40., 1, 1)]);
    row.schema_version = 38;
    row.nodes.get_mut("f").unwrap().layout.as_mut().unwrap().grid_rows =
        vec![GridTrack::Flex { value: 1. }];
    let frame = row.nodes.get_mut("f").unwrap();
    frame.width = 100.;
    frame.height = 50.;
    frame.sizing = Some(Sizing {
        width: SizeMode::Fixed,
        height: SizeMode::Hug,
        ..Default::default()
    });
    row.nodes.get_mut("c0").unwrap().sizing = Some(Sizing {
        height: SizeMode::Fill,
        min_height: 200.,
        ..Default::default()
    });
    resolve(&mut row, &crate::font::Fonts::default()).unwrap();
    assert!((row.nodes["f"].height - 200.).abs() < 1e-6, "{}", row.nodes["f"].height);
    assert!((row.nodes["c0"].height - 200.).abs() < 1e-6, "{}", row.nodes["c0"].height);

    // Uniform grid path shares the same Hug/Fill expansion floor.
    for (axis, hug_width) in [(0, true), (1, false)] {
        let mut uniform = grid_doc(1, 0., 0., &[(80., 40., 1, 1)]);
        uniform.schema_version = 38;
        let frame = uniform.nodes.get_mut("f").unwrap();
        frame.width = 50.;
        frame.height = 50.;
        frame.sizing = Some(Sizing {
            width: if hug_width { SizeMode::Hug } else { SizeMode::Fixed },
            height: if hug_width { SizeMode::Fixed } else { SizeMode::Hug },
            ..Default::default()
        });
        let child = uniform.nodes.get_mut("c0").unwrap();
        child.sizing = Some(Sizing {
            width: if axis == 0 { SizeMode::Fill } else { SizeMode::Fixed },
            height: if axis == 1 { SizeMode::Fill } else { SizeMode::Fixed },
            min_width: if axis == 0 { 200. } else { 0.01 },
            min_height: if axis == 1 { 200. } else { 0.01 },
            ..Default::default()
        });
        resolve(&mut uniform, &crate::font::Fonts::default()).unwrap();
        let extent = if axis == 0 { uniform.nodes["f"].width } else { uniform.nodes["f"].height };
        let child_extent = if axis == 0 { uniform.nodes["c0"].width } else { uniform.nodes["c0"].height };
        assert!((extent - 200.).abs() < 1e-6, "axis {axis} frame {extent}");
        assert!((child_extent - 200.).abs() < 1e-6, "axis {axis} child {child_extent}");
    }
}
