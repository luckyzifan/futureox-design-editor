use super::*;
#[test]
fn union_keeps_opposite_winding_holes_in_one_operand() {
    fn rect(path: &mut Path, lo: f64, hi: f64, reverse: bool) {
        let corners = if reverse {
            [(lo, lo), (lo, hi), (hi, hi), (hi, lo)]
        } else {
            [(lo, lo), (hi, lo), (hi, hi), (lo, hi)]
        };
        for (i, (x, y)) in corners.into_iter().enumerate() {
            let p = Point::new(x, y);
            path.commands.push(if i == 0 {
                Command::Move(p)
            } else {
                Command::Line(p)
            });
        }
        path.commands.push(Command::Close);
    }
    for (inner_reversed, evenodd, contours) in
        [(true, false, 2), (false, false, 1), (false, true, 2)]
    {
        let mut path = Path::default();
        rect(&mut path, 0., 20., false);
        rect(&mut path, 5., 15., inner_reversed);
        let inputs = [(path, Transform::default(), evenodd)];
        let curves = [curves(&inputs[0].0, inputs[0].1).unwrap()];
        assert_eq!(
            clip_paths(&curves, &inputs, Operation::Union, 100)
                .unwrap()
                .len(),
            contours
        );
    }
}
#[test]
fn repeated_boolean_geometry_matches_uncached_resolution() {
    let mut nodes = serde_json::Map::new();
    let mut roots = Vec::new();
    for i in 0..32 {
        let id = format!("b{i}");
        let a = format!("a{i}");
        let b = format!("c{i}");
        roots.push(id.clone());
        nodes.insert(id.clone(),serde_json::json!({"id":id,"kind":"group","width":80,"height":80,"booleanOperation": (["union","subtract","intersect","exclude"][i%4]),"children":[a,b]}));
        for (id, x) in [(a, 0.), (b, 20.125)] {
            nodes.insert(id.clone(),serde_json::json!({"id":id,"kind":"ellipse","width":48,"height":48,"transform":[1,0,0,1,x,0]}));
        }
    }
    let mut fast:Document=serde_json::from_value(serde_json::json!({"schemaVersion":5,"id":"d","name":"memo","pages":[{"id":"p","name":"p","background":"#ffffff","children":roots}],"nodes":nodes})).unwrap();
    let mut reference = fast.clone();
    resolve_cached(&mut fast, true).unwrap();
    resolve_cached(&mut reference, false).unwrap();
    assert_eq!(
        serde_json::to_vec(&fast).unwrap(),
        serde_json::to_vec(&reference).unwrap()
    );
}
#[test]
fn persistent_memo_is_geometry_exact_across_material_edits() {
    let mut doc:Document=serde_json::from_value(serde_json::json!({"schemaVersion":16,"id":"d","name":"cache","pages":[{"id":"p","name":"p","background":"#ffffff","children":["b"]}],"nodes":{
        "b":{"id":"b","kind":"vector","width":80,"height":80,"booleanOperation":"union","children":["a","c"]},
        "a":{"id":"a","kind":"ellipse","width":48,"height":48},"c":{"id":"c","kind":"ellipse","width":48,"height":48,"transform":[1,0,0,1,20.125,0]}}})).unwrap();
    RESOLUTION_MEMO.with(|memo| *memo.borrow_mut() = Default::default());
    resolve(&mut doc).unwrap();
    let initial = doc.nodes["b"].network.clone();
    doc.nodes.get_mut("a").unwrap().opacity = 0.375;
    resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["b"].network, initial);
    assert!(RESOLUTION_MEMO.with(|memo| memo.borrow().hits) > 0);
    let mut reference = doc.clone();
    doc.nodes.get_mut("c").unwrap().transform.0[4] += 7.;
    reference.nodes.get_mut("c").unwrap().transform.0[4] += 7.;
    resolve(&mut doc).unwrap();
    resolve_cached(&mut reference, false).unwrap();
    assert_eq!(doc, reference);
    assert_ne!(doc.nodes["b"].network, initial);
}
#[test]
fn dense_render_boolean_retains_source_and_rejects_dense_intersection_storms() {
    use crate::vector_geometry::{Curve, VectorGeometry};
    let mut fill = vec![Curve::Move([0., 0.])];
    for side in 0..4 {
        for step in 1..=2200 {
            let t = step as f64 / 2200.;
            fill.push(Curve::Line(match side {
                0 => [40. * t, 0.],
                1 => [40., 40. * t],
                2 => [40. * (1. - t), 40.],
                _ => [0., 40. * (1. - t)],
            }));
        }
    }
    fill.push(Curve::Close);
    let geometry = VectorGeometry {
        fill_rule: "nonzero".into(),
        fill,
        stroke: None,
        corner_source: None,
    };
    let mut doc:Document=serde_json::from_value(serde_json::json!({"schemaVersion":16,"id":"d","name":"dense","pages":[{"id":"p","name":"p","background":"#ffffff","children":["b"]}],"nodes":{
        "b":{"id":"b","kind":"vector","width":40,"height":40,"booleanOperation":"union","children":["a"]},
        "a":{"id":"a","kind":"vector","width":40,"height":40,"vectorGeometry":geometry}}})).unwrap();
    doc.validate().unwrap();
    let source = doc.nodes["a"].clone();
    resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    assert_eq!(doc.nodes["a"], source);
    assert!(doc.nodes["b"].boolean_operation.is_some());
    assert!(doc.nodes["b"].vector_geometry.is_some());
    let path = doc.nodes["b"].paths().unwrap().0;
    let input = source.paths().unwrap().0;
    // Dense representation takes the same established clipping algebra as
    // a four-edge rectangle, retaining the original source independently.
    let simple = Path {
        commands: vec![
            Command::Move(Point::new(0., 0.)),
            Command::Line(Point::new(40., 0.)),
            Command::Line(Point::new(40., 40.)),
            Command::Line(Point::new(0., 40.)),
            Command::Close,
        ],
        ..Path::default()
    };
    let expected = combine(&[(simple, Transform::default(), false)], Operation::Union).unwrap();
    assert_eq!(
        path.control_bounds(Transform::default()),
        expected
            .paths()
            .unwrap()
            .0
            .control_bounds(Transform::default())
    );
    assert!(
        combine(&[(input, Transform::default(), false)], Operation::Union).is_err(),
        "point-editing path keeps its original segment limit"
    );
    let storm = vec![(
        Coord2(0., 0.),
        vec![(Coord2(0., 1.), Coord2(1., 0.), Coord2(1., 1.)); 9000],
    )];
    assert!(
        admit_dense_paths(&[storm])
            .unwrap_err()
            .contains("work budget")
    );
}

