use super::*;
use serde_json::json;

fn frames() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 1,
        "id": "d",
        "name": "P",
        "pages": [{"id": "fig-0-1", "name": "Page", "background": "#ffffff", "children": ["fig-1-2", "fig-1-3"]}],
        "nodes": {
            "fig-1-2": {"id": "fig-1-2", "kind": "frame", "name": "Frame 2", "width": 125.0, "height": 100.0},
            "fig-1-3": {"id": "fig-1-3", "kind": "frame", "name": "Frame 3", "width": 100.0, "height": 80.0}
        }
    }))
    .unwrap()
}

#[test]
fn two_named_starts_and_instant_click_become_playable() {
    let mut doc = frames();
    let mut records = BTreeMap::new();
    records.insert(
        "fig-0-1".into(),
        json!({"guid": {"sessionID": 0, "localID": 1}, "type": "CANVAS"}),
    );
    records.insert(
        "fig-1-2".into(),
        json!({
            "guid": {"sessionID": 1, "localID": 2},
            "type": "FRAME",
            "prototypeStartingPoint": {"name": "Details QA", "description": "", "position": "!"},
            "prototypeInteractions": [{
                "event": {"interactionType": "ON_CLICK"},
                "actions": [{
                    "transitionNodeID": {"sessionID": 1, "localID": 3},
                    "connectionType": "INTERNAL_NODE",
                    "navigationType": "NAVIGATE",
                    "transitionType": "INSTANT_TRANSITION",
                    "transitionDuration": 0
                }]
            }]
        }),
    );
    records.insert(
        "fig-1-3".into(),
        json!({
            "guid": {"sessionID": 1, "localID": 3},
            "type": "FRAME",
            "prototypeStartingPoint": {"name": "Flow 1", "description": "", "position": "\""}
        }),
    );
    let installed = install_fig_prototype(&mut doc, &records);
    doc.schema_version = doc.schema_version.max(installed.schema_floor);
    assert!(doc.validate().is_ok(), "{:?}", doc.validate());
    let prototype = doc.prototype.as_ref().unwrap();
    let flows = prototype.flows.as_ref().unwrap();
    assert_eq!(flows[0].name, "Details QA");
    assert_eq!(flows[0].start_node, "fig-1-2");
    assert_eq!(flows[1].name, "Flow 1");
    assert_eq!(flows[1].start_node, "fig-1-3");
    let click = &prototype.interactions["fig-1-2"][0];
    assert_eq!(click.trigger, "click");
    assert_eq!(click.actions[0].kind, "navigate");
    assert_eq!(click.actions[0].target.as_deref(), Some("fig-1-3"));
    assert_eq!(click.actions[0].transition_style.as_deref(), Some("none"));
    assert_eq!(click.actions[0].duration_ms, 0);
    assert!(doc.nodes["fig-1-2"].bindings.get("prototypeFlow").is_none());
    assert!(installed.schema_floor >= 35);
    let encoded =
        crate::binfmt::encode_authored_json(&serde_json::to_string(&doc).unwrap()).unwrap();
    let reopened = crate::binfmt::decode(&encoded).unwrap();
    assert_eq!(reopened.prototype, doc.prototype);
}

#[test]
fn missing_destination_stays_a_source_receipt() {
    let mut doc = frames();
    let mut records = BTreeMap::new();
    records.insert("fig-1-2".into(), json!({
        "guid": {"sessionID": 1, "localID": 2},
        "prototypeInteractions": [
            {"event": {"interactionType": "ON_CLICK"}, "actions": [{
                "transitionNodeID": {"sessionID": 1, "localID": 9},
                "navigationType": "NAVIGATE", "transitionType": "DISSOLVE", "transitionDuration": 0.3
            }]},
            {"event": {"interactionType": "MOUSE_ENTER"}, "actions": [], "isDeleted": true}
        ]
    }));
    let installed = install_fig_prototype(&mut doc, &records);
    assert!(doc.prototype.is_none());
    assert_eq!(installed.schema_floor, 1);
    let stored: Vec<Value> =
        serde_json::from_str(doc.nodes["fig-1-2"].bindings.get("prototypeFlow").unwrap()).unwrap();
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0]["trigger"], "ON_CLICK");
    assert_eq!(stored[0]["destinationId"], "fig-1-9");
    assert_eq!(stored[0]["navigation"], "NAVIGATE");
    assert_eq!(stored[0]["transition"], "DISSOLVE");
    assert!((stored[0]["duration"].as_f64().unwrap() - 0.3).abs() < 1e-6);
}

