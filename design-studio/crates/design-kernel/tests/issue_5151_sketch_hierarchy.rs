use futureox_design_kernel::{
    components,
    font::Fonts,
    interop::{export_sketch, import_sketch_report},
    layout, scene::Document,
};
use serde_json::{Value, json};

fn fade() -> Value {
    json!({
        "enabled": true,
        "radial": false,
        "from": [0.5, 0.0],
        "to": [0.5, 1.0],
        "ellipse": 0.0,
        "stops": [{"position": 0.0, "alpha": 1.0}, {"position": 1.0, "alpha": 0.0}]
    })
}

#[test]
fn graphic_resize_keeps_max_radius_sentinel_and_clamps_ordinary_radii() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38, "id": "d", "name": "Graphic scale",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["graphic"]}],
        "nodes": {
            "graphic": {
                "id": "graphic", "kind": "frame", "graphic": true,
                "width": 200, "height": 200, "children": ["capsule", "rounded"]
            },
            "capsule": {
                "id": "capsule", "kind": "rectangle", "width": 100, "height": 50,
                "radii": [1e7, 1e7, 1e7, 1e7],
                "constraints": {"horizontal": "scale", "vertical": "scale", "referenceWidth": 100, "referenceHeight": 100}
            },
            "rounded": {
                "id": "rounded", "kind": "rectangle", "width": 100, "height": 50,
                "radii": [8.0, 12.0, 16.0, 24.0],
                "constraints": {"horizontal": "scale", "vertical": "scale", "referenceWidth": 100, "referenceHeight": 100}
            }
        }
    }))
    .unwrap();
    let fonts = Fonts::new();
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(doc.nodes["capsule"].radii, [1e7; 4]);
    assert_eq!(doc.nodes["rounded"].radii, [16.0, 24.0, 32.0, 48.0]);
    // A future 400% legacy scale request must not emit out-of-range radii.
    doc.nodes.get_mut("graphic").unwrap().width = 800.0;
    doc.nodes.get_mut("graphic").unwrap().height = 800.0;
    doc.nodes.get_mut("rounded").unwrap().constraints.as_mut().unwrap().reference_width = Some(200.0);
    doc.nodes.get_mut("rounded").unwrap().constraints.as_mut().unwrap().reference_height = Some(200.0);
    layout::resolve(&mut doc, &fonts).unwrap();
    assert!(doc.nodes["rounded"].radii.iter().all(|radius| *radius <= 1e7));
    assert_eq!(doc.nodes["capsule"].radii, [1e7; 4]);
}

#[test]
fn graphic_resize_scales_fixed_and_hug_rich_text_on_nonuniform_drags() {
    let mut fonts = Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38, "id": "d", "name": "Graphic rich text scale",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["graphic"]}],
        "nodes": {
            "graphic": {
                "id": "graphic", "kind": "frame", "graphic": true,
                "width": 64, "height": 64, "children": ["fixed", "hug"]
            },
            "fixed": {
                "id": "fixed", "kind": "text", "text": "Fixed", "fontSize": 20,
                "width": 40, "height": 20, "transform": [1, 0, 0, 1, 6, 8],
                "textStyle": {
                    "letterSpacing": 2, "paragraphSpacing": 3, "paragraphIndent": 4,
                    "listSpacing": 5, "lineHeightPixels": 26
                },
                "textRuns": [{
                    "start": 0, "end": 5, "fontSize": 24, "letterSpacing": 1.5,
                    "lineHeight": 1.5, "baselineOffset": 2,
                    "paragraph": {
                        "minimumLineHeight": 30, "maximumLineHeight": 40,
                        "spacing": 6, "indent": 4
                    }
                }],
                "sizing": {"width": "fixed", "height": "fixed"}
            },
            "hug": {
                "id": "hug", "kind": "text", "text": "Caption", "fontSize": 16,
                "width": 60, "height": 22, "transform": [1, 0, 0, 1, 2, 4],
                "sizing": {"width": "hug", "height": "hug"}
            }
        }
    }))
    .unwrap();
    layout::resolve(&mut doc, &fonts).unwrap();
    let fixed = doc.nodes["fixed"].clone();
    let hug = doc.nodes["hug"].clone();
    let graphic = doc.nodes.get_mut("graphic").unwrap();
    graphic.width = 128.;
    graphic.height = 127.;
    layout::resolve(&mut doc, &fonts).unwrap();
    let style = (2.0_f64 * 127. / 64.).sqrt();
    let scaled = doc.nodes["fixed"].clone();
    assert!((scaled.font_size - fixed.font_size * style).abs() < 1e-8);
    assert!((scaled.width - fixed.width * 2.).abs() < 1e-8);
    assert!((scaled.height - fixed.height * 127. / 64.).abs() < 1e-8);
    let text = scaled.text_style.unwrap();
    assert!((text.letter_spacing - 2. * style).abs() < 1e-8);
    assert!((text.paragraph_spacing - 3. * style).abs() < 1e-8);
    assert!((text.paragraph_indent - 4. * style).abs() < 1e-8);
    assert!((text.list_spacing.unwrap() - 5. * style).abs() < 1e-8);
    assert!((text.line_height_pixels.unwrap() - 26. * style).abs() < 1e-8);
    let run = &scaled.text_runs[0];
    assert!((run.font_size.unwrap() - 24. * style).abs() < 1e-8);
    assert!((run.letter_spacing.unwrap() - 1.5 * style).abs() < 1e-8);
    assert_eq!(run.line_height, Some(1.5));
    assert!((run.baseline_offset.unwrap() - 2. * style).abs() < 1e-8);
    let paragraph = run.paragraph.as_ref().unwrap();
    assert!((paragraph.minimum_line_height - 30. * style).abs() < 1e-8);
    assert!((paragraph.maximum_line_height - 40. * style).abs() < 1e-8);
    assert!((paragraph.spacing - 6. * style).abs() < 1e-8);
    assert!((paragraph.indent - 4. * style).abs() < 1e-8);
    let stretched = doc.nodes["hug"].clone();
    assert!((stretched.font_size - hug.font_size * style).abs() < 1e-8);
    assert!(stretched.width > hug.width);
    assert!(stretched.height > hug.height);
    let settled = doc.clone();
    layout::resolve(&mut doc, &fonts).unwrap();
    assert_eq!(doc, settled);
}

