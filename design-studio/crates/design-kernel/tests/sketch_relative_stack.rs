use futureox_design_kernel::{
    Engine,
    font::Fonts,
    interop::{export_sketch, export_sketch_layer_fields, import_sketch_report},
    layout::{self, SizeMode},
    scene::Document,
};
use serde_json::json;

fn stack() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 29, "id": "d", "name": "Relative sizing",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["stack"]}],
        "nodes": {
            "stack": {
                "id": "stack", "kind": "frame", "width": 400, "height": 260,
                "children": ["fill", "quarter", "half", "fixed"],
                "layout": {"mode": "horizontal", "padding": [10,30,20,20], "gap": 10}
            },
            "fill": {
                "id": "fill", "kind": "rectangle", "width": 40, "height": 35,
                "sizing": {"width": "fill", "height": "fill"}
            },
            "quarter": {
                "id": "quarter", "kind": "rectangle", "width": 35, "height": 50,
                "sizing": {"width": "relative", "widthRatio": 0.25, "height": "relative", "heightRatio": 0.5}
            },
            "half": {
                "id": "half", "kind": "rectangle", "width": 40, "height": 35,
                "sizing": {"width": "relative", "widthRatio": 0.5, "height": "relative", "heightRatio": 0.4}
            },
            "fixed": {"id": "fixed", "kind": "rectangle", "width": 50, "height": 80}
        }
    })).unwrap()
}

fn assert_box(doc: &Document, id: &str, expected: [f64; 4]) {
    let node = &doc.nodes[id];
    let actual = [
        node.transform.0[4],
        node.transform.0[5],
        node.width,
        node.height,
    ];
    for (a, b) in actual.into_iter().zip(expected) {
        assert!((a - b).abs() < 1e-8, "{id}: {actual:?} != {expected:?}");
    }
}

#[test]
fn tagged_stack_uses_remaining_space_after_fixed_sizes_gaps_and_fill_minima() {
    let mut doc = stack();
    // Use the same explicit Sketch stack marker as the authoring command.
    doc.nodes
        .get_mut("stack")
        .unwrap()
        .bindings
        .insert("sketchStack".into(), "true".into());
    doc.validate().unwrap();
    let fonts = Fonts::new();
    for (width, height, fill, quarter, half) in [
        (400., 260., 67.5075, 67.4975, 134.995),
        (300., 200., 42.5075, 42.4975, 84.995),
    ] {
        let parent = doc.nodes.get_mut("stack").unwrap();
        parent.width = width;
        parent.height = height;
        layout::resolve(&mut doc, &fonts).unwrap();
        assert_box(&doc, "fill", [20., 10., fill, height - 30.]);
        assert_box(
            &doc,
            "quarter",
            [30. + fill, 10., quarter, (height - 30.) * 0.5],
        );
        assert_box(
            &doc,
            "half",
            [40. + fill + quarter, 10., half, (height - 30.) * 0.4],
        );
        assert_box(&doc, "fixed", [width - 80., 10., 50., 80.]);
    }
}

#[test]
fn relative_items_use_inner_size_and_fill_consumes_slack() {
    let mut doc = stack();
    doc.validate().unwrap();
    let fonts = Fonts::new();
    layout::resolve(&mut doc, &fonts).unwrap();
    // Native Sketch 2026.3.1 detached stack, with 50pt fixed and three 10pt gaps.
    assert_box(&doc, "fill", [20., 10., 7.5, 230.]);
    assert_box(&doc, "quarter", [37.5, 10., 87.5, 115.]);
    assert_box(&doc, "half", [135., 10., 175., 92.]);
    assert_box(&doc, "fixed", [320., 10., 50., 80.]);
    let before = doc.clone();
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(doc.nodes, before.nodes);

    let parent = doc.nodes.get_mut("stack").unwrap();
    parent.width = 300.;
    parent.height = 200.;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_box(&doc, "fill", [20., 10., 0.01, 170.]);
    assert_box(&doc, "quarter", [30.01, 10., 169.99 / 3., 85.]);
    assert_box(
        &doc,
        "half",
        [40.01 + 169.99 / 3., 10., 169.99 * 2. / 3., 68.],
    );
    assert_box(&doc, "fixed", [220., 10., 50., 80.]);
    assert_eq!(doc.nodes["half"].sizing_value().width_ratio, Some(0.5));
}

