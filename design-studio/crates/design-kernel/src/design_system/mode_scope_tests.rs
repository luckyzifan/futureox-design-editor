use super::*;
use serde_json::json;
use std::sync::Arc;

#[test]
fn consumption_paths_address_array_slots_and_an_omitted_corner_radius() {
    assert!(valid_property("radii.0") && valid_property("radii.3"));
    assert!(!valid_property("radii.4") && !valid_property("strokes.16.width"));
    assert!(valid_property("strokes.0.width") && valid_property("strokes.15.width"));
    assert!(valid_property("strokes.0.paint.color") && !valid_property("strokes.16.paint.color"));
    assert_eq!(binding_kind("strokes.0.paint.color"), Some("color"));
    assert!(binding_accepts("text", "number") && binding_accepts("text", "string"));
    assert!(!binding_accepts("width", "timing") && !binding_accepts("width", "easing"));
    let stroke_only = vec!["STROKE_COLOR".into()];
    assert!(!scope_allows(Some(&stroke_only), "fills.0.color"));
    assert!(scope_allows(Some(&stroke_only), "strokes.0.paint.color"));
    assert!(scope_allows(None, "fills.0.color"));
    assert!(!scope_allows(Some(&Vec::new()), "fills.0.color"));
    let gap_only = vec!["GAP".into()];
    assert!(scope_allows(Some(&gap_only), "layout.gap"));
    assert!(scope_allows(Some(&gap_only), "layout.padding.0"));
    assert!(!scope_allows(Some(&gap_only), "layout.padding.4"));
    assert!(valid_property("layout.padding.2") && valid_property("cornerRadius"));
    assert!(valid_property("textStyle.paragraphSpacing") && valid_property("sizing.minWidth"));
    assert_eq!(binding_kind("strokes.0.width"), Some("number"));
    assert_eq!(binding_kind("radii.1"), Some("number"));
    let mut value = json!({
        "radii": [0., 0., 0., 0.],
        "strokes": [{"width": 1.}],
        "layout": {"padding": [1., 1., 1., 1.]}
    });
    set_path(&mut value, "radii.0", json!(5.)).unwrap();
    set_path(&mut value, "strokes.0.width", json!(4.)).unwrap();
    set_path(&mut value, "layout.padding.3", json!(2.)).unwrap();
    set_path(&mut value, "cornerRadius", json!(3.)).unwrap();
    assert_eq!(value["radii"][0], json!(5.));
    assert_eq!(value["strokes"][0]["width"], json!(4.));
    assert_eq!(value["layout"]["padding"][3], json!(2.));
    assert_eq!(value["cornerRadius"], json!(3.));
    assert!(set_path(&mut value, "radii.4", json!(1.)).is_err());
    assert!(set_path(&mut value, "layout.missing.0", json!(1.)).is_err());
    // A default frame omits `sizing`; min-width must still bind.
    let mut omitted = json!({"id": "n", "kind": "frame"});
    set_path(&mut omitted, "sizing.minWidth", json!(120.)).unwrap();
    assert_eq!(omitted["sizing"]["minWidth"], json!(120.));
}

#[test]
fn line_height_multiplier_is_not_frozen_by_a_previous_pixel_mode() {
    let system: DesignSystem = serde_json::from_value(json!({
        "collections": {"c": {"name": "Theme", "modes": ["Tight", "Loose"], "defaultMode": "Tight"}},
        "variables": {"lh": {
            "name": "Line height", "collection": "c", "kind": "number",
            "values": {"Tight": 10., "Loose": 24.}
        }},
        "activeModes": {"c": "Tight"}, "styles": {}
    }))
    .unwrap();
    let mut node: crate::scene::Node = serde_json::from_value(json!({
        "id": "t", "kind": "text", "text": "Hello", "width": 200., "height": 40.,
        "fontSize": 16., "textStyle": {"fontId": "default", "lineHeight": 1.35},
        "bindings": {"textStyle.lineHeight": "lh"}
    }))
    .unwrap();
    let tight = BTreeMap::from([("c".to_string(), "Tight".to_string())]);
    resolve_node(
        Some(&system),
        &mut node,
        &Modes::default().with(&tight),
        |_| false,
    )
    .unwrap();
    assert_eq!(node.text_style.as_ref().unwrap().line_height_pixels, None);
    assert!((node.text_style.as_ref().unwrap().line_height - 10.).abs() < 1e-9);
    let loose = BTreeMap::from([("c".to_string(), "Loose".to_string())]);
    resolve_node(
        Some(&system),
        &mut node,
        &Modes::default().with(&loose),
        |_| false,
    )
    .unwrap();
    assert_eq!(
        node.text_style.as_ref().unwrap().line_height_pixels,
        Some(24.)
    );
    resolve_node(
        Some(&system),
        &mut node,
        &Modes::default().with(&tight),
        |_| false,
    )
    .unwrap();
    assert_eq!(node.text_style.as_ref().unwrap().line_height_pixels, None);
    assert!((node.text_style.as_ref().unwrap().line_height - 10.).abs() < 1e-9);
}

#[test]
fn resolved_font_names_round_trip_only_when_they_name_a_real_source() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion":4,"id":"d","name":"Fonts",
        "pages":[{"id":"p","name":"Page","background":"#ffffff","children":[]}],
        "nodes":{},
        "designSystem":{"fontSources":{"text":{"style":"PingFang SC","runs":{"0":"PingFang SC Bold"},"resolved":["PingFang SC"]}}}
    }))
    .unwrap();
    validate(&doc).unwrap();
    let again = serde_json::to_value(&doc.design_system).unwrap();
    assert_eq!(
        again["fontSources"]["text"]["resolved"],
        json!(["PingFang SC"])
    );
    doc.design_system
        .as_mut()
        .unwrap()
        .font_sources
        .get_mut("text")
        .unwrap()
        .resolved
        .insert("Unknown".into());
    assert!(validate(&doc).is_err());
}
#[test]
fn font_digest_round_trips_and_rejects_a_family_name() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion":4,"id":"d","name":"Fonts",
        "pages":[{"id":"p","name":"Page","background":"#ffffff","children":[]}],
        "nodes":{},
        "designSystem":{"fontSources":{"text":{
            "style":"Poppins Bold",
            "digest":"45dc28c425c3ee2237440bf9cb926753c5aa3b5c",
            "runs":{"0":"Poppins Medium"},
            "runDigests":{"0":"01be8feaed323d19eeccf16fd79ea3b74206cfdb"}
        }}}
    }))
    .unwrap();
    validate(&doc).unwrap();
    let again = serde_json::to_value(&doc.design_system).unwrap();
    assert_eq!(
        again["fontSources"]["text"]["digest"],
        "45dc28c425c3ee2237440bf9cb926753c5aa3b5c"
    );
    doc.design_system
        .as_mut()
        .unwrap()
        .font_sources
        .get_mut("text")
        .unwrap()
        .digest = Some("Poppins".into());
    assert!(validate(&doc).is_err());
}
#[test]
fn long_mode_names_share_ancestor_and_template_storage() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion":6,"id":"d","name":"Shared mode scopes",
        "pages":[{"id":"p","name":"Page","background":"#ffffff","children":[]}],
        "nodes":{},"designSystem":{}
    }))
    .unwrap();
    for i in 0..64 {
        let id = format!("collection{i}{}", "c".repeat(1024));
        let mode = "m".repeat(1024);
        let system = doc.design_system.as_mut().unwrap();
        system.collections.insert(
            id.clone(),
            Collection {
                hidden_from_publishing: false,
                name: "Collection".into(),
                modes: vec![mode.clone()],
                default_mode: mode.clone(),
                extends_collection_id: None,
                overrides: BTreeMap::new(),
            },
        );
        system.active_modes.insert(id, mode);
    }
    let mut main: Node = serde_json::from_value(json!({
        "id":"main","kind":"frame","width":1,"height":1,"component":{}
    }))
    .unwrap();
    main.variable_modes = doc.design_system.as_ref().unwrap().active_modes.clone();
    doc.nodes.insert("main".into(), main);
    doc.pages[0].children.push("main".into());
    for i in 0..512 {
        let id = format!("node{i}");
        let n: Node = serde_json::from_value(json!({
            "id":id,"kind":"frame","width":1,"height":1,
            "instance":{"componentId":"main"}
        }))
        .unwrap();
        doc.pages[0].children.push(id.clone());
        doc.nodes.insert(id, n);
    }
    doc.validate().unwrap();
    let contexts = node_mode_contexts(&doc).unwrap();
    let ancestor = contexts["main"].inherited.0.as_ref().unwrap();
    let template = &contexts["main"].effective.0.as_ref().unwrap().selections;
    for i in 0..512 {
        let context = &contexts[&format!("node{i}")];
        assert!(Arc::ptr_eq(context.inherited.0.as_ref().unwrap(), ancestor));
        assert!(Arc::ptr_eq(
            &context.effective.0.as_ref().unwrap().selections,
            template
        ));
    }
    // Removing the template's selections makes every effective scope share
    // the one document scope too, including binding-free legacy scenes.
    doc.nodes.get_mut("main").unwrap().variable_modes.clear();
    let contexts = node_mode_contexts(&doc).unwrap();
    let ancestor = contexts["main"].inherited.0.as_ref().unwrap();
    for context in contexts.values() {
        assert!(Arc::ptr_eq(context.effective.0.as_ref().unwrap(), ancestor));
    }
}

