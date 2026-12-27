//! Executable subset of the native swatch tables. Keep the original records
//! for precision and unsupported swatch kinds. Bind by identity, never name.
use super::*;
use crate::design_system::{Collection, DesignSystem, Variable};

pub(super) const IDS: &str = "sketchSwatchVariables";
pub(super) const STYLES: &str = "sketchInstalledStyles";
pub(crate) const DEFAULT_MODE: &str = "Default";
pub(crate) const LIGHT_MODE: &str = "Light";
pub(crate) const DARK_MODE: &str = "Dark";

fn uuid(value: &Value) -> Option<&str> {
    let id = value.as_str()?;
    futureox_design_foundation::id::is_uuid_shaped(id).then_some(id)
}

fn is_adaptive_collection(collection: &Collection) -> bool {
    collection.modes.iter().any(|m| m == LIGHT_MODE)
        && collection.modes.iter().any(|m| m == DARK_MODE)
}

fn is_sketch_color_collection_id(id: &str) -> bool {
    id == "SketchColors" || id.ends_with("/SketchColors")
}

fn decoded_plain(raw: &Value, space: ColorSpace) -> Option<String> {
    if raw.get("_class").is_some() && raw["_class"] != "color" {
        return None;
    }
    if !["red", "green", "blue", "alpha"].iter().all(|k| {
        raw[*k]
            .as_f64()
            .is_some_and(|v| v.is_finite() && (0. ..=1.).contains(&v))
    }) {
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

fn decoded(raw: &Value, space: ColorSpace) -> Option<String> {
    if raw["_class"] != "color" {
        return None;
    }
    decoded_plain(raw, space)
}

fn decoded_adaptable(raw: &Value, space: ColorSpace) -> Option<(String, Option<String>)> {
    if adaptable_is_adaptable(raw) {
        let light_raw = raw
            .get("light")
            .or_else(|| raw.get("lightColor"))
            .or_else(|| raw.get("color"))
            .filter(|v| v.is_object())?;
        let dark_raw = raw
            .get("dark")
            .or_else(|| raw.get("darkColor"))
            .filter(|v| v.is_object())?;
        let light = decoded_plain(light_raw, space)?;
        let dark = decoded_plain(dark_raw, space)?;
        return Some((light, Some(dark)));
    }
    Some((decoded(raw, space)?, None))
}

struct Candidate {
    wire: String,
    key: String,
    library: String,
    name: String,
    value: String,
    dark_value: Option<String>,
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
            let decoded_pair = decoded_adaptable(&swatch["value"], space)
                .or_else(|| decoded_adaptable(swatch, space));
            let (Some(wire), Some(name), Some((value, dark_value))) = (
                uuid(&swatch["do_objectID"]),
                swatch["name"]
                    .as_str()
                    .filter(|s| !s.is_empty() && s.len() <= 512),
                decoded_pair,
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
                dark_value,
                description: description.into(),
            });
            // Do not import a prefix of a collection where later IDs could collide.
            if out.len() > 4096 {
                return vec![];
            }
        }
    }
    if out.is_empty() {
        return out;
    }
    // If a swatch record stored only its primary light color while bound layers
    // carry an unambiguous matching MSAdaptableColor payload, admit the pair.
    if let Some(metadata) = system
        .sketch_containers
        .get("nodeMetadata")
        .and_then(Value::as_object)
    {
        let mut inferred: BTreeMap<String, Option<(String, String)>> = BTreeMap::new();
        for entry in metadata.values() {
            let Some(bindings) = entry.get("bindings").and_then(Value::as_object) else {
                continue;
            };
            for (k, v) in bindings {
                let Some(slot) = k.strip_prefix("sketchSwatchID.") else {
                    continue;
                };
                let Some(wire) = v
                    .as_str()
                    .filter(|s| futureox_design_foundation::id::is_uuid_shaped(s))
                else {
                    continue;
                };
                let Some(raw) = bindings
                    .get(&format!("sketchAdaptableColor.{slot}"))
                    .and_then(Value::as_str)
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                else {
                    continue;
                };
                let Some((light, Some(dark))) = decoded_adaptable(&raw, space) else {
                    continue;
                };
                let folded = wire.to_ascii_uppercase();
                match inferred.get(&folded) {
                    None => {
                        inferred.insert(folded, Some((light, dark)));
                    }
                    Some(Some(prev)) if prev.0 == light && prev.1 == dark => {}
                    Some(_) => {
                        inferred.insert(folded, None);
                    }
                }
            }
        }
        for candidate in &mut out {
            if candidate.dark_value.is_none()
                && let Some(Some((light, dark))) =
                    inferred.get(&candidate.wire.to_ascii_uppercase())
                && *light == candidate.value
            {
                candidate.dark_value = Some(dark.clone());
            }
        }
    }
    out
}

