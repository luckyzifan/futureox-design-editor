use futureox_design_kernel::{
    Engine,
    font::Fonts,
    interop::{export_sketch, import_sketch_report, read_zip_public},
    layout,
    scene::Document,
};
use serde_json::{Value, json};
use std::{io::Cursor, io::Write, path::Path};

const WRAP_NOTE: &str = "stack-wrap-omitted";
const LINE_GAP_NOTE: &str = "stack-line-gap-omitted";

#[test]
fn issue_5873_hidden_preserve_space_reaches_materialized_instance_stack_children() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38, "id": "d", "name": "Preserve space instance",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["master", "inst"]}],
        "nodes": {
            "master": {
                "id": "master", "kind": "frame", "name": "Master", "width": 120, "height": 20,
                "component": {"variants": {}, "properties": {}},
                "children": ["a", "b", "c"],
                "layout": {"mode": "horizontal", "gap": 0, "padding": [0, 0, 0, 0],
                    "justify": "start", "align": "start", "stackingOrder": "last-on-top"}
            },
            "a": {"id": "a", "kind": "rectangle", "name": "A", "width": 40, "height": 20},
            "b": {"id": "b", "kind": "rectangle", "name": "B", "width": 40, "height": 20, "visible": false},
            "c": {"id": "c", "kind": "rectangle", "name": "C", "width": 40, "height": 20},
            "inst": {
                "id": "inst", "kind": "frame", "name": "Instance", "width": 120, "height": 20,
                "instance": {"componentId": "master", "overrides": {}, "propertyValues": {}},
                "children": []
            }
        },
        "designSystem": {"sketchContainers": {"nodeMetadata": {
            "b": {"bindings": {"sketchModernLayout":
                "{\"flexItem\":{\"_class\":\"MSImmutableFlexItem\",\"alignSelf\":5,\"preserveSpaceWhenHidden\":true}}"}}
        }}}
    }))
    .unwrap();
    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    let children = doc.nodes["inst"].children.clone();
    assert_eq!(children.len(), 3);
    assert_eq!(doc.nodes[&children[0]].transform.0[4], 0.);
    assert_eq!(doc.nodes[&children[1]].transform.0[4], 40.);
    assert_eq!(doc.nodes[&children[2]].transform.0[4], 80.);
    assert!(!doc.nodes[&children[1]].visible);
    assert!(
        doc.nodes[&children[1]]
            .bindings
            .contains_key("sketchModernLayout"),
        "generated instance child must retain its source layout receipt"
    );
}

fn wrapping_stack(gap: f64) -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 29, "id": "d", "name": "Wrapped stack",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["stack"]}],
        "nodes": {
            "stack": {"id": "stack", "kind": "frame", "width": 120, "height": 100,
                "children": ["a", "b", "c"], "sizing": {"height": "hug"},
                "layout": {"mode": "horizontal", "wrap": true, "lineGap": gap,
                    "gap": 0, "padding": [0, 0, 0, 0], "justify": "start", "align": "start"}},
            "a": {"id": "a", "kind": "rectangle", "width": 50, "height": 20},
            "b": {"id": "b", "kind": "rectangle", "width": 50, "height": 20},
            "c": {"id": "c", "kind": "rectangle", "width": 50, "height": 20}
        }
    }))
    .unwrap()
}

fn first_sketch_page(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    let (_, page) = files
        .iter()
        .find(|(name, _)| name.starts_with("pages/"))
        .unwrap();
    serde_json::from_slice(page).unwrap()
}

fn first_sketch_layer(bytes: &[u8]) -> Value {
    first_sketch_page(bytes)["layers"][0].clone()
}

fn with_first_sketch_layer(bytes: &[u8], edit: impl FnOnce(&mut Value)) -> Vec<u8> {
    let mut files = read_zip_public(bytes).unwrap();
    let (_, page) = files
        .iter_mut()
        .find(|(name, _)| name.starts_with("pages/"))
        .unwrap();
    let mut contents: Value = serde_json::from_slice(page).unwrap();
    edit(&mut contents["layers"][0]);
    *page = serde_json::to_vec(&contents).unwrap();
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, contents) in files {
        archive
            .start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        archive.write_all(&contents).unwrap();
    }
    archive.finish().unwrap().into_inner()
}

fn layer_named<'a>(layer: &'a Value, name: &str) -> Option<&'a Value> {
    if layer["name"] == name {
        return Some(layer);
    }
    layer["layers"]
        .as_array()?
        .iter()
        .find_map(|child| layer_named(child, name))
}

fn box_at(doc: &Document, id: &str) -> [f64; 4] {
    let node = &doc.nodes[id];
    [
        node.transform.0[4],
        node.transform.0[5],
        node.width,
        node.height,
    ]
}

