//! Integer-pan cost of the exact viewport versus a full unretained frame.
//! Not a product entry point.
//! PAN_REUSE_117=1 cargo run --release -p futureox-design-kernel --example pan_reuse_117
//! PAN_TILED_DISPLAY=1 selects the opt-in native display route.
use futureox_design_kernel::scene::Document;
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::json;
use std::time::Instant;

fn main() {
    if std::env::var("PAN_REUSE_117").ok().as_deref() != Some("1") {
        eprintln!("set PAN_REUSE_117=1");
        return;
    }
    let path = std::env::var("PAN_REUSE_FILE").unwrap_or_else(|_| {
        std::env::temp_dir()
            .join("117.sketch")
            .to_string_lossy()
            .into_owned()
    });
    let bytes = std::fs::read(&path).expect("117.sketch");
    assert!(!bytes.starts_with(b"version https://git-lfs.github.com"), "lfs pointer");
    assert_eq!(bytes.len(), 5_013_257);
    let font = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .expect("font");
    let mut doc = futureox_design_kernel::interop::import_sketch_report(&bytes)
        .expect("import")
        .document;
    let substituted = substitute_fonts(&mut doc);
    let (board, bx, by, bw, bh) = artboard(&doc);
    let page = doc.pages[0].id.clone();
    eprintln!(
        "nodes={} font_subs={substituted} board={board} origin=({bx},{by}) size={bw}x{bh}",
        doc.nodes.len()
    );
    let json = serde_json::to_string(&doc).unwrap();
    let steps = std::env::var("PAN_REUSE_STEPS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(12);
    let dx = std::env::var("PAN_REUSE_DX")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(16.0);
    measure(&json, &font, &page, bx, by, steps, dx);
}

fn substitute_fonts(doc: &mut Document) -> usize {
    let mut replaced = 0usize;
    for node in doc.nodes.values_mut() {
        if let Some(style) = node.text_style.as_mut() {
            if style.font_id != "default" {
                style.font_id = "default".into();
                replaced += 1;
            }
            let before = style.fallbacks.len();
            style.fallbacks.clear();
            replaced += before;
        }
        for run in &mut node.text_runs {
            if run.font_id.is_some() {
                run.font_id = Some("default".into());
                replaced += 1;
            }
        }
    }
    replaced
}

fn artboard(doc: &Document) -> (String, f64, f64, f64, f64) {
    let page = &doc.pages[0];
    let mut best: Option<(&str, f64, f64, f64, f64, f64)> = None;
    for id in &page.children {
        let n = &doc.nodes[id];
        let area = n.width * n.height;
        if best.as_ref().is_none_or(|b| area > b.5) {
            best = Some((id.as_str(), n.transform.0[4], n.transform.0[5], n.width, n.height, area));
        }
    }
    let (id, x, y, w, h, _) = best.expect("page child");
    (id.to_owned(), x, y, w, h)
}

fn options(page: &str, view_x: f64, view_y: f64) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": page,
        "width": 1024,
        "height": 768,
        "view": { "x": view_x, "y": view_y, "zoom": 1.0 },
        "transparent": false,
        "grid": false,
        "rasterProfile": "analytic"
    }))
    .unwrap()
}

fn percentile(samples: &[f64], q: f64) -> f64 {
    let mut sorted = samples.to_vec();
    sorted.sort_by(f64::total_cmp);
    sorted[((samples.len() - 1) as f64 * q).round() as usize]
}

fn measure(json: &str, font: &[u8], page: &str, bx: f64, by: f64, steps: usize, dx: f64) {
    let tiled_display = std::env::var("PAN_TILED_DISPLAY").as_deref() == Ok("1");
    let render_display = |engine: &mut Engine, options: &RenderOptions| {
        if tiled_display {
            engine.render_display_with_tiles(options)
        } else {
            engine.render(options)
        }
    };
    let mut shifted = Engine::new();
    shifted.load_font(font).unwrap();
    shifted.load_document(json).unwrap();
    let mut full = Engine::new();
    full.load_font(font).unwrap();
    full.load_document(json).unwrap();
    let origin = options(page, -bx, -by);
    let halo = shifted
        .pan_translation_halo(&options(page, -bx + dx, -by), dx as i32, 0)
        .expect("halo");
    eprintln!("pan_halo_px={halo:?}");
    let warm_shifted = Instant::now();
    let first = render_display(&mut shifted, &origin).expect("warm display");
    let warm_shift_ms = warm_shifted.elapsed().as_secs_f64() * 1000.;
    let warm_full = Instant::now();
    let first_full = full.render_unretained(&origin).expect("warm full path");
    let warm_full_ms = warm_full.elapsed().as_secs_f64() * 1000.;
    assert_eq!(first, first_full, "the first camera must match a full frame");
    let mut shift_samples = Vec::with_capacity(steps);
    let mut full_samples = Vec::with_capacity(steps);
    for step in 1..=steps {
        let view = options(page, -bx + dx * step as f64, -by);
        let started = Instant::now();
        let actual = render_display(&mut shifted, &view).expect("display pan");
        let shift_ms = started.elapsed().as_secs_f64() * 1000.;
        shift_samples.push(shift_ms);
        let started = Instant::now();
        let expected = full.render_unretained(&view).expect("full pan");
        let full_ms = started.elapsed().as_secs_f64() * 1000.;
        full_samples.push(full_ms);
        eprintln!("step={step} shift_ms={shift_ms:.2} full_ms={full_ms:.2}");
        assert_eq!(actual.len(), expected.len());
        let different = actual.iter().zip(&expected).filter(|(a, b)| a != b).count();
        if different != 0 {
            let max = actual.iter().zip(&expected).map(|(a, b)| a.abs_diff(*b)).max().unwrap_or(0);
            panic!("step {step} differed bytes={different} max_channel={max}");
        }
    }
    let shift_mean = shift_samples.iter().sum::<f64>() / steps as f64;
    let full_mean = full_samples.iter().sum::<f64>() / steps as f64;
    eprintln!(
        "dx={dx} steps={steps} warm_shift_ms={warm_shift_ms:.1} warm_full_ms={warm_full_ms:.1} \
         shift_mean_ms={shift_mean:.2} shift_p95_ms={:.2} shift_max_ms={:.2} \
         full_mean_ms={full_mean:.2} full_p95_ms={:.2} full_max_ms={:.2} \
         mean_ratio={:.2}",
        percentile(&shift_samples, 0.95),
        shift_samples.iter().copied().fold(0f64, f64::max),
        percentile(&full_samples, 0.95),
        full_samples.iter().copied().fold(0f64, f64::max),
        full_mean / shift_mean,
    );
}
