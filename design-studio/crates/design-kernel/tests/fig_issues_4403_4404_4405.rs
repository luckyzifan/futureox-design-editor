//! Regression coverage for #4403 (FIG schema fields/enums), #4404 (relaxed
//! compatibility export + texture/image import degradation) and #4405
//! (variable/style/page-mode/text-run round-trip fidelity).
use base64::Engine;
use futureox_design_kernel::{design_system, fig, scene::Document};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn guid(s: u64, l: u64) -> Value {
    json!({"sessionID": s, "localID": l})
}

fn canvas_tree(mut extra: Vec<Value>) -> Value {
    let mut changes = vec![
        json!({"guid": guid(0, 0), "phase": "CREATED", "type": "DOCUMENT", "name": "Doc", "documentColorProfile": "SRGB"}),
        json!({"guid": guid(0, 1), "phase": "CREATED", "type": "CANVAS", "name": "Page 1", "parentIndex": {"guid": guid(0, 0), "position": "a"}}),
    ];
    changes.append(&mut extra);
    json!({"nodeChanges": changes})
}

fn parse_doc(value: Value) -> Document {
    let doc: Document = serde_json::from_value(value).expect("fixture document");
    doc.validate().expect("fixture document validates");
    doc
}

fn variable_named<'a>(doc: &'a Document, name: &str) -> (&'a str, &'a design_system::Variable) {
    doc.design_system
        .as_ref()
        .unwrap()
        .variables
        .iter()
        .find(|(_, variable)| variable.name == name)
        .map(|(id, variable)| (id.as_str(), variable))
        .expect("variable by name")
}

