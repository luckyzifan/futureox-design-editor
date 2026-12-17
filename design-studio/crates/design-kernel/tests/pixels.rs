use futureox_design_kernel::{
    Engine, RenderOptions, View, coverage,
    math::{Point, Rect, Transform},
    path::{Contour, Path},
    raster::rasterize,
};
use serde_json::json;
fn contour(x: f64, y: f64, w: f64, h: f64) -> Contour {
    Contour {
        points: vec![
            Point::new(x, y),
            Point::new(x + w, y),
            Point::new(x + w, y + h),
            Point::new(x, y + h),
        ],
        closed: true,
    }
}
#[test]
fn fractional_rectangle_coverage_is_analytic_in_both_axes() {
    for x in [0., 0.1, 0.125, 0.25, 0.5, 0.9] {
        for y in [0., 0.1, 0.125, 0.3, 0.5, 0.9] {
            let c = contour(x, y, 1.25, 2.7);
            let mask = rasterize(&[c], Rect::new(-1, -1, 5, 6), true);
            for yy in -1..5 {
                for xx in -1..4 {
                    let expected =
                        coverage::rectangle_pixel([x, y, x + 1.25, y + 2.7], xx as f64, yy as f64);
                    assert!((mask.at(xx, yy) as f64 - expected).abs() < 6e-8);
                }
            }
        }
    }
}
#[test]
fn rectangle_recognition_rejects_rotations_holes_and_bow_ties() {
    let c = contour(0., 0., 4., 5.);
    assert_eq!(
        coverage::rectangle(std::slice::from_ref(&c)),
        Some([0., 0., 4., 5.])
    );
    let mut reverse = c.clone();
    reverse.points.reverse();
    assert!(coverage::rectangle(&[reverse]).is_some());
    assert!(coverage::rectangle(&[c.clone(), contour(1., 1., 1., 1.)]).is_none());
    let mut bow = c.clone();
    bow.points.swap(1, 2);
    assert!(coverage::rectangle(&[bow]).is_none());
    let mut open = c.clone();
    open.closed = false;
    assert!(coverage::rectangle(&[open]).is_none());
    let mut skew = c;
    skew.points[1].y += 1e-10;
    assert!(coverage::rectangle(&[skew]).is_none());
    let mut ulp_tilt = contour(0., 0., 4., 5.);
    ulp_tilt.points[2].y = ulp_tilt.points[2].y.next_down();
    assert_eq!(
        coverage::rectangle(&[ulp_tilt]),
        Some([0., 0., 4., 5.]),
        "a one-ulp transform rounding tilt is still an axis-aligned rectangle"
    );
}
#[test]
fn primitive_rectangle_and_butt_stroke_keep_fractional_bounds() {
    let cs = Path::rectangle(20.4, 12.6, [0.; 4], 0.)
        .flatten(Transform([1., 0., 0., 1., 8.1, 8.3]), 0.125)
        .unwrap();
    assert_eq!(coverage::rectangle(&cs), Some([8.1, 8.3, 28.5, 20.9]));
    let outlines = futureox_design_kernel::stroke::outline(
        &[Contour {
            points: vec![Point::new(8., 8.5), Point::new(40., 8.5)],
            closed: false,
        }],
        1.,
        "butt",
        "miter",
        0.1,
    )
    .unwrap();
    assert_eq!(coverage::rectangle(&outlines), Some([8., 8., 40., 9.]));
}
#[test]
fn integer_pan_preserves_nearly_axis_aligned_thin_rectangle_at_four_percent() {
    // A Sketch 90-degree group rotation leaves cos(90deg) = 6.12e-17 in the
    // transform. At 4% zoom the grid bars are 0.4 device pixels thick, and
    // camera translation changes which corner the f64 transform rounds by
    // one ulp. Both cameras must still use the same coverage.
    let document = json!({
        "schemaVersion": 1, "id": "issue-3817", "name": "issue-3817",
        "pages": [{"id": "p", "name": "p", "children": ["bar"], "background": "#ffffff"}],
        "nodes": {
            "bar": {
                "id": "bar", "kind": "rectangle", "name": "thin bar",
                "transform": [
                    6.123233995736766e-17, -1.0, 1.0, 6.123233995736766e-17,
                    4072.5, 3494.0
                ],
                "width": 10.0, "height": 769.0,
                "fills": [{"kind": "solid", "color": "#747474", "opacity": 0.5}]
            }
        }
    })
    .to_string();
    let render = |x: f64, y: f64| -> Vec<u8> {
        let mut engine = Engine::new();
        engine.load_document(&document).unwrap();
        let options = engine
            .parse_options(json!({
                "pageId": "p", "width": 224, "height": 168,
                "view": {"x": x, "y": y, "zoom": 0.04},
                "transparent": false, "rasterProfile": "analytic"
            }))
            .unwrap();
        engine.render(&options).unwrap()
    };
    let width = 224i32;
    let height = 168i32;
    let margin = 24i32;
    for origin_x in [1.6, 2.0] {
        let base = render(origin_x, -16.0);
        assert!(
            base.chunks_exact(4)
                .any(|px| px.iter().any(|&channel| channel != 255)),
            "the thin bar must paint visible pixels"
        );
        for (dx, dy) in [(17i32, -11i32), (-13i32, 9i32)] {
            let panned = render(origin_x + f64::from(dx), -16.0 + f64::from(dy));
            assert_eq!(base.len(), (width * height * 4) as usize);
            assert_eq!(panned.len(), base.len());
            let mut differing = 0usize;
            for y in margin..height - margin {
                for x in margin..width - margin {
                    let px = x + dx;
                    let py = y + dy;
                    if px < margin || px >= width - margin || py < margin || py >= height - margin {
                        continue;
                    }
                    let base_index = ((y * width + x) * 4) as usize;
                    let panned_index = ((py * width + px) * 4) as usize;
                    if base[base_index..base_index + 4] != panned[panned_index..panned_index + 4] {
                        differing += 1;
                    }
                }
            }
            assert_eq!(
                differing, 0,
                "origin x={origin_x}, pan ({dx},{dy}) changed overlap pixels"
            );
        }
    }
}
#[test]
fn gpu_packet_carries_unrounded_rect_edges_and_pixel_guard() {
    let n = json!({"id":"n","kind":"rectangle","width":20.4,"height":12.6,"transform":[1,0,0,1,8.1,8.3],"fills":[{"kind":"solid","color":"#000000"}]});
    let doc = json!({"schemaVersion":1,"id":"d","name":"d","pages":[{"id":"p","name":"p","background":"#ffffff","children":["n"]}],"nodes":{"n":n}});
    let mut e = Engine::new();
    e.load_document(&doc.to_string()).unwrap();
    let plan = e
        .compile_gpu(&RenderOptions {
            page_id: "p".into(),
            width: 80,
            height: 80,
            view: View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: futureox_design_kernel::fidelity::RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap();
    let path = &plan.nodes["n"].fill;
    let area = path.area.as_ref().unwrap();
    let data = &plan.curves[area.first as usize * 4..(area.first + area.count) as usize * 4];
    assert_eq!(data[0], 1.);
    let remainder = |at: usize| {
        f64::from_bits((0..4).fold(0_u64, |v, i| v | ((data[at + i] as u64) << (16 * i))))
    };
    let left = f64::from(path.rect.x) + f64::from(data[4] + data[6]) + remainder(12);
    let right = f64::from(path.rect.x) + f64::from(data[5] + data[7]) + remainder(16);
    let top = f64::from(path.rect.y) + f64::from(data[8] + data[10]) + remainder(20);
    let bottom = f64::from(path.rect.y) + f64::from(data[9] + data[11]) + remainder(24);
    assert_eq!([left, top, right, bottom], [8.1, 8.3, 28.5, 20.9]);
    assert_eq!(plan.nodes["n"].fill.rect, Rect::new(7, 7, 23, 15));
}
