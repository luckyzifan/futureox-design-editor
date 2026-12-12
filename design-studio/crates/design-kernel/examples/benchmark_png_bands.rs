//! Measurement-only example: repeated straight-sRGB8 band reads over one large
//! PNG with one decoder per band, exactly like the production hydration band
//! path. Timing excludes fixture construction; the total pixel hash must match
//! across binaries before any timing comparison is accepted. Prints JSON only.
use base64::Engine as _;
use futureox_design_kernel::color::{ColorSettings, ColorSpace};
use futureox_design_kernel::image_rows::Decoder;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Instant;

const MAX_BAND_PIXELS: u64 = 8_388_608;

fn encode_png(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        let mut image = vec![0u8; width as usize * height as usize * 3];
        for y in 0..height {
            for x in 0..width {
                let i = (y as usize * width as usize + x as usize) * 3;
                image[i] = (u64::from(x) * 255 / u64::from(width - 1)) as u8;
                image[i + 1] = (u64::from(y) * 255 / u64::from(height - 1)) as u8;
                image[i + 2] = (((((x / 16) ^ (y / 16)) & 1) * 48) + ((x % 16) * 4)) as u8;
            }
        }
        writer.write_image_data(&image).unwrap();
    }
    bytes
}

fn band_layout(width: u32, height: u32) -> Vec<(u32, u32)> {
    let rows = (MAX_BAND_PIXELS / u64::from(width)) as u32;
    let mut bands = Vec::new();
    let mut y = 0;
    while y < height {
        let h = rows.min(height - y);
        bands.push((y, h));
        y += h;
    }
    bands
}

fn run_scenario(name: &str, width: u32, height: u32, measured_passes: usize) -> Value {
    let png = encode_png(width, height);
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&png)
    );
    let encoded_bytes = png.len();
    drop(png);
    let layout = band_layout(width, height);
    let settings = ColorSettings { document_space: ColorSpace::Srgb, ..Default::default() };
    let mut warmup = 0.;
    let mut measured = Vec::new();
    let mut hash = String::new();
    let mut pixels = 0;
    let mut rows_inflated = Vec::new();
    let mut rows_inflated_total = 0;
    for pass in 0..=measured_passes {
        let start = Instant::now();
        let mut digest = Sha256::new();
        pixels = 0;
        rows_inflated = Vec::new();
        rows_inflated_total = 0;
        for &(y, h) in &layout {
            let mut decoder = Decoder::new(&uri, Some(settings)).unwrap();
            let band = decoder.straight_srgb8_band(y, h).unwrap();
            assert_eq!(band.len(), width as usize * h as usize * 4, "band {y}+{h} size");
            let rows = decoder.rows_inflated_last_band();
            assert!(rows >= h && rows <= height, "band {y}+{h} inflated {rows} rows");
            digest.update(&band);
            pixels += band.len() / 4;
            rows_inflated.push(rows);
            rows_inflated_total += rows;
        }
        let ms = start.elapsed().as_secs_f64() * 1000.;
        if pass == 0 {
            warmup = ms;
        } else {
            measured.push(ms);
        }
        hash = digest.finalize().iter().map(|b| format!("{b:02x}")).collect();
    }
    json!({
        "name": name,
        "width": width,
        "height": height,
        "bandRows": layout[0].1,
        "bands": layout.iter().map(|&(y, h)| json!({"y": y, "h": h})).collect::<Vec<_>>(),
        "encodedBytes": encoded_bytes,
        "uriBytes": uri.len(),
        "pixels": pixels,
        "rowsInflatedPerBand": rows_inflated,
        "rowsInflatedTotal": rows_inflated_total,
        "warmupMs": warmup,
        "measuredMs": measured,
        "totalHash": hash,
    })
}

fn main() {
    let scenarios = vec![
        run_scenario("4096x6000", 4096, 6000, 2),
        run_scenario("8192x6000", 8192, 6000, 2),
    ];
    println!("{}", json!({"benchmark": "png_bands", "scenarios": scenarios}));
}