#[test]
fn wrapped_vertical_relative_items_keep_their_percentage_and_minimum() {
    let mut doc = stack();
    doc.nodes.remove("fill");
    let parent = doc.nodes.get_mut("stack").unwrap();
    parent.children.remove(0);
    parent.layout.as_mut().unwrap().mode = layout::Flow::Vertical;
    parent.layout.as_mut().unwrap().wrap = true;
    doc.nodes
        .get_mut("quarter")
        .unwrap()
        .sizing
        .as_mut()
        .unwrap()
        .min_height = 100.;
    let fonts = Fonts::new();
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_box(&doc, "quarter", [20., 10., 87.5, 115.]);
    assert_box(&doc, "half", [20., 135., 175., 92.]);
    assert_box(&doc, "fixed", [203., 10., 50., 80.]);
    doc.nodes.get_mut("stack").unwrap().height = 190.;
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_box(&doc, "quarter", [20., 10., 87.5, 100.]);
    assert_box(&doc, "half", [115.5, 10., 175., 64.]);
    assert_box(&doc, "fixed", [115.5, 84., 50., 80.]);
}

#[test]
fn sketch_round_trip_persists_relative_modes_and_fd_admission_checks_ratios() {
    let mut doc = stack();
    let fields = export_sketch_layer_fields(&doc, "half").unwrap();
    assert_eq!(fields["horizontalSizing"], json!(3));
    assert_eq!(fields["verticalSizing"], json!(3));
    assert_eq!(fields["percentageSize"], json!("{0.5, 0.4}"));
    let reopened = import_sketch_report(&export_sketch(&doc).unwrap())
        .unwrap()
        .document;
    // The explicit last-on-top order prevents Sketch reversing the flow.
    assert_eq!(reopened.schema_version, 31);
    assert_eq!(
        reopened.nodes["stack"]
            .layout
            .as_ref()
            .unwrap()
            .stacking_order,
        Some(layout::StackingOrder::LastOnTop)
    );
    assert_eq!(reopened.nodes["half"].sizing, doc.nodes["half"].sizing);

    doc.schema_version = 28;
    assert!(doc.validate().is_err());
    doc.schema_version = 29;
    // Sketch 2026.4.2 permits >100% relative sizing (up to MAX_RELATIVE_RATIO = 100.0) (#4618).
    let sizing = doc.nodes.get_mut("half").unwrap().sizing.as_mut().unwrap();
    sizing.width_ratio = Some(1.5);
    assert!(doc.validate().is_ok());
    let sizing = doc.nodes.get_mut("half").unwrap().sizing.as_mut().unwrap();
    sizing.width_ratio = Some(100.01);
    assert!(doc.validate().is_err());
    let sizing = doc.nodes.get_mut("half").unwrap().sizing.as_mut().unwrap();
    sizing.width_ratio = Some(-0.01);
    assert!(doc.validate().is_err());
    let sizing = doc.nodes.get_mut("half").unwrap().sizing.as_mut().unwrap();
    sizing.width = SizeMode::Fixed;
    sizing.width_ratio = None;
    assert!(doc.validate().is_ok());
}

