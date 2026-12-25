//! Issue #5926: Sketch UI suite `.fig` export blockers.
//!
//! * Solid Sketch strokes carry the default `centerDashes: true`. With no dash
//!   pattern the flag has no visual effect and strict FIG export must accept it.
//! * Real dashed `centerDashes: true` stays fail-closed in strict export and is
//!   explicitly discarded (and reported) by the compatibility copy.
//! * Instance overrides can reference a composite Sketch layer style through
//!   `styleRefs.fills` even when the shared style has no fills (pure outline).
//!   Strict export maps it to explicit empty fills plus the style's stroke/effect
//!   parts; relaxed export still degrades and reports styles it cannot express.
use futureox_design_kernel::{components, fig, interop, scene::Document};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn doc(value: Value) -> Document {
    let doc: Document = serde_json::from_value(value).expect("fixture document");
    doc.validate().expect("fixture document validates");
    doc
}

fn stroke_document(dash: &str, center_dashes: bool) -> Document {
    doc(json!({
        "schemaVersion": 39,
        "id": "center-dashes-5926",
        "name": "Center dashes",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["shape"]}],
        "nodes": {
            "shape": {
                "id": "shape",
                "name": "Shape",
                "kind": "rectangle",
                "width": 40,
                "height": 40,
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "strokes": [{
                    "id": "stroke",
                    "width": 2,
                    "dash": dash,
                    "centerDashes": center_dashes,
                    "paint": {"kind": "solid", "color": "#112233"}
                }]
            }
        }
    }))
}

#[test]
fn solid_stroke_ignores_default_center_dashes_in_strict_and_relaxed_export() {
    let solid = stroke_document("", true);
    let before = serde_json::to_value(&solid).unwrap();
    let strict = fig::export_fig(&solid).expect("solid centerDashes has no visual effect");
    let (relaxed, discarded) = fig::export_fig_relaxed(&solid, None).expect("relaxed solid");
    assert!(discarded.is_empty(), "{discarded:?}");
    for archive in [strict, relaxed] {
        let reopened = fig::import_fig_native(&archive).expect("solid archive reopens");
        reopened.validate().expect("reopened solid validates");
        let shape = reopened
            .nodes
            .values()
            .find(|node| node.name == "Shape")
            .expect("shape survives");
        assert_eq!(shape.strokes.len(), 1);
        assert!(shape.strokes[0].dash.is_empty());
        assert!(!shape.strokes[0].center_dashes);
    }
    assert_eq!(serde_json::to_value(&solid).unwrap(), before);
}

#[test]
fn shared_style_solid_center_dashes_is_accepted_but_dashed_is_fail_closed() {
    let styled_doc = |dash: &str| {
        doc(json!({
            "schemaVersion": 39,
            "id": "shared-center-dashes-5926",
            "name": "Shared center dashes",
            "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["shape"]}],
            "designSystem": {
                "styles": {
                    "outline": {
                        "name": "Outline",
                        "kind": "paint",
                        "value": [],
                        "strokes": [{
                            "id": "style-stroke",
                            "width": 1,
                            "dash": dash,
                            "centerDashes": true,
                            "paint": {"kind": "solid", "color": "#112233"}
                        }]
                    }
                }
            },
            "nodes": {
                "shape": {
                    "id": "shape",
                    "name": "Shape",
                    "kind": "rectangle",
                    "width": 40,
                    "height": 40,
                    "styleRefs": {"strokes": "outline"}
                }
            }
        }))
    };

    let solid = styled_doc("");
    let strict = fig::export_fig(&solid).expect("solid shared style centerDashes is inert");
    let reopened = fig::import_fig_native(&strict).expect("solid shared style reopens");
    reopened.validate().unwrap();

    let dashed = styled_doc("8 4");
    let error = fig::export_fig(&dashed).expect_err("dashed shared centerDashes refuses");
    assert!(
        error
            .to_string()
            .contains("stroke geometry on shared style"),
        "{error}"
    );
    let (relaxed, discarded) =
        fig::export_fig_relaxed(&dashed, None).expect("compat clears shared centerDashes");
    assert!(
        discarded.contains("discarded-center-dashes"),
        "{discarded:?}"
    );
    let reopened = fig::import_fig_native(&relaxed).expect("compat shared archive reopens");
    reopened.validate().unwrap();
    let style = reopened
        .design_system
        .as_ref()
        .unwrap()
        .styles
        .values()
        .find(|style| style.name == "Outline")
        .expect("outline style survives");
    assert!(!style.strokes.is_empty());
    assert!(!style.strokes[0].center_dashes);
    assert!(!style.strokes[0].dash.is_empty());
}