#[test]
fn issue_4403_legal_fields_enums_export_and_roundtrip() {
    let png = base64::engine::general_purpose::STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==")
        .unwrap();
    let data_url = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&png)
    );
    let doc = parse_doc(json!({
        "schemaVersion": 39,
        "id": "issues-4403",
        "name": "Schema 4403",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["screen", "dest", "darker", "lighter", "markers", "filtered"]}],
        "prototype": {
            "interactions": {
                "screen": [
                    {"trigger": "key", "key": "Enter", "actions": [
                        {"kind": "navigate", "target": "dest", "durationMs": 300,
                         "easingCurve": "cubic-bezier(0.42, 0, 0.58, 1)"}
                    ]}
                ]
            }
        },
        "nodes": {
            "screen": {"id": "screen", "kind": "frame", "name": "Ready", "width": 160, "height": 100,
                "devStatus": "ready", "fills": [{"kind": "solid", "color": "#ffffff"}]},
            "dest": {"id": "dest", "kind": "frame", "name": "Dest", "width": 160, "height": 100,
                "devStatus": "completed"},
            "darker": {"id": "darker", "kind": "rectangle", "name": "Plus darker", "width": 20, "height": 20,
                "blend": "plus-darker", "fills": [{"kind": "solid", "color": "#ff0000"}]},
            "lighter": {"id": "lighter", "kind": "rectangle", "name": "Plus lighter", "width": 20, "height": 20,
                "blend": "plus-lighter", "fills": [{"kind": "solid", "color": "#00ff00"}]},
            "markers": {"id": "markers", "kind": "line", "name": "Markers", "width": 40, "height": 20,
                "network": {"vertices": [{"id": "v0", "x": 0, "y": 0}, {"id": "v1", "x": 40, "y": 20}],
                    "edges": [{"id": "e0", "from": "v0", "to": "v1"}], "fillRule": "nonzero"},
                "strokes": [{"paint": {"kind": "solid", "color": "#111111"}, "width": 2,
                    "cap": "butt", "startMarker": "square", "endMarker": "bar"}]},
            "filtered": {"id": "filtered", "kind": "rectangle", "name": "Filtered", "width": 20, "height": 20,
                "fills": [{
                    "kind": "image", "color": "#ffffff", "fit": "cover", "image": data_url,
                    "adjust": {"exposure": 0.1, "contrast": 0.2, "temperature": 0.05, "tint": -0.05,
                        "highlights": 0.1, "shadows": -0.1, "color": 0.2, "highlightShadowThreshold": 0.5,
                        "detail": 0.3, "vignette": 0.4, "brightness": -0.2}
                }]}
        }
    }));
    let bytes = fig::export_fig(&doc).expect("all legal fields/enums must encode");
    let reopened = fig::import_fig_native(&bytes).expect("roundtrip import");
    reopened.validate().unwrap();
    let by_name = |name: &str| {
        reopened
            .nodes
            .values()
            .find(|node| node.name == name)
            .unwrap()
    };
    assert_eq!(by_name("Ready").dev_status.as_deref(), Some("ready"));
    assert_eq!(by_name("Dest").dev_status.as_deref(), Some("completed"));
    assert_eq!(by_name("Plus darker").blend, "plus-darker");
    assert_eq!(by_name("Plus lighter").blend, "plus-lighter");
    let marker = reopened
        .nodes
        .values()
        .find(|node| node.name == "Markers")
        .unwrap();
    assert_eq!(
        marker.strokes[0].start_marker,
        futureox_design_kernel::stroke::Marker::Square
    );
    assert_eq!(
        marker.strokes[0].end_marker,
        futureox_design_kernel::stroke::Marker::Bar
    );
    let filtered = reopened
        .nodes
        .values()
        .find(|node| node.name == "Filtered")
        .unwrap();
    let adjust = filtered.fills[0].adjust.as_ref().expect("image adjust");
    assert!((adjust.detail - 0.3).abs() < 1e-5);
    assert!((adjust.vignette - 0.4).abs() < 1e-5);
    assert!((adjust.brightness + 0.2).abs() < 1e-5);
    let ready_id = &reopened
        .nodes
        .values()
        .find(|node| node.name == "Ready")
        .unwrap()
        .id;
    let interactions = &reopened.prototype.as_ref().unwrap().interactions[ready_id];
    assert_eq!(interactions[0].trigger, "key");
    assert_eq!(interactions[0].key.as_deref(), Some("Enter"));
    assert_eq!(
        interactions[0].actions[0].easing_curve.as_deref(),
        Some("cubic-bezier(0.42, 0, 0.58, 1)")
    );
    assert!(reopened.schema_version >= 37);

    // Wire-level enum ordinals match the official Kiwi schema.
    let (message, _, _) = fig::read_fig(&bytes).unwrap();
    let changes = message["nodeChanges"].as_array().unwrap();
    let wire = |name: &str| {
        changes
            .iter()
            .find(|change| change["name"] == name)
            .unwrap()
    };
    assert_eq!(wire("Ready")["devStatus"], "READY");
    assert_eq!(wire("Plus darker")["blendMode"], "PLUS_DARKER");
    assert_eq!(wire("Plus lighter")["blendMode"], "PLUS_LIGHTER");
    let event = &wire("Ready")["prototypeInteractions"][0]["event"];
    assert_eq!(event["keyTrigger"]["keyCodes"], json!([13]));
    assert_eq!(event["keyTrigger"]["triggerDevice"], "KEYBOARD");
    let action = &wire("Ready")["prototypeInteractions"][0]["actions"][0];
    assert_eq!(action["easingType"], "CUSTOM_CUBIC");
    let wire_points = action["easingFunction"].as_array().unwrap();
    assert_eq!(wire_points.len(), 4);
    assert!((wire_points[0].as_f64().unwrap() - 0.42).abs() < 1e-6);
    assert_eq!(wire_points[1].as_f64().unwrap(), 0.0);
    assert!((wire_points[2].as_f64().unwrap() - 0.58).abs() < 1e-6);
    assert_eq!(wire_points[3].as_f64().unwrap(), 1.0);
    let filter = &wire("Filtered")["fillPaints"][0]["paintFilter"];
    assert!((filter["detail"].as_f64().unwrap() - 0.3).abs() < 1e-5);
    assert!((filter["vignette"].as_f64().unwrap() - 0.4).abs() < 1e-5);
    assert!((filter["brightness"].as_f64().unwrap() + 0.2).abs() < 1e-5);
}

