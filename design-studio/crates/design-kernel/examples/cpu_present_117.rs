//! Wall time of the analytic CPU present on real 117.sketch.
//!
//! Compares one full `Engine::render` with device-rect bands of that same
//! camera, then draws those bands on worker snapshots. Pixel diffs are
//! against the full frame. This is native CPU time only.
//!
//!   CPU_PRESENT_117=1 cargo run --release -p futureox-design-kernel --example cpu_present_117
use futureox_design_kernel::scene::Document;
use futureox_design_kernel::tiled_renderer::{TileRasterSource, TileRequest};
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::time::Instant;

fn substitute_fonts(doc: &mut Document) -> usize {
    let present = |id: &str| id == "default";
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

fn options(
    page: &str,
    width: u32,
    height: u32,
    view_x: f64,
    view_y: f64,
    zoom: f64,
) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": page,
        "width": width,
        "height": height,
        "view": { "x": view_x, "y": view_y, "zoom": zoom },
        "transparent": false,
        "grid": false,
        "rasterProfile": "analytic"
    }))
    .unwrap()
}

fn ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

fn diff(full: &[u8], bands: &[u8]) -> (usize, u8) {
    let mut count = 0usize;
    let mut max = 0u8;
    for (a, b) in full.iter().zip(bands.iter()) {
        let d = a.abs_diff(*b);
        if d > 0 {
            count += 1;
            max = max.max(d);
        }
    }
    (count, max)
}

fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn stitch(width: u32, height: u32, bands: &[(u32, u32, u32, u32, Vec<u8>)]) -> Vec<u8> {
    let mut out = vec![0u8; width as usize * height as usize * 4];
    for (x, y, w, h, bytes) in bands {
        assert_eq!(bytes.len(), *w as usize * *h as usize * 4);
        for row in 0..*h as usize {
            let dst = ((*y as usize + row) * width as usize + *x as usize) * 4;
            let src = row * *w as usize * 4;
            let n = *w as usize * 4;
            out[dst..dst + n].copy_from_slice(&bytes[src..src + n]);
        }
    }
    out
}

fn horizontal_bands(width: u32, height: u32, parts: u32) -> Vec<(u32, u32, u32, u32)> {
    let parts = parts.max(1).min(height);
    let mut bands = Vec::new();
    let mut y = 0u32;
    for index in 0..parts {
        let remaining = parts - index;
        let h = (height - y) / remaining;
        bands.push((0, y, width, h));
        y += h;
    }
    bands
}

fn request(options: &RenderOptions, band: (u32, u32, u32, u32)) -> TileRequest {
    let (x, y, w, h) = band;
    TileRequest {
        level: 0,
        address: [0, y as i32],
        world: [0.0, 0.0, f64::from(w), f64::from(h)],
        options: options.clone(),
        pixel_count: u64::from(w) * u64::from(h),
        clip: Some((x, y, w, h)),
        band: false,
    }
}

