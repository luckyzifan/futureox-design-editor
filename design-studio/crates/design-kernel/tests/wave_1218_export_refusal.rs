//! Wave 1218 export-refusal regressions.
//!
//! * #3786 / #3760 / #3717 / #3823 — FIG export keeps refusing by default, but
//!   an explicit compatibility copy drops only the documented features (motion
//!   / zoom blur, color-controls effects, set-visibility prototype actions,
//!   painted outline-mask styles) and still fails closed on every other
//!   unsupported feature.
//! * #3708 — the Sketch export report surfaces the per-layer lossy notes
//!   (`Sketch: fill-diamond->radial`) without decoding a second document.
//! * #3707 / #3714 / #3719 / #3723 — the explicit vector-baking Sketch export
//!   accepts parametric arcs, rounded ovals and scaled placement that the
//!   default `export_sketch` keeps refusing.
use futureox_design_kernel::{fig, interop, scene::Document};
use serde_json::{Value, json};

fn document(nodes: Value, extra: Value) -> Document {
    let mut doc = json!({
        "schemaVersion": 18,
        "id": "wave-1218",
        "name": "Wave 1218",
        "pages": [{"id":"page","name":"Page","background":"#ffffff","children":["a"]}],
        "nodes": nodes
    });
    if let (Some(doc), Some(extra)) = (doc.as_object_mut(), extra.as_object()) {
        doc.extend(extra.clone());
    }
    let doc: Document = serde_json::from_value(doc).expect("fixture document must deserialize");
    doc.validate().expect("fixture document must validate");
    doc
}

fn rect(id: &str) -> Value {
    json!({"id": id, "name": id, "kind": "rectangle", "width": 40, "height": 40})
}

fn motion_blur_effect() -> Value {
    json!({"id": "fx", "kind": "motion-blur", "color": "#000000", "radius": 4, "visible": true})
}

fn set_visibility_document() -> Document {
    let nodes = json!({
        "a": {"id":"a","name":"A","kind":"frame","width":50,"height":50,"children":["b"]},
        "b": {"id":"b","name":"B","kind":"rectangle","width":20,"height":20}
    });
    document(
        nodes,
        json!({
            "schemaVersion": 38,
            "prototype": {
                "interactions": {
                    "a": [{"trigger":"click","actions":[
                        {"kind":"set-visibility","target":"b","value":true}
                    ]}]
                }
            }
        }),
    )
}

fn outline_mask_document() -> Document {
    let nodes = json!({
        "a": {"id":"a","name":"Mask","kind":"rectangle","width":40,"height":40,
            "mask": true, "maskType": "shape",
            "fills": [{"kind":"solid","color":"#ff0000","visible":false}],
            "effects": [{"id":"fx","kind":"shadow","color":"#000000","x":2,"y":2,"radius":4,"visible":true}]}
    });
    document(nodes, json!({}))
}

#[test]
fn fig_relaxed_export_drops_motion_blur_where_default_refuses() {
    let nodes = json!({
        "a": {"id":"a","name":"Blurred","kind":"rectangle","width":40,"height":40,
            "effects": [motion_blur_effect()]}
    });
    let doc = document(nodes, json!({}));
    let before = serde_json::to_value(&doc).unwrap();
    let error =
        fig::export_fig(&doc).expect_err("default FIG export must keep refusing motion blur");
    assert!(error.to_string().contains("motion-blur effect"), "{error}");
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("compatibility copy");
    assert!(
        discarded.contains("discarded-motion-blur-effect"),
        "{discarded:?}"
    );
    assert!(!bytes.is_empty());
    assert!(
        fig::import_fig_native(&bytes).is_ok(),
        "compatibility archive must reopen"
    );
    assert_eq!(
        serde_json::to_value(&doc).unwrap(),
        before,
        "source document must not change"
    );
}