#[test]
fn issue_4404_relaxed_copy_downgrades_imported_fig_features_with_notes() {
    let network = |_closed: bool| {
        json!({"vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 80, "y": 0}],
            "edges": [{"id": "ab", "from": "a", "to": "b"}], "fillRule": "nonzero"})
    };
    let doc = parse_doc(json!({
        "schemaVersion": 39,
        "id": "issues-4404",
        "name": "Relaxed 4404",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": [
            "path-text", "brush", "repeated", "connector", "sticky", "button", "dest"
        ]}],
        "prototype": {
            "interactions": {
                "button": [{"trigger": "click", "actions": [
                    {"kind": "overlay", "target": "dest",
                     "overlayPosition": {"origin": "top-left", "padding": 24, "background": true,
                        "backgroundColor": "#000000", "backgroundOpacity": 0.4,
                        "closeOnOutsideClick": true}}
                ]}]
            }
        },
        "nodes": {
            "path-text": {"id": "path-text", "kind": "text", "name": "Path label", "width": 80, "height": 20,
                "text": "Along path",
                "textPath": {"network": network(false), "offset": 0, "normal": 0, "reverse": false}},
            "brush": {"id": "brush", "kind": "vector", "name": "Brush", "width": 80, "height": 20,
                "fills": [{"kind": "solid", "color": "#2244aa"}],
                "network": network(false),
                "vectorBrush": {
                    "source": {"vertices": [{"id": "a", "x": -2, "y": -2}, {"id": "b", "x": 2, "y": -2},
                        {"id": "c", "x": 2, "y": 2}, {"id": "d", "x": -2, "y": 2}],
                        "edges": [{"id": "e0", "from": "a", "to": "b"}, {"id": "e1", "from": "b", "to": "c"},
                            {"id": "e2", "from": "c", "to": "d"}, {"id": "e3", "from": "d", "to": "a"}],
                        "fillRule": "nonzero"},
                    "mode": "scatter", "width": 4.0, "spacing": 10.0, "seed": 1,
                    "rotation": 0.0, "rotationVariance": 0.0, "scaleVariance": 0.0, "scatter": 0.0,
                    "followTangent": true
                }},
            "repeated": {"id": "repeated", "kind": "rectangle", "name": "Repeated", "width": 20, "height": 20,
                "fills": [{"kind": "solid", "color": "#ff0000"}],
                "repeat": {"count": 2, "translation": {"x": 10, "y": 0}, "pivot": {"x": 0, "y": 0},
                    "rotation": 0, "scale": {"x": 1, "y": 1}}},
            "connector": {"id": "connector", "kind": "vector", "name": "Connector", "width": 40, "height": 20,
                "connector": {"from": {"point": {"x": 0, "y": 0}}, "to": {"point": {"x": 40, "y": 20}},
                    "style": "straight"}},
            "sticky": {"id": "sticky", "kind": "frame", "name": "Sticky", "width": 80, "height": 60,
                "text": "Note", "board": {"kind": "sticky"}},
            "button": {"id": "button", "kind": "frame", "name": "Open overlay", "width": 80, "height": 40},
            "dest": {"id": "dest", "kind": "frame", "name": "Overlay", "width": 120, "height": 80}
        }
    }));
    let strict = fig::export_fig(&doc).expect_err("strict export keeps refusing these features");
    assert!(!strict.to_string().is_empty());
    let before = serde_json::to_value(&doc).unwrap();
    let (bytes, discarded) =
        fig::export_fig_relaxed(&doc, None).expect("compatibility copy must succeed");
    for expected in [
        "discarded-repeat",
        "discarded-connector",
        "discarded-whiteboard",
        "discarded-overlay-settings",
    ] {
        assert!(
            discarded.contains(expected),
            "missing {expected}: {discarded:?}"
        );
    }
    assert!(
        !discarded.contains("discarded-text-path") && !discarded.contains("discarded-vector-brush"),
        "native write-back accepts authored path text and vector brushes: {discarded:?}"
    );
    assert_eq!(
        serde_json::to_value(&doc).unwrap(),
        before,
        "source must stay untouched"
    );
    let reopened = fig::import_fig_native(&bytes).expect("compatibility copy reopens");
    reopened.validate().unwrap();
    let reopened_by_name = |name: &str| {
        reopened
            .nodes
            .values()
            .find(|node| node.name == name)
            .unwrap()
    };
    let button_id = &reopened_by_name("Open overlay").id;
    let overlay_action =
        &reopened.prototype.as_ref().unwrap().interactions[button_id][0].actions[0];
    assert_eq!(overlay_action.kind, "overlay");
    let dest_id = &reopened_by_name("Overlay").id;
    assert_eq!(overlay_action.target.as_deref(), Some(dest_id.as_str()));
    assert_eq!(
        overlay_action.overlay_position.as_ref().map(|p| (
            p.origin.as_str(),
            p.padding,
            p.close_on_outside_click
        )),
        Some(("top-left", 0., Some(true))),
    );
    let path_label = reopened_by_name("Path label").text_path.as_ref().expect("path text preserved");
    assert_eq!(path_label.normal, 0.);
    let brush = reopened_by_name("Brush").vector_brush.as_ref().expect("vector brush preserved");
    assert_eq!(brush.mode, "scatter");
    assert!(reopened_by_name("Repeated").repeat.is_none());
    assert!(
        reopened
            .nodes
            .values()
            .all(|node| node.name != "Sticky" && node.name != "Connector"),
        "discarded whiteboard and connector nodes must not leave empty ghost layers"
    );
}