#[test]
fn drag_key_pointer_and_maintained_hover_are_independent() {
    let mut doc = frames();
    let mut records = BTreeMap::new();
    records.insert("fig-1-2".into(), json!({
        "guid": {"sessionID": 1, "localID": 2},
        "prototypeInteractions": [
            {"event": {"interactionType": "DRAG"}, "actions": [{"navigationType": "NAVIGATE", "transitionType": "INSTANT_TRANSITION", "transitionNodeID": {"sessionID": 1, "localID": 3}}]},
            {"event": {"interactionType": "ON_KEY_DOWN", "keyTrigger": {"keyCodes": [13], "triggerDevice": "KEYBOARD"}}, "actions": [{"navigationType": "NAVIGATE", "transitionType": "INSTANT_TRANSITION", "transitionNodeID": {"sessionID": 1, "localID": 3}}]},
            {"event": {"interactionType": "MOUSE_DOWN"}, "actions": [{"connectionType": "BACK"}]},
            {"event": {"interactionType": "MOUSE_UP"}, "actions": [{"connectionType": "CLOSE"}]},
            {"event": {"interactionType": "ON_HOVER", "interactionMaintained": true}, "actions": [{"navigationType": "NAVIGATE", "transitionType": "INSTANT_TRANSITION", "transitionNodeID": {"sessionID": 1, "localID": 3}}]},
            {"event": {"interactionType": "ON_PRESS", "interactionMaintained": true}, "actions": [{"navigationType": "OVERLAY", "transitionType": "DISSOLVE", "transitionDuration": 0.2, "transitionNodeID": {"sessionID": 1, "localID": 3}}]},
            {"event": {"interactionType": "MOUSE_ENTER"}, "actions": [{"navigationType": "SCROLL_TO", "transitionNodeID": {"sessionID": 1, "localID": 3}}]},
            {"event": {"interactionType": "MOUSE_LEAVE"}, "actions": [{"connectionType": "BACK"}]},
            {"event": {"interactionType": "AFTER_TIMEOUT", "transitionTimeout": 0.4}, "actions": [{"navigationType": "NAVIGATE", "transitionType": "INSTANT_TRANSITION", "transitionNodeID": {"sessionID": 1, "localID": 3}}]}
        ]
    }));
    let installed = install_fig_prototype(&mut doc, &records);
    doc.schema_version = installed.schema_floor;
    assert!(
        doc.nodes["fig-1-2"].bindings.get("prototypeFlow").is_none(),
        "unplayable receipt {}",
        doc.nodes["fig-1-2"]
            .bindings
            .get("prototypeFlow")
            .unwrap_or(&String::new())
    );
    assert!(
        doc.validate().is_ok(),
        "{:?} notes={:?}",
        doc.validate(),
        installed.notes
    );
    let events = &doc.prototype.as_ref().unwrap().interactions["fig-1-2"];
    let triggers: Vec<_> = events.iter().map(|event| event.trigger.as_str()).collect();
    assert_eq!(
        triggers,
        [
            "drag",
            "key",
            "mouse-down",
            "mouse-up",
            "while-hovering",
            "while-pressing",
            "hover",
            "leave",
            "after-delay"
        ]
    );
    assert_eq!(events[1].key.as_deref(), Some("Enter"));
    assert_eq!(events[2].actions[0].kind, "back");
    assert_eq!(events[3].actions[0].kind, "close-overlay");
    assert_eq!(events[4].end_actions.as_ref().unwrap()[0].kind, "back");
    assert_eq!(events[5].actions[0].kind, "overlay");
    assert_eq!(
        events[5].end_actions.as_ref().unwrap()[0].kind,
        "close-overlay"
    );
    assert_eq!(events[5].actions[0].transition_style.as_deref(), Some("dissolve"));
    assert_eq!(events[5].actions[0].duration_ms, 200);
    assert_eq!(events[6].trigger, "hover");
    assert!(events[6].end_actions.is_none());
    assert_eq!(events[8].delay_ms, 400);
    assert!(doc.nodes["fig-1-2"].bindings.get("prototypeFlow").is_none());
}

