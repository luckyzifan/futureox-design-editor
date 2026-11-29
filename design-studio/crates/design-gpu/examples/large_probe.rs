//! Deterministic large-scene draw/pass inventory for the instanced solid
//! batch. Run on a GPU host:
//! `cargo run --release -p futureox-design-gpu --example large_probe -- [counts...]`
//! Every row reports the same public `NativeGpu::render` counters the native
//! render bridge and the tile-cache bench use.
use futureox_design_gpu::{Backends, NativeGpu};
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::{json, Value};
use std::time::Instant;

fn options() -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": "p", "width": 1920, "height": 1080,
        "view": {"x": 0, "y": 0, "zoom": 1}, "transparent": false, "grid": false,
        "rasterProfile": "figmaSubpixel",
    }))
    .unwrap()
}

fn rect_node(i: usize, fractional: bool) -> Value {
    let (ox, oy) = if fractional {
        ([0.25, 0.5, 0.75][i % 3], [0.125, 0.375, 0.625][i % 3])
    } else {
        (0.0, 0.0)
    };
    let x = 8.0 + (i % 90) as f64 * 21.0 + ox;
    let y = 8.0 + (i / 90) as f64 * 19.0 + oy;
    let w = 18.0 + (i % 4) as f64;
    let h = 14.0 + (i % 5) as f64;
    let color = ["#336699", "#cc5533", "#228855", "#665588"][i % 4];
    json!({"id": format!("n{i}"), "kind": "rectangle",
        "transform": [1, 0, 0, 1, x, y], "width": w, "height": h,
        "fills": [{"kind": "solid", "color": color}]})
}

fn ellipse_node(i: usize) -> Value {
    let x = 8.0 + (i % 90) as f64 * 21.0 + [0.125, 0.5, 0.875][i % 3];
    let y = 8.0 + (i / 90) as f64 * 19.0 + [0.25, 0.75][i % 2];
    let color = ["#336699", "#cc5533", "#228855", "#665588"][i % 4];
    json!({"id": format!("n{i}"), "kind": "ellipse",
        "transform": [1, 0, 0, 1, x, y], "width": 18.0 + (i % 4) as f64, "height": 14.0 + (i % 5) as f64,
        "fills": [{"kind": "solid", "color": color}]})
}

fn stroke_node(i: usize, filled: bool) -> Value {
    let x = 8.0 + (i % 90) as f64 * 21.0 + [0.125, 0.625][i % 2];
    let y = 8.0 + (i / 90) as f64 * 19.0 + [0.375, 0.875][i % 2];
    let dy = (i % 3) as f64 * 2.0;
    let mut node = json!({"id": format!("n{i}"), "kind": "vector",
        "transform": [1, 0, 0, 1, x, y], "width": 20.0, "height": 16.0,
        "network": {
            "fillRule": "nonzero",
            "vertices": [
                {"id": "a", "x": 2.0, "y": 2.0},
                {"id": "b", "x": 16.0 + (i % 4) as f64, "y": 3.0 + dy},
                {"id": "c", "x": 12.0 + (i % 3) as f64, "y": 14.0},
                {"id": "d", "x": 3.0, "y": 12.0 - dy}
            ],
            "edges": [
                {"id": "ab", "from": "a", "to": "b"},
                {"id": "bc", "from": "b", "to": "c"},
                {"id": "cd", "from": "c", "to": "d"},
                {"id": "da", "from": "d", "to": "a"}
            ]
        },
        "strokes": [{"paint": {"kind": "solid", "color": "#101010"}, "width": 2.0}]});
    if filled {
        node["fills"] = json!([{"kind": "solid", "color": "#4477aa"}]);
    }
    node
}

fn document(count: usize, class: &str) -> String {
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    for i in 0..count {
        let node = match class {
            "rect-int" => rect_node(i, false),
            "rect-frac" => rect_node(i, true),
            "ellipse" => ellipse_node(i),
            "stroke" => stroke_node(i, false),
            "stroke-fill" => stroke_node(i, true),
            "mixed" => match i % 4 {
                0 => rect_node(i, false),
                1 => rect_node(i, true),
                2 => ellipse_node(i),
                _ => stroke_node(i, false),
            },
            _ => panic!("unknown class {class}"),
        };
        let id = node["id"].as_str().unwrap().to_owned();
        nodes.insert(id.clone(), node);
        roots.push(Value::String(id));
    }
    json!({
        "schemaVersion": 2, "id": "probe", "name": "probe",
        "nodes": nodes,
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": roots}],
    })
    .to_string()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let counts: Vec<usize> = if args.iter().filter(|a| a.parse::<usize>().is_ok()).count() > 0 {
        args.iter().filter_map(|a| a.parse().ok()).collect()
    } else {
        vec![500, 1500, 3000, 20000]
    };
    let classes = [
        "rect-int",
        "rect-frac",
        "ellipse",
        "stroke",
        "stroke-fill",
        "mixed",
    ];
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let mut gpu = runtime
        .block_on(NativeGpu::new(Backends::PRIMARY))
        .expect("native GPU adapter");
    println!("adapter: {:?}", gpu.description());
    let opts = options();
    for class in classes {
        for &count in &counts {
            let doc = document(count, class);
            let mut engine = Engine::new();
            let load = Instant::now();
            if let Err(e) = engine.load_document(&doc) {
                println!("{class} n={count}: LOAD REJECTED {e}");
                continue;
            }
            let compile = Instant::now();
            let scene = match engine.compile_gpu(&opts) {
                Ok(scene) => scene,
                Err(e) => {
                    println!("{class} n={count}: COMPILE REJECTED {e}");
                    continue;
                }
            };
            let compile_ms = compile.elapsed().as_secs_f64() * 1000.;
            let started = Instant::now();
            gpu.set_instanced_area_batch(false);
            let old = gpu.render(&scene);
            gpu.set_instanced_area_batch(true);
            let batched = gpu.render(&scene);
            let ms = started.elapsed().as_secs_f64() * 1000.;
            match (old, batched) {
                (Ok(old), Ok(batched)) => {
                    let differ = old
                        .rgba
                        .chunks_exact(4)
                        .zip(batched.rgba.chunks_exact(4))
                        .filter(|(a, b)| a != b)
                        .count();
                    println!(
                        "{class} n={count}: draws old={} batched={} differ_px={} passes={} submissions={} render_ms={ms:.1} compile_ms={compile_ms:.1} load_ms={:.1}",
                        old.draw_calls,
                        batched.draw_calls,
                        differ,
                        gpu.last_render_passes(),
                        batched.submissions,
                        load.elapsed().as_secs_f64() * 1000. - compile_ms - ms,
                    );
                }
                (Err(e), _) | (_, Err(e)) => {
                    println!("{class} n={count}: RENDER REJECTED {e}")
                }
            }
        }
    }
}