//! Same-host release baseline for the three-box Gaussian passes. Timings
//! exclude fixture construction and hashing. Compare output hashes across
//! binaries before accepting speed changes.
use futureox_design_kernel::{
    blend::{Pixel, Surface},
    effects,
    math::Rect,
};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{hint::black_box, time::Instant};

fn measure(mut f: impl FnMut(), samples: usize) -> (f64, f64) {
    for _ in 0..3 {
        f();
    }
    let mut times = Vec::with_capacity(samples);
    for _ in 0..samples {
        let start = Instant::now();
        f();
        times.push(start.elapsed().as_secs_f64() * 1000.);
    }
    times.sort_by(f64::total_cmp);
    (times[times.len() / 2], times[times.len() * 95 / 100])
}

/// SHA-256 over every binary32 sample, so a one-code difference is visible.
fn hash(surface: &Surface) -> String {
    let bytes: Vec<u8> = surface
        .pixels
        .iter()
        .flat_map(|pixel| pixel.0.iter().flat_map(|value| value.to_le_bytes()))
        .collect();
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn fixture(
    width: u32,
    height: u32,
    byte: bool,
    sample: impl Fn(u32, u32, u64) -> [f32; 4],
) -> Surface {
    let mut state = 0x9e37_79b9_7f4a_7c15_u64;
    let mut next = move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };
    let mut surface = Surface::new(Rect::new(0, 0, width, height)).unwrap();
    for y in 0..height {
        for x in 0..width {
            let value = sample(x, y, next());
            surface.pixels[y as usize * width as usize + x as usize] = Pixel(value);
        }
    }
    if byte {
        surface.quantize_rgba8();
    }
    surface
}

fn fixtures() -> Vec<(&'static str, Surface)> {
    let byte = |noise: u64| -> [f32; 4] {
        std::array::from_fn(|channel| {
            let shift = 8 * channel as u32;
            ((noise >> shift) & 0xff) as f32 / 255.
        })
    };
    vec![
        // 65,536 pixels: below the parallel scanline threshold.
        (
            "rgba8-opaque-256",
            fixture(256, 256, true, |_, _, noise| byte(noise)),
        ),
        // 262,144 pixels: the smallest surface that uses the scanline pool.
        (
            "rgba8-opaque-512",
            fixture(512, 512, true, |_, _, noise| byte(noise)),
        ),
        (
            "disc-transparent-256",
            fixture(256, 256, true, |x, y, _| {
                let dx = f64::from(x) + 0.5 - 128.;
                let dy = f64::from(y) + 0.5 - 128.;
                let cover = (64.5 - (dx * dx + dy * dy).sqrt()).clamp(0., 1.);
                std::array::from_fn(|channel| {
                    let straight = [200., 40., 120., 255.][channel];
                    ((straight * cover).round() / 255.) as f32
                })
            }),
        ),
        // Extended binary32 samples that no byte target rounds.
        (
            "smooth-float-1024x512",
            fixture(1024, 512, false, |x, _, _| {
                let t = x as f32 / 1023.;
                [t * t, t, 1. - t, 1.]
            }),
        ),
    ]
}

fn main() {
    let samples: usize = std::env::args()
        .nth(1)
        .and_then(|argument| argument.parse().ok())
        .unwrap_or(31);
    let mut rows = Vec::new();
    for (name, surface) in fixtures() {
        let input = hash(&surface);
        for sigma in [4_f64, 8., 32.] {
            for operation in ["blur", "byte"] {
                let apply = |source: &Surface| match operation {
                    "blur" => effects::blur(source, sigma).unwrap(),
                    _ => effects::gaussian_surface(source, sigma, true).unwrap(),
                };
                let mut run = || {
                    black_box(apply(black_box(&surface)));
                };
                let (p50_ms, p95_ms) = measure(&mut run, samples);
                let output = apply(&surface);
                rows.push(json!({
                    "fixture": name,
                    "width": surface.rect.w,
                    "height": surface.rect.h,
                    "sigma": sigma,
                    "operation": operation,
                    "inputSha256": input,
                    "outputSha256": hash(&output),
                    "p50Ms": p50_ms,
                    "p95Ms": p95_ms,
                }));
            }
        }
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "profile": if cfg!(debug_assertions) { "debug" } else { "release" },
            "arch": std::env::consts::ARCH,
            "samples": samples,
            "rows": rows,
            "scope": "Native CPU timings of the three-box Gaussian stack; no GPU, present or frame-rate claim. Hashes cover every binary32 sample."
        }))
        .unwrap()
    );
}
