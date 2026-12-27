//! Issue #3912: an imported FIG can retain an override whose target GUID is
//! missing from the embedded main component. Strict export keeps failing
//! closed with that path, while the explicit compatibility copy removes only
//! the unresolvable override and leaves the source document untouched.
use futureox_design_kernel::{fig, scene::Document};
use serde_json::json;

fn missing_override_document() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "fig-missing-override",
        "name": "Missing component override",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["main", "inst"]}],
        "nodes": {
            "main": {
                "id": "main", "name": "Main", "kind": "frame", "width": 100, "height": 100,
                "children": ["leaf"], "component": {}
            },
            "leaf": {
                "id": "leaf", "name": "Leaf", "kind": "rectangle", "width": 20, "height": 20
            },
            "inst": {
                "id": "inst", "name": "Instance", "kind": "frame", "width": 100, "height": 100,
                "instance": {
                    "componentId": "main",
                    "overrides": {
                        "0:3929": {"name": "Ghost", "opacity": 0.5},
                        "leaf": {"opacity": 0.25}
                    }
                }
            }
        }
    }))
    .expect("fixture document must deserialize")
}

#[test]
fn missing_override_guid_fails_closed_and_compat_copy_drops_only_that_override() {
    let doc = missing_override_document();
    doc.validate().expect("fixture document must validate");
    let before = serde_json::to_value(&doc).unwrap();

    let error = fig::export_fig(&doc).expect_err("strict export must fail closed");
    assert!(
        error
            .to_string()
            .contains("FIG cannot locate component override 0:3929"),
        "unexpected refusal: {error}"
    );

    let (bytes, discarded) =
        fig::export_fig_relaxed(&doc, None).expect("compatibility copy must succeed");
    assert!(
        discarded.contains("discarded-unresolved-component-override"),
        "{discarded:?}"
    );
    assert!(!bytes.is_empty());
    let reopened = fig::import_fig_native(&bytes).expect("compatibility archive must reopen");
    let instance = reopened
        .nodes
        .values()
        .find_map(|node| node.instance.as_ref())
        .expect("reopened instance");
    assert_eq!(instance.overrides.len(), 1, "{:?}", instance.overrides);
    assert!(
        instance
            .overrides
            .values()
            .all(|fields| fields.get("name") != Some(&json!("Ghost"))),
        "unresolved override must not be encoded: {:?}",
        instance.overrides
    );
    assert!(
        instance
            .overrides
            .values()
            .any(|fields| fields.get("opacity") == Some(&json!(0.25))),
        "resolvable override must be preserved: {:?}",
        instance.overrides
    );

    assert_eq!(
        serde_json::to_value(&doc).unwrap(),
        before,
        "source document must not change"
    );
}

#[test]
fn issue_7939_missing_swap_component_and_nested_override_stripped_atomically() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 43,
        "id": "issue-7939-missing-swap",
        "name": "Missing swap component",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["sub_a", "main", "inst"]}],
        "nodes": {
            "sub_a": {
                "id": "sub_a", "name": "SubA", "kind": "frame", "width": 40, "height": 40,
                "children": ["leaf_a"], "component": {}
            },
            "leaf_a": {
                "id": "leaf_a", "name": "LeafA", "kind": "rectangle", "componentKey": "leaf_a",
                "width": 20, "height": 20
            },
            "main": {
                "id": "main", "name": "Main", "kind": "frame", "width": 100, "height": 100,
                "children": ["slot_inst"], "component": {}
            },
            "slot_inst": {
                "id": "slot_inst", "name": "SlotInst", "kind": "frame", "componentKey": "slot_inst",
                "width": 40, "height": 40,
                "instance": { "componentId": "sub_a" }
            },
            "inst": {
                "id": "inst", "name": "Instance", "kind": "frame", "width": 100, "height": 100,
                "instance": {
                    "componentId": "main",
                    "overrides": {
                        "slot_inst": { "swapComponent": "missing_comp" },
                        "slot_inst/ghost_child": { "opacity": 0.5 },
                        "slot_inst/leaf_a": { "opacity": 0.75 }
                    }
                }
            }
        }
    }))
    .expect("fixture document must deserialize");
    let before = serde_json::to_value(&doc).unwrap();

    assert!(fig::export_fig(&doc).is_err(), "strict export must fail closed");
    let (bytes, discarded) =
        fig::export_fig_relaxed(&doc, None).expect("compatibility copy must strip bad swap and ghost path");
    assert!(discarded.contains("discarded-unresolved-component-override"), "{discarded:?}");
    let reopened = fig::import_fig_native(&bytes).expect("reopen compatibility copy");
    let inst = reopened
        .nodes
        .values()
        .find(|n| n.name == "Instance")
        .and_then(|n| n.instance.as_ref())
        .expect("reopened instance");
    assert!(
        inst.overrides
            .values()
            .any(|fields| fields.get("opacity") == Some(&json!(0.75))),
        "valid nested override must survive after broken swap is stripped: {:?}",
        inst.overrides
    );
    assert!(
        inst.overrides
            .values()
            .all(|fields| fields.get("opacity") != Some(&json!(0.5))),
        "ghost nested override must be removed: {:?}",
        inst.overrides
    );
    assert_eq!(serde_json::to_value(&doc).unwrap(), before, "source document must stay unchanged");
}

