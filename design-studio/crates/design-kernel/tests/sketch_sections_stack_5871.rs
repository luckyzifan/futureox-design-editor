use futureox_design_kernel::{
    font::Fonts,
    interop::{export_sketch, import_sketch_report, read_zip_public},
    layout,
    scene::Document,
};
use serde_json::{Value, json};

fn section_stack_doc() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 31,
        "id": "d",
        "name": "Section stack",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["section"]}],
        "nodes": {
            "section": {
                "id": "section", "kind": "section", "name": "Stack Section",
                "width": 300, "height": 120, "clip": true,
                "layout": {
                    "mode": "horizontal", "gap": 8, "padding": [0, 0, 0, 0],
                    "justify": "start", "align": "start",
                    "stackingOrder": "last-on-top"
                },
                "children": ["a", "b"]
            },
            "a": {"id": "a", "kind": "rectangle", "name": "A", "width": 50, "height": 30},
            "b": {"id": "b", "kind": "rectangle", "name": "B", "width": 50, "height": 30}
        }
    }))
    .unwrap()
}

fn first_page_layer(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    let (_, page) = files
        .iter()
        .find(|(name, _)| name.starts_with("pages/"))
        .unwrap();
    let page: Value = serde_json::from_slice(page).unwrap();
    page["layers"][0].clone()
}

#[test]
fn section_stack_layout_clip_and_stacking_survive_sketch_roundtrip() {
    let fonts = Fonts::new();
    let mut doc = section_stack_doc();
    layout::resolve(&mut doc, &fonts).unwrap();
    let archive = export_sketch(&doc).unwrap();
    let layer = first_page_layer(&archive);
    assert_eq!(layer["groupBehavior"], 4);
    assert_eq!(
        layer["groupLayout"]["_class"],
        "MSImmutableFlexGroupLayout"
    );
    assert_eq!(layer["groupLayout"]["flexDirection"], 0);
    assert_eq!(layer["groupLayout"]["stackingOrder"], 1);
    assert_eq!(layer["clippingBehavior"], 1);
    let archived: Vec<&str> = layer["layers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|child| child["name"].as_str().unwrap())
        .collect();
    // LastOnTop archives the flow in reverse paint order...
    assert_eq!(archived, vec!["B", "A"]);

    let reopened = import_sketch_report(&archive).unwrap().document;
    let section = &reopened.nodes["section"];
    let restored = section.layout.as_ref().expect("stack layout restored");
    assert_eq!(restored.mode, layout::Flow::Horizontal);
    assert_eq!(
        restored.stacking_order,
        Some(layout::StackingOrder::LastOnTop)
    );
    // ...and import reverses it back to painter order because stackingOrder
    // survived alongside the preserved FlexGroupLayout.
    assert_eq!(section.children, vec!["a".to_string(), "b".to_string()]);
    assert!(section.clip);

    // A second export stays stable instead of permanently inverting the stack.
    let again = export_sketch(&reopened).unwrap();
    let layer = first_page_layer(&again);
    assert_eq!(
        layer["groupLayout"]["_class"],
        "MSImmutableFlexGroupLayout"
    );
    assert_eq!(layer["groupLayout"]["stackingOrder"], 1);
    assert_eq!(layer["clippingBehavior"], 1);
    let names: Vec<&str> = layer["layers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|child| child["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, vec!["B", "A"]);
}

#[test]
fn section_stack_unclipped_and_first_on_top_survive_sketch_roundtrip() {
    let fonts = Fonts::new();
    let mut doc = section_stack_doc();
    {
        let section = doc.nodes.get_mut("section").unwrap();
        section.clip = false;
        section.children = vec!["b".to_string(), "a".to_string()];
        let layout = section.layout.as_mut().unwrap();
        layout.stacking_order = Some(layout::StackingOrder::FirstOnTop);
    }
    layout::resolve(&mut doc, &fonts).unwrap();
    let archive = export_sketch(&doc).unwrap();
    let layer = first_page_layer(&archive);
    assert_eq!(layer["groupLayout"]["_class"], "MSImmutableFlexGroupLayout");
    assert_eq!(layer["groupLayout"]["stackingOrder"], 0);
    assert_eq!(layer["clippingBehavior"], 0);
    let names: Vec<&str> = layer["layers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|child| child["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, vec!["B", "A"]);

    let reopened = import_sketch_report(&archive).unwrap().document;
    let section = &reopened.nodes["section"];
    assert!(!section.clip);
    assert_eq!(section.children, vec!["b".to_string(), "a".to_string()]);
    let restored = section.layout.as_ref().expect("stack layout restored");
    assert_eq!(restored.mode, layout::Flow::Horizontal);
    assert_eq!(
        restored.stacking_order,
        Some(layout::StackingOrder::FirstOnTop)
    );
}
