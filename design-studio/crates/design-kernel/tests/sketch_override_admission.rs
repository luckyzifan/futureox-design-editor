//! Sketch symbol/override admission for shared layer styles and local libraries.
use futureox_design_kernel::{components, interop};
use serde_json::{Value, json};
use std::io::Write;

fn archive(document: Value, layers: Vec<Value>) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    for (name, value) in [
        ("meta.json", json!({"version": 144, "appVersion": "99"})),
        ("document.json", document),
        (
            "pages/page.json",
            json!({"_class": "page", "do_objectID": "page", "name": "Page", "layers": layers}),
        ),
    ] {
        zip.start_file(name, options).unwrap();
        zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn layer(id: &str, class: &str) -> Value {
    json!({
        "_class": class, "do_objectID": id, "name": id,
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 16, "height": 16}
    })
}

fn paint_style(id: &str) -> Value {
    json!({
        "_class": "sharedStyle", "do_objectID": id, "name": "Brand",
        "value": {"_class": "style", "fills": [{
            "_class": "fill", "isEnabled": true, "fillType": 0,
            "color": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}
        }], "borders": [{
            "_class": "border", "isEnabled": true, "fillType": 0, "thickness": 2, "position": 1,
            "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}
        }], "shadows": [{
            "_class": "shadow", "isEnabled": true, "blurRadius": 4, "offsetX": 1, "offsetY": 2, "spread": 0,
            "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 0.0, "alpha": 0.5}
        }]}
    })
}

fn styled_symbol(_style_id: &str, override_value: Value) -> Vec<Value> {
    let mut shape = layer("SHAPE", "rectangle");
    shape["style"] = json!({"_class": "style", "fills": [{
        "_class": "fill", "isEnabled": true, "fillType": 0,
        "color": {"_class": "color", "red": 0.5, "green": 0.5, "blue": 0.5, "alpha": 1.0}
    }]});
    let mut master = layer("MASTER", "symbolMaster");
    master["symbolID"] = json!("SYMBOL-1");
    master["frame"]["x"] = json!(100);
    master["layers"] = json!([shape]);
    let mut instance = layer("INSTANCE", "symbolInstance");
    instance["symbolID"] = json!("SYMBOL-1");
    instance["overrideValues"] = json!([{
        "_class": "overrideValue", "overrideName": "SHAPE_layerStyle", "value": override_value
    }]);
    vec![master, instance]
}

fn document_with(extra: Vec<(&str, Value)>) -> Value {
    let mut document = json!({
        "_class": "document", "do_objectID": "DOC-1", "colorSpace": 1,
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/page"}]
    });
    for (key, value) in extra {
        document[key] = value;
    }
    document
}

fn resolved_shape(
    document: &futureox_design_kernel::scene::Document,
) -> &futureox_design_kernel::scene::Node {
    document
        .nodes
        .values()
        .find(|node| {
            node.instance_origin
                .as_ref()
                .is_some_and(|origin| origin.owner == "INSTANCE")
                && node.name == "SHAPE"
        })
        .expect("resolved symbol shape")
}

fn pixel(document: &futureox_design_kernel::scene::Document) -> [u8; 4] {
    let mut engine = futureox_design_kernel::Engine::new();
    engine
        .load_document(&serde_json::to_string(document).unwrap())
        .unwrap();
    let bytes = engine
        .render(&futureox_design_kernel::RenderOptions {
            page_id: document.pages[0].id.clone(),
            width: 16,
            height: 16,
            view: futureox_design_kernel::View {
                x: 0.,
                y: 0.,
                zoom: 1.,
            },
            transparent: true,
            grid: false,
            pixel_preview: None,
            animation: None,
            raster_profile: futureox_design_kernel::fidelity::RasterProfile::Analytic,
            interactive_effects: false,
            checkerboard: false,
        })
        .unwrap();
    let index = (8 * 16 + 8) * 4;
    [
        bytes[index],
        bytes[index + 1],
        bytes[index + 2],
        bytes[index + 3],
    ]
}

#[test]
fn shared_layer_style_override_paints_fill_stroke_and_effect_and_round_trips() {
    let bytes = archive(
        document_with(vec![(
            "layerStyles",
            json!({"_class": "sharedStyleContainer", "objects": [paint_style("STYLE-1")]}),
        )]),
        styled_symbol("STYLE-1", json!("STYLE-1")),
    );
    let authored = interop::import_sketch_report(&bytes).unwrap().document;
    let style_ref = authored.nodes["INSTANCE"]
        .instance
        .as_ref()
        .unwrap()
        .overrides["SHAPE"]["styleRefs"]["fills"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(style_ref, "STYLE-1");
    authored.validate().unwrap();
    let mut resolved = authored.clone();
    components::resolve(&mut resolved).unwrap();
    let shape = resolved_shape(&resolved);
    assert_eq!(shape.fills[0].color, "#ff0000");
    assert_eq!(shape.strokes.len(), 1);
    assert!(shape.strokes[0].width >= 2.);
    assert!(shape.effects.iter().any(|effect| effect.kind == "shadow"));
    assert_eq!(
        pixel(&resolved)[0],
        255,
        "shared fill reaches the instance pixel"
    );

    let mut edited = authored.clone();
    edited
        .design_system
        .as_mut()
        .unwrap()
        .styles
        .get_mut("STYLE-1")
        .unwrap()
        .value[0]["color"] = json!("#00ff00");
    components::resolve(&mut edited).unwrap();
    assert_eq!(resolved_shape(&edited).fills[0].color, "#00ff00");
    assert_ne!(pixel(&edited)[1], pixel(&resolved)[1]);

    let exported = interop::export_sketch(&authored).unwrap();
    let files = interop::read_zip_public(&exported).unwrap();
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let instance = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["name"] == "INSTANCE")
        .unwrap();
    let override_value = instance["overrideValues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|value| {
            value["overrideName"]
                .as_str()
                .unwrap()
                .ends_with("_layerStyle")
        })
        .unwrap();
    assert_eq!(override_value["value"], "STYLE-1");
    let mut reopened = interop::import_sketch_report(&exported).unwrap().document;
    assert_eq!(
        reopened.nodes["INSTANCE"]
            .instance
            .as_ref()
            .unwrap()
            .overrides["SHAPE"]["styleRefs"]["fills"],
        "STYLE-1"
    );
    components::resolve(&mut reopened).unwrap();
    assert_eq!(resolved_shape(&reopened).fills[0].color, "#ff0000");
    assert_eq!(resolved_shape(&reopened).strokes.len(), 1);
}

#[test]
fn foreign_layer_style_is_addressed_by_remote_id_without_becoming_a_local_duplicate() {
    let foreign = json!([{
        "_class": "MSImmutableForeignLayerStyle",
        "do_objectID": "FOREIGN-ENTRY",
        "libraryID": "LIB-DOC",
        "sourceLibraryName": "Kit",
        "remoteStyleID": "REMOTE-STYLE",
        "localSharedStyle": paint_style("LOCAL-STYLE")
    }]);
    let bytes = archive(
        document_with(vec![("foreignLayerStyles", foreign.clone())]),
        styled_symbol("REMOTE-STYLE", json!("REMOTE-STYLE")),
    );
    let document = interop::import_sketch_report(&bytes).unwrap().document;
    assert_eq!(
        document.nodes["INSTANCE"]
            .instance
            .as_ref()
            .unwrap()
            .overrides["SHAPE"]["styleRefs"]["fills"],
        "LOCAL-STYLE"
    );
    assert!(
        document.design_system.as_ref().unwrap().styles["LOCAL-STYLE"]
            .strokes
            .len()
            == 1
    );
    let exported = interop::export_sketch(&document).unwrap();
    let files = interop::read_zip_public(&exported).unwrap();
    let out: Value = serde_json::from_slice(&files["document.json"]).unwrap();
    assert!(
        out["layerStyles"]["objects"]
            .as_array()
            .unwrap()
            .iter()
            .all(|style| style["do_objectID"] != "LOCAL-STYLE")
    );
    assert_eq!(
        out["foreignLayerStyles"][0]["remoteStyleID"],
        "REMOTE-STYLE"
    );
    let mut reopened = interop::import_sketch_report(&exported).unwrap().document;
    components::resolve(&mut reopened).unwrap();
    assert_eq!(resolved_shape(&reopened).fills[0].color, "#ff0000");
    assert!(
        resolved_shape(&reopened)
            .effects
            .iter()
            .any(|effect| effect.kind == "shadow")
    );
}

#[test]
fn edited_foreign_layer_style_keeps_stroke_effect_and_instance_link_through_undo_and_reopen() {
    let foreign = json!([{
        "_class": "MSImmutableForeignLayerStyle",
        "do_objectID": "FOREIGN-ENTRY",
        "libraryID": "LIB-DOC",
        "sourceLibraryName": "Kit",
        "remoteStyleID": "REMOTE-STYLE",
        "localSharedStyle": paint_style("LOCAL-STYLE")
    }]);
    let bytes = archive(
        document_with(vec![("foreignLayerStyles", foreign)]),
        styled_symbol("REMOTE-STYLE", json!("REMOTE-STYLE")),
    );
    let imported = interop::import_sketch_report(&bytes).unwrap().document;
    let mut editor = futureox_design_kernel::editing::DocumentEditor::new(imported).unwrap();
    let original = pixel_of(editor.document());
    assert_eq!(
        original[0], 255,
        "foreign fill reaches the instance before the edit"
    );
    let mut system = editor.document().design_system.clone().unwrap();
    system.styles.get_mut("LOCAL-STYLE").unwrap().value[0]["color"] = json!("#00ff00");
    let patch = futureox_design_kernel::editing::DocumentPatch {
        nodes: std::collections::BTreeMap::new(),
        fields: std::collections::BTreeMap::from([(
            "designSystem".into(),
            serde_json::to_value(system).unwrap(),
        )]),
    };
    editor.apply(editor.revision(), patch).unwrap();
    let edited = pixel_of(editor.document());
    assert_eq!(
        edited[1], 255,
        "editing the shared layer style changes the instance pixel"
    );
    assert_ne!(edited[0], original[0]);
    editor.undo().unwrap();
    assert_eq!(
        pixel_of(editor.document())[0],
        255,
        "undo restores the foreign layer style"
    );
    editor.redo().unwrap();
    let saved = interop::export_sketch(editor.document()).unwrap();
    let files = interop::read_zip_public(&saved).unwrap();
    let document: Value = serde_json::from_slice(&files["document.json"]).unwrap();
    let color =
        &document["foreignLayerStyles"][0]["localSharedStyle"]["value"]["fills"][0]["color"];
    assert_eq!(
        color["green"].as_f64().unwrap(),
        1.0,
        "save writes the edited fill into the foreign style"
    );
    assert!(
        document["foreignLayerStyles"][0]["localSharedStyle"]["value"]["borders"]
            .as_array()
            .unwrap()
            .iter()
            .any(|border| border["isEnabled"] == true)
    );
    assert!(
        document["foreignLayerStyles"][0]["localSharedStyle"]["value"]["shadows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|shadow| shadow["isEnabled"] == true)
    );
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let instance = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["name"] == "INSTANCE")
        .unwrap();
    let value = instance["overrideValues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|value| {
            value["overrideName"]
                .as_str()
                .unwrap()
                .ends_with("_layerStyle")
        })
        .unwrap();
    assert_eq!(
        value["value"], "LOCAL-STYLE",
        "the instance keeps the shared style relationship"
    );
    let mut reopened = interop::import_sketch_report(&saved).unwrap().document;
    futureox_design_kernel::components::resolve(&mut reopened).unwrap();
    let shape = resolved_shape(&reopened);
    assert_eq!(shape.fills[0].color, "#00ff00");
    assert_eq!(shape.strokes.len(), 1);
    assert!(shape.effects.iter().any(|effect| effect.kind == "shadow"));
    assert_eq!(pixel(&reopened)[1], 255);
}