#[test]
fn number_text_and_stroke_color_follow_the_active_mode() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion":4,"id":"d","name":"Live bindings",
        "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["frame","label"]}],
        "designSystem":{
            "collections":{"theme":{"name":"Theme","modes":["Mode 1","Mode 2"],"defaultMode":"Mode 1"}},
            "activeModes":{"theme":"Mode 2"},
            "variables":{
                "gap":{"name":"Gap QA 2","collection":"theme","kind":"number","values":{"Mode 1":42.5,"Mode 2":73}},
                "accent":{"name":"Accent QA 4","collection":"theme","kind":"color","scopes":["STROKE_COLOR"],
                    "values":{"Mode 1":"#ffffff","Mode 2":"#112233"}}
            }
        },
        "nodes":{
            "frame":{"id":"frame","kind":"frame","width":40,"height":24,"variableModes":{"theme":"Mode 2"},
                "strokes":[{"width":1,"paint":{"kind":"solid","color":"#ffffff"}}],
                "bindings":{"strokes.0.paint.color":"accent"}},
            "label":{"id":"label","kind":"text","width":40,"height":24,"text":"73","fontSize":16,
                "variableModes":{"theme":"Mode 2"},"bindings":{"text":"gap"}}
        }
    }))
    .unwrap();
    resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["label"].text, "73");
    assert_eq!(doc.nodes["frame"].strokes[0].paint.color, "#112233");
    doc.nodes.get_mut("label").unwrap().variable_modes.clear();
    doc.nodes.get_mut("frame").unwrap().variable_modes.clear();
    doc.design_system
        .as_mut()
        .unwrap()
        .active_modes
        .insert("theme".into(), "Mode 1".into());
    resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["label"].text, "42.50");
    assert_eq!(doc.nodes["frame"].strokes[0].paint.color, "#ffffff");
    assert_eq!(doc.nodes["label"].bindings["text"], "gap");
    assert_eq!(
        doc.nodes["frame"].bindings["strokes.0.paint.color"],
        "accent"
    );
    let opened = crate::binfmt::decode(&crate::binfmt::encode(&doc)).unwrap();
    assert_eq!(
        opened.design_system.as_ref().unwrap().variables["accent"]
            .scopes
            .as_deref(),
        Some(["STROKE_COLOR".to_string()].as_slice())
    );
    assert_eq!(opened.nodes["label"].bindings["text"], "gap");
    opened.validate().unwrap();
}

#[test]
fn number_text_uses_two_places_and_variable_details_round_trip() {
    assert_eq!(number_variable_text(42.5), "42.50");
    assert_eq!(number_variable_text(73.0), "73");
    assert_eq!(number_variable_text(42.256), "42.256");
    assert_eq!(number_variable_text(-0.0), "0");
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 6, "id": "d", "name": "Text",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["t", "s"]}],
        "nodes": {
            "t": {"id": "t", "kind": "text", "name": "Label", "text": "old", "fontSize": 16.0,
                "width": 80.0, "height": 24.0, "transform": [1, 0, 0, 1, 0, 0],
                "fills": [{"kind": "solid", "color": "#111111"}], "bindings": {"text": "gap"}},
            "s": {"id": "s", "kind": "text", "name": "String", "text": "old", "fontSize": 16.0,
                "width": 80.0, "height": 24.0, "transform": [1, 0, 0, 1, 0, 32],
                "fills": [{"kind": "solid", "color": "#111111"}], "bindings": {"text": "label"}}
        },
        "designSystem": {
            "collections": {"c": {"name": "C", "modes": ["Mode 1", "Mode 2"], "defaultMode": "Mode 1"}},
            "variables": {
                "gap": {"name": "Gap QA 2", "collection": "c", "kind": "number",
                    "description": "Stroke only QA",
                    "codeSyntax": {"WEB": "arity4", "ANDROID": "arity_4", "iOS": "arityFour"},
                    "values": {"Mode 1": 42.5, "Mode 2": 73}},
                "label": {"name": "Label", "collection": "c", "kind": "string",
                    "values": {"Mode 1": "42.5", "Mode 2": "kept"}}
            },
            "activeModes": {"c": "Mode 1"}
        }
    }))
    .unwrap();
    validate(&doc).unwrap();
    resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["t"].text, "42.50");
    assert_eq!(doc.nodes["t"].bindings["text"], "gap");
    assert_eq!(doc.nodes["s"].text, "42.5");
    doc.design_system
        .as_mut()
        .unwrap()
        .active_modes
        .insert("c".into(), "Mode 2".into());
    resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["t"].text, "73");
    assert_eq!(doc.nodes["s"].text, "kept");
    let stored = serde_json::to_value(&doc.design_system).unwrap();
    assert_eq!(stored["variables"]["gap"]["description"], "Stroke only QA");
    assert_eq!(stored["variables"]["gap"]["codeSyntax"]["WEB"], "arity4");
    assert!(stored["variables"]["label"].get("codeSyntax").is_none());
    doc.design_system
        .as_mut()
        .unwrap()
        .variables
        .get_mut("gap")
        .unwrap()
        .description = "\u{0001}".into();
    assert!(validate(&doc).is_err());
}

#[test]
fn shared_text_style_applies_its_source_font_size() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion":4,"id":"d","name":"Shared text size",
        "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["t"]}],
        "nodes":{"t":{"id":"t","kind":"text","name":"Heading","text":"Title","fontSize":16.0,
            "width":200.0,"height":60.0,"transform":[1,0,0,1,0,0],
            "fills":[{"kind":"solid","color":"#111111"}],
            "textStyle":{"fontId":"default","fallbacks":[],"weight":400,"lineHeight":1.35,
                "letterSpacing":0,"wrap":false,"align":"start","direction":"auto",
                "writingMode":"horizontal","verticalAlign":"top"},
            "styleRefs":{"textStyle":"heading"}}},
        "designSystem":{"styles":{"heading":{"name":"Heading 48","kind":"text","value":{
            "fontId":"default","fallbacks":[],"weight":700,"lineHeight":1.35,
            "letterSpacing":0,"wrap":false,"align":"start","direction":"auto",
            "writingMode":"horizontal","verticalAlign":"top","fontSize":48.0
        }}}}
    }))
    .unwrap();
    validate(&doc).unwrap();
    resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["t"].font_size, 48.0);
    assert_eq!(doc.nodes["t"].text_style.as_ref().unwrap().weight, 700.0);
}

#[test]
fn one_paint_style_can_drive_a_fill_or_a_stroke_paint() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion":4,"id":"d","name":"Shared paint",
        "pages":[{"id":"p","name":"Page","background":"#ffffff","children":["r"]}],
        "nodes":{"r":{"id":"r","kind":"rectangle","name":"Shape","width":80.0,"height":40.0,
            "transform":[1,0,0,1,0,0],"fills":[],
            "strokes":[{"id":"s","paint":{"kind":"solid","color":"#000000"},"width":3.0}],
            "styleRefs":{"strokes":"accent"}}},
        "designSystem":{"styles":{"accent":{"name":"Accent","kind":"paint",
            "value":[{"kind":"solid","color":"#ff0000"}]}}}
    }))
    .unwrap();
    validate(&doc).unwrap();
    resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["r"].strokes[0].paint.color, "#ff0000");
    assert_eq!(doc.nodes["r"].strokes[0].width, 3.0);
}

#[test]
fn text_style_with_include_alignment_false_preserves_target_alignment() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 6, "id": "d", "name": "TextAlign",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["t"]}],
        "nodes": {
            "t": {"id": "t", "kind": "text", "name":"Label", "text": "Hi", "fontSize": 16.0,
                "width": 80.0, "height": 24.0, "transform": [1, 0, 0, 1, 0, 0],
                "textStyle": {"align": "end", "weight": 400},
                "fills": [{"kind": "solid", "color": "#111111"}],
                "styleRefs": {"textStyle": "ts1"}}
        },
        "designSystem": {
            "styles": {
                "ts1": {
                    "name": "Body",
                    "kind": "text",
                    "value": {"align": "start", "weight": 700, "includeAlignment": false, "includeColor": false}
                }
            }
        }
    }))
    .unwrap();
    validate(&doc).unwrap();
    resolve(&mut doc).unwrap();
    let resolved = doc.nodes["t"].text_style.as_ref().unwrap();
    assert_eq!(resolved.weight, 700.0);
    assert_eq!(resolved.align, "end");
}

#[test]
fn figma_text_style_without_align_preserves_target_alignment() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 6, "id": "d", "name": "FigmaTextAlign",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["t"]}],
        "nodes": {
            "t": {"id": "t", "kind": "text", "name":"Label", "text": "Hi", "fontSize": 16.0,
                "width": 80.0, "height": 24.0, "transform": [1, 0, 0, 1, 0, 0],
                "textStyle": {"align": "center", "verticalAlign": "bottom", "weight": 400},
                "fills": [{"kind": "solid", "color": "#111111"}],
                "styleRefs": {"textStyle": "ts1"}}
        },
        "designSystem": {
            "styles": {
                "ts1": {
                    "name": "H1",
                    "kind": "text",
                    "value": {"fontSize": 24.0, "weight": 700, "wrap": false}
                }
            }
        }
    }))
    .unwrap();
    validate(&doc).unwrap();
    resolve(&mut doc).unwrap();
    let resolved = doc.nodes["t"].text_style.as_ref().unwrap();
    assert_eq!(resolved.weight, 700.0);
    assert_eq!(doc.nodes["t"].font_size, 24.0);
    assert_eq!(resolved.align, "center");
    assert_eq!(resolved.vertical_align, "bottom");
}

