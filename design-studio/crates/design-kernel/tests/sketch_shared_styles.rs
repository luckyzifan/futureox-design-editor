//! P1-13: shared style containers, sharedSwatches, and foreignSymbols
//! (22-sketch-json-dictionary.md §6, sketchmodel.md MSImmutableForeignSymbol family).
use futureox_design_kernel::interop::{export_sketch, import_sketch, read_zip_public};
use serde_json::{Value, json};
use std::io::Write;

fn sketch_zip(document: Value, page: Value) -> Vec<u8> {
    let mut sink = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut sink);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, value) in [
            ("meta.json".to_string(), json!({"appVersion": "99.1"})),
            ("document.json".to_string(), document),
            ("pages/PAGE-1.json".to_string(), page),
        ] {
            zip.start_file(name, options).unwrap();
            zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
        }
        zip.finish().unwrap();
    }
    sink.into_inner()
}

fn document_json(extra: Vec<(&str, Value)>) -> Value {
    let mut doc = json!({
        "_class": "document",
        "do_objectID": "DOC-1",
        "colorSpace": 1,
        "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage",
                   "_ref": "pages/PAGE-1"}]
    });
    for (key, value) in extra {
        doc[key] = value;
    }
    doc
}

fn page_json(layers: Vec<Value>) -> Value {
    json!({"_class": "page", "do_objectID": "PAGE-1", "name": "Page 1", "layers": layers})
}

fn exported_document(bytes: &[u8]) -> Value {
    let files = read_zip_public(bytes).unwrap();
    serde_json::from_slice(&files["document.json"]).unwrap()
}

#[test]
fn shared_swatches_round_trip_verbatim() {
    // 22-sketch-json-dictionary.md §6: sharedSwatches { objects: [swatch] },
    // where swatch is { _class: swatch, name, value: { _class: color, rgba } }.
    // design_system has no swatch model, so round-trip at the document level.
    let swatches = json!({
        "_class": "swatchContainer",
        "do_objectID": "SWATCH-CONTAINER-1",
        "objects": [
            {"_class": "swatch", "do_objectID": "SW-UUID-1", "name": "1。殷红",
             "value": {"_class": "color", "red": 0.8, "green": 0.1, "blue": 0.2, "alpha": 1.0}},
            {"_class": "swatch", "do_objectID": "SW-UUID-2", "name": "Accent",
             "value": {"_class": "color", "red": 0.0, "green": 0.5, "blue": 0.9, "alpha": 0.7}}
        ]
    });
    let bytes = sketch_zip(
        document_json(vec![("sharedSwatches", swatches.clone())]),
        page_json(vec![]),
    );
    let doc = import_sketch(&bytes).unwrap();
    let system = doc.design_system.as_ref().expect("design system");
    assert_eq!(system.sketch_containers["sharedSwatches"], swatches);

    let out = export_sketch(&doc).unwrap();
    let document = exported_document(&out);
    assert_eq!(document["sharedSwatches"], swatches);
}

fn foreign_symbol_entry() -> Value {
    json!({
        "_class": "MSImmutableForeignSymbol",
        "do_objectID": "FS-1",
        "libraryID": "LIB-UUID-9",
        "sourceLibraryName": "Shared Kit",
        "symbolPrivate": false,
        "missingLibraryFontAcknowledged": false,
        "remoteToLocalIDMap": {"REMOTE-1": "LOCAL-1"},
        "originalMaster": {
            "_class": "symbolMaster",
            "do_objectID": "ORIG-MASTER-1",
            "symbolID": "SYM-UUID-1",
            "name": "Button",
            "frame": {"_class": "rect", "x": 0.0, "y": 0.0, "width": 80.0, "height": 32.0},
            "layers": []
        },
        "symbolMaster": {
            "_class": "symbolMaster",
            "do_objectID": "EMBEDDED-MASTER-1",
            "symbolID": "SYM-UUID-1",
            "name": "Button",
            "frame": {"_class": "rect", "x": 0.0, "y": 0.0, "width": 80.0, "height": 32.0},
            "layers": [{
                "_class": "rectangle",
                "do_objectID": "EMBEDDED-RECT-1",
                "name": "bg",
                "frame": {"_class": "rect", "x": 0.0, "y": 0.0, "width": 80.0, "height": 32.0},
                "style": {"_class": "style", "fills": [], "borders": [], "shadows": []}
            }]
        }
    })
}

