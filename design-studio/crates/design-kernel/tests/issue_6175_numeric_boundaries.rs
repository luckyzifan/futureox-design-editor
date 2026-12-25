use futureox_design_kernel::{
    font::Fonts, layout, scene::Document, vector_geometry::VectorGeometry,
};
use serde_json::{Value, json};

fn validate(value: &Value) -> Document {
    let doc: Document = serde_json::from_value(value.clone()).unwrap();
    doc.validate().unwrap();
    doc
}

#[test]
fn graphic_resize_clamps_scaled_material_and_layout_and_returns_patch() {
    let value = json!({
        "schemaVersion": 42,
        "id": "doc",
        "name": "Graphic scale",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["g"]}],
        "nodes": {
            "g": {
                "id": "g", "kind": "frame", "graphic": true,
                "width": 2000, "height": 2000, "children": ["child"]
            },
            "child": {
                "id": "child", "kind": "frame",
                "width": 2, "height": 2,
                "radii": [10, 20, 30, 40],
                "layout": {
                    "mode": "vertical",
                    "gap": 200, "lineGap": 200,
                    "padding": [200, 200, 200, 200]
                },
                "strokeWeights": [20, 20, 20, 20],
                "strokes": [{
                    "id": "s", "width": 20,
                    "sideWeights": [20, 20, 20, 20],
                    "paint": {"kind": "solid", "color": "#000000"}
                }],
                "effects": [
                    {
                        "id": "e1", "kind": "shadow", "color": "#000000",
                        "radius": 50, "spread": 50, "x": 20, "y": -20
                    },
                    {
                        "id": "e2", "kind": "shadow", "color": "#000000",
                        "radius": 50, "spread": 20000, "x": 1e7, "y": -1e7
                    }
                ],
                "constraints": {
                    "horizontal": "scale", "vertical": "scale",
                    "referenceWidth": 2, "referenceHeight": 2
                }
            }
        }
    });
    validate(&value);
    let patch_json = layout::changes(&value.to_string(), &Fonts::new()).unwrap();
    let patches: Value = serde_json::from_str(&patch_json).unwrap();
    let patch = &patches["child"];
    assert_eq!(patch["strokes"][0]["width"], json!(10000.));
    assert_eq!(
        patch["strokes"][0]["sideWeights"],
        json!([10000., 10000., 10000., 10000.])
    );
    assert_eq!(
        patch["strokeWeights"],
        json!([10000., 10000., 10000., 10000.])
    );
    assert_eq!(patch["effects"][0]["radius"], json!(1000.));
    assert_eq!(patch["effects"][0]["spread"], json!(50000.));
    assert_eq!(patch["effects"][0]["x"], json!(20000.));
    assert_eq!(patch["effects"][0]["y"], json!(-20000.));
    assert_eq!(patch["effects"][1]["radius"], json!(1000.));
    assert_eq!(patch["effects"][1]["spread"], json!(1e7));
    assert_eq!(patch["effects"][1]["x"], json!(1e7));
    assert_eq!(patch["effects"][1]["y"], json!(-1e7));
    assert_eq!(patch["radii"], json!([10000., 20000., 30000., 40000.]));
    assert_eq!(patch["layout"]["gap"], json!(100000.));
    assert_eq!(patch["layout"]["lineGap"], json!(100000.));
    assert_eq!(
        patch["layout"]["padding"],
        json!([100000., 100000., 100000., 100000.])
    );

    let mut doc = validate(&value);
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    doc.validate().unwrap();
    let settled = serde_json::to_string(&doc).unwrap();
    assert_eq!(layout::changes(&settled, &Fonts::new()).unwrap(), "{}");
}

#[test]
fn tiny_vector_network_height_resolves_without_infinity_or_nan() {
    for (height, vertex_y, expected_y) in [(1e-315, 1e-315, 0.01), (1e-6, 2000., 1e7)] {
        let value = json!({
            "schemaVersion": 42,
            "id": "doc",
            "name": "Tiny vector height",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["f"]}],
            "nodes": {
                "f": {
                    "id": "f", "kind": "frame",
                    "width": 200, "height": 100, "children": ["v"],
                    "layout": {"mode": "vertical"}
                },
                "v": {
                    "id": "v", "kind": "vector",
                    "width": 100, "height": height,
                    "network": {
                        "vertices": [
                            {"id": "v0", "x": 0, "y": 0},
                            {"id": "v1", "x": 100, "y": vertex_y}
                        ],
                        "edges": [{"id": "e0", "from": "v0", "to": "v1"}]
                    }
                }
            }
        });
        let mut doc = validate(&value);
        layout::resolve(&mut doc, &Fonts::new()).unwrap();
        doc.validate().unwrap();
        let v = &doc.nodes["v"];
        assert_eq!(v.height, 0.01);
        let network = v.network.as_ref().unwrap();
        assert!(
            network
                .vertices
                .iter()
                .all(|p| p.x.is_finite() && p.y.is_finite())
        );
        assert_eq!(network.vertices[1].x, 100.);
        assert_eq!(network.vertices[1].y, expected_y);
    }
}

#[test]
fn tiny_vector_geometry_height_resolves_without_infinity_or_nan() {
    let value = json!({
        "schemaVersion": 42,
        "id": "doc",
        "name": "Tiny vector geometry height",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["f"]}],
        "nodes": {
            "f": {
                "id": "f", "kind": "frame",
                "width": 200, "height": 100, "children": ["v"],
                "layout": {"mode": "vertical"}
            },
            "v": {
                "id": "v", "kind": "vector",
                "width": 100, "height": 1e-315,
                "vectorGeometry": {
                    "fillRule": "nonzero",
                    "fill": [
                        {"move": [0, 0]},
                        {"line": [100, 1e-315]},
                        {"line": [0, 1e-315]},
                        "close"
                    ]
                }
            }
        }
    });
    let mut doc = validate(&value);
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    doc.validate().unwrap();
    let v = &doc.nodes["v"];
    assert_eq!(v.height, 0.01);
    let geometry = v.vector_geometry.as_ref().unwrap();
    assert!(geometry.validate().is_ok());
    let rendered = serde_json::to_string(geometry).unwrap();
    assert!(!rendered.contains("null"), "{rendered}");
}

#[test]
fn vector_geometry_scale_bounds_overflow_and_ignores_nonfinite_factors() {
    let mut geometry: VectorGeometry = serde_json::from_value(json!({
        "fillRule": "nonzero",
        "fill": [
            {"move": [0, 0]},
            {"line": [2e6, 0]},
            {"line": [2e6, 2e6]},
            "close"
        ]
    }))
    .unwrap();
    geometry.scale(1e3, 1e3);
    geometry.validate().unwrap();
    assert_eq!(
        geometry.fill[1],
        futureox_design_kernel::vector_geometry::Curve::Line([1e7, 0.])
    );
    assert_eq!(
        geometry.fill[2],
        futureox_design_kernel::vector_geometry::Curve::Line([1e7, 1e7])
    );
    let before = geometry.clone();
    geometry.scale(f64::INFINITY, 1.);
    assert_eq!(geometry, before);
}
