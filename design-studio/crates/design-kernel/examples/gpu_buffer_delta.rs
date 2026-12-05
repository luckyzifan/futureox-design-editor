//! How many analytic curve words stay identical across a pan and a drag of 117.sketch.
//! Not a product entry point.
//! GPU_BUFFER_DELTA=1 cargo run --release -p futureox-design-kernel --example gpu_buffer_delta
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::json;
use std::time::Instant;

fn ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.
}

fn options(page: &str, x: f64, y: f64, zoom: f64) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": page,
        "width": 1280,
        "height": 800,
        "view": { "x": x, "y": y, "zoom": zoom },
        "transparent": false,
        "grid": false,
        "rasterProfile": "analytic"
    }))
    .unwrap()
}

fn overlap(a: &[f32], b: &[f32]) -> (usize, usize, usize) {
    let n = a.len().min(b.len());
    let mut first = 0;
    while first < n && a[first].to_bits() == b[first].to_bits() {
        first += 1;
    }
    if first == b.len() && b.len() <= a.len() {
        return (a.len().saturating_sub(b.len()) + b.len(), b.len(), 0);
    }
    let mut end = b.len();
    if b.len() <= a.len() {
        while end > first && a[end - 1].to_bits() == b[end - 1].to_bits() {
            end -= 1;
        }
    }
    let same = first + b.len().saturating_sub(end);
    (same, b.len(), (end - first) * 4)
}

fn main() {
    if std::env::var("GPU_BUFFER_DELTA").ok().as_deref() != Some("1") {
        eprintln!("set GPU_BUFFER_DELTA=1");
        return;
    }
    let path = std::env::var("SKETCH_117").unwrap_or_else(|_| {
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../testing/fixtures/user-regression-20261109/117.sketch"
        )
        .into()
    });
    let bytes = std::fs::read(&path).expect("117.sketch");
    assert!(!bytes.starts_with(b"version https://git-lfs.github.com"), "lfs pointer");
    let imported = Instant::now();
    let mut doc = futureox_design_kernel::interop::import_sketch_report(&bytes)
        .expect("import")
        .document;
    let import_ms = ms(imported);
    for node in doc.nodes.values_mut() {
        if let Some(style) = node.text_style.as_mut() {
            style.font_id = "default".into();
            style.fallbacks.clear();
        }
        for run in &mut node.text_runs {
            run.font_id = Some("default".into());
        }
    }
    let page = doc.pages[0].id.clone();
    let board = doc.pages[0]
        .children
        .iter()
        .max_by(|a, b| {
            let na = &doc.nodes[*a];
            let nb = &doc.nodes[*b];
            (na.width * na.height).partial_cmp(&(nb.width * nb.height)).unwrap()
        })
        .cloned()
        .expect("board");
    let node = &doc.nodes[&board];
    let (bx, by) = (node.transform.0[4], node.transform.0[5]);
    eprintln!(
        "import_ms={import_ms:.1} nodes={} board={board} origin=({bx},{by}) size={}x{}",
        doc.nodes.len(),
        node.width,
        node.height
    );
    let json = serde_json::to_string(&doc).unwrap();
    let font = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .expect("font");
    let mut engine = Engine::new();
    engine.load_font(&font).unwrap();
    engine.load_document(&json).unwrap();
    let base_view = (-bx + 40., -by + 40., 1.0);
    let cold = Instant::now();
    let base = engine
        .compile_gpu(&options(&page, base_view.0, base_view.1, base_view.2))
        .expect("compile");
    eprintln!(
        "cold_compile_ms={:.1} curves={} curve_bytes={} vertices={} nodes={}",
        ms(cold),
        base.curves.len(),
        base.curves.len() * 4,
        base.vertices.len(),
        base.nodes.len()
    );
    let again = Instant::now();
    let repeat = engine
        .compile_gpu(&options(&page, base_view.0, base_view.1, base_view.2))
        .expect("repeat");
    let (same, total, upload) = overlap(&base.curves, &repeat.curves);
    eprintln!(
        "repeat_compile_ms={:.1} curve_same_words={same} curve_words={total} would_upload_bytes={upload} vertex_identical={}",
        ms(again),
        base.vertices.len() == repeat.vertices.len()
            && base.vertices.iter().zip(&repeat.vertices).all(|(a, b)| a.to_bits() == b.to_bits())
    );
    for (name, dx, dy) in [("pan24", 24.0, 16.0), ("pan1", 1.0, 0.0), ("pan_half", 0.5, 0.25)] {
        let t = Instant::now();
        let next = engine
            .compile_gpu(&options(&page, base_view.0 + dx, base_view.1 + dy, 1.0))
            .expect(name);
        let (same, total, upload) = overlap(&base.curves, &next.curves);
        eprintln!(
            "{name}_compile_ms={:.1} curve_same_words={same} curve_words={total} would_upload_bytes={upload} ratio={:.4}",
            ms(t),
            if total == 0 { 1.0 } else { same as f64 / total as f64 }
        );
    }
}
