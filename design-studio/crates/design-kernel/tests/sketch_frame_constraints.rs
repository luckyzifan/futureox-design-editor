use futureox_design_kernel::{
    components,
    font::Fonts,
    interop::{export_sketch, export_sketch_layer_fields, import_sketch_report, read_zip_public},
    layout,
    scene::Document,
    sketch::{Document as SketchDocument, Size, geometry::layer_transform},
};
use serde_json::{Value, json};
use std::{
    io::{Cursor, Write},
    path::Path,
};

fn sketch_archive(meta: Value, layer: Value) -> Vec<u8> {
    let document = json!({"_class": "document", "pages": [{"_ref": "pages/p"}]});
    let page = json!({"_class": "page", "do_objectID": "p", "name": "Page", "layers": [layer]});
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, value) in [
        ("meta.json", meta),
        ("document.json", document),
        ("pages/p.json", page),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn legacy_frame(mask: u64) -> Vec<u8> {
    sketch_archive(
        json!({"app": "com.bohemiancoding.sketch3", "appVersion": "69.2", "version": 134}),
        json!({
            "_class": "artboard", "do_objectID": "frame", "name": "Frame",
            "frame": {"x": 0, "y": 0, "width": 100, "height": 80},
            "layers": [{
                "_class": "rectangle", "do_objectID": "child", "name": "Child",
                "frame": {"x": 20, "y": 30, "width": 40, "height": 10},
                "resizingConstraint": mask
            }]
        }),
    )
}

fn assert_box(doc: &Document, id: &str, expected: [f64; 4]) {
    let node = &doc.nodes[id];
    let actual = [
        node.transform.0[4],
        node.transform.0[5],
        node.width,
        node.height,
    ];
    for (actual_axis, expected_axis) in actual.into_iter().zip(expected) {
        assert!(
            (actual_axis - expected_axis).abs() < 1e-9,
            "{id}: {actual:?} != {expected:?}"
        );
    }
}

fn resize_parent(doc: &mut Document, id: &str, size: Size, fonts: &Fonts) {
    let parent = doc.nodes.get_mut(id).unwrap();
    parent.width = size.width;
    parent.height = size.height;
    layout::resolve(doc, fonts).unwrap();
}

#[test]
fn legacy_fixed_and_flexible_axes_match_native_and_retain_the_mask() {
    let fonts = Fonts::new();
    let old = Size {
        width: 100.,
        height: 80.,
    };
    let new = Size {
        width: 200.,
        height: 140.,
    };
    for (mask, anchors, expected) in [
        (
            45,
            [layout::Anchor::Scale, layout::Anchor::Scale],
            [60., 56.25, 40., 10.],
        ),
        (
            47,
            [layout::Anchor::Scale, layout::Anchor::Scale],
            [40., 56.25, 80., 10.],
        ),
        // Masks 3/6 pin one margin and let the size follow the parent's
        // proportion. The pinned edge stays, the opposite edge moves, and the
        // imported constraints expose the pinned edge rather than whole-axis Scale.
        (
            27,
            [layout::Anchor::Start, layout::Anchor::Start],
            [20., 30., 80., 17.5],
        ),
        (
            11,
            [layout::Anchor::Start, layout::Anchor::Start],
            [20., 30., 80., 10.],
        ),
        (
            54,
            [layout::Anchor::End, layout::Anchor::End],
            [80., 82.5, 80., 17.5],
        ),
        (
            30,
            [layout::Anchor::End, layout::Anchor::Start],
            [80., 30., 80., 17.5],
        ),
        (
            51,
            [layout::Anchor::Start, layout::Anchor::End],
            [20., 82.5, 80., 17.5],
        ),
    ] {
        let archive = legacy_frame(mask);
        let native = SketchDocument::from_sketch(&archive).unwrap();
        let proposal = native
            .layer("child")
            .unwrap()
            .frame_for_parent_resize(old, new)
            .unwrap();
        let native_frame = [proposal.x, proposal.y, proposal.width, proposal.height];
        for (actual, expected) in native_frame.into_iter().zip(expected) {
            assert!((actual - expected).abs() < 1e-9);
        }
        let mut document = import_sketch_report(&archive).unwrap().document;
        let imported_constraints = document.nodes["child"].constraints.as_ref().unwrap();
        assert_eq!(
            [
                imported_constraints.horizontal,
                imported_constraints.vertical
            ],
            anchors,
            "mask {mask} imported anchors"
        );
        layout::resolve(&mut document, &fonts).unwrap();
        assert_box(&document, "child", [20., 30., 40., 10.]);
        resize_parent(&mut document, "frame", new, &fonts);
        assert_box(&document, "child", expected);
        assert_eq!(
            export_sketch_layer_fields(&document, "child").unwrap()["resizingConstraint"],
            mask
        );

        let mut reopened = import_sketch_report(&export_sketch(&document).unwrap())
            .unwrap()
            .document;
        layout::resolve(&mut reopened, &fonts).unwrap();
        resize_parent(&mut reopened, "frame", old, &fonts);
        assert_box(&reopened, "child", [20., 30., 40., 10.]);
    }
}

#[test]
fn one_edge_flexible_size_keeps_the_pinned_edge_outside_the_parent() {
    let fonts = Fonts::new();
    // Shrinking past the unpinned edge used to miss the strict solver and fall
    // back to whole-axis scale, which moves the pinned edge.
    let mut document = import_sketch_report(&legacy_frame(27)).unwrap().document;
    {
        let child = document.nodes.get_mut("child").unwrap();
        child.transform.0[4] = 60.;
        child.transform.0[5] = 10.;
        child.width = 30.;
        child.height = 20.;
    }
    layout::resolve(&mut document, &fonts).unwrap();
    resize_parent(
        &mut document,
        "frame",
        Size {
            width: 50.,
            height: 40.,
        },
        &fonts,
    );
    // Both axes are bit 3: leading edges stay, sizes halve.
    assert_box(&document, "child", [60., 10., 15., 10.]);
    assert_eq!(
        export_sketch_layer_fields(&document, "child").unwrap()["resizingConstraint"],
        27
    );

    let mut end = import_sketch_report(&legacy_frame(54)).unwrap().document;
    {
        let child = end.nodes.get_mut("child").unwrap();
        child.transform.0[4] = 10.;
        child.transform.0[5] = 10.;
        child.width = 20.;
        child.height = 20.;
    }
    layout::resolve(&mut end, &fonts).unwrap();
    resize_parent(
        &mut end,
        "frame",
        Size {
            width: 40.,
            height: 30.,
        },
        &fonts,
    );
    // Trailing margins stay 70 and 50. Scaled sizes sit outside the parent.
    assert_box(&end, "child", [-38., -27.5, 8., 7.5]);
    assert_eq!(
        export_sketch_layer_fields(&end, "child").unwrap()["resizingConstraint"],
        54
    );
}

#[test]
fn relative_sizing_keeps_a_single_pinned_edge() {
    let fonts = Fonts::new();
    let archive = |mask: u64| {
        sketch_archive(
            json!({"app": "com.bohemiancoding.sketch3", "appVersion": "2026.3.1", "version": 188}),
            json!({
                "_class": "group", "groupBehavior": 1, "do_objectID": "frame", "name": "Frame",
                "frame": {"x": 0, "y": 0, "width": 100, "height": 80},
                "layers": [{
                    "_class": "rectangle", "do_objectID": "child", "name": "Child",
                    "frame": {"x": 20, "y": 30, "width": 40, "height": 10},
                    "resizingConstraint": mask, "hasExplicitConstraints": true,
                    "horizontalSizing": 3, "verticalSizing": 3
                }]
            }),
        )
    };
    let mut leading = import_sketch_report(&archive(27)).unwrap().document;
    assert_eq!(
        leading.nodes["child"].sizing_value().width,
        layout::SizeMode::Relative
    );
    layout::resolve(&mut leading, &fonts).unwrap();
    resize_parent(
        &mut leading,
        "frame",
        Size {
            width: 200.,
            height: 140.,
        },
        &fonts,
    );
    // Sketch 2026.4.2 Pin.Min + Relative scales proportionally to the remaining
    // unpinned space: 40 * (200 - 20) / (100 - 20) = 90, 10 * (140 - 30) / (80 - 30) = 22 (#4619).
    assert_box(&leading, "child", [20., 30., 90., 22.]);
    assert_eq!(
        export_sketch_layer_fields(&leading, "child").unwrap()["resizingConstraint"],
        27
    );

    let mut trailing = import_sketch_report(&archive(54)).unwrap().document;
    layout::resolve(&mut trailing, &fonts).unwrap();
    resize_parent(
        &mut trailing,
        "frame",
        Size {
            width: 200.,
            height: 140.,
        },
        &fonts,
    );
    assert_box(
        &trailing,
        "child",
        [53.33333333333334, 75., 106.66666666666666, 25.],
    );
    assert_eq!(
        export_sketch_layer_fields(&trailing, "child").unwrap()["resizingConstraint"],
        54
    );
}

#[test]
fn editing_one_pin_keeps_the_other_imported_legacy_axis() {
    let fonts = Fonts::new();
    let mut doc = import_sketch_report(&legacy_frame(27)).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    doc.nodes
        .get_mut("child")
        .unwrap()
        .constraints
        .as_mut()
        .unwrap()
        .horizontal = layout::Anchor::End;
    resize_parent(
        &mut doc,
        "frame",
        Size {
            width: 200.,
            height: 140.,
        },
        &fonts,
    );
    // The untouched vertical legacy bits stay 3, so its size follows the
    // parent's 100->140 ratio while the leading edge stays at 30.
    assert_box(&doc, "child", [120., 30., 40., 17.5]);
    let fields = export_sketch_layer_fields(&doc, "child").unwrap();
    assert_eq!(fields["resizingConstraint"], 28);
    assert_eq!(fields["horizontalPins"], 4);
}

fn find_source_layer<'a>(layer: &'a Value, id: &str) -> Option<&'a Value> {
    if layer["do_objectID"] == id {
        return Some(layer);
    }
    layer["layers"]
        .as_array()?
        .iter()
        .find_map(|child| find_source_layer(child, id))
}

