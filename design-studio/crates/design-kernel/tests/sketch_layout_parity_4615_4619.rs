use futureox_design_kernel::{
    font::Fonts,
    interop::{export_sketch, import_sketch_report, read_zip_public},
    layout,
    scene::Document,
};
use serde_json::{Value, json};
use std::io::{Cursor, Write};

fn sketch_zip(layers: Vec<Value>) -> Vec<u8> {
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let opt = zip::write::SimpleFileOptions::default();
    let files = [
        (
            "meta.json",
            json!({
                "app": "com.bohemiancoding.sketch3",
                "appVersion": "2026.4.2",
                "version": 188,
                "pagesAndArtboards": {"page-1": {"name": "Page 1", "artboards": {}}}
            }),
        ),
        (
            "document.json",
            json!({
                "_class": "document",
                "do_objectID": "doc-1",
                "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/page-1"}]
            }),
        ),
        (
            "pages/page-1.json",
            json!({
                "_class": "page",
                "do_objectID": "page-1",
                "name": "Page 1",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 1000, "height": 1000},
                "layers": layers
            }),
        ),
    ];
    for (name, value) in files {
        archive.start_file(name, opt).unwrap();
        archive
            .write_all(&serde_json::to_vec(&value).unwrap())
            .unwrap();
    }
    archive.finish().unwrap().into_inner()
}

fn first_page_layer(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    let (_, page) = files.iter().find(|(k, _)| k.starts_with("pages/")).unwrap();
    let page: Value = serde_json::from_slice(page).unwrap();
    page["layers"][0].clone()
}

fn rect_box(doc: &Document, id: &str) -> [f64; 4] {
    let n = &doc.nodes[id];
    [n.transform.0[4], n.transform.0[5], n.width, n.height]
}

fn assert_approx(actual: [f64; 4], expected: [f64; 4], tol: f64, label: &str) {
    for (i, (a, e)) in actual.iter().zip(expected).enumerate() {
        assert!(
            (a - e).abs() <= tol,
            "{label}[{i}]: actual={actual:?} expected={expected:?} (diff={})",
            (a - e).abs()
        );
    }
}

fn sketch_stack_layer(
    id: &str,
    w: f64,
    h: f64,
    axis: i64,
    justify: i64,
    align: i64,
    gap: f64,
    pad: [f64; 4],
    wrap: bool,
    h_sizing: i64,
    v_sizing: i64,
    mut layers: Vec<Value>,
) -> Value {
    // Sketch archives stack layers in reverse flow order (last item at index 0).
    layers.reverse();
    json!({
        "_class": "group",
        "groupBehavior": 1,
        "do_objectID": id,
        "name": id,
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": w, "height": h},
        "horizontalSizing": h_sizing,
        "verticalSizing": v_sizing,
        "topPadding": pad[0],
        "rightPadding": pad[1],
        "bottomPadding": pad[2],
        "leftPadding": pad[3],
        "groupLayout": {
            "_class": "MSImmutableFlexGroupLayout",
            "flexDirection": axis,
            "justifyContent": justify,
            "alignItems": align,
            "allGuttersGap": gap,
            "crossAxisGutterGap": 0.0,
            "wrappingEnabled": wrap,
            "stackingOrder": 1
        },
        "layers": layers
    })
}

