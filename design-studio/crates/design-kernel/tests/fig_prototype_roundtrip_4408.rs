//! Issue #4408: FIG prototype round trip keeps official transition/easing
//! types, large after-delay seconds, frame start points and canvas device.
use futureox_design_kernel::{fig, interop, scene::Document};
use serde_json::json;

fn roundtrip_doc() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "roundtrip-4408",
        "name": "Roundtrip 4408",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["a", "b"]}],
        "nodes": {
            "a": {"id": "a", "kind": "frame", "name": "Start", "width": 393.0, "height": 852.0, "children": ["go"]},
            "b": {"id": "b", "kind": "frame", "name": "Target", "width": 393.0, "height": 852.0},
            "go": {"id": "go", "kind": "rectangle", "name": "Go", "width": 80.0, "height": 40.0}
        },
        "designSystem": {
            "sketchContainers": {
                "figCanvasPrototypeDevices": {
                    "p": {
                        "type": "PRESET",
                        "size": {"x": 393.0, "y": 852.0},
                        "presetIdentifier": "APPLE_IPHONE_16_PRO",
                        "rotation": "NONE"
                    }
                }
            }
        },
        "prototype": {
            "flows": [{"id": "flow-1", "name": "Flow 1", "startNode": "a"}],
            "interactions": {
                "go": [
                    {
                        "trigger": "after-delay",
                        "delayMs": 25000,
                        "actions": [
                            {"kind": "navigate", "target": "b", "transitionStyle": "push-left", "durationMs": 300, "easingCurve": "gentle-spring"},
                            {"kind": "navigate", "target": "b", "transitionStyle": "move-in-left", "durationMs": 300, "easingCurve": "quick-spring"},
                            {"kind": "navigate", "target": "b", "transitionStyle": "slide-out-top", "durationMs": 300, "easingCurve": "bouncy-spring"},
                            {"kind": "navigate", "target": "b", "transitionStyle": "move-out-bottom", "durationMs": 300, "easingCurve": "slow-spring"}
                        ]
                    },
                    {
                        "trigger": "click",
                        "actions": [
                            {"kind": "navigate", "target": "b", "transitionStyle": "slide-left", "durationMs": 300, "easingCurve": "ease-out"}
                        ]
                    }
                ]
            }
        }
    }))
    .unwrap()
}

