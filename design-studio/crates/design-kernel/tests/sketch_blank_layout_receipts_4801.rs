use futureox_design_kernel::{
    Engine, RenderOptions, design_system, editing::DocumentPatch, font::Fonts, layout,
    scene::Document,
};
use serde_json::{Value, json};

fn blank_document() -> Value {
    json!({
        "schemaVersion": 42, "id": "blank", "name": "Blank",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["frame"]}],
        "nodes": {
            "frame": {
                "id": "frame", "kind": "frame", "name": "iPhone 17",
                "width": 393.0, "height": 852.0,
                "transform": [1, 0, 0, 1, 0, 0], "children": ["rect"]
            },
            "rect": {
                "id": "rect", "kind": "rectangle", "name": "Rectangle",
                "width": 80.0, "height": 40.0,
                "transform": [1, 0, 0, 1, 20, 30],
                "fills": [{"kind": "solid", "color": "#3366ff"}]
            }
        }
    })
}

fn stack_document() -> Value {
    json!({
        "schemaVersion": 42, "id": "stack", "name": "Stack",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["frame"]}],
        "nodes": {
            "frame": {
                "id": "frame", "kind": "frame", "width": 240.0, "height": 120.0,
                "children": ["a", "b"]
            },
            "a": {
                "id": "a", "kind": "rectangle", "width": 140.0, "height": 40.0,
                "transform": [1, 0, 0, 1, 0, 0],
                "fills": [{"kind": "solid", "color": "#3366ff"}]
            },
            "b": {
                "id": "b", "kind": "rectangle", "width": 140.0, "height": 40.0,
                "transform": [1, 0, 0, 1, 0, 0],
                "fills": [{"kind": "solid", "color": "#ff6633"}]
            }
        }
    })
}

fn options(width: u32, height: u32) -> RenderOptions {
    serde_json::from_value(json!({
        "pageId": "p", "width": width, "height": height,
        "view": {"x": 0, "y": 0, "zoom": 1},
        "rasterProfile": "analytic"
    }))
    .unwrap()
}

fn patch_nodes(nodes: Value) -> DocumentPatch {
    serde_json::from_value(json!({"nodes": nodes, "fields": {}})).unwrap()
}

fn pin_patch(blank: &Value) -> Value {
    let mut rect = blank["nodes"]["rect"].clone();
    rect["constraints"] = json!({"horizontal": "start", "vertical": "scale"});
    rect["bindings"] = json!({"sketchFixedUnpinnedAxes": "[false,true]"});
    json!({"rect": rect})
}

#[test]
fn blank_document_pin_command_resolves_and_renders_without_design_system() {
    let blank = blank_document();
    let mut doc: Document = serde_json::from_value(blank.clone()).unwrap();
    let patch: DocumentPatch = serde_json::from_value(json!({
        "nodes": pin_patch(&blank), "fields": {}
    }))
    .unwrap();
    let mut editor = futureox_design_kernel::editing::DocumentEditor::new(doc.clone()).unwrap();
    editor.apply(0, patch).unwrap();
    doc = editor.document().clone();
    doc.validate().expect("pin receipt admits");
    design_system::resolve(&mut doc).expect("pin receipt resolves without a design system");
    assert_eq!(
        doc.nodes["rect"].bindings["sketchFixedUnpinnedAxes"],
        "[false,true]"
    );

    let mut engine = Engine::new();
    engine.load_document(&blank.to_string()).unwrap();
    engine
        .apply_document_patch(&patch_nodes(pin_patch(&blank)))
        .expect("pin command patch");
    let rendered = engine
        .render(&options(160, 120))
        .expect("render after pin command");
    assert!(!rendered.is_empty());
}