#[test]
fn wrap_and_cross_axis_gap_survive_sketch_without_omission_notes() {
    let fonts = Fonts::new();
    for gap in [6., 8., -8.] {
        let mut doc = wrapping_stack(gap);
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_eq!(doc.nodes["c"].transform.0[5], 20. + gap);
        assert_eq!(doc.nodes["stack"].height, 40. + gap);

        let archive = export_sketch(&doc).unwrap();
        let layer = first_sketch_layer(&archive);
        assert_eq!(layer["groupLayout"]["wrappingEnabled"], true);
        assert_eq!(layer["groupLayout"]["crossAxisGutterGap"], gap);
        let notes = layer["userInfo"]["com.futureox.design-kernel"]["lossy"].as_array();
        assert!(!notes.is_some_and(|notes| {
            notes
                .iter()
                .any(|note| note == WRAP_NOTE || note == LINE_GAP_NOTE)
        }));

        let reopened = import_sketch_report(&archive).unwrap();
        assert!(
            !reopened
                .warnings
                .iter()
                .any(|warning| warning.contains(WRAP_NOTE) || warning.contains(LINE_GAP_NOTE))
        );
        let mut doc = reopened.document;
        let stack = doc.nodes["stack"].layout.as_ref().unwrap();
        assert!(stack.wrap);
        assert_eq!(stack.line_gap, gap);
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_eq!(doc.nodes["c"].transform.0[5], 20. + gap);
        assert_eq!(doc.nodes["stack"].height, 40. + gap);
    }
}

#[test]
fn old_omission_notes_are_filtered_only_for_restored_stack_fields() {
    let archive = export_sketch(&wrapping_stack(-8.)).unwrap();
    for restored in [true, false] {
        let archive = with_first_sketch_layer(&archive, |layer| {
            layer["userInfo"]["com.futureox.design-kernel"]["lossy"] =
                json!([WRAP_NOTE, LINE_GAP_NOTE, "stack-align-not-supported"]);
            if !restored {
                let layout = layer["groupLayout"].as_object_mut().unwrap();
                layout.remove("wrappingEnabled");
                layout.remove("crossAxisGutterGap");
            }
        });
        let report = import_sketch_report(&archive).unwrap();
        let warns = |note| {
            report
                .warnings
                .iter()
                .any(|warning| warning == &format!("Sketch: {note}"))
        };
        assert_eq!(warns(WRAP_NOTE), !restored);
        assert_eq!(warns(LINE_GAP_NOTE), !restored);
        assert!(warns("stack-align-not-supported"));
    }
}

#[test]
fn authored_fill_and_hug_resize_after_sketch_reopen() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 29, "id": "d", "name": "Stack sizing",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["stack"]}],
        "nodes": {
            "stack": {"id": "stack", "name": "stack", "kind": "frame", "width": 200, "height": 80,
                "children": ["fill", "hug", "fixed"], "sizing": {"height": "hug"},
                "layout": {"mode": "horizontal", "gap": 10, "lineGap": 6, "padding": [10,10,10,10],
                    "justify": "start", "align": "start", "wrap": true}},
            "fill": {"id": "fill", "name": "fill", "kind": "rectangle", "width": 10, "height": 10,
                "sizing": {"width": "fill", "height": "fill"}},
            "hug": {"id": "hug", "name": "hug", "kind": "frame", "width": 30, "height": 15,
                "children": ["content"], "sizing": {"width": "hug"},
                "layout": {"mode": "horizontal", "gap": 0, "padding": [0,0,0,0]}},
            "content": {"id": "content", "kind": "rectangle", "width": 30, "height": 15},
            "fixed": {"id": "fixed", "name": "fixed", "kind": "rectangle", "width": 25, "height": 18}
        }
    })).unwrap();
    let fonts = Fonts::new();
    layout::resolve(&mut doc, &fonts).unwrap();
    // The authored Hug container keeps its mode even while the same-axis Fill
    // child forces this pass to resolve the cycle against the authored height.
    assert_eq!(
        doc.nodes["stack"].sizing_value().height,
        layout::SizeMode::Hug
    );
    assert_eq!(box_at(&doc, "fill"), [10., 10., 105., 60.]);
    let mut resized = doc.clone();
    resized.nodes.get_mut("stack").unwrap().width = 260.;
    layout::resolve(&mut resized, &fonts).unwrap();
    assert_eq!(box_at(&resized, "fill"), [10., 10., 165., 60.]);

    let archive = export_sketch(&doc).unwrap();
    let layer = first_sketch_layer(&archive);
    for (name, x, y) in [
        ("stack", 0, 1),
        ("fill", 2, 2),
        ("hug", 1, 0),
        ("fixed", 0, 0),
    ] {
        let layer = layer_named(&layer, name).unwrap();
        assert_eq!(layer["horizontalSizing"], x, "{name} horizontal sizing");
        assert_eq!(layer["verticalSizing"], y, "{name} vertical sizing");
    }
    let mut reopened = import_sketch_report(&archive).unwrap().document;
    assert_eq!(
        reopened.nodes["fill"].sizing_value().height,
        layout::SizeMode::Fill
    );
    assert_eq!(
        reopened.nodes["hug"].sizing_value().width,
        layout::SizeMode::Hug
    );
    assert_eq!(
        reopened.nodes["stack"].sizing_value().height,
        layout::SizeMode::Hug
    );
    reopened.nodes.get_mut("stack").unwrap().width = 260.;
    layout::resolve(&mut reopened, &fonts).unwrap();
    for id in ["stack", "fill", "hug", "fixed"] {
        assert_eq!(box_at(&reopened, id), box_at(&resized, id));
    }
    // Re-export keeps the authored Hug code instead of rewriting it to Fixed.
    let reexported = first_sketch_layer(&export_sketch(&reopened).unwrap());
    assert_eq!(reexported["verticalSizing"], 1);
    assert_eq!(
        layer_named(&reexported, "fill").unwrap()["horizontalSizing"],
        2
    );
    assert_eq!(
        layer_named(&reexported, "fill").unwrap()["verticalSizing"],
        2
    );
}

