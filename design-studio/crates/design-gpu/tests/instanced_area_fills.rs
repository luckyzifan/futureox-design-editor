//! Draw-count and byte-parity evidence for the instanced solid batch.
//! Requires a real GPU host: `cargo test --release --features hardware-tests
//! --test instanced_area_fills`.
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
fn document(nodes: Value, roots: Value) -> String {
    json!({
        "schemaVersion": 1, "id": "d", "name": "instanced area fills",
        "pages": [{"id": "p", "name": "p", "children": roots, "background": "#ffffff"}],
        "nodes": nodes
    })
    .to_string()
}
fn solid(id: &str, x: f64, y: f64, w: f64, h: f64, color: &str) -> Value {
    json!({"id":id,"kind":"rectangle","transform":[1,0,0,1,x,y],"width":w,"height":h,
        "fills":[{"kind":"solid","color":color}]})
}
/// 500 whole-device-pixel solid leaves: the shape a design canvas spends its
/// draw budget on.
fn grid(count: usize) -> (Value, Value) {
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    for i in 0..count {
        let x = 4. + (i % 25) as f64 * 38.;
        let y = 4. + (i / 25) as f64 * 38.;
        let color = ["#336699", "#cc5533", "#228855", "#665588"][i % 4];
        let id = format!("r{i}");
        nodes.insert(id.clone(), solid(&id, x, y, 30., 22., color));
        roots.push(Value::String(id));
    }
    (Value::Object(nodes), Value::Array(roots))
}
fn render(gpu: &mut NativeGpu, document: &str, options: &RenderOptions) -> (Vec<u8>, usize) {
    let mut engine = Engine::new();
    engine.load_document(document).unwrap();
    let scene = engine.compile_gpu(options).unwrap();
    let cpu = engine.render(options).unwrap();
    let native = gpu.render(&scene).unwrap();
    let different = cpu
        .chunks_exact(4)
        .zip(native.rgba.chunks_exact(4))
        .filter(|(a, b)| a != b)
        .count();
    assert_eq!(native.rgba.len(), cpu.len());
    assert_eq!(different, 0, "native/CPU differ on {different} pixels");
    (native.rgba, native.draw_calls)
}

#[tokio::test]
async fn whole_pixel_rectangles_batch_into_few_draws_with_identical_bytes() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let opts = options(1000, 800);
    let (nodes, roots) = grid(500);
    let (_, draw_calls) = render(&mut gpu, &document(nodes, roots), &opts);
    println!("500 solid rects: {draw_calls} draw calls");
    assert!(draw_calls < 100, "500 leaves still cost {draw_calls} draws");
}

#[tokio::test]
async fn one_mrt_pass_replaces_the_four_plane_passes() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let opts = options(1000, 800);
    // One MRT plane seed, one instanced MRT batch, the mode-36 coherent
    // resolve and the presentation copy. The four per-plane passes this
    // replaces need 4 + 4 + 1 + 1 = 10, independent of batch entries.
    for count in [8, 500] {
        let (nodes, roots) = grid(count);
        render(&mut gpu, &document(nodes, roots), &opts);
        let passes = gpu.last_render_passes();
        println!("{count} batched rects: {passes} render passes");
        assert_eq!(passes, 4, "{count} leaves must cost one MRT batch pass");
    }
}

#[tokio::test]
async fn mixed_leaf_kinds_stay_byte_identical() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let opts = options(320, 260);
    let (sin, cos) = 0.4_f64.sin_cos();
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    let mut push = |id: &str, node: Value| {
        nodes.insert(id.to_owned(), node);
        roots.push(Value::String(id.to_owned()));
    };
    push("plain", solid("plain", 8., 8., 40., 30., "#336699"));
    push("plain2", solid("plain2", 60., 8., 40., 30., "#cc5533"));
    push("fractional", solid("fractional", 108.5, 8.25, 40., 30., "#228855"));
    let mut rounded = solid("rounded", 8., 48., 40., 30., "#665588");
    rounded["radii"] = json!([8, 8, 8, 8]);
    push("rounded", rounded);
    let mut rotated = solid("rotated", 60., 48., 40., 30., "#996633");
    rotated["transform"] = json!([cos, sin, -sin, cos, 60., 48.]);
    push("rotated", rotated);
    let mut translucent = solid("translucent", 108., 48., 40., 30., "#333333");
    translucent["fills"] = json!([{"kind":"solid","color":"#333333","opacity":0.45}]);
    push("translucent", translucent);
    let mut stroked = solid("stroked", 8., 88., 40., 30., "#336699");
    stroked["strokes"] =
        json!([{"paint": {"kind": "solid", "color": "#101010"}, "width": 3.}]);
    push("stroked", stroked);
    let mut shadowed = solid("shadowed", 60., 88., 40., 30., "#cc5533");
    shadowed["effects"] = json!([{"kind":"shadow","radius":6.,"color":"#000000"}]);
    push("shadowed", shadowed);
    let mut faded = solid("faded", 108., 88., 40., 30., "#228855");
    faded["opacity"] = json!(0.5);
    push("faded", faded);
    // Eight whole-pixel leaves inside a clipping frame take the instanced path.
    let frame = json!({"id":"frame","kind":"frame","clip":true,
        "transform":[1,0,0,1,8,128],"width":280,"height":90,
        "fills":[{"kind":"solid","color":"#ffffff"}]});
    push("frame", frame);
    for i in 0..8 {
        let id = format!("clipped{i}");
        push(&id, solid(&id, 12. + i as f64 * 34., 136., 30., 60., "#4499cc"));
    }
    let (_, draw_calls) = render(&mut gpu, &document(nodes.into(), roots.into()), &opts);
    println!("mixed leaves: {draw_calls} draw calls");
}