#[test]
fn issue_4404_relaxed_copy_preserves_populated_slots_and_downgrades_easing() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39, "id": "d", "name": "slots", "nodes": {},
        "pages": [{"id": "page", "name": "page", "background": "#ffffff", "children": ["main", "i"]}],
        "prototype": {"interactions": {"main": [{"trigger": "click", "actions": [
            {"kind": "navigate", "target": "i", "durationMs": 200, "easingCurve": "bounce"}
        ]}]}}
    })).unwrap();
    let mut main: Value = json!({"id": "main", "kind": "frame", "name": "Main", "width": 100, "height": 100,
        "children": ["host", "label"], "component": {}});
    main["component"]["slots"] = json!({"body": {"name": "Body", "targetKey": "host"}});
    let host: Value = json!({"id": "host", "kind": "frame", "name": "Host", "width": 40, "height": 40, "children": []});
    let label: Value = json!({"id": "label", "kind": "text", "name": "Label", "width": 30, "height": 20, "text": "Hi"});
    let content: Value = json!({"id": "content", "kind": "rectangle", "name": "Slot Content", "width": 20, "height": 20});
    let slot_host: Value = json!({
        "id": "slot-host-instance", "kind": "frame", "name": "Slot Host",
        "width": 40, "height": 40, "children": ["content"],
        "instanceOrigin": {"owner": "i", "key": "host", "source": "host"}
    });
    let instance: Value = json!({"id": "i", "kind": "frame", "name": "I", "width": 100, "height": 100,
        "children": ["slot-host-instance"], "instance": {"componentId": "main"}});
    doc.nodes = serde_json::from_value(json!({
        "main": main, "host": host, "label": label,
        "content": content, "slot-host-instance": slot_host, "i": instance
    })).unwrap();
    let encoded = serde_json::to_value(&doc).unwrap();
    let mut doc: Document = serde_json::from_value(encoded).unwrap();
    doc.schema_version = 39;
    // Seed populated slot content and an invalid easing value after admission.
    doc.nodes
        .get_mut("i")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .slot_contents
        .insert("body".into(), vec!["content".into()]);
    if let Some(proto) = doc.prototype.as_mut() {
        proto.interactions.get_mut("main").unwrap()[0].actions[0].easing_curve =
            Some("bounce".into());
    }
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("slots/easing downgrade");
    assert!(
        !discarded.contains("discarded-slot-content"),
        "{discarded:?}"
    );
    assert!(
        discarded.contains("discarded-prototype-easing"),
        "{discarded:?}"
    );
    let reopened = fig::import_fig_native(&bytes).expect("reopen");
    reopened.validate().unwrap();
    let inst = reopened
        .nodes
        .values()
        .find(|node| node.name == "I")
        .unwrap();
    let slots = &inst.instance.as_ref().unwrap().slot_contents;
    assert_eq!(slots.len(), 1);
    assert_eq!(slots.values().next().unwrap().len(), 1);
    assert!(reopened.nodes.values().any(|node| node.name == "Slot Content"));
}