#[test]
fn real_wfp_checkbox_retains_its_fixed_size_when_the_master_grows() {
    const MASTER: &str = "CC3A07A3-603B-4397-8F50-D00A98F4C886";
    const CHILD: &str = "7264DD81-48ED-4FC3-98F4-F3B9D4136FC1";
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let fixture = project
        .join("testing/fixtures/sketch-public-20261105/ui-design-kit/[Legacy] WFP UI Kit.sketch");
    let files = read_zip_public(&std::fs::read(fixture).unwrap()).unwrap();
    let meta: Value = serde_json::from_slice(&files["meta.json"]).unwrap();
    let layer = files
        .iter()
        .filter(|(name, _)| name.starts_with("pages/"))
        .find_map(|(_, bytes)| {
            let page: Value = serde_json::from_slice(bytes).unwrap();
            find_source_layer(&page, MASTER).cloned()
        })
        .unwrap();
    let archive = sketch_archive(meta, layer);
    let native = SketchDocument::from_sketch(&archive).unwrap();
    let new = Size {
        width: 44.,
        height: 44.,
    };
    let proposal = native
        .layer(CHILD)
        .unwrap()
        .frame_for_parent_resize(
            Size {
                width: 22.,
                height: 22.,
            },
            new,
        )
        .unwrap();
    assert_eq!(
        [proposal.x, proposal.y, proposal.width, proposal.height],
        [13., 13., 18., 18.]
    );
    let fonts = Fonts::new();
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_box(&doc, CHILD, [2., 2., 18., 18.]);
    resize_parent(&mut doc, MASTER, new, &fonts);
    assert_box(&doc, CHILD, [13., 13., 18., 18.]);
    assert_eq!(
        export_sketch_layer_fields(&doc, CHILD).unwrap()["resizingConstraint"],
        45
    );
}

fn modern_frame(child: Value) -> Vec<u8> {
    sketch_archive(
        json!({"app": "com.bohemiancoding.sketch3", "appVersion": "2026.1.2", "version": 188}),
        json!({
            "_class": "group", "groupBehavior": 1, "do_objectID": "frame", "name": "Frame",
            "frame": {"x": 0, "y": 0, "width": 100, "height": 80}, "layers": [child]
        }),
    )
}

#[test]
fn modern_frame_relative_size_keeps_the_archived_pins_and_round_trips() {
    let fonts = Fonts::new();
    let old = Size {
        width: 100.,
        height: 80.,
    };
    let new = Size {
        width: 200.,
        height: 140.,
    };
    for (pins, expected) in [(1, [20., 30., 90., 22.]), (0, [40., 52.5, 80., 17.5])] {
        let archive = modern_frame(json!({
            "_class": "rectangle", "do_objectID": "child", "name": "Child",
            "frame": {"x": 20, "y": 30, "width": 40, "height": 10},
            "resizingConstraint": 63,
            "horizontalPins": pins, "verticalPins": pins,
            "horizontalSizing": 3, "verticalSizing": 3,
        }));
        let mut doc = import_sketch_report(&archive).unwrap().document;
        assert_eq!(
            doc.nodes["child"].sizing_value().width,
            layout::SizeMode::Relative
        );
        assert_eq!(
            doc.nodes["child"].sizing_value().height,
            layout::SizeMode::Relative
        );
        assert_eq!(doc.nodes["child"].sizing_value().width_ratio, Some(0.4));
        assert_eq!(doc.nodes["child"].sizing_value().height_ratio, Some(0.125));
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_box(&doc, "child", [20., 30., 40., 10.]);
        resize_parent(&mut doc, "frame", new, &fonts);
        assert_box(&doc, "child", expected);

        let fields = export_sketch_layer_fields(&doc, "child").unwrap();
        assert_eq!(fields["horizontalSizing"], 3);
        assert_eq!(fields["verticalSizing"], 3);
        assert_eq!(fields["horizontalPins"], pins);
        assert_eq!(fields["verticalPins"], pins);
        let mut reopened = import_sketch_report(&export_sketch(&doc).unwrap())
            .unwrap()
            .document;
        layout::resolve(&mut reopened, &fonts).unwrap();
        resize_parent(&mut reopened, "frame", old, &fonts);
        assert_box(&reopened, "child", [20., 30., 40., 10.]);
    }
}

#[test]
fn unchanged_modeled_pins_keep_the_archived_mixed_legacy_mask() {
    let archive = modern_frame(json!({
        "_class": "rectangle", "do_objectID": "child", "name": "Child",
        "frame": {"x": 20, "y": 30, "width": 40, "height": 10},
        "resizingConstraint": 27, "hasExplicitConstraints": true,
        "horizontalPins": 1, "verticalPins": 1,
        "horizontalSizing": 3, "verticalSizing": 3,
    }));
    let fonts = Fonts::new();
    let mut doc = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut doc, &fonts).unwrap();
    resize_parent(
        &mut doc,
        "frame",
        Size {
            width: 200.,
            height: 140.,
        },
        &fonts,
    );
    assert_box(&doc, "child", [20., 30., 90., 22.]);

    let fields = export_sketch_layer_fields(&doc, "child").unwrap();
    assert_eq!(fields["resizingConstraint"], 27);
    assert_eq!(
        [&fields["horizontalPins"], &fields["verticalPins"]],
        [&json!(1), &json!(1)]
    );
    assert_eq!(
        [&fields["horizontalSizing"], &fields["verticalSizing"]],
        [&json!(3), &json!(3)]
    );

    // A previously imported document also retains the original comparison
    // baseline. Editing just one pin updates only that axis of the mask.
    let mut reopened = import_sketch_report(&export_sketch(&doc).unwrap())
        .unwrap()
        .document;
    reopened
        .nodes
        .get_mut("child")
        .unwrap()
        .constraints
        .as_mut()
        .unwrap()
        .horizontal = layout::Anchor::End;
    let fields = export_sketch_layer_fields(&reopened, "child").unwrap();
    assert_eq!(fields["resizingConstraint"], 28);
    assert_eq!(
        [&fields["horizontalPins"], &fields["verticalPins"]],
        [&json!(4), &json!(1)]
    );
    assert_eq!(
        [&fields["horizontalSizing"], &fields["verticalSizing"]],
        [&json!(3), &json!(3)]
    );
}

#[test]
#[ignore = "requires the original Sketch 2026.1.2 test.sketch fixture"]
fn actual_sketch_frame_infers_nonstack_ratios_from_the_saved_geometry() {
    const FRAME: &str = "71AD6CBC-2C77-467C-9C3A-CBD8F9D8BAB5";
    const CHILD: &str = "3C42BEBA-8C1C-4378-B313-C54F9ED55144";
    let fixture = std::env::var_os("FUTUREOX_TEST_RELATIVE_SKETCH")
        .expect("provide the original test.sketch");
    let files = read_zip_public(&std::fs::read(fixture).unwrap()).unwrap();
    let meta: Value = serde_json::from_slice(&files["meta.json"]).unwrap();
    let mut frame = files
        .iter()
        .filter(|(name, _)| name.starts_with("pages/"))
        .find_map(|(_, bytes)| {
            let page: Value = serde_json::from_slice(bytes).unwrap();
            find_source_layer(&page, FRAME).cloned()
        })
        .unwrap();
    let mut child = find_source_layer(&frame, CHILD).unwrap().clone();
    assert!(child["percentageSize"].is_null());
    assert_eq!(child["horizontalSizing"], 3);
    assert_eq!(child["verticalSizing"], 3);
    // Retain the original two layers' layout fields and geometry. Omit the
    // unrelated descendants and resources from this frame-sizing workset.
    child["layers"] = json!([]);
    frame["layers"] = json!([child]);
    let fonts = Fonts::new();
    let mut doc = import_sketch_report(&sketch_archive(meta, frame))
        .unwrap()
        .document;
    assert_eq!(
        doc.nodes[CHILD].sizing_value().width_ratio,
        Some(380. / 1920.)
    );
    assert_eq!(
        doc.nodes[CHILD].sizing_value().height_ratio,
        Some(750. / 12084.)
    );
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_box(&doc, CHILD, [1301., 7416., 380., 750.]);
    let mut pinned = doc.clone();
    let constraints = pinned
        .nodes
        .get_mut(CHILD)
        .unwrap()
        .constraints
        .get_or_insert_with(Default::default);
    constraints.horizontal = layout::Anchor::Start;
    constraints.vertical = layout::Anchor::Start;
    layout::resolve(&mut pinned, &fonts).unwrap();
    resize_parent(
        &mut pinned,
        FRAME,
        Size {
            width: 3840.,
            height: 24168.,
        },
        &fonts,
    );
    assert_box(&pinned, CHILD, [1301., 7416., 760., 1500.]);
    resize_parent(
        &mut doc,
        FRAME,
        Size {
            width: 3840.,
            height: 24168.,
        },
        &fonts,
    );
    assert_box(&doc, CHILD, [2602., 14832., 760., 1500.]);
}

fn unpinned_fixed_frame(producer: &str, vertical_pins: u64, mask: u64) -> Vec<u8> {
    sketch_archive(
        json!({"app": producer, "appVersion": "2026.1.2", "version": 188}),
        json!({
            "_class": "group", "groupBehavior": 1, "do_objectID": "frame", "name": "Frame",
            "frame": {"x": 0, "y": 0, "width": 100, "height": 80},
            "layers": [{
                "_class": "rectangle", "do_objectID": "child", "name": "Child",
                "frame": {"x": 20, "y": 30, "width": 40, "height": 10},
                "resizingConstraint": mask,
                "horizontalPins": 0, "verticalPins": vertical_pins,
                "horizontalSizing": 0, "verticalSizing": 0
            }]
        }),
    )
}