#[test]
fn independent_stack_hug_axis_still_fits_edited_content_after_reopen() {
    let fonts = Fonts::new();
    let mut doc = wrapping_stack(6.);
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(doc.nodes["stack"].height, 46.);
    let archive = export_sketch(&doc).unwrap();
    assert_eq!(first_sketch_layer(&archive)["verticalSizing"], 1);
    let mut reopened = import_sketch_report(&archive).unwrap().document;
    assert_eq!(
        reopened.nodes["stack"].sizing_value().height,
        layout::SizeMode::Hug
    );
    reopened.nodes.get_mut("c").unwrap().height = 24.;
    layout::resolve(&mut reopened, &fonts).unwrap();
    assert_eq!(reopened.nodes["stack"].height, 50.);
}

#[test]
fn imported_sketch_fixture_fill_resizes_and_exports_with_its_existing_code() {
    let project = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let fixture =
        std::fs::read(project.join("testing/fixtures/regression/sketch-text-layout-flow.sketch"))
            .unwrap();
    let mut doc = import_sketch_report(&fixture).unwrap().document;
    let mut engine = Engine::new();
    engine
        .load_font(
            &std::fs::read(project.join("frontend/design-client/public/fonts/NotoSansSC.ttf"))
                .unwrap(),
        )
        .unwrap();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let id = doc
        .nodes
        .values()
        .find(|node| node.name == "stack-32")
        .unwrap()
        .id
        .clone();
    let parent = doc
        .nodes
        .values()
        .find(|node| node.children.contains(&id))
        .unwrap()
        .id
        .clone();
    assert_eq!(doc.nodes[&id].sizing_value().width, layout::SizeMode::Fill);
    assert_eq!(doc.nodes[&parent].width, 240.);
    layout::resolve(&mut doc, &engine.fonts).unwrap();
    assert_eq!(box_at(&doc, &id), [66., 16., 158., 40.]);
    doc.nodes.get_mut(&parent).unwrap().width = 300.;
    layout::resolve(&mut doc, &engine.fonts).unwrap();
    assert_eq!(box_at(&doc, &id), [66., 16., 218., 40.]);
    let archive = export_sketch(&doc).unwrap();
    let page = first_sketch_page(&archive);
    let layer = layer_named(&page, "stack-32").unwrap();
    assert_eq!(layer["horizontalSizing"], 2);
    assert_eq!(layer["frame"]["width"], 218.);

    let mut reopened = import_sketch_report(&archive).unwrap().document;
    layout::resolve(&mut reopened, &engine.fonts).unwrap();
    assert_eq!(
        reopened.nodes[&id].sizing_value().width,
        layout::SizeMode::Fill
    );
    assert_eq!(box_at(&reopened, &id), [66., 16., 218., 40.]);
}

fn frame_with_pins(pins: Option<[&str; 2]>) -> Document {
    let constraints =
        pins.map(|[horizontal, vertical]| json!({"horizontal":horizontal,"vertical":vertical}));
    serde_json::from_value(json!({
        "schemaVersion": 29, "id": "d", "name": "Frame pins",
        "pages": [{"id":"p","name":"Page","background":"#ffffff","children":["frame"]}],
        "nodes": {
            "frame": {"id":"frame","kind":"frame","width":300,"height":200,"children":["child"]},
            "child": {"id":"child","kind":"rectangle","width":40,"height":50,
                "transform":[1,0,0,1,20,30],"constraints":constraints}
        }
    }))
    .unwrap()
}

#[test]
fn authored_sketch_pins_write_modern_fields_and_resize_after_reopen() {
    let fonts = Fonts::new();
    for (pins, horizontal, vertical, legacy, resized) in [
        (None, 0, 0, 63, None),
        (
            Some(["start", "start"]),
            1,
            1,
            9,
            Some([20., 30., 40., 50.]),
        ),
        (Some(["end", "end"]), 4, 4, 36, Some([120., 130., 40., 50.])),
        (
            Some(["stretch", "stretch"]),
            5,
            5,
            18,
            Some([20., 30., 140., 150.]),
        ),
        (Some(["end", "center"]), 4, 0, 60, None),
    ] {
        let mut doc = frame_with_pins(pins);
        layout::resolve(&mut doc, &fonts).unwrap();
        let archive = export_sketch(&doc).unwrap();
        let child = first_sketch_layer(&archive)["layers"][0].clone();
        assert_eq!(child["horizontalPins"], horizontal, "{pins:?}");
        assert_eq!(child["verticalPins"], vertical, "{pins:?}");
        assert_eq!(child["resizingConstraint"], legacy, "{pins:?}");
        let report = import_sketch_report(&archive).unwrap();
        if pins == Some(["end", "center"]) {
            assert!(
                report
                    .warnings
                    .iter()
                    .any(|note| note.contains("constraint-center->scale"))
            );
        }
        let mut doc = report.document;
        if pins.is_none() {
            assert!(doc.nodes["child"].constraints.is_none());
        }
        if let Some(resized) = resized {
            layout::resolve(&mut doc, &fonts).unwrap();
            let parent = doc.nodes.get_mut("frame").unwrap();
            parent.width = 400.;
            parent.height = 300.;
            layout::resolve(&mut doc, &fonts).unwrap();
            assert_eq!(box_at(&doc, "child"), resized, "{pins:?}");
        }
    }
}