#[test]
fn change_to_swap_overlay_safe_url_variables_and_conditional_become_playable() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 1,
        "id": "d",
        "name": "FIG Prototype 1509",
        "pages": [{
            "id": "fig-0-1",
            "name": "Page",
            "background": "#ffffff",
            "children": ["fig-1-2", "fig-1-3", "fig-1-4", "fig-1-5", "fig-1-10"]
        }],
        "nodes": {
            "fig-1-2": {"id": "fig-1-2", "kind": "frame", "name": "Screen 1", "width": 320.0, "height": 240.0, "children": ["fig-1-20", "fig-1-21"]},
            "fig-1-20": {"id": "fig-1-20", "kind": "frame", "name": "CTA", "width": 100.0, "height": 40.0},
            "fig-1-21": {"id": "fig-1-21", "kind": "frame", "name": "LinkBtn", "width": 80.0, "height": 32.0},
            "fig-1-3": {"id": "fig-1-3", "kind": "frame", "name": "Screen 2", "width": 320.0, "height": 240.0},
            "fig-1-4": {"id": "fig-1-4", "kind": "frame", "name": "Overlay A", "width": 180.0, "height": 120.0},
            "fig-1-5": {"id": "fig-1-5", "kind": "frame", "name": "Overlay B", "width": 180.0, "height": 120.0},
            "fig-1-10": {"id": "fig-1-10", "kind": "frame", "name": "Toggle", "width": 200.0, "height": 80.0, "children": ["fig-1-11", "fig-1-12", "fig-1-13"]},
            "fig-1-11": {"id": "fig-1-11", "kind": "frame", "name": "State=Off", "width": 60.0, "height": 32.0},
            "fig-1-12": {"id": "fig-1-12", "kind": "frame", "name": "State=On", "width": 60.0, "height": 32.0},
            "fig-1-13": {"id": "fig-1-13", "kind": "frame", "name": "State=Hover", "width": 60.0, "height": 32.0}
        }
    }))
    .unwrap();

    let mut records = BTreeMap::new();
    records.insert(
        "fig-0-1".into(),
        json!({"guid": {"sessionID": 0, "localID": 1}, "type": "CANVAS"}),
    );
    // Variable Set & Variables (simulating pre-import_variables ordering in fig.rs)
    records.insert(
        "fig-9-1".into(),
        json!({
            "guid": {"sessionID": 9, "localID": 1},
            "type": "VARIABLE_SET",
            "key": "theme-set",
            "name": "Theme",
            "variableSetModes": [
                {"id": {"sessionID": 9, "localID": 10}, "name": "Light"},
                {"id": {"sessionID": 9, "localID": 11}, "name": "Dark"}
            ]
        }),
    );
    records.insert(
        "fig-9-2".into(),
        json!({
            "guid": {"sessionID": 9, "localID": 2},
            "type": "VARIABLE",
            "key": "var-count-key",
            "name": "Count",
            "variableResolvedType": "FLOAT",
            "variableSetID": {"sessionID": 9, "localID": 1}
        }),
    );
    records.insert(
        "fig-9-3".into(),
        json!({
            "guid": {"sessionID": 9, "localID": 3},
            "type": "VARIABLE",
            "name": "Unlocked",
            "variableResolvedType": "BOOLEAN",
            "variableSetID": {"sessionID": 9, "localID": 1}
        }),
    );
    records.insert(
        "fig-9-4".into(),
        json!({
            "guid": {"sessionID": 9, "localID": 4},
            "type": "VARIABLE",
            "name": "Label",
            "variableResolvedType": "STRING",
            "variableSetID": {"sessionID": 9, "localID": 1}
        }),
    );

    // Interactive Component Set variants (SYMBOL records before components::import runs)
    records.insert(
        "fig-1-10".into(),
        json!({"guid": {"sessionID": 1, "localID": 10}, "type": "FRAME", "isStateGroup": true}),
    );
    records.insert(
        "fig-1-11".into(),
        json!({
            "guid": {"sessionID": 1, "localID": 11},
            "type": "SYMBOL",
            "prototypeInteractions": [
                {
                    "event": {"interactionType": "ON_CLICK"},
                    "actions": [{
                        "connectionType": "INTERNAL_NODE",
                        "navigationType": "SWAP_STATE",
                        "transitionNodeID": {"sessionID": 1, "localID": 12},
                        "transitionType": "SMART_ANIMATE",
                        "transitionDuration": 0.25,
                        "easingType": "EASE_OUT",
                        "transitionShouldSmartAnimate": true
                    }]
                },
                {
                    "event": {"interactionType": "ON_HOVER", "interactionMaintained": true},
                    "actions": [{
                        "connectionType": "INTERNAL_NODE",
                        "navigationType": "CHANGE_TO",
                        "transitionNodeID": {"sessionID": 1, "localID": 13},
                        "transitionType": "DISSOLVE",
                        "transitionDuration": 0.15
                    }]
                }
            ]
        }),
    );
    records.insert(
        "fig-1-12".into(),
        json!({
            "guid": {"sessionID": 1, "localID": 12},
            "type": "SYMBOL",
            "prototypeInteractions": [{
                "event": {"interactionType": "ON_CLICK"},
                "actions": [{
                    "navigationType": "SWAP_STATE",
                    "transitionNodeID": {"sessionID": 1, "localID": 11},
                    "transitionType": "INSTANT_TRANSITION"
                }]
            }]
        }),
    );
    records.insert(
        "fig-1-13".into(),
        json!({"guid": {"sessionID": 1, "localID": 13}, "type": "SYMBOL"}),
    );

    // Screen 1 flow + CTA with SET_VARIABLE + SET_VARIABLE_MODE + CONDITIONAL
    records.insert(
        "fig-1-2".into(),
        json!({
            "guid": {"sessionID": 1, "localID": 2},
            "type": "FRAME",
            "prototypeStartingPoint": {"name": "Main", "position": "!"}
        }),
    );
    records.insert("fig-1-20".into(), json!({
        "guid": {"sessionID": 1, "localID": 20},
        "type": "FRAME",
        "prototypeInteractions": [{
            "event": {"interactionType": "ON_CLICK"},
            "actions": [
                {
                    "connectionType": "SET_VARIABLE",
                    "targetVariable": {"id": {"assetRef": {"key": "var-count-key"}}},
                    "targetVariableData": {
                        "dataType": "EXPRESSION",
                        "value": {
                            "expressionValue": {
                                "expressionFunction": "ADDITION",
                                "expressionArguments": [
                                    {"dataType": "ALIAS", "value": {"alias": {"guid": {"sessionID": 9, "localID": 2}}}},
                                    {"dataType": "FLOAT", "value": {"floatValue": 1.0}}
                                ]
                            }
                        }
                    }
                },
                {
                    "connectionType": "SET_VARIABLE",
                    "targetVariableID": {"sessionID": 9, "localID": 4},
                    "targetVariableData": {
                        "dataType": "EXPRESSION",
                        "value": {
                            "expressionValue": {
                                "expressionFunction": "ADDITION",
                                "expressionArguments": [
                                    {"dataType": "STRING", "value": {"textValue": "Step: "}},
                                    {"dataType": "STRING", "value": {"textValue": "Ready"}}
                                ]
                            }
                        }
                    }
                },
                {
                    "connectionType": "CONDITIONAL",
                    "conditionalActions": [
                        {
                            "condition": {
                                "dataType": "EXPRESSION",
                                "value": {
                                    "expressionValue": {
                                        "expressionFunction": "GREATER_THAN_OR_EQUAL",
                                        "expressionArguments": [
                                            {"dataType": "ALIAS", "value": {"alias": {"guid": {"sessionID": 9, "localID": 2}}}},
                                            {"dataType": "FLOAT", "value": {"floatValue": 2.0}}
                                        ]
                                    }
                                }
                            },
                            "actions": [
                                {
                                    "connectionType": "SET_VARIABLE",
                                    "targetVariableID": {"sessionID": 9, "localID": 3},
                                    "targetVariableData": {"dataType": "BOOLEAN", "value": {"boolValue": true}}
                                },
                                {
                                    "connectionType": "INTERNAL_NODE",
                                    "navigationType": "NAVIGATE",
                                    "transitionNodeID": {"sessionID": 1, "localID": 3},
                                    "transitionType": "INSTANT_TRANSITION",
                                    "transitionResetInteractiveComponents": true
                                }
                            ]
                        },
                        {
                            "actions": [
                                {
                                    "connectionType": "SET_VARIABLE_MODE",
                                    "targetVariableSetID": {"sessionID": 9, "localID": 1},
                                    "targetVariableModeID": {"sessionID": 9, "localID": 11}
                                }
                            ]
                        }
                    ]
                }
            ]
        }]
    }));

    // Overlay A swaps to Overlay B; LinkBtn opens safe external URL
    records.insert(
        "fig-1-4".into(),
        json!({
            "guid": {"sessionID": 1, "localID": 4},
            "type": "FRAME",
            "prototypeInteractions": [{
                "event": {"interactionType": "ON_CLICK"},
                "actions": [{
                    "connectionType": "INTERNAL_NODE",
                    "navigationType": "SWAP",
                    "transitionNodeID": {"sessionID": 1, "localID": 5},
                    "transitionType": "DISSOLVE",
                    "transitionDuration": 0.2,
                    "overlayRelativePosition": {"x": 16.0, "y": 24.0}
                }]
            }]
        }),
    );
    records.insert(
        "fig-1-21".into(),
        json!({
            "guid": {"sessionID": 1, "localID": 21},
            "type": "FRAME",
            "prototypeInteractions": [{
                "event": {"interactionType": "ON_CLICK"},
                "actions": [{
                    "connectionType": "URL",
                    "connectionURL": "https://figma.com/proto/1509?node-id=1-2",
                    "openUrlInNewTab": true
                }]
            }]
        }),
    );

    let installed = install_fig_prototype(&mut doc, &records);
    assert!(
        installed.notes.is_empty(),
        "unexpected fallback notes: {:?}",
        installed.notes
    );
    assert_eq!(installed.schema_floor, 37);

    // Populate component set + designSystem variables just as fig.rs does after install_fig_prototype
    doc.nodes.get_mut("fig-1-10").unwrap().component_set = true;
    for (vid, state_val) in [
        ("fig-1-11", "Off"),
        ("fig-1-12", "On"),
        ("fig-1-13", "Hover"),
    ] {
        doc.nodes.get_mut(vid).unwrap().component = Some(Box::new(crate::components::Component {
            slots: Default::default(),
            variants: BTreeMap::from([("State".into(), state_val.into())]),
            properties: Default::default(),
            ..Default::default()
        }));
    }
    doc.design_system = Some(serde_json::from_value(json!({
        "collections": {"theme-set": {"name": "Theme", "modes": ["Light", "Dark"], "defaultMode": "Light"}},
        "variables": {
            "fig-9-2": {"name": "Count", "collection": "theme-set", "kind": "number", "values": {"Light": 0.0, "Dark": 0.0}},
            "fig-9-3": {"name": "Unlocked", "collection": "theme-set", "kind": "boolean", "values": {"Light": false, "Dark": false}},
            "fig-9-4": {"name": "Label", "collection": "theme-set", "kind": "string", "values": {"Light": "", "Dark": ""}}
        }
    })).unwrap());
    doc.schema_version = installed.schema_floor;
    assert!(doc.validate().is_ok(), "{:?}", doc.validate());

    let proto = doc.prototype.as_ref().unwrap();
    let v1_events = &proto.interactions["fig-1-11"];
    assert_eq!(v1_events[0].actions[0].kind, "change-to");
    assert_eq!(v1_events[0].actions[0].target.as_deref(), Some("fig-1-12"));
    assert_eq!(
        v1_events[0].actions[0].transition_should_smart_animate,
        Some(true)
    );
    assert_eq!(v1_events[1].trigger, "while-hovering");
    assert_eq!(v1_events[1].actions[0].kind, "change-to");
    assert_eq!(v1_events[1].actions[0].target.as_deref(), Some("fig-1-13"));
    assert_eq!(
        v1_events[1].end_actions.as_ref().unwrap()[0].kind,
        "change-to"
    );
    assert_eq!(
        v1_events[1].end_actions.as_ref().unwrap()[0]
            .target
            .as_deref(),
        Some("fig-1-11")
    );

    let swap = &proto.interactions["fig-1-4"][0].actions[0];
    assert_eq!(swap.kind, "swap-overlay");
    assert_eq!(swap.target.as_deref(), Some("fig-1-5"));
    assert_eq!(swap.transition_style.as_deref(), Some("dissolve"));
    assert_eq!(swap.overlay_position.as_ref().unwrap().x, Some(16.0));

    let link = &proto.interactions["fig-1-21"][0].actions[0];
    assert_eq!(link.kind, "open-link");
    assert_eq!(
        link.url.as_deref(),
        Some("https://figma.com/proto/1509?node-id=1-2")
    );
    assert_eq!(link.open_in_new_tab, Some(true));

    let cta_actions = &proto.interactions["fig-1-20"][0].actions;
    assert_eq!(cta_actions[0].kind, "set-variable");
    assert!(cta_actions[0].expression.is_some());
    assert_eq!(cta_actions[2].kind, "if");
    let then_actions = cta_actions[2].then_actions.as_ref().unwrap();
    assert_eq!(then_actions[1].kind, "navigate");
    assert_eq!(
        then_actions[1].transition_reset_interactive_components,
        Some(true)
    );
    let else_actions = cta_actions[2].else_actions.as_ref().unwrap();
    assert_eq!(else_actions[0].kind, "set-variable");
    assert_eq!(
        else_actions[0].target_variable_set_id.as_deref(),
        Some("theme-set")
    );
    assert_eq!(
        else_actions[0].target_variable_mode_id.as_deref(),
        Some("Dark")
    );

    let encoded =
        crate::binfmt::encode_authored_json(&serde_json::to_string(&doc).unwrap()).unwrap();
    let reopened = crate::binfmt::decode(&encoded).unwrap();
    assert_eq!(reopened.prototype, doc.prototype);
}

