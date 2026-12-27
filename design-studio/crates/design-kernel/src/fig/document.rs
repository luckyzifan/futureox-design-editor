//! Figma file semantics that live beside the layer tree: document identity,
//! hidden pages, shared styles, and component sets.
//!
//! Scene nodes stay the authority for paint. Style definitions are added
//! beside them. An internal canvas is a real page so masters parented there
//! remain reachable; other `internalOnly` records stay out of the scene.
use super::{Error, FigImporter, bool_of, guid_string, str_of};
use crate::design_system::{CodeSyntax, MAX_DOCUMENT_VARIABLE_MODES, SharedStyle, Variable};
use crate::scene::{Document, Node, RulerGuide};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn include_in_scene(record: &Value, records: &BTreeMap<String, Value>) -> bool {
    let kind = str_of(record, "type").unwrap_or("");
    if kind == "DOCUMENT" {
        return false;
    }
    if kind == "CANVAS" {
        return true;
    }
    // Variable, extended variable override, and Code Connect library definitions
    // live outside the visual layer tree.
    if matches!(
        kind,
        "VARIABLE" | "VARIABLE_SET" | "VARIABLE_OVERRIDE" | "CODE_LIBRARY"
    ) {
        return false;
    }
    if bool_of(record, "internalOnly").unwrap_or(false) {
        return false;
    }
    // Non-visual metadata/asset records parented directly to DOCUMENT stay out of the scene.
    if matches!(
        kind,
        "CODE_FILE" | "BINARY_FILE" | "KEYFRAME" | "KEYFRAME_TRACK"
    ) {
        let parent_is_doc = record
            .get("parentIndex")
            .and_then(|parent| parent.get("guid"))
            .map(guid_string)
            .and_then(|pid| records.get(&pid))
            .is_some_and(|p| str_of(p, "type") == Some("DOCUMENT"));
        if parent_is_doc {
            return false;
        }
    }
    // Style definitions parented to the document, or to nothing, are library
    // entries. A style that already lives on a canvas stays a layer too.
    if is_shared_style(record) {
        let Some(parent) = record
            .get("parentIndex")
            .and_then(|parent| parent.get("guid"))
            .map(guid_string)
        else {
            return false;
        };
        let Some(parent_record) = records.get(&parent) else {
            return false;
        };
        return str_of(parent_record, "type") != Some("DOCUMENT")
            && bool_of(parent_record, "internalOnly") != Some(true)
            && !is_shared_style(parent_record);
    }
    true
}

pub(super) fn is_shared_style(record: &Value) -> bool {
    matches!(
        str_of(record, "styleType"),
        Some("FILL" | "STROKE" | "TEXT" | "EFFECT" | "GRID" | "EXPORT")
    )
}

pub(super) fn page_guides(record: &Value, page_id: &str) -> Result<Vec<RulerGuide>, Error> {
    let Some(guides) = record.get("guides") else {
        return Ok(Vec::new());
    };
    let Some(guides) = guides.as_array() else {
        return Err(Error::Unsupported(
            "FIG page guides must be an array; the source file was not modified".into(),
        ));
    };
    if guides.len() > 1000 {
        return Err(Error::Unsupported(
            "FIG page has more than 1000 guides; the source file was not modified".into(),
        ));
    }
    let mut out = Vec::with_capacity(guides.len());
    for (index, guide) in guides.iter().enumerate() {
        let axis = match str_of(guide, "axis") {
            Some("X" | "x") => "x",
            Some("Y" | "y") => "y",
            other => {
                return Err(Error::Unsupported(format!(
                    "FIG guide axis {other:?} is not X or Y; the source file was not modified"
                )));
            }
        };
        let position = guide
            .get("offset")
            .or_else(|| guide.get("position"))
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && v.abs() <= 1e7)
            .ok_or_else(|| {
                Error::Unsupported(
                    "FIG guide offset is missing or out of range; the source file was not modified"
                        .into(),
                )
            })?;
        let id = format!("{page_id}:g:{index}");
        if id.len() > 128 {
            return Err(Error::Unsupported(
                "FIG guide id exceeds 128 bytes; the source file was not modified".into(),
            ));
        }
        out.push(RulerGuide {
            id,
            axis: axis.into(),
            position,
        });
    }
    Ok(out)
}

fn push_untranslated(node: &mut Node, note: &str) {
    let mut notes: Vec<String> = node
        .bindings
        .get("figUntranslated")
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_default();
    if !notes.iter().any(|existing| existing == note) {
        notes.push(note.into());
    }
    node.bindings.insert(
        "figUntranslated".into(),
        serde_json::to_string(&notes).unwrap_or_else(|_| "[]".into()),
    );
}

fn style_source(record: &Value, style_type: &str) -> Value {
    let mut copy = record.clone();
    let scene_type = match style_type {
        "TEXT" => "TEXT",
        _ => "RECTANGLE",
    };
    if let Some(object) = copy.as_object_mut() {
        object.insert("type".into(), Value::String(scene_type.into()));
        object
            .entry("guid")
            .or_insert_with(|| serde_json::json!({"sessionID": 0, "localID": 0}));
    }
    copy
}

fn style_name(record: &Value, id: &str) -> Result<String, Error> {
    let name = str_of(record, "name").filter(|name| !name.trim().is_empty());
    let name = name.unwrap_or("Style").to_string();
    if name.len() > 512 || name.chars().any(char::is_control) {
        return Err(Error::Unsupported(format!(
            "FIG shared style {id} has a name that cannot be stored"
        )));
    }
    Ok(name)
}

fn build_style(
    importer: &FigImporter<'_>,
    record: &Value,
    in_scene: bool,
    notes: &mut Vec<String>,
) -> Result<Option<SharedStyle>, Error> {
    let style_type = str_of(record, "styleType").unwrap_or("");
    let id = guid_string(record.get("guid").unwrap_or(&Value::Null));
    if style_type == "EXPORT" {
        notes.push(format!(
            "shared style {id} ({style_type}) is retained as source metadata, not an executable style"
        ));
        return Ok(None);
    }
    let source = style_source(record, style_type);
    let mut local_notes = Vec::new();
    let node = match importer.node(&source, &mut local_notes) {
        Ok(node) => node,
        Err(error) if !in_scene => {
            notes.push(format!(
                "internal shared style {id} was not imported: {error}"
            ));
            return Ok(None);
        }
        Err(error) => return Err(error),
    };
    if !local_notes.is_empty() {
        notes.push(format!("shared style {id}: {}", local_notes.join("; ")));
    }
    let name = match style_name(record, &id) {
        Ok(name) => name,
        Err(error) if !in_scene => {
            notes.push(error.to_string());
            return Ok(None);
        }
        Err(error) => return Err(error),
    };
    let style = match style_type {
        "FILL" => SharedStyle {
            hidden_from_publishing: record.get("isPublishable").and_then(Value::as_bool)
                == Some(false),
            sketch_corners: None,
            name,
            kind: "paint".into(),
            value: crate::design_system::shared_paint_values(&node.fills)
                .map_err(|e| Error::Malformed(e.to_string()))?,
            strokes: Vec::new(),
            effects: Vec::new(),
            bindings: BTreeMap::new(),
        },
        "STROKE" => SharedStyle {
            hidden_from_publishing: record.get("isPublishable").and_then(Value::as_bool)
                == Some(false),
            sketch_corners: None,
            name,
            kind: "paint".into(),
            value: serde_json::json!([]),
            strokes: node.strokes,
            effects: Vec::new(),
            bindings: BTreeMap::new(),
        },
        "TEXT" => {
            let Some(text) = node.text_style else {
                notes.push(format!("shared text style {id} has no text style"));
                return Ok(None);
            };
            let mut value = crate::design_system::shared_text_style_value(&text)
                .map_err(|e| Error::Malformed(e.to_string()))?;
            // The editable model keeps the size on the layer, but a Figma text
            // style owns it. Preserve it inside the serialized style value so
            // export can write the authored size instead of 16px.
            if let Some(object) = value.as_object_mut() {
                object.insert("fontSize".into(), serde_json::json!(node.font_size.max(1.)));
            }
            SharedStyle {
                hidden_from_publishing: record.get("isPublishable").and_then(Value::as_bool)
                    == Some(false),
                sketch_corners: None,
                name,
                kind: "text".into(),
                value,
                strokes: Vec::new(),
                effects: Vec::new(),
                bindings: BTreeMap::new(),
            }
        }
        "EFFECT" => SharedStyle {
            hidden_from_publishing: record.get("isPublishable").and_then(Value::as_bool)
                == Some(false),
            sketch_corners: None,
            name,
            kind: "effect".into(),
            value: serde_json::to_value(&node.effects)
                .map_err(|e| Error::Malformed(e.to_string()))?,
            strokes: Vec::new(),
            effects: Vec::new(),
            bindings: BTreeMap::new(),
        },
        "GRID" => {
            let mut grids = Vec::new();
            if let Some(lg) = &node.layout_grid {
                grids.push((**lg).clone());
            }
            grids.extend(node.layout_grids.iter().cloned());
            SharedStyle {
                hidden_from_publishing: record.get("isPublishable").and_then(Value::as_bool)
                    == Some(false),
                sketch_corners: None,
                name,
                kind: "grid".into(),
                value: serde_json::to_value(&grids).map_err(|e| Error::Malformed(e.to_string()))?,
                strokes: Vec::new(),
                effects: Vec::new(),
                bindings: BTreeMap::new(),
            }
        }
        _ => return Ok(None),
    };
    Ok(Some(style))
}

fn guid_ref(record: &Value, key: &str) -> Option<String> {
    let value = record.get(key)?;
    if value.is_null() || !value.is_object() {
        return None;
    }
    Some(guid_string(value))
}

fn style_link_ref<'a>(
    record: &'a Value,
    legacy_key: &'a str,
    modern_key: &'a str,
    key_to_style_id: &BTreeMap<String, String>,
) -> Option<(&'a str, String)> {
    if let Some(id) = guid_ref(record, legacy_key)
        .filter(|id| id != "fig-0-0" && id != "0:0" && !id.starts_with("fig-4294967295-"))
    {
        return Some((legacy_key, id));
    }
    let modern = record.get(modern_key)?;
    if let Some(key) = modern
        .get("assetRef")
        .and_then(|asset| str_of(asset, "key"))
        .filter(|key| !key.is_empty())
        && let Some(id) = key_to_style_id.get(key)
    {
        return Some((modern_key, id.clone()));
    }
    modern
        .get("guid")
        .filter(|v| v.is_object())
        .map(guid_string)
        .filter(|id| id != "fig-0-0" && id != "0:0" && !id.starts_with("fig-4294967295-"))
        .map(|id| (modern_key, id))
}

fn variant_pairs(name: &str) -> Option<Vec<(String, String)>> {
    if !name.contains('=') {
        return None;
    }
    let mut pairs: Vec<(String, String)> = Vec::new();
    for part in name.split(", ") {
        let (key, value) = part.split_once('=')?;
        let key = key.trim();
        let value = value.trim();
        if !crate::components::valid_variant_axis(key)
            || !crate::components::valid_variant_value(value)
            || pairs.iter().any(|(existing, _)| existing == key)
        {
            return None;
        }
        pairs.push((key.to_string(), value.to_string()));
    }
    if pairs.is_empty() || pairs.len() > 16 {
        None
    } else {
        Some(pairs)
    }
}

