//! Issue #2448: a native Sketch duplicate keeps the source layer's private
//! `userInfo["com.futureox.design-kernel"].originalId` while assigning a new
//! `do_objectID`. Admission keeps the historical alias on the Futureox-exported
//! original and gives each legitimate copy its own deterministic native
//! identity, preserving the copy's parent/child references. Genuine duplicate
//! native IDs still fail closed before any layer is admitted.
use futureox_design_kernel::interop;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::{Cursor, Write};

const FRAME: &str = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAA1";
const PANEL: &str = "BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBB2";
const FRAME_COPY: &str = "CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCC3";
const PANEL_COPY: &str = "DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDD4";

fn archive(entries: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in entries {
        zip.start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn native_archive() -> Vec<u8> {
    let document = json!({
        "do_objectID": "EEEEEEEE-EEEE-4EEE-8EEE-EEEEEEEEEEE5",
        "colorSpace": 1,
        "pages": [{"_ref": "pages/p"}]
    });
    let page = json!({
        "_class": "page",
        "do_objectID": "p",
        "name": "Page 1",
        "layers": [{
            "_class": "frame",
            "do_objectID": FRAME,
            "name": "Board",
            "frame": {"x": 0, "y": 0, "width": 300, "height": 220},
            "groupBehavior": 1,
            "style": {"fills": [{"isEnabled": true, "fillType": 0,
                "color": {"red": 1, "green": 1, "blue": 1, "alpha": 1}}]},
            "layers": [{
                "_class": "rectangle",
                "do_objectID": PANEL,
                "name": "Panel",
                "frame": {"x": 16, "y": 22, "width": 208, "height": 190},
                "style": {"fills": [{"isEnabled": true, "fillType": 0,
                    "color": {"red": 0.2, "green": 0.4, "blue": 0.8, "alpha": 1}}]}
            }]
        }]
    });
    archive(&[
        (
            "meta.json",
            serde_json::to_vec(&json!({"appVersion": "2025.1.3", "version": 146})).unwrap(),
        ),
        ("document.json", serde_json::to_vec(&document).unwrap()),
        ("pages/p.json", serde_json::to_vec(&page).unwrap()),
    ])
}

fn json_files(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    interop::read_zip_public(bytes).unwrap()
}

fn repack(files: BTreeMap<String, Vec<u8>>) -> Vec<u8> {
    let entries: Vec<(&str, Vec<u8>)> = files
        .iter()
        .map(|(name, bytes)| (name.as_str(), bytes.clone()))
        .collect();
    archive(&entries)
}

fn layer_path(layers: &[Value], name: &str) -> Option<Vec<usize>> {
    for (index, layer) in layers.iter().enumerate() {
        if layer["name"].as_str() == Some(name) {
            return Some(vec![index]);
        }
        if let Some(mut path) =
            layer_path(layer["layers"].as_array().map_or(&[], Vec::as_slice), name)
        {
            path.insert(0, index);
            return Some(path);
        }
    }
    None
}

fn path_layers<'a>(layers: &'a mut Vec<Value>, path: &[usize]) -> &'a mut Vec<Value> {
    let (last, parents) = path.split_last().expect("layer path");
    let mut current = layers;
    for index in parents {
        current = current[*index]["layers"].as_array_mut().unwrap();
    }
    let _ = last;
    current
}

fn exported_with_duplicate(behind: bool, keep_alias: bool) -> Vec<u8> {
    let document =
        interop::export_sketch(&interop::import_sketch(&native_archive()).unwrap()).unwrap();
    let imported = interop::import_sketch(&document).unwrap();
    assert_eq!(imported.pages[0].children.len(), 1);

    let mut files = json_files(&document);
    let page_name = files
        .keys()
        .find(|name| name.starts_with("pages/") && name.ends_with(".json"))
        .unwrap()
        .clone();
    let mut page: Value = serde_json::from_slice(&files[&page_name]).unwrap();
    let layers = page["layers"].as_array_mut().unwrap();
    let path = layer_path(layers, "Board").expect("exported Board frame");
    let parent = path_layers(layers, &path);
    let index = *path.last().unwrap();
    let mut copy = parent[index].clone();
    copy["do_objectID"] = json!(FRAME_COPY);
    copy["name"] = json!("Board备份");
    copy["frame"]["x"] = json!(320);
    copy["layers"][0]["do_objectID"] = json!(PANEL_COPY);
    copy["layers"][0]["name"] = json!("Panel备份");
    if !keep_alias {
        let _ = copy.as_object_mut().unwrap().remove("userInfo");
        let _ = copy["layers"][0]
            .as_object_mut()
            .unwrap()
            .remove("userInfo");
    }
    parent.insert(if behind { index } else { index + 1 }, copy);
    files.insert(page_name, serde_json::to_vec(&page).unwrap());
    repack(files)
}