#[test]
fn issue_4405_variables_styles_page_modes_and_emoji_bindings_roundtrip() {
    let input = canvas_tree(vec![
        json!({"guid": guid(1, 1), "type": "VARIABLE_SET", "name": "Theme", "key": "theme",
            "variableSetModes": [{"id": guid(9, 1), "name": "Light"}, {"id": guid(9, 2), "name": "Dark"}]}),
        json!({"guid": guid(1, 2), "type": "VARIABLE", "name": "Base", "key": "base",
        "variableResolvedType": "FLOAT", "variableSetID": {"assetRef": {"key": "theme"}},
        "variableDataValues": {"entries": [
            {"modeID": guid(9, 1), "variableData": {"value": {"floatValue": 0.5}}},
            {"modeID": guid(9, 2), "variableData": {"value": {"floatValue": 0.8}}}
        ]}}),
        json!({"guid": guid(1, 3), "type": "VARIABLE", "name": "Opacity alias", "key": "op-alias",
        "variableResolvedType": "FLOAT", "variableSetID": {"assetRef": {"key": "theme"}},
        "variableDataValues": {"entries": [
            {"modeID": guid(9, 1), "variableData": {"value": {"alias": {"guid": guid(1, 2)}}}},
            {"modeID": guid(9, 2), "variableData": {"value": {"alias": {"guid": guid(1, 2)}}}}
        ]}}),
        json!({"guid": guid(1, 4), "type": "VARIABLE", "name": "Style opacity", "key": "style-op",
        "variableResolvedType": "FLOAT", "variableSetID": {"assetRef": {"key": "theme"}},
        "variableDataValues": {"entries": [
            {"modeID": guid(9, 1), "variableData": {"value": {"floatValue": 50.0}}},
            {"modeID": guid(9, 2), "variableData": {"value": {"floatValue": 20.0}}}
        ]}}),
        json!({"guid": guid(1, 5), "type": "VARIABLE", "name": "Duration", "key": "duration",
        "variableResolvedType": "TIMING", "variableSetID": {"assetRef": {"key": "theme"}},
        "variableDataValues": {"entries": [
            {"modeID": guid(9, 1), "variableData": {"value": {"floatValue": 0.3}}},
            {"modeID": guid(9, 2), "variableData": {"value": {"floatValue": 0.5}}}
        ]}}),
        json!({"guid": guid(1, 6), "type": "VARIABLE", "name": "Curve", "key": "curve",
        "variableResolvedType": "EASING", "variableSetID": {"assetRef": {"key": "theme"}},
        "variableDataValues": {"entries": [
            {"modeID": guid(9, 1), "variableData": {"value": {"easingValue": {
                "easingType": "CUSTOM_CUBIC",
                "easingValue": {"bezierEasing": {"p1x": 0.5, "p1y": 0, "p2x": 0.5, "p2y": 1}}
            }}}},
            {"modeID": guid(9, 2), "variableData": {"value": {"easingValue": {"easingType": "LINEAR"}}}}
        ]}}),
        json!({"guid": guid(1, 7), "type": "VARIABLE", "name": "Accent", "key": "accent",
        "variableResolvedType": "COLOR", "variableSetID": {"assetRef": {"key": "theme"}},
        "variableDataValues": {"entries": [
            {"modeID": guid(9, 1), "variableData": {"value": {"colorValue": {"r": 0.0, "g": 0.0, "b": 1.0, "a": 1.0}}}},
            {"modeID": guid(9, 2), "variableData": {"value": {"colorValue": {"r": 1.0, "g": 0.0, "b": 0.0, "a": 1.0}}}}
        ]}}),
        json!({"guid": guid(1, 20), "type": "TEXT", "styleType": "TEXT", "name": "Heading 32",
        "parentIndex": {"guid": guid(0, 0), "position": "b"},
        "fontSize": 32, "fontName": {"family": "Inter", "style": "Bold Italic"},
        "fillPaints": [{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 0, "a": 1}}],
        "variableConsumptionMap": {"entries": [
            {"variableField": "FONT_SIZE", "variableData": {"value": {"alias": {"guid": guid(1, 8)}}}},
            {"variableField": "OPACITY", "variableData": {"value": {"alias": {"guid": guid(1, 4)}}}}
        ]}}),
        json!({"guid": guid(1, 8), "type": "VARIABLE", "name": "Heading size", "key": "heading-size",
        "variableResolvedType": "FLOAT", "variableSetID": {"assetRef": {"key": "theme"}},
        "variableDataValues": {"entries": [
            {"modeID": guid(9, 1), "variableData": {"value": {"floatValue": 32}}},
            {"modeID": guid(9, 2), "variableData": {"value": {"floatValue": 28}}}
        ]}}),
        json!({"guid": guid(1, 21), "type": "RECTANGLE", "styleType": "FILL", "name": "Fade fill",
            "parentIndex": {"guid": guid(0, 0), "position": "c"},
            "fillPaints": [{"type": "SOLID", "color": {"r": 1, "g": 0, "b": 0, "a": 1},
                "opacityVar": {"value": {"alias": {"guid": guid(1, 3)}}}}]}),
        json!({"guid": guid(1, 30), "type": "RECTANGLE", "name": "Width base",
        "parentIndex": {"guid": guid(0, 1), "position": "a"}, "size": {"x": 20, "y": 20},
        "variableConsumptionMap": {"entries": [
            {"variableField": "WIDTH", "variableData": {"value": {"alias": {"guid": guid(1, 2)}}}}
        ]}}),
        json!({"guid": guid(1, 31), "type": "RECTANGLE", "name": "Opacity alias user",
        "parentIndex": {"guid": guid(0, 1), "position": "b"}, "size": {"x": 20, "y": 20},
        "variableConsumptionMap": {"entries": [
            {"variableField": "OPACITY", "variableData": {"value": {"alias": {"guid": guid(1, 3)}}}}
        ]}}),
        json!({"guid": guid(1, 32), "type": "TEXT", "name": "Emoji",
        "parentIndex": {"guid": guid(0, 1), "position": "c"}, "size": {"x": 80, "y": 24},
        "fontSize": 16,
        "textData": {"characters": "😀A", "characterStyleIDs": [0, 1], "styleOverrideTable": [{
            "styleID": 1,
            "fillPaints": [{"type": "SOLID", "visible": true, "color": {"r": 0, "g": 0, "b": 1, "a": 1},
                "colorVar": {"value": {"alias": {"guid": guid(1, 7)}}}}]
        }]}}),
    ]);
    let canvas = {
        let mut tree = input.clone();
        tree["nodeChanges"][1]["variableModeBySetMap"] = json!({"entries": [
            {"variableSetID": {"assetRef": {"key": "theme"}}, "variableModeID": guid(9, 2)}
        ]});
        tree
    };
    let doc = fig::document_from_canvas(&canvas, BTreeMap::new(), vec![]).unwrap();
    doc.validate().unwrap();
    assert_eq!(doc.pages[0].variable_modes["theme"], "Dark");
    assert_eq!(variable_named(&doc, "Base").1.values["Light"], json!(0.5));
    assert_eq!(
        variable_named(&doc, "Opacity alias").1.values["Light"]["alias"],
        "fig-1-2"
    );
    assert_eq!(variable_named(&doc, "Duration").1.kind, "timing");
    assert_eq!(variable_named(&doc, "Curve").1.kind, "easing");
    assert_eq!(
        variable_named(&doc, "Curve").1.values["Light"],
        json!("cubic-bezier(0.5, 0, 0.5, 1)")
    );
    let emoji = doc
        .nodes
        .values()
        .find(|node| node.name == "Emoji")
        .unwrap();
    assert_eq!(emoji.text_runs[0].start, 2);
    assert_eq!(
        emoji.bindings.get("textRuns.0.color").map(String::as_str),
        Some("fig-1-7")
    );
    let heading = doc
        .design_system
        .as_ref()
        .unwrap()
        .styles
        .values()
        .find(|style| style.name == "Heading 32")
        .unwrap();
    assert_eq!(heading.value["fontSize"], json!(32.0));
    assert_eq!(heading.value["italic"], json!(true));
    assert_eq!(heading.value["weight"], json!(700.0));
    assert_eq!(
        heading.bindings.get("opacity").map(String::as_str),
        Some("fig-1-4")
    );

    let bytes = fig::export_fig(&doc).expect("export variable/style document");
    let reopened = fig::import_fig_native(&bytes).expect("reimport");
    reopened.validate().unwrap();
    let collection_id = reopened
        .design_system
        .as_ref()
        .unwrap()
        .collections
        .keys()
        .next()
        .unwrap();
    assert_eq!(
        reopened.pages[0]
            .variable_modes
            .get(collection_id)
            .map(String::as_str),
        Some("Dark")
    );
    let (base_id, base) = variable_named(&reopened, "Base");
    assert_eq!(base.kind, "number");
    assert!((base.values["Light"].as_f64().unwrap() - 0.5).abs() < 1e-9);
    assert!((base.values["Dark"].as_f64().unwrap() - 0.8).abs() < 1e-6);
    let (_, alias) = variable_named(&reopened, "Opacity alias");
    assert_eq!(alias.kind, "number");
    assert_eq!(alias.values["Light"]["alias"], base_id);
    assert_eq!(alias.values["Dark"]["alias"], base_id);
    let (style_op_id, style_op) = variable_named(&reopened, "Style opacity");
    assert_eq!(style_op.kind, "number");
    assert!((style_op.values["Light"].as_f64().unwrap() - 0.5).abs() < 1e-9);
    assert!((style_op.values["Dark"].as_f64().unwrap() - 0.2).abs() < 1e-9);
    let (duration_id, duration) = variable_named(&reopened, "Duration");
    assert_eq!(duration.kind, "timing");
    assert_eq!(duration.values["Light"], json!(300.0));
    assert_eq!(duration.values["Dark"], json!(500.0));
    let (_, curve) = variable_named(&reopened, "Curve");
    assert_eq!(curve.kind, "easing");
    assert_eq!(curve.values["Light"], json!("cubic-bezier(0.5, 0, 0.5, 1)"));
    assert_eq!(curve.values["Dark"], json!("linear"));
    let width_node = reopened
        .nodes
        .values()
        .find(|node| node.name == "Width base")
        .unwrap();
    let opacity_node = reopened
        .nodes
        .values()
        .find(|node| node.name == "Opacity alias user")
        .unwrap();
    let system = reopened.design_system.as_ref().unwrap();
    let resolve_binding = |node: &futureox_design_kernel::scene::Node, path: &str| {
        let id = node.bindings.get(path).unwrap();
        design_system::value(system, id, &system.active_modes).unwrap()
    };
    assert_eq!(resolve_binding(width_node, "width"), json!(0.5));
    assert_eq!(resolve_binding(opacity_node, "opacity"), json!(0.5));
    let fade = system
        .styles
        .values()
        .find(|style| style.name == "Fade fill")
        .unwrap();
    let fade_binding = fade.bindings.get("fills.0.opacity").unwrap();
    assert_eq!(
        design_system::value(system, fade_binding, &system.active_modes).unwrap(),
        json!(0.5)
    );
    let _ = (style_op_id, duration_id);
    let heading = reopened
        .design_system
        .as_ref()
        .unwrap()
        .styles
        .values()
        .find(|style| style.name == "Heading 32")
        .unwrap();
    assert_eq!(heading.value["fontSize"], json!(32.0));
    assert_eq!(heading.value["italic"], json!(true));
    assert_eq!(heading.value["weight"], json!(700.0));
    let emoji = reopened
        .nodes
        .values()
        .find(|node| node.name == "Emoji")
        .unwrap();
    assert_eq!(emoji.text_runs[0].start, 2);
    assert!(emoji.bindings.contains_key("textRuns.0.color"));
}