#[test]
fn native_unpinned_fixed_frame_axes_keep_size_and_move_their_center() {
    let fonts = Fonts::new();
    let old = Size {
        width: 100.,
        height: 80.,
    };
    let new = Size {
        width: 200.,
        height: 140.,
    };
    for (vertical_pin, expected, expected_mask) in [
        (0, [60., 56.25, 40., 10.], 45),
        (4, [60., 90., 40., 10.], 37),
    ] {
        let bytes = unpinned_fixed_frame("com.bohemiancoding.sketch3", vertical_pin, 63);
        let imported = import_sketch_report(&bytes).unwrap().document;
        // Source-derived axes must survive ordinary Futureox document saves.
        let mut doc = serde_json::from_slice(&serde_json::to_vec(&imported).unwrap()).unwrap();
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_box(&doc, "child", [20., 30., 40., 10.]);
        resize_parent(&mut doc, "frame", new, &fonts);
        assert_box(&doc, "child", expected);

        let fields = export_sketch_layer_fields(&doc, "child").unwrap();
        assert_eq!(fields["horizontalSizing"], 0);
        assert_eq!(fields["verticalSizing"], 0);
        assert_eq!(fields["horizontalPins"], 0);
        assert_eq!(fields["verticalPins"], vertical_pin);
        assert_eq!(fields["resizingConstraint"], expected_mask);

        let mut reopened = import_sketch_report(&export_sketch(&doc).unwrap())
            .unwrap()
            .document;
        layout::resolve(&mut reopened, &fonts).unwrap();
        resize_parent(&mut reopened, "frame", old, &fonts);
        assert_box(&reopened, "child", [20., 30., 40., 10.]);
        resize_parent(&mut reopened, "frame", new, &fonts);
        assert_box(&reopened, "child", expected);
    }
}

#[test]
fn default_futureox_pins_and_a_nondefault_saved_sketch_mask_keep_their_behavior() {
    let fonts = Fonts::new();
    let new = Size {
        width: 200.,
        height: 140.,
    };
    for (producer, mask, expected) in [
        ("com.futureox.design-kernel", 63, [20., 30., 40., 10.]),
        ("", 63, [20., 30., 40., 10.]),
        ("com.bohemiancoding.sketch3", 27, [20., 30., 80., 17.5]),
    ] {
        let bytes = unpinned_fixed_frame(producer, 0, mask);
        let mut doc = import_sketch_report(&bytes).unwrap().document;
        layout::resolve(&mut doc, &fonts).unwrap();
        resize_parent(&mut doc, "frame", new, &fonts);
        assert_box(&doc, "child", expected);
        assert_eq!(
            export_sketch_layer_fields(&doc, "child").unwrap()["resizingConstraint"],
            mask
        );
    }
}