#[tokio::test]
async fn fractional_rectangles_batch_through_the_exact_sampled_program() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let opts = options(280, 120);
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    for i in 0..10 {
        let id = format!("f{i}");
        let x = 4. + i as f64 * 26.5;
        nodes.insert(id.clone(), solid(&id, x, 20.25, 24., 60., "#336699"));
        roots.push(Value::String(id));
    }
    // The sampled interval program classifies each coherent sample exactly;
    // CPU parity is asserted inside `render`, so the batch is byte-identical.
    let (_, draw_calls) = render(&mut gpu, &document(nodes.into(), roots.into()), &opts);
    println!("10 fractional rects: {draw_calls} draw calls");
    assert!(draw_calls < 30, "fractional leaves should batch, got {draw_calls}");
}

/// A leaf grid mixing every shape class the instanced batch admits: sampled
/// fractional rectangles, ellipses, single centre strokes (translucent), and
/// fill plus one fully opaque stroke.
fn mixed_grid(count: usize) -> (Value, Value) {
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    let mut push = |id: String, node: Value| {
        nodes.insert(id.clone(), node);
        roots.push(Value::String(id));
    };
    for i in 0..count {
        let x = 4. + (i % 25) as f64 * 38. + [0.25, 0.5, 0.75][i % 3];
        let y = 4. + (i / 25) as f64 * 38. + [0.125, 0.625][i % 2];
        let id = format!("n{i}");
        // The final eight leaves are translucent stroke-only shapes: their
        // partial coherent coverage keeps the historical mask multiply, so
        // they double as the non-batchable negative controls. Everything
        // before them is one uninterrupted run of exact batch classes.
        let node = if i + 8 >= count {
            json!({"id":id,"kind":"vector","transform":[1,0,0,1,x,y],
                "width":30.,"height":22.,
                "network":{"fillRule":"nonzero",
                    "vertices":[{"id":"a","x":2,"y":2},{"id":"b","x":26,"y":4},{"id":"c","x":14,"y":20}],
                    "edges":[{"id":"ab","from":"a","to":"b"},{"id":"bc","from":"b","to":"c"},{"id":"ca","from":"c","to":"a"}]},
                "strokes":[{"paint":{"kind":"solid","color":"#228855","opacity":0.5},"width":3.}]})
        } else {
            match i % 3 {
                0 => solid(&id, x, y, 30., 22., "#336699"),
                1 => json!({"id":id,"kind":"ellipse","transform":[1,0,0,1,x,y],
                    "width":30.,"height":22.,
                    "fills":[{"kind":"solid","color":"#cc5533"}]}),
                _ => {
                    let mut node = solid(&id, x, y, 30., 22., "#665588");
                    node["strokes"] =
                        json!([{"paint":{"kind":"solid","color":"#101010"},"width":2.}]);
                    node
                }
            }
        };
        push(id, node);
    }
    (Value::Object(nodes), Value::Array(roots))
}

