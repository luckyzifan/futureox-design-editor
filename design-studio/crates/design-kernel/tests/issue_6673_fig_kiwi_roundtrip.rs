use futureox_design_kernel::{fig, interop, prototype::SpringParams, scene::Document};
use serde_json::{Value, json};

fn decode_canvas_changes(fig_bytes: &[u8]) -> Vec<Value> {
    let files = interop::read_zip_public(fig_bytes).expect("valid .fig zip");
    let decoded = fig::decode_canvas(&files["canvas.fig"]).expect("decode fig-kiwi");
    decoded
        .get("nodeChanges")
        .and_then(Value::as_array)
        .cloned()
        .expect("nodeChanges array")
}

fn node_binding<'a>(doc: &'a Document, id: &str, key: &str) -> Option<&'a str> {
    doc.nodes
        .get(id)
        .and_then(|node| node.bindings.get(key))
        .map(String::as_str)
        .or_else(|| {
            doc.design_system
                .as_ref()
                .and_then(|system| system.sketch_containers.get("nodeMetadata"))
                .and_then(|metadata| metadata.get(id))
                .and_then(|entry| entry.get("bindings"))
                .and_then(|bindings| bindings.get(key))
                .and_then(Value::as_str)
        })
}

#[test]
fn fig_kiwi_roundtrips_prototype_background_color_and_ccw90_landscape_rotation() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "proto-bg-rot-6673",
        "name": "Prototype Background and Landscape Rotation",
        "pages": [{
            "id": "page-1",
            "name": "Page 1",
            "background": "#f5f5f5",
            "children": ["screen-1"]
        }],
        "nodes": {
            "screen-1": {
                "id": "screen-1",
                "kind": "frame",
                "name": "Screen 1",
                "width": 874.0,
                "height": 402.0
            }
        },
        "designSystem": {
            "sketchContainers": {
                "nodeMetadata": {
                    "screen-1": {
                        "bindings": {
                            "prototypeDevicePreset": "iphone-16-pro",
                            "prototypeDeviceOrientation": "landscape",
                            "prototypeBackgroundColor": "#1a2b3c"
                        }
                    }
                }
            }
        },
        "prototype": {
            "startNode": "screen-1",
            "interactions": {}
        }
    }))
    .unwrap();
    doc.validate().expect("valid authored document");

    let exported = fig::export_fig(&doc).expect("export .fig");
    let changes = decode_canvas_changes(&exported);
    let canvas = changes
        .iter()
        .find(|n| n.get("type").and_then(Value::as_str) == Some("CANVAS"))
        .expect("CANVAS node");

    assert_eq!(canvas["prototypeDevice"]["presetIdentifier"], "APPLE_IPHONE_16_PRO");
    assert_eq!(canvas["prototypeDevice"]["rotation"], "CCW_90");

    let bg = canvas
        .get("prototypeBackgroundColor")
        .expect("prototypeBackgroundColor exported at ordinal 141");
    assert!((bg["r"].as_f64().unwrap() - 0x1a as f64 / 255.0).abs() < 1e-4);
    assert!((bg["g"].as_f64().unwrap() - 0x2b as f64 / 255.0).abs() < 1e-4);
    assert!((bg["b"].as_f64().unwrap() - 0x3c as f64 / 255.0).abs() < 1e-4);
    assert!((bg["a"].as_f64().unwrap() - 1.0).abs() < 1e-4);

    // Re-import and confirm full roundtrip of both landscape rotation and prototypeBackgroundColor
    let reopened = fig::import_fig_native(&exported).expect("reimport .fig");
    reopened.validate().expect("reimported doc validates");
    let page_id = &reopened.pages[0].id;
    let containers = &reopened
        .design_system
        .as_ref()
        .expect("designSystem")
        .sketch_containers;
    assert_eq!(
        containers["figCanvasPrototypeDevices"][page_id]["rotation"],
        "CCW_90"
    );
    assert_eq!(
        containers["figCanvasPrototypeBackgrounds"][page_id],
        "#1a2b3c"
    );
    let frame = reopened
        .nodes
        .values()
        .find(|n| n.name == "Screen 1")
        .expect("reimported frame");
    assert_eq!(
        node_binding(&reopened, &frame.id, "prototypeDeviceOrientation"),
        Some("landscape")
    );

    // Export again from the reimported document (cached containers) and confirm preservation
    let exported_again = fig::export_fig(&reopened).expect("re-export .fig");
    let changes_again = decode_canvas_changes(&exported_again);
    let canvas_again = changes_again
        .iter()
        .find(|n| n.get("type").and_then(Value::as_str) == Some("CANVAS"))
        .expect("CANVAS node on re-export");
    assert_eq!(canvas_again["prototypeDevice"]["rotation"], "CCW_90");
    assert!(canvas_again.get("prototypeBackgroundColor").is_some());
}

