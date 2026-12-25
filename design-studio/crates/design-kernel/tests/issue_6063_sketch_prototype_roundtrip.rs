//! Regression coverage for issue #6063: Sketch prototype roundtrip fidelity.
use futureox_design_kernel::{
    interop::{export_sketch, import_sketch, read_zip_public},
    scene::Document,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Write;

fn base_document(interactions: Value) -> Value {
    let mut document = json!({
        "schemaVersion": 42,
        "id": "doc-6063",
        "name": "issue 6063",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["a", "b"]}],
        "nodes": {
            "a": {
                "id": "a", "kind": "frame", "name": "Frame A", "clip": true,
                "width": 320, "height": 480, "transform": [1, 0, 0, 1, 0, 0],
                "fills": [], "children": ["hot"]
            },
            "hot": {
                "id": "hot", "kind": "rectangle", "name": "Hotspot",
                "width": 80, "height": 40, "transform": [1, 0, 0, 1, 20, 30],
                "fills": []
            },
            "b": {
                "id": "b", "kind": "frame", "name": "Frame B", "clip": true,
                "width": 320, "height": 480, "transform": [1, 0, 0, 1, 400, 0],
                "fills": [], "children": []
            }
        }
    });
    if !interactions.is_null() {
        document["prototype"] = json!({"startNode": "a", "interactions": interactions});
    }
    document
}

fn parse(document: Value) -> Document {
    serde_json::from_value(document).unwrap()
}

fn page_of(archive: &[u8]) -> Value {
    let files = read_zip_public(archive).unwrap();
    let name = files
        .keys()
        .find(|name| name.starts_with("pages/") && name.ends_with(".json"))
        .unwrap();
    serde_json::from_slice(&files[name]).unwrap()
}

fn find_layer<'a>(layers: &'a [Value], name: &str) -> Option<&'a Value> {
    for layer in layers {
        if layer["name"] == name {
            return Some(layer);
        }
        if let Some(children) = layer["layers"].as_array()
            && let Some(found) = find_layer(children, name)
        {
            return Some(found);
        }
    }
    None
}

fn layer_named<'a>(page: &'a Value, name: &str) -> &'a Value {
    find_layer(page["layers"].as_array().unwrap(), name)
        .unwrap_or_else(|| panic!("missing exported layer {name}"))
}

fn node_by_name<'a>(doc: &'a Document, name: &str) -> &'a futureox_design_kernel::scene::Node {
    doc.nodes
        .values()
        .find(|node| node.name == name)
        .unwrap_or_else(|| panic!("missing imported node {name}"))
}

fn write_zip(files: BTreeMap<String, Vec<u8>>) -> Vec<u8> {
    let mut archive = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, contents) in files {
        archive
            .start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        archive.write_all(&contents).unwrap();
    }
    archive.finish().unwrap().into_inner()
}

fn native_archive(page: Value) -> Vec<u8> {
    let document = json!({
        "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/p"}],
        "colorSpace": 1
    });
    write_zip(BTreeMap::from([
        (
            "meta.json".into(),
            br#"{"appVersion":"2026.4.2","version":197}"#.to_vec(),
        ),
        (
            "document.json".into(),
            serde_json::to_vec(&document).unwrap(),
        ),
        ("pages/p.json".into(), serde_json::to_vec(&page).unwrap()),
    ]))
}

#[test]
fn backdrop_only_overlay_stays_transparent_across_roundtrip() {
    let mut document = base_document(Value::Null);
    let overlay_binding = json!({
        "interaction": 0,
        "settings": {
            "_class": "MSImmutableFlowOverlaySettings", "offset": "{0, 0}",
            "overlayType": 0, "sourceAnchor": "{0.5, 0.5}", "overlayAnchor": "{0.5, 0.5}"
        },
        "backdrop": {
            "fill": {
                "_class": "fill", "fillType": 0, "layeringType": 2, "isEnabled": true,
                "color": {"_class": "color", "alpha": 0.6, "red": 0.067, "green": 0.133, "blue": 0.2}
            }
        }
    });
    document["nodes"]["b"]["bindings"]["sketchOverlay"] = json!(overlay_binding.to_string());
    let doc = parse(document);
    let archive = export_sketch(&doc).unwrap();
    let page = page_of(&archive);
    let exported = layer_named(&page, "Frame B");
    assert_eq!(exported["presentationStyle"], 1);
    assert_eq!(exported["hasBackgroundColor"], false);
    assert!(
        exported["style"]["fills"]
            .as_array()
            .unwrap()
            .iter()
            .all(|fill| fill["layeringType"] == 2)
    );
    let reimported = import_sketch(&archive).unwrap();
    let b = node_by_name(&reimported, "Frame B");
    assert!(
        b.fills.is_empty(),
        "backdrop fill leaked into frame fills: {:?}",
        b.fills
    );
}