#[test]
fn blank_document_stack_command_resolves_reflows_and_renders_without_design_system() {
    let blank = stack_document();
    let mut stack = blank["nodes"]["frame"].clone();
    stack["layout"] = json!({
        "mode": "horizontal", "wrap": true, "gap": 10.0, "lineGap": 10.0,
        "padding": [10.0, 10.0, 10.0, 10.0]
    });
    stack["bindings"] = json!({"sketchStack": "true"});
    let patch = patch_nodes(json!({"frame": stack.clone()}));

    let mut editor = futureox_design_kernel::editing::DocumentEditor::new(
        serde_json::from_value(blank.clone()).unwrap(),
    )
    .unwrap();
    editor.apply(0, patch.clone()).unwrap();
    let mut doc = editor.document().clone();
    doc.validate().expect("stack receipt admits");
    design_system::resolve(&mut doc).expect("stack receipt resolves without a design system");
    layout::resolve(&mut doc, &Fonts::new()).unwrap();
    for (id, expected) in [("a", [10.0, 10.0]), ("b", [10.0, 60.0])] {
        let node = &doc.nodes[id];
        assert!(
            (node.transform.0[4] - expected[0]).abs() < 1e-6
                && (node.transform.0[5] - expected[1]).abs() < 1e-6,
            "{id}: {:?}",
            &node.transform.0[4..6]
        );
    }
    assert_eq!(doc.nodes["frame"].bindings["sketchStack"], "true");

    let mut engine = Engine::new();
    engine.load_document(&blank.to_string()).unwrap();
    engine
        .apply_document_patch(&patch)
        .expect("stack command patch");
    let rendered = engine
        .render(&options(240, 120))
        .expect("render after stack command");
    assert!(!rendered.is_empty());
}

#[test]
fn blank_document_real_bindings_still_fail_closed() {
    for bindings in [
        json!({"width": "missing"}),
        json!({"sketchStack": "true", "width": "missing"}),
        json!({"sketchFixedUnpinnedAxes": "[true,true]", "fills.0.color": "brand"}),
    ] {
        let mut blank = blank_document();
        blank["nodes"]["rect"]["bindings"] = bindings.clone();
        let mut doc: Document = serde_json::from_value(blank.clone()).unwrap();
        assert_eq!(
            doc.validate().unwrap_err(),
            "Bindings require a design system"
        );
        assert_eq!(
            design_system::resolve(&mut doc).unwrap_err(),
            "Bindings require a design system"
        );

        let mut engine = Engine::new();
        engine.load_document(&blank_document().to_string()).unwrap();
        let patch = patch_nodes(json!({"rect": blank["nodes"]["rect"].clone()}));
        let error = engine.apply_document_patch(&patch).unwrap_err();
        assert!(
            error.contains("Bindings require a design system"),
            "{bindings}: {error}"
        );
    }
}

#[test]
fn existing_design_system_accepts_receipts_alone_and_alongside_variable_bindings() {
    let system = json!({
        "collections": {"c": {"name": "Theme", "modes": ["Default"], "defaultMode": "Default"}},
        "activeModes": {"c": "Default"},
        "variables": {"w": {
            "name": "Width", "collection": "c", "kind": "number",
            "values": {"Default": 120.0}
        }},
        "styles": {}
    });
    for with_variable in [false, true] {
        let mut blank = blank_document();
        blank["designSystem"] = system.clone();
        let mut rect = blank["nodes"]["rect"].clone();
        rect["constraints"] = json!({"horizontal": "start", "vertical": "scale"});
        let mut bindings = json!({"sketchFixedUnpinnedAxes": "[false,true]"});
        if with_variable {
            bindings["width"] = json!("w");
        }
        rect["bindings"] = bindings;
        let patch = patch_nodes(json!({"rect": rect}));

        let mut engine = Engine::new();
        engine.load_document(&blank.to_string()).unwrap();
        engine
            .apply_document_patch(&patch)
            .expect("receipt patch with design system");
        engine
            .render(&options(160, 120))
            .expect("render receipt with design system");

        let mut doc: Document = serde_json::from_value(blank).unwrap();
        doc.nodes.get_mut("rect").unwrap().bindings = match with_variable {
            true => serde_json::from_value(json!({
                "width": "w", "sketchFixedUnpinnedAxes": "[false,true]"
            }))
            .unwrap(),
            false => serde_json::from_value(json!({
                "sketchFixedUnpinnedAxes": "[false,true]"
            }))
            .unwrap(),
        };
        doc.validate().unwrap();
        design_system::resolve(&mut doc).unwrap();
        assert_eq!(
            doc.nodes["rect"].bindings["sketchFixedUnpinnedAxes"],
            "[false,true]"
        );
        assert_eq!(
            doc.nodes["rect"].width,
            if with_variable { 120.0 } else { 80.0 }
        );
        if with_variable {
            assert_eq!(doc.nodes["rect"].bindings["width"], "w");
        }
    }
}
