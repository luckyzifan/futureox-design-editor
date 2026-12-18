use super::*;
use serde_json::json;

#[test]
fn open_path_inside_and_outside_stroke_renders_hits_and_outlines_at_1x() {
    for align in ["inside", "outside", "center"] {
        let node_json = json!({
            "id": "l", "kind": "vector",
            "transform": [1, 0, 0, 1, 20, 50],
            "width": 100, "height": 10,
            "network": {
                "fillRule": "nonzero",
                "vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 100, "y": 0}],
                "edges": [{"id": "e", "from": "a", "to": "b"}]
            },
            "strokes": [{
                "visible": true, "width": 10, "align": align,
                "cap": "butt", "join": "miter",
                "paint": {"kind": "solid", "color": "#ff0000"}
            }]
        });
        let doc = json!({
            "schemaVersion": 19,
            "id": "open-align",
            "name": "open-align",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["l"]}],
            "nodes": { "l": node_json }
        });
        let node: scene::Node = serde_json::from_value(node_json.clone()).unwrap();

        // 1. Hit testing must find the line at 1x stroke width for inside, outside, and center.
        assert!(
            hit_test(&node, math::Point::new(50., 0.), 0.).unwrap(),
            "{align} hit_test center"
        );
        assert!(
            hit_test(&node, math::Point::new(50., 4.), 0.).unwrap(),
            "{align} hit_test 1x edge"
        );
        assert!(
            !hit_test(&node, math::Point::new(50., 8.), 0.).unwrap(),
            "{align} must not hit at 2x"
        );
        assert!(
            hit_test_device(
                &node,
                math::Point::new(70., 50.),
                math::Transform([1., 0., 0., 1., 20., 50.]),
                0.
            )
            .unwrap(),
            "{align} hit_test_device"
        );
        assert!(
            !hit_test_device(
                &node,
                math::Point::new(70., 40.),
                math::Transform([1., 0., 0., 1., 20., 50.]),
                0.
            )
            .unwrap(),
            "{align} hit_test_device must not hit at 2x"
        );

        // 2. Software render must paint 10px centered stroke (y=46..54 red, y=42 & 58 transparent).
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let opts = engine
            .parse_options(json!({
                "pageId": "p", "width": 140, "height": 100,
                "view": {"x": 0, "y": 0, "zoom": 1},
                "transparent": true, "grid": false
            }))
            .unwrap();
        let pixels = engine.render(&opts).unwrap();
        let px = |x: usize, y: usize| -> [u8; 4] {
            let i = (y * 140 + x) * 4;
            [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]
        };
        assert_eq!(
            px(70, 50),
            [255, 0, 0, 255],
            "{align} center pixel must be red"
        );
        assert_eq!(
            px(70, 46),
            [255, 0, 0, 255],
            "{align} upper 1x pixel must be red"
        );
        assert_eq!(
            px(70, 54),
            [255, 0, 0, 255],
            "{align} lower 1x pixel must be red"
        );
        assert_eq!(
            px(70, 42)[3],
            0,
            "{align} y=42 must be transparent (not 2x)"
        );
        assert_eq!(
            px(70, 58)[3],
            0,
            "{align} y=58 must be transparent (not 2x)"
        );

        // 3. Outline geometry must produce non-empty 10px-tall outline.
        let outlined_json =
            geometry(&json!({ "operation": "outline", "nodes": [node_json] }).to_string()).unwrap();
        let outlined: Vec<Vec<Vec<math::Point>>> = serde_json::from_str(&outlined_json).unwrap();
        let pts: Vec<math::Point> = outlined.into_iter().flatten().flatten().collect();
        assert!(!pts.is_empty(), "{align} outline must not be empty");
        let min_x = pts.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
        let max_x = pts.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max);
        let min_y = pts.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
        let max_y = pts.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max);
        assert!(
            ((max_x - min_x) - 100.).abs() < 0.5,
            "{align} outline width={}",
            max_x - min_x
        );
        assert!(
            ((max_y - min_y) - 10.).abs() < 0.5,
            "{align} outline height={}",
            max_y - min_y
        );
    }
}

#[test]
fn binary_hit_test_resident_and_incremental_text_patch_utf8_preserve_runs_and_fail_closed() {
    let doc = json!({
        "schemaVersion": 28,
        "id": "phase1-abi",
        "name": "phase1-abi",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["rect", "txt"]}],
        "nodes": {
            "rect": {
                "id": "rect",
                "kind": "rectangle",
                "width": 40,
                "height": 30,
                "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 20.0],
                "fills": [{"kind": "solid", "color": "#3366ff"}]
            },
            "txt": {
                "id": "txt",
                "kind": "text",
                "width": 120,
                "height": 40,
                "text": "Hello 世界",
                "textRuns": [
                    {"start": 0, "end": 6, "fontWeight": 700},
                    {"start": 6, "end": 8, "italic": true}
                ],
                "fills": [{"kind": "solid", "color": "#111111"}]
            }
        }
    });
    let mut engine = Engine::new();
    engine
        .load_font(include_bytes!("../tests/RobotoMono-Regular.ttf"))
        .unwrap();
    engine.load_document(&doc.to_string()).unwrap();
    engine.resolve_layout().unwrap();

    // Resident hit-test hits inside [10..50, 20..50] and misses outside without JSON node roundtrip.
    let m = math::Transform([1.0, 0.0, 0.0, 1.0, 10.0, 20.0]);
    assert!(
        hit_test_resident_device(&engine, "rect", math::Point::new(25.0, 35.0), m, 2.0).unwrap()
    );
    assert!(
        !hit_test_resident_device(&engine, "rect", math::Point::new(80.0, 35.0), m, 2.0).unwrap()
    );

    // Batch f64 slice pose update moves "rect" to (100, 200) without JSON serialization.
    assert!(
        apply_interaction_transforms_slice(
            &mut engine,
            "rect",
            &[1.0, 0.0, 0.0, 1.0, 100.0, 200.0],
        )
        .unwrap()
    );
    assert_eq!(
        engine.source_doc.as_ref().unwrap().nodes["rect"]
            .transform
            .0[4],
        100.0
    );
    assert!(apply_interaction_transforms_slice(&mut engine, "rect", &[1.0, 2.0]).is_err());

    // Incremental UTF-8 text splice ("Hello " -> "Hi 🚀 ", 6 bytes replaced by "Hi 🚀 " = 8 UTF-8 bytes, 6 UTF-16 units -> 6 UTF-16 units).
    // Let's also test changing UTF-16 length ("Hi 🚀✨ " = 7 UTF-16 code units, +1 UTF-16 shift on trailing CJK run!).
    patch_text_node_utf8(&mut engine, "txt", 0, 6, "Hi 🚀✨ ").unwrap();
    let updated = &engine.source_doc.as_ref().unwrap().nodes["txt"];
    assert_eq!(updated.text, "Hi 🚀✨ 世界");
    assert_eq!(updated.text_runs.len(), 2);
    assert_eq!(
        (updated.text_runs[0].start, updated.text_runs[0].end),
        (0, 7)
    );
    assert_eq!(
        (updated.text_runs[1].start, updated.text_runs[1].end),
        (7, 9)
    );

    // Mid-codepoint invalid UTF-8 byte boundary fails closed without mutating text.
    let emoji_mid = "Hi ".len() + 1;
    assert!(patch_text_node_utf8(&mut engine, "txt", emoji_mid, emoji_mid + 1, "x").is_err());
    assert_eq!(
        engine.source_doc.as_ref().unwrap().nodes["txt"].text,
        "Hi 🚀✨ 世界"
    );
}