#[test]
fn hold_triggers_keep_semantics_and_report_lossy_native_flow() {
    for trigger in ["while-hovering", "while-pressing"] {
        let doc = parse(base_document(json!({
            "hot": [{
                "trigger": trigger,
                "actions": [{"kind": "navigate", "target": "b", "transitionStyle": "dissolve", "durationMs": 300}]
            }]
        })));
        let archive = export_sketch(&doc).unwrap();
        let page = page_of(&archive);
        let hot = layer_named(&page, "Hotspot");
        assert_eq!(
            hot["flow"]["destinationArtboardID"],
            layer_named(&page, "Frame B")["do_objectID"]
        );
        let info = &hot["userInfo"]["com.futureox.design-kernel"];
        assert_eq!(info["prototypeInteractions"][0]["trigger"], trigger);
        let lossy = info["lossy"].as_array().unwrap();
        assert!(
            lossy
                .iter()
                .any(|note| note == "flow-hold-trigger-approximated")
        );
        assert!(
            lossy
                .iter()
                .any(|note| note == "prototype-interactions-in-userInfo")
        );
        let reimported = import_sketch(&archive).unwrap();
        let hot_id = node_by_name(&reimported, "Hotspot").id.clone();
        let events = &reimported.prototype.as_ref().unwrap().interactions[&hot_id];
        assert_eq!(events[0].trigger, trigger);
        assert_eq!(events[0].actions[0].kind, "navigate");
    }
}

#[test]
fn default_animated_durations_materialize_as_300ms_and_keep_roundtrip() {
    let cases = vec![
        json!({"kind": "navigate", "target": "b", "transitionStyle": null}),
        json!({"kind": "navigate", "target": "b", "transitionStyle": "slide-left"}),
        json!({"kind": "navigate", "target": "b", "transitionStyle": "dissolve"}),
        json!({"kind": "navigate", "target": "b", "transitionShouldSmartAnimate": true}),
    ];
    for action in cases {
        let doc = parse(base_document(json!({
            "hot": [{"trigger": "click", "actions": [action]}]
        })));
        let archive = export_sketch(&doc).unwrap();
        let page = page_of(&archive);
        let hot = layer_named(&page, "Hotspot");
        assert_eq!(hot["flow"]["duration"], 0.3);
        assert_eq!(hot["flow"]["transition"]["duration"], 0.3);
        let reimported = import_sketch(&archive).unwrap();
        let hot_id = node_by_name(&reimported, "Hotspot").id.clone();
        let event = &reimported.prototype.as_ref().unwrap().interactions[&hot_id][0];
        assert_eq!(event.actions[0].duration_ms, 300);
    }

    // Native Sketch Smart Animate without a duration key uses 300ms, not instant.
    let page = json!({
        "_class": "page", "do_objectID": "p", "name": "Page",
        "layers": [
            {"_class": "group", "groupBehavior": 1, "do_objectID": "A", "name": "A",
             "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
             "layers": [
                 {"_class": "rectangle", "do_objectID": "hot", "name": "Hot",
                  "frame": {"_class": "rect", "x": 10, "y": 10, "width": 20, "height": 20},
                  "flow": {"_class": "MSImmutableFlowConnection", "destinationArtboardID": "B",
                           "animationType": 5, "interactionTrigger": 1, "interactionAction": 1}}
             ]},
            {"_class": "group", "groupBehavior": 1, "do_objectID": "B", "name": "B",
             "frame": {"_class": "rect", "x": 200, "y": 0, "width": 100, "height": 100}, "layers": []}
        ]
    });
    let doc = import_sketch(&native_archive(page)).unwrap();
    let hot = node_by_name(&doc, "Hot");
    let event = &doc.prototype.as_ref().unwrap().interactions[&hot.id][0];
    assert_eq!(event.actions[0].duration_ms, 300);
    assert!(event.actions[0].transition_style.is_none());
}