fn collection_key_for(key: &str) -> String {
    key.split_once('/')
        .map(|(lib, _)| format!("{lib}/SketchColors"))
        .unwrap_or_else(|| "SketchColors".into())
}

enum PaintSlot {
    Solid {
        stroke: bool,
        index: usize,
    },
    Stop {
        stroke: bool,
        index: usize,
        stop: usize,
    },
}

fn paint_slot(slot: &str) -> Option<PaintSlot> {
    let (stroke, rest) = if let Some(rest) = slot.strip_prefix("fill.") {
        (false, rest)
    } else if let Some(rest) = slot.strip_prefix("border.") {
        (true, rest)
    } else {
        return None;
    };
    let mut parts = rest.split('.');
    let index = parts.next()?.parse::<usize>().ok()?;
    match parts.next() {
        None => Some(PaintSlot::Solid { stroke, index }),
        Some("stop") => {
            let stop = parts.next()?.parse::<usize>().ok()?;
            parts.next().is_none().then_some(PaintSlot::Stop {
                stroke,
                index,
                stop,
            })
        }
        _ => None,
    }
}

fn paint_in_node(node: &Node, stroke: bool, index: usize) -> Option<&Paint> {
    if stroke {
        node.strokes.get(index).map(|stroke| &stroke.paint)
    } else {
        node.fills.get(index)
    }
}