#[test]
fn source_segment_count_matches_curve_expansion_and_closure() {
    use crate::path::SmoothCorner;
    let origin = Point::default();
    let explicit = Path {
        commands: vec![
            Command::Move(origin),
            Command::Line(Point::new(10., 0.)),
            Command::Line(origin),
            Command::Close,
        ],
        ..Path::default()
    };
    let implicit = Path {
        commands: vec![
            Command::Move(origin),
            Command::Line(Point::new(10., 0.)),
            Command::Close,
        ],
        ..Path::default()
    };
    assert_eq!(source_segment_count(&explicit).unwrap(), 2);
    assert_eq!(source_segment_count(&implicit).unwrap(), 2);
    let mut multiple = explicit.clone();
    multiple.commands.extend(implicit.commands.clone());
    assert_eq!(source_segment_count(&multiple).unwrap(), 4);
    let cubic = Path {
        commands: vec![
            Command::Move(origin),
            Command::Quad(Point::new(2., 3.), Point::new(5., 0.)),
            Command::Cubic(Point::new(6., 1.), Point::new(6., 2.), origin),
            Command::Close,
        ],
        ..Path::default()
    };
    let smooth = Path {
        commands: vec![
            Command::Move(origin),
            Command::SmoothCorner(SmoothCorner {
                center: origin,
                radius: 5.,
                power: 4.,
                quadrant: 1,
            }),
            Command::Close,
        ],
        ..Path::default()
    };
    let arcs = [0., std::f64::consts::FRAC_PI_2, -std::f64::consts::TAU].map(|sweep| Path {
        commands: vec![
            Command::Move(Point::new(5., 0.)),
            Command::Arc {
                center: origin,
                radius: Point::new(5., 5.),
                start: 0.,
                sweep,
            },
            Command::Close,
        ],
        ..Path::default()
    });
    for path in [explicit, implicit, multiple, cubic, smooth]
        .into_iter()
        .chain(arcs)
    {
        let actual: usize = curves(&path, Transform::default())
            .unwrap()
            .iter()
            .map(|(_, pieces)| pieces.len())
            .sum();
        assert_eq!(source_segment_count(&path).unwrap(), actual);
    }
}

