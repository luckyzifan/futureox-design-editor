use futureox_design_kernel::{
    Engine, RenderOptions, components, fig,
    font::Fonts,
    interop::{export_sketch, import_sketch_report},
    layout,
    scene::Document,
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};

fn guid(session: u64, local: u64) -> Value {
    json!({"sessionID": session, "localID": local})
}

fn parent(session: u64, local: u64, position: &str) -> Value {
    json!({"guid": guid(session, local), "position": position})
}

fn fill(r: f64, g: f64, b: f64) -> Value {
    json!({"type": "SOLID", "color": {"r": r, "g": g, "b": b, "a": 1.0}})
}

fn fig_document(nodes: Vec<Value>) -> Document {
    let mut changes = vec![
        json!({
            "guid": guid(1, 1), "phase": "CREATED", "type": "DOCUMENT",
            "documentColorProfile": "SRGB"
        }),
        json!({
            "guid": guid(1, 2), "phase": "CREATED", "type": "CANVAS",
            "name": "Page", "parentIndex": parent(1, 1, "a")
        }),
    ];
    changes.extend(nodes);
    let doc = fig::document_from_canvas(&json!({"nodeChanges": changes}), BTreeMap::new(), vec![])
        .expect("FIG canvas");
    doc.validate().expect("valid FIG document");
    doc
}

fn fonts() -> Fonts {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let mut fonts = Fonts::new();
    for name in [
        "frontend/design-client/public/fonts/NotoSansSC.ttf",
        "frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf",
    ] {
        let bytes = std::fs::read(root.join(name)).expect("test font resource");
        fonts.load(&bytes).expect("load test font");
    }
    fonts
}

fn resolved_fig(nodes: Vec<Value>) -> (Document, Fonts) {
    let fonts = fonts();
    let mut doc = fig_document(nodes);
    components::resolve(&mut doc).unwrap();
    layout::resolve(&mut doc, &fonts).unwrap();
    (doc, fonts)
}

fn reopened_sketch(doc: &Document, fonts: &Fonts) -> Document {
    let bytes = export_sketch(doc).unwrap();
    let mut reopened = import_sketch_report(&bytes).unwrap().document;
    components::resolve(&mut reopened).unwrap();
    layout::resolve(&mut reopened, fonts).unwrap();
    reopened
}

fn box_of(doc: &Document, id: &str) -> [f64; 4] {
    let node = &doc.nodes[id];
    [
        node.transform.0[4],
        node.transform.0[5],
        node.width,
        node.height,
    ]
}

fn assert_box(doc: &Document, id: &str, expected: [f64; 4]) {
    let actual = box_of(doc, id);
    for (actual, expected) in actual.into_iter().zip(expected) {
        assert!(
            (actual - expected).abs() < 1e-6,
            "{id}: {actual:?} != {expected:?}"
        );
    }
}

fn child_named<'a>(doc: &'a Document, parent: &str, name: &str) -> &'a str {
    doc.nodes[parent]
        .children
        .iter()
        .map(String::as_str)
        .find(|id| doc.nodes[*id].name == name)
        .unwrap_or_else(|| panic!("missing child `{name}` under {parent}"))
}

fn render_pixel(doc: &Document, x: usize, y: usize) -> [u8; 4] {
    let mut engine = Engine::new();
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    for name in [
        "frontend/design-client/public/fonts/NotoSansSC.ttf",
        "frontend/design-client/public/fonts/poppins/v2.000/Poppins-Bold.ttf",
    ] {
        engine
            .load_font(&std::fs::read(root.join(name)).unwrap())
            .unwrap();
    }
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": doc.pages[0].id,
        "width": 800,
        "height": 400,
        "view": {"x": 0, "y": 0, "zoom": 1},
        "transparent": true
    }))
    .unwrap();
    let pixels = engine.render(&options).unwrap();
    let at = (y * 800 + x) * 4;
    pixels[at..at + 4].try_into().unwrap()
}

