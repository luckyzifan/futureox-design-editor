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