#[test]
fn fig_kiwi_roundtrips_advanced_export_settings_options() {
    let fields = json!([
        {
            "index": 0,
            "fields": {
                "contentsOnly": false,
                "colorProfile": "SRGB",
                "useAbsoluteBounds": true
            }
        },
        {
            "index": 1,
            "fields": {
                "contentsOnly": false,
                "colorProfile": "DISPLAY_P3",
                "svgOutlineText": false,
                "svgIncludeId": true,
                "svgSimplifyStroke": false
            }
        }
    ]);
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "export-opts-6673",
        "name": "Export Settings Advanced Options",
        "pages": [{
            "id": "page-1",
            "name": "Page 1",
            "background": "#ffffff",
            "children": ["card"]
        }],
        "nodes": {
            "card": {
                "id": "card",
                "kind": "frame",
                "name": "Card",
                "width": 120.0,
                "height": 80.0,
                "exportSettings": [
                    { "id": "e0", "format": "png", "scale": 2.0, "suffix": "@2x", "includeBoundingBox": true },
                    { "id": "e1", "format": "svg", "scale": 1.0, "suffix": "-icon" }
                ]
            }
        },
        "designSystem": {
            "sketchContainers": {
                "nodeMetadata": {
                    "card": {
                        "bindings": {
                            "sketchExportFormatFields": fields.to_string()
                        }
                    }
                }
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid export settings doc");

    let exported = fig::export_fig(&doc).expect("export .fig");

    let changes = decode_canvas_changes(&exported);
    let card_wire = changes
        .iter()
        .find(|n| n.get("name").and_then(Value::as_str) == Some("Card"))
        .expect("Card node in wire");
    let wire_settings = card_wire["exportSettings"].as_array().expect("exportSettings");
    assert_eq!(wire_settings.len(), 2);
    assert_eq!(wire_settings[0]["contentsOnly"], false);
    assert_eq!(wire_settings[0]["colorProfile"], "SRGB");
    assert_eq!(wire_settings[0]["useAbsoluteBounds"], true);
    assert_eq!(wire_settings[1]["contentsOnly"], false);
    assert_eq!(wire_settings[1]["colorProfile"], "DISPLAY_P3_V4");
    assert_eq!(wire_settings[1]["svgOutlineText"], false);
    assert_eq!(wire_settings[1]["svgIDMode"], "ALWAYS");
    assert_eq!(wire_settings[1]["svgSimplifyStroke"], false);

    // Re-import and verify every option survives with zero exportSettings(partial) warning
    let reopened = fig::import_fig_native(&exported).expect("reimport .fig");
    reopened.validate().expect("reimported doc validates");
    let card = reopened
        .nodes
        .values()
        .find(|n| n.name == "Card")
        .expect("reimported Card");
    assert_eq!(card.export_settings.len(), 2);
    assert_eq!(card.export_settings[0].include_bounding_box, Some(true));
    let untranslated = node_binding(&reopened, &card.id, "figUntranslated").unwrap_or("");
    assert!(
        !untranslated.contains("exportSettings(partial)"),
        "expected clean import, got {untranslated}"
    );
    let raw_fields = node_binding(&reopened, &card.id, "sketchExportFormatFields")
        .expect("retained sketchExportFormatFields");
    let parsed: Vec<Value> = serde_json::from_str(raw_fields).expect("valid retained fields json");
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0]["fields"]["contentsOnly"], false);
    assert_eq!(parsed[0]["fields"]["colorProfile"], "SRGB");
    assert_eq!(parsed[0]["fields"]["useAbsoluteBounds"], true);
    assert_eq!(parsed[1]["fields"]["contentsOnly"], false);
    assert_eq!(parsed[1]["fields"]["colorProfile"], "DISPLAY_P3");
    assert_eq!(parsed[1]["fields"]["svgOutlineText"], false);
    assert_eq!(parsed[1]["fields"]["svgIncludeId"], true);
    assert_eq!(parsed[1]["fields"]["svgSimplifyStroke"], false);
}