pub(super) fn import_styles(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
    importer: &FigImporter<'_>,
    notes: &mut Vec<String>,
) -> Result<(), Error> {
    let mut styles = BTreeMap::new();
    let mut style_font_faces: Map<String, Value> = Map::new();
    let mut style_font_families: Map<String, Value> = Map::new();
    let mut style_font_sources: BTreeMap<String, crate::design_system::FontSource> = BTreeMap::new();
    let mut key_to_style_id = BTreeMap::new();
    let mut retained = Vec::new();
    for (id, record) in records {
        if !is_shared_style(record) {
            continue;
        }
        if let Some(asset_key) = str_of(record, "key").filter(|k| !k.is_empty()).or_else(|| {
            record
                .get("sharedStyleMasterData")
                .and_then(|m| str_of(m, "styleKey"))
                .filter(|k| !k.is_empty())
        }) {
            key_to_style_id.insert(asset_key.to_string(), id.clone());
        }
        let style_type = str_of(record, "styleType").unwrap_or("");
        if style_type == "EXPORT" {
            retained.push(serde_json::json!({
                "id": id,
                "name": str_of(record, "name").unwrap_or(""),
                "styleType": style_type,
            }));
        }
        if let Some(style) =
            build_style(importer, record, include_in_scene(record, records), notes)?
        {
            if style_type == "TEXT"
                && let Some(font_obj) = record.get("fontName")
            {
                let weight = style
                    .value
                    .get("weight")
                    .and_then(Value::as_f64)
                    .unwrap_or(400.) as f32;
                let italic = style
                    .value
                    .get("italic")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if let Some(family) = str_of(font_obj, "family")
                    .map(str::trim)
                    .filter(|f| !f.is_empty() && f.len() <= 200 && !f.chars().any(char::is_control))
                {
                    style_font_families.insert(id.clone(), Value::String(family.to_owned()));
                    let parsed_face = super::face::Name::parse(font_obj).or_else(|| {
                        let postscript = str_of(font_obj, "postscript")
                            .filter(|ps| {
                                !ps.trim().is_empty()
                                    && ps.len() <= 200
                                    && !ps.chars().any(char::is_control)
                            })
                            .unwrap_or("")
                            .to_owned();
                        let fallback_style = match (weight.round() as i32, italic) {
                            (w, false) if w <= 150 => "Thin",
                            (w, true) if w <= 150 => "Thin Italic",
                            (w, false) if w <= 250 => "ExtraLight",
                            (w, true) if w <= 250 => "ExtraLight Italic",
                            (w, false) if w <= 350 => "Light",
                            (w, true) if w <= 350 => "Light Italic",
                            (w, false) if w <= 450 => "Regular",
                            (w, true) if w <= 450 => "Italic",
                            (w, false) if w <= 550 => "Medium",
                            (w, true) if w <= 550 => "Medium Italic",
                            (w, false) if w <= 650 => "SemiBold",
                            (w, true) if w <= 650 => "SemiBold Italic",
                            (w, false) if w <= 750 => "Bold",
                            (w, true) if w <= 750 => "Bold Italic",
                            (w, false) if w <= 850 => "ExtraBold",
                            (w, true) if w <= 850 => "ExtraBold Italic",
                            (_, false) => "Black",
                            (_, true) => "Black Italic",
                        };
                        let candidate = super::face::Name {
                            family: family.to_owned(),
                            style: fallback_style.into(),
                            postscript,
                        };
                        candidate.valid().then_some(candidate)
                    });
                    if let Some(face) = parsed_face {
                        let label = if !face.postscript.is_empty() {
                            face.postscript.clone()
                        } else {
                            format!("{} {}", face.family, face.style)
                        };
                        if id.len() <= 256 && !label.is_empty() && label.len() <= 512 {
                            style_font_sources.insert(
                                id.clone(),
                                crate::design_system::FontSource {
                                    style: Some(label),
                                    ..Default::default()
                                },
                            );
                        }
                        style_font_faces.insert(
                            id.clone(),
                            serde_json::json!({
                                "family": face.family,
                                "style": face.style,
                                "postscript": face.postscript,
                                "weight": weight,
                                "italic": italic,
                            }),
                        );
                    }
                }
            }
            styles.insert(id.clone(), style);
        }
    }
    if !styles.is_empty() {
        let system = doc.design_system.get_or_insert_with(Default::default);
        system.styles.extend(styles);
        if !style_font_families.is_empty() {
            system
                .sketch_containers
                .insert("figStyleFontFamilies".into(), Value::Object(style_font_families));
        }
        if !style_font_faces.is_empty() {
            system
                .sketch_containers
                .insert("figStyleFontFaces".into(), Value::Object(style_font_faces));
        }
        if !style_font_sources.is_empty() {
            for (style_id, source) in style_font_sources {
                if system.font_sources.len() >= 20_000
                    && !system.font_sources.contains_key(&style_id)
                {
                    break;
                }
                system.font_sources.insert(style_id, source);
            }
        }
    }
    if !retained.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .insert("figRetainedStyles".into(), Value::Array(retained));
    }
    let style_ids: BTreeSet<String> = doc
        .design_system
        .as_ref()
        .map(|system| system.styles.keys().cloned().collect())
        .unwrap_or_default();
    for (id, record) in records {
        let Some(node) = doc.nodes.get_mut(id) else {
            continue;
        };
        for (field, legacy_key, modern_key) in [
            ("fills", "inheritFillStyleID", "styleIdForFill"),
            ("textStyle", "inheritTextStyleID", "styleIdForText"),
            ("effects", "inheritEffectStyleID", "styleIdForEffect"),
        ] {
            if let Some((source_key, style_id)) =
                style_link_ref(record, legacy_key, modern_key, &key_to_style_id)
            {
                if style_ids.contains(&style_id) {
                    node.style_refs.insert(field.into(), style_id);
                } else {
                    push_untranslated(
                        node,
                        &format!("unresolved shared style {source_key}={style_id}"),
                    );
                }
            }
        }
        if let Some((source_key, style_id)) = style_link_ref(
            record,
            "inheritFillStyleIDForStroke",
            "styleIdForStrokeFill",
            &key_to_style_id,
        )
        .or_else(|| {
            style_link_ref(
                record,
                "inheritStrokeStyleID",
                "styleIdForStroke",
                &key_to_style_id,
            )
        }) {
            let valid_paint_style = style_ids.contains(&style_id)
                && doc
                    .design_system
                    .as_ref()
                    .and_then(|s| s.styles.get(&style_id))
                    .is_some_and(|s| s.kind == "paint");
            if valid_paint_style {
                node.style_refs.insert("strokes".into(), style_id);
            } else {
                push_untranslated(
                    node,
                    &format!("unresolved shared style {source_key}={style_id}"),
                );
            }
        }
        if let Some((source_key, style_id)) = style_link_ref(
            record,
            "inheritGridStyleID",
            "styleIdForGrid",
            &key_to_style_id,
        ) {
            let valid_grid_style = node.kind == "frame"
                && style_ids.contains(&style_id)
                && doc
                    .design_system
                    .as_ref()
                    .and_then(|s| s.styles.get(&style_id))
                    .is_some_and(|s| s.kind == "grid");
            if valid_grid_style {
                node.style_refs.insert("layoutGrids".into(), style_id);
            } else {
                push_untranslated(
                    node,
                    &format!("unresolved shared style {source_key}={style_id}"),
                );
            }
        }
        if record
            .get("boundVariables")
            .is_some_and(|value| !value.is_null())
        {
            node.bindings.insert(
                "figBoundVariables".into(),
                serde_json::to_string(&record["boundVariables"]).unwrap_or_else(|_| "null".into()),
            );
            push_untranslated(
                node,
                "variable bindings retained as source metadata, not executable",
            );
        }
        if record
            .get("variableConsumptionMap")
            .and_then(|map| map.get("entries"))
            .and_then(Value::as_array)
            .is_some_and(|entries| !entries.is_empty())
        {
            node.bindings.insert(
                "figVariableConsumption".into(),
                serde_json::to_string(&record["variableConsumptionMap"])
                    .unwrap_or_else(|_| "{}".into()),
            );
        }
        if record
            .get("variableModeBySetMap")
            .and_then(|map| map.get("entries"))
            .and_then(Value::as_array)
            .is_some_and(|entries| !entries.is_empty())
        {
            node.bindings.insert(
                "figVariableModes".into(),
                serde_json::to_string(&record["variableModeBySetMap"])
                    .unwrap_or_else(|_| "{}".into()),
            );
        }
        if let Some(key) = str_of(record, "componentKey").filter(|key| !key.is_empty()) {
            node.bindings.insert("figComponentKey".into(), key.into());
        }
    }
    Ok(())
}

pub(super) fn apply_component_sets(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
    notes: &mut Vec<String>,
) -> Result<(), Error> {
    let sets: Vec<String> = records
        .iter()
        .filter_map(|(id, record)| {
            let is_set = str_of(record, "type") == Some("COMPONENT_SET")
                || bool_of(record, "isStateGroup") == Some(true);
            (is_set && doc.nodes.contains_key(id)).then_some(id.clone())
        })
        .collect();
    for id in sets {
        let children = doc.nodes[&id].children.clone();
        let name = doc.nodes[&id].name.clone();
        if children.is_empty() {
            let node = doc.nodes.get_mut(&id).unwrap();
            node.component = None;
            node.component_set = true;
            continue;
        }
        let mut parsed: Vec<(String, BTreeMap<String, String>, Vec<String>)> = Vec::new();
        let mut promoted = true;
        for child in &children {
            let Some(node) = doc.nodes.get(child) else {
                promoted = false;
                break;
            };
            let Some(component) = node.component.as_ref() else {
                promoted = false;
                break;
            };
            if component.variants.is_empty() {
                match variant_pairs(&node.name) {
                    Some(pairs) => {
                        let order = pairs.iter().map(|(key, _)| key.clone()).collect();
                        parsed.push((child.clone(), pairs.into_iter().collect(), order));
                    }
                    None => {
                        promoted = false;
                        break;
                    }
                }
            } else if component.variants.iter().all(|(axis, value)| {
                crate::components::valid_variant_axis(axis)
                    && crate::components::valid_variant_value(value)
            }) {
                let mut order = Vec::new();
                if let Some(raw) = node.bindings.get("figVariantOrder")
                    && raw.len() <= 32 * 1024
                    && let Ok(keys) = serde_json::from_str::<Vec<String>>(raw)
                {
                    for key in keys {
                        if component.variants.contains_key(&key) && !order.contains(&key) {
                            order.push(key);
                        }
                    }
                }
                for key in component.variants.keys() {
                    if !order.contains(key) {
                        order.push(key.clone());
                    }
                }
                parsed.push((child.clone(), component.variants.clone(), order));
            } else {
                promoted = false;
                break;
            }
        }
        if !promoted {
            notes.push(format!(
                "component set {name} was kept as a frame; variant names must be unique Key=Value pairs on main components"
            ));
            continue;
        }
        let mut all_axes: BTreeSet<String> = BTreeSet::new();
        for (_, variants, _) in &parsed {
            for axis in variants.keys() {
                all_axes.insert(axis.clone());
            }
        }
        if all_axes.is_empty() || all_axes.len() > 16 {
            notes.push(format!(
                "component set {name} was kept as a frame; variant axes or combinations do not match"
            ));
            continue;
        }
        // Figma allows individual variants inside a COMPONENT_SET to omit an
        // axis present on sibling variants; fill missing axes with "Default"
        // before checking uniqueness so valid official sets stay promoted.
        for (_, variants, order) in &mut parsed {
            for axis in &all_axes {
                if !variants.contains_key(axis) {
                    variants.insert(axis.clone(), "Default".to_string());
                    order.push(axis.clone());
                }
            }
        }
        let mut combinations = BTreeSet::new();
        if parsed.iter().any(|(_, variants, _)| {
            !combinations.insert(serde_json::to_string(variants).unwrap_or_default())
        }) {
            notes.push(format!(
                "component set {name} was kept as a frame; variant axes or combinations do not match"
            ));
            continue;
        }
        for (child, variants, order) in parsed {
            if let Some(node) = doc.nodes.get_mut(&child) {
                if let Some(component) = node.component.as_mut() {
                    component.variants = variants;
                }
                if let Ok(encoded) = serde_json::to_string(&order) {
                    node.bindings.insert("figVariantOrder".into(), encoded);
                }
            }
        }
        let node = doc.nodes.get_mut(&id).unwrap();
        node.component = None;
        node.component_set = true;
    }
    // Clear component_set_properties on any candidate set that was kept as a
    // regular frame, and prune any imported variant target or InstanceSwap
    // default that did not survive component/instance admission.
    let set_ids: Vec<String> = doc
        .nodes
        .iter()
        .filter(|(_, n)| !n.component_set_properties.is_empty())
        .map(|(id, _)| id.clone())
        .collect();
    for id in set_ids {
        if !doc.nodes[&id].component_set {
            doc.nodes
                .get_mut(&id)
                .unwrap()
                .component_set_properties
                .clear();
            continue;
        }
        let child_set: BTreeSet<String> = doc.nodes[&id].children.iter().cloned().collect();
        let props = doc.nodes[&id].component_set_properties.clone();
        let mut cleaned = BTreeMap::new();
        for (prop_id, mut prop) in props {
            if prop.kind == crate::components::PropertyKind::InstanceSwap
                && !prop
                    .default_value
                    .as_str()
                    .and_then(|cid| doc.nodes.get(cid))
                    .is_some_and(|n| n.component.is_some())
            {
                continue;
            }
            prop.variant_targets.retain(|variant_id, target_keys| {
                if !child_set.contains(variant_id) {
                    return false;
                }
                let mut stack = vec![variant_id.clone()];
                let mut by_key = BTreeMap::<String, String>::new();
                while let Some(cur) = stack.pop() {
                    if let Some(n) = doc.nodes.get(&cur) {
                        for child in &n.children {
                            if let Some(cn) = doc.nodes.get(child) {
                                let k = cn.component_key.as_ref().unwrap_or(&cn.id).clone();
                                by_key.insert(k, cn.id.clone());
                                stack.push(cn.id.clone());
                            }
                        }
                    }
                }
                target_keys.retain(|tk| {
                    if tk == "$root" {
                        return false;
                    }
                    by_key
                        .get(tk)
                        .and_then(|nid| doc.nodes.get(nid))
                        .is_some_and(|target| match prop.kind {
                            crate::components::PropertyKind::Text => target.kind == "text",
                            crate::components::PropertyKind::InstanceSwap => {
                                target.instance.is_some()
                            }
                            crate::components::PropertyKind::Boolean => true,
                        })
                });
                !target_keys.is_empty()
            });
            cleaned.insert(prop_id, prop);
        }
        doc.nodes.get_mut(&id).unwrap().component_set_properties = cleaned.into();
    }
    Ok(())
}