#[test]
fn extended_variable_paths_node_fill_scopes_page_modes_and_grid_styles() {
    // Extended variable paths (#2114 item 2)
    for path in [
        "effects.0.color",
        "effects.0.radius",
        "effects.0.x",
        "effects.0.y",
        "effects.0.spread",
        "textStyle.fontId",
        "strokes.0.paint.opacity",
        "fills.0.stops.0.color",
        "strokes.0.paint.stops.1.color",
        "componentOverrides.label",
    ] {
        assert!(valid_property(path), "path should be valid: {path}");
    }
    assert_eq!(binding_kind("effects.0.color"), Some("color"));
    assert_eq!(binding_kind("effects.0.radius"), Some("number"));
    assert_eq!(binding_kind("textStyle.fontId"), Some("string"));
    assert_eq!(binding_kind("strokes.0.paint.opacity"), Some("number"));
    assert_eq!(binding_kind("fills.0.stops.0.color"), Some("color"));
    assert_eq!(binding_kind("strokes.0.paint.stops.0.color"), Some("color"));
    assert!(binding_accepts("componentOverrides.showIcon", "boolean"));
    assert!(binding_accepts("componentOverrides.label", "string"));

    // Node-kind fill scope filtering
    let frame_only = vec!["FRAME_FILL".into()];
    let shape_only = vec!["SHAPE_FILL".into()];
    let text_only = vec!["TEXT_FILL".into()];
    assert!(scope_allows_for_node(
        Some(&frame_only),
        "fills.0.color",
        Some("frame")
    ));
    assert!(!scope_allows_for_node(
        Some(&frame_only),
        "fills.0.color",
        Some("rectangle")
    ));
    assert!(!scope_allows_for_node(
        Some(&frame_only),
        "fills.0.color",
        Some("text")
    ));
    assert!(scope_allows_for_node(
        Some(&shape_only),
        "fills.0.color",
        Some("rectangle")
    ));
    assert!(!scope_allows_for_node(
        Some(&shape_only),
        "fills.0.color",
        Some("frame")
    ));
    assert!(scope_allows_for_node(
        Some(&text_only),
        "fills.0.color",
        Some("text")
    ));
    assert!(!scope_allows_for_node(
        Some(&text_only),
        "fills.0.color",
        Some("rectangle")
    ));
    assert!(scope_allows_for_node(
        Some(&vec!["EFFECT_COLOR".into()]),
        "effects.0.color",
        Some("frame")
    ));
    assert!(scope_allows_for_node(
        Some(&vec!["EFFECT_FLOAT".into()]),
        "effects.0.radius",
        Some("frame")
    ));
    assert!(scope_allows_for_node(
        Some(&vec!["FONT_FAMILY".into()]),
        "textStyle.fontId",
        Some("text")
    ));

    // Page-level variableModes precedence + grid shared style resolution + extended binding resolution
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39, "id": "d", "name": "PageModesAndGrid",
        "pages": [
            {"id": "p1", "name": "Light Page", "background": "#ffffff", "children": ["f1"], "variableModes": {"theme": "Light"}},
            {"id": "p2", "name": "Dark Page", "background": "#111111", "children": ["f2"], "variableModes": {"theme": "Dark"}}
        ],
        "designSystem": {
            "collections": {"theme": {"name": "Theme", "modes": ["Light", "Dark"], "defaultMode": "Light"}},
            "activeModes": {"theme": "Light"},
            "variables": {
                "shadowColor": {"name": "Shadow", "collection": "theme", "kind": "color", "scopes": ["EFFECT_COLOR"], "values": {"Light": "#112233", "Dark": "#445566"}},
                "blurRadius": {"name": "Blur", "collection": "theme", "kind": "number", "scopes": ["EFFECT_FLOAT"], "values": {"Light": 4.0, "Dark": 18.0}},
                "stopColor": {"name": "Stop", "collection": "theme", "kind": "color", "values": {"Light": "#ff0000", "Dark": "#00ff00"}}
            },
            "styles": {
                "g1": {"name": "12-col", "kind": "grid", "value": [{"axis": "column", "count": 12, "gutter": 16, "margin": 24, "color": "#ff0000", "visible": true, "opacity": 0.1}]}
            }
        },
        "nodes": {
            "f1": {"id": "f1", "kind": "frame", "width": 100, "height": 100,
                "fills": [{"id": "fill1", "kind": "linear", "color": "#000000", "stops": [{"offset": 0, "color": "#000000"}, {"offset": 1, "color": "#ffffff"}]}],
                "effects": [{"id": "fx1", "kind": "shadow", "visible": true, "radius": 1, "x": 0, "y": 2, "spread": 0, "color": "#000000", "opacity": 0.5}],
                "styleRefs": {"layoutGrids": "g1"},
                "bindings": {"effects.0.color": "shadowColor", "effects.0.radius": "blurRadius", "fills.0.stops.0.color": "stopColor"}},
            "f2": {"id": "f2", "kind": "frame", "width": 100, "height": 100,
                "effects": [{"id": "fx2", "kind": "shadow", "visible": true, "radius": 1, "x": 0, "y": 2, "spread": 0, "color": "#000000", "opacity": 0.5}],
                "bindings": {"effects.0.color": "shadowColor", "effects.0.radius": "blurRadius"}}
        }
    }))
    .unwrap();
    validate(&doc).unwrap();
    resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["f1"].effects[0].color, "#112233");
    assert_eq!(doc.nodes["f1"].effects[0].radius, 4.0);
    assert_eq!(doc.nodes["f1"].fills[0].stops[0].color, "#ff0000");
    assert_eq!(doc.nodes["f1"].layout_grids.len(), 1);
    assert_eq!(doc.nodes["f1"].layout_grids[0].count, 12);
    // Page 2 overrides activeModes (Light) with Dark without changing Page 1!
    assert_eq!(doc.nodes["f2"].effects[0].color, "#445566");
    assert_eq!(doc.nodes["f2"].effects[0].radius, 18.0);
}

#[test]
fn issue_413_shared_text_style_preserves_layer_wrap_and_box_layout_properties() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39,
        "id": "issue-413",
        "name": "Issue413",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["fixed_sketch", "fixed_standard", "single_line"]}],
        "designSystem": {
            "sketchContainers": {
                "sharedStyleFidelity": {
                    "sketch_body": {"color": "#555555"}
                }
            },
            "styles": {
                "sketch_body": {
                    "name": "Body",
                    "kind": "text",
                    "value": {
                        "fontId": "default",
                        "weight": 700.0,
                        "lineHeight": 1.3,
                        "paragraphSpacing": 10.0,
                        "fontSize": 13.0,
                        "wrap": false
                    }
                },
                "standard_heading": {
                    "name": "Heading",
                    "kind": "text",
                    "value": {
                        "fontId": "default",
                        "weight": 600.0,
                        "lineHeight": 1.4,
                        "fontSize": 18.0,
                        "wrap": false
                    }
                },
                "wrapped_style": {
                    "name": "LegacyWrapped",
                    "kind": "text",
                    "value": {
                        "fontId": "default",
                        "weight": 500.0,
                        "fontSize": 14.0,
                        "wrap": true
                    }
                }
            }
        },
        "nodes": {
            "fixed_sketch": {
                "id": "fixed_sketch",
                "kind": "text",
                "text": "Fixed-box paragraph with Sketch shared style",
                "width": 260.0,
                "height": 356.0,
                "fontSize": 12.0,
                "sizing": {"width": "fixed", "height": "fixed"},
                "styleRefs": {"textStyle": "sketch_body"},
                "textStyle": {
                    "fontId": "default",
                    "wrap": true,
                    "lineBoxBaseline": "nearest-point",
                    "truncation": "ending",
                    "maxLines": 12
                }
            },
            "fixed_standard": {
                "id": "fixed_standard",
                "kind": "text",
                "text": "Fixed-width paragraph with Figma/standard shared style",
                "width": 240.0,
                "height": 120.0,
                "fontSize": 12.0,
                "sizing": {"width": "fixed", "height": "hug"},
                "styleRefs": {"textStyle": "standard_heading"},
                "textStyle": {
                    "fontId": "default",
                    "wrap": true,
                    "wrapStyle": "pretty",
                    "truncation": "ending",
                    "maxLines": 3
                }
            },
            "single_line": {
                "id": "single_line",
                "kind": "text",
                "text": "Single-line auto-width label",
                "width": 120.0,
                "height": 20.0,
                "fontSize": 12.0,
                "sizing": {"width": "hug", "height": "hug"},
                "styleRefs": {"textStyle": "wrapped_style"},
                "textStyle": {
                    "fontId": "default",
                    "wrap": false
                }
            }
        }
    }))
    .unwrap();

    validate(&doc).unwrap();
    resolve(&mut doc).unwrap();

    let sketch = doc.nodes["fixed_sketch"].text_style.as_ref().unwrap();
    assert!(
        sketch.wrap,
        "Sketch shared style must not clobber fixed-box wrap=true"
    );
    assert_eq!(sketch.weight, 700.0);
    assert_eq!(sketch.paragraph_spacing, 10.0);
    assert_eq!(doc.nodes["fixed_sketch"].font_size, 13.0);
    assert_eq!(sketch.line_box_baseline, "nearest-point");
    assert_eq!(sketch.truncation, "ending");
    assert_eq!(sketch.max_lines, Some(12));

    let standard = doc.nodes["fixed_standard"].text_style.as_ref().unwrap();
    assert!(
        standard.wrap,
        "Standard shared text style must not clobber fixed-width wrap=true"
    );
    assert_eq!(standard.weight, 600.0);
    assert_eq!(doc.nodes["fixed_standard"].font_size, 18.0);
    assert_eq!(standard.wrap_style, "pretty");
    assert_eq!(standard.truncation, "ending");
    assert_eq!(standard.max_lines, Some(3));

    let single = doc.nodes["single_line"].text_style.as_ref().unwrap();
    assert!(
        !single.wrap,
        "Shared style with wrap=true must not force single-line layer to wrap"
    );
    assert_eq!(single.weight, 500.0);
    assert_eq!(doc.nodes["single_line"].font_size, 14.0);
}

