//! Regression coverage for issues #5839 (Sketch shared style instance underline/strikethrough
//! overrides & layer style contextSettings opacity/blend) and #5844 (Sketch overlay export/import
//! empty overlaySettings, modern overlay kind, and overlay animationType fidelity).
use futureox_design_kernel::{
    components,
    design_system,
    interop::{export_sketch, import_sketch, read_zip_public},
    scene::Document,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Write;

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

fn document_of(archive: &[u8]) -> Value {
    let files = read_zip_public(archive).unwrap();
    serde_json::from_slice(&files["document.json"]).unwrap()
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

fn native_archive(page: Value, document_extra: Value) -> Vec<u8> {
    let mut document = json!({
        "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/p"}],
        "colorSpace": 1
    });
    if let (Some(dst), Some(extra)) = (document.as_object_mut(), document_extra.as_object()) {
        for (k, v) in extra {
            dst.insert(k.clone(), v.clone());
        }
    }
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
fn issue_5839_instance_text_style_override_applies_and_clears_underline_and_strikethrough() {
    let doc = parse(json!({
        "schemaVersion": 38,
        "id": "doc-5839-text-runs",
        "name": "5839 instance text runs",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["masterPlain", "instAdd", "masterDeco", "instClear"]}],
        "designSystem": {
            "collections": {},
            "variables": {},
            "activeModes": {},
            "libraries": {},
            "styles": {
                "deco": {
                    "kind": "text",
                    "name": "Underlined & Struck",
                    "value": {
                        "fontId": "default", "weight": 400, "lineHeight": 1.35, "letterSpacing": 0,
                        "wrap": false, "align": "start", "fontSize": 16,
                        "underline": true, "strikethrough": true, "color": "#111111"
                    }
                },
                "plain": {
                    "kind": "text",
                    "name": "Plain",
                    "value": {
                        "fontId": "default", "weight": 400, "lineHeight": 1.35, "letterSpacing": 0,
                        "wrap": false, "align": "start", "fontSize": 16, "color": "#111111"
                    }
                }
            }
        },
        "nodes": {
            "masterPlain": {
                "id": "masterPlain", "kind": "frame", "name": "MasterPlain",
                "width": 120, "height": 40, "transform": [1,0,0,1,0,0],
                "component": {"variants": {}, "properties": {}},
                "children": ["plainLabel", "partialLabel"]
            },
            "plainLabel": {
                "id": "plainLabel", "kind": "text", "name": "PlainLabel",
                "componentKey": "plainLabel", "text": "Button", "fontSize": 16,
                "width": 100, "height": 20, "transform": [1,0,0,1,0,0]
            },
            "partialLabel": {
                "id": "partialLabel", "kind": "text", "name": "PartialLabel",
                "componentKey": "partialLabel", "text": "Hello World", "fontSize": 16,
                "textRuns": [{"start": 0, "end": 5, "weight": 700}],
                "width": 100, "height": 20, "transform": [1,0,0,1,0,20]
            },
            "instAdd": {
                "id": "instAdd", "kind": "frame", "name": "InstAdd",
                "width": 120, "height": 40, "transform": [1,0,0,1,160,0],
                "instance": {
                    "componentId": "masterPlain",
                    "propertyValues": {},
                    "overrides": {
                        "plainLabel": {"styleRefs": {"textStyle": "deco"}},
                        "partialLabel": {"styleRefs": {"textStyle": "deco"}}
                    }
                }
            },
            "masterDeco": {
                "id": "masterDeco", "kind": "frame", "name": "MasterDeco",
                "width": 120, "height": 40, "transform": [1,0,0,1,0,80],
                "component": {"variants": {}, "properties": {}},
                "children": ["decoLabel"]
            },
            "decoLabel": {
                "id": "decoLabel", "kind": "text", "name": "DecoLabel",
                "componentKey": "decoLabel", "text": "RemoveMe", "fontSize": 16,
                "textRuns": [{"start": 0, "end": 8, "underline": true, "strikethrough": true}],
                "width": 100, "height": 20, "transform": [1,0,0,1,0,0]
            },
            "instClear": {
                "id": "instClear", "kind": "frame", "name": "InstClear",
                "width": 120, "height": 40, "transform": [1,0,0,1,160,80],
                "instance": {
                    "componentId": "masterDeco",
                    "propertyValues": {},
                    "overrides": {
                        "decoLabel": {"styleRefs": {"textStyle": "plain"}}
                    }
                }
            }
        }
    }));

    let mut resolved = doc;
    components::resolve(&mut resolved).unwrap();
    design_system::resolve(&mut resolved).unwrap();
    let derived = |owner: &str, key: &str| {
        resolved
            .nodes
            .values()
            .find(|n| {
                n.instance_origin
                    .as_ref()
                    .is_some_and(|o| o.owner == owner && o.key == key)
            })
            .unwrap()
    };

    // Empty master text_runs receives whole-text underline & strikethrough run
    let added = derived("instAdd", "plainLabel");
    assert_eq!(added.text_runs.len(), 1);
    assert_eq!(added.text_runs[0].start, 0);
    assert_eq!(added.text_runs[0].end, 6);
    assert!(added.text_runs[0].underline);
    assert!(added.text_runs[0].strikethrough);

    // Partial master text_runs fills uncovered tail so all 11 UTF-16 code units are decorated
    let partial = derived("instAdd", "partialLabel");
    assert_eq!(partial.text_runs.len(), 2);
    assert_eq!((partial.text_runs[0].start, partial.text_runs[0].end), (0, 5));
    assert_eq!((partial.text_runs[1].start, partial.text_runs[1].end), (5, 11));
    assert!(partial.text_runs.iter().all(|r| r.underline && r.strikethrough));

    // Plain style without underline/strikethrough keys clears master's underline & strikethrough
    let cleared = derived("instClear", "decoLabel");
    assert!(!cleared.text_runs.is_empty());
    assert!(cleared.text_runs.iter().all(|r| !r.underline && !r.strikethrough));
}