fn authored_document_name(name: &str) -> Option<String> {
    if name.trim().is_empty() || name.encode_utf16().count() > 200 {
        None
    } else {
        Some(name.to_string())
    }
}

/// Variable sets are not layers. Their modes and values become design-system
/// collections. Aliases point at a local variable by publish key or guid.
/// An alias this file cannot resolve keeps the mode fallback and is reported.
pub(super) type PaintSlotMap =
    BTreeMap<String, (Option<Vec<Option<usize>>>, Option<Vec<Option<usize>>>)>;

pub(super) fn import_variables(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
    paint_slots: &PaintSlotMap,
    notes: &mut Vec<String>,
) {
    use crate::design_system::{Collection, Variable};
    let has_variable_data = records.values().any(|record| {
        matches!(
            str_of(record, "type"),
            Some("VARIABLE_SET") | Some("VARIABLE")
        ) || record
            .get("variableModeBySetMap")
            .and_then(|map| map.get("entries"))
            .and_then(Value::as_array)
            .is_some_and(|entries| !entries.is_empty())
            || record
                .get("variableConsumptionMap")
                .and_then(|map| map.get("entries"))
                .and_then(Value::as_array)
                .is_some_and(|entries| !entries.is_empty())
    });
    if !has_variable_data {
        return;
    }
    let mut mode_names: BTreeMap<String, String> = BTreeMap::new();
    let mut set_to_collection: BTreeMap<String, String> = BTreeMap::new();
    let mut collections: BTreeMap<String, Collection> = BTreeMap::new();
    let parse_fig_version = |record: &Value| -> (u64, u64) {
        str_of(record, "version")
            .and_then(|raw| raw.split_once(':'))
            .and_then(|(a, b)| Some((a.parse().ok()?, b.parse().ok()?)))
            .unwrap_or((0, 0))
    };
    let mut grouped_sets: BTreeMap<String, Vec<(&String, &Value)>> = BTreeMap::new();
    for (id, record) in records {
        if str_of(record, "type") != Some("VARIABLE_SET") {
            continue;
        }
        let collection_id = str_of(record, "key")
            .filter(|key| !key.is_empty())
            .unwrap_or(id)
            .to_string();
        grouped_sets
            .entry(collection_id)
            .or_default()
            .push((id, record));
    }
    let mut push_unique_note = |note: String| {
        if !notes.contains(&note) {
            notes.push(note);
        }
    };
    let mut used_collection_names: BTreeMap<String, usize> = BTreeMap::new();
    for (collection_id, group) in grouped_sets {
        let mut parsed_group = Vec::with_capacity(group.len());
        let mut all_external = true;
        for (idx, (id, record)) in group.into_iter().enumerate() {
            let parsed = super::fig_collection_modes(record);
            let is_external = str_of(record, "sourceLibraryKey").is_some_and(|k| !k.is_empty());
            all_external &= is_external;
            mode_names.extend(parsed.mode_names.clone());
            set_to_collection.insert(id.clone(), collection_id.clone());
            if let Some(key) = str_of(record, "key").filter(|key| !key.is_empty()) {
                set_to_collection.insert(key.to_string(), collection_id.clone());
            }
            parsed_group.push((idx, record, parsed));
        }
        let best_idx = parsed_group
            .iter()
            .enumerate()
            .max_by_key(|(_, (idx, record, parsed))| {
                (parsed.names.len(), parse_fig_version(record), *idx)
            })
            .map(|(pos, _)| pos)
            .unwrap_or(0);
        let (_, best_record, best_parsed) = &parsed_group[best_idx];
        let base_name = str_of(best_record, "name").unwrap_or("Variables");
        let mut merged_modes = best_parsed.names.clone();
        let mut truncated = best_parsed.truncated;
        let mut duplicate_names = best_parsed.duplicate_names;
        for (_, _, parsed) in &parsed_group {
            truncated |= parsed.truncated;
            duplicate_names |= parsed.duplicate_names;
            for mode in &parsed.names {
                if !merged_modes.contains(mode) {
                    if merged_modes.len() < MAX_DOCUMENT_VARIABLE_MODES {
                        merged_modes.push(mode.clone());
                    } else {
                        truncated = true;
                    }
                }
            }
        }
        if truncated {
            push_unique_note(format!(
                "variable collection {base_name} has more than {limit} modes; modes after the first {limit} were not imported",
                limit = MAX_DOCUMENT_VARIABLE_MODES
            ));
        }
        if duplicate_names {
            push_unique_note(format!(
                "variable collection {base_name} repeats a mode name; values for that name share one mode"
            ));
        }
        if parsed_group.len() > 1 && !all_external {
            push_unique_note(format!(
                "variable collection {collection_id} was defined more than once; the later mode list was kept"
            ));
        }
        let count = used_collection_names
            .entry(base_name.to_string())
            .or_insert(0);
        *count += 1;
        let display_name = if *count > 1 && all_external {
            format!("{base_name} ({count})")
        } else {
            base_name.to_string()
        };
        collections.insert(
            collection_id,
            Collection {
                name: display_name,
                hidden_from_publishing: best_record.get("isPublishable").and_then(Value::as_bool)
                    == Some(false),
                default_mode: best_parsed.default_mode.clone(),
                modes: merged_modes,
                extends_collection_id: None,
                overrides: BTreeMap::new(),
            },
        );
    }
    let mut drafts: Vec<VariableDraft> = Vec::new();
    let mut key_to_id: BTreeMap<String, String> = BTreeMap::new();
    for (id, record) in records {
        if str_of(record, "type") != Some("VARIABLE") {
            continue;
        }
        let referenced = record
            .get("variableSetID")
            .and_then(|value| value.get("assetRef"))
            .and_then(|value| str_of(value, "key"))
            .filter(|key| !key.is_empty())
            .map(str::to_string)
            .or_else(|| {
                record.get("variableSetID").and_then(|value| {
                    let id = super::reference_guid(value);
                    (!id.is_empty() && id != "fig-0-0" && id != "0:0").then_some(id)
                })
            });
        let collection = referenced
            .as_ref()
            .and_then(|id| set_to_collection.get(id).cloned())
            .or(referenced)
            .unwrap_or_else(|| id.clone());
        if !collections.contains_key(&collection) {
            collections.insert(
                collection.clone(),
                Collection {
                    name: collection.clone(),
                    hidden_from_publishing: false,
                    modes: vec!["Default".into()],
                    default_mode: "Default".into(),
                    extends_collection_id: None,
                    overrides: BTreeMap::new(),
                },
            );
        }
        let kind = fig_variable_kind(str_of(record, "variableResolvedType").unwrap_or(""));
        if let Some(key) = str_of(record, "key").filter(|key| !key.is_empty()) {
            key_to_id.insert(key.to_string(), id.clone());
        }
        drafts.push(VariableDraft {
            id: id.clone(),
            name: str_of(record, "name").unwrap_or("Variable").to_string(),
            collection,
            kind: kind.into(),
            scopes: imported_scopes(record, kind),
            record,
        });
    }
    let ids: BTreeSet<String> = drafts.iter().map(|draft| draft.id.clone()).collect();
    let kinds: BTreeMap<String, String> = drafts
        .iter()
        .map(|draft| (draft.id.clone(), draft.kind.clone()))
        .collect();
    let mut unresolved_aliases = 0usize;
    let mut unreadable_easing = 0usize;
    let mut variables: BTreeMap<String, Variable> = BTreeMap::new();
    for draft in &drafts {
        let mut values = BTreeMap::new();
        if let Some(entries) = draft
            .record
            .get("variableDataValues")
            .and_then(|value| value.get("entries"))
            .and_then(Value::as_array)
        {
            for entry in entries {
                let mode = entry
                    .get("modeID")
                    .map(super::reference_guid)
                    .and_then(|id| mode_names.get(&id).cloned())
                    .unwrap_or_else(|| "Default".into());
                let data = entry.get("variableData").unwrap_or(&Value::Null);
                if data.get("value").is_some_and(|value| {
                    value.get("alias").is_some() || value.get("variableAlias").is_some()
                }) {
                    if let Some(target) = data
                        .get("value")
                        .and_then(|value| alias_id(value, &key_to_id, &ids))
                        .filter(|target| kinds.get(target).is_some_and(|kind| kind == &draft.kind))
                    {
                        values.insert(mode, serde_json::json!({ "alias": target }));
                    } else {
                        unresolved_aliases += 1;
                    }
                    continue;
                }
                if draft.kind == "easing" {
                    if let Some(curve) = easing_curve(data) {
                        values.insert(mode, Value::String(curve));
                    } else {
                        unreadable_easing += 1;
                        values.insert(mode, Value::String("linear".into()));
                    }
                    continue;
                }
                if let Some(value) = variable_value(data, &draft.kind) {
                    values.insert(mode, value);
                }
            }
        }
        let Some(collection_modes) = collections.get(&draft.collection).map(|c| c.modes.clone())
        else {
            continue;
        };
        if values.is_empty() {
            values.insert(collection_modes[0].clone(), variable_fallback(&draft.kind));
        }
        let fallback = values.values().next().cloned().unwrap_or(Value::Null);
        for mode in &collection_modes {
            values
                .entry(mode.clone())
                .or_insert_with(|| fallback.clone());
        }
        values.retain(|mode, _| collection_modes.iter().any(|name| name == mode));
        let (description, code_syntax) = variable_metadata(draft.record, notes);
        variables.insert(
            draft.id.clone(),
            Variable {
                name: draft.name.clone(),
                collection: draft.collection.clone(),
                kind: draft.kind.clone(),
                hidden_from_publishing: draft.record.get("isPublishable").and_then(Value::as_bool)
                    == Some(false),
                values,
                scopes: draft.scopes.clone(),
                description,
                code_syntax,
            },
        );
    }
    if unresolved_aliases > 0 {
        notes.push(format!(
            "{unresolved_aliases} variable aliases had no local target of the same type and kept the mode fallback"
        ));
    }
    if unreadable_easing > 0 {
        notes.push(format!(
            "{unreadable_easing} easing variable values had no readable curve and kept linear"
        ));
    }
    apply_node_modes(
        doc,
        records,
        &collections,
        &mode_names,
        &set_to_collection,
        notes,
    );
    let has_consumption = records.values().any(|record| {
        record
            .get("variableConsumptionMap")
            .and_then(|map| map.get("entries"))
            .and_then(Value::as_array)
            .is_some_and(|entries| !entries.is_empty())
    });
    if collections.is_empty() && variables.is_empty() && !has_consumption {
        return;
    }
    let system = doc.design_system.get_or_insert_with(Default::default);
    system.collections.extend(collections);
    system.variables.extend(variables);
    for (id, collection) in &system.collections {
        system
            .active_modes
            .entry(id.clone())
            .or_insert_with(|| collection.default_mode.clone());
    }
    bind_consumed_variables(doc, records, &key_to_id, &ids, notes);
    bind_paint_variables(doc, records, paint_slots, &key_to_id, &ids);
    // FIG number variables used as opacity are percentages (`50` means 50%).
    // Scale a copy at this boundary only. The source variable stays unchanged
    // so a width binding of the same number is still 50, and ordinary
    // documents never pass through this function.
    normalize_imported_opacity(doc);
}

