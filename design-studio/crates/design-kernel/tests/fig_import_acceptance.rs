//! Regression coverage for FIG files that used to be rejected as a whole.
use futureox_design_kernel::binfmt;
use futureox_design_kernel::editing::{DocumentEditor, DocumentPatch};
use futureox_design_kernel::{fig, scene::Document};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn hairline_network() -> Vec<u8> {
    let mut bytes = Vec::new();
    let word = |bytes: &mut Vec<u8>, value: u32| bytes.extend(value.to_le_bytes());
    let float = |bytes: &mut Vec<u8>, value: f32| word(bytes, value.to_bits());
    word(&mut bytes, 2);
    word(&mut bytes, 1);
    word(&mut bytes, 0);
    word(&mut bytes, 0);
    float(&mut bytes, 0.);
    float(&mut bytes, 0.);
    word(&mut bytes, 0);
    float(&mut bytes, 14.);
    float(&mut bytes, 0.);
    word(&mut bytes, 0);
    word(&mut bytes, 0);
    float(&mut bytes, 0.);
    float(&mut bytes, 0.);
    word(&mut bytes, 1);
    float(&mut bytes, 0.);
    float(&mut bytes, 0.);
    bytes
}

#[test]
fn positive_thin_vector_keeps_box_and_normalized_path_scale() {
    let input = json!({"nodeChanges":[
        {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT","name":"Thin vectors"},
        {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","name":"Page","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
        {"guid":{"sessionID":1,"localID":3},"type":"VECTOR","name":"Thin","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"b"},
            "size":{"x":14,"y":0.005},"vectorData":{"normalizedSize":{"x":14,"y":1},"vectorNetworkBlob":0}}
    ]});
    let mut network = hairline_network();
    // Second vertex of the normalized network is (14, 1).
    network[32..36].copy_from_slice(&1f32.to_le_bytes());
    let doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![network]).unwrap();
    let node = &doc.nodes["fig-1-3"];
    assert_eq!(node.height, 0.005);
    let end = &node.network.as_ref().unwrap().vertices[1];
    assert_eq!(end.x, 14.);
    assert!((end.y - node.height).abs() < 1e-9);
}

#[test]
fn variable_sets_aliases_and_hairline_vectors_do_not_reject_the_file() {
    let input = json!({"nodeChanges":[
        {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT","name":"Tokens"},
        {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","name":"Page","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
        {"guid":{"sessionID":1,"localID":3},"type":"VARIABLE_SET","name":"Primitives","key":"set-key",
            "variableSetModes":[{"name":"Light","id":{"sessionID":9,"localID":1}},{"name":"Dark","id":{"sessionID":9,"localID":2}}]},
        {"guid":{"sessionID":1,"localID":4},"type":"VARIABLE","name":"Gap","key":"gap-key","variableResolvedType":"FLOAT",
            "variableSetID":{"assetRef":{"key":"set-key"}},
            "variableDataValues":{"entries":[
                {"modeID":{"sessionID":9,"localID":1},"variableData":{"value":{"floatValue":8.}}},
                {"modeID":{"sessionID":9,"localID":2},"variableData":{"value":{"floatValue":12.}}}
            ]}},
        {"guid":{"sessionID":1,"localID":5},"type":"VARIABLE","name":"Gap alias","key":"gap-alias","variableResolvedType":"FLOAT",
            "variableSetID":{"assetRef":{"key":"set-key"}},
            "variableDataValues":{"entries":[
                {"modeID":{"sessionID":9,"localID":1},"variableData":{"value":{"alias":{"assetRef":{"key":"gap-key"}}}}},
                {"modeID":{"sessionID":9,"localID":2},"variableData":{"value":{"alias":{"assetRef":{"key":"gap-key"}}}}}
            ]}},
        {"guid":{"sessionID":1,"localID":6},"type":"RECTANGLE","name":"Chip","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},
            "size":{"x":40,"y":24},
            "variableConsumptionMap":{"entries":[
                {"variableField":"WIDTH","variableData":{"value":{"alias":{"assetRef":{"key":"gap-key"}}}}},
                {"variableField":"RECTANGLE_TOP_LEFT_CORNER_RADIUS","variableData":{"value":{"alias":{"assetRef":{"key":"gap-key"}}}}}
            ]}},
        {"guid":{"sessionID":1,"localID":7},"type":"VECTOR","name":"Rule","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"b"},
            "size":{"x":14,"y":0},"vectorData":{"normalizedSize":{"x":14,"y":0},"vectorNetworkBlob":0}},
        {"guid":{"sessionID":1,"localID":8},"type":"FUTURE_UNKNOWN_WIDGET","name":"Not a layer","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"c"}}
    ]});
    let rejected = fig::document_from_canvas(&input, BTreeMap::new(), vec![hairline_network()]);
    assert!(
        rejected
            .unwrap_err()
            .to_string()
            .contains("FUTURE_UNKNOWN_WIDGET"),
        "unknown nodes still reject the file"
    );
    input_without_widget(&input);
}

fn input_without_widget(input: &Value) {
    let mut input = input.clone();
    input["nodeChanges"].as_array_mut().unwrap().pop();
    let doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![hairline_network()]).unwrap();
    doc.validate().unwrap();
    assert!(
        !doc.nodes.contains_key("fig-1-3"),
        "a variable set is not a layer"
    );
    assert!(!doc.nodes.contains_key("fig-1-4"));
    let system = doc.design_system.as_ref().unwrap();
    assert_eq!(
        system.collections["set-key"].modes,
        ["Light".to_string(), "Dark".to_string()]
    );
    assert_eq!(
        system.variables["fig-1-5"].values["Light"]["alias"],
        "fig-1-4"
    );
    let resolved =
        futureox_design_kernel::design_system::value(system, "fig-1-5", &system.active_modes)
            .unwrap();
    assert_eq!(resolved, json!(8.));
    assert_eq!(doc.nodes["fig-1-6"].bindings["width"], "fig-1-4");
    let retained =
        system.sketch_containers["nodeMetadata"]["fig-1-6"]["bindings"]["figVariableConsumption"]
            .as_str()
            .unwrap();
    assert!(
        retained.contains("RECTANGLE_TOP_LEFT_CORNER_RADIUS"),
        "{retained}"
    );
    assert!((doc.nodes["fig-1-7"].height - 0.01).abs() < 1e-9);
    assert_eq!(
        doc.nodes["fig-1-7"].network.as_ref().unwrap().vertices[1].x,
        14.
    );
    let opened =
        futureox_design_kernel::binfmt::decode(&futureox_design_kernel::binfmt::encode(&doc))
            .unwrap();
    assert_eq!(
        opened.design_system.as_ref().unwrap().variables["fig-1-5"].values["Dark"]["alias"],
        "fig-1-4"
    );
    assert_eq!(opened.nodes["fig-1-6"].bindings["width"], "fig-1-4");
    opened.validate().unwrap();
}

#[test]
fn component_corner_override_imports_and_unknown_override_fields_are_reported() {
    let input = json!({"nodeChanges":[
        {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT","name":"Kit"},
        {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
        {"guid":{"sessionID":1,"localID":3},"type":"SYMBOL","name":"Chip","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},"size":{"x":40,"y":24}},
        {"guid":{"sessionID":1,"localID":4},"type":"RECTANGLE","name":"Face","parentIndex":{"guid":{"sessionID":1,"localID":3},"position":"a"},"size":{"x":40,"y":24}},
        {"guid":{"sessionID":1,"localID":5},"type":"INSTANCE","name":"Use","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"b"},"size":{"x":40,"y":24},
            "symbolData":{"symbolID":{"sessionID":1,"localID":3},"symbolOverrides":[{
                "overrideKey":{"sessionID":1,"localID":4},
                "cornerRadius":8,
                "size":{"x":20,"y":10},
                "rectangleTopLeftCornerRadius":1,"rectangleTopRightCornerRadius":2,
                "rectangleBottomRightCornerRadius":3,"rectangleBottomLeftCornerRadius":4,
                "pluginData":[]
            }]}}
    ]});
    let doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![]).unwrap();
    doc.validate().unwrap();
    let fields = &doc.nodes["fig-1-5"].instance.as_ref().unwrap().overrides["fig-1-4"];
    // Rectangle rounding is Node.radii. cornerRadius is only the polygon/star fillet.
    assert!(fields.get("cornerRadius").is_none(), "{fields:?}");
    assert_eq!(fields["width"], json!(20.));
    assert_eq!(fields["height"], json!(10.));
    assert_eq!(fields["radii"], json!([1., 2., 3., 4.]));
    let notes =
        doc.design_system.as_ref().unwrap().sketch_containers["figDocument"]["notes"].to_string();
    assert!(notes.contains("pluginData"), "{notes}");
}

fn checker_png() -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, 2, 2);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder
        .write_header()
        .unwrap()
        .write_image_data(&[
            255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 255, 255, 255, 255,
        ])
        .unwrap();
    bytes
}

fn tiled_document(extra: Value) -> Document {
    let mut paint = json!({"type":"IMAGE","image":{"dataRef":"img"},"imageScaleMode":"TILE"});
    paint
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    let input = json!({"nodeChanges":[
        {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT"},
        {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
        {"guid":{"sessionID":1,"localID":3},"type":"RECTANGLE","name":"Tile","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},
            "size":{"x":4,"y":4},"fillPaints":[paint]}
    ]});
    let doc = fig::document_from_canvas(
        &input,
        BTreeMap::from([("img".into(), checker_png())]),
        vec![],
    )
    .unwrap();
    doc.validate().unwrap();
    doc
}

fn rendered(doc: &Document) -> Vec<u8> {
    let mut engine = futureox_design_kernel::renderer::Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    let options = serde_json::from_value(json!({"pageId":doc.pages[0].id,"width":4,"height":4,"view":{"x":0,"y":0,"zoom":1},"transparent":true})).unwrap();
    engine.render(&options).unwrap()
}

#[test]
fn nondefault_image_tiles_import_and_change_pixels() {
    let plain = tiled_document(json!({}));
    let scaled = tiled_document(json!({"scale":2.5,"rotation":90.}));
    let gapped =
        tiled_document(json!({"patternSpacing":{"x":2.,"y":0.},"horizontalAlignment":"CENTER"}));
    assert_eq!(
        plain.nodes["fig-1-3"].fills[0].tile.as_ref().unwrap().scale,
        1.
    );
    let tile = scaled.nodes["fig-1-3"].fills[0].tile.as_ref().unwrap();
    assert_eq!(tile.scale, 2.5);
    assert_eq!(tile.rotation, 90.);
    assert_eq!(
        gapped.nodes["fig-1-3"].fills[0]
            .tile
            .as_ref()
            .unwrap()
            .spacing,
        [2., 0.]
    );
    assert_eq!(
        gapped.nodes["fig-1-3"].fills[0]
            .tile
            .as_ref()
            .unwrap()
            .alignment[0],
        "center"
    );
    let plain_pixels = rendered(&plain);
    let scaled_pixels = rendered(&scaled);
    let gapped_pixels = rendered(&gapped);
    assert_ne!(
        plain_pixels, scaled_pixels,
        "scale and rotation must change the tile"
    );
    assert_ne!(plain_pixels, gapped_pixels, "spacing must change the tile");
    assert!(plain_pixels.chunks_exact(4).any(|pixel| pixel[3] == 255));
    let rejected = json!({"nodeChanges":[
        {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT"},
        {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
        {"guid":{"sessionID":1,"localID":3},"type":"RECTANGLE","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},
            "size":{"x":4,"y":4},"fillPaints":[{"type":"IMAGE","image":{"dataRef":"img"},"imageScaleMode":"TILE","scale":0.}]}
    ]});
    assert!(
        fig::document_from_canvas(
            &rejected,
            BTreeMap::from([("img".into(), checker_png())]),
            vec![]
        )
        .unwrap_err()
        .to_string()
        .contains("out of range")
    );
    let reopened: Document =
        serde_json::from_str(&serde_json::to_string(&scaled).unwrap()).unwrap();
    assert_eq!(
        reopened.nodes["fig-1-3"].fills[0]
            .tile
            .as_ref()
            .unwrap()
            .rotation,
        90.
    );
}

#[test]
fn imported_tile_alignment_paints_edits_undo_and_reopens() {
    let start = tiled_document(json!({}));
    let centered =
        tiled_document(json!({"horizontalAlignment":"CENTER","verticalAlignment":"CENTER"}));
    let start_pixels = rendered(&start);
    let centered_pixels = rendered(&centered);
    // 2×2 checker, native period 2, 4×4 fill. Start reads the red texel at
    // the origin. Center pins the image center to the fill center, so that
    // same pixel reads the white texel.
    assert_eq!(&start_pixels[0..4], &[255, 0, 0, 255]);
    assert_eq!(&centered_pixels[0..4], &[255, 255, 255, 255]);
    let mut editor = DocumentEditor::new(centered).unwrap();
    let mut edited = editor.document().clone();
    edited.nodes.get_mut("fig-1-3").unwrap().fills[0]
        .tile
        .as_mut()
        .unwrap()
        .alignment = ["end".into(), "end".into()];
    edited.nodes.get_mut("fig-1-3").unwrap().fills[0]
        .tile
        .as_mut()
        .unwrap()
        .scale = 2.5;
    let patch = DocumentPatch::between(editor.document(), &edited).unwrap();
    editor.apply(editor.revision(), patch).unwrap();
    let edited_pixels = rendered(editor.document());
    assert_ne!(edited_pixels, centered_pixels);
    assert_eq!(
        editor.document().nodes["fig-1-3"].fills[0]
            .tile
            .as_ref()
            .unwrap()
            .scale,
        2.5
    );
    editor.undo().unwrap();
    assert_eq!(rendered(editor.document()), centered_pixels);
    editor.redo().unwrap();
    assert_eq!(rendered(editor.document()), edited_pixels);
    let reopened = binfmt::decode(&binfmt::encode(editor.document())).unwrap();
    reopened.validate().unwrap();
    let tile = reopened.nodes["fig-1-3"].fills[0].tile.as_ref().unwrap();
    assert_eq!(tile.alignment, ["end".to_string(), "end".to_string()]);
    assert_eq!(tile.scale, 2.5);
    assert_eq!(rendered(&reopened), edited_pixels);
    let spaced = tiled_document(json!({
        "scale":2.5,"rotation":90.,"spacing":9.,
        "patternSpacing":{"x":2.},
        "horizontalAlignment":"CENTER","verticalAlignment":"END"
    }));
    let opened = binfmt::decode(&binfmt::encode(&spaced)).unwrap();
    let tile = opened.nodes["fig-1-3"].fills[0].tile.as_ref().unwrap();
    assert_eq!(tile.scale, 2.5);
    assert_eq!(tile.rotation, 90.);
    assert_eq!(
        tile.spacing,
        [2., 0.],
        "patternSpacing replaces scalar spacing"
    );
    assert_eq!(tile.alignment, ["center".to_string(), "end".to_string()]);
    assert_eq!(rendered(&opened), rendered(&spaced));
    let textual = json!({"nodeChanges":[
        {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT"},
        {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
        {"guid":{"sessionID":1,"localID":3},"type":"RECTANGLE","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},
            "size":{"x":4,"y":4},"fillPaints":[{"type":"IMAGE","image":{"dataRef":"img"},"imageScaleMode":"TILE","scale":"2.5"}]}
    ]});
    assert!(
        fig::document_from_canvas(
            &textual,
            BTreeMap::from([("img".into(), checker_png())]),
            vec![]
        )
        .unwrap_err()
        .to_string()
        .contains("not a finite number")
    );
}

fn guid(session: u64, local: u64) -> Value {
    json!({"sessionID": session, "localID": local})
}

fn import_canvas(input: &Value) -> Result<Document, String> {
    fig::document_from_canvas(input, BTreeMap::new(), vec![]).map_err(|error| error.to_string())
}

fn resolved_width(doc: &Document, id: &str) -> Result<f64, String> {
    let mut copy = doc.clone();
    futureox_design_kernel::design_system::resolve(&mut copy)?;
    copy.nodes
        .get(id)
        .map(|node| node.width)
        .ok_or_else(|| format!("missing {id}"))
}

fn resolved_line_gap(doc: &Document, id: &str) -> Result<f64, String> {
    let mut copy = doc.clone();
    futureox_design_kernel::design_system::resolve(&mut copy)?;
    copy.nodes
        .get(id)
        .and_then(|node| node.layout.as_ref().map(|layout| layout.line_gap))
        .ok_or_else(|| format!("missing layout on {id}"))
}

fn document_notes(doc: &Document) -> String {
    doc.design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("figDocument"))
        .and_then(|receipt| receipt.get("notes"))
        .map(|notes| notes.to_string())
        .unwrap_or_default()
}

/// Source oracle for issue #78. The numbers are the values written into the
/// canvas, not a screenshot and not `gold-preview.fig`.
fn variable_fidelity_report() -> Value {
    let page = json!({"guid": guid(1, 1), "type": "DOCUMENT", "name": "Tokens"});
    let canvas = json!({"guid": guid(1, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(1, 1), "position": "a"}});
    let set = json!({"guid": guid(1, 3), "type": "VARIABLE_SET", "name": "Primitives", "key": "set-key",
    "variableSetModes": [
        {"name": "Light", "id": guid(9, 1)},
        {"name": "Dark", "id": guid(9, 2)}
    ]});
    let gap = json!({"guid": guid(1, 4), "type": "VARIABLE", "name": "Gap", "key": "gap-key", "variableResolvedType": "FLOAT",
    "variableSetID": {"assetRef": {"key": "set-key"}},
    "variableDataValues": {"entries": [
        {"modeID": guid(9, 1), "variableData": {"value": {"floatValue": 8.}}},
        {"modeID": guid(9, 2), "variableData": {"value": {"floatValue": 12.}}}
    ]}});
    let alias = json!({"guid": guid(1, 5), "type": "VARIABLE", "name": "Gap alias", "key": "gap-alias", "variableResolvedType": "FLOAT",
    "variableSetID": {"assetRef": {"key": "set-key"}},
    "variableDataValues": {"entries": [
        {"modeID": guid(9, 1), "variableData": {"value": {"alias": {"assetRef": {"key": "gap-key"}}}}},
        {"modeID": guid(9, 2), "variableData": {"value": {"alias": {"assetRef": {"key": "gap-key"}}}}}
    ]}});
    let paragraph = json!({"guid": guid(1, 8), "type": "VARIABLE", "name": "Paragraph", "key": "para-key", "variableResolvedType": "FLOAT",
    "variableSetID": {"assetRef": {"key": "set-key"}},
    "variableDataValues": {"entries": [
        {"modeID": guid(9, 1), "variableData": {"value": {"floatValue": 3.}}},
        {"modeID": guid(9, 2), "variableData": {"value": {"floatValue": 4.}}}
    ]}});
    let frame = json!({"guid": guid(1, 6), "type": "FRAME", "name": "Board", "parentIndex": {"guid": guid(1, 2), "position": "a"},
    "size": {"x": 80., "y": 40.}, "stackMode": "HORIZONTAL", "stackSpacing": 4.,
    "variableConsumptionMap": {"entries": [
        {"variableField": "WIDTH", "variableData": {"value": {"alias": {"assetRef": {"key": "gap-key"}}}}},
        {"variableField": "STACK_COUNTER_SPACING", "variableData": {"value": {"alias": {"assetRef": {"key": "gap-key"}}}}},
        {"variableField": "PARAGRAPH_SPACING", "variableData": {"value": {"alias": {"assetRef": {"key": "para-key"}}}}}
    ]},
    "variableModeBySetMap": {"entries": [
        {"variableSetID": {"assetRef": {"key": "set-key"}}, "variableModeID": guid(9, 2)}
    ]}});
    let symbol = json!({"guid": guid(1, 10), "type": "SYMBOL", "name": "Chip", "parentIndex": {"guid": guid(1, 2), "position": "b"}, "size": {"x": 40., "y": 24.}});
    let face = json!({"guid": guid(1, 11), "type": "RECTANGLE", "name": "Face", "parentIndex": {"guid": guid(1, 10), "position": "a"}, "size": {"x": 40., "y": 24.}});
    let instance = json!({"guid": guid(1, 12), "type": "INSTANCE", "name": "Use", "parentIndex": {"guid": guid(1, 2), "position": "c"}, "size": {"x": 40., "y": 24.},
        "symbolData": {"symbolID": guid(1, 10), "symbolOverrides": []}});
    let input = json!({"nodeChanges": [page, canvas, set, gap, alias, paragraph, frame, symbol, face, instance]});

    let mut report = json!({});
    match import_canvas(&input) {
        Ok(doc) => {
            let system = doc.design_system.as_ref();
            let node = doc.nodes.get("fig-1-6");
            let modes = node.map(|node| node.variable_modes.get("set-key").cloned());
            let line_gap_binding =
                node.and_then(|node| node.bindings.get("layout.lineGap").cloned());
            let width_binding = node.and_then(|node| node.bindings.get("width").cloned());
            let retained = system
                .and_then(|system| system.sketch_containers.get("nodeMetadata"))
                .and_then(|metadata| metadata.pointer("/fig-1-6/bindings/figVariableConsumption"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let width = resolved_width(&doc, "fig-1-6").ok();
            let line_gap = resolved_line_gap(&doc, "fig-1-6").ok();
            report["node_mode_document_imports"] = json!(true);
            report["schema_version"] = json!(doc.schema_version);
            report["variable_count"] =
                json!(system.map(|system| system.variables.len()).unwrap_or(0));
            report["selected_mode"] = json!(modes.flatten());
            report["width_binding"] = json!(width_binding);
            report["line_gap_binding"] = json!(line_gap_binding);
            // Raw consumption entries stay in node metadata even when executed.
            report["paragraph_retained"] = json!(retained.contains("PARAGRAPH_SPACING"));
            report["unsupported_variable_note"] = json!(
                document_notes(&doc).contains("FIG variable fields without an executable property")
            );
            report["resolved_width"] = json!(width);
            report["resolved_line_gap"] = json!(line_gap);
            report["resolved_width_matches_dark_source"] =
                json!(width.is_some_and(|value| (value - 12.).abs() < 1e-9));
            report["resolved_line_gap_matches_dark_source"] =
                json!(line_gap.is_some_and(|value| (value - 12.).abs() < 1e-9));
            report["line_gap_binding_is_counter_axis_variable"] =
                json!(line_gap_binding.as_deref() == Some("fig-1-4"));
            report["paragraph_not_used_as_line_gap"] =
                json!(line_gap_binding.as_deref() != Some("fig-1-8"));
            report["alias_kept"] = json!(
                system
                    .and_then(|system| system.variables.get("fig-1-5"))
                    .is_some_and(|variable| variable
                        .values
                        .get("Dark")
                        .and_then(|value| value.get("alias"))
                        .and_then(Value::as_str)
                        == Some("fig-1-4"))
            );
            report["component_kept"] = json!(
                doc.nodes
                    .get("fig-1-10")
                    .is_some_and(|node| node.component.is_some())
            );
            report["instance_kept"] = json!(
                doc.nodes
                    .get("fig-1-12")
                    .is_some_and(|node| node.instance.is_some())
            );
            report["dark_source_value"] = json!(
                system
                    .and_then(|system| system.variables.get("fig-1-4"))
                    .and_then(|variable| variable.values.get("Dark"))
                    .cloned()
            );

            let mut edited = doc.clone();
            let edit = (|| {
                let mut editor = futureox_design_kernel::editing::DocumentEditor::new(doc.clone())
                    .map_err(|error| error.to_string())?;
                let mut system = editor
                    .document()
                    .design_system
                    .clone()
                    .ok_or("missing design system")?;
                system
                    .variables
                    .get_mut("fig-1-4")
                    .ok_or("missing gap variable")?
                    .values
                    .insert("Dark".into(), json!(15.));
                let patch = futureox_design_kernel::editing::DocumentPatch {
                    fields: BTreeMap::from([(
                        "designSystem".into(),
                        serde_json::to_value(&system).map_err(|error| error.to_string())?,
                    )]),
                    ..futureox_design_kernel::editing::DocumentPatch::default()
                };
                editor
                    .apply(editor.revision(), patch)
                    .map_err(|error| error.to_string())?;
                let edited_width = resolved_width(editor.document(), "fig-1-6")?;
                editor.undo().map_err(|error| error.to_string())?;
                let restored = editor
                    .document()
                    .design_system
                    .as_ref()
                    .and_then(|system| system.variables.get("fig-1-4"))
                    .and_then(|variable| variable.values.get("Dark"))
                    .cloned();
                let reopened = futureox_design_kernel::binfmt::decode(
                    &futureox_design_kernel::binfmt::encode(editor.document()),
                )
                .map_err(|error| error.to_string())?;
                edited = reopened;
                Ok::<_, String>(json!({
                    "edited_width": edited_width,
                    "edited_width_matches_new_dark": (edited_width - 15.).abs() < 1e-9,
                    "undo_restored_dark": restored == Some(json!(12.)),
                }))
            })();
            match edit {
                Ok(edit) => {
                    report["edit"] = edit;
                    let system = edited.design_system.as_ref();
                    report["reopen_variable_count"] =
                        json!(system.map(|system| system.variables.len()).unwrap_or(0));
                    report["reopen_dark_value"] = json!(
                        system
                            .and_then(|system| system.variables.get("fig-1-4"))
                            .and_then(|variable| variable.values.get("Dark"))
                            .cloned()
                    );
                    report["reopen_alias"] = json!(
                        system
                            .and_then(|system| system.variables.get("fig-1-5"))
                            .and_then(|variable| variable.values.get("Dark"))
                            .and_then(|value| value.get("alias"))
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    );
                    report["reopen_mode"] = json!(
                        edited
                            .nodes
                            .get("fig-1-6")
                            .and_then(|node| node.variable_modes.get("set-key"))
                            .cloned()
                    );
                    report["reopen_width_binding"] = json!(
                        edited
                            .nodes
                            .get("fig-1-6")
                            .and_then(|node| node.bindings.get("width"))
                            .cloned()
                    );
                    report["reopen_component"] = json!(
                        edited
                            .nodes
                            .get("fig-1-10")
                            .is_some_and(|node| node.component.is_some())
                    );
                    report["reopen_instance"] = json!(
                        edited
                            .nodes
                            .get("fig-1-12")
                            .is_some_and(|node| node.instance.is_some())
                    );
                }
                Err(error) => {
                    report["edit_error"] = json!(error);
                }
            }
        }
        Err(error) => {
            report["node_mode_document_imports"] = json!(false);
            report["node_mode_error"] = json!(error);
        }
    }

    let mut override_input = input.clone();
    override_input["nodeChanges"]
        .as_array_mut()
        .unwrap()
        .retain(|record| {
            record
                .get("guid")
                .and_then(|guid| guid.get("localID"))
                .and_then(Value::as_u64)
                != Some(12)
        });
    override_input["nodeChanges"].as_array_mut().unwrap().push(json!({
        "guid": guid(1, 12), "type": "INSTANCE", "name": "Use",
        "parentIndex": {"guid": guid(1, 2), "position": "c"}, "size": {"x": 40., "y": 24.},
        "symbolData": {"symbolID": guid(1, 10), "symbolOverrides": [{
            "guidPath": {"guids": [guid(1, 11)]},
            "variableModeBySetMap": {"entries": [
                {"variableSetID": {"assetRef": {"key": "set-key"}}, "variableModeID": guid(9, 2)}
            ]}
        }]}
    }));
    // The template layer carries the width binding. The instance selects Dark.
    for record in override_input["nodeChanges"].as_array_mut().unwrap() {
        if record
            .get("guid")
            .and_then(|guid| guid.get("localID"))
            .and_then(Value::as_u64)
            == Some(11)
        {
            record["variableConsumptionMap"] = json!({"entries": [
                {"variableField": "WIDTH", "variableData": {"value": {"alias": {"assetRef": {"key": "gap-key"}}}}}
            ]});
        }
    }
    match import_canvas(&override_input) {
        Ok(doc) => {
            let mut resolved = doc.clone();
            let child = futureox_design_kernel::design_system::resolve(&mut resolved)
                .ok()
                .and_then(|_| {
                    resolved
                        .nodes
                        .values()
                        .find(|node| {
                            node.instance_origin.as_ref().is_some_and(|origin| {
                                origin.owner == "fig-1-12" && origin.key == "fig-1-11"
                            })
                        })
                        .map(|node| node.width)
                });
            report["instance_mode_document_imports"] = json!(true);
            report["instance_schema_version"] = json!(doc.schema_version);
            report["instance_child_width"] = json!(child);
            report["instance_child_width_matches_dark_source"] =
                json!(child.is_some_and(|value| (value - 12.).abs() < 1e-9));
            report["instance_override_mode"] = json!(
                doc.nodes
                    .get("fig-1-12")
                    .and_then(|node| node.instance.as_ref())
                    .and_then(|instance| instance.overrides.get("fig-1-11"))
                    .and_then(|fields| fields.get("variableModes"))
                    .cloned()
            );
        }
        Err(error) => {
            report["instance_mode_document_imports"] = json!(false);
            report["instance_mode_error"] = json!(error);
            report["instance_child_width_matches_dark_source"] = json!(false);
        }
    }

    let mut wide_modes = Vec::new();
    let mut wide_entries = Vec::new();
    let mut second_entries = Vec::new();
    for index in 0..41 {
        wide_modes.push(json!({"name": format!("M{index:02}"), "id": guid(3, index)}));
        wide_entries.push(json!({"modeID": guid(3, index), "variableData": {"value": {"floatValue": index as f64 + 0.5}}}));
        if index == 0 {
            second_entries.push(
                json!({"modeID": guid(3, index), "variableData": {"value": {"floatValue": 7.}}}),
            );
        }
    }
    let wide = json!({"nodeChanges": [
        {"guid": guid(2, 1), "type": "DOCUMENT", "name": "Wide"},
        {"guid": guid(2, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(2, 1), "position": "a"}},
        {"guid": guid(2, 3), "type": "VARIABLE_SET", "name": "Wide", "key": "wide", "variableSetModes": wide_modes},
        {"guid": guid(2, 4), "type": "VARIABLE", "name": "A", "key": "wide-a", "variableResolvedType": "FLOAT",
            "variableSetID": {"assetRef": {"key": "wide"}}, "variableDataValues": {"entries": wide_entries}},
        {"guid": guid(2, 5), "type": "VARIABLE", "name": "B", "key": "wide-b", "variableResolvedType": "FLOAT",
            "variableSetID": {"assetRef": {"key": "wide"}}, "variableDataValues": {"entries": second_entries}}
    ]});
    match import_canvas(&wide) {
        Ok(doc) => {
            let system = doc.design_system.as_ref();
            let collection = system.and_then(|system| system.collections.get("wide"));
            let variable = system.and_then(|system| system.variables.get("fig-2-4"));
            report["wide_imports"] = json!(true);
            report["wide_variable_count"] =
                json!(system.map(|system| system.variables.len()).unwrap_or(0));
            report["wide_mode_count"] = json!(
                collection
                    .map(|collection| collection.modes.len())
                    .unwrap_or(0)
            );
            report["wide_first_mode"] = json!(
                collection
                    .and_then(|collection| collection.modes.first())
                    .cloned()
            );
            report["wide_m00"] = json!(
                variable
                    .and_then(|variable| variable.values.get("M00"))
                    .cloned()
            );
            report["wide_has_second_variable"] =
                json!(system.is_some_and(|system| system.variables.contains_key("fig-2-5")));
            report["wide_notes"] = json!(document_notes(&doc));
        }
        Err(error) => {
            report["wide_imports"] = json!(false);
            report["wide_error"] = json!(error);
        }
    }

    let nested = json!({"nodeChanges": [
        {"guid": guid(4, 1), "type": "DOCUMENT", "name": "Nested"},
        {"guid": guid(4, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(4, 1), "position": "a"}},
        {"guid": guid(2082, 2349), "type": "VARIABLE_SET", "name": "USWDS Theme", "variableSetModes": [
            {"name": "Project theme", "id": guid(4, 3)}
        ]},
        {"guid": guid(4, 4), "type": "VARIABLE", "name": "theme/font/role/ui", "variableResolvedType": "STRING",
            "variableSetID": {"guid": guid(2082, 2349)},
            "variableDataValues": {"entries": [
                {"modeID": guid(4, 3), "variableData": {"value": {"textValue": {"characters": "Source Sans Pro"}}}}
            ]}},
        {"guid": guid(4, 5), "type": "VARIABLE", "name": "theme/font/role/heading", "variableResolvedType": "STRING",
            "variableSetID": {"guid": guid(2082, 2349)},
            "variableDataValues": {"entries": [
                {"modeID": guid(4, 3), "variableData": {"value": {"textValue": {"characters": "Merriweather"}}}}
            ]}}
    ]});
    match import_canvas(&nested) {
        Ok(doc) => {
            let system = doc.design_system.as_ref();
            let collections: Vec<_> = system
                .map(|system| system.collections.keys().cloned().collect())
                .unwrap_or_default();
            report["nested_collection_ids"] = json!(collections);
            report["nested_same_collection"] = json!(system.is_some_and(|system| {
                system
                    .variables
                    .get("fig-4-4")
                    .map(|variable| variable.collection.as_str())
                    == system
                        .variables
                        .get("fig-4-5")
                        .map(|variable| variable.collection.as_str())
                    && system
                        .variables
                        .get("fig-4-4")
                        .map(|variable| variable.collection.as_str())
                        == Some("fig-2082-2349")
            }));
            report["nested_ui_value"] = json!(
                system
                    .and_then(|system| system.variables.get("fig-4-4"))
                    .and_then(|variable| variable.values.get("Project theme"))
                    .cloned()
            );
        }
        Err(error) => {
            report["nested_error"] = json!(error);
            report["nested_same_collection"] = json!(false);
        }
    }

    let mut unknown = input.clone();
    unknown["nodeChanges"].as_array_mut().unwrap().push(json!({
        "guid": guid(1, 20), "type": "FUTURE_UNKNOWN_WIDGET", "name": "Not a layer",
        "parentIndex": {"guid": guid(1, 2), "position": "d"}
    }));
    report["unknown_node_error"] = json!(
        import_canvas(&unknown)
            .err()
            .unwrap_or_else(|| "imported".into())
    );
    report
}

/// Per-process, per-run report location. /tmp does not exist on Windows, where
/// a bare absolute path resolves against the current drive.
fn fidelity_report_path() -> std::path::PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or_default();
    std::env::temp_dir().join(format!(
        "futureox-fig-variable-fidelity-{}-{stamp}.json",
        std::process::id()
    ))
}

#[test]
fn variable_modes_bindings_and_edits_match_the_fig_source() {
    let report = variable_fidelity_report();
    let encoded = serde_json::to_string_pretty(&report).unwrap();
    // The dump is a debugging artifact; a temp dir that refuses the write must
    // not panic ahead of the assertions that decide the result.
    let report_path = fidelity_report_path();
    match std::fs::write(&report_path, &encoded) {
        Ok(()) => eprintln!("fidelity report: {}", report_path.display()),
        Err(error) => eprintln!(
            "warning: could not write the fidelity report to {}: {error}",
            report_path.display()
        ),
    }
    eprintln!("{encoded}");
    assert_eq!(
        report["node_mode_document_imports"],
        json!(true),
        "{report}"
    );
    assert_eq!(
        report["resolved_width_matches_dark_source"],
        json!(true),
        "{report}"
    );
    assert_eq!(
        report["resolved_line_gap_matches_dark_source"],
        json!(true),
        "{report}"
    );
    assert_eq!(
        report["line_gap_binding_is_counter_axis_variable"],
        json!(true),
        "{report}"
    );
    assert_eq!(
        report["paragraph_not_used_as_line_gap"],
        json!(true),
        "{report}"
    );
    assert_eq!(report["paragraph_retained"], json!(true), "{report}");
    assert_eq!(
        report["unsupported_variable_note"],
        json!(false),
        "{report}"
    );
    assert_eq!(report["alias_kept"], json!(true), "{report}");
    assert_eq!(report["component_kept"], json!(true), "{report}");
    assert_eq!(report["instance_kept"], json!(true), "{report}");
    assert_eq!(report["dark_source_value"], json!(12.), "{report}");
    assert_eq!(
        report["edit"]["edited_width_matches_new_dark"],
        json!(true),
        "{report}"
    );
    assert_eq!(
        report["edit"]["undo_restored_dark"],
        json!(true),
        "{report}"
    );
    assert_eq!(report["reopen_variable_count"], json!(3), "{report}");
    assert_eq!(report["reopen_dark_value"], json!(12.), "{report}");
    assert_eq!(report["reopen_alias"], json!("fig-1-4"), "{report}");
    assert_eq!(report["reopen_mode"], json!("Dark"), "{report}");
    assert_eq!(report["reopen_width_binding"], json!("fig-1-4"), "{report}");
    assert_eq!(report["reopen_component"], json!(true), "{report}");
    assert_eq!(report["reopen_instance"], json!(true), "{report}");
    assert_eq!(
        report["instance_mode_document_imports"],
        json!(true),
        "{report}"
    );
    assert_eq!(
        report["instance_child_width_matches_dark_source"],
        json!(true),
        "{report}"
    );
    assert_eq!(report["wide_imports"], json!(true), "{report}");
    assert_eq!(report["wide_variable_count"], json!(2), "{report}");
    assert_eq!(report["wide_mode_count"], json!(40), "{report}");
    assert_eq!(report["wide_first_mode"], json!("M00"), "{report}");
    assert_eq!(report["wide_m00"], json!(0.5), "{report}");
    assert_eq!(report["wide_has_second_variable"], json!(true), "{report}");
    assert!(
        report["wide_notes"].as_str().unwrap_or("").contains("40"),
        "{report}"
    );
    assert!(
        report["unknown_node_error"]
            .as_str()
            .unwrap_or("")
            .contains("FUTURE_UNKNOWN_WIDGET"),
        "{report}"
    );
    assert_eq!(report["nested_same_collection"], json!(true), "{report}");
    assert_eq!(
        report["nested_ui_value"],
        json!("Source Sans Pro"),
        "{report}"
    );
}

#[test]
fn stroke_text_timing_and_easing_variables_stay_bound() {
    let input = json!({"nodeChanges":[
        {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT","name":"Variables"},
        {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","name":"Page","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
        {"guid":{"sessionID":1,"localID":3},"type":"VARIABLE_SET","name":"QA","key":"qa",
            "variableSetModes":[{"name":"Mode 1","id":{"sessionID":9,"localID":1}},{"name":"Mode 2","id":{"sessionID":9,"localID":2}}]},
        {"guid":{"sessionID":1,"localID":4},"type":"VARIABLE","name":"Gap QA 2","key":"gap",
            "variableResolvedType":"FLOAT","variableSetID":{"assetRef":{"key":"qa"}},
            "variableDataValues":{"entries":[
                {"modeID":{"sessionID":9,"localID":1},"variableData":{"value":{"floatValue":42.5}}},
                {"modeID":{"sessionID":9,"localID":2},"variableData":{"value":{"floatValue":73}}}
            ]}},
        {"guid":{"sessionID":1,"localID":5},"type":"VARIABLE","name":"Accent QA 2","key":"fill",
            "variableResolvedType":"COLOR","variableSetID":{"assetRef":{"key":"qa"}},
            "variableScopes":["ALL_FILLS"],
            "variableDataValues":{"entries":[
                {"modeID":{"sessionID":9,"localID":1},"variableData":{"value":{"colorValue":{"r":1,"g":0,"b":0,"a":1}}}},
                {"modeID":{"sessionID":9,"localID":2},"variableData":{"value":{"colorValue":{"r":0,"g":1,"b":0,"a":1}}}}
            ]}},
        {"guid":{"sessionID":1,"localID":6},"type":"VARIABLE","name":"Accent QA 4","key":"stroke",
            "variableResolvedType":"COLOR","variableSetID":{"assetRef":{"key":"qa"}},
            "variableScopes":["STROKE"],
            "variableDataValues":{"entries":[
                {"modeID":{"sessionID":9,"localID":1},"variableData":{"value":{"colorValue":{"r":1,"g":1,"b":1,"a":1}}}},
                {"modeID":{"sessionID":9,"localID":2},"variableData":{"value":{"colorValue":{"r":0.067,"g":0.133,"b":0.2,"a":1}}}}
            ]}},
        {"guid":{"sessionID":1,"localID":7},"type":"VARIABLE","name":"Duration","key":"duration",
            "variableResolvedType":"TIMING","variableSetID":{"assetRef":{"key":"qa"}},
            "variableDataValues":{"entries":[
                {"modeID":{"sessionID":9,"localID":1},"variableData":{"value":{"floatValue":0.2}}},
                {"modeID":{"sessionID":9,"localID":2},"variableData":{"value":{"floatValue":0.42}}}
            ]}},
        {"guid":{"sessionID":1,"localID":8},"type":"VARIABLE","name":"Curve","key":"curve",
            "variableResolvedType":"EASING","variableSetID":{"assetRef":{"key":"qa"}},
            "variableDataValues":{"entries":[
                {"modeID":{"sessionID":9,"localID":1},"variableData":{"value":{"easingValue":{
                    "easingType":"CUSTOM_CUBIC",
                    "easingValue":{"bezierEasing":{"p1x":0.5,"p1y":0,"p2x":0.5,"p2y":1}}
                }}}},
                {"modeID":{"sessionID":9,"localID":2},"variableData":{"value":{
                    "type":"CUSTOM_CUBIC_BEZIER",
                    "easingFunctionCubicBezier":{"x1":0.5,"y1":0,"x2":0.5,"y2":1}
                }}}
            ]}},
        {"guid":{"sessionID":1,"localID":9},"type":"FRAME","name":"Frame 3",
            "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},
            "size":{"x":80,"y":40},"strokeWeight":1,
            "fillPaints":[{"type":"SOLID","color":{"r":1,"g":0,"b":0,"a":1},
                "colorVar":{"value":{"alias":{"assetRef":{"key":"fill"}}}}}],
            "strokePaints":[{"type":"SOLID","color":{"r":1,"g":1,"b":1,"a":1},
                "colorVar":{"value":{"alias":{"assetRef":{"key":"stroke"}}}}}],
            "variableModeBySetMap":{"entries":[
                {"variableSetID":{"assetRef":{"key":"qa"}},"variableModeID":{"sessionID":9,"localID":2}}
            ]}},
        {"guid":{"sessionID":1,"localID":10},"type":"TEXT","name":"Label",
            "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"b"},
            "size":{"x":40,"y":20},"textData":{"characters":"73"},
            "variableConsumptionMap":{"entries":[
                {"variableField":"TEXT_DATA","variableData":{"value":{"alias":{"assetRef":{"key":"gap"}}}}}
            ]},
            "variableModeBySetMap":{"entries":[
                {"variableSetID":{"assetRef":{"key":"qa"}},"variableModeID":{"sessionID":9,"localID":2}}
            ]}}
    ]});
    let mut doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![]).unwrap();
    doc.validate().unwrap();
    assert_eq!(doc.schema_version, 36);
    let system = doc.design_system.as_ref().unwrap();
    let stroke = &system.variables["fig-1-6"];
    assert_eq!(
        stroke.scopes.as_deref(),
        Some(["STROKE_COLOR".to_string()].as_slice())
    );
    assert!(!futureox_design_kernel::design_system::scope_allows(
        stroke.scopes.as_deref(),
        "fills.0.color"
    ));
    assert!(futureox_design_kernel::design_system::scope_allows(
        stroke.scopes.as_deref(),
        "strokes.0.paint.color"
    ));
    assert_eq!(
        system.variables["fig-1-5"].scopes.as_deref(),
        Some(["ALL_FILLS".to_string()].as_slice())
    );
    assert!(futureox_design_kernel::design_system::scope_allows(
        system.variables["fig-1-5"].scopes.as_deref(),
        "fills.0.color"
    ));
    assert!(!futureox_design_kernel::design_system::scope_allows(
        system.variables["fig-1-5"].scopes.as_deref(),
        "strokes.0.paint.color"
    ));
    assert_eq!(system.variables["fig-1-7"].kind, "timing");
    assert_eq!(system.variables["fig-1-7"].values["Mode 1"], json!(200.));
    assert_eq!(system.variables["fig-1-7"].values["Mode 2"], json!(420.));
    assert_eq!(system.variables["fig-1-8"].kind, "easing");
    assert_eq!(
        system.variables["fig-1-8"].values["Mode 1"],
        json!("cubic-bezier(0.5, 0, 0.5, 1)")
    );
    assert_eq!(
        system.variables["fig-1-8"].values["Mode 2"],
        json!("cubic-bezier(0.5, 0, 0.5, 1)")
    );
    assert!(!futureox_design_kernel::design_system::binding_accepts(
        "width", "timing"
    ));
    assert_eq!(
        doc.nodes["fig-1-9"].bindings["strokes.0.paint.color"],
        "fig-1-6"
    );
    assert_eq!(doc.nodes["fig-1-9"].bindings["fills.0.color"], "fig-1-5");
    assert_eq!(doc.nodes["fig-1-9"].strokes[0].width, 1.);
    assert_eq!(doc.nodes["fig-1-10"].bindings["text"], "fig-1-4");
    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["fig-1-10"].text, "73");
    assert_eq!(doc.nodes["fig-1-9"].strokes[0].paint.color, "#112233");
    doc.nodes
        .get_mut("fig-1-10")
        .unwrap()
        .variable_modes
        .clear();
    doc.nodes.get_mut("fig-1-9").unwrap().variable_modes.clear();
    doc.design_system
        .as_mut()
        .unwrap()
        .active_modes
        .insert("qa".into(), "Mode 1".into());
    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["fig-1-10"].text, "42.50");
    assert_eq!(doc.nodes["fig-1-9"].strokes[0].paint.color, "#ffffff");
    assert_eq!(doc.nodes["fig-1-10"].bindings["text"], "fig-1-4");
    let opened =
        futureox_design_kernel::binfmt::decode(&futureox_design_kernel::binfmt::encode(&doc))
            .unwrap();
    assert_eq!(
        opened.design_system.as_ref().unwrap().variables["fig-1-8"].values["Mode 1"],
        json!("cubic-bezier(0.5, 0, 0.5, 1)")
    );
    assert_eq!(
        opened.nodes["fig-1-9"].bindings["strokes.0.paint.color"],
        "fig-1-6"
    );
    opened.validate().unwrap();
}

#[test]
fn variable_details_and_number_text_bindings_import() {
    let input = json!({"nodeChanges":[
        {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT","name":"Tokens"},
        {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","name":"Page","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
        {"guid":{"sessionID":1,"localID":3},"type":"VARIABLE_SET","name":"Primitives","key":"set-key",
            "variableSetModes":[
                {"name":"Mode 1","id":{"sessionID":9,"localID":1}},
                {"name":"Mode 2","id":{"sessionID":9,"localID":2}}
            ]},
        {"guid":{"sessionID":1,"localID":4},"type":"VARIABLE","name":"Accent QA 4","key":"accent",
            "description":"Stroke only QA",
            "codeSyntax":{"WEB":"arity4","ANDROID":"arity_4","iOS":"arityFour"},
            "variableResolvedType":"COLOR","variableSetID":{"assetRef":{"key":"set-key"}},
            "variableDataValues":{"entries":[
                {"modeID":{"sessionID":9,"localID":1},"variableData":{"value":{"colorValue":{"r":1.0,"g":0.0,"b":0.0,"a":1.0}}}}
            ]}},
        {"guid":{"sessionID":1,"localID":5},"type":"VARIABLE","name":"Gap QA 2","key":"gap",
            "variableResolvedType":"FLOAT","variableSetID":{"assetRef":{"key":"set-key"}},
            "codeSyntax":{"entries":[{"platform":"WEB","value":"gapQa2"}]},
            "variableDataValues":{"entries":[
                {"modeID":{"sessionID":9,"localID":1},"variableData":{"value":{"floatValue":42.5}}},
                {"modeID":{"sessionID":9,"localID":2},"variableData":{"value":{"floatValue":73.0}}}
            ]}},
        {"guid":{"sessionID":1,"localID":6},"type":"RECTANGLE","name":"Label","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},
            "size":{"x":80,"y":24},
            "variableConsumptionMap":{"entries":[
                {"variableField":"CHARACTERS","variableData":{"value":{"alias":{"assetRef":{"key":"gap"}}}}}
            ]}}
    ]});
    let mut doc = fig::document_from_canvas(&input, BTreeMap::new(), Vec::new()).unwrap();
    doc.validate().unwrap();
    let accent = &doc.design_system.as_ref().unwrap().variables["fig-1-4"];
    assert_eq!(accent.description, "Stroke only QA");
    assert_eq!(accent.code_syntax.web, "arity4");
    assert_eq!(accent.code_syntax.android, "arity_4");
    assert_eq!(accent.code_syntax.ios, "arityFour");
    let gap = &doc.design_system.as_ref().unwrap().variables["fig-1-5"];
    assert_eq!(gap.code_syntax.web, "gapQa2");
    assert_eq!(doc.nodes["fig-1-6"].bindings["text"], "fig-1-5");
    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["fig-1-6"].text, "42.50");
    doc.design_system
        .as_mut()
        .unwrap()
        .active_modes
        .insert("set-key".into(), "Mode 2".into());
    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["fig-1-6"].text, "73");
    let opened = binfmt::decode(&binfmt::encode(&doc)).unwrap();
    let again = &opened.design_system.as_ref().unwrap().variables["fig-1-4"];
    assert_eq!(again.description, "Stroke only QA");
    assert_eq!(again.code_syntax.web, "arity4");
}

#[test]
fn number_text_from_guid_or_parameter_map_follows_edits_and_reopens() {
    let guid = |session, local| json!({"sessionID": session, "localID": local});
    let input = json!({"nodeChanges":[
        {"guid": guid(1, 1), "type": "DOCUMENT", "name": "Variables"},
        {"guid": guid(1, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(1, 1), "position": "a"}},
        {"guid": guid(1, 3), "type": "VARIABLE_SET", "name": "QA", "key": "qa",
            "variableSetModes": [
                {"name": "Mode 1", "id": guid(9, 1)},
                {"name": "Mode 2", "id": guid(9, 2)}
            ]},
        {"guid": guid(1, 4), "type": "VARIABLE", "name": "Gap QA 2", "key": "gap",
            "variableResolvedType": "FLOAT", "variableSetID": {"assetRef": {"key": "qa"}},
            "variableDataValues": {"entries": [
                {"modeID": guid(9, 1), "variableData": {"value": {"floatValue": 42.5}}},
                {"modeID": guid(9, 2), "variableData": {"value": {"floatValue": 73.0}}}
            ]}},
        {"guid": guid(1, 10), "type": "TEXT", "name": "By guid",
            "parentIndex": {"guid": guid(1, 2), "position": "a"},
            "size": {"x": 40., "y": 20.}, "textData": {"characters": "73"},
            "variableConsumptionMap": {"entries": [
                {"variableField": "TEXT_DATA", "variableData": {
                    "dataType": "ALIAS", "resolvedDataType": "FLOAT",
                    "value": {"alias": {"guid": guid(1, 4)}}
                }}
            ]},
            "variableModeBySetMap": {"entries": [
                {"variableSetID": {"assetRef": {"key": "qa"}}, "variableModeID": guid(9, 2)}
            ]}},
        {"guid": guid(1, 11), "type": "TEXT", "name": "By parameter map",
            "parentIndex": {"guid": guid(1, 2), "position": "b"},
            "size": {"x": 40., "y": 20.}, "textData": {"characters": "73"},
            "parameterConsumptionMap": {"entries": [
                {"variableField": "VISIBLE", "variableData": {
                    "dataType": "PROP_REF", "resolvedDataType": "BOOLEAN",
                    "value": {"propRefValue": {"defId": guid(9, 9)}}
                }},
                {"variableField": "TEXT_DATA", "variableData": {
                    "dataType": "ALIAS", "resolvedDataType": "FLOAT",
                    "value": {"alias": {"assetRef": {"key": "gap"}}}
                }}
            ]},
            "variableModeBySetMap": {"entries": [
                {"variableSetID": {"guid": guid(1, 3)}, "variableModeID": guid(9, 2)}
            ]}}
    ]});
    let mut doc = fig::document_from_canvas(&input, BTreeMap::new(), Vec::new()).unwrap();
    doc.validate().unwrap();
    assert_eq!(doc.nodes["fig-1-10"].bindings["text"], "fig-1-4");
    assert_eq!(doc.nodes["fig-1-11"].bindings["text"], "fig-1-4");
    assert!(doc.nodes["fig-1-11"].bindings.get("visible").is_none());
    let notes = doc
        .design_system
        .as_ref()
        .unwrap()
        .sketch_containers
        .get("figDocument")
        .and_then(|receipt| receipt.get("notes"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    assert!(
        notes.iter().all(|note| note.as_str() != Some(
            "FIG variable fields without an executable property are retained as figVariableConsumption"
        )),
        "{notes:?}"
    );
    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["fig-1-10"].text, "73");
    assert_eq!(doc.nodes["fig-1-11"].text, "73");
    let mut editor = DocumentEditor::new(doc).unwrap();
    let mut inherited = editor.document().clone();
    inherited
        .nodes
        .get_mut("fig-1-10")
        .unwrap()
        .variable_modes
        .clear();
    inherited
        .nodes
        .get_mut("fig-1-11")
        .unwrap()
        .variable_modes
        .clear();
    futureox_design_kernel::design_system::resolve(&mut inherited).unwrap();
    let patch = DocumentPatch::between(editor.document(), &inherited).unwrap();
    editor.apply(editor.revision(), patch).unwrap();
    assert_eq!(editor.document().nodes["fig-1-10"].text, "42.50");
    assert_eq!(editor.document().nodes["fig-1-11"].text, "42.50");
    assert_eq!(
        editor.document().nodes["fig-1-10"].bindings["text"],
        "fig-1-4"
    );
    let mut edited = editor.document().clone();
    edited
        .design_system
        .as_mut()
        .unwrap()
        .variables
        .get_mut("fig-1-4")
        .unwrap()
        .values
        .insert("Mode 1".into(), json!(18.0));
    futureox_design_kernel::design_system::resolve(&mut edited).unwrap();
    let patch = DocumentPatch::between(editor.document(), &edited).unwrap();
    editor.apply(editor.revision(), patch).unwrap();
    assert_eq!(editor.document().nodes["fig-1-10"].text, "18");
    assert_eq!(editor.document().nodes["fig-1-11"].text, "18");
    editor.undo().unwrap();
    assert_eq!(editor.document().nodes["fig-1-10"].text, "42.50");
    assert_eq!(
        editor.document().design_system.as_ref().unwrap().variables["fig-1-4"].values["Mode 1"],
        json!(42.5)
    );
    editor.undo().unwrap();
    assert_eq!(editor.document().nodes["fig-1-10"].text, "73");
    assert_eq!(
        editor.document().nodes["fig-1-10"]
            .variable_modes
            .get("qa")
            .map(String::as_str),
        Some("Mode 2")
    );
    editor.redo().unwrap();
    editor.redo().unwrap();
    let opened = binfmt::decode(&binfmt::encode(editor.document())).unwrap();
    assert_eq!(opened.nodes["fig-1-10"].text, "18");
    assert_eq!(opened.nodes["fig-1-11"].bindings["text"], "fig-1-4");
    assert_eq!(
        opened.design_system.as_ref().unwrap().variables["fig-1-4"].values["Mode 2"],
        json!(73.0)
    );
    opened.validate().unwrap();
}

#[test]
fn number_text_named_only_by_the_text_data_ordinal_follows_edits_and_reopens() {
    let guid = |session, local| json!({"sessionID": session, "localID": local});
    let alias = json!({"dataType": "ALIAS", "resolvedDataType": "FLOAT", "value": {"alias": {"guid": guid(1, 4)}}});
    for (name, entry) in [
        (
            "ordinal",
            json!({"nodeField": 42, "variableData": alias.clone()}),
        ),
        (
            "missing",
            json!({"nodeField": 42, "variableField": "MISSING", "variableData": alias.clone()}),
        ),
    ] {
        let input = json!({"nodeChanges":[
            {"guid": guid(1, 1), "type": "DOCUMENT", "name": "Variables"},
            {"guid": guid(1, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(1, 1), "position": "a"}},
            {"guid": guid(1, 3), "type": "VARIABLE_SET", "name": "QA", "key": "qa",
                "variableSetModes": [
                    {"name": "Mode 1", "id": guid(9, 1)},
                    {"name": "Mode 2", "id": guid(9, 2)}
                ]},
            {"guid": guid(1, 4), "type": "VARIABLE", "name": "Gap QA 2", "key": "gap",
                "variableResolvedType": "FLOAT", "variableSetID": {"assetRef": {"key": "qa"}},
                "variableDataValues": {"entries": [
                    {"modeID": guid(9, 1), "variableData": {"value": {"floatValue": 42.5}}},
                    {"modeID": guid(9, 2), "variableData": {"value": {"floatValue": 73.0}}}
                ]}},
            {"guid": guid(1, 10), "type": "TEXT", "name": name,
                "parentIndex": {"guid": guid(1, 2), "position": "a"},
                "size": {"x": 40., "y": 20.}, "textData": {"characters": "73"},
                "variableConsumptionMap": {"entries": [entry]},
                "variableModeBySetMap": {"entries": [
                    {"variableSetID": {"assetRef": {"key": "qa"}}, "variableModeID": guid(9, 2)}
                ]}}
        ]});
        let mut doc = fig::document_from_canvas(&input, BTreeMap::new(), Vec::new()).unwrap();
        doc.validate().unwrap();
        assert_eq!(doc.nodes["fig-1-10"].bindings["text"], "fig-1-4", "{name}");
        let notes = doc
            .design_system
            .as_ref()
            .unwrap()
            .sketch_containers
            .get("figDocument")
            .and_then(|receipt| receipt.get("notes"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        assert!(
            notes.iter().all(|note| note.as_str() != Some(
                "FIG variable fields without an executable property are retained as figVariableConsumption"
            )),
            "{name} {notes:?}"
        );
        futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
        assert_eq!(doc.nodes["fig-1-10"].text, "73", "{name}");
        let mut editor = DocumentEditor::new(doc).unwrap();
        let mut inherited = editor.document().clone();
        inherited
            .nodes
            .get_mut("fig-1-10")
            .unwrap()
            .variable_modes
            .clear();
        futureox_design_kernel::design_system::resolve(&mut inherited).unwrap();
        let patch = DocumentPatch::between(editor.document(), &inherited).unwrap();
        editor.apply(editor.revision(), patch).unwrap();
        assert_eq!(editor.document().nodes["fig-1-10"].text, "42.50", "{name}");
        assert_eq!(
            editor.document().nodes["fig-1-10"].bindings["text"],
            "fig-1-4"
        );
        let mut edited = editor.document().clone();
        edited
            .design_system
            .as_mut()
            .unwrap()
            .variables
            .get_mut("fig-1-4")
            .unwrap()
            .values
            .insert("Mode 1".into(), json!(18.0));
        futureox_design_kernel::design_system::resolve(&mut edited).unwrap();
        let patch = DocumentPatch::between(editor.document(), &edited).unwrap();
        editor.apply(editor.revision(), patch).unwrap();
        assert_eq!(editor.document().nodes["fig-1-10"].text, "18", "{name}");
        editor.undo().unwrap();
        assert_eq!(editor.document().nodes["fig-1-10"].text, "42.50", "{name}");
        editor.undo().unwrap();
        assert_eq!(editor.document().nodes["fig-1-10"].text, "73", "{name}");
        editor.redo().unwrap();
        editor.redo().unwrap();
        let opened = binfmt::decode(&binfmt::encode(editor.document())).unwrap();
        assert_eq!(opened.nodes["fig-1-10"].text, "18", "{name}");
        assert_eq!(opened.nodes["fig-1-10"].bindings["text"], "fig-1-4");
        opened.validate().unwrap();
    }
    let size_only = json!({"nodeChanges":[
        {"guid": guid(1, 1), "type": "DOCUMENT", "name": "Variables"},
        {"guid": guid(1, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(1, 1), "position": "a"}},
        {"guid": guid(1, 3), "type": "VARIABLE_SET", "name": "QA", "key": "qa",
            "variableSetModes": [{"name": "Mode 1", "id": guid(9, 1)}]},
        {"guid": guid(1, 4), "type": "VARIABLE", "name": "Gap QA 2", "key": "gap",
            "variableResolvedType": "FLOAT", "variableSetID": {"assetRef": {"key": "qa"}},
            "variableDataValues": {"entries": [
                {"modeID": guid(9, 1), "variableData": {"value": {"floatValue": 42.5}}}
            ]}},
        {"guid": guid(1, 10), "type": "TEXT", "name": "Size ordinal",
            "parentIndex": {"guid": guid(1, 2), "position": "a"},
            "size": {"x": 40., "y": 20.}, "textData": {"characters": "73"},
            "variableConsumptionMap": {"entries": [
                {"nodeField": 11, "variableData": alias}
            ]}}
    ]});
    let size_doc = fig::document_from_canvas(&size_only, BTreeMap::new(), Vec::new()).unwrap();
    assert!(size_doc.nodes["fig-1-10"].bindings.get("text").is_none());
    assert!(size_doc.nodes["fig-1-10"].bindings.get("width").is_none());
}

#[test]
fn stringify_expression_number_text_binding_follows_mode_switches_edits_undo_and_fd_roundtrip() {
    let guid = |session, local| json!({"sessionID": session, "localID": local});
    let stringify_alias = json!({
        "dataType": "EXPRESSION",
        "resolvedDataType": "STRING",
        "value": {
            "expressionValue": {
                "expressionFunction": "STRINGIFY",
                "expressionArguments": [{
                    "dataType": "ALIAS",
                    "resolvedDataType": "FLOAT",
                    "value": {"alias": {"guid": guid(1, 4)}}
                }]
            }
        }
    });
    let stringify_prop_ref = json!({
        "dataType": "EXPRESSION",
        "resolvedDataType": "STRING",
        "value": {
            "expressionValue": {
                "expressionFunction": "STRINGIFY",
                "expressionArguments": [{
                    "dataType": "PROP_REF",
                    "resolvedDataType": "FLOAT",
                    "value": {"propRefValue": {"defId": guid(9, 99)}}
                }]
            }
        }
    });
    let input = json!({"nodeChanges":[
        {"guid": guid(1, 1), "type": "DOCUMENT", "name": "Variables QA"},
        {"guid": guid(1, 2), "type": "CANVAS", "name": "Page 1", "parentIndex": {"guid": guid(1, 1), "position": "a"}},
        {"guid": guid(1, 3), "type": "VARIABLE_SET", "name": "QA", "key": "qa",
            "variableSetModes": [
                {"name": "Mode 1", "id": guid(9, 1)},
                {"name": "Mode 2", "id": guid(9, 2)}
            ]},
        {"guid": guid(1, 4), "type": "VARIABLE", "name": "Gap QA 2", "key": "gap",
            "variableResolvedType": "FLOAT", "variableSetID": {"assetRef": {"key": "qa"}},
            "variableDataValues": {"entries": [
                {"modeID": guid(9, 1), "variableData": {"value": {"floatValue": 42.5}}},
                {"modeID": guid(9, 2), "variableData": {"value": {"floatValue": 73.0}}}
            ]}},
        {"guid": guid(1, 5), "type": "VARIABLE", "name": "body/medium/lineHeight", "key": "lh",
            "variableResolvedType": "FLOAT", "variableSetID": {"assetRef": {"key": "qa"}},
            "variableScopes": ["LINE_HEIGHT"],
            "variableDataValues": {"entries": [
                {"modeID": guid(9, 1), "variableData": {"value": {"floatValue": 16.0}}},
                {"modeID": guid(9, 2), "variableData": {"value": {"floatValue": 24.0}}}
            ]}},
        {"guid": guid(1, 10), "type": "TEXT", "name": "Bound Number Text",
            "parentIndex": {"guid": guid(1, 2), "position": "a"},
            "size": {"x": 80., "y": 24.}, "fontSize": 11., "textData": {"characters": "73"},
            "lineHeight": {"units": "PIXELS", "value": 24.},
            "parameterConsumptionMap": {"entries": [
                {"variableField": "TEXT_DATA", "variableData": stringify_alias},
                {"variableField": "LINE_HEIGHT", "variableData": {"dataType": "ALIAS", "resolvedDataType": "FLOAT", "value": {"alias": {"guid": guid(1, 5)}}}}
            ]},
            "variableModeBySetMap": {"entries": [
                {"variableSetID": {"assetRef": {"key": "qa"}}, "variableModeID": guid(9, 2)}
            ]}},
        {"guid": guid(1, 11), "type": "TEXT", "name": "PropRef Stringify",
            "parentIndex": {"guid": guid(1, 2), "position": "b"},
            "size": {"x": 40., "y": 20.}, "textData": {"characters": "0"},
            "parameterConsumptionMap": {"entries": [
                {"variableField": "TEXT_DATA", "variableData": stringify_prop_ref}
            ]}},
        {"guid": guid(1, 12), "type": "FRAME", "name": "Dormant Stack Spacing",
            "parentIndex": {"guid": guid(1, 2), "position": "c"},
            "size": {"x": 100., "y": 40.}, "stackMode": "NONE",
            "variableConsumptionMap": {"entries": [
                {"variableField": "STACK_SPACING", "variableData": {"dataType": "ALIAS", "resolvedDataType": "FLOAT", "value": {"alias": {"guid": guid(1, 4)}}}}
            ]}}
    ]});
    let mut doc = fig::document_from_canvas(&input, BTreeMap::new(), Vec::new()).unwrap();
    doc.validate().unwrap();
    assert_eq!(doc.nodes["fig-1-10"].bindings["text"], "fig-1-4");
    assert_eq!(
        doc.nodes["fig-1-10"].bindings["textStyle.lineHeight"],
        "fig-1-5"
    );
    assert!(!doc.nodes["fig-1-11"].bindings.contains_key("text"));
    assert!(!doc.nodes["fig-1-12"].bindings.contains_key("layout.gap"));

    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    assert_eq!(doc.nodes["fig-1-10"].text, "73");
    assert_eq!(
        doc.nodes["fig-1-10"]
            .text_style
            .as_ref()
            .unwrap()
            .line_height_pixels,
        Some(24.0)
    );

    let mut editor = DocumentEditor::new(doc).unwrap();
    let mut auto_mode = editor.document().clone();
    auto_mode
        .nodes
        .get_mut("fig-1-10")
        .unwrap()
        .variable_modes
        .clear();
    futureox_design_kernel::design_system::resolve(&mut auto_mode).unwrap();
    let patch = DocumentPatch::between(editor.document(), &auto_mode).unwrap();
    editor.apply(editor.revision(), patch).unwrap();
    assert_eq!(editor.document().nodes["fig-1-10"].text, "42.50");
    assert_eq!(
        editor.document().nodes["fig-1-10"]
            .text_style
            .as_ref()
            .unwrap()
            .line_height_pixels,
        Some(16.0)
    );

    let mut edited = editor.document().clone();
    edited
        .design_system
        .as_mut()
        .unwrap()
        .variables
        .get_mut("fig-1-4")
        .unwrap()
        .values
        .insert("Mode 1".into(), json!(99.25));
    futureox_design_kernel::design_system::resolve(&mut edited).unwrap();
    let patch = DocumentPatch::between(editor.document(), &edited).unwrap();
    editor.apply(editor.revision(), patch).unwrap();
    assert_eq!(editor.document().nodes["fig-1-10"].text, "99.25");

    editor.undo().unwrap();
    assert_eq!(editor.document().nodes["fig-1-10"].text, "42.50");
    editor.undo().unwrap();
    assert_eq!(editor.document().nodes["fig-1-10"].text, "73");
    editor.redo().unwrap();
    assert_eq!(editor.document().nodes["fig-1-10"].text, "42.50");

    let reopened = binfmt::decode(&binfmt::encode(editor.document())).unwrap();
    reopened.validate().unwrap();
    assert_eq!(reopened.nodes["fig-1-10"].text, "42.50");
    assert_eq!(reopened.nodes["fig-1-10"].bindings["text"], "fig-1-4");
}

#[test]
fn figma_draw_constructs_and_uniform_grid_import_without_aborting() {
    let guid = |session, local| json!({"sessionID": session, "localID": local});
    let flex_track = |id| {
        json!({
            "id": id,
            "trackSize": {
                "minSizing": {"type": "FLEX", "value": 1.0},
                "maxSizing": {"type": "FLEX", "value": 1.0}
            }
        })
    };
    let input = json!({"nodeChanges":[
        {"guid": guid(1, 1), "type": "DOCUMENT", "name": "Figma Draw"},
        {"guid": guid(1, 2), "type": "CANVAS", "name": "Page 1", "parentIndex": {"guid": guid(1, 1), "position": "a"}},
        {"guid": guid(1, 3), "type": "VARIABLE_SET", "name": "Colors", "key": "colors",
            "variableSetModes": [{"name": "Light", "id": guid(9, 1)}]},
        {"guid": guid(1, 4), "type": "VARIABLE", "name": "Accent", "key": "accent",
            "variableResolvedType": "COLOR", "variableSetID": {"assetRef": {"key": "colors"}},
            "variableDataValues": {"entries": [
                {"modeID": guid(9, 1), "variableData": {"value": {"colorValue": {"r": 0.2, "g": 0.4, "b": 0.8, "a": 1.0}}}}
            ]}},
        {"guid": guid(1, 10), "type": "TRANSFORM", "name": "Repeater",
            "parentIndex": {"guid": guid(1, 2), "position": "a"},
            "size": {"x": 200., "y": 200.},
            "transformModifiers": [{"type": "REPEAT"}]},
        {"guid": guid(1, 11), "type": "TEXT_PATH", "name": "Curved label",
            "parentIndex": {"guid": guid(1, 10), "position": "a"},
            "size": {"x": 120., "y": 24.}, "fontSize": 14.,
            "lineHeight": {"units": "PIXELS", "value": 0.},
            "textData": {"characters": "Draw on path"}},
        {"guid": guid(1, 12), "type": "FRAME", "name": "Pattern & Grain Card",
            "parentIndex": {"guid": guid(1, 2), "position": "b"},
            "size": {"x": 96., "y": 96.},
            "cornerRadius": 11_162_791.,
            "fillPaints": [
                {"type": "PATTERN", "opacity": 1., "visible": true},
                {"type": "SOLID", "color": {"r": 1., "g": 0., "b": 0., "a": 1.}, "opacity": 1., "visible": true,
                    "colorVar": {"value": {"alias": {"guid": guid(1, 4)}}}}
            ],
            "effects": [
                {"type": "GRAIN", "visible": true, "radius": 4., "noiseSize": {"x": 0., "y": 0.}}
            ]},
        {"guid": guid(1, 13), "type": "BOOLEAN_OPERATION", "name": "Empty Union",
            "parentIndex": {"guid": guid(1, 2), "position": "c"},
            "booleanOperation": "UNION",
            "size": {"x": null, "y": null},
            "transform": {"m00": null, "m01": null, "m02": null, "m10": null, "m11": null, "m12": null}},
        {"guid": guid(1, 14), "type": "FRAME", "name": "See it in action",
            "parentIndex": {"guid": guid(1, 2), "position": "d"},
            "size": {"x": 600., "y": 720.},
            "stackMode": "GRID",
            "stackHorizontalPadding": 28., "stackVerticalPadding": 28.,
            "stackPaddingRight": 28., "stackPaddingBottom": 28.,
            "gridColumnGap": 24., "gridRowGap": 24.,
            "gridColumns": {"entries": [{"id": guid(8, 1), "position": "!"}]},
            "gridRows": {"entries": [{"id": guid(8, 2), "position": "!"}]},
            "gridColumnsSizing": {"entries": [flex_track(guid(8, 1))]},
            "gridRowsSizing": {"entries": [flex_track(guid(8, 2))]}},
        {"guid": guid(1, 15), "type": "FRAME", "name": "Video aside",
            "parentIndex": {"guid": guid(1, 14), "position": "a"},
            "size": {"x": 544., "y": 664.},
            "stackChildPrimaryGrow": 1., "stackChildAlignSelf": "STRETCH",
            "gridChildHorizontalAlign": "MIN", "gridChildVerticalAlign": "MIN"}
    ]});
    let mut doc = fig::document_from_canvas(&input, BTreeMap::new(), Vec::new()).unwrap();
    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    assert_eq!(doc.nodes["fig-1-10"].kind, "group");
    assert_eq!(doc.nodes["fig-1-11"].kind, "text");
    assert_eq!(
        doc.nodes["fig-1-11"]
            .text_style
            .as_ref()
            .unwrap()
            .line_height,
        0.1
    );
    assert_eq!(doc.nodes["fig-1-12"].radii, [1e7; 4]);
    assert_eq!(doc.nodes["fig-1-12"].fills.len(), 1);
    assert_eq!(doc.nodes["fig-1-12"].bindings["fills.0.color"], "fig-1-4");
    assert!(doc.nodes["fig-1-13"].boolean_operation.is_none());
    assert_eq!(
        doc.nodes["fig-1-14"].layout.as_ref().unwrap().mode,
        futureox_design_kernel::layout::Flow::Grid
    );
    assert_eq!(doc.nodes["fig-1-14"].layout.as_ref().unwrap().columns, 1);
    assert!(doc.nodes["fig-1-14"].layout.as_ref().unwrap().fill_rows);

    // Non-uniform FLEX or FIXED tracks (1fr vs 2fr) import as native heterogeneous Grid tracks.
    let mut non_uniform = input.clone();
    non_uniform["nodeChanges"][8]["gridColumns"]["entries"] = json!([
        {"id": guid(8, 1), "position": "!"},
        {"id": guid(8, 3), "position": "\""}
    ]);
    non_uniform["nodeChanges"][8]["gridColumnsSizing"]["entries"] = json!([
        flex_track(guid(8, 1)),
        {"id": guid(8, 3), "trackSize": {"minSizing": {"type": "FLEX", "value": 2.0}, "maxSizing": {"type": "FLEX", "value": 2.0}}}
    ]);
    let mut non_uniform_doc =
        fig::document_from_canvas(&non_uniform, BTreeMap::new(), Vec::new()).unwrap();
    futureox_design_kernel::design_system::resolve(&mut non_uniform_doc).unwrap();
    non_uniform_doc.validate().unwrap();
    let grid_layout = non_uniform_doc.nodes["fig-1-14"]
        .layout
        .as_ref()
        .expect("heterogeneous grid layout");
    assert_eq!(grid_layout.columns, 2);
    assert_eq!(
        grid_layout.grid_columns,
        vec![
            futureox_design_kernel::layout::GridTrack::Flex { value: 1.0 },
            futureox_design_kernel::layout::GridTrack::Flex { value: 2.0 },
        ]
    );
    let (col_widths, _) =
        futureox_design_kernel::layout::grid_tracks(&non_uniform_doc, "fig-1-14").unwrap();
    assert_eq!(col_widths.len(), 2);
    assert!(
        (col_widths[1] - col_widths[0] * 2.0).abs() < 1e-6,
        "{col_widths:?}"
    );

    // Unequal minmax(FIXED 100, FIXED 300) tracks stay as native minmax tracks.
    let mut minmax_grid = input.clone();
    minmax_grid["nodeChanges"][8]["gridColumnsSizing"]["entries"] = json!([
        {"id": guid(8, 1), "trackSize": {"minSizing": {"type": "FIXED", "value": 100.0}, "maxSizing": {"type": "FIXED", "value": 300.0}}}
    ]);
    let minmax_doc = fig::document_from_canvas(&minmax_grid, BTreeMap::new(), Vec::new()).unwrap();
    minmax_doc.validate().unwrap();
    let minmax_layout = minmax_doc.nodes["fig-1-14"]
        .layout
        .as_ref()
        .expect("minmax grid layout");
    assert_eq!(
        minmax_layout.mode,
        futureox_design_kernel::layout::Flow::Grid
    );
    assert_eq!(minmax_layout.columns, 1);
    assert_eq!(
        minmax_layout.grid_columns,
        vec![futureox_design_kernel::layout::GridTrack::MinMax {
            base: futureox_design_kernel::layout::GridTrackBase::Hug,
            min: Some(100.0),
            max: Some(300.0),
        }]
    );

    // Malformed GRID without track definitions still rejects cleanly.
    let mut malformed = input.clone();
    malformed["nodeChanges"][8]["gridColumns"]["entries"] = json!([]);
    let err = fig::document_from_canvas(&malformed, BTreeMap::new(), Vec::new()).unwrap_err();
    assert!(err.to_string().contains("GRID"), "{err}");
}

#[test]
fn fig_code_library_f32_dash_wrapped_space_between_and_over64_baked_booleans_import_and_roundtrip()
{
    let guid = |s: u32, l: u32| json!({"sessionID": s, "localID": l});
    // Baked command blob for a 20x20 rectangle: MoveTo(0,0), LineTo(20,0), LineTo(20,20), LineTo(0,20), Close.
    let mut baked_blob = Vec::new();
    let push_f32 = |buf: &mut Vec<u8>, v: f32| buf.extend_from_slice(&v.to_le_bytes());
    baked_blob.push(1);
    push_f32(&mut baked_blob, 0.);
    push_f32(&mut baked_blob, 0.);
    baked_blob.push(2);
    push_f32(&mut baked_blob, 20.);
    push_f32(&mut baked_blob, 0.);
    baked_blob.push(2);
    push_f32(&mut baked_blob, 20.);
    push_f32(&mut baked_blob, 20.);
    baked_blob.push(2);
    push_f32(&mut baked_blob, 0.);
    push_f32(&mut baked_blob, 20.);
    baked_blob.push(0);

    let mut changes = vec![
        json!({"guid": guid(1, 1), "type": "DOCUMENT", "name": "Community Kit"}),
        json!({"guid": guid(1, 2), "type": "CANVAS", "name": "Page 1", "parentIndex": {"guid": guid(1, 1), "position": "a"}}),
        json!({"guid": guid(9, 1), "type": "CODE_LIBRARY", "name": "CodeLib", "visible": false, "parentIndex": {"guid": guid(1, 1), "position": "z"}}),
        json!({
            "guid": guid(1, 3), "type": "FRAME", "name": "Cards",
            "parentIndex": {"guid": guid(1, 2), "position": "a"},
            "size": {"x": 100., "y": 200.},
            "stackMode": "HORIZONTAL", "stackWrap": "WRAP",
            "stackSpacing": 10., "stackCounterSpacing": 8.,
            "stackCounterAlignContent": "SPACE_BETWEEN"
        }),
        json!({"guid": guid(1, 4), "type": "RECTANGLE", "name": "Card A", "parentIndex": {"guid": guid(1, 3), "position": "a"}, "size": {"x": 60., "y": 30.}}),
        json!({
            "guid": guid(1, 5), "type": "RECTANGLE", "name": "Card B",
            "parentIndex": {"guid": guid(1, 3), "position": "b"}, "size": {"x": 60., "y": 30.},
            "strokeWeight": 1., "strokeCap": "ROUND", "strokeJoin": "ROUND",
            "dashPattern": [1e-6_f32 as f64, 2.0],
            "strokePaints": [{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 0., "a": 1.}, "visible": true}]
        }),
        json!({
            "guid": guid(1, 6), "type": "BOOLEAN_OPERATION", "name": "Exclude 65",
            "parentIndex": {"guid": guid(1, 2), "position": "b"},
            "booleanOperation": "XOR",
            "size": {"x": 20., "y": 20.},
            "fillPaints": [{"type": "SOLID", "color": {"r": 0.2, "g": 0.4, "b": 0.8, "a": 1.}, "visible": true}],
            "fillGeometry": [{"windingRule": "EVENODD", "commandsBlob": 0, "styleID": 0}]
        }),
    ];
    for idx in 0..65u32 {
        changes.push(json!({
            "guid": guid(2, idx + 1), "type": "RECTANGLE", "name": format!("Op {idx}"),
            "parentIndex": {"guid": guid(1, 6), "position": format!("p{idx:03}")},
            "size": {"x": 4., "y": 4.}
        }));
    }
    let input = json!({"nodeChanges": changes});
    let mut doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![baked_blob]).unwrap();
    assert!(
        !doc.nodes.contains_key("fig-9-1"),
        "CODE_LIBRARY stays out of visual layer map"
    );
    assert!(doc.schema_version >= 38);
    doc.validate().unwrap();
    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    let fonts = futureox_design_kernel::font::Fonts::new();
    futureox_design_kernel::layout::resolve(&mut doc, &fonts).unwrap();
    doc.validate().unwrap();
    assert_eq!(doc.nodes["fig-1-4"].transform.0[5], 0.);
    assert_eq!(doc.nodes["fig-1-5"].transform.0[5], 170.);
    assert_eq!(doc.nodes["fig-1-6"].kind, "vector");
    assert_eq!(
        doc.nodes["fig-1-6"].boolean_operation,
        Some(futureox_design_kernel::boolean::Operation::Exclude)
    );
    assert_eq!(doc.nodes["fig-1-6"].children.len(), 2);
    fn collect_bool_leaves(doc: &Document, id: &str, out: &mut Vec<String>) {
        let n = &doc.nodes[id];
        if n.boolean_operation.is_some() && !n.children.is_empty() {
            assert!(n.children.len() <= 64);
            for cid in &n.children {
                collect_bool_leaves(doc, cid, out);
            }
        } else {
            out.push(n.name.clone());
        }
    }
    let mut leaves = Vec::new();
    collect_bool_leaves(&doc, "fig-1-6", &mut leaves);
    assert_eq!(
        leaves,
        (0..65).map(|i| format!("Op {i}")).collect::<Vec<_>>()
    );

    let reopened = binfmt::decode(&binfmt::encode(&doc)).unwrap();
    reopened.validate().unwrap();
    let fig_bytes = fig::export_fig(&reopened).unwrap();
    let fig_reopened = fig::import_fig_native(&fig_bytes).unwrap();
    fig_reopened.validate().unwrap();
    let sketch_bytes = futureox_design_kernel::interop::export_sketch(&reopened).unwrap();
    let sketch_reopened =
        futureox_design_kernel::interop::import_sketch_report(&sketch_bytes).unwrap();
    sketch_reopened.document.validate().unwrap();
}

#[test]
fn issues_7542_and_7543_mixed_regions_and_over64_booleans_native_parity() {
    let guid = |s: u32, l: u32| json!({"sessionID": s, "localID": l});
    let push_u32 = |buf: &mut Vec<u8>, v: u32| buf.extend_from_slice(&v.to_le_bytes());
    let push_f32 = |buf: &mut Vec<u8>, v: f32| buf.extend_from_slice(&v.to_le_bytes());
    let rect_cmd = |x0: f32, y0: f32, x1: f32, y1: f32| {
        let mut buf = Vec::new();
        buf.push(1);
        push_f32(&mut buf, x0);
        push_f32(&mut buf, y0);
        for (x, y) in [(x1, y0), (x1, y1), (x0, y1)] {
            buf.push(2);
            push_f32(&mut buf, x);
            push_f32(&mut buf, y);
        }
        buf.push(0);
        buf
    };
    let two_region_network = |s0: u32, w0: u32, s1: u32, w1: u32| {
        let mut buf = Vec::new();
        for w in [8u32, 8, 2] {
            push_u32(&mut buf, w);
        }
        for &(x, y) in &[
            (0f32, 0f32),
            (20., 0.),
            (20., 20.),
            (0., 20.),
            (30., 0.),
            (50., 0.),
            (50., 20.),
            (30., 20.),
        ] {
            push_u32(&mut buf, 0);
            push_f32(&mut buf, x);
            push_f32(&mut buf, y);
        }
        for (a, b) in [
            (0, 1),
            (1, 2),
            (2, 3),
            (3, 0),
            (4, 5),
            (5, 6),
            (6, 7),
            (7, 4),
        ] {
            push_u32(&mut buf, 0);
            push_u32(&mut buf, a);
            push_f32(&mut buf, 0.);
            push_f32(&mut buf, 0.);
            push_u32(&mut buf, b);
            push_f32(&mut buf, 0.);
            push_f32(&mut buf, 0.);
        }
        for (word, base) in [((s0 << 1) | w0, 0u32), ((s1 << 1) | w1, 4u32)] {
            push_u32(&mut buf, word);
            push_u32(&mut buf, 1);
            push_u32(&mut buf, 4);
            for e in base..base + 4 {
                push_u32(&mut buf, e);
            }
        }
        buf
    };

    // #7542: baked [0,0] vs network [1,1] with [NONZERO, ODD] recovers cleanly when un-overridden.
    let net_eq = two_region_network(1, 1, 1, 0);
    let r0 = rect_cmd(0., 0., 20., 20.);
    let r1 = rect_cmd(30., 0., 50., 20.);
    let mixed_ok = json!({"nodeChanges":[
        {"guid": guid(1, 1), "type": "DOCUMENT", "name": "Doc"},
        {"guid": guid(1, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(1, 1), "position": "a"}},
        {
            "guid": guid(1, 3), "type": "VECTOR", "name": "MixedEq",
            "parentIndex": {"guid": guid(1, 2), "position": "a"},
            "size": {"x": 50., "y": 20.},
            "fillPaints": [{"type": "SOLID", "color": {"r": 1., "g": 0., "b": 0., "a": 1.}, "visible": true}],
            "fillGeometry": [
                {"windingRule": "NONZERO", "commandsBlob": 1},
                {"windingRule": "ODD", "commandsBlob": 2}
            ],
            "vectorData": {"vectorNetworkBlob": 0, "normalizedSize": {"x": 50., "y": 20.}}
        }
    ]});
    let doc_eq = fig::document_from_canvas(
        &mixed_ok,
        BTreeMap::new(),
        vec![net_eq.clone(), r0.clone(), r1.clone()],
    )
    .unwrap();
    doc_eq.validate().unwrap();
    assert_eq!(doc_eq.nodes["fig-1-3"].kind, "group");
    assert_eq!(doc_eq.nodes["fig-1-3"].children.len(), 2);
    assert_eq!(
        doc_eq.nodes["fig-1-3:region:0"]
            .vector_geometry
            .as_ref()
            .unwrap()
            .fill_rule,
        "nonzero"
    );
    assert_eq!(
        doc_eq.nodes["fig-1-3:region:1"]
            .vector_geometry
            .as_ref()
            .unwrap()
            .fill_rule,
        "evenodd"
    );

    // #7542: genuine winding conflict stays rejected.
    let net_conflict = two_region_network(0, 0, 0, 1);
    let err = fig::document_from_canvas(
        &mixed_ok,
        BTreeMap::new(),
        vec![net_conflict, r0.clone(), r1.clone()],
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("does not match its source region"),
        "{err}"
    );

    // #7543: 77-operand SUBTRACT without fillGeometry structures left-associatively and exports cleanly.
    let mut sub_changes = vec![
        json!({"guid": guid(1, 1), "type": "DOCUMENT", "name": "Sub77"}),
        json!({"guid": guid(1, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(1, 1), "position": "a"}}),
        json!({
            "guid": guid(1, 3), "type": "BOOLEAN_OPERATION", "name": "Sub77",
            "parentIndex": {"guid": guid(1, 2), "position": "a"},
            "booleanOperation": "SUBTRACT",
            "size": {"x": 200., "y": 160.},
            "fillPaints": [{"type": "SOLID", "color": {"r": 0.1, "g": 0.4, "b": 0.85, "a": 1.}, "visible": true}]
        }),
    ];
    for idx in 0..77u32 {
        sub_changes.push(json!({
            "guid": guid(2, idx + 1), "type": "RECTANGLE", "name": format!("Op {idx}"),
            "parentIndex": {"guid": guid(1, 3), "position": format!("p{idx:04}")},
            "size": {"x": if idx == 0 { 200. } else { 8. }, "y": if idx == 0 { 160. } else { 8. }}
        }));
    }
    let sub_doc = fig::document_from_canvas(
        &json!({"nodeChanges": sub_changes}),
        BTreeMap::new(),
        Vec::new(),
    )
    .unwrap();
    sub_doc.validate().unwrap();
    assert_eq!(sub_doc.nodes["fig-1-3"].children.len(), 14);
    let sub_exported = fig::export_fig(&sub_doc).unwrap();
    let sub_reopened = fig::import_fig_native(&sub_exported).unwrap();
    sub_reopened.validate().unwrap();

    // #7543: over-depth 65-operand boolean with baked outline degrades cleanly with receipt instead of exceeding depth 64.
    let mut deep_changes = vec![
        json!({"guid": guid(1, 1), "type": "DOCUMENT", "name": "Deep65"}),
        json!({"guid": guid(1, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(1, 1), "position": "a"}}),
    ];
    let mut parent_id = 2u32;
    for level in 1..=62u32 {
        let next_id = 10 + level;
        deep_changes.push(json!({
            "guid": guid(1, next_id), "type": "FRAME", "name": format!("F{level}"),
            "parentIndex": {"guid": guid(1, parent_id), "position": "a"},
            "size": {"x": 40., "y": 40.}
        }));
        parent_id = next_id;
    }
    deep_changes.push(json!({
        "guid": guid(1, 200), "type": "BOOLEAN_OPERATION", "name": "DeepBool65",
        "parentIndex": {"guid": guid(1, parent_id), "position": "a"},
        "booleanOperation": "UNION",
        "size": {"x": 20., "y": 20.},
        "fillPaints": [{"type": "SOLID", "color": {"r": 1., "g": 0., "b": 0., "a": 1.}, "visible": true}],
        "fillGeometry": [{"windingRule": "NONZERO", "commandsBlob": 0, "styleID": 0}]
    }));
    for idx in 0..65u32 {
        deep_changes.push(json!({
            "guid": guid(3, idx + 1), "type": "RECTANGLE", "name": format!("Op {idx}"),
            "parentIndex": {"guid": guid(1, 200), "position": format!("p{idx:04}")},
            "size": {"x": 4., "y": 4.}
        }));
    }
    let deep_doc = fig::document_from_canvas(
        &json!({"nodeChanges": deep_changes}),
        BTreeMap::new(),
        vec![r0],
    )
    .unwrap();
    deep_doc.validate().unwrap();
    assert_eq!(deep_doc.nodes["fig-1-200"].kind, "group");
    assert!(deep_doc.nodes["fig-1-200"].boolean_operation.is_none());
    assert_eq!(deep_doc.nodes["fig-1-200"].children.len(), 66);
    assert!(
        deep_doc.nodes["fig-1-200:baked-boolean"]
            .vector_geometry
            .is_some()
    );
}

#[test]
fn legacy_stack_counter_align_centers_nested_layout_through_kernel_layout() {
    use futureox_design_kernel::layout::{Align, Flow};
    let guid = |s: u32, l: u32| json!({"sessionID": s, "localID": l});
    let input = json!({"nodeChanges":[
        {"guid": guid(1, 1), "type": "DOCUMENT", "name": "Doc", "documentColorProfile": "SRGB"},
        {"guid": guid(1, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(1, 1), "position": "a"}},
        {
            "guid": guid(1, 3), "type": "FRAME", "name": "Layout",
            "parentIndex": {"guid": guid(1, 2), "position": "a"},
            "size": {"x": 200., "y": 100.},
            "stackMode": "HORIZONTAL",
            "stackPrimarySizing": "FIXED", "stackCounterSizing": "FIXED",
            "fillPaints": [{"type": "SOLID", "color": {"r": 1., "g": 1., "b": 1., "a": 1.}}]
        },
        {
            "guid": guid(1, 4), "type": "FRAME", "name": "Legacy Center",
            "parentIndex": {"guid": guid(1, 3), "position": "a"},
            "size": {"x": 40., "y": 10.},
            "stackMode": "HORIZONTAL",
            "stackPrimarySizing": "FIXED", "stackCounterSizing": "FIXED",
            "stackCounterAlign": "CENTER",
            "fillPaints": [{"type": "SOLID", "color": {"r": 1., "g": 0., "b": 0., "a": 1.}}]
        }
    ]});
    let mut doc = fig::document_from_canvas(&input, BTreeMap::new(), Vec::new()).unwrap();
    doc.validate().unwrap();
    let child = &doc.nodes["fig-1-4"];
    assert_eq!(child.layout.as_ref().unwrap().mode, Flow::Horizontal);
    assert_eq!(
        child.sizing.as_ref().unwrap().align_self,
        Some(Align::Center)
    );
    let fonts = futureox_design_kernel::font::Fonts::new();
    futureox_design_kernel::layout::resolve(&mut doc, &fonts).unwrap();
    doc.validate().unwrap();
    assert!((doc.nodes["fig-1-4"].transform.0[5] - 45.).abs() < 1e-9);
    let bytes = fig::export_fig(&doc).unwrap();
    let reopened = fig::import_fig_native(&bytes).unwrap();
    assert_eq!(
        reopened.nodes["fig-1-4"]
            .sizing
            .as_ref()
            .unwrap()
            .align_self,
        Some(Align::Center)
    );

    // Negative control: unsupported legacy tokens still reject the file.
    let mut rejected = input.clone();
    let target = rejected["nodeChanges"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|node| node["name"] == "Legacy Center")
        .unwrap();
    target["stackCounterAlign"] = json!("BASELINE");
    let err = fig::document_from_canvas(&rejected, BTreeMap::new(), Vec::new())
        .unwrap_err()
        .to_string();
    assert!(
        err.contains("stackCounterAlign") && err.contains("BASELINE"),
        "{err}"
    );
}

#[test]
fn fig_archive_detection_accepts_case_and_dot_prefix_without_falling_back() {
    let source = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/structure.fig"
    );
    let files = futureox_design_kernel::interop::read_zip_public(source).unwrap();
    assert!(
        files
            .keys()
            .any(|name| name.eq_ignore_ascii_case("canvas.fig"))
    );
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, data) in &files {
        let name = if name.eq_ignore_ascii_case("canvas.fig") {
            "./Canvas.FIG"
        } else {
            name.as_str()
        };
        writer
            .start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        std::io::Write::write_all(&mut writer, data).unwrap();
    }
    let bytes = writer.finish().unwrap().into_inner();
    assert!(
        futureox_design_kernel::interop::is_fig_file(&bytes),
        "case-insensitive or ./-prefixed canvas.fig must be recognized"
    );
    let report = futureox_design_kernel::interop::import_fig_report(&bytes)
        .expect("the native importer, not a marker miss, must handle the archive");
    assert_eq!(report.backend, "rust-native-fig");
    report.document.validate().unwrap();
    let imported = futureox_design_kernel::interop::import_any(&bytes).unwrap();
    imported.validate().unwrap();
    assert_eq!(imported.pages.len(), report.document.pages.len());
    // Exported archives keep the canonical marker and reopen identically.
    let exported = fig::export_fig(&report.document).unwrap();
    assert!(futureox_design_kernel::interop::is_fig_file(&exported));
    let reopened = futureox_design_kernel::interop::import_fig_report(&exported).unwrap();
    assert_eq!(reopened.document.pages.len(), report.document.pages.len());
    assert_eq!(reopened.document.nodes.len(), report.document.nodes.len());
}

#[test]
fn minimum_scale_constraint_reference_survives_f32_export_roundoff() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 38,
        "id": "constraint-roundoff",
        "name": "Constraint roundoff",
        "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["parent"]}],
        "nodes": {
            "parent": {
                "id": "parent", "name": "Parent", "kind": "frame",
                "width": 0.01, "height": 0.01, "children": ["child"]
            },
            "child": {
                "id": "child", "name": "Child", "kind": "rectangle",
                "width": 0.01, "height": 0.01,
                "constraints": {
                    "horizontal": "scale", "vertical": "scale",
                    "referenceWidth": 0.01, "referenceHeight": 0.01
                }
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let bytes = fig::export_fig(&doc).unwrap();
    let reopened = fig::import_fig_native(&bytes).unwrap();
    reopened.validate().unwrap();
    let child = reopened
        .nodes
        .values()
        .find(|node| node.name == "Child")
        .expect("reopened child");
    let constraints = child.constraints.as_ref().unwrap();
    assert_eq!(constraints.reference_width, Some(0.01));
    assert_eq!(constraints.reference_height, Some(0.01));
}

fn ordinary_variable_field_fixture() -> Value {
    let guid = |session: u64, local: u64| json!({"sessionID": session, "localID": local});
    let variable = |local: u64, name: &str, key: &str, kind: &str, light: Value, dark: Value| {
        json!({
            "guid": guid(1, local),
            "type": "VARIABLE",
            "name": name,
            "key": key,
            "variableResolvedType": kind,
            "variableSetID": {"assetRef": {"key": "tokens"}},
            "variableDataValues": {"entries": [
                {"modeID": guid(9, 1), "variableData": {"value": light}},
                {"modeID": guid(9, 2), "variableData": {"value": dark}}
            ]}
        })
    };
    let float = |local: u64, name: &str, key: &str, light: f64, dark: f64| {
        variable(
            local,
            name,
            key,
            "FLOAT",
            json!({"floatValue": light}),
            json!({"floatValue": dark}),
        )
    };
    let consume = |field: &str, key: &str| {
        json!({
            "variableField": field,
            "variableData": {"value": {"alias": {"assetRef": {"key": key}}}}
        })
    };
    let placed = |local: u64, kind: &str, name: &str, position: &str| {
        json!({
            "guid": guid(1, local),
            "type": kind,
            "name": name,
            "parentIndex": {"guid": guid(1, 2), "position": position},
            "size": {"x": 40., "y": 40.}
        })
    };
    let mut frame = placed(20, "FRAME", "Board", "a");
    frame["size"] = json!({"x": 200., "y": 100.});
    frame["stackMode"] = json!("HORIZONTAL");
    frame["stackSpacing"] = json!(4.);
    frame["stackPrimarySizing"] = json!("FIXED");
    frame["stackCounterSizing"] = json!("FIXED");
    frame["variableConsumptionMap"] = json!({"entries": [
        consume("STACK_PADDING_TOP", "gap"),
        consume("STACK_PADDING_RIGHT", "gap"),
        consume("STACK_PADDING_BOTTOM", "gap"),
        consume("STACK_PADDING_LEFT", "gap"),
        consume("MIN_WIDTH", "min-w"),
        consume("MAX_WIDTH", "max-w"),
        consume("MIN_HEIGHT", "min-h"),
        consume("MAX_HEIGHT", "max-h")
    ]});
    let mut card = placed(21, "RECTANGLE", "Card", "b");
    card["size"] = json!({"x": 80., "y": 40.});
    // Per-corner entry before uniform CORNER_RADIUS: uniform applies first and
    // the per-corner binding replaces only radii.0.
    card["variableConsumptionMap"] = json!({"entries": [
        consume("RECTANGLE_TOP_LEFT_CORNER_RADIUS", "top-left"),
        consume("CORNER_RADIUS", "corner")
    ]});
    let mut badge = placed(22, "STAR", "Badge", "c");
    badge["count"] = json!(5);
    badge["starInnerScale"] = json!(0.5);
    badge["variableConsumptionMap"] = json!({"entries": [consume("CORNER_RADIUS", "corner")]});
    let mut arc = placed(23, "ELLIPSE", "Arc", "d");
    arc["arcData"] = json!({"startingAngle": 0.25, "endingAngle": 1.75, "innerRadius": 0.4});
    arc["variableConsumptionMap"] = json!({"entries": [consume("CORNER_RADIUS", "corner")]});
    let mut label = placed(24, "TEXT", "Label", "e");
    label["size"] = json!({"x": 100., "y": 30.});
    label["textData"] = json!({"characters": "Hi"});
    label["fontSize"] = json!(16.);
    label["variableConsumptionMap"] = json!({"entries": [
        consume("PARAGRAPH_SPACING", "para-spacing"),
        consume("PARAGRAPH_INDENT", "para-indent")
    ]});
    label["parameterConsumptionMap"] = json!({"entries": [
        consume("FONT_FAMILY", "font")
    ]});
    json!({"nodeChanges": [
        {"guid": guid(1, 1), "type": "DOCUMENT", "name": "Tokens"},
        {"guid": guid(1, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(1, 1), "position": "a"}},
        {"guid": guid(1, 3), "type": "VARIABLE_SET", "name": "Tokens", "key": "tokens",
            "variableSetModes": [
                {"name": "Light", "id": guid(9, 1)},
                {"name": "Dark", "id": guid(9, 2)}
            ]},
        float(4, "Gap", "gap", 8., 12.),
        float(5, "Corner", "corner", 4., 6.),
        float(6, "Top left corner", "top-left", 2., 3.),
        float(7, "Min width", "min-w", 100., 120.),
        float(8, "Max width", "max-w", 300., 400.),
        float(9, "Min height", "min-h", 50., 60.),
        float(10, "Max height", "max-h", 200., 250.),
        float(11, "Paragraph spacing", "para-spacing", 5., 9.),
        float(12, "Paragraph indent", "para-indent", 10., 15.),
        variable(
            13,
            "Font",
            "font",
            "STRING",
            json!({"textValue": "default"}),
            json!({"textValue": "default"}),
        ),
        frame,
        card,
        badge,
        arc,
        label
    ]})
}

#[test]
fn ordinary_node_variable_fields_bind_resolve_per_mode_and_round_trip() {
    let input = ordinary_variable_field_fixture();
    let mut doc = fig::document_from_canvas(&input, BTreeMap::new(), Vec::new()).unwrap();
    doc.validate().unwrap();

    let board = &doc.nodes["fig-1-20"];
    for path in [
        "layout.padding.0",
        "layout.padding.1",
        "layout.padding.2",
        "layout.padding.3",
    ] {
        assert_eq!(
            board.bindings.get(path).map(String::as_str),
            Some("fig-1-4"),
            "{path}"
        );
    }
    assert_eq!(board.bindings["sizing.minWidth"], "fig-1-7");
    assert_eq!(board.bindings["sizing.maxWidth"], "fig-1-8");
    assert_eq!(board.bindings["sizing.minHeight"], "fig-1-9");
    assert_eq!(board.bindings["sizing.maxHeight"], "fig-1-10");

    let card = &doc.nodes["fig-1-21"];
    assert_eq!(card.bindings["radii.0"], "fig-1-6");
    for path in ["radii.1", "radii.2", "radii.3"] {
        assert_eq!(card.bindings[path], "fig-1-5", "{path}");
    }
    let badge = &doc.nodes["fig-1-22"];
    assert_eq!(badge.bindings["cornerRadius"], "fig-1-5");
    assert!(badge.bindings.get("radii.0").is_none());
    let arc = &doc.nodes["fig-1-23"];
    assert_eq!(arc.bindings["cornerRadius"], "fig-1-5");
    assert!(arc.bindings.get("radii.0").is_none());
    let label = &doc.nodes["fig-1-24"];
    assert_eq!(label.bindings["textStyle.fontId"], "fig-1-13");
    assert_eq!(label.bindings["textStyle.paragraphSpacing"], "fig-1-11");
    assert_eq!(label.bindings["textStyle.paragraphIndent"], "fig-1-12");

    let notes = document_notes(&doc);
    assert!(
        !notes.contains("FIG variable fields without an executable property"),
        "{notes}"
    );
    assert!(!notes.contains("left unchanged"), "{notes}");

    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    assert_eq!(
        doc.nodes["fig-1-20"].layout.as_ref().unwrap().padding,
        [8., 8., 8., 8.]
    );
    let sizing = doc.nodes["fig-1-20"].sizing.as_ref().unwrap();
    assert_eq!(sizing.min_width, 100.);
    assert_eq!(sizing.max_width, 300.);
    assert_eq!(sizing.min_height, 50.);
    assert_eq!(sizing.max_height, 200.);
    assert_eq!(doc.nodes["fig-1-21"].radii, [2., 4., 4., 4.]);
    assert_eq!(doc.nodes["fig-1-22"].corner_radius, 4.);
    assert_eq!(doc.nodes["fig-1-23"].corner_radius, 4.);
    let style = doc.nodes["fig-1-24"].text_style.as_ref().unwrap();
    assert_eq!(style.font_id, "default");
    assert_eq!(style.paragraph_spacing, 5.);
    assert_eq!(style.paragraph_indent, 10.);
    doc.validate().unwrap();

    for id in ["fig-1-20", "fig-1-21", "fig-1-22", "fig-1-23", "fig-1-24"] {
        doc.nodes
            .get_mut(id)
            .unwrap()
            .variable_modes
            .insert("tokens".into(), "Dark".into());
    }
    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    assert_eq!(
        doc.nodes["fig-1-20"].layout.as_ref().unwrap().padding,
        [12., 12., 12., 12.]
    );
    let sizing = doc.nodes["fig-1-20"].sizing.as_ref().unwrap();
    assert_eq!(sizing.min_width, 120.);
    assert_eq!(sizing.max_width, 400.);
    assert_eq!(sizing.min_height, 60.);
    assert_eq!(sizing.max_height, 250.);
    assert_eq!(doc.nodes["fig-1-21"].radii, [3., 6., 6., 6.]);
    assert_eq!(doc.nodes["fig-1-22"].corner_radius, 6.);
    assert_eq!(doc.nodes["fig-1-23"].corner_radius, 6.);
    let style = doc.nodes["fig-1-24"].text_style.as_ref().unwrap();
    assert_eq!(style.font_id, "default");
    assert_eq!(style.paragraph_spacing, 9.);
    assert_eq!(style.paragraph_indent, 15.);
    doc.validate().unwrap();

    // The same bindings and values survive native .fig export and import.
    let authored = fig::document_from_canvas(&input, BTreeMap::new(), Vec::new()).unwrap();
    let bytes = fig::export_fig(&authored).unwrap();
    let mut reopened = fig::import_fig_native(&bytes).unwrap();
    reopened.validate().unwrap();
    let collection = reopened
        .design_system
        .as_ref()
        .unwrap()
        .variables
        .values()
        .next()
        .unwrap()
        .collection
        .clone();
    fn named<'a>(doc: &'a Document, name: &str) -> &'a futureox_design_kernel::scene::Node {
        doc.nodes
            .values()
            .find(|node| node.name == name)
            .unwrap_or_else(|| panic!("missing {name}"))
    }
    for (name, paths) in [
        (
            "Board",
            vec![
                "layout.padding.0",
                "layout.padding.1",
                "layout.padding.2",
                "layout.padding.3",
                "sizing.minWidth",
                "sizing.maxWidth",
                "sizing.minHeight",
                "sizing.maxHeight",
            ],
        ),
        ("Card", vec!["radii.0", "radii.1", "radii.2", "radii.3"]),
        ("Badge", vec!["cornerRadius"]),
        ("Arc", vec!["cornerRadius"]),
        (
            "Label",
            vec![
                "textStyle.fontId",
                "textStyle.paragraphSpacing",
                "textStyle.paragraphIndent",
            ],
        ),
    ] {
        for path in paths {
            assert!(
                named(&reopened, name)
                    .bindings
                    .get(path)
                    .is_some_and(|target| reopened
                        .design_system
                        .as_ref()
                        .unwrap()
                        .variables
                        .contains_key(target)),
                "{name} missing {path}"
            );
        }
    }
    let card_bindings = &named(&reopened, "Card").bindings;
    assert_ne!(card_bindings["radii.0"], card_bindings["radii.1"]);
    futureox_design_kernel::design_system::resolve(&mut reopened).unwrap();
    assert_eq!(named(&reopened, "Card").radii, [2., 4., 4., 4.]);
    assert_eq!(named(&reopened, "Badge").corner_radius, 4.);
    assert_eq!(named(&reopened, "Arc").corner_radius, 4.);
    let style = named(&reopened, "Label").text_style.as_ref().unwrap();
    assert_eq!(style.font_id, "default");
    assert_eq!(style.paragraph_spacing, 5.);
    assert_eq!(style.paragraph_indent, 10.);
    reopened.validate().unwrap();
    assert_eq!(
        named(&reopened, "Board").layout.as_ref().unwrap().padding,
        [8., 8., 8., 8.]
    );
    let sizing = named(&reopened, "Board").sizing.as_ref().unwrap();
    assert_eq!(sizing.min_width, 100.);
    assert_eq!(sizing.max_width, 300.);
    assert_eq!(sizing.min_height, 50.);
    assert_eq!(sizing.max_height, 200.);

    for name in ["Board", "Card", "Badge", "Arc", "Label"] {
        let node = reopened
            .nodes
            .values_mut()
            .find(|node| node.name == name)
            .unwrap();
        node.variable_modes
            .insert(collection.clone(), "Dark".into());
    }
    futureox_design_kernel::design_system::resolve(&mut reopened).unwrap();
    assert_eq!(named(&reopened, "Card").radii, [3., 6., 6., 6.]);
    assert_eq!(named(&reopened, "Badge").corner_radius, 6.);
    assert_eq!(named(&reopened, "Arc").corner_radius, 6.);
    let style = named(&reopened, "Label").text_style.as_ref().unwrap();
    assert_eq!(style.font_id, "default");
    assert_eq!(style.paragraph_spacing, 9.);
    assert_eq!(style.paragraph_indent, 15.);
    reopened.validate().unwrap();
    assert_eq!(
        named(&reopened, "Board").layout.as_ref().unwrap().padding,
        [12., 12., 12., 12.]
    );
    let sizing = named(&reopened, "Board").sizing.as_ref().unwrap();
    assert_eq!(sizing.min_width, 120.);
    assert_eq!(sizing.max_width, 400.);
    assert_eq!(sizing.min_height, 60.);
    assert_eq!(sizing.max_height, 250.);
}

#[test]
fn ordinary_node_unknown_variable_field_is_reported_and_not_bound() {
    let guid = |session: u64, local: u64| json!({"sessionID": session, "localID": local});
    let alias = json!({"value": {"alias": {"assetRef": {"key": "gap"}}}});
    let input = json!({"nodeChanges": [
        {"guid": guid(1, 1), "type": "DOCUMENT", "name": "Tokens"},
        {"guid": guid(1, 2), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": guid(1, 1), "position": "a"}},
        {"guid": guid(1, 3), "type": "VARIABLE_SET", "name": "Tokens", "key": "tokens",
            "variableSetModes": [{"name": "Light", "id": guid(9, 1)}]},
        {"guid": guid(1, 4), "type": "VARIABLE", "name": "Gap", "key": "gap",
            "variableResolvedType": "FLOAT", "variableSetID": {"assetRef": {"key": "tokens"}},
            "variableDataValues": {"entries": [
                {"modeID": guid(9, 1), "variableData": {"value": {"floatValue": 8.}}}
            ]}},
        {"guid": guid(1, 5), "type": "RECTANGLE", "name": "Rule",
            "parentIndex": {"guid": guid(1, 2), "position": "a"},
            "size": {"x": 40., "y": 20.},
            "variableConsumptionMap": {"entries": [
                {"variableField": "WIDTH", "variableData": alias},
                {"variableField": "VISIBLE", "variableData": alias},
                {"variableField": "FUTURE_CORNER_FIELD", "variableData": alias}
            ]}}
    ]});
    let mut doc = fig::document_from_canvas(&input, BTreeMap::new(), Vec::new()).unwrap();
    doc.validate().unwrap();
    let node = &doc.nodes["fig-1-5"];
    assert_eq!(node.bindings["width"], "fig-1-4");
    assert!(node.bindings.get("visible").is_none());
    assert!(node.bindings.get("FUTURE_CORNER_FIELD").is_none());
    let retained = doc.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"]["fig-1-5"]
        ["bindings"]["figVariableConsumption"]
        .as_str()
        .unwrap();
    assert!(retained.contains("FUTURE_CORNER_FIELD"), "{retained}");
    let notes = document_notes(&doc);
    assert!(
        notes.contains(
            "FIG variable fields without an executable property are retained as figVariableConsumption"
        ),
        "{notes}"
    );
    futureox_design_kernel::design_system::resolve(&mut doc).unwrap();
    assert_eq!(doc.nodes["fig-1-5"].width, 8.);
}
