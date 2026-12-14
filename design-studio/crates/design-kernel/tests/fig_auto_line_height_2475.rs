//! #2475: a Futureox `.fig` archive keeps Auto line height across a write /
//! reopen without inventing the native derived-text cache. The archive's
//! `meta.json` author marker distinguishes the exact PERCENT 100 sentinel
//! (Auto) from an authored 100%, which the writer stores as RAW 1.0.
use futureox_design_kernel::{fig, scene::Document};
use serde_json::json;

fn text_document(auto: bool) -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 1,
        "id": "auto-line-height",
        "name": "Auto line height",
        "pages": [{ "id": "page", "name": "Page", "background": "#ffffff", "children": ["label"] }],
        "nodes": {
            "label": {
                "id": "label", "name": "Label", "kind": "text",
                "text": "Auto line height", "width": 180, "height": 40, "fontSize": 16,
                "textStyle": {
                    "fontId": "default",
                    "lineHeight": if auto { 1.35 } else { 1.0 },
                    "lineHeightAuto": auto,
                    "lineBoxBaseline": if auto { "figma-font-metrics" } else { "figma-pixel-leading" }
                }
            }
        }
    }))
    .unwrap()
}

#[test]
fn futureox_archive_keeps_auto_line_height_and_the_explicit_100_control() {
    for auto in [true, false] {
        let doc = text_document(auto);
        doc.validate().unwrap();
        let bytes = fig::export_fig(&doc).unwrap();
        let reopened = fig::import_fig_native(&bytes).unwrap();
        let label = reopened
            .nodes
            .values()
            .find(|node| node.name == "Label")
            .unwrap();
        let style = label.text_style.as_ref().unwrap();
        assert_eq!(style.line_height_auto, auto, "lineHeightAuto {auto}");
        // Auto is the PERCENT 100 sentinel; the layout takes the font's
        // rounded line box, so the stored multiplier is 1.0 either way. The
        // explicit control keeps the authored 100% with the pixel line box.
        assert!(
            (style.line_height - 1.0).abs() < 1e-9,
            "lineHeight {}",
            style.line_height
        );
        assert_eq!(
            style.line_box_baseline,
            if auto {
                "figma-font-metrics"
            } else {
                "figma-pixel-leading"
            }
        );
    }
}

#[test]
fn a_native_archive_without_the_marker_still_requires_derived_evidence() {
    let doc = text_document(true);
    doc.validate().unwrap();
    let bytes = fig::export_fig(&doc).unwrap();
    let (tree, images, blobs) = fig::read_fig(&bytes).unwrap();
    // Same canvas without the Futureox `generator` marker: the native path
    // keeps the measured derived-text heuristic, so Auto is not claimed.
    let reopened = fig::document_from_canvas(&tree, images, blobs).unwrap();
    let label = reopened
        .nodes
        .values()
        .find(|node| node.name == "Label")
        .unwrap();
    let style = label.text_style.as_ref().unwrap();
    assert!(!style.line_height_auto);
    assert_eq!(style.line_box_baseline, "figma-pixel-leading");
    // The marker itself is additive metadata; Figma's canvas is untouched.
    let meta: serde_json::Value = {
        let files = futureox_design_kernel::interop::read_fig_zip_public(&bytes).unwrap();
        let meta = files
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("meta.json"))
            .expect("meta.json");
        serde_json::from_slice(meta.1).unwrap()
    };
    assert_eq!(meta["generator"], "futureox-design");
    assert_eq!(meta["file_name"], "Auto line height");
}