#[test]
fn relative_stack_border_option_counts_the_largest_protruding_border_and_round_trips() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 30, "id": "d", "name": "Stack border geometry",
        "pages": [{"id":"p","name":"Page","background":"#ffffff","children":["stack"]}],
        "nodes": {
            "stack": {
                "id":"stack","kind":"frame","width":300,"height":200,
                "children":["outside","center","inside"],
                "layout":{"mode":"horizontal","padding":[10,30,20,20],"gap":10}
            },
            "outside": {
                "id":"outside","kind":"rectangle","width":50,"height":60,
                "strokes":[{"width":10,"align":"outside","paint":{"kind":"solid","color":"#222222"}}]
            },
            "center": {
                "id":"center","kind":"rectangle","width":50,"height":60,
                "sizing":{"width":"relative","widthRatio":0.5,"height":"relative","heightRatio":0.5},
                "strokes":[
                    {"width":10,"align":"center","paint":{"kind":"solid","color":"#222222"}},
                    {"width":3,"align":"outside","paint":{"kind":"solid","color":"#333333"}},
                    {"width":90,"align":"outside","visible":false,"paint":{"kind":"solid","color":"#555555"}}
                ]
            },
            "inside": {
                "id":"inside","kind":"rectangle","width":50,"height":60,
                "strokes":[{"width":10,"align":"inside","paint":{"kind":"solid","color":"#222222"}}]
            }
        }
    })).unwrap();
    doc.validate().unwrap();
    let fonts = Fonts::new();
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_box(&doc, "outside", [20., 10., 50., 60.]);
    assert_box(&doc, "center", [80., 10., 125., 85.]);
    assert_box(&doc, "inside", [215., 10., 50., 60.]);

    doc.nodes
        .get_mut("stack")
        .unwrap()
        .layout
        .as_mut()
        .unwrap()
        .borders_affect_layout = true;
    layout::resolve(&mut doc, &fonts).unwrap();
    // Detached native Sketch 2026.3.1, with a 10pt outside/center/inside border.
    assert_box(&doc, "outside", [30., 20., 50., 60.]);
    assert_box(&doc, "center", [105., 15., 100., 75.]);
    assert_box(&doc, "inside", [220., 10., 50., 60.]);
    let fields = export_sketch_layer_fields(&doc, "stack").unwrap();
    assert_eq!(fields["groupLayout"]["bordersAffectLayout"], true);
    let reopened = import_sketch_report(&export_sketch(&doc).unwrap())
        .unwrap()
        .document;
    assert!(
        reopened.nodes["stack"]
            .layout
            .as_ref()
            .unwrap()
            .borders_affect_layout
    );
    // The explicit last-on-top order prevents Sketch reversing the flow.
    assert_eq!(reopened.schema_version, 31);
    assert_eq!(
        reopened.nodes["stack"]
            .layout
            .as_ref()
            .unwrap()
            .stacking_order,
        Some(layout::StackingOrder::LastOnTop)
    );
    doc.schema_version = 29;
    assert!(doc.validate().is_err());
}

#[test]
fn sketch_stacking_order_matches_native_overlap_without_moving_flow_items() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion":31,"id":"d","name":"Overlap order",
        "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["stack"]}],
        "nodes":{
            "stack":{"id":"stack","kind":"frame","width":300,"height":200,"children":["a","b"],
                     "layout":{"mode":"horizontal","gap":-30,"padding":[10,10,10,10],"stackingOrder":"last-on-top"}},
            "a":{"id":"a","kind":"rectangle","width":60,"height":70,"fills":[{"kind":"solid","color":"#0000ff"}]},
            "b":{"id":"b","kind":"rectangle","width":70,"height":60,"fills":[{"kind":"solid","color":"#ff0000"}]}
        }
    })).unwrap();
    for (order, code, pixel) in [
        (layout::StackingOrder::LastOnTop, 1, [255, 0, 0, 255]),
        (layout::StackingOrder::FirstOnTop, 0, [0, 0, 255, 255]),
    ] {
        let stack = doc.nodes.get_mut("stack").unwrap();
        stack.layout.as_mut().unwrap().stacking_order = Some(order);
        stack.children = match order {
            layout::StackingOrder::LastOnTop => vec!["a".into(), "b".into()],
            layout::StackingOrder::FirstOnTop => vec!["b".into(), "a".into()],
        };
        let fields = export_sketch_layer_fields(&doc, "stack").unwrap();
        assert_eq!(fields["groupLayout"]["stackingOrder"], code);
        let bytes = export_sketch(&doc).unwrap();
        let mut reopened = import_sketch_report(&bytes).unwrap().document;
        assert_eq!(reopened.schema_version, 31);
        assert_eq!(
            reopened.nodes["stack"].children,
            doc.nodes["stack"].children
        );
        assert_eq!(
            reopened.nodes["stack"]
                .layout
                .as_ref()
                .unwrap()
                .stacking_order,
            Some(order)
        );
        layout::resolve(&mut reopened, &Fonts::new()).unwrap();
        assert_box(&reopened, "a", [10., 10., 60., 70.]);
        assert_box(&reopened, "b", [40., 10., 70., 60.]);
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(&reopened).unwrap())
            .unwrap();
        let options = engine.parse_options(json!({
            "pageId":"p","width":140,"height":100,"view":{"x":0,"y":0,"zoom":1},"transparent":true
        })).unwrap();
        let pixels = engine.render(&options).unwrap();
        let offset = 4 * (30 * 140 + 55);
        assert_eq!(&pixels[offset..offset + 4], &pixel);
    }
}

