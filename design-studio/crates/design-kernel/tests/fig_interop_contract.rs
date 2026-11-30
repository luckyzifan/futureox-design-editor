//! Format semantics checked independently of the importer's private Kiwi writer.
use futureox_design_kernel::{fidelity::RasterProfile, fig, scene::Document, Engine, RenderOptions, View};
use serde_json::{json, Value};
use std::collections::BTreeMap;
fn tree(layer: Value) -> Value {
    let mut node = json!({"guid":{"sessionID":1,"localID":3},"type":"RECTANGLE","name":"Subject",
        "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},"size":{"x":40,"y":24},
        "fillPaints":[{"type":"SOLID","color":{"r":1,"g":0,"b":0,"a":1}}]});
    node.as_object_mut().unwrap().extend(layer.as_object().unwrap().clone());
    json!({"nodeChanges":[{"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT","documentColorProfile":"SRGB"},
        {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},node]})
}
fn import(layer: Value) -> Document {
    let doc=fig::document_from_canvas(&tree(layer),BTreeMap::new(),vec![]).unwrap();
    doc.validate().unwrap(); doc
}

#[test]
fn fig_scroll_behavior_survives_fd_round_trip_as_inert_receipt() {
    let input = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping.fig"
    );
    let doc = fig::import_fig_native(input).unwrap();
    let path = "/designSystem/sketchContainers/nodeMetadata/fig-2-5/bindings/figScrollBehavior";
    let value = serde_json::to_value(&doc).unwrap();
    assert_eq!(value.pointer(path), Some(&json!("FIXED_WHEN_CHILD_OF_SCROLLING_FRAME")));
    assert!(!doc.nodes["fig-2-5"].bindings.contains_key("figScrollBehavior"));
    let encoded = futureox_design_kernel::binfmt::encode_authored_json(&value.to_string()).unwrap();
    let restored: Document = serde_json::from_str(
        &futureox_design_kernel::binfmt::decode_authored_json(&encoded).unwrap(),
    ).unwrap();
    restored.validate().unwrap();
    assert_eq!(serde_json::to_value(restored).unwrap().pointer(path),
        Some(&json!("FIXED_WHEN_CHILD_OF_SCROLLING_FRAME")));
    let from_default = import(json!({"scrollBehavior":"SCROLLS"}));
    assert!(serde_json::to_value(from_default).unwrap()
        .pointer("/designSystem/sketchContainers/nodeMetadata/fig-1-3/bindings/figScrollBehavior").is_none());
}

#[test]
fn fig_authored_list_spacing_stays_distinct_from_paragraph_spacing() {
    let doc = import(json!({
        "type":"TEXT", "fontSize":14, "listSpacing":5, "paragraphSpacing":2,
        "textData":{"characters":"Plain","lines":[{"lineType":"PLAIN"}]},
    }));
    let value = serde_json::to_value(&doc.nodes["fig-1-3"]).unwrap();
    assert_eq!(value["textStyle"]["listSpacing"], 5.);
    assert_eq!(value["textStyle"]["paragraphSpacing"], 2.);
    assert!(value["textStyle"].get("list").is_none());
}

#[test]
fn fig_unrendered_noise_remains_readable_and_does_not_reject_the_archive() {
    let input = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/noise_and_grain.fig"
    );
    let report = futureox_design_kernel::interop::import_fig_report(input).unwrap();
    assert_eq!(report.backend, "rust-native-fig");
    let metadata = report.document.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"]
        .as_object().unwrap();
    let preserved: Vec<Value> = metadata.values()
        .filter_map(|entry| entry["bindings"]["figNoiseEffects"].as_str())
        .map(|entry| serde_json::from_str(entry).unwrap())
        .collect();
    assert!(preserved.iter().flat_map(|entry| entry.as_array().unwrap())
        .any(|entry| entry["effect"]["type"] == "NOISE" && entry["index"].is_u64()));
    assert!(report.warnings.iter().any(|warning|
        warning.contains("NOISE") && warning.contains("not rendered")));
    let grain = report.document.nodes.values().find_map(|node| {
        node.effects.iter().find(|effect| effect.kind == "texture")
    }).expect("GRAIN imports as texture");
    let texture = grain.texture.as_ref().unwrap();
    assert!((texture.noise_size[0] - 0.8870420455932617).abs() < 1e-12, "{:?}", texture.noise_size);
    assert_eq!(texture.noise_size[0], texture.noise_size[1]);
    assert!(!texture.clip_to_shape);
}