#[test]
fn fig_kiwi_roundtrips_hover_delay_initial_velocity_else_if_scoped_mode_and_link_param() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "proto-adv-6673",
        "name": "Prototype Advanced Roundtrip",
        "pages": [{
            "id": "page-1",
            "name": "Page 1",
            "background": "#ffffff",
            "children": ["a", "b"]
        }],
        "nodes": {
            "a": { "id": "a", "kind": "frame", "name": "A", "width": 200.0, "height": 200.0 },
            "b": { "id": "b", "kind": "frame", "name": "B", "width": 200.0, "height": 200.0 }
        },
        "designSystem": {
            "collections": {
                "theme": { "name": "Theme", "modes": ["Light", "Dark"], "defaultMode": "Light" }
            },
            "variables": {
                "step": { "name": "Step", "collection": "theme", "kind": "number", "values": { "Light": 1, "Dark": 2 } },
                "slug": { "name": "Slug", "collection": "theme", "kind": "string", "values": { "Light": "home", "Dark": "about" } }
            }
        },
        "prototype": {
            "startNode": "a",
            "interactions": {
                "a": [
                    {
                        "trigger": "hover",
                        "delayMs": 300,
                        "actions": [
                            {
                                "kind": "navigate",
                                "target": "b",
                                "transitionStyle": "dissolve",
                                "durationMs": 400,
                                "easingCurve": "custom-spring",
                                "springPreset": "custom",
                                "springParams": {
                                    "mass": 1.5,
                                    "stiffness": 320.0,
                                    "damping": 18.0,
                                    "initialVelocity": 12.5
                                }
                            },
                            {
                                "kind": "set-variable",
                                "targetVariableSetId": "theme",
                                "targetVariableModeId": "Dark",
                                "targetNodeId": "b"
                            },
                            {
                                "kind": "if",
                                "expression": { "kind": "binary", "op": "eq", "left": { "kind": "variable", "id": "step" }, "right": { "kind": "literal", "value": 1 } },
                                "thenActions": [{ "kind": "back" }],
                                "elseIf": [
                                    {
                                        "condition": { "kind": "binary", "op": "eq", "left": { "kind": "variable", "id": "step" }, "right": { "kind": "literal", "value": 2 } },
                                        "actions": [{ "kind": "close-overlay" }]
                                    }
                                ],
                                "elseActions": [{
                                    "kind": "open-link",
                                    "linkParam": {
                                        "kind": "binary",
                                        "op": "concat",
                                        "left": { "kind": "literal", "value": "https://example.com/" },
                                        "right": { "kind": "variable", "id": "slug" }
                                    },
                                    "openInNewTab": true
                                }]
                            }
                        ]
                    }
                ]
            }
        }
    }))
    .unwrap();
    doc.validate().expect("valid advanced prototype doc");

    let exported = fig::export_fig(&doc).expect("export .fig");
    let reopened = fig::import_fig_native(&exported).expect("reimport .fig");
    reopened.validate().expect("reimported advanced doc validates");

    let a_node = reopened.nodes.values().find(|n| n.name == "A").unwrap();
    let b_node = reopened.nodes.values().find(|n| n.name == "B").unwrap();
    let events = &reopened.prototype.as_ref().unwrap().interactions[&a_node.id];
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].trigger, "hover");
    assert_eq!(events[0].delay_ms, 300);

    let nav = &events[0].actions[0];
    assert_eq!(
        nav.spring_params,
        Some(SpringParams {
            mass: 1.5,
            stiffness: 320.0,
            damping: 18.0,
            initial_velocity: Some(12.5),
        })
    );

    let scoped_mode = &events[0].actions[1];
    assert_eq!(scoped_mode.target_node_id.as_deref(), Some(b_node.id.as_str()));

    let cond = &events[0].actions[2];
    assert_eq!(cond.kind, "if");
    assert_eq!(cond.else_if_branches.len(), 1);
    assert_eq!(cond.else_if_branches[0].actions[0].kind, "close-overlay");

    let dyn_link = &cond.else_actions.as_ref().unwrap()[0];
    assert_eq!(dyn_link.kind, "open-link");
    assert!(dyn_link.link_param.is_some());
    assert_eq!(dyn_link.open_in_new_tab, Some(true));
}