#[test]
fn issue_7939_root_swap_does_not_synthesize_unresolvable_property_text_override() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 43,
        "id": "issue-7939-root-swap-prop-text",
        "name": "Root swap prop text",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["comp_a", "comp_b", "inst"]}],
        "nodes": {
            "comp_a": {
                "id": "comp_a", "name": "CompA", "kind": "frame", "width": 100, "height": 40,
                "children": ["title_a"],
                "component": {
                    "properties": {
                        "label": {
                            "name": "Label",
                            "kind": "text",
                            "defaultValue": "Default A",
                            "targetKey": "title_a"
                        }
                    }
                }
            },
            "title_a": {
                "id": "title_a", "name": "TitleA", "kind": "text", "componentKey": "title_a",
                "width": 80, "height": 20, "text": "Default A"
            },
            "comp_b": {
                "id": "comp_b", "name": "CompB", "kind": "frame", "width": 100, "height": 40,
                "children": ["body_b"],
                "component": {}
            },
            "body_b": {
                "id": "body_b", "name": "BodyB", "kind": "text", "componentKey": "body_b",
                "width": 80, "height": 20, "text": "Body B"
            },
            "inst": {
                "id": "inst", "name": "Instance", "kind": "frame", "width": 100, "height": 40,
                "instance": {
                    "componentId": "comp_a",
                    "propertyValues": { "label": "Hello" },
                    "overrides": {
                        "$root": { "swapComponent": "comp_b" }
                    }
                }
            }
        }
    }))
    .expect("fixture document must deserialize");

    let (bytes, _) = fig::export_fig_relaxed(&doc, None)
        .expect("relaxed export must not fail locating old master property text layer");
    assert!(!bytes.is_empty());
    let reopened = fig::import_fig_native(&bytes).expect("reopen archive");
    reopened.validate().expect("reopened archive validates");
}

#[test]
fn issue_7939_override_to_removed_connector_and_unencodable_slot_stripped_in_compat_copy() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 43,
        "id": "issue-7939-connector-and-slot",
        "name": "Connector and slot",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["main", "payload", "inst"]}],
        "nodes": {
            "main": {
                "id": "main", "name": "Main", "kind": "frame", "width": 120, "height": 120,
                "children": ["leaf", "conn"], "component": {}
            },
            "leaf": {
                "id": "leaf", "name": "Leaf", "kind": "rectangle", "componentKey": "leaf",
                "width": 20, "height": 20
            },
            "conn": {
                "id": "conn", "name": "Conn", "kind": "vector", "componentKey": "conn",
                "width": 40, "height": 10,
                "connector": {
                    "from": { "point": { "x": 0.0, "y": 0.0 } },
                    "to": { "point": { "x": 40.0, "y": 10.0 } },
                    "style": "straight"
                }
            },
            "payload": {
                "id": "payload", "name": "Payload", "kind": "rectangle", "width": 16, "height": 16
            },
            "inst": {
                "id": "inst", "name": "Instance", "kind": "frame", "width": 120, "height": 120,
                "instance": {
                    "componentId": "main",
                    "overrides": {
                        "leaf": { "opacity": 0.25 },
                        "conn": { "opacity": 0.5 }
                    },
                    "slotContents": {
                        "missing_slot": ["payload"]
                    }
                }
            }
        }
    }))
    .expect("fixture document must deserialize");

    assert!(fig::export_fig(&doc).is_err(), "strict export must fail closed");
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None)
        .expect("compatibility copy must discard connector override and unencodable slot");
    assert!(discarded.contains("discarded-connector"), "{discarded:?}");
    assert!(discarded.contains("discarded-unresolved-component-override"), "{discarded:?}");
    assert!(discarded.contains("discarded-slot-content"), "{discarded:?}");
    let reopened = fig::import_fig_native(&bytes).expect("reopen compatibility copy");
    let inst = reopened
        .nodes
        .values()
        .find(|n| n.name == "Instance")
        .and_then(|n| n.instance.as_ref())
        .expect("reopened instance");
    assert!(
        inst.overrides
            .values()
            .any(|fields| fields.get("opacity") == Some(&json!(0.25))),
        "valid sibling override must survive: {:?}",
        inst.overrides
    );
}
