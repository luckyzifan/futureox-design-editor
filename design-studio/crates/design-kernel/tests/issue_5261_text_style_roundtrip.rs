use futureox_design_kernel::{
    components, design_system,
    facet::sample_node,
    font::{FontResource, TextStyle},
    interop,
    scene::{Document, Paint},
};
use serde_json::{Value, json};
use std::io::Write;

fn base_doc(nodes: Value) -> Document {
    serde_json::from_value(json!({
        "schemaVersion": 40,
        "id": "d",
        "name": "Issue 5261",
        "pages": [{"id": "p", "name": "Page", "children": [], "background": "#ffffff"}],
        "nodes": nodes
    }))
    .unwrap()
}

fn pack_archive(document: Value, page: Value) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, value) in [
        ("meta.json", json!({"appVersion": "2026.4.1"})),
        ("document.json", document),
        ("pages/PAGE.json", page),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn replace_archive_part(bytes: &[u8], part: &str, value: &Value) -> Vec<u8> {
    let mut files = interop::read_zip_public(bytes).unwrap();
    files.insert(part.to_string(), serde_json::to_vec(value).unwrap());
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, data) in files {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&data).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn current_page(exported: &[u8]) -> Value {
    let files = interop::read_zip_public(exported).unwrap();
    let (_, page) = files
        .iter()
        .find(|(name, _)| name.starts_with("pages/"))
        .unwrap();
    serde_json::from_slice(page).unwrap()
}

#[test]
fn sketch_text_style_override_marker_preserves_local_values_and_reset_reapplies() {
    let mut doc = base_doc(json!({
        "t": {
            "id": "t", "name": "T", "kind": "text", "width": 200, "height": 60,
            "text": "Hello", "fontSize": 24,
            "textStyle": {"fontId": "default", "weight": 700, "align": "center", "letterSpacing": 2.0},
            "fills": [{"kind": "solid", "color": "#ff00aa"}],
            "styleRefs": {"textStyle": "body"},
            "sketchTextStyleOverridden": true
        }
    }));
    doc.design_system = Some(
        serde_json::from_value(json!({
            "styles": {"body": {"name": "Body", "kind": "text", "value": {
                "fontId": "default", "fontSize": 16, "weight": 400, "align": "start",
                "letterSpacing": 0.0, "lineHeight": 1.35, "wrap": false,
                "color": "#112233", "includeColor": true
            }}}
        }))
        .unwrap(),
    );
    doc.schema_version = 40;
    design_system::resolve(&mut doc).unwrap();
    let node = &doc.nodes["t"];
    assert_eq!(node.font_size, 24.0);
    let style = node.text_style.as_ref().unwrap();
    assert_eq!(style.weight, 700.0);
    assert_eq!(style.align, "center");
    assert_eq!(style.letter_spacing, 2.0);
    assert_eq!(node.fills[0].color, "#ff00aa");
    assert_eq!(node.style_refs["textStyle"], "body");
    assert!(node.sketch_text_style_overridden);

    doc.nodes.get_mut("t").unwrap().sketch_text_style_overridden = false;
    design_system::resolve(&mut doc).unwrap();
    let node = &doc.nodes["t"];
    assert_eq!(node.font_size, 16.0);
    let style = node.text_style.as_ref().unwrap();
    assert_eq!(style.weight, 400.0);
    assert_eq!(style.align, "start");
    assert_eq!(style.letter_spacing, 0.0);
    assert_eq!(node.fills[0].color, "#112233");
}

#[test]
fn shared_text_style_top_vertical_alignment_resets_local_middle() {
    let mut doc = base_doc(json!({
        "t": {
            "id": "t", "kind": "text", "width": 100, "height": 40, "text": "Hi", "fontSize": 16,
            "textStyle": {"fontId": "default", "verticalAlign": "center"},
            "styleRefs": {"textStyle": "headline"}
        }
    }));
    doc.design_system = Some(
        serde_json::from_value(json!({
            "styles": {"headline": {"name": "H1", "kind": "text", "value": {
                "fontId": "default", "fontSize": 16, "verticalAlign": "top",
                "align": "start", "includeAlignment": true
            }}}
        }))
        .unwrap(),
    );
    doc.schema_version = 40;
    design_system::resolve(&mut doc).unwrap();
    assert_eq!(
        doc.nodes["t"].text_style.as_ref().unwrap().vertical_align,
        "top"
    );
}

#[test]
fn sketch_text_style_override_round_trips_through_sketch_without_private_copy() {
    let mut doc = base_doc(json!({}));
    let mut node = sample_node("t", "text");
    node.name = "T".into();
    node.text = "Hello".into();
    node.font_size = 24.0;
    let mut style = TextStyle::default();
    style.weight = 700.0;
    style.align = "center".into();
    style.letter_spacing = 2.0;
    node.text_style = Some(style.into());
    node.fills =
        vec![serde_json::from_value::<Paint>(json!({"kind":"solid","color":"#ff00aa"})).unwrap()];
    node.style_refs.insert("textStyle".into(), "body".into());
    node.sketch_text_style_overridden = true;
    doc.nodes.insert("t".into(), node);
    doc.pages[0].children.push("t".into());
    doc.schema_version = 40;
    doc.design_system = Some(
        serde_json::from_value(json!({
            "styles": {"body": {"name": "Body", "kind": "text", "value": {
                "fontId": "default", "fontSize": 16, "weight": 400, "align": "start",
                "letterSpacing": 0.0, "lineHeight": 1.35, "wrap": false, "color": "#112233"
            }}}
        }))
        .unwrap(),
    );
    let exported = interop::export_sketch(&doc).unwrap();
    let mut page = current_page(&exported);
    let layer = &mut page["layers"][0];
    assert_eq!(
        layer["userInfo"]["com.futureox.design-kernel"]["sketchTextStyleOverridden"],
        true
    );
    layer.as_object_mut().unwrap().remove("userInfo");
    let files = interop::read_zip_public(&exported).unwrap();
    let page_name = files
        .keys()
        .find(|name| name.starts_with("pages/"))
        .unwrap()
        .clone();
    let stripped = replace_archive_part(&exported, &page_name, &page);
    let stripped_files = interop::read_zip_public(&stripped).unwrap();
    let meta: Value = serde_json::from_slice(&stripped_files["meta.json"]).unwrap();
    let mut meta = meta;
    meta["app"] = json!("com.bohemiancoding.sketch3");
    let stripped = replace_archive_part(&stripped, "meta.json", &meta);
    let reopened = interop::import_sketch_report(&stripped).unwrap().document;
    let node = reopened
        .nodes
        .values()
        .find(|node| node.name == "T")
        .expect("text node");
    assert!(node.sketch_text_style_overridden);
    assert_eq!(node.style_refs["textStyle"], "body");
    let id = node.id.clone();
    let mut resolved = reopened.clone();
    design_system::resolve(&mut resolved).unwrap();
    assert_eq!(resolved.nodes[&id].font_size, 24.0);
    assert_eq!(
        resolved.nodes[&id].text_style.as_ref().unwrap().weight,
        700.0
    );
    assert_eq!(
        resolved.nodes[&id]
            .text_style
            .as_ref()
            .unwrap()
            .letter_spacing,
        2.0
    );
    assert_eq!(
        resolved.nodes[&id].text_style.as_ref().unwrap().align,
        "center"
    );
}

#[test]
fn include_color_false_shared_text_style_leaves_instance_text_paint_untouched() {
    let mut doc = base_doc(json!({}));
    let mut master = sample_node("master", "frame");
    master.width = 180.0;
    master.height = 40.0;
    master.children = vec!["label".into()];
    master.component =
        Some(serde_json::from_value(json!({"variants": {}, "properties": {}})).unwrap());
    let mut label = sample_node("label", "text");
    label.name = "Label".into();
    label.text = "Green".into();
    label.font_size = 16.0;
    label.component_key = Some("label".into());
    label.fills =
        vec![serde_json::from_value::<Paint>(json!({"kind":"solid","color":"#00aa00"})).unwrap()];
    let mut instance = sample_node("inst", "frame");
    instance.name = "Instance".into();
    instance.width = 180.0;
    instance.height = 40.0;
    instance.instance = Some(Box::new(
        serde_json::from_value(json!({
            "componentId": "master",
            "overrides": {"label": {"styleRefs": {"textStyle": "body"}}},
            "propertyValues": {}
        }))
        .unwrap(),
    ));
    doc.nodes.insert("master".into(), master);
    doc.nodes.insert("label".into(), label);
    doc.nodes.insert("inst".into(), instance);
    doc.pages[0].children.push("inst".into());
    doc.schema_version = 40;
    doc.design_system = Some(
        serde_json::from_value(json!({
            "styles": {"body": {"name": "Body", "kind": "text", "value": {
                "fontId": "default", "fontSize": 16, "color": "#ff0000", "includeColor": false
            }}}
        }))
        .unwrap(),
    );
    components::resolve(&mut doc).unwrap();
    let generated = doc
        .nodes
        .values()
        .find(|node| {
            node.instance_origin
                .as_ref()
                .is_some_and(|origin| origin.owner == "inst")
                && node.kind == "text"
        })
        .expect("materialized instance text");
    assert_eq!(generated.fills[0].color, "#00aa00");
    assert_eq!(generated.style_refs["textStyle"], "body");
}

#[test]
fn native_sketch_list_and_fixed_pixel_line_height_survive_third_party_reimport() {
    let mut doc = base_doc(json!({}));
    let mut node = sample_node("t", "text");
    node.name = "List".into();
    node.text = "One\nTwo".into();
    node.width = 220.0;
    node.height = 80.0;
    node.font_size = 16.0;
    let mut style = TextStyle::default();
    style.list = "bullet".into();
    style.line_height_pixels = Some(28.0);
    style.line_height = 28.0 / 16.0;
    style.line_height_auto = false;
    node.text_style = Some(style.into());
    node.fills =
        vec![serde_json::from_value::<Paint>(json!({"kind":"solid","color":"#111111"})).unwrap()];
    doc.nodes.insert("t".into(), node);
    doc.pages[0].children.push("t".into());
    doc.schema_version = 40;

    let exported = interop::export_sketch(&doc).unwrap();
    let mut page = current_page(&exported);
    let layer = &mut page["layers"][0];
    let paragraph = &layer["attributedString"]["attributes"][0]["attributes"]["paragraphStyle"];
    assert_eq!(paragraph["minimumLineHeight"], 28.0);
    assert_eq!(paragraph["maximumLineHeight"], 28.0);
    let lists = paragraph["textLists"].as_array().expect("native textLists");
    assert_eq!(lists[0]["_class"], "textList");
    assert_eq!(lists[0]["markerFormat"], "{disc}");
    layer.as_object_mut().unwrap().remove("userInfo");
    let files = interop::read_zip_public(&exported).unwrap();
    let page_name = files
        .keys()
        .find(|name| name.starts_with("pages/"))
        .unwrap()
        .clone();
    let stripped = replace_archive_part(&exported, &page_name, &page);
    let reopened = interop::import_sketch_report(&stripped).unwrap().document;
    let node = reopened
        .nodes
        .values()
        .find(|node| node.name == "List")
        .expect("text node");
    let style = node.text_style.as_ref().unwrap();
    assert_eq!(style.list, "bullet");
    assert_eq!(style.line_height_pixels, Some(28.0));
}

#[test]
fn run_native_receipts_follow_runs_after_sorting_and_zero_length_filtering() {
    let mut page = json!({
        "_class": "page", "do_objectID": "PAGE", "name": "Page", "layers": [{
            "_class": "text", "do_objectID": "TEXT", "name": "T",
            "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 40},
            "attributedString": {"_class": "attributedString", "string": "AB", "attributes": [
                {"_class": "stringAttribute", "location": 0, "length": 0, "attributes": {
                    "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "Helvetica", "size": 16}},
                    "underlineStyle": 3,
                    "paragraphStyle": {"_class": "paragraphStyle", "lineSpacing": 5.0}
                }},
                {"_class": "stringAttribute", "location": 0, "length": 2, "attributes": {
                    "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "Helvetica", "size": 16}},
                    "underlineStyle": 9,
                    "paragraphStyle": {"_class": "paragraphStyle", "lineSpacing": 12.0}
                }}
            ]}
        }]
    });
    let _ = &mut page;
    let document = json!({
        "_class": "document", "do_objectID": "DOC",
        "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/PAGE"}]
    });
    let bytes = pack_archive(document, page);
    let imported = interop::import_sketch_report(&bytes).unwrap().document;
    let node = imported
        .nodes
        .values()
        .find(|node| node.name == "T")
        .expect("text node");
    assert_eq!(node.text_runs.len(), 1);
    let bindings = &imported.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"]
        [&node.id]["bindings"];
    let underlines: Value =
        serde_json::from_str(bindings["sketchUnderlineStyles"].as_str().unwrap()).unwrap();
    assert_eq!(underlines["0"], 9);
    let spacings: Value =
        serde_json::from_str(bindings["sketchParagraphLineSpacing"].as_str().unwrap()).unwrap();
    assert_eq!(spacings["0"], 12.0);
}