#[test]
fn issue_4405_shared_text_style_keeps_size_and_italic_in_wire() {
    let canvas = canvas_tree(vec![
        json!({"guid": guid(1, 20), "type": "TEXT", "styleType": "TEXT", "name": "Heading 32",
            "parentIndex": {"guid": guid(0, 0), "position": "b"},
            "fontSize": 32, "fontName": {"family": "Inter", "style": "Bold Italic"},
            "fillPaints": [{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 0, "a": 1}}]}),
        json!({"guid": guid(1, 21), "type": "TEXT", "name": "Title", "parentIndex": {"guid": guid(0, 1), "position": "a"},
            "size": {"x": 120, "y": 40}, "fontSize": 16, "inheritTextStyleID": guid(1, 20),
            "textData": {"characters": "Hi"}}),
    ]);
    let doc = fig::document_from_canvas(&canvas, BTreeMap::new(), vec![]).unwrap();
    doc.validate().unwrap();
    let bytes = fig::export_fig(&doc).unwrap();
    let (message, _, _) = fig::read_fig(&bytes).unwrap();
    let style_record = message["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|change| change["styleType"] == "TEXT")
        .unwrap();
    assert_eq!(style_record["fontSize"], json!(32.0));
    assert!(
        style_record["fontName"]["style"]
            .as_str()
            .is_some_and(|style| style.contains("Italic")),
        "{style_record:?}"
    );
    let reopened = fig::import_fig_native(&bytes).unwrap();
    let style = reopened
        .design_system
        .as_ref()
        .unwrap()
        .styles
        .values()
        .find(|style| style.name == "Heading 32")
        .unwrap();
    assert_eq!(style.value["fontSize"], json!(32.0));
    assert_eq!(style.value["italic"], json!(true));
}