fn legacy_ring_document(segments: usize) -> Document {
    let vertices: Vec<_> = (0..segments).map(|i| {
        let angle = std::f64::consts::TAU * i as f64 / segments as f64;
        serde_json::json!({"id": i.to_string(), "x": 100. + 100. * angle.cos(), "y": 100. + 100. * angle.sin()})
    }).collect();
    let edges: Vec<_> = (0..segments)
        .map(|i| {
            serde_json::json!({
                "id": i.to_string(), "from": i.to_string(), "to": ((i + 1) % segments).to_string(),
            })
        })
        .collect();
    serde_json::from_value(serde_json::json!({
        "schemaVersion": 15, "id": "legacy", "name": "legacy segment limit",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["result"]}],
        "nodes": {
            "result": {"id": "result", "kind": "vector", "width": 200, "height": 200,
                "booleanOperation": "union", "children": ["source"]},
            "source": {"id": "source", "kind": "vector", "width": 200, "height": 200,
                "network": {"vertices": vertices, "edges": edges, "fillRule": "nonzero"}},
        },
    }))
    .unwrap()
}

#[test]
fn old_schema_accepts_8191_and_8192_source_segments_despite_move_and_close() {
    for segments in [8191, 8192] {
        let mut doc = legacy_ring_document(segments);
        doc.validate().unwrap();
        let source = doc.nodes["source"].clone();
        let path = source.paths().unwrap().0;
        assert!(
            path.commands.len() > 8192,
            "this must hit the former false dense route"
        );
        assert_eq!(source_segment_count(&path).unwrap(), segments);
        resolve_cached(&mut doc, false).unwrap();
        doc.validate().unwrap();
        assert_eq!(doc.schema_version, 15);
        assert_eq!(doc.nodes["source"], source);
        assert!(doc.nodes["result"].vector_geometry.is_none());
        assert!(
            !doc.nodes["result"]
                .network
                .as_ref()
                .unwrap()
                .edges
                .is_empty()
        );
    }
}

#[test]
fn old_schema_still_rejects_8193_actual_source_segments_without_mutation() {
    let mut doc = legacy_ring_document(8193);
    doc.validate().unwrap();
    let before = doc.clone();
    assert!(
        resolve_cached(&mut doc, false)
            .unwrap_err()
            .contains("requires schema 16")
    );
    assert_eq!(doc, before);
}

#[test]
fn exclude_odd_identical_overlapping_shapes_preserves_area_2684() {
    for count in [1usize, 2, 3, 4] {
        let child_ids: Vec<String> = (0..count).map(|i| format!("c{i}")).collect();
        let mut nodes = serde_json::Map::new();
        nodes.insert(
            "bool".into(),
            serde_json::json!({
                "id": "bool", "kind": "vector", "width": 100, "height": 100,
                "booleanOperation": "exclude", "children": child_ids,
                "fills": [{"kind": "solid", "color": "#111111"}]
            }),
        );
        for id in &child_ids {
            nodes.insert(
                id.clone(),
                serde_json::json!({
                    "id": id, "kind": "rectangle", "width": 100, "height": 100,
                    "transform": [1, 0, 0, 1, 0, 0],
                    "fills": [{"kind": "solid", "color": "#ff0000"}]
                }),
            );
        }
        let mut doc: Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 19, "id": "excl", "name": "excl",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["bool"]}],
            "nodes": nodes
        }))
        .unwrap();
        resolve_cached(&mut doc, false).unwrap();
        let (fill, _) = doc.nodes["bool"].paths().unwrap();
        let area: f64 = fill
            .flatten(Transform::default(), 0.05)
            .unwrap()
            .iter()
            .map(|c| crate::path::area(&c.points).abs())
            .sum();
        if count % 2 == 1 {
            assert!(
                (area - 10_000.).abs() < 1.0,
                "odd count={count} identical exclude must preserve shape (area={area})"
            );
        } else {
            assert!(
                area < 1e-3,
                "even count={count} identical exclude must cancel (area={area})"
            );
        }
    }
}

