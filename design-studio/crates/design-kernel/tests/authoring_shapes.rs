use futureox_design_kernel::{
    Engine, RenderOptions, View,
    authoring_shapes::{ellipse_arc, rounded_polygon, rounded_polygon_radii_smoothed},
    fidelity::RasterProfile,
    math::{Point, Transform},
    path::{Command, Path},
    scene::{Document, EllipseArc},
};
use serde_json::json;
use std::f64::consts::{PI, TAU};

fn fixture(kind: &str) -> Document {
    serde_json::from_value(json!({"schemaVersion":7,"id":"d","name":"Native shape parameters","pages":[{"id":"p","name":"Page","background":"#ffffff","children":["n"]}],"nodes":{"n":{"id":"n","kind":kind,"width":80,"height":64,"transform":[1,0,0,1,16.125,12.375],"fills":[{"kind":"solid","color":"#426bdf"}]}}})).unwrap()
}
fn options() -> RenderOptions {
    RenderOptions {
        page_id: "p".into(),
        width: 128,
        height: 96,
        view: View {
            x: 0.,
            y: 0.,
            zoom: 1.,
        },
        transparent: true,
        grid: false,
        pixel_preview: None,
        animation: None,
        raster_profile: RasterProfile::FigmaSoftware,
        interactive_effects: false,
        checkerboard: false,
    }
}
#[test]
fn full_ellipse_retains_the_original_analytic_commands() {
    let actual = ellipse_arc(
        80.,
        64.,
        EllipseArc {
            start_angle: 0.,
            sweep_angle: TAU,
            inner_radius: 0.,
        },
    );
    assert_eq!(actual, Path::ellipse(80., 64.));
}
#[test]
fn ring_keeps_opposite_inner_winding_and_hit_testing_excludes_the_hole() {
    let mut d = fixture("ellipse");
    let n = d.nodes.get_mut("n").unwrap();
    n.arc = Some(EllipseArc {
        start_angle: 0.,
        sweep_angle: TAU,
        inner_radius: 0.5,
    });
    let (p, _) = n.paths().unwrap();
    let arcs: Vec<_> = p
        .commands
        .iter()
        .filter_map(|c| {
            if let Command::Arc { sweep, .. } = c {
                Some(*sweep)
            } else {
                None
            }
        })
        .collect();
    assert_eq!(arcs, vec![TAU, -TAU]);
    assert!(
        !futureox_design_kernel::hit_test_fill_device(
            n,
            Point::new(40., 32.),
            Transform::default()
        )
        .unwrap()
    );
    assert!(
        futureox_design_kernel::hit_test_fill_device(n, Point::new(70., 32.), Transform::default())
            .unwrap()
    );
}
#[test]
fn sector_zero_negative_sweep_and_inner_radius_are_retained() {
    let mut d = fixture("ellipse");
    let n = d.nodes.get_mut("n").unwrap();
    for sweep in [0., PI / 2., -PI / 2., TAU, -TAU] {
        n.arc = Some(EllipseArc {
            start_angle: 0.,
            sweep_angle: sweep,
            inner_radius: 0.375,
        });
        let (p, _) = n.paths().unwrap();
        if sweep == 0. {
            assert!(p.commands.is_empty());
        } else {
            assert!(
                p.commands
                    .iter()
                    .any(|c| matches!(c,Command::Arc{sweep:s,..} if *s==sweep))
            );
        }
    }
}
#[test]
fn fillets_are_circular_tangent_arcs_with_bounded_radius() {
    let p = rounded_polygon(
        &[
            Point::new(0., 0.),
            Point::new(100., 0.),
            Point::new(100., 60.),
            Point::new(0., 60.),
        ],
        10.,
    );
    assert_eq!(
        p.commands[0],
        Command::Move(Point::new(0., 10.000000000000002))
    );
    let arcs: Vec<_> = p
        .commands
        .iter()
        .filter_map(|c| {
            if let Command::Arc { radius, sweep, .. } = c {
                Some((*radius, *sweep))
            } else {
                None
            }
        })
        .collect();
    assert_eq!(arcs.len(), 4);
    for (radius, sweep) in arcs {
        assert_eq!(radius, Point::new(10., 10.));
        assert_eq!(sweep, PI / 2.);
    }
    let sharp = vec![
        Point::new(0., 0.),
        Point::new(20., 0.),
        Point::new(10., 30.),
    ];
    assert_eq!(rounded_polygon(&sharp, 0.), Path::polygon(&sharp, true));
    assert!(
        rounded_polygon(&[Point::new(0., 0.); 3], 100.)
            .commands
            .iter()
            .all(|c| !matches!(c, Command::Arc { .. }))
    );
}
#[test]
fn native_roundtrip_preserves_parameters_and_exact_rendered_bytes() {
    for kind in ["ellipse", "polygon", "star"] {
        let mut d = fixture(kind);
        let n = d.nodes.get_mut("n").unwrap();
        n.constrain_proportions = true;
        if kind == "ellipse" {
            n.arc = Some(EllipseArc {
                start_angle: 0.125,
                sweep_angle: PI * 1.5,
                inner_radius: 0.625,
            });
        } else {
            n.corner_radius = 5.125;
        }
        d.validate().unwrap();
        let source = serde_json::to_string(&d).unwrap();
        let restored: Document = serde_json::from_str(&source).unwrap();
        assert_eq!(restored, d);
        let mut a = Engine::new();
        a.load_document(&source).unwrap();
        let pixels = a.render(&options()).unwrap();
        let mut b = Engine::new();
        b.load_document(&serde_json::to_string(&restored).unwrap())
            .unwrap();
        assert_eq!(pixels, b.render(&options()).unwrap());
        assert!(pixels.chunks_exact(4).any(|p| p[3] > 0));
        let svg = futureox_design_kernel::export::svg_paths(
            &d.nodes["n"],
            &futureox_design_kernel::font::Fonts::new(),
        )
        .unwrap();
        assert!(svg.fill.contains('A'));
    }
}
#[test]
fn schema_and_invalid_parameters_fail_instead_of_silently_dropping_geometry() {
    let mut d = fixture("ellipse");
    d.nodes.get_mut("n").unwrap().arc = Some(EllipseArc {
        start_angle: 0.,
        sweep_angle: PI,
        inner_radius: 0.5,
    });
    d.schema_version = 6;
    assert!(d.validate().is_err());
    d.schema_version = 7;
    d.nodes
        .get_mut("n")
        .unwrap()
        .arc
        .as_mut()
        .unwrap()
        .inner_radius = 1.01;
    assert!(d.validate().is_err());
    d.nodes.get_mut("n").unwrap().arc = None;
    d.nodes.get_mut("n").unwrap().corner_radius = 3.;
    assert!(d.validate().is_err());
}

