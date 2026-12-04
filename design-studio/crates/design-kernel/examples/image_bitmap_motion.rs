//! Image-bitmap slice on the two real pictures inside 117.sketch.
//! Not a product entry point. Release only:
//! IMAGE_BITMAP_MOTION=1 IMAGE_BITMAP_SKETCH=/path/117.sketch \
//! cargo run --release -p futureox-design-kernel --example image_bitmap_motion
//!
//! Scope: CPU analytic `render_unretained` of those bitmaps. Not hardware
//! WebGPU, Metal, Electron, or a desktop FPS number.
use base64::Engine as _;
use futureox_design_kernel::paint::Images;
use futureox_design_kernel::{Engine, RenderOptions};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::time::Instant;

fn main() {
    if std::env::var("IMAGE_BITMAP_MOTION").ok().as_deref() != Some("1") {
        eprintln!("set IMAGE_BITMAP_MOTION=1");
        return;
    }
    let Ok(sketch) = std::env::var("IMAGE_BITMAP_SKETCH") else {
        eprintln!("set IMAGE_BITMAP_SKETCH to the real 117.sketch zip");
        return;
    };
    let bytes = std::fs::read(&sketch).unwrap_or_else(|error| panic!("read {sketch}: {error}"));
    assert_eq!(bytes.len(), 5_013_257, "117.sketch size");
    let digest: String = Sha256::digest(&bytes).iter().map(|byte| format!("{byte:02x}")).collect();
    assert_eq!(
        digest,
        "d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70"
    );
    let (small, large) = sketch_pngs(&bytes);
    let small_uri = data_uri(&small);
    let large_uri = data_uri(&large);
    let mut images = Images::default();
    let decode_started = Instant::now();
    let small_surface = images.image(&small_uri).expect("decode 736");
    let large_surface = images.image(&large_uri).expect("decode 1920");
    let decode_ms = ms(decode_started);
    let decode_again = Instant::now();
    let small_hit = images.image(&small_uri).unwrap();
    let large_hit = images.image(&large_uri).unwrap();
    let decode_hit_ms = ms(decode_again);
    assert!(std::sync::Arc::ptr_eq(&small_surface, &small_hit));
    assert!(std::sync::Arc::ptr_eq(&large_surface, &large_hit));
    eprintln!(
        "decode_ms={decode_ms:.3} decode_hit_ms={decode_hit_ms:.3} small={}x{} large={}x{} resident_pixels={}",
        small_surface.rect.w,
        small_surface.rect.h,
        large_surface.rect.w,
        large_surface.rect.h,
        images.resident_pixels()
    );

    let document = json!({
        "schemaVersion": 5,
        "id": "image-bitmap-motion",
        "name": "117 image bitmaps",
        "pages": [{ "id": "p", "name": "p", "children": ["bg", "fg"], "background": "#ffffff" }],
        "nodes": {
            "bg": {
                "id": "bg", "kind": "rectangle", "width": 1920.0, "height": 1080.0,
                "fills": [{ "kind": "image", "color": "#000000", "image": small_uri, "fit": "cover", "opacity": 1 }]
            },
            "fg": {
                "id": "fg", "kind": "rectangle", "width": 1393.0, "height": 762.819580078125,
                "transform": [1, 0, 0, 1, 0.0, 90.6031494140625],
                "fills": [{ "kind": "image", "color": "#000000", "image": large_uri, "fit": "cover", "opacity": 1 }]
            }
        }
    });
    let json_doc = document.to_string();
    let mut engine = Engine::new();
    engine.load_document(&json_doc).unwrap();
    let cold = timed(&mut engine, 0.0, 0.0, 1.0);
    eprintln!(
        "cold_unretained_ms={:.3} cold_hash={} cold_bytes={}",
        cold.0, cold.1, cold.2
    );
    let mut pan_ms = Vec::new();
    let mut pan_hash = Vec::new();
    for step in 1..=8 {
        let x = step as f64 * 0.125;
        let y = step as f64 * 0.0625;
        let (elapsed, hash, _) = timed(&mut engine, -x, -y, 1.0);
        pan_ms.push(elapsed);
        pan_hash.push(hash);
    }
    let mut zoom_ms = Vec::new();
    let mut zoom_hash = Vec::new();
    for zoom in [0.5, 0.8, 1.25, 2.0, 1.0] {
        let (elapsed, hash, _) = timed(&mut engine, -0.375, -0.125, zoom);
        zoom_ms.push(elapsed);
        zoom_hash.push(hash);
    }
    let mut integer_ms = Vec::new();
    let mut integer_hash = Vec::new();
    for step in 1..=4 {
        let (elapsed, hash, _) = timed(&mut engine, -16.0 * step as f64, -8.0 * step as f64, 1.0);
        integer_ms.push(elapsed);
        integer_hash.push(hash);
    }
    let repeat = timed(&mut engine, -64.0, -32.0, 1.0);
    eprintln!(
        "{}",
        json!({
            "scope": "CPU analytic render_unretained of the two 117.sketch bitmaps. Not hardware WebGPU, Metal, Electron, or desktop FPS.",
            "sha": digest,
            "decodeMs": decode_ms,
            "decodeHitMs": decode_hit_ms,
            "coldMs": cold.0,
            "coldHash": cold.1,
            "fractionalPanMs": pan_ms,
            "fractionalPanHash": pan_hash,
            "zoomMs": zoom_ms,
            "zoomHash": zoom_hash,
            "integerPanMs": integer_ms,
            "integerPanHash": integer_hash,
            "integerRepeatMs": repeat.0,
            "integerRepeatHash": repeat.1
        })
    );
}

fn timed(engine: &mut Engine, x: f64, y: f64, zoom: f64) -> (f64, String, usize) {
    let started = Instant::now();
    let frame = engine
        .render_unretained(&options(x, y, zoom))
        .expect("render");
    let elapsed = ms(started);
    (elapsed, format!("{:016x}", fnv(&frame)), frame.len())
}

fn fnv(data: &[u8]) -> u64 {
    let mut hash = 0xcbf29ce484222325u64;
    for byte in data {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn options(x: f64, y: f64, zoom: f64) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": "p",
        "width": 1024,
        "height": 768,
        "view": { "x": x, "y": y, "zoom": zoom },
        "transparent": false,
        "grid": false,
        "rasterProfile": "analytic"
    }))
    .unwrap()
}

fn ms(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1000.0
}

fn data_uri(png: &[u8]) -> String {
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    )
}

fn sketch_pngs(bytes: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).expect("zip");
    let mut small = Vec::new();
    let mut large = Vec::new();
    for index in 0..archive.len() {
        let mut file = archive.by_index(index).expect("entry");
        let name = file.name().expect("zip name").into_owned();
        if name.ends_with("9c40a26e1637662d682b4220697f7f1ff0d25616.png") {
            file.read_to_end(&mut small).unwrap();
        } else if name.ends_with("6bb792bdf1898b7ae3e050dc1a8040b88ca270f3.png") {
            file.read_to_end(&mut large).unwrap();
        }
    }
    assert_eq!(small.len(), 577_608);
    assert_eq!(large.len(), 2_375_489);
    (small, large)
}