#[test]
fn dashed_center_dashes_and_instance_override_downgrade_are_reported_in_relaxed_export() {
    let dashed = stroke_document("8 4", true);
    let before = serde_json::to_value(&dashed).unwrap();
    let error = fig::export_fig(&dashed).expect_err("strict dashed centerDashes stays fail-closed");
    assert!(error.to_string().contains("stroke geometry"), "{error}");
    let (archive, discarded) =
        fig::export_fig_relaxed(&dashed, None).expect("relaxed clears dashed centerDashes");
    assert!(
        discarded.contains("discarded-center-dashes"),
        "{discarded:?}"
    );
    assert_eq!(serde_json::to_value(&dashed).unwrap(), before);
    let reopened = fig::import_fig_native(&archive).expect("relaxed dashed archive reopens");
    reopened.validate().unwrap();
    let stroke = &reopened
        .nodes
        .values()
        .find(|node| node.name == "Shape")
        .unwrap()
        .strokes[0];
    assert!(!stroke.center_dashes);
    assert!(!stroke.dash.is_empty());

    let override_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "override-center-dashes-5926",
        "name": "Override center dashes",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["master", "instance"]}],
        "nodes": {
            "master": {
                "id": "master", "name": "Master", "kind": "frame", "width": 80, "height": 80,
                "children": ["shape"], "component": {}
            },
            "shape": {
                "id": "shape", "name": "Shape", "kind": "rectangle", "width": 40, "height": 40,
                "componentKey": "shape"
            },
            "instance": {
                "id": "instance", "name": "Instance", "kind": "frame", "width": 80, "height": 80,
                "instance": {
                    "componentId": "master",
                    "overrides": {
                        "shape": {
                            "strokes": [{
                                "id": "override-stroke", "width": 2, "dash": "6 3",
                                "centerDashes": true,
                                "paint": {"kind": "solid", "color": "#112233"}
                            }]
                        }
                    }
                }
            }
        }
    }))
    .unwrap();
    override_doc.validate().unwrap();
    assert!(fig::export_fig(&override_doc).is_err());
    let (archive, discarded) =
        fig::export_fig_relaxed(&override_doc, None).expect("relaxed clears override centerDashes");
    assert!(
        discarded.contains("discarded-center-dashes"),
        "{discarded:?}"
    );
    assert!(fig::import_fig_native(&archive).is_ok());
}

