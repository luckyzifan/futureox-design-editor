//! Format semantics checked independently of the importer's private Kiwi writer.
use futureox_design_kernel::font::{Fonts, TextParagraph, TextRun};
use futureox_design_kernel::scene::Node;
use futureox_design_kernel::{
    Engine, RenderOptions, View, fidelity::RasterProfile, fig, scene::Document,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
fn tree(layer: Value) -> Value {
    let mut node = json!({"guid":{"sessionID":1,"localID":3},"type":"RECTANGLE","name":"Subject",
        "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},"size":{"x":40,"y":24},
        "fillPaints":[{"type":"SOLID","color":{"r":1,"g":0,"b":0,"a":1}}]});
    node.as_object_mut()
        .unwrap()
        .extend(layer.as_object().unwrap().clone());
    json!({"nodeChanges":[{"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT","documentColorProfile":"SRGB"},
        {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},node]})
}
fn import(layer: Value) -> Document {
    let doc = fig::document_from_canvas(&tree(layer), BTreeMap::new(), vec![]).unwrap();
    doc.validate().unwrap();
    doc
}

#[test]
fn internal_fig_canvas_keeps_its_master_without_hiding_a_namesake() {
    let id = |n| json!({"sessionID":1,"localID":n});
    let mut source = tree(json!({"type":"INSTANCE","symbolData":{"symbolID":id(5)}}));
    source["nodeChanges"][1]["name"] = json!("Internal Only Canvas");
    source["nodeChanges"].as_array_mut().unwrap().extend([
        json!({"type":"CANVAS","name":"Internal Only Canvas","guid":id(4),
            "parentIndex":{"guid":id(1),"position":"b"},"internalOnly":true,"visible":false}),
        json!({"type":"SYMBOL","name":"Master","guid":id(5),"size":{"x":40,"y":24},
            "parentIndex":{"guid":id(4),"position":"a"}}),
    ]);
    let doc = fig::document_from_canvas(&source, BTreeMap::new(), vec![]).unwrap();
    let bytes = fig::export_fig(&doc).unwrap();
    let (tree, _, _) = fig::read_fig(&bytes).unwrap();
    let rows = tree["nodeChanges"].as_array().unwrap();
    let row = |n| rows.iter().find(|row| row["guid"] == id(n)).unwrap();
    assert_eq!(row(4)["internalOnly"], true);
    assert_eq!(row(4)["visible"], false);
    assert!(row(2).get("internalOnly").is_none());
    assert_eq!(row(5)["parentIndex"]["guid"], id(4));
    assert_eq!(row(3)["symbolData"]["symbolID"], id(5));
    let reopened = fig::import_fig_native(&bytes).unwrap();
    assert_eq!(reopened.pages.len(), 2);
    assert_eq!(
        reopened.design_system.as_ref().unwrap().sketch_containers["figDocument"]["internalPages"],
        json!(["fig-1-4"])
    );
}

#[test]
fn exported_fig_uses_a_node_changes_snapshot_and_retains_layer_guids() {
    let doc = import(json!({}));
    let archive = fig::export_fig(&doc).unwrap();
    let files = futureox_design_kernel::interop::read_zip_public(&archive).unwrap();
    let canvas = &files["canvas.fig"];
    let schema_len = u32::from_le_bytes(canvas[12..16].try_into().unwrap()) as usize;
    let mut body = miniz_oxide::inflate::decompress_to_vec(&canvas[20 + schema_len..]).unwrap();
    // The file uses message type #1 = NODE_CHANGES, session #2 = 0,
    // ack #3 = 0. Check the wire independently of the embedded schema.
    assert_eq!(&body[..6], &[1, 1, 2, 0, 3, 0]);
    let tree = fig::decode_canvas(canvas).unwrap();
    assert_eq!(tree["type"], "NODE_CHANGES");
    assert_eq!(tree["sessionID"], 0);
    let layer = tree["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["type"] == "RECTANGLE")
        .unwrap();
    assert_eq!(layer["guid"], json!({"sessionID":1,"localID":3}));
    assert_eq!(
        fig::import_fig_native(&archive).unwrap().nodes["fig-1-3"].name,
        "Subject"
    );

    // A previous local export with the same schema and JOIN_START header
    // must still decode without changing a single layer.
    body[..4].copy_from_slice(&[1, 0, 2, 1]);
    let packed = miniz_oxide::deflate::compress_to_vec(&body, 6);
    let mut old = canvas[..16 + schema_len].to_vec();
    old.extend_from_slice(&(packed.len() as u32).to_le_bytes());
    old.extend_from_slice(&packed);
    let legacy = fig::decode_canvas(&old).unwrap();
    assert_eq!(legacy["type"], "JOIN_START");
    assert_eq!(legacy["nodeChanges"], tree["nodeChanges"]);
}

#[test]
fn a_singular_outline_mask_in_a_zero_extent_group_retains_empty_coverage() {
    let id = |local_id| json!({"sessionID":1,"localID":local_id});
    let parent = |local_id, position| json!({"guid":id(local_id),"position":position});
    for empty in [false, true] {
        let mut input = tree(json!({"type":"FRAME","size":{"x":120,"y":80},"fillPaints":[]}));
        input["nodeChanges"].as_array_mut().unwrap().extend([
            json!({"guid":id(4),"type":"FRAME","resizeToFit":true,"size":{"x":if empty {0} else {120},"y":if empty {0} else {80}},
                "parentIndex":parent(3,"a"),"fillPaints":[]}),
            json!({"guid":id(5),"type":"FRAME","resizeToFit":true,"size":{"x":0.5,"y":1},"mask":true,"maskType":"OUTLINE",
                "parentIndex":parent(4,"a"),"fillPaints":[],
                "transform":{"m00":0,"m01":0,"m02":0,"m10":0,"m11":0,"m12":0}}),
            json!({"guid":id(6),"type":"RECTANGLE","size":{"x":0.5,"y":1},"parentIndex":parent(5,"a"),
                "fillPaints":[{"type":"SOLID","color":{"r":1,"g":1,"b":1,"a":1}}]}),
            json!({"guid":id(7),"type":"RECTANGLE","size":{"x":120,"y":80},"parentIndex":parent(4,"b"),
                "fillPaints":[{"type":"SOLID","color":{"r":1,"g":0,"b":0,"a":1}}]}),
        ]);
        let document = fig::document_from_canvas(&input, BTreeMap::new(), vec![]).unwrap();
        let mask = &document.nodes["fig-1-5"];
        assert_eq!(
            mask.mask_type.as_deref(),
            Some(if empty { "alpha" } else { "outline" })
        );
        assert_eq!(mask.opacity, if empty { 0. } else { 1. });
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(&document).unwrap())
            .unwrap();
        let options = serde_json::from_value(
            json!({"pageId":document.pages[0].id,"width":120,"height":80,
            "view":{"x":0,"y":0,"zoom":1},"transparent":true}),
        )
        .unwrap();
        let pixels = engine.render(&options).unwrap();
        assert_eq!(
            pixels.chunks_exact(4).filter(|pixel| pixel[3] != 0).count(),
            if empty { 0 } else { 4800 }
        );
    }
}

#[test]
fn fig_export_keeps_only_representable_whole_layer_opentype_toggles() {
    let mut doc = import(json!({"type":"TEXT","fontSize":16,"textData":{"characters":"office"}}));
    let style = doc
        .nodes
        .get_mut("fig-1-3")
        .unwrap()
        .text_style
        .as_mut()
        .unwrap();
    style.features = [
        "pcap",
        "+kern",
        "ss20=1",
        "cv99",
        "liga=0",
        "-cv01",
        "pcap",
        // Unknown, numeric, conflicting, ranged and case-sensitive tags
        // must not acquire a new ordinal or become boolean switches.
        "zzzz",
        "aalt=2",
        "calt",
        "-calt",
        "clig",
        "clig[0:2]=0",
        "DLIG",
    ]
    .map(String::from)
    .to_vec();
    let bytes = fig::export_fig(&doc).unwrap();
    let (raw, _, _) = fig::read_fig(&bytes).unwrap();
    let layer = raw["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["type"] == "TEXT")
        .unwrap();
    assert_eq!(
        layer["toggledOnOTFeatures"],
        json!(["PCAP", "KERN", "SS20", "CV99"])
    );
    assert_eq!(layer["toggledOffOTFeatures"], json!(["LIGA", "CV01"]));
    let reopened = fig::import_fig_native(&bytes).unwrap();
    assert_eq!(
        reopened.nodes["fig-1-3"]
            .text_style
            .as_ref()
            .unwrap()
            .features,
        ["pcap", "kern", "ss20", "cv99", "-liga", "-cv01"]
    );

    doc.nodes
        .get_mut("fig-1-3")
        .unwrap()
        .text_style
        .as_mut()
        .unwrap()
        .features = vec!["-liga".into()];
    let (raw, _, _) = fig::read_fig(&fig::export_fig(&doc).unwrap()).unwrap();
    let layer = raw["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["type"] == "TEXT")
        .unwrap();
    assert!(layer.get("toggledOnOTFeatures").is_none());
    assert_eq!(layer["toggledOffOTFeatures"], json!(["LIGA"]));
}

#[test]
fn fig_export_keeps_overflow_pixels_when_frame_clipping_is_disabled() {
    let mut input = tree(json!({"type": "FRAME", "frameMaskDisabled": true, "fillPaints": []}));
    input["nodeChanges"].as_array_mut().unwrap().push(json!({
        "guid": {"sessionID": 1, "localID": 4}, "type": "RECTANGLE",
        "parentIndex": {"guid": {"sessionID": 1, "localID": 3}, "position": "a"},
        "size": {"x": 20, "y": 20}, "transform": {"m00": 1, "m01": 0, "m02": 30, "m10": 0, "m11": 1, "m12": 0},
        "fillPaints": [{"type": "SOLID", "color": {"r": 1, "g": 0, "b": 0, "a": 1}}]
    }));
    let mut doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![]).unwrap();
    for (clip, alpha) in [(false, 255), (true, 0)] {
        doc.nodes.get_mut("fig-1-3").unwrap().clip = clip;
        let bytes = fig::export_fig(&doc).unwrap();
        let reopened = fig::import_fig_native(&bytes).unwrap();
        for document in [&doc, &reopened] {
            let mut engine = Engine::new();
            engine
                .load_document(&serde_json::to_string(document).unwrap())
                .unwrap();
            let options =
                serde_json::from_value(json!({"pageId": document.pages[0].id, "width": 64,
                "height": 32, "view": {"x": 0, "y": 0, "zoom": 1}, "transparent": true}))
                .unwrap();
            let pixels = engine.render(&options).unwrap();
            assert_eq!(pixels[(10 * 64 + 35) * 4 + 3], 255, "inside frame");
            assert_eq!(
                pixels[(10 * 64 + 45) * 4 + 3],
                alpha,
                "outside frame with clip={clip}"
            );
        }
        let (raw, _, _) = fig::read_fig(&bytes).unwrap();
        let frame = raw["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["name"] == "Subject")
            .unwrap();
        assert_eq!(frame["frameMaskDisabled"], !clip);
    }
}

#[test]
fn desktop_fig_scrolling_frames_and_fixed_child_survive_edit_export_and_reopen() {
    let original = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping.fig"
    );
    let mut doc = fig::import_fig_native(original).unwrap();
    let expected: Vec<_> = doc
        .nodes
        .values()
        .filter_map(|n| n.prototype_overflow.map(|mode| (n.id.clone(), mode)))
        .collect();
    assert_eq!(expected.len(), 3);
    for pinned in [true, false] {
        let child = doc.nodes.get_mut("fig-2-5").unwrap();
        if pinned {
            assert_eq!(
                child.fixed_to_viewport,
                Some(true),
                "fixed child from desktop Figma"
            );
        } else {
            child.fixed_to_viewport = None;
        }
        let bytes = fig::export_fig(&doc).unwrap();
        let reopened = fig::import_fig_native(&bytes).unwrap();
        assert_eq!(
            reopened.nodes["fig-2-5"].fixed_to_viewport,
            pinned.then_some(true)
        );
        for (id, mode) in &expected {
            assert_eq!(reopened.nodes[id].prototype_overflow, Some(*mode));
        }
    }
    // Older local copies used these names in their embedded Kiwi schema.
    let old = import(
        json!({"type": "FRAME", "clipsContent": false, "scrollDirection": "BOTH_DIRECTIONS",
        "scrollBehavior": "FIXED_WHEN_SCROLLING"}),
    );
    let frame = &old.nodes["fig-1-3"];
    assert!(!frame.clip);
    assert_eq!(
        frame.prototype_overflow,
        Some(futureox_design_kernel::prototype::Overflow::Both)
    );
    assert_eq!(frame.fixed_to_viewport, Some(true));
}

#[test]
fn fig_component_names_survive_native_export_of_a_real_design_file() {
    let input = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/structure.fig"
    );
    let mut doc = fig::import_fig_native(input).unwrap();
    let mut edited = Vec::new();
    for node in doc.nodes.values_mut() {
        if let Some(instance) = &mut node.instance {
            for (path, fields) in &mut instance.overrides {
                let name = format!("Renamed {}", edited.len());
                fields.insert("name".into(), json!(name));
                edited.push((node.id.clone(), path.clone(), name));
            }
        }
    }
    assert!(edited.iter().any(|(_, path, _)| path == "$root"));
    assert!(edited.iter().any(|(_, path, _)| path != "$root"));
    let bytes = fig::export_fig(&doc).unwrap();
    let reopened = fig::import_fig_native(&bytes).unwrap();
    assert_eq!(reopened.pages.len(), doc.pages.len());
    assert_eq!(reopened.nodes.len(), doc.nodes.len());
    for (id, path, name) in edited {
        assert_eq!(
            reopened.nodes[&id].instance.as_ref().unwrap().overrides[&path]["name"],
            name
        );
    }
}

#[test]
fn fig_tiled_image_exports_keep_the_image_and_editable_pattern_geometry() {
    use futureox_design_kernel::pattern_fill::{GRID, STAGGER_HORIZONTAL, STAGGER_VERTICAL};
    let input = include_bytes!("../../../../testing/fixtures/design/fig-interop-v106.fig");
    let mut doc = fig::import_fig_native(input).unwrap();
    let id = doc
        .nodes
        .values()
        .find(|n| n.fills.iter().any(|p| p.tile.is_some()))
        .unwrap()
        .id
        .clone();
    let index = doc.nodes[&id]
        .fills
        .iter()
        .position(|p| p.tile.is_some())
        .unwrap();
    let original = doc.nodes[&id].fills[index].tile.clone().unwrap();
    for mode in [GRID, STAGGER_HORIZONTAL, STAGGER_VERTICAL] {
        let mut expected = original.clone();
        expected.mode = mode.into();
        if mode != GRID {
            expected.scale = 1.5;
            expected.rotation = -30.;
            expected.spacing = [2., 7.];
            expected.alignment = ["center".into(), "end".into()];
        }
        doc.nodes.get_mut(&id).unwrap().fills[index].tile = Some(expected.clone());
        let bytes = fig::export_fig(&doc).unwrap();
        let reopened = fig::import_fig_native(&bytes).unwrap();
        assert_eq!(reopened.pages.len(), doc.pages.len());
        assert_eq!(reopened.nodes.len(), doc.nodes.len());
        assert_eq!(
            reopened.nodes[&id].fills[index].tile.as_ref(),
            Some(&expected)
        );
        assert_eq!(
            reopened.nodes[&id].fills[index].image,
            doc.nodes[&id].fills[index].image
        );
    }
    doc.nodes.get_mut(&id).unwrap().fills[index]
        .tile
        .as_mut()
        .unwrap()
        .offset = [5., 0.];
    assert!(
        fig::export_fig(&doc)
            .unwrap_err()
            .to_string()
            .contains("tile")
    );
}

#[test]
fn public_fig_corpus_keeps_pages_editable_layers_and_frame_clipping_after_export() {
    let fixtures =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../testing/fixtures");
    let public = fixtures.join("fig-tools-public-20261106/fig2sketch/tests/data");
    let design = fixtures.join("design");
    let cases = [
        (&design, "fig-interop-v106.fig", 12),
        (&design, "figma-materials-native-2026-10-08.fig", 381),
        (&public, "corners.fig", 10),
        (&public, "noise_and_grain.fig", 3),
        (&public, "prototyping.fig", 63),
        (&public, "prototyping_components.fig", 7),
        (&public, "prototyping_swaps_and_instances.fig", 20),
        (&public, "sections.fig", 18),
        (&public, "stacks_wrap.fig", 54),
        (&public, "structure.fig", 23),
        (&public, "vector.fig", 9),
    ];
    for (directory, file, node_count) in cases {
        let bytes = std::fs::read(directory.join(file)).unwrap();
        let mut doc = fig::import_fig_native(&bytes).unwrap();
        assert_eq!(doc.nodes.len(), node_count, "{file}");
        doc.name = format!("Edited {file}");
        let bytes = fig::export_fig(&doc).unwrap_or_else(|e| panic!("{file}: {e}"));
        let reopened = fig::import_fig_native(&bytes).unwrap();
        assert_eq!(reopened.name, doc.name);
        assert_eq!(reopened.nodes.len(), node_count, "{file}");
        assert!(
            reopened
                .pages
                .iter()
                .map(|p| &p.name)
                .eq(doc.pages.iter().map(|p| &p.name)),
            "{file}"
        );
        for frame in doc.nodes.values().filter(|n| n.kind == "frame") {
            assert_eq!(
                reopened.nodes[&frame.id].clip, frame.clip,
                "{file}: {}",
                frame.name
            );
        }
    }
    let missing_image = std::fs::read(public.join("broken_images.fig")).unwrap();
    assert!(
        fig::import_fig_native(&missing_image)
            .unwrap_err()
            .to_string()
            .contains("image resource missing")
    );
}

#[test]
fn sticky_scrolls_stays_executable_and_round_trips() {
    let doc = import(json!({"scrollBehavior": "STICKY_SCROLLS"}));
    let node = &doc.nodes["fig-1-3"];
    assert_eq!(node.sticky_scroll, Some(true));
    assert_eq!(node.fixed_to_viewport, None);
    assert_eq!(doc.schema_version, 39);
    let value = serde_json::to_value(&doc).unwrap();
    assert_eq!(
        value.pointer(
            "/designSystem/sketchContainers/nodeMetadata/fig-1-3/bindings/figScrollBehavior"
        ),
        Some(&json!("STICKY_SCROLLS"))
    );
    assert!(!node.bindings.contains_key("figScrollBehavior"));
    let bytes = fig::export_fig(&doc).unwrap();
    let reopened = fig::import_fig_native(&bytes).unwrap();
    let again = reopened
        .nodes
        .values()
        .find(|n| n.name == "Subject")
        .unwrap();
    assert_eq!(again.sticky_scroll, Some(true));
    assert_eq!(again.fixed_to_viewport, None);
}

#[test]
fn fig_scroll_behavior_survives_fd_round_trip_as_inert_receipt() {
    let input = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping.fig"
    );
    let doc = fig::import_fig_native(input).unwrap();
    let path = "/designSystem/sketchContainers/nodeMetadata/fig-2-5/bindings/figScrollBehavior";
    let value = serde_json::to_value(&doc).unwrap();
    assert_eq!(
        value.pointer(path),
        Some(&json!("FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"))
    );
    assert!(
        !doc.nodes["fig-2-5"]
            .bindings
            .contains_key("figScrollBehavior")
    );
    let encoded = futureox_design_kernel::binfmt::encode_authored_json(&value.to_string()).unwrap();
    let restored: Document = serde_json::from_str(
        &futureox_design_kernel::binfmt::decode_authored_json(&encoded).unwrap(),
    )
    .unwrap();
    restored.validate().unwrap();
    assert_eq!(
        serde_json::to_value(restored).unwrap().pointer(path),
        Some(&json!("FIXED_WHEN_CHILD_OF_SCROLLING_FRAME"))
    );
    let from_default = import(json!({"scrollBehavior":"SCROLLS"}));
    assert!(
        serde_json::to_value(from_default)
            .unwrap()
            .pointer(
                "/designSystem/sketchContainers/nodeMetadata/fig-1-3/bindings/figScrollBehavior"
            )
            .is_none()
    );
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

fn list_sample(line_type: &str, bullet: &str) -> Document {
    import(json!({
        "type":"TEXT", "fontSize":16,
        "fillPaints":[{"type":"SOLID","color":{"r":0,"g":0,"b":0,"a":1}}],
        "textListData":{"bulletType": bullet, "indentationLevel": 0, "lineNumber": 0},
        "textData":{"characters":"Alpha\nBeta","lines":[
            {"lineType": line_type, "indentationLevel": 0, "listStartOffset": 0, "isFirstLineOfList": true},
            {"lineType": line_type, "indentationLevel": 0, "listStartOffset": 0, "isFirstLineOfList": false},
        ]},
    }))
}

fn measure_list(
    node: &futureox_design_kernel::scene::Node,
    fonts: &futureox_design_kernel::font::Fonts,
) -> (f64, usize) {
    let layout = fonts.node_layout(node, None).unwrap();
    (layout.width, layout.glyphs.len())
}

/// Ordered, unordered, and checklist FIG lines use the list layout. The
/// hyperlink is kept; maxLines and hangingList are named degradations.
#[test]
fn fig_list_lines_keep_markers_indent_and_checked_state() {
    let mut fonts = futureox_design_kernel::font::Fonts::new();
    fonts
        .load(include_bytes!(
            "../../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
    let plain = list_sample("PLAIN", "NO_LIST");
    let ordered = list_sample("ORDERED_LIST", "ORDERED");
    let bullet = list_sample("UNORDERED_LIST", "UNORDERED");
    let check = list_sample("CHECKLIST", "UNORDERED");
    let plain_node = &plain.nodes["fig-1-3"];
    let ordered_node = &ordered.nodes["fig-1-3"];
    let bullet_node = &bullet.nodes["fig-1-3"];
    let check_node = &check.nodes["fig-1-3"];
    assert!(plain_node.text_style.as_ref().unwrap().list.is_empty());
    assert_eq!(ordered_node.text_style.as_ref().unwrap().list, "ordered");
    assert_eq!(bullet_node.text_style.as_ref().unwrap().list, "bullet");
    assert_eq!(check_node.text_style.as_ref().unwrap().list, "checklist");
    assert!(
        ordered.schema_version >= 33 && bullet.schema_version >= 33 && check.schema_version >= 33
    );
    let plain_layout = measure_list(plain_node, &fonts);
    let ordered_layout = measure_list(ordered_node, &fonts);
    let bullet_layout = measure_list(bullet_node, &fonts);
    let check_layout = measure_list(check_node, &fonts);
    eprintln!(
        "PLAIN {plain_layout:?} ORDERED {ordered_layout:?} BULLET {bullet_layout:?} CHECK {check_layout:?}"
    );
    assert_eq!(plain_layout.0, 42.912);
    assert!(
        (ordered_layout.0 - 64.240).abs() < 1e-6,
        "ordered width {}",
        ordered_layout.0
    );
    assert!(
        (bullet_layout.0 - 66.912).abs() < 1e-6,
        "bullet width {}",
        bullet_layout.0
    );
    assert!(check_layout.0 > plain_layout.0);
    assert_eq!(ordered_layout.1, plain_layout.1);
    assert_eq!(bullet_layout.1, 9);
    assert_eq!(check_layout.1, 9);
    assert!(
        untranslated(&ordered, "fig-1-3").is_empty(),
        "{}",
        untranslated(&ordered, "fig-1-3")
    );
    assert!(untranslated(&bullet, "fig-1-3").is_empty());
    let check_notes = untranslated(&check, "fig-1-3");
    assert!(!check_notes.contains("CHECKLIST"), "{check_notes}");
    let mut cleared = ordered_node.clone();
    cleared.text_style.as_mut().unwrap().list.clear();
    let cleared_layout = measure_list(&cleared, &fonts);
    assert!((cleared_layout.0 - plain_layout.0).abs() < 1e-6);
    let started = std::time::Instant::now();
    for _ in 0..20 {
        let _ = fonts.node_layout(plain_node, None).unwrap();
        let _ = fonts.node_layout(ordered_node, None).unwrap();
    }
    eprintln!("list layout 40 calls {} ms", started.elapsed().as_millis());

    let encoded = futureox_design_kernel::binfmt::encode(&ordered);
    let reopened = futureox_design_kernel::binfmt::decode(&encoded).unwrap();
    reopened.validate().unwrap();
    assert_eq!(
        reopened.nodes["fig-1-3"].text_style.as_ref().unwrap().list,
        "ordered"
    );
    let reopened_check =
        futureox_design_kernel::binfmt::decode(&futureox_design_kernel::binfmt::encode(&check))
            .unwrap();
    assert_eq!(
        reopened_check.nodes["fig-1-3"]
            .text_style
            .as_ref()
            .unwrap()
            .list,
        "checklist"
    );
    let mut editor = futureox_design_kernel::editing::DocumentEditor::new(ordered.clone()).unwrap();
    let mut edited = editor.document().clone();
    edited.nodes.get_mut("fig-1-3").unwrap().text = "Gamma\nBeta".into();
    let patch = futureox_design_kernel::editing::DocumentPatch::between(editor.document(), &edited)
        .unwrap();
    editor.apply(editor.revision(), patch).unwrap();
    editor.undo().unwrap();
    assert_eq!(editor.document().nodes["fig-1-3"].text, "Alpha\nBeta");
    assert_eq!(
        editor.document().nodes["fig-1-3"]
            .text_style
            .as_ref()
            .unwrap()
            .list,
        "ordered"
    );

    let link = import(json!({
        "type":"TEXT", "fontSize":16,
        "hyperlink":{"url":"https://example.com/spec"},
        "maxLines": 1,
        "hangingList": true,
        "textData":{"characters":"Spec"},
    }));
    let link_node = &link.nodes["fig-1-3"];
    assert_eq!(
        link_node.text_runs[0].link.as_deref(),
        Some("https://example.com/spec")
    );
    assert!(link_node.text_style.as_ref().unwrap().hanging_list);
    let link_notes = untranslated(&link, "fig-1-3");
    assert!(
        link_notes.contains("maxLines=1") && !link_notes.contains("hangingList"),
        "{link_notes}"
    );
    assert!(
        serde_json::to_string(link_node)
            .unwrap()
            .contains("https://example.com/spec")
    );
    let reopened_link =
        futureox_design_kernel::binfmt::decode(&futureox_design_kernel::binfmt::encode(&link))
            .unwrap();
    assert_eq!(
        reopened_link.nodes["fig-1-3"].text_runs[0].link.as_deref(),
        Some("https://example.com/spec")
    );
    assert!(
        reopened_link.nodes["fig-1-3"]
            .text_style
            .as_ref()
            .unwrap()
            .hanging_list
    );
    if let Ok(path) = std::env::var("FUTUREOX_WRITE_LIST_FD") {
        std::fs::write(path, futureox_design_kernel::binfmt::encode(&ordered)).unwrap();
    }
}

#[test]
fn fig_text_list_data_and_mixed_levels_follow_the_line_records() {
    let only_data = import(json!({
        "type":"TEXT", "fontSize":16,
        "textListData":{"bulletType":"UNORDERED","indentationLevel":1,"lineNumber":0},
        "textData":{"characters":"Alpha\nBeta"},
    }));
    let style = only_data.nodes["fig-1-3"].text_style.as_ref().unwrap();
    assert_eq!(style.list, "bullet");
    assert_eq!(style.list_level, Some(1));
    let mixed = import(json!({
        "type":"TEXT", "fontSize":16,
        "textData":{"characters":"Alpha\nBeta","lines":[
            {"lineType":"ORDERED_LIST","indentationLevel":0},
            {"lineType":"ORDERED_LIST","indentationLevel":1,"listStartOffset":3},
        ]},
    }));
    let node = &mixed.nodes["fig-1-3"];
    assert!(node.text_style.as_ref().unwrap().list.is_empty());
    assert_eq!(node.text_runs.len(), 2);
    assert_eq!(
        node.text_runs[0].paragraph.as_ref().unwrap().list,
        "ordered"
    );
    assert!(
        node.text_runs[0]
            .paragraph
            .as_ref()
            .unwrap()
            .list_level
            .is_none()
    );
    assert_eq!(
        node.text_runs[1].paragraph.as_ref().unwrap().list,
        "ordered"
    );
    assert_eq!(
        node.text_runs[1].paragraph.as_ref().unwrap().list_level,
        Some(1)
    );
    assert_eq!(
        node.text_runs[1]
            .paragraph
            .as_ref()
            .unwrap()
            .list_start_offset,
        Some(3)
    );
    assert!(
        !untranslated(&mixed, "fig-1-3").contains("listStartOffset=3"),
        "{}",
        untranslated(&mixed, "fig-1-3")
    );
    mixed.validate().unwrap();
}

#[test]
fn fig_instance_list_override_is_executable_and_keeps_checklist_checked() {
    let input = json!({"nodeChanges":[
        {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT"},
        {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
        {"guid":{"sessionID":1,"localID":3},"type":"SYMBOL","name":"Chip","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},"size":{"x":160,"y":48}},
        {"guid":{"sessionID":1,"localID":4},"type":"TEXT","name":"Label","parentIndex":{"guid":{"sessionID":1,"localID":3},"position":"a"},
            "size":{"x":120,"y":40},"fontSize":16,"textData":{"characters":"No"}},
        {"guid":{"sessionID":1,"localID":5},"type":"INSTANCE","name":"Use","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"b"},
            "symbolData":{"symbolID":{"sessionID":1,"localID":3},"symbolOverrides":[
                {"guidPath":{"guids":[{"sessionID":1,"localID":4}]},"textData":{"characters":"Alpha\nBeta","lines":[
                    {"lineType":"ORDERED_LIST","indentationLevel":0},
                    {"lineType":"CHECKLIST","indentationLevel":0,"isLineChecked":true}
                ]}}
            ]}}
    ]});
    let doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![]).unwrap();
    doc.validate().unwrap();
    assert!(doc.schema_version >= 33, "schema {}", doc.schema_version);
    let fields = &doc.nodes["fig-1-5"].instance.as_ref().unwrap().overrides["fig-1-4"];
    assert!(
        fields
            .get("textStyle")
            .and_then(|style| style.get("list"))
            .is_none(),
        "mixed lines are not one layer list: {fields:?}"
    );
    assert!(
        fields.get("textRuns").is_some(),
        "list runs missing: {fields:?}"
    );
    assert_eq!(fields["textRuns"][0]["paragraph"]["list"], "ordered");
    assert_eq!(fields["textRuns"][1]["paragraph"]["list"], "checklist");
    assert_eq!(fields["textRuns"][1]["paragraph"]["checklistChecked"], true);
    let notes =
        doc.design_system.as_ref().unwrap().sketch_containers["figDocument"]["notes"].to_string();
    assert!(!notes.contains("CHECKLIST"), "{notes}");
    assert!(!notes.contains("textData.lines"), "{notes}");
}

#[test]
fn fig_unrendered_noise_remains_readable_and_does_not_reject_the_archive() {
    let input = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/noise_and_grain.fig"
    );
    let report = futureox_design_kernel::interop::import_fig_report(input).unwrap();
    assert_eq!(report.backend, "rust-native-fig");
    report.document.validate().unwrap();
    let noisy_effect = report
        .document
        .nodes
        .values()
        .flat_map(|node| node.effects.iter())
        .find(|effect| effect.kind == "noise")
        .expect("native NOISE effect imported onto node.effects");
    let noise = noisy_effect
        .noise
        .as_ref()
        .expect("noise parameters populated");
    assert_eq!(noise.seed, Some(3426));
    assert!(
        !report
            .warnings
            .iter()
            .any(|warning| warning.contains("NOISE") && warning.contains("not rendered"))
    );
    assert!(
        report
            .document
            .nodes
            .values()
            .any(|node| node.effects.iter().any(|effect| effect.kind == "texture"))
    );
}

#[test]
fn actual_fig_vector_keeps_each_styled_region_and_the_stroke() {
    let input = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/vector.fig"
    );
    let report = futureox_design_kernel::interop::import_fig_report(input).unwrap();
    assert_eq!(
        report.backend, "rust-native-fig",
        "{:?}",
        report.native_error
    );
    let layer = &report.document.nodes["fig-0-5"];
    assert_eq!(layer.kind, "group");
    assert_eq!(layer.children.len(), 7, "six fills and one shared stroke");
    let regions = &layer.children[..6];
    for (index, id) in regions.iter().enumerate() {
        let region = &report.document.nodes[id];
        let geometry = region.vector_geometry.as_ref().unwrap();
        assert_eq!(
            geometry.fill_rule,
            if index == 0 { "evenodd" } else { "nonzero" }
        );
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
    assert!(
        stroke
            .vector_geometry
            .as_ref()
            .unwrap()
            .stroke
            .as_ref()
            .is_some_and(|path| !path.is_empty())
    );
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
        assert!(
            style.line_height_auto,
            "{id} has a measured 15 px Auto line box"
        );
        assert_eq!(style.line_box_baseline, "figma-font-metrics");
    }
}
#[test]
fn rectangle_is_renderable_and_native_fixture_passes_admission() {
    let doc = import(json!({}));
    let n = &doc.nodes["fig-1-3"];
    assert_eq!(n.kind, "rectangle");
    assert!(!n.paths().unwrap().0.commands.is_empty());
    let bytes =
        include_bytes!("../../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig");
    let doc = fig::import_fig_native(bytes).unwrap();
    doc.validate().unwrap();
    assert_eq!(doc.nodes.len(), 381);
    assert!(
        doc.nodes
            .values()
            .all(|n| !matches!(n.kind.as_str(), "rect" | "path"))
    );
}

#[test]
fn brush_definitions_and_baked_stroke_contours_use_separate_paints() {
    let commands = |left: f32, right: f32| {
        let mut bytes = Vec::new();
        for (op, x, y) in [
            (1, left, 2f32),
            (2, right, 2.),
            (2, right, 18.),
            (2, left, 18.),
        ] {
            bytes.push(op);
            bytes.extend(x.to_le_bytes());
            bytes.extend(y.to_le_bytes());
        }
        bytes.push(0);
        bytes
    };
    let outline = |index| json!([{"commandsBlob":index,"windingRule":"NONZERO","styleID":0}]);
    let mut input = tree(
        json!({"type":"VECTOR","fillGeometry":outline(0),"strokeBrushGuid":{"sessionID":1,"localID":5},
        "strokeGeometry":outline(1),"strokeWeight":9,"strokePaints":[{"type":"SOLID","color":{"r":0,"g":0,"b":1,"a":1}}]}),
    );
    input["nodeChanges"].as_array_mut().unwrap().extend([
        json!({"guid":{"sessionID":1,"localID":4},"type":"CANVAS","internalOnly":true,
            "parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"b"}}),
        json!({"guid":{"sessionID":1,"localID":5},"type":"BRUSH","brushType":"STRETCH","fillGeometry":outline(0),
            "parentIndex":{"guid":{"sessionID":1,"localID":4},"position":"a"}}),
    ]);
    let doc = fig::document_from_canvas(
        &input,
        BTreeMap::new(),
        vec![commands(2., 20.), commands(12., 32.)],
    )
    .unwrap();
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
    assert_eq!(
        doc.nodes["fig-1-5"]
            .vector_geometry
            .as_ref()
            .unwrap()
            .fill
            .len(),
        5
    );
}
#[test]
fn disabled_paint_blend_and_stop_alpha_are_authored_data() {
    let doc = import(
        json!({"blendMode":"PASS_THROUGH","fillPaints":[{"type":"GRADIENT_LINEAR","visible":false,"blendMode":"LINEAR_BURN","opacity":0.4,
        "stops":[{"position":0,"color":{"r":0.125,"g":0.25,"b":0.5,"a":0.125}},{"position":1,"color":{"r":1,"g":1,"b":1,"a":0.75}}]}]}),
    );
    let n = &doc.nodes["fig-1-3"];
    assert_eq!(n.blend, "pass-through");
    assert_eq!(n.fills.len(), 1);
    let p = &n.fills[0];
    assert!(!p.visible);
    assert_eq!(p.blend, "linear-burn");
    assert_eq!(p.opacity, 0.4);
    assert_eq!(p.stops[0].color, "color(srgb 0.125 0.25 0.5 / 0.125)");
}
#[test]
fn image_v106_hash_and_blob_use_the_real_scale_modes() {
    use base64::Engine;
    let png=base64::engine::general_purpose::STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==").unwrap();
    for (mode, fit) in [
        ("STRETCH", "stretch"),
        ("FIT", "contain"),
        ("FILL", "cover"),
    ] {
        for image in [json!({"dataBlob":0}), json!({"hash":[10,255]})] {
            let doc = fig::document_from_canvas(
                &tree(json!({"fillPaints":[{"type":"IMAGE","image":image,"imageScaleMode":mode}]})),
                BTreeMap::from([("0aff".into(), png.clone())]),
                vec![png.clone()],
            )
            .unwrap();
            doc.validate().unwrap();
            let p = &doc.nodes["fig-1-3"].fills[0];
            assert!(p.image.is_some());
            assert_eq!(p.fit, fit);
        }
    }
}
#[test]
fn unsupported_active_semantics_never_return_silent_success() {
    for layer in [
        json!({"fillPaints":[{"type":"IMAGE","image":{"dataBlob":5}}]}),
        json!({"effects":[{"type":"FUTURE_EFFECT"}]}),
        json!({"blendMode":"FUTURE_BLEND"}),
        json!({"mask":true,"maskType":"FUTURE_MASK"}),
        json!({"type":"BOOLEAN_OPERATION","booleanOperation":"FUTURE_OP"}),
        json!({"colorProfile":"DISPLAY_P3"}),
        json!({"fillPaints":[{"type":"GRADIENT_LINEAR","interpolationColorSpace":"FUTURE_SPACE"}]}),
    ] {
        assert!(
            fig::document_from_canvas(&tree(layer.clone()), BTreeMap::new(), vec![]).is_err(),
            "{layer}"
        );
    }
}
#[test]
fn zero_dimension_line_keeps_endpoints_and_zero_stroke() {
    let doc = import(
        json!({"type":"LINE","size":{"x":40,"y":0},"fillPaints":[],"strokeWeight":0,
        "strokePaints":[{"type":"SOLID","color":{"r":0,"g":0,"b":0,"a":1}}]}),
    );
    let n = &doc.nodes["fig-1-3"];
    assert_eq!(n.kind, "vector");
    assert_eq!(n.network.as_ref().unwrap().vertices[1].y, 0.);
    assert_eq!(n.strokes[0].width, 0.);
}

#[test]
fn component_properties_target_real_layers_and_execute_assigned_literals() {
    let mut input = tree(json!({"type":"SYMBOL","componentPropDefs":[
        {"id":{"sessionID":9,"localID":1},"name":"Shown","type":"BOOL","initialValue":{"boolValue":true}},
        {"id":{"sessionID":9,"localID":2},"name":"Label","type":"TEXT","initialValue":{"textValue":{"characters":"Default"}}}]}));
    let changes = input["nodeChanges"].as_array_mut().unwrap();
    changes.push(json!({"guid":{"sessionID":1,"localID":4},"type":"TEXT","parentIndex":{"guid":{"sessionID":1,"localID":3},"position":"a"},
        "size":{"x":30,"y":20},"textData":{"characters":"Original"},"componentPropRefs":[
        {"defID":{"sessionID":9,"localID":1},"componentPropNodeField":"VISIBLE"},
        {"defID":{"sessionID":9,"localID":2},"componentPropNodeField":"TEXT_DATA"}]}));
    changes.push(json!({"guid":{"sessionID":1,"localID":5},"type":"INSTANCE","parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"b"},
        "size":{"x":40,"y":24},"symbolData":{"symbolID":{"sessionID":1,"localID":3}},"componentPropAssignments":[
        {"defID":{"sessionID":9,"localID":1},"value":{"boolValue":false}},
        {"defID":{"sessionID":9,"localID":2},"value":{"textValue":{"characters":"Edited"}}}]}));
    let mut doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![]).unwrap();
    doc.validate().unwrap();
    let prop = &doc.nodes["fig-1-3"].component.as_ref().unwrap().properties["fig-9-2"];
    assert_eq!(prop.target_key, "fig-1-4");
    assert_eq!(prop.default_value, "Default");
    futureox_design_kernel::components::resolve(&mut doc).unwrap();
    let rendered = doc
        .nodes
        .values()
        .find(|n| {
            n.instance_origin
                .as_ref()
                .is_some_and(|o| o.owner == "fig-1-5")
                && n.kind == "text"
        })
        .unwrap();
    assert_eq!(rendered.text, "Edited");
    assert!(!rendered.visible);
    doc.validate().unwrap();
}

#[test]
fn shared_native_schema_corpus_passes_import_validation_resolution_and_render() {
    let bytes = include_bytes!("../../../../testing/fixtures/design/fig-interop-v106.fig");
    let report = futureox_design_kernel::interop::import_fig_report(bytes).unwrap();
    assert_eq!(report.backend, "rust-native-fig");
    assert!(report.native_error.is_none());
    let mut doc = report.document;
    doc.validate().unwrap();
    let named = |name: &str| doc.nodes.values().find(|n| n.name == name).unwrap();
    assert_eq!(
        named("XOR").boolean_operation,
        Some(futureox_design_kernel::boolean::Operation::Exclude)
    );
    for (name, fit) in [
        ("STRETCH", "stretch"),
        ("FIT", "contain"),
        ("FILL", "cover"),
        ("TILE", "cover"),
    ] {
        let p = &named(name).fills[0];
        assert_eq!(p.fit, fit);
        assert!(p.image.is_some());
        assert_eq!(p.tile.is_some(), name == "TILE");
    }
    futureox_design_kernel::components::resolve(&mut doc).unwrap();
    doc.validate().unwrap();
    assert!(
        doc.nodes
            .values()
            .any(|n| n.text == "Edited" && !n.visible && n.instance_origin.is_some())
    );
    let mut engine = futureox_design_kernel::renderer::Engine::new();
    engine
        .load_font(include_bytes!(
            "../../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let options=serde_json::from_value(json!({"pageId":doc.pages[0].id,"width":64,"height":32,"view":{"x":0,"y":0,"zoom":1},"transparent":true})).unwrap();
    let pixels = engine.render(&options).unwrap();
    assert_eq!(pixels.len(), 64 * 32 * 4);
    assert!(pixels.chunks_exact(4).any(|p| p[3] > 0));
}

#[test]
fn rounded_ellipse_retains_the_imported_corner_value() {
    let doc = import(
        json!({"type":"ELLIPSE","cornerRadius":3.25,"arcData":{"startingAngle":0.25,"endingAngle":1.75,"innerRadius":0.4}}),
    );
    assert_eq!(doc.nodes["fig-1-3"].corner_radius, 3.25);
    doc.validate().unwrap();
    let bytes = futureox_design_kernel::fig::export_fig(&doc).unwrap();
    let reopened = futureox_design_kernel::fig::import_fig_native(&bytes).unwrap();
    reopened.validate().unwrap();
    let ring = reopened.nodes.values().find(|n| n.arc.is_some()).unwrap();
    assert_eq!(ring.corner_radius, 3.25);
}

#[test]
fn uniform_legacy_radii_ellipse_arc_roundtrips_as_scalar_corner_radius() {
    let mut doc = import(
        json!({"type":"ELLIPSE","arcData":{"startingAngle":0.25,"endingAngle":1.75,"innerRadius":0.4}}),
    );
    {
        let node = doc.nodes.get_mut("fig-1-3").unwrap();
        node.corner_radius = 0.;
        node.radii = [3.25; 4];
    }
    doc.validate().unwrap();
    let render = |document: &Document| {
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(document).unwrap())
            .unwrap();
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": document.pages[0].id,
            "width": 128,
            "height": 96,
            "view": {"x": 0, "y": 0, "zoom": 1},
            "transparent": true,
        }))
        .unwrap();
        engine.render(&options).unwrap()
    };
    let legacy_pixels = render(&doc);
    let mut sharp_legacy = doc.clone();
    sharp_legacy.nodes.get_mut("fig-1-3").unwrap().radii = [0.; 4];
    sharp_legacy.validate().unwrap();
    assert_ne!(legacy_pixels, render(&sharp_legacy));
    let bytes = futureox_design_kernel::fig::export_fig(&doc).unwrap();
    let (tree, _, _) = futureox_design_kernel::fig::read_fig(&bytes).unwrap();
    let layer = tree["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["type"] == "ELLIPSE")
        .unwrap();
    assert_eq!(layer["cornerRadius"].as_f64(), Some(3.25));
    let reopened = futureox_design_kernel::fig::import_fig_native(&bytes).unwrap();
    reopened.validate().unwrap();
    let ring_id = reopened
        .nodes
        .values()
        .find(|n| n.arc.is_some())
        .unwrap()
        .id
        .clone();
    assert_eq!(reopened.nodes[&ring_id].corner_radius, 3.25);
    let reopened_pixels = render(&reopened);
    let mut sharp_reopened = reopened.clone();
    {
        let ring = sharp_reopened.nodes.get_mut(&ring_id).unwrap();
        ring.corner_radius = 0.;
        ring.radii = [0.; 4];
    }
    sharp_reopened.validate().unwrap();
    assert_ne!(reopened_pixels, render(&sharp_reopened));
}

#[test]
fn native_arc_data_preserves_sweep_and_donut_hole_in_actual_pixels() {
    let doc = import(
        json!({"type":"ELLIPSE","arcData":{"startingAngle":0.25,"endingAngle":1.75,"innerRadius":0.4}}),
    );
    let arc = doc.nodes["fig-1-3"].arc.unwrap();
    assert_eq!(arc.start_angle, 0.25);
    assert_eq!(arc.sweep_angle, 1.5);
    assert_eq!(arc.inner_radius, 0.4);
    let mut engine = futureox_design_kernel::renderer::Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let options=serde_json::from_value(json!({"pageId":doc.pages[0].id,"width":40,"height":24,"view":{"x":0,"y":0,"zoom":1},"transparent":true})).unwrap();
    let pixels = engine.render(&options).unwrap();
    let alpha = |x: usize, y: usize| pixels[(y * 40 + x) * 4 + 3];
    assert_eq!(alpha(20, 12), 0);
    assert_eq!(alpha(30, 18), 255);
    assert_eq!(alpha(20, 2), 0);
}

#[test]
fn full_circle_fig_arc_with_nonzero_start_reopens_valid_and_renders() {
    let tau = std::f64::consts::TAU;
    let render = |document: &Document| {
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(document).unwrap())
            .unwrap();
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": document.pages[0].id,
            "width": 96,
            "height": 96,
            "view": {"x": 0, "y": 0, "zoom": 1},
            "transparent": true,
        }))
        .unwrap();
        engine.render(&options).unwrap()
    };
    for (start, sweep) in [
        (0.31, tau),
        (0.31, -tau),
        (-0.31, tau),
        (4.0 * std::f64::consts::PI + 0.31, tau),
    ] {
        for inner in [0., 0.5, 0.85] {
            let doc = import(json!({
                "type": "ELLIPSE",
                "size": {"x": 64, "y": 64},
                "arcData": {
                    "startingAngle": start,
                    "endingAngle": start + sweep,
                    "innerRadius": inner,
                },
            }));
            let bytes = fig::export_fig(&doc).unwrap();
            let (wire, _, _) = fig::read_fig(&bytes).unwrap();
            let layer = wire["nodeChanges"]
                .as_array()
                .unwrap()
                .iter()
                .find(|layer| layer["type"] == "ELLIPSE")
                .unwrap();
            let wire_start = layer["arcData"]["startingAngle"].as_f64().unwrap();
            let wire_end = layer["arcData"]["endingAngle"].as_f64().unwrap();
            if start == 0.31 && sweep == tau {
                // The binary32 wire readback is the out-of-range input from #3674.
                assert!(wire_end - wire_start > tau);
            }
            let reopened = fig::import_fig_native(&bytes).unwrap();
            reopened.validate().unwrap();
            let arc = reopened.nodes["fig-1-3"].arc.unwrap();
            assert_eq!(arc.start_angle, f64::from(start as f32));
            assert_eq!(arc.sweep_angle, sweep);
            assert_eq!(arc.inner_radius, f64::from(inner as f32));
            let pixels = render(&reopened);
            let alpha = |x: usize, y: usize| pixels[(y * 96 + x) * 4 + 3];
            assert_eq!(alpha(32, 32), if inner == 0. { 255 } else { 0 });
            assert_eq!(alpha(60, 32), 255);
        }
    }
}

