use futureox_design_kernel::{font::Fonts, layout, scene::Document};
use serde_json::json;

fn assert_close(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance * expected.abs().max(1.),
        "{actual} != {expected} (tolerance {tolerance})"
    );
}

#[test]
fn figma_scale_constraints_scale_text_geometry_and_font_size() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../frontend/design-client/public/fonts/NotoSansSC.ttf");
    let mut fonts = Fonts::new();
    fonts.load(&std::fs::read(path).unwrap()).unwrap();
    let legacy = json!({
        "mask": 45,
        "model": {
            "horizontal": "scale",
            "vertical": "scale",
            "referenceWidth": null,
            "referenceHeight": null
        }
    })
    .to_string();
    let mut document: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "issue-5584",
        "name": "Issue 5584",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["117"]}],
        "nodes": {
            "117": {
                "id": "117", "name": "117", "kind": "frame",
                "transform": [1, 0, 0, 1, -410, 358],
                "width": 1922, "height": 1080, "constrainProportions": true,
                "children": ["clock", "title", "rect4"]
            },
            "clock": {
                "id": "clock", "name": "9:00", "kind": "text", "text": "9:00",
                "transform": [1, 0, 0, 1, 83, 704], "width": 35, "height": 22,
                "fontSize": 16, "sizing": {"width": "hug", "height": "hug"},
                "bindings": {"sketchLegacyConstraints": legacy},
                "constraints": {
                    "horizontal": "scale", "vertical": "scale",
                    "referenceWidth": 1922, "referenceHeight": 1080
                }
            },
            "title": {
                "id": "title", "name": "Title", "kind": "text", "text": "SCALE",
                "transform": [1, 0, 0, 1, 705.5, 18], "width": 508, "height": 51,
                "fontSize": 46,
                "sizing": {"width": "hug", "height": "hug", "maxWidth": 600},
                "constraints": {
                    "horizontal": "scale", "vertical": "scale",
                    "referenceWidth": 1922, "referenceHeight": 1080
                }
            },
            "rect4": {
                "id": "rect4", "name": "矩形 4", "kind": "rectangle",
                "transform": [1, 0, 0, 1, 1214.331298828125, 70.56591796875],
                "width": 33.44486618041992, "height": 19.43405914306641,
                "constraints": {
                    "horizontal": "start", "vertical": "start",
                    "referenceWidth": 1922, "referenceHeight": 1080
                }
            }
        }
    }))
    .unwrap();
    document.validate().unwrap();
    layout::resolve(&mut document, &fonts).unwrap();
    let before = document.clone();
    let frame = document.nodes.get_mut("117").unwrap();
    frame.width = 1942.;
    frame.height = 1080. * (1942. / 1922.);
    layout::resolve(&mut document, &fonts).unwrap();
    let ratio = 1942. / 1922.;

    for id in ["clock", "title"] {
        let previous = &before.nodes[id];
        let current = &document.nodes[id];
        assert_close(current.font_size, previous.font_size * ratio, 1e-9);
        assert_close(current.width, previous.width * ratio, 1e-4);
        assert_close(current.height, previous.height * ratio, 1e-4);
        assert_close(
            current.transform.0[4],
            previous.transform.0[4] * ratio,
            1e-9,
        );
        assert_close(
            current.transform.0[5],
            previous.transform.0[5] * ratio,
            1e-9,
        );
        assert!(current.width > previous.width);
        assert!(current.height > previous.height);
        assert!(current.font_size > previous.font_size);
        if let (Some(previous_runs), Some(current_runs)) =
            (previous.text_runs.first(), current.text_runs.first())
        {
            assert_eq!(current_runs.font_size, Some(current.font_size));
            if let Some(previous_run_size) = previous_runs.font_size {
                assert_close(
                    current_runs.font_size.unwrap(),
                    previous_run_size * ratio,
                    1e-9,
                );
            }
        }
        let constraints = current.constraints.as_ref().unwrap();
        assert_eq!(constraints.reference_width, Some(1942.));
        assert_close(constraints.reference_height.unwrap(), 1080. * ratio, 1e-9);
    }
    assert_close(
        document.nodes["title"].sizing.as_ref().unwrap().max_width,
        600. * ratio,
        1e-9,
    );
    let rect_before = &before.nodes["rect4"];
    let rect_after = &document.nodes["rect4"];
    assert_eq!(rect_after.transform, rect_before.transform);
    assert_eq!(rect_after.width, rect_before.width);
    assert_eq!(rect_after.height, rect_before.height);
    assert_eq!(
        rect_after.constraints.as_ref().unwrap().reference_width,
        Some(1942.)
    );

    let settled = document.clone();
    layout::resolve(&mut document, &fonts).unwrap();
    assert_eq!(document, settled);
}