#[test]
fn reexport_preserves_legacy_pins_and_the_native_spelling_of_modeled_fields() {
    let fonts = Fonts::new();
    let empty = export_sketch(&frame_with_pins(None)).unwrap();
    let legacy = with_first_sketch_layer(&empty, |layer| {
        layer["layers"][0]["resizingConstraint"] = json!(9);
    });
    let mut doc = import_sketch_report(&legacy).unwrap().document;
    // Resolving establishes reference sizes without editing the authored pins.
    layout::resolve(&mut doc, &fonts).unwrap();
    let child = first_sketch_layer(&export_sketch(&doc).unwrap())["layers"][0].clone();
    assert_eq!(child["resizingConstraint"], 9);
    assert_eq!(child["horizontalPins"], 0);
    assert_eq!(child["verticalPins"], 0);

    let modern = with_first_sketch_layer(&empty, |layer| {
        layer["layers"][0]["__horizontalPins"] = json!(4);
        layer["layers"][0]["__verticalPins"] = json!(6);
    });
    let mut doc = import_sketch_report(&modern).unwrap().document;
    let constraints = doc
        .nodes
        .get_mut("child")
        .unwrap()
        .constraints
        .as_mut()
        .unwrap();
    assert_eq!(constraints.horizontal, layout::Anchor::End);
    constraints.horizontal = layout::Anchor::Stretch;
    let child = first_sketch_layer(&export_sketch(&doc).unwrap())["layers"][0].clone();
    assert_eq!(child["__horizontalPins"], 5);
    assert_eq!(child["__verticalPins"], 6);
    assert_eq!(child["horizontalPins"], 0);
    assert_eq!(child["verticalPins"], 0);
}

#[test]
fn clearing_imported_modeled_pins_clears_the_native_aliases() {
    let empty = export_sketch(&frame_with_pins(None)).unwrap();
    let native = with_first_sketch_layer(&empty, |layer| {
        layer["layers"][0]["__horizontalPins"] = json!(4);
        layer["layers"][0]["__verticalPins"] = json!(1);
    });
    let mut doc = import_sketch_report(&native).unwrap().document;
    doc.nodes.get_mut("child").unwrap().constraints = None;
    let archive = export_sketch(&doc).unwrap();
    let child = first_sketch_layer(&archive)["layers"][0].clone();
    assert_eq!(child["__horizontalPins"], 0);
    assert_eq!(child["__verticalPins"], 0);
    assert_eq!(child["resizingConstraint"], 63);
    let reopened = import_sketch_report(&archive).unwrap().document;
    assert!(reopened.nodes["child"].constraints.is_none());
}

#[test]
fn native_single_axis_pin_leaves_the_other_axis_unpinned() {
    let empty = export_sketch(&frame_with_pins(None)).unwrap();
    let native = with_first_sketch_layer(&empty, |layer| {
        layer["layers"][0]["__horizontalPins"] = json!(4);
    });
    let doc = import_sketch_report(&native).unwrap().document;
    let pins = doc.nodes["child"].constraints.as_ref().unwrap();
    assert_eq!(pins.horizontal, layout::Anchor::End);
    assert_eq!(pins.vertical, layout::Anchor::Scale);
    let child = first_sketch_layer(&export_sketch(&doc).unwrap())["layers"][0].clone();
    assert_eq!(child["__horizontalPins"], 4);
    assert_eq!(child["verticalPins"], 0);
}

fn aligned_stack(align: &str, justify: &str, wrap: bool) -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 29, "id": "d", "name": "Stack alignment",
        "pages": [{"id":"p","name":"Page","background":"#ffffff","children":["stack"]}],
        "nodes": {
            "stack": {"id":"stack","kind":"frame","width":200,"height":80, "children":["a","b"],
                "layout":{"mode":"horizontal","gap":10,"lineGap":6,"padding":[0,0,0,0],
                    "justify":justify,"align":align,"wrap":wrap}},
            "a": {"id":"a","kind":"rectangle","width":40,"height":20},
            "b": {"id":"b","kind":"rectangle","width":30,"height":50}
        }
    }))
    .unwrap()
}