#[test]
fn fig_relaxed_export_drops_set_visibility_actions_where_default_refuses() {
    let doc = set_visibility_document();
    let error = fig::export_fig(&doc).expect_err("default FIG export must refuse set-visibility");
    assert!(
        error
            .to_string()
            .contains("set-visibility prototype action"),
        "{error}"
    );
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("compatibility copy");
    assert!(
        discarded.contains("discarded-set-visibility-action"),
        "{discarded:?}"
    );
    assert!(
        fig::import_fig_native(&bytes).is_ok(),
        "compatibility archive must reopen"
    );
}

#[test]
fn fig_relaxed_export_clips_outline_mask_style_where_default_refuses() {
    let doc = outline_mask_document();
    let error =
        fig::export_fig(&doc).expect_err("default FIG export must refuse painted outline mask");
    assert!(error.to_string().contains("outline mask"), "{error}");
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("compatibility copy");
    assert!(
        discarded.contains("discarded-outline-mask-style"),
        "{discarded:?}"
    );
    assert!(
        fig::import_fig_native(&bytes).is_ok(),
        "compatibility archive must reopen"
    );
}

#[test]
fn fig_relaxed_export_drops_color_controls_where_default_refuses() {
    let nodes = json!({
        "a": {"id":"a","name":"Controls","kind":"rectangle","width":40,"height":40,
            "effects": [
                {
                    "id":"fx","kind":"color-controls","color":"#000000","visible":true,
                    "colorControls":{"brightness":0.0,"contrast":1.0,"saturation":1.0,"hue":0.0}
                },
                {"id":"shadow","kind":"shadow","color":"#000000","x":2,"y":2,"radius":4,"visible":true}
            ]}
    });
    let doc = document(nodes, json!({}));
    let before = serde_json::to_value(&doc).unwrap();
    let error =
        fig::export_fig(&doc).expect_err("default FIG export must keep refusing color controls");
    assert!(
        error.to_string().contains("color-controls effect"),
        "{error}"
    );
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("compatibility copy");
    assert!(
        discarded.contains("discarded-color-controls-effect"),
        "{discarded:?}"
    );
    assert!(!bytes.is_empty());
    let reopened = fig::import_fig_native(&bytes).expect("compatibility archive must reopen");
    let controls = reopened
        .nodes
        .values()
        .find(|node| node.name == "Controls")
        .expect("exported layer must reopen");
    let effects = &controls.effects;
    assert!(
        effects.iter().all(|effect| effect.kind != "color-controls"),
        "{effects:?}"
    );
    assert!(
        effects.iter().any(|effect| effect.kind == "shadow"),
        "unrelated effects must stay: {effects:?}"
    );
    assert_eq!(
        serde_json::to_value(&doc).unwrap(),
        before,
        "source document must not change"
    );
}

#[test]
fn fig_relaxed_export_still_refuses_unlisted_unsupported_features() {
    let nodes = json!({
        "a": {"id":"a","name":"Fade","kind":"rectangle","width":40,"height":40,
            "sketchFade": {
                "enabled": true, "radial": false,
                "from": [0.0, 0.5], "to": [1.0, 0.5], "ellipse": 0.0,
                "stops": [{"position": 0.0, "alpha": 1.0}, {"position": 1.0, "alpha": 1.0}]
            }}
    });
    let doc = document(nodes, json!({"schemaVersion": 38}));
    let strict =
        fig::export_fig(&doc).expect_err("default FIG export must keep refusing Sketch Fade");
    assert!(strict.to_string().contains("Sketch Fade"), "{strict}");
    let error =
        fig::export_fig_relaxed(&doc, None).expect_err("unlisted feature must keep refusing");
    assert!(error.to_string().contains("Sketch Fade"), "{error}");
}