#[test]
fn issue_4615_sketch_min_max_nssize_roundtrip_and_padding_selection() {
    let fonts = Fonts::new();

    // 1. C5_Fit_ContainerMinMax: Fit container minSize="{220, 80}", 40x20 child, pad 10 -> 220x80.
    let mut fit_container = sketch_stack_layer(
        "fit_stack",
        60.,
        40.,
        0,
        0,
        0,
        0.,
        [10., 10., 10., 10.],
        false,
        1,
        1,
        vec![json!({
            "_class": "rectangle",
            "do_objectID": "c1",
            "name": "c1",
            "frame": {"x": 10, "y": 10, "width": 40, "height": 20},
            "horizontalSizing": 0,
            "verticalSizing": 0
        })],
    );
    fit_container["minSize"] = json!("{220, 80}");
    let mut doc = import_sketch_report(&sketch_zip(vec![fit_container]))
        .unwrap()
        .document;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_approx(
        rect_box(&doc, "fit_stack"),
        [0., 0., 220., 80.],
        1e-6,
        "C5_Fit_ContainerMinMax",
    );

    // 2. C5_Fill_MinMax: 300x100 Row Stack, pad 10, gap 10 (inner 280, gaps 20 -> 260),
    //    3 Fill children: minW=150, maxW=60, free -> 150 / 55 / 55.
    let fill_stack = sketch_stack_layer(
        "fill_stack",
        300.,
        100.,
        0,
        0,
        0,
        10.,
        [10., 10., 10., 10.],
        false,
        0,
        0,
        vec![
            json!({
                "_class": "rectangle", "do_objectID": "a", "name": "a",
                "frame": {"x": 0, "y": 0, "width": 80, "height": 40},
                "horizontalSizing": 2, "verticalSizing": 0, "minSize": "{150, 0}"
            }),
            json!({
                "_class": "rectangle", "do_objectID": "b", "name": "b",
                "frame": {"x": 0, "y": 0, "width": 80, "height": 40},
                "horizontalSizing": 2, "verticalSizing": 0, "maxSize": "{60, 0}"
            }),
            json!({
                "_class": "rectangle", "do_objectID": "c", "name": "c",
                "frame": {"x": 0, "y": 0, "width": 80, "height": 40},
                "horizontalSizing": 2, "verticalSizing": 0
            }),
        ],
    );
    let mut doc = import_sketch_report(&sketch_zip(vec![fill_stack]))
        .unwrap()
        .document;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_approx(
        rect_box(&doc, "a"),
        [10., 10., 150., 40.],
        1e-6,
        "C5_Fill_MinMax a",
    );
    assert_approx(
        rect_box(&doc, "b"),
        [170., 10., 55., 40.],
        1e-6,
        "C5_Fill_MinMax b",
    );
    assert_approx(
        rect_box(&doc, "c"),
        [235., 10., 55., 40.],
        1e-6,
        "C5_Fill_MinMax c",
    );

    // 3. C3_Wrap_FillMain: 160x200 Wrap Stack, pad 10, gap 10 (inner 140),
    //    3 Fill children with minW=60 -> 2 rows: (65, 65) + (140).
    let wrap_stack = sketch_stack_layer(
        "wrap_stack",
        160.,
        200.,
        0,
        0,
        0,
        10.,
        [10., 10., 10., 10.],
        true,
        0,
        0,
        ["w1", "w2", "w3"]
            .into_iter()
            .map(|id| {
                json!({
                    "_class": "rectangle", "do_objectID": id, "name": id,
                    "frame": {"x": 0, "y": 0, "width": 60, "height": 30},
                    "horizontalSizing": 2, "verticalSizing": 0, "minSize": "{60, 0}"
                })
            })
            .collect(),
    );
    let mut doc = import_sketch_report(&sketch_zip(vec![wrap_stack]))
        .unwrap()
        .document;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_approx(
        rect_box(&doc, "w1"),
        [10., 10., 65., 30.],
        1e-6,
        "C3_Wrap_FillMain w1",
    );
    assert_approx(
        rect_box(&doc, "w2"),
        [85., 10., 65., 30.],
        1e-6,
        "C3_Wrap_FillMain w2",
    );
    assert_approx(
        rect_box(&doc, "w3"),
        [10., 40., 140., 30.],
        1e-6,
        "C3_Wrap_FillMain w3",
    );

    // 4. Export writes NSSize strings "{w, h}" and Sketch paddingSelection 0 / 1 / 2.
    for (padding, expected_sel) in [
        ([12., 12., 12., 12.], 0),
        ([8., 16., 8., 16.], 1),
        ([4., 8., 12., 16.], 2),
    ] {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 31, "id": "d", "name": "ExportMinMax",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["s"]}],
            "nodes": {
                "s": {
                    "id": "s", "kind": "frame", "width": 240, "height": 120, "children": ["child"],
                    "bindings": {"sketchStack": "true"},
                    "layout": {"mode": "horizontal", "gap": 10, "padding": padding}
                },
                "child": {
                    "id": "child", "kind": "rectangle", "width": 100, "height": 40,
                    "sizing": {"width": "fill", "height": "fixed", "minWidth": 80, "maxWidth": 180, "minHeight": 30, "maxHeight": 90}
                }
            }
        }))
        .unwrap();
        let bytes = export_sketch(&doc).unwrap();
        let exported = first_page_layer(&bytes);
        assert_eq!(
            exported["paddingSelection"],
            json!(expected_sel),
            "padding {padding:?}"
        );
        assert_eq!(exported["layers"][0]["minSize"], json!("{80, 30}"));
        assert_eq!(exported["layers"][0]["maxSize"], json!("{180, 90}"));
        let reopened = import_sketch_report(&bytes).unwrap().document;
        let sizing = reopened.nodes["child"].sizing.as_ref().unwrap();
        assert_eq!((sizing.min_width, sizing.max_width), (80., 180.));
        assert_eq!((sizing.min_height, sizing.max_height), (30., 90.));
    }
}