#[test]
fn unwrapped_native_sketch_stretch_preserves_cross_axis_layout_after_reopen() {
    let fonts = Fonts::new();
    let mut doc = aligned_stack("stretch", "start", false);
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(box_at(&doc, "a"), [0., 0., 40., 80.]);
    assert_eq!(box_at(&doc, "b"), [50., 0., 30., 80.]);
    let archive = export_sketch(&doc).unwrap();
    assert_eq!(first_sketch_layer(&archive)["groupLayout"]["alignItems"], 3);
    let report = import_sketch_report(&archive).unwrap();
    assert!(
        !report
            .warnings
            .iter()
            .any(|warning| warning.contains("stack-align-not-supported"))
    );
    let mut doc = report.document;
    doc.nodes.get_mut("a").unwrap().height = 20.;
    doc.nodes.get_mut("b").unwrap().height = 50.;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(box_at(&doc, "a"), [0., 0., 40., 80.]);
    assert_eq!(box_at(&doc, "b"), [50., 0., 30., 80.]);
}

#[test]
fn wrapped_stretch_retains_the_native_fallback_warning_and_wrap_settings() {
    let archive = export_sketch(&aligned_stack("stretch", "start", true)).unwrap();
    let layer = first_sketch_layer(&archive);
    assert_eq!(layer["groupLayout"]["alignItems"], 5);
    assert_eq!(layer["groupLayout"]["wrappingEnabled"], true);
    assert_eq!(layer["groupLayout"]["crossAxisGutterGap"], 6.);
    let report = import_sketch_report(&archive).unwrap();
    assert!(
        report
            .warnings
            .iter()
            .any(|warning| warning.contains("stack-align-not-supported"))
    );
    assert!(
        !report
            .warnings
            .iter()
            .any(|warning| warning.contains(WRAP_NOTE) || warning.contains(LINE_GAP_NOTE))
    );
    let layout = report.document.nodes["stack"].layout.as_ref().unwrap();
    assert_eq!(layout.align, layout::Align::Start);
    assert!(layout.wrap);
    assert_eq!(layout.line_gap, 6.);

    let unsupported = with_first_sketch_layer(&archive, |layer| {
        layer["groupLayout"]["alignItems"] = json!(3);
    });
    let report = import_sketch_report(&unsupported).unwrap();
    let layout = report.document.nodes["stack"].layout.as_ref().unwrap();
    assert_eq!(layout.align, layout::Align::Start);
    assert!(layout.wrap);
}

#[test]
fn sketch_start_center_end_and_distribution_keep_their_geometry() {
    let fonts = Fonts::new();
    for align in ["start", "center", "end"] {
        for justify in [
            "start",
            "center",
            "end",
            "space-between",
            "space-around",
            "space-evenly",
        ] {
            let mut before = aligned_stack(align, justify, false);
            layout::resolve(&mut before, &fonts).unwrap();
            let archive = export_sketch(&before).unwrap();
            let mut after = import_sketch_report(&archive).unwrap().document;
            layout::resolve(&mut after, &fonts).unwrap();
            for child in ["a", "b"] {
                assert_eq!(
                    box_at(&before, child),
                    box_at(&after, child),
                    "{align}/{justify}/{child}"
                );
            }
        }
    }
}