fn pixel_of(document: &futureox_design_kernel::scene::Document) -> [u8; 4] {
    let mut resolved = document.clone();
    futureox_design_kernel::components::resolve(&mut resolved).unwrap();
    pixel(&resolved)
}

#[test]
fn conflicting_foreign_remote_style_aliases_do_not_select_the_last_library_entry() {
    let mut blue = paint_style("LOCAL-B");
    blue["value"]["fills"][0]["color"]["red"] = json!(0.0);
    blue["value"]["fills"][0]["color"]["blue"] = json!(1.0);
    let bytes = archive(
        document_with(vec![(
            "foreignLayerStyles",
            json!([
                {"remoteStyleID":"REMOTE", "localSharedStyle":paint_style("LOCAL-A")},
                {"remoteStyleID":"remote", "localSharedStyle":blue}
            ]),
        )]),
        styled_symbol("REMOTE", json!("REMOTE")),
    );
    let error = interop::import_sketch_report(&bytes)
        .err()
        .expect("ambiguous remote identity must reject");
    assert!(
        error.to_string().contains("duplicate shared style alias"),
        "{error}"
    );
}

#[test]
fn inline_layer_style_dict_becomes_editable_paints_and_exports_as_layer_style() {
    let style = paint_style("INLINE")["value"].clone();
    let bytes = archive(document_with(vec![]), styled_symbol("INLINE", style));
    let document = interop::import_sketch_report(&bytes).unwrap().document;
    let fields = &document.nodes["INSTANCE"]
        .instance
        .as_ref()
        .unwrap()
        .overrides["SHAPE"];
    assert_eq!(fields["fills"][0]["color"], "#ff0000");
    assert_eq!(fields["strokes"].as_array().unwrap().len(), 1);
    assert!(
        fields["effects"]
            .as_array()
            .unwrap()
            .iter()
            .any(|effect| effect["kind"] == "shadow")
    );
    let exported = interop::export_sketch(&document).unwrap();
    let files = interop::read_zip_public(&exported).unwrap();
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let instance = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["name"] == "INSTANCE")
        .unwrap();
    let value = instance["overrideValues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|value| {
            value["overrideName"]
                .as_str()
                .unwrap()
                .ends_with("_layerStyle")
        })
        .unwrap();
    assert_eq!(value["value"]["_class"], "style");
    assert_eq!(value["value"]["fills"][0]["color"]["red"], 1.0);
    let mut reopened = interop::import_sketch_report(&exported).unwrap().document;
    components::resolve(&mut reopened).unwrap();
    assert_eq!(resolved_shape(&reopened).fills[0].color, "#ff0000");
    assert_eq!(resolved_shape(&reopened).strokes[0].paint.color, "#0000ff");
}

#[test]
fn missing_style_master_and_corrupt_target_stay_distinct_and_blocked() {
    let missing_style = archive(
        document_with(vec![]),
        styled_symbol("GONE", json!("GONE-STYLE")),
    );
    let style_error = interop::import_sketch_report(&missing_style)
        .err()
        .unwrap()
        .to_string();
    assert!(style_error.contains("GONE-STYLE"), "{style_error}");
    assert!(style_error.contains("缺失的外部库样式"), "{style_error}");
    assert!(
        !style_error.contains("no supported editable mapping"),
        "{style_error}"
    );
    assert!(style_error.contains("不会发明样式"), "{style_error}");
    assert!(style_error.contains("位置："), "{style_error}");
    assert!(style_error.contains("打开前定位并附上"), "{style_error}");

    let mut layers = styled_symbol("STYLE-1", json!("STYLE-1"));
    layers[1]["symbolID"] = json!("MISSING-MASTER");
    let master_error = interop::import_sketch_report(&archive(document_with(vec![]), layers))
        .err()
        .unwrap()
        .to_string();
    assert!(
        master_error.contains("embedded symbol master"),
        "{master_error}"
    );
    assert!(master_error.contains("MISSING-MASTER"), "{master_error}");
    assert!(master_error.contains("缺失的外部库符号"), "{master_error}");
    assert!(master_error.contains("不会发明主组件"), "{master_error}");
    assert!(master_error.contains("位置："), "{master_error}");
    assert!(master_error.contains("页面「Page」"), "{master_error}");
    assert!(master_error.contains("打开前定位并附上"), "{master_error}");

    let mut shape = layer("SHAPE", "rectangle");
    shape["style"] = json!({"fills": []});
    let mut master = layer("MASTER", "symbolMaster");
    master["symbolID"] = json!("SYMBOL-1");
    master["layers"] = json!([shape]);
    let mut instance = layer("INSTANCE", "symbolInstance");
    instance["symbolID"] = json!("SYMBOL-1");
    instance["overrideValues"] = json!([{"overrideName": "SHAPE_symbolID", "value": "SYMBOL-1"}]);
    let corrupt = interop::import_sketch_report(&archive(
        document_with(vec![]),
        vec![master.clone(), instance],
    ))
    .err()
    .unwrap()
    .to_string();
    assert!(corrupt.contains("could not be resolved"), "{corrupt}");
    assert!(corrupt.contains("损坏的覆盖引用"), "{corrupt}");
    assert!(corrupt.contains("SHAPE"), "{corrupt}");
    assert!(corrupt.contains("不会发明图层"), "{corrupt}");

    let mut stale_instance = layer("INSTANCE", "symbolInstance");
    stale_instance["symbolID"] = json!("SYMBOL-1");
    stale_instance["overrideValues"] = json!([{"overrideName": "DF9F8712-F384-496A-AFFD-EE3744A1A99B_symbolID", "value": "OTHER"}]);
    let stale_report = interop::import_sketch_report(&archive(
        document_with(vec![]),
        vec![master, stale_instance],
    ))
    .expect("dangling historical UUID admits with warning");
    assert!(
        stale_report.warnings.iter().any(|w| w.contains("INSTANCE")
            && w.contains("DF9F8712-F384-496A-AFFD-EE3744A1A99B_symbolID")),
        "{:?}",
        stale_report.warnings
    );

    let mut layers = styled_symbol("STYLE-1", json!({}));
    layers[1]["overrideValues"] = json!([{"overrideName": "SHAPE_textStyle", "value": {}}]);
    let unmapped = interop::import_sketch_report(&archive(
        document_with(vec![("layerTextStyles", json!({"objects": []}))]),
        layers,
    ))
    .err()
    .unwrap()
    .to_string();
    assert!(
        unmapped.contains("no supported editable mapping"),
        "{unmapped}"
    );
    assert!(unmapped.contains("无法映射的字段"), "{unmapped}");
}