fn gradient_document(kind: &str) -> Document {
    let nodes = json!({
        "a": {"id":"a","name":"Gradient","kind":"rectangle","width":80,"height":80,
            "fills": [{
                "kind": kind, "color": "#1439d3", "angle": 45.0,
                "stops": [{"offset":0.0,"color":"#1439d3"},{"offset":1.0,"color":"#2a9d5b"}]
            }]}
    });
    document(nodes, json!({}))
}

#[test]
fn sketch_export_report_reports_diamond_only_for_diamond_gradient() {
    let diamond = gradient_document("diamond");
    let (_, notes) = interop::export_sketch_report(&diamond).expect("diamond export");
    assert!(
        notes
            .iter()
            .any(|note| note == "Sketch: fill-diamond->radial"),
        "diamond gradient must report its radial approximation: {notes:?}"
    );
    for kind in ["linear", "radial", "angular"] {
        let doc = gradient_document(kind);
        let (_, notes) = interop::export_sketch_report(&doc).expect("gradient export");
        assert!(
            !notes
                .iter()
                .any(|note| note.contains("fill-diamond->radial")),
            "{kind} gradient must not report the diamond notice: {notes:?}"
        );
    }
}

fn ellipse_document(arc: Option<Value>, corner_radius: f64) -> Document {
    let nodes = json!({
        "a": {"id":"a","name":"Ellipse","kind":"ellipse","width":40,"height":40,
            "arc": arc, "cornerRadius": corner_radius,
            "fills": [{"kind":"solid","color":"#00aa00"}]}
    });
    document(nodes, json!({}))
}

#[test]
fn sketch_baked_export_accepts_parametric_arc_where_default_refuses() {
    let doc = ellipse_document(
        Some(json!({"innerRadius":0.0,"startAngle":0.118,"sweepAngle":-4.126})),
        0.0,
    );
    let error =
        interop::export_sketch(&doc).expect_err("default export keeps refusing parametric arcs");
    assert!(error.to_string().contains("parametric arc"), "{error}");
    let (bytes, baked) = interop::export_sketch_baked(&doc).expect("explicit vector baking");
    assert!(baked >= 1);
    assert!(
        interop::import_sketch_report(&bytes).is_ok(),
        "baked archive must reopen"
    );
}

#[test]
fn sketch_baked_export_accepts_rounded_oval_where_default_refuses() {
    let doc = ellipse_document(
        Some(json!({"innerRadius":0.0,"startAngle":0.0,"sweepAngle":std::f64::consts::TAU})),
        2.48,
    );
    let error =
        interop::export_sketch(&doc).expect_err("default export keeps refusing rounded ovals");
    assert!(error.to_string().contains("rounded oval"), "{error}");
    let (bytes, baked) = interop::export_sketch_baked(&doc).expect("explicit vector baking");
    assert!(baked >= 1);
    assert!(
        interop::import_sketch_report(&bytes).is_ok(),
        "baked archive must reopen"
    );
}

#[test]
fn sketch_baked_export_accepts_scaled_placement_where_default_refuses() {
    let nodes = json!({
        "a": {"id":"a","name":"Scaled","kind":"rectangle","width":40,"height":40,
            "transform":[2.0,0.0,0.0,2.0,10.0,20.0],
            "fills": [{"kind":"solid","color":"#00aa00"}]}
    });
    let doc = document(nodes, json!({}));
    let error =
        interop::export_sketch(&doc).expect_err("default export keeps refusing scaled placement");
    assert!(error.to_string().contains("scaled or sheared"), "{error}");
    let (bytes, baked) = interop::export_sketch_baked(&doc).expect("explicit affine baking");
    assert!(baked >= 1);
    assert!(
        interop::import_sketch_report(&bytes).is_ok(),
        "baked archive must reopen"
    );
}

