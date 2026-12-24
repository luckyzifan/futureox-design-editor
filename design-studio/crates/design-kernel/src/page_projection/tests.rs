use super::*;
use crate::{
    Engine, RenderOptions,
    design_system::{Collection, DesignSystem, Variable},
};
use serde_json::json;

fn multi_page_document() -> Document {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 15,
        "id": "page-projection-test",
        "name": "Page projection",
        "pages": [
            {"id": "start", "name": "Start", "children": ["root"], "background": "#ffffff"},
            {"id": "library", "name": "Library", "children": ["card"], "background": "#ffffff"},
            {"id": "symbols", "name": "Symbols", "children": ["badge"], "background": "#ffffff"},
            {"id": "other", "name": "Other", "children": ["other-root"], "background": "#ffffff"}
        ],
        "nodes": {
            "root": {
                "id": "root", "kind": "frame", "width": 200.0, "height": 140.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 10.0],
                "layout": {"mode": "vertical", "gap": 6.0, "lineGap": 6.0, "padding": [8.0, 8.0, 8.0, 8.0], "wrap": false, "justify": "start", "align": "start", "columns": 1, "fillRows": false},
                "children": ["placement"]
            },
            "placement": {
                "id": "placement", "kind": "frame", "width": 160.0, "height": 90.0,
                "instance": {
                    "componentId": "card",
                    "propertyValues": {"prop-badge": true},
                    "overrides": {"card-bg": {"opacity": 0.5}}
                }
            },
            "card": {
                "id": "card", "kind": "frame", "width": 160.0, "height": 90.0,
                "component": {
                    "properties": {
                        "prop-badge": {
                            "name": "Show badge", "kind": "boolean",
                            "targetKey": "badge-placement", "defaultValue": false
                        }
                    }
                },
                "layout": {"mode": "vertical", "gap": 4.0, "lineGap": 4.0, "padding": [4.0, 4.0, 4.0, 4.0], "wrap": false, "justify": "start", "align": "start", "columns": 1, "fillRows": false},
                "children": ["card-bg", "badge-placement"]
            },
            "card-bg": {
                "id": "card-bg", "kind": "rectangle", "componentKey": "card-bg",
                "width": 120.0, "height": 40.0,
                "fills": [{"kind": "solid", "color": "#000000"}],
                "bindings": {"fills.0.color": "brand"}
            },
            "badge-placement": {
                "id": "badge-placement", "kind": "frame", "componentKey": "badge-placement",
                "width": 30.0, "height": 30.0,
                "instance": {"componentId": "badge"}
            },
            "badge": {
                "id": "badge", "kind": "frame", "width": 30.0, "height": 30.0,
                "component": {},
                "children": ["badge-dot"]
            },
            "badge-dot": {
                "id": "badge-dot", "kind": "ellipse", "componentKey": "badge-dot",
                "width": 12.0, "height": 12.0,
                "fills": [{"kind": "solid", "color": "#00aa00"}]
            },
            "other-root": {
                "id": "other-root", "kind": "rectangle", "width": 40.0, "height": 30.0,
                "fills": [{"kind": "solid", "color": "#cc2222"}]
            }
        }
    }))
    .unwrap();
    let mut design = DesignSystem::default();
    design.collections.insert(
        "theme".into(),
        Collection {
            hidden_from_publishing: false,
            name: "Theme".into(),
            modes: vec!["light".into()],
            default_mode: "light".into(),
            extends_collection_id: None,
            overrides: BTreeMap::new(),
        },
    );
    design.variables.insert(
        "brand".into(),
        Variable {
            hidden_from_publishing: false,
            name: "Brand".into(),
            collection: "theme".into(),
            kind: "color".into(),
            values: BTreeMap::from([("light".into(), json!("#3366ff"))]),
            scopes: None,
            description: String::new(),
            code_syntax: Default::default(),
        },
    );
    design.active_modes.insert("theme".into(), "light".into());
    doc.design_system = Some(design);
    doc.validate().unwrap();
    doc
}

fn options(page_id: &str) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": page_id, "width": 240, "height": 180,
        "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
        "transparent": false, "grid": false, "rasterProfile": "analytic"
    }))
    .unwrap()
}

fn full_reference(json: &str, page_id: &str) -> Vec<u8> {
    let mut engine = Engine::new();
    engine.load_document(json).unwrap();
    engine.resolve_layout().unwrap();
    engine.render_unretained(&options(page_id)).unwrap()
}