#[test]
fn prototype_fig_roundtrip_preserves_official_transitions_delay_and_device() {
    let doc = roundtrip_doc();
    doc.validate().expect("valid authored fixture");
    let bytes = fig::export_fig(&doc).expect("export fig");
    let files = interop::read_zip_public(&bytes).expect("fig zip");
    let message = fig::decode_canvas(&files["canvas.fig"]).expect("decode canvas");
    let changes = message["nodeChanges"].as_array().unwrap();
    let canvas = changes.iter().find(|n| n["type"] == "CANVAS").unwrap();
    assert!(canvas.get("flowStartingPoints").is_none());
    assert!(canvas.get("prototypeStartNodeID").is_none());
    assert_eq!(
        canvas["prototypeDevice"],
        json!({
            "type": "PRESET",
            "size": {"x": 393.0, "y": 852.0},
            "presetIdentifier": "APPLE_IPHONE_16_PRO",
            "rotation": "NONE"
        })
    );
    let start = changes.iter().find(|n| n["type"] == "FRAME" && n["name"] == "Start").unwrap();
    assert_eq!(
        start["prototypeStartingPoint"],
        json!({"name": "Flow 1", "description": "", "position": "!"})
    );
    let go = changes.iter().find(|n| n["name"] == "Go").unwrap();
    let events = go["prototypeInteractions"].as_array().unwrap();
    let delayed = events.iter().find(|e| e["event"]["interactionType"] == "AFTER_TIMEOUT").unwrap();
    assert_eq!(delayed["event"]["transitionTimeout"].as_f64().unwrap(), 25.0);
    let actions = delayed["actions"].as_array().unwrap();
    let kinds: Vec<_> = actions.iter().map(|a| a["transitionType"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["PUSH_FROM_RIGHT", "MOVE_FROM_RIGHT", "SLIDE_OUT_TO_TOP", "MOVE_OUT_TO_BOTTOM"]);
    let easings: Vec<_> = actions.iter().map(|a| a["easingType"].as_str().unwrap()).collect();
    assert_eq!(easings, ["GENTLE_SPRING", "SPRING_PRESET_ONE", "SPRING_PRESET_TWO", "SPRING_PRESET_THREE"]);
    let clicked = events.iter().find(|e| e["event"]["interactionType"] == "ON_CLICK").unwrap();
    assert_eq!(clicked["actions"][0]["transitionType"], "SLIDE_FROM_LEFT");
    assert_eq!(clicked["actions"][0]["easingType"], "OUT_CUBIC");

    let reopened = fig::import_fig_native(&bytes).expect("reimport fig");
    reopened.validate().expect("valid reimported document");
    let prototype = reopened.prototype.as_ref().unwrap();
    assert_eq!(prototype.flows.as_ref().unwrap()[0].name, "Flow 1");
    let start_node = reopened.nodes.values().find(|n| n.name == "Start").unwrap();
    let metadata = &reopened.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"];
    assert_eq!(
        metadata[&start_node.id]["bindings"]["prototypeDevicePreset"],
        "iphone-16-pro"
    );
    // A second export derives the same canvas device from the preserved preset.
    let again = fig::export_fig(&reopened).expect("re-export fig");
    let files = interop::read_zip_public(&again).expect("fig zip");
    let message = fig::decode_canvas(&files["canvas.fig"]).expect("decode canvas");
    let canvas = message["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["type"] == "CANVAS")
        .unwrap();
    assert_eq!(canvas["prototypeDevice"]["presetIdentifier"], "APPLE_IPHONE_16_PRO");
    let go_node = reopened.nodes.values().find(|n| n.name == "Go").unwrap();
    let events = &prototype.interactions[&go_node.id];
    let delayed = events.iter().find(|e| e.trigger == "after-delay").unwrap();
    assert_eq!(delayed.delay_ms, 25000);
    assert_eq!(
        delayed.actions.iter().map(|a| a.transition_style.as_deref().unwrap()).collect::<Vec<_>>(),
        ["push-left", "move-in-left", "slide-out-top", "move-out-bottom"]
    );
    assert_eq!(
        delayed.actions.iter().map(|a| a.easing_curve.as_deref().unwrap()).collect::<Vec<_>>(),
        ["gentle-spring", "quick-spring", "bouncy-spring", "slow-spring"]
    );
    let clicked = events.iter().find(|e| e.trigger == "click").unwrap();
    assert_eq!(clicked.actions[0].transition_style.as_deref(), Some("slide-left"));
    assert_eq!(clicked.actions[0].easing_curve.as_deref(), Some("ease-out"));
}


const SWAPS_FIXTURE: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping_swaps_and_instances.fig"
));

#[test]
fn instance_prototype_interactions_overrides_survive_rust_import_and_export() {
    let doc = fig::import_fig_native(SWAPS_FIXTURE).expect("import fixture");
    doc.validate().expect("valid imported fixture");
    let normalized = doc
        .nodes
        .values()
        .filter(|node| {
            node.instance.as_ref().is_some_and(|instance| {
                instance.overrides.values().any(|fields| {
                    fields
                        .get("prototypeInteractions")
                        .and_then(|value| value.as_array())
                        .is_some_and(|items| {
                            items.iter().all(|item| item.get("trigger").is_some() && item.get("event").is_none())
                        })
                })
            })
        })
        .count();
    assert!(normalized > 0, "instance prototypeInteractions overrides must be normalized");
    let deleted = doc.nodes.values().filter(|node| {
        node.instance.as_ref().is_some_and(|instance| {
            instance
                .overrides
                .get("$root")
                .and_then(|fields| fields.get("prototypeInteractions"))
                .and_then(|value| value.as_array())
                .is_some_and(Vec::is_empty)
        })
    }).count();
    assert!(deleted > 0, "deleted root override stays an explicit empty interaction list");
    let bytes = fig::export_fig(&doc).expect("export fixture");
    let reopened = fig::import_fig_native(&bytes).expect("reimport fixture");
    reopened.validate().expect("valid round-tripped fixture");
}