#[test]
fn empty_symbol_id_hides_nested_slot_and_image_override_preserves_overlay_fills() {
    let png: [u8; 67] = [
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x62, 0xF8,
        0xCF, 0xC0, 0xF0, 0x1F, 0x00, 0x05, 0x00, 0x01, 0xFF, 0x89, 0x99, 0x3D, 0x1D, 0x00, 0x00,
        0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
    ];
    let mut sub_master = layer("SUB-MASTER", "symbolMaster");
    sub_master["symbolID"] = json!("SYM-SUB");
    sub_master["layers"] = json!([layer("SUB-RECT", "rectangle")]);

    let mut nested = layer("NESTED-INST", "symbolInstance");
    nested["symbolID"] = json!("SYM-SUB");

    let mut photo = layer("PHOTO", "rectangle");
    photo["style"] = json!({"_class": "style", "fills": [
        {"_class": "fill", "isEnabled": true, "fillType": 4,
         "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/img1"}},
        {"_class": "fill", "isEnabled": true, "fillType": 0,
         "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 0.0, "alpha": 0.3}}
    ]});

    let mut card_master = layer("CARD-MASTER", "symbolMaster");
    card_master["symbolID"] = json!("SYM-CARD");
    card_master["layers"] = json!([nested, photo]);

    let mut card_inst = layer("CARD-INST", "symbolInstance");
    card_inst["symbolID"] = json!("SYM-CARD");
    card_inst["overrideValues"] = json!([
        {"_class": "overrideValue", "overrideName": "NESTED-INST_symbolID", "value": ""},
        {"_class": "overrideValue", "overrideName": "PHOTO_image",
         "value": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": "images/img2"}}
    ]);

    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opt = zip::write::SimpleFileOptions::default();
    for (name, bytes) in [
        (
            "meta.json",
            serde_json::to_vec(&json!({"version": 144, "appVersion": "99"})).unwrap(),
        ),
        (
            "document.json",
            serde_json::to_vec(&document_with(vec![])).unwrap(),
        ),
        (
            "pages/page.json",
            serde_json::to_vec(&json!({
                "_class": "page", "do_objectID": "page", "name": "Page",
                "layers": [sub_master, card_master, card_inst]
            }))
            .unwrap(),
        ),
        ("images/img1", png.to_vec()),
        ("images/img2", png.to_vec()),
    ] {
        zip.start_file(name, opt).unwrap();
        zip.write_all(&bytes).unwrap();
    }
    let bytes = zip.finish().unwrap().into_inner();
    let mut doc = interop::import_sketch_report(&bytes).unwrap().document;
    doc.validate().unwrap();
    let ovs = &doc.nodes["CARD-INST"].instance.as_ref().unwrap().overrides;
    assert_eq!(ovs["NESTED-INST"]["visible"], json!(false));
    assert_eq!(
        ovs["PHOTO"]["fills"].as_array().unwrap().len(),
        2,
        "overlay tint fill preserved"
    );
    components::resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    let exported = interop::export_sketch(&doc).unwrap();
    let reopened = interop::import_sketch_report(&exported).unwrap().document;
    reopened.validate().unwrap();
}

#[test]
fn overrides_on_swapped_symbol_descendants_follow_the_effective_master() {
    const OLD: &str = "BB000000-0000-4000-8000-000000000001";
    const NEW: &str = "BB000000-0000-4000-8000-000000000002";
    const CARD: &str = "BB000000-0000-4000-8000-000000000003";
    const SLOT: &str = "BB000000-0000-4000-8000-000000000004";
    const ORIGINAL_TEXT: &str = "BB000000-0000-4000-8000-000000000005";
    const NEW_TEXT: &str = "BB000000-0000-4000-8000-000000000006";
    const INSTANCE: &str = "BB000000-0000-4000-8000-000000000007";
    let make_master = |id, symbol, contents: Vec<Value>| {
        let mut node = layer(id, "symbolMaster");
        node["symbolID"] = json!(symbol);
        node["layers"] = json!(contents);
        node
    };
    let text = |id| {
        let mut node = layer(id, "text");
        node["attributedString"] =
            json!({"_class": "attributedString", "string": "Default", "attributes": []});
        node
    };
    let mut slot = layer(SLOT, "symbolInstance");
    slot["symbolID"] = json!("OLD");
    for (target, valid) in [(NEW_TEXT, true), (ORIGINAL_TEXT, false)] {
        let mut placed = layer(INSTANCE, "symbolInstance");
        placed["symbolID"] = json!("CARD");
        let text_name = format!("{SLOT}/{target}_stringValue");
        placed["overrideValues"] = json!([
            {"_class":"overrideValue", "overrideName": text_name, "value":"Skipped item"},
            {"_class":"overrideValue", "overrideName": format!("{SLOT}_symbolID"), "value":"NEW"}
        ]);
        let bytes = archive(
            document_with(vec![]),
            vec![
                make_master(OLD, "OLD", vec![text(ORIGINAL_TEXT)]),
                make_master(NEW, "NEW", vec![text(NEW_TEXT)]),
                make_master(CARD, "CARD", vec![slot.clone()]),
                placed,
            ],
        );
        let report = interop::import_sketch_report(&bytes)
            .expect("both active and swapped-out historical overrides admit");
        let mut doc = report.document;
        let overrides = doc.nodes[INSTANCE]
            .instance
            .as_ref()
            .unwrap()
            .overrides
            .clone();
        assert_eq!(overrides[SLOT]["swapComponent"], NEW);
        if !valid {
            assert!(!overrides.contains_key(&format!("{SLOT}/{ORIGINAL_TEXT}")));
            assert!(!overrides.contains_key(&format!("{SLOT}/{NEW_TEXT}")));
            assert!(
                report
                    .warnings
                    .iter()
                    .any(|w| w.contains(INSTANCE) && w.contains(&text_name)),
                "{:?}",
                report.warnings
            );
            components::resolve(&mut doc).unwrap();
            assert!(!doc.nodes.values().any(|n| n.text == "Skipped item"));
            let exported = interop::export_sketch(&doc).unwrap();
            let files = interop::read_zip_public(&exported).unwrap();
            let (_, page) = files
                .iter()
                .find(|(name, _)| name.starts_with("pages/"))
                .unwrap();
            let page: Value = serde_json::from_slice(page).unwrap();
            let placement = page["layers"]
                .as_array()
                .unwrap()
                .iter()
                .find(|n| n["do_objectID"] == INSTANCE)
                .unwrap();
            let values = placement["overrideValues"].as_array().unwrap();
            assert!(
                values
                    .iter()
                    .any(|ov| ov["overrideName"] == text_name && ov["value"] == "Skipped item")
            );
            continue;
        }
        assert_eq!(
            overrides[&format!("{SLOT}/{NEW_TEXT}")]["text"],
            "Skipped item"
        );
        components::resolve(&mut doc).unwrap();
        assert!(doc.nodes.values().any(|n| {
            n.text == "Skipped item"
                && n.instance_origin
                    .as_ref()
                    .is_some_and(|origin| origin.owner == INSTANCE && origin.source == NEW_TEXT)
        }));

        let exported = interop::export_sketch(&doc).unwrap();
        let files = interop::read_zip_public(&exported).unwrap();
        let (_, page) = files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap();
        let page: Value = serde_json::from_slice(page).unwrap();
        let placement = page["layers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["do_objectID"] == INSTANCE)
            .unwrap();
        let values = placement["overrideValues"].as_array().unwrap();
        assert!(
            values
                .iter()
                .any(|ov| ov["overrideName"] == text_name && ov["value"] == "Skipped item")
        );
        let reopened = interop::import_sketch_report(&exported).unwrap().document;
        assert_eq!(
            reopened.nodes[INSTANCE]
                .instance
                .as_ref()
                .unwrap()
                .overrides,
            overrides
        );
    }
}

#[test]
fn text_style_override_uses_the_embedded_text_style() {
    let text = json!({
        "_class": "sharedStyle", "do_objectID": "TEXT-1", "name": "Body",
        "value": {"_class": "style", "textStyle": {"_class": "textStyle", "encodedAttributes": {
            "MSAttributedStringFontAttribute": {"_class": "fontDescriptor", "attributes": {"name": "Helvetica", "size": 18}},
            "kerning": 0, "paragraphStyle": {"alignment": 1}
        }}}
    });
    let mut label = layer("LABEL", "text");
    label["attributedString"] =
        json!({"_class": "attributedString", "string": "Hi", "attributes": []});
    let mut master = layer("MASTER", "symbolMaster");
    master["symbolID"] = json!("SYMBOL-1");
    master["layers"] = json!([label]);
    let mut instance = layer("INSTANCE", "symbolInstance");
    instance["symbolID"] = json!("SYMBOL-1");
    instance["overrideValues"] = json!([{"overrideName": "LABEL_textStyle", "value": "TEXT-1"}]);
    let document = interop::import_sketch_report(&archive(
        document_with(vec![(
            "layerTextStyles",
            json!({"_class": "sharedTextStyleContainer", "objects": [text]}),
        )]),
        vec![master, instance],
    ))
    .unwrap()
    .document;
    assert_eq!(
        document.nodes["INSTANCE"]
            .instance
            .as_ref()
            .unwrap()
            .overrides["LABEL"]["styleRefs"]["textStyle"],
        "TEXT-1"
    );
    let exported = interop::export_sketch(&document).unwrap();
    let reopened = interop::import_sketch_report(&exported).unwrap().document;
    assert_eq!(
        reopened.nodes["INSTANCE"]
            .instance
            .as_ref()
            .unwrap()
            .overrides["LABEL"]["styleRefs"]["textStyle"],
        "TEXT-1"
    );
}

#[test]
fn local_library_supplies_a_missing_master_by_symbol_id_and_preserves_export() {
    let mut project_instance = layer("INSTANCE", "symbolInstance");
    project_instance["symbolID"] = json!("LIB-SYMBOL");
    project_instance["overrideValues"] =
        json!([{"overrideName": "LABEL_stringValue", "value": "From project"}]);
    let project = archive(
        document_with(vec![(
            "perDocumentLibraries",
            json!([{"_class": "MSImmutableDocumentLibraryInfo", "documentID": "LIB-DOC", "name": "uswds", "libraryType": 0}]),
        )]),
        vec![project_instance],
    );
    let mut label = layer("LABEL", "text");
    label["attributedString"] = json!({"string": "Library", "attributes": []});
    let mut master = layer("LIB-MASTER", "symbolMaster");
    master["symbolID"] = json!("LIB-SYMBOL");
    master["layers"] = json!([label]);
    let mut library_document = document_with(vec![]);
    library_document["do_objectID"] = json!("LIB-DOC");
    let library = archive(library_document, vec![master]);
    let wrong = archive(
        document_with(vec![]),
        vec![{
            let mut other = layer("OTHER", "symbolMaster");
            other["symbolID"] = json!("OTHER-SYMBOL");
            other["name"] = json!("border color");
            other
        }],
    );
    let blocked = interop::import_sketch_report_with_libraries(&project, &[&wrong])
        .err()
        .unwrap()
        .to_string();
    assert!(blocked.contains("embedded symbol master"), "{blocked}");
    assert!(blocked.contains("LIB-SYMBOL"), "{blocked}");
    assert!(blocked.contains("已核对本地库"), "{blocked}");
    assert!(blocked.contains("上游定义缺失"), "{blocked}");
    assert!(blocked.contains("不会发明主组件"), "{blocked}");
    assert!(!blocked.contains("未展开"), "{blocked}");
    assert!(!blocked.contains("border color"), "{blocked}");

    let mut admitted = interop::import_sketch_report_with_libraries(&project, &[&library])
        .unwrap()
        .document;
    assert_eq!(
        admitted.nodes["INSTANCE"]
            .instance
            .as_ref()
            .unwrap()
            .component_id,
        "LIB-MASTER"
    );
    assert_eq!(
        admitted.nodes["INSTANCE"]
            .instance
            .as_ref()
            .unwrap()
            .overrides["LABEL"]["text"],
        "From project"
    );
    let metadata = &admitted.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"];
    assert_eq!(
        metadata["LIB-MASTER"]["bindings"]["sketchForeignLibraryID"],
        "LIB-DOC"
    );
    assert_eq!(metadata["LIB-MASTER"]["bindings"]["symbolID"], "LIB-SYMBOL");
    admitted.validate().unwrap();
    components::resolve(&mut admitted).unwrap();
    assert!(
        admitted
            .nodes
            .values()
            .any(|node| node.text == "From project")
    );
    let exported = interop::export_sketch(&admitted).unwrap();
    let files = interop::read_zip_public(&exported).unwrap();
    let document: Value = serde_json::from_slice(&files["document.json"]).unwrap();
    let foreign = document["foreignSymbols"].as_array().unwrap();
    assert_eq!(foreign.len(), 1);
    assert_eq!(foreign[0]["symbolMaster"]["symbolID"], "LIB-SYMBOL");
    assert_eq!(foreign[0]["libraryID"], "LIB-DOC");
    let mut reopened = interop::import_sketch_report(&exported).unwrap().document;
    assert_eq!(
        reopened.nodes["INSTANCE"]
            .instance
            .as_ref()
            .unwrap()
            .overrides["LABEL"]["text"],
        "From project"
    );
    components::resolve(&mut reopened).unwrap();
    assert!(
        reopened
            .nodes
            .values()
            .any(|node| node.text == "From project")
    );
}

/// Official archives are not in git. Run with
/// `SKETCH_OFFICIAL_DIR=/path cargo test --test sketch_override_admission -- --ignored official_uswds`.
#[test]
#[ignore = "official USWDS and Carbon .sketch files are external"]
fn official_uswds_and_carbon_override_admission_matches_the_real_archives() {
    let Some(dir) = std::env::var("SKETCH_OFFICIAL_DIR").ok() else {
        return;
    };
    let read = |name: &str| std::fs::read(std::path::Path::new(&dir).join(name)).unwrap();
    let project = read("uswds-project.sketch");
    let library = read("uswds.sketch");
    let project_error = interop::import_sketch_report(&project)
        .err()
        .unwrap()
        .to_string();
    assert!(
        project_error.contains("6F0139C2-C417-4447-8E8B-5926F071C14F"),
        "{project_error}"
    );
    assert!(
        project_error.contains("缺失的外部库符号"),
        "{project_error}"
    );
    assert!(project_error.contains("不会发明主组件"), "{project_error}");
    let linked = interop::import_sketch_report_with_libraries(&project, &[&library])
        .err()
        .unwrap()
        .to_string();
    assert!(
        linked.contains("6F0139C2-C417-4447-8E8B-5926F071C14F"),
        "{linked}"
    );
    assert!(linked.contains("已核对本地库"), "{linked}");
    assert!(linked.contains("uswds"), "{linked}");
    assert!(linked.contains("不会发明主组件"), "{linked}");
    let library_report = interop::import_sketch_report(&library)
        .expect("historical dangling override in USWDS library admits with warning");
    assert!(
        library_report
            .warnings
            .iter()
            .any(|w| w.contains("DF9F8712-F384-496A-AFFD-EE3744A1A99B")),
        "{:?}",
        library_report.warnings
    );

    let carbon = read("Carbon_DataViz_Master_v2.sketch");
    let color = carbon_color_window(&carbon);
    let report =
        interop::import_sketch_report(&color).expect("Color page layerStyle overrides admit");
    let mut admitted = report.document;
    assert!(
        admitted
            .nodes
            .values()
            .any(|node| node.instance.as_ref().is_some_and(|instance| {
                instance.overrides.values().any(|fields| {
                    fields
                        .get("styleRefs")
                        .and_then(|refs| refs.get("fills"))
                        .is_some()
                })
            }))
    );
    components::resolve(&mut admitted).unwrap();
    let painted = admitted.nodes.values().any(|node| {
        node.instance_origin.is_some()
            && node
                .fills
                .iter()
                .any(|paint| paint.visible && !paint.color.is_empty())
    });
    assert!(
        painted,
        "a resolved instance layer keeps the shared layer style fill"
    );
}

fn carbon_color_window(bytes: &[u8]) -> Vec<u8> {
    // The Color page uses the foreign symbols in document.json. Other pages in
    // the official archive are up to 200 MB and outside this override test.
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    let mut part = |name: &str| -> Value {
        use std::io::Read;
        let file = zip.by_name(name).unwrap();
        const CONTROL_PART_BYTES: u64 = 16 * 1024 * 1024;
        assert!(
            file.size() <= CONTROL_PART_BYTES,
            "unexpected size of Carbon fixture member {name}"
        );
        serde_json::from_reader(file.take(CONTROL_PART_BYTES + 1)).unwrap()
    };
    let meta = part("meta.json");
    let mut document = part("document.json");
    let color_id = meta["pagesAndArtboards"]
        .as_object()
        .unwrap()
        .iter()
        .find(|(_, page)| page["name"] == "Color")
        .map(|(id, _)| id)
        .unwrap();
    let mut color = part(&format!("pages/{color_id}.json"));
    let layers = color["layers"].take().as_array().unwrap().clone();
    document["pages"] = json!([{"_class":"MSJSONFileReference","_ref":"pages/page"}]);
    archive(document, layers)
}

#[test]
fn dangling_override_uuid_never_rebinds_to_existing_or_newly_added_same_name_layer_and_round_trips()
{
    const DANGLING_UUID: &str = "A303C6AD-5773-4F42-88D1-87778EF11FBB";
    const INSTANCE_ID: &str = "00EDE996-9837-4974-B8BE-A36FB496496E";
    let mut existing_same_name = layer("ACTIVE-LABEL", "text");
    existing_same_name["name"] = json!(DANGLING_UUID);
    existing_same_name["attributedString"] =
        json!({"_class": "attributedString", "string": "Original label", "attributes": []});
    let mut active_rect = layer("ACTIVE-RECT", "rectangle");
    active_rect["name"] = json!("Button Surface");
    active_rect["style"] = json!({"_class": "style", "fills": [{
        "_class": "fill", "isEnabled": true, "fillType": 0,
        "color": {"_class": "color", "red": 0.0, "green": 1.0, "blue": 0.0, "alpha": 1.0}
    }]});
    let mut master = layer("MASTER-DROPDOWN", "symbolMaster");
    master["name"] = json!("dropdown/secondary");
    master["symbolID"] = json!("SYM-DROPDOWN");
    master["layers"] = json!([existing_same_name, active_rect]);

    let mut instance = layer(INSTANCE_ID, "symbolInstance");
    instance["name"] = json!("dropdown/secondary");
    instance["symbolID"] = json!("SYM-DROPDOWN");
    instance["overrideValues"] = json!([
        {"_class": "overrideValue", "overrideName": format!("{DANGLING_UUID}_stringValue"), "value": "Hijacked by name"},
        {"_class": "overrideValue", "overrideName": format!("{DANGLING_UUID}/81368208-B372-4EF0-9AF4-CFEA302DF3CB_layerStyle"), "value": "STYLE-1"},
        {"_class": "overrideValue", "overrideName": "ACTIVE-LABEL_stringValue", "value": "Keep active"}
    ]);

    let bytes = archive(
        document_with(vec![(
            "layerStyles",
            json!({"_class": "sharedStyleContainer", "objects": [paint_style("STYLE-1")]}),
        )]),
        vec![master, instance],
    );
    let report = interop::import_sketch_report(&bytes).expect("dangling override admits");
    assert!(
        report.warnings.iter().any(|w| {
            w.contains("dropdown/secondary")
                && w.contains(INSTANCE_ID)
                && w.contains(&format!("{DANGLING_UUID}_stringValue"))
        }),
        "{:?}",
        report.warnings
    );
    assert!(
        report.warnings.iter().any(|w| {
            w.contains(INSTANCE_ID)
                && w.contains(&format!(
                    "{DANGLING_UUID}/81368208-B372-4EF0-9AF4-CFEA302DF3CB_layerStyle"
                ))
        }),
        "{:?}",
        report.warnings
    );

    let mut authored = report.document;
    authored.validate().unwrap();
    let inst_overrides = &authored.nodes[INSTANCE_ID]
        .instance
        .as_ref()
        .unwrap()
        .overrides;
    assert_eq!(
        inst_overrides.len(),
        1,
        "only active resolved override enters executable overrides"
    );
    assert_eq!(inst_overrides["ACTIVE-LABEL"]["text"], "Keep active");

    // Add a brand-new text layer inside the master sharing the exact display name "Button Surface"
    // AND another sharing DANGLING_UUID as its display name; neither may ever absorb the dangling override.
    let mut added = futureox_design_kernel::facet::sample_node("NEW-SAME-NAME", "text");
    added.name = DANGLING_UUID.into();
    added.text = "Fresh layer".into();
    added.component_key = Some("NEW-SAME-NAME".into());
    authored.nodes.insert("NEW-SAME-NAME".into(), added);
    authored
        .nodes
        .get_mut("MASTER-DROPDOWN")
        .unwrap()
        .children
        .push("NEW-SAME-NAME".into());
    authored.validate().unwrap();

    let mut resolved = authored.clone();
    components::resolve(&mut resolved).unwrap();
    for node in resolved.nodes.values().filter(|n| {
        n.instance_origin
            .as_ref()
            .is_some_and(|o| o.owner == INSTANCE_ID)
    }) {
        assert_ne!(
            node.text, "Hijacked by name",
            "dangling UUID must never rebind by display name"
        );
        if node.instance_origin.as_ref().unwrap().source == "NEW-SAME-NAME" {
            assert_eq!(node.text, "Fresh layer");
        }
        if node.instance_origin.as_ref().unwrap().source == "ACTIVE-RECT" {
            assert_eq!(
                node.fills[0].color, "#00ff00",
                "STYLE-1 (#ff0000) must not apply to active layers"
            );
        }
    }

    let exported = interop::export_sketch(&authored).unwrap();
    let files = interop::read_zip_public(&exported).unwrap();
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let exported_inst = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["do_objectID"] == INSTANCE_ID)
        .unwrap();
    let ovs = exported_inst["overrideValues"].as_array().unwrap();
    assert!(ovs.iter().any(
        |ov| ov["overrideName"] == format!("{DANGLING_UUID}_stringValue")
            && ov["value"] == "Hijacked by name"
    ));
    assert!(ovs.iter().any(|ov| ov["overrideName"]
        == format!("{DANGLING_UUID}/81368208-B372-4EF0-9AF4-CFEA302DF3CB_layerStyle")
        && ov["value"] == "STYLE-1"));

    let reopened =
        interop::import_sketch_report(&exported).expect("reopened archive keeps stale overrides");
    assert!(
        reopened
            .warnings
            .iter()
            .any(|w| w.contains(INSTANCE_ID) && w.contains(DANGLING_UUID))
    );
    let mut reopened_doc = reopened.document;
    components::resolve(&mut reopened_doc).unwrap();
    assert!(
        reopened_doc
            .nodes
            .values()
            .all(|n| n.text != "Hijacked by name")
    );
}

#[test]
fn malformed_override_entries_invalid_syntax_and_swap_cycles_still_reject() {
    let make_base = |override_values: Value| {
        let mut slot = layer("SLOT", "symbolInstance");
        slot["symbolID"] = json!("SYM-CHILD");
        let mut child_master = layer("CHILD-MASTER", "symbolMaster");
        child_master["symbolID"] = json!("SYM-CHILD");
        child_master["layers"] = json!([layer("LEAF", "rectangle")]);
        let mut card_master = layer("CARD-MASTER", "symbolMaster");
        card_master["symbolID"] = json!("SYM-CARD");
        card_master["layers"] = json!([slot, layer("BOX", "rectangle")]);
        let mut inst = layer("CARD-INST", "symbolInstance");
        inst["symbolID"] = json!("SYM-CARD");
        inst["overrideValues"] = override_values;
        archive(document_with(vec![]), vec![child_master, card_master, inst])
    };

    for bad in [
        json!("not-an-array"),
        json!([123]),
        json!([{"_class": "wrongClass", "overrideName": "LEAF_stringValue", "value": "x"}]),
        json!([{"value": "missing-name"}]),
        json!([{"overrideName": "", "value": "empty-name"}]),
        json!([{"overrideName": "LEAF_stringValue"}]),
        json!([
            {"overrideName": "MISSING_stringValue", "value": "a"},
            {"overrideName": "MISSING_stringValue", "value": "b"}
        ]),
        json!([{"overrideName": "_stringValue", "value": "empty-target"}]),
        json!([{"overrideName": "/SLOT_symbolID", "value": ""}]),
        json!([{"overrideName": "SLOT//LEAF_stringValue", "value": "x"}]),
        json!([{"overrideName": "SLOT/_symbolID", "value": ""}]),
        json!([{"overrideName": "MISSING_unknownField", "value": "x"}]),
        json!([{"overrideName": "MISSING_symbolID", "value": 42}]),
        json!([{"overrideName": "MISSING_fillColor", "value": "not-a-color"}]),
        json!([{"overrideName": "BOX_fillColor", "value": "not-a-color"}]),
        // Non-instance target for symbolID replacement
        json!([{"overrideName": "BOX_symbolID", "value": "SYM-CHILD"}]),
        // Direct cycle: swapping nested SLOT inside SYM-CARD to SYM-CARD itself!
        json!([{"overrideName": "SLOT_symbolID", "value": "SYM-CARD"}]),
    ] {
        let err = interop::import_sketch_report(&make_base(bad.clone()))
            .err()
            .unwrap_or_else(|| panic!("expected rejection for malformed/cyclic override {bad}"));
        assert!(!err.to_string().is_empty());
    }
}

#[test]
fn bootstrap_ui_kit_fixture_admits_all_12_pages_warns_and_preserves_stale_overrides() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../testing/fixtures/sketch-public-20261105/free-sketch-bootstrap-ui-kit/free-sketch-bootstrap5-ui-kit.sketch");
    let bytes = std::fs::read(&fixture).expect("Bootstrap 5 UI kit fixture present");
    let report = interop::import_sketch_report(&bytes)
        .expect("Bootstrap 5 UI kit admits into shared editable model");
    assert_eq!(report.document.pages.len(), 12);
    assert!(report.warnings.len() <= interop::MAX_IMPORT_WARNINGS);
    assert!(
        report.warnings.iter().any(|w| {
            w.contains("dropdown/secondary")
                && w.contains("00EDE996-9837-4974-B8BE-A36FB496496E")
                && w.contains("A303C6AD-5773-4F42-88D1-87778EF11FBB/81368208-B372-4EF0-9AF4-CFEA302DF3CB_layerStyle")
        }),
        "expected explicit warning for 00EDE996 / A303C6AD, got {:?}",
        report.warnings
    );
    assert!(
        report
            .warnings
            .iter()
            .any(|w| w.contains("additional historical override records")),
        "expected summary count warning for remaining stale overrides, got {:?}",
        report.warnings
    );
    report.document.validate().unwrap();
    let mut resolved = report.document.clone();
    components::resolve(&mut resolved).unwrap();

    let exported =
        interop::export_sketch(&report.document).expect("Bootstrap 5 UI kit exports to .sketch");
    assert!(
        exported.len() < 50 * 1024 * 1024,
        "exported Bootstrap .sketch must externalize userInfo data:image payloads instead of duplicating base64 (got {} bytes)",
        exported.len()
    );
    let files = interop::read_zip_public(&exported).unwrap();
    let found_stale = files
        .iter()
        .filter(|(name, _)| name.starts_with("pages/") && name.ends_with(".json"))
        .any(|(_, raw)| {
            let page: Value = serde_json::from_slice(raw).unwrap();
            fn has_target(node: &Value) -> bool {
                if node["do_objectID"] == "00EDE996-9837-4974-B8BE-A36FB496496E" {
                    return node["overrideValues"].as_array().is_some_and(|ovs| {
                        ovs.iter().any(|ov| {
                            ov["overrideName"]
                                == "A303C6AD-5773-4F42-88D1-87778EF11FBB/81368208-B372-4EF0-9AF4-CFEA302DF3CB_layerStyle"
                                && ov["value"] == "0BC3C2BF-D063-496B-8930-E63779EB74D1"
                        })
                    });
                }
                node["layers"]
                    .as_array()
                    .is_some_and(|children| children.iter().any(has_target))
            }
            has_target(&page)
        });
    assert!(
        found_stale,
        "00EDE996-9837-4974-B8BE-A36FB496496E must retain its historical override in exported .sketch"
    );

    let reopened = interop::import_sketch_report(&exported)
        .expect("exported Bootstrap .sketch reopens cleanly");
    assert_eq!(reopened.document.pages.len(), 12);
    assert!(
        reopened
            .warnings
            .iter()
            .any(|w| w.contains("00EDE996-9837-4974-B8BE-A36FB496496E"))
    );
}