#[test]
fn resized_native_symbol_reflows_its_fixed_master_child() {
    let native_meta =
        json!({"app": "com.bohemiancoding.sketch3", "appVersion": "69.2", "version": 134});
    let source = json!({
        "_class": "artboard", "do_objectID": "page-content", "name": "Content",
        "frame": {"x": 0, "y": 0, "width": 500, "height": 280},
        "layers": [{
            "_class": "symbolMaster", "do_objectID": "master", "name": "Master",
            "frame": {"x": 240, "y": 20, "width": 100, "height": 80}, "symbolID": "symbol",
            "groupLayout": {"_class": "MSImmutableFreeformGroupLayout"}, "resizesContent": true, "clippingBehavior": 1,
            "layers": [{
                "_class": "rectangle", "do_objectID": "child", "name": "Child",
                "frame": {"x": 20, "y": 30, "width": 40, "height": 10},
                "resizingConstraint": 45
            }]
        }, {
            "_class": "symbolInstance", "do_objectID": "instance", "name": "Instance",
            "frame": {"x": 5, "y": 5, "width": 200, "height": 140}, "symbolID": "symbol",
            "resizingConstraint": 9, "scale": 1,
            "overrideValues": [{"_class": "overrideValue", "overrideName": "child_isVisible", "value": false}]
        }]
    });
    let archive = sketch_archive(native_meta.clone(), source.clone());
    let font = Fonts::new();
    let decoded = import_sketch_report(&archive).unwrap().document;
    assert_box(&decoded, "instance", [5., 5., 200., 140.]);
    let mut resolved = decoded.clone();
    components::resolve(&mut resolved).unwrap();
    layout::resolve(&mut resolved, &font).unwrap();
    assert_box(&resolved, "instance", [5., 5., 200., 140.]);
    assert_eq!(resolved.nodes["instance"].name, "Instance");
    assert!(resolved.nodes["instance"].clip);
    let child = resolved.nodes["instance"].children[0].clone();
    assert_box(&resolved, &child, [60., 56.25, 40., 10.]);
    assert!(!resolved.nodes[&child].visible);
    assert_eq!(
        resolved.nodes[&child]
            .instance_origin
            .as_ref()
            .unwrap()
            .source,
        "child"
    );
    assert_box(&resolved, "child", [20., 30., 40., 10.]);
    assert!(resolved.nodes["child"].visible);

    resize_parent(
        &mut resolved,
        "page-content",
        Size {
            width: 700.,
            height: 440.,
        },
        &font,
    );
    assert_box(&resolved, "instance", [5., 5., 200., 140.]);
    assert_box(&resolved, &child, [60., 56.25, 40., 10.]);

    let mut authored = decoded.clone();
    let placement = authored.nodes.get_mut("instance").unwrap();
    placement.width = 220.;
    placement.height = 160.;
    let mut edited = authored.clone();
    components::resolve(&mut edited).unwrap();
    layout::resolve(&mut edited, &font).unwrap();
    assert_box(&edited, "instance", [5., 5., 220., 160.]);
    assert_box(
        &edited,
        &edited.nodes["instance"].children[0],
        [68., 65., 40., 10.],
    );
    let fields = export_sketch_layer_fields(&authored, "instance").unwrap();
    assert_eq!(fields["_class"], "symbolInstance");
    assert_eq!(fields["resizingConstraint"], 9);
    assert!(fields.get("layers").is_none());
    // The real File menu exports the resolved editor snapshot.
    let exported = export_sketch(&edited).unwrap();
    let entries = read_zip_public(&exported).unwrap();
    let exported_page: Value = serde_json::from_slice(
        entries
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let wire = &exported_page["layers"][0]["layers"][1];
    assert_eq!(wire["_class"], "symbolInstance");
    assert_eq!(
        wire["userInfo"]["com.futureox.design-kernel"]["originalId"],
        "instance"
    );
    assert!(
        wire.get("layers").is_none(),
        "generated child must not be written inside the symbol instance"
    );
    let mut reopened = import_sketch_report(&exported).unwrap().document;
    components::resolve(&mut reopened).unwrap();
    layout::resolve(&mut reopened, &font).unwrap();
    assert_box(&reopened, "instance", [5., 5., 220., 160.]);
    let reopened_child = &reopened.nodes["instance"].children[0];
    assert_box(&reopened, reopened_child, [68., 65., 40., 10.]);
    assert!(!reopened.nodes[reopened_child].visible);
    assert!(reopened.nodes["instance"].clip);

    let mut relative_source = source.clone();
    relative_source["_class"] = json!("group");
    relative_source["groupBehavior"] = json!(1);
    relative_source["layers"][1]["horizontalSizing"] = json!(3);
    relative_source["layers"][1]["horizontalPins"] = json!(1);
    let relative = sketch_archive(native_meta.clone(), relative_source.clone());
    let mut responsive = import_sketch_report(&relative).unwrap().document;
    components::resolve(&mut responsive).unwrap();
    layout::resolve(&mut responsive, &font).unwrap();
    assert_eq!(
        responsive.nodes["instance"].sizing_value().width_ratio,
        Some(0.4)
    );
    resize_parent(
        &mut responsive,
        "page-content",
        Size {
            width: 700.,
            height: 280.,
        },
        &font,
    );
    let expected_w = 200. * (700. - 5.) / (500. - 5.);
    assert_box(&responsive, "instance", [5., 5., expected_w, 140.]);
    assert_box(
        &responsive,
        &responsive.nodes["instance"].children[0],
        [40. * (expected_w / 100.) - 20., 56.25, 40., 10.],
    );

    relative_source["layers"][1]["rotation"] = json!(17.);
    let rotated = sketch_archive(native_meta.clone(), relative_source);
    let mut rotated = import_sketch_report(&rotated).unwrap().document;
    let placement = rotated.nodes["instance"].transform;
    assert_ne!(placement.0[1], 0.);
    components::resolve(&mut rotated).unwrap();
    assert_eq!(rotated.nodes["instance"].transform, placement);

    let mut futureox_meta = native_meta.clone();
    futureox_meta["app"] = json!("com.futureox.design-kernel");
    let mut scaled = source.clone();
    scaled["layers"][1]["scale"] = json!(2);
    for archive in [
        sketch_archive(futureox_meta, source),
        sketch_archive(native_meta, scaled),
    ] {
        let mut other = import_sketch_report(&archive).unwrap().document;
        assert_eq!(other.nodes["instance"].kind, "group");
        components::resolve(&mut other).unwrap();
        layout::resolve(&mut other, &font).unwrap();
        assert_box(&other, "instance", [5., 5., 100., 80.]);
    }
}

#[test]
fn real_sketch_bootstrap_symbol_keeps_its_archived_instance_dimensions() {
    const SOURCE_PAGE: &str = "pages/C5F7C269-590D-4C81-A68D-E24C81A4D69E.json";
    const MASTER: &str = "53B9221E-E14E-44F7-BC18-610E2B17E57D";
    const INSTANCE: &str = "6D2F8F8A-9AF1-457B-84DE-71ED87480C51";
    const CHILD: &str = "5B699FD4-C955-4CAB-BC5E-0D29C76A1712";
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let fixture = project.join("testing/fixtures/sketch-public-20261105/free-sketch-bootstrap-ui-kit/free-sketch-bootstrap5-ui-kit.sketch");
    let files = read_zip_public(&std::fs::read(fixture).unwrap()).unwrap();
    let meta: Value = serde_json::from_slice(&files["meta.json"]).unwrap();
    let page: Value = serde_json::from_slice(&files[SOURCE_PAGE]).unwrap();
    let master = find_source_layer(&page, MASTER).unwrap();
    let instance = find_source_layer(&page, INSTANCE).unwrap();
    let archive = sketch_archive(
        meta,
        json!({
            "_class": "group", "do_objectID": "witness", "name": "Source layers",
            "frame": {"width": 2000, "height": 2000}, "layers": [master, instance]
        }),
    );
    let native = SketchDocument::from_sketch(&archive).unwrap();
    let reduced = native
        .layer(CHILD)
        .unwrap()
        .frame_for_parent_resize(
            Size {
                width: 190.,
                height: 90.,
            },
            Size {
                width: 97.,
                height: 38.,
            },
        )
        .unwrap();
    assert_eq!(
        [reduced.x, reduced.y, reduced.width, reduced.height],
        [0., 0., 97., 38.]
    );
    let mut resolved = import_sketch_report(&archive).unwrap().document;
    components::resolve(&mut resolved).unwrap();
    layout::resolve(&mut resolved, &Fonts::new()).unwrap();
    assert_box(&resolved, INSTANCE, [0., 0., 97., 38.]);
    assert_box(
        &resolved,
        &resolved.nodes[INSTANCE].children[0],
        [0., 0., 97., 38.],
    );
    assert_box(&resolved, CHILD, [0., 0., 190., 90.]);
}

#[test]
fn an_unpinned_regular_group_follows_its_native_frame_before_its_child_pins() {
    let source = json!({
        "_class": "group", "do_objectID": "frame", "name": "Frame", "groupBehavior": 1,
        "frame": {"x": 0, "y": 0, "width": 100, "height": 80},
        "layers": [{
            "_class": "group", "do_objectID": "group", "name": "Group", "groupBehavior": 0,
            "groupLayout": {"_class": "MSImmutableFreeformGroupLayout"},
            "frame": {"x": 10, "y": 10, "width": 70, "height": 50},
            "horizontalPins": 0, "verticalPins": 0, "horizontalSizing": 0, "verticalSizing": 0,
            "resizingConstraint": 63,
            "layers": [{
                "_class": "rectangle", "do_objectID": "child", "name": "Child",
                "frame": {"x": 20, "y": 8, "width": 30, "height": 12},
                "horizontalPins": 4, "verticalPins": 1, "horizontalSizing": 0, "verticalSizing": 0,
                "resizingConstraint": 12
            }]
        }]
    });
    let meta = |app| json!({"app": app, "appVersion": "2026.3.1", "version": 188});
    let decode = |producer, layer| {
        import_sketch_report(&sketch_archive(meta(producer), layer))
            .unwrap()
            .document
    };
    let fonts = Fonts::new();
    let original = Size {
        width: 100.,
        height: 80.,
    };
    let expanded = Size {
        width: 200.,
        height: 140.,
    };
    let mut doc = decode("com.bohemiancoding.sketch3", source.clone());
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_box(&doc, "group", [10., 10., 70., 50.]);
    assert_box(&doc, "child", [20., 8., 30., 12.]);
    resize_parent(&mut doc, "frame", expanded, &fonts);
    assert_box(&doc, "group", [20., 17.5, 140., 87.5]);
    assert_box(&doc, "child", [90., 8., 30., 12.]);
    assert_eq!(
        doc.nodes["group"]
            .transform
            .point(doc.nodes["child"].transform.point(Default::default())),
        futureox_design_kernel::math::Point::new(110., 25.5)
    );
    let child = export_sketch_layer_fields(&doc, "child").unwrap();
    assert_eq!(child["horizontalPins"], 4);
    assert_eq!(child["verticalPins"], 1);
    assert_eq!(child["resizingConstraint"], 12);

    let mut reopened = import_sketch_report(&export_sketch(&doc).unwrap())
        .unwrap()
        .document;
    layout::resolve(&mut reopened, &fonts).unwrap();
    resize_parent(&mut reopened, "frame", original, &fonts);
    assert_box(&reopened, "group", [10., 10., 70., 50.]);
    assert_box(&reopened, "child", [20., 8., 30., 12.]);
    resize_parent(&mut reopened, "frame", expanded, &fonts);
    assert_box(&reopened, "group", [20., 17.5, 140., 87.5]);
    assert_box(&reopened, "child", [90., 8., 30., 12.]);

    let mut explicitly_pinned = source.clone();
    explicitly_pinned["layers"][0]["horizontalPins"] = json!(1);
    explicitly_pinned["layers"][0]["verticalPins"] = json!(1);
    let mut controls = [
        decode("com.futureox.design-kernel", source),
        decode("com.bohemiancoding.sketch3", explicitly_pinned),
    ];
    for doc in &mut controls {
        layout::resolve(doc, &fonts).unwrap();
        resize_parent(doc, "frame", expanded, &fonts);
        assert_box(doc, "group", [10., 10., 70., 50.]);
        assert_box(doc, "child", [20., 8., 30., 12.]);
    }
}

fn placed_frame(child: Value) -> Vec<u8> {
    sketch_archive(
        json!({"app": "com.bohemiancoding.sketch3", "appVersion": "2026.3.1", "version": 188}),
        json!({
            "_class": "artboard", "do_objectID": "frame", "name": "Frame",
            "frame": {"x": 0, "y": 0, "width": 100, "height": 80},
            "layers": [child]
        }),
    )
}

fn assert_pinned_frame(doc: &Document, frame: [f64; 4], rotation: f64, flip: [bool; 2], mask: u64) {
    let fields = export_sketch_layer_fields(doc, "child").unwrap();
    let exported = &fields["frame"];
    for (key, expected) in [
        ("x", frame[0]),
        ("y", frame[1]),
        ("width", frame[2]),
        ("height", frame[3]),
    ] {
        let actual = exported[key].as_f64().unwrap();
        assert!(
            (actual - expected).abs() < 1e-5,
            "{key}: {actual} != {expected}"
        );
    }
    assert_eq!(fields["resizingConstraint"], mask);
    assert!(
        (fields["rotation"].as_f64().unwrap() - rotation).abs() < 1e-5,
        "rotation: {} != {rotation}",
        fields["rotation"]
    );
    assert_eq!(fields["isFlippedHorizontal"], flip[0]);
    assert_eq!(fields["isFlippedVertical"], flip[1]);
    let expected_transform = layer_transform(frame, rotation, flip).0;
    let actual = doc.nodes["child"].transform.0;
    for (actual, expected) in actual.into_iter().zip(expected_transform) {
        assert!(
            (actual - expected).abs() < 1e-5,
            "transform {actual:?} != {expected_transform:?}"
        );
    }
}

#[test]
fn rotated_and_flipped_one_edge_pins_keep_the_frame_edge() {
    let fonts = Fonts::new();
    let child = |mask: u64, rotation: f64, flip: [bool; 2], extra: Value| {
        let mut layer = json!({
            "_class": "rectangle", "do_objectID": "child", "name": "Child",
            "frame": {"x": 20, "y": 30, "width": 40, "height": 10},
            "resizingConstraint": mask,
            "rotation": rotation,
            "isFlippedHorizontal": flip[0],
            "isFlippedVertical": flip[1],
        });
        if let Some(object) = extra.as_object() {
            for (key, value) in object {
                layer[key] = value.clone();
            }
        }
        layer
    };
    // Whole-axis scale of the baked translation moves these frame origins.
    // The pinned edge stays in the parent frame; only the free edge follows
    // the new size.
    for (mask, rotation, flip, extra, expected) in [
        (27, 30., [false, false], json!({}), [20., 30., 80., 17.5]),
        (27, 0., [true, false], json!({}), [20., 30., 80., 17.5]),
        (27, 0., [false, true], json!({}), [20., 30., 80., 17.5]),
        (54, 30., [true, true], json!({}), [80., 82.5, 80., 17.5]),
        (54, 15., [false, false], json!({}), [80., 82.5, 80., 17.5]),
        (11, 30., [false, false], json!({}), [20., 30., 80., 10.]),
        (
            27,
            30.,
            [false, false],
            json!({
                "horizontalPins": 1, "verticalPins": 1,
                "horizontalSizing": 3, "verticalSizing": 3,
            }),
            [20., 30., 90., 22.],
        ),
        (
            54,
            20.,
            [false, false],
            json!({
                "horizontalPins": 4, "verticalPins": 4,
                "horizontalSizing": 3, "verticalSizing": 3,
            }),
            [53.33333333333334, 75., 106.66666666666666, 25.],
        ),
    ] {
        let mut document = import_sketch_report(&placed_frame(child(mask, rotation, flip, extra)))
            .unwrap()
            .document;
        layout::resolve(&mut document, &fonts).unwrap();
        assert_pinned_frame(&document, [20., 30., 40., 10.], rotation, flip, mask);
        resize_parent(
            &mut document,
            "frame",
            Size {
                width: 200.,
                height: 140.,
            },
            &fonts,
        );
        assert_pinned_frame(&document, expected, rotation, flip, mask);
        layout::resolve(&mut document, &fonts).unwrap();
        assert_pinned_frame(&document, expected, rotation, flip, mask);
    }

    let mut shrunk = import_sketch_report(&placed_frame(child(27, 30., [false, false], json!({}))))
        .unwrap()
        .document;
    layout::resolve(&mut shrunk, &fonts).unwrap();
    resize_parent(
        &mut shrunk,
        "frame",
        Size {
            width: 50.,
            height: 40.,
        },
        &fonts,
    );
    assert_pinned_frame(&shrunk, [20., 30., 20., 5.], 30., [false, false], 27);

    let mut width_only =
        import_sketch_report(&placed_frame(child(27, 30., [false, false], json!({}))))
            .unwrap()
            .document;
    layout::resolve(&mut width_only, &fonts).unwrap();
    resize_parent(
        &mut width_only,
        "frame",
        Size {
            width: 200.,
            height: 80.,
        },
        &fonts,
    );
    assert_pinned_frame(&width_only, [20., 30., 80., 10.], 30., [false, false], 27);
}

#[test]
fn group_parent_one_edge_pin_keeps_the_start() {
    let fonts = Fonts::new();
    let archive = sketch_archive(
        json!({"app": "com.bohemiancoding.sketch3", "appVersion": "69.2", "version": 134}),
        json!({
            "_class": "group", "do_objectID": "group", "name": "Group", "groupBehavior": 0,
            "groupLayout": {"_class": "MSImmutableFreeformGroupLayout"},
            "frame": {"x": 0, "y": 0, "width": 100, "height": 80},
            "layers": [{
                "_class": "rectangle", "do_objectID": "child", "name": "Child",
                "frame": {"x": 20, "y": 30, "width": 40, "height": 10},
                "resizingConstraint": 27
            }]
        }),
    );
    let mut document = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut document, &fonts).unwrap();
    resize_parent(
        &mut document,
        "group",
        Size {
            width: 200.,
            height: 140.,
        },
        &fonts,
    );
    assert_box(&document, "child", [20., 30., 80., 17.5]);
    assert_eq!(
        export_sketch_layer_fields(&document, "child").unwrap()["resizingConstraint"],
        27
    );
}

