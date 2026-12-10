//! Shaping-slice timings for the real 117.sketch fixture.
//! Not a product entry point. Release only:
//! SHAPING_117=1 cargo run --release -p futureox-design-kernel --example profile_shaping_117
use futureox_design_kernel::font::Fonts;
use futureox_design_kernel::scene::Node;
use futureox_design_kernel::{layout, Engine, RenderOptions};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::time::Instant;

fn ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.
}

fn percentile(samples: &mut [f64], p: f64) -> f64 {
    if samples.is_empty() {
        return 0.;
    }
    samples.sort_by(f64::total_cmp);
    let index = ((samples.len() - 1) as f64 * p).round() as usize;
    samples[index]
}

fn digest_bytes(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn text_nodes(doc: &futureox_design_kernel::scene::Document) -> Vec<Node> {
    let mut nodes: Vec<Node> = doc
        .nodes
        .values()
        .filter(|node| node.kind == "text" && !node.text.is_empty())
        .cloned()
        .collect();
    nodes.sort_by(|a, b| a.id.cmp(&b.id));
    nodes
}

fn hash_measures(layouts: &[futureox_design_kernel::font::TextLayout]) -> String {
    let mut hasher = Sha256::new();
    for layout in layouts {
        for glyph in &layout.glyphs {
            hasher.update(glyph.id.to_le_bytes());
            hasher.update(glyph.advance.to_bits().to_le_bytes());
            hasher.update(glyph.x.to_bits().to_le_bytes());
            hasher.update(glyph.y.to_bits().to_le_bytes());
            hasher.update(glyph.cluster.to_le_bytes());
            hasher.update(glyph.font_id.as_bytes());
            hasher.update(glyph.size.to_bits().to_le_bytes());
            hasher.update(glyph.weight.to_bits().to_le_bytes());
        }
        hasher.update(layout.width.to_bits().to_le_bytes());
        hasher.update(layout.height.to_bits().to_le_bytes());
        hasher.update((layout.lines.len() as u32).to_le_bytes());
    }
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn measure_all(fonts: &Fonts, nodes: &[Node]) -> Result<Vec<futureox_design_kernel::font::TextLayout>, String> {
    nodes
        .iter()
        .map(|node| fonts.node_measure(node, Some(node.width)))
        .collect()
}

fn hash_paths(paths: &[std::sync::Arc<futureox_design_kernel::path::Path>]) -> (usize, String) {
    let mut hasher = Sha256::new();
    let mut commands = 0usize;
    for path in paths {
        commands += path.commands.len();
        hasher.update((path.commands.len() as u64).to_le_bytes());
        for command in &path.commands {
            match command {
                futureox_design_kernel::path::Command::Move(p) => {
                    hasher.update([0]);
                    hasher.update(p.x.to_bits().to_le_bytes());
                    hasher.update(p.y.to_bits().to_le_bytes());
                }
                futureox_design_kernel::path::Command::Line(p) => {
                    hasher.update([1]);
                    hasher.update(p.x.to_bits().to_le_bytes());
                    hasher.update(p.y.to_bits().to_le_bytes());
                }
                futureox_design_kernel::path::Command::Quad(a, b) => {
                    hasher.update([2]);
                    for p in [a, b] {
                        hasher.update(p.x.to_bits().to_le_bytes());
                        hasher.update(p.y.to_bits().to_le_bytes());
                    }
                }
                futureox_design_kernel::path::Command::Cubic(a, b, c) => {
                    hasher.update([3]);
                    for p in [a, b, c] {
                        hasher.update(p.x.to_bits().to_le_bytes());
                        hasher.update(p.y.to_bits().to_le_bytes());
                    }
                }
                futureox_design_kernel::path::Command::Close => hasher.update([4]),
                futureox_design_kernel::path::Command::Arc { center, radius, start, sweep } => {
                    hasher.update([5]);
                    hasher.update(center.x.to_bits().to_le_bytes());
                    hasher.update(center.y.to_bits().to_le_bytes());
                    hasher.update(radius.x.to_bits().to_le_bytes());
                    hasher.update(radius.y.to_bits().to_le_bytes());
                    hasher.update(start.to_bits().to_le_bytes());
                    hasher.update(sweep.to_bits().to_le_bytes());
                }
                futureox_design_kernel::path::Command::SmoothCorner(_) => hasher.update([6]),
            }
        }
    }
    let digest = hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    (commands, digest)
}

fn paths_all(
    fonts: &Fonts,
    nodes: &[Node],
) -> Result<Vec<std::sync::Arc<futureox_design_kernel::path::Path>>, String> {
    nodes.iter().map(|node| fonts.node_path_shared(node)).collect()
}

fn options(page: &str, view_x: f64, view_y: f64, zoom: f64) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": page,
        "width": 1024,
        "height": 768,
        "view": { "x": view_x, "y": view_y, "zoom": zoom },
        "transparent": false,
        "grid": false,
        "rasterProfile": "analytic"
    }))
    .unwrap()
}

