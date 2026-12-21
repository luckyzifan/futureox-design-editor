use super::*;
use crate::facet::sample_node;
use std::collections::BTreeMap;

#[test]
fn shift_a_defaults_match_reference() {
    let l = Layout::default();
    assert!((l.gap - 8.).abs() < 1e-9, "gap {}", l.gap);
    assert!(l.padding.iter().all(|&p| (p - 16.).abs() < 1e-9));
}

/// Overflow truth: frame 300x141 fixed, three 120x55 children, gap 8,
/// padding 16, vertical, wrap off, start/start. Children stack from the
/// top-left and overflow the bottom edge without compression, clipping
/// or reflow - child ys at 16, 79, 142 in frame space, the third
/// starting exactly past the 141 boundary (measured, not inferred).
#[test]
fn fixed_height_overflow_matches_measured_truth() {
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
    frame.width = 300.;
    frame.height = 141.;
    frame.layout = Some(Box::new(Layout {
        mode: Flow::Vertical,
        gap: 8.,
        padding: [16.; 4],
        ..Default::default()
    }));
    for i in 0..3 {
        let mut c = sample_node(&format!("c{i}"), "rectangle");
        c.width = 120.;
        c.height = 55.;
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
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    for (id, expect_y) in [("c0", 16.), ("c1", 79.), ("c2", 142.)] {
        let n = &doc.nodes[id];
        assert!(
            (n.transform.0[4] - 16.).abs() < 1e-9,
            "{id} x {} should be padding 16",
            n.transform.0[4]
        );
        assert!(
            (n.transform.0[5] - expect_y).abs() < 1e-9,
            "{id} y {} should be {expect_y}",
            n.transform.0[5]
        );
    }
    assert!(
        (doc.nodes["f"].height - 141.).abs() < 1e-9,
        "fixed height must not be re-hugged"
    );
}

#[test]
fn wrapped_cross_fill_is_idempotent_and_reversible_on_shrink() {
    let mut doc: Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 38,
        "id": "d",
        "name": "wrap-fill",
        "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f",
                "name": "Wrap",
                "kind": "frame",
                "width": 200.0,
                "height": 400.0,
                "sizing": {"width": "fixed", "height": "fixed"},
                "layout": {
                    "mode": "horizontal",
                    "wrap": true,
                    "gap": 10.0,
                    "lineGap": 0.0,
                    "padding": [0.0, 0.0, 0.0, 0.0]
                },
                "children": ["w1", "w2"]
            },
            "w1": {
                "id": "w1",
                "name": "Row1",
                "kind": "rectangle",
                "width": 120.0,
                "height": 40.0,
                "sizing": {"width": "fixed", "height": "fill"}
            },
            "w2": {
                "id": "w2",
                "name": "Row2",
                "kind": "rectangle",
                "width": 120.0,
                "height": 20.0,
                "sizing": {"width": "fixed", "height": "fill"}
            }
        }
    }))
    .unwrap();
    let fonts = crate::font::Fonts::default();
    resolve(&mut doc, &fonts).unwrap();
    assert_eq!(
        (doc.nodes["w1"].height, doc.nodes["w2"].height),
        (200.0, 200.0)
    );
    let once = doc.clone();
    resolve(&mut doc, &fonts).unwrap();
    assert_eq!(doc, once);

    doc.nodes.get_mut("f").unwrap().height = 240.0;
    resolve(&mut doc, &fonts).unwrap();
    assert_eq!(
        (doc.nodes["w1"].height, doc.nodes["w2"].height),
        (120.0, 120.0)
    );
    let shrunk = doc.clone();
    resolve(&mut doc, &fonts).unwrap();
    assert_eq!(doc, shrunk);
}