#[test]
fn fig_instance_keeps_linked_content_and_overrides_after_sketch_export_reopen() {
    // Reduce #3782: a FIG symbol carries a white root frame, gray image area
    // and editable text. Its placed instance must not become a blank white
    // rounded box after Sketch export and reopen.
    let (source, fonts) = resolved_fig(vec![
        json!({
            "guid": guid(1, 3), "phase": "CREATED", "type": "SYMBOL",
            "name": "Card", "parentIndex": parent(1, 2, "a"),
            "size": {"x": 200, "y": 300}, "fillPaints": [fill(1., 1., 1.)]
        }),
        json!({
            "guid": guid(1, 4), "phase": "CREATED", "type": "FRAME",
            "name": "Card image", "parentIndex": parent(1, 3, "a"),
            "size": {"x": 200, "y": 184}, "fillPaints": [fill(0.5, 0.5, 0.5)]
        }),
        json!({
            "guid": guid(1, 5), "phase": "CREATED", "type": "TEXT",
            "name": "Card", "parentIndex": parent(1, 3, "b"),
            "size": {"x": 60, "y": 24}, "fontSize": 16,
            "fillPaints": [fill(0., 0., 0.)],
            "textData": {"characters": "Card"},
            "transform": {"m00": 1, "m01": 0, "m10": 0, "m11": 1, "m02": 21, "m12": 200}
        }),
        json!({
            "guid": guid(1, 6), "phase": "CREATED", "type": "INSTANCE",
            "name": "Card", "parentIndex": parent(1, 2, "b"),
            "size": {"x": 200, "y": 300}, "fillPaints": [fill(1., 1., 1.)],
            "transform": {"m00": 1, "m01": 0, "m10": 0, "m11": 1, "m02": 300, "m12": 50},
            "symbolData": {
                "symbolID": guid(1, 3),
                "symbolOverrides": [{
                    "guidPath": {"guids": [guid(1, 5)]},
                    "textData": {"characters": "Linked Card"}
                }]
            }
        }),
    ]);

    let source_text = child_named(&source, "fig-1-6", "Card");
    assert_eq!(source.nodes[source_text].text, "Linked Card");
    let source_image = child_named(&source, "fig-1-6", "Card image");
    let source_image_box = box_of(&source, source_image);
    let source_bg = render_pixel(&source, 350, 100);
    assert!(
        source_bg[..3].iter().all(|c| *c > 60 && *c < 200),
        "source gray image area should be visible: {source_bg:?}"
    );

    let reopened = reopened_sketch(&source, &fonts);
    let instance = &reopened.nodes["fig-1-6"];
    assert_eq!(instance.instance.as_ref().unwrap().component_id, "fig-1-3");
    assert!(
        instance
            .fills
            .iter()
            .all(|paint| paint.id != "sketch-instance-tint"),
        "reopened instance must not inherit its master root fill as a white tint: {:?}",
        instance.fills
    );
    let reopened_text = child_named(&reopened, "fig-1-6", "Card");
    let text = &reopened.nodes[reopened_text];
    assert_eq!(text.kind, "text");
    assert_eq!(text.text, "Linked Card");
    assert!(text.text_runs.len() <= 1);
    let reopened_image = child_named(&reopened, "fig-1-6", "Card image");
    let image = &reopened.nodes[reopened_image];
    assert_eq!(image.kind, "frame");
    assert_eq!(
        image.fills.len(),
        1,
        "gray image area keeps one editable fill"
    );
    assert_box(&reopened, reopened_image, source_image_box);
    assert_box(&reopened, "fig-1-6", [300., 50., 200., 300.]);

    let reopened_bg = render_pixel(&reopened, 350, 100);
    assert!(
        reopened_bg[..3].iter().all(|c| *c > 60 && *c < 200),
        "reopened instance gray image area should remain visible, not tinted white: {reopened_bg:?}"
    );
}

