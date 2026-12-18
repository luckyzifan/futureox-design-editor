use super::*;
use serde_json::json;
fn fixture() -> Document {
    let mut doc: Document =
        serde_json::from_value(json!({"schemaVersion":16,"id":"d","name":"support",
        "pages":[{"id":"p","name":"p","children":[],"background":"#ffffff"}],"nodes":{}}))
        .unwrap();
    let node:Node=serde_json::from_value(json!({"id":"n","kind":"vector","width":20,"height":20,
        "fills":[{"kind":"solid","color":"#123456"}],
        "vectorGeometry":{"fillRule":"nonzero","fill":[{"move":[0.,0.]},{"cubic":[-2.,6.,24.,6.,20.,20.]},{"line":[0.,20.]},"close"]}})).unwrap();
    for i in 0..1001 {
        let mut n = node.clone();
        n.id = format!("n{i}");
        n.transform = Transform([
            1.,
            0.,
            0.,
            1.,
            if i == 0 { 0. } else { 10000. + i as f64 * 24. },
            0.,
        ]);
        doc.pages[0].children.push(n.id.clone());
        doc.nodes.insert(n.id.clone(), n);
    }
    doc
}
fn prepare(
    doc: &Document,
    camera: Transform,
    guard: Rect,
    early: bool,
) -> (HashMap<String, Prepared>, usize) {
    let fonts = Fonts::new();
    let mut paths = HashMap::new();
    let mut strokes = Default::default();
    let mut prepared = HashMap::new();
    let mut segments = 0;
    for root in &doc.pages[0].children {
        prepare_node_geometry_impl(
            root,
            camera,
            (doc, &fonts, guard, true),
            &mut paths,
            &mut strokes,
            &mut prepared,
            &mut segments,
            early,
        )
        .unwrap();
    }
    (prepared, paths.len())
}
#[test]
fn uniform_primitive_paths_cache_one_command_buffer() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 16, "id": "d-uniform", "name": "uniform",
        "pages": [{"id": "p", "name": "p", "children": ["box"], "background": "#ffffff"}],
        "nodes": {"box": {"id": "box", "kind": "rectangle", "width": 40., "height": 30.,
            "fills": [{"kind": "solid", "color": "#123456"}]}}
    }))
    .unwrap();
    let fonts = Fonts::new();
    let mut paths = HashMap::new();
    let mut strokes = Default::default();
    let mut prepared = HashMap::new();
    let mut segments = 0;
    prepare_node_geometry_impl(
        "box",
        Transform::default(),
        (&doc, &fonts, Rect::new(-8, -8, 80, 80), true),
        &mut paths,
        &mut strokes,
        &mut prepared,
        &mut segments,
        false,
    )
    .unwrap();
    let cached = &paths["box"];
    let (fill, stroke) = cached.pair();
    assert!(matches!(
        cached.as_ref(),
        crate::path::LocalPaths::Uniform(_)
    ));
    assert_eq!(fill as *const _, stroke as *const _);
    assert!(!fill.commands.is_empty());

    let line: Node =
        serde_json::from_value(json!({"id": "l", "kind": "line", "width": 10., "height": 20.}))
            .unwrap();
    let line_paths = line.local_paths().unwrap();
    let (line_fill, line_stroke) = line_paths.pair();
    assert!(matches!(line_paths, crate::path::LocalPaths::Owned(_)));
    assert!(line_fill.commands.is_empty());
    assert!(!line_stroke.commands.is_empty());
}
#[test]
fn distant_authored_curves_do_not_materialize_paths_and_keep_exact_prepared_output() {
    let doc = fixture();
    let (reference, old_paths) =
        prepare(&doc, Transform::default(), Rect::new(-1, -1, 66, 66), false);
    let (candidate, new_paths) =
        prepare(&doc, Transform::default(), Rect::new(-1, -1, 66, 66), true);
    assert_eq!(old_paths, 1001);
    assert_eq!(new_paths, 1);
    for (id, a) in reference {
        let b = &candidate[&id];
        assert_eq!(a.bounds, b.bounds);
        assert_eq!(a.matrix, b.matrix);
        assert_eq!(a.halo, b.halo);
        assert_eq!(a.segments, b.segments);
        assert_eq!(
            serde_json::to_vec(&*a.fill).unwrap(),
            serde_json::to_vec(&*b.fill).unwrap()
        );
    }
}
#[test]
fn transformed_curve_and_shadow_neighbourhoods_keep_the_original_geometry() {
    let mut doc = fixture();
    doc.pages[0].children.truncate(1);
    doc.nodes.retain(|id, _| id == "n0");
    let n = doc.nodes.get_mut("n0").unwrap();
    n.effects = serde_json::from_value(
        json!([{"kind":"shadow","radius":8,"x":12,"y":-3,"color":"#000000"}]),
    )
    .unwrap();
    for x in [-60., -30., -12.5, 0., 63.5, 90.] {
        for angle in [-0.4_f64, 0., 0.7] {
            let camera = Transform([
                angle.cos(),
                angle.sin(),
                -angle.sin(),
                angle.cos(),
                x,
                12.375,
            ]);
            let (a, _) = prepare(&doc, camera, Rect::new(-1, -1, 66, 66), false);
            let (b, _) = prepare(&doc, camera, Rect::new(-1, -1, 66, 66), true);
            assert_eq!(a["n0"].bounds, b["n0"].bounds);
            assert_eq!(
                serde_json::to_vec(&*a["n0"].fill).unwrap(),
                serde_json::to_vec(&*b["n0"].fill).unwrap()
            );
        }
    }
}
#[test]
fn a_distant_clip_frame_with_a_shadow_does_not_build_descendant_paths() {
    let mut doc: Document =
        serde_json::from_value(json!({"schemaVersion":16,"id":"d","name":"support",
        "pages":[{"id":"p","name":"p","children":["frame"],"background":"#ffffff"}],"nodes":{}}))
        .unwrap();
    let mut frame: Node = serde_json::from_value(
        json!({"id":"frame","kind":"frame","width":100,"height":80,"clip":true,
        "effects":[{"kind":"shadow","visible":true,"radius":8,"x":4,"y":6,"color":"#000000"}]}),
    )
    .unwrap();
    frame.children.push("child".into());
    frame.transform = Transform([1., 0., 0., 1., 5000., 5000.]);
    let child: Node =
        serde_json::from_value(json!({"id":"child","kind":"rectangle","width":40,"height":20}))
            .unwrap();
    doc.nodes.insert(frame.id.clone(), frame);
    doc.nodes.insert(child.id.clone(), child);
    let (prepared, paths) = prepare(&doc, Transform::default(), Rect::new(0, 0, 64, 64), true);
    assert_eq!(paths, 0, "descendant geometry was built");
    assert!(prepared["frame"].fill.is_empty());
    assert!(prepared["frame"].bounds.empty());
}
#[test]
fn enclosing_guard_reuses_straddling_polygons_strokes_and_offscreen_clipped_frames_bit_identically()
{
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 16,
        "id": "d-enclosing",
        "name": "enclosing reuse",
        "pages": [{"id": "p", "name": "p", "children": ["distant_frame", "straddle_rect", "straddle_individual_stroke", "straddle_ellipse", "straddle_curve"], "background": "#ffffff"}],
        "nodes": {
            "distant_frame": {
                "id": "distant_frame", "kind": "frame", "width": 120, "height": 90, "clip": true,
                "transform": [1., 0., 0., 1., 6000., 6000.],
                "children": ["distant_child"],
                "effects": [{"kind": "shadow", "visible": true, "radius": 6, "x": 2, "y": 3, "color": "#000000"}]
            },
            "distant_child": {
                "id": "distant_child", "kind": "rectangle", "width": 50, "height": 40,
                "fills": [{"kind": "solid", "color": "#ff0000"}],
                "effects": [{"kind": "blur", "visible": true, "radius": 8, "color": "#000000"}]
            },
            "straddle_rect": {
                "id": "straddle_rect", "kind": "rectangle", "width": 40, "height": 30,
                "transform": [1., 0., 0., 1., -4., -3.],
                "fills": [{"kind": "solid", "color": "#114488"}],
                "strokes": [
                    {"visible": true, "width": 2., "align": "center", "paint": {"kind": "solid", "color": "#222222"}},
                    {"visible": false, "width": 4., "align": "inside", "paint": {"kind": "solid", "color": "#999999"}}
                ]
            },
            "straddle_individual_stroke": {
                "id": "straddle_individual_stroke", "kind": "rectangle", "width": 32, "height": 24,
                "transform": [1., 0., 0., 1., -2., -2.],
                "strokeTopWeight": 3., "strokeRightWeight": 1., "strokeBottomWeight": 2., "strokeLeftWeight": 0.,
                "fills": [{"kind": "solid", "color": "#336699"}],
                "strokes": [{"visible": true, "width": 2., "align": "inside", "paint": {"kind": "solid", "color": "#111111"}}]
            },
            "straddle_ellipse": {
                "id": "straddle_ellipse", "kind": "ellipse", "width": 36, "height": 28,
                "transform": [1., 0., 0., 1., 2., 1.],
                "fills": [{"kind": "solid", "color": "#228844"}],
                "strokes": [{"visible": true, "width": 1.5, "align": "outside", "paint": {"kind": "solid", "color": "#111111"}}]
            },
            "straddle_curve": {
                "id": "straddle_curve", "kind": "vector", "width": 50, "height": 40,
                "fills": [{"kind": "solid", "color": "#882244"}],
                "strokes": [{"visible": true, "width": 1.25, "align": "center", "paint": {"kind": "solid", "color": "#333333"}}],
                "vectorGeometry": {"fillRule": "nonzero", "fill": [{"move": [0., 0.]}, {"cubic": [12., -6., 38., 46., 50., 40.]}, {"line": [0., 40.]}, "close"]}
            }
        }
    })).unwrap();
    let fonts = Fonts::new();
    let camera = Transform([64., 0., 0., 64., 0., 0.]);
    let wide_guard = Rect::new(-512, -512, 3072, 3072);
    let tile_guard = Rect::new(0, 0, 514, 514);

    let mut wide_paths = HashMap::new();
    let mut wide_strokes = Default::default();
    let mut wide = HashMap::new();
    let mut wide_segments = 0;
    for root in &doc.pages[0].children {
        prepare_node_geometry_indexed(
            root,
            camera,
            (&doc, &fonts, wide_guard, false),
            &mut wide_paths,
            &mut wide_strokes,
            &mut wide,
            &mut wide_segments,
            None,
            None,
            None,
        )
        .unwrap();
    }
    assert!(!wide_paths.contains_key("distant_child"));

    let mut reused = HashMap::new();
    let mut reused_segments = 0;
    for root in &doc.pages[0].children {
        prepare_node_geometry_indexed(
            root,
            camera,
            (&doc, &fonts, tile_guard, false),
            &mut wide_paths,
            &mut wide_strokes,
            &mut reused,
            &mut reused_segments,
            None,
            Some(&wide),
            None,
        )
        .unwrap();
    }
    assert!(!wide_paths.contains_key("distant_child"));
    assert!(Arc::ptr_eq(
        &reused["straddle_rect"].fill,
        &wide["straddle_rect"].fill
    ));
    assert!(Arc::ptr_eq(
        &reused["straddle_rect"].strokes[0],
        &wide["straddle_rect"].strokes[0]
    ));
    assert!(Arc::ptr_eq(
        &reused["straddle_individual_stroke"].strokes[0],
        &wide["straddle_individual_stroke"].strokes[0]
    ));
    assert!(Arc::ptr_eq(
        &reused["straddle_ellipse"].fill,
        &wide["straddle_ellipse"].fill
    ));
    assert!(Arc::ptr_eq(
        &reused["straddle_curve"].strokes[0],
        &wide["straddle_curve"].strokes[0]
    ));

    let mut fresh_paths = HashMap::new();
    let mut fresh_strokes = Default::default();
    let mut fresh = HashMap::new();
    let mut fresh_segments = 0;
    for root in &doc.pages[0].children {
        prepare_node_geometry_indexed(
            root,
            camera,
            (&doc, &fonts, tile_guard, false),
            &mut fresh_paths,
            &mut fresh_strokes,
            &mut fresh,
            &mut fresh_segments,
            None,
            None,
            None,
        )
        .unwrap();
    }
    assert_eq!(reused_segments, fresh_segments);
    assert_eq!(reused.len(), fresh.len());
    for (id, expected) in &fresh {
        let actual = &reused[id];
        assert_eq!(actual.bounds, expected.bounds, "bounds mismatch on {id}");
        assert_eq!(
            serde_json::to_vec(&actual.fill_bounds).unwrap(),
            serde_json::to_vec(&expected.fill_bounds).unwrap(),
            "fill_bounds mismatch on {id}"
        );
        assert_eq!(
            actual.fill_program_bounds, expected.fill_program_bounds,
            "fill_program_bounds mismatch on {id}"
        );
        assert_eq!(
            actual.stroke_program_bounds, expected.stroke_program_bounds,
            "stroke_program_bounds mismatch on {id}"
        );
        assert_eq!(actual.halo, expected.halo, "halo mismatch on {id}");
        assert_eq!(
            actual.segments, expected.segments,
            "segments mismatch on {id}"
        );
        assert_eq!(
            serde_json::to_vec(&*actual.fill).unwrap(),
            serde_json::to_vec(&*expected.fill).unwrap(),
            "fill mismatch on {id}"
        );
        for (s_idx, (sa, sb)) in actual.strokes.iter().zip(&expected.strokes).enumerate() {
            assert_eq!(
                serde_json::to_vec(&**sa).unwrap(),
                serde_json::to_vec(&**sb).unwrap(),
                "stroke {s_idx} mismatch on {id}"
            );
        }
    }
}