fn apply_node_modes(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
    collections: &BTreeMap<String, crate::design_system::Collection>,
    mode_names: &BTreeMap<String, String>,
    set_to_collection: &BTreeMap<String, String>,
    notes: &mut Vec<String>,
) {
    let mut unresolved = false;
    for (id, record) in records {
        let Some(entries) = record
            .get("variableModeBySetMap")
            .and_then(|map| map.get("entries"))
            .and_then(Value::as_array)
            .filter(|entries| !entries.is_empty())
        else {
            continue;
        };
        if !doc.nodes.contains_key(id) && !doc.pages.iter().any(|page| page.id == *id) {
            continue;
        }
        let mut modes = BTreeMap::new();
        for entry in entries {
            let set = entry.get("variableSetID").unwrap_or(&Value::Null);
            let collection = set
                .get("assetRef")
                .and_then(|reference| str_of(reference, "key"))
                .filter(|key| !key.is_empty())
                .and_then(|key| set_to_collection.get(key))
                .or_else(|| set_to_collection.get(&super::reference_guid(set)));
            let name = entry
                .get("variableModeID")
                .map(super::reference_guid)
                .and_then(|mode_id| mode_names.get(&mode_id));
            match (collection, name) {
                (Some(collection), Some(name))
                    if collections.get(collection).is_some_and(|collection| {
                        collection.modes.iter().any(|mode| mode == name)
                    }) =>
                {
                    modes.insert(collection.clone(), name.clone());
                }
                _ => unresolved = true,
            }
        }
        if !modes.is_empty() {
            if let Some(node) = doc.nodes.get_mut(id) {
                node.variable_modes = modes;
            } else if let Some(page) = doc.pages.iter_mut().find(|page| page.id == *id) {
                page.variable_modes = modes;
            }
        }
    }
    if unresolved {
        notes.push(
            "FIG variable modes that do not name a local collection mode are retained as figVariableModes"
                .into(),
        );
    }
}

fn opacity_binding_path(path: &str) -> bool {
    path == "opacity" || path.ends_with(".opacity")
}

/// Point opacity bindings at a 0–1 copy when a FIG number is a percentage.
/// Alias chains are copied too, so a later mode switch still resolves.
fn unit_range_number_variable(variable: &Variable) -> bool {
    variable.kind == "number"
        && !variable.values.is_empty()
        && variable.values.values().all(|value| {
            value
                .as_f64()
                .is_some_and(|number| number.is_finite() && (0. ..=1.).contains(&number))
        })
}

fn scaled_fig_opacity_variable(
    system: &mut crate::design_system::DesignSystem,
    uses: &BTreeMap<String, BTreeSet<String>>,
    id: &str,
    memo: &mut BTreeMap<String, String>,
    stack: &mut BTreeSet<String>,
) -> String {
    if let Some(done) = memo.get(id) {
        return done.clone();
    }
    if !stack.insert(id.to_string()) {
        return id.to_string();
    }
    let Some(source) = system.variables.get(id).cloned() else {
        stack.remove(id);
        memo.insert(id.to_string(), id.to_string());
        return id.to_string();
    };
    if source.kind != "number" {
        stack.remove(id);
        memo.insert(id.to_string(), id.to_string());
        return id.to_string();
    }
    // A shared variable bound to non-opacity fields keeps its authored unit
    // scale; an alias used only for opacity resolves to those same units.
    let shared_non_opacity = uses
        .get(id)
        .is_some_and(|fields| fields.iter().any(|field| !opacity_binding_path(field)));
    if shared_non_opacity && unit_range_number_variable(&source) {
        stack.remove(id);
        memo.insert(id.to_string(), id.to_string());
        return id.to_string();
    }
    let mut values = BTreeMap::new();
    let mut scaled = false;
    for (mode, value) in &source.values {
        if let Some(alias) = value.get("alias").and_then(Value::as_str) {
            let next = scaled_fig_opacity_variable(system, uses, alias, memo, stack);
            if next != alias {
                scaled = true;
            }
            values.insert(mode.clone(), serde_json::json!({ "alias": next }));
        } else if let Some(number) = value.as_f64().filter(|number| number.is_finite()) {
            if (0. ..=100.).contains(&number) {
                scaled = true;
                values.insert(mode.clone(), serde_json::json!(number / 100.));
            } else {
                values.insert(mode.clone(), serde_json::json!(number));
            }
        } else {
            stack.remove(id);
            memo.insert(id.to_string(), id.to_string());
            return id.to_string();
        }
    }
    stack.remove(id);
    if !scaled {
        memo.insert(id.to_string(), id.to_string());
        return id.to_string();
    }
    let mut next_id = format!("{id}#fig-opacity");
    let mut generation = 2u32;
    while system.variables.contains_key(&next_id) {
        next_id = format!("{id}#fig-opacity-{generation}");
        generation += 1;
        if generation > 8 {
            memo.insert(id.to_string(), id.to_string());
            return id.to_string();
        }
    }
    system.variables.insert(
        next_id.clone(),
        Variable {
            name: source.name,
            collection: source.collection,
            kind: source.kind,
            hidden_from_publishing: source.hidden_from_publishing,
            values,
            scopes: source.scopes,
            description: String::new(),
            code_syntax: CodeSyntax::default(),
        },
    );
    memo.insert(id.to_string(), next_id.clone());
    next_id
}

fn percent_number_variable(variable: &Variable) -> bool {
    variable.kind == "number"
        && variable.values.values().any(|value| {
            value
                .as_f64()
                .is_some_and(|number| number.is_finite() && number > 0. && number <= 100.)
        })
        && variable.values.values().all(|value| {
            value
                .as_f64()
                .is_some_and(|number| number.is_finite() && (0. ..=100.).contains(&number))
        })
}

fn scale_opacity_numbers(variable: &mut Variable) {
    for value in variable.values.values_mut() {
        if let Some(number) = value.as_f64()
            && (0. ..=100.).contains(&number)
        {
            // FIG stores opacity as percent: 1 is 1%, not 100%.
            *value = serde_json::json!(number / 100.);
        }
    }
}

fn normalize_imported_opacity(doc: &mut Document) {
    if doc.design_system.as_ref().is_none_or(|system| {
        system
            .variables
            .values()
            .all(|variable| variable.kind != "number")
    }) {
        return;
    }
    enum Site {
        Node {
            node_id: String,
            override_path: Option<String>,
            field: String,
            variable: String,
        },
        Style {
            style_id: String,
            field: String,
            variable: String,
        },
    }
    let mut uses: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut sites = Vec::new();
    for (id, node) in &doc.nodes {
        for (field, variable) in &node.bindings {
            uses.entry(variable.clone())
                .or_default()
                .insert(field.clone());
            if opacity_binding_path(field) {
                sites.push(Site::Node {
                    node_id: id.clone(),
                    override_path: None,
                    field: field.clone(),
                    variable: variable.clone(),
                });
            }
        }
        let Some(instance) = &node.instance else {
            continue;
        };
        for (path, fields) in &instance.overrides {
            let Some(bindings) = fields.get("bindings").and_then(Value::as_object) else {
                continue;
            };
            for (field, variable) in bindings {
                let Some(variable) = variable.as_str() else {
                    continue;
                };
                uses.entry(variable.to_string())
                    .or_default()
                    .insert(field.clone());
                if opacity_binding_path(field) {
                    sites.push(Site::Node {
                        node_id: id.clone(),
                        override_path: Some(path.clone()),
                        field: field.clone(),
                        variable: variable.to_string(),
                    });
                }
            }
        }
    }
    if let Some(system) = &doc.design_system {
        for (style_id, style) in &system.styles {
            for (field, variable) in &style.bindings {
                uses.entry(variable.clone())
                    .or_default()
                    .insert(field.clone());
                if opacity_binding_path(field) {
                    sites.push(Site::Style {
                        style_id: style_id.clone(),
                        field: field.clone(),
                        variable: variable.clone(),
                    });
                }
            }
        }
    }
    if sites.is_empty() || doc.design_system.is_none() {
        return;
    }
    let mut inplace = BTreeSet::new();
    {
        let system = doc.design_system.as_mut().unwrap();
        for (id, fields) in &uses {
            let Some(variable) = system.variables.get(id) else {
                continue;
            };
            if fields.iter().all(|field| opacity_binding_path(field))
                && percent_number_variable(variable)
            {
                inplace.insert(id.clone());
            }
        }
        for id in &inplace {
            if let Some(variable) = system.variables.get_mut(id) {
                scale_opacity_numbers(variable);
            }
        }
    }
    // Avoid rescaling an opacity-only variable when it is also reached
    // through an alias after the in-place import conversion.
    let mut memo: BTreeMap<_, _> = inplace.iter().map(|id| (id.clone(), id.clone())).collect();
    let mut stack = BTreeSet::new();
    let mut mapped = BTreeMap::new();
    {
        let system = doc.design_system.as_mut().unwrap();
        let mut ids: Vec<String> = sites
            .iter()
            .map(|site| match site {
                Site::Node { variable, .. } | Site::Style { variable, .. } => variable.clone(),
            })
            .collect();
        ids.sort();
        ids.dedup();
        for id in ids {
            if inplace.contains(&id) {
                mapped.insert(id.clone(), id);
                continue;
            }
            let scaled = scaled_fig_opacity_variable(system, &uses, &id, &mut memo, &mut stack);
            mapped.insert(id, scaled);
        }
    }
    for site in sites {
        match site {
            Site::Node {
                node_id,
                override_path,
                field,
                variable,
            } => {
                let Some(next) = mapped.get(&variable) else {
                    continue;
                };
                if next == &variable {
                    continue;
                }
                let Some(node) = doc.nodes.get_mut(&node_id) else {
                    continue;
                };
                if let Some(path) = override_path {
                    let Some(bindings) = node
                        .instance
                        .as_mut()
                        .and_then(|instance| instance.overrides.get_mut(&path))
                        .and_then(|fields| fields.get_mut("bindings"))
                        .and_then(Value::as_object_mut)
                    else {
                        continue;
                    };
                    bindings.insert(field, Value::String(next.clone()));
                } else if let Some(slot) = node.bindings.get_mut(&field) {
                    *slot = next.clone();
                }
            }
            Site::Style {
                style_id,
                field,
                variable,
            } => {
                let Some(next) = mapped.get(&variable) else {
                    continue;
                };
                if next == &variable {
                    continue;
                }
                if let Some(style) = doc
                    .design_system
                    .as_mut()
                    .and_then(|system| system.styles.get_mut(&style_id))
                    && let Some(slot) = style.bindings.get_mut(&field)
                {
                    *slot = next.clone();
                }
            }
        }
    }
}