#[test]
fn dangling_userinfo_targets_are_sanitized_and_fall_back_to_native_flow() {
    let doc = parse(base_document(json!({
        "hot": [{
            "trigger": "click",
            "actions": [{
                "kind": "navigate", "target": "b", "transitionStyle": "dissolve",
                "durationMs": 300, "transitionShouldSmartAnimate": false
            }]
        }]
    })));
    let mut files = read_zip_public(&export_sketch(&doc).unwrap()).unwrap();
    let page_name = files
        .keys()
        .find(|name| name.starts_with("pages/"))
        .unwrap()
        .clone();
    let mut page: Value = serde_json::from_slice(&files[&page_name]).unwrap();
    fn corrupt_page(layer: &mut Value) {
        if layer["name"] == "Hotspot" {
            layer["userInfo"]["com.futureox.design-kernel"]["prototypeInteractions"][0]["actions"]
                [0]["target"] = json!("deleted-frame");
        }
        if let Some(children) = layer["layers"].as_array_mut() {
            for child in children {
                corrupt_page(child);
            }
        }
    }
    for layer in page["layers"].as_array_mut().unwrap() {
        corrupt_page(layer);
    }
    files.insert(page_name, serde_json::to_vec(&page).unwrap());
    let archive = write_zip(files);
    let imported = import_sketch(&archive).unwrap();
    let hot = node_by_name(&imported, "Hotspot");
    let target = node_by_name(&imported, "Frame B");
    let event = &imported.prototype.as_ref().unwrap().interactions[&hot.id][0];
    assert_eq!(event.actions[0].kind, "navigate");
    assert_eq!(event.actions[0].target.as_deref(), Some(target.id.as_str()));
    assert_eq!(event.actions[0].duration_ms, 300);
}

#[test]
fn flow_destination_uses_installed_wire_id_and_graphic_start_keeps_flow_home() {
    let mut document = base_document(json!({
        "hot": [{
            "trigger": "click",
            "actions": [{"kind": "navigate", "target": "b", "transitionStyle": "none"}]
        }]
    }));
    document["nodes"]["b"]["bindings"]["sketchInstalledWireID"] =
        json!("11111111-2222-3333-4444-555555555555");
    let mut doc = parse(document);
    doc.prototype.as_mut().unwrap().start_node = Some("a".into());
    // Graphic frames are exported as groups but still carry isFlowHome.
    doc.nodes.get_mut("a").unwrap().graphic = true;
    let archive = export_sketch(&doc).unwrap();
    let page = page_of(&archive);
    let target_id = layer_named(&page, "Frame B")["do_objectID"].clone();
    assert_eq!(target_id, "11111111-2222-3333-4444-555555555555");
    assert_eq!(
        layer_named(&page, "Hotspot")["flow"]["destinationArtboardID"],
        target_id
    );
    let graphic = layer_named(&page, "Frame A");
    assert_eq!(graphic["_class"], "group");
    assert_eq!(graphic["isFlowHome"], true);
}

#[test]
fn ghent_archive_version_tracks_prototype_features() {
    let version = |doc: Document| -> u64 {
        let files = read_zip_public(&export_sketch(&doc).unwrap()).unwrap();
        let meta: Value = serde_json::from_slice(&files["meta.json"]).unwrap();
        meta["version"].as_u64().unwrap()
    };

    let mut overflow = base_document(Value::Null);
    overflow["nodes"]["a"]["prototypeOverflow"] = json!("vertical");
    assert_eq!(version(parse(overflow)), 197);

    let mut viewport = base_document(Value::Null);
    viewport["nodes"]["a"]["bindings"]["sketchPrototypeViewport"] =
        json!(json!({"width": 320, "height": 240, "name": "Custom"}).to_string());
    assert_eq!(version(parse(viewport)), 197);

    let smart = parse(base_document(json!({
        "hot": [{"trigger": "click", "actions": [{"kind": "navigate", "target": "b", "transitionShouldSmartAnimate": true}]}]
    })));
    assert_eq!(version(smart), 197);

    let hover = parse(base_document(json!({
        "hot": [{"trigger": "hover", "actions": [{"kind": "navigate", "target": "b", "transitionStyle": "dissolve", "durationMs": 200}]}]
    })));
    assert_eq!(version(hover), 197);

    let visibility = parse(base_document(json!({
        "hot": [{"trigger": "while-hovering", "actions": [{"kind": "set-visibility", "target": "hot", "value": "hide"}]}]
    })));
    assert_eq!(version(visibility), 197);
}

