use super::*;
use serde_json::json;

fn render(engine: &mut Engine, page: &str, profile: &str) -> Vec<u8> {
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": page, "width": 64, "height": 64,
        "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
        "transparent": false, "grid": false, "rasterProfile": profile
    }))
    .unwrap();
    engine.render(&options).unwrap()
}

fn doc(id: &str, node: &str) -> String {
    json!({
        "schemaVersion": 21, "id": id, "name": id,
        "pages": [{ "id": "p", "name": "p", "children": [node], "background": "#ffffff" }],
        "nodes": {
            node: {
                "id": node, "kind": "rectangle", "width": 20.0, "height": 12.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 4.0, 6.0],
                "fills": [{ "kind": "solid", "color": "#336699" }]
            }
        }
    })
    .to_string()
}

fn two_page_doc(id: &str, node: &str) -> String {
    let mut value: serde_json::Value = serde_json::from_str(&doc(id, node)).unwrap();
    let mut second = value["pages"][0].clone();
    second["id"] = json!("p2");
    second["name"] = json!("p2");
    second["children"] = json!([]);
    value["pages"].as_array_mut().unwrap().push(second);
    value.to_string()
}

#[test]
fn document_json_id_ignores_nested_ids_and_reads_the_top_level_string() {
    let nested =
        r#"{"reviews":[{"id":"review"}],"design_system":{"id":"style"},"id":"top","pages":[]}"#;
    assert_eq!(document_json_id(nested), Some("top"));
    assert_eq!(
        document_json_id(r#" { "id" : "top" , "pages" : [ ] } "#),
        Some("top")
    );
    assert_eq!(document_json_id(r#"{"nodes":{}}"#), None);
    assert_eq!(document_json_id(r#"{"id":7}"#), None);
    assert_eq!(document_json_id("[]"), None);
}

#[test]
fn rejected_document_switch_keeps_the_installed_scene_and_revision() {
    let mut engine = Engine::new();
    engine.load_document(&doc("original", "a-node")).unwrap();
    engine
        .tiled_renderer_mut()
        .set_flags(crate::tiled_renderer::RenderFeatureFlags {
            single_threaded_content_rendering: true,
            worker_limit: Some(1),
            ..Default::default()
        });
    let first = render(&mut engine, "p", "analytic");
    let revision = engine.content_revision();
    let mut broken: serde_json::Value = serde_json::from_str(&doc("new", "b-node")).unwrap();
    broken["pages"][0]["children"] = json!(["unknown-node"]);
    for value in [r#"{"id":"new","#, &broken.to_string()] {
        assert!(engine.load_document(value).is_err());
        assert_eq!(engine.doc.as_ref().unwrap().id, "original");
        assert_eq!(engine.content_revision(), revision);
        assert_eq!(
            engine.tiled_renderer().unwrap().flags().worker_limit,
            Some(1)
        );
        assert_eq!(render(&mut engine, "p", "analytic"), first);
    }
    engine
        .load_document(&doc("replacement", "new-node"))
        .unwrap();
    let tiles = engine.tiled_renderer().unwrap();
    assert_eq!(tiles.flags().worker_limit, Some(1));
    assert!(tiles.flags().single_threaded_content_rendering);
    assert_eq!(tiles.resident_tile_count(), 0);
}

#[test]
fn rejected_document_switch_evicts_disposable_caches_before_parsing_and_rebuilds_them() {
    let mut engine = Engine::new();
    engine
        .load_document(&two_page_doc("original", "a-node"))
        .unwrap();
    let first = render(&mut engine, "p", "analytic");
    // A multi-page analytic render installs a projected engine holding its
    // own document and caches, and remembers the exact viewport.
    assert!(engine.page_projection.is_some());
    assert!(!engine.exact_viewports.is_empty());
    let revision = engine.content_revision();

    let mut broken: serde_json::Value = serde_json::from_str(&doc("new", "b-node")).unwrap();
    broken["pages"][0]["children"] = json!(["unknown-node"]);
    for value in [r#"{"id":"new","#, &broken.to_string()] {
        assert!(engine.load_document(value).is_err());
        // The foreign id evicted the disposable derivations before the
        // fallible parse/validation; the installed document, its compact
        // index and the revision survive the rejection.
        assert_eq!(engine.doc.as_ref().unwrap().id, "original");
        assert_eq!(engine.content_revision(), revision);
        assert!(engine.render_index.is_some());
        assert!(engine.page_projection.is_none());
        assert!(engine.exact_viewports.is_empty());
        assert!(engine.pan_tiles.is_empty());
        assert!(engine.layout_dirty);
        // Every evicted derivation rebuilds lazily and the rejected switch
        // still renders the installed scene byte-for-byte.
        assert_eq!(render(&mut engine, "p", "analytic"), first);
        assert!(engine.page_projection.is_some());
        assert!(!engine.exact_viewports.is_empty());
    }
}

#[test]
fn loading_a_different_document_releases_previous_scene_caches_and_keeps_frames_identical() {
    let a = doc("doc-a", "a-node");
    let b = doc("doc-b", "b-node");
    let mut engine = Engine::new();
    engine.load_document(&a).unwrap();
    let frame_a = render(&mut engine, "p", "analytic");
    assert!(!engine.exact_viewports.is_empty());
    assert!(!engine.paths.is_empty());
    assert!(engine.render_index.is_some());

    // The same document id keeps the existing reusable state.
    engine.load_document(&a).unwrap();
    assert!(!engine.exact_viewports.is_empty());
    assert!(!engine.paths.is_empty());

    // A different top-level id releases the old scene's caches.
    engine.load_document(&b).unwrap();
    assert!(engine.exact_viewports.is_empty());
    assert!(engine.pan_tiles.is_empty());
    assert!(engine.tiled.is_none());
    assert!(engine.paths.is_empty());
    assert!(engine.pending_camera.is_none());
    assert!(engine.render_index.is_some());
    assert!(engine.page_projection.is_none());
    assert_eq!(engine.doc.as_ref().unwrap().id, "doc-b");
    let switched = render(&mut engine, "p", "analytic");

    let mut cold = Engine::new();
    cold.load_document(&b).unwrap();
    assert_eq!(switched, render(&mut cold, "p", "analytic"));
    let mut direct = Engine::new();
    direct.load_document(&a).unwrap();
    assert_eq!(frame_a, render(&mut direct, "p", "analytic"));
}

#[test]
fn rejected_switch_keeps_resolved_rich_text_and_its_editable_base() {
    let mut value: serde_json::Value = serde_json::from_str(&doc("original", "t")).unwrap();
    value["nodes"]["t"] = json!({
        "id": "t", "kind": "text", "text": "Hi", "fontSize": 16.0,
        "width": 52.0, "height": 32.0,
        "transform": [1.0, 0.0, 0.0, 1.0, 4.0, 6.0],
        "fills": [{"kind": "solid", "color": "#000000"}],
        "textRuns": [{"start": 0, "end": 1, "color": "#ff0000", "underline": true}]
    });
    let mut engine = Engine::new();
    engine
        .load_font(include_bytes!("../../tests/RobotoMono-Regular.ttf"))
        .unwrap();
    engine.load_document(&value.to_string()).unwrap();
    let first = render(&mut engine, "p", "analytic");
    assert!(first.chunks_exact(4).any(|px| px[1] < 255));
    assert!(engine.doc.as_ref().unwrap().nodes["t"].derived_text_paint);
    assert_eq!(engine.text_base.as_ref().unwrap().nodes["t"].kind, "text");
    assert!(engine.load_document(r#"{"id":"other","#).is_err());
    assert!(!engine.layout_dirty);
    assert_eq!(engine.text_base.as_ref().unwrap().nodes["t"].kind, "text");
    assert_eq!(render(&mut engine, "p", "analytic"), first);
}