#[test]
fn fig_arc_roundtrip_preserves_partial_sweeps_and_rejects_invalid_turns() {
    let tau = std::f64::consts::TAU;
    for sweep in [tau / 2., -tau / 2., tau - 0.001, -(tau - 0.001)] {
        let doc = import(json!({
            "type": "ELLIPSE",
            "arcData": {
                "startingAngle": 0.31,
                "endingAngle": 0.31 + sweep,
                "innerRadius": 0.5,
            },
        }));
        let reopened = fig::import_fig_native(&fig::export_fig(&doc).unwrap()).unwrap();
        reopened.validate().unwrap();
        let arc = reopened.nodes["fig-1-3"].arc.unwrap();
        assert!(
            (arc.sweep_angle - sweep).abs() < 1e-5,
            "{sweep} -> {}",
            arc.sweep_angle
        );
        assert!(arc.sweep_angle.abs() < tau);
    }
    let start = f64::from(0.31f32);
    for sweep in [tau + 0.001, 2. * tau, -2. * tau] {
        let end = f64::from((0.31 + sweep) as f32);
        let input = tree(json!({
            "type": "ELLIPSE",
            "arcData": {
                "startingAngle": start,
                "endingAngle": end,
                "innerRadius": 0.5,
            },
        }));
        let error = fig::document_from_canvas(&input, BTreeMap::new(), vec![])
            .unwrap_err()
            .to_string();
        assert!(error.contains("Invalid ellipse arc parameters"), "{error}");
    }
}