#[test]
fn graphic_resize_scales_dash_pattern_separators_offset_and_width() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38, "id": "d", "name": "Graphic dash scale",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["graphic"]}],
        "nodes": {
            "graphic": {
                "id": "graphic", "kind": "frame", "graphic": true,
                "width": 100, "height": 100, "children": ["dashed"]
            },
            "dashed": {
                "id": "dashed", "kind": "rectangle", "width": 20, "height": 10,
                "strokes": [{
                    "id": "s", "paint": {"kind": "solid", "color": "#111111"},
                    "width": 2, "dash": "4, 2 1.5", "dashOffset": 3
                }]
            }
        }
    }))
    .unwrap();
    let fonts = Fonts::new();
    layout::resolve(&mut doc, &fonts).unwrap();
    let graphic = doc.nodes.get_mut("graphic").unwrap();
    graphic.width = 200.;
    graphic.height = 200.;
    layout::resolve(&mut doc, &fonts).unwrap();
    let dashed = &doc.nodes["dashed"];
    assert_eq!(dashed.strokes[0].width, 4.);
    assert_eq!(dashed.strokes[0].dash_offset, 6.);
    assert_eq!(dashed.strokes[0].dash, "8, 4 3");
}

#[test]
fn sketch_fade_override_materializes_and_requires_schema_38() {
    let mut value = json!({
        "schemaVersion": 38, "id": "d", "name": "Fade override",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["master", "inst"]}],
        "nodes": {
            "master": {
                "id": "master", "kind": "frame", "width": 100, "height": 100, "children": ["rect"],
                "component": {"variants": {}, "properties": {}}
            },
            "rect": {
                "id": "rect", "kind": "rectangle", "width": 100, "height": 100,
                "fills": [{"kind": "solid", "color": "#336699"}]
            },
            "inst": {
                "id": "inst", "kind": "frame", "width": 100, "height": 100,
                "instance": {"componentId": "master", "overrides": {"rect": {"sketchFade": fade()}}, "propertyValues": {}}
            }
        }
    });
    let mut doc: Document = serde_json::from_value(value.clone()).unwrap();
    doc.validate().unwrap();
    components::resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    let child = doc
        .nodes
        .values()
        .find(|n| n.instance_origin.as_ref().is_some_and(|o| o.owner == "inst" && o.source == "rect"))
        .unwrap();
    assert!(child.sketch_fade.as_ref().is_some_and(|fade| fade.enabled));
    let exported = export_sketch(&doc).unwrap();
    let mut reopened = import_sketch_report(&exported).unwrap().document;
    components::resolve(&mut reopened).unwrap();
    assert!(
        reopened
            .nodes
            .values()
            .any(|n| n.sketch_fade.as_ref().is_some_and(|fade| fade.enabled))
    );

    value["schemaVersion"] = json!(37);
    let old: Document = serde_json::from_value(value).unwrap();
    assert!(old.validate().unwrap_err().contains("schema 38"));
}

#[test]
fn rounded_per_corner_style_is_admitted_with_smoothing() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38, "id": "d", "name": "Rounded corner",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["rect"]}],
        "nodes": {
            "rect": {
                "id": "rect", "kind": "rectangle", "width": 100, "height": 100,
                "radii": [16.0, 16.0, 16.0, 16.0], "smoothing": 0.6,
                "cornerStyles": ["rounded", null, null, null]
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let reopened = import_sketch_report(&export_sketch(&doc).unwrap()).unwrap().document;
    reopened.validate().unwrap();
}
