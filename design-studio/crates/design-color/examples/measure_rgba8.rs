//! Measure Surface::rgba8 including allocation and row strides, optionally followed
//! by a lossless PNG encode. Fixture generation and byte verification are untimed.
use futureox_design_color::{
    blend::{Pixel, Surface},
    math::Rect,
};
use std::{
    hint::black_box,
    io::{self, BufRead, Write},
    time::Instant,
};

fn surface(kind: &str) -> Surface {
    let (w, h) = if kind == "tail" {
        (7, 257)
    } else {
        (1280, 720)
    };
    let mut s = Surface::new(Rect::new(-3, 5, w, h)).unwrap();
    let logo = if kind == "asset" {
        Some(
            image::load_from_memory(include_bytes!(
                "../../../../frontend/design-desktop/assets/branding/futureox-desgin-512.png"
            ))
            .unwrap()
            .into_rgba8(),
        )
    } else {
        None
    };
    let mut state = 0x593aa001u32;
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        (state >> 8) as f32 / 16777216.
    };
    for (i, pixel) in s.pixels.iter_mut().enumerate() {
        let x = i as u32 % w;
        let y = i as u32 / w;
        let (a, rgb) = match kind {
            "sparse-left" | "sparse-right" | "subbyte" => {
                let edge = if kind == "sparse-left" { 0 } else { w - 2 };
                let a = if x == edge {
                    0.5
                } else if kind == "subbyte" {
                    0.0002
                } else {
                    0.
                };
                (a, [0.2, 0.6, 0.85])
            }
            "opaque" => (1., [next(), next(), next()]),
            "clear" => (0., [next(), next(), next()]),
            "asset" => {
                let img = logo.as_ref().unwrap();
                let v = img.get_pixel(x % img.width(), y % img.height()).0;
                (
                    v[3] as f32 / 255.,
                    [v[0], v[1], v[2]].map(|v| v as f32 / 255.),
                )
            }
            _ => {
                let a = match i % 8 {
                    0 => 0.,
                    1 => 1.,
                    _ => next(),
                };
                (a, [next(), next(), next()])
            }
        };
        *pixel = Pixel([rgb[0] * a, rgb[1] * a, rgb[2] * a, a]);
    }
    s
}
fn png(bytes: &[u8], crop: Rect) -> Vec<u8> {
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, crop.w, crop.h);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    {
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(bytes).unwrap();
    }
    out
}
fn run(s: &Surface, crop: Rect, encode: bool) -> Vec<u8> {
    let bytes = s.rgba8(crop);
    if encode { png(&bytes, crop) } else { bytes }
}
fn main() {
    let cases = [
        ("opaque", "opaque", false),
        ("mixed", "mixed", false),
        ("clear", "clear", false),
        ("sparse-left", "sparse-left", false),
        ("sparse-right", "sparse-right", false),
        ("subbyte", "subbyte", false),
        ("stride", "mixed", false),
        ("outside", "mixed", false),
        ("tail", "tail", false),
        ("asset", "asset", false),
        ("png", "asset", true),
    ];
    // Keep just one surface per worker process. A batch command supplies the
    // case and repetition count, permitting interleaved paired measurements.
    let mut current: Option<(usize, Surface, Rect)> = None;
    for line in io::stdin().lock().lines() {
        let input = line.unwrap();
        let (name, count) = input.split_once(' ').expect("case and repetition count");
        let n = count.parse::<usize>().unwrap();
        assert!((1..=2048).contains(&n));
        let idx = cases.iter().position(|c| c.0 == name).expect("known case");
        if current.as_ref().map(|c| c.0) != Some(idx) {
            let s = surface(cases[idx].1);
            let crop = match name {
                "stride" => Rect::new(12, 13, 1219, 683),
                "outside" => Rect::new(-4, 6, 253, 237),
                _ => s.rect,
            };
            let mut oracle = Vec::with_capacity(crop.pixels() * 4);
            for y in crop.y..crop.bottom() {
                for x in crop.x..crop.right() {
                    oracle.extend(s.at(x, y).straight_rgba8())
                }
            }
            let encoded = if cases[idx].2 {
                png(&oracle, crop)
            } else {
                oracle
            };
            assert_eq!(run(&s, crop, cases[idx].2), encoded);
            if let Some(output) = std::env::var_os("RGBA8_EVIDENCE_DIR") {
                std::fs::write(std::path::Path::new(&output).join(name), &encoded).unwrap();
            }
            current = Some((idx, s, crop));
        }
        let (_, s, crop) = current.as_ref().unwrap();
        let start = Instant::now();
        for _ in 0..n {
            black_box(run(black_box(s), *crop, cases[idx].2));
        }
        println!("{:.6}", start.elapsed().as_secs_f64() * 1000. / n as f64);
        io::stdout().flush().unwrap();
    }
}
