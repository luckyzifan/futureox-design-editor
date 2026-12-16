use super::*;
use serde_json::json;

fn multipage_doc() -> serde_json::Value {
    json!({
        "schemaVersion": 2,
        "id": "admission",
        "name": "Admission",
        "pages": [
            {"id": "p1", "name": "First", "background": "#102030", "children": ["r1", "r2"]},
            {"id": "p2", "name": "Second", "background": "#f0f0f0", "children": ["r3"]}
        ],
        "nodes": {
            "r1": {
                "id": "r1", "kind": "rectangle", "name": "Card",
                "width": 32, "height": 24,
                "transform": [1, 0, 0, 1, 2, 2],
                "fills": [{"kind": "solid", "color": "#ff4080"}]
            },
            "r2": {
                "id": "r2", "kind": "rectangle", "name": "Dot",
                "width": 12, "height": 10,
                "transform": [1, 0, 0, 1, 40, 2],
                "fills": [{"kind": "solid", "color": "#00ff00"}]
            },
            "r3": {
                "id": "r3", "kind": "rectangle", "name": "Second Page",
                "width": 16, "height": 16,
                "transform": [1, 0, 0, 1, 0, 0],
                "fills": [{"kind": "solid", "color": "#0000ff"}]
            }
        }
    })
}

fn frame_options(page_id: &str) -> RenderOptions {
    RenderOptions {
        animation: None,
        page_id: page_id.into(),
        width: 48,
        height: 36,
        view: View {
            x: 0.0,
            y: 0.0,
            zoom: 1.0,
        },
        transparent: false,
        grid: false,
        pixel_preview: None,
        raster_profile: Default::default(),
        interactive_effects: false,
        checkerboard: false,
    }
}

#[test]
fn json_load_with_summary_parses_and_validates_once_with_identical_render() {
    let json = multipage_doc().to_string();
    let validations = crate::scene::FULL_DOCUMENT_VALIDATIONS.get();
    let size_calls = crate::editing::document_size_count_calls();
    let mut admitted = Engine::new();
    let summary = admitted.load_document_with_summary(&json).unwrap();
    assert_eq!(
        crate::scene::FULL_DOCUMENT_VALIDATIONS.get() - validations,
        1,
        "one full-document validation for the single JSON admission pass"
    );
    assert_eq!(
        crate::editing::document_size_count_calls() - size_calls,
        0,
        "presentation admission skips the edit size receipt serialization pass"
    );
    assert_eq!(summary.node_count, 3);
    assert_eq!(summary.first_page_id.as_deref(), Some("p1"));
    assert!(admitted.source_doc_bytes.is_none());
    assert_eq!(
        admitted.authored_document(),
        Some(&serde_json::from_str::<Document>(&json).unwrap())
    );

    let mut ordinary = Engine::new();
    ordinary.load_document(&json).unwrap();
    for page in ["p1", "p2"] {
        assert_eq!(
            admitted.render(&frame_options(page)).unwrap(),
            ordinary.render(&frame_options(page)).unwrap(),
            "summary admission renders page {page} byte-identically"
        );
    }

    // The presentation path stays fully editable: the first patch measures
    // and validates lazily and still renders exactly like an ordinary load.
    let mut edited_value = multipage_doc();
    edited_value["nodes"]["r1"]["opacity"] = json!(0.5);
    let edited: Document = serde_json::from_value(edited_value).unwrap();
    let patch =
        crate::editing::DocumentPatch::between(admitted.authored_document().unwrap(), &edited)
            .unwrap();
    admitted.apply_document_patch(&patch).unwrap();
    ordinary.apply_document_patch(&patch).unwrap();
    assert_eq!(
        admitted.render(&frame_options("p1")).unwrap(),
        ordinary.render(&frame_options("p1")).unwrap()
    );
}

#[test]
fn json_load_with_summary_rejection_preserves_previous_document_and_frame() {
    let json = multipage_doc().to_string();
    let original: Document = serde_json::from_str(&json).unwrap();
    let mut engine = Engine::new();
    let summary = engine.load_document_with_summary(&json).unwrap();
    assert_eq!(summary.node_count, 3);
    let before_frame = engine.render(&frame_options("p1")).unwrap();
    let before_revision = engine.geo_revision;
    let before_bytes = engine.source_doc_bytes;

    let mut missing_node = multipage_doc();
    missing_node["pages"][0]["children"]
        .as_array_mut()
        .unwrap()
        .push(json!("missing"));
    let mut bad_fonts = multipage_doc();
    bad_fonts["fonts"] = json!({"bad": {"family": "Broken", "data": "!"}});
    let mut bad_image = multipage_doc();
    bad_image["nodes"]["r1"]["fills"] = json!([{
        "kind": "image",
        "color": "#ffffff",
        "image": "data:image/png;base64,!!!!"
    }]);

    for (label, invalid, expected, expected_validations) in [
        ("missing node", missing_node.to_string(), "Missing node", 1),
        ("malformed json", "{not json".into(), "", 0),
        ("bad font resource", bad_fonts.to_string(), "", 1),
        ("bad image payload", bad_image.to_string(), "image", 1),
    ] {
        let validations = crate::scene::FULL_DOCUMENT_VALIDATIONS.get();
        let size_calls = crate::editing::document_size_count_calls();
        let error = engine.load_document_with_summary(&invalid).unwrap_err();
        assert!(
            error.contains(expected),
            "{label} error {error:?} should contain {expected:?}"
        );
        assert_eq!(
            crate::scene::FULL_DOCUMENT_VALIDATIONS.get() - validations,
            expected_validations,
            "{label} validates the parsed document at most once"
        );
        assert_eq!(
            crate::editing::document_size_count_calls() - size_calls,
            0,
            "{label} rejection never measures the discarded document"
        );
        assert_eq!(engine.authored_document(), Some(&original), "{label}");
        assert_eq!(engine.geo_revision, before_revision, "{label}");
        assert_eq!(engine.source_doc_bytes, before_bytes, "{label}");
        assert_eq!(
            engine.render(&frame_options("p1")).unwrap(),
            before_frame,
            "{label} keeps the previously rendered frame byte-identical"
        );
    }
}
