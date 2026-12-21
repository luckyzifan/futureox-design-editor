use futureox_design_kernel::{
    hit_test_device, hit_test_fill_device,
    math::{Point, Transform},
    path::{Contour, Path, winding},
    scene::Node,
};
use serde_json::json;

fn near_contours_reference(point: Point, contours: &[Contour], distance: f64) -> bool {
    contours.iter().any(|c| {
        let count = if c.closed {
            c.points.len()
        } else {
            c.points.len().saturating_sub(1)
        };
        (0..count).any(|i| {
            let a = c.points[i];
            let b = c.points[(i + 1) % c.points.len()];
            let d = b - a;
            let length = d.dot(d);
            let t = if length > 0. {
                ((point - a).dot(d) / length).clamp(0., 1.)
            } else {
                0.
            };
            (point - a.lerp(b, t)).length() <= distance
        })
    })
}

fn box_hit_device_reference(node: &Node, point: Point, matrix: Transform) -> bool {
    let box_path = Path::rectangle(node.width, node.height, [0.; 4], 0.);
    let contours = box_path.flatten(matrix, 1. / 64.).unwrap();
    winding(point, &contours) != 0 || near_contours_reference(point, &contours, 1e-9)
}

fn plain_box_fill_reference(node: &Node, point: Point, matrix: Transform) -> bool {
    let (fill, _) = node.paths().unwrap();
    let Some(bounds) = futureox_design_kernel::bounds::path_bounds(&fill, matrix) else {
        return false;
    };
    let right = bounds.x + bounds.width;
    let bottom = bounds.y + bounds.height;
    let magnitude = bounds
        .x
        .abs()
        .max(bounds.y.abs())
        .max(right.abs())
        .max(bottom.abs());
    let margin = 1. / 64. + magnitude * f64::EPSILON * 16.;
    if point.x < bounds.x - margin
        || point.x > right + margin
        || point.y < bounds.y - margin
        || point.y > bottom + margin
    {
        return false;
    }
    let contours = fill.flatten_for_point(matrix, 1. / 64., point).unwrap();
    let winding = winding(point, &contours);
    let inside = if node.fill_even_odd() {
        winding.abs() % 2 != 0
    } else {
        winding != 0
    };
    inside || near_contours_reference(point, &contours, 1e-9)
}

#[test]
fn plain_box_fill_device_hit_matches_full_path_reference() {
    let mut node: Node = serde_json::from_value(json!({
        "id":"box", "kind":"frame", "width":100., "height":60., "fills":[]
    }))
    .unwrap();
    let matrices = [
        Transform([1., 0., 0., 1., 0., 0.]),
        Transform([32., 0., 0., 32., 0.125, -0.375]),
        Transform([-32., 0., 0., 32., 120.125, 0.375]),
        Transform([32., 8., 24., 32., -0.125, 0.375]),
        Transform([32., 8., 15., 4., 3e9 + 0.125, -3e9 - 0.375]),
        Transform([1., 0., 0., 0., 0., 0.]),
    ];
    let mut compared = 0usize;
    for kind in ["slice", "frame", "section", "rectangle"] {
        for (width, height) in [(100., 60.), (0.5, 0.25), (0., 10.), (10., 0.)] {
            node.kind = kind.to_owned();
            node.width = width;
            node.height = height;
            for matrix in matrices {
                let corners = [
                    matrix.point(Point::new(0., 0.)),
                    matrix.point(Point::new(width, 0.)),
                    matrix.point(Point::new(width, height)),
                    matrix.point(Point::new(0., height)),
                ];
                let center = Point::new(
                    corners.iter().map(|p| p.x).sum::<f64>() / 4.,
                    corners.iter().map(|p| p.y).sum::<f64>() / 4.,
                );
                let mut samples = vec![center, Point::new(0., 0.)];
                for corner in corners {
                    samples.push(corner);
                    samples.push(corner + Point::new(1e-10, -1e-10));
                    samples.push(corner + Point::new(0.03, 0.02));
                    samples.push(corner - Point::new(0.03, 0.02));
                }
                for point in samples {
                    if !point.finite() || matrix.0.iter().any(|v| !v.is_finite() || v.abs() > 1e12)
                    {
                        continue;
                    }
                    let expected = plain_box_fill_reference(&node, point, matrix);
                    let actual = hit_test_fill_device(&node, point, matrix).unwrap();
                    assert_eq!(
                        actual, expected,
                        "{kind} {width}x{height} {matrix:?} {point:?}"
                    );
                    compared += 1;
                }
            }
        }
    }
    assert!(compared > 500, "compared {compared}");
}