#[test]
fn issue_4616_sketch_signed_overflow_and_auto_distribution_oracle() {
    let fonts = Fonts::new();
    let three_boxes = |axis: i64| -> Vec<Value> {
        ["a", "b", "c"]
            .into_iter()
            .map(|id| {
                json!({
                    "_class": "rectangle", "do_objectID": id, "name": id,
                    "frame": {"x": 0, "y": 0, "width": 40, "height": 40},
                    "horizontalSizing": 0, "verticalSizing": 0
                })
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|mut v| {
                let _ = axis;
                v["name"] = v["do_objectID"].clone();
                v
            })
            .collect()
    };

    // Row cases (justifyContent 1=Center, 2=End, 3=Between, 4=Around, 5=Evenly)
    let row_cases: &[(&str, f64, f64, i64, [f64; 3])] = &[
        ("C1_Row_J1_Tight", 130., 0., 1, [-5., 45., 95.]),
        ("C1_Row_J1_Overflow", 100., 0., 1, [-20., 30., 80.]),
        ("C1_Row_J2_Overflow", 100., 0., 2, [-40., 10., 60.]),
        ("C1_Row_J3_Overflow", 100., 0., 3, [0., 40., 80.]),
        (
            "C1_Row_J4_Normal",
            240.,
            10.,
            4,
            [26.666667, 100., 173.333333],
        ),
        ("C1_Row_J5_Normal", 240., 10., 5, [35., 100., 165.]),
        ("C1_Row_J4_Tight", 130., 0., 4, [1.666667, 45., 88.333333]),
        ("C1_Row_J5_Tight", 130., 0., 5, [2.5, 45., 87.5]),
        ("C1_Row_J4_Overflow", 100., 0., 4, [0., 40., 80.]),
        ("C1_Row_J5_Overflow", 100., 0., 5, [0., 40., 80.]),
    ];
    for &(name, w, pad, justify, expected_xs) in row_cases {
        let stack = sketch_stack_layer(
            "s",
            w,
            80.,
            0,
            justify,
            0,
            10.,
            [pad; 4],
            false,
            0,
            0,
            three_boxes(0),
        );
        let mut doc = import_sketch_report(&sketch_zip(vec![stack]))
            .unwrap()
            .document;
        layout::resolve(&mut doc, &fonts).unwrap();
        let actual = [
            rect_box(&doc, "a")[0],
            rect_box(&doc, "b")[0],
            rect_box(&doc, "c")[0],
        ];
        for (i, (a, e)) in actual.iter().zip(expected_xs).enumerate() {
            assert!(
                (a - e).abs() < 1e-3,
                "{name}[{i}]: actual={actual:?} expected={expected_xs:?}"
            );
        }
    }

    // Column cases
    let col_cases: &[(&str, f64, f64, i64, [f64; 3])] = &[
        ("C1_Col_J1_Overflow", 100., 0., 1, [-20., 30., 80.]),
        ("C1_Col_J2_Overflow", 100., 0., 2, [-40., 10., 60.]),
        ("C1_Col_J3_Overflow", 100., 0., 3, [0., 40., 80.]),
        (
            "C1_Col_J4_Normal",
            240.,
            10.,
            4,
            [26.666667, 100., 173.333333],
        ),
        ("C1_Col_J5_Normal", 240., 10., 5, [35., 100., 165.]),
        ("C1_Col_J4_Tight", 130., 0., 4, [1.666667, 45., 88.333333]),
        ("C1_Col_J5_Tight", 130., 0., 5, [2.5, 45., 87.5]),
        ("C1_Col_J4_Overflow", 100., 0., 4, [0., 40., 80.]),
        ("C1_Col_J5_Overflow", 100., 0., 5, [0., 40., 80.]),
    ];
    for &(name, h, pad, justify, expected_ys) in col_cases {
        let stack = sketch_stack_layer(
            "s",
            80.,
            h,
            1,
            justify,
            0,
            10.,
            [pad; 4],
            false,
            0,
            0,
            three_boxes(1),
        );
        let mut doc = import_sketch_report(&sketch_zip(vec![stack]))
            .unwrap()
            .document;
        layout::resolve(&mut doc, &fonts).unwrap();
        let actual = [
            rect_box(&doc, "a")[1],
            rect_box(&doc, "b")[1],
            rect_box(&doc, "c")[1],
        ];
        for (i, (a, e)) in actual.iter().zip(expected_ys).enumerate() {
            assert!(
                (a - e).abs() < 1e-3,
                "{name}[{i}]: actual={actual:?} expected={expected_ys:?}"
            );
        }
    }

    // Cross-axis overflow: h=50, Tall.h=80 -> Center y=-15, End y=-30.
    for (align_code, expected_y, label) in [
        (1, -15., "C2_Align1_Overflow"),
        (2, -30., "C2_Align2_Overflow"),
    ] {
        let stack = sketch_stack_layer(
            "s",
            200.,
            50.,
            0,
            0,
            align_code,
            10.,
            [0.; 4],
            false,
            0,
            0,
            vec![json!({
                "_class": "rectangle", "do_objectID": "tall", "name": "Tall",
                "frame": {"x": 0, "y": 0, "width": 40, "height": 80},
                "horizontalSizing": 0, "verticalSizing": 0
            })],
        );
        let mut doc = import_sketch_report(&sketch_zip(vec![stack]))
            .unwrap()
            .document;
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_approx(
            rect_box(&doc, "tall"),
            [0., expected_y, 40., 80.],
            1e-6,
            label,
        );
    }

    // Wrapped cross-axis alignContent still preserves crossAxisGutterGap.
    let mut wrapped = sketch_stack_layer(
        "s",
        100.,
        200.,
        0,
        0,
        0,
        0.,
        [0.; 4],
        true,
        0,
        0,
        vec![
            json!({"_class": "rectangle", "do_objectID": "a", "name": "a", "frame": {"x": 0, "y": 0, "width": 60, "height": 20}}),
            json!({"_class": "rectangle", "do_objectID": "b", "name": "b", "frame": {"x": 0, "y": 0, "width": 60, "height": 20}}),
        ],
    );
    wrapped["groupLayout"]["crossAxisGutterGap"] = json!(12.0);
    wrapped["groupLayout"]["alignContent"] = json!(4); // SpaceAround
    let mut doc = import_sketch_report(&sketch_zip(vec![wrapped]))
        .unwrap()
        .document;
    layout::resolve(&mut doc, &fonts).unwrap();
    // SpaceAround ignores the fixed cross-axis gap and distributes the whole
    // 160-unit free span evenly: 40 outer margin and an 80-unit line gap.
    assert_approx(
        rect_box(&doc, "a"),
        [0., 40., 60., 20.],
        1e-6,
        "wrapped alignContent a",
    );
    assert_approx(
        rect_box(&doc, "b"),
        [0., 140., 60., 20.],
        1e-6,
        "wrapped alignContent b",
    );
}

#[test]
fn issue_4617_rotated_stack_children_unrotated_frame_and_90deg_relative_convergence() {
    let fonts = Fonts::new();

    // 1. P0 Defect 1 (Sketch): 200x150 vertical Stack with 90° rotated Relative(0.5) + 0° Relative(0.8).
    let stack = sketch_stack_layer(
        "stack",
        200.,
        150.,
        1,
        0,
        0,
        0.,
        [0.; 4],
        false,
        0,
        0,
        vec![
            json!({
                "_class": "rectangle", "do_objectID": "c2", "name": "C2_Rel80",
                "frame": {"x": 0, "y": 0, "width": 40, "height": 100},
                "rotation": 0.0,
                "horizontalSizing": 0, "verticalSizing": 3,
                "percentageSize": "{0, 0.8}"
            }),
            json!({
                "_class": "rectangle", "do_objectID": "c1", "name": "C1_Rot90_Rel50",
                "frame": {"x": 0, "y": 0, "width": 100, "height": 40},
                "rotation": 90.0,
                "horizontalSizing": 0, "verticalSizing": 3,
                "percentageSize": "{0, 0.5}"
            }),
        ],
    );
    let mut doc = import_sketch_report(&sketch_zip(vec![stack]))
        .unwrap()
        .document;
    layout::resolve(&mut doc, &fonts).expect("Sketch 90-deg relative stack must converge");
    assert_approx(
        rect_box(&doc, "c2"),
        [0., 0., 40., 92.307692],
        1e-3,
        "C2_Rel80",
    );
    let c1 = &doc.nodes["c1"];
    assert!(
        (c1.width - 100.).abs() < 1e-6,
        "C1 fixed width preserved: {}",
        c1.width
    );
    assert!(
        (c1.height - 57.692308).abs() < 1e-3,
        "C1 relative height: {}",
        c1.height
    );
    let c1_center_y =
        c1.transform.0[5] + 0.5 * (c1.transform.0[1] * c1.width + c1.transform.0[3] * c1.height);
    let expected_c1_center_y = 92.307692 + 57.692308 * 0.5;
    assert!(
        (c1_center_y - expected_c1_center_y).abs() < 1e-2,
        "C1 center y {c1_center_y} != {expected_c1_center_y}"
    );

    // 2. P0 Defect 1 (Universal / Figma): 90° rotated Relative child in non-Sketch stack MUST converge
    //    and MUST NOT mutate its Fixed orthogonal width (100), both with Relative sibling and Fixed sibling.
    for sibling_relative in [true, false] {
        let mut figma_doc: Document = serde_json::from_value(json!({
            "schemaVersion": 31, "id": "d", "name": "FigmaRot90Rel",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["stack"]}],
            "nodes": {
                "stack": {
                    "id": "stack", "kind": "frame", "width": 200, "height": 150,
                    "children": ["c2", "c1"],
                    "layout": {"mode": "vertical", "gap": 0, "padding": [0, 0, 0, 0]}
                },
                "c2": {
                    "id": "c2", "kind": "rectangle", "width": 40, "height": 100,
                    "sizing": if sibling_relative {
                        json!({"width": "fixed", "height": "relative", "heightRatio": 0.8})
                    } else {
                        json!({"width": "fixed", "height": "fixed"})
                    }
                },
                "c1": {
                    "id": "c1", "kind": "rectangle", "width": 100, "height": 40,
                    "transform": [0, 1, -1, 0, 0, 0],
                    "sizing": {"width": "fixed", "height": "relative", "heightRatio": 0.5}
                }
            }
        }))
        .unwrap();
        layout::resolve(&mut figma_doc, &fonts)
            .expect("Universal 90-deg relative solver must converge");
        assert!(
            (figma_doc.nodes["c1"].width - 100.).abs() < 1e-6,
            "Fixed width must never be mutated (sibling_relative={sibling_relative}): {}",
            figma_doc.nodes["c1"].width
        );
        // The relative ratio applies to the authored local height axis
        // (0.5 * 150 capacity); the orthogonal Fixed width stays untouched
        // even when the projected extents overrun the line (#5813).
        assert!(
            (figma_doc.nodes["c1"].height - 75.).abs() < 1e-6,
            "Relative height must size the authored local axis (sibling_relative={sibling_relative}): {}",
            figma_doc.nodes["c1"].height
        );
    }

    // 3. Defect 2: Sketch Stack C7_Rot_30/45/90 and M6_Rot45_Check lay out by unrotated local frame.
    for angle in [30., 45., 90.] {
        let stack = sketch_stack_layer(
            "s",
            100.,
            40.,
            0,
            0,
            0,
            10.,
            [10.; 4],
            false,
            1,
            1,
            vec![
                json!({
                    "_class": "rectangle", "do_objectID": "rot", "name": "Rotated",
                    "frame": {"x": 10, "y": 10, "width": 60, "height": 20},
                    "rotation": angle,
                    "horizontalSizing": 0, "verticalSizing": 0
                }),
                json!({
                    "_class": "rectangle", "do_objectID": "plain", "name": "Plain",
                    "frame": {"x": 80, "y": 10, "width": 40, "height": 20},
                    "horizontalSizing": 0, "verticalSizing": 0
                }),
            ],
        );
        let mut doc = import_sketch_report(&sketch_zip(vec![stack]))
            .unwrap()
            .document;
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_approx(
            rect_box(&doc, "s"),
            [0., 0., 130., 40.],
            1e-6,
            &format!("C7_Rot_{angle} stack"),
        );
        assert_approx(
            rect_box(&doc, "plain"),
            [80., 10., 40., 20.],
            1e-6,
            &format!("C7_Rot_{angle} plain"),
        );

        if angle == 45. {
            // M6_Rot45_Check: live resize 60 -> 80 grows container to 150x40.
            doc.nodes.get_mut("rot").unwrap().width = 80.;
            layout::resolve(&mut doc, &fonts).unwrap();
            assert_approx(
                rect_box(&doc, "s"),
                [0., 0., 150., 40.],
                1e-6,
                "M6_Rot45_Check stack",
            );
            assert_approx(
                rect_box(&doc, "plain"),
                [100., 10., 40., 20.],
                1e-6,
                "M6_Rot45_Check plain",
            );
        }
    }

    // Figma Auto Layout MUST keep rotated AABB sizing.
    let rad = std::f64::consts::FRAC_PI_4;
    let (s, c) = rad.sin_cos();
    let mut figma_rot: Document = serde_json::from_value(json!({
        "schemaVersion": 31, "id": "d", "name": "FigmaRotAABB",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["s"]}],
        "nodes": {
            "s": {
                "id": "s", "kind": "frame", "width": 100, "height": 40,
                "children": ["rot", "plain"],
                "sizing": {"width": "hug", "height": "hug"},
                "layout": {"mode": "horizontal", "gap": 10, "padding": [10, 10, 10, 10]}
            },
            "rot": {"id": "rot", "kind": "rectangle", "width": 60, "height": 20, "transform": [c, s, -s, c, 0, 0]},
            "plain": {"id": "plain", "kind": "rectangle", "width": 40, "height": 20}
        }
    }))
    .unwrap();
    layout::resolve(&mut figma_rot, &fonts).unwrap();
    let aabb = 60. * c + 20. * s; // 56.568542...
    assert!((figma_rot.nodes["s"].width - (10. + aabb + 10. + 40. + 10.)).abs() < 1e-3);
    assert!((figma_rot.nodes["s"].height - (aabb + 20.)).abs() < 1e-3);
}