#[test]
fn full_circle_arc_override_recovers_f32_endpoint_rounding() {
    let g = |session: u64, local: u64| json!({"sessionID": session, "localID": local});
    let placed = |kind: &str, local: u64, parent: (u64, u64), position: &str| {
        json!({
            "guid": g(1, local),
            "type": kind,
            "name": format!("{kind}-{local}"),
            "parentIndex": {"guid": g(parent.0, parent.1), "position": position},
            "size": {"x": 64., "y": 64.},
        })
    };
    let tau = std::f64::consts::TAU;
    let start = 0.31;
    let mut instance = placed("INSTANCE", 5, (0, 1), "c");
    instance["symbolData"] = json!({
        "symbolID": g(1, 2),
        "symbolOverrides": [{
            "guidPath": {"guids": [g(1, 3)]},
            "arcData": {
                "startingAngle": f64::from(start as f32),
                "endingAngle": f64::from((start + tau) as f32),
                "innerRadius": 0.5,
            },
        }],
    });
    let doc = fig::document_from_canvas(
        &json!({"nodeChanges": [
            {"guid": g(0, 1), "type": "CANVAS", "name": "Page", "parentIndex": {"guid": g(0, 0), "position": ""}},
            placed("SYMBOL", 2, (0, 1), "a"),
            placed("ELLIPSE", 3, (1, 2), "b"),
            instance,
        ]}),
        BTreeMap::new(),
        Vec::new(),
    )
    .expect("the rounded endpoint remains a valid full-circle override");
    let spec = doc.nodes["fig-1-5"].instance.as_ref().unwrap();
    let arc = &spec.overrides["fig-1-3"]["arc"];
    assert_eq!(arc["startAngle"], json!(f64::from(start as f32)));
    assert_eq!(arc["sweepAngle"], json!(tau));
    assert_eq!(arc["innerRadius"], json!(0.5));
}

#[test]
fn fig_text_override_axes_keep_utf16_ranges_inheritance_and_explicit_clear() {
    let tag = |name: &str, value: f64| {
        json!({
            "axisTag": u32::from_be_bytes(name.as_bytes().try_into().unwrap()),
            "axisName": name, "value": value,
        })
    };
    // The emoji and the combining sequence each occupy two UTF-16 slots.
    let ids = json!([0, 1, 1, 2, 2, 3]);
    let axes = json!([tag("slnt", -7.25), tag("GRAD", 0.5)]);
    for base in [None, Some(vec![tag("wdth", 92.5)])] {
        let mut layer = json!({"type":"TEXT","fontSize":16,"textData":{
            "characters":"A🙂e\u{301}Z", "characterStyleIDs": ids,
            "styleOverrideTable":[
                {"styleID":1,"fontVariations":axes},
                {"styleID":2,"fontVariations":[]},
                {"styleID":3,"fontSize":20}
            ]
        }});
        if let Some(base) = &base {
            layer["fontVariations"] = json!(base);
        }
        let doc = import(layer);
        assert_eq!(doc.schema_version, 38);
        let original = &doc.nodes["fig-1-3"];
        let runs = &original.text_runs;
        assert_eq!(
            runs.iter().map(|r| (r.start, r.end)).collect::<Vec<_>>(),
            [(1, 3), (3, 5), (5, 6)]
        );
        assert_eq!(runs[0].variations.as_ref().unwrap()[1].tag, "GRAD");
        assert_eq!(runs[1].variations, Some(vec![]));
        assert!(runs[2].variations.is_none());
        let bytes = fig::export_fig(&doc).unwrap();
        let (raw, _, _) = fig::read_fig(&bytes).unwrap();
        let text = raw["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["type"] == "TEXT")
            .unwrap();
        assert_eq!(text["fontVariations"], json!(base));
        // The input above exercises old Futureox UTF-16 exports. Figma
        // Desktop 126.12.8 writes five IDs for these six UTF-16 units.
        assert_eq!(
            text["textData"]["characterStyleIDs"],
            json!([0, 1, 2, 2, 3])
        );
        let table = &text["textData"]["styleOverrideTable"];
        assert_eq!(table[0]["fontVariations"], axes);
        assert_eq!(table[1]["fontVariations"], json!([]));
        assert!(table[2].get("fontVariations").is_none());
        let reopened = fig::import_fig_native(&bytes).unwrap();
        assert_eq!(reopened.nodes["fig-1-3"].text_runs, original.text_runs);
    }
}

#[test]
fn fig_source_faces_survive_default_font_fallback_and_sketch_exchange() {
    let kefa = json!({"family":"Kefa III","style":"Regular","postscript":"KefaIII-Regular"});
    let times =
        json!({"family":"Times New Roman","style":"Bold","postscript":"TimesNewRomanPS-BoldMT"});
    let doc = import(
        json!({"type":"TEXT","fontSize":17,"fontName":kefa,"textData":{
            "characters":"A🙂BC", "characterStyleIDs":[0,1,1,2,0],
            "styleOverrideTable":[{"styleID":1,"fontName":times},{"styleID":2,"fontSize":23}]
        }}),
    );
    let exported = |doc: &Document| {
        let (tree, _, _) = fig::read_fig(&fig::export_fig(doc).unwrap()).unwrap();
        tree["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["type"] == "TEXT")
            .unwrap()
            .clone()
    };
    let row = exported(&doc);
    assert_eq!(row["fontName"], kefa);
    assert_eq!(row["textData"]["styleOverrideTable"][0]["fontName"], times);
    assert!(
        row["textData"]["styleOverrideTable"][1]
            .get("fontName")
            .is_none()
    );
    let original_ids = row["textData"]["characterStyleIDs"].clone();
    let sketch = futureox_design_kernel::interop::export_sketch(&doc).unwrap();
    let opened = futureox_design_kernel::interop::import_sketch_report(&sketch)
        .unwrap()
        .document;
    let row = exported(&opened);
    assert_eq!(row["fontName"], kefa);
    assert_eq!(row["textData"]["styleOverrideTable"][0]["fontName"], times);
    assert_eq!(row["textData"]["characterStyleIDs"], original_ids);

    // An explicit replacement has a resource key, not a family name.
    // This face's metadata deliberately has no host-supplied PS name.
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    let mut replaced = doc.clone();
    let data = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/poppins/Poppins-Bold.ttf"
    ))
    .unwrap();
    let key = "opaque-resource-key";
    replaced.fonts.insert(
        key.into(),
        futureox_design_kernel::font::FontResource {
            family: "Poppins".into(),
            postscript: None,
            index: 0,
            data: STANDARD.encode(data).into(),
            style: None,
        },
    );
    let text = replaced.nodes.get_mut("fig-1-3").unwrap();
    text.text_style.as_mut().unwrap().font_id = key.into();
    let row = exported(&replaced);
    let current = json!({"family":"Poppins","style":"Bold","postscript":"Poppins-Bold"});
    assert_eq!(row["fontName"], current);
    assert_eq!(
        row["textData"]["styleOverrideTable"][0]["fontName"],
        current
    );
}

