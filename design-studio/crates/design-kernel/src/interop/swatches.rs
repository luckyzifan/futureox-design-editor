//! Executable subset of the native swatch tables. Keep the original records
//! for precision and unsupported swatch kinds. Bind by identity, never name.
use super::*;
use crate::design_system::{Collection, DesignSystem, Variable};

pub(super) const IDS: &str = "sketchSwatchVariables";
pub(super) const STYLES: &str = "sketchInstalledStyles";

fn uuid(value: &Value) -> Option<&str> {
    let id = value.as_str()?;
    (id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        }))
    .then_some(id)
}

fn decoded(raw: &Value, space: ColorSpace) -> Option<String> {
    if raw["_class"] != "color"
        || !["red", "green", "blue", "alpha"]
            .iter()
            .all(|k| raw[*k].as_f64().is_some_and(|v| (0. ..=1.).contains(&v)))
    {
        return None;
    }
    // A P3 swatch can be installed in an sRGB document. A bare hex would
    // retag the same numbers as sRGB instead of retaining their origin.
    Some(if space == ColorSpace::DisplayP3 {
        sketch_css_color(raw, space, color_alpha(raw))
    } else {
        gradient_stop_color(raw, space)
    })
}

struct Candidate {
    wire: String,
    key: String,
    library: String,
    name: String,
    value: String,
    description: String,
}

fn candidates(system: &DesignSystem, space: ColorSpace) -> Vec<Candidate> {
    let mut out = Vec::new();
    for (table, external) in [("sharedSwatches", false), ("foreignSwatches", true)] {
        let Some(data) = system.sketch_containers.get(table) else {
            continue;
        };
        let Some(entries) = (if external { data } else { &data["objects"] }).as_array() else {
            continue;
        };
        for entry in entries {
            let swatch = if external {
                &entry["localSwatch"]
            } else {
                entry
            };
            let (Some(wire), Some(name), Some(value)) = (
                uuid(&swatch["do_objectID"]),
                swatch["name"]
                    .as_str()
                    .filter(|s| !s.is_empty() && s.len() <= 512),
                decoded(&swatch["value"], space),
            ) else {
                continue;
            };
            let mut key = wire.to_owned();
            let mut collection = "Colors".to_string();
            if external {
                let (Some(lib), Some(remote)) =
                    (uuid(&entry["libraryID"]), uuid(&entry["remoteSwatchID"]))
                else {
                    continue;
                };
                key = format!("{}/{remote}", lib.to_ascii_lowercase());
                collection = entry["sourceLibraryName"]
                    .as_str()
                    .filter(|s| s.len() <= 512)
                    .unwrap_or("Library")
                    .to_owned();
            }
            let description = swatch["userDescription"]
                .as_str()
                .filter(|v| crate::design_system::valid_variable_description(v))
                .unwrap_or_default();
            out.push(Candidate {
                wire: wire.to_owned(),
                key,
                library: collection,
                name: name.into(),
                value,
                description: description.into(),
            });
            // Do not import a prefix of a collection where later IDs could collide.
            if out.len() > 4096 {
                return vec![];
            }
        }
    }
    out
}