struct VariableDraft<'a> {
    id: String,
    name: String,
    collection: String,
    kind: String,
    scopes: Option<Vec<String>>,
    record: &'a Value,
}

pub(super) fn fig_variable_kind(resolved: &str) -> &'static str {
    match resolved {
        "COLOR" => "color",
        "FLOAT" | "NUMBER" => "number",
        "BOOLEAN" => "boolean",
        "STRING" => "string",
        "TIMING" => "timing",
        "EASING" => "easing",
        _ => "string",
    }
}

fn variable_fallback(kind: &str) -> Value {
    match kind {
        "boolean" => Value::Bool(false),
        "number" | "timing" => Value::from(0.),
        "color" => Value::String("#000000".into()),
        "easing" => Value::String("linear".into()),
        _ => Value::String(String::new()),
    }
}

/// Kiwi `STROKE` is the same picker scope the plugin reads as `STROKE_COLOR`.
fn canonical_scope(name: &str) -> &str {
    match name {
        "STROKE" => "STROKE_COLOR",
        other => other,
    }
}

fn imported_scopes(record: &Value, kind: &str) -> Option<Vec<String>> {
    if !matches!(kind, "color" | "number" | "string") {
        return None;
    }
    let raw = record
        .get("variableScopes")
        .or_else(|| record.get("scopes"))?;
    let list = raw.as_array()?;
    if list.iter().any(|item| item.as_str() == Some("ALL_SCOPES")) {
        return None;
    }
    let mut scopes = Vec::new();
    for item in list {
        let Some(name) = item.as_str() else {
            continue;
        };
        let name = canonical_scope(name).to_string();
        if scopes.iter().any(|scope| scope == &name) {
            continue;
        }
        if !crate::design_system::scopes_valid(kind, Some(std::slice::from_ref(&name))) {
            continue;
        }
        scopes.push(name);
    }
    if scopes.is_empty() {
        return list.is_empty().then(Vec::new);
    }
    Some(scopes)
}

/// Figma reports timing in seconds. Local timing variables are milliseconds.
fn timing_millis(value: &Value) -> Option<Value> {
    let seconds = value
        .get("floatValue")
        .or_else(|| value.get("numberValue"))
        .or_else(|| value.get("timingValue"))
        .and_then(Value::as_f64)
        .filter(|seconds| seconds.is_finite() && *seconds >= 0.)?;
    let millis = seconds * 1000.;
    if millis > 1e7 {
        return None;
    }
    let rounded = millis.round();
    let millis = if (millis - rounded).abs() < 1e-3 {
        rounded
    } else {
        millis
    };
    Some(serde_json::json!(millis))
}

fn finite_number(value: &Value, names: &[&str]) -> Option<f64> {
    names
        .iter()
        .find_map(|name| value.get(*name).and_then(Value::as_f64))
        .filter(|number| number.is_finite())
}

fn bezier_points(value: &Value) -> Option<(f64, f64, f64, f64)> {
    let bezier = value
        .get("bezierEasing")
        .or_else(|| value.get("easingFunctionCubicBezier"))?;
    Some((
        finite_number(bezier, &["p1x", "x1"])?,
        finite_number(bezier, &["p1y", "y1"])?,
        finite_number(bezier, &["p2x", "x2"])?,
        finite_number(bezier, &["p2y", "y2"])?,
    ))
}

fn easing_array(value: &Value) -> Option<(f64, f64, f64, f64)> {
    let points = value.get("easingFunction").and_then(Value::as_array)?;
    if points.len() != 4 {
        return None;
    }
    Some((
        points[0].as_f64().filter(|n| n.is_finite())?,
        points[1].as_f64().filter(|n| n.is_finite())?,
        points[2].as_f64().filter(|n| n.is_finite())?,
        points[3].as_f64().filter(|n| n.is_finite())?,
    ))
}

fn cubic_easing(x1: f64, y1: f64, x2: f64, y2: f64) -> Option<String> {
    if !(0. ..=1.).contains(&x1) || !(0. ..=1.).contains(&x2) {
        return None;
    }
    if !(-10. ..=10.).contains(&y1) || !(-10. ..=10.).contains(&y2) {
        return None;
    }
    let part = |value: f64| {
        let f = value as f32;
        if f == 0. { "0".into() } else { format!("{f}") }
    };
    let curve = format!(
        "cubic-bezier({}, {}, {}, {})",
        part(x1),
        part(y1),
        part(x2),
        part(y2)
    );
    crate::prototype::valid_variable_easing(&curve).then_some(curve)
}

fn named_easing(kind: &str) -> Option<String> {
    let name = match kind {
        "LINEAR" => "linear",
        "IN_CUBIC" | "EASE_IN" => "ease-in",
        "OUT_CUBIC" | "EASE_OUT" => "ease-out",
        "INOUT_CUBIC" | "EASE_IN_AND_OUT" | "EASE_IN_OUT" => "ease-in-out",
        "SPRING"
        | "GENTLE"
        | "GENTLE_SPRING"
        | "QUICK"
        | "BOUNCY"
        | "SLOW"
        | "CUSTOM_SPRING"
        | "SPRING_PRESET_ONE"
        | "SPRING_PRESET_TWO"
        | "SPRING_PRESET_THREE" => "spring",
        _ => return None,
    };
    Some(name.into())
}

fn easing_curve(data: &Value) -> Option<String> {
    let value = data.get("value").unwrap_or(data);
    if let Some(text) = value.as_str() {
        return crate::prototype::valid_variable_easing(text).then(|| text.to_string());
    }
    let typed = value
        .get("easingType")
        .or_else(|| value.get("type"))
        .and_then(Value::as_str)
        .or_else(|| {
            value
                .get("easingValue")
                .and_then(|easing| easing.get("easingType").or_else(|| easing.get("type")))
                .and_then(Value::as_str)
        });
    let points = bezier_points(value)
        .or_else(|| value.get("easingValue").and_then(bezier_points))
        .or_else(|| {
            value
                .get("easingValue")
                .and_then(|easing| easing.get("easingValue"))
                .and_then(bezier_points)
        })
        .or_else(|| easing_array(value))
        .or_else(|| value.get("easingValue").and_then(easing_array));
    if let Some((x1, y1, x2, y2)) = points {
        return cubic_easing(x1, y1, x2, y2);
    }
    typed.and_then(named_easing)
}

/// Raw FIG effect variable fields, their optional `boundVariables` keys,
/// kernel binding suffixes and expected variable kinds.
pub(super) fn effect_binding_fields(
    effect_kind: &str,
) -> Vec<(&'static str, &'static str, &'static str, &'static str)> {
    let mut fields = vec![
        ("colorVar", "color", "color", "color"),
        ("radiusVar", "radius", "radius", "number"),
        ("spreadVar", "spread", "spread", "number"),
        ("xVar", "offsetX", "x", "number"),
        ("yVar", "offsetY", "y", "number"),
        ("amountVar", "amount", "amount", "number"),
        ("opacityVar", "opacity", "opacity", "number"),
        ("refractionRadiusVar", "depth", "glass.depth", "number"),
        ("reflectionDistanceVar", "splay", "glass.splay", "number"),
        ("refractionIntensityVar", "refraction", "glass.refraction", "number"),
        ("chromaticAberrationVar", "dispersion", "glass.dispersion", "number"),
        ("specularAngleVar", "lightAngle", "glass.lightAngle", "number"),
        ("specularIntensityVar", "lightIntensity", "glass.lightIntensity", "number"),
        ("tintColorVar", "tintColor", "glass.tintColor", "color"),
        ("densityVar", "density", "noise.density", "number"),
    ];
    if effect_kind == "NOISE" {
        fields.push(("noiseSizeVar", "noiseSize", "noise.noiseSize", "number"));
    } else if effect_kind == "GRAIN" {
        fields.push(("noiseSizeVar", "noiseSize", "texture.noiseSize", "number"));
    }
    fields
}

fn alias_id(
    value: &Value,
    key_to_id: &BTreeMap<String, String>,
    ids: &BTreeSet<String>,
) -> Option<String> {
    let alias = value.get("alias").or_else(|| value.get("variableAlias"))?;
    if let Some(key) = alias
        .get("assetRef")
        .and_then(|reference| str_of(reference, "key"))
        .filter(|key| !key.is_empty())
        && let Some(id) = key_to_id.get(key)
    {
        return Some(id.clone());
    }
    // VariableID stores the target guid one level down. A publish key that
    // does not match still falls through to that guid.
    let id = super::reference_guid(alias);
    (id != "fig-0-0" && ids.contains(&id)).then_some(id)
}

/// Figma wraps number-to-text bindings in a unary `STRINGIFY` expression on
/// `parameterConsumptionMap` / `variableConsumptionMap`. Unwrap that wrapper
/// to the underlying `VariableData` when targeting `text`.
pub(super) fn unwrap_consumption_data(mut data: &Value, allow_stringify: bool) -> &Value {
    for _ in 0..4 {
        let Some(expr) = data
            .get("value")
            .and_then(|value| value.get("expressionValue"))
        else {
            break;
        };
        if !allow_stringify || str_of(expr, "expressionFunction") != Some("STRINGIFY") {
            break;
        }
        let Some(args) = expr.get("expressionArguments").and_then(Value::as_array) else {
            break;
        };
        if args.len() != 1 || !args[0].is_object() {
            break;
        }
        data = &args[0];
    }
    data
}

fn variable_alias_value_for(entry: &Value, allow_stringify: bool) -> Option<&Value> {
    let data = entry.get("variableData")?;
    unwrap_consumption_data(data, allow_stringify).get("value")
}

fn is_expression_entry(entry: &Value) -> bool {
    let Some(data) = entry.get("variableData") else {
        return false;
    };
    str_of(data, "dataType") == Some("EXPRESSION")
        || data
            .get("value")
            .and_then(|value| value.get("expressionValue"))
            .is_some()
}

pub(super) fn component_property_reference(entry: &Value) -> bool {
    let Some(data) = entry.get("variableData") else {
        return false;
    };
    let unwrapped = unwrap_consumption_data(data, true);
    for candidate in [data, unwrapped] {
        if str_of(candidate, "dataType") == Some("PROP_REF")
            || candidate
                .get("value")
                .and_then(|value| value.get("propRefValue"))
                .is_some()
        {
            return true;
        }
    }
    false
}

/// `variableField` is the `VariableField` enum. The same entry also carries
/// `nodeField`, a uint: the `NodeChange` ordinal of the property. Text content
/// is `textData`, ordinal 42, in the schemas embedded in this repository from
/// kiwi version 20 through 106. A file that writes only that ordinal, or pairs
/// it with `MISSING`, is still a text binding.
pub(super) fn consumption_field_name<'a>(entry: &'a Value) -> &'a str {
    let named = str_of(entry, "variableField").unwrap_or("");
    if !named.is_empty() && named != "MISSING" {
        return named;
    }
    if text_content_node_field(entry) {
        return "TEXT_DATA";
    }
    if named == "MISSING" {
        return named;
    }
    ""
}

fn text_content_node_field(entry: &Value) -> bool {
    match entry.get("nodeField") {
        Some(Value::Number(number)) => number.as_u64() == Some(42),
        Some(Value::String(text)) => text == "TEXT_DATA" || text == "42",
        _ => false,
    }
}

