//! Path boolean benchmark. Segment intersection and the clearance probe used
//! to prune on x only, so their cost followed how many shapes overlap
//! horizontally even when they are far apart vertically. Each workload is one
//! operand, which keeps the winding probes linear and leaves those two passes
//! as the variable cost:
//!
//! * `pair`    — two overlapping polygons, the ordinary call;
//! * `rings`   — concentric polygons, a large round shape;
//! * `stack`   — wide flat bars piled on the y axis (text lines, table rows);
//! * `columns` — tall narrow bars in a row, the transposed pile;
//! * `stripes` — long parallel diagonal stripes, overlapping bounding boxes.
//!
//! Reports the median and p95 of complete `boolean` calls. Numbers are
//! host-dependent; run with an optimized profile and compare alternating runs.
use futureox_design_geometry::{boolean::Operation, math::Point, path::Contour};
use std::time::Instant;

fn rect(x: f64, y: f64, w: f64, h: f64) -> Contour {
    Contour {
        closed: true,
        points: vec![
            Point::new(x, y),
            Point::new(x + w, y),
            Point::new(x + w, y + h),
            Point::new(x, y + h),
        ],
    }
}

fn rings(count: usize, edges: usize) -> Vec<Contour> {
    (0..count)
        .map(|ring| {
            let radius = 40. + 60. * ring as f64;
            Contour {
                closed: true,
                points: (0..edges)
                    .map(|i| {
                        let angle = std::f64::consts::TAU * i as f64 / edges as f64;
                        Point::new(1000. + angle.cos() * radius, 1000. + angle.sin() * radius)
                    })
                    .collect(),
            }
        })
        .collect()
}

/// Each stripe is rotated 45 degrees about the origin, so every edge bounding
/// box overlaps every other one while the stripes stay disjoint.
fn stripes(count: usize) -> Vec<Contour> {
    let (cos, sin) = (
        std::f64::consts::FRAC_1_SQRT_2,
        std::f64::consts::FRAC_1_SQRT_2,
    );
    (0..count)
        .map(|i| {
            let y = 12. * i as f64;
            let rotate =
                |x: f64, y: f64| Point::new(x * cos - y * sin + 2000., x * sin + y * cos + 2000.);
            Contour {
                closed: true,
                points: vec![
                    rotate(-1500., y),
                    rotate(1500., y),
                    rotate(1500., y + 6.),
                    rotate(-1500., y + 6.),
                ],
            }
        })
        .collect()
}

fn percentile(sorted: &[f64], q: f64) -> f64 {
    sorted[(q * (sorted.len() - 1) as f64).round() as usize]
}

fn run(label: &str, contours: Vec<Contour>, op: Operation, iterations: usize) {
    // The operand is rebuilt outside the timed call, as a caller would.
    let operand = || vec![contours.clone()];
    for _ in 0..2 {
        let _ = futureox_design_geometry::boolean::boolean(&operand(), op);
    }
    let mut samples = Vec::with_capacity(iterations);
    let mut out = 0;
    for _ in 0..iterations {
        let input = operand();
        let started = Instant::now();
        let result = futureox_design_geometry::boolean::boolean(&input, op).unwrap();
        samples.push(started.elapsed().as_secs_f64() * 1000.);
        out = result.iter().map(|c| c.points.len()).sum::<usize>();
    }
    samples.sort_by(f64::total_cmp);
    let edges: usize = contours.iter().map(|c| c.points.len()).sum();
    println!(
        "{label}: median_ms={:.4} p95_ms={:.4} min_ms={:.4} in_edges={edges} out_points={out} samples={}",
        percentile(&samples, 0.5),
        percentile(&samples, 0.95),
        samples[0],
        samples.len()
    );
}

fn main() {
    let number = |name: &str, default: usize| {
        std::env::var(name)
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(default)
    };
    let iterations = number("BOOLEAN_BENCH_ITERATIONS", 25);
    // One workload per process keeps alternating runs comparable on a
    // machine whose load changes within seconds.
    let only = std::env::var("BOOLEAN_BENCH_ONLY").ok();
    let polygon = |cx: f64, cy: f64, radius: f64| Contour {
        closed: true,
        points: (0..128)
            .map(|i| {
                let angle = std::f64::consts::TAU * i as f64 / 128.;
                Point::new(cx + angle.cos() * radius, cy + angle.sin() * radius)
            })
            .collect(),
    };
    let workloads: [(&str, Vec<Contour>, usize); 5] = [
        (
            "pair",
            vec![polygon(200., 200., 150.), polygon(290., 260., 110.)],
            iterations * 10,
        ),
        ("rings", rings(8, 720), iterations),
        (
            "stack",
            (0..1500)
                .map(|i| rect(0., i as f64 * 20., 3000., 12.))
                .collect(),
            iterations,
        ),
        (
            "columns",
            (0..1500)
                .map(|i| rect(i as f64 * 20., 0., 12., 3000.))
                .collect(),
            iterations,
        ),
        ("stripes", stripes(300), iterations),
    ];
    for (label, contours, iterations) in workloads {
        if only.as_deref().is_none_or(|only| only == label) {
            run(label, contours, Operation::Union, iterations);
        }
    }
}