fn foreign_symbols_document() -> Vec<u8> {
    // Second entry has no embedded symbolMaster (missing library): preserve verbatim, never drop silently.
    let unresolved = json!({
        "_class": "MSImmutableForeignSymbol",
        "do_objectID": "FS-2",
        "libraryID": "LIB-GONE",
        "symbolPrivate": true,
        "originalMaster": {
            "_class": "symbolMaster",
            "do_objectID": "ORIG-MASTER-2",
            "symbolID": "SYM-UUID-2",
            "name": "Ghost",
            "frame": {"_class": "rect", "x": 0.0, "y": 0.0, "width": 10.0, "height": 10.0},
            "layers": []
        }
    });
    let instance = json!({
        "_class": "symbolInstance",
        "do_objectID": "INST-1",
        "name": "Button instance",
        "symbolID": "SYM-UUID-1",
        "overrideValues": [],
        "frame": {"_class": "rect", "x": 10.0, "y": 10.0, "width": 80.0, "height": 32.0}
    });
    sketch_zip(
        document_json(vec![(
            "foreignSymbols",
            json!([foreign_symbol_entry(), unresolved]),
        )]),
        page_json(vec![instance]),
    )
}

#[test]
fn foreign_symbol_embedded_master_becomes_local_master() {
    let doc = import_sketch(&foreign_symbols_document()).unwrap();

    // Embedded symbolMaster copy becomes a local master with library provenance in bindings.
    let master = doc.nodes.get("EMBEDDED-MASTER-1").expect("local master");
    assert_eq!(master.kind, "frame");
    assert_eq!(master.name, "Button");
    assert_eq!(
        master.bindings.get("symbolID").map(String::as_str),
        Some("SYM-UUID-1")
    );
    assert_eq!(
        master
            .bindings
            .get("sketchForeignLibraryID")
            .map(String::as_str),
        Some("LIB-UUID-9")
    );
    // Library link is static: mark interopLimited explicitly instead of pretending it is updatable.
    let limited = master
        .bindings
        .get("interopLimited")
        .expect("limited mapping noted");
    assert!(limited.contains("foreign-symbol"), "{limited}");

    // originalMaster is preserved verbatim.
    let raw: Value = serde_json::from_str(
        master
            .bindings
            .get("sketchForeignSymbolRaw")
            .expect("raw foreign entry"),
    )
    .unwrap();
    assert_eq!(raw["originalMaster"]["do_objectID"], "ORIG-MASTER-1");
    assert_eq!(raw["remoteToLocalIDMap"]["REMOTE-1"], "LOCAL-1");

    // Instance still references the embedded master's symbolID.
    let instance = doc.nodes.get("INST-1").expect("instance");
    let inst = instance.instance.as_ref().expect("instance payload");
    assert_eq!(inst.component_id, "SYM-UUID-1");

    // Entries without an embedded copy go into document-level fidelity storage.
    let system = doc.design_system.as_ref().expect("design system");
    let unresolved = system.sketch_containers["foreignSymbolsUnresolved"]
        .as_array()
        .expect("unresolved entries kept");
    assert_eq!(unresolved.len(), 1);
    assert_eq!(unresolved[0]["do_objectID"], "FS-2");
}

#[test]
fn foreign_symbols_round_trip_rebuilds_entries() {
    let doc = import_sketch(&foreign_symbols_document()).unwrap();
    let out = export_sketch(&doc).unwrap();
    let document = exported_document(&out);
    let entries = document["foreignSymbols"]
        .as_array()
        .expect("foreignSymbols");
    assert_eq!(entries.len(), 2);

    // Importable entry: re-export embedded copy from live node, preserve originalMaster verbatim.
    let entry = entries
        .iter()
        .find(|e| e["libraryID"] == "LIB-UUID-9")
        .expect("resolved entry");
    assert_eq!(entry["_class"], "MSImmutableForeignSymbol");
    assert_eq!(entry["sourceLibraryName"], "Shared Kit");
    assert_eq!(
        entry["originalMaster"],
        foreign_symbol_entry()["originalMaster"]
    );
    // The private source receipt above remains verbatim. LOCAL-1 has
    // no live node, so exporting it as a resolved wire ID would dangle.
    assert_eq!(entry["remoteToLocalIDMap"], json!({}));
    assert_eq!(entry["symbolMaster"]["_class"], "symbolMaster");
    assert_eq!(entry["symbolMaster"]["symbolID"], "SYM-UUID-1");
    assert_eq!(entry["symbolMaster"]["name"], "Button");

    // Entry without an embedded copy writes back verbatim.
    let ghost = entries
        .iter()
        .find(|e| e["libraryID"] == "LIB-GONE")
        .expect("unresolved entry");
    assert_eq!(ghost["do_objectID"], "FS-2");
    assert_eq!(ghost["originalMaster"]["do_objectID"], "ORIG-MASTER-2");
    assert_eq!(ghost["symbolPrivate"], true);
    assert!(ghost.get("symbolMaster").is_none());
}

