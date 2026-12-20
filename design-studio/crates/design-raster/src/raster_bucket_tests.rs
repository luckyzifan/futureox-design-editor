use super::*;
#[derive(Clone, Copy)]
struct Edge {
    a: Point,
    b: Point,
    sign: i32,
}
fn reference_spans(
    cs: &[Contour],
    rect: Rect,
    even_odd: bool,
    mut emit: impl FnMut(u32, f64, f64) -> bool,
) -> bool {
    let samples = 8;
    let rows = rect.h as usize * samples;
    let mut buckets = vec![Vec::<Edge>::new(); rows];
    for c in cs {
        if c.points.len() < 3 || !c.closed {
            continue;
        }
        for (i, a) in c.points.iter().enumerate() {
            let b = c.points[(i + 1) % c.points.len()];
            if (a.y - b.y).abs() < 1e-14 {
                continue;
            }
            let edge = if a.y < b.y {
                Edge { a: *a, b, sign: 1 }
            } else {
                Edge {
                    a: b,
                    b: *a,
                    sign: -1,
                }
            };
            let first = ((edge.a.y - rect.y as f64) * samples as f64 - 0.5)
                .ceil()
                .max(0.) as usize;
            if first < rows && edge.b.y > rect.y as f64 {
                buckets[first].push(edge);
            }
        }
    }
    let mut active: Vec<Edge> = Vec::new();
    let mut crossings: Vec<(f64, i32)> = Vec::new();
    for (row, added) in buckets.into_iter().enumerate() {
        let y = rect.y as f64 + (row as f64 + 0.5) / samples as f64;
        active.retain(|e| e.b.y > y);
        active.extend(added.into_iter().filter(|e| e.b.y > y));
        crossings.clear();
        crossings.extend(active.iter().map(|e| {
            (
                e.a.x + (y - e.a.y) * (e.b.x - e.a.x) / (e.b.y - e.a.y),
                e.sign,
            )
        }));
        crossings.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut winding = 0;
        let mut start = 0.;
        for &(x, sign) in &crossings {
            let before = if even_odd {
                winding % 2 != 0
            } else {
                winding != 0
            };
            winding += sign;
            let after = if even_odd {
                winding % 2 != 0
            } else {
                winding != 0
            };
            if !before && after {
                start = x;
            } else if before && !after {
                let left = start.max(rect.x as f64);
                let right = x.min(rect.right() as f64);
                if right <= left {
                    continue;
                }
                if !emit(row as u32, left, right) {
                    return false;
                }
            }
        }
    }
    true
}

#[test]
fn contiguous_buckets_keep_every_interval_bit_and_early_exit() {
    let ellipse = crate::path::Path::ellipse(73.5, 48.25)
        .flatten(
            crate::math::Transform([0.6, 0., 0., 1.2, -8.125, 3.375]),
            0.015625,
        )
        .unwrap();
    let cross = vec![Contour {
        closed: true,
        points: vec![
            Point::new(-10., -4.),
            Point::new(70., 40.),
            Point::new(-3., 40.),
            Point::new(65., -5.),
        ],
    }];
    let mut both = ellipse.clone();
    both.extend(cross.clone());
    both.extend(ellipse.clone());
    for cs in [ellipse, cross, both, vec![]] {
        for rule in [true, false] {
            for limit in [
                Rect::new(-20, -15, 120, 512),
                Rect::new(0, 0, 32, 32),
                Rect::new(1000, 1000, 10, 10),
                Rect::default(),
            ] {
                for stop in [1, 7, usize::MAX] {
                    let mut a = Vec::new();
                    let complete_a = visit_spans(&cs, limit, rule, |row, left, right| {
                        a.push((row, left.to_bits(), right.to_bits()));
                        a.len() < stop
                    });
                    let mut b = Vec::new();
                    let complete_b = reference_spans(&cs, limit, rule, |row, left, right| {
                        b.push((row, left.to_bits(), right.to_bits()));
                        b.len() < stop
                    });
                    assert_eq!(complete_a.unwrap(), complete_b);
                    assert_eq!(a, b);
                }
            }
        }
    }
}