fn names(document: &futureox_design_kernel::scene::Document) -> Vec<String> {
    document.pages[0]
        .children
        .iter()
        .map(|id| document.nodes[id].name.clone())
        .collect()
}

#[test]
fn original_export_and_single_variable_alias_control_import_cleanly() {
    let original =
        interop::export_sketch(&interop::import_sketch(&native_archive()).unwrap()).unwrap();
    let reopened = interop::import_sketch_report(&original).unwrap();
    assert_eq!(names(&reopened.document), vec!["Board"]);
    assert!(reopened.document.nodes.contains_key(FRAME));
    assert!(reopened.document.nodes.contains_key(PANEL));

    let control = exported_with_duplicate(false, false);
    let reopened = interop::import_sketch_report(&control).unwrap();
    assert_eq!(names(&reopened.document), vec!["Board", "Board备份"]);
    assert!(reopened.document.nodes.contains_key(FRAME_COPY));
    assert!(reopened.document.nodes.contains_key(PANEL_COPY));
}

#[test]
fn forward_and_behind_duplicates_receive_unique_native_identities() {
    for behind in [false, true] {
        let bytes = exported_with_duplicate(behind, true);
        let report = interop::import_sketch_report(&bytes).unwrap();
        let document = report.document;
        let expected = if behind {
            vec!["Board备份", "Board"]
        } else {
            vec!["Board", "Board备份"]
        };
        assert_eq!(names(&document), expected, "behind={behind}");
        let original = &document.nodes[FRAME];
        let copy = &document.nodes[FRAME_COPY];
        assert_eq!(original.name, "Board");
        assert_eq!(copy.name, "Board备份");
        assert_eq!(original.children, vec![PANEL.to_owned()]);
        assert_eq!(copy.children, vec![PANEL_COPY.to_owned()]);
        assert_eq!(document.nodes[PANEL].name, "Panel");
        assert_eq!(document.nodes[PANEL_COPY].name, "Panel备份");
        assert_eq!(document.nodes[PANEL].transform.0[4], 16.);
        assert_eq!(document.nodes[PANEL].transform.0[5], 22.);
        assert_eq!(document.nodes[PANEL_COPY].transform.0[4], 16.);
        assert_eq!(document.nodes[PANEL_COPY].transform.0[5], 22.);
        assert_eq!(copy.transform.0[4], 320.);
        assert_eq!(copy.transform.0[5], 0.);
        document.validate().unwrap();

        let exported = interop::export_sketch(&document).unwrap();
        let again = interop::import_sketch_report(&exported).unwrap();
        assert_eq!(
            names(&again.document)[0],
            if behind { "Board备份" } else { "Board" }
        );
        assert!(again.document.nodes.contains_key(FRAME_COPY));
        assert!(again.document.nodes.contains_key(PANEL_COPY));
    }
}

#[test]
fn duplicate_native_ids_still_fail_closed_before_admission() {
    let mut files = json_files(&exported_with_duplicate(false, true));
    let page_name = files
        .keys()
        .find(|name| name.starts_with("pages/") && name.ends_with(".json"))
        .unwrap()
        .clone();
    let mut page: Value = serde_json::from_slice(&files[&page_name]).unwrap();
    let layers = page["layers"].as_array_mut().unwrap();
    let path = layer_path(layers, "Board备份").expect("duplicate frame");
    let parent = path_layers(layers, &path);
    parent[*path.last().unwrap()]["do_objectID"] = json!(FRAME);
    files.insert(page_name, serde_json::to_vec(&page).unwrap());
    let error = interop::import_sketch_report(&repack(files))
        .err()
        .expect("duplicate native layer ID must reject the archive");
    assert!(
        error
            .to_string()
            .contains("Repeated native Sketch object ID")
            || error.to_string().contains("duplicate native layer ID"),
        "{error}"
    );
}