#[test]
fn issue_4618_fit_cross_fill_all_hidden_collapse_and_over_100_relative() {
    let fonts = Fonts::new();

    // 1. M1_FitCross_FillChild: Horizontal Fit x Fit stack with Fix(50x30) + Fill(Fill x Fill).
    //    Fix.h 30 -> 50 -> 30 updates container height 50 -> 70 -> 50 and Fill.h 30 -> 50 -> 30.
    let stack = sketch_stack_layer(
        "s",
        130.,
        50.,
        0,
        0,
        0,
        10.,
        [10.; 4],
        false,
        1,
        1,
        vec![
            json!({
                "_class": "rectangle", "do_objectID": "fix", "name": "Fix",
                "frame": {"x": 10, "y": 10, "width": 50, "height": 30},
                "horizontalSizing": 0, "verticalSizing": 0
            }),
            json!({
                "_class": "rectangle", "do_objectID": "fill", "name": "Fill",
                "frame": {"x": 70, "y": 10, "width": 50, "height": 30},
                "horizontalSizing": 2, "verticalSizing": 2
            }),
        ],
    );
    let mut doc = import_sketch_report(&sketch_zip(vec![stack]))
        .unwrap()
        .document;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert!((doc.nodes["s"].height - 50.).abs() < 1e-6);
    assert!((doc.nodes["fill"].height - 30.).abs() < 1e-6);

    doc.nodes.get_mut("fix").unwrap().height = 50.;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert!((doc.nodes["s"].height - 70.).abs() < 1e-6, "grew to 70");
    assert!(
        (doc.nodes["fill"].height - 50.).abs() < 1e-6,
        "fill stretched to 50"
    );

    // Reversibility on shrink back to 30
    doc.nodes.get_mut("fix").unwrap().height = 30.;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert!(
        (doc.nodes["s"].height - 50.).abs() < 1e-6,
        "shrank back to 50"
    );
    assert!(
        (doc.nodes["fill"].height - 30.).abs() < 1e-6,
        "fill shrank back to 30"
    );

    // 2. M3_Fit_HideLast / C5_Fit_AllHidden: hiding sole child collapses Sketch Fit main axis
    //    from 90 to 30 (pad 15+15) while preserving cross axis 70; Figma Hug stays 90x70.
    let hide_stack = sketch_stack_layer(
        "s",
        90.,
        70.,
        0,
        0,
        0,
        0.,
        [15.; 4],
        false,
        1,
        1,
        vec![json!({
            "_class": "rectangle", "do_objectID": "only", "name": "Only",
            "frame": {"x": 15, "y": 15, "width": 60, "height": 40},
            "isVisible": false,
            "horizontalSizing": 0, "verticalSizing": 0
        })],
    );
    let mut sketch_doc = import_sketch_report(&sketch_zip(vec![hide_stack]))
        .unwrap()
        .document;
    layout::resolve(&mut sketch_doc, &fonts).unwrap();
    assert_approx(
        rect_box(&sketch_doc, "s"),
        [0., 0., 30., 70.],
        1e-6,
        "M3_Fit_HideLast Sketch",
    );

    let mut figma_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 31, "id": "d", "name": "FigmaHiddenHug",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["s"]}],
        "nodes": {
            "s": {
                "id": "s", "kind": "frame", "width": 90, "height": 70, "children": ["only"],
                "sizing": {"width": "hug", "height": "hug"},
                "layout": {"mode": "horizontal", "gap": 0, "padding": [15, 15, 15, 15]}
            },
            "only": {"id": "only", "kind": "rectangle", "width": 60, "height": 40, "visible": false}
        }
    }))
    .unwrap();
    layout::resolve(&mut figma_doc, &fonts).unwrap();
    assert_approx(
        rect_box(&figma_doc, "s"),
        [0., 0., 90., 70.],
        1e-6,
        "Figma hidden Hug stays 90x70",
    );

    // 3. M2_Rel_Over100: percentageSize="{1.2, 1.5}" imported from Sketch, stack resized 200x100 -> 300x120 -> 280x150.
    let over_stack = sketch_stack_layer(
        "s",
        200.,
        100.,
        0,
        0,
        0,
        0.,
        [10.; 4],
        false,
        0,
        0,
        vec![json!({
            "_class": "rectangle", "do_objectID": "r120", "name": "R120",
            "frame": {"x": 10, "y": 10, "width": 180, "height": 120},
            "horizontalSizing": 3, "verticalSizing": 3,
            "percentageSize": "{1.2, 1.5}"
        })],
    );
    let mut doc = import_sketch_report(&sketch_zip(vec![over_stack]))
        .unwrap()
        .document;
    assert_eq!(doc.nodes["r120"].sizing_value().width_ratio, Some(1.2));
    assert_eq!(doc.nodes["r120"].sizing_value().height_ratio, Some(1.5));
    layout::resolve(&mut doc, &fonts).unwrap();
    doc.nodes.get_mut("s").unwrap().width = 300.;
    doc.nodes.get_mut("s").unwrap().height = 120.;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_approx(
        rect_box(&doc, "r120"),
        [10., 10., 280., 150.],
        1e-6,
        "M2_Rel_Over100",
    );
}