/// Parse a FIG `VARIANT_PROPERTIES` `RESOLVE_VARIANT` expression into
/// `(axis, VariableData)` pairs. Each pair's value is a `VariableData` alias.
pub(super) fn variant_binding_pairs(entry: &Value) -> Option<Vec<(String, Value)>> {
    let expr = entry.pointer("/variableData/value/expressionValue")?;
    if str_of(expr, "expressionFunction") != Some("RESOLVE_VARIANT") {
        return None;
    }
    let mut out = Vec::new();
    for argument in expr.get("expressionArguments").and_then(Value::as_array)? {
        let values = argument
            .pointer("/value/mapValue/values")
            .or_else(|| argument.pointer("/mapValue/values"))
            .or_else(|| argument.pointer("/value/values"))
            .and_then(Value::as_array);
        for item in values.into_iter().flatten() {
            let Some(axis) = str_of(item, "key").filter(|axis| {
                !axis.trim().is_empty() && axis.len() <= 128 && !axis.chars().any(char::is_control)
            }) else {
                continue;
            };
            let Some(value) = item.get("value") else {
                continue;
            };
            out.push((axis.to_string(), value.clone()));
        }
    }
    Some(out)
}
fn bind_map_entries(
    doc: &Document,
    id: &str,
    entries: &[Value],
    strict: bool,
    key_to_id: &BTreeMap<String, String>,
    ids: &BTreeSet<String>,
    seen: &mut BTreeSet<String>,
    unsupported: &mut bool,
    updates: &mut Vec<(String, String, String)>,
) {
    let mut ordered: Vec<&Value> = entries.iter().collect();
    // A uniform corner radius fills every corner; a later per-corner entry replaces one.
    ordered.sort_by_key(|entry| super::components::consumption_order_key(entry));
    for entry in ordered {
        // parameterConsumptionMap also carries component-property refs.
        // Those are not variable aliases and must not count as a dropped binding.
        if component_property_reference(entry)
            || (!strict
                && variable_alias_value_for(entry, true).is_none()
                && !is_expression_entry(entry))
        {
            continue;
        }
        let field = consumption_field_name(entry);
        if field == "VARIANT_PROPERTIES" {
            let Some(pairs) = variant_binding_pairs(entry) else {
                *unsupported = true;
                continue;
            };
            let node = doc.nodes.get(id);
            let axes = node
                .and_then(|node| node.instance.as_ref())
                .and_then(|instance| doc.nodes.get(instance.component_id.as_str()))
                .and_then(|component| component.component.as_ref())
                .map(|component| &component.variants);
            for (axis, data) in pairs {
                let target = data
                    .get("value")
                    .and_then(|value| alias_id(value, key_to_id, ids))
                    .or_else(|| alias_id(&data, key_to_id, ids));
                let path = format!("componentVariants.{axis}");
                let kind_matches = target.as_deref().is_some_and(|target| {
                    doc.design_system
                        .as_ref()
                        .and_then(|system| system.variables.get(target))
                        .is_some_and(|variable| {
                            crate::design_system::binding_accepts(&path, &variable.kind)
                        })
                });
                let axis_matches = axes.is_some_and(|axes| axes.contains_key(&axis));
                let Some(target) = target else {
                    *unsupported = true;
                    continue;
                };
                if !crate::design_system::valid_property(&path) || !kind_matches || !axis_matches {
                    *unsupported = true;
                    continue;
                }
                if seen.insert(path.clone()) {
                    updates.push((id.to_string(), path, target));
                }
            }
            continue;
        }
        let paths = match super::components::node_consumption_paths(field, doc.nodes.get(id)) {
            super::components::Consumption::Paths(paths) => paths,
            super::components::Consumption::NotReady => continue,
            super::components::Consumption::Unsupported => {
                if !field.is_empty() {
                    *unsupported = true;
                }
                continue;
            }
        };
        let replace_corner = super::components::replaces_corner_radius(field);
        if !replace_corner && paths.iter().all(|path| seen.contains(path)) {
            continue;
        }
        let allow_stringify = paths.iter().all(|path| path == "text");
        let effective_value = variable_alias_value_for(entry, allow_stringify);
        let Some(target) = effective_value.and_then(|value| alias_id(value, key_to_id, ids)) else {
            if strict
                || is_expression_entry(entry)
                || effective_value.is_some_and(|value| {
                    value.get("alias").is_some() || value.get("variableAlias").is_some()
                })
            {
                *unsupported = true;
            }
            continue;
        };
        let kind_matches = doc
            .design_system
            .as_ref()
            .and_then(|system| {
                let variable = system.variables.get(&target)?;
                Some(paths.iter().all(|path| {
                    crate::design_system::binding_accepts(path, variable.kind.as_str())
                        && (path != "textStyle.fontId"
                            || font_id_variable_executable(doc, system, &target, 0))
                }))
            })
            .unwrap_or(false);
        if !kind_matches {
            *unsupported = true;
            continue;
        }
        for path in paths {
            if seen.contains(&path) && !replace_corner {
                continue;
            }
            seen.insert(path.clone());
            updates.push((id.to_string(), path, target.clone()));
        }
    }
}

/// Every mode value of a `FONT_FAMILY` variable bound to `textStyle.fontId`
/// must resolve to `"default"` or an embedded font resource in `doc.fonts`,
/// matching `scene::Document::validate` and text-style bindings so real `.fig`
/// documents with unembedded family names fail closed into retained metadata.
fn font_id_variable_executable(
    doc: &Document,
    system: &crate::design_system::DesignSystem,
    variable_id: &str,
    depth: usize,
) -> bool {
    if depth > 16 {
        return false;
    }
    let Some(variable) = system.variables.get(variable_id) else {
        return false;
    };
    !variable.values.is_empty()
        && variable.values.values().all(|val| {
            if let Some(fid) = val.as_str() {
                fid == "default" || doc.fonts.contains_key(fid)
            } else if let Some(alias) = val.get("$alias").and_then(Value::as_str) {
                font_id_variable_executable(doc, system, alias, depth + 1)
            } else {
                false
            }
        })
}

/// `variableConsumptionMap` is the older scalar map. Current files also put
/// the same variable aliases on `parameterConsumptionMap`, next to component
/// property refs. A text binding lives in whichever map the file wrote.
fn bind_consumed_variables(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
    key_to_id: &BTreeMap<String, String>,
    ids: &BTreeSet<String>,
    notes: &mut Vec<String>,
) {
    let mut unsupported = false;
    let mut updates = Vec::new();
    for (id, record) in records {
        if !doc.nodes.contains_key(id) {
            continue;
        }
        let mut seen = BTreeSet::new();
        for (key, strict) in [
            ("variableConsumptionMap", true),
            ("parameterConsumptionMap", false),
        ] {
            let Some(entries) = record
                .get(key)
                .and_then(|map| map.get("entries"))
                .and_then(Value::as_array)
            else {
                continue;
            };
            bind_map_entries(
                doc,
                id,
                entries,
                strict,
                key_to_id,
                ids,
                &mut seen,
                &mut unsupported,
                &mut updates,
            );
        }
    }
    for (id, path, target) in updates {
        if let Some(node) = doc.nodes.get_mut(&id) {
            node.bindings.insert(path, target);
        }
    }
    if unsupported {
        notes.push(
            "FIG variable fields without an executable property are retained as figVariableConsumption"
                .into(),
        );
    }
}

fn var_alias_target(
    data: &Value,
    key_to_id: &BTreeMap<String, String>,
    ids: &BTreeSet<String>,
) -> Option<String> {
    let value = data.get("value").unwrap_or(data);
    alias_id(value, key_to_id, ids).or_else(|| {
        let id = super::reference_guid(value);
        (id != "fig-0-0" && ids.contains(&id)).then_some(id)
    })
}

fn paint_color_target(
    paint: &Value,
    key_to_id: &BTreeMap<String, String>,
    ids: &BTreeSet<String>,
) -> Option<String> {
    let data = paint.get("colorVar").or_else(|| {
        paint
            .get("boundVariables")
            .and_then(|bindings| bindings.get("color"))
    })?;
    var_alias_target(data, key_to_id, ids)
}

fn paint_opacity_target(
    paint: &Value,
    key_to_id: &BTreeMap<String, String>,
    ids: &BTreeSet<String>,
) -> Option<String> {
    let data = paint.get("opacityVar").or_else(|| {
        paint
            .get("boundVariables")
            .and_then(|bindings| bindings.get("opacity"))
    })?;
    var_alias_target(data, key_to_id, ids)
}

/// Paint, gradient-stop, effect, and inline text-run variables.
/// Uses the exact source->output paint index mapping recorded during paint
/// import so `PATTERN` or skipped hidden missing images never shift slot indices.
fn bind_paint_variables(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
    paint_slots: &PaintSlotMap,
    key_to_id: &BTreeMap<String, String>,
    ids: &BTreeSet<String>,
) {
    let mut updates = Vec::new();
    for (id, record) in records {
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        let is_var_kind = |target: &str, want: &str| {
            doc.design_system
                .as_ref()
                .and_then(|system| system.variables.get(target))
                .is_some_and(|variable| variable.kind == want)
        };
        let fill_source_key = if record
            .get("fillPaints")
            .and_then(Value::as_array)
            .is_some_and(|a| !a.is_empty())
        {
            "fillPaints"
        } else {
            "backgroundPaints"
        };
        let node_slots = paint_slots.get(id);
        for (key, stroke) in [(fill_source_key, false), ("strokePaints", true)] {
            let Some(paints) = record.get(key).and_then(Value::as_array) else {
                continue;
            };
            let recorded_map = node_slots.and_then(|(fills, strokes)| {
                if stroke {
                    strokes.as_ref()
                } else {
                    fills.as_ref()
                }
            });
            let mut fallback_index = 0usize;
            for (src_idx, paint) in paints.iter().enumerate() {
                if has_shader_paint_metadata(paint) {
                    continue;
                }
                let current_index = if let Some(map) = recorded_map {
                    match map.get(src_idx).copied().flatten() {
                        Some(idx) => idx,
                        None => continue,
                    }
                } else {
                    let kind = str_of(paint, "type").unwrap_or("SOLID");
                    if matches!(
                        kind,
                        "VIDEO" | "EMOJI" | "NOISE" | "CUSTOM" | "SHADER" | "SHADER_FILL"
                    ) {
                        continue;
                    }
                    let idx = fallback_index;
                    fallback_index += 1;
                    idx
                };
                if current_index >= 16 {
                    continue;
                }
                let produced = if stroke {
                    node.strokes.get(current_index).map(|s| &s.paint)
                } else {
                    node.fills.get(current_index)
                };
                let Some(produced_paint) = produced else {
                    continue;
                };
                if let Some(target) = paint_color_target(paint, key_to_id, ids)
                    && is_var_kind(&target, "color")
                {
                    let path = if stroke {
                        format!("strokes.{current_index}.paint.color")
                    } else {
                        format!("fills.{current_index}.color")
                    };
                    updates.push((id.clone(), path, target));
                }
                if let Some(target) = paint_opacity_target(paint, key_to_id, ids)
                    && is_var_kind(&target, "number")
                {
                    let path = if stroke {
                        format!("strokes.{current_index}.paint.opacity")
                    } else {
                        format!("fills.{current_index}.opacity")
                    };
                    updates.push((id.clone(), path, target));
                }
                if let Some(stops_var) = paint.get("stopsVar").and_then(Value::as_array) {
                    for (stop_idx, stop) in stops_var.iter().enumerate() {
                        if stop_idx >= produced_paint.stops.len() || stop_idx >= 64 {
                            break;
                        }
                        if let Some(cvar) = stop.get("colorVar")
                            && let Some(target) = var_alias_target(cvar, key_to_id, ids)
                            && is_var_kind(&target, "color")
                        {
                            let path = if stroke {
                                format!("strokes.{current_index}.paint.stops.{stop_idx}.color")
                            } else {
                                format!("fills.{current_index}.stops.{stop_idx}.color")
                            };
                            updates.push((id.clone(), path, target));
                        }
                    }
                }
            }
        }
        // Effect variables: color, scalar geometry and Glass/Noise/Texture parameters.
        if let Some(effects) = record.get("effects").and_then(Value::as_array) {
            let mut out_idx = 0usize;
            for eff in effects {
                let kind = str_of(eff, "type").unwrap_or("");
                if !matches!(
                    kind,
                    "DROP_SHADOW"
                        | "INNER_SHADOW"
                        | "FOREGROUND_BLUR"
                        | "LAYER_BLUR"
                        | "BACKGROUND_BLUR"
                        | "GLASS"
                        | "GRAIN"
                        | "NOISE"
                ) && !crate::shader::is_fig_shader_effect(eff) {
                    continue;
                }
                if out_idx >= node.effects.len() || out_idx >= 16 {
                    break;
                }
                let eff_idx = out_idx;
                out_idx += 1;
                for (fig_key, bv_key, out_field, expected) in effect_binding_fields(kind) {
                    if let Some(v) = eff
                        .get(fig_key)
                        .or_else(|| eff.get("boundVariables").and_then(|b| b.get(bv_key)))
                        && let Some(target) = var_alias_target(v, key_to_id, ids)
                        && is_var_kind(&target, expected)
                    {
                        updates.push((
                            id.clone(),
                            format!("effects.{eff_idx}.{out_field}"),
                            target,
                        ));
                    }
                }
            }
        }
        // Inline text run `fillPaints[].colorVar` -> `textRuns.{i}.color`.
        if let Some(td) = record.get("textData")
            && let Some(raw_style_ids) = td.get("characterStyleIDs").and_then(Value::as_array)
            && let Some(table) = td.get("styleOverrideTable").and_then(Value::as_array)
            && !node.text_runs.is_empty()
        {
            let expanded_style_ids = super::text_indices::utf16_ids(&node.text, raw_style_ids);
            let style_ids = expanded_style_ids.as_ref();
            let mut style_color_var = BTreeMap::new();
            for entry in table {
                let Some(sid) = entry.get("styleID").and_then(Value::as_u64) else {
                    continue;
                };
                if let Some(p) = entry
                    .get("fillPaints")
                    .and_then(Value::as_array)
                    .and_then(|ps| {
                        ps.iter()
                            .find(|p| p.get("visible").and_then(Value::as_bool).unwrap_or(true))
                    })
                    && let Some(target) = paint_color_target(p, key_to_id, ids)
                    && is_var_kind(&target, "color")
                {
                    style_color_var.insert(sid, target);
                }
            }
            if !style_color_var.is_empty() {
                for (run_idx, run) in node.text_runs.iter().enumerate() {
                    if run_idx >= 64 {
                        break;
                    }
                    if let Some(sid) = style_ids.get(run.start).and_then(Value::as_u64)
                        && let Some(target) = style_color_var.get(&sid)
                    {
                        updates.push((
                            id.clone(),
                            format!("textRuns.{run_idx}.color"),
                            target.clone(),
                        ));
                    }
                }
            }
        }
    }
    for (id, path, target) in updates {
        if let Some(node) = doc.nodes.get_mut(&id) {
            node.bindings.entry(path).or_insert(target);
        }
    }
    bind_shared_style_variables(doc, records, key_to_id, ids);
}