#[test]
fn unsafe_urls_and_unsupported_runtime_actions_stay_receipts_with_clear_notes() {
    let mut doc = frames();
    let mut records = BTreeMap::new();
    records.insert("fig-1-2".into(), json!({
        "guid": {"sessionID": 1, "localID": 2},
        "prototypeInteractions": [
            {"event": {"interactionType": "ON_CLICK"}, "actions": [{"connectionType": "URL", "connectionURL": "javascript:alert(1)"}]},
            {"event": {"interactionType": "ON_CLICK"}, "actions": [{"connectionType": "URL", "connectionURL": "data:text/html,<script>alert(1)</script>"}]},
            {"event": {"interactionType": "ON_CLICK"}, "actions": [{"connectionType": "URL", "connectionURL": "file:///etc/passwd"}]},
            {"event": {"interactionType": "ON_CLICK"}, "actions": [{"connectionType": "UPDATE_MEDIA_RUNTIME", "mediaAction": "SET_PLAYBACK_RATE", "mediaPlaybackRate": 2.0}]},
            {"event": {"interactionType": "ON_CLICK"}, "actions": [{"navigationType": "CHANGE_TO", "transitionNodeID": {"sessionID": 1, "localID": 3}}]}
        ]
    }));
    let installed = install_fig_prototype(&mut doc, &records);
    assert!(doc.prototype.is_none());
    assert_eq!(installed.schema_floor, 1);
    assert!(!installed.notes.is_empty());
    assert!(
        installed
            .notes
            .iter()
            .any(|n| n.contains("unsafe or unsupported URL scheme"))
    );
    assert!(
        installed
            .notes
            .iter()
            .any(|n| n.contains("media runtime action is unsupported"))
    );
    assert!(
        installed
            .notes
            .iter()
            .any(|n| n.contains("change-to target is not a component variant"))
    );
    let stored: Vec<Value> =
        serde_json::from_str(doc.nodes["fig-1-2"].bindings.get("prototypeFlow").unwrap()).unwrap();
    assert_eq!(stored.len(), 5);
    assert_eq!(stored[0]["connectionType"], "URL");
    assert_eq!(stored[3]["connectionType"], "UPDATE_MEDIA_RUNTIME");
}

