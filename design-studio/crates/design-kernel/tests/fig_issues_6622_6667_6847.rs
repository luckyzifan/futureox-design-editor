//! Regression tests for `.fig` interop issues #6622, #6667, and #6847.
use futureox_design_kernel::{fig, interop, prototype::SpringParams, scene::Document};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn node_changes(bytes: &[u8]) -> Vec<Value> {
    let files = interop::read_zip_public(bytes).expect("fig zip");
    let message = fig::decode_canvas(&files["canvas.fig"]).expect("decode canvas");
    message["nodeChanges"].as_array().unwrap().clone()
}

#[test]
fn issue_6622_list_formatting_survives_paragraph_style_overrides() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "list-para-6622",
        "name": "List Paragraph Overrides",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["t"]}],
        "nodes": {
            "t": {
                "id": "t",
                "kind": "text",
                "name": "Mixed List",
                "width": 240.0,
                "height": 160.0,
                "fontSize": 16.0,
                "text": "Bullet item\nNumbered item\nPlain tail",
                "textStyle": {
                    "fontId": "default",
                    "weight": 400.0,
                    "lineHeight": 1.4,
                    "letterSpacing": 0.0,
                    "wrap": true,
                    "align": "start"
                },
                "textRuns": [
                    {
                        "start": 0,
                        "end": 12,
                        "paragraph": {
                            "align": "center",
                            "spacing": 6.0,
                            "indent": 10.0,
                            "list": "bullet",
                            "listLevel": 1
                        }
                    },
                    {
                        "start": 12,
                        "end": 26,
                        "paragraph": {
                            "align": "end",
                            "spacing": 8.0,
                            "indent": 0.0,
                            "list": "ordered",
                            "listLevel": 1,
                            "listStartOffset": 5,
                            "isFirstLineOfList": true
                        }
                    },
                    {
                        "start": 26,
                        "end": 36,
                        "paragraph": {
                            "align": "start",
                            "spacing": 4.0,
                            "indent": 0.0
                        }
                    }
                ]
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid list fixture");
    let bytes = fig::export_fig(&doc).expect("export list doc");
    let reopened = fig::import_fig_native(&bytes).expect("reimport list doc");
    reopened.validate().expect("valid reimported list doc");
    let text = reopened.nodes.values().find(|n| n.kind == "text").unwrap();
    let p0 = text.text_runs[0].paragraph.as_ref().expect("para 0");
    assert_eq!(p0.list, "bullet");
    assert_eq!(p0.list_level, Some(1));
    assert_eq!(p0.spacing, 6.0);
    assert_eq!(p0.indent, 10.0);
    assert_eq!(p0.align, "center");
    let p1 = text.text_runs[1].paragraph.as_ref().expect("para 1");
    assert_eq!(p1.list, "ordered");
    assert_eq!(p1.list_level, Some(1));
    assert_eq!(p1.list_start_offset, Some(5));
    assert_eq!(p1.spacing, 8.0);
    assert_eq!(p1.align, "end");
    let p2 = text.text_runs[2].paragraph.as_ref().expect("para 2");
    assert!(p2.list.is_empty());
    assert_eq!(p2.spacing, 4.0);
}

#[test]
fn issue_6622_nested_component_set_property_overrides_export_strict_and_relaxed() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "nested-set-props-6622",
        "name": "Nested ComponentSet Props",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["badge-set", "card-master", "card-inst", "card-swapped"]}],
        "nodes": {
            "badge-set": {
                "id": "badge-set",
                "kind": "frame",
                "name": "BadgeSet",
                "width": 200.0,
                "height": 80.0,
                "componentSet": true,
                "componentSetProperties": {
                    "pLabel": {
                        "name": "Label",
                        "kind": "text",
                        "targetKey": "lbl",
                        "defaultValue": "Default"
                    }
                },
                "children": ["badge-a", "badge-b"]
            },
            "badge-a": {
                "id": "badge-a",
                "kind": "frame",
                "name": "Tone=Info",
                "width": 80.0,
                "height": 32.0,
                "component": {"variants": {"Tone": "Info"}, "properties": {}},
                "children": ["badge-a-lbl"]
            },
            "badge-a-lbl": {
                "id": "badge-a-lbl",
                "kind": "text",
                "name": "Label",
                "componentKey": "lbl",
                "width": 60.0,
                "height": 20.0,
                "text": "Default",
                "fontSize": 14.0
            },
            "badge-b": {
                "id": "badge-b",
                "kind": "frame",
                "name": "Tone=Alert",
                "width": 80.0,
                "height": 32.0,
                "component": {"variants": {"Tone": "Alert"}, "properties": {}},
                "children": ["badge-b-lbl"]
            },
            "badge-b-lbl": {
                "id": "badge-b-lbl",
                "kind": "text",
                "name": "Label",
                "componentKey": "lbl",
                "width": 60.0,
                "height": 20.0,
                "text": "Default",
                "fontSize": 14.0
            },
            "card-master": {
                "id": "card-master",
                "kind": "frame",
                "name": "Card",
                "width": 160.0,
                "height": 100.0,
                "component": {"variants": {}, "properties": {}},
                "children": ["nested-badge"]
            },
            "nested-badge": {
                "id": "nested-badge",
                "kind": "frame",
                "name": "Badge",
                "componentKey": "badge",
                "width": 80.0,
                "height": 32.0,
                "instance": {"componentId": "badge-a", "propertyValues": {}, "overrides": {}}
            },
            "card-inst": {
                "id": "card-inst",
                "kind": "frame",
                "name": "CardInst",
                "width": 160.0,
                "height": 100.0,
                "instance": {
                    "componentId": "card-master",
                    "propertyValues": {},
                    "overrides": {
                        "badge": {"propertyValues": {"pLabel": "Sale"}}
                    }
                }
            },
            "card-swapped": {
                "id": "card-swapped",
                "kind": "frame",
                "name": "CardSwapped",
                "width": 160.0,
                "height": 100.0,
                "instance": {
                    "componentId": "card-master",
                    "propertyValues": {},
                    "overrides": {
                        "badge": {
                            "swapComponent": "badge-b",
                            "propertyValues": {"pLabel": "Urgent"}
                        }
                    }
                }
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid nested component set fixture");

    let strict = fig::export_fig(&doc).expect("strict export admits nested componentSetProperties");
    let (relaxed_bytes, _) = fig::export_fig_relaxed(&doc, None)
        .expect("relaxed export admits nested componentSetProperties");
    assert!(!relaxed_bytes.is_empty());

    let reopened = fig::import_fig_native(&strict).expect("reimport nested set props");
    reopened.validate().expect("reimported doc validates");
    let card_inst = reopened
        .nodes
        .values()
        .find(|n| n.name == "CardInst")
        .unwrap();
    let prop_vals = card_inst
        .instance
        .as_ref()
        .unwrap()
        .overrides
        .values()
        .find_map(|f| f.get("propertyValues").and_then(Value::as_object))
        .expect("nested propertyValues restored");
    assert!(
        prop_vals.values().any(|v| v == "Sale"),
        "expected Sale override: {prop_vals:?}"
    );
    let card_swapped = reopened
        .nodes
        .values()
        .find(|n| n.name == "CardSwapped")
        .unwrap();
    let swapped_vals = card_swapped
        .instance
        .as_ref()
        .unwrap()
        .overrides
        .values()
        .find_map(|f| f.get("propertyValues").and_then(Value::as_object))
        .expect("swapped nested propertyValues restored");
    assert!(
        swapped_vals.values().any(|v| v == "Urgent"),
        "expected Urgent override: {swapped_vals:?}"
    );
}

#[test]
fn issue_6622_glass_tint_material_and_flow_description_survive_roundtrip() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "glass-flow-6622",
        "name": "Glass & Flow Description",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["f1", "f2"]}],
        "nodes": {
            "f1": {
                "id": "f1",
                "kind": "frame",
                "name": "Checkout",
                "width": 320.0,
                "height": 200.0,
                "effects": [
                    {
                        "id": "g1",
                        "kind": "glass",
                        "color": "#000000",
                        "opacity": 1.0,
                        "radius": 8.0,
                        "visible": true,
                        "glass": {
                            "material": "tinted",
                            "tintColor": "#88ccff",
                            "depth": 12.0,
                            "refraction": 0.4,
                            "dispersion": 0.2,
                            "lightAngle": 45.0,
                            "lightIntensity": 0.6
                        }
                    },
                    {
                        "id": "g2",
                        "kind": "glass",
                        "color": "#000000",
                        "opacity": 1.0,
                        "radius": 6.0,
                        "visible": true,
                        "glass": {
                            "material": "clear",
                            "depth": 8.0,
                            "refraction": 0.2,
                            "dispersion": 0.1,
                            "lightAngle": 30.0,
                            "lightIntensity": 0.5
                        }
                    }
                ]
            },
            "f2": {"id": "f2", "kind": "frame", "name": "Confirm", "width": 320.0, "height": 200.0}
        },
        "prototype": {
            "flows": [{
                "id": "flow-checkout",
                "name": "Checkout Flow",
                "startNode": "f1",
                "description": "Step-by-step checkout flow"
            }],
            "interactions": {
                "f1": [{
                    "trigger": "click",
                    "actions": [{"kind": "navigate", "target": "f2", "transitionStyle": "dissolve", "durationMs": 200}]
                }]
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid glass+flow fixture");
    let bytes = fig::export_fig(&doc).expect("export fig");
    let reopened = fig::import_fig_native(&bytes).expect("reimport fig");
    reopened.validate().expect("reimported doc validates");

    let checkout = reopened
        .nodes
        .values()
        .find(|n| n.name == "Checkout")
        .unwrap();
    let g0 = checkout.effects[0].glass.as_ref().unwrap();
    assert_eq!(g0.material.as_deref(), Some("tinted"));
    assert_eq!(g0.tint_color.as_deref(), Some("#88ccff"));
    let g1 = checkout.effects[1].glass.as_ref().unwrap();
    assert_eq!(g1.material.as_deref(), Some("clear"));
    assert_eq!(g1.tint_color, None);

    let flow = &reopened.prototype.as_ref().unwrap().flows.as_ref().unwrap()[0];
    assert_eq!(flow.name, "Checkout Flow");
    assert_eq!(flow.description.as_deref(), Some("Step-by-step checkout flow"));
}

#[test]
fn issue_6667_overlay_dissolve_and_manual_backdrop_survive_two_roundtrips() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "overlay-6667",
        "name": "Overlay Roundtrip",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["base", "ov1", "ov2"]}],
        "nodes": {
            "base": {"id": "base", "kind": "frame", "name": "Base", "width": 320.0, "height": 240.0},
            "ov1": {"id": "ov1", "kind": "frame", "name": "ManualNoScrim", "width": 140.0, "height": 90.0},
            "ov2": {"id": "ov2", "kind": "frame", "name": "ManualTinted", "width": 140.0, "height": 90.0}
        },
        "prototype": {
            "interactions": {
                "base": [
                    {
                        "trigger": "click",
                        "actions": [{
                            "kind": "overlay",
                            "target": "ov1",
                            "transitionStyle": "dissolve",
                            "durationMs": 300,
                            "overlayPosition": {
                                "origin": "manual",
                                "x": 24.0,
                                "y": 48.0,
                                "padding": 0.0,
                                "background": false,
                                "closeOnOutsideClick": true
                            }
                        }]
                    },
                    {
                        "trigger": "hover",
                        "actions": [{
                            "kind": "overlay",
                            "target": "ov2",
                            "transitionStyle": "none",
                            "durationMs": 0,
                            "overlayPosition": {
                                "origin": "manual",
                                "x": 12.0,
                                "y": 16.0,
                                "padding": 0.0,
                                "background": true,
                                "backgroundColor": "#112233",
                                "backgroundOpacity": 0.5,
                                "closeOnOutsideClick": false
                            }
                        }]
                    }
                ]
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid overlay doc");

    let r1_bytes = fig::export_fig(&doc).expect("round 1 export");
    let r1_doc = fig::import_fig_native(&r1_bytes).expect("round 1 import");
    r1_doc.validate().expect("round 1 valid");

    let r2_bytes = fig::export_fig(&r1_doc).expect("round 2 export");
    let changes = node_changes(&r2_bytes);
    let base_row = changes.iter().find(|n| n["name"] == "Base").unwrap();
    let click_ev = base_row["prototypeInteractions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["event"]["interactionType"] == "ON_CLICK")
        .unwrap();
    assert_eq!(click_ev["actions"][0]["transitionType"], "DISSOLVE");
    let ov1_row = changes
        .iter()
        .find(|n| n["name"] == "ManualNoScrim")
        .unwrap();
    assert_eq!(ov1_row["overlayPositionType"], "MANUAL");
    assert_eq!(
        ov1_row["overlayBackgroundInteraction"],
        "CLOSE_ON_CLICK_OUTSIDE"
    );
    assert_eq!(ov1_row["overlayBackgroundAppearance"]["backgroundType"], "NONE");

    let r2_doc = fig::import_fig_native(&r2_bytes).expect("round 2 import");
    r2_doc.validate().expect("round 2 valid");
    let base = r2_doc.nodes.values().find(|n| n.name == "Base").unwrap();
    let events = &r2_doc.prototype.as_ref().unwrap().interactions[&base.id];
    let click = events.iter().find(|e| e.trigger == "click").unwrap();
    assert_eq!(click.actions[0].transition_style.as_deref(), Some("dissolve"));
    assert_eq!(click.actions[0].duration_ms, 300);
    let pos1 = click.actions[0].overlay_position.as_ref().unwrap();
    assert_eq!(pos1.origin, "manual");
    assert_eq!(pos1.x, Some(24.0));
    assert_eq!(pos1.y, Some(48.0));
    assert!(!pos1.background);
    assert_eq!(pos1.close_on_outside_click, Some(true));

    let hover = events.iter().find(|e| e.trigger == "hover").unwrap();
    assert_eq!(hover.actions[0].transition_style.as_deref(), Some("none"));
    let pos2 = hover.actions[0].overlay_position.as_ref().unwrap();
    assert!(pos2.background);
    assert_eq!(pos2.background_color.as_deref(), Some("#112233"));
    assert!((pos2.background_opacity.unwrap() - 0.5).abs() < 1e-4);
    assert_eq!(pos2.close_on_outside_click, Some(false));
}

#[test]
fn issue_6667_spring_presets_and_physics_params_roundtrip() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "spring-6667",
        "name": "Spring Physics",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["a", "b"]}],
        "nodes": {
            "a": {"id": "a", "kind": "frame", "name": "A", "width": 200.0, "height": 200.0},
            "b": {"id": "b", "kind": "frame", "name": "B", "width": 200.0, "height": 200.0}
        },
        "prototype": {
            "interactions": {
                "a": [{
                    "trigger": "click",
                    "actions": [
                        {
                            "kind": "navigate",
                            "target": "b",
                            "transitionStyle": "dissolve",
                            "durationMs": 300,
                            "easingCurve": "spring",
                            "springPreset": "bouncy"
                        },
                        {
                            "kind": "navigate",
                            "target": "b",
                            "transitionStyle": "slide-left",
                            "durationMs": 400,
                            "easingCurve": "custom-spring",
                            "springParams": {"mass": 2.5, "stiffness": 450.0, "damping": 14.0}
                        }
                    ]
                }]
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid spring doc");
    let bytes = fig::export_fig(&doc).expect("export spring doc");
    let changes = node_changes(&bytes);
    let a_row = changes.iter().find(|n| n["name"] == "A").unwrap();
    let actions = a_row["prototypeInteractions"][0]["actions"]
        .as_array()
        .unwrap();
    assert_eq!(actions[0]["easingType"], "SPRING_PRESET_TWO");
    assert_eq!(actions[1]["easingType"], "CUSTOM_SPRING");
    let fn_arr = actions[1]["easingFunction"].as_array().unwrap();
    assert_eq!(fn_arr.len(), 4);
    assert!((fn_arr[0].as_f64().unwrap() - 2.5).abs() < 1e-4);
    assert!((fn_arr[1].as_f64().unwrap() - 450.0).abs() < 1e-4);
    assert!((fn_arr[2].as_f64().unwrap() - 14.0).abs() < 1e-4);

    let reopened = fig::import_fig_native(&bytes).expect("reimport spring doc");
    reopened.validate().expect("reimported spring doc validates");
    let a_node = reopened.nodes.values().find(|n| n.name == "A").unwrap();
    let got = &reopened.prototype.as_ref().unwrap().interactions[&a_node.id][0].actions;
    assert_eq!(got[0].easing_curve.as_deref(), Some("bouncy-spring"));
    assert_eq!(got[0].spring_preset.as_deref(), Some("bouncy"));
    assert_eq!(got[1].easing_curve.as_deref(), Some("custom-spring"));
    assert_eq!(got[1].spring_preset.as_deref(), Some("custom"));
    assert_eq!(
        got[1].spring_params,
        Some(SpringParams {
            mass: 2.5,
            stiffness: 450.0,
            damping: 14.0,
            initial_velocity: None,
        })
    );
}

#[test]
fn issue_6667_variable_prototype_four_corruptions_fixed() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "var-proto-6667",
        "name": "Variable Prototype 6667",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["a", "b"]}],
        "nodes": {
            "a": {"id": "a", "kind": "frame", "name": "A", "width": 200.0, "height": 200.0},
            "b": {"id": "b", "kind": "frame", "name": "B", "width": 200.0, "height": 200.0}
        },
        "designSystem": {
            "collections": {
                "col": {"name": "Motion", "modes": ["Default"], "defaultMode": "Default"}
            },
            "variables": {
                "v-brand": {"name": "Brand", "collection": "col", "kind": "color", "values": {"Default": "#ff0000"}},
                "v-timing": {"name": "Dur", "collection": "col", "kind": "timing", "values": {"Default": 300.0}},
                "v-easing": {"name": "Ease", "collection": "col", "kind": "easing", "values": {"Default": "ease-out"}}
            }
        },
        "prototype": {
            "interactions": {
                "a": [{
                    "trigger": "click",
                    "actions": [
                        {
                            "kind": "if",
                            "expression": {
                                "kind": "binary",
                                "op": "eq",
                                "left": {"kind": "variable", "id": "v-brand"},
                                "right": {"kind": "literal", "value": "#ff0000"}
                            },
                            "thenActions": [{
                                "kind": "navigate",
                                "target": "b",
                                "transitionStyle": "dissolve",
                                "durationMs": 250,
                                "transitionDurationVar": "v-timing",
                                "transitionEasingVar": "v-easing"
                            }],
                            "elseActions": []
                        },
                        {
                            "kind": "set-variable",
                            "target": "v-timing",
                            "value": 450.0
                        },
                        {
                            "kind": "set-variable",
                            "target": "v-easing",
                            "value": "ease-in-out"
                        },
                        {
                            "kind": "set-variable",
                            "target": "v-easing",
                            "value": "cubic-bezier(0.2, 0.8, 0.2, 1)"
                        }
                    ]
                }]
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid variable prototype doc");

    let r1_bytes = fig::export_fig(&doc).expect("round 1 export");
    let r1 = fig::import_fig_native(&r1_bytes).expect("round 1 import");
    r1.validate().expect("round 1 valid");

    let r2_bytes = fig::export_fig(&r1).expect("round 2 export");
    let r2 = fig::import_fig_native(&r2_bytes).expect("round 2 import");
    r2.validate().expect("round 2 valid");

    let a_node = r2.nodes.values().find(|n| n.name == "A").unwrap();
    let actions = &r2.prototype.as_ref().unwrap().interactions[&a_node.id][0].actions;
    assert_eq!(actions.len(), 4);
    assert_eq!(actions[0].kind, "if");
    let nav = &actions[0].then_actions.as_ref().unwrap()[0];
    assert_eq!(nav.kind, "navigate");
    let vars = &r2.design_system.as_ref().unwrap().variables;
    let dur_var_id = nav
        .transition_duration_var
        .as_deref()
        .expect("transitionDurationVar preserved");
    assert_eq!(vars[dur_var_id].name, "Dur");
    let ease_var_id = nav
        .transition_easing_var
        .as_deref()
        .expect("transitionEasingVar preserved");
    assert_eq!(vars[ease_var_id].name, "Ease");

    assert_eq!(actions[1].kind, "set-variable");
    assert_eq!(actions[1].value.as_ref().and_then(Value::as_f64), Some(450.0));
    assert_eq!(actions[2].kind, "set-variable");
    assert_eq!(
        actions[2].value.as_ref().and_then(Value::as_str),
        Some("ease-in-out")
    );
    assert_eq!(actions[3].kind, "set-variable");
    assert_eq!(
        actions[3].value.as_ref().and_then(Value::as_str),
        Some("cubic-bezier(0.2, 0.8, 0.2, 1)")
    );
}

#[test]
fn issue_6667_relaxed_export_scroll_behavior_devices_and_official_enums() {
    // 1) Relaxed export discards instance-override set-visibility and unsupported media actions (next/previous/stop)
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "compat-6667",
        "name": "Compat & Scroll",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["master", "inst", "f"]}],
        "nodes": {
            "master": {
                "id": "master",
                "kind": "frame",
                "name": "Master",
                "width": 100.0,
                "height": 80.0,
                "component": {"variants": {}, "properties": {}},
                "children": ["child"]
            },
            "child": {
                "id": "child",
                "kind": "rectangle",
                "name": "Child",
                "componentKey": "child",
                "width": 40.0,
                "height": 20.0
            },
            "inst": {
                "id": "inst",
                "kind": "frame",
                "name": "Inst",
                "width": 100.0,
                "height": 80.0,
                "instance": {
                    "componentId": "master",
                    "propertyValues": {},
                    "overrides": {
                        "child": {
                            "fixedToViewport": true,
                            "stickyScroll": false,
                            "prototypeInteractions": [{
                                "trigger": "click",
                                "actions": [{"kind": "set-visibility", "target": "f", "value": false}]
                            }]
                        }
                    }
                }
            },
            "f": {"id": "f", "kind": "frame", "name": "F", "width": 402.0, "height": 874.0}
        },
        "prototype": {
            "interactions": {
                "f": [
                    {
                        "trigger": "click",
                        "actions": [
                            {"kind": "media", "target": "f", "mediaAction": "next"},
                            {"kind": "media", "target": "f", "mediaAction": "stop"}
                        ]
                    },
                    {
                        "trigger": "key",
                        "key": "Gamepad:0",
                        "actions": [{"kind": "back"}]
                    }
                ]
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid compat doc");
    assert!(fig::export_fig(&doc).is_err(), "strict export refuses set-visibility/next/stop");

    let (relaxed_bytes, discarded) =
        fig::export_fig_relaxed(&doc, None).expect("relaxed export succeeds");
    assert!(discarded.contains("discarded-set-visibility-action"));
    assert!(discarded.contains("discarded-prototype-action"));
    let changes = node_changes(&relaxed_bytes);
    // scrollBehavior must not be clobbered by stickyScroll:false
    let inst_row = changes.iter().find(|n| n["name"] == "Inst").unwrap();
    let child_ov = inst_row["symbolData"]["symbolOverrides"]
        .as_array()
        .unwrap()
        .iter()
        .find(|ov| ov.get("scrollBehavior").is_some())
        .expect("scrollBehavior override present");
    assert_eq!(
        child_ov["scrollBehavior"],
        "FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"
    );
    // Gamepad key uses official UNKNOWN_CONTROLLER instead of non-official GAMEPAD
    let f_row = changes.iter().find(|n| n["name"] == "F").unwrap();
    assert_eq!(
        f_row["prototypeInteractions"][0]["event"]["keyTrigger"]["triggerDevice"],
        "UNKNOWN_CONTROLLER"
    );
    let reopened = fig::import_fig_native(&relaxed_bytes).expect("reimport relaxed");
    reopened.validate().expect("reimported relaxed doc validates");
    let f_re = reopened.nodes.values().find(|n| n.name == "F").unwrap();
    assert_eq!(
        reopened.prototype.as_ref().unwrap().interactions[&f_re.id][0].key.as_deref(),
        Some("Gamepad:0")
    );
    let inst_re = reopened.nodes.values().find(|n| n.name == "Inst").unwrap();
    let child_fields = inst_re
        .instance
        .as_ref()
        .unwrap()
        .overrides
        .values()
        .next()
        .unwrap();
    assert_eq!(child_fields.get("fixedToViewport"), Some(&json!(true)));

    // 2) Device presets: iphone-16-pro uses 402x874, iphone-17*/18* supported, and user edit beats cached figCanvasPrototypeDevices
    let mut dev_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "device-6667",
        "name": "Devices",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {"id": "f", "kind": "frame", "name": "Screen", "width": 402.0, "height": 874.0}
        },
        "designSystem": {
            "sketchContainers": {
                "nodeMetadata": {
                    "f": {"bindings": {"prototypeDevicePreset": "iphone-16-pro"}}
                }
            }
        }
    }))
    .unwrap();
    let bytes = fig::export_fig(&dev_doc).expect("export iphone-16-pro");
    let canvas = node_changes(&bytes)
        .into_iter()
        .find(|n| n["type"] == "CANVAS")
        .unwrap();
    assert_eq!(
        canvas["prototypeDevice"],
        json!({"type": "PRESET", "size": {"x": 402.0, "y": 874.0}, "presetIdentifier": "APPLE_IPHONE_16_PRO", "rotation": "NONE"})
    );

    // Import back (populates figCanvasPrototypeDevices cache), then switch frame preset to iphone-17-air
    let mut imported_dev = fig::import_fig_native(&bytes).expect("reimport device doc");
    let screen_id = imported_dev
        .nodes
        .values()
        .find(|n| n.name == "Screen")
        .unwrap()
        .id
        .clone();
    imported_dev
        .design_system
        .as_mut()
        .unwrap()
        .sketch_containers
        .get_mut("nodeMetadata")
        .unwrap()
        .as_object_mut()
        .unwrap()
        .get_mut(&screen_id)
        .unwrap()["bindings"]["prototypeDevicePreset"] = json!("iphone-17-air");
    let edited_bytes = fig::export_fig(&imported_dev).expect("export edited device");
    let edited_canvas = node_changes(&edited_bytes)
        .into_iter()
        .find(|n| n["type"] == "CANVAS")
        .unwrap();
    assert_eq!(
        edited_canvas["prototypeDevice"],
        json!({"type": "PRESET", "size": {"x": 420.0, "y": 912.0}, "presetIdentifier": "APPLE_IPHONE_17_AIR", "rotation": "NONE"})
    );

    // Also verify iphone-18-pro-max preset
    dev_doc
        .design_system
        .as_mut()
        .unwrap()
        .sketch_containers
        .get_mut("nodeMetadata")
        .unwrap()["f"]["bindings"]["prototypeDevicePreset"] = json!("iphone-18-pro-max");
    let bytes_18 = fig::export_fig(&dev_doc).expect("export iphone-18-pro-max");
    let canvas_18 = node_changes(&bytes_18)
        .into_iter()
        .find(|n| n["type"] == "CANVAS")
        .unwrap();
    assert_eq!(
        canvas_18["prototypeDevice"]["presetIdentifier"],
        "APPLE_IPHONE_18_PRO_MAX"
    );
}