#[test]
fn sketch_overflow_center_and_end_use_signed_overflow_while_figma_safe_clamps() {
    let fonts = Fonts::new();
    let stack = |width: f64, gap: f64, justify: &str, sketch: bool| {
        serde_json::from_value(json!({
            "schemaVersion": 29, "id": "d", "name": "Sketch stack overflow",
            "pages": [{"id":"p","name":"Page","background":"#ffffff","children":["stack"]}],
            "nodes": {
                "stack": {"id":"stack","kind":"frame","width":width,"height":40,"children":["a","b"],
                    "bindings": if sketch { json!({"sketchStack": "true"}) } else { json!({}) },
                    "layout":{"mode":"horizontal","gap":gap,"padding":[0,0,0,0],
                        "justify":justify,"align":"start"}},
                "a": {"id":"a","kind":"rectangle","width":80,"height":10},
                "b": {"id":"b","kind":"rectangle","width":80,"height":10}
            }
        })).unwrap()
    };
    // Plain Figma safe center/end keep leading-edge clamping.
    let mut figma_overflow = stack(100., 0., "center", false);
    layout::resolve(&mut figma_overflow, &fonts).unwrap();
    assert_eq!(box_at(&figma_overflow, "a"), [0., 0., 80., 10.]);
    assert_eq!(box_at(&figma_overflow, "b"), [80., 0., 80., 10.]);
    let mut figma_end = stack(100., 0., "end", false);
    layout::resolve(&mut figma_end, &fonts).unwrap();
    assert_eq!(box_at(&figma_end, "a"), [0., 0., 80., 10.]);
    assert_eq!(box_at(&figma_end, "b"), [80., 0., 80., 10.]);

    // Figma stack round-trips safe clamping through stackAlignment.figmaStack.
    let figma_archive = export_sketch(&figma_overflow).unwrap();
    let figma_layer = first_sketch_layer(&figma_archive);
    assert_eq!(figma_layer["groupLayout"]["justifyContent"], 1);
    assert_eq!(
        figma_layer["userInfo"]["com.futureox.design-kernel"]["stackAlignment"]["figmaStack"],
        json!(true)
    );
    let mut figma_reopened = import_sketch_report(&figma_archive).unwrap().document;
    layout::resolve(&mut figma_reopened, &fonts).unwrap();
    assert_eq!(
        figma_reopened.nodes["stack"]
            .layout
            .as_ref()
            .unwrap()
            .justify,
        layout::Align::Center
    );
    assert_eq!(box_at(&figma_reopened, "a"), [0., 0., 80., 10.]);
    assert_eq!(box_at(&figma_reopened, "b"), [80., 0., 80., 10.]);

    // Native Sketch 2026.4.2 stacks use signed overflow and need no synthetic hint (#4616).
    let mut sketch_overflow = stack(100., 0., "unsafe-center", true);
    layout::resolve(&mut sketch_overflow, &fonts).unwrap();
    assert_eq!(box_at(&sketch_overflow, "a"), [-30., 0., 80., 10.]);
    assert_eq!(box_at(&sketch_overflow, "b"), [50., 0., 80., 10.]);
    let sketch_archive = export_sketch(&sketch_overflow).unwrap();
    let sketch_layer = first_sketch_layer(&sketch_archive);
    assert_eq!(sketch_layer["groupLayout"]["justifyContent"], 1);
    assert!(
        sketch_layer["userInfo"]["com.futureox.design-kernel"]["stackAlignment"].is_null(),
        "native Sketch signed center must not write a synthetic stackAlignment hint"
    );
    let mut sketch_reopened = import_sketch_report(&sketch_archive).unwrap().document;
    layout::resolve(&mut sketch_reopened, &fonts).unwrap();
    assert_eq!(
        sketch_reopened.nodes["stack"]
            .layout
            .as_ref()
            .unwrap()
            .justify,
        layout::Align::UnsafeCenter
    );
    assert_eq!(box_at(&sketch_reopened, "a"), [-30., 0., 80., 10.]);
    assert_eq!(box_at(&sketch_reopened, "b"), [50., 0., 80., 10.]);

    let mut fitting = stack(200., 10., "unsafe-center", true);
    layout::resolve(&mut fitting, &fonts).unwrap();
    assert_eq!(box_at(&fitting, "a"), [15., 0., 80., 10.]);
    assert_eq!(box_at(&fitting, "b"), [105., 0., 80., 10.]);

    // Cross-axis Figma safe center and end clamp oversized items to y=0, while
    // native Sketch stacks center/trail with signed negative overflow (#4616).
    for (align, sketch_y) in [("center", -10.), ("end", -20.)] {
        let mut figma_cross: Document = serde_json::from_value(json!({
            "schemaVersion": 29, "id": "d", "name": "Figma cross overflow",
            "pages": [{"id":"p","name":"Page","background":"#ffffff","children":["stack"]}],
            "nodes": {
                "stack": {"id":"stack","kind":"frame","width":200,"height":40,"children":["a","b"],
                    "layout":{"mode":"horizontal","gap":10,"padding":[0,0,0,0],
                        "justify":"center","align":align}},
                "a": {"id":"a","kind":"rectangle","width":80,"height":60},
                "b": {"id":"b","kind":"rectangle","width":80,"height":60}
            }
        }))
        .unwrap();
        layout::resolve(&mut figma_cross, &fonts).unwrap();
        assert_eq!(
            box_at(&figma_cross, "a"),
            [15., 0., 80., 60.],
            "figma {align}"
        );
        assert_eq!(
            box_at(&figma_cross, "b"),
            [105., 0., 80., 60.],
            "figma {align}"
        );

        let mut sketch_cross: Document = serde_json::from_value(json!({
            "schemaVersion": 29, "id": "d", "name": "Sketch cross overflow",
            "pages": [{"id":"p","name":"Page","background":"#ffffff","children":["stack"]}],
            "nodes": {
                "stack": {"id":"stack","kind":"frame","width":200,"height":40,"children":["a","b"],
                    "bindings":{"sketchStack":"true"},
                    "layout":{"mode":"horizontal","gap":10,"padding":[0,0,0,0],
                        "justify":"unsafe-center","align":if align == "center" { "unsafe-center" } else { "unsafe-end" }}},
                "a": {"id":"a","kind":"rectangle","width":80,"height":60},
                "b": {"id":"b","kind":"rectangle","width":80,"height":60}
            }
        }))
        .unwrap();
        layout::resolve(&mut sketch_cross, &fonts).unwrap();
        assert_eq!(
            box_at(&sketch_cross, "a"),
            [15., sketch_y, 80., 60.],
            "sketch {align}"
        );
        assert_eq!(
            box_at(&sketch_cross, "b"),
            [105., sketch_y, 80., 60.],
            "sketch {align}"
        );
    }
}

