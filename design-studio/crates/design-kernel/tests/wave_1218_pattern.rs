//! Wave 1218 dynamic pattern fidelity regressions.
//!
//! * #3769 — Sketch export silently dropped `kind:"pattern"` paints.
//! * #3771 — FIG export silently reset custom `tile.size`/`tile.offset`.
//! * #3774 — single-page FIG export omitted cross-page pattern sources.
use futureox_design_kernel::{fig, interop, scene::Document};
use serde_json::json;

fn pattern_document() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "pattern-doc",
        "name": "Dynamic Pattern",
        "pages": [
            {"id": "page-a", "name": "A", "background": "#ffffff", "children": ["target"]},
            {"id": "page-b", "name": "B", "background": "#ffffff", "children": ["src", "unrelated"]}
        ],
        "nodes": {
            "src": {
                "id": "src", "name": "Source", "kind": "rectangle",
                "transform": [1, 0, 0, 1, 200, 100], "width": 16, "height": 16,
                "fills": [{"id": "sf", "kind": "solid", "color": "#ff0000", "opacity": 1.0, "visible": true, "blend": "normal"}]
            },
            "target": {
                "id": "target", "name": "Target", "kind": "rectangle",
                "transform": [1, 0, 0, 1, 0, 0], "width": 72, "height": 68,
                "fills": [{
                    "id": "pf", "kind": "pattern", "color": "#ffffff", "opacity": 1.0,
                    "visible": true, "blend": "normal", "sourceNodeId": "src",
                    "tile": {
                        "mode": "grid", "size": [0, 0], "offset": [0, 0],
                        "scale": 1.0, "rotation": 0, "spacing": [0, 0],
                        "alignment": ["start", "start"]
                    }
                }]
            },
            "unrelated": {
                "id": "unrelated", "name": "Unrelated", "kind": "rectangle",
                "transform": [1, 0, 0, 1, 300, 100], "width": 20, "height": 20,
                "fills": [{"id": "uf", "kind": "solid", "color": "#0000ff", "opacity": 1.0, "visible": true, "blend": "normal"}]
            }
        }
    }))
    .unwrap()
}

#[test]
fn dynamic_pattern_export_to_sketch_refuses_instead_of_dropping_the_fill() {
    let doc = pattern_document();
    doc.validate().expect("fixture document must validate");
    let error = interop::export_sketch(&doc)
        .err()
        .expect("Sketch export must not drop a dynamic pattern fill silently");
    let text = error.to_string();
    assert!(
        text.to_lowercase().contains("pattern"),
        "refusal must name the dynamic pattern paint: {text}"
    );
}

#[test]
fn fig_export_refuses_custom_pattern_tile_size_and_offset() {
    let mut sized = pattern_document();
    sized.validate().unwrap();
    sized.nodes.get_mut("target").unwrap().fills[0]
        .tile
        .as_mut()
        .unwrap()
        .size = [22., 24.];
    let error = fig::export_fig(&sized)
        .err()
        .expect("FIG export must not reset a custom dynamic pattern tile size");
    let text = error.to_string();
    assert!(
        text.to_lowercase().contains("pattern") && text.contains("size"),
        "refusal must name the pattern tile size: {text}"
    );

    let mut offset = pattern_document();
    offset.validate().unwrap();
    offset.nodes.get_mut("target").unwrap().fills[0]
        .tile
        .as_mut()
        .unwrap()
        .offset = [4., -3.];
    let error = fig::export_fig(&offset)
        .err()
        .expect("FIG export must not reset a custom dynamic pattern chop offset");
    let text = error.to_string();
    assert!(
        text.to_lowercase().contains("pattern") && text.contains("offset"),
        "refusal must name the pattern tile offset: {text}"
    );
}

#[test]
fn fig_export_keeps_native_dynamic_pattern_tile_roundtrip() {
    let doc = pattern_document();
    doc.validate().unwrap();
    let bytes = fig::export_fig(&doc).expect("native pattern tile must export");
    let reopened = fig::import_fig_native(&bytes).expect("archive must reopen");
    reopened
        .validate()
        .expect("reopened document must validate");
    let target = reopened
        .nodes
        .values()
        .find(|n| n.name == "Target")
        .expect("reopened target");
    let paint = &target.fills[0];
    assert_eq!(paint.kind, "pattern");
    let source = paint
        .source_node_id
        .as_deref()
        .and_then(|id| reopened.nodes.get(id))
        .expect("reopened pattern source");
    assert_eq!(source.name, "Source");
    let tile = paint.tile.as_ref().expect("reopened tile");
    assert_eq!(tile.size, [0., 0.]);
    assert_eq!(tile.offset, [0., 0.]);
}

#[test]
fn single_page_fig_export_keeps_a_same_page_pattern_source_without_adding_a_page() {
    let mut doc = pattern_document();
    doc.pages[0].children.push("src".into());
    doc.pages[1].children.retain(|id| id != "src");
    doc.validate().unwrap();
    let bytes = fig::export_fig_page(doc, "page-a").expect("same-page source export");
    let reopened = fig::import_fig_native(&bytes).expect("same-page archive must reopen");
    reopened.validate().unwrap();
    assert_eq!(reopened.pages.len(), 1, "no dependency page is needed");
    let target = reopened
        .nodes
        .values()
        .find(|n| n.name == "Target")
        .expect("reopened target");
    let source_id = target.fills[0]
        .source_node_id
        .as_deref()
        .expect("same-page source reference");
    assert_eq!(
        reopened.nodes.get(source_id).map(|node| node.name.as_str()),
        Some("Source")
    );
    assert!(reopened.nodes.values().all(|node| node.name != "Unrelated"));
}

#[test]
fn single_page_fig_export_refuses_a_missing_pattern_source() {
    let mut doc = pattern_document();
    doc.nodes.remove("src");
    doc.pages[1].children.retain(|id| id != "src");
    doc.validate().unwrap();
    let error = fig::export_fig_page(doc, "page-a")
        .err()
        .expect("a dangling pattern source must refuse single-page export");
    assert!(
        error.to_string().contains("source layer"),
        "unexpected refusal: {error}"
    );
}

#[test]
fn single_page_fig_export_carries_only_the_cross_page_pattern_source() {
    let doc = pattern_document();
    doc.validate().unwrap();
    let bytes = fig::export_fig_page(doc, "page-a")
        .expect("single-page export must carry the referenced source layer");
    let reopened = fig::import_fig_native(&bytes).expect("single-page archive must reopen");
    reopened
        .validate()
        .expect("reopened single-page document must validate");
    let target = reopened
        .nodes
        .values()
        .find(|n| n.name == "Target")
        .expect("reopened target");
    assert_eq!(target.fills[0].kind, "pattern");
    let source_id = target.fills[0]
        .source_node_id
        .as_deref()
        .expect("single-page FIG must keep sourceNodeId");
    let source = reopened
        .nodes
        .get(source_id)
        .expect("single-page FIG must include the referenced source layer");
    assert_eq!(source.name, "Source");
    assert!(
        reopened.nodes.values().all(|node| node.name != "Unrelated"),
        "single-page FIG must not package unrelated layers from the other page"
    );
}