#[test]
fn shared_text_style_typed_defaults_keep_presence_for_alignment_and_direction() {
    let mut style = crate::font::TextStyle::default();
    style.font_id = "body-font".into();
    style.weight = 700.0;
    style.align = "start".into();
    style.direction = "auto".into();
    let value = shared_text_style_value(&style).unwrap();
    let object = value.as_object().unwrap();
    for field in [
        "paragraphSpacing",
        "paragraphIndent",
        "fontId",
        "fallbacks",
        "weight",
        "lineHeight",
        "letterSpacing",
        "wrap",
        "align",
        "direction",
        "features",
        "variations",
        "writingMode",
    ] {
        assert!(object.contains_key(field), "missing {field}");
    }
    assert_eq!(value["align"], json!("start"));
    assert_eq!(value["direction"], json!("auto"));
    assert_eq!(value["writingMode"], json!("horizontal"));

    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42, "id": "d", "name": "SharedDefaults",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["t"]}],
        "nodes": {
            "t": {"id": "t", "kind": "text", "name": "Label", "text": "Hi", "fontSize": 16.0,
                "width": 80.0, "height": 24.0, "transform": [1, 0, 0, 1, 0, 0],
                "textStyle": {"align": "center", "direction": "rtl", "weight": 400},
                "fills": [{"kind": "solid", "color": "#111111"}],
                "styleRefs": {"textStyle": "ts1"}}
        },
        "designSystem": {"styles": {"ts1": {"name": "Body", "kind": "text", "value": value}}}
    }))
    .unwrap();
    validate(&doc).unwrap();
    resolve(&mut doc).unwrap();
    let resolved = doc.nodes["t"].text_style.as_ref().unwrap();
    assert_eq!(resolved.weight, 700.0);
    assert_eq!(resolved.align, "start");
    assert_eq!(resolved.direction, "auto");
}

#[test]
fn extended_variable_collections_inherit_override_and_resolve_across_levels() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42,
        "id": "ext-vars",
        "name": "Extended Collections",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["baseBox", "brandBox", "compactBox"]}],
        "nodes": {
            "baseBox": {
                "id": "baseBox", "kind": "rectangle", "name": "Base", "width": 100.0, "height": 40.0,
                "fills": [{"kind": "solid", "color": "#000000"}],
                "bindings": {"fills.0.color": "accent", "width": "spacing"}
            },
            "brandBox": {
                "id": "brandBox", "kind": "rectangle", "name": "Brand", "width": 100.0, "height": 40.0,
                "fills": [{"kind": "solid", "color": "#000000"}],
                "variableModes": {"brand": "Light"},
                "bindings": {"fills.0.color": "accent", "width": "spacing"}
            },
            "compactBox": {
                "id": "compactBox", "kind": "rectangle", "name": "Compact", "width": 100.0, "height": 40.0,
                "fills": [{"kind": "solid", "color": "#000000"}],
                "variableModes": {"compact": "Compact"},
                "bindings": {"fills.0.color": "accent", "width": "spacing"}
            }
        },
        "designSystem": {
            "collections": {
                "base": {"name": "Base", "modes": ["Light", "Dark"], "defaultMode": "Light"},
                "brand": {
                    "name": "Brand",
                    "modes": ["Light", "Dark"],
                    "defaultMode": "Light",
                    "extendsCollectionId": "base",
                    "overrides": {
                        "blue": {"Light": "#ff3300"}
                    }
                },
                "compact": {
                    "name": "Compact",
                    "modes": ["Light", "Compact"],
                    "defaultMode": "Light",
                    "extendsCollectionId": "brand",
                    "overrides": {
                        "spacing": {"Compact": 48.0}
                    }
                }
            },
            "activeModes": {"base": "Light", "brand": "Light", "compact": "Light"},
            "variables": {
                "blue": {
                    "name": "Color/Blue", "collection": "base", "kind": "color",
                    "values": {"Light": "#0055ff", "Dark": "#4488ff"}
                },
                "accent": {
                    "name": "Semantic/Accent", "collection": "base", "kind": "color",
                    "values": {"Light": {"alias": "blue"}, "Dark": {"alias": "blue"}}
                },
                "spacing": {
                    "name": "Spacing/MD", "collection": "base", "kind": "number",
                    "values": {"Light": 120.0, "Dark": 140.0}
                }
            },
            "styles": {},
            "libraries": {}
        }
    }))
    .unwrap();

    validate(&doc).unwrap();
    let sys = doc.design_system.as_ref().unwrap();
    // Direct collection-scoped resolution matches TS semantics:
    // - brand Light overrides blue -> accent follows to #ff3300
    // - brand Dark inherits base Dark -> #4488ff
    assert_eq!(
        value_in_collection(
            sys,
            "brand",
            "accent",
            &BTreeMap::from([("brand".into(), "Light".into())])
        )
        .unwrap(),
        json!("#ff3300")
    );
    assert_eq!(
        value_in_collection(
            sys,
            "brand",
            "accent",
            &BTreeMap::from([("brand".into(), "Dark".into())])
        )
        .unwrap(),
        json!("#4488ff")
    );
    // - compact Compact mode has no brand override for "Compact" -> falls back to brand defaultMode ("Light") -> #ff3300!
    assert_eq!(
        value_in_collection(
            sys,
            "compact",
            "accent",
            &BTreeMap::from([("compact".into(), "Compact".into())])
        )
        .unwrap(),
        json!("#ff3300")
    );
    assert_eq!(
        value_in_collection(
            sys,
            "compact",
            "spacing",
            &BTreeMap::from([("compact".into(), "Compact".into())])
        )
        .unwrap(),
        json!(48.0)
    );

    // Effective variable listing reports inherited vs overridden metadata.
    let eff = list_effective_variables_for_collection(sys, "compact").unwrap();
    assert_eq!(eff.len(), 3);
    let spacing_eff = eff.iter().find(|e| e.id == "spacing").unwrap();
    assert!(spacing_eff.inherited && spacing_eff.overridden);
    assert_eq!(spacing_eff.overridden_modes, vec!["Compact"]);
    assert_eq!(spacing_eff.effective_values["Compact"], json!(48.0));
    assert_eq!(spacing_eff.effective_values["Light"], json!(120.0));

    // Document resolution applies node-level extended collection modes cleanly!
    resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["baseBox"].fills[0].color, "#0055ff");
    assert_eq!(doc.nodes["baseBox"].width, 120.0);
    assert_eq!(doc.nodes["brandBox"].fills[0].color, "#ff3300");
    assert_eq!(doc.nodes["brandBox"].width, 120.0);
    assert_eq!(doc.nodes["compactBox"].fills[0].color, "#ff3300");
    assert_eq!(doc.nodes["compactBox"].width, 48.0);
}

#[test]
fn extended_variable_collections_fail_closed_on_cycles_depth_missing_parent_unknown_fields_and_bad_overrides()
 {
    // Unknown field on collection fails serde deserialization (deny_unknown_fields).
    let unknown_field = serde_json::from_value::<Collection>(json!({
        "name": "Bad", "modes": ["Light"], "defaultMode": "Light", "rogueField": true
    }));
    assert!(unknown_field.is_err());

    let mut sys = DesignSystem::default();
    sys.collections.insert(
        "base".into(),
        Collection {
            hidden_from_publishing: false,
            name: "Base".into(),
            modes: vec!["Light".into()],
            default_mode: "Light".into(),
            extends_collection_id: None,
            overrides: BTreeMap::new(),
        },
    );
    sys.active_modes.insert("base".into(), "Light".into());
    sys.variables.insert(
        "v1".into(),
        Variable {
            hidden_from_publishing: false,
            name: "V1".into(),
            collection: "base".into(),
            kind: "color".into(),
            values: BTreeMap::from([("Light".into(), json!("#112233"))]),
            scopes: None,
            description: String::new(),
            code_syntax: Default::default(),
        },
    );
    sys.variables.insert(
        "v2".into(),
        Variable {
            hidden_from_publishing: false,
            name: "V2".into(),
            collection: "base".into(),
            kind: "color".into(),
            values: BTreeMap::from([("Light".into(), json!({"alias": "v1"}))]),
            scopes: None,
            description: String::new(),
            code_syntax: Default::default(),
        },
    );

    // Self-extension fails closed.
    let mut self_sys = sys.clone();
    self_sys
        .collections
        .get_mut("base")
        .unwrap()
        .extends_collection_id = Some("base".into());
    assert!(validate_collection_inheritance(&self_sys).is_err());

    // Missing parent fails closed.
    let mut missing_sys = sys.clone();
    missing_sys.collections.insert(
        "child".into(),
        Collection {
            hidden_from_publishing: false,
            name: "Child".into(),
            modes: vec!["Light".into()],
            default_mode: "Light".into(),
            extends_collection_id: Some("nope".into()),
            overrides: BTreeMap::new(),
        },
    );
    assert!(validate_collection_inheritance(&missing_sys).is_err());

    // 2-node inheritance cycle fails closed.
    let mut cycle_sys = sys.clone();
    cycle_sys.collections.insert(
        "a".into(),
        Collection {
            hidden_from_publishing: false,
            name: "A".into(),
            modes: vec!["Light".into()],
            default_mode: "Light".into(),
            extends_collection_id: Some("b".into()),
            overrides: BTreeMap::new(),
        },
    );
    cycle_sys.collections.insert(
        "b".into(),
        Collection {
            hidden_from_publishing: false,
            name: "B".into(),
            modes: vec!["Light".into()],
            default_mode: "Light".into(),
            extends_collection_id: Some("a".into()),
            overrides: BTreeMap::new(),
        },
    );
    assert!(validate_collection_inheritance(&cycle_sys).is_err());

    // Depth limit: 16 hops allowed, 17th rejected.
    let mut deep_sys = sys.clone();
    let mut prev = "base".to_string();
    for i in 1..=MAX_COLLECTION_INHERITANCE_DEPTH {
        let next_id = format!("level_{i}");
        create_extended_collection(
            &mut deep_sys,
            &prev,
            next_id.clone(),
            format!("Level {i}"),
            None,
        )
        .unwrap();
        prev = next_id;
    }
    assert!(validate_collection_inheritance(&deep_sys).is_ok());
    assert!(
        create_extended_collection(
            &mut deep_sys,
            &prev,
            "level_17".into(),
            "Level 17".into(),
            None
        )
        .is_err()
    );

    // Override helpers: valid set + clear works, alias cycle via override is rejected atomically.
    let mut ov_sys = sys.clone();
    create_extended_collection(&mut ov_sys, "base", "child".into(), "Child".into(), None).unwrap();
    set_collection_override(&mut ov_sys, "child", "v1", "Light", json!("#ff0000")).unwrap();
    assert_eq!(
        value_in_collection(&ov_sys, "child", "v1", &BTreeMap::new()).unwrap(),
        json!("#ff0000")
    );
    // Overriding v1 to alias v2 (which aliases v1) creates an alias cycle -> rejected without losing prior override!
    assert!(
        set_collection_override(&mut ov_sys, "child", "v1", "Light", json!({"alias": "v2"}))
            .is_err()
    );
    assert_eq!(
        value_in_collection(&ov_sys, "child", "v1", &BTreeMap::new()).unwrap(),
        json!("#ff0000")
    );
    assert!(clear_collection_override(&mut ov_sys, "child", "v1", Some("Light")).unwrap());
    assert!(ov_sys.collections["child"].overrides.is_empty());
    assert_eq!(
        value_in_collection(&ov_sys, "child", "v1", &BTreeMap::new()).unwrap(),
        json!("#112233")
    );

    // Overrides without extendsCollectionId fail closed.
    let mut bad_ov = sys.clone();
    bad_ov
        .collections
        .get_mut("base")
        .unwrap()
        .overrides
        .insert(
            "v1".into(),
            BTreeMap::from([("Light".into(), json!("#ffffff"))]),
        );
    assert!(validate_collection_inheritance(&bad_ov).is_err());
}