#[test]
fn media_hit_media_end_swap_with_and_animation_bridge_roundtrip() {
    let mut doc = frames();
    let clip: crate::animation::Clip = serde_json::from_value(json!({
        "id": "clip-hero",
        "name": "Hero Intro",
        "pageId": "fig-0-1",
        "durationMs": 1000,
        "delayMs": 0,
        "repeat": "once",
        "tracks": [{
            "nodeId": "fig-1-2",
            "rotationTurns": 0,
            "keyframes": [{
                "timeMs": 0,
                "easing": {"kind": "linear"},
                "value": crate::animation::Pose::from(&doc.nodes["fig-1-2"])
            }]
        }]
    }))
    .unwrap();
    doc.animations = vec![clip];
    let mut records = BTreeMap::new();
    records.insert(
        "fig-1-2".into(),
        json!({
            "guid": {"sessionID": 1, "localID": 2},
            "type": "FRAME",
            "prototypeInteractions": [
                {
                    "event": {"interactionType": "ON_MEDIA_HIT", "mediaHitTime": 2.5},
                    "actions": [{
                        "connectionType": "UPDATE_ANIMATION_TIMELINE_STATE",
                        "clipId": "clip-hero",
                        "timelineState": "PLAY"
                    }]
                },
                {
                    "event": {"interactionType": "ON_MEDIA_END"},
                    "actions": [{
                        "connectionType": "INTERNAL_NODE",
                        "navigationType": "SWAP_WITH",
                        "transitionNodeID": {"sessionID": 1, "localID": 3},
                        "transitionType": "DISSOLVE",
                        "transitionDuration": 0.25
                    }]
                },
                {
                    "event": {"interactionType": "ON_CLICK"},
                    "actions": [
                        {"connectionType": "OBJECT_ANIMATION", "clipId": "clip-hero", "state": "PAUSE"},
                        {"connectionType": "OBJECT_ANIMATION", "clipId": "clip-hero", "state": "STOP"}
                    ]
                }
            ]
        }),
    );

    let installed = install_fig_prototype(&mut doc, &records);
    assert!(installed.notes.is_empty(), "{:?}", installed.notes);
    assert!(installed.schema_floor >= 38);
    doc.schema_version = installed.schema_floor;
    assert!(doc.validate().is_ok(), "{:?}", doc.validate());

    let events = &doc.prototype.as_ref().unwrap().interactions["fig-1-2"];
    assert_eq!(events.len(), 3);
    assert_eq!(events[0].trigger, "on-media-hit");
    assert_eq!(events[0].delay_ms, 2500);
    assert_eq!(events[0].actions[0].kind, "play-animation");
    assert_eq!(events[0].actions[0].clip_id.as_deref(), Some("clip-hero"));
    assert_eq!(events[1].trigger, "on-media-end");
    assert_eq!(events[1].actions[0].kind, "swap-with");
    assert_eq!(events[1].actions[0].target.as_deref(), Some("fig-1-3"));
    assert_eq!(events[2].actions[0].kind, "pause-animation");
    assert_eq!(events[2].actions[1].kind, "stop-animation");

    // Verify JSON wire emits mediaHitTimeMs for on-media-hit and roundtrips via binfmt.
    let serialized = serde_json::to_value(&events[0]).unwrap();
    assert_eq!(serialized["mediaHitTimeMs"], json!(2500));
    assert!(serialized.get("delayMs").is_none());

    let encoded =
        crate::binfmt::encode_authored_json(&serde_json::to_string(&doc).unwrap()).unwrap();
    let reopened = crate::binfmt::decode(&encoded).unwrap();
    assert_eq!(reopened.prototype, doc.prototype);
}

