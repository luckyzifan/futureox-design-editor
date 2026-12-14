//! Issue #1773: instance copy set only through a component text property must
//! survive FIG and Sketch export. Official clients draw that copy from a
//! child text override. A property assignment alone is not enough.
use futureox_design_kernel::{components, fig, interop, scene::Document};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Write;

fn orbit() -> Document {
    let text = |id: &str, key: &str, copy: &str| json!({"id":id,"name":id,"kind":"text","text":copy,"componentKey":key,"width":80,"height":16});
    let property = |target: &str, also: Option<&str>, default: &str| {
        let mut value =
            json!({"name":"Caption","kind":"text","targetKey":target,"defaultValue":default});
        if let Some(also) = also {
            value["alsoTargets"] = json!([also]);
        }
        value
    };
    let component = |id: &str, tone: &str, children: &[&str], property: Value| {
        json!({
            "id": id, "name": id, "kind": "frame", "width": 120, "height": 32,
            "children": children,
            "component": {"variants": {"Tone": tone}, "properties": {"caption": property}}
        })
    };
    let instance = |id: &str, component_id: &str, value: &str, text_override: Option<&str>| {
        let mut node = json!({
            "id": id, "name": id, "kind": "frame", "width": 120, "height": 32,
            "instance": {"componentId": component_id, "propertyValues": {"caption": value}}
        });
        if let Some(copy) = text_override {
            node["instance"]["overrides"] = json!({"caption": {"text": copy}});
        }
        node
    };
    let mut doc: Document = serde_json::from_value(json!({
        "schemaVersion": 1,
        "id": "orbit",
        "name": "Orbit",
        "pages": [{"id":"page","name":"Page","background":"#ffffff","children":[
            "set","leaf-blue","leaf-coral","ocean-instance","violet-instance","quiet-instance","ocean-control"
        ]}],
        "nodes": {
            "set": {"id":"set","name":"Orbit","kind":"frame","width":400,"height":80,"componentSet":true,
                "children":["ocean","violet","quiet"]},
            "ocean": component("ocean", "Ocean", &["ocean-caption","ocean-note","ocean-icon"], property("caption", Some("note"), "Ocean signal")),
            "ocean-caption": text("ocean-caption", "caption", "Ocean signal"),
            "ocean-note": text("ocean-note", "note", "Side note"),
            "ocean-icon": {"id":"ocean-icon","name":"ocean-icon","kind":"frame","componentKey":"icon","width":32,"height":32,"instance":{"componentId":"leaf-blue"}},
            "leaf-blue": {"id":"leaf-blue","name":"Blue","kind":"frame","width":32,"height":32,"component":{"variants":{},"properties":{}}},
            "leaf-coral": {"id":"leaf-coral","name":"Coral","kind":"frame","width":32,"height":32,"component":{"variants":{},"properties":{}}},
            "violet": component("violet", "Violet", &["violet-caption"], property("caption", None, "Violet signal")),
            "violet-caption": text("violet-caption", "caption", "Violet signal"),
            "quiet": component("quiet", "Quiet", &["quiet-caption"], property("caption", None, "Hold")),
            "quiet-caption": text("quiet-caption", "caption", "Hold"),
            "ocean-instance": instance("ocean-instance", "ocean", "Launch scan", None),
            "violet-instance": instance("violet-instance", "violet", "From property", Some("Review results")),
            "quiet-instance": instance("quiet-instance", "quiet", "Hold", None),
            "ocean-control": instance("ocean-control", "ocean", "Ocean signal", None)
        }
    })).unwrap();
    doc.nodes
        .get_mut("ocean")
        .unwrap()
        .component
        .as_mut()
        .unwrap()
        .properties
        .insert(
            "icon".into(),
            serde_json::from_value(json!({
                "name":"Icon","kind":"instance-swap","targetKey":"icon","defaultValue":"leaf-blue"
            }))
            .unwrap(),
        );
    for (id, value) in [
        ("ocean-instance", "leaf-coral"),
        ("ocean-control", "leaf-blue"),
    ] {
        doc.nodes
            .get_mut(id)
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .property_values
            .insert("icon".into(), json!(value));
    }
    doc
}