#[test]
fn fig_weight_axis_beats_named_weight_and_does_not_swallow_other_axes() {
    let axis = |tag: &str, value: f64| {
        json!({ "axisTag":u32::from_be_bytes(tag.as_bytes().try_into().unwrap()),
        "axisName":tag, "value":value })
    };
    let base = json!([axis("wght", 510.25), axis("wdth", 97.25)]);
    let custom = json!([axis("GRAD", 0.25), axis("wght", 675.5)]);
    let bold = json!({"family":"Example","style":"Bold","postscript":"Example-Bold"});
    let mut doc = import(json!({"type":"TEXT", "fontSize":20,"fontVariations":base,
    "fontName":{"family":"Example","style":"Regular","postscript":"Example-Regular"},
    "textData":{"characters":"A🙂e\u{301}BCD","characterStyleIDs":[0,1,1,2,2,3,4,5],
        "styleOverrideTable":[
            {"styleID":1,"fontName":bold,"fontVariations":custom},
            {"styleID":2,"fontVariations":[]},
            {"styleID":3,"fontSize":18},
            {"styleID":4,"fontName":bold},
            {"styleID":5,"fontVariations":[axis("wght",700.)]}
        ]}}));
    let text = &doc.nodes["fig-1-3"];
    let style = text.text_style.as_ref().unwrap();
    assert_eq!(style.weight, 510.25);
    assert_eq!(style.variations.len(), 1);
    assert_eq!(
        text.text_runs
            .iter()
            .map(|r| (r.start, r.end, r.weight))
            .collect::<Vec<_>>(),
        [
            (1, 3, Some(675.5)),
            (3, 5, Some(400.)),
            (5, 6, None),
            (6, 7, Some(700.)),
            (7, 8, Some(700.))
        ]
    );
    let download = |doc: &Document| {
        let bytes = fig::export_fig(doc).unwrap();
        let reopened = fig::import_fig_native(&bytes).unwrap();
        assert_eq!(
            reopened.nodes["fig-1-3"].text_runs,
            doc.nodes["fig-1-3"].text_runs
        );
        let (data, _, _) = fig::read_fig(&bytes).unwrap();
        data["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["type"] == "TEXT")
            .unwrap()
            .clone()
    };
    let row = download(&doc);
    assert_eq!(row["fontVariations"], base);
    let list = &row["textData"]["styleOverrideTable"];
    assert_eq!(list[0]["fontVariations"], custom);
    assert_eq!(list[1]["fontVariations"], json!([]));
    assert!(list[2].get("fontVariations").is_none());
    assert!(list[3].get("fontVariations").is_none()); // Fixed Bold.
    assert_eq!(list[4]["fontVariations"], json!([axis("wght", 700.)]));
    let sketch = futureox_design_kernel::interop::export_sketch(&doc).unwrap();
    let opened = futureox_design_kernel::interop::import_sketch_report(&sketch)
        .unwrap()
        .document;
    // Sketch may represent an inherited fallback as an explicit "default".
    // The second FIG read must match the *original* model and wire names.
    let transferred = fig::export_fig(&opened).unwrap();
    let reread = fig::import_fig_native(&transferred).unwrap();
    assert_eq!(
        reread.nodes["fig-1-3"].text_runs,
        doc.nodes["fig-1-3"].text_runs
    );
    let (values, _, _) = fig::read_fig(&transferred).unwrap();
    let exchanged = values["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["type"] == "TEXT")
        .unwrap();
    assert_eq!(exchanged["fontName"], row["fontName"]);
    assert_eq!(
        exchanged["textData"]["styleOverrideTable"][0]["fontName"],
        bold
    );
    assert_eq!(
        exchanged["textData"]["styleOverrideTable"][3]["fontName"],
        bold
    );
    assert_eq!(exchanged["fontVariations"], base);
    assert_eq!(
        row["textData"]["characterStyleIDs"],
        json!([0, 1, 2, 2, 3, 4, 5])
    );
    assert_eq!(
        exchanged["textData"]["characterStyleIDs"],
        row["textData"]["characterStyleIDs"]
    );
    assert_eq!(
        exchanged["textData"]["styleOverrideTable"][0]["fontVariations"],
        custom
    );
    assert!(
        exchanged["textData"]["styleOverrideTable"][3]
            .get("fontVariations")
            .is_none()
    );
    assert_eq!(
        exchanged["textData"]["styleOverrideTable"][4]["fontVariations"],
        json!([axis("wght", 700.)])
    );
    // Keep the private receipt but change a real native descriptor.
    // The current number must win even if text and range bounds match.
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (path, mut data) in futureox_design_kernel::interop::read_zip_public(&sketch).unwrap() {
        if path.starts_with("pages/") {
            let mut page: Value = serde_json::from_slice(&data).unwrap();
            let layer = &mut page["layers"][0];
            layer["attributedString"]["attributes"][1]["attributes"]["MSAttributedStringFontAttribute"]
                ["attributes"]["variation"]["2003265652"] = json!(621.25);
            data = serde_json::to_vec(&page).unwrap();
        }
        zip.start_file(path, zip::write::SimpleFileOptions::default())
            .unwrap();
        std::io::Write::write_all(&mut zip, &data).unwrap();
    }
    let adjusted =
        futureox_design_kernel::interop::import_sketch_report(&zip.finish().unwrap().into_inner())
            .unwrap();
    let changed = &adjusted.document.nodes["fig-1-3"];
    let run = changed.text_runs.iter().find(|r| r.start == 1).unwrap();
    assert_eq!(run.weight, Some(621.25));
    doc.nodes.get_mut("fig-1-3").unwrap().text_runs[0].weight = Some(435.25);
    assert_eq!(
        download(&doc)["textData"]["styleOverrideTable"][0]["fontVariations"][1],
        axis("wght", 435.25)
    );

    // A different string with identical offsets must not borrow an old
    // numeric marker. The layer weight is independent of text content.
    let raw = |doc: &Document| {
        let (data, _, _) = fig::read_fig(&fig::export_fig(doc).unwrap()).unwrap();
        data["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["type"] == "TEXT")
            .unwrap()
            .clone()
    };
    let mut replaced = doc.clone();
    replaced.nodes.get_mut("fig-1-3").unwrap().text = "X🙂e\u{301}BCD".into();
    let changed = raw(&replaced);
    assert_eq!(changed["fontVariations"], base);
    assert_eq!(
        changed["textData"]["styleOverrideTable"][4]["fontVariations"],
        json!([])
    );

    let mut moved = doc.clone();
    moved.nodes.get_mut("fig-1-3").unwrap().text_runs[0].start = 0;
    assert_eq!(
        raw(&moved)["textData"]["styleOverrideTable"][0]["fontVariations"],
        json!([axis("GRAD", 0.25)])
    );

    // Replacing the source face with a fixed font invalidates the marker.
    let sources = &mut doc.design_system.as_mut().unwrap().font_sources;
    sources.entry("fig-1-3".to_owned()).or_default().style = Some("Times-Roman".into());
    assert_eq!(raw(&doc)["fontVariations"], json!([axis("wdth", 97.25)]));
}

#[test]
fn variable_weight_from_a_fig_range_shapes_with_the_actual_bundled_font() {
    let data = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
    ))
    .unwrap();
    let face = ttf_parser::Face::parse(&data, 0).unwrap();
    let wght = face
        .variation_axes()
        .into_iter()
        .find(|axis| axis.tag == ttf_parser::Tag::from_bytes(b"wght"))
        .unwrap();
    assert!(wght.min_value <= 510.25 && wght.max_value >= 675.5);
    let mut fonts = futureox_design_kernel::font::Fonts::new();
    fonts.load(&data).unwrap();
    let shape = |weight: f32| {
        let doc = import(json!({"type":"TEXT","fontSize":20,"textData":{
        "characters":"W","characterStyleIDs":[1],"styleOverrideTable":[
            {"styleID":1,"fontName":{"style":"Bold"},
             "fontVariations":[{"axisTag":0x77676874u32,"value":weight}]}
        ]}}));
        fonts.node_path(&doc.nodes["fig-1-3"]).unwrap().svg_data()
    };
    assert_ne!(shape(510.25), shape(675.5));
    assert_ne!(shape(675.5), shape(700.));
}

#[test]
fn resized_group_frames_preserve_overflow_pixels_and_do_not_become_auto_layout_frames() {
    let mut input =
        tree(json!({"type":"FRAME","resizeToFit":true,"frameMaskDisabled":false,"fillPaints":[]}));
    input["nodeChanges"].as_array_mut().unwrap().push(
        json!({"guid":{"sessionID":1,"localID":4},"type":"RECTANGLE",
      "parentIndex":{"guid":{"sessionID":1,"localID":3},"position":"a"},"size":{"x":20,"y":20},
      "transform":{"m00":1,"m01":0,"m02":30,"m10":0,"m11":1,"m12":0},
      "fillPaints":[{"type":"SOLID","color":{"r":1,"g":0,"b":0,"a":1}}]}),
    );
    let doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![]).unwrap();
    assert_eq!(doc.nodes["fig-1-3"].kind, "group");
    assert!(!doc.nodes["fig-1-3"].clip);
    let mut engine = futureox_design_kernel::renderer::Engine::new();
    engine
        .load_document(&serde_json::to_string(&doc).unwrap())
        .unwrap();
    let options=serde_json::from_value(json!({"pageId":doc.pages[0].id,"width":64,"height":32,"view":{"x":0,"y":0,"zoom":1},"transparent":true})).unwrap();
    let pixels = engine.render(&options).unwrap();
    assert_eq!(pixels[(10 * 64 + 45) * 4 + 3], 255);
    for fields in [
        json!({"stackMode":"HORIZONTAL"}),
        json!({"isStateGroup":true}),
        json!({"resizeToFit":false}),
    ] {
        let mut record = json!({"type":"FRAME","resizeToFit":true});
        record
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        assert_eq!(import(record).nodes["fig-1-3"].kind, "frame");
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
    assert_eq!(
        doc.pages
            .iter()
            .map(|page| page.name.as_str())
            .collect::<Vec<_>>(),
        ["Cover", "Components"]
    );
    assert_eq!(doc.pages[0].guides.len(), 2);
    assert_eq!(doc.pages[0].guides[0].axis, "x");
    assert!((doc.pages[0].guides[0].position - 12.).abs() < 1e-9);
    assert_eq!(doc.pages[0].guides[1].axis, "y");
    assert!(doc.pages[1].children.iter().any(|id| id == "fig-2-4"));
    assert!(doc.nodes["fig-2-4"].component_set);
    assert_eq!(
        doc.nodes["fig-2-5"].component.as_ref().unwrap().variants["Size"],
        "Small"
    );
    assert_eq!(
        doc.nodes["fig-2-6"].component.as_ref().unwrap().variants["Size"],
        "Large"
    );
    assert!(
        !doc.nodes.contains_key("fig-2-7"),
        "library styles are not layers"
    );
    assert!(!doc.nodes.contains_key("fig-2-12"));
    assert!(
        !doc.nodes.contains_key("fig-2-13"),
        "internal helpers on a user page stay out of the scene"
    );
    assert_eq!(doc.nodes["fig-2-8"].style_refs["fills"], "fig-2-7");
    assert_eq!(doc.nodes["fig-2-10"].style_refs["textStyle"], "fig-2-9");
    assert_eq!(
        doc.nodes["fig-2-11"]
            .instance
            .as_ref()
            .unwrap()
            .component_id,
        "fig-2-5"
    );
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
    assert_eq!(
        receipt["variables"]["variableCollections"][0]["name"],
        "Theme"
    );
    let metadata = system.sketch_containers.get("nodeMetadata").unwrap();
    assert_eq!(
        metadata["fig-2-5"]["bindings"]["figComponentKey"],
        "pub-small"
    );
    assert!(
        metadata["fig-2-8"]["bindings"]["figBoundVariables"]
            .as_str()
            .unwrap()
            .contains("collection/color")
    );
    assert_eq!(system.styles["fig-2-12"].kind, "grid");
    assert_eq!(system.styles["fig-2-12"].name, "Columns");
    assert!(
        !receipt["notes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|note| note.as_str().unwrap_or("").contains("GRID"))
    );
    let reopened: Document = serde_json::from_str(&serde_json::to_string(&doc).unwrap()).unwrap();
    assert_eq!(reopened, doc);
    let opened =
        futureox_design_kernel::binfmt::decode(&futureox_design_kernel::binfmt::encode(&doc))
            .unwrap();
    assert_eq!(opened.name, doc.name);
    assert_eq!(opened.pages, doc.pages);
    assert_eq!(opened.design_system, doc.design_system);
    assert_eq!(opened.nodes["fig-2-4"].component_set, true);
    assert_eq!(
        opened.nodes["fig-2-8"].style_refs,
        doc.nodes["fig-2-8"].style_refs
    );
    opened.validate().unwrap();
}

#[test]
fn fig_rewrite_round_trips_the_message_against_the_embedded_schema() {
    let bytes = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../testing/fixtures/design/fig-interop-v106.fig"
    ))
    .unwrap();
    let (before, images_before, _) = futureox_design_kernel::fig::read_fig(&bytes).unwrap();
    let rewritten = futureox_design_kernel::fig::rewrite_fig(&bytes).unwrap();
    let (after, images_after, _) = futureox_design_kernel::fig::read_fig(&rewritten).unwrap();
    assert_eq!(
        serde_json::to_string(&before).unwrap(),
        serde_json::to_string(&after).unwrap(),
        "decoded tree must be identical"
    );
    assert_eq!(
        images_before.len(),
        images_after.len(),
        "image blobs survive the rebuild"
    );
    let doc_before = futureox_design_kernel::fig::import_fig_native(&bytes).unwrap();
    let doc_after = futureox_design_kernel::fig::import_fig_native(&rewritten).unwrap();
    assert_eq!(
        serde_json::to_string(&doc_before).unwrap(),
        serde_json::to_string(&doc_after).unwrap(),
        "imported documents must be identical"
    );
}