#[test]
fn missing_local_replacement_is_dormant_until_an_explicit_swap() {
    const SLOT: &str = "B9FF9E56-4458-48F7-96F6-5F9EF1931EE7";
    const GONE: &str = "334AB8D7-4536-479D-A3F4-64376E65BC45";
    let master = |id: &str| {
        let mut n = layer(id, "symbolMaster");
        n["symbolID"] = json!(id);
        n
    };
    let mut slot = layer(SLOT, "symbolInstance");
    slot["symbolID"] = json!("Old");
    let mut card = master("Card");
    card["layers"] = json!([slot]);
    let mut placed = layer("Placed", "symbolInstance");
    placed["symbolID"] = json!("Card");
    let name = format!("{SLOT}_symbolID");
    placed["overrideValues"] = json!([{"overrideName":name,"value":GONE}]);
    let layers = vec![master("Old"), master("New"), card, placed];
    let linked = document_with(vec![(
        "perDocumentLibraries",
        json!([{"documentID":"LIB","name":"External"}]),
    )]);
    assert!(interop::import_sketch_report(&archive(linked, layers.clone())).is_err());
    let source = archive(document_with(vec![]), layers);
    let report = interop::import_sketch_report(&source).unwrap();
    assert!(report.warnings.iter().any(|w| w.contains(GONE)));
    let mut doc = report.document;
    assert!(
        doc.nodes["Placed"]
            .instance
            .as_ref()
            .unwrap()
            .overrides
            .is_empty()
    );
    let bytes = interop::export_sketch(&doc).unwrap();
    let reopened = interop::import_sketch_report(&bytes).unwrap();
    assert!(reopened.warnings.iter().any(|w| w.contains(GONE)));
    doc.nodes
        .get_mut("Placed")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides = serde_json::from_value(json!({SLOT:{"swapComponent":"New"}})).unwrap();
    let bytes = interop::export_sketch(&doc).unwrap();
    let files = interop::read_zip_public(&bytes).unwrap();
    let (_, raw) = files.iter().find(|(p, _)| p.starts_with("pages/")).unwrap();
    let page: Value = serde_json::from_slice(raw).unwrap();
    let values = page["layers"][3]["overrideValues"].as_array().unwrap();
    assert_eq!(values.len(), 1);
    assert_eq!(values[0]["overrideName"], name);
    assert_eq!(values[0]["value"], "New");
    let reopened = interop::import_sketch_report(&bytes).unwrap();
    assert!(!reopened.warnings.iter().any(|w| w.contains(GONE)));
}