fn reference_sample_spans(
    cs: &[Contour],
    rect: Rect,
    even_odd: bool,
    sample: Option<usize>,
    mut emit: impl FnMut(u32, f64, f64) -> bool,
) -> bool {
    let mut edges = Vec::new();
    for c in cs.iter().filter(|c| c.closed && c.points.len() >= 3) {
        for (i, &a) in c.points.iter().enumerate() {
            let b = c.points[(i + 1) % c.points.len()];
            if a.y == b.y {
                continue;
            }
            let low = a.y.min(b.y).max(f64::from(rect.y));
            let high = a.y.max(b.y).min(f64::from(rect.bottom()));
            if high <= low {
                continue;
            }
            let (a, b, sign) = if a.y < b.y { (a, b, 1) } else { (b, a, -1) };
            edges.push(Edge { a, b, sign });
        }
    }
    edges.sort_by(|a, b| a.a.y.total_cmp(&b.a.y));
    let mut active: Vec<Edge> = Vec::new();
    let mut next = 0usize;
    let mut crossings: Vec<(f64, i32)> = Vec::new();
    for y in rect.y..rect.bottom() {
        for phase in 0..4usize {
            if sample.is_some_and(|s| s != phase) {
                continue;
            }
            let py = f64::from(y) + crate::sampling::SAMPLE_OFFSETS[phase].1;
            active.retain(|e| e.b.y > py);
            while next < edges.len() && edges[next].a.y <= py {
                if edges[next].b.y > py {
                    active.push(edges[next]);
                }
                next += 1;
            }
            crossings.clear();
            crossings.extend(active.iter().map(|e| {
                (
                    e.a.x + (py - e.a.y) * (e.b.x - e.a.x) / (e.b.y - e.a.y),
                    e.sign,
                )
            }));
            crossings.sort_by(|a, b| a.0.total_cmp(&b.0));
            let mut winding = 0_i64;
            let mut left = 0.;
            for &(x, sign) in &crossings {
                let before = if even_odd {
                    winding % 2 != 0
                } else {
                    winding != 0
                };
                winding += i64::from(sign);
                let after = if even_odd {
                    winding % 2 != 0
                } else {
                    winding != 0
                };
                if !before && after {
                    left = x;
                } else if before && !after && !emit((y - rect.y) as u32 * 4 + phase as u32, left, x)
                {
                    return false;
                }
            }
        }
    }
    true
}

#[test]
fn bucketed_sample_spans_match_sorted_reference_bit_for_bit() {
    let star = Contour {
        closed: true,
        points: (0..256)
            .map(|i| {
                let a = i as f64 / 256. * std::f64::consts::TAU;
                let r = if i % 2 == 0 { 42. } else { 11. };
                Point::new(48.125 + r * a.cos(), 36.375 + r * a.sin())
            })
            .collect(),
    };
    let eps = 2.0_f64.powi(-50);
    let sy = crate::sampling::SAMPLE_OFFSETS[0].1;
    let sub_eps = Contour {
        closed: true,
        points: vec![
            Point::new(4., 10. + sy - eps),
            Point::new(9., 10. + sy + eps),
            Point::new(14., 10. + sy - eps),
        ],
    };
    let coinciding = Contour {
        closed: true,
        points: vec![
            Point::new(12., 4.125),
            Point::new(40., 4.125),
            Point::new(26., 28.625),
            Point::new(40., 52.875),
            Point::new(12., 52.875),
        ],
    };
    let combined = vec![star.clone(), sub_eps, coinciding];
    let rect = Rect::new(-4, -2, 104, 88);
    let mut ws = RasterWorkspace::default();
    for rule in [false, true] {
        for sample in [None, Some(0), Some(1), Some(2), Some(3)] {
            for stop in [1, 13, usize::MAX] {
                let mut got = Vec::new();
                let ok_got =
                    visit_sample_spans_with(&mut ws, &combined, rect, rule, sample, |row, l, r| {
                        got.push((row, l.to_bits(), r.to_bits()));
                        got.len() < stop
                    })
                    .unwrap();
                let mut want = Vec::new();
                let ok_want = reference_sample_spans(&combined, rect, rule, sample, |row, l, r| {
                    want.push((row, l.to_bits(), r.to_bits()));
                    want.len() < stop
                });
                assert_eq!(ok_got, ok_want, "rule={rule} sample={sample:?} stop={stop}");
                assert_eq!(got, want, "rule={rule} sample={sample:?} stop={stop}");
            }
        }
    }
}

#[test]
fn compile_rectangle_into_matches_compile_bit_for_bit() {
    let rect = Contour {
        closed: true,
        points: vec![
            Point::new(1.25, 4.125),
            Point::new(18.75, 4.125),
            Point::new(18.75, 29.5),
            Point::new(1.25, 29.5),
        ],
    };
    let limit = Rect::new(0, 0, 32, 32);
    let via_compile =
        crate::area_program::AreaProgram::compile(std::slice::from_ref(&rect), limit, false)
            .unwrap();
    let mut buf = [0f32; 28];
    let res = crate::area_program::AreaProgram::compile_rectangle_into(
        std::slice::from_ref(&rect),
        limit,
        &mut buf,
    )
    .unwrap();
    match res {
        crate::area_program::RectangleCompile::Encoded(encoded_rect) => {
            assert_eq!(encoded_rect, via_compile.rect);
            assert_eq!(
                buf.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
                via_compile
                    .data
                    .iter()
                    .map(|v| v.to_bits())
                    .collect::<Vec<_>>()
            );
        }
        _ => panic!("expected Encoded"),
    }
    let triangle = Contour {
        closed: true,
        points: vec![Point::new(0., 0.), Point::new(10., 0.), Point::new(5., 10.)],
    };
    assert!(matches!(
        crate::area_program::AreaProgram::compile_rectangle_into(
            std::slice::from_ref(&triangle),
            limit,
            &mut buf
        )
        .unwrap(),
        crate::area_program::RectangleCompile::NotRectangle
    ));
    assert!(matches!(
        crate::area_program::AreaProgram::compile_rectangle_into(
            std::slice::from_ref(&rect),
            Rect::new(100, 100, 32, 32),
            &mut buf
        )
        .unwrap(),
        crate::area_program::RectangleCompile::Empty
    ));
}
