//! Issue #6039: Sketch hotspot destination and tint symbol overrides map to
//! editable paint/prototype data instead of opaque stale records.
use futureox_design_kernel::components;
use futureox_design_kernel::interop::{export_sketch, import_sketch_report};
use serde_json::{Value, json};
use std::io::{Cursor, Write};

fn archive(layers: Vec<Value>) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    let document = json!({
        "_class": "document",
        "do_objectID": "DOC-6039",
        "colorSpace": 0,
        "currentPageIndex": 0,
        "pages": [{"_class": "MSJSONFileReference", "_ref": "pages/PAGE"}]
    });
    let page = json!({
        "_class": "page",
        "do_objectID": "PAGE",
        "name": "Page",
        "layers": layers
    });
    for (name, value) in [
        ("meta.json", json!({"appVersion": "99.1", "version": 146})),
        ("document.json", document),
        ("user.json", json!({})),
        ("pages/PAGE.json", page),
    ] {
        zip.start_file(name, options).unwrap();
        zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn page_layers(bytes: &[u8]) -> Vec<Value> {
    let files = futureox_design_kernel::interop::read_zip_public(bytes).unwrap();
    let (_, data) = files
        .iter()
        .find(|(name, _)| name.starts_with("pages/"))
        .unwrap();
    let page: Value = serde_json::from_slice(data).unwrap();
    page["layers"].as_array().unwrap().clone()
}

fn fixture() -> Vec<u8> {
    let target = json!({
        "_class": "artboard",
        "do_objectID": "TARGET-A",
        "name": "Target",
        "frame": {"_class": "rect", "x": 300, "y": 0, "width": 120, "height": 80},
        "layers": []
    });
    let master = json!({
        "_class": "symbolMaster",
        "do_objectID": "MASTER-1",
        "symbolID": "SYM-6039",
        "name": "Card",
        "frame": {"_class": "rect", "x": 0, "y": 0, "width": 120, "height": 80},
        "layers": [
            {
                "_class": "rectangle",
                "do_objectID": "BG",
                "name": "BG",
                "frame": {"_class": "rect", "x": 0, "y": 0, "width": 80, "height": 80},
                "style": {
                    "fills": [{
                        "_class": "fill", "isEnabled": true, "fillType": 0,
                        "color": {"_class": "color", "red": 0.5, "green": 0.5, "blue": 0.5, "alpha": 1.0}
                    }]
                }
            },
            {
                "_class": "MSImmutableHotspotLayer",
                "do_objectID": "HOT",
                "name": "Hotspot",
                "frame": {"_class": "rect", "x": 80, "y": 0, "width": 40, "height": 40}
            }
        ]
    });
    let instance = json!({
        "_class": "symbolInstance",
        "do_objectID": "INST-1",
        "name": "Instance",
        "symbolID": "SYM-6039",
        "frame": {"_class": "rect", "x": 0, "y": 120, "width": 120, "height": 80},
        "overrideValues": [
            {"_class": "overrideValue", "overrideName": "HOT_flowDestination", "value": "TARGET-A"},
            {"_class": "overrideValue", "overrideName": "BG_tintColor",
             "value": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 1.0, "alpha": 1.0}}
        ]
    });
    let none = json!({
        "_class": "symbolInstance",
        "do_objectID": "INST-NONE",
        "name": "No target",
        "symbolID": "SYM-6039",
        "frame": {"_class": "rect", "x": 0, "y": 220, "width": 120, "height": 80},
        "overrideValues": [
            {"_class": "overrideValue", "overrideName": "HOT_flowDestination", "value": ""}
        ]
    });
    archive(vec![target, master, instance, none])
}

#[test]
fn hotspot_destination_and_tint_overrides_are_editable_and_round_trip() {
    let mut doc = import_sketch_report(&fixture()).unwrap().document;
    components::resolve(&mut doc).unwrap();
    let instance = doc.nodes["INST-1"].instance.as_ref().unwrap();
    let hot = instance.overrides.get("HOT").expect("hotspot override");
    assert_eq!(
        hot["prototypeInteractions"],
        json!([{
            "trigger": "click",
            "actions": [{ "kind": "navigate", "target": "TARGET-A", "transitionStyle": "none" }]
        }])
    );
    let bg = instance.overrides.get("BG").expect("tint override");
    let fills = bg["fills"].as_array().expect("editable fills override");
    assert_eq!(fills[0]["kind"], "solid");
    assert_eq!(fills[0]["color"], "#0000ff");
    let none = doc.nodes["INST-NONE"].instance.as_ref().unwrap();
    assert_eq!(none.overrides["HOT"]["prototypeInteractions"], json!([]));

    let materialized_bg = doc
        .nodes
        .values()
        .find(|n| {
            n.instance_origin
                .as_ref()
                .is_some_and(|o| o.owner == "INST-1")
                && n.name == "BG"
        })
        .unwrap();
    assert_eq!(materialized_bg.fills[0].color, "#0000ff");

    let exported = export_sketch(&doc).unwrap();
    let layers = page_layers(&exported);
    let exported_instance = layers
        .iter()
        .find(|l| {
            l["_class"] == "symbolInstance"
                && l["overrideValues"].as_array().is_some_and(|values| {
                    values.iter().any(|v| {
                        v["overrideName"]
                            .as_str()
                            .is_some_and(|n| n.ends_with("_flowDestination"))
                            && v["value"].as_str().is_some_and(|value| !value.is_empty())
                    })
                })
        })
        .unwrap();
    let values = exported_instance["overrideValues"].as_array().unwrap();
    let destination = values
        .iter()
        .find(|v| {
            v["overrideName"]
                .as_str()
                .is_some_and(|n| n.ends_with("_flowDestination"))
        })
        .expect("native hotspot override");
    let exported_target = layers.iter().find(|l| l["name"] == "Target").unwrap();
    assert_eq!(destination["value"], exported_target["do_objectID"]);
    let tint = values
        .iter()
        .find(|v| {
            v["overrideName"]
                .as_str()
                .is_some_and(|n| n.ends_with("_tintColor"))
        })
        .expect("native tint override");
    assert_eq!(tint["value"]["blue"], 1.0);
    assert_eq!(
        values
            .iter()
            .filter(|v| {
                v["overrideName"]
                    .as_str()
                    .is_some_and(|n| n.ends_with("_flowDestination"))
            })
            .count(),
        1
    );

    let again = import_sketch_report(&exported).unwrap().document;
    let again_instance = again.nodes["INST-1"].instance.as_ref().unwrap();
    assert_eq!(
        again_instance.overrides["HOT"]["prototypeInteractions"],
        json!([{
            "trigger": "click",
            "actions": [{ "kind": "navigate", "target": "TARGET-A", "transitionStyle": "none" }]
        }])
    );
    assert_eq!(
        again_instance.overrides["BG"]["fills"][0]["color"],
        "#0000ff"
    );
    assert_eq!(
        again.nodes["INST-NONE"]
            .instance
            .as_ref()
            .unwrap()
            .overrides["HOT"]["prototypeInteractions"],
        json!([])
    );
}