#[test]
fn legacy_wfp_fixtures_and_foreign_master_boundary_admit_or_block_honestly() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../testing/fixtures/sketch-public-20261105/ui-design-kit");
    for (file, min_pages) in [
        ("[Legacy] WFP UI Kit.sketch", 1usize),
        ("WFP Logos.sketch", 1usize),
    ] {
        let bytes = std::fs::read(dir.join(file)).expect("WFP legacy fixture present");
        let report = interop::import_sketch_report(&bytes)
            .unwrap_or_else(|e| panic!("{file} should admit cleanly: {e}"));
        assert!(report.document.pages.len() >= min_pages);
        assert!(
            report.document.schema_version >= 27,
            "{file} with italic runs must declare schema >= 27"
        );
        report.document.validate().unwrap();
        let exported = interop::export_sketch(&report.document).unwrap();
        let reopened = interop::import_sketch_report(&exported).unwrap();
        reopened.document.validate().unwrap();
    }

    // Legacy WFP Template has unrelated embedded foreignSymbols (no external library list)
    // and one local instance referencing a historically deleted local symbol UUID.
    let template_bytes = std::fs::read(dir.join("[Legacy] WFP Template.sketch")).unwrap();
    let template = interop::import_sketch_report(&template_bytes)
        .expect("[Legacy] WFP Template.sketch admits with dormant local swap warning");
    assert_eq!(template.document.pages.len(), 35);
    assert!(
        template
            .warnings
            .iter()
            .any(|w| w.contains("FC2D6E01-1C54-4DA9-9412-AB233963BBDC")),
        "expected dormant swap warning, got {:?}",
        template.warnings
    );
    template.document.validate().unwrap();
    let exported = interop::export_sketch(&template.document).unwrap();
    let reopened = interop::import_sketch_report(&exported).unwrap();
    reopened.document.validate().unwrap();

    // Negative control: a foreign symbol master's missing swap MUST remain blocked even
    // when perDocumentLibraries is absent.
    const SLOT: &str = "B9FF9E56-4458-48F7-96F6-5F9EF1931EE7";
    const GONE: &str = "334AB8D7-4536-479D-A3F4-64376E65BC45";
    let mut old = layer("Old", "symbolMaster");
    old["symbolID"] = json!("Old");
    let mut slot = layer(SLOT, "symbolInstance");
    slot["symbolID"] = json!("Old");
    let mut foreign_card = layer("ForeignCard", "symbolMaster");
    foreign_card["symbolID"] = json!("ForeignCard");
    foreign_card["layers"] = json!([slot]);
    let mut placed = layer("Placed", "symbolInstance");
    placed["symbolID"] = json!("ForeignCard");
    placed["overrideValues"] = json!([{"overrideName": format!("{SLOT}_symbolID"), "value": GONE}]);
    let doc = document_with(vec![(
        "foreignSymbols",
        json!([{
            "_class": "MSImmutableForeignSymbol",
            "do_objectID": "FS-1",
            "libraryID": "LIB-EXT",
            "sourceLibraryName": "External",
            "originalMaster": foreign_card,
            "symbolMaster": foreign_card,
        }]),
    )]);
    let err = interop::import_sketch_report(&archive(doc, vec![old, placed]))
        .err()
        .expect("foreign master missing swap must remain fail-closed")
        .to_string();
    assert!(err.contains(GONE), "{err}");
}