pub(super) fn admit(doc: &mut Document) {
    let Some(system) = doc.design_system.as_mut() else {
        return;
    };
    let space = doc.color_management.unwrap_or_default().document_space;
    let mut wire_ids = BTreeMap::new();
    let entries = candidates(system, space);
    let mut wires = BTreeSet::new();
    let mut keys = BTreeSet::new();
    let mut conflicts = BTreeSet::new();
    for Candidate { wire, key, .. } in &entries {
        for (s, set) in [(wire, &mut wires), (key, &mut keys)] {
            let folded = s.to_ascii_uppercase();
            if !set.insert(folded.clone()) {
                conflicts.insert(folded);
            }
        }
    }
    let mut ids = Map::new();
    for Candidate {
        wire,
        key,
        library,
        name,
        value,
        description,
    } in entries
    {
        if conflicts.contains(&wire.to_ascii_uppercase())
            || conflicts.contains(&key.to_ascii_uppercase())
            || system.variables.contains_key(&key)
            || system.variables.len() >= 4096
        {
            continue;
        }
        let collection = key
            .split_once('/')
            .map(|(lib, _)| format!("{lib}/SketchColors"))
            .unwrap_or_else(|| "SketchColors".into());
        if !system.collections.contains_key(&collection) && system.collections.len() >= 128 {
            continue;
        }
        system
            .collections
            .entry(collection.clone())
            .or_insert_with(|| Collection {
                name: library,
                modes: vec!["Default".into()],
                default_mode: "Default".into(),
            });
        let variable = Variable {
            name,
            collection,
            kind: "color".into(),
            values: BTreeMap::from([("Default".into(), json!(value))]),
            scopes: None,
            description,
            code_syntax: Default::default(),
        };
        system.variables.insert(key.clone(), variable);
        ids.insert(key.clone(), json!(wire));
        wire_ids.insert(wire.to_ascii_uppercase(), key);
    }
    if ids.is_empty() {
        return;
    }
    system
        .sketch_containers
        .insert(IDS.into(), Value::Object(ids));
    doc.schema_version = doc.schema_version.max(4);
    let Some(metadata) = system
        .sketch_containers
        .get_mut("nodeMetadata")
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    for (id, entry) in metadata {
        let Some(bindings) = entry.get_mut("bindings").and_then(Value::as_object_mut) else {
            continue;
        };
        let Some(node) = doc.nodes.get_mut(id) else {
            continue;
        };
        for (slot, path) in slots(node) {
            let receipt = format!("sketchSwatchID.{slot}");
            let Some(key) = bindings
                .get(&receipt)
                .and_then(Value::as_str)
                .and_then(|wire| wire_ids.get(&wire.to_ascii_uppercase()))
            else {
                continue;
            };
            if bindings.contains_key(&format!("sketchAdaptableColor.{slot}")) {
                continue;
            }
            let Some(swatch) = system.variables[key].values["Default"].as_str() else {
                continue;
            };
            // Solid fills move their native alpha to paint.opacity on import.
            // Once linked, the variable supplies its own intrinsic alpha.
            // Keep only the independent factor so it isn't applied twice.
            let paint = if let Some(i) = slot.strip_prefix("fill.") {
                &mut node.fills[i.parse::<usize>().unwrap()]
            } else {
                &mut node.strokes[slot[7..].parse::<usize>().unwrap()].paint
            };
            let (Ok((_, _, source)), Ok((_, _, target))) = (
                crate::color::parse(&paint.color, space),
                crate::color::parse(swatch, space),
            ) else {
                continue;
            };
            let alpha = source as f64 * paint.opacity;
            let target = target as f64;
            if alpha > target + 1e-7 {
                continue;
            }
            paint.opacity = if target == 0. {
                1.
            } else {
                (alpha / target).min(1.)
            };
            paint.color = swatch.to_owned();
            node.bindings.insert(path, key.clone());
            // If detached later, the stale receipt must not resurrect the link.
            bindings.remove(&receipt);
        }
    }
}

fn slots(node: &Node) -> Vec<(String, String)> {
    let mut slots = Vec::new();
    if node.sketch_layer_style_overridden || !node.style_refs.contains_key("fills") {
        for (i, paint) in node.fills.iter().enumerate().take(16) {
            if paint.kind == "solid" {
                slots.push((format!("fill.{i}"), format!("fills.{i}.color")));
            }
        }
    }
    if !node.style_refs.contains_key("strokes") {
        for (i, stroke) in node.strokes.iter().enumerate().take(16) {
            if stroke.paint.kind == "solid" {
                slots.push((format!("border.{i}"), format!("strokes.{i}.paint.color")));
            }
        }
    }
    slots
}

pub(super) fn link_layer(doc: &Document, node: &Node, layer: &mut Map<String, Value>) {
    let Some(ids) = doc
        .design_system
        .as_ref()
        .and_then(|s| s.sketch_containers.get(IDS))
    else {
        return;
    };
    for (slot, path) in slots(node) {
        let Some(wire) = node
            .bindings
            .get(&path)
            .and_then(|key| ids.get(key))
            .and_then(uuid)
        else {
            continue;
        };
        if let Some(object) = adaptable_slot_in_layer(layer, &slot).and_then(Value::as_object_mut) {
            object.insert("swatchID".into(), json!(wire));
        }
    }
}