fn text_copies(node: &Value) -> Vec<String> {
    node["symbolData"]["symbolOverrides"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| row["textData"]["characters"].as_str().map(str::to_owned))
        .collect()
}

fn assignment_copies(node: &Value) -> Vec<String> {
    node["componentPropAssignments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| {
            row["value"]["textValue"]["characters"]
                .as_str()
                .map(str::to_owned)
        })
        .collect()
}

fn instance_id(doc: &Document, name: &str) -> String {
    doc.nodes
        .values()
        .find(|node| node.name == name && node.instance.is_some() && node.instance_origin.is_none())
        .unwrap_or_else(|| panic!("missing instance {name}"))
        .id
        .clone()
}

fn rendered(doc: &Document, owner_id: &str) -> Vec<String> {
    let owner = &doc.nodes[owner_id];
    assert!(
        doc.nodes[&owner.instance.as_ref().unwrap().component_id]
            .component
            .is_some(),
        "{owner_id} stays linked to its main component"
    );
    let mut copies: Vec<_> = doc
        .nodes
        .values()
        .filter(|node| {
            node.kind == "text"
                && node
                    .instance_origin
                    .as_ref()
                    .is_some_and(|origin| origin.owner == owner.id)
        })
        .map(|node| node.text.clone())
        .collect();
    copies.sort();
    copies
}