fn resolved_tint_color(
    document: &futureox_design_kernel::scene::Document,
    owner: &str,
    source: &str,
) -> Option<String> {
    let mut resolved = document.clone();
    components::resolve(&mut resolved).unwrap();
    resolved
        .nodes
        .values()
        .find(|node| {
            node.instance_origin
                .as_ref()
                .is_some_and(|origin| origin.owner == owner && origin.source == source)
        })
        .and_then(|node| {
            node.fills
                .iter()
                .find(|paint| paint.id == "sketch-instance-tint")
                .map(|paint| paint.color.clone())
        })
}

fn resolved_fill_color(
    document: &futureox_design_kernel::scene::Document,
    owner: &str,
    source: &str,
) -> Option<String> {
    let mut resolved = document.clone();
    components::resolve(&mut resolved).unwrap();
    resolved
        .nodes
        .values()
        .find(|node| {
            node.instance_origin
                .as_ref()
                .is_some_and(|origin| origin.owner == owner && origin.source == source)
        })
        .and_then(|node| node.fills.first().map(|paint| paint.color.clone()))
}

const FILL_COLOR_SWATCH: &str = "3B464486-BF51-4505-B6EE-468ED50792EA";
const CARBON_ICON_ID: &str = "310952A9-FEAF-454A-BEE1-F7A7DCA91E6E";
const TAILWIND_GROUP_ID: &str = "CA9C542E-D44C-4656-B4BD-7A48A724A7D2";
const TAILWIND_EMPTY_ID: &str = "A2CD984E-F312-4F7E-9251-1D63C5A68F1A";

fn carbon_white_fill_color_archive() -> Vec<u8> {
    let mut icon_master = layer("ICON-MASTER", "symbolMaster");
    icon_master["symbolID"] = json!("SYM-ICON");
    icon_master["layers"] = json!([layer("GLYPH", "rectangle")]);

    let mut alt_master = layer("ALT-ICON-MASTER", "symbolMaster");
    alt_master["symbolID"] = json!("SYM-ICON-ALT");
    alt_master["layers"] = json!([layer("ALT-GLYPH", "rectangle")]);

    let mut nested = layer(CARBON_ICON_ID, "symbolInstance");
    nested["symbolID"] = json!("SYM-ICON");
    nested["style"] = json!({"_class": "style", "fills": [{
        "_class": "fill", "isEnabled": true, "fillType": 0,
        "color": {"_class": "color", "red": 0.05882352941176471,
                  "green": 0.384313725490196, "blue": 0.996078431372549, "alpha": 1.0,
                  "swatchID": "B7BC99CF-62CC-4B88-8D71-742507F8A2FE"}
    }]});

    let mut button_master = layer("SHOW-MASTER", "symbolMaster");
    button_master["symbolID"] = json!("SYM-SHOW");
    button_master["layers"] = json!([nested]);

    let mut show = layer("SHOW", "symbolInstance");
    show["name"] = json!("Show button");
    show["symbolID"] = json!("SYM-SHOW");
    show["overrideValues"] = json!([
        {"_class": "overrideValue", "overrideName": format!("{CARBON_ICON_ID}_symbolID"), "value": "SYM-ICON-ALT"},
        {"_class": "overrideValue", "overrideName": format!("{CARBON_ICON_ID}_fillColor"), "value": {
            "_class": "color", "red": 0.08627450980392157,
            "green": 0.08627450980392157, "blue": 0.08627450980392157,
            "alpha": 1.0, "swatchID": FILL_COLOR_SWATCH}}
    ]);

    let swatch = json!({"_class": "MSImmutableForeignSwatch",
        "do_objectID": "E8002F78-4C32-405E-AC0A-03B6A65F1061",
        "libraryID": "9E0A7EC6-C3F3-4DE6-BA36-3F90C4853BA5",
        "sourceLibraryName": "IBM Design Language v2", "symbolPrivate": false,
        "remoteSwatchID": "94C0578E-5190-4F1B-A635-851972BB6628",
        "localSwatch": {"_class": "swatch", "do_objectID": FILL_COLOR_SWATCH,
            "name": "gray/gray 100", "value": {"_class": "color",
                "red": 0.08627450980392157, "green": 0.08627450980392157,
                "blue": 0.08627450980392157, "alpha": 1.0}}});
    archive(
        document_with(vec![("foreignSwatches", json!([swatch]))]),
        vec![icon_master, alt_master, button_master, show],
    )
}

#[test]
fn carbon_white_fill_color_tint_override_is_editable_swatch_linked_and_round_trips() {
    use futureox_design_kernel::editing::{DocumentEditor, DocumentPatch};
    let bytes = carbon_white_fill_color_archive();
    let report = interop::import_sketch_report(&bytes).expect("fillColor override admits");
    let doc = report.document;
    doc.validate().unwrap();
    let fills = doc.nodes["SHOW"].instance.as_ref().unwrap().overrides[CARBON_ICON_ID]["fills"]
        .as_array()
        .expect("editable fills override")
        .clone();
    assert_eq!(fills.len(), 1);
    assert_eq!(fills[0]["kind"], "solid");
    assert_eq!(fills[0]["color"], "#161616");
    // Compact paint JSON omits opacity at its default. Decode through
    // the same type that resolves this override for editing and export.
    let paint: futureox_design_kernel::scene::Paint =
        serde_json::from_value(fills[0].clone()).unwrap();
    assert_eq!(paint.opacity, 1.0);
    let metadata = &doc.design_system.as_ref().unwrap().sketch_containers;
    let receipts: Value = serde_json::from_str(
        metadata["nodeMetadata"]["SHOW"]["bindings"]["sketchFillColorOverrides"]
            .as_str()
            .expect("fillColor receipt metadata"),
    )
    .unwrap();
    assert_eq!(receipts[CARBON_ICON_ID]["swatchID"], FILL_COLOR_SWATCH);
    let swatch_variables = metadata["sketchSwatchVariables"].as_object().unwrap();
    assert!(
        swatch_variables
            .values()
            .any(|wire| wire == FILL_COLOR_SWATCH),
        "source swatch UUID stays admitted in the variable table"
    );
    assert_eq!(
        resolved_tint_color(&doc, "SHOW", CARBON_ICON_ID).as_deref(),
        Some("#161616")
    );

    // Exporting before any edit keeps the native fillColor payload and its swatchID.
    let original_export = interop::export_sketch(&doc).unwrap();
    let files = interop::read_zip_public(&original_export).unwrap();
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let exported_show = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["name"] == "Show button")
        .unwrap();
    let exported_fill_name = format!("{CARBON_ICON_ID}_fillColor");
    let exported_fill = exported_show["overrideValues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|ov| ov["overrideName"] == exported_fill_name)
        .expect("fillColor override exported");
    assert_eq!(exported_fill["value"]["_class"], "color");
    assert_eq!(exported_fill["value"]["swatchID"], FILL_COLOR_SWATCH);
    assert!((exported_fill["value"]["red"].as_f64().unwrap() - 0x16 as f64 / 255.).abs() < 1e-9);
    let reopened = interop::import_sketch_report(&original_export)
        .unwrap()
        .document;
    assert_eq!(
        reopened.nodes["SHOW"].instance.as_ref().unwrap().overrides[CARBON_ICON_ID]["fills"][0]["color"],
        "#161616"
    );

    // Edit through the shared editor, verify resolution, undo/redo, save and reopen.
    let mut editor = DocumentEditor::new(doc).unwrap();
    let mut edited = editor.document().clone();
    edited
        .nodes
        .get_mut("SHOW")
        .unwrap()
        .instance
        .as_mut()
        .unwrap()
        .overrides
        .get_mut(CARBON_ICON_ID)
        .unwrap()
        .get_mut("fills")
        .unwrap()[0]["color"] = json!("#0000ff");
    let patch = DocumentPatch::between(editor.document(), &edited).unwrap();
    editor.apply(editor.revision(), patch).unwrap();
    assert_eq!(
        resolved_tint_color(editor.document(), "SHOW", CARBON_ICON_ID).as_deref(),
        Some("#0000ff")
    );
    editor.undo().unwrap();
    assert_eq!(
        resolved_tint_color(editor.document(), "SHOW", CARBON_ICON_ID).as_deref(),
        Some("#161616")
    );
    editor.redo().unwrap();
    assert_eq!(
        resolved_tint_color(editor.document(), "SHOW", CARBON_ICON_ID).as_deref(),
        Some("#0000ff")
    );
    let saved = interop::export_sketch(editor.document()).unwrap();
    let reopened = interop::import_sketch_report(&saved).unwrap().document;
    assert_eq!(
        reopened.nodes["SHOW"].instance.as_ref().unwrap().overrides[CARBON_ICON_ID]["fills"][0]["color"],
        "#0000ff"
    );
    let files = interop::read_zip_public(&saved).unwrap();
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let saved_show = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["name"] == "Show button")
        .unwrap();
    let saved_fill = saved_show["overrideValues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|ov| ov["overrideName"] == exported_fill_name)
        .unwrap();
    assert_eq!(saved_fill["value"]["swatchID"], FILL_COLOR_SWATCH);
    assert_eq!(saved_fill["value"]["blue"], 1.0);
    assert_eq!(saved_fill["value"]["red"], 0.0);
}