pub(super) fn export(document: &mut Value, doc: &Document) -> Result<()> {
    let Some(system) = &doc.design_system else {
        return Ok(());
    };
    let Some(ids) = system.sketch_containers.get(IDS).and_then(Value::as_object) else {
        return Ok(());
    };
    let settings = doc.color_management.unwrap_or_default();
    let mut by_id = BTreeMap::new();
    for (key, id) in ids {
        let Some(wire) = uuid(id) else {
            return Err(Error::Unsupported("Invalid native swatch ID".into()));
        };
        if let Some(variable) = system.variables.get(key) {
            if by_id
                .insert(wire.to_ascii_uppercase(), (key, variable))
                .is_some()
            {
                return Err(Error::Unsupported("Ambiguous native swatch ID".into()));
            }
        }
    }
    for (path, foreign) in [
        ("/sharedSwatches/objects", false),
        ("/foreignSwatches", true),
    ] {
        let Some(entries) = document.pointer_mut(path).and_then(Value::as_array_mut) else {
            continue;
        };
        for entry in entries {
            let swatch = if foreign {
                let Some(local) = entry.get_mut("localSwatch") else {
                    continue;
                };
                local
            } else {
                entry
            };
            let Some(wire) = uuid(&swatch["do_objectID"]) else {
                continue;
            };
            let Some((key, variable)) = by_id.remove(&wire.to_ascii_uppercase()) else {
                continue;
            };
            let value = crate::design_system::value(system, key, &system.active_modes)
                .map_err(Error::InvalidDocument)?;
            let Some(color) = value.as_str().filter(|_| variable.kind == "color") else {
                return Err(Error::Unsupported(
                    "Expected a native color variable".into(),
                ));
            };
            if decoded(&swatch["value"], settings.document_space).as_deref() != Some(color) {
                swatch["value"] = hex_to_rgba(color, 1., settings)?;
            }
            swatch["name"] = json!(variable.name);
            // Older FD documents can have an empty description alongside
            // unadmitted keyword metadata. Keep it until explicitly edited.
            if !variable.description.is_empty() {
                swatch["userDescription"] = json!(variable.description);
            }
        }
    }
    // Only local assets created in the Sketch editor may introduce a new
    // native swatch. A missing foreign definition remains an export error.
    for (wire, (key, variable)) in by_id {
        if variable.collection != "SketchColors"
            || !key.eq_ignore_ascii_case(&wire)
            || variable.kind != "color"
        {
            return Err(Error::Unsupported(
                "Missing native swatch definition".into(),
            ));
        }
        let value = crate::design_system::value(system, key, &system.active_modes)
            .map_err(Error::InvalidDocument)?;
        let raw = value
            .as_str()
            .ok_or_else(|| Error::Unsupported("Invalid native color variable".into()))?;
        if document.get("sharedSwatches").is_none() {
            document["sharedSwatches"] = json!({"_class":"swatchContainer","objects":[]});
        }
        let entries = document
            .pointer_mut("/sharedSwatches/objects")
            .and_then(Value::as_array_mut)
            .ok_or_else(|| Error::Unsupported("Invalid native color table".into()))?;
        let mut swatch = json!({"_class":"swatch","do_objectID":wire,"name":variable.name,
            "value":hex_to_rgba(raw,1.,settings)?});
        if !variable.description.is_empty() {
            swatch["userDescription"] = json!(variable.description);
        }
        entries.push(swatch);
    }
    Ok(())
}

/// The live shared definition is already built from the resolved document.
/// Only explicit snapshots from an installed library can claim an external ID.
pub(super) fn export_installed_styles(document: &mut Value, doc: &Document) -> Result<()> {
    let Some(system) = doc.design_system.as_ref() else {
        return Ok(());
    };
    let Some(owned) = system
        .sketch_containers
        .get(STYLES)
        .and_then(Value::as_object)
    else {
        return Ok(());
    };
    let mapping = owned
        .iter()
        .map(|(id, library)| (sketch_shared_style_id(id), (id, library)))
        .collect::<BTreeMap<_, _>>();
    for (local, foreign, class) in [
        (
            "layerStyles",
            "foreignLayerStyles",
            "MSImmutableForeignLayerStyle",
        ),
        (
            "layerTextStyles",
            "foreignTextStyles",
            "MSImmutableForeignTextStyle",
        ),
    ] {
        let mut extra = Vec::new();
        let some = document[local]["objects"]
            .as_array_mut()
            .ok_or_else(|| Error::Unsupported("Missing local style table".into()))?;
        for object in std::mem::take(some) {
            let Some(&(id, lib)) = object["do_objectID"]
                .as_str()
                .and_then(|key| mapping.get(key))
            else {
                some.push(object);
                continue;
            };
            let Some(library) = uuid(lib).and_then(|key| system.libraries.get(key)) else {
                return Err(Error::Unsupported("Missing style library".into()));
            };
            let raw = lib.as_str().unwrap();
            let Some(remote) = id
                .strip_prefix(raw)
                .and_then(|s| s.strip_prefix('/'))
                .filter(|v| !v.is_empty())
            else {
                return Err(Error::Unsupported("Unowned external style".into()));
            };
            extra.push(json!({"_class":class,"do_objectID":sketch_id(&format!("style:{id}")),
                "libraryID":raw.to_ascii_uppercase(),"sourceLibraryName":library.name,"symbolPrivate":false,
                "remoteStyleID":sketch_shared_style_id(remote),"localSharedStyle":object}));
        }
        if !extra.is_empty() {
            if document.get(foreign).is_none() {
                document[foreign] = json!([]);
            }
            let table = document[foreign]
                .as_array_mut()
                .ok_or_else(|| Error::Unsupported("Invalid external style table".into()))?;
            table.extend(extra);
        }
    }
    Ok(())
}