#[test]
fn issue_6668_arm1_symbol_instance_variable_override_exports_prototype_variables() {
    let doc = parse(json!({
        "schemaVersion": 43,
        "id": "doc-6668-arm1",
        "name": "6668 Arm 1",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["master", "inst"]}],
        "designSystem": {
            "collections": {
                "theme": {"name": "Theme", "modes": ["Light", "Dark"], "defaultMode": "Light"}
            },
            "activeModes": {"theme": "Light"},
            "variables": {
                "var-1": {"name": "Count", "kind": "number", "collection": "theme", "values": {"Light": 0, "Dark": 42}},
                "var-unused": {"name": "Unused", "kind": "number", "collection": "theme", "values": {"Light": 7, "Dark": 8}}
            },
            "styles": {}
        },
        "nodes": {
            "master": {
                "id": "master", "kind": "frame", "name": "ButtonMaster",
                "width": 100, "height": 40, "component": {"variants": {}, "properties": {}},
                "children": ["hot"]
            },
            "hot": {
                "id": "hot", "kind": "rectangle", "name": "Hotspot",
                "componentKey": "hot-key", "width": 80, "height": 30
            },
            "inst": {
                "id": "inst", "kind": "frame", "name": "BtnInst",
                "width": 100, "height": 40, "transform": [1, 0, 0, 1, 140, 0],
                "instance": {
                    "componentId": "master",
                    "overrides": {
                        "hot-key": {
                            "prototypeInteractions": [{
                                "trigger": "click",
                                "actions": [{"kind": "set-variable", "target": "var-1", "value": 42}]
                            }]
                        }
                    },
                    "propertyValues": {}
                }
            }
        }
    }));
    doc.validate().unwrap();
    let archive = export_sketch(&doc).unwrap();
    let files = read_zip_public(&archive).unwrap();
    let doc_json: Value = serde_json::from_slice(&files["document.json"]).unwrap();
    let exported_vars =
        doc_json.pointer("/userInfo/com.futureox.design-kernel/prototypeVariables/variables");
    assert!(
        exported_vars.and_then(|v| v.get("var-1")).is_some(),
        "instance-only prototype variable must be written to prototypeVariables"
    );
    assert!(
        exported_vars.and_then(|v| v.get("var-unused")).is_none(),
        "unreferenced variables must stay omitted"
    );
    let reopened = futureox_design_kernel::interop::import_sketch_report(&archive)
        .unwrap()
        .document;
    reopened.validate().expect("reimported document with instance variable override validates");
    assert!(
        reopened
            .design_system
            .as_ref()
            .unwrap()
            .variables
            .contains_key("var-1")
    );
}