#[test]
fn issue_5839_sketch_layer_style_context_settings_opacity_and_blend_roundtrip_and_resolve() {
    let doc = parse(json!({
        "schemaVersion": 38,
        "id": "doc-5839-ctx",
        "name": "5839 layer contextSettings",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["rect"]}],
        "designSystem": {
            "collections": {},
            "variables": {},
            "activeModes": {},
            "libraries": {},
            "sketchContainers": {
                "sharedStyleContext": {
                    "layerStyle1": {"opacity": 0.55, "blend": "multiply"}
                },
                "sharedStyleFades": {
                    "layerStyle1": {
                        "enabled": true, "radial": false,
                        "from": [0.5, 0.0], "to": [0.5, 1.0], "ellipse": 0.0,
                        "stops": [{"position": 0.0, "alpha": 1.0}, {"position": 1.0, "alpha": 0.0}]
                    }
                }
            },
            "styles": {
                "layerStyle1": {
                    "kind": "paint",
                    "name": "Card / Multiply",
                    "value": [{"id": "f1", "kind": "solid", "color": "#3b82f6", "opacity": 1.0, "visible": true, "angle": 0.0, "stops": [], "fit": "cover", "blend": "normal"}]
                }
            }
        },
        "nodes": {
            "rect": {
                "id": "rect", "kind": "rectangle", "name": "Card",
                "width": 120, "height": 80, "transform": [1,0,0,1,0,0],
                "opacity": 1.0, "blend": "normal",
                "styleRefs": {"fills": "layerStyle1"}
            }
        }
    }));

    // Kernel resolution applies sharedStyleContext opacity and blend to linked node
    let mut resolved = doc.clone();
    design_system::resolve(&mut resolved).unwrap();
    assert!((resolved.nodes["rect"].opacity - 0.55).abs() < 1e-6);
    assert_eq!(resolved.nodes["rect"].blend, "multiply");

    // .sketch export writes contextSettings opacity & blendMode alongside fade (and omits internal container key)
    let archive = export_sketch(&doc).unwrap();
    let exported_doc = document_of(&archive);
    assert!(exported_doc.get("sharedStyleContext").is_none());
    let exported_style = &exported_doc["layerStyles"]["objects"][0]["value"];
    let ctx = &exported_style["contextSettings"];
    assert_eq!(ctx["_class"], "graphicsContextSettings");
    assert_eq!(ctx["blendMode"], 2);
    assert!((ctx["opacity"].as_f64().unwrap() - 0.55).abs() < 1e-6);
    assert_eq!(ctx["isProgressive"], true);

    // .sketch re-import restores sharedStyleContext and resolves opacity & blend
    let reimported = import_sketch(&archive).unwrap();
    let ctx_table = reimported
        .design_system
        .as_ref()
        .unwrap()
        .sketch_containers
        .get("sharedStyleContext")
        .and_then(Value::as_object)
        .expect("reimported sharedStyleContext");
    let ctx_entry = ctx_table.get("layerStyle1").expect("layerStyle1 context");
    assert!((ctx_entry["opacity"].as_f64().unwrap() - 0.55).abs() < 1e-6);
    assert_eq!(ctx_entry["blend"], "multiply");
}