#[test]
fn animation_preserves_arc_parameters_at_endpoints_and_interpolates_without_frame_drift() {
    use futureox_design_kernel::animation::{
        self, Clip, Easing, Keyframe, Pose, Repeat, Sample, Track,
    };
    let mut d = fixture("ellipse");
    let a = Pose::from(&d.nodes["n"]);
    let mut b = a.clone();
    b.arc = Some(EllipseArc {
        start_angle: 0.5,
        sweep_angle: PI,
        inner_radius: 0.5,
    });
    d.animations = vec![Clip {
        id: "clip".into(),
        name: "Arc".into(),
        page_id: "p".into(),
        motion: None,
        motion_blur: None,
        duration_ms: 1000.,
        delay_ms: 0.,
        repeat: Repeat::Once,
        tracks: vec![Track {
            node_id: "n".into(),
            rotation_turns: 0,
            motion_path: None,
            keyframes: vec![
                Keyframe {
                    time_ms: 0.,
                    value: a.clone(),
                    easing: Easing::Linear,
                },
                Keyframe {
                    time_ms: 1000.,
                    value: b.clone(),
                    easing: Easing::Linear,
                },
            ],
        }],
    }];
    d.validate().unwrap();
    let sample = |t| {
        animation::sample(
            &d,
            &Sample {
                clip_id: "clip".into(),
                time_ms: t,
            },
        )
        .unwrap()
        .0
    };
    assert_eq!(Pose::from(&sample(0.).nodes["n"]), a);
    assert_eq!(Pose::from(&sample(1000.).nodes["n"]), b);
    assert_eq!(
        sample(500.).nodes["n"].arc,
        Some(EllipseArc {
            start_angle: 0.25,
            sweep_angle: PI * 1.5,
            inner_radius: 0.25
        })
    );
    assert_eq!(sample(333.), sample(333.));
    d.schema_version = 6;
    assert!(d.validate().is_err());
}