#[tokio::test]
async fn mixed_shape_classes_batch_with_identical_bytes_and_old_draws_off() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let opts = options(1000, 800);
    let (nodes, roots) = mixed_grid(120);
    let doc = document(nodes, roots);
    let mut engine = Engine::new();
    engine.load_document(&doc).unwrap();
    let scene = engine.compile_gpu(&opts).unwrap();
    let cpu = engine.render(&opts).unwrap();

    // Negative control: the historical batch admits whole-pixel rectangles
    // only, so the same scene keeps the per-leaf mask and paint draws. The
    // byte gate is new-vs-old on the same device; CPU bytes are reported for
    // attribution, not gated (this grid includes translucent strokes whose
    // GPU/CPU edge kernels already diverge on the historical path).
    gpu.set_instanced_area_batch(false);
    let old = gpu.render(&scene).unwrap();
    gpu.set_instanced_area_batch(true);
    let batched = gpu.render(&scene).unwrap();
    let cpu_diff = |rgba: &[u8]| {
        rgba.chunks_exact(4)
            .zip(cpu.chunks_exact(4))
            .filter(|(a, b)| a != b)
            .count()
    };
    println!(
        "120 mixed leaves: batched={} draws (cpu {}/800000 differ), old={} draws (cpu {}/800000 differ)",
        batched.draw_calls,
        cpu_diff(&batched.rgba),
        old.draw_calls,
        cpu_diff(&old.rgba),
    );
    assert_eq!(old.rgba, batched.rgba, "batched bytes must equal the old path");
    assert!(
        batched.draw_calls * 8 < old.draw_calls,
        "batch should cut draws sharply: {} vs {}",
        batched.draw_calls,
        old.draw_calls
    );
    // Eight translucent strokes keep their historical draws; the remaining
    // 112 leaves are one instanced MRT batch plus the seed/resolve passes.
    assert!(batched.draw_calls < 250, "got {} draws", batched.draw_calls);
}

#[tokio::test]
async fn clipped_fractional_rectangles_batch_with_identical_bytes() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let opts = options(400, 300);
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    for i in 0..8 {
        let id = format!("c{i}");
        // One leaf crosses the clip edge so the unrounded mask alpha multiply
        // is exercised on partially covered pixels.
        let x = 16. + i as f64 * 24.5;
        nodes.insert(id.clone(), solid(&id, x, 20.25, 30., 40., "#336699"));
        children.push(Value::String(id));
    }
    nodes.insert(
        "frame".into(),
        json!({"id":"frame","kind":"frame","clip":true,"transform":[1,0,0,1,10,10],
            "width":220.,"height":120.,"fills":[],"children":children}),
    );
    let doc = document(nodes.into(), json!(["frame"]));
    let mut engine = Engine::new();
    engine.load_document(&doc).unwrap();
    let scene = engine.compile_gpu(&opts).unwrap();
    gpu.set_instanced_area_batch(false);
    let old = gpu.render(&scene).unwrap();
    gpu.set_instanced_area_batch(true);
    let batched = gpu.render(&scene).unwrap();
    let differ = old
        .rgba
        .chunks_exact(4)
        .zip(batched.rgba.chunks_exact(4))
        .filter(|(a, b)| a != b)
        .count();
    println!(
        "8 clipped fractional leaves: batched={} draws, old={} draws, differ_px={differ}",
        batched.draw_calls, old.draw_calls,
    );
    assert_eq!(differ, 0, "clipped batch differs on {differ} pixels");
    assert!(batched.draw_calls < old.draw_calls);
}