#[test]
fn issue_5844_sketch_overlay_export_omits_empty_overlay_settings_and_roundtrips_kind_and_animation() {
    let overlay_binding = json!({
        "interaction": 0,
        "settings": {
            "_class": "MSImmutableFlowOverlaySettings", "offset": "{10, 20}",
            "overlayType": 0, "sourceAnchor": "{0.5, 0.5}", "overlayAnchor": "{0.5, 0.5}"
        }
    });
    let doc = parse(json!({
        "schemaVersion": 42,
        "id": "doc-5844",
        "name": "5844 overlay export",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["home", "sheet"]}],
        "prototype": {
            "startNode": "home",
            "interactions": {
                "btnDefault": [{"trigger": "click", "actions": [{"kind": "overlay", "target": "sheet"}]}],
                "btnSlide": [{"trigger": "click", "actions": [{
                    "kind": "overlay", "target": "sheet",
                    "transitionStyle": "slide-bottom", "durationMs": 450, "easingCurve": "ease-in-out"
                }]}],
                "btnInstant": [{"trigger": "click", "actions": [{
                    "kind": "overlay", "target": "sheet", "transitionStyle": "none"
                }]}]
            }
        },
        "nodes": {
            "home": {
                "id": "home", "kind": "frame", "name": "Home",
                "width": 320, "height": 640, "transform": [1,0,0,1,0,0],
                "children": ["btnDefault", "btnSlide", "btnInstant"]
            },
            "btnDefault": {
                "id": "btnDefault", "kind": "rectangle", "name": "BtnDefault",
                "width": 80, "height": 32, "transform": [1,0,0,1,20,20]
            },
            "btnSlide": {
                "id": "btnSlide", "kind": "rectangle", "name": "BtnSlide",
                "width": 80, "height": 32, "transform": [1,0,0,1,20,70]
            },
            "btnInstant": {
                "id": "btnInstant", "kind": "rectangle", "name": "BtnInstant",
                "width": 80, "height": 32, "transform": [1,0,0,1,20,120]
            },
            "sheet": {
                "id": "sheet", "kind": "frame", "name": "Sheet",
                "width": 200, "height": 140, "transform": [1,0,0,1,400,0],
                "bindings": {"sketchOverlay": overlay_binding.to_string()}
            }
        }
    }));

    let archive = export_sketch(&doc).unwrap();
    let page = page_of(&archive);
    let layers = page["layers"].as_array().unwrap();
    let btn_default = find_layer(layers, "BtnDefault").unwrap();
    let btn_slide = find_layer(layers, "BtnSlide").unwrap();
    let btn_instant = find_layer(layers, "BtnInstant").unwrap();

    // No empty overlaySettings injected onto flows without per-link placement overrides
    assert!(btn_default["flow"].get("overlaySettings").is_none());
    assert!(btn_slide["flow"].get("overlaySettings").is_none());
    assert!(btn_instant["flow"].get("overlaySettings").is_none());

    // Animation types & durations match runtime playback
    assert_eq!(btn_default["flow"]["animationType"], 4);
    assert_eq!(btn_default["flow"]["duration"], 0.3);
    assert_eq!(btn_slide["flow"]["animationType"], 2);
    assert_eq!(btn_slide["flow"]["duration"], 0.45);
    assert_eq!(btn_slide["flow"]["animationTiming"], 3);
    assert_eq!(btn_instant["flow"]["animationType"], -1);
    assert_eq!(btn_instant["flow"]["duration"], 0.0);

    // Re-import restores kind="overlay" (NOT "navigate"), animations, and ZERO false-positive notes
    let reimported = import_sketch(&archive).unwrap();
    let node_by_name = |name: &str| reimported.nodes.values().find(|n| n.name == name).unwrap();
    let sheet_id = node_by_name("Sheet").id.clone();
    let interactions = &reimported.prototype.as_ref().unwrap().interactions;

    for name in ["BtnDefault", "BtnSlide", "BtnInstant"] {
        let node = node_by_name(name);
        assert!(
            !node.bindings.contains_key("sketchFlowUntranslated"),
            "unexpected untranslated flow note on {name}: {:?}",
            node.bindings.get("sketchFlowUntranslated")
        );
    }

    let act_default = &interactions[&node_by_name("BtnDefault").id][0].actions[0];
    assert_eq!(act_default.kind, "overlay");
    assert_eq!(act_default.target.as_deref(), Some(sheet_id.as_str()));
    assert_eq!(act_default.transition_style.as_deref(), Some("dissolve"));
    assert_eq!(act_default.duration_ms, 300);

    let act_slide = &interactions[&node_by_name("BtnSlide").id][0].actions[0];
    assert_eq!(act_slide.kind, "overlay");
    assert_eq!(act_slide.transition_style.as_deref(), Some("slide-bottom"));
    assert_eq!(act_slide.duration_ms, 450);
    assert_eq!(act_slide.easing_curve.as_deref(), Some("ease-in-out"));

    let act_instant = &interactions[&node_by_name("BtnInstant").id][0].actions[0];
    assert_eq!(act_instant.kind, "overlay");
    assert_eq!(act_instant.transition_style.as_deref(), Some("none"));
    assert_eq!(act_instant.duration_ms, 0);

    // Legacy Sketch overlay flow with animationType preserves slide animation instead of dropping it
    let legacy_page = json!({
        "_class": "page", "do_objectID": "p", "name": "Page",
        "layers": [
            {"_class": "group", "groupBehavior": 1, "do_objectID": "A", "name": "A",
             "frame": {"_class": "rect", "x": 0, "y": 0, "width": 100, "height": 100},
             "layers": [
                 {"_class": "rectangle", "do_objectID": "hot", "name": "LegacyHot",
                  "frame": {"_class": "rect", "x": 10, "y": 10, "width": 20, "height": 20},
                  "flow": {
                      "_class": "MSImmutableFlowConnection",
                      "destinationArtboardID": "B",
                      "overlaySettings": {"_class": "MSImmutableFlowOverlaySettings"},
                      "animationType": 2,
                      "duration": 0.35
                  }}
             ]},
            {"_class": "group", "groupBehavior": 1, "do_objectID": "B", "name": "B",
             "frame": {"_class": "rect", "x": 200, "y": 0, "width": 100, "height": 100}, "layers": []}
        ]
    });
    let legacy = import_sketch(&native_archive(legacy_page, json!({}))).unwrap();
    let legacy_hot = legacy.nodes.values().find(|n| n.name == "LegacyHot").unwrap();
    let legacy_act = &legacy.prototype.as_ref().unwrap().interactions[&legacy_hot.id][0].actions[0];
    assert_eq!(legacy_act.kind, "overlay");
    assert_eq!(legacy_act.transition_style.as_deref(), Some("slide-bottom"));
    assert_eq!(legacy_act.duration_ms, 350);
}