fn notes(doc: &Document) -> String {
    doc.design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("figDocument"))
        .and_then(|receipt| receipt.get("notes"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default()
}

#[test]
fn property_only_caption_is_an_executable_fig_text_override() {
    let doc = orbit();
    doc.validate().unwrap();
    let mut shown = doc.clone();
    let ocean_id = instance_id(&shown, "ocean-instance");
    let violet_id = instance_id(&shown, "violet-instance");
    let quiet_id = instance_id(&shown, "quiet-instance");
    components::resolve(&mut shown).unwrap();
    assert_eq!(rendered(&shown, &ocean_id), ["Launch scan", "Launch scan"]);
    assert_eq!(rendered(&shown, &violet_id), ["Review results"]);
    assert_eq!(rendered(&shown, &quiet_id), ["Hold"]);

    let bytes = fig::export_fig(&doc).unwrap();
    let (mut tree, _, _) = fig::read_fig(&bytes).unwrap();
    let rows = tree["nodeChanges"].as_array().unwrap();
    let by_name = |name: &str| {
        rows.iter()
            .find(|row| row["name"] == name)
            .unwrap_or_else(|| panic!("missing {name}"))
    };
    let ocean = by_name("ocean-instance");
    let violet = by_name("violet-instance");
    let quiet = by_name("quiet-instance");
    let mut ocean_text = text_copies(ocean);
    ocean_text.sort();
    assert_eq!(
        ocean_text,
        ["Launch scan", "Launch scan"],
        "property-only copy must not leave symbolOverrides empty"
    );
    assert_eq!(assignment_copies(ocean), ["Launch scan"]);
    assert_eq!(text_copies(violet), ["Review results"]);
    assert_eq!(assignment_copies(violet), ["From property"]);
    assert!(
        text_copies(quiet).is_empty(),
        "a property value equal to the master text is not a second override"
    );
    assert_eq!(assignment_copies(quiet), ["Hold"]);
    assert_eq!(
        ocean["symbolData"]["symbolID"],
        by_name("Tone=Ocean")["guid"]
    );
    assert_eq!(
        violet["symbolData"]["symbolID"],
        by_name("Tone=Violet")["guid"]
    );
    let ocean_symbol = by_name("Tone=Ocean");
    let master_text: Vec<_> = rows
        .iter()
        .filter(|row| row["type"] == "TEXT" && row["parentIndex"]["guid"] == ocean_symbol["guid"])
        .map(|row| row["textData"]["characters"].as_str().unwrap().to_owned())
        .collect();
    assert!(master_text.contains(&"Ocean signal".to_owned()));
    assert!(master_text.contains(&"Side note".to_owned()));
    assert!(rows.iter().any(|row| {
        row["parentIndex"]["guid"] == ocean_symbol["guid"]
            && row["componentPropRefs"].as_array().is_some_and(|refs| {
                refs.iter()
                    .any(|reference| reference["componentPropNodeField"] == "TEXT_DATA")
            })
    }));

    let reopened = fig::import_fig_native(&bytes).unwrap();
    let ocean_id = instance_id(&reopened, "ocean-instance");
    let violet_id = instance_id(&reopened, "violet-instance");
    let quiet_id = instance_id(&reopened, "quiet-instance");
    let mut resolved = reopened.clone();
    components::resolve(&mut resolved).unwrap();
    assert_eq!(
        rendered(&resolved, &ocean_id),
        ["Launch scan", "Launch scan"]
    );
    assert_eq!(rendered(&resolved, &violet_id), ["Review results"]);
    assert_eq!(rendered(&resolved, &quiet_id), ["Hold"]);
    let violet_node = &resolved.nodes[&violet_id];
    let violet_instance = violet_node.instance.as_ref().unwrap();
    assert!(
        violet_instance
            .property_values
            .values()
            .any(|value| value == "From property")
    );
    assert!(
        violet_instance
            .overrides
            .values()
            .any(|fields| fields.get("text").and_then(Value::as_str) == Some("Review results"))
    );

    // A resave that drops property definitions but keeps the text records and
    // the now-unresolved assignments. The copy and the main-component link stay.
    for row in tree["nodeChanges"].as_array_mut().unwrap() {
        if row["type"] == "SYMBOL" {
            row.as_object_mut().unwrap().remove("componentPropDefs");
        }
    }
    let dropped = fig::document_from_canvas(&tree, BTreeMap::new(), Vec::new()).unwrap();
    let warning = notes(&dropped);
    assert!(warning.contains("property assignment"), "{warning}");
    let ocean_id = instance_id(&dropped, "ocean-instance");
    let violet_id = instance_id(&dropped, "violet-instance");
    let quiet_id = instance_id(&dropped, "quiet-instance");
    let mut dropped = dropped;
    components::resolve(&mut dropped).unwrap();
    assert_eq!(
        rendered(&dropped, &ocean_id),
        ["Launch scan", "Launch scan"]
    );
    assert_eq!(rendered(&dropped, &violet_id), ["Review results"]);
    assert_eq!(rendered(&dropped, &quiet_id), ["Hold"]);
}

#[test]
fn component_instance_swap_retains_native_definition_assignment_and_control() {
    let doc = orbit();
    doc.validate().unwrap();
    let bytes = fig::export_fig(&doc).unwrap();
    let (tree, _, _) = fig::read_fig(&bytes).unwrap();
    let rows = tree["nodeChanges"].as_array().unwrap();
    let by_name = |name: &str| {
        rows.iter()
            .find(|row| row["name"] == name)
            .unwrap_or_else(|| panic!("missing {name}"))
    };
    let master = by_name("Tone=Ocean");
    let defs = master["componentPropDefs"].as_array().unwrap();
    let definition = |name: &str| defs.iter().find(|def| def["name"] == name).unwrap();
    let caption = definition("Caption");
    let icon = definition("Icon");
    assert_eq!(caption["type"], "TEXT");
    assert_eq!(icon["type"], "INSTANCE_SWAP");
    assert_eq!(icon["initialValue"]["guidValue"], by_name("Blue")["guid"]);
    assert_eq!(
        by_name("ocean-caption")["componentPropRefs"][0]["defID"],
        caption["id"]
    );
    assert_eq!(
        by_name("ocean-icon")["componentPropRefs"][0]["defID"],
        icon["id"]
    );
    assert_eq!(
        by_name("ocean-icon")["componentPropRefs"][0]["componentPropNodeField"],
        "OVERRIDDEN_SYMBOL_ID"
    );
    fn assignment<'a>(instance: &'a Value, id: &Value) -> &'a Value {
        instance["componentPropAssignments"]
            .as_array()
            .unwrap()
            .iter()
            .find(|assignment| assignment["defID"] == *id)
            .unwrap()
    }
    let edited = by_name("ocean-instance");
    assert_eq!(
        assignment(edited, &caption["id"])["value"]["textValue"]["characters"],
        "Launch scan"
    );
    assert_eq!(
        assignment(edited, &icon["id"])["value"]["guidValue"],
        by_name("Coral")["guid"]
    );
    let control = by_name("ocean-control");
    assert_eq!(
        assignment(control, &caption["id"])["value"]["textValue"]["characters"],
        "Ocean signal"
    );
    assert_eq!(
        assignment(control, &icon["id"])["value"]["guidValue"],
        by_name("Blue")["guid"]
    );
    assert_eq!(text_copies(control), ["Ocean signal"]);

    let mut reopened = fig::import_fig_native(&bytes).unwrap();
    let edited_id = instance_id(&reopened, "ocean-instance");
    let control_id = instance_id(&reopened, "ocean-control");
    let coral_id = reopened
        .nodes
        .values()
        .find(|node| node.name == "Coral")
        .unwrap()
        .id
        .clone();
    let blue_id = reopened
        .nodes
        .values()
        .find(|node| node.name == "Blue")
        .unwrap()
        .id
        .clone();
    components::resolve(&mut reopened).unwrap();
    let nested_target = |owner: &str| {
        reopened
            .nodes
            .values()
            .filter(|node| {
                node.instance_origin
                    .as_ref()
                    .is_some_and(|origin| origin.owner == owner)
            })
            .find_map(|node| node.instance.as_ref())
            .unwrap()
            .component_id
            .clone()
    };
    assert_eq!(nested_target(&edited_id), coral_id);
    assert_eq!(nested_target(&control_id), blue_id);
    assert_eq!(
        rendered(&reopened, &control_id),
        ["Ocean signal", "Ocean signal"]
    );
}