#[test]
fn subtract_rectangle_minus_text_uses_font_outline() {
    let mut fonts = Fonts::new();
    fonts
        .load(
            &std::fs::read(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
            ))
            .unwrap(),
        )
        .unwrap();
    let mut doc: Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 16, "id": "glass", "name": "glass",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["sub"]}],
        "nodes": {
            "sub": {"id": "sub", "kind": "vector", "width": 120, "height": 100,
                "booleanOperation": "subtract", "children": ["plate", "glyph"],
                "fills": [{"kind": "solid", "color": "#ffffff"}]},
            "plate": {"id": "plate", "kind": "rectangle", "width": 120, "height": 100,
                "fills": [{"kind": "solid", "color": "#ffffff"}]},
            "glyph": {"id": "glyph", "kind": "text", "text": "$", "fontSize": 64,
                "width": 80, "height": 80, "transform": [1, 0, 0, 1, 24, 10],
                "fills": [{"kind": "solid", "color": "#ffffff"}]},
        },
    }))
    .unwrap();
    doc.validate().unwrap();
    resolve_with_fonts(&mut doc, &fonts).unwrap();
    doc.validate().unwrap();
    let out = &doc.nodes["sub"];
    assert!(
        out.network
            .as_ref()
            .is_some_and(|net| !net.edges.is_empty()),
        "text operand must supply glyph geometry to the Boolean"
    );
    let fill = out.paths().unwrap().0;
    let output = fill.flatten(Transform::default(), 0.01).unwrap();
    let glyph = fonts.node_path_shared(&doc.nodes["glyph"]).unwrap();
    let glyph_contours = glyph.flatten(doc.nodes["glyph"].transform, 0.01).unwrap();
    let near = |p: Point, contours: &[crate::path::Contour]| {
        contours.iter().any(|c| {
            c.points
                .iter()
                .copied()
                .zip(c.points.iter().copied().cycle().skip(1))
                .take(c.points.len())
                .any(|(a, b)| {
                    let ab = b - a;
                    let d = ab.x * ab.x + ab.y * ab.y;
                    let t = if d == 0. {
                        0.
                    } else {
                        (((p - a).x * ab.x + (p - a).y * ab.y) / d).clamp(0., 1.)
                    };
                    (p - (a + ab * t)).length() <= 0.02
                })
        })
    };
    let filled = |p: Point, contours: &[crate::path::Contour], evenodd: bool| {
        let w = crate::path::winding(p, contours);
        if evenodd { w.abs() % 2 != 0 } else { w != 0 }
    };
    let (mut removed, mut kept) = (0usize, 0usize);
    for y in 0..50 {
        for x in 0..60 {
            let p = Point::new(x as f64 * 2. + 0.371, y as f64 * 2. + 0.619);
            if near(p, &glyph_contours) || near(p, &output) {
                continue;
            }
            let expected = !filled(p, &glyph_contours, false);
            let actual = filled(p, &output, out.fill_even_odd());
            assert_eq!(
                actual, expected,
                "subtracted text fill at ({}, {})",
                p.x, p.y
            );
            if expected {
                kept += 1;
            } else {
                removed += 1;
            }
        }
    }
    assert!(kept > 100, "rectangle must remain around the glyph");
    assert!(removed > 20, "glyph interior must cut the rectangle");
}