#[test]
fn canvas_device_preset_applies_only_to_top_level_and_section_frames() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "d-device-scope",
        "name": "Device Scope",
        "pages": [{
            "id": "fig-0-1",
            "name": "Page",
            "background": "#ffffff",
            "children": ["screen-1", "sec-1"]
        }],
        "nodes": {
            "screen-1": {
                "id": "screen-1",
                "kind": "frame",
                "name": "Screen 1",
                "width": 162.0,
                "height": 197.0,
                "children": ["nested-card"]
            },
            "nested-card": {
                "id": "nested-card",
                "kind": "frame",
                "name": "Nested Card",
                "width": 120.0,
                "height": 80.0,
                "children": ["nested-btn"]
            },
            "nested-btn": {
                "id": "nested-btn",
                "kind": "frame",
                "name": "Nested Button",
                "width": 60.0,
                "height": 28.0
            },
            "sec-1": {
                "id": "sec-1",
                "kind": "section",
                "name": "Flow Section",
                "width": 300.0,
                "height": 300.0,
                "children": ["section-screen"]
            },
            "section-screen": {
                "id": "section-screen",
                "kind": "frame",
                "name": "Section Screen",
                "width": 162.0,
                "height": 197.0,
                "children": ["section-nested-card"]
            },
            "section-nested-card": {
                "id": "section-nested-card",
                "kind": "frame",
                "name": "Section Nested Card",
                "width": 100.0,
                "height": 50.0
            }
        }
    }))
    .unwrap();

    let mut records = BTreeMap::new();
    records.insert(
        "fig-0-1".into(),
        json!({
            "guid": {"sessionID": 0, "localID": 1},
            "type": "CANVAS",
            "prototypeDevice": {
                "type": "PRESET",
                "presetIdentifier": "APPLE_WATCH_40MM",
                "rotation": "CCW_90"
            }
        }),
    );

    install_fig_prototype(&mut doc, &records);

    for top in ["screen-1", "section-screen"] {
        assert_eq!(
            doc.nodes[top].bindings.get("prototypeDevicePreset").map(String::as_str),
            Some("apple-watch-40mm"),
            "{top} should receive canvas device preset"
        );
        assert_eq!(
            doc.nodes[top]
                .bindings
                .get("prototypeDeviceOrientation")
                .map(String::as_str),
            Some("landscape"),
            "{top} should receive canvas device orientation"
        );
    }
    for nested in ["nested-card", "nested-btn", "sec-1", "section-nested-card"] {
        assert!(
            !doc.nodes[nested].bindings.contains_key("prototypeDevicePreset"),
            "{nested} must not inherit canvas prototypeDevicePreset"
        );
        assert!(
            !doc.nodes[nested]
                .bindings
                .contains_key("prototypeDeviceOrientation"),
            "{nested} must not inherit canvas prototypeDeviceOrientation"
        );
    }
}

