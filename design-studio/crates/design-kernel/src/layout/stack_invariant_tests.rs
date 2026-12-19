use super::*;
use crate::facet::sample_node;
use std::collections::BTreeMap;

fn stack_doc() -> Document {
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
    frame.layout = Some(Box::new(Layout {
        mode: Flow::Vertical,
        ..Default::default()
    }));
    for (id, w) in [("a", 100.), ("b", 80.)] {
        let mut c = sample_node(id, "rectangle");
        c.width = w;
        c.height = 40.;
        frame.children.push(id.into());
        doc.nodes.insert(id.into(), c);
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

#[test]
fn solved_stack_passes_the_invariant_check() {
    let mut doc = stack_doc();
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let before = doc.nodes["f"].children.clone();
    enforce_stack_layout_invariants(&doc, "f", &before).unwrap();
}

#[test]
fn negative_child_geometry_violates_the_invariant() {
    let mut doc = stack_doc();
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let before = doc.nodes["f"].children.clone();
    doc.nodes.get_mut("a").unwrap().width = -1.;
    let err = enforce_stack_layout_invariants(&doc, "f", &before).unwrap_err();
    assert!(err.starts_with("Stack layout invariant violated"), "{err}");
}

#[test]
fn reordered_children_violate_the_invariant() {
    let mut doc = stack_doc();
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let before = doc.nodes["f"].children.clone();
    doc.nodes.get_mut("f").unwrap().children.reverse();
    assert!(enforce_stack_layout_invariants(&doc, "f", &before).is_err());
}

#[test]
fn non_finite_translation_violates_the_invariant() {
    let mut doc = stack_doc();
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let before = doc.nodes["f"].children.clone();
    doc.nodes.get_mut("a").unwrap().transform.0[4] = f64::NAN;
    assert!(enforce_stack_layout_invariants(&doc, "f", &before).is_err());
}

/// Grid solves pass through the same invariant surface.
#[test]
fn solved_grid_passes_the_invariant_check() {
    let mut doc = stack_doc();
    doc.nodes.get_mut("f").unwrap().layout = Some(Box::new(Layout {
        mode: Flow::Grid,
        columns: 2,
        ..Default::default()
    }));
    resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
    let before = doc.nodes["f"].children.clone();
    enforce_stack_layout_invariants(&doc, "f", &before).unwrap();
}