#[test]
fn issue_4619_sketch_pin_and_frame_resize_oracle() {
    let fonts = Fonts::new();

    // Frame 200x200 -> 300x400, child initially (20, 30, 40x50).
    let cases: &[(&str, i64, i64, [f64; 4])] = &[
        ("Pin.None + Fixed", 0, 0, [40., 85., 40., 50.]),
        (
            "Pin.Min + Relative",
            1,
            3,
            [20., 30., 62.222222, 108.823529],
        ),
        (
            "Pin.Max + Relative",
            4,
            3,
            [53.333333, 105., 106.666667, 175.],
        ),
        ("Pin.All + Relative", 5, 3, [20., 30., 140., 250.]),
    ];

    for &(label, pins, sizing, expected) in cases {
        let frame = json!({
            "_class": "group", "groupBehavior": 1, "do_objectID": "frame", "name": "Frame",
            "frame": {"x": 0, "y": 0, "width": 200, "height": 200},
            "layers": [{
                "_class": "rectangle", "do_objectID": "child", "name": "Child",
                "frame": {"x": 20, "y": 30, "width": 40, "height": 50},
                "resizingConstraint": 63,
                "horizontalPins": pins, "verticalPins": pins,
                "horizontalSizing": sizing, "verticalSizing": sizing
            }]
        });
        let mut doc = import_sketch_report(&sketch_zip(vec![frame]))
            .unwrap()
            .document;
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_approx(
            rect_box(&doc, "child"),
            [20., 30., 40., 50.],
            1e-6,
            &format!("{label} initial"),
        );

        doc.nodes.get_mut("frame").unwrap().width = 300.;
        doc.nodes.get_mut("frame").unwrap().height = 400.;
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_approx(
            rect_box(&doc, "child"),
            expected,
            1e-3,
            &format!("{label} resized"),
        );

        // Repeated resolve must be idempotent.
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_approx(
            rect_box(&doc, "child"),
            expected,
            1e-3,
            &format!("{label} idempotent"),
        );

        // Resizing back to 200x200 restores original geometry cleanly.
        doc.nodes.get_mut("frame").unwrap().width = 200.;
        doc.nodes.get_mut("frame").unwrap().height = 200.;
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_approx(
            rect_box(&doc, "child"),
            [20., 30., 40., 50.],
            1e-3,
            &format!("{label} reversed"),
        );
    }
}