#[test]
fn actual_fig_vector_keeps_each_styled_region_and_the_stroke() {
    let input = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/vector.fig"
    );
    let report = futureox_design_kernel::interop::import_fig_report(input).unwrap();
    assert_eq!(report.backend, "rust-native-fig", "{:?}", report.native_error);
    let layer = &report.document.nodes["fig-0-5"];
    assert_eq!(layer.kind, "group");
    assert_eq!(layer.children.len(), 7, "six fills and one shared stroke");
    let regions = &layer.children[..6];
    for (index, id) in regions.iter().enumerate() {
        let region = &report.document.nodes[id];
        let geometry = region.vector_geometry.as_ref().unwrap();
        assert_eq!(geometry.fill_rule, if index == 0 { "evenodd" } else { "nonzero" });
        assert!(!geometry.fill.is_empty());
        assert_eq!(region.fills.len(), 1);
        assert!(region.strokes.is_empty());
    }
    for (index, color) in [(0, "#ff0000"), (1, "#ffff00"), (5, "#0000ff")] {
        assert_eq!(report.document.nodes[&regions[index]].fills[0].color, color);
    }
    let stroke = &report.document.nodes[&layer.children[6]];
    assert!(stroke.fills.is_empty());
    assert_eq!(stroke.strokes.len(), 1);
    assert!(stroke.vector_geometry.as_ref().unwrap().fill.is_empty());
    assert!(stroke.vector_geometry.as_ref().unwrap().stroke.as_ref()
        .is_some_and(|path| !path.is_empty()));
    report.document.validate().unwrap();
}

#[test]
fn legacy_percent_auto_uses_both_intrinsic_and_rounded_measured_advances() {
    let input = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping.fig"
    );
    let doc = fig::import_fig_native(input).unwrap();
    for id in ["fig-2-21", "fig-2-22", "fig-4-30"] {
        let style = doc.nodes[id].text_style.as_ref().unwrap();
        assert!(style.line_height_auto, "{id} has a measured 15 px Auto line box");
        assert_eq!(style.line_box_baseline, "figma-font-metrics");
    }
}
#[test]
fn rectangle_is_renderable_and_native_fixture_passes_admission() {
    let doc=import(json!({}));let n=&doc.nodes["fig-1-3"];
    assert_eq!(n.kind,"rectangle"); assert!(!n.paths().unwrap().0.commands.is_empty());
    let bytes=include_bytes!("../../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig");
    let doc=fig::import_fig_native(bytes).unwrap(); doc.validate().unwrap();
    assert_eq!(doc.nodes.len(),381);assert!(doc.nodes.values().all(|n| !matches!(n.kind.as_str(),"rect"|"path")));
    let child = |frame: &str| {
        let frame = doc.nodes.values().find(|node| node.name == frame).unwrap();
        &doc.nodes[frame.children.last().unwrap()]
    };
    let anisotropic = child("MaterialQA-texture-anisotropic").effects[0].texture.as_ref().unwrap();
    assert_eq!(anisotropic.noise_size, [8., 16.]);
    assert!(anisotropic.clip_to_shape);
    let unclipped = child("MaterialQA-texture-unclipped").effects[0].texture.as_ref().unwrap();
    assert!(!unclipped.clip_to_shape);
}