fn tailwind_like_fill_color_archive() -> Vec<u8> {
    let group_fill = json!({"_class": "fill", "isEnabled": true, "fillType": 0,
        "color": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}});
    let mut group = layer(TAILWIND_GROUP_ID, "group");
    group["style"] = json!({"_class": "style", "fills": [group_fill.clone()]});
    group["layers"] = json!([layer("CHILD", "rectangle")]);

    let mut empty = layer(TAILWIND_EMPTY_ID, "group");
    empty["style"] = json!({"_class": "style", "fills": []});
    empty["layers"] = json!([layer("EMPTY-CHILD", "text")]);

    let mut master = layer("MASTER", "symbolMaster");
    master["symbolID"] = json!("SYM-GROUP");
    master["layers"] = json!([group, empty]);

    let tint = json!({"_class": "color", "red": 0.2, "green": 0.4,
        "blue": 0.6, "alpha": 1.0, "swatchID": FILL_COLOR_SWATCH});
    let mut instance = layer("INSTANCE", "symbolInstance");
    instance["symbolID"] = json!("SYM-GROUP");
    instance["overrideValues"] = json!([
        {"_class": "overrideValue", "overrideName": format!("{TAILWIND_GROUP_ID}_fillColor"), "value": tint.clone()},
        {"_class": "overrideValue", "overrideName": format!("{TAILWIND_EMPTY_ID}_fillColor"), "value": tint.clone()},
        {"_class": "overrideValue", "overrideName": "GONE_fillColor",
         "value": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 0.0, "alpha": 1.0}}
    ]);
    let swatch = json!({"_class": "swatchContainer", "do_objectID": "SWATCHES",
        "objects": [{"_class": "swatch", "do_objectID": FILL_COLOR_SWATCH,
            "name": "tailwind", "value": {"_class": "color", "red": 0.2,
                "green": 0.4, "blue": 0.6, "alpha": 1.0}}]});
    archive(
        document_with(vec![("sharedSwatches", swatch)]),
        vec![master, instance],
    )
}

#[test]
fn tailwind_fill_color_stale_override_is_preserved_and_group_overrides_stay_editable() {
    let bytes = tailwind_like_fill_color_archive();
    let report = interop::import_sketch_report(&bytes).expect("fillColor overrides admit");
    assert!(
        report
            .warnings
            .iter()
            .any(|warning| warning.contains("GONE_fillColor")),
        "{:?}",
        report.warnings
    );
    let doc = report.document;
    doc.validate().unwrap();
    let overrides = &doc.nodes["INSTANCE"].instance.as_ref().unwrap().overrides;
    assert_eq!(overrides[TAILWIND_GROUP_ID]["fills"][0]["color"], "#336699");
    assert_eq!(overrides[TAILWIND_EMPTY_ID]["fills"][0]["color"], "#336699");
    assert!(!overrides.contains_key("GONE"));
    let receipts: Value = serde_json::from_str(
        doc.design_system.as_ref().unwrap().sketch_containers["nodeMetadata"]["INSTANCE"]
            ["bindings"]["sketchFillColorOverrides"]
            .as_str()
            .expect("fillColor receipt metadata"),
    )
    .unwrap();
    assert_eq!(receipts[TAILWIND_GROUP_ID]["swatchID"], FILL_COLOR_SWATCH);
    assert_eq!(receipts[TAILWIND_EMPTY_ID]["swatchID"], FILL_COLOR_SWATCH);
    assert_eq!(
        resolved_fill_color(&doc, "INSTANCE", TAILWIND_GROUP_ID).as_deref(),
        Some("#336699")
    );
    assert_eq!(
        resolved_fill_color(&doc, "INSTANCE", TAILWIND_EMPTY_ID).as_deref(),
        Some("#336699")
    );

    let exported = interop::export_sketch(&doc).unwrap();
    let files = interop::read_zip_public(&exported).unwrap();
    let page: Value = serde_json::from_slice(
        files
            .iter()
            .find(|(name, _)| name.starts_with("pages/"))
            .unwrap()
            .1,
    )
    .unwrap();
    let instance = page["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["name"] == "INSTANCE")
        .unwrap();
    let values = instance["overrideValues"].as_array().unwrap();
    for target in [
        format!("{TAILWIND_GROUP_ID}_fillColor"),
        format!("{TAILWIND_EMPTY_ID}_fillColor"),
    ] {
        let value = values
            .iter()
            .find(|ov| ov["overrideName"] == target)
            .unwrap_or_else(|| panic!("{target} exported"))["value"]
            .clone();
        assert_eq!(value["_class"], "color");
        assert_eq!(value["swatchID"], FILL_COLOR_SWATCH);
        assert!((value["red"].as_f64().unwrap() - 0.2).abs() < 1e-9);
        assert!((value["green"].as_f64().unwrap() - 0.4).abs() < 1e-9);
        assert!((value["blue"].as_f64().unwrap() - 0.6).abs() < 1e-9);
    }
    let stale = values
        .iter()
        .find(|ov| ov["overrideName"] == "GONE_fillColor")
        .expect("stale fillColor override preserved");
    assert_eq!(stale["value"]["_class"], "color");
    let reopened = interop::import_sketch_report(&exported).expect("export reopens");
    assert!(
        reopened
            .warnings
            .iter()
            .any(|warning| warning.contains("GONE_fillColor")),
        "{:?}",
        reopened.warnings
    );
    let overrides = &reopened.document.nodes["INSTANCE"]
        .instance
        .as_ref()
        .unwrap()
        .overrides;
    assert_eq!(overrides[TAILWIND_GROUP_ID]["fills"][0]["color"], "#336699");
    assert_eq!(overrides[TAILWIND_EMPTY_ID]["fills"][0]["color"], "#336699");
}

/// Public archives named by #3652/#3659 are not in git. Run with
/// `SKETCH_FILL_COLOR_DIR=/path cargo test --test sketch_override_admission -- --ignored public_carbon_white`.
#[test]
#[ignore = "public IBM Carbon White theme and Tailwind CSS .sketch archives are external"]
fn public_carbon_white_and_tailwind_fill_color_archives_admit() {
    let Ok(dir) = std::env::var("SKETCH_FILL_COLOR_DIR") else {
        return;
    };
    let carbon = std::fs::read(std::path::Path::new(&dir).join("Carbon-White.sketch"))
        .expect("Carbon White archive");
    let report = interop::import_sketch_report(&carbon).expect("Carbon White admits");
    report.document.validate().unwrap();
    assert!(report.document.nodes.values().any(|node| {
        node.instance.as_ref().is_some_and(|instance| {
            instance.overrides.values().any(|fields| {
                fields
                    .get("fills")
                    .and_then(Value::as_array)
                    .is_some_and(|paints| paints.iter().any(|paint| paint["color"] == "#161616"))
            })
        })
    }));
    let exported = interop::export_sketch(&report.document).expect("Carbon White exports");
    let reopened = interop::import_sketch_report(&exported).expect("Carbon White export reopens");
    reopened.document.validate().unwrap();
    assert!(reopened.document.nodes.values().any(|node| {
        node.instance.as_ref().is_some_and(|instance| {
            instance.overrides.values().any(|fields| {
                fields
                    .get("fills")
                    .and_then(Value::as_array)
                    .is_some_and(|paints| paints.iter().any(|paint| paint["color"] == "#161616"))
            })
        })
    }));

    let tailwind = std::fs::read(std::path::Path::new(&dir).join("Tailwind-CSS.sketch"))
        .expect("Tailwind CSS archive");
    let report = interop::import_sketch_report(&tailwind).expect("Tailwind CSS admits");
    assert_eq!(report.document.pages.len(), 2);
    report.document.validate().unwrap();
    assert!(
        report
            .warnings
            .iter()
            .any(|warning| warning.contains("additional historical override records")),
        "{:?}",
        report.warnings
    );
    let exported = interop::export_sketch(&report.document).expect("Tailwind exports");
    let reopened = interop::import_sketch_report(&exported).expect("Tailwind export reopens");
    reopened.document.validate().unwrap();
}

#[test]
fn bootstrap_ui_kit_image_override_paints_above_the_shape_default_fill() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../testing/fixtures/sketch-public-20261105/free-sketch-bootstrap-ui-kit/free-sketch-bootstrap5-ui-kit.sketch");
    let bytes = std::fs::read(&fixture).expect("Bootstrap 5 UI kit fixture present");
    let report = interop::import_sketch_report(&bytes)
        .expect("Bootstrap 5 UI kit admits into shared editable model");
    let mut resolved = report.document.clone();
    components::resolve(&mut resolved).unwrap();
    let example = resolved
        .pages
        .iter()
        .find(|page| page.name.contains("Example"))
        .expect("Example page");
    fn walk<'a>(
        doc: &'a futureox_design_kernel::scene::Document,
        ids: &[String],
        out: &mut Vec<&'a futureox_design_kernel::scene::Node>,
    ) {
        for id in ids {
            if let Some(node) = doc.nodes.get(id) {
                out.push(node);
                walk(doc, &node.children, out);
            }
        }
    }
    let mut nodes = Vec::new();
    walk(&resolved, &example.children, &mut nodes);
    let overridden: Vec<_> = nodes
        .iter()
        .filter(|node| {
            node.fills.iter().any(|paint| {
                paint.kind == "image"
                    && paint
                        .image
                        .as_deref()
                        .is_some_and(|uri| uri.starts_with("data:image/png;base64,"))
            }) && node.fills.iter().any(|paint| paint.kind == "solid")
        })
        .collect();
    assert!(
        !overridden.is_empty(),
        "expected resolved card image overrides layered over the solid fill"
    );
    for node in overridden {
        let kinds: Vec<_> = node.fills.iter().map(|paint| paint.kind.as_str()).collect();
        assert_eq!(
            kinds.last(),
            Some(&"image"),
            "image override must paint above the shape fill on `{}`: {kinds:?}",
            node.name
        );
        assert!(
            kinds[..kinds.len() - 1].contains(&"solid"),
            "shape fill must remain below the override image on `{}`: {kinds:?}",
            node.name
        );
    }
}

