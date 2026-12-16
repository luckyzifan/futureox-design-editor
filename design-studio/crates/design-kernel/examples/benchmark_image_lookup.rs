//! Same-host baseline for decoded-image lookups keyed by long inline asset
//! URIs. Timings exclude fixture construction and hashing. Compare the frame
//! and surface hashes across binaries before accepting a speed change.
//!
//! `cargo run --locked --profile desktop-dev -p futureox-design-kernel
//!   --example benchmark_image_lookup -- [--filter=scene]`
use base64::Engine as _;
use futureox_design_kernel::paint::Images;
use futureox_design_kernel::renderer::RenderOptions;
use futureox_design_kernel::{Engine, View};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{hint::black_box, time::Instant};

const VIEW: u32 = 336;
const OFFSETS: [f64; 4] = [0., 0.25, 0.5, 0.75];

#[derive(Clone, Copy)]
enum ImageSet {
    None,
    /// Every rectangle references the same long asset.
    Same(usize),
    /// Every rectangle references its own long asset.
    Distinct(usize),
}

fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn data_uri(png: &[u8]) -> String {
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    )
}

/// Incompressible RGB noise: every asset is distinct and stays long after
/// PNG encoding, unlike a solid or gradient plate.
fn noise_png(seed: u64) -> Vec<u8> {
    let (w, h) = (160u32, 160u32);
    let mut state = seed | 1;
    let mut data = Vec::with_capacity((w * h * 3) as usize);
    for _ in 0..w * h {
        for _ in 0..3 {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            data.push(state as u8);
        }
    }
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, w, h);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&data)
            .unwrap();
    }
    bytes
}

fn document(images: ImageSet, solids: usize, shared: &str, distinct: &[String]) -> String {
    let image_count = match images {
        ImageSet::None => 0,
        ImageSet::Same(n) | ImageSet::Distinct(n) => n,
    };
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    for i in 0..image_count + solids {
        let id = format!("n{i}");
        let fill = if i < image_count {
            let uri = match images {
                ImageSet::Same(_) => shared,
                ImageSet::Distinct(_) => distinct.get(i).map_or(shared, String::as_str),
                ImageSet::None => unreachable!(),
            };
            json!({"kind":"image","color":"#000000","image":uri,"fit":"cover"})
        } else {
            json!({"kind":"solid","color":"#7865cb","opacity":1})
        };
        roots.push(id.clone());
        nodes.insert(
            id.clone(),
            json!({"id":id,"kind":"rectangle","transform":[1,0,0,1,(i%8)*40,(i/8)*40],
                "width":32,"height":24,"fills":[fill]}),
        );
    }
    json!({"schemaVersion":1,"id":"bench","name":"Image lookup","pages":[{"id":"p","name":"p","background":"#102030","children":roots}],"nodes":nodes})
        .to_string()
}

fn options(zoom: f64) -> RenderOptions {
    RenderOptions {
        page_id: "p".into(),
        width: VIEW,
        height: VIEW,
        view: View { x: 0., y: 0., zoom },
        transparent: false,
        checkerboard: false,
        interactive_effects: false,
        grid: false,
        pixel_preview: None,
        animation: None,
        raster_profile: futureox_design_kernel::fidelity::RasterProfile::Analytic,
    }
}

