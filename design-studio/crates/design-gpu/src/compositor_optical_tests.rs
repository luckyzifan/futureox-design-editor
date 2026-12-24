use super::*;
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::{Value, json};

fn compile_document(document: Value) -> GpuScene {
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": "p", "width": 240, "height": 160, "transparent": true,
        "rasterProfile": "figma", "view": {"x": 0, "y": 0, "zoom": 1}
    }))
    .unwrap();
    let mut engine = Engine::new();
    engine.load_document(&document.to_string()).unwrap();
    engine.compile_gpu(&options).unwrap()
}

fn compile(children: Value, nodes: Value) -> GpuScene {
    compile_document(json!({
        "schemaVersion": 1, "id": "d", "name": "optical batch admission",
        "pages": [{"id": "p", "name": "p", "children": children, "background": "#ffffff"}],
        "nodes": nodes
    }))
}

fn solid(id: &str, x: f64, y: f64, w: f64, h: f64) -> Value {
    json!({"id":id,"kind":"rectangle","transform":[1,0,0,1,x,y],"width":w,"height":h,
        "fills":[{"kind":"solid","color":"#336699"}]})
}

#[test]
fn optical_prefix_next_is_a_solid_batch_barrier() {
    let scene = compile(json!(["a"]), json!({"a": solid("a", 10., 12., 40., 24.)}));
    let mut node = scene.nodes["a"].clone();
    assert!(batchable(&scene, &node));
    node.optical_prefix_next = Some("front".into());
    assert!(!batchable(&scene, &node));
    let mut out = Vec::new();
    assert!(!leaf_instances(&scene, &node, true, &mut out).unwrap());
    assert!(out.is_empty());
}

#[test]
fn compiled_stacked_glass_chain_is_excluded_from_solid_batch() {
    let glass = json!({"kind":"glass","color":"#000000","radius":1.5,"glass":{
        "depth":4.,"refraction":0.65,"dispersion":0.45,"lightAngle":38.,"lightIntensity":0.7}});
    let child = |id: &str, size: f64, x: f64, y: f64, fill: bool| {
        let fills = if fill {
            json!([{"kind":"solid","color":"#336699"}])
        } else {
            json!([])
        };
        json!({"id":id,"kind":"rectangle","width":size,"height":size,
            "transform":[1,0,0,1,x,y],"radii":[4,4,4,4],"fills":fills,"effects":[glass.clone()]})
    };
    let scene = compile_document(json!({
        "schemaVersion": 5, "id": "d", "name": "stacked glass batch admission",
        "pages": [{"id": "p", "name": "p",
            "children": ["g0", "g1", "g2", "g3"], "background": "#ffffff"}],
        "nodes": {
            "g0": child("g0", 48., 4.25, 5.5, true),
            "g1": child("g1", 32., 18.25, 18.5, true),
            "g2": child("g2", 32., 18.25, 18.5, true),
            "g3": child("g3", 32., 18.25, 18.5, false)
        }
    }));
    for (lower, next) in [("g0", "g1"), ("g1", "g2"), ("g2", "g3")] {
        assert_eq!(
            scene.nodes[lower].optical_prefix_next.as_deref(),
            Some(next)
        );
    }
    for id in ["g0", "g1", "g2", "g3"] {
        assert!(!batchable(&scene, &scene.nodes[id]), "{id} must not batch");
        let mut out = Vec::new();
        assert!(
            !leaf_instances(&scene, &scene.nodes[id], true, &mut out).unwrap(),
            "{id}"
        );
        assert!(out.is_empty());
    }
}

#[test]
fn stroke_only_optical_prefix_next_is_a_solid_batch_barrier() {
    let stroke_only = json!({"id":"s","kind":"vector","width":40,"height":24,
        "transform":[1,0,0,1,10,12],
        "network":{
            "fillRule":"nonzero",
            "vertices":[{"id":"p","x":2,"y":2},{"id":"q","x":30,"y":4},{"id":"r","x":20,"y":20}],
            "edges":[{"id":"pq","from":"p","to":"q"},{"id":"qr","from":"q","to":"r"},{"id":"rp","from":"r","to":"p"}]
        },
        "strokes":[{"paint":{"kind":"solid","color":"#204060"},"width":3.}]});
    let scene = compile(json!(["s"]), json!({"s": stroke_only}));
    let mut node = scene.nodes["s"].clone();
    assert!(batchable(&scene, &node));
    node.optical_prefix_next = Some("front".into());
    let mut out = Vec::new();
    assert!(!leaf_instances(&scene, &node, true, &mut out).unwrap());
    assert!(out.is_empty());
}