#[test]
fn freeform_sketch_symbols_with_resizes_content_false_text_rc63_and_nested_instances_reflow() {
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap();
    let meta = json!({"app": "com.bohemiancoding.sketch3", "appVersion": "54.1", "version": 118});
    let archive = sketch_archive(
        meta,
        json!({
            "_class": "group", "do_objectID": "root", "name": "Root",
            "frame": {"x": 0, "y": 0, "width": 800, "height": 400},
            "layers": [{
                "_class": "symbolMaster", "do_objectID": "icon-master", "name": "Icon",
                "frame": {"x": 0, "y": 0, "width": 20, "height": 20}, "symbolID": "sym-icon",
                "resizesContent": false,
                "layers": [{
                    "_class": "rectangle", "do_objectID": "icon-rect", "name": "IconRect",
                    "frame": {"x": 0, "y": 0, "width": 20, "height": 20},
                    "resizingConstraint": 63
                }]
            }, {
                "_class": "symbolMaster", "do_objectID": "card-master", "name": "Card",
                "frame": {"x": 100, "y": 0, "width": 100, "height": 100}, "symbolID": "sym-card",
                "groupLayout": {"_class": "MSImmutableFreeformGroupLayout"},
                "resizesContent": false,
                "layers": [{
                    "_class": "rectangle", "do_objectID": "bg", "name": "Bg",
                    "frame": {"x": 0, "y": 0, "width": 100, "height": 100},
                    "resizingConstraint": 63
                }, {
                    "_class": "rectangle", "do_objectID": "pin", "name": "Pin",
                    "frame": {"x": 10, "y": 10, "width": 20, "height": 20},
                    "resizingConstraint": 9
                }, {
                    "_class": "text", "do_objectID": "label", "name": "Label",
                    "frame": {"x": 10, "y": 40, "width": 80, "height": 20},
                    "resizingConstraint": 27,
                    "textBehaviour": 2,
                    "attributedString": {"_class": "attributedString", "string": "Card", "attributes": []}
                }, {
                    "_class": "symbolInstance", "do_objectID": "close", "name": "Close",
                    "frame": {"x": 70, "y": 10, "width": 20, "height": 20},
                    "symbolID": "sym-icon", "scale": 1, "resizingConstraint": 12
                }]
            }, {
                "_class": "symbolInstance", "do_objectID": "card-inst", "name": "CardInst",
                "frame": {"x": 300, "y": 20, "width": 150, "height": 80},
                "symbolID": "sym-card", "scale": 1, "resizingConstraint": 63
            }]
        }),
    );
    let authored = import_sketch_report(&archive).unwrap().document;
    assert_eq!(authored.nodes["card-inst"].kind, "frame");
    assert!(
        authored.nodes["bg"].constraints.is_none(),
        "master default rc=63 stays untouched"
    );
    let mut resolved = authored.clone();
    components::resolve(&mut resolved).unwrap();
    layout::resolve(&mut resolved, &fonts).unwrap();
    assert_box(&resolved, "card-inst", [300., 20., 150., 80.]);
    let kids = &resolved.nodes["card-inst"].children;
    assert_box(&resolved, &kids[0], [0., 0., 150., 80.]);
    assert_box(&resolved, &kids[1], [10., 10., 20., 20.]);
    assert_box(&resolved, &kids[2], [10., 40., 120., 16.]);
    assert_box(&resolved, &kids[3], [120., 10., 20., 20.]);
    // Master stays at authored 100x100 geometry.
    assert_box(&resolved, "bg", [0., 0., 100., 100.]);
    assert_eq!(
        export_sketch_layer_fields(&authored, "bg").unwrap()["resizingConstraint"],
        63
    );
}

#[test]
fn real_wireframe_kit_button_and_modal_symbol_instances_reflow_to_placed_boxes() {
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap();
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let fixture = project.join(
        "testing/fixtures/sketch-public-20261105/Simple-Sketch-Wireframe-Kit/wireframe_kit_chevalier.sketch",
    );
    let mut resolved = import_sketch_report(&std::fs::read(fixture).unwrap())
        .unwrap()
        .document;
    components::resolve(&mut resolved).unwrap();
    layout::resolve(&mut resolved, &fonts).unwrap();

    let button_board = resolved
        .nodes
        .values()
        .find(|n| n.kind == "frame" && n.name == "Button")
        .expect("Button artboard");
    let primary_btn_id = button_board
        .children
        .iter()
        .find(|id| resolved.nodes[*id].name == "Button/Primary")
        .expect("Button/Primary instance")
        .clone();
    assert_box(&resolved, &primary_btn_id, [20., 20., 120., 30.]);
    let btn_bg = resolved.nodes[&primary_btn_id].children[0].clone();
    assert_box(&resolved, &btn_bg, [0., 0., 120., 30.]);

    let icon_btn_id = button_board
        .children
        .iter()
        .find(|id| resolved.nodes[*id].name == "Button/Primary-Icon")
        .expect("Button/Primary-Icon instance")
        .clone();
    assert_box(&resolved, &icon_btn_id, [160., 20., 30., 30.]);
    let icon_bg = resolved.nodes[&icon_btn_id].children[0].clone();
    assert_box(&resolved, &icon_bg, [0., 0., 30., 30.]);

    let modal_board = resolved
        .nodes
        .values()
        .find(|n| n.kind == "frame" && n.name == " Modal")
        .expect("Modal artboard");
    let modal_inst_id = modal_board.children[0].clone();
    assert_box(&resolved, &modal_inst_id, [21., 20., 389., 230.]);
    let modal_kids = resolved.nodes[&modal_inst_id].children.clone();
    assert_box(&resolved, &modal_kids[0], [0., 0., 389., 230.]);
    assert_box(&resolved, &modal_kids[1], [0., 0., 389., 40.]);
    assert_box(&resolved, &modal_kids[3], [351., 8., 24., 24.]);
}

#[test]
fn semantic_ui_resolved_symbol_exports_its_master_and_rebuilds_scaled_children() {
    const INSTANCE: &str = "936C05AD-C494-43F1-A141-2716BBE8186E";
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let fixture = project.join(
        "testing/fixtures/sketch-public-20261105/semantic-ui-kit-for-sketch/semantic-ui-kit.sketch",
    );
    let mut doc = import_sketch_report(&std::fs::read(fixture).unwrap())
        .unwrap()
        .document;
    components::resolve(&mut doc).unwrap();
    let child = &doc.nodes[&doc.nodes[INSTANCE].children[0]];
    let transform = child.transform;
    let source = child.instance_origin.as_ref().unwrap().source.clone();
    assert!((transform.0[3] - 0.9732620320855617).abs() < 1e-9);
    let exported = export_sketch(&doc).expect("export the resolved native symbol");
    let files = read_zip_public(&exported).unwrap();
    let instance = files
        .iter()
        .filter(|(name, _)| name.starts_with("pages/"))
        .find_map(|(_, bytes)| {
            let page: Value = serde_json::from_slice(bytes).unwrap();
            find_source_layer(&page, INSTANCE).cloned()
        })
        .unwrap();
    assert_eq!(instance["_class"], "symbolInstance");
    assert!(instance["symbolID"].is_string());
    assert!(instance.get("layers").is_none());
    let mut reopened = import_sketch_report(&exported).unwrap().document;
    components::resolve(&mut reopened).unwrap();
    let regenerated = &reopened.nodes[&reopened.nodes[INSTANCE].children[0]];
    assert_eq!(regenerated.instance_origin.as_ref().unwrap().source, source);
    assert_eq!(regenerated.transform, transform);

    doc.nodes.get_mut(&source).unwrap().transform.0[2] += 0.25;
    let error =
        export_sketch(&doc).expect_err("an authored shear still needs a lossless representation");
    assert!(error.to_string().contains(&source), "{error}");
}

#[test]
fn page_island_without_design_system_solves_injected_sketch_pin_receipts() {
    let fonts = Fonts::new();
    for (mask, expected) in [
        (27, [20., 30., 80., 17.5]),
        (11, [20., 30., 80., 10.]),
        (54, [80., 82.5, 80., 17.5]),
    ] {
        let mut doc = import_sketch_report(&legacy_frame(mask)).unwrap().document;
        layout::resolve(&mut doc, &fonts).unwrap();
        let receipt = doc
            .design_system
            .as_ref()
            .and_then(|s| s.sketch_containers.get("nodeMetadata"))
            .and_then(|m| m.pointer("/child/bindings/sketchLegacyConstraints"))
            .and_then(Value::as_str)
            .unwrap()
            .to_owned();
        // Simulate picking.ts::layoutPageIsland where designSystem is omitted
        // and node-local Sketch layout receipts are copied onto the subset node.
        doc.design_system = None;
        doc.nodes
            .get_mut("child")
            .unwrap()
            .bindings
            .insert("sketchLegacyConstraints".into(), receipt);
        doc.nodes.get_mut("frame").unwrap().width = 200.;
        doc.nodes.get_mut("frame").unwrap().height = 140.;
        let patches: Value = serde_json::from_str(
            &layout::changes(&serde_json::to_string(&doc).unwrap(), &fonts).unwrap(),
        )
        .unwrap();
        let child_patch = &patches["child"];
        let actual = [
            child_patch["transform"][4].as_f64().unwrap(),
            child_patch["transform"][5].as_f64().unwrap(),
            child_patch["width"].as_f64().unwrap(),
            child_patch["height"].as_f64().unwrap(),
        ];
        for (a, e) in actual.into_iter().zip(expected) {
            assert!(
                (a - e).abs() < 1e-9,
                "mask {mask}: {actual:?} != {expected:?}"
            );
        }
    }
}