fn layer_style_override_document() -> Document {
    let mut document = doc(json!({
        "schemaVersion": 39,
        "id": "layer-style-overrides-5926",
        "name": "Layer style overrides",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["master", "instance"]}],
        "designSystem": {
            "styles": {
                "outline": {
                    "name": "2) Color Outline/8-Light",
                    "kind": "paint",
                    "value": [],
                    "strokes": [{
                        "id": "outline-stroke",
                        "width": 1,
                        "paint": {"kind": "solid", "color": "#112233"}
                    }]
                },
                "brand": {
                    "name": "Brand panel",
                    "kind": "paint",
                    "value": [{"kind": "solid", "color": "#ff0000"}],
                    "strokes": [{
                        "id": "brand-stroke",
                        "width": 3,
                        "paint": {"kind": "solid", "color": "#00ff00"}
                    }],
                    "effects": [{
                        "id": "brand-shadow",
                        "kind": "shadow",
                        "color": "#000000",
                        "x": 1,
                        "y": 2,
                        "radius": 4,
                        "visible": true
                    }]
                },
                "effect-only-paint": {
                    "name": "Effect only paint",
                    "kind": "paint",
                    "value": [],
                    "effects": [{
                        "id": "paint-shadow",
                        "kind": "shadow",
                        "color": "#000000",
                        "x": 1,
                        "y": 1,
                        "radius": 2,
                        "visible": true
                    }]
                }
            }
        },
        "nodes": {
            "master": {
                "id": "master", "name": "Master", "kind": "frame", "width": 200, "height": 80,
                "children": ["outline-target", "brand-target", "local-target"],
                "component": {}
            },
            "outline-target": {
                "id": "outline-target", "name": "Outline target", "kind": "rectangle",
                "width": 40, "height": 40, "componentKey": "outline-target",
                "fills": [{"kind": "solid", "color": "#0000ff"}],
                "styleRefs": {"fills": "brand"}
            },
            "brand-target": {
                "id": "brand-target", "name": "Brand target", "kind": "rectangle",
                "width": 40, "height": 40, "componentKey": "brand-target",
                "fills": [{"kind": "solid", "color": "#0000ff"}]
            },
            "local-target": {
                "id": "local-target", "name": "Local target", "kind": "rectangle",
                "width": 40, "height": 40, "componentKey": "local-target",
                "fills": [{"kind": "solid", "color": "#0000ff"}],
                "strokes": [{
                    "id": "local-stroke", "width": 2,
                    "paint": {"kind": "solid", "color": "#ff00ff"}
                }]
            },
            "instance": {
                "id": "instance", "name": "Instance", "kind": "frame", "width": 200, "height": 80,
                "instance": {
                    "componentId": "master",
                    "overrides": {
                        "outline-target": {"styleRefs": {"fills": "outline"}},
                        "brand-target": {"styleRefs": {"fills": "brand"}},
                        "local-target": {"styleRefs": {"fills": "outline"}}
                    }
                }
            }
        }
    }));
    document.schema_version = document.schema_version.max(39);
    document
}

fn resolved_child(
    doc: &Document,
    instance_name: &str,
    child_name: &str,
) -> futureox_design_kernel::scene::Node {
    let instance_id = doc
        .nodes
        .values()
        .find(|node| node.name == instance_name && node.instance.is_some())
        .unwrap_or_else(|| panic!("missing instance {instance_name}"))
        .id
        .clone();
    let mut resolved = doc.clone();
    components::resolve(&mut resolved).unwrap();
    let instance = &resolved.nodes[&instance_id];
    let child_id = instance
        .children
        .iter()
        .find(|id| {
            resolved
                .nodes
                .get(*id)
                .is_some_and(|child| child.name == child_name)
        })
        .unwrap_or_else(|| panic!("missing resolved child {child_name}"));
    resolved.nodes[child_id].clone()
}

fn assert_override_style_refs(fields: &BTreeMap<String, Value>, expected: &[&str]) {
    let refs = fields
        .get("styleRefs")
        .and_then(Value::as_object)
        .expect("override styleRefs survive");
    for field in expected {
        assert!(refs.get(*field).is_some(), "missing {field} in {refs:?}");
    }
}