/// The layer-assembly classes the fused coherent-plane programs replace: an
/// in-place clipped frame fill, a plain group, a translucent group (mode 29),
/// a multiply group (mode 3), a pass-through group (mode 0 copy + mode 28),
/// general-paint leaves (mode 2), a group that carries its own constant fill
/// (mode 35 inside the layer path), a masked group (content clear + mode-3
/// combine through the mask) and an empty group (no-op cull).
fn fused_layer_scene() -> (Value, Value) {
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    let mut push = |id: &str, node: Value, root: bool| {
        nodes.insert(id.to_owned(), node);
        if root {
            roots.push(Value::String(id.to_owned()));
        }
    };
    let mut frame_children = Vec::new();
    for i in 0..3 {
        let id = format!("f{i}");
        push(
            &id,
            solid(&id, 14. + i as f64 * 44., 14.25, 34., 26., "#336699"),
            false,
        );
        frame_children.push(Value::String(id));
    }
    push(
        "frame",
        json!({"id":"frame","kind":"frame","clip":true,"transform":[1,0,0,1,6,6],
            "width":180.,"height":110.,
            "fills":[{"kind":"solid","color":"#ffffff","opacity":0.6}],
            "children":frame_children}),
        true,
    );
    let group = |name: &str, y: f64, opacity: f64, blend: &str, children: Vec<Value>| {
        json!({"id":name,"kind":"group","transform":[1,0,0,1,6,y],"width":200.,"height":90.,
            "opacity":opacity,"blend":blend,"children":children})
    };
    let mut plain_children = Vec::new();
    for i in 0..2 {
        let id = format!("p{i}");
        let mut node = solid(&id, 12. + i as f64 * 46.5, 140.25, 36., 28., "#cc5533");
        if i == 1 {
            node["radii"] = json!([6, 6, 6, 6]);
        }
        push(&id, node, false);
        plain_children.push(Value::String(id));
    }
    push(
        "plain",
        group("plain", 128., 1., "normal", plain_children),
        true,
    );
    let mut faded_children = Vec::new();
    for i in 0..2 {
        let id = format!("t{i}");
        push(
            &id,
            solid(&id, 12. + i as f64 * 40., 236.5, 32., 24., "#228855"),
            false,
        );
        faded_children.push(Value::String(id));
    }
    push(
        "faded",
        group("faded", 220., 0.5, "normal", faded_children),
        true,
    );
    let mut multiply_children = Vec::new();
    for i in 0..2 {
        let id = format!("m{i}");
        push(
            &id,
            solid(&id, 12. + i as f64 * 40., 324.5, 32., 24., "#665588"),
            false,
        );
        multiply_children.push(Value::String(id));
    }
    push(
        "multiply",
        group("multiply", 306., 1., "multiply", multiply_children),
        true,
    );
    let mut pass_children = Vec::new();
    for i in 0..2 {
        let id = format!("q{i}");
        push(
            &id,
            solid(&id, 12. + i as f64 * 40., 416.5, 32., 24., "#996633"),
            false,
        );
        pass_children.push(Value::String(id));
    }
    push(
        "pass",
        group("pass", 398., 1., "pass-through", pass_children),
        true,
    );
    // General-paint leaves: a translucent solid and a linear gradient keep the
    // per-plane mask and paint draws and exercise the fused merge behind them.
    let mut translucent = solid("translucent", 210., 140., 44., 30., "#333333");
    translucent["fills"] = json!([{"kind":"solid","color":"#333333","opacity":0.45}]);
    push("translucent", translucent, true);
    let mut gradient = solid("gradient", 210., 236., 44., 30., "#4455dd");
    gradient["fills"] = json!([{"kind":"linear","color":"#4455dd","angle":0.,
        "stops":[{"offset":0.,"color":"#4455dd"},{"offset":1.,"color":"#dd7744"}]}]);
    push("gradient", gradient, true);
    // A leaf that paints nothing at all: the empty group must cost no pass.
    push(
        "empty",
        json!({"id":"empty","kind":"group","transform":[1,0,0,1,210,320],
            "width":44.,"height":30.,"children":[]}),
        true,
    );
    // A group with a constant fill and one child: the fill goes through the
    // fused mode-35 MRT inside the layer path (not the in-place frame branch),
    // then through the fused merge. A masked group: its content clear plus the
    // mode-3 combine read the drawn mask targets. Only the groups are roots;
    // the mask node is never painted standalone.
    push(
        "maskedmask",
        {
            // Narrower than the child: the combine reads both covered and
            // uncovered mask bytes over the content.
            let mut mask = solid("maskedmask", 214., 284., 40., 40., "#ffffff");
            mask["mask"] = json!(true);
            mask
        },
        false,
    );
    push(
        "maskedchild",
        solid("maskedchild", 218., 288., 50., 28., "#227799"),
        false,
    );
    push(
        "masked",
        json!({"id":"masked","kind":"group","transform":[1,0,0,1,210,280],
            "width":100.,"height":60.,"children":["maskedmask","maskedchild"]}),
        true,
    );
    push(
        "filledchild",
        solid("filledchild", 220., 360., 40., 20., "#227755"),
        false,
    );
    push(
        "filled",
        json!({"id":"filled","kind":"group","transform":[1,0,0,1,210,350],
            "width":100.,"height":60.,
            "fills":[{"kind":"solid","color":"#774411","opacity":0.8}],
            "children":["filledchild"]}),
        true,
    );
    (Value::Object(nodes), Value::Array(roots))
}

fn differ(a: &[u8], b: &[u8]) -> usize {
    assert_eq!(a.len(), b.len());
    a.chunks_exact(4)
        .zip(b.chunks_exact(4))
        .filter(|(a, b)| a != b)
        .count()
}

