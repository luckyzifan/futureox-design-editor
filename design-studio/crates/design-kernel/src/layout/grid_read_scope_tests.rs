use super::*;

#[test]
fn grid_query_matches_full_solve_without_mutating_authored_islands() {
    let mut frame = crate::facet::sample_node("grid", "frame");
    frame.width = 180.;
    frame.height = 160.;
    frame.layout = Some(Box::new(Layout {
        mode: Flow::Grid,
        columns: 2,
        gap: 10.,
        line_gap: 20.,
        padding: [0.; 4],
        ..Layout::default()
    }));
    let mut nodes = BTreeMap::new();
    for i in 0..4 {
        let id = format!("child{i}");
        let mut n = crate::facet::sample_node(&id, "rectangle");
        n.width = 80.;
        n.height = 50. + i as f64 * 10.;
        frame.children.push(id.clone());
        nodes.insert(id, n);
    }
    nodes.insert(frame.id.clone(), frame);
    let mut cold = crate::facet::sample_node("cold", "frame");
    cold.width = 300.;
    cold.height = 200.;
    nodes.insert(cold.id.clone(), cold);
    let mut doc: Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 20,
        "id": "d",
        "name": "grid",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["grid", "cold"]}],
        "nodes": nodes
    }))
    .unwrap();
    let original = serde_json::to_vec(&doc).unwrap();
    let l = doc.nodes["grid"].layout.as_ref().unwrap().clone();
    let expected = grid_with_tracks(&mut doc.clone(), "grid", &l).unwrap();
    assert_eq!(grid_tracks(&doc, "grid").unwrap(), expected);
    assert_eq!(serde_json::to_vec(&doc).unwrap(), original);
    doc.nodes.get_mut("cold").unwrap().opacity = f64::NAN;
    assert!(
        grid_tracks(&doc, "grid").is_err(),
        "unrelated invalid data still fails original admission"
    );
}

#[test]
fn grid_minmax_tracks_and_justify_self_resolve_independently() {
    let fonts = crate::font::Fonts::new();
    // 1. minmax(150px, 1fr) + 1fr in 240px inner width -> iterative water-filling yields [150, 90].
    //    minmax(80px, 240px) hug track clamps small content to 80px and large content to 240px.
    let mut doc: Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 42,
        "id": "grid-minmax",
        "name": "Grid MinMax",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["grid"]}],
        "nodes": {
            "grid": {
                "id": "grid", "kind": "frame", "width": 250, "height": 300,
                "children": ["c1", "c2", "c3"],
                "layout": {
                    "mode": "grid", "columns": 2, "gap": 10, "lineGap": 10,
                    "padding": [0, 0, 0, 0], "align": "start", "justify": "start",
                    "gridColumns": [
                        {"mode": "flex", "value": 1, "min": 150},
                        {"mode": "flex", "value": 1}
                    ],
                    "gridRows": [
                        {"mode": "hug", "min": 80, "max": 240},
                        {"mode": "hug", "min": 60, "max": 120}
                    ]
                }
            },
            "c1": {
                "id": "c1", "kind": "rectangle", "width": 40, "height": 30,
                "sizing": {"width": "fixed", "height": "fixed", "justifySelf": "end", "alignSelf": "center"}
            },
            "c2": {
                "id": "c2", "kind": "rectangle", "width": 30, "height": 30,
                "sizing": {"width": "fixed", "height": "fixed", "justifySelf": "center", "alignSelf": "stretch"}
            },
            "c3": {
                "id": "c3", "kind": "rectangle", "width": 50, "height": 200,
                "sizing": {"width": "fixed", "height": "fixed", "justifySelf": "start", "alignSelf": "end"}
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    resolve(&mut doc, &fonts).unwrap();

    // Inner width = 250 - 10 (gap) = 240 -> col 0 clamped to min 150, col 1 gets remaining 90.
    // Row 0 has c1 (h=30) -> min 80; Row 1 has c3 (h=200) -> max 120.
    let c1 = &doc.nodes["c1"];
    // c1 in col 0 (x=0, w=150) with justifySelf=end -> x = 150 - 40 = 110; row 0 (y=0, h=80) with alignSelf=center -> y = 25.
    assert!(
        (c1.transform.0[4] - 110.0).abs() < 1e-6,
        "c1.x={}",
        c1.transform.0[4]
    );
    assert!(
        (c1.transform.0[5] - 25.0).abs() < 1e-6,
        "c1.y={}",
        c1.transform.0[5]
    );

    let c2 = &doc.nodes["c2"];
    // c2 in col 1 (x=160, w=90) with justifySelf=center -> x = 160 + (90-30)/2 = 190, width stays 30 (not stretched!).
    // alignSelf=stretch -> height stretches to row 0 height 80!
    assert!((c2.width - 30.0).abs() < 1e-6, "c2.width={}", c2.width);
    assert!((c2.height - 80.0).abs() < 1e-6, "c2.height={}", c2.height);
    assert!(
        (c2.transform.0[4] - 190.0).abs() < 1e-6,
        "c2.x={}",
        c2.transform.0[4]
    );
    assert!(
        (c2.transform.0[5] - 0.0).abs() < 1e-6,
        "c2.y={}",
        c2.transform.0[5]
    );

    let c3 = &doc.nodes["c3"];
    // Row 1 starts at y = 80 + 10 = 90, height clamped to max 120; safe End clamps free space to 0.
    assert!((c3.transform.0[4] - 0.0).abs() < 1e-6);
    assert!((c3.transform.0[5] - 90.0).abs() < 1e-6);
    let (_, row_heights) = grid_tracks(&doc, "grid").unwrap();
    assert!((row_heights[0] - 80.0).abs() < 1e-6);
    assert!((row_heights[1] - 120.0).abs() < 1e-6);

    // 2. Uniform grid also honors justifySelf independently from alignSelf.
    let mut uniform: Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 42,
        "id": "grid-uniform",
        "name": "Uniform",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["g"]}],
        "nodes": {
            "g": {
                "id": "g", "kind": "frame", "width": 200, "height": 100,
                "children": ["u1"],
                "layout": {
                    "mode": "grid", "columns": 2, "gap": 0, "lineGap": 0,
                    "padding": [0, 0, 0, 0], "align": "start", "justify": "start", "fillRows": true
                }
            },
            "u1": {
                "id": "u1", "kind": "rectangle", "width": 20, "height": 20,
                "sizing": {"width": "fixed", "height": "fixed", "justifySelf": "end", "alignSelf": "center"}
            }
        }
    }))
    .unwrap();
    uniform.validate().unwrap();
    resolve(&mut uniform, &fonts).unwrap();
    assert!((uniform.nodes["u1"].transform.0[4] - 80.0).abs() < 1e-6);
    assert!((uniform.nodes["u1"].transform.0[5] - 40.0).abs() < 1e-6);

    // 3. Invalid minmax (min > max) and invalid justifySelf (baseline) fail closed.
    let bad_minmax: Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 42,
        "id": "bad",
        "name": "Bad",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["g"]}],
        "nodes": {
            "g": {
                "id": "g", "kind": "frame", "width": 200, "height": 100,
                "layout": {
                    "mode": "grid", "columns": 1,
                    "gridColumns": [{"mode": "hug", "min": 200, "max": 100}]
                }
            }
        }
    }))
    .unwrap();
    assert!(bad_minmax.validate().is_err());

    let bad_justify: Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 42,
        "id": "bad2",
        "name": "Bad2",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["r"]}],
        "nodes": {
            "r": {
                "id": "r", "kind": "rectangle", "width": 20, "height": 20,
                "sizing": {"justifySelf": "baseline"}
            }
        }
    }))
    .unwrap();
    assert!(bad_justify.validate().is_err());
}

