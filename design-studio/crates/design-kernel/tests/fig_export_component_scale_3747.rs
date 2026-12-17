//! Issue #3747: large imported component libraries with thousands of
//! components, instances and overrides must export to native `.fig` in linear
//! time. The regression fixture mirrors the Carbon White shape (many component
//! masters and descendants, root and child overrides, layout overrides, plus
//! unreferenced page layers standing in for resolved instance children) without
//! committing the external 2.1 MB archive.
use futureox_design_kernel::fig;
use futureox_design_kernel::scene::{BoardContent, Document};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::time::Duration;

fn solid() -> Value {
    json!([{"kind":"solid","color":"#161616","opacity":1.0,"visible":true,"blend":"normal"}])
}

fn carbon_like_document(
    components: usize,
    children_each: usize,
    instances: usize,
    page_padding: usize,
) -> Document {
    let mut nodes = Map::new();
    let mut page_children = Vec::new();
    let mut component_ids = Vec::with_capacity(components);
    for c in 0..components {
        let component_id = format!("component-{c}");
        let mut child_ids = Vec::with_capacity(children_each);
        for j in 0..children_each {
            let child_id = format!("component-{c}-child-{j}");
            let child = match j % 4 {
                0 => json!({
                    "id": child_id, "name": format!("label-{c}-{j}"), "kind": "text",
                    "text": format!("Label {c}"), "fontSize": 12.0,
                    "width": 80.0, "height": 16.0, "componentKey": format!("child-{j}")
                }),
                2 => json!({
                    "id": child_id, "name": format!("frame-{c}-{j}"), "kind": "frame",
                    "width": 80.0, "height": 20.0, "componentKey": format!("child-{j}"),
                    "fills": []
                }),
                _ => json!({
                    "id": child_id, "name": format!("shape-{c}-{j}"), "kind": "rectangle",
                    "width": 80.0, "height": 20.0, "componentKey": format!("child-{j}"),
                    "fills": solid()
                }),
            };
            nodes.insert(child_id.clone(), child);
            child_ids.push(Value::String(child_id));
        }
        nodes.insert(
            component_id.clone(),
            json!({
                "id": component_id, "name": format!("Component {c}"), "kind": "frame",
                "width": 200.0, "height": 100.0, "children": child_ids,
                "component": {"variants": {}, "properties": {}}
            }),
        );
        page_children.push(Value::String(component_id.clone()));
        component_ids.push(component_id);
    }
    for i in 0..instances {
        let instance_id = format!("instance-{i}");
        let component_id = &component_ids[i % components];
        let mut overrides = Map::new();
        overrides.insert(
            "$root".into(),
            json!({
                "name": format!("Instance {i}"), "width": 180.0, "height": 90.0,
                "fills": solid()
            }),
        );
        let mut child_override = Map::new();
        child_override.insert("fills".into(), solid());
        child_override.insert("name".into(), json!(format!("Child {i}")));
        child_override.insert("width".into(), json!(120.0));
        child_override.insert("height".into(), json!(24.0));
        overrides.insert(
            format!("child-{}", 1 % children_each.max(1)),
            Value::Object(child_override),
        );
        if i % 5 == 0 {
            overrides.insert(
                format!("child-{}", 0),
                json!({"text": format!("Override {i}"), "fontSize": 14.0}),
            );
        }
        if i % 10 == 0 && children_each >= 3 {
            overrides.insert(
                format!("child-{}", 2),
                json!({
                    "layout": {"mode":"vertical","gap":6.0,"lineGap":2.0,
                        "padding":[1.0,2.0,3.0,4.0],"wrap":false,"justify":"start",
                        "align":"center","columns":1,"fillRows":false},
                    "sizing": {"width":"fill","height":"fixed","minWidth":0.01,
                        "minHeight":0.01,"maxWidth":1e7,"maxHeight":1e7,"absolute":false,
                        "alignSelf":null,"columnSpan":1,"rowSpan":1},
                    "constraints": {"horizontal":"end","vertical":"center"}
                }),
            );
        }
        nodes.insert(
            instance_id.clone(),
            json!({
                "id": instance_id, "name": format!("Instance {i}"), "kind": "frame",
                "width": 200.0, "height": 100.0,
                "instance": {"componentId": component_id, "overrides": overrides,
                    "propertyValues": {}},
                "children": []
            }),
        );
        page_children.push(Value::String(instance_id));
    }
    for p in 0..page_padding {
        let id = format!("page-layer-{p}");
        nodes.insert(
            id.clone(),
            json!({
                "id": id, "name": format!("Page layer {p}"), "kind": "rectangle",
                "width": 10.0, "height": 10.0, "fills": []
            }),
        );
        page_children.push(Value::String(id));
    }
    serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "carbon-like-3747",
        "name": "Carbon-like component library",
        "rasterProfile": "analytic",
        "pages": [{"id": "page-3747", "name": "Elements", "background": "#ffffff",
            "children": page_children}],
        "nodes": nodes
    }))
    .expect("valid Carbon-like fixture")
}