#[test]
fn swatch_edit_and_detach_follow_the_bound_uuid_and_keep_unknown_records() {
    use futureox_design_kernel::interop::import_sketch_report;
    const ID: &str = "8EB4D3DC-156A-4AE2-9FD0-024E3312BA68";
    let color = json!({"_class":"color", "red":0, "green":1, "blue":0, "alpha":1});
    let swatches = json!({"_class":"swatchContainer","objects":[
        {"_class":"swatch","do_objectID":ID,"name":"Icons/Accent","userDescription":"原名","value":color},
        {"_class":"swatch","do_objectID":"legacy","name":"Other","data":[7,13]}
    ]});
    let mut linked = color.clone();
    linked["swatchID"] = json!(ID);
    let page = page_json(vec![json!({
        "_class":"rectangle", "name":"Shape", "do_objectID":"SHAPE",
        "frame":{"_class":"rect","x":0,"y":0,"width":20,"height":20},
        "style":{"_class":"style","fills":[{"_class":"fill","fillType":0,"isEnabled":true,"color":linked}]}
    })]);
    let bytes = sketch_zip(
        document_json(vec![("sharedSwatches", swatches.clone())]),
        page.clone(),
    );
    let mut doc = import_sketch_report(&bytes).unwrap().document;
    let layer = doc.pages[0].children[0].clone();
    assert_eq!(doc.nodes[&layer].bindings["fills.0.color"], ID);
    let var = doc
        .design_system
        .as_mut()
        .unwrap()
        .variables
        .get_mut(ID)
        .unwrap();
    assert_eq!(var.description, "原名");
    var.description = "Baltic, Ochre sand".into();
    var.name = "Icons/Blue".into();
    var.values.insert("Default".into(), json!("#0000ff"));
    let rewritten = export_sketch(&doc).unwrap();
    let data = exported_document(&rewritten);
    assert_eq!(data["sharedSwatches"]["objects"][0]["name"], "Icons/Blue");
    assert_eq!(
        data["sharedSwatches"]["objects"][0]["userDescription"],
        "Baltic, Ochre sand"
    );
    assert_eq!(
        data["sharedSwatches"]["objects"][0]["value"]["blue"].as_f64(),
        Some(1.)
    );
    assert_eq!(data["sharedSwatches"]["objects"][1], swatches["objects"][1]);
    let loaded = import_sketch_report(&rewritten).unwrap().document;
    assert_eq!(loaded.nodes[&layer].bindings["fills.0.color"], ID);

    doc.nodes
        .get_mut(&layer)
        .unwrap()
        .bindings
        .remove("fills.0.color");
    let detached = import_sketch_report(&export_sketch(&doc).unwrap())
        .unwrap()
        .document;
    assert!(
        !detached.nodes[&layer]
            .bindings
            .contains_key("fills.0.color")
    );

    let mut translucent = swatches.clone();
    translucent["objects"][0]["value"]["alpha"] = json!(0.5);
    let mut half = page.clone();
    half["layers"][0]["style"]["fills"][0]["color"]["alpha"] = json!(0.25);
    let input = sketch_zip(document_json(vec![("sharedSwatches", translucent)]), half);
    let doc = import_sketch_report(&input).unwrap().document;
    assert_eq!(doc.nodes[&layer].bindings["fills.0.color"], ID);
    assert_eq!(doc.nodes[&layer].fills[0].opacity, 0.5);
    let returned = import_sketch_report(&export_sketch(&doc).unwrap())
        .unwrap()
        .document;
    assert_eq!(returned.nodes[&layer].fills[0].opacity, 0.5);

    let mut duplicate = swatches.clone();
    duplicate["objects"]
        .as_array_mut()
        .unwrap()
        .push(swatches["objects"][0].clone());
    let archive = sketch_zip(
        document_json(vec![("sharedSwatches", duplicate.clone())]),
        page,
    );
    let blocked = import_sketch_report(&archive).unwrap().document;
    assert!(blocked.design_system.as_ref().unwrap().variables.is_empty());
    assert!(!blocked.nodes[&layer].bindings.contains_key("fills.0.color"));
    assert_eq!(
        exported_document(&export_sketch(&blocked).unwrap())["sharedSwatches"],
        duplicate
    );
}