#[test]
fn brush_definitions_and_baked_stroke_contours_use_separate_paints() {
    let commands = |left: f32, right: f32| {
        let mut bytes = Vec::new();
        for (op, x, y) in [(1, left, 2f32), (2, right, 2.), (2, right, 18.), (2, left, 18.)] {
            bytes.push(op);
            bytes.extend(x.to_le_bytes());
            bytes.extend(y.to_le_bytes());
        }
        bytes.push(0);
        bytes
    };
    let outline = |index| json!([{"commandsBlob":index,"windingRule":"NONZERO","styleID":0}]);
    let mut input = tree(json!({"type":"VECTOR","fillGeometry":outline(0),"strokeBrushGuid":{"sessionID":1,"localID":5},
        "strokeGeometry":outline(1),"strokeWeight":9,"strokePaints":[{"type":"SOLID","color":{"r":0,"g":0,"b":1,"a":1}}]}));
    input["nodeChanges"].as_array_mut().unwrap().extend([
        json!({"guid":{"sessionID":1,"localID":4},"type":"CANVAS","internalOnly":true,
            "parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"b"}}),
        json!({"guid":{"sessionID":1,"localID":5},"type":"BRUSH","brushType":"STRETCH","fillGeometry":outline(0),
            "parentIndex":{"guid":{"sessionID":1,"localID":4},"position":"a"}}),
    ]);
    let doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![commands(2., 20.), commands(12., 32.)]).unwrap();
    doc.validate().unwrap();
    let group = &doc.nodes["fig-1-3"];
    assert_eq!(group.kind, "group");
    assert_eq!(group.children.len(), 2);
    let fill = &doc.nodes[&group.children[0]];
    let brush = &doc.nodes[&group.children[1]];
    assert_eq!(fill.fills[0].color, "#ff0000");
    assert_eq!(brush.fills[0].color, "#0000ff");
    assert!(brush.strokes.is_empty());
    assert_ne!(fill.vector_geometry, brush.vector_geometry);
    assert_eq!(doc.nodes["fig-1-5"].vector_geometry.as_ref().unwrap().fill.len(), 5);
}
#[test]
fn disabled_paint_blend_and_stop_alpha_are_authored_data() {
    let doc=import(json!({"blendMode":"PASS_THROUGH","fillPaints":[{"type":"GRADIENT_LINEAR","visible":false,"blendMode":"LINEAR_BURN","opacity":0.4,
        "stops":[{"position":0,"color":{"r":0.125,"g":0.25,"b":0.5,"a":0.125}},{"position":1,"color":{"r":1,"g":1,"b":1,"a":0.75}}]}]}));
    let n=&doc.nodes["fig-1-3"];assert_eq!(n.blend,"pass-through");assert_eq!(n.fills.len(),1);
    let p=&n.fills[0];assert!(!p.visible);assert_eq!(p.blend,"linear-burn");assert_eq!(p.opacity,0.4);
    assert_eq!(p.stops[0].color,"color(srgb 0.125 0.25 0.5 / 0.125)");
}
#[test]
fn image_v106_hash_and_blob_use_the_real_scale_modes() {
    use base64::Engine;
    let png=base64::engine::general_purpose::STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==").unwrap();
    for (mode,fit) in [("STRETCH","stretch"),("FIT","contain"),("FILL","cover")] {
        for image in [json!({"dataBlob":0}),json!({"hash":[10,255]})] {
            let doc=fig::document_from_canvas(&tree(json!({"fillPaints":[{"type":"IMAGE","image":image,"imageScaleMode":mode}]})),
                BTreeMap::from([("0aff".into(),png.clone())]),vec![png.clone()]).unwrap();
            doc.validate().unwrap();let p=&doc.nodes["fig-1-3"].fills[0];assert!(p.image.is_some());assert_eq!(p.fit,fit);
        }
    }
}
#[test]
fn unsupported_active_semantics_never_return_silent_success() {
    for layer in [json!({"fillPaints":[{"type":"IMAGE","image":{"dataBlob":5}}]}),
        json!({"effects":[{"type":"REPEAT"}]}),json!({"blendMode":"FUTURE_BLEND"}),
        json!({"mask":true,"maskType":"FUTURE_MASK"}),json!({"type":"BOOLEAN_OPERATION","booleanOperation":"FUTURE_OP"}),
        json!({"colorProfile":"DISPLAY_P3"}),json!({"fillPaints":[{"type":"GRADIENT_LINEAR","interpolationColorSpace":"OKLAB"}]})] {
        assert!(fig::document_from_canvas(&tree(layer.clone()),BTreeMap::new(),vec![]).is_err(),"{layer}");
    }
}
#[test]
fn zero_dimension_line_keeps_endpoints_and_zero_stroke() {
    let doc=import(json!({"type":"LINE","size":{"x":40,"y":0},"fillPaints":[],"strokeWeight":0,
        "strokePaints":[{"type":"SOLID","color":{"r":0,"g":0,"b":0,"a":1}}]}));
    let n=&doc.nodes["fig-1-3"];assert_eq!(n.kind,"vector");assert_eq!(n.network.as_ref().unwrap().vertices[1].y,0.);
    assert_eq!(n.strokes[0].width,0.);
}

#[test]
fn component_properties_target_real_layers_and_execute_assigned_literals() {
    let mut input=tree(json!({"type":"SYMBOL","componentPropDefs":[
        {"id":{"sessionID":9,"localID":1},"name":"Shown","type":"BOOL","initialValue":{"boolValue":true}},
        {"id":{"sessionID":9,"localID":2},"name":"Label","type":"TEXT","initialValue":{"textValue":{"characters":"Default"}}}]}));
    let changes=input["nodeChanges"].as_array_mut().unwrap();
    changes.push(json!({"guid":{"sessionID":1,"localID":4},"type":"TEXT","parentIndex":{"guid":{"sessionID":1,"localID":3},"position":"a"},
        "size":{"x":30,"y":20},"textData":{"characters":"Original"},"componentPropRefs":[
        {"defID":{"sessionID":9,"localID":1},"componentPropNodeField":"VISIBLE"},
        {"defID":{"sessionID":9,"localID":2},"componentPropNodeField":"TEXT_DATA"}]}));
    changes.push(json!({"guid":{"sessionID":1,"localID":5},"type":"INSTANCE","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"b"},
        "size":{"x":40,"y":24},"symbolData":{"symbolID":{"sessionID":1,"localID":3}},"componentPropAssignments":[
        {"defID":{"sessionID":9,"localID":1},"value":{"boolValue":false}},
        {"defID":{"sessionID":9,"localID":2},"value":{"textValue":{"characters":"Edited"}}}]}));
    let mut doc=fig::document_from_canvas(&input,BTreeMap::new(),vec![]).unwrap();doc.validate().unwrap();
    let prop=&doc.nodes["fig-1-3"].component.as_ref().unwrap().properties["fig-9-2"];
    assert_eq!(prop.target_key,"fig-1-4");assert_eq!(prop.default_value,"Default");
    futureox_design_kernel::components::resolve(&mut doc).unwrap();
    let rendered=doc.nodes.values().find(|n|n.instance_origin.as_ref().is_some_and(|o|o.owner=="fig-1-5") && n.kind=="text").unwrap();
    assert_eq!(rendered.text,"Edited");assert!(!rendered.visible);doc.validate().unwrap();
}

#[test]
fn shared_native_schema_corpus_passes_import_validation_resolution_and_render() {
    let bytes=include_bytes!("../../../../testing/fixtures/design/fig-interop-v106.fig");
    let report=futureox_design_kernel::interop::import_fig_report(bytes).unwrap();
    assert_eq!(report.backend,"rust-native-fig");assert!(report.native_error.is_none());
    let mut doc=report.document;doc.validate().unwrap();
    let named=|name:&str|doc.nodes.values().find(|n|n.name==name).unwrap();
    assert_eq!(named("XOR").boolean_operation,Some(futureox_design_kernel::boolean::Operation::Exclude));
    for (name,fit) in [("STRETCH","stretch"),("FIT","contain"),("FILL","cover"),("TILE","cover")] {
        let p=&named(name).fills[0];assert_eq!(p.fit,fit);assert!(p.image.is_some());assert_eq!(p.tile.is_some(),name=="TILE");
    }
    futureox_design_kernel::components::resolve(&mut doc).unwrap();doc.validate().unwrap();
    assert!(doc.nodes.values().any(|n|n.text=="Edited" && !n.visible && n.instance_origin.is_some()));
    let mut engine=futureox_design_kernel::renderer::Engine::new();
    engine.load_font(include_bytes!("../../../../frontend/design-client/public/fonts/NotoSansSC.ttf")).unwrap();
    engine.load_document(&serde_json::to_string(&doc).unwrap()).unwrap();
    let options=serde_json::from_value(json!({"pageId":doc.pages[0].id,"width":64,"height":32,"view":{"x":0,"y":0,"zoom":1},"transparent":true})).unwrap();
    let pixels=engine.render(&options).unwrap();assert_eq!(pixels.len(),64*32*4);assert!(pixels.chunks_exact(4).any(|p|p[3]>0));
}

#[test]
fn native_arc_data_preserves_sweep_and_donut_hole_in_actual_pixels() {
    let doc=import(json!({"type":"ELLIPSE","arcData":{"startingAngle":0.25,"endingAngle":1.75,"innerRadius":0.4}}));
    let arc=doc.nodes["fig-1-3"].arc.unwrap();assert_eq!(arc.start_angle,0.25);assert_eq!(arc.sweep_angle,1.5);assert_eq!(arc.inner_radius,0.4);
    let mut engine=futureox_design_kernel::renderer::Engine::new();engine.load_document(&serde_json::to_string(&doc).unwrap()).unwrap();
    let options=serde_json::from_value(json!({"pageId":doc.pages[0].id,"width":40,"height":24,"view":{"x":0,"y":0,"zoom":1},"transparent":true})).unwrap();
    let pixels=engine.render(&options).unwrap();let alpha=|x:usize,y:usize|pixels[(y*40+x)*4+3];
    assert_eq!(alpha(20,12),0);assert_eq!(alpha(30,18),255);assert_eq!(alpha(20,2),0);
}


#[test]
fn resized_group_frames_preserve_overflow_pixels_and_do_not_become_auto_layout_frames() {
    let mut input=tree(json!({"type":"FRAME","resizeToFit":true,"frameMaskDisabled":false,"fillPaints":[]}));
    input["nodeChanges"].as_array_mut().unwrap().push(json!({"guid":{"sessionID":1,"localID":4},"type":"RECTANGLE",
      "parentIndex":{"guid":{"sessionID":1,"localID":3},"position":"a"},"size":{"x":20,"y":20},
      "transform":{"m00":1,"m01":0,"m02":30,"m10":0,"m11":1,"m12":0},
      "fillPaints":[{"type":"SOLID","color":{"r":1,"g":0,"b":0,"a":1}}]}));
    let doc=fig::document_from_canvas(&input,BTreeMap::new(),vec![]).unwrap();
    assert_eq!(doc.nodes["fig-1-3"].kind,"group");assert!(!doc.nodes["fig-1-3"].clip);
    let mut engine=futureox_design_kernel::renderer::Engine::new();engine.load_document(&serde_json::to_string(&doc).unwrap()).unwrap();
    let options=serde_json::from_value(json!({"pageId":doc.pages[0].id,"width":64,"height":32,"view":{"x":0,"y":0,"zoom":1},"transparent":true})).unwrap();
    let pixels=engine.render(&options).unwrap();assert_eq!(pixels[(10*64+45)*4+3],255);
    for fields in [json!({"stackMode":"HORIZONTAL"}),json!({"isStateGroup":true}),json!({"resizeToFit":false})] {
      let mut record=json!({"type":"FRAME","resizeToFit":true});record.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
      assert_eq!(import(record).nodes["fig-1-3"].kind,"frame");
    }
}

#[test]
fn figma_document_pages_styles_component_set_and_save_open() {
    let input = json!({"variableCollections":[{"id":"collection","name":"Theme","modes":["Light"]}],
        "nodeChanges":[
        {"guid":{"sessionID":2,"localID":1},"type":"DOCUMENT","name":"Brand kit","documentColorProfile":"SRGB"},
        {"guid":{"sessionID":2,"localID":2},"type":"CANVAS","name":"Cover","parentIndex":{"guid":{"sessionID":2,"localID":1},"position":"a"},
            "backgroundColor":{"r":1,"g":1,"b":1,"a":1},"guides":[{"axis":"X","offset":12},{"axis":"Y","offset":-4}]},
        {"guid":{"sessionID":2,"localID":3},"type":"CANVAS","name":"Components","internalOnly":true,"parentIndex":{"guid":{"sessionID":2,"localID":1},"position":"b"}},
        {"guid":{"sessionID":2,"localID":4},"type":"COMPONENT_SET","name":"Button","parentIndex":{"guid":{"sessionID":2,"localID":3},"position":"a"},"size":{"x":200,"y":80}},
        {"guid":{"sessionID":2,"localID":5},"type":"SYMBOL","name":"Size=Small","parentIndex":{"guid":{"sessionID":2,"localID":4},"position":"a"},"size":{"x":40,"y":24},"componentKey":"pub-small",
            "componentPropDefs":[{"id":{"sessionID":8,"localID":1},"name":"Size","type":"VARIANT"}]},
        {"guid":{"sessionID":2,"localID":6},"type":"SYMBOL","name":"Size=Large","parentIndex":{"guid":{"sessionID":2,"localID":4},"position":"b"},"size":{"x":80,"y":24}},
        {"guid":{"sessionID":2,"localID":7},"type":"RECTANGLE","name":"Swatch","styleType":"FILL","fillPaints":[{"type":"SOLID","color":{"r":0.2,"g":0.4,"b":0.6,"a":1},"opacity":1}]},
        {"guid":{"sessionID":2,"localID":8},"type":"RECTANGLE","name":"Chip","parentIndex":{"guid":{"sessionID":2,"localID":2},"position":"a"},"size":{"x":40,"y":24},
            "inheritFillStyleID":{"sessionID":2,"localID":7},"fillPaints":[{"type":"SOLID","color":{"r":0.2,"g":0.4,"b":0.6,"a":1}}],
            "boundVariables":{"fill":"collection/color"}},
        {"guid":{"sessionID":2,"localID":9},"type":"TEXT","name":"Label style","styleType":"TEXT","fontSize":18,"textAlignHorizontal":"CENTER","fontName":{"family":"Inter","style":"Bold"}},
        {"guid":{"sessionID":2,"localID":10},"type":"TEXT","name":"Title","parentIndex":{"guid":{"sessionID":2,"localID":2},"position":"b"},"size":{"x":80,"y":24},
            "textData":{"characters":"Hi"},"inheritTextStyleID":{"sessionID":2,"localID":9},"fontSize":18},
        {"guid":{"sessionID":2,"localID":11},"type":"INSTANCE","name":"Use","parentIndex":{"guid":{"sessionID":2,"localID":2},"position":"c"},"size":{"x":40,"y":24},
            "symbolData":{"symbolID":{"sessionID":2,"localID":5}}},
        {"guid":{"sessionID":2,"localID":12},"type":"FRAME","name":"Columns","styleType":"GRID","internalOnly":true},
        {"guid":{"sessionID":2,"localID":13},"type":"WIDGET","name":"Hidden helper","internalOnly":true,"parentIndex":{"guid":{"sessionID":2,"localID":2},"position":"d"}}
    ]});
    let doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![]).unwrap();
    assert_eq!(doc.name, "Brand kit");
    assert_eq!(doc.pages.iter().map(|page| page.name.as_str()).collect::<Vec<_>>(), ["Cover", "Components"]);
    assert_eq!(doc.pages[0].guides.len(), 2);
    assert_eq!(doc.pages[0].guides[0].axis, "x");
    assert!((doc.pages[0].guides[0].position - 12.).abs() < 1e-9);
    assert_eq!(doc.pages[0].guides[1].axis, "y");
    assert!(doc.pages[1].children.iter().any(|id| id == "fig-2-4"));
    assert!(doc.nodes["fig-2-4"].component_set);
    assert_eq!(doc.nodes["fig-2-5"].component.as_ref().unwrap().variants["Size"], "Small");
    assert_eq!(doc.nodes["fig-2-6"].component.as_ref().unwrap().variants["Size"], "Large");
    assert!(!doc.nodes.contains_key("fig-2-7"), "library styles are not layers");
    assert!(!doc.nodes.contains_key("fig-2-12"));
    assert!(!doc.nodes.contains_key("fig-2-13"), "internal helpers on a user page stay out of the scene");
    assert_eq!(doc.nodes["fig-2-8"].style_refs["fills"], "fig-2-7");
    assert_eq!(doc.nodes["fig-2-10"].style_refs["textStyle"], "fig-2-9");
    assert_eq!(doc.nodes["fig-2-11"].instance.as_ref().unwrap().component_id, "fig-2-5");
    let system = doc.design_system.as_ref().unwrap();
    assert_eq!(system.styles["fig-2-7"].kind, "paint");
    assert_eq!(system.styles["fig-2-7"].name, "Swatch");
    assert_eq!(system.styles["fig-2-9"].kind, "text");
    assert_eq!(system.styles["fig-2-9"].value["align"], "center");
    assert_eq!(system.styles["fig-2-9"].value["weight"], 700.0);
    let receipt = system.sketch_containers.get("figDocument").unwrap();
    assert_eq!(receipt["source"], "figma");
    assert_eq!(receipt["documentId"], "fig-2-1");
    assert_eq!(receipt["colorProfile"], "SRGB");
    assert_eq!(receipt["internalPages"][0], "fig-2-3");
    assert_eq!(receipt["variables"]["variableCollections"][0]["name"], "Theme");
    let metadata = system.sketch_containers.get("nodeMetadata").unwrap();
    assert_eq!(metadata["fig-2-5"]["bindings"]["figComponentKey"], "pub-small");
    assert!(metadata["fig-2-8"]["bindings"]["figBoundVariables"].as_str().unwrap().contains("collection/color"));
    assert!(receipt["notes"].as_array().unwrap().iter().any(|note| note.as_str().unwrap_or("").contains("GRID")));
    let reopened: Document = serde_json::from_str(&serde_json::to_string(&doc).unwrap()).unwrap();
    assert_eq!(reopened, doc);
    let opened = futureox_design_kernel::binfmt::decode(&futureox_design_kernel::binfmt::encode(&doc)).unwrap();
    assert_eq!(opened.name, doc.name);
    assert_eq!(opened.pages, doc.pages);
    assert_eq!(opened.design_system, doc.design_system);
    assert_eq!(opened.nodes["fig-2-4"].component_set, true);
    assert_eq!(opened.nodes["fig-2-8"].style_refs, doc.nodes["fig-2-8"].style_refs);
    opened.validate().unwrap();
}

