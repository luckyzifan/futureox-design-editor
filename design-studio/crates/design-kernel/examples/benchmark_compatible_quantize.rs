//! Compatible-profile CPU node synthesis (`Painter::node_region`). An
//! oversized blur trips the compositing budget, so `render` falls back to the
//! degraded-display retry, which synthesizes nodes one by one into each tile.
//! Timings include that fixed failed attempt on both sides. Compare
//! `pixelSha256` across binaries before accepting a speed change: the byte
//! contract must hold.
use futureox_design_kernel::{Engine, renderer::RenderOptions};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{hint::black_box, time::Instant};

fn measure(mut f: impl FnMut(), warmups: usize, samples: usize) -> Value {
    for _ in 0..warmups { f(); }
    let mut times = Vec::new();
    for _ in 0..samples {
        let start = Instant::now();
        f();
        times.push(start.elapsed().as_secs_f64()*1000.);
    }
    times.sort_by(f64::total_cmp);
    json!({"p50Ms":times[times.len()/2],"p95Ms":times[(times.len()*95/100).min(times.len()-1)],"samples":times,"batch":1})
}
fn hash(bytes: &[u8]) -> String { (Sha256::digest(bytes)).iter().map(|b| format!("{b:02x}")).collect::<String>() }
fn fixture(count: usize) -> String {
    let mut nodes=serde_json::Map::new(); let mut children=Vec::new();
    // One giant layer blur trips the compositing budget on the exact attempt;
    // the degraded retry drops it and synthesizes every other node per tile.
    children.push("pressure-blur".to_owned());
    nodes.insert("pressure-blur".to_owned(),json!({"id":"pressure-blur","kind":"rectangle","name":"Pressure blur",
        "width":512,"height":512,"transform":[1,0,0,1,0,0],
        "fills":[{"kind":"solid","color":"#101820","opacity":0.5}],
        "effects":[{"kind":"blur","radius":1000,"color":"#000000"}]}));
    // Dense node block inside the last degrade tile (384..512, the one whose
    // stats the frame reports).
    for i in 0..count {
        let id=format!("node-{i:05}"); children.push(id.clone());
        nodes.insert(id.clone(),json!({"id":id,"kind":"rectangle","name":format!("Layer {i}"),
            "width":5,"height":5,"transform":[1,0,0,1,384+(i%100),384+(i/100)],
            "fills":[{"kind":"solid","color":"#527acc","opacity":0.75}]}));
    }
    json!({"schemaVersion":1,"id":"compatible-quantize","name":"Compatible quantize","pages":[{"id":"p","name":"Page","children":children,"background":"#ffffff"}],"nodes":nodes}).to_string()
}
fn main() -> Result<(),Box<dyn std::error::Error>> {
    let mut rows=Vec::new();
    for (count,samples) in [(100,11),(1000,9),(10000,7)] {
        let document=fixture(count); let mut engine=Engine::new(); engine.load_document(&document)?;
        let options:RenderOptions=serde_json::from_value(json!({"pageId":"p","width":512,"height":512,"view":{"x":0,"y":0,"zoom":1},"grid":false,"rasterProfile":"figma"}))?;
        let render=|| {black_box(engine.render(&options).unwrap());};
        let timing=measure(render,2,samples);
        let pixels=engine.render(&options)?;
        rows.push(json!({"nodes":count,"fixtureSha256":hash(document.as_bytes()),"renderMs":timing,"pixelSha256":hash(&pixels),"renderBytes":pixels.len()}));
    }
    println!("{}",serde_json::to_string_pretty(&json!({"profile":if cfg!(debug_assertions){"debug"}else{"optimized"},
        "arch":std::env::consts::ARCH,"rasterProfile":"figma","viewport":512,"warmups":2,"batch":1,
        "scope":"Native CPU synthesis after the degraded-display retry; no GPU or presentation timings","rows":rows}))?);
    Ok(())
}