#[test]
fn union_with_nested_vector_group_collects_transformed_descendants() {
    let mut nodes = serde_json::Map::new();
    let direct: Vec<String> = (0..100).map(|i| format!("v{i}")).collect();
    let nested: Vec<String> = (100..116).map(|i| format!("v{i}")).collect();
    let mut group_children = direct.clone();
    group_children.push("sub".into());
    nodes.insert(
        "group".into(),
        serde_json::json!({
            "id": "group", "kind": "group", "width": 160, "height": 140,
            "transform": [1, 0, 0, 1, 5, 7], "children": group_children
        }),
    );
    nodes.insert(
        "sub".into(),
        serde_json::json!({
            "id": "sub", "kind": "group", "width": 160, "height": 140,
            "transform": [1, 0, 0, 1, 2, 3], "children": nested
        }),
    );
    for i in 0..116usize {
        let id = format!("v{i}");
        let x = ((i % 12) * 12) as f64;
        let y = ((i / 12) * 12) as f64;
        nodes.insert(
            id.clone(),
            serde_json::json!({
                "id": id, "kind": "vector", "width": 8, "height": 8,
                "transform": [1, 0, 0, 1, x, y],
                "network": {
                    "vertices": [
                        {"id": "a", "x": 0., "y": 0.},
                        {"id": "b", "x": 8., "y": 0.},
                        {"id": "c", "x": 8., "y": 8.},
                        {"id": "d", "x": 0., "y": 8.}
                    ],
                    "edges": [
                        {"id": "e1", "from": "a", "to": "b"},
                        {"id": "e2", "from": "b", "to": "c"},
                        {"id": "e3", "from": "c", "to": "d"},
                        {"id": "e4", "from": "d", "to": "a"}
                    ],
                    "fillRule": "nonzero"
                }
            }),
        );
    }
    nodes.insert(
        "union".into(),
        serde_json::json!({
            "id": "union", "kind": "vector", "width": 160, "height": 140,
            "booleanOperation": "union", "children": ["group"],
            "fills": [{"kind": "solid", "color": "#ff0000"}]
        }),
    );
    let mut doc: Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 16, "id": "seal", "name": "seal",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["union"]}],
        "nodes": nodes
    }))
    .unwrap();
    doc.validate().unwrap();
    resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    let out = &doc.nodes["union"];
    assert!(
        out.network
            .as_ref()
            .is_some_and(|net| !net.edges.is_empty()),
        "nested group operands must contribute vector geometry"
    );
    let fill = out.paths().unwrap().0;
    let bounds = crate::bounds::path_bounds(&fill, Transform::default()).unwrap();
    assert!(
        (bounds.x - 5.).abs() < 1e-3,
        "group translation x: {bounds:?}"
    );
    assert!(
        (bounds.y - 7.).abs() < 1e-3,
        "group translation y: {bounds:?}"
    );
    assert!(
        (bounds.x + bounds.width - 147.).abs() < 1e-3,
        "nested group translation x: {bounds:?}"
    );
    assert!(
        (bounds.y + bounds.height - 126.).abs() < 1e-3,
        "nested group translation y: {bounds:?}"
    );
    let area: f64 = fill
        .flatten(Transform::default(), 0.01)
        .unwrap()
        .iter()
        .map(|c| crate::path::area(&c.points).abs())
        .sum();
    assert!(
        (area - 116. * 64.).abs() < 1.,
        "nested vector union area: {area}"
    );
}

#[test]
fn nested_group_subtract_preserves_nonzero_hole_and_transform() {
    let mut doc: Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 16, "id": "ring-group", "name": "ring-group",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["cut"]}],
        "nodes": {
            "cut": {"id": "cut", "kind": "vector", "width": 60, "height": 40,
                "booleanOperation": "subtract", "children": ["plate", "group"]},
            "plate": {"id": "plate", "kind": "rectangle", "width": 60, "height": 40},
            "group": {"id": "group", "kind": "group", "width": 60, "height": 40,
                "transform": [1, 0, 0, 1, 5, 5], "children": ["ring", "bar"]},
            "ring": {"id": "ring", "kind": "vector", "width": 20, "height": 20,
                "network": {
                    "vertices": [
                        {"id": "a", "x": 0., "y": 0.}, {"id": "b", "x": 20., "y": 0.},
                        {"id": "c", "x": 20., "y": 20.}, {"id": "d", "x": 0., "y": 20.},
                        {"id": "e", "x": 6., "y": 6.}, {"id": "f", "x": 6., "y": 14.},
                        {"id": "g", "x": 14., "y": 14.}, {"id": "h", "x": 14., "y": 6.}
                    ],
                    "edges": [
                        {"id": "o1", "from": "a", "to": "b"},
                        {"id": "o2", "from": "b", "to": "c"},
                        {"id": "o3", "from": "c", "to": "d"},
                        {"id": "o4", "from": "d", "to": "a"},
                        {"id": "i1", "from": "e", "to": "f"},
                        {"id": "i2", "from": "f", "to": "g"},
                        {"id": "i3", "from": "g", "to": "h"},
                        {"id": "i4", "from": "h", "to": "e"}
                    ],
                    "fillRule": "nonzero"
                }},
            "bar": {"id": "bar", "kind": "vector", "width": 10, "height": 10,
                "transform": [1, 0, 0, 1, 25, 0],
                "network": {
                    "vertices": [
                        {"id": "a", "x": 0., "y": 0.}, {"id": "b", "x": 10., "y": 0.},
                        {"id": "c", "x": 10., "y": 10.}, {"id": "d", "x": 0., "y": 10.}
                    ],
                    "edges": [
                        {"id": "e1", "from": "a", "to": "b"},
                        {"id": "e2", "from": "b", "to": "c"},
                        {"id": "e3", "from": "c", "to": "d"},
                        {"id": "e4", "from": "d", "to": "a"}
                    ],
                    "fillRule": "nonzero"
                }}
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    let out = &doc.nodes["cut"];
    let contours = out
        .paths()
        .unwrap()
        .0
        .flatten(Transform::default(), 0.01)
        .unwrap();
    let filled = |x: f64, y: f64| {
        let w = crate::path::winding(Point::new(x, y), &contours);
        if out.fill_even_odd() {
            w.abs() % 2 != 0
        } else {
            w != 0
        }
    };
    assert!(!filled(8., 8.), "nonzero ring band must be subtracted");
    assert!(filled(15., 15.), "the ring's nonzero hole must stay filled");
    assert!(
        !filled(34., 10.),
        "sibling vector with transform must be subtracted"
    );
    assert!(filled(2., 2.) && filled(55., 35.), "plate remainder stays");
}