#[test]
fn wrapped_lines_align_independently_of_their_items_and_reopen_in_the_same_order() {
    use layout::Align::*;
    let mut doc = stack();
    doc.schema_version = 38;
    for id in ["quarter", "fill", "half", "fixed"] {
        let n = doc.nodes.get_mut(id).unwrap();
        n.width = 60.;
        n.height = 40.;
        n.sizing = None;
    }
    let frame = doc.nodes.get_mut("stack").unwrap();
    frame.width = 154.;
    frame.height = 136.;
    let flow = frame.layout.as_mut().unwrap();
    flow.gap = 14.;
    flow.line_gap = 12.;
    flow.padding = [10.; 4];
    flow.align = End;
    flow.wrap = true;
    // Free space is 24 after subtracting the padding, rows and fixed gap.
    for (code, mode, first, second) in [
        (0, Start, 10., 62.),
        (1, Center, 22., 74.),
        (2, End, 34., 86.),
        (3, SpaceBetween, 10., 86.),
        (4, SpaceAround, 19., 77.),
        (5, SpaceEvenly, 22., 74.),
    ] {
        doc.nodes
            .get_mut("stack")
            .unwrap()
            .layout
            .as_mut()
            .unwrap()
            .sketch_wrap_alignment = Some(mode);
        layout::resolve(&mut doc, &Fonts::new()).unwrap();
        assert_box(&doc, "fill", [10., first, 60., 40.]);
        assert_box(&doc, "fixed", [84., second, 60., 40.]);
        let fields = export_sketch_layer_fields(&doc, "stack").unwrap();
        assert_eq!(fields["groupLayout"]["alignContent"], code);
        assert_eq!(fields["groupLayout"]["stackingOrder"], 1);
        let mut reopened = import_sketch_report(&export_sketch(&doc).unwrap())
            .unwrap()
            .document;
        assert_eq!(
            reopened.nodes["stack"]
                .layout
                .as_ref()
                .unwrap()
                .sketch_wrap_alignment,
            Some(mode)
        );
        assert_eq!(
            reopened.nodes["stack"].children,
            doc.nodes["stack"].children
        );
        layout::resolve(&mut reopened, &Fonts::new()).unwrap();
        assert_box(&reopened, "fill", [10., first, 60., 40.]);
        assert_box(&reopened, "fixed", [84., second, 60., 40.]);
    }
    // Single-line, overflowing and legacy automatic gap cases must stay distinct.
    doc.nodes.get_mut("stack").unwrap().width = 400.;
    doc.nodes
        .get_mut("stack")
        .unwrap()
        .layout
        .as_mut()
        .unwrap()
        .sketch_wrap_alignment = Some(Center);
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    assert_box(&doc, "fill", [10., 48., 60., 40.]);
    doc.nodes.get_mut("stack").unwrap().width = 154.;
    doc.nodes.get_mut("stack").unwrap().height = 100.;
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    assert_box(&doc, "fill", [10., 4., 60., 40.]);
    doc.nodes
        .get_mut("stack")
        .unwrap()
        .layout
        .as_mut()
        .unwrap()
        .sketch_wrap_alignment = Some(SpaceBetween);
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    assert_box(&doc, "fixed", [84., 62., 60., 40.]);
    doc.nodes
        .get_mut("stack")
        .unwrap()
        .layout
        .as_mut()
        .unwrap()
        .align_content = Some(SpaceBetween);
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    assert_box(&doc, "fixed", [84., 50., 60., 40.]);
    doc.nodes
        .get_mut("stack")
        .unwrap()
        .layout
        .as_mut()
        .unwrap()
        .sketch_wrap_alignment = Some(Stretch);
    assert!(doc.validate().is_err());
}

#[test]
fn relative_percentages_use_remaining_line_space_after_fixed_and_gaps() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 29, "id": "d", "name": "Remaining relative",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["stack"]}],
        "nodes": {
            "stack": {
                "id": "stack", "kind": "frame", "width": 100, "height": 50,
                "bindings": {"sketchStack":"true"},
                "children": ["fixed", "half"],
                "layout": {"mode": "horizontal", "padding": [0, 0, 0, 0], "gap": 0}
            },
            "fixed": {"id": "fixed", "kind": "rectangle", "width": 50, "height": 50},
            "half": {
                "id": "half", "kind": "rectangle", "width": 40, "height": 50,
                "sizing": {"width": "relative", "widthRatio": 0.5}
            }
        }
    }))
    .unwrap();
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    assert_box(&doc, "fixed", [0., 0., 50., 50.]);
    assert_box(&doc, "half", [50., 0., 25., 50.]);
    let parent = doc.nodes.get_mut("stack").unwrap();
    parent.bindings.clear();
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    assert_box(&doc, "half", [50., 0., 50., 50.]);
}