fn remove_adaptable_lossy_note(bindings: &mut Map<String, Value>) {
    let still_adaptable = bindings.keys().any(|k| {
        k.starts_with("sketchAdaptableColor.")
            && k != "sketchAdaptableColor.updatableColors"
            && k != "sketchAdaptableColor.styleUpdatableColors"
    });
    if still_adaptable {
        return;
    }
    let Some(raw) = bindings.get("sketchImportLossy").and_then(Value::as_str) else {
        return;
    };
    let Ok(mut notes) = serde_json::from_str::<Vec<String>>(raw) else {
        return;
    };
    let before = notes.len();
    notes.retain(|n| n != "adaptable-color-appearance-values-in-bindings");
    if notes.len() == before {
        return;
    }
    if notes.is_empty() {
        bindings.remove("sketchImportLossy");
    } else if let Ok(encoded) = serde_json::to_string(&notes) {
        bindings.insert("sketchImportLossy".into(), json!(encoded));
    }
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
    let mut adaptive_collections = BTreeSet::new();
    for candidate in &entries {
        if candidate.dark_value.is_some()
            && !conflicts.contains(&candidate.wire.to_ascii_uppercase())
            && !conflicts.contains(&candidate.key.to_ascii_uppercase())
        {
            adaptive_collections.insert(collection_key_for(&candidate.key));
        }
    }
    let mut ids = Map::new();
    for Candidate {
        wire,
        key,
        library,
        name,
        value,
        dark_value,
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
        let collection = collection_key_for(&key);
        if !system.collections.contains_key(&collection) && system.collections.len() >= 128 {
            continue;
        }
        let adaptive = adaptive_collections.contains(&collection);
        system
            .collections
            .entry(collection.clone())
            .or_insert_with(|| {
                if adaptive {
                    Collection {
                        name: library,
                        hidden_from_publishing: false,
                        modes: vec![LIGHT_MODE.into(), DARK_MODE.into()],
                        default_mode: LIGHT_MODE.into(),
                        extends_collection_id: None,
                        overrides: BTreeMap::new(),
                    }
                } else {
                    Collection {
                        name: library,
                        hidden_from_publishing: false,
                        modes: vec![DEFAULT_MODE.into()],
                        default_mode: DEFAULT_MODE.into(),
                        extends_collection_id: None,
                        overrides: BTreeMap::new(),
                    }
                }
            });
        let values = if adaptive {
            let dark = dark_value.unwrap_or_else(|| value.clone());
            BTreeMap::from([
                (LIGHT_MODE.into(), json!(value)),
                (DARK_MODE.into(), json!(dark)),
            ])
        } else {
            BTreeMap::from([(DEFAULT_MODE.into(), json!(value))])
        };
        let variable = Variable {
            name,
            collection,
            kind: "color".into(),
            hidden_from_publishing: false,
            values,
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
        let mut resolved_any_adaptable = false;
        for (slot, path) in slots(node, Some(&system.styles)) {
            let receipt = format!("sketchSwatchID.{slot}");
            let Some(key) = bindings
                .get(&receipt)
                .and_then(Value::as_str)
                .and_then(|wire| wire_ids.get(&wire.to_ascii_uppercase()))
            else {
                continue;
            };
            let variable = &system.variables[key];
            let Some(collection) = system.collections.get(&variable.collection) else {
                continue;
            };
            let is_adaptive_var = is_adaptive_collection(collection);
            let adaptable_key = format!("sketchAdaptableColor.{slot}");
            if bindings.contains_key(&adaptable_key) && !is_adaptive_var {
                continue;
            }
            let Some(swatch) = variable
                .values
                .get(&collection.default_mode)
                .and_then(Value::as_str)
            else {
                continue;
            };
            if let Some(run_idx_str) = slot.strip_prefix("run.") {
                let Ok(run_idx) = run_idx_str.parse::<usize>() else {
                    continue;
                };
                let Some(run) = node.text_runs.get_mut(run_idx) else {
                    continue;
                };
                let Some(current_color) = run.color.as_deref() else {
                    continue;
                };
                if crate::color::parse(current_color, space).is_err()
                    || crate::color::parse(swatch, space).is_err()
                {
                    continue;
                }
                let prev_run_color = current_color.to_owned();
                run.color = Some(swatch.to_owned());
                node.bindings.insert(path, key.clone());
                if run_idx == 0
                    && node.fills.len() == 1
                    && node.fills[0].kind == "solid"
                    && node.fills[0].color == prev_run_color
                    && !node.bindings.contains_key("fills.0.color")
                    && (node.sketch_layer_style_overridden || !node.style_refs.contains_key("fills"))
                    && (node.sketch_text_style_overridden
                        || !node.style_refs.contains_key("textStyle"))
                {
                    node.fills[0].color = swatch.to_owned();
                    node.bindings.insert("fills.0.color".into(), key.clone());
                }
            } else if let Some(PaintSlot::Stop {
                stroke,
                index,
                stop,
            }) = paint_slot(&slot)
            {
                let Some(paint) = paint_in_node(node, stroke, index) else {
                    continue;
                };
                let Some(current) = paint.stops.get(stop) else {
                    continue;
                };
                if crate::color::parse(&current.color, space).is_err()
                    || crate::color::parse(swatch, space).is_err()
                {
                    continue;
                }
                let target = if stroke {
                    &mut node.strokes[index].paint
                } else {
                    &mut node.fills[index]
                };
                target.stops[stop].color = swatch.to_owned();
                node.bindings.insert(path, key.clone());
            } else {
                // Solid fills move their native alpha to paint.opacity on import.
                // Once linked, the variable supplies its own intrinsic alpha.
                // Keep only the independent factor so it isn't applied twice.
                let Some(PaintSlot::Solid { stroke, index }) = paint_slot(&slot) else {
                    continue;
                };
                let paint = if stroke {
                    &mut node.strokes[index].paint
                } else {
                    &mut node.fills[index]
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
            }
            // If detached later, the stale receipt must not resurrect the link.
            bindings.remove(&receipt);
            if is_adaptive_var && bindings.remove(&adaptable_key).is_some() {
                resolved_any_adaptable = true;
            }
            bindings.remove(&format!("sketchColorModel.{slot}"));
        }
        if resolved_any_adaptable {
            remove_adaptable_lossy_note(bindings);
        }
    }
}

/// Switches live canvas appearance resolution for adaptive Sketch color
/// collections (`Light` / `Dark` / `None` for Auto/primary default) and
/// resolves bound node colors immediately.
pub fn set_sketch_appearance(
    doc: &mut Document,
    mode: Option<&str>,
) -> std::result::Result<(), String> {
    let target_mode = match mode {
        None | Some("auto" | "Auto") => None,
        Some("light" | "Light") => Some(LIGHT_MODE),
        Some("dark" | "Dark") => Some(DARK_MODE),
        Some(_) => return Err("Unsupported Sketch appearance mode".into()),
    };
    if let Some(system) = doc.design_system.as_mut() {
        let collections: Vec<String> = system
            .collections
            .iter()
            .filter(|(id, col)| is_sketch_color_collection_id(id) && is_adaptive_collection(col))
            .map(|(id, _)| id.clone())
            .collect();
        for col_id in collections {
            match target_mode {
                Some(m) => {
                    system.active_modes.insert(col_id, m.into());
                }
                None => {
                    system.active_modes.remove(&col_id);
                }
            }
        }
    }
    crate::design_system::resolve(doc)
}

fn gradient_kind(kind: &str) -> bool {
    matches!(kind, "linear" | "radial" | "angular" | "diamond")
}

fn paint_slots(
    slots: &mut Vec<(String, String)>,
    slot_prefix: &str,
    path_prefix: &str,
    paint: &Paint,
) {
    if paint.kind == "solid" {
        slots.push((slot_prefix.to_owned(), format!("{path_prefix}.color")));
    } else if gradient_kind(&paint.kind) {
        for (stop, _) in paint
            .stops
            .iter()
            .enumerate()
            .take(crate::capacity::gradient_stops_limit())
        {
            slots.push((
                format!("{slot_prefix}.stop.{stop}"),
                format!("{path_prefix}.stops.{stop}.color"),
            ));
        }
    }
}

fn slots(
    node: &Node,
    styles: Option<&BTreeMap<String, crate::design_system::SharedStyle>>,
) -> Vec<(String, String)> {
    let mut slots = Vec::new();
    if node.sketch_layer_style_overridden || !node.style_refs.contains_key("fills") {
        for (i, paint) in node.fills.iter().enumerate().take(16) {
            paint_slots(
                &mut slots,
                &format!("fill.{i}"),
                &format!("fills.{i}"),
                paint,
            );
        }
    }
    let layer_style_owns_strokes = !node.sketch_layer_style_overridden
        && node.style_refs.get("fills").is_some_and(|id| {
            styles
                .and_then(|map| map.get(id))
                .is_some_and(|shared| !shared.strokes.is_empty())
        });
    if node.instance.is_none()
        && !node.style_refs.contains_key("strokes")
        && !layer_style_owns_strokes
    {
        for (i, stroke) in node.strokes.iter().enumerate().take(16) {
            paint_slots(
                &mut slots,
                &format!("border.{i}"),
                &format!("strokes.{i}.paint"),
                &stroke.paint,
            );
        }
    }
    if node.kind == "text" {
        for (i, run) in node.text_runs.iter().enumerate().take(64) {
            if run.color.is_some() {
                slots.push((format!("run.{i}"), format!("textRuns.{i}.color")));
            }
        }
    }
    slots
}

fn resolve_adaptive_pair(
    system: &DesignSystem,
    key: &str,
    variable: &Variable,
) -> std::result::Result<Option<(String, String)>, Error> {
    let Some(collection) = system.collections.get(&variable.collection) else {
        return Ok(None);
    };
    if !is_adaptive_collection(collection) {
        return Ok(None);
    }
    let light_modes = BTreeMap::from([(variable.collection.clone(), LIGHT_MODE.to_owned())]);
    let dark_modes = BTreeMap::from([(variable.collection.clone(), DARK_MODE.to_owned())]);
    let light_val =
        crate::design_system::value(system, key, &light_modes).map_err(Error::InvalidDocument)?;
    let dark_val =
        crate::design_system::value(system, key, &dark_modes).map_err(Error::InvalidDocument)?;
    let (Some(light), Some(dark)) = (
        light_val.as_str().filter(|_| variable.kind == "color"),
        dark_val.as_str().filter(|_| variable.kind == "color"),
    ) else {
        return Err(Error::Unsupported(
            "Expected a native color variable".into(),
        ));
    };
    Ok(Some((light.to_owned(), dark.to_owned())))
}

fn build_adaptable_color_json(
    existing: Option<&Value>,
    light_color: &str,
    dark_color: &str,
    opacity_scale: f64,
    swatch_id: Option<&str>,
    settings: ColorSettings,
) -> Result<Value> {
    let light_rgba = hex_to_rgba(light_color, opacity_scale, settings)?;
    let dark_rgba = hex_to_rgba(dark_color, opacity_scale, settings)?;
    let use_alt_keys = existing.is_some_and(|v| {
        v.get("lightColor").is_some_and(Value::is_object)
            && v.get("darkColor").is_some_and(Value::is_object)
    });
    let mut obj = existing
        .and_then(Value::as_object)
        .filter(|m| {
            m.get("_class")
                .and_then(Value::as_str)
                .is_some_and(|c| c.contains("AdaptableColor"))
                || use_alt_keys
                || (m.contains_key("light") && m.contains_key("dark"))
        })
        .cloned()
        .unwrap_or_else(|| {
            let mut map = Map::new();
            map.insert("_class".into(), json!("MSAdaptableColor"));
            map
        });
    if use_alt_keys {
        obj.insert("lightColor".into(), light_rgba);
        obj.insert("darkColor".into(), dark_rgba);
    } else {
        obj.insert("light".into(), light_rgba);
        obj.insert("dark".into(), dark_rgba);
    }
    if let Some(wire) = swatch_id {
        obj.insert("swatchID".into(), json!(wire));
    }
    Ok(Value::Object(obj))
}

pub(super) fn link_layer(doc: &Document, node: &Node, layer: &mut Map<String, Value>) {
    let Some(system) = doc.design_system.as_ref() else {
        return;
    };
    let Some(ids) = system.sketch_containers.get(IDS) else {
        return;
    };
    let settings = doc.color_management.unwrap_or_default();
    for (slot, path) in slots(node, Some(&system.styles)) {
        let Some(key) = node.bindings.get(&path) else {
            continue;
        };
        let Some(wire) = ids.get(key).and_then(uuid) else {
            continue;
        };
        let adaptive = system
            .variables
            .get(key)
            .map(|variable| resolve_adaptive_pair(system, key, variable))
            .transpose()
            .ok()
            .flatten()
            .flatten()
            .filter(|(light, dark)| light != dark);
        let opacity_scale = if let Some(i) = slot
            .strip_prefix("fill.")
            .filter(|rest| !rest.contains('.'))
        {
            i.parse::<usize>()
                .ok()
                .and_then(|idx| node.fills.get(idx))
                .map_or(1., |p| p.opacity.clamp(0., 1.))
        } else if let Some(i) = slot
            .strip_prefix("border.")
            .filter(|rest| !rest.contains('.'))
        {
            i.parse::<usize>()
                .ok()
                .and_then(|idx| node.strokes.get(idx))
                .map_or(1., |s| s.paint.opacity.clamp(0., 1.))
        } else {
            1.
        };
        adaptable_apply_layer_slot(layer, &slot, |target| {
            if let Some((light, dark)) = adaptive.as_ref()
                && let Ok(adaptable) = build_adaptable_color_json(
                    Some(target),
                    light,
                    dark,
                    opacity_scale,
                    Some(wire),
                    settings,
                )
            {
                *target = adaptable;
                return;
            }
            if let Some(object) = target.as_object_mut() {
                object.insert("swatchID".into(), json!(wire));
            }
        });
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
            if let Some((light, dark)) = resolve_adaptive_pair(system, key, variable)? {
                if light != dark || adaptable_is_adaptable(&swatch["value"]) {
                    swatch["value"] = build_adaptable_color_json(
                        Some(&swatch["value"]),
                        &light,
                        &dark,
                        1.,
                        None,
                        settings,
                    )?;
                } else if decoded(&swatch["value"], settings.document_space).as_deref()
                    != Some(light.as_str())
                {
                    swatch["value"] = hex_to_rgba(&light, 1., settings)?;
                }
            } else {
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
        let swatch_value =
            if let Some((light, dark)) = resolve_adaptive_pair(system, key, variable)? {
                if light != dark {
                    build_adaptable_color_json(None, &light, &dark, 1., None, settings)?
                } else {
                    hex_to_rgba(&light, 1., settings)?
                }
            } else {
                let value = crate::design_system::value(system, key, &system.active_modes)
                    .map_err(Error::InvalidDocument)?;
                let raw = value
                    .as_str()
                    .ok_or_else(|| Error::Unsupported("Invalid native color variable".into()))?;
                hex_to_rgba(raw, 1., settings)?
            };
        if document.get("sharedSwatches").is_none() {
            document["sharedSwatches"] = json!({"_class":"swatchContainer","objects":[]});
        }
        let entries = document
            .pointer_mut("/sharedSwatches/objects")
            .and_then(Value::as_array_mut)
            .ok_or_else(|| Error::Unsupported("Invalid native color table".into()))?;
        let mut swatch = json!({"_class":"swatch","do_objectID":wire,"name":variable.name,
            "value":swatch_value});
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const SURFACE_SWATCH_ID: &str = "11111111-1111-4111-8111-111111111111";
    const ACCENT_SWATCH_ID: &str = "22222222-2222-4222-8222-222222222222";

    fn build_sketch_zip(document: Value, page: Value) -> Vec<u8> {
        let mut sink = std::io::Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut sink);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            for (name, value) in [
                ("meta.json", json!({"appVersion": "2026.4"})),
                ("document.json", document),
                ("pages/PAGE-1.json", page),
            ] {
                zip.start_file(name, options).unwrap();
                zip.write_all(&serde_json::to_vec(&value).unwrap()).unwrap();
            }
            zip.finish().unwrap();
        }
        sink.into_inner()
    }

    fn adaptive_swatch_archive() -> Vec<u8> {
        let surface_color = json!({
            "_class": "MSAdaptableColor",
            "light": {"_class": "color", "red": 1.0, "green": 1.0, "blue": 1.0, "alpha": 1.0},
            "dark": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 0.2, "alpha": 1.0}
        });
        let plain_accent =
            json!({"_class": "color", "red": 0.0, "green": 0.4, "blue": 1.0, "alpha": 1.0});
        let document = json!({
            "_class": "document",
            "do_objectID": "DOC-ADAPT",
            "colorSpace": 1,
            "sharedSwatches": {
                "_class": "swatchContainer",
                "objects": [
                    {"_class": "swatch", "do_objectID": SURFACE_SWATCH_ID, "name": "Surface/Card", "value": surface_color},
                    {"_class": "swatch", "do_objectID": ACCENT_SWATCH_ID, "name": "Brand/Accent", "value": plain_accent}
                ]
            },
            "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/PAGE-1"}]
        });
        let card_fill = json!({
            "_class": "MSAdaptableColor",
            "swatchID": SURFACE_SWATCH_ID,
            "light": {"_class": "color", "red": 1.0, "green": 1.0, "blue": 1.0, "alpha": 1.0},
            "dark": {"_class": "color", "red": 0.0, "green": 0.0, "blue": 0.2, "alpha": 1.0}
        });
        let card_border = json!({
            "_class": "color",
            "swatchID": ACCENT_SWATCH_ID,
            "red": 0.0, "green": 0.4, "blue": 1.0, "alpha": 1.0
        });
        let page = json!({
            "_class": "page",
            "do_objectID": "PAGE-1",
            "name": "Page 1",
            "layers": [{
                "_class": "rectangle",
                "do_objectID": "CARD-1",
                "name": "Adaptive Card",
                "frame": {"_class": "rect", "x": 0.0, "y": 0.0, "width": 200.0, "height": 120.0},
                "style": {
                    "_class": "style",
                    "fills": [{"_class": "fill", "isEnabled": true, "fillType": 0, "color": card_fill}],
                    "borders": [{"_class": "border", "isEnabled": true, "fillType": 0, "thickness": 2.0, "position": 0, "color": card_border}],
                    "shadows": [],
                    "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1.0}
                }
            }]
        });
        build_sketch_zip(document, page)
    }

    #[test]
    fn adaptive_sketch_swatches_resolve_live_light_dark_and_roundtrip_even_while_previewing_dark() {
        let mut doc = import_sketch_report(&adaptive_swatch_archive())
            .unwrap()
            .document;
        let layer = doc.pages[0].children[0].clone();
        let system = doc.design_system.as_ref().expect("design system");
        let collection = &system.collections["SketchColors"];
        assert_eq!(collection.modes, vec!["Light", "Dark"]);
        assert_eq!(collection.default_mode, "Light");
        // Unset active_modes preserves primary (Light) default.
        assert!(!system.active_modes.contains_key("SketchColors"));
        assert_eq!(doc.nodes[&layer].fills[0].color, "#ffffff");
        assert_eq!(doc.nodes[&layer].strokes[0].paint.color, "#0066ff");
        assert_eq!(
            doc.nodes[&layer]
                .bindings
                .get("fills.0.color")
                .map(String::as_str),
            Some(SURFACE_SWATCH_ID)
        );
        // Live binding resolved the adaptable slot cleanly so lossy warning is cleared.
        assert!(
            doc.design_system
                .as_ref()
                .and_then(|s| s.sketch_containers.get("nodeMetadata"))
                .and_then(|m| m.get(&layer))
                .and_then(|n| n.pointer("/bindings/sketchImportLossy"))
                .is_none()
        );

        // Switching to Dark appearance resolves adaptive fill to #000033 while leaving plain accent unchanged.
        set_sketch_appearance(&mut doc, Some("dark")).unwrap();
        assert_eq!(doc.nodes[&layer].fills[0].color, "#000033");
        assert_eq!(doc.nodes[&layer].strokes[0].paint.color, "#0066ff");

        // Exporting WHILE previewing Dark mode must still preserve BOTH Light and Dark appearances!
        let exported_while_dark = export_sketch(&doc).unwrap();
        let files = read_zip(&exported_while_dark).unwrap();
        let exported_doc: Value = serde_json::from_slice(&files["document.json"]).unwrap();
        let exported_surface = &exported_doc["sharedSwatches"]["objects"][0]["value"];
        assert_eq!(exported_surface["_class"], "MSAdaptableColor");
        assert_eq!(exported_surface["light"]["red"], 1.0);
        assert_eq!(exported_surface["dark"]["blue"], 0.2);

        // Re-importing restores Light primary default and live Dark switching.
        let mut reopened = import_sketch_report(&exported_while_dark).unwrap().document;
        let reopened_layer = reopened.pages[0].children[0].clone();
        assert_eq!(reopened.nodes[&reopened_layer].fills[0].color, "#ffffff");
        set_sketch_appearance(&mut reopened, Some("dark")).unwrap();
        assert_eq!(reopened.nodes[&reopened_layer].fills[0].color, "#000033");
        set_sketch_appearance(&mut reopened, Some("light")).unwrap();
        assert_eq!(reopened.nodes[&reopened_layer].fills[0].color, "#ffffff");
        set_sketch_appearance(&mut reopened, None).unwrap();
        assert!(
            !reopened
                .design_system
                .as_ref()
                .unwrap()
                .active_modes
                .contains_key("SketchColors")
        );
        assert_eq!(reopened.nodes[&reopened_layer].fills[0].color, "#ffffff");

        // Fail closed on unknown appearance mode.
        assert!(set_sketch_appearance(&mut reopened, Some("sepia")).is_err());
    }

    #[test]
    fn non_adaptive_sketch_swatches_keep_single_default_mode_unchanged() {
        let document = json!({
            "_class": "document",
            "do_objectID": "DOC-PLAIN",
            "colorSpace": 1,
            "sharedSwatches": {
                "_class": "swatchContainer",
                "objects": [
                    {"_class": "swatch", "do_objectID": ACCENT_SWATCH_ID, "name": "Brand/Accent",
                     "value": {"_class": "color", "red": 0.0, "green": 0.4, "blue": 1.0, "alpha": 1.0}}
                ]
            },
            "pages": [{"_class": "MSJSONFileReference", "_ref_class": "MSImmutablePage", "_ref": "pages/PAGE-1"}]
        });
        let page =
            json!({"_class": "page", "do_objectID": "PAGE-1", "name": "Page 1", "layers": []});
        let doc = import_sketch_report(&build_sketch_zip(document, page))
            .unwrap()
            .document;
        let col = &doc.design_system.as_ref().unwrap().collections["SketchColors"];
        assert_eq!(col.modes, vec!["Default"]);
        assert_eq!(col.default_mode, "Default");
    }
}
