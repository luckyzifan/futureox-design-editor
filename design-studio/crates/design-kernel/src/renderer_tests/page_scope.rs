use super::*;
use serde_json::json;

fn scoped_document() -> serde_json::Value {
    json!({
        "schemaVersion": 38,
        "id": "page-scope-doc",
        "name": "page scope",
        "designSystem": {
            "collections": {
                "theme": {"name": "Theme", "modes": ["Light"], "defaultMode": "Light"}
            },
            "variables": {
                "badge": {
                    "name": "Badge",
                    "collection": "theme",
                    "kind": "color",
                    "values": {"Light": "#cc3300"}
                }
            },
            "activeModes": {"theme": "Light"},
            "styles": {}
        },
        "pages": [
            {"id": "main", "name": "Main", "background": "#ffffff", "children": ["main-frame"]},
            {"id": "far", "name": "Far", "background": "#ffffff", "children": ["far-root"]},
            {"id": "assets", "name": "Assets", "background": "#ffffff", "children": ["badge-master", "far-master"]}
        ],
        "nodes": {
            "main-frame": {
                "id": "main-frame", "kind": "frame", "width": 80, "height": 60,
                "layout": {"mode": "vertical", "gap": 4, "padding": [4, 4, 4, 4]},
                "children": ["main-shape", "main-instance"]
            },
            "main-shape": {
                "id": "main-shape", "kind": "rectangle", "width": 24, "height": 24,
                "fills": [{"kind": "solid", "color": "#336699"}]
            },
            "main-instance": {
                "id": "main-instance", "kind": "frame", "width": 32, "height": 32,
                "transform": [1, 0, 0, 1, 8, 8],
                "instance": {"componentId": "badge-master", "overrides": {}, "propertyValues": {}}
            },
            "badge-master": {
                "id": "badge-master", "kind": "frame", "width": 32, "height": 32,
                "component": {"variants": {}, "properties": {}}, "children": ["badge-shape"]
            },
            "badge-shape": {
                "id": "badge-shape", "kind": "rectangle", "width": 24, "height": 24,
                "fills": [{"kind": "solid", "color": "#000000"}],
                "bindings": {"fills.0.color": "badge"}
            },
            "far-root": {
                "id": "far-root", "kind": "frame", "width": 64, "height": 48,
                "children": ["far-instance"]
            },
            "far-instance": {
                "id": "far-instance", "kind": "frame", "width": 48, "height": 24,
                "instance": {"componentId": "far-master", "overrides": {}, "propertyValues": {}}
            },
            "far-master": {
                "id": "far-master", "kind": "frame", "width": 48, "height": 24,
                "component": {"variants": {}, "properties": {}}, "children": ["far-shape"]
            },
            "far-shape": {
                "id": "far-shape", "kind": "rectangle", "width": 40, "height": 16,
                "fills": [{"kind": "solid", "color": "#22aa44"}]
            }
        }
    })
}

fn render_options(page: &str) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": page, "width": 96, "height": 72,
        "view": {"x": 0, "y": 0, "zoom": 1}
    }))
    .unwrap()
}

#[test]
fn cold_page_render_matches_full_document_resolution_without_touching_unrelated_pages() {
    let value = scoped_document();
    let json = value.to_string();
    let mut reference = Engine::new();
    reference.load_document(&json).unwrap();
    reference.resolve_layout().unwrap();
    let options = render_options("main");
    let expected = reference.render(&options).unwrap();

    let mut scoped = Engine::new();
    scoped.load_document(&json).unwrap();
    let actual = scoped.render(&options).unwrap();
    assert_eq!(actual, expected);
    let main_scope = scoped
        .partial_layout_pages
        .as_ref()
        .expect("cold render uses page scope");
    assert!(main_scope.contains("main"));
    assert!(!main_scope.contains("far"));
    assert!(
        scoped.doc.as_ref().unwrap().nodes["far-instance"]
            .children
            .is_empty()
    );
    assert!(!scoped.doc.as_ref().unwrap().nodes.values().any(|node| {
        node.instance_origin
            .as_ref()
            .is_some_and(|origin| origin.owner == "far-instance")
    }));
    let resolved_badge = &scoped.doc.as_ref().unwrap().nodes["badge-shape"].fills[0].color;
    let expected_badge = &reference.doc.as_ref().unwrap().nodes["badge-shape"].fills[0].color;
    assert_eq!(resolved_badge, expected_badge);
    assert_ne!(resolved_badge.as_str(), "#000000");

    // Hot second frame at the same viewport remains byte-identical.
    assert_eq!(scoped.render(&options).unwrap(), expected);

    // A later page prepares its own dependencies and still matches the full solve.
    let far_options = render_options("far");
    let expected_far = reference.render(&far_options).unwrap();
    assert_eq!(scoped.render(&far_options).unwrap(), expected_far);
    assert!(
        scoped
            .partial_layout_pages
            .as_ref()
            .is_some_and(|pages| pages.contains("main") && pages.contains("far"))
    );
    assert!(scoped.doc.as_ref().unwrap().nodes.values().any(|node| {
        node.instance_origin
            .as_ref()
            .is_some_and(|origin| origin.owner == "far-instance")
    }));
}

#[test]
fn missing_spatial_query_does_not_trigger_full_document_layout() {
    let json = scoped_document().to_string();
    let mut engine = Engine::new();
    engine.load_document(&json).unwrap();
    let error =
        crate::query_page_viewport_nodes(&mut engine, "missing", [0., 0., 10., 10.]).unwrap_err();
    assert_eq!(error, "Unknown page id for spatial index");
    assert!(engine.partial_layout_pages.is_none());
    assert!(engine.layout_dirty);
    assert!(
        engine.doc.as_ref().unwrap().nodes["far-instance"]
            .children
            .is_empty()
    );
}