#[test]
fn issue_4405_stale_image_crop_transform_is_ignored_for_fill_and_fit() {
    let input = canvas_tree(vec![
        json!({"guid": guid(1, 3), "type": "RECTANGLE", "name": "Fill",
            "parentIndex": {"guid": guid(0, 1), "position": "a"}, "size": {"x": 40, "y": 20},
            "fillPaints": [{"type": "IMAGE", "image": {"hash": [0xaa, 0xbb]}, "imageScaleMode": "FILL",
                "transform": {"m00": 2, "m01": 0, "m02": 0, "m10": 0, "m11": 2, "m12": 0}}]}),
        json!({"guid": guid(1, 4), "type": "RECTANGLE", "name": "Fit",
            "parentIndex": {"guid": guid(0, 1), "position": "b"}, "size": {"x": 40, "y": 20},
            "fillPaints": [{"type": "IMAGE", "image": {"hash": [0xaa, 0xbb]}, "imageScaleMode": "FIT",
                "transform": {"m00": 2, "m01": 0, "m02": 0, "m10": 0, "m11": 2, "m12": 0}}]}),
        json!({"guid": guid(1, 5), "type": "RECTANGLE", "name": "Stretch",
            "parentIndex": {"guid": guid(0, 1), "position": "c"}, "size": {"x": 40, "y": 20},
            "fillPaints": [{"type": "IMAGE", "image": {"hash": [0xaa, 0xbb]}, "imageScaleMode": "STRETCH",
                "transform": {"m00": 2, "m01": 0, "m02": 0, "m10": 0, "m11": 2, "m12": 0}}]}),
    ]);
    let png = base64::engine::general_purpose::STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==")
        .unwrap();
    let doc =
        fig::document_from_canvas(&input, BTreeMap::from([("aabb".into(), png)]), vec![]).unwrap();
    doc.validate().unwrap();
    let by_name = |name: &str| doc.nodes.values().find(|node| node.name == name).unwrap();
    assert!(by_name("Fill").fills[0].transform.is_none());
    assert!(by_name("Fit").fills[0].transform.is_none());
    assert_eq!(
        by_name("Stretch").fills[0].transform.unwrap().0,
        [0.5, 0.0, 0.0, 0.5, 0.0, 0.0]
    );
}

#[test]
fn issue_4404_glass_bevel_is_clamped_with_a_note() {
    let doc = fig::document_from_canvas(
        &canvas_tree(vec![json!({
            "guid": guid(1, 3), "type": "RECTANGLE", "name": "Glass",
            "parentIndex": {"guid": guid(0, 1), "position": "a"}, "size": {"x": 40, "y": 40},
            "effects": [{"type": "GLASS", "radius": 4, "visible": true,
                "refractionRadius": 8, "refractionIntensity": 0.5, "chromaticAberration": 0.1,
                "specularAngle": 30, "specularIntensity": 0.4, "bevelSize": 0.0001}]
        })]),
        BTreeMap::new(),
        vec![],
    )
    .unwrap();
    doc.validate().unwrap();
    let glass = doc.nodes["fig-1-3"].effects[0].glass.as_ref().unwrap();
    assert_eq!(glass.bevel_size, Some(0.001));
    let receipt = &doc.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"]["fig-1-3"]
        ["bindings"]["figUntranslated"];
    assert!(receipt.as_str().unwrap().contains("bevelSize"));
}