#[test]
fn stroke_only_union_keeps_open_l_strokes_without_synthetic_closures() {
    let stroke = serde_json::json!({
        "paint": {"kind": "solid", "color": "#2b74ff", "opacity": 1, "visible": true},
        "width": 2, "align": "center", "cap": "butt", "join": "miter", "miterLimit": 10,
        "dash": "", "visible": true
    });
    let open_l = |id: &str, transform: [f64; 6]| {
        serde_json::json!({
            "id": id, "kind": "vector", "width": 10, "height": 10,
            "transform": transform,
            "fills": [], "strokes": [stroke.clone()],
            "network": {
                "vertices": [
                    {"id": "v0", "x": 10., "y": 0.},
                    {"id": "v1", "x": 0., "y": 0.},
                    {"id": "v2", "x": 0., "y": 10.}
                ],
                "edges": [
                    {"id": "e0", "from": "v0", "to": "v1"},
                    {"id": "e1", "from": "v1", "to": "v2"}
                ],
                "fillRule": "evenodd"
            }
        })
    };
    for (fills, expect_fill, expect_edges) in [
        (serde_json::json!([]), false, 4),
        (
            serde_json::json!([{"kind": "solid", "color": "#2b74ff", "opacity": 1, "visible": true}]),
            true,
            10,
        ),
    ] {
        let doc_value = serde_json::json!({
            "schemaVersion": 28, "id": "open-union", "name": "open-union",
            "designSystem": {
                "collections": {}, "variables": {}, "activeModes": {}, "styles": {}, "libraries": {},
                "sketchContainers": {"nodeMetadata": {
                    "v1": {"bindings": {"sketchOpenPath": "true"}},
                    "v2": {"bindings": {"sketchOpenPath": "true"}}
                }}
            },
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["union"]}],
            "nodes": {
                "union": {
                    "id": "union", "kind": "vector", "width": 18.6644, "height": 124.726739,
                    "booleanOperation": "union", "children": ["v1", "v2"],
                    "fills": fills, "strokes": [stroke.clone()]
                },
                "v1": open_l("v1", [1., 0., 0., 1., 0., 0.]),
                "v2": open_l("v2", [0.9998, -0.0206, -0.0206, -0.9998, 8.6664, 124.72673896484372])
            }
        });
        let mut doc: Document = serde_json::from_value(doc_value).unwrap();
        doc.validate().unwrap();
        resolve(&mut doc).unwrap();
        doc.validate().unwrap();
        let out = &doc.nodes["union"];
        let network = out.network.as_ref().unwrap();
        assert_eq!(
            (network.vertices.len(), network.edges.len()),
            if expect_fill {
                (12, expect_edges)
            } else {
                (6, expect_edges)
            },
            "fill={expect_fill}"
        );
        let (fill, stroke_path) = out.paths().unwrap();
        assert_eq!(!fill.commands.is_empty(), expect_fill);
        let stroke_contours = stroke_path
            .commands
            .chunk_by(|_, next| !matches!(next, Command::Move(_)))
            .count();
        if expect_fill {
            // An active fill still receives the implicit closure for the Boolean solver.
            assert!(stroke_contours >= 2);
        } else {
            // Stroke-only union must retain the two authored open L centerlines,
            // never the synthetic closure chords.
            assert_eq!(stroke_contours, 2);
            assert!(
                stroke_path
                    .commands
                    .iter()
                    .all(|command| !matches!(command, Command::Close)),
                "open L strokes stay open"
            );
            assert_eq!(
                stroke_path
                    .commands
                    .iter()
                    .filter(|command| matches!(command, Command::Move(_)))
                    .count(),
                2
            );
            assert_eq!(network.vertices.len(), 6, "no synthetic closure vertices");
        }
    }
}