#[test]
fn corner_radius_number_binding_writes_radii_for_rounded_layers_and_scalar_for_polygons() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42, "id": "d", "name": "CornerBinding",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["rect", "frame", "section", "poly"]}],
        "nodes": {
            "rect": {"id": "rect", "kind": "rectangle", "name": "Rect", "width": 80.0, "height": 40.0, "transform": [1,0,0,1,0,0], "bindings": {"cornerRadius": "r"}},
            "frame": {"id": "frame", "kind": "frame", "name": "Frame", "width": 80.0, "height": 40.0, "transform": [1,0,0,1,100,0], "bindings": {"cornerRadius": "r"}},
            "section": {"id": "section", "kind": "section", "name": "Section", "width": 80.0, "height": 40.0, "transform": [1,0,0,1,200,0], "bindings": {"cornerRadius": "r"}},
            "poly": {"id": "poly", "kind": "polygon", "name": "Poly", "width": 80.0, "height": 40.0, "transform": [1,0,0,1,300,0], "points": 5, "bindings": {"cornerRadius": "r"}}
        },
        "designSystem": {
            "collections": {"c": {"name": "Tokens", "modes": ["Default"], "defaultMode": "Default"}},
            "activeModes": {"c": "Default"},
            "variables": {"r": {"name": "Radius", "collection": "c", "kind": "number", "values": {"Default": 12.0}}},
            "styles": {}
        }
    })).unwrap();
    validate(&doc).unwrap();
    resolve(&mut doc).unwrap();
    validate(&doc).unwrap();
    assert_eq!(doc.nodes["rect"].radii, [12.0; 4]);
    assert_eq!(doc.nodes["frame"].radii, [12.0; 4]);
    assert_eq!(doc.nodes["section"].radii, [12.0; 4]);
    assert_eq!(doc.nodes["rect"].corner_radius, 0.0);
    assert_eq!(doc.nodes["poly"].corner_radius, 12.0);
}

#[test]
fn extended_collection_alias_second_hop_and_document_active_modes_resolve() {
    let system: DesignSystem = serde_json::from_value(json!({
        "collections": {
            "base_a": {"name": "Base A", "modes": ["Light", "Dark"], "defaultMode": "Light"},
            "child_a": {"name": "Child A", "modes": ["Light", "Dark"], "defaultMode": "Light", "extendsCollectionId": "base_a"},
            "base_b": {"name": "Base B", "modes": ["Light", "Dark"], "defaultMode": "Light"},
            "child_b": {
                "name": "Child B", "modes": ["Light", "Dark"], "defaultMode": "Light", "extendsCollectionId": "base_b",
                "overrides": {"semantic_b": {"Dark": "#00ff00"}}
            }
        },
        "activeModes": {"base_a": "Light", "child_a": "Dark", "base_b": "Light", "child_b": "Dark"},
        "variables": {
            "semantic_a": {"name": "A", "collection": "base_a", "kind": "color", "values": {"Light": {"alias": "semantic_b"}, "Dark": {"alias": "semantic_b"}}},
            "semantic_b": {"name": "B", "collection": "base_b", "kind": "color", "values": {"Light": "#0000ff", "Dark": "#0000ff"}}
        },
        "styles": {}
    })).unwrap();
    // Second alias hop lands in another collection and must still honor its
    // active extended collection override instead of falling back to base_b.
    let modes = system.active_modes.clone();
    assert_eq!(
        value(&system, "semantic_a", &modes).unwrap(),
        json!("#00ff00")
    );

    let mut plain: DesignSystem = serde_json::from_value(json!({
        "collections": {
            "base": {"name": "Base", "modes": ["Light", "Dark"], "defaultMode": "Light"},
            "brand": {
                "name": "Brand", "modes": ["Light", "Dark"], "defaultMode": "Light", "extendsCollectionId": "base",
                "overrides": {"blue": {"Dark": "#ff3300"}}
            }
        },
        "activeModes": {"base": "Light", "brand": "Light"},
        "variables": {"blue": {"name": "Blue", "collection": "base", "kind": "color", "values": {"Light": "#0055ff", "Dark": "#4488ff"}}},
        "styles": {}
    })).unwrap();
    // A default extended mode in activeModes does not shadow the base collection.
    let default_modes = plain.active_modes.clone();
    assert_eq!(
        value(&plain, "blue", &default_modes).unwrap(),
        json!("#0055ff")
    );
    // Selecting a non-default extended document mode applies its override.
    plain.active_modes.insert("brand".into(), "Dark".into());
    let selected = plain.active_modes.clone();
    assert_eq!(value(&plain, "blue", &selected).unwrap(), json!("#ff3300"));
}

#[test]
fn sketch_layout_receipts_without_design_system_resolve_but_real_bindings_fail_closed() {
    for key in [
        crate::sketch_smart_layout::MODEL_BINDING,
        "sketchLegacyConstraints",
        "sketchFixedUnpinnedAxes",
        "sketchStack",
        "sketchModernLayout",
        "sketchSourceTransform",
    ] {
        let mut bindings = serde_json::Map::new();
        bindings.insert(key.into(), json!("true"));
        let node = json!({
            "id": "n", "kind": "frame", "width": 100., "height": 80.,
            "bindings": bindings
        });
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 42, "id": "d", "name": "Sketch receipt",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["n"]}],
            "nodes": {"n": node}
        }))
        .unwrap();
        validate(&doc).unwrap();
        let mut resolved = doc;
        resolve(&mut resolved).unwrap();
        assert_eq!(resolved.nodes["n"].bindings[key], "true");

        let mut node: crate::scene::Node = serde_json::from_value(json!({
            "id": "n", "kind": "frame", "width": 100., "height": 80.,
            "bindings": { (key): "true" }
        }))
        .unwrap();
        resolve_node(None, &mut node, &Modes::default(), |_| false).unwrap();
        assert_eq!(node.bindings[key], "true");
    }

    for bindings in [
        json!({"width": "v"}),
        json!({"sketchStack": "true", "width": "v"}),
        json!({"sketchFixedUnpinnedAxes": "[true,true]", "fills.0.color": "brand"}),
    ] {
        let mut node: crate::scene::Node = serde_json::from_value(json!({
            "id": "n", "kind": "frame", "width": 100., "height": 80.,
            "bindings": bindings
        }))
        .unwrap();
        assert_eq!(
            resolve_node(None, &mut node, &Modes::default(), |_| false).unwrap_err(),
            "Bindings require a design system"
        );
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 42, "id": "d", "name": "Real binding",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["n"]}],
            "nodes": {"n": {
                "id": "n", "kind": "frame", "width": 100., "height": 80.,
                "bindings": bindings
            }}
        }))
        .unwrap();
        assert_eq!(
            validate(&doc).unwrap_err(),
            "Bindings require a design system"
        );
    }

    for extra in [
        json!({"styleRefs": {"fills": "style"}}),
        json!({"variableModes": {"collection": "mode"}}),
    ] {
        let mut value = json!({
            "id": "n", "kind": "frame", "width": 100., "height": 80.,
            "bindings": {"sketchStack": "true"}
        });
        for (field, field_value) in extra.as_object().unwrap() {
            value[field] = field_value.clone();
        }
        let mut node: crate::scene::Node = serde_json::from_value(value).unwrap();
        assert_eq!(
            resolve_node(None, &mut node, &Modes::default(), |_| false).unwrap_err(),
            "Bindings require a design system"
        );
    }
}