#[test]
#[ignore = "microbenchmark; run with --ignored --nocapture"]
fn bench_box_device_hit_fast_path() {
    use std::hint::black_box;
    use std::time::Instant;
    let node: Node = serde_json::from_value(json!({
        "id":"box", "kind":"frame", "width":100., "height":60.,
        "fills":[{"kind":"solid","color":"#ffffff"}]
    }))
    .unwrap();
    let matrix = Transform([32., 8., 24., 32., -0.125, 0.375]);
    let point = matrix.point(Point::new(25., 15.));
    assert_eq!(
        hit_test_device(&node, point, matrix, 5.).unwrap(),
        box_hit_device_reference(&node, point, matrix)
    );
    let iterations = 200_000u32;
    for (label, reference) in [("reference", true), ("fast", false)] {
        let started = Instant::now();
        let mut hits = 0u32;
        for _ in 0..iterations {
            let hit = if reference {
                box_hit_device_reference(black_box(&node), black_box(point), black_box(matrix))
            } else {
                hit_test_device(black_box(&node), black_box(point), black_box(matrix), 5.).unwrap()
            };
            hits += hit as u32;
        }
        black_box(hits);
        let elapsed = started.elapsed();
        println!(
            "box hit {label}: {} iterations, {:.3} ms total, {:.1} ns/call, hits={hits}",
            iterations,
            elapsed.as_secs_f64() * 1000.,
            elapsed.as_nanos() as f64 / f64::from(iterations),
        );
    }
    for (label, reference) in [("reference", true), ("fast", false)] {
        let started = Instant::now();
        let mut hits = 0u32;
        for _ in 0..iterations {
            let hit = if reference {
                plain_box_fill_reference(black_box(&node), black_box(point), black_box(matrix))
            } else {
                hit_test_fill_device(black_box(&node), black_box(point), black_box(matrix)).unwrap()
            };
            hits += hit as u32;
        }
        black_box(hits);
        let elapsed = started.elapsed();
        println!(
            "box fill hit {label}: {} iterations, {:.3} ms total, {:.1} ns/call, hits={hits}",
            iterations,
            elapsed.as_secs_f64() * 1000.,
            elapsed.as_nanos() as f64 / f64::from(iterations),
        );
    }
}