#[test]
fn ghent_native_placements_keep_their_name_and_fixed_child_centers() {
    let archive = |app, modern| {
        let mut first = json!({"_class":"rectangle","do_objectID":"panel","name":"Panel",
            "frame":{"x":16,"y":22,"width":208,"height":190},"resizingConstraint":63});
        if modern {
            for field in [
                "horizontalSizing",
                "verticalSizing",
                "horizontalPins",
                "verticalPins",
            ] {
                first[field] = json!(0);
            }
        }
        let mut second = first.clone();
        second["do_objectID"] = json!("chip");
        second["name"] = json!("Chip");
        second["frame"] = json!({"x":40,"y":54,"width":110,"height":65});
        sketch_archive(
            json!({"app":app,"version":197}),
            json!({
            "_class":"group","do_objectID":"space","name":"Space",
            "frame":{"x":0,"y":0,"width":520,"height":490},
            "layers":[
                {"_class":"symbolMaster","name":"Icons/Art","symbolID":"symbol","do_objectID":"main",
                 "frame":{"x":0,"y":0,"width":280,"height":260},"layers":[first,second]},
                {"_class":"symbolInstance","name":"Placed","symbolID":"symbol","do_objectID":"inst",
                 "frame":{"x":330,"y":270,"width":180,"height":220},"overrideValues":[]}
            ]}),
        )
    };
    let fonts = Fonts::new();
    let check = |mut doc: Document| {
        components::resolve(&mut doc).unwrap();
        layout::resolve(&mut doc, &fonts).unwrap();
        let inst = &doc.nodes["inst"];
        assert_eq!(inst.name, "Placed");
        assert_box(&doc, "inst", [330., 270., 180., 220.]);
        assert_eq!(
            doc.nodes[&inst.children[0]].transform.0[..4],
            [1., 0., 0., 1.]
        );
        // Native 238420's detached group, down to the subpixel offset.
        assert_box(&doc, &inst.children[0], [-26.8571428571428, 4., 208., 190.]);
        assert_box(
            &doc,
            &inst.children[1],
            [6.07142857142858, 40.6923076923077, 110., 65.],
        );
        assert_box(&doc, "panel", [16., 22., 208., 190.]);
        doc
    };
    for app in ["com.bohemiancoding.sketch3", "com.futureox.design-kernel"] {
        let source = import_sketch_report(&archive(app, true)).unwrap().document;
        assert!(
            source.nodes["panel"].constraints.is_none(),
            "master remains editable"
        );
        let resolved = check(source);
        let exported = export_sketch(&resolved).unwrap();
        let reopened = import_sketch_report(&exported).unwrap().document;
        check(reopened);
    }
    let mut unpinned = import_sketch_report(&archive("com.bohemiancoding.sketch3", false))
        .unwrap()
        .document;
    components::resolve(&mut unpinned).unwrap();
    layout::resolve(&mut unpinned, &fonts).unwrap();
    let child = &unpinned.nodes["inst"].children[0];
    assert_box(
        &unpinned,
        child,
        [
            16. * 180. / 280.,
            22. * 220. / 260.,
            208. * 180. / 280.,
            190. * 220. / 260.,
        ],
    );
}

fn nested_relative_symbols() -> Value {
    let corners = |radius| {
        json!({"_class":"style","corners":{"_class":"MSImmutableStyleCorners",
        "radii":[radius],"style":0,"prefersConcentric":true}})
    };
    json!({
        "_class":"group","do_objectID":"root","name":"Root",
        "frame":{"x":0,"y":0,"width":184,"height":200},
        "layers":[
            {"_class":"symbolMaster","do_objectID":"badge","name":"Badge","symbolID":"badge-key",
                "frame":{"x":0,"y":0,"width":32,"height":32},"style":corners(8), "layers":[
                {"_class":"rectangle","do_objectID":"face","name":"Face",
                 "horizontalPins":0,"verticalPins":0,"horizontalSizing":3,"verticalSizing":3,
                 "frame":{"x":2,"y":2,"width":28,"height":28},"style":corners(6)}]},
            {"_class":"symbolMaster","do_objectID":"outer","name":"Outer","symbolID":"outer-key",
                "frame":{"x":0,"y":96,"width":64,"height":64},"style":corners(20),"layers":[
                {"_class":"symbolInstance","do_objectID":"inside","name":"Inside","symbolID":"badge-key",
                 "horizontalPins":0,"verticalPins":0,"horizontalSizing":3,"verticalSizing":3,
                 "frame":{"x":4,"y":4,"width":44,"height":48},"style":corners(16)}]},
            {"_class":"group","do_objectID":"panel","name":"Panel","groupBehavior":1,
                "frame":{"x":80,"y":96,"width":104,"height":104},"style":corners(30),"layers":[
                {"_class":"symbolInstance","do_objectID":"instance","name":"Tile","symbolID":"outer-key",
                 "frame":{"x":5,"y":10,"width":88,"height":76},"style":corners(25)}]}
        ]
    })
}

#[test]
fn two_relative_symbol_placements_reflow_auto_corners_without_affine_scaling() {
    let layers = nested_relative_symbols();
    let source = sketch_archive(
        json!({"version":197,"app":"com.bohemiancoding.sketch3"}),
        layers,
    );
    let mut doc = import_sketch_report(&source).unwrap().document;
    let fonts = Fonts::new();
    for _ in 0..2 {
        components::resolve(&mut doc).unwrap();
        layout::resolve(&mut doc, &fonts).unwrap();
        // Values from the 238420 SVG of this frame. Each placement keeps
        // a rigid transform, and the innermost radius depends on both.
        let inside = &doc.nodes["instance"].children[0];
        let leaf = &doc.nodes[inside].children[0];
        assert_box(&doc, "instance", [5., 10., 88., 76.]);
        assert_box(&doc, inside, [5.5, 4.75, 60.5, 57.]);
        assert_box(&doc, leaf, [3.78125, 3.5625, 52.9375, 49.875]);
        assert_eq!(doc.nodes[leaf].transform.0[..4], [1., 0., 0., 1.]);
        assert_eq!(doc.nodes[inside].radii, [20.25; 4]);
        assert_eq!(doc.nodes[leaf].radii, [16.6875; 4]);
        doc = import_sketch_report(&export_sketch(&doc).unwrap())
            .unwrap()
            .document;
    }
    doc.nodes.get_mut("inside").unwrap().transform.0[2] = 0.2;
    assert!(
        export_sketch(&doc)
            .unwrap_err()
            .to_string()
            .contains("sheared")
    );
}

#[test]
fn only_an_explicit_modern_style_scale_changes_the_manual_symbol_radius() {
    let mut layers = nested_relative_symbols();
    layers["layers"][0]["style"]["corners"]["prefersConcentric"] = json!(false);
    layers["layers"][1]["layers"][0]
        .as_object_mut()
        .unwrap()
        .remove("style");
    let archive = |version, layers| {
        sketch_archive(
            json!({"version":version,"app":"com.bohemiancoding.sketch3"}),
            layers,
        )
    };
    let fonts = Fonts::new();
    for (factor, radius) in [(None, 8.), (Some(1.5), 12.)] {
        if let Some(scale) = factor {
            layers["layers"][1]["layers"][0]["scale"] = json!(scale);
        }
        let mut doc = import_sketch_report(&archive(197, layers.clone()))
            .unwrap()
            .document;
        for _ in 0..2 {
            components::resolve(&mut doc).unwrap();
            layout::resolve(&mut doc, &fonts).unwrap();
            let inside = &doc.nodes["instance"].children[0];
            let leaf = &doc.nodes[inside].children[0];
            assert_box(&doc, inside, [5.5, 4.75, 60.5, 57.]);
            assert_box(&doc, leaf, [3.78125, 3.5625, 52.9375, 49.875]);
            assert_eq!(doc.nodes["badge"].radii, [8.; 4]);
            assert_eq!(doc.nodes[inside].radii, [radius; 4]);
            assert_eq!(doc.nodes[leaf].radii, [radius - 3.5625; 4]);
            let stored = export_sketch(&doc).unwrap();
            doc = import_sketch_report(&stored).unwrap().document;
        }
    }
    let old = import_sketch_report(&archive(168, layers.clone()))
        .unwrap()
        .document;
    assert_eq!(old.nodes["inside"].kind, "group");
    layers["layers"][0]["layers"][0]["style"]["corners"]["prefersConcentric"] = json!(false);
    let manual = import_sketch_report(&archive(197, layers))
        .unwrap()
        .document;
    assert_eq!(manual.nodes["inside"].kind, "group");
}

fn find_descendant_by_name(doc: &Document, id: &str, name: &str) -> Option<String> {
    let node = doc.nodes.get(id)?;
    if node.name == name {
        return Some(id.to_owned());
    }
    node.children
        .iter()
        .find_map(|child| find_descendant_by_name(doc, child, name))
}

