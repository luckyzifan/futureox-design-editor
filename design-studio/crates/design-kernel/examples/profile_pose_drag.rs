//! Measure drag prepare when only the moved subtree is flattened.
//!
//! CPU `Engine::render` and `compile_gpu` on this machine. Hardware WebGPU,
//! Metal, Electron, and SwiftShader are NOT_RUN. Set FUTUREOX_POSE_GEOMETRY=0
//! or FUTUREOX_LINE_BASIS=0 to time the previous full-page flatten.

use futureox_design_kernel::{
    Engine, drag_profile, interop, math::Transform, renderer::RenderOptions, scene::{Document, Node},
};
use serde_json::{Value, json};
use std::{collections::BTreeSet, env, time::Instant};

fn quantiles(mut samples: Vec<f64>) -> Value {
    if samples.is_empty() {
        return json!(null);
    }
    samples.sort_by(f64::total_cmp);
    let at = |q: usize| samples[(samples.len() * q / 100).min(samples.len() - 1)];
    json!({"n": samples.len(), "min": samples[0], "p50": at(50), "max": samples[samples.len() - 1]})
}

fn substitute_fonts(doc: &mut Document) -> usize {
    let known: BTreeSet<String> = doc.fonts.keys().cloned().collect();
    let present = |id: &str| id == "default" || known.contains(id);
    let mut replaced = 0usize;
    for node in doc.nodes.values_mut() {
        if let Some(style) = node.text_style.as_mut() {
            if !present(&style.font_id) {
                style.font_id = "default".into();
                replaced += 1;
            }
            let before = style.fallbacks.len();
            style.fallbacks.retain(|id| present(id));
            replaced += before - style.fallbacks.len();
        }
        for run in &mut node.text_runs {
            if run.font_id.as_deref().is_some_and(|id| !present(id)) {
                run.font_id = Some("default".into());
                replaced += 1;
            }
        }
    }
    replaced
}

fn options(doc: &Document, width: u32, height: u32) -> RenderOptions {
    let board = doc.pages[0].children.first().and_then(|id| doc.nodes.get(id));
    let (x, y) = board.map(|node| (-node.transform.0[4], -node.transform.0[5])).unwrap_or((0., 0.));
    serde_json::from_value(json!({
        "pageId": doc.pages[0].id,
        "width": width,
        "height": height,
        "view": {"x": x, "y": y, "zoom": 1.0},
        "transparent": false,
        "grid": false,
        "rasterProfile": "analytic"
    })).expect("options")
}

fn translate(node: &Node, dx: f64, dy: f64) -> Transform {
    let mut next = node.transform;
    next.0[4] += dx;
    next.0[5] += dy;
    next
}

struct Drag {
    retained: bool,
    render_ms: Vec<f64>,
    compile_ms: Vec<f64>,
    stages: Value,
    pixels_match: bool,
    packet_match: bool,
}