#[test]
fn box_device_hit_matches_path_reference_across_affine_and_degenerate_cases() {
    let mut node: Node = serde_json::from_value(json!({
        "id":"box", "kind":"frame", "width":100., "height":60., "fills":[]
    }))
    .unwrap();
    let matrices = [
        Transform([1., 0., 0., 1., 0., 0.]),
        Transform([32., 0., 0., 32., 0.125, -0.375]),
        Transform([-32., 0., 0., 32., 120.125, 0.375]),
        Transform([32., 8., 24., 32., -0.125, 0.375]),
        Transform([0.01, 0., 20., 32., -100., 40.]),
        Transform([32., 8., 15., 4., 3e9 + 0.125, -3e9 - 0.375]),
        Transform([-32., 8., 15., 4., -3e9 - 0.125, 3e9 + 0.375]),
        Transform([1., 0., 0., 0., 0., 0.]),
        Transform([0., 0., 0., 1., 0., 0.]),
        Transform([1., 2., 3., 4., 5., 6.]),
    ];
    let mut compared = 0usize;
    for kind in ["slice", "section", "text"] {
        for (width, height) in [
            (100., 60.),
            (0., 0.),
            (10., 0.),
            (0., 10.),
            (0.5, 0.25),
            (1e5, 1e-3),
        ] {
            node.kind = kind.to_owned();
            node.width = width;
            node.height = height;
            for matrix in matrices {
                let corners = [
                    matrix.point(Point::new(0., 0.)),
                    matrix.point(Point::new(width, 0.)),
                    matrix.point(Point::new(width, height)),
                    matrix.point(Point::new(0., height)),
                ];
                let center = Point::new(
                    corners.iter().map(|p| p.x).sum::<f64>() / 4.,
                    corners.iter().map(|p| p.y).sum::<f64>() / 4.,
                );
                let mut samples = vec![center, Point::new(0., 0.)];
                for corner in corners {
                    samples.push(corner);
                    samples.push(corner + Point::new(1e-10, -1e-10));
                    samples.push(corner + Point::new(0.03, 0.02));
                    samples.push(corner - Point::new(0.03, 0.02));
                }
                if width > 0. && height > 0. {
                    samples.push(matrix.point(Point::new(width / 2., height / 2.)));
                    samples.push(matrix.point(Point::new(width + 0.01, height / 2.)));
                    samples.push(matrix.point(Point::new(-0.01, height / 2.)));
                    samples.push(matrix.point(Point::new(width / 2., height + 0.01)));
                    samples.push(matrix.point(Point::new(width / 2., -0.01)));
                }
                for point in samples {
                    if !point.finite() || matrix.0.iter().any(|v| !v.is_finite() || v.abs() > 1e12)
                    {
                        continue;
                    }
                    let expected = box_hit_device_reference(&node, point, matrix);
                    let actual = hit_test_device(&node, point, matrix, 5.).unwrap();
                    assert_eq!(
                        actual, expected,
                        "{kind} {width}x{height} {matrix:?} {point:?}"
                    );
                    compared += 1;
                }
            }
        }
    }
    assert!(compared > 1000, "compared {compared}");
}

fn frame() -> Node {
    serde_json::from_value(json!({
        "id":"clip", "kind":"frame", "width":100, "height":100,
        "radii":[40,40,40,40], "fills":[], "clip":true
    }))
    .unwrap()
}

#[test]
fn rounded_clip_uses_fill_geometry_and_transparent_frame_passes_through() {
    let n = frame();
    let filled: Node = serde_json::from_value(json!({
        "id":"clip", "kind":"frame", "width":100, "height":100,
        "radii":[40,40,40,40], "fills":[{"kind":"solid","color":"#ffffff"}], "clip":true
    }))
    .unwrap();
    for matrix in [
        Transform([32., 0., 0., 32., 0.125, -0.375]),
        Transform([-32., 0., 0., 32., 120.125, 0.375]),
        Transform([32., 8., 24., 32., -0.125, 0.375]),
    ] {
        let outside = matrix.point(Point::new(1., 1.));
        let inside = matrix.point(Point::new(25., 25.));
        assert!(!hit_test_device(&n, outside, matrix, 5.).unwrap());
        assert!(!hit_test_device(&n, inside, matrix, 5.).unwrap());
        assert!(!hit_test_fill_device(&n, outside, matrix).unwrap());
        assert!(hit_test_fill_device(&n, inside, matrix).unwrap());
        assert!(!hit_test_device(&filled, outside, matrix, 5.).unwrap());
        assert!(hit_test_device(&filled, inside, matrix, 5.).unwrap());
    }
}

#[test]
fn transparent_frame_does_not_intercept_picking_center() {
    let n: Node = serde_json::from_value(json!({
        "id":"frame", "kind":"frame", "width":100, "height":60, "fills":[], "strokes":[]
    }))
    .unwrap();
    assert!(!hit_test_device(&n, Point::new(50., 30.), Transform::default(), 5.).unwrap());
}

#[test]
fn geometric_constraints_ignore_paints_and_never_add_selection_halo() {
    let n: Node = serde_json::from_value(json!({
        "id":"n", "kind":"rectangle", "width":10, "height":10, "fills":[],
        "strokes":[{"width":100,"paint":{"kind":"solid","color":"#000000"}}]
    }))
    .unwrap();
    for zoom in [0.025, 1., 32.] {
        let m = Transform([zoom, 0., 0., zoom, 0.125, 0.375]);
        assert!(hit_test_fill_device(&n, m.point(Point::new(5., 5.)), m).unwrap());
        for local in [Point::new(10., 5.), Point::new(5., 10.)] {
            assert!(hit_test_fill_device(&n, m.point(local), m).unwrap());
        }
        let just_outside = m.point(Point::new(10., 5.)) + Point::new(0.001, 0.);
        assert!(!hit_test_fill_device(&n, just_outside, m).unwrap());
    }
}

