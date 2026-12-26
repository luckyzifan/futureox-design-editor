use futureox_design_kernel::{
    math::{Point, Rect},
    path::{Contour, winding},
    raster::rasterize,
    scene::Stroke,
    stroke::{dash_with_offset, expand},
};
use serde_json::json;
fn line() -> Vec<Contour> {
    vec![Contour {
        points: vec![Point::new(0., 0.), Point::new(40., 0.)],
        closed: false,
    }]
}
fn svg_line() -> Vec<Contour> {
    vec![Contour {
        points: vec![Point::new(24., 46.), Point::new(119., 46.)],
        closed: false,
    }]
}
fn dot_stroke(cap: &str, dash: &str, offset: f64) -> Stroke {
    serde_json::from_value(json!({
        "paint": {"kind": "solid", "color": "#4e2ad9"},
        "width": 8,
        "cap": cap,
        "join": "miter",
        "dash": dash,
        "dashOffset": offset
    }))
    .unwrap()
}
fn covered(cs: &[Contour], x: f64, y: f64) -> bool {
    winding(Point::new(x, y), cs) != 0
}
#[test]
fn positive_negative_periodic_and_zero_length_dash_phases() {
    let spans = |offset| {
        dash_with_offset(&line(), "10 10", offset)
            .unwrap()
            .iter()
            .map(|c| (c.points[0].x, c.points.last().unwrap().x))
            .collect::<Vec<_>>()
    };
    assert_eq!(spans(5.), vec![(0., 5.), (15., 25.), (35., 40.)]);
    assert_eq!(spans(-5.), vec![(5., 15.), (25., 35.)]);
    assert_eq!(spans(25.), spans(5.));
    assert!(dash_with_offset(&line(), "0 10", 0.).unwrap().is_empty());
    assert!(dash_with_offset(&line(), "10 10", f64::NAN).is_err());
}
#[test]
fn uniform_and_variable_width_traversals_share_dash_phase() {
    for offset in [-25., -5., 0., 5., 10., 25.] {
        let mut s:Stroke=serde_json::from_value(json!({"paint":{"kind":"solid","color":"#000000"},"width":4,"cap":"butt","join":"bevel","dash":"10 10","dashOffset":offset})).unwrap();
        let a = expand(&line(), &s, 0.01, 0.).unwrap();
        s.width_profile =
            serde_json::from_value(json!([{"position":0,"left":1,"right":1}])).unwrap();
        let b = expand(&line(), &s, 0.01, 0.).unwrap();
        let clip = Rect {
            x: -5,
            y: -5,
            w: 50,
            h: 10,
        };
        assert_eq!(
            rasterize(&a, clip, false).data,
            rasterize(&b, clip, false).data,
            "offset {offset}"
        );
    }
}

#[test]
fn zero_length_dashes_keep_round_and_square_caps_and_drop_butt() {
    // 95px line from x=24: zero dashes at 0,12,…,84 => eight dots of width 8.
    let round = expand(&svg_line(), &dot_stroke("round", "0 12", 0.), 0.01, 0.).unwrap();
    for x in [24., 36., 48., 60., 72., 84., 96., 108.] {
        assert!(covered(&round, x, 46.), "round dot at x={x}");
    }
    for x in [18., 30., 42., 119.] {
        assert!(!covered(&round, x, 46.), "round gap at x={x}");
    }
    assert!(
        !covered(&round, 20.5, 42.5),
        "round cap is not a square corner"
    );

    let square = expand(&svg_line(), &dot_stroke("square", "0 12", 0.), 0.01, 0.).unwrap();
    assert!(covered(&square, 20.5, 42.5), "square cap fills its corner");
    assert!(covered(&square, 24., 46.));
    assert!(!covered(&square, 30., 46.));

    let butt = expand(&svg_line(), &dot_stroke("butt", "0 12", 0.), 0.01, 0.).unwrap();
    assert!(
        butt.is_empty(),
        "butt caps stay invisible for zero-length dashes"
    );

    // Offset 3 skips 9px of the 12px gap: dots move to x=33,…,117.
    let shifted = expand(&svg_line(), &dot_stroke("round", "0 12", 3.), 0.01, 0.).unwrap();
    assert!(!covered(&shifted, 24., 46.));
    assert!(covered(&shifted, 33., 46.));
    assert!(covered(&shifted, 117., 46.));
    assert!(!covered(&shifted, 39., 46.));

    // Square caps rotate with a diagonal path instead of staying axis-aligned.
    let diagonal = vec![Contour {
        points: vec![Point::new(30., 30.), Point::new(90., 90.)],
        closed: false,
    }];
    let rotated = expand(&diagonal, &dot_stroke("square", "0 200", 0.), 0.01, 0.).unwrap();
    assert!(
        covered(&rotated, 30., 25.2),
        "rotated square covers the diagonal tip"
    );
    assert!(
        !covered(&rotated, 26.5, 26.5),
        "rotated square leaves the axis-aligned corner empty"
    );
}