fn main() {
    if std::env::var("SHAPING_117").ok().as_deref() != Some("1") {
        eprintln!("set SHAPING_117=1");
        return;
    }
    let phase = std::env::var("SHAPING_117_PHASE").unwrap_or_else(|_| "measure".into());
    let path = std::env::var("SHAPING_117_PATH").unwrap_or_else(|_| {
        std::env::temp_dir()
            .join("117.sketch")
            .to_string_lossy()
            .into_owned()
    });
    let bytes = std::fs::read(&path).expect("117.sketch");
    assert!(
        !bytes.starts_with(b"version https://git-lfs.github.com"),
        "lfs pointer"
    );
    assert_eq!(bytes.len(), 5_013_257, "fixture bytes");
    assert_eq!(
        digest_bytes(&bytes),
        "d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70"
    );
    let font = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .expect("NotoSansSC");
    let imported = Instant::now();
    let doc = futureox_design_kernel::interop::import_sketch_report(&bytes)
        .expect("import")
        .document;
    let import_ms = ms(imported);
    let nodes = text_nodes(&doc);
    let chars: usize = nodes.iter().map(|node| node.text.chars().count()).sum();
    let mut fonts = Fonts::new();
    fonts.load(&font).expect("font");
    // Source faces (DIN Pro, Alibaba PuHuiTi, …) are not in this document and
    // are not installed on this Linux image. Shaping therefore uses the same
    // bundled Noto Sans SC fallback the editor uses when host lookup misses.
    fonts.enable_local_source_fonts();

    let cold_at = Instant::now();
    let cold_layouts = measure_all(&fonts, &nodes).expect("cold measure");
    let cold_ms = ms(cold_at);
    let cold_digest = hash_measures(&cold_layouts);
    let cold_glyphs: usize = cold_layouts.iter().map(|layout| layout.glyphs.len()).sum();
    drop(cold_layouts);
    let after_cold = fonts.shaping_cache_stats();
    let mut warm = Vec::new();
    let mut warm_digest = String::new();
    for index in 0..9 {
        let at = Instant::now();
        let layouts = measure_all(&fonts, &nodes).expect("warm measure");
        warm.push(ms(at));
        if index == 0 {
            warm_digest = hash_measures(&layouts);
            if warm_digest != cold_digest {
                panic!("warm measure diverged from cold");
            }
        }
    }
    let after_warm = fonts.shaping_cache_stats();
    let mut warm_sorted = warm.clone();
    let measure = json!({
        "importMs": import_ms,
        "textNodes": nodes.len(),
        "chars": chars,
        "hostFacesInstalled": 0,
        "hostFontResolve": "not-scanned-in-measure; source names are absent from the system font set",
        "coldMeasureMs": cold_ms,
        "coldGlyphs": cold_glyphs,
        "warmMeasureMs": warm,
        "warmMeasureP50Ms": percentile(&mut warm_sorted, 0.5),
        "measureDigest": cold_digest,
        "warmDigestMatches": warm_digest == cold_digest,
        "shapingAfterCold": after_cold,
        "shapingAfterWarm": after_warm,
        "glyphAfterMeasure": fonts.glyph_cache_stats(),
    });
    if phase == "measure" {
        println!("{}", serde_json::to_string_pretty(&measure).unwrap());
        return;
    }

    let path_at = Instant::now();
    let cold_paths = paths_all(&fonts, &nodes).expect("paths");
    let cold_path_ms = ms(path_at);
    let (commands, path_digest) = hash_paths(&cold_paths);
    drop(cold_paths);
    let glyphs_after_paths = fonts.glyph_cache_stats();
    let shaping_after_paths = fonts.shaping_cache_stats();
    let mut warm_paths = Vec::new();
    for index in 0..7 {
        let at = Instant::now();
        let again = paths_all(&fonts, &nodes).expect("warm paths");
        warm_paths.push(ms(at));
        if index == 0 {
            let (again_commands, again_digest) = hash_paths(&again);
            if again_commands != commands || again_digest != path_digest {
                panic!("text path cache changed geometry");
            }
        }
    }
    let mut warm_paths_sorted = warm_paths.clone();
    let paths = json!({
        "coldPathMs": cold_path_ms,
        "commands": commands,
        "pathDigest": path_digest,
        "warmPathMs": warm_paths,
        "warmPathP50Ms": percentile(&mut warm_paths_sorted, 0.5),
        "shapingAfterPaths": shaping_after_paths,
        "glyphAfterPaths": glyphs_after_paths,
        "textPathStats": fonts.text_path_cache_stats(),
    });
    if phase == "paths" {
        println!(
            "{}",
            serde_json::to_string_pretty(&json!({"measure": measure, "paths": paths})).unwrap()
        );
        return;
    }

    let mut laid = doc.clone();
    let layout_at = Instant::now();
    layout::resolve(&mut laid, &fonts).expect("layout");
    let layout_ms = ms(layout_at);
    let shaping_after_layout = fonts.shaping_cache_stats();

    let mut render_report = json!({"status": "skipped"});
    if phase == "all" || phase == "render" {
        let page = doc.pages[0].id.clone();
        let board = doc.pages[0]
            .children
            .iter()
            .filter_map(|id| doc.nodes.get(id))
            .max_by(|a, b| (a.width * a.height).total_cmp(&(b.width * b.height)))
            .expect("artboard");
        let view = options(
            &page,
            -board.transform.0[4],
            -board.transform.0[5],
            1.,
        );
        let json_doc = serde_json::to_string(&doc).expect("document json");
        let mut engine = Engine::new();
        engine.load_font(&font).expect("engine font");
        engine.fonts.enable_local_source_fonts();
        engine.load_document(&json_doc).expect("load");
        engine.load_font(&font).expect("reload font");
        let first_at = Instant::now();
        let first = engine.render(&view).expect("first cpu frame");
        let first_ms = ms(first_at);
        let second_at = Instant::now();
        let second = engine.render(&view).expect("second cpu frame");
        let second_ms = ms(second_at);
        let same = first == second;
        render_report = json!({
            "status": "cpu-analytic",
            "cpuOnly": true,
            "width": 1024,
            "height": 768,
            "zoom": 1.0,
            "firstFrameMs": first_ms,
            "secondFrameMs": second_ms,
            "bytes": first.len(),
            "sha256": digest_bytes(&first),
            "repeatMatches": same,
            "shaping": engine.fonts.shaping_cache_stats(),
            "glyphs": engine.fonts.glyph_cache_stats(),
        });
        let _ = layout_ms;
        let _ = shaping_after_layout;
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "phase": phase,
            "measure": measure,
            "paths": paths,
            "layoutResolveMs": layout_ms,
            "shapingAfterLayout": shaping_after_layout,
            "render": render_report,
            "profile": if cfg!(debug_assertions) { "debug" } else { "release" },
        }))
        .unwrap()
    );
}
