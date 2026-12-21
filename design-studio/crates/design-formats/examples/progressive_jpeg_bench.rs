//! Reproducible progressive JPEG encoder benchmark for the opt-in
//! `progressive_jpeg` export path (`encode_progressive_jpeg`).
//!
//! Generates deterministic flat / UI / photo-like / noise RGB8 fixtures at
//! 512x512, 1024x1024 and 1920x1080, times quality 80 and 100 encodes, and
//! prints median/min/max wall milliseconds plus the encoded length and a
//! 64-bit FNV-1a digest for byte-parity comparison across builds.
//!
//! Usage:
//!   cargo run --locked --offline --profile desktop-dev \
//!     -p futureox-design-formats --example progressive_jpeg_bench -- [rounds] [dump_dir]

use futureox_design_formats::jpeg::encode_progressive_jpeg;
use std::time::Instant;

fn generate_image(kind: &str, width: usize, height: usize) -> Vec<u8> {
    let mut rgb = vec![0u8; width * height * 3];
    let mut seed: u32 = 0x9E37_79B9;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed
    };
    for y in 0..height {
        for x in 0..width {
            let at = (y * width + x) * 3;
            let (r, g, b);
            match kind {
                "flat" => {
                    let in_card =
                        x > width / 4 && x < width * 3 / 4 && y > height / 5 && y < height * 4 / 5;
                    if in_card {
                        (r, g, b) = (124, 92, 215);
                    } else {
                        (r, g, b) = (245, 245, 247);
                    }
                }
                "ui" => {
                    let cell_x = x % 240;
                    let cell_y = y % 160;
                    if x % 240 < 3 || y % 160 < 3 {
                        (r, g, b) = (210, 214, 222);
                    } else if cell_y > 20 && cell_y < 70 && cell_x > 16 && cell_x < 224 {
                        if (cell_x / 3 + cell_y / 2) % 5 == 0 && cell_y < 54 {
                            (r, g, b) = (30, 32, 38);
                        } else {
                            let v = 250 - ((x / 16 + y / 16) % 8) as u8;
                            (r, g, b) = (v, v, 252);
                        }
                    } else if cell_y >= 90 && cell_y < 140 && cell_x > 20 && cell_x < 220 {
                        let t = ((x + y) % 32) as u8 * 6;
                        (r, g, b) = (40 + t, 110 + t / 2, 210 - t / 2);
                    } else {
                        (r, g, b) = (240, 242, 245);
                    }
                }
                "photo" => {
                    let xf = x as f64 / width as f64;
                    let yf = y as f64 / height as f64;
                    let wave = ((xf * 17.0 + (yf * 9.0).sin() * 2.0).sin() * 0.5 + 0.5) * 160.0
                        + ((yf * 23.0 + xf * 5.0).cos() * 0.5 + 0.5) * 70.0;
                    let n = ((next() & 15) as f64) - 7.5;
                    let r = (110.0 + wave * 0.55 + n * 0.6).clamp(0.0, 255.0) as u8;
                    let g = (70.0 + wave * 0.9 + n).clamp(0.0, 255.0) as u8;
                    let b =
                        (40.0 + (1.0 - yf) * 120.0 + wave * 0.4 + n * 0.5).clamp(0.0, 255.0) as u8;
                    rgb[at] = r;
                    rgb[at + 1] = g;
                    rgb[at + 2] = b;
                    continue;
                }
                "noise" => {
                    let v = next();
                    (r, g, b) = (
                        (v & 255) as u8,
                        ((v >> 8) & 255) as u8,
                        ((v >> 16) & 255) as u8,
                    );
                }
                other => panic!("unknown fixture kind: {other}"),
            }
            rgb[at] = r;
            rgb[at + 1] = g;
            rgb[at + 2] = b;
        }
    }
    rgb
}

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let rounds: usize = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(5);
    let dump_dir = args.get(2).cloned();
    for (label, width, height) in [
        ("512x512", 512usize, 512usize),
        ("1024x1024", 1024, 1024),
        ("1920x1080", 1920, 1080),
    ] {
        for kind in ["flat", "ui", "photo", "noise"] {
            let rgb = generate_image(kind, width, height);
            for quality in [80u8, 100u8] {
                // Warm up caches/code before timing.
                let warm =
                    encode_progressive_jpeg(&rgb, width as u32, height as u32, quality).unwrap();
                let mut times = Vec::with_capacity(rounds);
                let mut len = warm.len();
                let mut hash = fnv1a(&warm);
                for _ in 0..rounds {
                    let start = Instant::now();
                    let out = encode_progressive_jpeg(&rgb, width as u32, height as u32, quality)
                        .unwrap();
                    times.push(start.elapsed().as_secs_f64() * 1000.0);
                    len = out.len();
                    hash = fnv1a(&out);
                    if let Some(dir) = &dump_dir {
                        std::fs::create_dir_all(dir).unwrap();
                        let name = format!("{label}_{kind}_q{quality}.jpg");
                        std::fs::write(format!("{dir}/{name}"), &out).unwrap();
                    }
                }
                times.sort_by(|a, b| a.partial_cmp(b).unwrap());
                let median = times[times.len() / 2];
                println!(
                    "{label:?} {kind:5} q{quality:3} median={median:8.3} min={:8.3} max={:8.3} ms bytes={len} fnv={hash:016x}",
                    times[0],
                    times[times.len() - 1]
                );
            }
        }
    }
}