#[allow(clippy::too_many_arguments)]
fn measure_scene(
    name: &str,
    images: ImageSet,
    solids: usize,
    zoom: f64,
    mips: bool,
    shared: &str,
    distinct: &[String],
) -> Result<Value, String> {
    let document = document(images, solids, shared, distinct);
    let mut engine = Engine::new();
    engine.load_document(&document)?;
    engine.set_image_mips(mips);
    let mut options = options(zoom);
    let mut frames = Vec::new();
    let mut samples = Vec::new();
    for i in 0..35 {
        options.view.x = -OFFSETS[i % OFFSETS.len()];
        let start = Instant::now();
        let pixels = engine.render(&options)?;
        let elapsed = start.elapsed().as_secs_f64() * 1000.;
        if i >= 4 {
            samples.push(elapsed);
            frames.extend(pixels);
        }
    }
    samples.sort_by(f64::total_cmp);
    Ok(json!({
        "scene": name,
        "imageRects": match images { ImageSet::None => 0, ImageSet::Same(n) | ImageSet::Distinct(n) => n },
        "solidRects": solids,
        "zoom": zoom,
        "mips": mips,
        "p50Ms": (samples[samples.len()/2 - 1] + samples[samples.len()/2]) / 2.,
        "p95Ms": samples[(samples.len()*95).div_ceil(100) - 1],
        "maxMs": samples[samples.len() - 1],
        "samples": samples.len(),
        "framesSha256": hash(&frames),
        "frameBytes": frames.len(),
    }))
}

fn measure_lookup(name: &str, uri: &str, level: u32) -> Result<Value, String> {
    let mut images = Images::default();
    images.set_mip_enabled(true);
    let first = images.image_at(uri, level)?;
    for _ in 0..8 {
        black_box(images.image_at(uri, level)?);
    }
    let mut times = Vec::new();
    for _ in 0..65 {
        let start = Instant::now();
        for _ in 0..16 {
            black_box(images.image_at(uri, level)?);
        }
        times.push(start.elapsed().as_secs_f64() * 1_000_000. / 16.);
    }
    times.sort_by(f64::total_cmp);
    Ok(json!({
        "lookup": name,
        "level": level,
        "p50Us": times[times.len()/2],
        "p95Us": times[(times.len()*95).div_ceil(100) - 1],
        "residentPixels": images.resident_pixels(),
        "surfaceSha256": hash(
            &first
                .pixels
                .iter()
                .flat_map(|pixel| pixel.0.iter().flat_map(|channel| channel.to_bits().to_ne_bytes()))
                .collect::<Vec<u8>>(),
        ),
    }))
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let filter = std::env::args().find_map(|a| a.strip_prefix("--filter=").map(str::to_owned));
    let screenshot = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../docs/assets/workspace.png"))?;
    let reader = png::Decoder::new(std::io::Cursor::new(&screenshot)).read_info()?;
    let (width, height) = (reader.info().width, reader.info().height);
    let shared = data_uri(&screenshot);
    let distinct = (0..64).map(|i| data_uri(&noise_png(i + 1))).collect::<Vec<_>>();
    let scenes: [(&str, ImageSet, usize, f64, bool); 8] = [
        ("solid-64", ImageSet::None, 64, 1., false),
        ("same-1", ImageSet::Same(1), 0, 1., false),
        ("same-8", ImageSet::Same(8), 0, 1., false),
        ("same-64", ImageSet::Same(64), 0, 1., false),
        ("mixed-8-56", ImageSet::Same(8), 56, 1., false),
        ("distinct-64", ImageSet::Distinct(64), 0, 1., false),
        ("mips-same-8", ImageSet::Same(8), 0, 0.25, true),
        ("mips-distinct-64", ImageSet::Distinct(64), 0, 0.25, true),
    ];
    let mut rows = Vec::new();
    for (name, images, solids, zoom, mips) in scenes {
        if filter.as_deref().is_some_and(|f| f != name) {
            continue;
        }
        rows.push(measure_scene(name, images, solids, zoom, mips, &shared, &distinct)?);
    }
    let lookups = vec![
        measure_lookup("screenshot", &shared, 0)?,
        measure_lookup("screenshot", &shared, 3)?,
    ];
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "profile": if cfg!(debug_assertions) {"debug"} else {"release"},
            "arch": std::env::consts::ARCH,
            "screenshot": {"width": width, "height": height, "pngBytes": screenshot.len(), "uriChars": shared.len()},
            "noise": {"uriChars": distinct[0].len()},
            "rows": rows,
            "lookups": lookups,
            "scope": "Native CPU software rasterization, 336x336, Analytic, fractional pan frames; PNG encoding excluded"
        }))?
    );
    Ok(())
}