fn bind_shared_style_variables(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
    key_to_id: &BTreeMap<String, String>,
    ids: &BTreeSet<String>,
) {
    let Some(system) = &doc.design_system else {
        return;
    };
    let is_var_kind = |target: &str, expected: &str| {
        system
            .variables
            .get(target)
            .is_some_and(|v| v.kind == expected)
    };
    let style_keys: Vec<(String, String)> = system
        .styles
        .iter()
        .map(|(id, style)| (id.clone(), style.kind.clone()))
        .collect();
    let mut style_updates: Vec<(String, String, String)> = Vec::new();
    for (style_id, kind) in style_keys {
        let Some(record) = records.get(&style_id) else {
            continue;
        };
        let style = &system.styles[&style_id];
        match kind.as_str() {
            "paint" => {
                let fills_len = style.value.as_array().map_or(0, Vec::len);
                if let Some(paints) = record.get("fillPaints").and_then(Value::as_array) {
                    for (idx, paint) in paints.iter().take(fills_len.min(16)).enumerate() {
                        if let Some(target) = paint_color_target(paint, key_to_id, ids)
                            && is_var_kind(&target, "color")
                        {
                            style_updates.push((
                                style_id.clone(),
                                format!("fills.{idx}.color"),
                                target,
                            ));
                        }
                        if let Some(target) = paint_opacity_target(paint, key_to_id, ids)
                            && is_var_kind(&target, "number")
                        {
                            style_updates.push((
                                style_id.clone(),
                                format!("fills.{idx}.opacity"),
                                target,
                            ));
                        }
                        if let Some(stops_var) = paint.get("stopsVar").and_then(Value::as_array) {
                            for (stop_idx, stop) in stops_var.iter().take(64).enumerate() {
                                if let Some(cvar) = stop.get("colorVar")
                                    && let Some(target) = var_alias_target(cvar, key_to_id, ids)
                                    && is_var_kind(&target, "color")
                                {
                                    style_updates.push((
                                        style_id.clone(),
                                        format!("fills.{idx}.stops.{stop_idx}.color"),
                                        target,
                                    ));
                                }
                            }
                        }
                    }
                }
                if let Some(paints) = record.get("strokePaints").and_then(Value::as_array) {
                    for (idx, paint) in paints.iter().take(style.strokes.len().min(16)).enumerate()
                    {
                        if let Some(target) = paint_color_target(paint, key_to_id, ids)
                            && is_var_kind(&target, "color")
                        {
                            style_updates.push((
                                style_id.clone(),
                                format!("strokes.{idx}.paint.color"),
                                target,
                            ));
                        }
                        if let Some(target) = paint_opacity_target(paint, key_to_id, ids)
                            && is_var_kind(&target, "number")
                        {
                            style_updates.push((
                                style_id.clone(),
                                format!("strokes.{idx}.paint.opacity"),
                                target,
                            ));
                        }
                        if let Some(stops_var) = paint.get("stopsVar").and_then(Value::as_array) {
                            for (stop_idx, stop) in stops_var.iter().take(64).enumerate() {
                                if let Some(cvar) = stop.get("colorVar")
                                    && let Some(target) = var_alias_target(cvar, key_to_id, ids)
                                    && is_var_kind(&target, "color")
                                {
                                    style_updates.push((
                                        style_id.clone(),
                                        format!("strokes.{idx}.paint.stops.{stop_idx}.color"),
                                        target,
                                    ));
                                }
                            }
                        }
                    }
                }
            }
            "effect" => {
                let eff_len = style.value.as_array().map_or(0, Vec::len);
                if let Some(effects) = record.get("effects").and_then(Value::as_array) {
                    for (idx, eff) in effects.iter().take(eff_len.min(16)).enumerate() {
                        let kind = str_of(eff, "type").unwrap_or("");
                        for (fig_key, bv_key, out_field, expected) in
                            effect_binding_fields(kind)
                        {
                            if let Some(v) = eff.get(fig_key).or_else(|| {
                                eff.get("boundVariables").and_then(|b| b.get(bv_key))
                            }) && let Some(target) = var_alias_target(v, key_to_id, ids)
                                && is_var_kind(&target, expected)
                            {
                                style_updates.push((
                                    style_id.clone(),
                                    format!("effects.{idx}.{out_field}"),
                                    target,
                                ));
                            }
                        }
                    }
                }
            }
            "text" => {
                for map_key in ["variableConsumptionMap", "parameterConsumptionMap"] {
                    let Some(entries) = record
                        .get(map_key)
                        .and_then(|map| map.get("entries"))
                        .and_then(Value::as_array)
                    else {
                        continue;
                    };
                    for entry in entries {
                        let field_name = consumption_field_name(entry);
                        let path = match field_name {
                            "OPACITY" => "opacity",
                            "FONT_SIZE" => "fontSize",
                            "FONT_FAMILY" => "textStyle.fontId",
                            "FONT_WEIGHT" => "textStyle.weight",
                            "LINE_HEIGHT" => "textStyle.lineHeight",
                            "LETTER_SPACING" => "textStyle.letterSpacing",
                            "PARAGRAPH_SPACING" => "textStyle.paragraphSpacing",
                            "PARAGRAPH_INDENT" => "textStyle.paragraphIndent",
                            _ => continue,
                        };
                        let Some(raw_data) = entry.get("variableData") else {
                            continue;
                        };
                        let data = unwrap_consumption_data(raw_data, false);
                        if let Some(target) = var_alias_target(data, key_to_id, ids)
                            && system.variables.get(&target).is_some_and(|v| {
                                crate::design_system::binding_accepts(path, &v.kind)
                                    && (path != "textStyle.fontId"
                                        || (!v.values.is_empty()
                                            && v.values.values().all(|val| {
                                                val.as_str()
                                                    .is_some_and(|fid| doc.fonts.contains_key(fid))
                                            })))
                            })
                        {
                            style_updates.push((style_id.clone(), path.to_string(), target));
                        }
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(system) = doc.design_system.as_mut() {
        for (style_id, path, target) in style_updates {
            if let Some(style) = system.styles.get_mut(&style_id) {
                style.bindings.entry(path).or_insert(target);
            }
        }
    }
}

fn variable_metadata(record: &Value, notes: &mut Vec<String>) -> (String, CodeSyntax) {
    let raw = str_of(record, "description").unwrap_or("");
    let description = if raw.is_empty() {
        String::new()
    } else if crate::design_system::valid_variable_description(raw) {
        raw.to_string()
    } else {
        notes.push(
            "a variable description was omitted because it contained control characters or exceeded 4096 bytes"
                .into(),
        );
        String::new()
    };
    (description, code_syntax_of(record.get("codeSyntax"), notes))
}

fn code_piece(value: Option<&Value>) -> Option<String> {
    let text = match value {
        Some(Value::String(text)) => text.clone(),
        Some(value) => str_of(value, "characters")?.to_string(),
        None => return None,
    };
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    if crate::design_system::valid_variable_code(text) {
        Some(text.to_string())
    } else {
        None
    }
}

fn assign_code(syntax: &mut CodeSyntax, platform: &str, code: String) {
    match platform {
        "WEB" | "web" => syntax.web = code,
        "ANDROID" | "android" => syntax.android = code,
        "iOS" | "ios" => syntax.ios = code,
        _ => {}
    }
}

fn code_syntax_of(value: Option<&Value>, notes: &mut Vec<String>) -> CodeSyntax {
    let mut syntax = CodeSyntax::default();
    let Some(value) = value else {
        return syntax;
    };
    let Some(object) = value.as_object() else {
        notes.push("a variable code syntax value was not an object and was omitted".into());
        return syntax;
    };
    if let Some(entries) = object.get("entries").and_then(Value::as_array) {
        for entry in entries {
            let platform = str_of(entry, "platform")
                .or_else(|| str_of(entry, "codeSyntaxPlatform"))
                .or_else(|| str_of(entry, "syntax"))
                .unwrap_or("");
            if let Some(code) = code_piece(
                entry
                    .get("value")
                    .or_else(|| entry.get("code"))
                    .or_else(|| entry.get("syntaxValue")),
            ) {
                assign_code(&mut syntax, platform, code);
            }
        }
    }
    for platform in ["WEB", "ANDROID", "iOS"] {
        if let Some(code) = code_piece(object.get(platform)) {
            assign_code(&mut syntax, platform, code);
        }
    }
    syntax
}

fn variable_value(data: &Value, kind: &str) -> Option<Value> {
    let value = data.get("value")?;
    match kind {
        "color" => value.get("colorValue").and_then(color_value),
        "number" => value
            .get("floatValue")
            .or_else(|| value.get("numberValue"))
            .filter(|v| v.is_number())
            .cloned(),
        "timing" => timing_millis(value),
        "easing" => easing_curve(data).map(Value::String),
        "boolean" => value.get("boolValue").filter(|v| v.is_boolean()).cloned(),
        _ => value
            .get("textValue")
            .and_then(|v| {
                // Kiwi `VariableAnyValue.textValue` is a plain string. Older
                // wrappers may carry a TextData object.
                v.as_str()
                    .map(|text| Value::String(text.to_owned()))
                    .or_else(|| v.get("characters").filter(|v| v.is_string()).cloned())
            })
            .or_else(|| value.get("stringValue").filter(|v| v.is_string()).cloned()),
    }
}

fn color_value(color: &Value) -> Option<Value> {
    let channel = |key: &str| color.get(key).and_then(Value::as_f64);
    let (r, g, b) = (channel("r")?, channel("g")?, channel("b")?);
    let a = channel("a").unwrap_or(1.);
    if [r, g, b, a]
        .iter()
        .any(|v| !v.is_finite() || !(0. ..=1.).contains(v))
    {
        return None;
    }
    let byte = |v: f64| (v * 255.).round() as u8;
    let text = if (a - 1.).abs() < 1e-6 {
        format!("#{:02x}{:02x}{:02x}", byte(r), byte(g), byte(b))
    } else {
        format!("color(srgb {r} {g} {b} / {a})")
    };
    Some(Value::String(text))
}

/// Bounded, content-free structured diagnostic for unsupported Figma 2026 features
/// (Code Layers / Shader Fills). Never embeds node IDs, raw code/shader payloads, or paths.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct UnsupportedFeatureDiagnostic {
    pub code: &'static str,
    pub feature: &'static str,
    pub count: usize,
}

pub(super) fn is_code_layer_record(record: &Value) -> bool {
    matches!(
        str_of(record, "type"),
        Some("CODE_LAYER" | "INTERACTIVE_CODE_LAYER")
    ) || ["codeLayer", "codeLayerData", "codeLayerSource"]
        .iter()
        .any(|key| record.get(*key).is_some_and(|v| !v.is_null()))
}

pub(super) fn has_shader_paint_metadata(paint: &Value) -> bool {
    matches!(str_of(paint, "type"), Some("SHADER" | "SHADER_FILL"))
        || ["shader", "shaderFill", "shaderCode", "shaderData", "shaderProgram"]
            .iter()
            .any(|key| paint.get(*key).is_some_and(|v| !v.is_null()))
}

pub(super) fn detect_unsupported_features(
    records: &BTreeMap<String, Value>,
) -> Vec<UnsupportedFeatureDiagnostic> {
    let mut code_layers = 0usize;
    let mut shader_fills = 0usize;
    for record in records.values() {
        if bool_of(record, "internalOnly").unwrap_or(false) && !is_shared_style(record) {
            continue;
        }
        let record_type = str_of(record, "type").unwrap_or("GROUP");
        let native_group = record_type == "FRAME"
            && bool_of(record, "resizeToFit").unwrap_or(false)
            && !bool_of(record, "isStateGroup").unwrap_or(false)
            && matches!(str_of(record, "stackMode"), None | Some("NONE"));
        let is_frame = !native_group
            && super::paints_and_typography::kind_of(record_type) == Some("frame");
        if is_code_layer_record(record)
            && (!is_frame || crate::shader::fig_code_layer_from_record(record).is_none())
        {
            code_layers = code_layers.saturating_add(1);
        }
        for key in ["fillPaints", "strokePaints", "backgroundPaints"] {
            if let Some(paints) = record.get(key).and_then(Value::as_array) {
                for paint in paints {
                    if has_shader_paint_metadata(paint) && crate::shader::fig_shader_from_record(paint).is_none() {
                        shader_fills = shader_fills.saturating_add(1);
                    }
                }
            }
        }
        if let Some(effects) = record.get("effects").and_then(Value::as_array) {
            for effect in effects {
                if crate::shader::is_fig_shader_effect(effect)
                    && crate::shader::fig_shader_from_record(effect).is_none()
                {
                    shader_fills = shader_fills.saturating_add(1);
                }
            }
        }
    }
    let mut diagnostics = Vec::with_capacity(2);
    if code_layers > 0 {
        diagnostics.push(UnsupportedFeatureDiagnostic {
            code: "unsupported_feature",
            feature: "figma_code_layer",
            count: code_layers,
        });
    }
    if shader_fills > 0 {
        diagnostics.push(UnsupportedFeatureDiagnostic {
            code: "unsupported_feature",
            feature: "figma_shader_fill",
            count: shader_fills,
        });
    }
    diagnostics
}

pub(super) fn write_receipt(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
    tree: &Value,
    internal_pages: &[String],
    notes: &[String],
) {
    let document = records
        .values()
        .find(|record| str_of(record, "type") == Some("DOCUMENT"));
    let mut receipt = Map::new();
    receipt.insert("source".into(), Value::String("figma".into()));
    if let Some(document) = document {
        receipt.insert(
            "documentId".into(),
            Value::String(guid_string(document.get("guid").unwrap_or(&Value::Null))),
        );
        if let Some(name) = str_of(document, "name") {
            if let Some(name) = authored_document_name(name) {
                doc.name = name;
            } else {
                receipt.insert(
                    "unusableDocumentName".into(),
                    Value::String(name.to_string()),
                );
            }
        }
        for key in ["documentColorProfile", "colorProfile"] {
            if let Some(profile) = str_of(document, key) {
                receipt.insert("colorProfile".into(), Value::String(profile.into()));
                break;
            }
        }
    }
    if !internal_pages.is_empty() {
        receipt.insert(
            "internalPages".into(),
            Value::Array(internal_pages.iter().cloned().map(Value::String).collect()),
        );
    }
    let mut stored_notes: Vec<String> = notes
        .iter()
        .filter(|note| !note.is_empty())
        .take(32)
        .cloned()
        .collect();
    let diagnostics = detect_unsupported_features(records);
    if !diagnostics.is_empty() {
        for diag in &diagnostics {
            stored_notes.push(format!(
                "{}: {} (count={})",
                diag.code, diag.feature, diag.count
            ));
        }
        if let Ok(encoded) = serde_json::to_value(&diagnostics) {
            receipt.insert("diagnostics".into(), encoded);
        }
    }
    if let Some(variables) = bounded_variables(tree) {
        if variables.get("omitted").and_then(Value::as_bool) == Some(true) {
            stored_notes.push(
                "variable payload exceeds the 256 KiB inert metadata budget and was not copied"
                    .into(),
            );
        }
        receipt.insert("variables".into(), variables);
    }
    if stored_notes.len() < notes.len() {
        stored_notes.push(format!(
            "{} additional document notes omitted",
            notes.len().saturating_sub(stored_notes.len())
        ));
    }
    if !stored_notes.is_empty() {
        receipt.insert(
            "notes".into(),
            Value::Array(stored_notes.into_iter().map(Value::String).collect()),
        );
    }
    doc.design_system
        .get_or_insert_with(Default::default)
        .sketch_containers
        .insert("figDocument".into(), Value::Object(receipt));
}

fn bounded_variables(tree: &Value) -> Option<Value> {
    const LIMIT: usize = 256 * 1024;
    let mut total = 2usize;
    let mut entries = Vec::new();
    for key in [
        "variables",
        "variableCollections",
        "variableSets",
        "variableModes",
    ] {
        let Some(value) = tree.get(key) else {
            continue;
        };
        let Ok(encoded) = serde_json::to_vec(value) else {
            return Some(serde_json::json!({"omitted": true}));
        };
        total = total
            .saturating_add(if entries.is_empty() { 0 } else { 1 })
            .saturating_add(key.len() + 3)
            .saturating_add(encoded.len());
        if total > LIMIT {
            return Some(serde_json::json!({"omitted": true}));
        }
        entries.push((key, value));
    }
    if entries.is_empty() {
        return None;
    }
    let mut map = Map::new();
    for (key, value) in entries {
        map.insert(key.into(), value.clone());
    }
    Some(Value::Object(map))
}

pub(super) fn raise_schema(doc: &Document, version: &mut u32) {
    if doc.design_system.is_some() {
        *version = (*version).max(4);
    }
    if doc.pages.iter().any(|page| !page.variable_modes.is_empty())
        || doc.nodes.values().any(|node| {
            !node.variable_modes.is_empty()
                || node.instance.as_ref().is_some_and(|instance| {
                    instance
                        .overrides
                        .values()
                        .any(|fields| fields.contains_key("variableModes"))
                })
        })
    {
        *version = (*version).max(6);
    }
    if doc.nodes.values().any(|node| node.dev_status.is_some()) {
        *version = (*version).max(37);
    }
    if doc.pages.iter().any(|page| !page.guides.is_empty())
        || doc.nodes.values().any(|node| !node.guides.is_empty())
    {
        *version = (*version).max(11);
    }
    if !doc.reviews.is_empty()
        || doc
            .design_system
            .as_ref()
            .is_some_and(|system| !system.annotation_categories.is_empty())
    {
        *version = (*version).max(10);
    }
    if doc.design_system.as_ref().is_some_and(|system| {
        system
            .styles
            .values()
            .any(|style| !style.strokes.is_empty() || !style.effects.is_empty())
    }) {
        *version = (*version).max(12);
    }
    if doc.design_system.as_ref().is_some_and(|system| {
        system
            .variables
            .values()
            .any(|variable| matches!(variable.kind.as_str(), "timing" | "easing"))
    }) {
        *version = (*version).max(36);
    }
    if doc.nodes.values().any(|node| {
        node.effects
            .iter()
            .any(|effect| effect.gradient_blur.is_some())
    }) {
        *version = (*version).max(9);
    }
    let mut spatial_band = 0;
    for effects in doc.nodes.values().filter_map(|node| node.spatial.as_ref()) {
        spatial_band = spatial_band.max(if effects.preserve3d { 25 } else { 24 });
    }
    if doc.animations.iter().any(|clip| {
        clip.tracks.iter().any(|track| {
            track
                .keyframes
                .iter()
                .any(|key| key.value.spatial.is_some())
        })
    }) {
        spatial_band = spatial_band.max(24);
    }
    if doc.animations.iter().any(|clip| clip.motion.is_some()) {
        *version = (*version).max(crate::animation::MOTION_TRACKS_SCHEMA);
    }
    if doc.animations.iter().any(|clip| {
        clip.tracks.iter().any(|track| {
            track
                .keyframes
                .iter()
                .any(|key| key.value.layout_gap.is_some())
        })
    }) {
        *version = (*version).max(37);
    }
    if spatial_band != 0 {
        *version = (*version).max(spatial_band);
    }
    if doc.requires_schema17() {
        *version = (*version).max(17);
    }
    if doc.requires_schema18() {
        *version = (*version).max(18);
    }
    if doc.requires_schema19() {
        *version = (*version).max(19);
    }
    if doc.requires_schema20() {
        *version = (*version).max(20);
    }
    if doc.nodes.values().any(|node| {
        node.layout
            .as_ref()
            .is_some_and(|l| l.borders_affect_layout)
    }) {
        *version = (*version).max(30);
    }
    if doc.requires_schema33() {
        *version = (*version).max(33);
    }
    if doc.requires_schema37() {
        *version = (*version).max(37);
    }
    if doc.requires_schema38()
        || doc.nodes.values().any(|n| {
            n.layout
                .as_ref()
                .is_some_and(|l| l.align_content.is_some() || l.has_grid_tracks())
                || n.sizing
                    .as_ref()
                    .is_some_and(|s| s.has_grid_placement() || s.justify_self.is_some())
        })
    {
        *version = (*version).max(38);
    }
    if doc.requires_schema44() {
        *version = (*version).max(44);
    }
}