fn untranslated(doc: &Document, id: &str) -> String {
    doc.design_system
        .as_ref()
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

    let svg_clean = import(json!({"exportSettings":[{
        "imageType":"SVG","suffix":"","constraint":{"type":"CONTENT_SCALE","value":1},
        "svgOutlineText":true,"svgIDMode":"ALWAYS","contentsOnly":false,
        "useAbsoluteBounds":false,"colorProfile":"SRGB","useBicubicSampler":false
    }]}));
    assert!(!untranslated(&svg_clean, "fig-1-3").contains("exportSettings"));

    let bytes =
        include_bytes!("../../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig");
    let materials = fig::import_fig_native(bytes).unwrap();
    materials.validate().unwrap();
    let partial = materials
        .nodes
        .values()
        .filter(|node| untranslated(&materials, &node.id).contains("exportSettings(partial)"))
        .count();
    // 53 sRGB PNG presets and svgOutlineText are now retained cleanly; only the
    // two presets with useBicubicSampler=true remain partial.
    assert_eq!(partial, 2);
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

#[test]
fn parametric_fig_stretch_and_scatter_brushes_import_direction_profile_and_dynamic_stroke() {
    let commands = |pts: &[(f32, f32)]| {
        let mut bytes = Vec::new();
        for (i, (x, y)) in pts.iter().enumerate() {
            bytes.push(if i == 0 { 1 } else { 2 });
            bytes.extend(x.to_le_bytes());
            bytes.extend(y.to_le_bytes());
        }
        bytes.push(0);
        bytes
    };
    let mut input = json!({
        "nodeChanges": [
            {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT","documentColorProfile":"SRGB"},
            {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","name":"Page","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
            {"guid":{"sessionID":1,"localID":9},"type":"CANVAS","name":"Internal","internalOnly":true,"parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"b"}},
            {"guid":{"sessionID":1,"localID":10},"type":"BRUSH","name":"Heist","brushType":"STRETCH",
                "parentIndex":{"guid":{"sessionID":1,"localID":9},"position":"a"},
                "size":{"x":40,"y":8},"fillGeometry":[{"commandsBlob":0,"windingRule":"NONZERO","styleID":0}]},
            {"guid":{"sessionID":1,"localID":11},"type":"BRUSH","name":"Bubblegum","brushType":"SCATTER",
                "parentIndex":{"guid":{"sessionID":1,"localID":9},"position":"b"},
                "size":{"x":8,"y":8},"scatterStrokeSettings":{"gap":0.5,"wiggle":0.1,"rotation":45.0,"angularJitter":90.0,"sizeJitter":0.2},
                "fillGeometry":[{"commandsBlob":1,"windingRule":"NONZERO","styleID":0}]},
            {"guid":{"sessionID":1,"localID":3},"type":"LINE","name":"StretchLine",
                "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},
                "size":{"x":120,"y":0},"fillPaints":[],
                "strokeWeight":12,"strokePaints":[{"type":"SOLID","color":{"r":0.2,"g":0.4,"b":0.8,"a":1}}],
                "strokeBrushGuid":{"sessionID":1,"localID":10},
                "stretchStrokeSettings":{"orientation":"REVERSE"},
                "variableWidthPoints":[
                    {"position":0.0,"ascent":0.25,"descent":0.25},
                    {"position":0.5,"ascent":1.0,"descent":1.0},
                    {"position":1.0,"ascent":0.5,"descent":0.5}
                ],
                "dynamicStrokeSettings":{"frequency":1.5,"wiggle":0.8,"smoothen":0.5}},
            {"guid":{"sessionID":1,"localID":4},"type":"ELLIPSE","name":"ScatterRing",
                "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"b"},
                "size":{"x":60,"y":60},"fillPaints":[],
                "strokeWeight":10,"strokeSeed":9876543210u64,
                "strokePaints":[{"type":"SOLID","color":{"r":0.8,"g":0.2,"b":0.4,"a":1}}],
                "strokeBrushGuid":{"sessionID":1,"localID":11}}
        ]
    });
    let blobs = vec![
        commands(&[(0., 2.), (40., 0.), (40., 8.), (0., 6.)]),
        commands(&[(0., 0.), (8., 0.), (8., 8.), (0., 8.)]),
    ];
    let doc = fig::document_from_canvas(&input, BTreeMap::new(), blobs).unwrap();
    doc.validate().unwrap();
    assert!(doc.schema_version >= 15);
    assert!(!untranslated(&doc, "fig-1-10").contains("brushType"));
    assert!(!untranslated(&doc, "fig-1-11").contains("brushType"));

    let stretch = &doc.nodes["fig-1-3"];
    let vb = stretch
        .vector_brush
        .as_ref()
        .expect("parametric stretch vectorBrush");
    assert_eq!(vb.mode, "stretch");
    assert_eq!(vb.direction.as_deref(), Some("backward"));
    assert!((vb.width - 12.).abs() < 1e-9);
    assert!(!stretch.strokes[0].visible);
    assert_eq!(stretch.strokes[0].width_profile.len(), 3);
    assert!((stretch.strokes[0].width_profile[1].left - 2.0).abs() < 1e-9);
    let ds = stretch
        .dynamic_stroke
        .as_deref()
        .copied()
        .expect("dynamicStroke imported");
    assert!((ds.frequency - 1.5).abs() < 1e-9);
    assert!((ds.wiggle - 0.8).abs() < 1e-9);
    assert!((ds.smoothen - 0.5).abs() < 1e-9);

    let scatter = &doc.nodes["fig-1-4"];
    let svb = scatter
        .vector_brush
        .as_ref()
        .expect("parametric scatter vectorBrush");
    assert_eq!(svb.mode, "scatter");
    assert!((svb.spacing - 5.0).abs() < 1e-6);
    assert!((svb.scatter - 1.0).abs() < 1e-6);
    assert!((svb.scale_variance - 0.2).abs() < 1e-6);

    // Also verify complexStrokeProperties fallback array maps DynamicStroke cleanly.
    input["nodeChanges"][5]
        .as_object_mut()
        .unwrap()
        .remove("dynamicStrokeSettings");
    input["nodeChanges"][5]["complexStrokeProperties"] =
        json!([{"type":"DYNAMIC","frequency":2.2,"wiggle":1.1,"smoothen":0.75}]);
    let doc2 = fig::document_from_canvas(
        &input,
        BTreeMap::new(),
        vec![
            commands(&[(0., 2.), (40., 0.), (40., 8.), (0., 6.)]),
            commands(&[(0., 0.), (8., 0.), (8., 8.), (0., 8.)]),
        ],
    )
    .unwrap();
    doc2.validate().unwrap();
    let ds2 = doc2.nodes["fig-1-3"]
        .dynamic_stroke
        .as_deref()
        .copied()
        .expect("complexStrokeProperties DYNAMIC");
    assert!((ds2.frequency - 2.2).abs() < 1e-6);
    assert!((ds2.wiggle - 1.1).abs() < 1e-6);
    assert!((ds2.smoothen - 0.75).abs() < 1e-6);
}

#[test]
fn bake_brush_stroke_preserves_clipped_frames_and_nonzero_style_ids() {
    let commands = |left: f32, top: f32, right: f32, bottom: f32| {
        let mut bytes = Vec::new();
        for (i, (x, y)) in [(left, top), (right, top), (right, bottom), (left, bottom)]
            .into_iter()
            .enumerate()
        {
            bytes.push(if i == 0 { 1 } else { 2 });
            bytes.extend(x.to_le_bytes());
            bytes.extend(y.to_le_bytes());
        }
        bytes.push(0);
        bytes
    };
    let input = json!({
        "nodeChanges": [
            {"guid":{"sessionID":1,"localID":1},"type":"DOCUMENT","documentColorProfile":"SRGB"},
            {"guid":{"sessionID":1,"localID":2},"type":"CANVAS","name":"Page","parentIndex":{"guid":{"sessionID":1,"localID":1},"position":"a"}},
            {"guid":{"sessionID":1,"localID":3},"type":"FRAME","name":"ClippedFrame","frameMaskDisabled":false,
                "parentIndex":{"guid":{"sessionID":1,"localID":2},"position":"a"},
                "size":{"x":80,"y":60},"transform":{"m00":1,"m01":0,"m02":20,"m10":0,"m11":1,"m12":10},
                "fillPaints":[{"type":"SOLID","color":{"r":1,"g":1,"b":1,"a":1}}],
                "strokeWeight":8,"strokeAlign":"OUTSIDE",
                "strokePaints":[{"type":"SOLID","color":{"r":0,"g":0.5,"b":1,"a":1}}],
                "strokeBrushGuid":{"sessionID":9,"localID":99},
                "strokeGeometry":[{"commandsBlob":0,"windingRule":"NONZERO","styleID":7}],
                "vectorData":{"styleOverrideTable":[{"styleID":7,"strokePaints":[{"type":"SOLID","color":{"r":1,"g":0,"b":0.5,"a":1}}]}]}}
        ]
    });
    let doc =
        fig::document_from_canvas(&input, BTreeMap::new(), vec![commands(-8., -8., 88., 68.)])
            .unwrap();
    doc.validate().unwrap();
    let frame = &doc.nodes["fig-1-3"];
    assert!(frame.clip, "frame keeps clip=true");
    assert!(
        doc.pages[0]
            .children
            .iter()
            .any(|id| id.starts_with("fig-1-3:brush")),
        "outer brush outline on clip=true frame attaches as unclipped sibling in parent page: {:?}",
        doc.pages[0].children
    );
    let outline_id = doc.pages[0]
        .children
        .iter()
        .find(|id| id.starts_with("fig-1-3:brush"))
        .unwrap();
    let outline = &doc.nodes[outline_id];
    assert_eq!(
        outline.fills[0].color, "color(srgb 1 0 0.5 / 1)",
        "styleID != 0 resolved from styleOverrideTable"
    );
    assert_eq!(outline.transform.0, [1., 0., 0., 1., 20., 10.]);
}

#[test]
fn fig_export_round_trips_progressive_blur_dynamic_stroke_variable_width_and_slots() {
    use futureox_design_kernel::components::{Component, Instance, Slot};
    use futureox_design_kernel::facet::sample_node;
    use futureox_design_kernel::scene::{Document, Effect, GradientBlurParameters, Stroke};
    use futureox_design_kernel::stroke::WidthPoint;
    use futureox_design_kernel::vector_brush::DynamicStroke;

    let mut doc: Document = serde_json::from_value(json!({
        "id": "fig-modern-export",
        "name": "Modern FIG Parity",
        "schemaVersion": 38,
        "pages": [{ "id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["card", "draw", "comp"] }],
        "nodes": {},
        "fonts": {}
    }))
    .unwrap();

    // 1. Progressive background blur
    let mut card = sample_node("card", "rectangle");
    card.name = "GlassCard".into();
    card.width = 200.;
    card.height = 100.;
    let mut blur: Effect = serde_json::from_value(json!({
        "kind": "background-blur",
        "radius": 1.0,
        "visible": true,
        "opacity": 1.0,
        "color": "#000000"
    }))
    .unwrap();
    blur.gradient_blur = Some(GradientBlurParameters {
        start: [20., 50.],
        end: [180., 50.],
        start_count: 2.,
        end_count: 18.,
        smooth: true,
        sketch: None,
    });
    card.effects = vec![blur];

    // 2. Figma Draw dynamic stroke + variable width points
    let mut draw = sample_node("draw", "line");
    draw.name = "WiggleStroke".into();
    draw.width = 160.;
    draw.height = 1.;
    let mut stroke: Stroke = serde_json::from_value(json!({
        "paint": { "kind": "solid", "color": "#112233", "opacity": 1.0, "visible": true, "angle": 0.0, "stops": [], "fit": "cover" },
        "width": 8.0,
        "visible": true,
        "align": "center",
        "cap": "butt",
        "join": "miter",
        "miterLimit": 4.0,
        "dash": ""
    }))
    .unwrap();
    stroke.width_profile = vec![
        WidthPoint {
            position: 0.,
            left: 0.4,
            right: 0.4,
        },
        WidthPoint {
            position: 0.5,
            left: 2.0,
            right: 1.6,
        },
        WidthPoint {
            position: 1.,
            left: 0.6,
            right: 0.6,
        },
    ];
    draw.strokes = vec![stroke];
    draw.dynamic_stroke = Some(Box::new(DynamicStroke {
        frequency: 1.75,
        wiggle: 0.65,
        smoothen: 0.4,
        seed: Some(1337),
    }));

    // 3. Figma 2026 Component Slot
    let mut slot_host = sample_node("slot-host", "frame");
    slot_host.name = "BodySlot".into();
    slot_host.width = 120.;
    slot_host.height = 40.;
    slot_host.component_key = Some("slot-host".into());
    let mut comp = sample_node("comp", "frame");
    comp.name = "SlotCard".into();
    comp.width = 160.;
    comp.height = 80.;
    comp.children = vec!["slot-host".into()];
    comp.component = Some(
        Component {
            slots: BTreeMap::from([(
                "slot-body".into(),
                Slot {
                    name: "Body".into(),
                    target_key: "slot-host".into(),
                },
            )]),
            ..Default::default()
        }
        .into(),
    );

    doc.nodes.insert("card".into(), card);
    doc.nodes.insert("draw".into(), draw);
    doc.nodes.insert("slot-host".into(), slot_host);
    doc.nodes.insert("comp".into(), comp);
    doc.validate().unwrap();

    let exported = fig::export_fig(&doc).expect("modern FIG export succeeds");
    let reopened = fig::import_fig_native(&exported).expect("reopened FIG imports cleanly");
    reopened.validate().unwrap();

    let re_card = reopened
        .nodes
        .values()
        .find(|n| n.name == "GlassCard")
        .expect("GlassCard");
    let gb = re_card.effects[0]
        .gradient_blur
        .as_ref()
        .expect("progressive blur round-trips");
    assert!(
        (gb.start[0] - 20.).abs() < 1e-3 && (gb.start[1] - 50.).abs() < 1e-3,
        "{gb:?}"
    );
    assert!(
        (gb.end[0] - 180.).abs() < 1e-3 && (gb.end[1] - 50.).abs() < 1e-3,
        "{gb:?}"
    );
    assert!(
        (gb.start_count - 2.).abs() < 1e-3 && (gb.end_count - 18.).abs() < 1e-3,
        "{gb:?}"
    );

    let re_draw = reopened
        .nodes
        .values()
        .find(|n| n.name == "WiggleStroke")
        .expect("WiggleStroke");
    let ds = re_draw
        .dynamic_stroke
        .as_deref()
        .expect("dynamicStroke round-trips");
    assert!((ds.frequency - 1.75).abs() < 1e-4);
    assert!((ds.wiggle - 0.65).abs() < 1e-4);
    assert!((ds.smoothen - 0.4).abs() < 1e-4);
    assert_eq!(ds.seed, Some(1337));
    assert_eq!(re_draw.strokes[0].width_profile.len(), 3);
    assert!((re_draw.strokes[0].width_profile[1].left - 2.0).abs() < 1e-3);
    assert!((re_draw.strokes[0].width_profile[1].right - 1.6).abs() < 1e-3);

    let re_comp = reopened
        .nodes
        .values()
        .find(|n| n.name == "SlotCard")
        .expect("SlotCard");
    let re_slots = &re_comp.component.as_ref().expect("component").slots;
    assert_eq!(
        re_slots.len(),
        1,
        "component slot round-trips: {re_slots:?}"
    );
    assert_eq!(re_slots.values().next().unwrap().name, "Body");

    // Foreground ramps must survive the real FIG archive and native reimport.
    let mut layer_blur = doc.clone();
    layer_blur.nodes.get_mut("card").unwrap().effects[0].kind = "blur".into();
    let bytes = fig::export_fig(&layer_blur).unwrap();
    let roundtrip = fig::import_fig_native(&bytes).unwrap();
    let effect = &roundtrip
        .nodes
        .values()
        .find(|n| n.name == "GlassCard")
        .unwrap()
        .effects[0];
    assert_eq!(effect.kind, "blur");
    let ramp = effect
        .gradient_blur
        .as_ref()
        .expect("foreground ramp preserved");
    assert!((ramp.start[0] - 20.).abs() < 1e-3 && (ramp.start[1] - 50.).abs() < 1e-3);
    assert!((ramp.end[0] - 180.).abs() < 1e-3 && (ramp.end[1] - 50.).abs() < 1e-3);
    assert!((ramp.start_count - 2.).abs() < 1e-3 && (ramp.end_count - 18.).abs() < 1e-3);

    // Negative control: other effect types cannot encode a progressive blur.
    layer_blur.nodes.get_mut("card").unwrap().effects[0].kind = "shadow".into();
    assert!(fig::export_fig(&layer_blur).is_err());

    let mut slot_inst_doc = doc.clone();
    let mut payload = sample_node("payload", "rectangle");
    payload.name = "Slot Payload".into();
    payload.width = 20.;
    payload.height = 20.;
    let mut inst_host = sample_node("inst-slot-host", "frame");
    inst_host.instance_origin = Some(
        serde_json::from_value(json!({
            "owner": "inst1",
            "source": "slot-host",
            "key": "slot-host"
        }))
        .unwrap(),
    );
    inst_host.children = vec!["payload".into()];
    let mut inst = sample_node("inst1", "frame");
    inst.name = "Slot Instance".into();
    inst.children = vec!["inst-slot-host".into()];
    inst.instance = Some(
        Instance {
            component_id: "comp".into(),
            overrides: BTreeMap::new(),
            property_values: BTreeMap::new(),
            slot_contents: BTreeMap::from([("slot-body".into(), vec!["payload".into()])]),
        }
        .into(),
    );
    slot_inst_doc.nodes.insert("payload".into(), payload);
    slot_inst_doc
        .nodes
        .insert("inst-slot-host".into(), inst_host);
    slot_inst_doc.nodes.insert("inst1".into(), inst);
    slot_inst_doc.pages[0].children.push("inst1".into());
    slot_inst_doc.validate().unwrap();
    let slot_bytes = fig::export_fig(&slot_inst_doc).expect("populated slot content exports");
    let slot_reopened = fig::import_fig_native(&slot_bytes).expect("slot archive reopens");
    slot_reopened.validate().unwrap();
    let reopened_inst = slot_reopened
        .nodes
        .values()
        .find(|node| node.name == "Slot Instance")
        .unwrap();
    let reopened_slots = &reopened_inst.instance.as_ref().unwrap().slot_contents;
    assert_eq!(reopened_slots.len(), 1);
    assert_eq!(reopened_slots.values().next().unwrap().len(), 1);
    assert!(
        slot_reopened
            .nodes
            .values()
            .any(|node| node.name == "Slot Payload")
    );
}

#[test]
fn vertical_and_diagonal_lines_keep_their_authored_endpoints_through_fig_export() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 10, "id": "d", "name": "Lines",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["vertical", "diagonal"]}],
        "nodes": {
            "vertical": {"id": "vertical", "kind": "line", "name": "Vertical arrow", "width": 1, "height": 200,
                "transform": [1, 0, 0, 1, 10, 10],
                "network": {"vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 0, "y": 200}],
                    "edges": [{"id": "ab", "from": "a", "to": "b"}], "fillRule": "evenodd"},
                "strokes": [{"paint": {"kind": "solid", "color": "#111111"}, "width": 2, "endMarker": "arrow"}]},
            "diagonal": {"id": "diagonal", "kind": "line", "name": "Diagonal arrow", "width": 120, "height": 90,
                "transform": [1, 0, 0, 1, 40, 40],
                "network": {"vertices": [{"id": "c", "x": 0, "y": 0}, {"id": "d", "x": 120, "y": 90}],
                    "edges": [{"id": "cd", "from": "c", "to": "d"}], "fillRule": "evenodd"},
                "strokes": [{"paint": {"kind": "solid", "color": "#111111"}, "width": 2, "endMarker": "arrow"}]}
        }
    })).unwrap();
    doc.validate().unwrap();
    let bytes = fig::export_fig(&doc).unwrap();
    let reopened = fig::import_fig_native(&bytes).unwrap();
    reopened.validate().unwrap();
    for (name, expected) in [
        ("Vertical arrow", [[0., 0.], [0., 200.]]),
        ("Diagonal arrow", [[0., 0.], [120., 90.]]),
    ] {
        let layer = reopened
            .nodes
            .values()
            .find(|node| node.name == name)
            .unwrap();
        let network = layer
            .network
            .as_ref()
            .expect("authored endpoints round-trip");
        assert_eq!(network.vertices.len(), 2);
        for (vertex, point) in network.vertices.iter().zip(expected) {
            assert!((vertex.x - point[0]).abs() < 1e-3, "{name} x={}", vertex.x);
            assert!((vertex.y - point[1]).abs() < 1e-3, "{name} y={}", vertex.y);
        }
        assert_eq!(
            layer.strokes[0].end_marker,
            futureox_design_kernel::stroke::Marker::Arrow
        );
    }
}

#[test]
fn authored_path_text_roundtrips_in_fig_and_nonzero_normal_stays_fail_closed() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 10, "id": "d", "name": "Path text",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["label"]}],
        "nodes": {"label": {"id": "label", "kind": "text", "name": "On a path", "width": 80, "height": 20,
            "text": "Label",
            "textPath": {"network": {"vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 80, "y": 0}],
                "edges": [{"id": "ab", "from": "a", "to": "b"}], "fillRule": "evenodd"},
                "offset": 0, "normal": 0, "reverse": false}}}
    })).unwrap();
    doc.validate().unwrap();
    let bytes = fig::export_fig(&doc).expect("authored path text writes TEXT_PATH");
    let reopened = fig::import_fig_native(&bytes).expect("reopen path text");
    reopened.validate().unwrap();
    let label = reopened.nodes.values().find(|node| node.name == "On a path").unwrap();
    let path = label.text_path.as_ref().expect("textPath preserved");
    assert_eq!(path.normal, 0.);
    assert_eq!(path.reverse, false);

    let mut offset: Document = serde_json::from_value(serde_json::to_value(&doc).unwrap()).unwrap();
    if let Some(path) = offset.nodes.get_mut("label").and_then(|node| node.text_path.as_deref_mut()) {
        path.normal = 4.0;
    }
    offset.validate().unwrap();
    let error = fig::export_fig(&offset).unwrap_err().to_string();
    assert!(error.contains("path text"), "{error}");
    let (_bytes, discarded) = fig::export_fig_relaxed(&offset, None).unwrap();
    assert!(discarded.contains("discarded-text-path"), "{discarded:?}");
}

