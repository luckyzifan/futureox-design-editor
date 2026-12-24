//! Regression coverage for #6049 prototype scroll/reset-video fields and
//! #6050 40-mode collections plus hiddenFromPublishing FIG round-trip.
use futureox_design_kernel::{fig, scene::Document};
use serde_json::{Value, json};

fn mode_collection(mode_count: usize) -> Document {
    let modes: Vec<String> = (0..mode_count).map(|i| format!("M{i:02}")).collect();
    let values: serde_json::Map<String, Value> = modes
        .iter()
        .enumerate()
        .map(|(i, mode)| (mode.clone(), json!(i as f64 + 0.5)))
        .collect();
    serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "modes-doc",
        "name": "Modes",
        "pages": [{"id": "page-1", "name": "Page", "background": "#ffffff", "children": ["frame-1"]}],
        "nodes": {"frame-1": {"id": "frame-1", "kind": "frame", "width": 100.0, "height": 80.0}},
        "designSystem": {
            "collections": {"wide": {"name": "Wide", "modes": modes, "defaultMode": "M00"}},
            "variables": {"gap": {
                "name": "Gap", "kind": "number", "collection": "wide", "values": values
            }},
            "activeModes": {"wide": "M00"}
        }
    }))
    .unwrap()
}

#[test]
fn forty_modes_round_trip_and_41_modes_fail_closed() {
    let doc = mode_collection(40);
    doc.validate().expect("40 modes are admitted");
    let bytes = fig::export_fig(&doc).unwrap();
    let (tree, _, _) = fig::read_fig(&bytes).unwrap();
    let set = tree["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["type"] == "VARIABLE_SET")
        .expect("VARIABLE_SET record");
    assert_eq!(set["variableSetModes"].as_array().unwrap().len(), 40);
    let reopened = fig::import_fig_native(&bytes).unwrap();
    reopened.validate().unwrap();
    let collection = reopened
        .design_system
        .as_ref()
        .unwrap()
        .collections
        .values()
        .find(|collection| collection.name == "Wide")
        .unwrap();
    assert_eq!(collection.modes.len(), 40);
    assert_eq!(collection.modes.last().map(String::as_str), Some("M39"));

    let invalid = mode_collection(41);
    assert_eq!(invalid.validate().unwrap_err(), "Invalid collection modes");
}

#[test]
fn prototype_scroll_offset_reset_video_and_hidden_from_publishing_round_trip() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "hidden-doc",
        "name": "Hidden",
        "pages": [{"id": "page-1", "name": "Page", "background": "#ffffff", "children": ["frame-1"]}],
        "nodes": {
            "frame-1": {"id": "frame-1", "kind": "frame", "width": 200.0, "height": 200.0, "children": ["button-1"]},
            "button-1": {"id": "button-1", "name":"Trigger", "kind": "rectangle", "width": 40.0, "height": 24.0}
        },
        "designSystem": {
            "collections": {"private": {
                "name": "Private", "modes": ["Only"], "defaultMode": "Only", "hiddenFromPublishing": true
            }},
            "variables": {"secret": {
                "name": "Secret", "kind": "number", "collection": "private",
                "values": {"Only": 7.0}, "hiddenFromPublishing": true
            }},
            "styles": {"secret-style": {
                "name": "Secret style", "kind": "paint",
                "value": [{"kind": "solid", "color": "#ff0000"}], "hiddenFromPublishing": true
            }},
            "activeModes": {"private": "Only"}
        },
        "prototype": {"interactions": {"button-1": [{
            "trigger": "click",
            "actions": [{
                "kind": "scroll-to",
                "target": "frame-1",
                "scrollOffset": {"x": 12.5, "y": -4.0},
                "transitionResetVideoPosition": true
            }]
        }]}}
    }))
    .unwrap();
    doc.validate().unwrap();
    let bytes = fig::export_fig(&doc).unwrap();
    let (tree, _, _) = fig::read_fig(&bytes).unwrap();
    let records = tree["nodeChanges"].as_array().unwrap();
    let set = records
        .iter()
        .find(|node| node["type"] == "VARIABLE_SET")
        .expect("VARIABLE_SET");
    let variable = records
        .iter()
        .find(|node| node["type"] == "VARIABLE")
        .expect("VARIABLE");
    let style = records
        .iter()
        .find(|node| node["styleType"] == "FILL")
        .expect("FILL style");
    assert_eq!(set["isPublishable"], json!(false));
    assert_eq!(variable["isPublishable"], json!(false));
    assert_eq!(style["isPublishable"], json!(false));
    let action = records
        .iter()
        .filter_map(|node| node.get("prototypeInteractions"))
        .flat_map(|interactions| interactions.as_array().unwrap())
        .flat_map(|interaction| interaction["actions"].as_array().unwrap())
        .find(|action| action.get("extraScrollOffset").is_some())
        .expect("scroll action");
    assert_eq!(action["extraScrollOffset"], json!({"x": 12.5, "y": -4.0}));
    assert_eq!(action["transitionResetVideoPosition"], json!(true));

    let reopened = fig::import_fig_native(&bytes).unwrap();
    reopened.validate().unwrap();
    let system = reopened.design_system.as_ref().unwrap();
    // A native FIG import assigns fresh IDs. Verify semantic ownership and
    // visibility on the imported records, not the test source's private IDs.
    let (collection_id, collection) = system
        .collections
        .iter()
        .find(|(_, c)| c.name == "Private")
        .unwrap();
    let variable = system
        .variables
        .values()
        .find(|v| v.name == "Secret")
        .unwrap();
    let style = system
        .styles
        .values()
        .find(|v| v.name == "Secret style")
        .unwrap();
    assert!(collection.hidden_from_publishing);
    assert_eq!(&variable.collection, collection_id);
    assert!(variable.hidden_from_publishing);
    assert!(style.hidden_from_publishing);
    let source = reopened
        .nodes
        .values()
        .find(|node| node.name == "Trigger")
        .unwrap();
    let imported_action =
        &reopened.prototype.as_ref().unwrap().interactions[&source.id][0].actions[0];
    assert_eq!(imported_action.kind, "scroll-to");
    assert_eq!(imported_action.scroll_offset.as_ref().unwrap().x, 12.5);
    assert_eq!(imported_action.scroll_offset.as_ref().unwrap().y, -4.0);
    assert_eq!(imported_action.transition_reset_video_position, Some(true));
}