#[test]
fn issue_6847_display_p3_prototype_set_variable_color_preserves_gamut() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "p3-proto-6847",
        "name": "P3 Prototype Color",
        "colorManagement": {
            "documentSpace": "display-p3",
            "referenceWhiteNits": 203.0,
            "peakLuminanceNits": 1000.0
        },
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["a"]}],
        "nodes": {
            "a": {"id": "a", "kind": "frame", "name": "A", "width": 200.0, "height": 200.0}
        },
        "designSystem": {
            "collections": {"c": {"name": "Colors", "modes": ["Default"], "defaultMode": "Default"}},
            "variables": {
                "vColor": {
                    "name": "Accent",
                    "collection": "c",
                    "kind": "color",
                    "values": {"Default": "color(display-p3 1 0 0 / 1)"}
                }
            }
        },
        "prototype": {
            "interactions": {
                "a": [{
                    "trigger": "click",
                    "actions": [
                        {
                            "kind": "set-variable",
                            "target": "vColor",
                            "value": "color(display-p3 0 1 0 / 0.8)"
                        },
                        {
                            "kind": "set-variable",
                            "target": "vColor",
                            "value": "color(display-p3 0 1 0 / 1)"
                        },
                        {
                            "kind": "if",
                            "expression": {
                                "kind": "binary",
                                "op": "eq",
                                "left": {"kind": "variable", "id": "vColor"},
                                "right": {"kind": "literal", "value": "color(display-p3 1 0 0 / 1)"}
                            },
                            "thenActions": [{"kind": "back"}],
                            "elseActions": []
                        }
                    ]
                }]
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid P3 prototype doc");

    let bytes = fig::export_fig(&doc).expect("export P3 prototype doc");
    let reopened = fig::import_fig_native(&bytes).expect("reimport P3 prototype doc");
    reopened.validate().expect("reimported P3 prototype doc validates");

    assert_eq!(
        reopened.color_management.unwrap().document_space,
        futureox_design_kernel::color::ColorSpace::DisplayP3
    );
    let a = reopened.nodes.values().find(|n| n.name == "A").unwrap();
    let actions = &reopened.prototype.as_ref().unwrap().interactions[&a.id][0].actions;
    assert_eq!(actions.len(), 3);
    let translucent = actions[0].value.as_ref().and_then(Value::as_str).unwrap();
    assert!(
        translucent.starts_with("color(display-p3 0 1 0 / 0.8"),
        "expected Display P3 translucent green, got {translucent}"
    );
    let opaque = actions[1].value.as_ref().and_then(Value::as_str).unwrap();
    assert!(
        opaque.starts_with("color(display-p3 0 1 0 / 1"),
        "expected Display P3 opaque green, got {opaque}"
    );
    assert_eq!(actions[2].kind, "if");

    // Also verify string-form Display P3 color literals validate under doc.color_management.
    let mut direct = doc.clone();
    direct.prototype = None;
    let records = BTreeMap::from([(
        "a".to_string(),
        json!({
            "guid": {"sessionID": 1, "localID": 2},
            "type": "FRAME",
            "prototypeInteractions": [{
                "event": {"interactionType": "ON_CLICK"},
                "actions": [{
                    "connectionType": "SET_VARIABLE",
                    "targetVariable": "vColor",
                    "targetVariableData": "color(display-p3 0 1 0 / 0.8)"
                }]
            }]
        }),
    )]);
    let installed = futureox_design_kernel::fig_prototype::install_fig_prototype(&mut direct, &records);
    assert!(installed.notes.is_empty(), "notes: {:?}", installed.notes);
    assert_eq!(
        direct.prototype.as_ref().unwrap().interactions["a"][0].actions[0]
            .value
            .as_ref()
            .and_then(Value::as_str),
        Some("color(display-p3 0 1 0 / 0.8)")
    );
}