fn drag(doc: &Document, id: &str, frames: usize, width: u32, height: u32, check: bool) -> Result<Drag, String> {
    let mut engine = Engine::new();
    let font = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"))
        .map_err(|error| error.to_string())?;
    engine.load_font(&font).map_err(|error| error.to_string())?;
    let json = serde_json::to_string(doc).map_err(|error| error.to_string())?;
    if let Err(error) = engine.load_document(&json) {
        let sample: Vec<String> = doc.nodes.values().filter(|node| {
            [node.width, node.height, node.font_size].iter().any(|value| !value.is_finite() || *value <= 0. || *value > 1e7)
                || node.transform.0.iter().any(|value| !value.is_finite() || value.abs() > 1e7)
                || !node.opacity.is_finite() || node.opacity < 0. || node.opacity > 1.
                || node.fills.len() > 16 || node.strokes.len() > 16 || node.effects.len() > 16
        }).take(8).map(|node| format!("{} {} w={} h={} font={} opacity={} fills={} strokes={} effects={} transform={:?}", node.id, node.kind, node.width, node.height, node.font_size, node.opacity, node.fills.len(), node.strokes.len(), node.effects.len(), node.transform.0)).collect();
        return Err(format!("{error}: {sample:?}"));
    }
    engine.load_font(&font).map_err(|error| error.to_string())?;
    let options = options(doc, width, height);
    engine.render(&options).map_err(|error| error.to_string())?;
    let _ = engine.compile_gpu(&options);
    drag_profile::reset();
    drag_profile::set_enabled(true);
    let mut render_ms = Vec::new();
    let mut compile_ms = Vec::new();
    let mut retained = true;
    let origin = doc.nodes[id].transform;
    for step in 1..=frames {
        let mut transforms = std::collections::BTreeMap::new();
        transforms.insert(id.to_owned(), Transform([
            origin.0[0], origin.0[1], origin.0[2], origin.0[3],
            origin.0[4] + step as f64 * 3.5,
            origin.0[5] + step as f64 * 1.25,
        ]));
        let pose = engine.apply_interaction_transforms(&transforms).map_err(|error| error.to_string())?;
        retained &= pose;
        if !pose {
            let mut node = doc.nodes[id].clone();
            node.transform = transforms[id];
            let patch = futureox_design_kernel::editing::DocumentPatch {
                nodes: [(id.to_owned(), Some(node))].into(),
                fields: Default::default(),
            };
            engine.apply_document_patch_with_damage(&patch).map_err(|error| error.to_string())?;
        }
        let started = Instant::now();
        let _ = engine.render(&options).map_err(|error| error.to_string())?;
        render_ms.push(started.elapsed().as_secs_f64() * 1000.);
        let started = Instant::now();
        let _ = engine.compile_gpu(&options).map_err(|error| error.to_string())?;
        compile_ms.push(started.elapsed().as_secs_f64() * 1000.);
    }
    let stages = drag_profile::snapshot();
    drag_profile::set_enabled(false);
    let (pixels_match, packet_match) = if check {
        let mut fresh_doc = doc.clone();
        fresh_doc.nodes.get_mut(id).unwrap().transform = translate(&doc.nodes[id], frames as f64 * 3.5, frames as f64 * 1.25);
        let mut fresh = Engine::new();
        fresh.load_font(&font).map_err(|error| error.to_string())?;
        fresh.load_document(&serde_json::to_string(&fresh_doc).unwrap()).map_err(|error| error.to_string())?;
        fresh.load_font(&font).map_err(|error| error.to_string())?;
        let pixels = engine.render(&options).map_err(|error| error.to_string())?
            == fresh.render(&options).map_err(|error| error.to_string())?;
        let packets = engine.compile_gpu(&options).map_err(|error| error.to_string())?.into_packet().map_err(|error| error.to_string())?
            == fresh.compile_gpu(&options).map_err(|error| error.to_string())?.into_packet().map_err(|error| error.to_string())?;
        let mut back = std::collections::BTreeMap::new();
        back.insert(id.to_owned(), origin);
        if !engine.apply_interaction_transforms(&back).map_err(|error| error.to_string())? {
            return Err("undo pose was not retained".into());
        }
        let undone = engine.render(&options).map_err(|error| error.to_string())?
            == {
                let mut original = Engine::new();
                original.load_font(&font).map_err(|error| error.to_string())?;
                original.load_document(&serde_json::to_string(doc).unwrap()).map_err(|error| error.to_string())?;
                original.load_font(&font).map_err(|error| error.to_string())?;
                original.render(&options).map_err(|error| error.to_string())?
            };
        if !undone {
            return Err("undo frame diverged from the original document".into());
        }
        (pixels, packets)
    } else {
        (true, true)
    };
    Ok(Drag { retained, render_ms, compile_ms, stages, pixels_match, packet_match })
}

fn synthetic() -> (Document, String) {
    let mut nodes = serde_json::Map::new();
    let mut children = Vec::new();
    for index in 0..40 {
        let id = format!("s{index}");
        children.push(id.clone());
        nodes.insert(id.clone(), json!({
            "id": id, "kind": "vector", "name": id, "width": 30.0, "height": 20.0,
            "transform": [1.0, 0.0, 0.0, 1.0, (index % 8) as f64 * 40.0, (index / 8) as f64 * 28.0],
            "vectorGeometry": {"fillRule": "nonzero", "fill": [
                {"move": [0.0, 0.0]}, {"line": [30.0, 0.0]}, {"line": [30.0, 20.0]}, {"line": [0.0, 20.0]}, "close"
            ]},
            "fills": [{"kind": "solid", "color": "#4488cc"}]
        }));
    }
    let mut group_children = Vec::new();
    for index in 0..12 {
        let id = format!("g{index}");
        group_children.push(id.clone());
        nodes.insert(id.clone(), json!({
            "id": id, "kind": "vector", "name": id, "width": 24.0, "height": 16.0,
            "transform": [1.0, 0.0, 0.0, 1.0, (index % 4) as f64 * 28.0, (index / 4) as f64 * 20.0],
            "vectorGeometry": {"fillRule": "nonzero", "fill": [
                {"move": [0.0, 0.0]}, {"line": [24.0, 1.0]}, {"line": [20.0, 16.0]}, {"line": [2.0, 14.0]}, "close"
            ]},
            "fills": [{"kind": "solid", "color": "#cc6644"}]
        }));
    }
    nodes.insert("group".into(), json!({
        "id": "group", "kind": "group", "name": "group", "width": 120.0, "height": 70.0,
        "transform": [1.0, 0.0, 0.0, 1.0, 40.0, 30.0],
        "children": group_children,
        "fills": []
    }));
    children.push("group".into());
    let value = json!({
        "schemaVersion": 16, "id": "pose", "name": "pose",
        "pages": [{"id": "p", "name": "p", "children": children, "background": "#ffffff"}],
        "nodes": nodes
    });
    (serde_json::from_value(value).unwrap(), "group".into())
}

