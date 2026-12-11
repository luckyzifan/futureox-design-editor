//! Four outer tile jobs with the same per-row arithmetic in each mode.
//! Run with --example nested_bands. No GPU or document parsing is involved.
use futureox_design_color::{
    blend::Pixel,
    scanline_parallel::{ForceSerial, map_rows},
};
use std::{
    sync::atomic::{AtomicUsize, Ordering},
    time::Instant,
};

fn run(serial: bool) -> (Vec<Vec<Pixel>>, usize, f64) {
    let mut tiles = vec![vec![Pixel::default(); 512 * 512]; 4];
    let extra_rows = AtomicUsize::new(0);
    let start = Instant::now();
    std::thread::scope(|scope| {
        for tile in &mut tiles {
            let count = &extra_rows;
            scope.spawn(move || {
                let _serial = serial.then(ForceSerial::new);
                let owner = std::thread::current().id();
                map_rows(tile, 512, |y, row| {
                    if owner != std::thread::current().id() {
                        count.fetch_add(1, Ordering::Relaxed);
                    }
                    for (x, pixel) in row.iter_mut().enumerate() {
                        let v = ((x + y * 17) % 251) as f32 / 255.0;
                        *pixel = Pixel([v, 1.0 - v, v * 0.5, 1.0]);
                    }
                    Ok::<_, ()>(())
                })
                .unwrap();
            });
        }
    });
    (
        tiles,
        extra_rows.into_inner(),
        start.elapsed().as_secs_f64() * 1e3,
    )
}

fn main() {
    let (reference, _, _) = run(false);
    let mut times = [vec![], vec![]];
    let mut rows = [0; 2];
    for round in 0..6 {
        for i in [0, 1, 1, 0] {
            let (tiles, count, ms) = run(i == 1);
            assert!(
                tiles
                    .iter()
                    .flatten()
                    .zip(reference.iter().flatten())
                    .all(|(a, b)| a.0.map(f32::to_bits) == b.0.map(f32::to_bits))
            );
            if round > 0 {
                times[i].push(ms);
            }
            rows[i] = count;
        }
    }
    assert_eq!(rows[1], 0);
    for (i, mut t) in times.into_iter().enumerate() {
        t.sort_by(f64::total_cmp);
        println!(
            "serial_bands={} nested_rows={} median_ms={:.3}",
            i == 1,
            rows[i],
            (t[4] + t[5]) / 2.0
        );
    }
}