#[test]
fn zero_length_dashes_match_profiled_traversal_and_keep_all_zero_solid() {
    let clip = Rect {
        x: 0,
        y: 0,
        w: 148,
        h: 108,
    };
    for cap in ["round", "square", "butt"] {
        for offset in [-3., 0., 3., 12.] {
            let mut uniform = dot_stroke(cap, "0 12", offset);
            let a = expand(&svg_line(), &uniform, 0.01, 0.).unwrap();
            uniform.width_profile =
                serde_json::from_value(json!([{"position":0,"left":1,"right":1}])).unwrap();
            let b = expand(&svg_line(), &uniform, 0.01, 0.).unwrap();
            assert_eq!(
                rasterize(&a, clip, false).data,
                rasterize(&b, clip, false).data,
                "cap {cap} offset {offset}"
            );
        }
    }
    // A finite zero dash at the exact endpoint still paints with round/square.
    let endpoint_line = vec![Contour {
        points: vec![Point::new(24., 46.), Point::new(120., 46.)],
        closed: false,
    }];
    for cap in ["round", "square"] {
        let out = expand(&endpoint_line, &dot_stroke(cap, "0 12", 0.), 0.01, 0.).unwrap();
        assert!(covered(&out, 120., 46.), "endpoint dot for {cap}");
    }
    // All-zero patterns remain SVG "none" (solid), and invalid patterns fail closed.
    let solid = expand(&svg_line(), &dot_stroke("round", "0 0", 0.), 0.01, 0.).unwrap();
    assert!(covered(&solid, 71.5, 46.));
    assert!(expand(&svg_line(), &dot_stroke("round", "-1 12", 0.), 0.01, 0.).is_err());
    assert!(
        expand(
            &svg_line(),
            &dot_stroke("round", "0 0.0000001", 0.),
            0.01,
            0.
        )
        .is_err()
    );
}

#[test]
fn a_short_gap_cannot_fill_a_long_gap_or_drop_a_zero_length_dot() {
    for cap in ["round", "square"] {
        let stroke = dot_stroke(cap, "6 2 0 18", 0.);
        let geometry = expand(&svg_line(), &stroke, 0.01, 0.).unwrap();
        assert!(
            covered(&geometry, 35., 46.),
            "{cap} dot must extend beyond the first dash"
        );
        assert!(
            !covered(&geometry, 41., 46.),
            "{cap} longer gap must stay clear"
        );
        assert!(
            covered(&geometry, 51., 46.),
            "{cap} next period must start with ink"
        );
        let short = dot_stroke(cap, "6 2 4 3", 0.);
        let joined = expand(&svg_line(), &short, 0.01, 0.).unwrap();
        for x in 25..118 {
            assert!(covered(&joined, f64::from(x), 46.));
        }
    }
    let butt = dot_stroke("butt", "6 2", 0.);
    let geometry = expand(&svg_line(), &butt, 0.01, 0.).unwrap();
    assert!(!covered(&geometry, 31., 46.));
}