#[test]
fn mask_fill_preserves_nonzero_and_evenodd_under_reflection() {
    let mut n: Node = serde_json::from_value(json!({
        "id":"n", "kind":"vector", "width":100, "height":100,
        "network":{
            "fillRule":"nonzero",
            "vertices":[{"id":"a","x":0,"y":0},{"id":"b","x":100,"y":0},{"id":"c","x":100,"y":100},{"id":"d","x":0,"y":100},{"id":"e","x":25,"y":25},{"id":"f","x":75,"y":25},{"id":"g","x":75,"y":75},{"id":"h","x":25,"y":75}],
            "edges":[{"id":"ab","from":"a","to":"b"},{"id":"bc","from":"b","to":"c"},{"id":"cd","from":"c","to":"d"},{"id":"da","from":"d","to":"a"},{"id":"ef","from":"e","to":"f"},{"id":"fg","from":"f","to":"g"},{"id":"gh","from":"g","to":"h"},{"id":"he","from":"h","to":"e"}]
        }
    })).unwrap();
    for x in [-32., 0.025, 32.] {
        let m = Transform([x, 0., x * 0.25, 32., 0.125, -0.375]);
        let p = m.point(Point::new(50., 50.));
        std::sync::Arc::make_mut(n.network.as_mut().unwrap()).fill_rule = "nonzero".into();
        assert!(hit_test_fill_device(&n, p, m).unwrap());
        std::sync::Arc::make_mut(n.network.as_mut().unwrap()).fill_rule = "evenodd".into();
        assert!(!hit_test_fill_device(&n, p, m).unwrap());
    }
}

#[test]
fn device_fill_scales_curve_precision_below_local_floor() {
    let n: Node = serde_json::from_value(json!({
        "id":"n", "kind":"ellipse", "width":0.001, "height":0.001
    }))
    .unwrap();
    let m = Transform([32000., 0., 8000., 32000., 0.125, 0.375]);
    assert!(hit_test_fill_device(&n, m.point(Point::new(0.0008, 0.0008)), m).unwrap());
    assert!(!hit_test_fill_device(&n, m.point(Point::new(0.00097, 0.00097)), m).unwrap());
}

#[test]
fn device_fill_rejects_invalid_inputs_and_keeps_empty_paths_empty() {
    let n = frame();
    for m in [
        Transform([0.; 6]),
        Transform([f64::NAN; 6]),
        Transform([1e13; 6]),
    ] {
        assert!(hit_test_fill_device(&n, Point::new(1., 1.), m).is_err());
    }
    assert!(hit_test_fill_device(&n, Point::new(f64::INFINITY, 1.), Transform::default()).is_err());
    for kind in ["group", "line"] {
        let n =
            serde_json::from_value(json!({"id":"n","kind":kind,"width":10,"height":10})).unwrap();
        assert!(!hit_test_fill_device(&n, Point::new(5., 5.), Transform::default()).unwrap());
    }
}

#[test]
fn offscreen_shape_mask_is_rejected_before_curve_subdivision() {
    let n = serde_json::from_value(json!({
        "id":"n", "kind":"ellipse", "width":1e7, "height":1e7
    }))
    .unwrap();
    let m = Transform([32., 0., 0., 32., 32e6, 32e6]);
    assert!(!hit_test_fill_device(&n, Point::new(320., 320.), m).unwrap());
}

#[test]
fn fill_bounds_do_not_clamp_large_absolute_device_points_to_render_rect_range() {
    let n = serde_json::from_value(json!({
        "id":"n", "kind":"ellipse", "width":32, "height":32
    }))
    .unwrap();
    for at in [-1e9, 1e9] {
        let m = Transform([1., 0., 0., 1., at, at]);
        assert!(hit_test_fill_device(&n, Point::new(at + 16., at + 16.), m).unwrap());
        assert!(!hit_test_fill_device(&n, Point::new(at - 1., at + 16.), m).unwrap());
    }
}