fn legacy_v136_archive(document: Value, layers: Vec<Value>) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    for (name, value) in [
        (
            "meta.json",
            json!({
                "app": "com.bohemiancoding.sketch3",
                "version": 136,
                "appVersion": "74.1"
            }),
        ),
        ("document.json", document),
        (
            "pages/page.json",
            json!({"_class": "page", "do_objectID": "page", "name": "Page", "layers": layers}),
        ),
    ] {
        zip.start_file(name, options).unwrap();
        zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn solid_sketch_color(red: f64, green: f64, blue: f64) -> Value {
    json!({"_class": "color", "red": red, "green": green, "blue": blue, "alpha": 1.0})
}

fn enabled_fill(color: Value) -> Value {
    json!({"_class": "fill", "isEnabled": true, "fillType": 0, "color": color})
}

fn text_encoded_attributes(
    size: f64,
    color: Value,
    alignment: i64,
    line_height: f64,
) -> Value {
    json!({
        "MSAttributedStringFontAttribute": {
            "_class": "fontDescriptor",
            "attributes": {"name": "default", "size": size}
        },
        "MSAttributedStringColorAttribute": color,
        "paragraphStyle": {
            "_class": "paragraphStyle",
            "alignment": alignment,
            "minimumLineHeight": line_height,
            "maximumLineHeight": line_height,
            "paragraphSpacing": 0,
            "firstLineHeadIndent": 0
        },
        "kerning": 0
    })
}

fn shared_text_style(id: &str, attributes: Value) -> Value {
    json!({
        "_class": "sharedStyle",
        "do_objectID": id,
        "name": id,
        "value": {
            "_class": "style",
            "textStyle": {
                "_class": "textStyle",
                "verticalAlignment": 0,
                "encodedAttributes": attributes
            }
        }
    })
}

#[test]
fn legacy_v136_instance_style_overrides_replace_master_local_style_receipts() {
    let old_attrs = text_encoded_attributes(12.0, solid_sketch_color(0.0, 0.0, 0.0), 2, 16.0);
    let local_attrs = text_encoded_attributes(12.0, solid_sketch_color(1.0, 1.0, 1.0), 2, 16.0);
    let new_attrs = text_encoded_attributes(16.0, solid_sketch_color(1.0, 0.0, 0.0), 1, 24.0);
    let document = document_with(vec![
        (
            "layerStyles",
            json!({
                "_class": "sharedStyleContainer",
                "objects": [
                    {
                        "_class": "sharedStyle",
                        "do_objectID": "STYLE-OLD",
                        "name": "Old",
                        "value": {"_class": "style", "fills": [
                            enabled_fill(solid_sketch_color(1.0, 0.0, 0.0))
                        ]}
                    },
                    {
                        "_class": "sharedStyle",
                        "do_objectID": "STYLE-NEW",
                        "name": "New",
                        "value": {"_class": "style", "fills": [
                            enabled_fill(solid_sketch_color(0.0, 1.0, 0.0))
                        ]}
                    }
                ]
            }),
        ),
        (
            "layerTextStyles",
            json!({
                "_class": "sharedTextStyleContainer",
                "objects": [
                    shared_text_style("TEXT-OLD", old_attrs),
                    shared_text_style("TEXT-NEW", new_attrs)
                ]
            }),
        ),
    ]);
    let mut shape = layer("SHAPE", "rectangle");
    shape["sharedStyleID"] = json!("STYLE-OLD");
    shape["style"] = json!({
        "_class": "style",
        "fills": [enabled_fill(solid_sketch_color(0.0, 0.0, 1.0))]
    });
    let mut label = layer("LABEL", "text");
    label["frame"] = json!({"_class": "rect", "x": 0, "y": 16, "width": 120, "height": 24});
    label["sharedStyleID"] = json!("TEXT-OLD");
    label["style"] = json!({
        "_class": "style",
        "textStyle": {"_class": "textStyle", "verticalAlignment": 0, "encodedAttributes": local_attrs}
    });
    label["attributedString"] = json!({
        "_class": "attributedString",
        "string": "Hi",
        "attributes": [{
            "_class": "stringAttribute",
            "location": 0,
            "length": 2,
            "attributes": local_attrs
        }]
    });
    let mut master = layer("MASTER", "symbolMaster");
    master["symbolID"] = json!("SYMBOL-1");
    master["frame"] = json!({"_class": "rect", "x": 100, "y": 0, "width": 120, "height": 40});
    master["layers"] = json!([shape, label]);
    let mut instance = layer("INSTANCE", "symbolInstance");
    instance["symbolID"] = json!("SYMBOL-1");
    instance["frame"] = json!({"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 40});
    instance["overrideValues"] = json!([
        {"_class": "overrideValue", "overrideName": "SHAPE_layerStyle", "value": "STYLE-NEW"},
        {"_class": "overrideValue", "overrideName": "LABEL_textStyle", "value": "TEXT-NEW"}
    ]);

    let authored = interop::import_sketch_report(&legacy_v136_archive(
        document,
        vec![master, instance],
    ))
    .unwrap()
    .document;
    assert!(authored.nodes["SHAPE"].sketch_layer_style_overridden);
    assert!(authored.nodes["LABEL"].sketch_text_style_overridden);
    assert_eq!(
        authored.nodes["INSTANCE"]
            .instance
            .as_ref()
            .unwrap()
            .overrides["SHAPE"]["styleRefs"]["fills"],
        "STYLE-NEW"
    );
    assert_eq!(
        authored.nodes["INSTANCE"]
            .instance
            .as_ref()
            .unwrap()
            .overrides["LABEL"]["styleRefs"]["textStyle"],
        "TEXT-NEW"
    );

    let check = |document: &futureox_design_kernel::scene::Document| {
        let shape = document
            .nodes
            .values()
            .find(|node| {
                node.instance_origin
                    .as_ref()
                    .is_some_and(|origin| origin.owner == "INSTANCE" && origin.source == "SHAPE")
            })
            .expect("resolved shape");
        assert_eq!(shape.fills[0].color.to_ascii_lowercase(), "#00ff00");
        let mut engine = futureox_design_kernel::Engine::new();
        engine
            .load_font(include_bytes!("fixtures/sketch-fonts/font-0.ttf"))
            .unwrap();
        engine
            .load_document(&serde_json::to_string(document).unwrap())
            .unwrap();
        let rgba = engine
            .render(
                &engine
                    .parse_options(json!({
                        "pageId": document.pages[0].id,
                        "width": 16,
                        "height": 16,
                        "view": {"x": 0, "y": 0, "zoom": 1},
                        "transparent": true
                    }))
                    .unwrap(),
            )
            .unwrap();
        let index = (8 * 16 + 8) * 4;
        assert_eq!(&rgba[index..index + 4], &[0, 255, 0, 255]);
        let label = document
            .nodes
            .values()
            .find(|node| {
                node.instance_origin
                    .as_ref()
                    .is_some_and(|origin| origin.owner == "INSTANCE" && origin.source == "LABEL")
            })
            .expect("resolved label");
        assert!((label.font_size - 16.0).abs() < 1e-6);
        assert_eq!(label.fills[0].color.to_ascii_lowercase(), "#ff0000");
        let style = label.text_style.as_ref().expect("resolved text style");
        assert_eq!(style.align, "end");
        assert_eq!(style.line_height_pixels, Some(24.0));
        let run = &label.text_runs[0];
        assert_eq!(run.color.as_deref(), Some("#ff0000"));
        assert_eq!(run.font_size, Some(16.0));
        assert_eq!(run.paragraph, None);
    };

    let mut resolved = authored.clone();
    components::resolve(&mut resolved).unwrap();
    check(&resolved);

    let exported = interop::export_sketch(&authored).unwrap();
    let mut reopened = interop::import_sketch_report(&exported).unwrap().document;
    components::resolve(&mut reopened).unwrap();
    check(&reopened);
}

#[test]
fn instance_override_sketch_layer_style_overridden_requires_schema_26_and_preserves_local_fills() {
    let bytes = archive(
        document_with(vec![(
            "layerStyles",
            json!({"_class": "sharedStyleContainer", "objects": [paint_style("STYLE-1")]}),
        )]),
        styled_symbol("STYLE-1", json!("STYLE-1")),
    );
    let mut authored = interop::import_sketch_report(&bytes).unwrap().document;
    {
        let map = authored
            .nodes
            .get_mut("INSTANCE")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides
            .get_mut("SHAPE")
            .unwrap();
        map.insert(
            "fills".into(),
            json!([{"kind": "solid", "color": "#00cc66", "opacity": 1.0, "visible": true, "blend": "normal", "angle": 0.0, "stops": []}]),
        );
        map.insert("sketchLayerStyleOverridden".into(), json!(true));
    }
    let mut old_schema = authored.clone();
    old_schema.schema_version = 25;
    assert!(
        old_schema.validate().is_err(),
        "sketchLayerStyleOverridden: true in instance overrides must require schema 26"
    );

    if authored.schema_version < 26 {
        authored.schema_version = 26;
    }
    authored
        .validate()
        .expect("schema 26 instance override with sketchLayerStyleOverridden must validate");
    let mut resolved = authored.clone();
    components::resolve(&mut resolved).unwrap();
    let shape = resolved_shape(&resolved);
    assert!(shape.sketch_layer_style_overridden);
    assert_eq!(shape.style_refs.get("fills").map(String::as_str), Some("STYLE-1"));
    assert_eq!(shape.fills[0].color.to_ascii_lowercase(), "#00cc66");
    assert_eq!(pixel(&resolved), [0, 204, 102, 255]);
}