#[test]
fn fig_scaled_instance_keeps_master_constraint_scale_after_sketch_roundtrip() {
    // Reduce #3765: FIG resizes component children through constraints
    // referenced to the 400x300 master. A 100x75 placement (quarter scale)
    // must reopen with the 200x160 body at 50x40, not master size.
    let (source, fonts) = resolved_fig(vec![
        json!({
            "guid": guid(1, 3), "phase": "CREATED", "type": "SYMBOL",
            "name": "Person", "parentIndex": parent(1, 2, "a"),
            "size": {"x": 400, "y": 300}, "fillPaints": [fill(1., 1., 1.)]
        }),
        json!({
            "guid": guid(1, 4), "phase": "CREATED", "type": "RECTANGLE",
            "name": "BODY", "parentIndex": parent(1, 3, "a"),
            "size": {"x": 200, "y": 160}, "fillPaints": [fill(0.55, 0.4, 0.7)],
            "horizontalConstraint": "SCALE", "verticalConstraint": "SCALE",
            "transform": {"m00": 1, "m01": 0, "m10": 0, "m11": 1, "m02": 20, "m12": 30}
        }),
        json!({
            "guid": guid(1, 5), "phase": "CREATED", "type": "TEXT",
            "name": "Label", "parentIndex": parent(1, 3, "b"),
            "size": {"x": 100, "y": 20}, "fontSize": 16,
            "fillPaints": [fill(0., 0., 0.)],
            "textData": {"characters": "Body text"},
            "horizontalConstraint": "SCALE", "verticalConstraint": "SCALE",
            "transform": {"m00": 1, "m01": 0, "m10": 0, "m11": 1, "m02": 20, "m12": 200}
        }),
        json!({
            "guid": guid(1, 6), "phase": "CREATED", "type": "INSTANCE",
            "name": "Person", "parentIndex": parent(1, 2, "b"),
            "size": {"x": 100, "y": 75}, "fillPaints": [fill(1., 1., 1.)],
            "transform": {"m00": 1, "m01": 0, "m10": 0, "m11": 1, "m02": 450, "m12": 20},
            "symbolData": {
                "symbolID": guid(1, 3),
                "symbolOverrides": [{
                    "guidPath": {"guids": [guid(1, 3)]},
                    "size": {"x": 100, "y": 75}
                }]
            }
        }),
    ]);

    let source_body = child_named(&source, "fig-1-6", "BODY");
    assert_box(&source, source_body, [5., 7.5, 50., 40.]);
    let source_label = child_named(&source, "fig-1-6", "Label");
    let source_label_box = box_of(&source, source_label);

    let reopened = reopened_sketch(&source, &fonts);
    let instance = &reopened.nodes["fig-1-6"];
    assert_eq!(instance.kind, "frame");
    assert_eq!(instance.instance.as_ref().unwrap().component_id, "fig-1-3");
    assert_box(&reopened, "fig-1-6", [450., 20., 100., 75.]);
    let body = child_named(&reopened, "fig-1-6", "BODY");
    assert_box(&reopened, body, [5., 7.5, 50., 40.]);
    assert_box(&reopened, "fig-1-4", [20., 30., 200., 160.]);
    let label = child_named(&reopened, "fig-1-6", "Label");
    assert_eq!(reopened.nodes[label].kind, "text");
    assert_eq!(reopened.nodes[label].text, "Body text");
    assert_box(&reopened, label, source_label_box);
}

#[test]
fn ordinary_non_instance_frame_keeps_background_and_children_after_sketch_roundtrip() {
    // Negative control for the symbolInstance fill filter: an ordinary frame's
    // authored background and editable children must still export and reopen.
    let (source, fonts) = resolved_fig(vec![
        json!({
            "guid": guid(1, 10), "phase": "CREATED", "type": "FRAME",
            "name": "Plain", "parentIndex": parent(1, 2, "a"),
            "size": {"x": 120, "y": 80}, "fillPaints": [fill(0., 0., 1.)],
            "transform": {"m00": 1, "m01": 0, "m10": 0, "m11": 1, "m02": 20, "m12": 200}
        }),
        json!({
            "guid": guid(1, 11), "phase": "CREATED", "type": "RECTANGLE",
            "name": "Swatch", "parentIndex": parent(1, 10, "a"),
            "size": {"x": 40, "y": 20}, "fillPaints": [fill(1., 0., 0.)],
            "transform": {"m00": 1, "m01": 0, "m10": 0, "m11": 1, "m02": 10, "m12": 15}
        }),
        json!({
            "guid": guid(1, 12), "phase": "CREATED", "type": "TEXT",
            "name": "Caption", "parentIndex": parent(1, 10, "b"),
            "size": {"x": 80, "y": 20}, "fontSize": 14,
            "fillPaints": [fill(1., 1., 1.)],
            "textData": {"characters": "Hello"},
            "transform": {"m00": 1, "m01": 0, "m10": 0, "m11": 1, "m02": 10, "m12": 45}
        }),
    ]);

    let reopened = reopened_sketch(&source, &fonts);
    let frame = &reopened.nodes["fig-1-10"];
    assert_eq!(frame.kind, "frame");
    assert!(frame.instance.is_none() && frame.component.is_none());
    assert_eq!(frame.fills.len(), 1);
    assert_eq!(
        frame.fills[0].color,
        source.nodes["fig-1-10"].fills[0].color
    );
    assert_box(&reopened, "fig-1-10", [20., 200., 120., 80.]);
    assert_box(&reopened, "fig-1-11", [10., 15., 40., 20.]);
    assert_eq!(
        reopened.nodes["fig-1-11"].fills[0].color,
        source.nodes["fig-1-11"].fills[0].color
    );
    assert_eq!(reopened.nodes["fig-1-12"].kind, "text");
    assert_eq!(reopened.nodes["fig-1-12"].text, "Hello");
    let background = render_pixel(&reopened, 25, 205);
    assert_eq!(background, [0, 0, 255, 255]);
    let swatch = render_pixel(&reopened, 40, 225);
    assert_eq!(swatch, [255, 0, 0, 255]);
}