#[test]
fn cold_projection_matches_full_document_pixels_and_page_switches() {
    let doc = multi_page_document();
    let json = serde_json::to_string(&doc).unwrap();
    let projection = build(&doc, "start").unwrap().unwrap();
    assert!(projection.nodes.contains_key("card"));
    assert!(projection.nodes.contains_key("badge"));
    assert!(projection.nodes.contains_key("badge-dot"));
    assert!(!projection.nodes.contains_key("other-root"));
    assert_eq!(projection.pages[0].id, "start");
    let metadata = projection
        .design_system
        .as_ref()
        .unwrap()
        .sketch_containers
        .get("nodeMetadata")
        .and_then(Value::as_object);
    assert!(metadata.is_none_or(|map| !map.contains_key("other-root")));

    let start_reference = full_reference(&json, "start");
    let other_reference = full_reference(&json, "other");

    let mut engine = Engine::new();
    engine.load_document(&json).unwrap();
    assert_eq!(
        engine.render_unretained(&options("start")).unwrap(),
        start_reference
    );
    assert_eq!(engine.projected_page(), Some("start"));
    assert_eq!(
        engine.render_unretained(&options("start")).unwrap(),
        start_reference
    );
    assert_eq!(
        engine.render_unretained(&options("other")).unwrap(),
        other_reference
    );
    assert_eq!(engine.projected_page(), Some("other"));
    assert_eq!(
        engine.render_unretained(&options("start")).unwrap(),
        start_reference
    );
    assert_eq!(engine.projected_page(), Some("start"));
    assert_eq!(engine.authored_document(), Some(&doc));
}

#[test]
fn cold_projection_spatial_query_matches_full_document_and_rejects_unknown_pages() {
    let doc = multi_page_document();
    let json = serde_json::to_string(&doc).unwrap();
    let rect = [0.0, 0.0, 240.0, 180.0];
    let mut reference = Engine::new();
    reference.load_document(&json).unwrap();
    reference.resolve_layout().unwrap();
    let reference_lbvh = crate::build_page_two_level_lbvh(&mut reference, "start").unwrap();
    let expected: Vec<_> = reference_lbvh
        .query_painter_ordered(rect)
        .into_iter()
        .filter_map(|id| reference_lbvh.interner.resolve(id).map(str::to_owned))
        .collect();

    let mut engine = Engine::new();
    engine.load_document(&json).unwrap();
    let lbvh = crate::build_page_two_level_lbvh(&mut engine, "start").unwrap();
    let actual: Vec<_> = lbvh
        .query_painter_ordered(rect)
        .into_iter()
        .filter_map(|id| lbvh.interner.resolve(id).map(str::to_owned))
        .collect();
    assert_eq!(actual, expected);
    let missing = crate::build_page_two_level_lbvh(&mut engine, "missing-page").unwrap_err();
    assert_eq!(missing, "Unknown page id for spatial index");
}

#[test]
fn unclosable_page_features_decline_the_projection_negative_control() {
    let mut doc = multi_page_document();
    let other = doc.nodes.get_mut("other-root").unwrap();
    other.repeat = Some(Box::new(
        serde_json::from_value(json!({
            "count": 2, "translation": {"x": 10.0, "y": 0.0},
            "pivot": {"x": 0.0, "y": 0.0}, "rotation": 0.0,
            "scale": {"x": 1.0, "y": 1.0}
        }))
        .unwrap(),
    ));
    doc.validate().unwrap();
    assert!(build(&doc, "start").unwrap().is_none());
    let json = serde_json::to_string(&doc).unwrap();
    let mut engine = Engine::new();
    engine.load_document(&json).unwrap();
    assert_eq!(
        engine.render_unretained(&options("start")).unwrap(),
        full_reference(&json, "start")
    );
}