#[test]
fn fig_non_linear_gradients_auto_grid_pdf_vector_and_frame_guides_roundtrip() {
    // 1) Importing a FIG radial gradient centered at (0.25, 0.25) with m00=2, m11=2
    //    must invert into Paint.transform [0.5, 0, 0, 0.5, 0, 0] and render RED at (25, 25), BLUE at (99, 99).
    let radial_doc = import(json!({
        "size": {"x": 100.0, "y": 100.0},
        "fillPaints": [{
            "type": "GRADIENT_RADIAL",
            "opacity": 1.0,
            "transform": {"m00": 2.0, "m01": 0.0, "m02": 0.0, "m10": 0.0, "m11": 2.0, "m12": 0.0},
            "stops": [
                {"position": 0.0, "color": {"r": 1.0, "g": 0.0, "b": 0.0, "a": 1.0}},
                {"position": 1.0, "color": {"r": 0.0, "g": 0.0, "b": 1.0, "a": 1.0}}
            ]
        }]
    }));
    let subj = radial_doc
        .nodes
        .values()
        .find(|n| n.name == "Subject")
        .unwrap();
    let t = subj.fills[0].transform.expect("inverted radial transform");
    assert!(
        (t.0[0] - 0.5).abs() < 1e-6 && (t.0[3] - 0.5).abs() < 1e-6,
        "{t:?}"
    );
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(&radial_doc).unwrap())
        .unwrap();
    let pixels = engine
        .render(&RenderOptions {
            page_id: radial_doc.pages[0].id.clone(),
            width: 100,
            height: 100,
            view: View {
                x: 0.0,
                y: 0.0,
                zoom: 1.0,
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
    let px = |x: usize, y: usize| {
        let i = (y * 100 + x) * 4;
        [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]]
    };
    let center = px(25, 25);
    let corner = px(99, 99);
    assert!(center[0] > 240 && center[2] < 15, "center={center:?}");
    assert!(corner[2] > 240 && corner[0] < 15, "corner={corner:?}");

    // 2) Export angular/diamond gradients with angle, Auto column grid (count: 0),
    //    pdf-vector preset, and frame-level guides.
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 12,
        "id": "d2645",
        "name": "Fig 2645",
        "pages": [{"id": "p", "name": "Page 1", "background": "#ffffff", "children": ["frame", "ang", "dia"]}],
        "nodes": {
            "frame": {
                "id": "frame", "kind": "frame", "name": "Card",
                "width": 320.0, "height": 200.0, "clip": true,
                "layoutGrids": [{
                    "axis": "column", "count": 0, "gutter": 12.0, "margin": 16.0,
                    "color": "#ff0000", "visible": true, "opacity": 0.1,
                    "alignment": "start", "sectionSize": 40.0
                }],
                "exportSettings": [{"id": "e1", "format": "pdf-vector", "scale": 1.0, "suffix": ""}],
                "guides": [
                    {"id": "gx", "axis": "x", "position": 24.0},
                    {"id": "gy", "axis": "y", "position": 64.0}
                ]
            },
            "ang": {
                "id": "ang", "kind": "rectangle", "name": "Angular",
                "width": 80.0, "height": 80.0,
                "fills": [{
                    "kind": "angular", "color": "#ff0000", "angle": 90.0,
                    "stops": [{"offset": 0.0, "color": "#ff0000"}, {"offset": 1.0, "color": "#0000ff"}]
                }]
            },
            "dia": {
                "id": "dia", "kind": "rectangle", "name": "Diamond",
                "width": 80.0, "height": 80.0,
                "fills": [{
                    "kind": "diamond", "color": "#00ff00", "angle": 45.0,
                    "stops": [{"offset": 0.0, "color": "#00ff00"}, {"offset": 1.0, "color": "#0000ff"}]
                }]
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let bytes = fig::export_fig(&doc).unwrap();
    let (canvas, _, _) = fig::read_fig(&bytes).unwrap();
    let rows = canvas["nodeChanges"].as_array().unwrap();
    let card_row = rows.iter().find(|r| r["name"] == "Card").unwrap();
    assert_eq!(
        card_row["layoutGrids"][0]["numSections"],
        json!(0x7fff_ffff_i64)
    );
    assert_eq!(card_row["exportSettings"][0]["imageType"], json!("PDF"));
    assert_eq!(card_row["guides"].as_array().unwrap().len(), 2);

    let ang_row = rows.iter().find(|r| r["name"] == "Angular").unwrap();
    let ang_m00 = ang_row["fillPaints"][0]["transform"]["m00"]
        .as_f64()
        .unwrap();
    let ang_m10 = ang_row["fillPaints"][0]["transform"]["m10"]
        .as_f64()
        .unwrap();
    assert!(
        ang_m00.abs() < 1e-5 && (ang_m10 + 1.0).abs() < 1e-5,
        "ang transform={}",
        ang_row["fillPaints"][0]["transform"]
    );

    let reopened = fig::import_fig_native(&bytes).unwrap();
    reopened.validate().unwrap();
    let card = reopened.nodes.values().find(|n| n.name == "Card").unwrap();
    assert_eq!(card.layout_grids.len(), 1);
    assert_eq!(card.layout_grids[0].count, 0);
    assert_eq!(card.export_settings[0].format, "pdf");
    assert_eq!(card.guides.len(), 2);
    assert_eq!(
        (card.guides[0].axis.as_str(), card.guides[0].position),
        ("x", 24.0)
    );
    assert_eq!(
        (card.guides[1].axis.as_str(), card.guides[1].position),
        ("y", 64.0)
    );
}

#[test]
fn issue_2657_fig_round_trips_all_opentype_variant_and_toggled_features() {
    let cases: &[(&str, &[&str])] = &[
        (
            "tabular_oldstyle_frac",
            &["tnum", "onum", "zero", "frac", "ss01", "-liga"],
        ),
        (
            "proportional_lining_caps",
            &[
                "pnum", "lnum", "smcp", "c2sc", "sups", "dlig", "clig", "-kern",
            ],
        ),
        ("subscript_sets", &["subs", "ss02", "ss03", "ss04"]),
    ];
    for (name, expected) in cases {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 21, "id": "d", "name": name,
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["t"]}],
            "nodes": {"t": {
                "id": "t", "kind": "text", "name": name, "width": 240, "height": 40,
                "text": "01234 56789", "fontSize": 24,
                "textStyle": {
                    "fontId": "default", "weight": 400, "align": "start", "direction": "auto",
                    "lineHeight": 1.2, "letterSpacing": 0, "wrap": false,
                    "features": expected
                }
            }}
        }))
        .unwrap();
        doc.validate().unwrap();
        let bytes = fig::export_fig(&doc).unwrap();
        let reopened = fig::import_fig_native(&bytes).unwrap();
        reopened.validate().unwrap();
        let node = reopened.nodes.values().find(|n| n.kind == "text").unwrap();
        let actual = &node.text_style.as_ref().unwrap().features;
        for &tag in *expected {
            assert!(
                actual.iter().any(|f| f == tag),
                "{name}: expected OpenType feature '{tag}' to round-trip in .fig, got {actual:?}"
            );
        }
    }

    // Explicit empty run.features=[] clears inherited layer fontVariant* features across .fig round-trip.
    let clear_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 21, "id": "d", "name": "clear_run_tnum",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["t"]}],
        "nodes": {"t": {
            "id": "t", "kind": "text", "name": "clear_run_tnum", "width": 240, "height": 40,
            "text": "11111 11111", "fontSize": 24,
            "textStyle": {
                "fontId": "default", "weight": 400, "align": "start", "direction": "auto",
                "lineHeight": 1.2, "letterSpacing": 0, "wrap": false,
                "features": ["tnum"]
            },
            "textRuns": [
                {"start": 6, "end": 11, "features": []}
            ]
        }}
    }))
    .unwrap();
    clear_doc.validate().unwrap();
    let bytes = fig::export_fig(&clear_doc).unwrap();
    let reopened = fig::import_fig_native(&bytes).unwrap();
    reopened.validate().unwrap();
    let node = reopened.nodes.values().find(|n| n.kind == "text").unwrap();
    assert_eq!(node.text_style.as_ref().unwrap().features, vec!["tnum"]);
    let cleared_run = node
        .text_runs
        .iter()
        .find(|r| r.start == 6 && r.end == 11)
        .expect("per-run clear override should survive .fig round-trip");
    assert_eq!(cleared_run.features.as_deref(), Some(&[][..]));
}

#[test]
fn issue_3713_fig_import_raises_italic_runs_to_schema_27_without_promoting_plain_text() {
    let doc = import(json!({
        "type": "TEXT", "name": "Italic",
        "fontSize": 20, "size": {"x": 160, "y": 40},
        "textData": {
            "characters": "alpha beta",
            "characterStyleIDs": [1, 1, 1, 1, 1, 0, 0, 0, 0, 0],
            "styleOverrideTable": [{
                "styleID": 1,
                "fontName": {"family": "Inter", "style": "Italic", "postscript": "Inter-Italic"}
            }]
        }
    }));
    assert!(doc.schema_version >= 27, "{}", doc.schema_version);
    let node = doc.nodes.values().find(|n| n.kind == "text").unwrap();
    assert!(
        node.text_runs
            .iter()
            .any(|run| run.italic == Some(true) && run.start == 0 && run.end == 5),
        "{:?}",
        node.text_runs
    );
    let bytes = fig::export_fig(&doc).unwrap();
    let reopened = fig::import_fig_native(&bytes).unwrap();
    assert!(reopened.schema_version >= 27);
    reopened.validate().unwrap();
    let node = reopened.nodes.values().find(|n| n.kind == "text").unwrap();
    assert!(
        node.text_runs
            .iter()
            .any(|run| run.italic == Some(true) && run.start == 0 && run.end == 5)
    );

    let plain = import(json!({
        "type": "TEXT", "name": "Plain", "fontSize": 20,
        "textData": {"characters": "alpha beta"}
    }));
    assert!(
        plain.schema_version < 27,
        "plain text must not require italic schema 27: {}",
        plain.schema_version
    );
    plain.validate().unwrap();

    let style = json!({
        "fontId": "default", "fallbacks": [], "weight": 400, "lineHeight": 1.35,
        "letterSpacing": 0, "wrap": false, "align": "start", "direction": "auto"
    });
    let instance_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 27, "id": "instance-italic", "name": "Instance italic",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["master", "instance"]}],
        "nodes": {
            "master": {"id": "master", "kind": "frame", "name": "Master", "width": 100, "height": 40,
                "children": ["label"], "component": {"variants": {}, "properties": {}}},
            "label": {"id": "label", "kind": "text", "name": "Label", "width": 100, "height": 40,
                "text": "alpha", "fontSize": 16, "textStyle": style, "componentKey": "label"},
            "instance": {"id": "instance", "kind": "frame", "name": "Instance", "width": 100, "height": 40,
                "instance": {"componentId": "master", "propertyValues": {}, "overrides": {
                    "label": {"textRuns": [{"start": 0, "end": 5, "italic": true}]}
                }}}
        }
    }))
    .unwrap();
    instance_doc.validate().unwrap();
    let reopened = fig::import_fig_native(&fig::export_fig(&instance_doc).unwrap()).unwrap();
    assert!(reopened.schema_version >= 27, "{}", reopened.schema_version);
    reopened.validate().unwrap();
    let instance = reopened
        .nodes
        .values()
        .find(|n| n.name == "Instance")
        .unwrap();
    let run = instance
        .instance
        .as_ref()
        .unwrap()
        .overrides
        .values()
        .flat_map(|fields| fields["textRuns"].as_array().into_iter().flatten())
        .find(|run| run["start"] == json!(0) && run["end"] == json!(5))
        .unwrap();
    assert_eq!(run["italic"], json!(true));
}

#[test]
fn issue_3713_fig_import_keeps_instance_override_run_spacing_at_schema_21() {
    let style = json!({
        "fontId": "default", "fallbacks": [], "weight": 400, "lineHeight": 1.35,
        "letterSpacing": 0, "wrap": false, "align": "start", "direction": "auto"
    });
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 21, "id": "instance-spacing", "name": "Instance spacing",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["master", "spaced"]}],
        "nodes": {
            "master": {"id": "master", "kind": "frame", "name": "Master", "width": 100, "height": 40,
                "children": ["label"], "component": {"variants": {}, "properties": {}}},
            "label": {"id": "label", "kind": "text", "name": "Label", "width": 100, "height": 40,
                "text": "alpha", "fontSize": 16, "textStyle": style, "componentKey": "label"},
            "spaced": {"id": "spaced", "kind": "frame", "name": "Spaced", "width": 100, "height": 40,
                "instance": {"componentId": "master", "propertyValues": {}, "overrides": {
                    "label": {"textRuns": [{"start": 0, "end": 5, "lineHeight": 1.5}]}
                }}}
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let reopened = fig::import_fig_native(&fig::export_fig(&doc).unwrap()).unwrap();
    assert!(reopened.schema_version >= 21, "{}", reopened.schema_version);
    reopened.validate().unwrap();
    let spaced = reopened
        .nodes
        .values()
        .find(|n| n.name == "Spaced")
        .unwrap();
    let run = spaced
        .instance
        .as_ref()
        .unwrap()
        .overrides
        .values()
        .flat_map(|fields| fields["textRuns"].as_array().into_iter().flatten())
        .find(|run| run["start"] == json!(0) && run["end"] == json!(5))
        .unwrap();
    assert_eq!(run["lineHeight"], json!(1.5));
}

#[test]
fn issue_3710_fig_round_trip_preserves_explicit_instance_max_lines_clear() {
    let style = json!({
        "fontId": "default", "fallbacks": [], "weight": 400, "lineHeight": 1.35,
        "letterSpacing": 0, "wrap": true, "align": "start", "direction": "auto",
        "truncation": "ending", "maxLines": 1
    });
    let mut cleared = style.clone();
    cleared.as_object_mut().unwrap().remove("maxLines");
    let mut disabled = cleared.clone();
    disabled.as_object_mut().unwrap().remove("truncation");
    let mut two_lines = style.clone();
    two_lines["maxLines"] = json!(2);
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 37, "id": "cleared-max-lines", "name": "Cleared max lines",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff",
            "children": ["master", "cleared", "inherited", "two", "disabled"]}],
        "nodes": {
            "master": {"id": "master", "kind": "frame", "name": "Master", "width": 80, "height": 120,
                "children": ["label"], "component": {"variants": {}, "properties": {}}},
            "label": {"id": "label", "kind": "text", "name": "Label", "width": 80, "height": 120,
                "text": "Alpha bravo charlie delta echo foxtrot golf hotel", "fontSize": 20,
                "textStyle": style, "componentKey": "label"},
            "cleared": {"id": "cleared", "kind": "frame", "name": "Cleared", "width": 80, "height": 120,
                "instance": {"componentId": "master", "propertyValues": {}, "overrides": {
                    "label": {"textStyle": cleared}
                }}},
            "inherited": {"id": "inherited", "kind": "frame", "name": "Inherited", "width": 80, "height": 120,
                "instance": {"componentId": "master", "propertyValues": {}, "overrides": {
                    "label": {"text": "Alpha bravo charlie delta echo foxtrot golf hotel!"}
                }}},
            "two": {"id": "two", "kind": "frame", "name": "ExplicitTwo", "width": 80, "height": 120,
                "instance": {"componentId": "master", "propertyValues": {}, "overrides": {
                    "label": {"textStyle": two_lines}
                }}},
            "disabled": {"id": "disabled", "kind": "frame", "name": "Disabled", "width": 80, "height": 120,
                "instance": {"componentId": "master", "propertyValues": {}, "overrides": {
                    "label": {"textStyle": disabled}
                }}}
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let bytes = fig::export_fig(&doc).unwrap();
    let (tree, _, _) = fig::read_fig(&bytes).unwrap();
    let rows = tree["nodeChanges"].as_array().unwrap();
    let override_row = |name: &str| {
        let row = rows.iter().find(|row| row["name"] == name).unwrap();
        row["symbolData"]["symbolOverrides"]
            .as_array()
            .unwrap()
            .iter()
            .find(|ov| ov.get("textData").is_some())
            .unwrap()
    };
    let cleared_row = override_row("Cleared");
    assert_eq!(cleared_row["textTruncation"], json!("ENDING"));
    assert_eq!(cleared_row["maxLines"], json!(0));
    let inherited_row = override_row("Inherited");
    assert_eq!(inherited_row["textTruncation"], json!("ENDING"));
    assert_eq!(inherited_row["maxLines"], json!(1));
    let two_row = override_row("ExplicitTwo");
    assert_eq!(two_row["maxLines"], json!(2));
    let disabled_row = override_row("Disabled");
    assert_eq!(disabled_row["textTruncation"], json!("DISABLED"));
    assert!(disabled_row.get("maxLines").is_none());

    let mut reopened = fig::import_fig_native(&bytes).unwrap();
    reopened.validate().unwrap();
    let instance_ids: BTreeMap<String, String> = reopened
        .nodes
        .values()
        .filter(|node| node.instance.is_some())
        .map(|node| (node.name.clone(), node.id.clone()))
        .collect();
    futureox_design_kernel::components::resolve(&mut reopened).unwrap();
    let generated = |name: &str| {
        let owner = &instance_ids[name];
        reopened
            .nodes
            .values()
            .find(|node| {
                node.kind == "text"
                    && node
                        .instance_origin
                        .as_ref()
                        .is_some_and(|origin| &origin.owner == owner)
            })
            .unwrap()
    };
    let cleared_node = generated("Cleared");
    let cleared_style = cleared_node.text_style.as_ref().unwrap();
    assert_eq!(cleared_style.truncation, "ending");
    assert_eq!(cleared_style.max_lines, None);
    let inherited_style = generated("Inherited").text_style.as_ref().unwrap();
    assert_eq!(inherited_style.truncation, "ending");
    assert_eq!(inherited_style.max_lines, Some(1));
    assert_eq!(
        generated("ExplicitTwo")
            .text_style
            .as_ref()
            .unwrap()
            .max_lines,
        Some(2)
    );
    let disabled_style = generated("Disabled").text_style.as_ref().unwrap();
    assert!(disabled_style.truncation.is_empty());
    assert_eq!(disabled_style.max_lines, None);

    let mut fonts = futureox_design_kernel::font::Fonts::new();
    fonts
        .load(
            &std::fs::read(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
            ))
            .unwrap(),
        )
        .unwrap();
    let cleared_layout = fonts.node_layout(cleared_node, Some(80.)).unwrap();
    let inherited_layout = fonts
        .node_layout(generated("Inherited"), Some(80.))
        .unwrap();
    assert!(
        cleared_layout.lines.len() > 1,
        "cleared maxLines should wrap into multiple lines, got {}",
        cleared_layout.lines.len()
    );
    assert_eq!(
        inherited_layout.lines.len(),
        1,
        "control instance still inherits the component cap"
    );
}

fn list_metadata_fonts() -> Fonts {
    let mut fonts = Fonts::new();
    fonts
        .load(
            &std::fs::read(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
            ))
            .unwrap(),
        )
        .unwrap();
    fonts
}

fn list_metadata_node(text: &str, style: Value) -> Node {
    serde_json::from_value(json!({
        "id": "t", "kind": "text", "text": text, "fontSize": 20,
        "width": 400, "height": 800, "textStyle": style,
        "fills": [{"kind": "solid", "color": "#112233"}]
    }))
    .unwrap()
}

fn list_paragraph(value: TextParagraph) -> TextRun {
    TextRun {
        paragraph: Some(value),
        ..TextRun::default()
    }
}

#[test]
fn ordered_start_offset_and_explicit_restart_numbers_follow_paragraph_metadata() {
    let fonts = list_metadata_fonts();
    let mut n = list_metadata_node("One\nTwo\nThree\nFour", json!({"list": "ordered"}));
    n.text_runs = vec![
        TextRun {
            start: 0,
            end: 3,
            ..list_paragraph(TextParagraph {
                list: "ordered".into(),
                list_start_offset: Some(5),
                is_first_line_of_list: Some(true),
                ..TextParagraph::default()
            })
        },
        TextRun {
            start: 8,
            end: 13,
            ..list_paragraph(TextParagraph {
                list: "ordered".into(),
                list_start_offset: Some(1),
                is_first_line_of_list: Some(true),
                ..TextParagraph::default()
            })
        },
    ]
    .into();
    let layout = fonts.node_layout(&n, None).unwrap();
    let markers: Vec<_> = layout
        .list_markers
        .iter()
        .map(|m| m.text.as_str())
        .collect();
    assert_eq!(markers, ["5.", "6.", "1.", "2."]);
}

#[test]
fn checklist_draws_checked_and_unchecked_markers() {
    let fonts = list_metadata_fonts();
    let mut n = list_metadata_node("Todo\nDone", json!({"list": "checklist"}));
    n.text_runs = vec![TextRun {
        start: 5,
        end: 9,
        ..list_paragraph(TextParagraph {
            list: "checklist".into(),
            checklist_checked: Some(true),
            ..TextParagraph::default()
        })
    }]
    .into();
    let layout = fonts.node_layout(&n, None).unwrap();
    let markers: Vec<_> = layout
        .list_markers
        .iter()
        .map(|m| m.text.as_str())
        .collect();
    assert_eq!(markers, ["\u{2610}", "\u{2611}"]);
}