#[test]
fn resized_unpinned_sketch_symbol_keeps_text_metrics_and_reflows_inside_frame() {
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap();
    let text_style = json!({
        "_class": "style",
        "textStyle": {
            "_class": "textStyle",
            "encodedAttributes": {
                "MSAttributedStringFontAttribute": {
                    "_class": "fontDescriptor",
                    "attributes": {"name": "SFUIText-Regular", "size": 16}
                },
                "paragraphStyle": {
                    "_class": "paragraphStyle",
                    "minimumLineHeight": 24,
                    "maximumLineHeight": 24
                }
            }
        }
    });
    let body = "This is dummy copy. It is not meant to be read. It has been placed here solely to demonstrate the look and feel of finished, typeset text. Only for show.";
    let text_layer = json!({
        "_class": "text", "do_objectID": "body-text", "name": "Body Text",
        "frame": {"x": 14, "y": 15, "width": 270, "height": 24},
        "textBehaviour": 1, "style": text_style,
        "attributedString": {
            "_class": "attributedString", "string": "Body",
            "attributes": [{
                "_class": "stringAttribute", "location": 0, "length": 4,
                "attributes": {
                    "MSAttributedStringFontAttribute": {
                        "_class": "fontDescriptor",
                        "attributes": {"name": "SFUIText-Regular", "size": 16}
                    },
                    "paragraphStyle": {
                        "_class": "paragraphStyle",
                        "minimumLineHeight": 24,
                        "maximumLineHeight": 24
                    }
                }
            }]
        }
    });
    let body_bg = json!({
        "_class": "shapeGroup", "do_objectID": "body-bg", "name": "Body BG",
        "frame": {"x": 0, "y": 0, "width": 298, "height": 59},
        "layers": [{
            "_class": "rectangle", "do_objectID": "body-bg-path", "name": "Path",
            "frame": {"x": 0, "y": 0, "width": 298, "height": 59}
        }]
    });
    let body_group = json!({
        "_class": "group", "do_objectID": "body-group", "name": "Body Group",
        "frame": {"x": 1, "y": 61, "width": 298, "height": 59},
        "layers": [body_bg, text_layer]
    });
    let modal_bg = json!({
        "_class": "shapeGroup", "do_objectID": "modal-bg", "name": "Modal BG",
        "frame": {"x": 0, "y": 0, "width": 300, "height": 189},
        "layers": [{
            "_class": "rectangle", "do_objectID": "modal-bg-path", "name": "Path",
            "frame": {"x": 0, "y": 0, "width": 300, "height": 189}
        }]
    });
    let master = json!({
        "_class": "symbolMaster", "do_objectID": "modal-master", "name": "Modal",
        "symbolID": "sym-modal", "groupLayout": {"_class": "MSImmutableFreeformGroupLayout"},
        "frame": {"x": 0, "y": 0, "width": 300, "height": 189},
        "layers": [modal_bg, body_group]
    });
    let instance = json!({
        "_class": "symbolInstance", "do_objectID": "modal-instance",
        "name": "Modal Regular", "symbolID": "sym-modal",
        "frame": {"x": 20, "y": 20, "width": 300, "height": 620},
        "overrides": {"0": {"body-text": body}}
    });
    let archive = sketch_archive(
        json!({"app": "com.bohemiancoding.sketch3", "appVersion": "43.2", "version": 88}),
        json!({
            "_class": "artboard", "do_objectID": "page-content", "name": "Content",
            "frame": {"x": 0, "y": 0, "width": 500, "height": 700},
            "layers": [master, instance]
        }),
    );
    let mut doc = import_sketch_report(&archive).unwrap().document;
    components::resolve(&mut doc).unwrap();
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_box(&doc, "modal-instance", [20., 20., 300., 620.]);

    let bg = doc.nodes["modal-instance"].children[0].clone();
    assert_box(&doc, &bg, [0., 0., 300., 620.]);
    let group = doc.nodes["modal-instance"].children[1].clone();
    let text = find_descendant_by_name(&doc, &group, "Body Text").expect("materialized body text");
    let node = &doc.nodes[&text];
    assert_eq!(node.kind, "text");
    assert_eq!(
        node.text, body,
        "legacy instance override reaches the text layer"
    );
    assert_eq!(node.font_size, 16., "Sketch resizing keeps the font size");
    assert_eq!(
        node.transform.0[..4],
        [1., 0., 0., 1.],
        "no anisotropic glyph transform"
    );
    assert_eq!(doc.nodes[&group].transform.0[..4], [1., 0., 0., 1.]);
    assert_eq!(node.width, 270.);
    assert!(
        node.height > 24. && (node.height / 24.).fract().abs() < 1e-6,
        "text reflows at the font's line height, not the instance scale: {}",
        node.height
    );
    let bottom = doc.nodes[&group].transform.0[5] + node.transform.0[5] + node.height;
    assert!(
        bottom <= 620.,
        "body text stays inside the resized modal: bottom {bottom}"
    );
}

#[test]
fn resized_unpinned_smart_layout_symbol_instance_keeps_its_placement_size() {
    let archive = sketch_archive(
        json!({"app": "com.bohemiancoding.sketch3", "appVersion": "69.2", "version": 134}),
        json!({
            "_class": "group", "do_objectID": "page-content", "name": "Content",
            "frame": {"x": 0, "y": 0, "width": 500, "height": 300},
            "layers": [
                {
                    "_class": "symbolMaster", "do_objectID": "regular-master",
                    "name": "Buttons/Combo/Regular", "symbolID": "sym-regular",
                    "frame": {"x": 0, "y": 0, "width": 100, "height": 40},
                    "groupLayout": {
                        "_class": "MSImmutableInferredGroupLayout", "axis": 0,
                        "layoutAnchor": 1, "minSize": 0, "maxSize": 0
                    },
                    "layers": [
                        {
                            "_class": "rectangle", "do_objectID": "price", "name": "Price",
                            "frame": {"x": 0, "y": 0, "width": 40, "height": 40},
                            "resizingConstraint": 63
                        },
                        {
                            "_class": "rectangle", "do_objectID": "cart", "name": "Cart",
                            "frame": {"x": 40, "y": 0, "width": 60, "height": 40},
                            "resizingConstraint": 63
                        }
                    ]
                },
                {
                    "_class": "symbolInstance", "do_objectID": "regular-instance",
                    "name": "Button", "symbolID": "sym-regular",
                    "frame": {"x": 20, "y": 10, "width": 140, "height": 40},
                    "scale": 1, "resizingConstraint": 63
                }
            ]
        }),
    );
    let mut doc = import_sketch_report(&archive).unwrap().document;
    components::resolve(&mut doc).unwrap();
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    assert_box(&doc, "regular-instance", [20., 10., 140., 40.]);
    let children = &doc.nodes["regular-instance"].children;
    assert_box(&doc, &children[0], [0., 0., 56., 40.]);
    assert_box(&doc, &children[1], [56., 0., 84., 40.]);
}

#[test]
fn bootstrap5_example_card_instance_propagates_placement_and_nested_constraints() {
    const CARD_INSTANCE: &str = "3A7F4362-BAAD-4045-BDFA-56DA5497BCB9";
    const TITLE_SOURCE: &str = "F124A28E-4817-439F-B3E7-7A0992B67E49";
    const BODY_SOURCE: &str = "542C2104-C368-409D-A361-F281A1D72A58";
    const BUTTON_SOURCE: &str = "A0F406D8-196C-416D-85B5-FFD4E3E81B92";
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let fixture = project.join(
        "testing/fixtures/sketch-public-20261105/free-sketch-bootstrap-ui-kit/free-sketch-bootstrap5-ui-kit.sketch",
    );
    let mut doc = import_sketch_report(&std::fs::read(fixture).unwrap())
        .unwrap()
        .document;
    components::resolve(&mut doc).unwrap();
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf"
        ))
        .unwrap();
    layout::resolve(&mut doc, &fonts).unwrap();

    let card = doc.nodes.get(CARD_INSTANCE).expect("Example card instance");
    assert!(
        (card.width - 380.).abs() < 1e-6,
        "card width {}",
        card.width
    );
    assert!(
        (card.height - 383.).abs() < 1e-6,
        "card height {}",
        card.height
    );

    let group_id = card
        .children
        .iter()
        .find(|id| doc.nodes[*id].name == "card")
        .expect("card content group");
    let group = &doc.nodes[group_id];
    assert!(
        (group.width - 380.).abs() < 1e-6,
        "group width {}",
        group.width
    );
    assert!(
        (group.height - 383.).abs() < 1e-6,
        "group height {}",
        group.height
    );

    let box_for = |source: &str| {
        let id = group
            .children
            .iter()
            .find(|id| {
                doc.nodes[*id]
                    .instance_origin
                    .as_ref()
                    .is_some_and(|origin| origin.source == source)
            })
            .unwrap_or_else(|| panic!("missing nested instance {source}"));
        let node = &doc.nodes[id];
        [
            node.transform.0[4],
            node.transform.0[5],
            node.width,
            node.height,
        ]
    };
    let title = box_for(TITLE_SOURCE);
    let body = box_for(BODY_SOURCE);
    let button = box_for(BUTTON_SOURCE);
    for (label, b) in [("title", title), ("body", body), ("button", button)] {
        assert!(b[2] > 1. && b[3] > 1., "{label} collapsed: {b:?}");
        assert!(
            b[0] >= -1e-6 && b[0] + b[2] <= 380. + 1e-5,
            "{label} outside card width: {b:?}"
        );
        assert!(
            b[1] >= -1e-6 && b[1] + b[3] <= 383. + 1e-5,
            "{label} outside card height: {b:?}"
        );
    }
    assert!(
        title[1] + title[3] <= body[1] + 1e-5,
        "title {title:?} overlaps body {body:?}"
    );
    assert!(
        body[1] + body[3] <= button[1] + 1e-5,
        "body {body:?} overlaps button {button:?}"
    );
}

#[test]
fn resized_native_constrained_symbol_scales_nested_fill_and_shadow_groups() {
    let shape_group = |id: &str, name: &str, path: &str| {
        json!({
            "_class": "shapeGroup", "do_objectID": id, "name": name,
            "frame": {"x": 0, "y": 0, "width": 127, "height": 48},
            "resizingConstraint": 18,
            "layers": [{
                "_class": "rectangle", "do_objectID": path, "name": "Path",
                "frame": {"x": 0, "y": 0, "width": 127, "height": 48}
            }]
        })
    };
    let master = json!({
        "_class": "symbolMaster", "do_objectID": "button-master",
        "name": "Buttons/base-rounded", "symbolID": "sym-button",
        "frame": {"x": 0, "y": 0, "width": 127, "height": 48},
        "groupLayout": {"_class": "MSImmutableFreeformGroupLayout"},
        "layers": [
            shape_group("fill", "Fill", "fill-path"),
            shape_group("shadow", "Shadow", "shadow-path")
        ]
    });
    let instance = |id: &str, x: f64, width: f64| {
        json!({
            "_class": "symbolInstance", "do_objectID": id, "name": id,
            "symbolID": "sym-button", "scale": 1,
            "frame": {"x": x, "y": 20, "width": width, "height": 48},
            "resizingConstraint": 63
        })
    };
    let archive = sketch_archive(
        json!({"app": "com.bohemiancoding.sketch3", "appVersion": "69.2", "version": 134}),
        json!({
            "_class": "group", "do_objectID": "root", "name": "Root",
            "frame": {"x": 0, "y": 0, "width": 500, "height": 200},
            "layers": [master, instance("simple", 20., 84.), instance("wide", 140., 155.)]
        }),
    );
    let mut doc = import_sketch_report(&archive).unwrap().document;
    components::resolve(&mut doc).unwrap();
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    for (id, x, width) in [("simple", 20., 84.), ("wide", 140., 155.)] {
        assert_box(&doc, id, [x, 20., width, 48.]);
        let fill = doc.nodes[id]
            .children
            .iter()
            .find(|child| doc.nodes[*child].name == "Fill")
            .unwrap();
        assert_box(&doc, fill, [0., 0., width, 48.]);
        let fill_path = &doc.nodes[fill].children[0];
        assert_box(&doc, fill_path, [0., 0., width, 48.]);
        let shadow = doc.nodes[id]
            .children
            .iter()
            .find(|child| doc.nodes[*child].name == "Shadow")
            .unwrap();
        assert_box(&doc, shadow, [0., 0., width, 48.]);
        let shadow_path = &doc.nodes[shadow].children[0];
        assert_box(&doc, shadow_path, [0., 0., width, 48.]);
    }
}