#[test]
fn wrapped_sketch_center_and_end_match_sketch_2026_signed_overflow() {
    let fonts = Fonts::new();
    let oversized = |justify: &str| {
        serde_json::from_value(json!({
        "schemaVersion": 29, "id": "d", "name": "Wrapped overflow",
        "pages": [{"id":"p","name":"Page","background":"#ffffff","children":["stack"]}],
        "nodes": {
            "stack": {"id":"stack","kind":"frame","width":100,"height":40,"children":["a"],
                "layout":{"mode":"horizontal","gap":0,"lineGap":0,"padding":[0,0,0,0],"wrap":true,
                    "justify":justify,"align":"center"}},
            "a": {"id":"a","kind":"rectangle","width":160,"height":80}
        }
    })).unwrap()
    };
    for (justify, expected_align, expected_x) in [
        ("center", layout::Align::UnsafeCenter, -30.),
        ("end", layout::Align::UnsafeEnd, -60.),
    ] {
        let doc: Document = oversized(justify);
        let archive = export_sketch(&doc).unwrap();
        let native = with_first_sketch_layer(&archive, |layer| {
            layer["userInfo"]["com.futureox.design-kernel"]
                .as_object_mut()
                .unwrap()
                .remove("stackAlignment");
        });
        let mut reopened = import_sketch_report(&native).unwrap().document;
        let layout = reopened.nodes["stack"].layout.as_ref().unwrap();
        assert!(layout.wrap, "{justify}");
        assert_eq!(layout.justify, expected_align);
        assert_eq!(layout.align, layout::Align::UnsafeCenter);
        layout::resolve(&mut reopened, &fonts).unwrap();
        // alignContent defaults to Start (0), so cross block stays at y=0 while main axis uses signed overflow.
        assert_eq!(
            box_at(&reopened, "a"),
            [expected_x, 0., 160., 80.],
            "{justify}"
        );

        let centered_lines = with_first_sketch_layer(&native, |layer| {
            layer["groupLayout"]["alignContent"] = json!(1);
        });
        let mut centered = import_sketch_report(&centered_lines).unwrap().document;
        layout::resolve(&mut centered, &fonts).unwrap();
        // With alignContent=1 (Center), cross block also centers with signed overflow (y=-20).
        assert_eq!(
            box_at(&centered, "a"),
            [expected_x, -20., 160., 80.],
            "{justify} alignContent=1"
        );
    }
}

#[test]
fn sketch_stack_receipt_restores_figma_alignment_only_while_native_alignment_matches() {
    let fonts = Fonts::new();
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 29, "id": "d", "name": "Figma overflow center",
        "pages": [{"id":"p","name":"Page","background":"#ffffff","children":["stack"]}],
        "nodes": {
            "stack": {"id":"stack","kind":"frame","width":100,"height":40,"children":["a","b"],
                "layout":{"mode":"horizontal","gap":10,"padding":[0,0,0,0],
                    "justify":"center","align":"center"}},
            "a": {"id":"a","kind":"rectangle","width":80,"height":10},
            "b": {"id":"b","kind":"rectangle","width":80,"height":10}
        }
    }))
    .unwrap();
    layout::resolve(&mut doc, &fonts).unwrap();
    // Figma safe center keeps the leading edge while the native Sketch code still matches.
    let original = [box_at(&doc, "a"), box_at(&doc, "b")];
    assert_eq!(original[0], [0., 15., 80., 10.]);
    let archive = export_sketch(&doc).unwrap();
    let layer = first_sketch_layer(&archive);
    assert_eq!(layer["groupLayout"]["justifyContent"], 1);
    assert_eq!(layer["groupLayout"]["alignItems"], 1);
    assert_eq!(
        layer["userInfo"]["com.futureox.design-kernel"]["stackAlignment"]["justify"],
        "center"
    );
    let mut reopened = import_sketch_report(&archive).unwrap();
    assert!(
        !reopened
            .warnings
            .iter()
            .any(|warning| warning.contains("stack-align-not-supported"))
    );
    let layout = reopened.document.nodes["stack"].layout.as_ref().unwrap();
    assert_eq!(layout.justify, layout::Align::Center);
    assert_eq!(layout.align, layout::Align::Center);
    layout::resolve(&mut reopened.document, &fonts).unwrap();
    assert_eq!(
        [
            box_at(&reopened.document, "a"),
            box_at(&reopened.document, "b")
        ],
        original
    );

    // A native Sketch archive without the Futureox receipt uses Sketch 2026.4.2 signed overflow.
    let native = with_first_sketch_layer(&archive, |layer| {
        layer["userInfo"]["com.futureox.design-kernel"]
            .as_object_mut()
            .unwrap()
            .remove("stackAlignment");
    });
    let mut plain = import_sketch_report(&native).unwrap().document;
    assert_eq!(
        plain.nodes["stack"].layout.as_ref().unwrap().justify,
        layout::Align::UnsafeCenter
    );
    layout::resolve(&mut plain, &fonts).unwrap();
    assert_eq!(box_at(&plain, "a"), [-35., 15., 80., 10.]);
    assert_eq!(box_at(&plain, "b"), [55., 15., 80., 10.]);

    // A subsequent edit made directly in Sketch (justifyContent -> 2) overrides the stale receipt.
    let edited = with_first_sketch_layer(&archive, |layer| {
        layer["groupLayout"]["justifyContent"] = json!(2);
    });
    let changed = import_sketch_report(&edited).unwrap().document;
    assert_eq!(
        changed.nodes["stack"].layout.as_ref().unwrap().justify,
        layout::Align::UnsafeEnd
    );

    reopened.document.nodes.get_mut("stack").unwrap().width = 200.;
    layout::resolve(&mut reopened.document, &fonts).unwrap();
    assert_eq!(box_at(&reopened.document, "a"), [15., 15., 80., 10.]);
    assert_eq!(box_at(&reopened.document, "b"), [105., 15., 80., 10.]);
}