#[test]
fn shared_text_style_export_import_preserves_flags_features_and_italic() {
    let mut doc = base_doc(json!({}));
    doc.design_system = Some(serde_json::from_value(json!({
        "styles": {"body": {"name": "Body", "kind": "text", "value": {
            "fontId": "default", "fontSize": 18, "color": "#112233",
            "align": "center", "includeColor": false, "includeAlignment": false,
            "features": ["ss01"], "italic": true, "weight": 400, "lineHeight": 1.35, "wrap": false
        }}}
    })).unwrap());
    let exported = interop::export_sketch(&doc).unwrap();
    let files = interop::read_zip_public(&exported).unwrap();
    let document_json: Value = serde_json::from_slice(&files["document.json"]).unwrap();
    let shared = &document_json["layerTextStyles"]["objects"][0];
    assert_eq!(shared["includeColor"], false);
    assert_eq!(shared["includeAlignment"], false);
    let encoded = &shared["value"]["textStyle"]["encodedAttributes"];
    let features = encoded["MSAttributedStringFontAttribute"]["attributes"]["featureSettings"]
        .as_array()
        .unwrap();
    assert!(
        features
            .iter()
            .any(|s| s["CTFeatureTypeIdentifier"] == 35 && s["CTFeatureSelectorIdentifier"] == 2)
    );
    let reopened = interop::import_sketch_report(&exported).unwrap().document;
    let value = &reopened.design_system.as_ref().unwrap().styles["body"].value;
    assert_eq!(value["includeColor"], false);
    assert_eq!(value["includeAlignment"], false);
    assert_eq!(value["features"], json!(["ss01"]));
    assert_eq!(value["italic"], true);

    // Third-party shared style: italic face + native featureSettings, no Futureox userInfo.
    let body_style = json!({
        "_class": "sharedStyle", "do_objectID": "BODY", "name": "Body",
        "value": {"_class": "style", "textStyle": {"_class": "textStyle", "encodedAttributes": {
            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {
                "name": "Helvetica-BoldItalic", "size": 18,
                "featureSettings": [
                    {"CTFeatureTypeIdentifier": 35, "CTFeatureSelectorIdentifier": 2}
                ]
            }},
            "paragraphStyle": {"_class": "paragraphStyle", "alignment": 1, "minimumLineHeight": 28, "maximumLineHeight": 28}
        }}}
    });
    let third_party = pack_archive(
        json!({"_class": "document", "do_objectID": "DOC", "pages": [
            {"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/PAGE"}
        ], "layerTextStyles": {"_class": "sharedTextStyleContainer", "objects": [body_style]}}),
        json!({"_class": "page", "do_objectID": "PAGE", "name": "Page", "layers": []}),
    );
    let imported = interop::import_sketch_report(&third_party)
        .unwrap()
        .document;
    let value = &imported.design_system.as_ref().unwrap().styles["BODY"].value;
    assert_eq!(value["italic"], true);
    assert_eq!(value["features"], json!(["ss01"]));
    assert_eq!(value["lineHeightPixels"], 28.0);
}