#[test]
fn fig_transform_repeat_host_round_trips_without_wrapper_and_keeps_radial_pivot() {
    let id = |local: u32| json!({"sessionID": 1, "localID": local});
    let parent = |local: u32, position: &str| json!({"guid": id(local), "position": position});
    let input = json!({"nodeChanges": [
        {"guid": id(1), "type": "DOCUMENT", "documentColorProfile": "SRGB"},
        {"guid": id(2), "type": "CANVAS", "parentIndex": {"guid": id(1), "position": "a"}},
        {"guid": id(10), "type": "TRANSFORM", "name": "Radial Repeater", "parentIndex": parent(2, "a"),
            "size": {"x": 637.0, "y": 637.0},
            "transformModifiers": [{
                "type": "REPEAT", "visible": true, "repeatType": "RADIAL", "count": 12, "order": "FORWARD"
            }]},
        {"guid": id(11), "type": "RECTANGLE", "name": "Tile", "parentIndex": parent(10, "a"),
            "size": {"x": 16.0, "y": 16.0}},
        {"guid": id(20), "type": "TRANSFORM", "name": "Two Modifiers", "parentIndex": parent(2, "b"),
            "size": {"x": 200.0, "y": 100.0},
            "transform": {"m00": 2.0, "m01": 0.0, "m02": 10.0, "m10": 0.0, "m11": 2.0, "m12": 20.0},
            "transformModifiers": [
                {"type": "REPEAT", "visible": true, "repeatType": "LINEAR", "axis": "X", "count": 4,
                    "offset": {"x": 30.0, "y": 0.0}, "unitType": "PIXELS", "order": "FORWARD"},
                {"type": "REPEAT", "visible": true, "repeatType": "RADIAL", "count": 8, "order": "REVERSE"}
            ]},
        {"guid": id(21), "type": "RECTANGLE", "name": "Dot", "parentIndex": parent(20, "a"),
            "size": {"x": 10.0, "y": 10.0}}
    ]});
    let doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![]).unwrap();
    doc.validate().unwrap();
    let node_count = doc.nodes.len();
    let archive = fig::export_fig(&doc).unwrap();
    let (exported, _, _) = fig::read_fig(&archive).unwrap();
    let rows = exported["nodeChanges"].as_array().unwrap();
    let transforms: Vec<&Value> = rows
        .iter()
        .filter(|row| row["type"] == "TRANSFORM")
        .collect();
    assert_eq!(
        transforms.len(),
        2,
        "host TRANSFORM nodes must not get wrapper layers"
    );
    let radial = transforms
        .iter()
        .find(|row| row["name"] == "Radial Repeater")
        .unwrap();
    assert_eq!(radial["size"], json!({"x": 637.0, "y": 637.0}));
    assert_eq!(radial["transformModifiers"].as_array().unwrap().len(), 1);
    assert_eq!(radial["transformModifiers"][0]["repeatType"], "RADIAL");
    let two = transforms
        .iter()
        .find(|row| row["name"] == "Two Modifiers")
        .unwrap();
    assert_eq!(two["size"], json!({"x": 200.0, "y": 100.0}));
    let modifiers = two["transformModifiers"].as_array().unwrap();
    assert_eq!(modifiers.len(), 2);
    assert_eq!(modifiers[0]["repeatType"], "LINEAR");
    assert!((modifiers[0]["offset"]["x"].as_f64().unwrap() - 30.0).abs() < 1e-9);
    assert_eq!(modifiers[1]["repeatType"], "RADIAL");
    assert_eq!(modifiers[1]["order"], "REVERSE");
    let reopened = fig::import_fig_native(&archive).unwrap();
    assert_eq!(reopened.nodes.len(), node_count);
    let radial_host = reopened
        .nodes
        .values()
        .find(|node| node.name == "Radial Repeater")
        .unwrap();
    assert_eq!(radial_host.kind, "group");
    assert_eq!(radial_host.width, 637.0);
    let tile = &reopened.nodes[&radial_host.children[0]];
    let repeat = tile.repeat.as_ref().expect("radial repeat on child");
    assert!((repeat.pivot.x - 318.5).abs() < 1e-6);
    assert!((repeat.pivot.y - 318.5).abs() < 1e-6);
}

#[test]
fn fig_variant_name_axis_order_survives_roundtrip() {
    let id = |local: u32| json!({"sessionID": 1, "localID": local});
    let parent = |local: u32, position: &str| json!({"guid": id(local), "position": position});
    let input = json!({"nodeChanges": [
        {"guid": id(1), "type": "DOCUMENT", "documentColorProfile": "SRGB"},
        {"guid": id(2), "type": "CANVAS", "parentIndex": {"guid": id(1), "position": "a"}},
        {"guid": id(3), "type": "COMPONENT_SET", "name": "Control", "parentIndex": parent(2, "a"),
            "size": {"x": 200.0, "y": 80.0}},
        {"guid": id(4), "type": "SYMBOL", "name": "Type=Segmented, State=Selected Default",
            "parentIndex": parent(3, "a"), "size": {"x": 80.0, "y": 24.0}, "componentKey": "seg"},
        {"guid": id(5), "type": "SYMBOL", "name": "State=Default, Type=Input",
            "parentIndex": parent(3, "b"), "size": {"x": 80.0, "y": 24.0}, "componentKey": "inp"}
    ]});
    let doc = fig::document_from_canvas(&input, BTreeMap::new(), vec![]).unwrap();
    assert_eq!(
        doc.nodes["fig-1-4"].component.as_ref().unwrap().variants["Type"],
        "Segmented"
    );
    let archive = fig::export_fig(&doc).unwrap();
    let (tree, _, _) = fig::read_fig(&archive).unwrap();
    let rows = tree["nodeChanges"].as_array().unwrap();
    let symbol = |local: u32| rows.iter().find(|row| row["guid"] == id(local)).unwrap();
    assert_eq!(symbol(4)["name"], "Type=Segmented, State=Selected Default");
    assert_eq!(symbol(5)["name"], "State=Default, Type=Input");
    let reopened = fig::import_fig_native(&archive).unwrap();
    let second = fig::export_fig(&reopened).unwrap();
    let (tree, _, _) = fig::read_fig(&second).unwrap();
    let rows = tree["nodeChanges"].as_array().unwrap();
    let symbol = |local: u32| rows.iter().find(|row| row["guid"] == id(local)).unwrap();
    assert_eq!(symbol(4)["name"], "Type=Segmented, State=Selected Default");
    assert_eq!(symbol(5)["name"], "State=Default, Type=Input");
}

#[test]
fn fig_archive_metadata_includes_client_meta_and_developer_links() {
    let doc = import(json!({}));
    let archive = fig::export_fig(&doc).unwrap();
    let files = futureox_design_kernel::interop::read_zip_public(&archive).unwrap();
    let meta: Value = serde_json::from_slice(&files["meta.json"]).unwrap();
    assert_eq!(meta["developer_related_links"], json!([]));
    let client = &meta["client_meta"];
    for key in ["r", "g", "b", "a"] {
        assert!(client["background_color"][key].is_number());
    }
    assert!(client["thumbnail_size"]["width"].as_u64().unwrap() > 0);
    assert!(client["thumbnail_size"]["height"].as_u64().unwrap() > 0);
    for key in ["x", "y", "width", "height"] {
        assert!(client["render_coordinates"][key].is_number());
    }
}

#[test]
fn issue_6105_fig_roundtrip_preserves_extrusion_path_offset_relative_baseline_and_stack_order() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 43, "id": "issue-6105", "name": "Issue 6105",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": [
            "stack", "rel", "card", "vec", "txt"
        ]}],
        "nodes": {
            "stack": {"id": "stack", "name": "Stack", "kind": "frame", "width": 200, "height": 80,
                "children": ["sa", "sb"],
                "layout": {"mode": "horizontal", "gap": 0, "padding": [0, 0, 0, 0],
                    "reverseFlow": true, "stackingOrder": "last-on-top"}},
            "sa": {"id": "sa", "name": "A", "kind": "rectangle", "width": 20, "height": 20},
            "sb": {"id": "sb", "name": "B", "kind": "rectangle", "width": 20, "height": 20},
            "rel": {"id": "rel", "name": "Rel", "kind": "frame", "width": 200, "height": 100,
                "children": ["child"], "layout": {"mode": "horizontal", "gap": 0, "padding": [0, 0, 0, 0]}},
            "child": {"id": "child", "name": "Child", "kind": "rectangle", "width": 20, "height": 20,
                "sizing": {"width": "relative", "widthRatio": 0.5, "height": "relative", "heightRatio": 0.4}},
            "card": {"id": "card", "name": "Card", "kind": "rectangle", "width": 80, "height": 60,
                "fills": [{"kind": "solid", "color": "#3b82f6"}],
                "spatial": {"pose": {"rotateX": 10, "rotateY": 20, "rotateZ": 0, "depth": 5,
                    "origin": [0.5, 0.5], "backfaceVisible": true, "visible": true,
                    "extrusion": {"depth": 12, "color": "#ff0000", "lighting": 0.5}}}},
            "vec": {"id": "vec", "name": "Vec", "kind": "vector", "width": 80, "height": 40,
                "pathOffset": 8, "fills": [{"kind": "solid", "color": "#00ff00"}],
                "network": {"vertices": [{"id": "v0", "x": 0, "y": 0}, {"id": "v1", "x": 80, "y": 0},
                    {"id": "v2", "x": 80, "y": 40}, {"id": "v3", "x": 0, "y": 40}],
                    "edges": [{"id": "e0", "from": "v0", "to": "v1"}, {"id": "e1", "from": "v1", "to": "v2"},
                        {"id": "e2", "from": "v2", "to": "v3"}, {"id": "e3", "from": "v3", "to": "v0"}],
                    "fillRule": "nonzero"}},
            "txt": {"id": "txt", "name": "Txt", "kind": "text", "width": 120, "height": 30,
                "text": "abc", "fontSize": 16,
                "textRuns": [{"start": 0, "end": 1}, {"start": 1, "end": 3, "baselineOffset": 6}]}
        }
    })).unwrap();
    doc.validate().unwrap();
    let archive = fig::export_fig(&doc).unwrap();
    let reopened = fig::import_fig_native(&archive).unwrap();
    reopened.validate().unwrap();
    assert_eq!(reopened.schema_version, 43);
    let stack = reopened.nodes.values().find(|n| n.name == "Stack").unwrap();
    let layout = stack.layout.as_ref().unwrap();
    assert!(layout.reverse_flow);
    assert_eq!(layout.stacking_order, Some(futureox_design_kernel::layout::StackingOrder::LastOnTop));
    assert_eq!(
        stack.children.iter().map(|id| reopened.nodes[id].name.as_str()).collect::<Vec<_>>(),
        vec!["A", "B"]
    );
    let child = reopened.nodes.values().find(|n| n.name == "Child").unwrap();
    let sizing = child.sizing.as_ref().unwrap();
    assert_eq!(sizing.width, futureox_design_kernel::layout::SizeMode::Relative);
    assert_eq!(sizing.width_ratio, Some(0.5));
    assert_eq!(sizing.height, futureox_design_kernel::layout::SizeMode::Relative);
    assert_eq!(sizing.height_ratio, Some(0.4));
    let card = reopened.nodes.values().find(|n| n.name == "Card").unwrap();
    let extrusion = card.spatial.as_ref().unwrap().pose.as_ref().unwrap().extrusion.as_ref().unwrap();
    assert_eq!(extrusion.depth, 12.);
    assert_eq!(extrusion.color.as_deref(), Some("#ff0000"));
    assert_eq!(extrusion.lighting, Some(0.5));
    let vec = reopened.nodes.values().find(|n| n.name == "Vec").unwrap();
    assert_eq!(vec.path_offset, 8.);
    let txt = reopened.nodes.values().find(|n| n.name == "Txt").unwrap();
    assert_eq!(txt.text_runs[1].baseline_offset, Some(6.));
}

#[test]
fn issue_6105_arrow_equilateral_matches_triangle_and_special_markers_stay_fail_closed() {
    let doc = import(json!({
        "strokeCap": "ARROW_EQUILATERAL",
        "strokePaints": [{"type": "SOLID", "color": {"r": 0, "g": 0, "b": 0, "a": 1}}]
    }));
    assert_eq!(
        doc.nodes["fig-1-3"].strokes[0].end_marker,
        futureox_design_kernel::stroke::Marker::Triangle
    );
    let marker_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 8, "id": "markers", "name": "Markers",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["r"]}],
        "nodes": {"r": {"id": "r", "kind": "rectangle", "width": 40, "height": 30,
            "strokes": [{"paint": {"kind": "solid", "color": "#000000"}, "width": 2,
                "cap": "butt", "endMarker": "square"}]}}
    })).unwrap();
    marker_doc.validate().unwrap();
    assert!(fig::export_fig(&marker_doc).is_err(), "unrepresented shape marker must not silently drop");
    let vector_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 8, "id": "vm", "name": "Vector markers",
        "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["v"]}],
        "nodes": {"v": {"id": "v", "kind": "vector", "width": 40, "height": 30,
            "network": {"vertices": [{"id": "v0", "x": 0, "y": 0}, {"id": "v1", "x": 40, "y": 20}],
                "edges": [{"id": "e", "from": "v0", "to": "v1"}], "fillRule": "nonzero"},
            "strokes": [{"paint": {"kind": "solid", "color": "#000000"}, "width": 2,
                "cap": "butt", "startMarker": "square", "endMarker": "reversed-triangle"}]}}
    })).unwrap();
    vector_doc.validate().unwrap();
    let bytes = fig::export_fig(&vector_doc).expect("open vector markers archive losslessly");
    let reopened = fig::import_fig_native(&bytes).unwrap();
    let vector = reopened.nodes.values().find(|node| node.kind == "vector").unwrap();
    let stroke = &vector.strokes[0];
    assert_eq!(stroke.start_marker, futureox_design_kernel::stroke::Marker::Square);
    assert_eq!(stroke.end_marker, futureox_design_kernel::stroke::Marker::ReversedTriangle);
}

#[test]
fn issue_6105_sketch_roundtrip_preserves_sticky_scroll_and_path_offset() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 43, "id": "sketch-6105", "name": "Sketch 6105",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["frame"]}],
        "nodes": {
            "frame": {"id": "frame", "name": "Frame", "kind": "frame", "width": 200, "height": 200,
                "children": ["child"]},
            "child": {"id": "child", "name": "Child", "kind": "vector", "width": 80, "height": 40,
                "pathOffset": 10, "stickyScroll": true,
                "fills": [{"kind": "solid", "color": "#00ff00"}],
                "network": {"vertices": [{"id": "v0", "x": 0, "y": 0}, {"id": "v1", "x": 80, "y": 0},
                    {"id": "v2", "x": 80, "y": 40}, {"id": "v3", "x": 0, "y": 40}],
                    "edges": [{"id": "e0", "from": "v0", "to": "v1"}, {"id": "e1", "from": "v1", "to": "v2"},
                        {"id": "e2", "from": "v2", "to": "v3"}, {"id": "e3", "from": "v3", "to": "v0"}],
                    "fillRule": "nonzero"}}
        }
    })).unwrap();
    doc.validate().unwrap();
    let (bytes, notices) = futureox_design_kernel::interop::export_sketch_report(&doc).unwrap();
    assert!(
        notices.iter().any(|note| note.contains("pathOffset-in-userInfo"))
            && notices.iter().any(|note| note.contains("stickyScroll-in-userInfo")),
        "losses must be disclosed: {notices:?}"
    );
    let reopened = futureox_design_kernel::interop::import_sketch_report(&bytes).unwrap().document;
    reopened.validate().unwrap();
    let child = reopened.nodes.values().find(|n| n.name == "Child").unwrap();
    assert_eq!(child.path_offset, 10.);
    assert_eq!(child.sticky_scroll, Some(true));
    assert!(reopened.schema_version >= 39);
}

#[test]
fn issue_6105_sketch_baked_keeps_nonuniform_corners_scales_container_radii_and_clears_arc() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 43, "id": "bake-6105", "name": "Bake 6105",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["skew", "holder", "arc"]}],
        "nodes": {
            "skew": {"id": "skew", "name": "SkewRect", "kind": "rectangle", "width": 80, "height": 40,
                "transform": [1.5, 0.25, 0.0, 1.0, 50.0, 50.0], "radii": [20, 20, 0, 0],
                "fills": [{"kind": "solid", "color": "#3b82f6"}]},
            "holder": {"id": "holder", "name": "Holder", "kind": "frame", "width": 40, "height": 40,
                "transform": [2.0, 0.0, 0.0, 2.0, 100.0, 50.0], "radii": [5, 6, 7, 8],
                "children": ["inner"], "fills": [{"kind": "solid", "color": "#ffffff"}]},
            "inner": {"id": "inner", "name": "Inner", "kind": "rectangle", "width": 40, "height": 40,
                "fills": [{"kind": "solid", "color": "#0000ff"}]},
            "arc": {"id": "arc", "name": "Arc", "kind": "ellipse", "width": 40, "height": 40,
                "arc": {"startAngle": 0.118, "sweepAngle": -4.126, "innerRadius": 0.0},
                "fills": [{"kind": "solid", "color": "#00aa00"}]}
        }
    })).unwrap();
    doc.validate().unwrap();
    let (bytes, baked, _) =
        futureox_design_kernel::interop::export_sketch_baked_report(&doc, Default::default())
            .expect("baked export");
    assert!(baked >= 3);
    let reopened = futureox_design_kernel::interop::import_sketch_report(&bytes).unwrap().document;
    reopened.validate().unwrap();
    let skew = reopened.nodes.values().find(|n| n.name == "SkewRect").unwrap();
    let has_curves = skew
        .network
        .as_ref()
        .is_some_and(|network| network.edges.iter().any(|edge| edge.c1.is_some() || edge.c2.is_some()))
        || skew
            .vector_geometry
            .as_ref()
            .is_some_and(|geometry| geometry.fill.iter().any(|curve| matches!(curve, futureox_design_kernel::vector_geometry::Curve::Cubic(_))));
    assert!(has_curves, "non-uniform rectangle corners must keep curves");
    let holder = reopened.nodes.values().find(|n| n.name == "Holder").unwrap();
    assert_eq!(holder.radii, [10., 12., 14., 16.]);
    let arc = reopened.nodes.values().find(|n| n.name == "Arc").unwrap();
    assert_eq!(arc.kind, "vector");
    assert!(arc.arc.is_none(), "baked ellipse arc must clear its parametric arc");
}

#[test]
fn issue_7209_vector_fig_source_stroke_roundtrip_preserves_explicit_geometry_and_pixels() {
    let input = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/vector.fig"
    );
    let source = futureox_design_kernel::interop::import_fig(input).expect("import vector.fig");
    source.validate().expect("source vector.fig validates");
    let source_stroke = source
        .nodes
        .values()
        .find(|n| n.name == "Source stroke")
        .expect("Source stroke node");
    let source_vg = source_stroke
        .vector_geometry
        .as_ref()
        .expect("Source stroke has explicit vector_geometry");
    assert!(source_vg.fill.is_empty(), "Source stroke fill is empty");
    let (_, source_stroke_path) = source_vg.paths().unwrap();
    assert_eq!(source_stroke_path.commands.len(), 83);
    assert!(source_stroke.network.is_none());

    let exported = fig::export_fig(&source).expect("strict export_fig");
    let reopened =
        futureox_design_kernel::interop::import_fig(&exported).expect("cold import exported fig");
    reopened.validate().expect("reopened vector.fig validates");
    assert_eq!(reopened.nodes.len(), source.nodes.len());

    let reopened_stroke = reopened
        .nodes
        .values()
        .find(|n| n.name == "Source stroke")
        .expect("reopened Source stroke");
    assert!(
        reopened_stroke.network.is_none(),
        "Source stroke must not be replaced by a vector network on FIG roundtrip"
    );
    let reopened_vg = reopened_stroke
        .vector_geometry
        .as_ref()
        .expect("Source stroke must keep explicit vector_geometry");
    assert!(
        reopened_vg.fill.is_empty(),
        "Source stroke fill must stay empty (got {} curves)",
        reopened_vg.fill.len()
    );
    let (_, reopened_stroke_path) = reopened_vg.paths().unwrap();
    assert_eq!(
        reopened_stroke_path.commands.len(),
        source_stroke_path.commands.len(),
        "Source stroke command count must match source"
    );

    let render_frame = |doc: &Document| -> Vec<u8> {
        let mut engine = Engine::new();
        engine
            .load_document(&serde_json::to_string(doc).unwrap())
            .unwrap();
        engine
            .render(&RenderOptions {
                page_id: doc.pages[0].id.clone(),
                width: 192,
                height: 192,
                view: View {
                    x: -116.5 - 96.0,
                    y: -83.0 - 96.0,
                    zoom: 1.0,
                },
                transparent: true,
                grid: false,
                pixel_preview: None,
                animation: None,
                raster_profile: RasterProfile::Analytic,
                interactive_effects: false,
                checkerboard: false,
            })
            .unwrap()
    };
    let src_rgba = render_frame(&source);
    let re_rgba = render_frame(&reopened);
    let diff_pixels = src_rgba
        .chunks_exact(4)
        .zip(re_rgba.chunks_exact(4))
        .filter(|(a, b)| a != b)
        .count();
    assert_eq!(
        diff_pixels, 0,
        "vector.fig FIG strict roundtrip must produce 0/36864 pixel diff (got {diff_pixels})"
    );
}