#[tokio::test]
async fn fused_plane_programs_match_the_per_plane_bytes() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let opts = options(320, 480);
    let (nodes, roots) = fused_layer_scene();
    let mut engine = Engine::new();
    engine
        .load_document(&document(nodes, roots))
        .unwrap();
    let scene = engine.compile_gpu(&opts).unwrap();

    gpu.set_plane_fusion(false);
    let old = gpu.render(&scene).unwrap();
    let old_passes = gpu.last_render_passes();
    gpu.set_plane_fusion(true);
    let fused = gpu.render(&scene).unwrap();
    let fused_passes = gpu.last_render_passes();

    let changed = differ(&old.rgba, &fused.rgba);
    println!(
        "fused layers: old draws={} passes={old_passes}; fused draws={} passes={fused_passes}; differ_px={changed}",
        old.draw_calls, fused.draw_calls,
    );
    assert_eq!(changed, 0, "fused plane programs differ on {changed} pixels");
    assert!(
        fused_passes < old_passes,
        "fusion must cut passes: {} vs {old_passes}",
        fused_passes
    );
    assert!(
        fused.draw_calls < old.draw_calls,
        "fusion must cut draws: {} vs {}",
        fused.draw_calls, old.draw_calls
    );
    // Secondary evidence only: wall time on a shared, heavily loaded host is
    // not a stable gate, so report five fused samples and their median.
    let mut samples = Vec::new();
    for _ in 0..5 {
        samples.push(gpu.render(&scene).unwrap().render_ms);
    }
    samples.sort_by(f64::total_cmp);
    println!(
        "fused layers render_ms samples={samples:?} p50={:.2} (host load dependent)",
        samples[2]
    );
}

#[tokio::test]
async fn empty_leaf_costs_no_passes() {
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.unwrap();
    let opts = options(200, 160);
    let build = |with_empties: bool| {
        let mut nodes = serde_json::Map::new();
        let mut roots = Vec::new();
        nodes.insert("a".into(), solid("a", 8., 8., 60., 40., "#336699"));
        roots.push(json!("a"));
        if with_empties {
            for i in 0..4 {
                let id = format!("empty{i}");
                // Only an invisible fill: the node survives compilation but
                // paints nothing, so the historical path still pays its eight
                // plane passes and the exact skip must drop them.
                nodes.insert(
                    id.clone(),
                    json!({"id":id,"kind":"rectangle","transform":[1,0,0,1,8,60],
                        "width":60.,"height":40.,
                        "fills":[{"kind":"solid","color":"#336699","visible":false}]}),
                );
                roots.push(json!(id));
            }
        }
        nodes.insert("b".into(), solid("b", 80., 60., 60., 40., "#cc5533"));
        roots.push(json!("b"));
        document(nodes.into(), roots.into())
    };
    let render_doc = |gpu: &mut NativeGpu, doc: &str| {
        let mut engine = Engine::new();
        engine.load_document(doc).unwrap();
        let scene = engine.compile_gpu(&opts).unwrap();
        (
            gpu.render(&scene).unwrap(),
            gpu.last_render_passes(),
            scene.nodes.len(),
        )
    };
    // Negative control: with fusion off the invisible-fill leaves keep their
    // eight plane passes, which proves the scene really carries them into the
    // compositor.
    gpu.set_plane_fusion(false);
    let (old_with, old_with_passes, old_nodes) = render_doc(&mut gpu, &build(true));
    let (old_without, old_without_passes, without_nodes) = render_doc(&mut gpu, &build(false));
    assert!(
        old_nodes > without_nodes,
        "invisible-fill leaves must survive compilation ({old_nodes} vs {without_nodes} nodes)"
    );
    assert!(
        old_with_passes > old_without_passes,
        "the no-op leaves must cost passes on the old path ({} vs {old_without_passes})",
        old_with_passes
    );
    // With fusion on the exact no-op skip must make the groups invisible: the
    // scene with them renders the same bytes at the same pass and draw counts.
    gpu.set_plane_fusion(true);
    let (with, with_passes, _) = render_doc(&mut gpu, &build(true));
    let (without, without_passes, _) = render_doc(&mut gpu, &build(false));
    println!(
        "empty groups: old passes={old_with_passes}; fused with/without passes={with_passes}/{without_passes}; draws={}/{}",
        with.draw_calls, without.draw_calls,
    );
    assert_eq!(differ(&with.rgba, &without.rgba), 0, "empty leaves changed bytes");
    assert_eq!(differ(&old_with.rgba, &old_without.rgba), 0, "old path bytes");
    assert_eq!(
        with_passes, without_passes,
        "a no-op group must cost no pass once fused"
    );
    assert_eq!(
        with.draw_calls, without.draw_calls,
        "a no-op group must cost no draw once fused"
    );
}
