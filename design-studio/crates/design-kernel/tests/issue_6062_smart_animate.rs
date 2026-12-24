//! Regression coverage for issue #6062 Smart Animate runtime semantics.
use futureox_design_kernel::animation_plan::PlanTree;
use futureox_design_kernel::facet::sample_node;
use futureox_design_kernel::math::Transform;
use futureox_design_kernel::scene::{Document, Node, Page};
use serde_json::json;
use std::collections::BTreeMap;

fn base_doc(children: Vec<Node>) -> Document {
    let old_children: Vec<String> = children
        .iter()
        .filter(|n| n.id.ends_with("-old"))
        .map(|n| n.id.clone())
        .collect();
    let new_children: Vec<String> = children
        .iter()
        .filter(|n| n.id.ends_with("-new"))
        .map(|n| n.id.clone())
        .collect();
    let mut old = sample_node("old", "frame");
    old.name = "Old".into();
    old.width = 300.;
    old.height = 200.;
    old.children = old_children;
    let mut new = sample_node("new", "frame");
    new.name = "New".into();
    new.width = 300.;
    new.height = 200.;
    new.transform = Transform([1., 0., 0., 1., 320., 0.]);
    new.children = new_children;
    let mut nodes: BTreeMap<String, Node> =
        [old, new].into_iter().map(|n| (n.id.clone(), n)).collect();
    for child in children {
        nodes.insert(child.id.clone(), child);
    }
    Document {
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        fd_compatibility: None,
        schema_version: 42,
        color_management: None,
        raster_profile: None,
        id: "d".into(),
        name: "smart".into(),
        pages: vec![Page {
            guides: vec![],
            id: "p".into(),
            name: "P".into(),
            children: vec!["old".into(), "new".into()],
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        }],
        nodes: nodes.into(),
        fonts: BTreeMap::new(),
        animations: Vec::new(),
    }
}

fn rect(id: &str, x: f64) -> Node {
    let mut n = sample_node(id, "rectangle");
    n.name = "Shared".into();
    n.width = 100.;
    n.height = 40.;
    n.transform = Transform([1., 0., 0., 1., x, 10.]);
    n.fills = vec![serde_json::from_value(json!({"kind":"solid","color":"#000000"})).unwrap()];
    n
}

#[test]
fn matched_layer_visibility_fades_instead_of_flashing() {
    let mut old = rect("shared-old", 10.);
    let mut new = rect("shared-new", 110.);
    old.visible = false;
    old.opacity = 1.;
    new.visible = true;
    new.opacity = 1.;
    let doc = base_doc(vec![old, new]);
    let quarter = PlanTree::sample_document(&doc, "old", "new", 0.25).unwrap();
    let shared = &quarter.nodes["shared-new"];
    assert!(shared.visible);
    assert!(shared.opacity > 0.0 && shared.opacity < 0.5);
    let half = PlanTree::sample_document(&doc, "old", "new", 0.5).unwrap();
    assert!((half.nodes["shared-new"].opacity - 0.5).abs() < 1e-6);
    let end = PlanTree::sample_document(&doc, "old", "new", 1.0).unwrap();
    assert!(end.nodes["shared-new"].visible);
}

#[test]
fn paint_and_effect_visibility_step_at_halfway_and_compatible_fill_still_tweens() {
    let mut old = rect("shared-old", 10.);
    let mut new = rect("shared-new", 110.);
    old.fills[0].visible = true;
    new.fills[0].visible = false;
    new.fills[0].color = "#ffffff".into();
    let mut shadow: futureox_design_kernel::scene::Effect = serde_json::from_value(
        json!({"kind":"shadow","color":"#000000","radius":8,"x":0,"y":4,"spread":0}),
    )
    .unwrap();
    shadow.visible = true;
    new.effects = vec![shadow];
    let doc = base_doc(vec![old, new]);
    let quarter = PlanTree::sample_document(&doc, "old", "new", 0.25).unwrap();
    assert!(quarter.nodes["shared-new"].fills[0].visible);
    assert_ne!(quarter.nodes["shared-new"].fills[0].color, "#ffffff");
    let three_quarter = PlanTree::sample_document(&doc, "old", "new", 0.75).unwrap();
    assert!(!three_quarter.nodes["shared-new"].fills[0].visible);
}

#[test]
fn changed_text_still_tweens_geometry_and_same_text_tweens_run_color() {
    let mut old = sample_node("shared-old", "text");
    old.name = "Shared".into();
    old.kind = "text".into();
    old.width = 100.;
    old.height = 30.;
    old.transform = Transform([1., 0., 0., 1., 10., 10.]);
    old.text = "A".into();
    old.font_size = 20.;
    let mut new = sample_node("shared-new", "text");
    new.name = "Shared".into();
    new.kind = "text".into();
    new.width = 200.;
    new.height = 30.;
    new.transform = Transform([1., 0., 0., 1., 110., 10.]);
    new.text = "B".into();
    new.font_size = 20.;
    let doc = base_doc(vec![old, new]);
    let mid = PlanTree::sample_document(&doc, "old", "new", 0.5).unwrap();
    let text = &mid.nodes["shared-new"];
    assert_eq!(text.text, "B");
    assert!((text.width - 150.).abs() < 1e-6);
    assert!((text.transform.0[4] - 60.).abs() < 1e-6);

    let mut old_run = sample_node("shared-old", "text");
    old_run.name = "Shared".into();
    old_run.kind = "text".into();
    old_run.text = "Hi".into();
    old_run.text_runs =
        vec![serde_json::from_value(json!({"start":0,"end":2,"color":"#000000"})).unwrap()].into();
    let mut new_run = sample_node("shared-new", "text");
    new_run.name = "Shared".into();
    new_run.kind = "text".into();
    new_run.text = "Hi".into();
    new_run.text_runs =
        vec![serde_json::from_value(json!({"start":0,"end":2,"color":"#ffffff"})).unwrap()].into();
    let doc = base_doc(vec![old_run, new_run]);
    let mid = PlanTree::sample_document(&doc, "old", "new", 0.5).unwrap();
    let color = mid.nodes["shared-new"].text_runs[0]
        .color
        .as_deref()
        .unwrap();
    assert_ne!(color, "#000000");
    assert_ne!(color, "#ffffff");
}
