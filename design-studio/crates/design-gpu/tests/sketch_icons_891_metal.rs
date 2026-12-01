//! End-to-end hardware Apple Metal WebGPU + CPU + native `sketchtool` + Adam7
//! interlaced PNG preview verification for Issue #891 across all 5 Sketch icon
//! fixtures (`camping.sketch`, `Emergency icons.sketch`, `[Legacy] WFP Icons.sketch`,
//! `WFP Favicons.sketch`, and `semantic-ui-kit.sketch`) at both 1x and 2x.

use futureox_design_gpu::{Backends, NativeGpu, TileCache};
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::interop::import_sketch_report;
use futureox_design_kernel::scene::Document;
use futureox_design_kernel::{Engine, RenderOptions, View};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::Command;

struct RgbaBuf {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

impl RgbaBuf {
    fn pixel(&self, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y * self.width + x) * 4) as usize;
        [
            self.rgba[idx],
            self.rgba[idx + 1],
            self.rgba[idx + 2],
            self.rgba[idx + 3],
        ]
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// Decode a PNG (including Adam7 interlaced `previews/preview.png`) via the
/// `png` crate with `Transformations::EXPAND` + `reader.next_frame`.
fn decode_png_rgba8_and_interlace(png_bytes: &[u8]) -> (RgbaBuf, bool) {
    let mut decoder = png::Decoder::new(Cursor::new(png_bytes));
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info().expect("png read_info");
    let interlaced = reader.info().interlaced;
    let width = reader.info().width;
    let height = reader.info().height;
    let mut raw = vec![0u8; reader.output_buffer_size().expect("png output_buffer_size")];
    let frame = reader.next_frame(&mut raw).expect("png next_frame");
    assert_eq!(
        frame.bit_depth,
        png::BitDepth::Eight,
        "expected 8-bit preview PNG"
    );
    let data = &raw[..frame.buffer_size()];
    let rgba = match frame.color_type {
        png::ColorType::Rgba => data.to_vec(),
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity((width * height * 4) as usize);
            for p in data.chunks_exact(3) {
                out.extend_from_slice(&[p[0], p[1], p[2], 255]);
            }
            out
        }
        png::ColorType::GrayscaleAlpha => {
            let mut out = Vec::with_capacity((width * height * 4) as usize);
            for p in data.chunks_exact(2) {
                out.extend_from_slice(&[p[0], p[0], p[0], p[1]]);
            }
            out
        }
        png::ColorType::Grayscale => {
            let mut out = Vec::with_capacity((width * height * 4) as usize);
            for &v in data {
                out.extend_from_slice(&[v, v, v, 255]);
            }
            out
        }
        other => panic!("unexpected preview color type {other:?}"),
    };
    (RgbaBuf { width, height, rgba }, interlaced)
}

fn read_sketch_preview_from_archive(sketch_path: &Path) -> (RgbaBuf, bool, String) {
    let out = Command::new("/usr/bin/unzip")
        .args(["-p", sketch_path.to_str().unwrap(), "previews/preview.png"])
        .output()
        .expect("unzip preview.png");
    assert!(
        out.status.success() && !out.stdout.is_empty(),
        "failed reading previews/preview.png from {}",
        sketch_path.display()
    );
    let sha = sha256_hex(&out.stdout);
    let (img, interlaced) = decode_png_rgba8_and_interlace(&out.stdout);
    (img, interlaced, sha)
}