#[test]
fn rounded_sectors_preserve_radius_and_affect_both_directions_but_not_whole_ellipses() {
    let render = |sweep, inner, radius| {
        let mut d = fixture("ellipse");
        let n = d.nodes.get_mut("n").unwrap();
        n.arc = Some(EllipseArc { start_angle: 0., sweep_angle: sweep, inner_radius: inner });
        n.corner_radius = radius;
        d.validate().unwrap();
        let source = serde_json::to_string(&d).unwrap();
        let restored: Document = serde_json::from_str(&source).unwrap();
        assert_eq!(restored.nodes["n"].corner_radius, radius);
        let mut engine = Engine::new();
        engine.load_document(&source).unwrap();
        engine.render(&options()).unwrap()
    };
    for hole in [0., 0.5] {
        for sweep in [PI, -PI] {
            let sharp = render(sweep, hole, 0.);
            let small = render(sweep, hole, 3.);
            assert_ne!(sharp, small);
            assert_ne!(small, render(sweep, hole, 12.));
        }
        assert_eq!(render(TAU, hole, 0.), render(TAU, hole, 12.));
    }
}

#[test]
fn uniform_legacy_radii_round_partial_ellipse_like_corner_radius() {
    let arc = EllipseArc {
        start_angle: 0.25,
        sweep_angle: PI * 1.5,
        inner_radius: 0.4,
    };
    let render = |arc: Option<EllipseArc>, corner: f64, radii: [f64; 4]| {
        let mut d = fixture("ellipse");
        let n = d.nodes.get_mut("n").unwrap();
        n.arc = arc;
        n.corner_radius = corner;
        n.radii = radii;
        d.validate().unwrap();
        let mut engine = Engine::new();
        engine.load_document(&serde_json::to_string(&d).unwrap()).unwrap();
        (
            d.nodes["n"].paths().unwrap().0,
            engine.render(&options()).unwrap(),
        )
    };
    let (rounded_path, rounded_pixels) = render(Some(arc), 6., [0.; 4]);
    let (legacy_path, legacy_pixels) = render(Some(arc), 0., [6.; 4]);
    assert_eq!(legacy_path, rounded_path);
    assert_eq!(legacy_pixels, rounded_pixels);
    let (sharp_path, sharp_pixels) = render(Some(arc), 0., [0.; 4]);
    assert_ne!(rounded_path, sharp_path);
    assert_ne!(rounded_pixels, sharp_pixels);
    // Non-uniform rectangle radii are not an ellipse cut-end scalar.
    let (mixed_path, _) = render(Some(arc), 0., [6., 6., 6., 0.]);
    assert_eq!(mixed_path, sharp_path);
    // A whole ellipse has no cut ends even when the legacy carrier is present.
    let full = EllipseArc {
        start_angle: 0.,
        sweep_angle: TAU,
        inner_radius: 0.,
    };
    let (full_plain, full_plain_pixels) = render(Some(full), 0., [0.; 4]);
    let (full_radii, full_radii_pixels) = render(Some(full), 0., [6.; 4]);
    assert_eq!(full_radii, full_plain);
    assert_eq!(full_radii_pixels, full_plain_pixels);
}

fn distance_to_line(point: Point, a: Point, b: Point) -> f64 {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let length = dx.hypot(dy);
    if length <= 1e-12 {
        return (point - a).length();
    }
    ((point.x - a.x) * dy - (point.y - a.y) * dx).abs() / length
}