#[test]
fn r5_4585_flipped_min_width_child_clamps_before_transform_and_group_member_supports_flip() {
    // 1. Horizontally flipped child with minWidth=80 in a frame shrinking 200 -> 140
    //    must stay visually pinned at left=20 (tx=100, visualMinX=20) instead of teleporting to -20.
    let mut doc: Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 16,
        "id": "r5-flip-minw",
        "name": "Flip MinW",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["frame"]}],
        "nodes": {
            "frame": {
                "id": "frame", "kind": "frame", "width": 140., "height": 100.,
                "children": ["child", "grp"]
            },
            "child": {
                "id": "child", "kind": "rectangle", "width": 100., "height": 40.,
                "transform": [-1., 0., 0., 1., 120., 20.],
                "sizing": {"width": "fixed", "height": "fixed", "minWidth": 80., "maxWidth": 1e7, "minHeight": 0.01, "maxHeight": 1e7},
                "constraints": {"horizontal": "stretch", "vertical": "start", "referenceWidth": 200., "referenceHeight": 100.}
            },
            "grp": {
                "id": "grp", "kind": "group", "width": 100., "height": 40.,
                "transform": [1., 0., 0., 1., 10., 50.],
                "children": ["gchild"]
            },
            "gchild": {
                "id": "gchild", "kind": "rectangle", "width": 100., "height": 40.,
                "transform": [-1., 0., 0., 1., 110., 0.],
                "sizing": {"width": "fixed", "height": "fixed", "minWidth": 80., "maxWidth": 1e7, "minHeight": 0.01, "maxHeight": 1e7},
                "constraints": {"horizontal": "stretch", "vertical": "start", "referenceWidth": 200., "referenceHeight": 100., "frameScoped": true}
            }
        }
    }))
    .unwrap();
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let child = &doc.nodes["child"];
    assert!(
        (child.width - 80.).abs() < 1e-6,
        "minWidth must clamp child.width to 80"
    );
    let visual_min_x = child.transform.0[4] + (child.transform.0[0] * child.width).min(0.);
    assert!(
        (visual_min_x - 20.).abs() < 1e-4,
        "flipped child must stay visually pinned at x=20, got {visual_min_x}"
    );

    let gchild = &doc.nodes["gchild"];
    assert!(
        (gchild.width - 80.).abs() < 1e-6,
        "group member minWidth must clamp to 80"
    );
    let g_visual_min_x =
        10. + gchild.transform.0[4] + (gchild.transform.0[0] * gchild.width).min(0.);
    assert!(
        (g_visual_min_x - 20.).abs() < 1e-4,
        "flipped group member must stay visually pinned at x=20, got {g_visual_min_x}"
    );
}
