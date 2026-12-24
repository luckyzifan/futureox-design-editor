//! Relaxed `.fig` export safely drops shared text-style properties that FIG
//! cannot represent, while strict export keeps refusing them.
use futureox_design_kernel::{fig, interop, scene::Document};
use serde_json::{Value, json};

fn synthetic_document() -> Document {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "text-style-relaxed",
        "name": "Text style relaxed",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": []}],
        "nodes": {},
        "designSystem": {
            "styles": {
                "list-style": {
                    "name": "IBM Type scale/16 px | 1 rem",
                    "kind": "text",
                    "value": {
                        "fontId": "Inter",
                        "fontSize": 16,
                        "list": "bullet",
                        "listLevel": 1
                    }
                },
                "other-style": {
                    "name": "Sketch leading with fallback",
                    "kind": "text",
                    "value": {
                        "fontId": "Inter",
                        "fontSize": 14,
                        "fallbacks": ["Inter"],
                        "lineBoxBaseline": "sketch-font-leading",
                        "wrapStyle": "legacy-wrap",
                        "truncation": "middle"
                    }
                }
            }
        }
    }))
    .expect("fixture document");
    // The style payloads are raw authored JSON; relaxed export must clean them
    // before validation instead of hard-failing in `plan_style`.
    doc
}

#[test]
fn relaxed_fig_export_discards_unrepresentable_shared_text_style_properties() {
    let doc = synthetic_document();
    let before = serde_json::to_value(&doc).unwrap();
    assert!(
        fig::export_fig(&doc).is_err(),
        "strict export must keep refusing text style lists"
    );
    let (bytes, discarded) = fig::export_fig_relaxed(&doc, None).expect("compatibility copy");
    for note in [
        "discarded-text-style-list",
        "discarded-text-style-fallbacks",
        "discarded-text-style-line-box-baseline",
        "discarded-text-style-wrap-style",
        "discarded-text-style-truncation",
    ] {
        assert!(discarded.contains(note), "missing {note}: {discarded:?}");
    }
    assert!(!bytes.is_empty());
    assert_eq!(
        serde_json::to_value(&doc).unwrap(),
        before,
        "source document must not change"
    );
    let reopened = fig::import_fig_native(&bytes).expect("compatibility archive reopens");
    reopened.validate().expect("reopened document validates");
    let styles = &reopened.design_system.as_ref().unwrap().styles;
    let list_style = styles
        .values()
        .find(|style| style.name == "IBM Type scale/16 px | 1 rem")
        .expect("list style survives");
    assert!(
        list_style.value.get("list").is_none(),
        "{:?}",
        list_style.value
    );
    assert!(
        list_style.value.get("listLevel").is_none(),
        "{:?}",
        list_style.value
    );
    let other = styles
        .values()
        .find(|style| style.name == "Sketch leading with fallback")
        .expect("other style survives");
    assert!(
        matches!(
            other
                .value
                .get("fallbacks")
                .and_then(Value::as_array)
                .map(Vec::len),
            None | Some(0)
        ),
        "{:?}",
        other.value
    );
    assert!(
        !matches!(
            other.value.get("lineBoxBaseline").and_then(Value::as_str),
            Some("nearest-point" | "sketch-font-leading" | "sketch-fixed-advance")
        ),
        "{:?}",
        other.value
    );
    assert!(
        matches!(
            other.value.get("wrapStyle").and_then(Value::as_str),
            None | Some("")
        ),
        "{:?}",
        other.value
    );
    assert!(
        matches!(
            other.value.get("truncation").and_then(Value::as_str),
            None | Some("")
        ),
        "{:?}",
        other.value
    );
}

fn fixture(name: &str) -> Vec<u8> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../testing/fixtures/sketch-public-20261105/ui-design-kit")
        .join(name);
    std::fs::read(&path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
}

#[test]
fn wfp_shared_text_styles_no_longer_fail_on_text_lists_in_relaxed_export() {
    for name in ["[Legacy] WFP UI Kit.sketch", "[Legacy] WFP Template.sketch"] {
        let bytes = fixture(name);
        let doc = interop::import_sketch_report(&bytes)
            .unwrap_or_else(|error| panic!("{name}: {error}"))
            .document;
        let before = serde_json::to_value(&doc).unwrap();
        assert!(
            doc.design_system
                .as_ref()
                .is_some_and(
                    |system| system.styles.values().any(|style| style.kind == "text"
                        && style
                            .value
                            .get("list")
                            .and_then(Value::as_str)
                            .is_some_and(|list| !list.is_empty() && list != "none"))
                ),
            "{name}: fixture must contain shared text style lists"
        );
        assert!(
            fig::export_fig(&doc).is_err(),
            "{name}: strict export must keep failing closed"
        );
        match fig::export_fig_relaxed(&doc, None) {
            Ok((archive, discarded)) => {
                assert!(
                    discarded.contains("discarded-text-style-list"),
                    "{name}: {discarded:?}"
                );
                assert!(!archive.is_empty(), "{name}");
                let reopened = fig::import_fig_native(&archive)
                    .unwrap_or_else(|error| panic!("{name} reopen: {error}"));
                reopened
                    .validate()
                    .unwrap_or_else(|error| panic!("{name} validate: {error}"));
                let styles: &Value = &reopened
                    .design_system
                    .as_ref()
                    .map(|system| serde_json::to_value(&system.styles).expect("styles serialize"))
                    .unwrap_or(Value::Null);
                if let Some(styles) = styles.as_object() {
                    for style in styles.values().filter(|style| style["kind"] == "text") {
                        assert!(
                            style["value"].get("list").is_none()
                                || style["value"]["list"] == "none",
                            "{name}: list leaked into FIG: {style}"
                        );
                    }
                }
            }
            Err(error) => {
                let message = error.to_string();
                assert!(
                    !message.contains("text list") && !message.contains("text style"),
                    "{name}: relaxed export still rejects shared text styles: {message}"
                );
                // The real WFP fixtures also contain unrelated separate
                // compatibility blockers (for example #5926 override style
                // references); the text-style list refusal itself is gone.
            }
        }
        assert_eq!(
            serde_json::to_value(&doc).unwrap(),
            before,
            "{name}: source document must not change"
        );
    }
}