fn composite_over_white(img: &RgbaBuf) -> RgbaBuf {
    let mut rgba = Vec::with_capacity(img.rgba.len());
    for px in img.rgba.chunks_exact(4) {
        let [r, g, b, a] = [px[0], px[1], px[2], px[3]];
        if a == 255 {
            rgba.extend_from_slice(&[r, g, b, 255]);
        } else if a == 0 {
            rgba.extend_from_slice(&[255, 255, 255, 255]);
        } else {
            let af = f32::from(a) / 255.0;
            let blend = |c: u8| -> u8 { (f32::from(c) * af + 255.0 * (1.0 - af)).round() as u8 };
            rgba.extend_from_slice(&[blend(r), blend(g), blend(b), 255]);
        }
    }
    RgbaBuf {
        width: img.width,
        height: img.height,
        rgba,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct DiffStats {
    pixels: u32,
    above0: u32,
    above1: u32,
    above16: u32,
    max_delta: u8,
}

fn compare_roi_masked(
    actual: &RgbaBuf,
    expected: &RgbaBuf,
    roi: (u32, u32, u32, u32),
    exclude: &[(u32, u32, u32, u32)],
) -> DiffStats {
    let (rx, ry, rw, rh) = roi;
    let mut stats = DiffStats {
        pixels: 0,
        above0: 0,
        above1: 0,
        above16: 0,
        max_delta: 0,
    };
    for y in ry..ry + rh {
        for x in rx..rx + rw {
            if exclude
                .iter()
                .any(|&(ex, ey, ew, eh)| x >= ex && x < ex + ew && y >= ey && y < ey + eh)
            {
                continue;
            }
            stats.pixels += 1;
            let a = actual.pixel(x, y);
            let b = expected.pixel(x, y);
            let d = (0..3).map(|i| a[i].abs_diff(b[i])).max().unwrap_or(0);
            if d > 0 {
                stats.above0 += 1;
            }
            if d > 1 {
                stats.above1 += 1;
            }
            if d > 16 {
                stats.above16 += 1;
            }
            stats.max_delta = stats.max_delta.max(d);
        }
    }
    stats
}

fn text_exclude_boxes_from_doc(
    doc: &Document,
    origin: (f64, f64),
    scale: f64,
    bounds: (u32, u32),
) -> Vec<(u32, u32, u32, u32)> {
    let mut boxes = Vec::new();
    fn walk(
        doc: &Document,
        id: &str,
        ox: f64,
        oy: f64,
        origin: (f64, f64),
        scale: f64,
        bounds: (u32, u32),
        out: &mut Vec<(u32, u32, u32, u32)>,
    ) {
        let Some(node) = doc.nodes.get(id) else {
            return;
        };
        if !node.visible {
            return;
        }
        let x = ox + node.transform.0[4];
        let y = oy + node.transform.0[5];
        if node.kind == "text" {
            let x0 = (((x - origin.0 - 6.0) * scale).floor().max(0.0)) as u32;
            let y0 = (((y - origin.1 - 6.0) * scale).floor().max(0.0)) as u32;
            let x1 = (((x + node.width - origin.0 + 24.0) * scale)
                .ceil()
                .clamp(0.0, f64::from(bounds.0))) as u32;
            let y1 = (((y + node.height - origin.1 + 8.0) * scale)
                .ceil()
                .clamp(0.0, f64::from(bounds.1))) as u32;
            if x1 > x0 && y1 > y0 {
                out.push((x0, y0, x1 - x0, y1 - y0));
            }
        }
        for child in &node.children {
            walk(doc, child, x, y, origin, scale, bounds, out);
        }
    }
    for root_id in &doc.pages[0].children {
        walk(doc, root_id, 0.0, 0.0, origin, scale, bounds, &mut boxes);
    }
    boxes
}

fn export_sketchtool_page(
    sketchtool: &Path,
    sketch_path: &Path,
    page_name: &str,
    scale: u32,
) -> (RgbaBuf, String) {
    let dir = std::env::temp_dir().join(format!(
        "futureox-891-{}-{}-{scale}x-{}",
        sketch_path.file_stem().unwrap().to_string_lossy(),
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let status = Command::new(sketchtool)
        .args([
            "export",
            "pages",
            sketch_path.to_str().unwrap(),
            &format!("--output={}", dir.display()),
            &format!("--scales={scale}"),
            "--formats=png",
        ])
        .status()
        .expect("run sketchtool");
    assert!(
        status.success(),
        "sketchtool failed on {}",
        sketch_path.display()
    );
    let suffix = if scale == 1 {
        format!("{page_name}.png")
    } else {
        format!("{page_name}@{scale}x.png")
    };
    let png_bytes = std::fs::read(dir.join(&suffix))
        .unwrap_or_else(|_| panic!("missing exported {suffix} in {}", dir.display()));
    let _ = std::fs::remove_dir_all(&dir);
    let sha = sha256_hex(&png_bytes);
    let (raw, interlaced) = decode_png_rgba8_and_interlace(&png_bytes);
    assert!(!interlaced);
    (composite_over_white(&raw), sha)
}

#[cfg(unix)]
#[test]
fn adam7_interlaced_sketch_previews_decode_cleanly_via_png_crate() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let (fav_img, fav_interlaced, fav_sha) = read_sketch_preview_from_archive(
        &root.join("testing/fixtures/sketch-public-20261105/ui-design-kit/WFP Favicons.sketch"),
    );
    assert!(
        fav_interlaced,
        "WFP Favicons preview.png must be Adam7 interlaced"
    );
    assert_eq!((fav_img.width, fav_img.height), (1361, 1702));
    assert_eq!(
        fav_sha,
        "228a365b1154c54025914b02575e4ef5ba5360b263ce3688f165cad962d68c2a"
    );

    let (sem_img, sem_interlaced, sem_sha) = read_sketch_preview_from_archive(
        &root.join(
            "testing/fixtures/sketch-public-20261105/semantic-ui-kit-for-sketch/semantic-ui-kit.sketch",
        ),
    );
    assert!(
        sem_interlaced,
        "semantic-ui-kit preview.png must be Adam7 interlaced"
    );
    assert_eq!((sem_img.width, sem_img.height), (718, 746));
    assert_eq!(
        sem_sha,
        "c0c6ba27842d08c8dc64cc1d2a0f03cdcd3045ca402d595a356d9a074c58be5f"
    );
}

#[cfg(unix)]
#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires actual GPU host")]
async fn sketch_5_icon_fixtures_1x_2x_cpu_metal_and_sketchtool_parity() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let noto = include_bytes!("../../../../frontend/design-client/public/fonts/NotoSansSC.ttf");
    let mut gpu = NativeGpu::new(Backends::PRIMARY).await.expect("NativeGpu");
    let sketchtool =
        Path::new("/Applications/Sketch.app/Contents/Resources/sketchtool/bin/sketchtool");
    let has_sketchtool = sketchtool.is_file();

    struct FixtureSpec {
        label: &'static str,
        path: PathBuf,
        optional: bool,
        interlaced_preview: bool,
        origin_1x: (f64, f64),
        size_1x: (u32, u32),
        roi_1x: (u32, u32, u32, u32),
        exclude_text: bool,
        extra_exclude_1x: Vec<(u32, u32, u32, u32)>,
        expected_preview_1x: Option<(u32, u8)>,
        expected_sketchtool_max_above16_pct: f64,
    }

    let specs = vec![
        FixtureSpec {
            label: "camping.sketch",
            path: PathBuf::from(
                "/Users/Apple/Downloads/Futureox-public-design-samples-20261104.s6PFHY/camping.sketch",
            ),
            optional: true,
            interlaced_preview: false,
            origin_1x: (1.0, 0.0),
            size_1x: (24, 24),
            roi_1x: (0, 0, 24, 24),
            exclude_text: false,
            extra_exclude_1x: vec![],
            expected_preview_1x: Some((0, 14)),
            expected_sketchtool_max_above16_pct: 0.50,
        },
        FixtureSpec {
            label: "Emergency icons.sketch",
            path: root
                .join("testing/fixtures/sketch-public-20261105/ui-design-kit/Emergency icons.sketch"),
            optional: false,
            interlaced_preview: false,
            origin_1x: (141.0, 682.0),
            size_1x: (63, 58),
            roi_1x: (0, 0, 63, 58),
            exclude_text: false,
            extra_exclude_1x: vec![],
            expected_preview_1x: Some((3, 20)),
            expected_sketchtool_max_above16_pct: 0.10,
        },
        FixtureSpec {
            label: "[Legacy] WFP Icons.sketch",
            path: root.join(
                "testing/fixtures/sketch-public-20261105/ui-design-kit/[Legacy] WFP Icons.sketch",
            ),
            optional: false,
            interlaced_preview: false,
            origin_1x: (0.0, 0.0),
            size_1x: (500, 300),
            roi_1x: (360, 115, 81, 81),
            exclude_text: false,
            extra_exclude_1x: vec![],
            expected_preview_1x: Some((0, 15)),
            expected_sketchtool_max_above16_pct: 0.10,
        },
        FixtureSpec {
            label: "WFP Favicons.sketch",
            path: root
                .join("testing/fixtures/sketch-public-20261105/ui-design-kit/WFP Favicons.sketch"),
            optional: false,
            interlaced_preview: true,
            origin_1x: (500.0, 24.0),
            size_1x: (1361, 1702),
            roi_1x: (0, 310, 1361, 1392),
            exclude_text: true,
            extra_exclude_1x: vec![(176, 1287, 76, 76)],
            expected_preview_1x: None,
            expected_sketchtool_max_above16_pct: 0.10,
        },
        FixtureSpec {
            label: "semantic-ui-kit.sketch",
            path: root.join(
                "testing/fixtures/sketch-public-20261105/semantic-ui-kit-for-sketch/semantic-ui-kit.sketch",
            ),
            optional: false,
            interlaced_preview: true,
            origin_1x: (-94.0, -46.0),
            size_1x: (718, 746),
            roi_1x: (0, 0, 718, 746),
            exclude_text: true,
            extra_exclude_1x: vec![],
            expected_preview_1x: None,
            expected_sketchtool_max_above16_pct: 0.10,
        },
    ];

    for spec in &specs {
        if !spec.path.is_file() {
            assert!(
                spec.optional,
                "missing committed fixture {}",
                spec.path.display()
            );
            continue;
        }
        let bytes = std::fs::read(&spec.path).unwrap();
        let file_sha = sha256_hex(&bytes);
        let (preview_raw, interlaced, prev_sha) = read_sketch_preview_from_archive(&spec.path);
        assert_eq!(interlaced, spec.interlaced_preview, "{}", spec.label);
        assert_eq!(
            (preview_raw.width, preview_raw.height),
            spec.size_1x,
            "{}",
            spec.label
        );
        let preview = composite_over_white(&preview_raw);

        let doc = import_sketch_report(&bytes).expect("import sketch").document;
        let mut doc_json = serde_json::to_value(&doc).unwrap();
        doc_json["pages"][0]["background"] = json!("#ffffff");
        let page_id = doc.pages[0].id.clone();

        let mut engine = Engine::new();
        engine.load_font(noto).unwrap();
        engine.load_document(&doc_json.to_string()).unwrap();

        for scale in [1u32, 2u32] {
            let sf = f64::from(scale);
            let (w, h) = (spec.size_1x.0 * scale, spec.size_1x.1 * scale);
            let opts = RenderOptions {
                page_id: page_id.clone(),
                width: w,
                height: h,
                view: View {
                    x: -spec.origin_1x.0 * sf,
                    y: -spec.origin_1x.1 * sf,
                    zoom: sf,
                },
                transparent: false,
                grid: false,
                pixel_preview: None,
                animation: None,
                raster_profile: RasterProfile::Analytic,
                interactive_effects: false,
                checkerboard: false,
            };
            fn render_cpu_bounded(engine: &mut Engine, opts: &RenderOptions) -> Vec<u8> {
                if u64::from(opts.width) * u64::from(opts.height) <= 8_388_608
                    && opts.width <= 8192
                    && opts.height <= 8192
                {
                    return engine.render(opts).expect("cpu render");
                }
                let (w, h) = (opts.width, opts.height);
                let mut full = vec![0u8; (w * h * 4) as usize];
                if h >= w {
                    let mid = h / 2;
                    for (ty, th) in [(0, mid), (mid, h - mid)] {
                        let mut sub = opts.clone();
                        sub.height = th;
                        sub.view.y = opts.view.y - f64::from(ty);
                        let part = render_cpu_bounded(engine, &sub);
                        let dst = (ty * w * 4) as usize;
                        full[dst..dst + part.len()].copy_from_slice(&part);
                    }
                } else {
                    let mid = w / 2;
                    for (tx, tw) in [(0, mid), (mid, w - mid)] {
                        let mut sub = opts.clone();
                        sub.width = tw;
                        sub.view.x = opts.view.x - f64::from(tx);
                        let part = render_cpu_bounded(engine, &sub);
                        for row in 0..h {
                            let src = (row * tw * 4) as usize;
                            let dst = ((row * w + tx) * 4) as usize;
                            full[dst..dst + (tw * 4) as usize]
                                .copy_from_slice(&part[src..src + (tw * 4) as usize]);
                        }
                    }
                }
                full
            }
            let cpu_rgba = render_cpu_bounded(&mut engine, &opts);
            fn render_metal_bounded(
                gpu: &mut NativeGpu,
                engine: &mut Engine,
                opts: &RenderOptions,
            ) -> Vec<u8> {
                if let Ok(scene) = engine.compile_gpu(opts)
                    && let Ok(res) = gpu.render(&scene)
                {
                    return res.rgba;
                }
                let mut cache = TileCache::new();
                if let Ok(res) = cache.render(gpu, engine, opts) {
                    return res.rgba;
                }
                let (w, h) = (opts.width, opts.height);
                assert!(
                    w > 16 || h > 8,
                    "Metal slice ({w}x{h}) still exceeded per-pass admission"
                );
                let mut full = vec![0u8; (w * h * 4) as usize];
                if h >= w && h > 8 {
                    let mid = h / 2;
                    for (ty, th) in [(0, mid), (mid, h - mid)] {
                        let mut sub = opts.clone();
                        sub.height = th;
                        sub.view.y = opts.view.y - f64::from(ty);
                        let part = render_metal_bounded(gpu, engine, &sub);
                        let dst = (ty * w * 4) as usize;
                        full[dst..dst + part.len()].copy_from_slice(&part);
                    }
                } else {
                    let mid = w / 2;
                    for (tx, tw) in [(0, mid), (mid, w - mid)] {
                        let mut sub = opts.clone();
                        sub.width = tw;
                        sub.view.x = opts.view.x - f64::from(tx);
                        let part = render_metal_bounded(gpu, engine, &sub);
                        for row in 0..h {
                            let src = (row * tw * 4) as usize;
                            let dst = ((row * w + tx) * 4) as usize;
                            full[dst..dst + (tw * 4) as usize]
                                .copy_from_slice(&part[src..src + (tw * 4) as usize]);
                        }
                    }
                }
                full
            }
            let metal_rgba = render_metal_bounded(&mut gpu, &mut engine, &opts);

            let mut cpu_metal_diff = 0usize;
            let mut cpu_metal_max = 0u8;
            for (a, b) in cpu_rgba.chunks_exact(4).zip(metal_rgba.chunks_exact(4)) {
                let d = (0..4).map(|c| a[c].abs_diff(b[c])).max().unwrap();
                if d > 0 {
                    cpu_metal_diff += 1;
                }
                cpu_metal_max = cpu_metal_max.max(d);
            }
            let metal_sha = sha256_hex(&metal_rgba);
            let metal_img = RgbaBuf {
                width: w,
                height: h,
                rgba: metal_rgba,
            };

            let roi = (
                spec.roi_1x.0 * scale,
                spec.roi_1x.1 * scale,
                spec.roi_1x.2 * scale,
                spec.roi_1x.3 * scale,
            );
            let mut excludes: Vec<(u32, u32, u32, u32)> = spec
                .extra_exclude_1x
                .iter()
                .map(|&(x, y, rw, rh)| (x * scale, y * scale, rw * scale, rh * scale))
                .collect();
            if spec.exclude_text {
                excludes.extend(text_exclude_boxes_from_doc(
                    &doc,
                    spec.origin_1x,
                    sf,
                    (w, h),
                ));
            }

            if scale == 1 {
                let prev_stats = compare_roi_masked(&metal_img, &preview, roi, &excludes);
                eprintln!(
                    "ICON891_PREVIEW file={:?} file_sha={} prev_sha={} metal_sha={} interlaced={} size={}x{} cpu_metal_diff={} cpu_metal_max={} roi_px={} >0={} >1={} >16={} max={}",
                    spec.label,
                    &file_sha[..16],
                    &prev_sha[..16],
                    &metal_sha[..16],
                    interlaced,
                    w,
                    h,
                    cpu_metal_diff,
                    cpu_metal_max,
                    prev_stats.pixels,
                    prev_stats.above0,
                    prev_stats.above1,
                    prev_stats.above16,
                    prev_stats.max_delta
                );
                if let Some((exp_above16, exp_max)) = spec.expected_preview_1x {
                    assert_eq!(
                        prev_stats.above16, exp_above16,
                        "{} preview >16",
                        spec.label
                    );
                    assert_eq!(prev_stats.max_delta, exp_max, "{} preview max", spec.label);
                }
            }

            assert_eq!(
                cpu_metal_max, 0,
                "{} {scale}x CPU vs Metal max={cpu_metal_max} (diff={cpu_metal_diff})",
                spec.label
            );

            if has_sketchtool {
                let (st_img, st_sha) =
                    export_sketchtool_page(sketchtool, &spec.path, "Page 1", scale);
                assert_eq!(
                    (st_img.width, st_img.height),
                    (w, h),
                    "{} {scale}x sketchtool size",
                    spec.label
                );
                let st_stats = compare_roi_masked(&metal_img, &st_img, roi, &excludes);
                let pct =
                    100.0 * f64::from(st_stats.above16) / f64::from(st_stats.pixels.max(1));
                eprintln!(
                    "ICON891_SKETCHTOOL file={:?} scale={scale}x st_sha={} metal_sha={} cpu_metal_diff={} cpu_metal_max={} roi_px={} >0={} >1={} >16={} ({pct:.4}%) max={}",
                    spec.label,
                    &st_sha[..16],
                    &metal_sha[..16],
                    cpu_metal_diff,
                    cpu_metal_max,
                    st_stats.pixels,
                    st_stats.above0,
                    st_stats.above1,
                    st_stats.above16,
                    st_stats.max_delta
                );
                assert!(
                    pct <= spec.expected_sketchtool_max_above16_pct,
                    "{} {scale}x vs sketchtool >16={pct:.4}% exceeded {}%",
                    spec.label,
                    spec.expected_sketchtool_max_above16_pct
                );
            }
        }
    }
}