#[test]
fn neutral_clipped_frame_reuses_cached_path_and_keeps_identical_prepared_output() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 16,
        "id": "d-neutral-clip",
        "name": "neutral clip",
        "pages": [{"id": "p", "name": "p", "children": ["frame"], "background": "#ffffff"}],
        "nodes": {
            "frame": {
                "id": "frame",
                "kind": "frame",
                "width": 80.,
                "height": 60.,
                "clip": true,
                "fills": [{"kind": "solid", "color": "#123456"}],
                "strokes": [{
                    "visible": true,
                    "width": 2.,
                    "align": "inside",
                    "paint": {"kind": "solid", "color": "#222222"}
                }]
            }
        }
    }))
    .unwrap();
    let fonts = Fonts::new();
    let camera = Transform::default();
    let guard = Rect::new(0, 0, 64, 64);

    let mut fresh_paths = HashMap::new();
    let mut fresh_strokes = Default::default();
    let mut fresh = HashMap::new();
    let mut fresh_segments = 0;
    let fresh_rect = prepare_node_geometry_impl(
        "frame",
        camera,
        (&doc, &fonts, guard, true),
        &mut fresh_paths,
        &mut fresh_strokes,
        &mut fresh,
        &mut fresh_segments,
        false,
    )
    .unwrap();

    let cached = Arc::new(doc.nodes["frame"].local_paths().unwrap());
    let mut cached_paths = HashMap::from([("frame".to_owned(), Arc::clone(&cached))]);
    let mut cached_strokes = Default::default();
    let mut cached_prepared = HashMap::new();
    let mut cached_segments = 0;
    let cached_rect = prepare_node_geometry_impl(
        "frame",
        camera,
        (&doc, &fonts, guard, true),
        &mut cached_paths,
        &mut cached_strokes,
        &mut cached_prepared,
        &mut cached_segments,
        false,
    )
    .unwrap();
    assert!(Arc::ptr_eq(&cached_paths["frame"], &cached));
    assert_eq!(cached_segments, fresh_segments);
    assert_eq!(cached_rect, fresh_rect);
    let actual = &cached_prepared["frame"];
    let expected = &fresh["frame"];
    assert_eq!(actual.bounds, expected.bounds);
    assert_eq!(actual.matrix, expected.matrix);
    assert_eq!(actual.halo, expected.halo);
    assert_eq!(actual.segments, expected.segments);
    assert_eq!(actual.fill_program_bounds, expected.fill_program_bounds);
    assert_eq!(actual.stroke_program_bounds, expected.stroke_program_bounds);
    assert_eq!(
        serde_json::to_vec(&actual.fill_bounds).unwrap(),
        serde_json::to_vec(&expected.fill_bounds).unwrap()
    );
    assert_eq!(
        serde_json::to_vec(&*actual.fill).unwrap(),
        serde_json::to_vec(&*expected.fill).unwrap()
    );
    assert_eq!(actual.strokes.len(), expected.strokes.len());
    for (a, b) in actual.strokes.iter().zip(&expected.strokes) {
        assert_eq!(
            serde_json::to_vec(&**a).unwrap(),
            serde_json::to_vec(&**b).unwrap()
        );
    }

    let far = Arc::new(crate::path::LocalPaths::Uniform(
        crate::path::Path::polygon(
            &[
                crate::math::Point::new(1000., 1000.),
                crate::math::Point::new(1010., 1000.),
                crate::math::Point::new(1010., 1010.),
                crate::math::Point::new(1000., 1010.),
            ],
            true,
        ),
    ));
    let mut far_paths = HashMap::from([("frame".to_owned(), Arc::clone(&far))]);
    let mut far_strokes = Default::default();
    let mut far_prepared = HashMap::new();
    let mut far_segments = 0;
    let far_rect = prepare_node_geometry_impl(
        "frame",
        camera,
        (&doc, &fonts, guard, true),
        &mut far_paths,
        &mut far_strokes,
        &mut far_prepared,
        &mut far_segments,
        false,
    )
    .unwrap();
    assert_eq!(far_rect, Rect::default());
    assert!(Arc::ptr_eq(&far_paths["frame"], &far));
    assert_eq!(far_paths.len(), 1);
    assert!(far_prepared["frame"].fill.is_empty());
    assert!(far_prepared["frame"].bounds.empty());

    let vector_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 16,
        "id": "d-neutral-vector",
        "name": "neutral vector",
        "pages": [{"id": "p", "name": "p", "children": ["vector_frame"], "background": "#ffffff"}],
        "nodes": {
            "vector_frame": {
                "id": "vector_frame",
                "kind": "frame",
                "width": 80.,
                "height": 60.,
                "clip": true,
                "fills": [{"kind": "solid", "color": "#123456"}],
                "vectorGeometry": {
                    "fillRule": "nonzero",
                    "fill": [
                        {"move": [5000., 5000.]},
                        {"line": [5010., 5000.]},
                        {"line": [5010., 5010.]},
                        {"line": [5000., 5010.]},
                        "close"
                    ]
                }
            }
        }
    }))
    .unwrap();
    let mut absent_paths = HashMap::new();
    let mut absent_strokes = Default::default();
    let mut absent_prepared = HashMap::new();
    let mut absent_segments = 0;
    let absent_rect = prepare_node_geometry_impl(
        "vector_frame",
        camera,
        (&vector_doc, &fonts, guard, true),
        &mut absent_paths,
        &mut absent_strokes,
        &mut absent_prepared,
        &mut absent_segments,
        false,
    )
    .unwrap();
    assert_eq!(absent_rect, Rect::default());
    assert!(absent_paths.is_empty());
    assert!(absent_prepared["vector_frame"].fill.is_empty());
    assert!(absent_prepared["vector_frame"].bounds.empty());
}