#[test]
fn projection_keeps_component_set_owners_and_closed_dependencies() {
    let mut doc = multi_page_document();
    let set = serde_json::from_value::<Node>(json!({
        "id": "variant-set", "kind": "frame", "width": 100.0, "height": 40.0,
        "componentSet": true, "children": ["variant-a", "variant-b"]
    }))
    .unwrap();
    let variant_a = serde_json::from_value::<Node>(json!({
        "id": "variant-a", "kind": "frame", "componentKey": "variant-a",
        "width": 100.0, "height": 40.0,
        "layout": {"mode": "vertical", "gap": 0.0, "lineGap": 0.0, "padding": [0.0, 0.0, 0.0, 0.0], "wrap": false, "justify": "start", "align": "start", "columns": 1, "fillRows": false},
        "children": ["variant-fill"], "component": {"variants": {"state": "a"}}
    }))
    .unwrap();
    let variant_b = serde_json::from_value::<Node>(json!({
        "id": "variant-b", "kind": "frame", "componentKey": "variant-b",
        "width": 100.0, "height": 40.0,
        "component": {"variants": {"state": "b"}}
    }))
    .unwrap();
    let variant_fill = serde_json::from_value::<Node>(json!({
        "id": "variant-fill", "kind": "rectangle", "componentKey": "variant-fill",
        "width": 20.0, "height": 20.0,
        "fills": [{"kind": "solid", "color": "#112233"}]
    }))
    .unwrap();
    doc.nodes.insert("variant-set".into(), set);
    doc.nodes.insert("variant-a".into(), variant_a);
    doc.nodes.insert("variant-b".into(), variant_b);
    doc.nodes.insert("variant-fill".into(), variant_fill);
    let placement = doc.nodes.get_mut("other-root").unwrap();
    placement.kind = "frame".into();
    placement.fills.clear();
    placement.children = vec!["variant-instance".into()];
    let variant_instance = serde_json::from_value::<Node>(json!({
        "id": "variant-instance", "kind": "frame", "width": 100.0, "height": 40.0,
        "instance": {"componentId": "variant-a"}
    }))
    .unwrap();
    doc.nodes
        .insert("variant-instance".into(), variant_instance);
    doc.pages
        .iter_mut()
        .find(|page| page.id == "symbols")
        .unwrap()
        .children
        .push("variant-set".into());
    doc.validate().unwrap();

    let projection = build(&doc, "other").unwrap().unwrap();
    assert!(projection.nodes.contains_key("variant-set"));
    assert!(projection.nodes.contains_key("variant-b"));
    assert!(projection.nodes.contains_key("variant-fill"));

    let json = serde_json::to_string(&doc).unwrap();
    let mut engine = Engine::new();
    engine.load_document(&json).unwrap();
    assert_eq!(
        engine.render_unretained(&options("other")).unwrap(),
        full_reference(&json, "other")
    );
}

#[test]
fn single_page_draw_resolves_on_the_authoritative_engine() {
    let json = json!({
        "schemaVersion": 1, "id": "one", "name": "One",
        "pages": [{"id":"start", "name":"Only page", "children":["a"], "background":"#ffffff"}],
        "nodes": {"a":{"id":"a","kind":"rectangle","width":30,"height":24,
            "transform":[1,0,0,1,5,8],"fills":[{"kind":"solid","color":"#123456"}]}}
    })
    .to_string();
    let mut engine = Engine::new();
    engine.load_document(&json).unwrap();
    assert!(!engine.page_projection_scope_allowed());
    let image = engine.render_unretained(&options("start")).unwrap();
    assert_eq!(image, full_reference(&json, "start"));
    assert_eq!(engine.projected_page(), None);
}

#[test]
fn hot_switching_between_recent_pages_reuses_cached_projections_without_rebuilding() {
    let doc = multi_page_document();
    let json = serde_json::to_string(&doc).unwrap();
    let start_ref = full_reference(&json, "start");
    let other_ref = full_reference(&json, "other");
    let library_ref = full_reference(&json, "library");

    let mut engine = Engine::new();
    engine.load_document(&json).unwrap();

    // First visit to each page builds its closed projection once.
    assert_eq!(
        engine.render_unretained(&options("start")).unwrap(),
        start_ref
    );
    assert_eq!(
        engine.render_unretained(&options("other")).unwrap(),
        other_ref
    );
    assert_eq!(
        engine.render_unretained(&options("library")).unwrap(),
        library_ref
    );
    let (builds_after_cold, hits_after_cold, resident) = engine.page_projection_counts();
    assert_eq!(builds_after_cold, 3);
    assert_eq!(hits_after_cold, 0);
    assert_eq!(resident, 3);

    // Hot-switching back and forth hits the bounded LRU with zero rebuilds
    // and keeps byte-identical RGBA output.
    for _ in 0..3 {
        assert_eq!(
            engine.render_unretained(&options("start")).unwrap(),
            start_ref
        );
        assert_eq!(engine.projected_page(), Some("start"));
        assert_eq!(
            engine.render_unretained(&options("other")).unwrap(),
            other_ref
        );
        assert_eq!(engine.projected_page(), Some("other"));
        assert_eq!(
            engine.render_unretained(&options("library")).unwrap(),
            library_ref
        );
        assert_eq!(engine.projected_page(), Some("library"));
    }
    let (builds_after_hot, hits_after_hot, resident_after_hot) = engine.page_projection_counts();
    assert_eq!(
        builds_after_hot, 3,
        "hot page switches must reuse LRU projections"
    );
    assert_eq!(hits_after_hot, 9);
    assert_eq!(resident_after_hot, 3);

    // Invalidating settings (image mips) drops all cached projections cleanly.
    engine.set_image_mips(!engine.image_mips());
    assert_eq!(engine.projected_page(), None);
    assert_eq!(engine.page_projection_counts().2, 0);
}