#[test]
fn issue_7209_coexisting_branched_network_remains_editable_and_stroke_only_override_roundtrips() {
    let input = include_bytes!(
        "../../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/vector.fig"
    );
    let mut doc = futureox_design_kernel::interop::import_fig(input).expect("import vector.fig");
    // Add an editable 3-edge branched hub network with cubic Bezier handles alongside Source stroke.
    let branched: Node = serde_json::from_value(json!({
        "id": "branched-hub",
        "kind": "vector",
        "name": "Branched Hub",
        "width": 100.0,
        "height": 100.0,
        "transform": [1.0, 0.0, 0.0, 1.0, 200.0, 0.0],
        "fills": [],
        "strokes": [{"paint": {"kind": "solid", "color": "#111111"}, "width": 2.0}],
        "network": {
            "vertices": [
                {"id": "v0", "x": 50.0, "y": 50.0},
                {"id": "v1", "x": 10.0, "y": 10.0},
                {"id": "v2", "x": 90.0, "y": 10.0},
                {"id": "v3", "x": 50.0, "y": 95.0}
            ],
            "edges": [
                {"id": "e0", "from": "v0", "to": "v1", "c1": {"x": 35.0, "y": 20.0}, "c2": {"x": 20.0, "y": 25.0}},
                {"id": "e1", "from": "v0", "to": "v2", "c1": {"x": 65.0, "y": 20.0}, "c2": {"x": 80.0, "y": 25.0}},
                {"id": "e2", "from": "v0", "to": "v3"}
            ],
            "fillRule": "nonzero"
        }
    }))
    .unwrap();
    doc.nodes.insert(branched.id.clone(), branched);
    doc.pages[0].children.push("branched-hub".into());
    doc.validate().unwrap();

    let exported = fig::export_fig(&doc).expect("export mixed stroke-only + branched network");
    let reopened = futureox_design_kernel::interop::import_fig(&exported).expect("reimport");
    reopened.validate().unwrap();

    let re_stroke = reopened
        .nodes
        .values()
        .find(|n| n.name == "Source stroke")
        .unwrap();
    assert!(re_stroke.network.is_none());
    assert!(re_stroke.vector_geometry.as_ref().unwrap().fill.is_empty());

    let re_hub = reopened
        .nodes
        .values()
        .find(|n| n.name == "Branched Hub")
        .expect("reopened Branched Hub");
    assert!(
        re_hub.vector_geometry.is_none(),
        "editable branched network must not be flattened to vectorGeometry"
    );
    let net = re_hub
        .network
        .as_ref()
        .expect("Branched Hub must stay an editable network");
    assert_eq!(net.vertices.len(), 4);
    assert_eq!(net.edges.len(), 3);
    assert!(net.edges.iter().any(|e| e.c1.is_some() && e.c2.is_some()));

    // Verify stroke-only vectorGeometry inside a component instance override also roundtrips cleanly.
    let stroke_only_vg = re_stroke.vector_geometry.clone().unwrap();
    let ov_doc: Document = serde_json::from_value(json!({
        "schemaVersion": 43,
        "id": "doc-7209-ov",
        "name": "Override 7209",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["master", "inst"]}],
        "nodes": {
            "master": {
                "id": "master", "kind": "frame", "name": "Master", "width": 100.0, "height": 100.0,
                "component": {"variants": {}, "properties": {}},
                "children": ["vec"]
            },
            "vec": {
                "id": "vec", "kind": "vector", "name": "Vec", "width": 100.0, "height": 100.0,
                "componentKey": "vec-key",
                "fills": [],
                "strokes": [{"paint": {"kind": "solid", "color": "#000000"}, "width": 2.0}],
                "network": {
                    "vertices": [{"id": "v0", "x": 0.0, "y": 0.0}, {"id": "v1", "x": 40.0, "y": 40.0}],
                    "edges": [{"id": "e0", "from": "v0", "to": "v1"}],
                    "fillRule": "nonzero"
                }
            },
            "inst": {
                "id": "inst", "kind": "frame", "name": "Inst", "width": 100.0, "height": 100.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 140.0, 0.0],
                "instance": {
                    "componentId": "master",
                    "overrides": {
                        "vec-key": {
                            "vectorGeometry": serde_json::to_value(stroke_only_vg.as_ref()).unwrap()
                        }
                    },
                    "propertyValues": {}
                }
            }
        }
    }))
    .unwrap();
    ov_doc.validate().unwrap();
    let ov_bytes = fig::export_fig(&ov_doc).expect("export stroke-only vectorGeometry override");
    let ov_files = futureox_design_kernel::interop::read_zip_public(&ov_bytes).unwrap();
    let decoded = fig::decode_canvas(&ov_files["canvas.fig"]).unwrap();
    let inst_change = decoded
        .get("nodeChanges")
        .and_then(Value::as_array)
        .unwrap()
        .iter()
        .find(|c| c.get("name").and_then(Value::as_str) == Some("Inst"))
        .expect("exported Inst change");
    let sym_ov = inst_change["symbolData"]["symbolOverrides"]
        .as_array()
        .expect("symbolOverrides");
    let vec_ov = sym_ov
        .iter()
        .find(|o| o.get("vectorData").is_some())
        .expect("vectorData override entry");
    assert!(
        vec_ov
            .get("fillGeometry")
            .and_then(Value::as_array)
            .is_some_and(|arr| !arr.is_empty()),
        "stroke-only vectorGeometry override must emit explicit empty fillGeometry"
    );
}

fn render_doc_rgba(doc: &Document, width: u32, height: u32) -> Vec<u8> {
    let mut engine = Engine::new();
    engine
        .load_document(&serde_json::to_string(doc).unwrap())
        .unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": doc.pages[0].id,
        "width": width,
        "height": height,
        "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
        "transparent": false
    }))
    .unwrap();
    engine.render(&options).unwrap()
}

fn rgba_at(pixels: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
    let idx = ((y * width + x) * 4) as usize;
    [pixels[idx], pixels[idx + 1], pixels[idx + 2], pixels[idx + 3]]
}

fn count_diff_pixels(a: &[u8], b: &[u8]) -> usize {
    assert_eq!(a.len(), b.len());
    a.chunks_exact(4)
        .zip(b.chunks_exact(4))
        .filter(|(pa, pb)| pa != pb)
        .count()
}

#[test]
fn issue_7350_fig_export_preserves_subpath_union_override_with_zero_pixel_diff() {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 16,
        "id": "issue-7350",
        "name": "Issue 7350 Repro",
        "pages": [{
            "id": "page-1",
            "name": "Page 1",
            "background": "#faf9f3",
            "children": ["frame"]
        }],
        "nodes": {
            "frame": {
                "id": "frame",
                "kind": "frame",
                "name": "Frame",
                "width": 800.0,
                "height": 400.0,
                "fills": [{"id": "bg", "kind": "solid", "color": "#faf9f3"}],
                "children": ["combined"]
            },
            "combined": {
                "id": "combined",
                "kind": "vector",
                "name": "Combined Shape",
                "transform": [1.0, 0.0, 0.0, 1.0, 400.0, 80.0],
                "width": 241.0,
                "height": 140.0,
                "booleanOperation": "subtract",
                "fills": [{"id": "fill", "kind": "solid", "color": "#3c6eb5"}],
                "children": ["rect", "ellipse"]
            },
            "rect": {
                "id": "rect",
                "kind": "rectangle",
                "name": "Rect",
                "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                "width": 180.0,
                "height": 140.0,
                "fills": [{"id": "rf", "kind": "solid", "color": "#3c6eb5"}]
            },
            "ellipse": {
                "id": "ellipse",
                "kind": "ellipse",
                "name": "Ellipse",
                "transform": [1.0, 0.0, 0.0, 1.0, 161.0, 48.0],
                "width": 80.0,
                "height": 60.0,
                "booleanOperandOperation": "union",
                "fills": [{"id": "ef", "kind": "solid", "color": "#3c6eb5"}]
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();

    let before = render_doc_rgba(&doc, 800, 400);
    // Exact issue #7350 sample coordinate (600, 150) lies inside the right
    // protruding arc of the ellipse (x in [561..641], y in [128..188]).
    assert_eq!(
        rgba_at(&before, 800, 600, 150),
        [60, 110, 181, 255],
        "before export, protruding ellipse arc must be painted blue"
    );

    let archive = fig::export_fig(&doc).expect("strict .fig export must succeed");
    let (raw, _, _) = fig::read_fig(&archive).unwrap();
    let combined_change = raw["nodeChanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c.get("name").and_then(Value::as_str) == Some("Combined Shape"))
        .expect("exported Combined Shape");
    assert_eq!(combined_change["type"], "BOOLEAN_OPERATION");
    assert_eq!(combined_change["booleanOperation"], "UNION");

    let reopened = fig::import_fig_native(&archive).expect("re-import .fig");
    reopened.validate().unwrap();
    let reopened_combined = reopened
        .nodes
        .values()
        .find(|n| n.name == "Combined Shape")
        .expect("reopened Combined Shape");
    assert_eq!(
        reopened_combined.boolean_operation,
        Some(futureox_design_kernel::boolean::Operation::Union)
    );
    let reopened_ellipse = reopened
        .nodes
        .values()
        .find(|n| n.name == "Ellipse")
        .expect("reopened Ellipse");
    assert!((reopened_ellipse.transform.0[4] - 161.0).abs() < 1e-3);
    assert!((reopened_ellipse.transform.0[5] - 48.0).abs() < 1e-3);

    let after = render_doc_rgba(&reopened, 800, 400);
    assert_eq!(
        rgba_at(&after, 800, 600, 150),
        [60, 110, 181, 255],
        "after .fig round-trip, protruding ellipse arc must remain blue instead of becoming a cutout"
    );
    assert_eq!(
        count_diff_pixels(&before, &after),
        0,
        "full 800x400 frame must have 0 CPU pixel diff after .fig export and re-import"
    );
}

#[test]
fn issue_7350_fig_export_mixed_and_none_subpath_booleans_roundtrip_with_zero_pixel_diff() {
    let cases = [
        (
            "mixed-3-operand-union-then-subtract",
            "subtract",
            json!([
                {"id": "c0", "kind": "rectangle", "name": "Base", "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], "width": 160.0, "height": 140.0, "fills": [{"id": "f0", "kind": "solid", "color": "#3c6eb5"}]},
                {"id": "c1", "kind": "ellipse", "name": "Add", "transform": [1.0, 0.0, 0.0, 1.0, 120.0, 30.0], "width": 100.0, "height": 80.0, "booleanOperandOperation": "union", "fills": [{"id": "f1", "kind": "solid", "color": "#3c6eb5"}]},
                {"id": "c2", "kind": "rectangle", "name": "Hole", "transform": [1.0, 0.0, 0.0, 1.0, 60.0, 45.0], "width": 80.0, "height": 50.0, "booleanOperandOperation": "subtract", "fills": [{"id": "f2", "kind": "solid", "color": "#3c6eb5"}]}
            ]),
            // Inside union protrusion (x=40+190=230, y=40+70=110) -> blue; inside hole (x=40+100=140, y=40+70=110) -> bg
            (230u32, 110u32, [60u8, 110, 181, 255], 140u32, 110u32, [250u8, 249, 243, 255]),
        ),
        (
            "mixed-4-operand-union-subtract-intersect",
            "union",
            json!([
                {"id": "c0", "kind": "rectangle", "name": "Base", "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], "width": 160.0, "height": 140.0, "fills": [{"id": "f0", "kind": "solid", "color": "#3c6eb5"}]},
                {"id": "c1", "kind": "ellipse", "name": "Add", "transform": [1.0, 0.0, 0.0, 1.0, 120.0, 30.0], "width": 100.0, "height": 80.0, "booleanOperandOperation": "union", "fills": [{"id": "f1", "kind": "solid", "color": "#3c6eb5"}]},
                {"id": "c2", "kind": "rectangle", "name": "Hole", "transform": [1.0, 0.0, 0.0, 1.0, 60.0, 45.0], "width": 50.0, "height": 50.0, "booleanOperandOperation": "subtract", "fills": [{"id": "f2", "kind": "solid", "color": "#3c6eb5"}]},
                {"id": "c3", "kind": "rectangle", "name": "Clip", "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 20.0], "width": 190.0, "height": 100.0, "booleanOperandOperation": "intersect", "fills": [{"id": "f3", "kind": "solid", "color": "#3c6eb5"}]}
            ]),
            // Inside clip & union (x=40+170=210, y=40+70=110) -> blue; outside clip (x=40+10=50, y=40+10=50) -> bg
            (210u32, 110u32, [60u8, 110, 181, 255], 50u32, 50u32, [250u8, 249, 243, 255]),
        ),
        (
            "operand-none-all-compound-evenodd",
            "subtract",
            json!([
                {"id": "c0", "kind": "rectangle", "name": "Base", "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], "width": 160.0, "height": 140.0, "fills": [{"id": "f0", "kind": "solid", "color": "#3c6eb5"}]},
                {"id": "c1", "kind": "rectangle", "name": "Inner", "transform": [1.0, 0.0, 0.0, 1.0, 40.0, 40.0], "width": 80.0, "height": 60.0, "booleanOperandOperation": "none", "fills": [{"id": "f1", "kind": "solid", "color": "#3c6eb5"}]}
            ]),
            // Ring outside inner (x=40+20=60, y=40+20=60) -> blue; inside inner even-odd hole (x=40+80=120, y=40+70=110) -> bg
            (60u32, 60u32, [60u8, 110, 181, 255], 120u32, 110u32, [250u8, 249, 243, 255]),
        ),
        (
            "mixed-none-then-subtract",
            "union",
            json!([
                {"id": "c0", "kind": "rectangle", "name": "Base", "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], "width": 180.0, "height": 140.0, "fills": [{"id": "f0", "kind": "solid", "color": "#3c6eb5"}]},
                {"id": "c1", "kind": "rectangle", "name": "Inner", "transform": [1.0, 0.0, 0.0, 1.0, 30.0, 30.0], "width": 60.0, "height": 60.0, "booleanOperandOperation": "none", "fills": [{"id": "f1", "kind": "solid", "color": "#3c6eb5"}]},
                {"id": "c2", "kind": "rectangle", "name": "Cut", "transform": [1.0, 0.0, 0.0, 1.0, 120.0, 20.0], "width": 50.0, "height": 100.0, "booleanOperandOperation": "subtract", "fills": [{"id": "f2", "kind": "solid", "color": "#3c6eb5"}]}
            ]),
            // Solid area (x=40+105=145, y=40+70=110) -> blue; subtracted cutout (x=40+145=185, y=40+70=110) -> bg
            (145u32, 110u32, [60u8, 110, 181, 255], 185u32, 110u32, [250u8, 249, 243, 255]),
        ),
        (
            "mixed-union-then-none",
            "subtract",
            json!([
                {"id": "c0", "kind": "rectangle", "name": "Base", "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], "width": 160.0, "height": 140.0, "fills": [{"id": "f0", "kind": "solid", "color": "#3c6eb5"}]},
                {"id": "c1", "kind": "ellipse", "name": "Add", "transform": [1.0, 0.0, 0.0, 1.0, 120.0, 30.0], "width": 100.0, "height": 80.0, "booleanOperandOperation": "union", "fills": [{"id": "f1", "kind": "solid", "color": "#3c6eb5"}]},
                {"id": "c2", "kind": "rectangle", "name": "RingHole", "transform": [1.0, 0.0, 0.0, 1.0, 50.0, 40.0], "width": 60.0, "height": 60.0, "booleanOperandOperation": "none", "fills": [{"id": "f2", "kind": "solid", "color": "#3c6eb5"}]}
            ]),
            // Union lobe (x=40+190=230, y=40+70=110) -> blue; even-odd none hole (x=40+80=120, y=40+70=110) -> bg
            (230u32, 110u32, [60u8, 110, 181, 255], 120u32, 110u32, [250u8, 249, 243, 255]),
        ),
    ];

    for (label, parent_op, children_val, (bx, by, expected_blue, hx, hy, expected_bg)) in cases {
        let children_arr = children_val.as_array().unwrap();
        let child_ids: Vec<String> = children_arr
            .iter()
            .map(|c| c["id"].as_str().unwrap().to_string())
            .collect();
        let mut nodes_map = serde_json::Map::new();
        nodes_map.insert(
            "frame".into(),
            json!({
                "id": "frame",
                "kind": "frame",
                "name": "Frame",
                "width": 320.0,
                "height": 220.0,
                "fills": [{"id": "bg", "kind": "solid", "color": "#faf9f3"}],
                "children": ["combined"]
            }),
        );
        nodes_map.insert(
            "combined".into(),
            json!({
                "id": "combined",
                "kind": "vector",
                "name": "Combined Shape",
                "transform": [1.0, 0.0, 0.0, 1.0, 40.0, 40.0],
                "width": 220.0,
                "height": 140.0,
                "booleanOperation": parent_op,
                "fills": [{"id": "fill", "kind": "solid", "color": "#3c6eb5"}],
                "children": child_ids
            }),
        );
        for child in children_arr {
            nodes_map.insert(child["id"].as_str().unwrap().into(), child.clone());
        }
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 16,
            "id": format!("doc-{label}"),
            "name": label,
            "pages": [{
                "id": "page-1",
                "name": "Page 1",
                "background": "#faf9f3",
                "children": ["frame"]
            }],
            "nodes": nodes_map
        }))
        .unwrap();
        doc.validate().unwrap();

        let before = render_doc_rgba(&doc, 320, 220);
        assert_eq!(
            rgba_at(&before, 320, bx, by),
            expected_blue,
            "{label}: expected filled pixel before export"
        );
        assert_eq!(
            rgba_at(&before, 320, hx, hy),
            expected_bg,
            "{label}: expected background pixel before export"
        );

        let archive = fig::export_fig(&doc).unwrap_or_else(|e| panic!("{label}: export failed: {e}"));
        let reopened =
            fig::import_fig_native(&archive).unwrap_or_else(|e| panic!("{label}: import failed: {e}"));
        reopened.validate().unwrap();

        let after = render_doc_rgba(&reopened, 320, 220);
        assert_eq!(
            rgba_at(&after, 320, bx, by),
            expected_blue,
            "{label}: expected filled pixel after round-trip"
        );
        assert_eq!(
            rgba_at(&after, 320, hx, hy),
            expected_bg,
            "{label}: expected background pixel after round-trip"
        );
        assert_eq!(
            count_diff_pixels(&before, &after),
            0,
            "{label}: expected 0/70400 CPU pixel diff after .fig round-trip"
        );
    }
}