fn cross_page_components_document() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "pages-3718",
        "name": "Cross-page components",
        "pages": [
            {"id": "page-a", "name": "Page A", "background": "#ffffff",
             "children": ["inst-b", "inst-standalone"]},
            {"id": "page-symbols", "name": "Symbols", "background": "#ffffff",
             "children": ["buttons", "standalone-master", "symbol-unrelated"]},
            {"id": "page-c", "name": "Icons", "background": "#ffffff",
             "children": ["base-icon", "alt-icon", "prop-icon", "unrelated-icon"]}
        ],
        "nodes": {
            "inst-b": {
                "id": "inst-b", "kind": "frame", "name": "Button Instance",
                "width": 120, "height": 40,
                "instance": {
                    "componentId": "var-b",
                    "overrides": {"nested": {"swapComponent": "alt-icon"}},
                    "propertyValues": {"prop-label": "Checkout", "prop-icon": "prop-icon"}
                }
            },
            "inst-standalone": {
                "id": "inst-standalone", "kind": "frame", "name": "Standalone Instance",
                "width": 32, "height": 32,
                "instance": {"componentId": "standalone-master", "overrides": {}, "propertyValues": {}}
            },
            "buttons": {
                "id": "buttons", "kind": "section", "name": "Button Set",
                "width": 300, "height": 120, "componentSet": true,
                "children": ["var-a", "var-b"],
                "componentSetProperties": {
                    "prop-label": {
                        "name": "Label", "kind": "text", "targetKey": "lbl-a",
                        "variantTargets": {"var-a": ["lbl-a"], "var-b": ["lbl-b"]},
                        "defaultValue": "Default CTA"
                    }
                }
            },
            "var-a": {
                "id": "var-a", "kind": "frame", "name": "State=Primary",
                "width": 120, "height": 40,
                "component": {"variants": {"State": "Primary"}, "properties": {}},
                "children": ["lbl-a"]
            },
            "lbl-a": {
                "id": "lbl-a", "kind": "text", "name": "Label", "componentKey": "lbl-a",
                "width": 100, "height": 20, "text": "Primary"
            },
            "var-b": {
                "id": "var-b", "kind": "frame", "name": "State=Secondary",
                "width": 120, "height": 40,
                "component": {
                    "variants": {"State": "Secondary"},
                    "properties": {
                        "prop-icon": {
                            "name": "Icon", "kind": "instance-swap",
                            "targetKey": "nested", "defaultValue": "base-icon"
                        }
                    }
                },
                "children": ["lbl-b", "nested"]
            },
            "lbl-b": {
                "id": "lbl-b", "kind": "text", "name": "Label", "componentKey": "lbl-b",
                "width": 100, "height": 20, "text": "Secondary"
            },
            "nested": {
                "id": "nested", "kind": "frame", "name": "Nested icon", "componentKey": "nested",
                "width": 24, "height": 24,
                "instance": {"componentId": "base-icon", "overrides": {}, "propertyValues": {}}
            },
            "standalone-master": {
                "id": "standalone-master", "kind": "frame", "name": "standalone-master",
                "width": 32, "height": 32,
                "component": {"variants": {}, "properties": {}},
                "children": ["standalone-shape"]
            },
            "standalone-shape": {
                "id": "standalone-shape", "kind": "rectangle", "name": "Standalone Shape",
                "width": 32, "height": 32
            },
            "symbol-unrelated": {
                "id": "symbol-unrelated", "kind": "rectangle", "name": "Symbol unrelated",
                "width": 10, "height": 10
            },
            "base-icon": {
                "id": "base-icon", "kind": "frame", "name": "base-icon",
                "width": 24, "height": 24,
                "component": {"variants": {}, "properties": {}}, "children": ["base-shape"]
            },
            "base-shape": {
                "id": "base-shape", "kind": "rectangle", "name": "Base Shape",
                "width": 24, "height": 24
            },
            "alt-icon": {
                "id": "alt-icon", "kind": "frame", "name": "alt-icon",
                "width": 24, "height": 24,
                "component": {"variants": {}, "properties": {}}
            },
            "prop-icon": {
                "id": "prop-icon", "kind": "frame", "name": "prop-icon",
                "width": 24, "height": 24,
                "component": {"variants": {}, "properties": {}}
            },
            "unrelated-icon": {
                "id": "unrelated-icon", "kind": "frame", "name": "unrelated-icon",
                "width": 24, "height": 24,
                "component": {"variants": {}, "properties": {}}
            }
        }
    }))
    .unwrap()
}