#[test]
fn sketch_layout_receipts_coexist_with_resolvable_variable_bindings() {
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42, "id": "d", "name": "Sketch receipts with variables",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["n"]}],
        "nodes": {
            "n": {
                "id": "n", "kind": "rectangle", "width": 10., "height": 20.,
                "bindings": {
                    "width": "v",
                    "sketchStack": "true",
                    "sketchFixedUnpinnedAxes": "[true,true]"
                }
            }
        },
        "designSystem": {
            "collections": {"c": {"name": "Theme", "modes": ["Default"], "defaultMode": "Default"}},
            "activeModes": {"c": "Default"},
            "variables": {"v": {"name": "Width", "collection": "c", "kind": "number", "values": {"Default": 120.}}},
            "styles": {}
        }
    }))
    .unwrap();
    validate(&doc).unwrap();
    resolve(&mut doc).unwrap();
    validate(&doc).unwrap();
    let node = &doc.nodes["n"];
    assert_eq!(node.width, 120.);
    assert_eq!(node.bindings["width"], "v");
    assert_eq!(node.bindings["sketchStack"], "true");
    assert_eq!(node.bindings["sketchFixedUnpinnedAxes"], "[true,true]");
}

#[test]
fn opacity_variable_bindings_resolve_raw_values_and_percent_scaling_stays_at_fig_import() {
    // Percent opacity is a FIG import convention, decided by the importer
    // from the trusted variableConsumptionMap. Generic resolution never
    // guesses from the value's magnitude: the authored variable value lands
    // unchanged, and an out-of-range opacity fails validation explicitly.
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42, "id": "d", "name": "OpacityScale",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["pct", "subtle", "unit"]}],
        "nodes": {
            "pct": {
                "id": "pct", "kind": "rectangle", "width": 50., "height": 50.,
                "fills": [{"kind": "solid", "color": "#112233", "opacity": 1.}],
                "bindings": {"opacity": "halfPct#fig-opacity", "fills.0.opacity": "halfPct#fig-opacity"}
            },
            "subtle": {
                "id": "subtle", "kind": "rectangle", "width": 50., "height": 50.,
                "variableModes": {"c": "Low"},
                "bindings": {"opacity": "mixedPct#fig-opacity"}
            },
            "unit": {
                "id": "unit", "kind": "rectangle", "width": 50., "height": 50.,
                "bindings": {"opacity": "halfUnit#fig-opacity"}
            }
        },
        "designSystem": {
            "collections": {"c": {"name": "Theme", "modes": ["Default", "Low"], "defaultMode": "Default"}},
            "activeModes": {"c": "Default"},
            "variables": {
                "halfPct#fig-opacity": {"name": "Half", "collection": "c", "kind": "number", "values": {"Default": 50., "Low": 25.}},
                "mixedPct#fig-opacity": {"name": "Subtle", "collection": "c", "kind": "number", "values": {"Default": 50., "Low": 1.}},
                "halfUnit#fig-opacity": {"name": "Legacy", "collection": "c", "kind": "number", "values": {"Default": 0.5, "Low": 0.25}}
            },
            "styles": {}
        }
    }))
    .unwrap();
    validate(&doc).unwrap();
    resolve(&mut doc).unwrap();
    assert!((doc.nodes["pct"].opacity - 50.).abs() < 1e-9);
    assert!((doc.nodes["pct"].fills[0].opacity - 50.).abs() < 1e-9);
    assert_eq!(doc.nodes["subtle"].opacity, 1.);
    assert!((doc.nodes["unit"].opacity - 0.5).abs() < 1e-9);
    assert!(doc.validate().is_err(), "opacity 50 is out of range");
}

fn component_set_modes_fixture() -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 6, "id": "d", "name": "Component set modes",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff",
            "variableModes": {"theme": "Light"},
            "children": ["set", "main", "light", "other"]}],
        "designSystem": {
            "collections": {"theme": {"name": "Theme", "modes": ["Light", "Dark"], "defaultMode": "Light"}},
            "activeModes": {"theme": "Light"},
            "variables": {
                "size": {"name": "Size", "collection": "theme", "kind": "number", "values": {"Light": 20, "Dark": 80}},
                "tint": {"name": "Tint", "collection": "theme", "kind": "color", "values": {"Light": "#112233", "Dark": "#ffcc00"}},
                "label": {"name": "Label", "collection": "theme", "kind": "string", "values": {"Light": "Light", "Dark": "Dark"}},
                "flag": {"name": "Flag", "collection": "theme", "kind": "boolean", "values": {"Light": false, "Dark": true}}
            },
            "styles": {}
        },
        "nodes": {
            "set": {"id": "set", "kind": "section", "width": 420, "height": 200,
                "componentSet": true, "variableModes": {"theme": "Dark"},
                "children": ["variant", "lightVariant"]},
            "variant": {"id": "variant", "kind": "frame", "width": 100, "height": 100,
                "component": {"variants": {"State": "Default"}, "properties": {
                    "show": {"name": "Show", "kind": "boolean", "targetKey": "box", "defaultValue": false}
                }},
                "children": ["box", "label"]},
            "lightVariant": {"id": "lightVariant", "kind": "frame", "width": 100, "height": 100,
                "component": {"variants": {"State": "Light"}, "properties": {}},
                "variableModes": {"theme": "Light"},
                "children": ["lightBox"]},
            "box": {"id": "box", "kind": "rectangle", "width": 10, "height": 10,
                "fills": [{"kind": "solid", "color": "#000000"}],
                "bindings": {"width": "size", "fills.0.color": "tint"}},
            "label": {"id": "label", "kind": "text", "width": 40, "height": 20,
                "text": "x", "fontSize": 16, "bindings": {"text": "label"}},
            "lightBox": {"id": "lightBox", "kind": "rectangle", "width": 10, "height": 10,
                "fills": [{"kind": "solid", "color": "#000000"}],
                "bindings": {"width": "size", "fills.0.color": "tint"}},
            "main": {"id": "main", "kind": "frame", "width": 100, "height": 100,
                "instance": {"componentId": "variant", "overrides": {}}},
            "light": {"id": "light", "kind": "frame", "width": 100, "height": 100,
                "instance": {"componentId": "lightVariant", "overrides": {}}},
            "other": {"id": "other", "kind": "frame", "width": 100, "height": 100,
                "instance": {"componentId": "variant", "overrides": {}}}
        }
    }))
    .unwrap()
}

fn generated_child<'a>(doc: &'a Document, owner: &str, key: &str) -> &'a Node {
    doc.nodes
        .values()
        .find(|n| {
            n.instance_origin
                .as_ref()
                .is_some_and(|o| o.owner == owner && o.key == key)
        })
        .unwrap()
}

fn mode_selection(modes: &Modes, collection: &str) -> Option<String> {
    let mut current = modes.0.as_deref();
    while let Some(scope) = current {
        if let Some(mode) = scope.selections.get(collection) {
            return Some(mode.clone());
        }
        current = scope.parent.0.as_deref();
    }
    None
}

#[test]
fn component_set_modes_propagate_to_instances_and_preserve_variant_and_override_precedence() {
    let mut doc = component_set_modes_fixture();
    let contexts = node_mode_contexts(&doc).unwrap();
    assert_eq!(
        mode_selection(&contexts["main"].effective, "theme").as_deref(),
        Some("Dark")
    );
    assert_eq!(
        mode_selection(&contexts["main"].inherited, "theme").as_deref(),
        Some("Light")
    );
    assert_eq!(
        mode_selection(&contexts["light"].effective, "theme").as_deref(),
        Some("Light")
    );

    resolve(&mut doc).unwrap();
    let box_node = generated_child(&doc, "main", "box");
    assert_eq!(box_node.width, 80.);
    assert_eq!(box_node.fills[0].color, "#ffcc00");
    assert_eq!(generated_child(&doc, "main", "label").text, "Dark");
    let light_box = generated_child(&doc, "light", "lightBox");
    assert_eq!(light_box.width, 20.);
    assert_eq!(light_box.fills[0].color, "#112233");

    // Variant swap targets another variant's own mode over the same set default.
    doc.nodes
        .get_mut("other")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .component_id = "lightVariant".into();
    resolve(&mut doc).unwrap();
    assert_eq!(generated_child(&doc, "other", "lightBox").width, 20.);

    // Instance root overrides replace set + template modes; child overrides
    // layer over the replacement.
    let main_overrides = &mut doc
        .nodes
        .get_mut("main")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides;
    main_overrides.insert(
        "$root".into(),
        serde_json::from_value(json!({"variableModes": {"theme": "Light"}})).unwrap(),
    );
    resolve(&mut doc).unwrap();
    assert_eq!(generated_child(&doc, "main", "box").width, 20.);
    doc.nodes
        .get_mut("main")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .insert(
            "label".into(),
            serde_json::from_value(json!({"variableModes": {"theme": "Dark"}})).unwrap(),
        );
    resolve(&mut doc).unwrap();
    assert_eq!(generated_child(&doc, "main", "label").text, "Dark");

    // Clearing overrides and the set selection restores page/doc inheritance;
    // an explicit set mode still beats the page selection.
    doc.nodes
        .get_mut("main")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .clear();
    doc.nodes.get_mut("set").unwrap().variable_modes.clear();
    doc.pages[0]
        .variable_modes
        .insert("theme".into(), "Dark".into());
    resolve(&mut doc).unwrap();
    assert_eq!(generated_child(&doc, "main", "box").width, 80.);
    doc.nodes
        .get_mut("set")
        .unwrap()
        .variable_modes
        .insert("theme".into(), "Light".into());
    resolve(&mut doc).unwrap();
    let box_node = generated_child(&doc, "main", "box");
    assert_eq!(box_node.width, 20.);
    assert_eq!(box_node.fills[0].color, "#112233");
}