fn sketch_layers(bytes: &[u8]) -> Vec<Value> {
    let files = interop::read_zip_public(bytes).unwrap();
    let page = files
        .iter()
        .find(|(name, _)| name.starts_with("pages/"))
        .unwrap();
    let page: Value = serde_json::from_slice(page.1).unwrap();
    page["layers"].as_array().unwrap().clone()
}

fn walk<'a>(layers: &'a [Value], found: &mut Vec<&'a Value>) {
    for layer in layers {
        found.push(layer);
        if let Some(children) = layer["layers"].as_array() {
            walk(children, found);
        }
    }
}

fn string_overrides(layer: &Value) -> Vec<String> {
    let mut copies: Vec<_> = layer["overrideValues"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| {
            row["overrideName"]
                .as_str()
                .is_some_and(|name| name.ends_with("_stringValue"))
        })
        .filter_map(|row| row["value"].as_str().map(str::to_owned))
        .collect();
    copies.sort();
    copies
}

fn rewrite_zip(files: BTreeMap<String, Vec<u8>>) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, bytes) in files {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn strip_user_info(value: &mut Value) {
    let Some(object) = value.as_object_mut() else {
        return;
    };
    object.remove("userInfo");
    if let Some(layers) = object.get_mut("layers").and_then(Value::as_array_mut) {
        for layer in layers {
            strip_user_info(layer);
        }
    }
}

#[test]
fn property_only_caption_is_an_executable_sketch_text_override() {
    let doc = orbit();
    let bytes = interop::export_sketch(&doc).unwrap();
    let layers = sketch_layers(&bytes);
    let mut flat = Vec::new();
    walk(&layers, &mut flat);
    let named = |name: &str| {
        *flat
            .iter()
            .find(|layer| layer["name"] == name)
            .unwrap_or_else(|| panic!("missing {name}"))
    };
    assert_eq!(
        string_overrides(named("ocean-instance")),
        ["Launch scan", "Launch scan"]
    );
    assert_eq!(
        string_overrides(named("violet-instance")),
        ["Review results"]
    );
    assert!(string_overrides(named("quiet-instance")).is_empty());
    assert_eq!(
        named("ocean-instance")["symbolID"],
        named("ocean")["symbolID"]
    );
    assert_eq!(
        named("violet-instance")["symbolID"],
        named("violet")["symbolID"]
    );
    assert_eq!(
        named("quiet-instance")["symbolID"],
        named("quiet")["symbolID"]
    );

    let mut reopened = interop::import_sketch_report(&bytes).unwrap().document;
    let ocean_id = instance_id(&reopened, "ocean-instance");
    let violet_id = instance_id(&reopened, "violet-instance");
    let quiet_id = instance_id(&reopened, "quiet-instance");
    let ocean = &reopened.nodes[&ocean_id];
    assert!(
        ocean
            .instance
            .as_ref()
            .unwrap()
            .property_values
            .values()
            .any(|value| value == "Launch scan")
    );
    assert!(
        ocean
            .instance
            .as_ref()
            .unwrap()
            .overrides
            .values()
            .all(|fields| fields.get("text").is_none())
    );
    components::resolve(&mut reopened).unwrap();
    assert_eq!(
        rendered(&reopened, &ocean_id),
        ["Launch scan", "Launch scan"]
    );
    assert_eq!(rendered(&reopened, &violet_id), ["Review results"]);
    assert_eq!(rendered(&reopened, &quiet_id), ["Hold"]);

    let mut files = interop::read_zip_public(&bytes).unwrap();
    for (name, bytes) in files.iter_mut() {
        if !name.ends_with(".json") {
            continue;
        }
        let mut value: Value = serde_json::from_slice(bytes).unwrap();
        strip_user_info(&mut value);
        *bytes = serde_json::to_vec(&value).unwrap();
    }
    let mut native = interop::import_sketch_report(&rewrite_zip(files))
        .unwrap()
        .document;
    let ocean_id = instance_id(&native, "ocean-instance");
    let violet_id = instance_id(&native, "violet-instance");
    let quiet_id = instance_id(&native, "quiet-instance");
    components::resolve(&mut native).unwrap();
    assert_eq!(rendered(&native, &ocean_id), ["Launch scan", "Launch scan"]);
    assert_eq!(rendered(&native, &violet_id), ["Review results"]);
    assert_eq!(rendered(&native, &quiet_id), ["Hold"]);
}

/// #2504: a re-saved archive must keep both property definitions and the
/// nested instance swap. This repeats the native writer/reader once more than
/// the first regression so a degraded definition cannot hide behind ids.
#[test]
fn component_properties_and_nested_swap_survive_a_second_archive_round_trip() {
    let doc = orbit();
    doc.validate().unwrap();
    let first_bytes = fig::export_fig(&doc).unwrap();
    let mut first = fig::import_fig_native(&first_bytes).unwrap();
    first.validate().unwrap();
    let second_bytes = fig::export_fig(&first).unwrap();
    let (tree, _, _) = fig::read_fig(&second_bytes).unwrap();
    let rows = tree["nodeChanges"].as_array().unwrap();
    let master = rows
        .iter()
        .find(|row| row["name"] == "Tone=Ocean")
        .expect("component master");
    let defs = master["componentPropDefs"].as_array().unwrap();
    assert_eq!(defs.len(), 2);
    for def in defs {
        assert!(def["id"].is_object(), "definition keeps a native GUID");
        assert!(def["name"].as_str().is_some_and(|name| !name.is_empty()));
        assert!(matches!(
            def["type"].as_str(),
            Some("TEXT" | "INSTANCE_SWAP")
        ));
        assert!(def["initialValue"].is_object());
    }
    let icon = defs.iter().find(|def| def["name"] == "Icon").unwrap();
    let caption = defs.iter().find(|def| def["name"] == "Caption").unwrap();
    let row = |name: &str| rows.iter().find(|row| row["name"] == name).unwrap();
    assert_eq!(
        row("ocean-icon")["componentPropRefs"][0]["defID"],
        icon["id"]
    );
    assert_eq!(
        row("ocean-caption")["componentPropRefs"][0]["defID"],
        caption["id"]
    );
    let assignment = |instance: Value, id: &Value| {
        instance["componentPropAssignments"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["defID"] == *id)
            .cloned()
            .unwrap()
    };
    let edited = row("ocean-instance").clone();
    assert_eq!(
        assignment(edited.clone(), &icon["id"])["value"]["guidValue"],
        row("Coral")["guid"]
    );
    assert_eq!(
        assignment(row("ocean-control").clone(), &icon["id"])["value"]["guidValue"],
        row("Blue")["guid"]
    );
    // The same values survive the native importer a second time, and the
    // nested instance still resolves to the swapped Coral component.
    let mut reopened = fig::import_fig_native(&second_bytes).unwrap();
    let edited_id = reopened
        .nodes
        .values()
        .find(|node| node.name == "ocean-instance" && node.instance_origin.is_none())
        .unwrap()
        .id
        .clone();
    let control_id = reopened
        .nodes
        .values()
        .find(|node| node.name == "ocean-control" && node.instance_origin.is_none())
        .unwrap()
        .id
        .clone();
    // Resolve after recording the authored instance names: resolution names
    // materialized instance copies after their master component.
    components::resolve(&mut reopened).unwrap();
    let blue = reopened
        .nodes
        .values()
        .find(|node| node.name == "Blue" && node.component.is_some())
        .unwrap()
        .id
        .clone();
    let coral = reopened
        .nodes
        .values()
        .find(|node| node.name == "Coral" && node.component.is_some())
        .unwrap()
        .id
        .clone();
    let nested = |owner: &str| {
        reopened
            .nodes
            .values()
            .filter(|node| {
                node.instance_origin
                    .as_ref()
                    .is_some_and(|origin| origin.owner == owner)
            })
            .find_map(|node| node.instance.as_ref())
            .unwrap()
            .component_id
            .clone()
    };
    // The nested swap resolves to a node named Coral for the edited instance
    // and to Blue for the untouched control (identity of the resolved copy is
    // an implementation detail; the component name is the authored value).
    let target_name = |id: &str| reopened.nodes[id].name.clone();
    assert_eq!(target_name(&nested(&edited_id)), "Coral");
    assert_eq!(target_name(&nested(&control_id)), "Blue");
    assert_ne!(nested(&edited_id), nested(&control_id));
    assert!(reopened.nodes.contains_key(&blue) && reopened.nodes.contains_key(&coral));
    let main = reopened
        .nodes
        .values()
        .find(|node| node.name == "Tone=Ocean" && node.component.is_some())
        .unwrap();
    let properties = &main.component.as_ref().unwrap().properties;
    // The archive stores definition GUIDs, so a re-import keys properties by
    // that GUID. Names, kinds and defaults carry the authored meaning.
    assert_eq!(properties.len(), 2);
    let caption = properties
        .values()
        .find(|prop| prop.name == "Caption")
        .unwrap();
    let icon = properties
        .values()
        .find(|prop| prop.name == "Icon")
        .unwrap();
    assert!(matches!(caption.kind, components::PropertyKind::Text));
    assert!(matches!(icon.kind, components::PropertyKind::InstanceSwap));
    assert_eq!(caption.default_value.as_str(), Some("Ocean signal"));
    // Defaults refer to imported node ids after a re-import; the component
    // they name is the authored Blue master.
    let blue_default = icon.default_value.as_str().expect("instance swap default");
    assert_eq!(reopened.nodes[blue_default].name, "Blue");
    // The swap property stays bound to a node inside the Ocean master.
    assert!(reopened.nodes.contains_key(&icon.target_key));
    assert!(!icon.unbound);
}
