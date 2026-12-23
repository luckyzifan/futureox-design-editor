use futureox_design_kernel::{
    components,
    font::Fonts,
    interop::{export_sketch, import_sketch_report},
    layout, scene::Document,
};
use serde_json::{Value, json};

fn fade() -> Value {
    json!({
        "enabled": true,
        "radial": false,
        "from": [0.5, 0.0],
        "to": [0.5, 1.0],
        "ellipse": 0.0,
        "stops": [{"position": 0.0, "alpha": 1.0}, {"position": 1.0, "alpha": 0.0}]
    })
}

#[test]
fn graphic_resize_keeps_max_radius_sentinel_and_clamps_ordinary_radii() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38, "id": "d", "name": "Graphic scale",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["graphic"]}],
        "nodes": {
            "graphic": {
                "id": "graphic", "kind": "frame", "graphic": true,
                "width": 200, "height": 200, "children": ["capsule", "rounded"]
            },
            "capsule": {
                "id": "capsule", "kind": "rectangle", "width": 100, "height": 50,
                "radii": [1e7, 1e7, 1e7, 1e7],
                "constraints": {"horizontal": "scale", "vertical": "scale", "referenceWidth": 100, "referenceHeight": 100}
            },
            "rounded": {
                "id": "rounded", "kind": "rectangle", "width": 100, "height": 50,
                "radii": [8.0, 12.0, 16.0, 24.0],
                "constraints": {"horizontal": "scale", "vertical": "scale", "referenceWidth": 100, "referenceHeight": 100}
            }
        }
    }))
    .unwrap();
    let fonts = Fonts::new();
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(doc.nodes["capsule"].radii, [1e7; 4]);
    assert_eq!(doc.nodes["rounded"].radii, [16.0, 24.0, 32.0, 48.0]);
    // A future 400% legacy scale request must not emit out-of-range radii.
    doc.nodes.get_mut("graphic").unwrap().width = 800.0;
    doc.nodes.get_mut("graphic").unwrap().height = 800.0;
    doc.nodes.get_mut("rounded").unwrap().constraints.as_mut().unwrap().reference_width = Some(200.0);
    doc.nodes.get_mut("rounded").unwrap().constraints.as_mut().unwrap().reference_height = Some(200.0);
    layout::resolve(&mut doc, &fonts).unwrap();
    assert!(doc.nodes["rounded"].radii.iter().all(|radius| *radius <= 1e7));
    assert_eq!(doc.nodes["capsule"].radii, [1e7; 4]);
}

#[test]
fn sketch_fade_override_materializes_and_requires_schema_38() {
    let mut value = json!({
        "schemaVersion": 38, "id": "d", "name": "Fade override",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["master", "inst"]}],
        "nodes": {
            "master": {
                "id": "master", "kind": "frame", "width": 100, "height": 100, "children": ["rect"],
                "component": {"variants": {}, "properties": {}}
            },
            "rect": {
                "id": "rect", "kind": "rectangle", "width": 100, "height": 100,
                "fills": [{"kind": "solid", "color": "#336699"}]
            },
            "inst": {
                "id": "inst", "kind": "frame", "width": 100, "height": 100,
                "instance": {"componentId": "master", "overrides": {"rect": {"sketchFade": fade()}}, "propertyValues": {}}
            }
        }
    });
    let mut doc: Document = serde_json::from_value(value.clone()).unwrap();
    doc.validate().unwrap();
    components::resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    let child = doc
        .nodes
        .values()
        .find(|n| n.instance_origin.as_ref().is_some_and(|o| o.owner == "inst" && o.source == "rect"))
        .unwrap();
    assert!(child.sketch_fade.as_ref().is_some_and(|fade| fade.enabled));
    let exported = export_sketch(&doc).unwrap();
    let mut reopened = import_sketch_report(&exported).unwrap().document;
    components::resolve(&mut reopened).unwrap();
    assert!(
        reopened
            .nodes
            .values()
            .any(|n| n.sketch_fade.as_ref().is_some_and(|fade| fade.enabled))
    );

    value["schemaVersion"] = json!(37);
    let old: Document = serde_json::from_value(value).unwrap();
    assert!(old.validate().unwrap_err().contains("schema 38"));
}

#[test]
fn rounded_per_corner_style_is_admitted_with_smoothing() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38, "id": "d", "name": "Rounded corner",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["rect"]}],
        "nodes": {
            "rect": {
                "id": "rect", "kind": "rectangle", "width": 100, "height": 100,
                "radii": [16.0, 16.0, 16.0, 16.0], "smoothing": 0.6,
                "cornerStyles": ["rounded", null, null, null]
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let reopened = import_sketch_report(&export_sketch(&doc).unwrap()).unwrap().document;
    reopened.validate().unwrap();
}
