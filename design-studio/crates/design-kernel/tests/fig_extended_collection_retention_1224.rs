//! Futureox-authored `.fig` round trips retain extended variable collections
//! (inheritance links, sparse overrides including alias overrides, and active
//! modes) via bounded meta.json retention while Figma-compatible wire output
//! stays unchanged. Malformed or non-Futureox meta is ignored fail-closed.
use futureox_design_kernel::{
    design_system::{self, list_effective_variables_for_collection, value_in_collection},
    fig, interop,
    scene::Document,
    validate_document_json,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::{Cursor, Write};

fn extended_document() -> Document {
    let doc: Document = serde_json::from_value(json!({
        "schemaVersion": 42,
        "id": "extended-retention",
        "name": "Extended Collection Retention",
        "pages": [{
            "id": "page",
            "name": "Page",
            "background": "#ffffff",
            "children": ["base-box", "brand-box"]
        }],
        "designSystem": {
            "collections": {
                "base": {
                    "name": "Base Brand",
                    "modes": ["Light", "Dark"],
                    "defaultMode": "Light"
                },
                "brand": {
                    "name": "Brand",
                    "modes": ["Light", "Dark"],
                    "defaultMode": "Light",
                    "extendsCollectionId": "base",
                    "overrides": {
                        "blue": {"Light": "#ff3300"},
                        "accent": {"Light": {"alias": "rose"}},
                        "spacing": {"Dark": 64.5},
                        "flag": {"Light": false},
                        "label": {"Dark": "brand-dark"}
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
            "activeModes": {
                "base": "Light",
                "brand": "Dark",
                "compact": "Light"
            },
            "variables": {
                "blue": {
                    "name": "Color/Blue",
                    "collection": "base",
                    "kind": "color",
                    "values": {"Light": "#0055ff", "Dark": "#4488ff"}
                },
                "rose": {
                    "name": "Color/Rose",
                    "collection": "base",
                    "kind": "color",
                    "values": {"Light": "#ff00aa", "Dark": "#aa00ff"}
                },
                "accent": {
                    "name": "Color/Accent",
                    "collection": "base",
                    "kind": "color",
                    "values": {
                        "Light": {"alias": "blue"},
                        "Dark": {"alias": "blue"}
                    }
                },
                "spacing": {
                    "name": "Spacing/MD",
                    "collection": "base",
                    "kind": "number",
                    "values": {"Light": 120.0, "Dark": 140.0}
                },
                "flag": {
                    "name": "Flag",
                    "collection": "base",
                    "kind": "boolean",
                    "values": {"Light": true, "Dark": true}
                },
                "label": {
                    "name": "Label",
                    "collection": "base",
                    "kind": "string",
                    "values": {"Light": "base-light", "Dark": "base-dark"}
                }
            }
        },
        "prototype": {
            "interactions": {
                "base-box": [{
                    "trigger": "click",
                    "condition": {"variable": "flag", "equals": true},
                    "actions": [{"kind": "back"}]
                }]
            }
        },
        "nodes": {
            "base-box": {
                "id": "base-box",
                "name": "Base Box",
                "kind": "rectangle",
                "width": 100.0,
                "height": 40.0,
                "fills": [{"kind": "solid", "color": "#0055ff"}],
                "bindings": {"fills.0.color": "accent", "width": "spacing"}
            },
            "brand-box": {
                "id": "brand-box",
                "name": "Brand Box",
                "kind": "rectangle",
                "width": 100.0,
                "height": 40.0,
                "variableModes": {"brand": "Light"},
                "fills": [{"kind": "solid", "color": "#0055ff"}],
                "bindings": {"fills.0.color": "accent", "width": "spacing"}
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    doc
}

fn exported_meta(bytes: &[u8]) -> Value {
    let files = interop::read_fig_zip_public(bytes).unwrap();
    let meta = files
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("meta.json"))
        .map(|(_, data)| data)
        .expect("meta.json");
    serde_json::from_slice(meta).unwrap()
}

fn archive_with_meta(bytes: &[u8], meta: &Value) -> Vec<u8> {
    let files = interop::read_fig_zip_public(bytes).unwrap();
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, data) in files {
        writer.start_file(name.as_str(), options).unwrap();
        if name.eq_ignore_ascii_case("meta.json") {
            writer
                .write_all(&serde_json::to_vec(meta).unwrap())
                .unwrap();
        } else {
            writer.write_all(&data).unwrap();
        }
    }
    writer.finish().unwrap().into_inner()
}

fn plain_meta(bytes: &[u8]) -> Value {
    // Replace meta with a minimal malformed/foreign author marker keeping only
    // archive identity so the canvas imports through the ordinary path.
    let mut meta = exported_meta(bytes);
    meta.as_object_mut()
        .unwrap()
        .remove("futureox_variable_collections");
    meta.as_object_mut()
        .unwrap()
        .remove("futureox_text_weights");
    meta.as_object_mut()
        .unwrap()
        .remove("futureox_text_paragraph_fixed");
    meta.as_object_mut()
        .unwrap()
        .remove("futureox_effect_flags");
    meta.as_object_mut()
        .unwrap()
        .remove("futureox_network_handles");
    meta
}

#[test]
fn futureox_fig_roundtrip_restores_extended_collections_overrides_and_active_modes() {
    let source = extended_document();
    let source_system = source.design_system.as_ref().unwrap().clone();
    let bytes = fig::export_fig(&source).unwrap();
    let meta = exported_meta(&bytes);
    assert_eq!(meta["generator"], "futureox-design");
    let retained = &meta["futureox_variable_collections"];
    assert_eq!(retained["version"], 1);
    let brand_meta = retained["collections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] == "brand")
        .expect("brand retention entry");
    assert_eq!(brand_meta["extends"], "base");
    assert_eq!(brand_meta["modes"], json!(["Light", "Dark"]));
    assert_eq!(brand_meta["overrides"]["blue"]["Light"], json!("#ff3300"));
    assert_eq!(
        brand_meta["overrides"]["accent"]["Light"],
        json!({"alias": "rose"})
    );
    assert_eq!(retained["activeModes"]["brand"], "Dark");

    let reopened = fig::import_fig_native(&bytes).unwrap();
    reopened.validate().unwrap();
    let system = reopened.design_system.as_ref().unwrap();
    assert_eq!(system.collections, source_system.collections);
    assert_eq!(system.active_modes, source_system.active_modes);
    for (id, variable) in &source_system.variables {
        assert_eq!(
            system.variables.get(id),
            Some(variable),
            "variable {id} must keep its original id and values"
        );
    }
    design_system::validate_collection_inheritance(system).unwrap();

    // Base collection values remain intact; overrides only apply in the
    // extended collection context.
    let base_light = BTreeMap::from([("base".into(), "Light".into())]);
    assert_eq!(
        value_in_collection(system, "base", "blue", &base_light).unwrap(),
        json!("#0055ff")
    );
    assert_eq!(
        value_in_collection(system, "base", "accent", &base_light).unwrap(),
        json!("#0055ff")
    );
    assert_eq!(
        value_in_collection(
            system,
            "base",
            "spacing",
            &BTreeMap::from([("base".into(), "Dark".into())])
        )
        .unwrap(),
        json!(140.0)
    );

    let brand_light = BTreeMap::from([("brand".into(), "Light".into())]);
    let brand_dark = BTreeMap::from([("brand".into(), "Dark".into())]);
    assert_eq!(
        value_in_collection(system, "brand", "blue", &brand_light).unwrap(),
        json!("#ff3300")
    );
    assert_eq!(
        value_in_collection(system, "brand", "blue", &brand_dark).unwrap(),
        json!("#4488ff")
    );
    assert_eq!(
        value_in_collection(system, "brand", "accent", &brand_light).unwrap(),
        json!("#ff00aa")
    );
    assert_eq!(
        value_in_collection(system, "brand", "accent", &brand_dark).unwrap(),
        json!("#4488ff")
    );
    assert_eq!(
        value_in_collection(system, "brand", "spacing", &brand_light).unwrap(),
        json!(120.0)
    );
    assert_eq!(
        value_in_collection(system, "brand", "spacing", &brand_dark).unwrap(),
        json!(64.5)
    );
    assert_eq!(
        value_in_collection(system, "brand", "flag", &brand_light).unwrap(),
        json!(false)
    );
    assert_eq!(
        value_in_collection(system, "brand", "label", &brand_dark).unwrap(),
        json!("brand-dark")
    );
    // Compact mode falls back to the parent brand default Light and inherits
    // the brand accent alias override, while its own sparse Compact override
    // still wins for spacing.
    let compact_compact = BTreeMap::from([("compact".into(), "Compact".into())]);
    assert_eq!(
        value_in_collection(system, "compact", "accent", &compact_compact).unwrap(),
        json!("#ff00aa")
    );
    assert_eq!(
        value_in_collection(system, "compact", "spacing", &compact_compact).unwrap(),
        json!(48.0)
    );

    let effective = list_effective_variables_for_collection(system, "brand").unwrap();
    let accent = effective.iter().find(|entry| entry.id == "accent").unwrap();
    assert!(accent.inherited && accent.overridden);
    assert_eq!(accent.overridden_modes, vec!["Light"]);
    assert_eq!(accent.effective_values["Light"], json!({"alias": "rose"}));
    let spacing = effective
        .iter()
        .find(|entry| entry.id == "spacing")
        .unwrap();
    assert_eq!(spacing.overridden_modes, vec!["Dark"]);
    assert_eq!(spacing.effective_values["Dark"], json!(64.5));

    // The restored non-default document active mode participates in resolution.
    assert_eq!(
        design_system::value(system, "blue", &system.active_modes).unwrap(),
        json!("#4488ff")
    );

    let brand_box = reopened
        .nodes
        .values()
        .find(|node| node.name == "Brand Box")
        .unwrap();
    assert_eq!(
        brand_box.variable_modes.get("brand").map(String::as_str),
        Some("Light")
    );
    assert_eq!(brand_box.bindings["width"], "spacing");
    assert_eq!(brand_box.bindings["fills.0.color"], "accent");
    let base_box_id = reopened
        .nodes
        .values()
        .find(|node| node.name == "Base Box")
        .unwrap()
        .id
        .clone();
    let actions = &reopened.prototype.as_ref().unwrap().interactions[&base_box_id][0].actions;
    let guard = actions
        .iter()
        .find(|action| action.kind == "if")
        .expect("prototype condition guard");
    let guard_expression = serde_json::to_value(guard.expression.as_ref().unwrap()).unwrap();
    assert_eq!(guard_expression["left"]["kind"], "variable");
    assert_eq!(guard_expression["left"]["id"], "flag");

    // Serialized FD JSON cold start still passes stateless admission.
    let json = serde_json::to_string(&reopened).unwrap();
    validate_document_json(&json).unwrap();
    let cold: Document = serde_json::from_str(&json).unwrap();
    assert_eq!(cold, reopened);
    cold.validate().unwrap();
}

#[test]
fn non_futureox_generator_ignores_retention_and_stays_honest() {
    let source = extended_document();
    let bytes = fig::export_fig(&source).unwrap();
    let mut meta = exported_meta(&bytes);
    meta["generator"] = json!("figma");
    let archive = archive_with_meta(&bytes, &meta);
    let reopened = fig::import_fig_native(&archive).unwrap();
    reopened.validate().unwrap();
    let system = reopened.design_system.as_ref().unwrap();
    let brand = system
        .collections
        .values()
        .find(|collection| collection.name == "Brand")
        .unwrap();
    assert_eq!(brand.extends_collection_id, None);
    assert!(brand.overrides.is_empty());
    let compact = system
        .collections
        .values()
        .find(|collection| collection.name == "Compact")
        .unwrap();
    assert_eq!(compact.extends_collection_id, None);
    assert!(compact.overrides.is_empty());
    // Imported IDs stay GUID-derived rather than restored from retention.
    let brand_id = system
        .collections
        .iter()
        .find(|(_, collection)| collection.name == "Brand")
        .map(|(id, _)| id.clone())
        .unwrap();
    assert!(brand_id.starts_with("fig-"));
    assert!(!system.collections.contains_key("brand"));
    assert_eq!(
        system.active_modes.get(&brand_id).map(String::as_str),
        Some("Light")
    );
}

#[test]
fn malformed_unknown_and_oversized_variable_retention_is_ignored_fail_closed() {
    let source = extended_document();
    let bytes = fig::export_fig(&source).unwrap();
    let valid_meta = exported_meta(&bytes);

    // Wrong field type, unknown version, and malformed JSON all fall back to
    // the ordinary import without errors or partial corruption.
    let mut variants = Vec::new();
    let mut wrong_type = plain_meta(&bytes);
    wrong_type["futureox_variable_collections"] = json!("not-an-object");
    variants.push(wrong_type);
    let mut unknown_version = plain_meta(&bytes);
    let mut retention = valid_meta["futureox_variable_collections"].clone();
    retention["version"] = json!(999);
    unknown_version["futureox_variable_collections"] = retention;
    variants.push(unknown_version);
    for meta in variants {
        let reopened = fig::import_fig_native(&archive_with_meta(&bytes, &meta)).unwrap();
        reopened.validate().unwrap();
        let system = reopened.design_system.as_ref().unwrap();
        let brand = system
            .collections
            .values()
            .find(|collection| collection.name == "Brand")
            .unwrap();
        assert_eq!(brand.extends_collection_id, None);
        assert!(brand.overrides.is_empty());
    }

    // Malformed retention entries: unknown collection GUID, missing parent,
    // missing variables/modes, wrong-kind alias, invalid color, alias cycle,
    // and an oversized entry count all get ignored or bounded, and valid
    // entries on the same sidecar still apply cleanly.
    let mut crafted = valid_meta["futureox_variable_collections"].clone();
    let collections = crafted["collections"].as_array_mut().unwrap();
    let brand_entry = collections
        .iter_mut()
        .find(|entry| entry["id"] == "brand")
        .unwrap();
    brand_entry["overrides"]["ghost"] = json!({"Light": "#ffffff"});
    brand_entry["overrides"]["blue"]["Dark"] = json!("#zzzzzz");
    brand_entry["overrides"]["spacing"]["Light"] = json!({"alias": "accent"});
    brand_entry["overrides"]["flag"]["Dark"] = json!({"alias": "blue"});
    brand_entry["overrides"]["label"]["Light"] = json!({"alias": "missing"});
    brand_entry["overrides"]["blue"]["Light"] = json!("#ff3300");
    brand_entry["overrides"]["accent"]["Light"] = json!({"alias": "rose"});
    // A self-alias override would close an alias cycle and must be rejected.
    brand_entry["overrides"]["rose"] = json!({"Light": {"alias": "rose"}});
    let compact_entry = collections
        .iter_mut()
        .find(|entry| entry["id"] == "compact")
        .unwrap();
    compact_entry["extends"] = json!("missing-parent");
    // Unknown collection GUID and oversized unknown entries are ignored.
    collections.push(json!({
        "id": "ghost-collection",
        "guid": [99, 99],
        "extends": "base",
        "overrides": {
            "ghost": {"Light": "#ffffff"}
        }
    }));
    for index in 0..200 {
        collections.push(json!({
            "id": format!("extra-{index}"),
            "guid": [200, index],
            "overrides": {"blue": {"Light": "#ffffff"}}
        }));
    }
    let mut oversized = plain_meta(&bytes);
    oversized["futureox_variable_collections"] = crafted;
    let reopened = fig::import_fig_native(&archive_with_meta(&bytes, &oversized)).unwrap();
    reopened.validate().unwrap();
    let system = reopened.design_system.as_ref().unwrap();
    design_system::validate_collection_inheritance(system).unwrap();
    let brand = &system.collections["brand"];
    assert_eq!(brand.extends_collection_id.as_deref(), Some("base"));
    // Valid sparse overrides still apply; invalid ones are not inserted.
    assert_eq!(brand.overrides["blue"]["Light"], json!("#ff3300"));
    assert!(!brand.overrides["blue"].contains_key("Dark"));
    assert_eq!(brand.overrides["accent"]["Light"], json!({"alias": "rose"}));
    assert_eq!(brand.overrides["spacing"]["Dark"], json!(64.5));
    assert!(!brand.overrides.contains_key("ghost"));
    assert!(!brand.overrides.contains_key("rose"));
    assert!(!brand.overrides["flag"].contains_key("Dark"));
    assert!(!brand.overrides["label"].contains_key("Light"));
    // Missing parent keeps compact unattached and its ancestor-only override
    // invalid, so it is skipped rather than accepted against a broken chain.
    let compact = &system.collections["compact"];
    assert_eq!(compact.extends_collection_id, None);
    assert!(compact.overrides.is_empty());
    // Oversized value is ignored while valid sibling values survive.
    let mut long_value = valid_meta["futureox_variable_collections"].clone();
    long_value["collections"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|entry| entry["id"] == "brand")
        .unwrap()["overrides"]["blue"]["Light"] = json!("x".repeat(9000));
    let mut long_meta = plain_meta(&bytes);
    long_meta["futureox_variable_collections"] = long_value;
    let reopened_long = fig::import_fig_native(&archive_with_meta(&bytes, &long_meta)).unwrap();
    reopened_long.validate().unwrap();
    let system = reopened_long.design_system.as_ref().unwrap();
    assert!(
        !system.collections["brand"]
            .overrides
            .get("blue")
            .is_some_and(|modes| modes.contains_key("Light"))
    );
    assert_eq!(
        system.collections["brand"].overrides["spacing"]["Dark"],
        json!(64.5)
    );

    // Corrupt JSON meta.json (not parseable) still imports the canvas without
    // retention and validates.
    let files = interop::read_fig_zip_public(&bytes).unwrap();
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, data) in files {
        writer.start_file(name.as_str(), options).unwrap();
        if name.eq_ignore_ascii_case("meta.json") {
            writer.write_all(b"{not json").unwrap();
        } else {
            writer.write_all(&data).unwrap();
        }
    }
    let corrupt = writer.finish().unwrap().into_inner();
    let reopened_corrupt = fig::import_fig_native(&corrupt).unwrap();
    reopened_corrupt.validate().unwrap();
    assert_eq!(
        reopened_corrupt
            .design_system
            .as_ref()
            .unwrap()
            .collections
            .values()
            .find(|collection| collection.name == "Brand")
            .unwrap()
            .extends_collection_id,
        None
    );
}