#[test]
fn issue_6668_arm2_per_trigger_overlay_interaction_and_backdrop_roundtrip() {
    let mut document = base_document(json!({
        "hot": [{"trigger": "click", "actions": [{"kind": "overlay", "target": "b", "transitionStyle": "none"}]}]
    }));
    document["nodes"]["b"]["bindings"]["sketchOverlay"] = json!(
        json!({
            "interaction": 1,
            "backdrop": {
                "fill": {"_class": "fill", "isEnabled": true, "color": {"alpha": 0.4, "red": 0.0, "green": 0.0, "blue": 0.0}},
                "blur": {"_class": "blur", "isEnabled": true, "radius": 8.0, "saturation": 1.0}
            }
        })
        .to_string()
    );
    let flow_override = json!({
        "interaction": 2,
        "closeExisting": true,
        "toggle": true,
        "backdrop": {
            "fill": {"_class": "fill", "isEnabled": true, "color": {"alpha": 0.85, "red": 1.0, "green": 0.0, "blue": 0.0}},
            "blur": {"_class": "blur", "isEnabled": false, "radius": 0.0, "saturation": 1.0}
        }
    });
    document["nodes"]["hot"]["bindings"]["sketchFlowOverlay"] = json!(flow_override.to_string());
    let doc = parse(document);
    let (archive, notices) = futureox_design_kernel::interop::export_sketch_report(&doc).unwrap();
    assert!(
        notices
            .iter()
            .any(|n| n.contains("flow-overlay-overrides-in-userInfo")),
        "per-trigger overlay overrides must disclose lossy userInfo storage: {notices:?}"
    );
    let reopened = futureox_design_kernel::interop::import_sketch_report(&archive)
        .unwrap()
        .document;
    reopened.validate().unwrap();
    let hot = node_by_name(&reopened, "Hotspot");
    let raw = hot
        .bindings
        .get("sketchFlowOverlay")
        .map(String::as_str)
        .or_else(|| {
            reopened
                .design_system
                .as_ref()?
                .sketch_containers
                .get("nodeMetadata")?
                .get(&hot.id)?
                .get("bindings")?
                .get("sketchFlowOverlay")?
                .as_str()
        })
        .expect("sketchFlowOverlay restored");
    let parsed: Value = serde_json::from_str(raw).unwrap();
    assert_eq!(parsed["interaction"], 2);
    assert_eq!(parsed["backdrop"]["fill"]["color"]["red"], 1.0);
    assert_eq!(parsed["backdrop"]["fill"]["color"]["alpha"], 0.85);
    assert_eq!(parsed["backdrop"]["blur"]["isEnabled"], false);
}