#[test]
fn fig_rewrite_round_trips_the_message_against_the_embedded_schema() {
    let bytes = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../testing/fixtures/design/fig-interop-v106.fig")).unwrap();
    let (before, images_before, _) = futureox_design_kernel::fig::read_fig(&bytes).unwrap();
    let rewritten = futureox_design_kernel::fig::rewrite_fig(&bytes).unwrap();
    let (after, images_after, _) = futureox_design_kernel::fig::read_fig(&rewritten).unwrap();
    assert_eq!(serde_json::to_string(&before).unwrap(), serde_json::to_string(&after).unwrap(), "decoded tree must be identical");
    assert_eq!(images_before.len(), images_after.len(), "image blobs survive the rebuild");
    let doc_before = futureox_design_kernel::fig::import_fig_native(&bytes).unwrap();
    let doc_after = futureox_design_kernel::fig::import_fig_native(&rewritten).unwrap();
    assert_eq!(
        serde_json::to_string(&doc_before).unwrap(),
        serde_json::to_string(&doc_after).unwrap(),
        "imported documents must be identical"
    );
}

fn untranslated(doc: &Document, id: &str) -> String {
    doc.design_system.as_ref()
        .and_then(|system| system.sketch_containers.get("nodeMetadata"))
        .and_then(|metadata| metadata.get(id))
        .and_then(|entry| entry.get("bindings"))
        .and_then(|bindings| bindings.get("figUntranslated"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

#[test]
fn svg_outline_text_and_bicubic_export_presets_stay_incomplete() {
    let svg = import(json!({"exportSettings":[{
        "imageType":"SVG","suffix":"","constraint":{"type":"CONTENT_SCALE","value":1},
        "svgOutlineText":true,"svgIDMode":"IF_NEEDED","svgDataName":false,
        "svgForceStrokeMasks":false,"svgAnimated":false,"contentsOnly":true,
        "useAbsoluteBounds":false,"colorProfile":"DOCUMENT","useBicubicSampler":true
    }]}));
    let setting = &svg.nodes["fig-1-3"].export_settings[0];
    assert_eq!(setting.format, "svg");
    assert_eq!(setting.scale, 1.);
    assert_eq!(setting.suffix, "");
    assert!(untranslated(&svg, "fig-1-3").contains("exportSettings(partial)"));

    let png = import(json!({"exportSettings":[{
        "imageType":"PNG","constraint":{"type":"CONTENT_SCALE","value":1},"suffix":"",
        "contentsOnly":true,"useAbsoluteBounds":false,"colorProfile":"DOCUMENT","useBicubicSampler":true
    }]}));
    assert_eq!(png.nodes["fig-1-3"].export_settings[0].format, "png");
    assert!(untranslated(&png, "fig-1-3").contains("exportSettings(partial)"));

    let plain = import(json!({"exportSettings":[{
        "imageType":"PNG","suffix":"@2x","constraint":{"type":"CONTENT_SCALE","value":2}
    }]}));
    assert_eq!(plain.nodes["fig-1-3"].export_settings[0].scale, 2.);
    assert!(!untranslated(&plain, "fig-1-3").contains("exportSettings"));

    let document_png = import(json!({"exportSettings":[{
        "imageType":"PNG","constraint":{"type":"CONTENT_SCALE","value":1},"suffix":"",
        "contentsOnly":true,"useAbsoluteBounds":false,"colorProfile":"DOCUMENT","useBicubicSampler":false
    }]}));
    assert!(!untranslated(&document_png, "fig-1-3").contains("exportSettings"));

    let bytes = include_bytes!("../../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig");
    let materials = fig::import_fig_native(bytes).unwrap();
    materials.validate().unwrap();
    let partial = materials.nodes.values().filter(|node| untranslated(&materials, &node.id).contains("exportSettings(partial)")).count();
    // 53 sRGB PNG presets were already partial. The fixture also has one
    // DOCUMENT PNG with bicubic sampling and one SVG preset that outlines text.
    assert_eq!(partial, 55);
}

fn solid(r: f64, g: f64, b: f64) -> Value {
    json!([{"type":"SOLID","color":{"r":r,"g":g,"b":b,"a":1}}])
}

fn zero_matrix() -> Value {
    json!({"m00":0,"m01":0,"m02":0,"m10":0,"m11":0,"m12":0})
}

/// The measured #1343 shape: 2 pages, 6 scene nodes, `left-half` at 0.5×1
/// with one child. The zero matrix sits on that mask, not on the 0×0 group.
fn measured_clip(
    mask_transform: Value,
    mask_size: Value,
    child_transform: Option<Value>,
    mask: bool,
) -> Value {
    let mut mask_fill = json!({
        "guid":{"sessionID":1,"localID":6},"type":"RECTANGLE","name":"Mask fill",
        "parentIndex":{"guid":{"sessionID":1,"localID":5},"position":"a"},
        "size":{"x":0.5,"y":1},"fillPaints":solid(1.,1.,1.)
    });
    if let Some(transform) = child_transform {
        mask_fill["transform"] = transform;
    }
    let mut left = json!({
        "guid":{"sessionID":1,"localID":5},"type":"FRAME","resizeToFit":true,"name":"left-half",
        "parentIndex":{"guid":{"sessionID":1,"localID":4},"position":"a"},
        "size":mask_size,"mask":mask,"maskType":"ALPHA","fillPaints":[],"transform":mask_transform
    });
    if !mask {
        left.as_object_mut().unwrap().remove("mask");
        left.as_object_mut().unwrap().remove("maskType");
    }
    json!({"nodeChanges":[
        {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT","documentColorProfile":"SRGB"},
        {"guid":{"sessionID":1,"localID":9},"type":"CANVAS","name":"Internal","internalOnly":true,
            "parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"!"}},
        {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","name":"Page",
            "parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
        {"guid":{"sessionID":1,"localID":3},"type":"FRAME","name":"Parent artboard",
            "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},
            "size":{"x":120,"y":80},"fillPaints":[]},
        {"guid":{"sessionID":1,"localID":4},"type":"FRAME","resizeToFit":true,"name":"Clip path group",
            "parentIndex":{"guid":{"sessionID":1,"localID":3},"position":"a"},
            "size":{"x":0,"y":0},"fillPaints":[]},
        left,
        mask_fill,
        {"guid":{"sessionID":1,"localID":7},"type":"FRAME","resizeToFit":true,"name":"Content group",
            "parentIndex":{"guid":{"sessionID":1,"localID":4},"position":"b"},
            "size":{"x":120,"y":80},"fillPaints":[]},
        {"guid":{"sessionID":1,"localID":8},"type":"RECTANGLE","name":"Content fill",
            "parentIndex":{"guid":{"sessionID":1,"localID":7},"position":"a"},
            "size":{"x":120,"y":80},"fillPaints":solid(1.,0.,0.)}
    ]})
}

fn import_clip(tree: &Value) -> Document {
    fig::document_from_canvas(tree, BTreeMap::new(), vec![]).unwrap()
}

#[test]
fn object_bounding_box_mask_with_zero_matrix_opens_and_covers_the_left_half() {
    let doc = import_clip(&measured_clip(
        zero_matrix(),
        json!({"x":0.5,"y":1}),
        None,
        true,
    ));
    assert_eq!(
        doc.pages.len(),
        2,
        "{:?}",
        doc.pages.iter().map(|page| &page.name).collect::<Vec<_>>()
    );
    assert_eq!(doc.nodes.len(), 6);
    let mask = &doc.nodes["fig-1-5"];
    assert_eq!(mask.name, "left-half");
    assert_eq!([mask.width, mask.height], [0.5, 1.]);
    assert_eq!(mask.children, vec!["fig-1-6".to_string()]);
    assert!(mask.mask);
    assert_eq!(mask.transform.0, [120., 0., 0., 80., 0., 0.]);
    let note = untranslated(&doc, "fig-1-5");
    assert!(
        note.contains("left-half")
            && note.contains("userSpaceOnUse")
            && note.contains("[0,0,0,0,0,0]"),
        "{note}"
    );
    assert_eq!(doc.nodes["fig-1-8"].name, "Content fill");
    let reopened =
        futureox_design_kernel::binfmt::decode(&futureox_design_kernel::binfmt::encode(&doc))
            .unwrap();
    reopened.validate().unwrap();
    assert_eq!(reopened, doc);

    let page = doc.pages.iter().find(|page| page.name == "Page").unwrap();
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let pixels = engine
        .render(&RenderOptions {
            page_id: page.id.clone(),
            width: 120,
            height: 80,
            view: View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap();
    let pixel = |x: usize, y: usize| {
        let i = (y * 120 + x) * 4;
        [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]
    };
    assert_eq!(
        pixel(20, 40),
        [255, 0, 0, 255],
        "left half of the object bounds"
    );
    assert_eq!(pixel(90, 40), [0, 0, 0, 0], "right half stays clipped");
}

#[test]
fn singular_unit_mask_child_keeps_identity_inside_the_mapped_parent() {
    let doc = import_clip(&measured_clip(
        zero_matrix(),
        json!({"x":0.5,"y":1}),
        Some(zero_matrix()),
        true,
    ));
    assert_eq!(
        doc.nodes["fig-1-5"].transform.0,
        [120., 0., 0., 80., 0., 0.]
    );
    assert_eq!(doc.nodes["fig-1-6"].transform.0, [1., 0., 0., 1., 0., 0.]);
    assert!(untranslated(&doc, "fig-1-6").contains("Mask fill"));
    doc.validate().unwrap();
}

#[test]
fn zero_size_clip_group_singular_transform_does_not_block_the_normalized_mask() {
    let mut tree = measured_clip(zero_matrix(), json!({"x":0.5,"y":1}), None, true);
    tree["nodeChanges"][4]["transform"] = zero_matrix();
    let doc = import_clip(&tree);
    assert_eq!(doc.nodes["fig-1-4"].transform.0, [1., 0., 0., 1., 0., 0.]);
    assert!(untranslated(&doc, "fig-1-4").contains("Clip path group"));
    assert_eq!(
        doc.nodes["fig-1-5"].transform.0,
        [120., 0., 0., 80., 0., 0.]
    );
}

#[test]
fn rotated_following_object_falls_back_to_identity_without_rejecting_the_file() {
    let mut tree = measured_clip(zero_matrix(), json!({"x":0.5,"y":1}), None, true);
    tree["nodeChanges"][7]["transform"] = json!({"m00":0,"m01":-1,"m02":0,"m10":1,"m11":0,"m12":0});
    let doc = import_clip(&tree);
    assert_eq!(doc.nodes["fig-1-5"].transform.0, [1., 0., 0., 1., 0., 0.]);
    assert!(untranslated(&doc, "fig-1-5").contains("no following object bounds"));
}

#[test]
fn ordinary_positive_singular_layers_stay_rejected() {
    let cases = [
        measured_clip(zero_matrix(), json!({"x":10,"y":10}), None, true),
        measured_clip(zero_matrix(), json!({"x":0.5,"y":1}), None, false),
        measured_clip(
            json!({"m00":1,"m01":0,"m02":0,"m10":0,"m11":1,"m12":0}),
            json!({"x":0.5,"y":1}),
            None,
            true,
        ),
    ];
    let singular_positive =
        fig::document_from_canvas(&cases[0], BTreeMap::new(), vec![]).unwrap_err();
    assert!(
        singular_positive.to_string().contains("Invalid scene node"),
        "{singular_positive}"
    );
    let non_mask = fig::document_from_canvas(&cases[1], BTreeMap::new(), vec![]).unwrap_err();
    assert!(
        non_mask.to_string().contains("Invalid scene node"),
        "{non_mask}"
    );
    let invertible = import_clip(&cases[2]);
    assert!(!untranslated(&invertible, "fig-1-5").contains("userSpaceOnUse"));
    assert_eq!(
        invertible.nodes["fig-1-5"].transform.0,
        [1., 0., 0., 1., 0., 0.]
    );
}

#[test]
fn unit_mask_without_a_child_stays_rejected() {
    let mut tree = measured_clip(zero_matrix(), json!({"x":0.5,"y":1}), None, true);
    let changes = tree["nodeChanges"].as_array_mut().unwrap();
    changes.retain(|node| node["guid"]["localID"] != 6);
    let error = fig::document_from_canvas(&tree, BTreeMap::new(), vec![]).unwrap_err();
    assert!(error.to_string().contains("Invalid scene node"), "{error}");
}

#[test]
fn ordinary_fig_rectangle_is_not_treated_as_an_object_bounding_box_mask() {
    let doc = import(json!({}));
    assert_eq!(doc.nodes["fig-1-3"].transform.0, [1., 0., 0., 1., 0., 0.]);
    assert!(!untranslated(&doc, "fig-1-3").contains("userSpaceOnUse"));
}