#[test]
fn pure_stroke_and_composite_shared_layer_style_overrides_roundtrip_strictly() {
    let document = layer_style_override_document();
    let before = serde_json::to_value(&document).unwrap();
    let archive = fig::export_fig(&document).expect("layer style overrides encode strictly");
    let reopened = fig::import_fig_native(&archive).expect("strict archive reopens");
    reopened
        .validate()
        .expect("reopened strict document validates");

    let instance = reopened
        .nodes
        .values()
        .find(|node| node.name == "Instance")
        .expect("instance survives");
    let overrides = &instance.instance.as_ref().unwrap().overrides;
    assert_eq!(overrides.len(), 3, "{overrides:?}");
    let by_field = |predicate: &dyn Fn(&BTreeMap<String, Value>) -> bool| {
        overrides
            .values()
            .find(|fields| predicate(fields))
            .unwrap_or_else(|| panic!("missing override in {overrides:?}"))
    };
    let outline_override = by_field(&|fields| {
        fields.get("fills") == Some(&json!([]))
            && fields
                .get("styleRefs")
                .is_some_and(|refs| refs.get("strokes").is_some() && refs.get("fills").is_none())
    });
    assert_override_style_refs(outline_override, &["strokes"]);
    let composite_override = by_field(&|fields| {
        fields.get("styleRefs").is_some_and(|refs| {
            refs.get("fills").is_some()
                && refs.get("strokes").is_some()
                && refs.get("effects").is_some()
        })
    });
    assert_override_style_refs(composite_override, &["fills", "strokes", "effects"]);

    let outline = resolved_child(&reopened, "Instance", "Outline target");
    assert!(outline.fills.is_empty(), "{:?}", outline.fills);
    assert_eq!(outline.strokes.len(), 1);
    assert!((outline.strokes[0].width - 1.).abs() < 1e-9);
    let local = resolved_child(&reopened, "Instance", "Local target");
    assert!(local.fills.is_empty(), "{:?}", local.fills);
    assert_eq!(local.strokes.len(), 1);
    assert!((local.strokes[0].width - 1.).abs() < 1e-9);
    let brand = resolved_child(&reopened, "Instance", "Brand target");
    assert_eq!(brand.fills.len(), 1);
    assert_eq!(brand.strokes.len(), 1);
    assert!((brand.strokes[0].width - 3.).abs() < 1e-9);
    assert!(!brand.effects.is_empty());
    assert_eq!(
        serde_json::to_value(&document).unwrap(),
        before,
        "source document must not change"
    );
}

#[test]
fn unexpressible_override_style_is_still_fail_closed_strict_and_reported_relaxed() {
    let mut document = layer_style_override_document();
    document
        .nodes
        .get_mut("instance")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .insert(
            "brand-target".into(),
            serde_json::from_value(json!({"styleRefs": {"strokes": "effect-only-paint"}}))
                .expect("override fields"),
        );
    let error =
        fig::export_fig(&document).expect_err("strict export must refuse effect-only stroke style");
    assert!(
        error.to_string().contains("component override")
            && error.to_string().contains("strokes style"),
        "{error}"
    );
    let (archive, discarded) =
        fig::export_fig_relaxed(&document, None).expect("compat drops unencodable style link");
    assert!(
        discarded.contains("discarded-component-override-style"),
        "{discarded:?}"
    );
    let reopened = fig::import_fig_native(&archive).expect("relaxed override archive reopens");
    reopened.validate().unwrap();
}

#[test]
fn bootstrap_ui_kit_relaxed_export_completes_and_reopens_with_outline_style_override() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../testing/fixtures/sketch-public-20261105/free-sketch-bootstrap-ui-kit/free-sketch-bootstrap5-ui-kit.sketch");
    let bytes = std::fs::read(&fixture).expect("Bootstrap 5 UI kit fixture present");
    let document = interop::import_sketch_report(&bytes)
        .expect("Bootstrap 5 UI kit imports")
        .document;
    // Strict export still fails closed on the fixture's painted outline mask.
    let strict_error =
        fig::export_fig(&document).expect_err("strict export keeps refusing outline mask");
    assert!(
        strict_error.to_string().contains("outline mask"),
        "{strict_error}"
    );
    let (archive, discarded) =
        fig::export_fig_relaxed(&document, None).expect("relaxed Bootstrap export succeeds");
    assert!(!archive.is_empty());
    assert!(
        discarded.contains("discarded-outline-mask-style"),
        "{discarded:?}"
    );
    let reopened = fig::import_fig_native(&archive).expect("Bootstrap compat archive reopens");
    reopened
        .validate()
        .expect("Bootstrap compat document validates");
    let outline_style_id = reopened
        .design_system
        .as_ref()
        .unwrap()
        .styles
        .iter()
        .find(|(_, style)| style.name == "2) Color Outline/8-Light")
        .map(|(id, _)| id.clone())
        .expect("outline shared style survives");
    let preserved = reopened.nodes.values().any(|node| {
        node.instance.as_ref().is_some_and(|instance| {
            instance.overrides.values().any(|fields| {
                fields
                    .get("styleRefs")
                    .and_then(|refs| refs.get("strokes"))
                    .and_then(Value::as_str)
                    == Some(outline_style_id.as_str())
            })
        })
    });
    assert!(
        preserved,
        "pure-stroke Sketch layer style override survives relaxed export"
    );
}