#[test]
fn issue_6668_arm3_flow_destination_installed_wire_id_and_master_hotspot_inheritance() {
    let wire_id = "DEADBEEF-DEAD-4BEE-8FED-DEADBEEF0001";
    // Export side: _flowDestination honors sketchInstalledWireID on destination frame.
    let doc = parse(json!({
        "schemaVersion": 43,
        "id": "doc-6668-arm3",
        "name": "6668 Arm 3",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["master", "b2", "inst"]}],
        "nodes": {
            "master": {
                "id": "master", "kind": "frame", "name": "CardMaster",
                "width": 120, "height": 80, "component": {"variants": {}, "properties": {}},
                "children": ["hot"]
            },
            "hot": {
                "id": "hot", "kind": "rectangle", "name": "Hotspot",
                "componentKey": "hot-key", "width": 60, "height": 40
            },
            "b2": {
                "id": "b2", "kind": "frame", "name": "B2",
                "width": 320, "height": 480, "transform": [1, 0, 0, 1, 400, 0],
                "bindings": {"sketchInstalledWireID": wire_id}
            },
            "inst": {
                "id": "inst", "kind": "frame", "name": "CardInst",
                "width": 120, "height": 80, "transform": [1, 0, 0, 1, 160, 0],
                "instance": {
                    "componentId": "master",
                    "overrides": {
                        "hot-key": {
                            "prototypeInteractions": [{
                                "trigger": "click",
                                "actions": [{"kind": "navigate", "target": "b2", "transitionStyle": "none"}]
                            }]
                        }
                    },
                    "propertyValues": {}
                }
            }
        }
    }));
    let archive = export_sketch(&doc).unwrap();
    let page = page_of(&archive);
    assert_eq!(layer_named(&page, "B2")["do_objectID"], wire_id);
    let inst = layer_named(&page, "CardInst");
    let flow_ov = inst["overrideValues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|ov| {
            ov["overrideName"]
                .as_str()
                .is_some_and(|name| name.ends_with("_flowDestination"))
        })
        .expect("exported _flowDestination override");
    assert_eq!(flow_ov["value"], wire_id);

    // Import side (pure native archive): instance _flowDestination preserves all 5 master hotspot properties.
    let native_page = json!({
        "_class": "page", "do_objectID": "PAGE-1", "name": "Page",
        "layers": [
            {"_class": "artboard", "do_objectID": "ART-A", "name": "ArtA",
             "frame": {"_class": "rect", "x": 300, "y": 0, "width": 120, "height": 80}, "layers": []},
            {"_class": "artboard", "do_objectID": "ART-B", "name": "ArtB",
             "frame": {"_class": "rect", "x": 480, "y": 0, "width": 120, "height": 80}, "layers": []},
            {"_class": "symbolMaster", "do_objectID": "MASTER", "symbolID": "SYM-1", "name": "Card",
             "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 80},
             "layers": [{
                 "_class": "MSImmutableHotspotLayer", "do_objectID": "HOT", "name": "Hot",
                 "frame": {"_class": "rect", "x": 0, "y": 0, "width": 60, "height": 40},
                 "flow": {
                     "_class": "flow", "destinationArtboardID": "ART-A",
                     "interactionTrigger": 2, "animationType": 1, "duration": 0.45,
                     "animationTiming": 2, "maintainScrollPosition": true
                 }
             }]},
            {"_class": "symbolInstance", "do_objectID": "INST", "symbolID": "SYM-1", "name": "Inst",
             "frame": {"_class": "rect", "x": 160, "y": 0, "width": 120, "height": 80},
             "overrideValues": [
                 {"_class": "overrideValue", "overrideName": "HOT_flowDestination", "value": "ART-B"}
             ]}
        ]
    });
    let imported = futureox_design_kernel::interop::import_sketch_report(&native_archive(native_page))
        .unwrap()
        .document;
    let events = &imported.nodes["INST"].instance.as_ref().unwrap().overrides["HOT"]
        ["prototypeInteractions"];
    assert_eq!(events[0]["trigger"], "hover");
    assert_eq!(events[0]["actions"][0]["kind"], "navigate");
    assert_eq!(events[0]["actions"][0]["target"], "ART-B");
    assert_eq!(events[0]["actions"][0]["transitionStyle"], "slide-left");
    assert_eq!(events[0]["actions"][0]["durationMs"], 450);
    assert_eq!(events[0]["actions"][0]["easingCurve"], "ease-out");
    assert_eq!(events[0]["actions"][0]["transitionPreserveScroll"], true);

    // Import symmetry: native _flowDestination targeting an artboard whose node id came from
    // originalId while its native do_objectID was an installed wire UUID must resolve cleanly
    // and retain sketchInstalledWireID on subsequent re-export.
    let wire_page = json!({
        "_class": "page", "do_objectID": "PAGE-2", "name": "Page",
        "layers": [
            {"_class": "artboard", "do_objectID": wire_id, "name": "ArtWire",
             "userInfo": {"com.futureox.design-kernel": {"originalId": "local-b2"}},
             "frame": {"_class": "rect", "x": 480, "y": 0, "width": 120, "height": 80}, "layers": []},
            {"_class": "symbolMaster", "do_objectID": "MASTER-2", "symbolID": "SYM-2", "name": "Card2",
             "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 80},
             "layers": [{
                 "_class": "MSImmutableHotspotLayer", "do_objectID": "HOT-2", "name": "Hot2",
                 "frame": {"_class": "rect", "x": 0, "y": 0, "width": 60, "height": 40}
             }]},
            {"_class": "symbolInstance", "do_objectID": "INST-2", "symbolID": "SYM-2", "name": "Inst2",
             "frame": {"_class": "rect", "x": 160, "y": 0, "width": 120, "height": 80},
             "overrideValues": [
                 {"_class": "overrideValue", "overrideName": "HOT-2_flowDestination", "value": wire_id}
             ]}
        ]
    });
    let wire_imported =
        futureox_design_kernel::interop::import_sketch_report(&native_archive(wire_page))
            .unwrap()
            .document;
    let wire_inst = wire_imported.nodes["INST-2"].instance.as_ref().unwrap();
    let wire_events = wire_inst
        .overrides
        .get("HOT-2")
        .and_then(|o| o.get("prototypeInteractions"))
        .expect("wire_id _flowDestination must resolve to local-b2");
    assert_eq!(wire_events[0]["actions"][0]["target"], "local-b2");
    let wire_reexported = export_sketch(&wire_imported).unwrap();
    let wire_repage = page_of(&wire_reexported);
    assert_eq!(layer_named(&wire_repage, "ArtWire")["do_objectID"], wire_id);
}