#[test]
fn component_set_modes_feed_component_override_binding_resolution() {
    let mut doc = component_set_modes_fixture();
    doc.nodes
        .get_mut("main")
        .unwrap()
        .bindings
        .insert("componentOverrides.show".into(), "flag".into());
    resolve(&mut doc).unwrap();
    assert!(generated_child(&doc, "main", "box").visible);
    assert_eq!(
        doc.nodes["main"].instance.as_ref().unwrap().property_values["show"],
        json!(true)
    );
    doc.nodes.get_mut("set").unwrap().variable_modes.clear();
    resolve(&mut doc).unwrap();
    assert!(!generated_child(&doc, "main", "box").visible);
    assert_eq!(
        doc.nodes["main"].instance.as_ref().unwrap().property_values["show"],
        json!(false)
    );
}

#[test]
fn glass_noise_texture_variable_bindings_validate_scope_and_resolve() {
    let numeric = [
        "effects.0.glass.depth",
        "effects.0.glass.splay",
        "effects.0.glass.refraction",
        "effects.0.glass.dispersion",
        "effects.0.glass.lightAngle",
        "effects.0.glass.lightIntensity",
        "effects.0.amount",
        "effects.0.opacity",
        "effects.0.noise.density",
        "effects.0.noise.noiseSize",
        "effects.0.texture.noiseSize",
    ];
    for path in numeric {
        assert!(valid_property(path), "{path}");
        assert_eq!(binding_kind(path), Some("number"), "{path}");
        assert!(binding_accepts(path, "number"), "{path}");
        assert!(!binding_accepts(path, "color"), "{path}");
        assert!(scope_allows(
            Some(&vec!["EFFECT_FLOAT".into()]),
            path
        ));
    }
    let tint = "effects.0.glass.tintColor";
    assert!(valid_property(tint));
    assert_eq!(binding_kind(tint), Some("color"));
    assert!(binding_accepts(tint, "color"));
    assert!(!binding_accepts(tint, "number"));
    assert!(scope_allows(Some(&vec!["EFFECT_COLOR".into()]), tint));
    assert!(!valid_property("effects.0.glass.bevelSize"));
    assert!(!valid_property("effects.0.noise.amount"));
    assert!(!valid_property("effects.16.glass.depth"));
    assert!(!valid_property("effects.0.glass.tintColor.extra"));

    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 39, "id": "issue-5859", "name": "Effect material variables",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["glass", "noise", "texture", "styled"]}],
        "designSystem": {
            "collections": {"theme": {"name": "Theme", "modes": ["Light", "Dark"], "defaultMode": "Light"}},
            "activeModes": {"theme": "Light"},
            "variables": {
                "tint": {"name": "Tint", "collection": "theme", "kind": "color", "scopes": ["EFFECT_COLOR"], "values": {"Light": "#112233", "Dark": "#445566"}},
                "depth": {"name": "Depth", "collection": "theme", "kind": "number", "scopes": ["EFFECT_FLOAT"], "values": {"Light": 24, "Dark": 30}},
                "splay": {"name": "Splay", "collection": "theme", "kind": "number", "values": {"Light": 0.25, "Dark": 0.5}},
                "refraction": {"name": "Refraction", "collection": "theme", "kind": "number", "values": {"Light": 0.7, "Dark": 0.8}},
                "dispersion": {"name": "Dispersion", "collection": "theme", "kind": "number", "values": {"Light": 0.2, "Dark": 0.3}},
                "angle": {"name": "Light angle", "collection": "theme", "kind": "number", "values": {"Light": 30, "Dark": 60}},
                "intensity": {"name": "Light intensity", "collection": "theme", "kind": "number", "values": {"Light": 0.8, "Dark": 0.9}},
                "amount": {"name": "Amount", "collection": "theme", "kind": "number", "values": {"Light": 18, "Dark": 20}},
                "density": {"name": "Density", "collection": "theme", "kind": "number", "values": {"Light": 0.6, "Dark": 0.4}},
                "noiseSize": {"name": "Noise size", "collection": "theme", "kind": "number", "values": {"Light": 9, "Dark": 11}},
                "textureSize": {"name": "Texture size", "collection": "theme", "kind": "number", "values": {"Light": 12, "Dark": 16}},
                "opacity": {"name": "Effect opacity", "collection": "theme", "kind": "number", "values": {"Light": 0.4, "Dark": 0.6}}
            },
            "styles": {
                "glassStyle": {
                    "name": "Glass style", "kind": "effect",
                    "value": [{
                        "id": "style-glass", "kind": "glass", "visible": true, "radius": 4,
                        "color": "#000000", "opacity": 1, "amount": 0,
                        "glass": {"depth": 8, "refraction": 0.5, "dispersion": 0.3, "lightAngle": 45, "lightIntensity": 0.5}
                    }],
                    "bindings": {
                        "effects.0.glass.depth": "depth",
                        "effects.0.glass.splay": "splay",
                        "effects.0.glass.tintColor": "tint"
                    }
                }
            }
        },
        "nodes": {
            "glass": {
                "id": "glass", "kind": "rectangle", "width": 100, "height": 80,
                "effects": [{
                    "id": "fx-glass", "kind": "glass", "visible": true, "radius": 6,
                    "color": "#000000", "opacity": 1, "amount": 0,
                    "glass": {"depth": 8, "refraction": 0.5, "dispersion": 0.3, "lightAngle": 45, "lightIntensity": 0.5}
                }],
                "bindings": {
                    "effects.0.glass.depth": "depth",
                    "effects.0.glass.splay": "splay",
                    "effects.0.glass.refraction": "refraction",
                    "effects.0.glass.dispersion": "dispersion",
                    "effects.0.glass.lightAngle": "angle",
                    "effects.0.glass.lightIntensity": "intensity",
                    "effects.0.glass.tintColor": "tint",
                    "effects.0.amount": "amount",
                    "effects.0.opacity": "opacity"
                }
            },
            "noise": {
                "id": "noise", "kind": "rectangle", "width": 100, "height": 80,
                "effects": [{
                    "id": "fx-noise", "kind": "noise", "visible": true, "radius": 0,
                    "color": "#172033", "opacity": 0.5, "amount": 0.5,
                    "noise": {"mode": "monotone", "density": 0.5, "noiseSize": [4, 4], "seed": 1}
                }],
                "bindings": {
                    "effects.0.noise.density": "density",
                    "effects.0.noise.noiseSize": "noiseSize",
                    "effects.0.opacity": "opacity"
                }
            },
            "texture": {
                "id": "texture", "kind": "rectangle", "width": 100, "height": 80,
                "effects": [{
                    "id": "fx-texture", "kind": "texture", "visible": true, "radius": 2,
                    "color": "#000000", "opacity": 1, "amount": 0,
                    "texture": {"noiseSize": [8, 8], "clipToShape": true}
                }],
                "bindings": {
                    "effects.0.texture.noiseSize": "textureSize",
                    "effects.0.opacity": "opacity"
                }
            },
            "styled": {
                "id": "styled", "kind": "rectangle", "width": 100, "height": 80,
                "styleRefs": {"effects": "glassStyle"}, "effects": []
            }
        }
    }))
    .unwrap();
    validate(&doc).unwrap();
    resolve(&mut doc).unwrap();
    let glass = doc.nodes["glass"].effects[0].glass.as_ref().unwrap();
    assert_eq!(glass.depth, 24.);
    assert_eq!(glass.splay, Some(0.25));
    assert_eq!(glass.refraction, 0.7);
    assert_eq!(glass.dispersion, 0.2);
    assert_eq!(glass.light_angle, 30.);
    assert_eq!(glass.light_intensity, 0.8);
    assert_eq!(glass.tint_color.as_deref(), Some("#112233"));
    assert_eq!(doc.nodes["glass"].effects[0].amount, 18.);
    assert_eq!(doc.nodes["glass"].effects[0].opacity, 0.4);
    assert_eq!(doc.nodes["glass"].effects[0].color, "#112233");
    let noise = doc.nodes["noise"].effects[0].noise.as_ref().unwrap();
    assert_eq!(noise.density, 0.6);
    assert_eq!(noise.noise_size, [9., 9.]);
    assert_eq!(doc.nodes["noise"].effects[0].amount, 0.6);
    assert_eq!(doc.nodes["noise"].effects[0].opacity, 0.4);
    let texture = doc.nodes["texture"].effects[0].texture.as_ref().unwrap();
    assert_eq!(texture.noise_size, [12., 12.]);
    assert_eq!(doc.nodes["texture"].effects[0].opacity, 0.4);
    let styled = doc.nodes["styled"].effects[0].glass.as_ref().unwrap();
    assert_eq!(styled.depth, 24.);
    assert_eq!(styled.splay, Some(0.25));
    assert_eq!(styled.tint_color.as_deref(), Some("#112233"));

    let archive = crate::fig::export_fig(&doc).unwrap();
    let mut reopened = crate::fig::import_fig_native(&archive).unwrap();
    reopened.validate().unwrap();
    resolve(&mut reopened).unwrap();
    let reopened_system = reopened.design_system.as_ref().unwrap();
    let variable_name = |id: &str| reopened_system.variables[id].name.as_str();
    let reopened_glass_node = reopened
        .nodes
        .values()
        .find(|node| node.bindings.contains_key("effects.0.glass.lightAngle"))
        .expect("glass node with restored bindings");
    assert_eq!(
        variable_name(&reopened_glass_node.bindings["effects.0.glass.lightAngle"]),
        "Light angle"
    );
    assert_eq!(
        variable_name(&reopened_glass_node.bindings["effects.0.glass.depth"]),
        "Depth"
    );
    assert_eq!(
        variable_name(&reopened_glass_node.bindings["effects.0.glass.tintColor"]),
        "Tint"
    );
    let reopened_noise_node = reopened
        .nodes
        .values()
        .find(|node| node.bindings.contains_key("effects.0.noise.noiseSize"))
        .expect("noise node with restored bindings");
    assert_eq!(
        variable_name(&reopened_noise_node.bindings["effects.0.noise.noiseSize"]),
        "Noise size"
    );
    let reopened_texture_node = reopened
        .nodes
        .values()
        .find(|node| node.bindings.contains_key("effects.0.texture.noiseSize"))
        .expect("texture node with restored bindings");
    assert_eq!(
        variable_name(&reopened_texture_node.bindings["effects.0.texture.noiseSize"]),
        "Texture size"
    );
    let reopened_glass = reopened_glass_node.effects[0]
        .glass
        .as_ref()
        .expect("glass parameters");
    assert!((reopened_glass.depth - 24.).abs() < 1e-6);
    assert!((reopened_glass.splay.unwrap_or(0.) - 0.25).abs() < 1e-6);
    assert!((reopened_glass.light_angle - 30.).abs() < 1e-6);
    assert_eq!(reopened_glass.tint_color.as_deref(), Some("#112233"));
    assert!((reopened_glass_node.effects[0].amount - 18.).abs() < 1e-6);
    assert!((reopened_glass_node.effects[0].opacity - 0.4).abs() < 1e-6);
    let reopened_noise = reopened_noise_node.effects[0]
        .noise
        .as_ref()
        .expect("noise parameters");
    assert!((reopened_noise.density - 0.6).abs() < 1e-6);
    assert_eq!(reopened_noise.noise_size, [9., 9.]);
    let reopened_texture = reopened_texture_node.effects[0]
        .texture
        .as_ref()
        .expect("texture parameters");
    assert_eq!(reopened_texture.noise_size, [12., 12.]);
    let reopened_style = reopened_system
        .styles
        .values()
        .find(|style| style.name == "Glass style")
        .expect("glass effect style");
    assert_eq!(
        variable_name(&reopened_style.bindings["effects.0.glass.depth"]),
        "Depth"
    );
}