#[test]
fn exported_materialized_child_geometry_survives_sketch_reopen() {
    let master = json!({
        "_class": "symbolMaster", "do_objectID": "person-master", "name": "Person",
        "symbolID": "sym-person",
        "groupLayout": {"_class": "MSImmutableFreeformGroupLayout"},
        "frame": {"x": 0, "y": 0, "width": 818, "height": 733},
        "layers": [{
            "_class": "rectangle", "do_objectID": "body", "name": "BODY",
            "frame": {"x": 0, "y": 0, "width": 818, "height": 733},
            "resizingConstraint": 63
        }]
    });
    let exported_child = json!({
        "_class": "rectangle", "do_objectID": "serialized-body", "name": "BODY",
        "frame": {"x": 12, "y": 18, "width": 368.68, "height": 330.40},
        "resizingConstraint": 63
    });
    let instance = json!({
        "_class": "symbolInstance", "do_objectID": "person-instance", "name": "Person",
        "symbolID": "sym-person", "scale": 1,
        "frame": {"x": 40, "y": 50, "width": 512, "height": 691},
        "resizingConstraint": 63,
        "layers": [exported_child]
    });
    let source = sketch_archive(
        json!({"app": "com.bohemiancoding.sketch3", "appVersion": "69.2", "version": 134}),
        json!({
            "_class": "group", "do_objectID": "root", "name": "Root",
            "frame": {"x": 0, "y": 0, "width": 700, "height": 800},
            "layers": [master, instance]
        }),
    );
    let doc = import_sketch_report(&source).unwrap().document;
    let exported = export_sketch(&doc).unwrap();
    let files = read_zip_public(&exported).unwrap();
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let wire_instance = page
        .get("layers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .flat_map(|layer| {
            std::iter::once(layer).chain(
                layer
                    .get("layers")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten(),
            )
        })
        .find(|layer| {
            layer
                .pointer("/userInfo/com.futureox.design-kernel/originalId")
                .and_then(Value::as_str)
                == Some("person-instance")
        })
        .expect("exported person instance");
    assert_eq!(wire_instance["_class"], "symbolInstance");
    assert!(
        wire_instance.get("layers").is_none(),
        "materialized child layers must not be serialized inside symbolInstance"
    );
    let mut reopened = import_sketch_report(&exported).unwrap().document;
    components::resolve(&mut reopened).unwrap();
    assert_box(&reopened, "person-instance", [40., 50., 512., 691.]);
    let body = reopened.nodes["person-instance"]
        .children
        .iter()
        .find(|id| reopened.nodes[*id].name == "BODY")
        .expect("BODY child");
    assert_box(&reopened, body, [12., 18., 368.68, 330.40]);
}

#[test]
fn prototyping_swaps_fig_card_instances_survive_sketch_export_roundtrip() {
    let source = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping_swaps_and_instances.fig"
    ));
    let mut doc = futureox_design_kernel::fig::import_fig_native(source).unwrap();
    components::resolve(&mut doc).unwrap();
    let exported = export_sketch(&doc).unwrap();
    let files = read_zip_public(&exported).unwrap();
    for (_, bytes) in files.iter().filter(|(name, _)| name.starts_with("pages/")) {
        let page: Value = serde_json::from_slice(bytes).unwrap();
        let mut stack = vec![page];
        while let Some(value) = stack.pop() {
            if value.get("_class").and_then(Value::as_str) == Some("symbolInstance") {
                assert!(
                    value.get("layers").is_none(),
                    "generated children must be omitted from exported symbolInstance"
                );
            }
            if let Some(children) = value.get("layers").and_then(Value::as_array) {
                stack.extend(children.iter().cloned());
            }
        }
    }
    let mut reopened = import_sketch_report(&exported).unwrap().document;
    components::resolve(&mut reopened).unwrap();
    let frame3 = reopened
        .nodes
        .values()
        .find(|node| node.name == "Frame 3")
        .expect("Frame 3");
    let cards: Vec<&String> = frame3
        .children
        .iter()
        .filter(|id| {
            let node = &reopened.nodes[*id];
            node.name == "Card" && node.instance.is_some()
        })
        .collect();
    assert_eq!(cards.len(), 3, "three Card instances in Frame 3");
    for card_id in cards {
        let card = &reopened.nodes[card_id];
        assert_box(
            &reopened,
            card_id,
            [card.transform.0[4], card.transform.0[5], 200., 300.],
        );
        let names: Vec<&str> = card
            .children
            .iter()
            .map(|id| reopened.nodes[id].name.as_str())
            .collect();
        for expected in ["Card", "Item description", "$9.99", "Card image"] {
            assert!(
                names.contains(&expected),
                "Card instance is missing {expected}: {names:?}"
            );
        }
        let title = card
            .children
            .iter()
            .map(|id| &reopened.nodes[id])
            .find(|node| node.name == "Card")
            .unwrap();
        assert_eq!(title.kind, "text");
        assert_eq!(title.text, "Card");
        assert!(title.width > 0. && title.height > 0.);
    }
}

fn nested_symbol_archive(outer_instance_id: &str, nested_layers: Option<Value>) -> Vec<u8> {
    let inner_master = json!({
        "_class": "symbolMaster", "do_objectID": "inner-master", "name": "Inner",
        "symbolID": "sym-inner", "groupLayout": {"_class": "MSImmutableFreeformGroupLayout"},
        "frame": {"x": 0, "y": 0, "width": 20, "height": 20},
        "layers": [{
            "_class": "rectangle", "do_objectID": "inner-bg", "name": "Inner BG",
            "frame": {"x": 0, "y": 0, "width": 20, "height": 20},
            "resizingConstraint": 63
        }]
    });
    let outer_master = json!({
        "_class": "symbolMaster", "do_objectID": "outer-master", "name": "Outer",
        "symbolID": "sym-outer", "groupLayout": {"_class": "MSImmutableFreeformGroupLayout"},
        "frame": {"x": 0, "y": 0, "width": 100, "height": 40},
        "layers": [{
            "_class": "rectangle", "do_objectID": "outer-bg", "name": "Outer BG",
            "frame": {"x": 0, "y": 0, "width": 100, "height": 40},
            "resizingConstraint": 63
        }, {
            "_class": "symbolInstance", "do_objectID": "outer-inner", "name": "Inner",
            "symbolID": "sym-inner", "scale": 1, "resizingConstraint": 63,
            "frame": {"x": 10, "y": 10, "width": 20, "height": 20}
        }]
    });
    let mut instance = json!({
        "_class": "symbolInstance", "do_objectID": outer_instance_id, "name": "Outer Instance",
        "symbolID": "sym-outer", "scale": 1, "resizingConstraint": 63,
        "frame": {"x": 20, "y": 20, "width": 100, "height": 40}
    });
    if let Some(layers) = nested_layers {
        instance["layers"] = layers;
    }
    sketch_archive(
        json!({"app": "com.bohemiancoding.sketch3", "appVersion": "69.2", "version": 134}),
        json!({
            "_class": "group", "do_objectID": "root", "name": "Root",
            "frame": {"x": 0, "y": 0, "width": 300, "height": 200},
            "layers": [inner_master, outer_master, instance]
        }),
    )
}

fn drop_instance_of_receipts(doc: &mut Document) {
    for node in doc.nodes.values_mut() {
        node.bindings.remove("instanceOf");
    }
    if let Some(metadata) = doc
        .design_system
        .as_mut()
        .and_then(|system| system.sketch_containers.get_mut("nodeMetadata"))
        .and_then(Value::as_object_mut)
    {
        for entry in metadata.values_mut() {
            if let Some(bindings) = entry.get_mut("bindings").and_then(Value::as_object_mut) {
                bindings.remove("instanceOf");
            }
        }
    }
}

#[test]
fn resolved_instance_without_native_receipt_exports_no_nested_layers_and_reopens() {
    let mut doc = import_sketch_report(&nested_symbol_archive("outer-instance", None))
        .unwrap()
        .document;
    components::resolve(&mut doc).unwrap();
    assert!(doc.nodes["outer-instance"].children.len() >= 2);
    drop_instance_of_receipts(&mut doc);
    let bytes = export_sketch(&doc).unwrap();
    let fields = export_sketch_layer_fields(&doc, "outer-instance").unwrap();
    assert_eq!(fields["_class"], "symbolInstance");
    assert!(
        fields.get("layers").is_none(),
        "materialized children must not be written inside symbolInstance"
    );
    let mut reopened = import_sketch_report(&bytes).unwrap().document;
    components::resolve(&mut reopened).unwrap();
    assert_box(&reopened, "outer-instance", [20., 20., 100., 40.]);
    assert_eq!(reopened.nodes["outer-instance"].children.len(), 2);
    let inner = &reopened.nodes[&reopened.nodes["outer-instance"].children[1]];
    assert_box(&reopened, &inner.id, [10., 10., 20., 20.]);
    assert_eq!(inner.children.len(), 1);
}

#[test]
fn imported_symbol_instance_with_nested_instance_layers_resolves_outermost_only() {
    let nested = json!([{
        "_class": "rectangle", "do_objectID": "a-bg", "name": "BG",
        "frame": {"x": 0, "y": 0, "width": 100, "height": 40},
        "resizingConstraint": 63
    }, {
        "_class": "symbolInstance", "do_objectID": "z-inner", "name": "Nested Inner",
        "symbolID": "sym-inner", "scale": 1, "resizingConstraint": 63,
        "frame": {"x": 10, "y": 10, "width": 20, "height": 20},
        "layers": [{
            "_class": "rectangle", "do_objectID": "z-rect", "name": "Nested Rect",
            "frame": {"x": 0, "y": 0, "width": 20, "height": 20},
            "resizingConstraint": 63
        }]
    }]);
    let mut doc = import_sketch_report(&nested_symbol_archive("a-outer", Some(nested)))
        .unwrap()
        .document;
    components::resolve(&mut doc).unwrap();
    assert_box(&doc, "a-outer", [20., 20., 100., 40.]);
    assert_eq!(doc.nodes["a-outer"].children.len(), 2);
    let nested_instance = &doc.nodes[&doc.nodes["a-outer"].children[1]];
    assert_eq!(nested_instance.children.len(), 1);
}
