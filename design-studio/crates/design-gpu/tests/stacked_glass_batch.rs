//! Stacked glass optical-prefix parity across instanced solid batching.
//! Requires a real GPU host: `cargo test --release --features hardware-tests
//! --test stacked_glass_batch`.
#![cfg(feature = "hardware-tests")]

use futureox_design_gpu::{Backends, NativeGpu};
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::{Value, json};

fn options(width: u32, height: u32) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": "p", "width": width, "height": height, "transparent": true,
        "rasterProfile": "figma", "view": {"x": 0, "y": 0, "zoom": 1}
    }))
    .unwrap()
}

#[tokio::test]
async fn stacked_glass_optical_prefix_is_a_solid_batch_barrier() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let opts = options(80, 60);
    let glass = json!({"kind":"glass","color":"#000000","radius":1.5,"glass":{
        "depth":4.,"refraction":0.65,"dispersion":0.45,"lightAngle":38.,"lightIntensity":0.7}});
    let child = |id: &str, size: f64, x: f64, y: f64, fills: Value| {
        json!({"id":id,"kind":"rectangle","width":size,"height":size,
            "transform":[1,0,0,1,x,y],"radii":[4,4,4,4],"fills":fills,"effects":[glass.clone()]})
    };
    for (name, g1_fills) in [
        ("painted", json!([{"kind":"solid","color":"#ff2018"}])),
        ("noop", json!([])),
    ] {
        let nodes = json!({
            "bg": {"id":"bg","kind":"rectangle","width":80,"height":60,
                "fills":[{"kind":"linear","color":"#ffffff","angle":27.,
                    "stops":[{"offset":0.,"color":"#e63946"},{"offset":0.5,"color":"#457b9d"},
                        {"offset":1.,"color":"#f4a261"}]}]},
            "g0": child("g0", 48., 4.25, 5.5, json!([{"kind":"solid","color":"#c92360","opacity":0.3}])),
            "g1": child("g1", 32., 18.25, 18.5, g1_fills),
            "g2": child("g2", 32., 18.25, 18.5, json!([{"kind":"solid","color":"#20ff18"}])),
            "g3": child("g3", 32., 18.25, 18.5, json!([{"kind":"solid","color":"#1820ff","opacity":0.4}]))
        });
        let document = json!({
            "schemaVersion": 5, "id": "d", "name": "stacked glass batch",
            "pages": [{"id": "p", "name": "p",
                "children": ["bg", "g0", "g1", "g2", "g3"], "background": "#ffffff"}],
            "nodes": nodes
        });
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        let scene = engine.compile_gpu(&opts).unwrap();
        for (lower, next) in [("g0", "g1"), ("g1", "g2"), ("g2", "g3")] {
            assert_eq!(
                scene.nodes[lower].optical_prefix_next.as_deref(),
                Some(next),
                "{name}: {lower} must lead the optical prefix to {next}"
            );
        }
        assert!(
            scene.nodes["g1"].effects.is_empty(),
            "{name}: g1 is concealed"
        );
        assert!(
            scene.nodes["g2"].effects.is_empty(),
            "{name}: g2 is concealed"
        );
        let cpu = engine.render(&opts).unwrap();
        gpu.set_instanced_area_batch(false);
        let old = gpu.render(&scene).unwrap().rgba;
        gpu.set_instanced_area_batch(true);
        let batched = gpu.render(&scene).unwrap().rgba;
        assert_eq!(old, batched, "{name}: batching changed stacked glass bytes");
        assert_eq!(
            cpu, batched,
            "{name}: batched GPU differs from CPU reference"
        );
    }
}