#[test]
fn text_path_source_binding_coexists_with_variables_and_shared_styles_and_unknown_keys_fail_closed()
{
    let key = crate::sketch_keys::TEXT_PATH_SOURCE;
    let source_shape = json!({
        "id": "shape-1", "kind": "ellipse", "width": 120., "height": 120.,
        "fills": [{"kind": "solid", "color": "#cccccc"}]
    });
    let text_path_node = |extra_bindings: serde_json::Map<String, Value>,
                          style_refs: serde_json::Value| {
        let mut bindings = serde_json::Map::new();
        bindings.insert(key.into(), json!("shape-1"));
        bindings.extend(extra_bindings);
        json!({
            "id": "path-text", "kind": "text", "width": 120., "height": 120.,
            "text": "Curved label",
            "fills": [{"kind": "solid", "color": "#111111"}],
            "bindings": bindings,
            "styleRefs": style_refs
        })
    };

    // Without a design system: text-path source binding alone validates and resolves.
    let mut plain_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42, "id": "d", "name": "Plain text path",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["shape-1", "path-text"]}],
        "nodes": {
            "shape-1": source_shape.clone(),
            "path-text": text_path_node(serde_json::Map::new(), json!({}))
        }
    }))
    .unwrap();
    validate(&plain_doc).unwrap();
    resolve(&mut plain_doc).unwrap();
    assert_eq!(plain_doc.nodes["path-text"].bindings[key], "shape-1");

    // Adding variables & shared styles afterward (Direction B) and attaching
    // text-path in a document that already has variables/styles (Direction A)
    // must both validate and resolve cleanly.
    let mut variable_bindings = serde_json::Map::new();
    variable_bindings.insert("fills.0.color".into(), json!("brand-color"));
    let mut with_system: Document = serde_json::from_value(json!({
        "schemaVersion": 42, "id": "d", "name": "Text path with design system",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["shape-1", "path-text"]}],
        "nodes": {
            "shape-1": source_shape.clone(),
            "path-text": text_path_node(variable_bindings, json!({"textStyle": "heading"}))
        },
        "designSystem": {
            "collections": {"c": {"name": "Tokens", "modes": ["Light", "Dark"], "defaultMode": "Light"}},
            "activeModes": {"c": "Dark"},
            "variables": {
                "brand-color": {
                    "name": "Brand", "collection": "c", "kind": "color",
                    "values": {"Light": "#112233", "Dark": "#44aa88"}
                }
            },
            "styles": {
                "heading": {
                    "name": "Heading", "kind": "text",
                    "value": {"fontId": "default", "weight": 700., "fontSize": 24.}
                }
            }
        }
    }))
    .unwrap();
    validate(&with_system).unwrap();
    resolve(&mut with_system).unwrap();
    validate(&with_system).unwrap();
    let resolved_text = &with_system.nodes["path-text"];
    assert_eq!(resolved_text.bindings[key], "shape-1");
    assert_eq!(resolved_text.fills[0].color, "#44aa88");
    assert_eq!(resolved_text.font_size, 24.);

    // Shared style only (no variables) also coexists with text-path source binding.
    let mut style_only = with_system.clone();
    style_only.nodes.get_mut("path-text").unwrap().bindings.remove("fills.0.color");
    style_only.design_system.as_mut().unwrap().variables.clear();
    style_only.design_system.as_mut().unwrap().collections.clear();
    style_only.design_system.as_mut().unwrap().active_modes.clear();
    validate(&style_only).unwrap();
    resolve(&mut style_only).unwrap();
    assert_eq!(style_only.nodes["path-text"].bindings[key], "shape-1");

    // Empty or oversized text-path source binding values fail closed.
    let mut empty_plain = plain_doc.clone();
    empty_plain
        .nodes
        .get_mut("path-text")
        .unwrap()
        .bindings
        .insert(key.into(), String::new());
    assert_eq!(
        validate(&empty_plain).unwrap_err(),
        "Invalid text path source binding"
    );
    let mut oversized = with_system.clone();
    oversized
        .nodes
        .get_mut("path-text")
        .unwrap()
        .bindings
        .insert(key.into(), "x".repeat(257));
    assert_eq!(
        validate(&oversized).unwrap_err(),
        "Invalid text path source binding"
    );

    // Unknown or forged binding keys still fail closed both with and without a design system.
    let mut forged_with_system = with_system.clone();
    forged_with_system
        .nodes
        .get_mut("path-text")
        .unwrap()
        .bindings
        .insert("forgedMetadataKey".into(), "shape-1".into());
    assert_eq!(
        validate(&forged_with_system).unwrap_err(),
        "Missing bound variable"
    );
    let mut forged_plain = plain_doc;
    forged_plain
        .nodes
        .get_mut("path-text")
        .unwrap()
        .bindings
        .insert("forgedMetadataKey".into(), "shape-1".into());
    assert_eq!(
        validate(&forged_plain).unwrap_err(),
        "Bindings require a design system"
    );

    // Full Engine::load_document + apply_document_patch bidirectional flow (#6885).
    let mut dir_a = crate::renderer::Engine::new();
    let doc_a_before = json!({
        "schemaVersion": 42, "id": "d-a", "name": "Direction A",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["shape-1", "path-text"]}],
        "nodes": {
            "shape-1": source_shape.clone(),
            "path-text": {
                "id": "path-text", "kind": "text", "width": 120., "height": 40.,
                "text": "Curved label", "fills": [{"kind": "solid", "color": "#111111"}]
            }
        },
        "designSystem": {
            "collections": {"c": {"name": "Tokens", "modes": ["Default"], "defaultMode": "Default"}},
            "activeModes": {"c": "Default"},
            "variables": {"v": {"name": "Ink", "collection": "c", "kind": "color", "values": {"Default": "#112233"}}},
            "styles": {}
        }
    });
    dir_a.load_document(&doc_a_before.to_string()).unwrap();
    let mut doc_a_after = doc_a_before.clone();
    doc_a_after["nodes"]["path-text"]["bindings"] = json!({ (key): "shape-1", "fills.0.color": "v" });
    let patch_a = crate::editing::DocumentPatch::between(
        &serde_json::from_value(doc_a_before).unwrap(),
        &serde_json::from_value(doc_a_after).unwrap(),
    )
    .unwrap();
    dir_a.apply_document_patch(&patch_a).unwrap();

    let mut dir_b = crate::renderer::Engine::new();
    let doc_b_before = json!({
        "schemaVersion": 42, "id": "d-b", "name": "Direction B",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["shape-1", "path-text"]}],
        "nodes": {
            "shape-1": source_shape,
            "path-text": {
                "id": "path-text", "kind": "text", "width": 120., "height": 40.,
                "text": "Curved label", "fills": [{"kind": "solid", "color": "#111111"}],
                "bindings": { (key): "shape-1" }
            }
        }
    });
    dir_b.load_document(&doc_b_before.to_string()).unwrap();
    let mut doc_b_after = doc_b_before.clone();
    doc_b_after["designSystem"] = json!({
        "collections": {"c": {"name": "Tokens", "modes": ["Default"], "defaultMode": "Default"}},
        "activeModes": {"c": "Default"},
        "variables": {},
        "styles": {"s": {"name": "Fill", "kind": "paint", "value": [{"kind": "solid", "color": "#3366ff"}]}}
    });
    let patch_b = crate::editing::DocumentPatch::between(
        &serde_json::from_value(doc_b_before).unwrap(),
        &serde_json::from_value(doc_b_after).unwrap(),
    )
    .unwrap();
    dir_b.apply_document_patch(&patch_b).unwrap();
}