fn stacked_containers() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 29, "id": "d", "name": "Stacked containers",
        "pages": [{"id":"p","name":"Page","background":"#ffffff",
            "children":["graphic","master","plain","frame"]}],
        "nodes": {
            "graphic": {"id":"graphic","name":"graphic","kind":"frame","graphic":true,"clip":true,
                "width":200,"height":80,"children":["ga","gb"],
                "layout":{"mode":"horizontal","gap":10,"padding":[0,0,0,0],
                    "stackingOrder":"last-on-top"}},
            "ga": {"id":"ga","kind":"rectangle","width":40,"height":20},
            "gb": {"id":"gb","kind":"rectangle","width":30,"height":50},
            "master": {"id":"master","name":"master","kind":"frame","width":120,"height":60,
                "children":["ma"],"component":{"variants":{},"properties":{}},
                "layout":{"mode":"vertical","gap":8,"padding":[0,0,0,0],
                    "reverseFlow":true}},
            "ma": {"id":"ma","kind":"rectangle","width":40,"height":20},
            "plain": {"id":"plain","name":"plain","kind":"group","width":100,"height":40,
                "children":["pa"],
                "layout":{"mode":"horizontal","gap":4,"padding":[0,0,0,0],
                    "reverseFlow":true}},
            "pa": {"id":"pa","kind":"rectangle","width":40,"height":20},
            "frame": {"id":"frame","name":"frame","kind":"frame","width":140,"height":60,
                "children":["fa"],
                "layout":{"mode":"horizontal","gap":6,"padding":[0,0,0,0],
                    "stackingOrder":"last-on-top"}},
            "fa": {"id":"fa","kind":"rectangle","width":40,"height":20}
        }
    }))
    .unwrap()
}

#[test]
fn stacked_graphic_and_symbol_master_keep_their_group_behavior() {
    let fonts = Fonts::new();
    let doc = stacked_containers();
    let archive = export_sketch(&doc).unwrap();
    let page = first_sketch_page(&archive);
    let graphic = layer_named(&page, "graphic").unwrap();
    assert_eq!(
        graphic["groupBehavior"], 2,
        "a stacked Graphic keeps its graphic-container code (#5843)"
    );
    assert_eq!(graphic["clippingBehavior"], 1);
    let master = layer_named(&page, "master").unwrap();
    assert_eq!(
        master["groupBehavior"], 1,
        "a stacked symbol master keeps Frame semantics (#5843)"
    );
    let plain = layer_named(&page, "plain").unwrap();
    assert_eq!(
        plain["groupBehavior"], 0,
        "a stacked plain group still marks the stack without becoming a frame"
    );
    let frame = layer_named(&page, "frame").unwrap();
    assert_eq!(
        frame["groupBehavior"], 1,
        "a stacked artboard-class frame keeps its Frame code"
    );

    let report = import_sketch_report(&archive).unwrap();
    assert!(
        report
            .warnings
            .iter()
            .any(|warning| warning.contains("graphic-stack-layout-omitted")),
        "the stack a Graphic cannot hold in this model is dropped with an explicit note"
    );
    let mut reopened = report.document;
    layout::resolve(&mut reopened, &fonts).unwrap();
    let graphic = &reopened.nodes["graphic"];
    assert!(graphic.graphic, "reopened stacked container stays a Graphic");
    assert!(graphic.clip, "reopened stacked Graphic keeps its clipping");
    assert_eq!(graphic.kind, "frame");
    assert!(
        graphic.layout.is_none(),
        "the model keeps Graphics stack-free; the archived arrangement stays baked into the children"
    );
    let master = &reopened.nodes["master"];
    assert_eq!(master.kind, "frame");
    assert!(
        master.component.is_some() || master.bindings.contains_key("symbolID"),
        "reopened stacked master stays a component master"
    );
    assert!(master.layout.as_ref().unwrap().reverse_flow);
    let plain = &reopened.nodes["plain"];
    assert_eq!(plain.kind, "group", "stacked plain group stays a group");
    assert!(plain.layout.as_ref().unwrap().reverse_flow);
}

#[test]
fn native_unwrapped_archive_stretch_code_executes_without_an_export_receipt() {
    let fonts = Fonts::new();
    let archive = export_sketch(&aligned_stack("start", "start", false)).unwrap();
    let native = with_first_sketch_layer(&archive, |layer| {
        layer["groupLayout"]["alignItems"] = json!(3);
        layer["userInfo"]["com.futureox.design-kernel"]
            .as_object_mut()
            .unwrap()
            .remove("stackAlignment");
    });
    let mut reopened = import_sketch_report(&native).unwrap().document;
    layout::resolve(&mut reopened, &fonts).unwrap();
    assert_eq!(box_at(&reopened, "a"), [0., 0., 40., 80.]);
    assert_eq!(box_at(&reopened, "b"), [50., 0., 30., 80.]);
}