fn assert_smoothed_handles_follow_polygon_edges(points: &[Point], radius: f64) {
    let path = rounded_polygon_radii_smoothed(points, &vec![radius; points.len()], 1.).unwrap();
    let mut current = Point::default();
    let mut cubics = 0;
    for command in &path.commands {
        match *command {
            Command::Move(p) | Command::Line(p) => current = p,
            Command::Cubic(c1, c2, end) => {
                cubics += 1;
                let corner = points
                    .iter()
                    .copied()
                    .find(|at| {
                        distance_to_line(*at, current, c1) < 1e-8
                            && distance_to_line(*at, end, c2) < 1e-8
                    })
                    .expect("both cubic handles stay on the two incident polygon edges");
                // Handles extend from the tangent points back toward their
                // corner, never past it or outward across the edge.
                let start_span = (c1 - current).length();
                let end_span = (end - c2).length();
                assert!(start_span < (corner - current).length() + 1e-8, "start handle overshoots the corner");
                assert!(end_span < (corner - end).length() + 1e-8, "end handle overshoots the corner");
                assert!((c1 - current).dot(corner - current) >= 0., "start handle points outward");
                assert!((c2 - end).dot(corner - end) >= 0., "end handle points outward");
                let min_x = points.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
                let max_x = points.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max);
                let min_y = points.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
                let max_y = points.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max);
                for p in [c1, c2] {
                    assert!(p.x >= min_x - 1e-8 && p.x <= max_x + 1e-8, "control escapes polygon bounds");
                    assert!(p.y >= min_y - 1e-8 && p.y <= max_y + 1e-8, "control escapes polygon bounds");
                }
                current = end;
            }
            Command::Close => {}
            _ => {}
        }
    }
    assert_eq!(cubics, points.len());
}

#[test]
fn smoothed_polygon_and_star_tangents_follow_the_edges_without_spikes() {
    let triangle = [
        Point::new(0., 100.),
        Point::new(50., 0.),
        Point::new(100., 100.),
    ];
    assert_smoothed_handles_follow_polygon_edges(&triangle, 10.);
    assert_smoothed_handles_follow_polygon_edges(&triangle, 500.);
    let mut star = Vec::new();
    for i in 0..10 {
        let angle = i as f64 * PI / 5. - PI / 2.;
        let r = if i % 2 == 0 { 70. } else { 30. };
        star.push(Point::new(50. + angle.cos() * r, 50. + angle.sin() * r));
    }
    assert_smoothed_handles_follow_polygon_edges(&star, 8.);
}

#[test]
fn arc_ring_rounding_retains_the_hole_and_painted_band() {
    // Positive: a semicircular ring paints its band and leaves the hole open.
    let mut d = fixture("ellipse");
    d.nodes.get_mut("n").unwrap().arc = Some(EllipseArc {
        start_angle: 0.,
        sweep_angle: PI,
        inner_radius: 0.5,
    });
    d.validate().unwrap();
    let mut a = Engine::new();
    a.load_document(&serde_json::to_string(&d).unwrap()).unwrap();
    let pixels = a.render(&options()).unwrap();
    let alpha = |x: usize, y: usize| pixels[(y * 128 + x) * 4 + 3];
    assert!(pixels.chunks_exact(4).any(|p| p[3] == 255), "the ring paints");
    // The node is 80x64 at (16.125, 12.375); the hole is the inner
    // semi-ellipse below the diameter and the band lies outside it.
    for (x, y) in [(56, 54), (46, 54), (66, 54)] {
        assert_eq!(alpha(x, y), 0, "hole sample {x},{y}");
    }
    assert_eq!(alpha(56, 70), 255, "band sample 56,70");
    d.nodes.get_mut("n").unwrap().corner_radius = 3.;
    d.validate().unwrap();
    a.load_document(&serde_json::to_string(&d).unwrap()).unwrap();
    let rounded = a.render(&options()).unwrap();
    assert_ne!(pixels, rounded);
    assert_eq!(rounded[(54 * 128 + 56) * 4 + 3], 0);
    assert_eq!(rounded[(70 * 128 + 56) * 4 + 3], 255);
}