fn export_with_timeout(doc: Document, timeout: Duration) -> Vec<u8> {
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        let _ = tx.send(fig::export_fig(&doc).map_err(|error| error.to_string()));
    });
    match rx.recv_timeout(timeout) {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(error)) => panic!("Carbon-like FIG export failed: {error}"),
        Err(RecvTimeoutError::Timeout) => {
            panic!("Carbon-like FIG export exceeded {timeout:?} bounded timeout")
        }
        Err(RecvTimeoutError::Disconnected) => {
            panic!("Carbon-like FIG export thread terminated without a result")
        }
    }
}

#[test]
fn carbon_like_components_instances_and_overrides_export_within_bounded_timeout() {
    let components = 3500;
    let children_each = 4;
    let instances = 6000;
    let page_padding = 18000;
    let doc = carbon_like_document(components, children_each, instances, page_padding);
    doc.validate().expect("fixture validates");

    let bytes = export_with_timeout(doc, Duration::from_secs(20));
    assert!(bytes.starts_with(b"PK"), "expected a ZIP .fig archive");
    let (tree, _, _) = fig::read_fig(&bytes).expect("exported archive decodes");
    let rows = tree["nodeChanges"].as_array().expect("nodeChanges");
    let mut symbols = 0usize;
    let mut instances_exported = 0usize;
    let mut overrides = 0usize;
    for row in rows {
        if row["type"] == "SYMBOL" {
            symbols += 1;
        }
        if row["type"] == "INSTANCE" {
            instances_exported += 1;
            overrides += row["symbolData"]["symbolOverrides"]
                .as_array()
                .map_or(0, Vec::len);
        }
    }
    assert_eq!(symbols, components, "every component master must survive");
    assert_eq!(
        instances_exported, instances,
        "every component instance must survive"
    );
    assert!(
        overrides >= instances * 2,
        "root and child overrides must not be dropped: {overrides}"
    );
}

#[test]
fn unsupported_whiteboard_content_still_surfaces_an_error() {
    let mut doc = carbon_like_document(4, 2, 8, 16);
    let board_id = "whiteboard-control".to_string();
    let mut board: futureox_design_kernel::scene::Node = serde_json::from_value(json!({
        "id": board_id, "name": "Sticky", "kind": "frame",
        "width": 120.0, "height": 80.0, "children": []
    }))
    .expect("whiteboard control node");
    board.board = Some(Box::new(BoardContent {
        language: None,
        kind: "sticky".into(),
        rows: None,
        columns: None,
    }));
    doc.nodes.insert(board_id.clone(), board);
    doc.pages[0].children.push(board_id);
    let before = serde_json::to_vec(&doc).expect("serialize fixture");
    let error = fig::export_fig(&doc).expect_err("unsupported board must fail closed");
    assert!(
        error
            .to_string()
            .contains("FIG export cannot preserve whiteboard sticky content"),
        "unexpected error: {error}"
    );
    assert_eq!(
        serde_json::to_vec(&doc).expect("serialize fixture"),
        before,
        "failed export must not mutate the source document"
    );
}

#[test]
fn unresolved_component_override_still_fails_closed() {
    let mut doc = carbon_like_document(2, 2, 2, 4);
    let fields: BTreeMap<String, Value> = BTreeMap::from([("opacity".into(), json!(0.5))]);
    doc.nodes
        .get_mut("instance-0")
        .expect("instance")
        .instance
        .as_mut()
        .expect("instance data")
        .overrides
        .insert("missing-template-key".into(), fields);
    let error = fig::export_fig(&doc).expect_err("unresolved override must fail closed");
    assert!(
        error
            .to_string()
            .contains("FIG cannot locate component override missing-template-key"),
        "unexpected error: {error}"
    );
}