#[test]
fn prototype_overrides_resolve_nested_component_key_paths_without_outer_fallback() {
    let hover_override = json!([{
        "event": {"interactionType": "ON_HOVER", "interactionMaintained": true},
        "actions": [{
            "connectionType": "INTERNAL_NODE",
            "navigationType": "CHANGE_TO",
            "transitionNodeID": "btn-hover",
            "transitionType": "DISSOLVE",
            "transitionDuration": 0.15
        }]
    }]);

    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "d-override-hover",
        "name": "Override Hover Target",
        "pages": [{
            "id": "page-1",
            "name": "Page",
            "background": "#ffffff",
            "children": ["master-comp", "btn-set", "inst-1", "inst-unmaterialized", "inst-origin"]
        }],
        "nodes": {
            "master-comp": {
                "id": "master-comp",
                "kind": "frame",
                "name": "Card Master",
                "width": 320.0,
                "height": 200.0,
                "component": {"slots": {}, "variants": {}, "properties": {}},
                "children": ["tmpl-btn", "card-trigger"]
            },
            "tmpl-btn": {
                "id": "tmpl-btn",
                "kind": "frame",
                "name": "Button Slot",
                "width": 100.0,
                "height": 40.0,
                "componentKey": "btn-slot",
                "instance": {"componentId": "btn-default", "overrides": {}}
            },
            "card-trigger": {
                "id": "card-trigger",
                "kind": "frame",
                "name": "Card Trigger",
                "width": 80.0,
                "height": 30.0,
                "componentKey": "card-trigger"
            },
            "master-comp-hover": {
                "id": "master-comp-hover",
                "kind": "frame",
                "name": "Card Master Hover",
                "width": 320.0,
                "height": 200.0,
                "component": {"slots": {}, "variants": {}, "properties": {}}
            },
            "btn-set": {
                "id": "btn-set",
                "kind": "frame",
                "name": "Button Set",
                "width": 240.0,
                "height": 80.0,
                "componentSet": true,
                "children": ["btn-default", "btn-hover", "btn-alt"]
            },
            "btn-default": {
                "id": "btn-default",
                "kind": "frame",
                "name": "State=Default",
                "width": 100.0,
                "height": 40.0,
                "component": {"slots": {}, "variants": {"State": "Default"}, "properties": {}},
                "children": ["btn-hit-rect"]
            },
            "btn-hit-rect": {
                "id": "btn-hit-rect",
                "kind": "rectangle",
                "name": "Hit Rect",
                "width": 100.0,
                "height": 40.0,
                "componentKey": "hit-rect"
            },
            "btn-hover": {
                "id": "btn-hover",
                "kind": "frame",
                "name": "State=Hover",
                "width": 100.0,
                "height": 40.0,
                "component": {"slots": {}, "variants": {"State": "Hover"}, "properties": {}}
            },
            "btn-alt": {
                "id": "btn-alt",
                "kind": "frame",
                "name": "State=Alt",
                "width": 100.0,
                "height": 40.0,
                "component": {"slots": {}, "variants": {"State": "Alt"}, "properties": {}}
            },
            "inst-1": {
                "id": "inst-1",
                "kind": "frame",
                "name": "Card Instance",
                "width": 320.0,
                "height": 200.0,
                "children": ["inst-btn"],
                "instance": {
                    "componentId": "master-comp",
                    "overrides": {
                        "btn-slot": {"prototypeInteractions": hover_override},
                        "missing-slot": {"prototypeInteractions": hover_override},
                        "card-trigger": {
                            "prototypeInteractions": [{
                                "event": {"interactionType": "ON_HOVER", "interactionMaintained": true},
                                "actions": [{
                                    "connectionType": "INTERNAL_NODE",
                                    "navigationType": "CHANGE_TO",
                                    "transitionNodeID": "master-comp-hover",
                                    "transitionType": "DISSOLVE",
                                    "transitionDuration": 0.15
                                }]
                            }]
                        }
                    }
                }
            },
            "inst-btn": {
                "id": "inst-btn",
                "kind": "frame",
                "name": "Button Instance",
                "width": 100.0,
                "height": 40.0,
                "componentKey": "btn-slot",
                "instance": {"componentId": "btn-default", "overrides": {}}
            },
            "inst-unmaterialized": {
                "id": "inst-unmaterialized",
                "kind": "frame",
                "name": "Unmaterialized Card Instance",
                "width": 320.0,
                "height": 200.0,
                "instance": {
                    "componentId": "master-comp",
                    "overrides": {
                        "btn-slot": {"prototypeInteractions": hover_override},
                        "btn-slot/hit-rect": {"prototypeInteractions": hover_override}
                    }
                }
            },
            "inst-origin": {
                "id": "inst-origin",
                "kind": "frame",
                "name": "Origin Card Instance",
                "width": 320.0,
                "height": 200.0,
                "children": ["inst-origin__btn-slot"],
                "instance": {
                    "componentId": "master-comp",
                    "overrides": {
                        "btn-slot": {
                            "swapComponent": "btn-alt",
                            "prototypeInteractions": hover_override
                        }
                    }
                }
            },
            "inst-origin__btn-slot": {
                "id": "inst-origin__btn-slot",
                "kind": "frame",
                "name": "Materialized Button",
                "width": 100.0,
                "height": 40.0,
                "instanceOrigin": {
                    "owner": "inst-origin",
                    "key": "btn-slot",
                    "source": "tmpl-btn"
                },
                "instance": {"componentId": "btn-alt", "overrides": {}}
            }
        }
    }))
    .unwrap();

    let records = BTreeMap::new();
    let notes = install_fig_prototype_overrides(&mut doc, &records);
    assert!(notes.is_empty(), "unexpected override notes: {notes:?}");

    let end_target = |inst_id: &str, path: &str| -> Option<String> {
        let raw = doc.nodes[inst_id]
            .instance
            .as_ref()
            .unwrap()
            .overrides
            .get(path)
            .and_then(|f| f.get("prototypeInteractions"))
            .unwrap();
        let items: Vec<Interaction> = serde_json::from_value(raw.clone()).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].trigger, "while-hovering");
        items[0]
            .end_actions
            .as_ref()
            .and_then(|actions| actions.first())
            .and_then(|action| action.target.clone())
    };

    // Materialized nested instance resolves to its own variant ("btn-default"), never outer "master-comp".
    assert_eq!(end_target("inst-1", "btn-slot").as_deref(), Some("btn-default"));
    // Unresolved bogus override path fails closed (no end_actions pointing to outer "master-comp").
    assert_eq!(end_target("inst-1", "missing-slot"), None);
    // Direct non-instance child inside master-comp still returns to "master-comp".
    assert_eq!(
        end_target("inst-1", "card-trigger").as_deref(),
        Some("master-comp")
    );
    // Unmaterialized template walk (both single-segment and multi-segment child inside nested instance).
    assert_eq!(
        end_target("inst-unmaterialized", "btn-slot").as_deref(),
        Some("btn-default")
    );
    assert_eq!(
        end_target("inst-unmaterialized", "btn-slot/hit-rect").as_deref(),
        Some("btn-default")
    );
    // Materialized instance_origin child + swapComponent resolves to swapped variant "btn-alt".
    assert_eq!(
        end_target("inst-origin", "btn-slot").as_deref(),
        Some("btn-alt")
    );
}