fn main() {
    if std::env::var("CPU_PRESENT_117").ok().as_deref() != Some("1") {
        eprintln!("set CPU_PRESENT_117=1");
        return;
    }
    let path = std::env::var("CPU_PRESENT_SKETCH").unwrap_or_else(|_| {
        "/home/ubuntu/.cursor/projects/agent-repos-futureox-design-editor/uploads/117.sketch_9e6c.zip".into()
    });
    let bytes = std::fs::read(&path).expect("117.sketch");
    assert!(
        !bytes.starts_with(b"version https://git-lfs.github.com"),
        "lfs pointer"
    );
    assert_eq!(bytes.len(), 5_013_257, "unexpected 117.sketch length");
    let font = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .expect("font");
    let imported = Instant::now();
    let mut doc = futureox_design_kernel::interop::import_sketch_report(&bytes)
        .expect("import")
        .document;
    let import_ms = ms(imported);
    let nodes = doc.nodes.len();
    let blurs = doc
        .nodes
        .values()
        .filter(|n| {
            n.effects
                .iter()
                .any(|e| e.visible && e.kind == "background-blur")
        })
        .count();
    let shadows = doc
        .nodes
        .values()
        .filter(|n| {
            n.effects
                .iter()
                .any(|e| e.visible && (e.kind == "drop-shadow" || e.kind == "inner-shadow"))
        })
        .count();
    let substituted = substitute_fonts(&mut doc);
    let page = doc.pages[0].id.clone();
    let mut board: Option<(f64, f64, f64, f64, String)> = None;
    for id in &doc.pages[0].children {
        let n = &doc.nodes[id];
        let area = n.width * n.height;
        if board.as_ref().is_none_or(|b| area > b.0 * b.1) {
            board = Some((
                n.width,
                n.height,
                n.transform.0[4],
                n.transform.0[5],
                n.name.clone(),
            ));
        }
    }
    let (bw, bh, bx, by, bname) = board.expect("artboard");
    eprintln!(
        "import_ms={import_ms:.1} nodes={nodes} background_blurs={blurs} shadows={shadows} font_subs={substituted} board={bname} origin=({bx},{by}) size={bw}x{bh}"
    );
    let json = serde_json::to_string(&doc).unwrap();
    let mut engine = Engine::new();
    engine.load_font(&font).unwrap();
    let loaded = Instant::now();
    engine.load_document(&json).unwrap();
    eprintln!("load_ms={:.1}", ms(loaded));
    engine.load_font(&font).unwrap();

    let width = std::env::var("CPU_PRESENT_W")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(960);
    let height = std::env::var("CPU_PRESENT_H")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(640);
    let parts = std::env::var("CPU_PRESENT_BANDS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(4u32);
    let zoom = std::env::var("CPU_PRESENT_ZOOM")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1.0);
    // Put the artboard's top-left on the device origin, then apply an optional pan.
    let pan_x: f64 = std::env::var("CPU_PRESENT_PAN_X")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0.0);
    let pan_y: f64 = std::env::var("CPU_PRESENT_PAN_Y")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0.0);
    let view_x = -bx * zoom + pan_x;
    let view_y = -by * zoom + pan_y;
    let frame = options(&page, width, height, view_x, view_y, zoom);
    eprintln!(
        "camera width={width} height={height} zoom={zoom} view=({view_x},{view_y}) bands={parts}"
    );

    // `render` remembers an exact viewport. A repeated camera is a copy, not a
    // raster. `render_unretained` is the miss path a new pan/zoom actually paints.
    let cold_started = Instant::now();
    let cold = engine.render_unretained(&frame).expect("cold render");
    eprintln!(
        "cold_full_ms={:.1} sha256={}",
        ms(cold_started),
        hash(&cold)
    );
    let started = Instant::now();
    let full = engine.render_unretained(&frame).expect("warm render");
    let full_ms = ms(started);
    assert_eq!(cold, full, "warm frame diverged from the cold frame");
    let stats = engine.stats();
    eprintln!(
        "full_ms={full_ms:.1} bytes={} sha256={} nodes={} culled={} segments={} shaded={} backdrop_reads={} effect_layers={} peak_bytes={}",
        full.len(),
        hash(&full),
        stats.nodes,
        stats.culled,
        stats.path_segments,
        stats.shaded_pixels,
        stats.backdrop_reads,
        stats.effect_layers,
        stats.peak_compositing_bytes
    );

    if std::env::var("CPU_PRESENT_FULL_ONLY").ok().as_deref() == Some("1") {
        return;
    }

    let bands = horizontal_bands(width, height, parts);
    let mut serial = Vec::new();
    let serial_started = Instant::now();
    for band in &bands {
        let t = Instant::now();
        let bytes = engine
            .render_device_rect(&frame, band.0, band.1, band.2, band.3)
            .expect("band");
        eprintln!("serial_band y={} h={} ms={:.1}", band.1, band.3, ms(t));
        serial.push((band.0, band.1, band.2, band.3, bytes));
    }
    let serial_ms = ms(serial_started);
    let stitched = stitch(width, height, &serial);
    let (differ, max) = diff(&full, &stitched);
    eprintln!("serial_bands_ms={serial_ms:.1} differ_bytes={differ} max_channel={max}");

    if std::env::var("CPU_PRESENT_NO_PARALLEL").ok().as_deref() == Some("1") {
        return;
    }

    let requests: Vec<_> = bands
        .iter()
        .copied()
        .map(|band| request(&frame, band))
        .collect();
    let spawn_started = Instant::now();
    let mut workers = Vec::new();
    for _ in 0..requests.len() {
        workers.push(engine.spawn_worker().expect("worker"));
    }
    let spawn_ms = ms(spawn_started);
    let parallel_started = Instant::now();
    let mut slots: Vec<Option<Result<Vec<u8>, String>>> =
        (0..requests.len()).map(|_| None).collect();
    std::thread::scope(|scope| {
        let mut joins = Vec::new();
        for (index, worker) in workers.into_iter().enumerate() {
            let request = &requests[index];
            joins.push(scope.spawn(move || {
                let mut worker = worker;
                (index, worker.rasterize_tile(request))
            }));
        }
        for join in joins {
            let (index, result) = join.join().expect("worker thread");
            slots[index] = Some(result);
        }
    });
    let parallel_ms = ms(parallel_started);
    let mut parallel_bands = Vec::new();
    for (band, slot) in bands.iter().zip(slots) {
        let bytes = slot.expect("slot").expect("parallel band");
        parallel_bands.push((band.0, band.1, band.2, band.3, bytes));
    }
    let parallel_frame = stitch(width, height, &parallel_bands);
    let (differ, max) = diff(&full, &parallel_frame);
    let (serial_differ, _) = diff(&stitched, &parallel_frame);
    eprintln!(
        "parallel_bands_ms={parallel_ms:.1} spawn_ms={spawn_ms:.1} differ_bytes={differ} max_channel={max} serial_vs_parallel_differ={serial_differ} speedup_vs_full={:.3} speedup_vs_serial_bands={:.3}",
        full_ms / parallel_ms.max(0.001),
        serial_ms / parallel_ms.max(0.001)
    );
}