fn find_group(doc: &Document, name: &str) -> Option<String> {
    doc.nodes.iter().find(|(_, node)| node.name == name && node.kind == "group").map(|(id, _)| id.clone())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let frames: usize = env::var("POSE_DRAG_FRAMES").ok().and_then(|v| v.parse().ok()).unwrap_or(4);
    let check = env::var("POSE_DRAG_CHECK").ok().as_deref() != Some("0");
    let mut rows = Vec::new();
    let (synthetic_doc, synthetic_id) = synthetic();
    let synthetic_drag = drag(&synthetic_doc, &synthetic_id, frames, 480, 280, check)?;
    if check && (!synthetic_drag.pixels_match || !synthetic_drag.packet_match) {
        return Err("synthetic drag diverged from a fresh engine".into());
    }
    rows.push(json!({
        "case": "synthetic-group",
        "retained": synthetic_drag.retained,
        "renderMs": quantiles(synthetic_drag.render_ms),
        "compileMs": quantiles(synthetic_drag.compile_ms),
        "stages": synthetic_drag.stages,
        "pixelsMatch": synthetic_drag.pixels_match,
        "packetMatch": synthetic_drag.packet_match,
    }));
    let sketch = env::var("SKETCH_117").unwrap_or_else(|_| {
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../../testing/fixtures/user-regression-20261109/117.sketch").into()
    });
    match std::fs::read(&sketch) {
        Ok(bytes) if !bytes.starts_with(b"version https://git-lfs.github.com") => {
            let mut doc = interop::import_sketch_report(&bytes).map_err(|error| error.to_string())?.document;
            let replaced = substitute_fonts(&mut doc);
            let axes = 0usize;
            let board = doc.pages[0].children.first().and_then(|id| doc.nodes.get(id));
            let width = board.map(|node| node.width.ceil().clamp(1., 1600.) as u32).unwrap_or(960);
            let height = board.map(|node| node.height.ceil().clamp(1., 900.) as u32).unwrap_or(540);
            for name in ["背景", "组合 23"] {
                let Some(id) = find_group(&doc, name) else {
                    rows.push(json!({"case": name, "status": "missing"}));
                    continue;
                };
                let subtree = doc.nodes[&id].children.len();
                let measured = drag(&doc, &id, frames, width, height, check)?;
                if check && (!measured.pixels_match || !measured.packet_match) {
                    return Err(format!("{name} drag diverged from a fresh engine").into());
                }
                rows.push(json!({
                    "case": name,
                    "directChildren": subtree,
                    "fontSubstitutions": replaced,
                    "axisAdjustments": axes,
                    "retained": measured.retained,
                    "renderMs": quantiles(measured.render_ms),
                    "compileMs": quantiles(measured.compile_ms),
                    "stages": measured.stages,
                    "pixelsMatch": measured.pixels_match,
                    "packetMatch": measured.packet_match,
                }));
            }
        }
        Ok(_) => rows.push(json!({"case": "117.sketch", "status": "lfs-pointer"})),
        Err(error) => rows.push(json!({"case": "117.sketch", "status": "missing", "error": error.to_string()})),
    }
    println!("{}", serde_json::to_string_pretty(&json!({
        "profile": if cfg!(debug_assertions) { "debug" } else { "release-or-desktop-dev" },
        "optLevel": env::var("CARGO_PROFILE").ok(),
        "poseGeometry": env::var("FUTUREOX_POSE_GEOMETRY").unwrap_or_else(|_| "default-on".into()),
        "lineBasis": env::var("FUTUREOX_LINE_BASIS").unwrap_or_else(|_| "default-on".into()),
        "rows": rows,
        "hardwareWebGPU": "NOT_RUN",
        "metal": "NOT_RUN",
        "electron": "NOT_RUN",
        "swiftshader": "NOT_RUN",
    }))?);
    Ok(())
}