#[test]
fn embedding_prunes_conflicting_non_embedded_font_references() {
    let data = include_bytes!("fixtures/sketch-fonts/font-0.ttf");
    let face = ttf_parser::Face::parse(data, 0).unwrap();
    let postscript = futureox_design_kernel::font::face_name_value(
        &face,
        &[ttf_parser::name_id::POST_SCRIPT_NAME],
    )
    .unwrap();
    let mut doc = base_doc(json!({}));
    doc.fonts.insert(
        "embedded".into(),
        FontResource {
            family: "Fixture".into(),
            data: base64::Engine::encode(&base64::engine::general_purpose::STANDARD, data).into(),
            index: 0,
            postscript: Some(postscript.clone()),
            style: None,
        },
    );
    let mut system = design_system::DesignSystem::default();
    system.sketch_containers.insert(
        "nonEmbeddedFontReferences".into(),
        json!([{
            "_class": "fontReference", "fontFamilyName": "Fixture", "postscriptNames": [postscript]
        }]),
    );
    doc.design_system = Some(system);
    let exported = interop::export_sketch(&doc).unwrap();
    let files = interop::read_zip_public(&exported).unwrap();
    let document_json: Value = serde_json::from_slice(&files["document.json"]).unwrap();
    assert_eq!(document_json["fontReferences"].as_array().unwrap().len(), 1);
}