#[test]
fn fig_page_export_carries_cross_page_component_definitions() {
    // #3718: an instance on the exported page may reference a main component
    // on another page, including component sets, nested instances, swap
    // targets and instance-swap property values. The scoped archive keeps the
    // dependency closure and omits unrelated layers from those pages.
    let doc = cross_page_components_document();
    doc.validate().expect("fixture document must validate");
    let before = serde_json::to_value(&doc).unwrap();
    let bytes = fig::export_fig_page(doc.clone(), "page-a")
        .expect("single-page export must carry cross-page component definitions");
    assert_eq!(
        serde_json::to_value(&doc).unwrap(),
        before,
        "source document must not be mutated"
    );
    let reopened = fig::import_fig_native(&bytes).expect("archive must reopen");
    reopened
        .validate()
        .expect("reopened scoped document must validate");

    let instance = reopened
        .nodes
        .values()
        .find(|node| node.name == "Button Instance")
        .expect("instance on the exported page must reopen");
    let spec = instance.instance.as_ref().expect("instance payload");
    let master = reopened
        .nodes
        .get(&spec.component_id)
        .expect("instance must keep its main component");
    assert_eq!(master.name, "State=Secondary");
    let set = reopened
        .nodes
        .values()
        .find(|node| node.component_set)
        .expect("owning component set must be included");
    assert_eq!(set.name, "Button Set");
    assert!(
        reopened
            .nodes
            .values()
            .any(|node| node.name == "State=Primary"),
        "unused sibling variants stay with the owning component set"
    );
    for name in [
        "base-icon",
        "alt-icon",
        "prop-icon",
        "standalone-master",
        "Button Set",
        "State=Secondary",
    ] {
        assert!(
            reopened.nodes.values().any(|node| node.name == name),
            "missing dependency `{name}` after reopen"
        );
    }
    for name in ["Symbol unrelated", "unrelated-icon"] {
        assert!(
            reopened.nodes.values().all(|node| node.name != name),
            "unrelated node `{name}` must stay out of the page scope"
        );
    }
    let standalone = reopened
        .nodes
        .values()
        .find(|node| node.name == "Standalone Instance")
        .expect("direct standalone instance must reopen");
    let standalone_master = reopened
        .nodes
        .get(
            &standalone
                .instance
                .as_ref()
                .expect("standalone instance payload")
                .component_id,
        )
        .expect("standalone master");
    assert_eq!(standalone_master.name, "standalone-master");

    assert_eq!(reopened.pages[0].name, "Page A");
    let internal_pages = reopened
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("figDocument"))
        .and_then(|receipt| receipt.get("internalPages"))
        .and_then(Value::as_array)
        .expect("dependency page must stay marked internal");
    let visible_pages: Vec<_> = reopened
        .pages
        .iter()
        .filter(|page| {
            !internal_pages
                .iter()
                .any(|id| id.as_str() == Some(page.id.as_str()))
        })
        .map(|page| page.name.as_str())
        .collect();
    assert_eq!(visible_pages, ["Page A"]);
}

#[test]
fn fig_page_export_still_refuses_a_missing_main_component() {
    let mut doc = cross_page_components_document();
    doc.validate().expect("fixture document must validate");
    doc.nodes
        .get_mut("inst-b")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .component_id = "removed-master".into();
    let error = fig::export_fig_page(doc, "page-a")
        .err()
        .expect("a missing main component must still fail closed");
    assert!(
        error.to_string().contains("Missing main component"),
        "unexpected refusal: {error}"
    );
}
