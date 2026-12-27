//! Playable prototype restored from a decoded FIG node-change map.
//! Field names follow the kiwi schema embedded in Figma local copies:
//! `prototypeStartingPoint` on a frame, optional page `flowStartingPoints`,
//! and `prototypeInteractions` (`interactionType`, `navigationType`,
//! `transitionNodeID`, `transitionType`, `transitionDuration`).
use crate::design_system::MAX_DOCUMENT_VARIABLE_MODES;
use crate::prototype::{Action, Flow, Interaction, OverlayPosition, Prototype};
use crate::scene::Document;
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(crate) const FIG_OVERLAY_FRAME_SETTINGS: &str = "figOverlayFrameSettings";

/// A local FIG stores these settings on the overlay destination, not on the
/// opening connection. Keep a small validated subset in the node binding so
/// the action (notably a SWAP) does not acquire settings it never owned.
pub(crate) fn fig_overlay_frame_fields(record: &Value) -> serde_json::Map<String, Value> {
    let mut fields = serde_json::Map::new();
    if let Some(
        origin @ ("CENTER" | "TOP_LEFT" | "TOP_CENTER" | "TOP_RIGHT" | "BOTTOM_LEFT"
        | "BOTTOM_CENTER" | "BOTTOM_RIGHT" | "MANUAL"),
    ) = record.get("overlayPositionType").and_then(Value::as_str)
    {
        fields.insert("overlayPositionType".into(), json!(origin));
    }
    if let Some(interaction @ ("NONE" | "CLOSE_ON_CLICK_OUTSIDE")) = record
        .get("overlayBackgroundInteraction")
        .and_then(Value::as_str)
    {
        fields.insert("overlayBackgroundInteraction".into(), json!(interaction));
    }
    if let Some(appearance) = record.get("overlayBackgroundAppearance") {
        let appearance = match appearance.get("backgroundType").and_then(Value::as_str) {
            Some("NONE") => Some(json!({"backgroundType": "NONE"})),
            Some("SOLID_COLOR") => appearance.get("backgroundColor").and_then(|color| {
                let channel = |key| {
                    color
                        .get(key)
                        .and_then(Value::as_f64)
                        .filter(|v| (0. ..=1.).contains(v))
                };
                Some(json!({"backgroundType": "SOLID_COLOR", "backgroundColor": {
                    "r": channel("r")?, "g": channel("g")?, "b": channel("b")?, "a": channel("a")?
                }}))
            }),
            _ => None,
        };
        if let Some(appearance) = appearance {
            fields.insert("overlayBackgroundAppearance".into(), appearance);
        }
    }
    fields
}

pub struct FigPrototypeInstall {
    pub schema_floor: u32,
    pub notes: Vec<String>,
}

pub fn install_fig_prototype(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
) -> FigPrototypeInstall {
    let mut notes = Vec::new();
    let has_prototype_data = records.values().any(|record| {
        record.get("flowStartingPoints").is_some()
            || record.get("prototypeStartingPoint").is_some()
            || record.get("prototypeStartNodeID").is_some()
            || record.get("prototypeInteractions").is_some()
            || record.get("prototypeDevice").is_some()
            || record.get("prototypeBackgroundColor").is_some()
            || record.get("overlayPositionType").is_some()
            || record.get("overlayBackgroundInteraction").is_some()
            || record.get("overlayBackgroundAppearance").is_some()
    });
    if !has_prototype_data {
        return FigPrototypeInstall {
            schema_floor: 1,
            notes,
        };
    }
    let mut alias = BTreeMap::new();
    for (id, record) in records {
        alias.insert(id.clone(), id.clone());
        if let Some(key) = guid_text(record.get("guid").unwrap_or(&Value::Null)) {
            alias.insert(key, id.clone());
        }
    }
    let resolve = |value: &Value| -> Option<String> { resolve_node(doc, &alias, value) };

    let mut page_starts = Vec::new();
    let mut node_starts = Vec::new();
    for (id, record) in records {
        if let Some(points) = record.get("flowStartingPoints").and_then(Value::as_array) {
            for (index, point) in points.iter().enumerate() {
                let Some(node) = point
                    .get("nodeID")
                    .or_else(|| point.get("nodeId"))
                    .and_then(&resolve)
                else {
                    continue;
                };
                page_starts.push(Start {
                    node,
                    name: text(point, "name"),
                    description: text(point, "description"),
                    order: format!("{index:06}"),
                });
            }
        }
        if record.get("prototypeStartingPoint").is_some() {
            node_starts.push(Start {
                node: id.clone(),
                name: record
                    .get("prototypeStartingPoint")
                    .map(|point| text(point, "name"))
                    .unwrap_or_default(),
                description: record
                    .get("prototypeStartingPoint")
                    .map(|point| text(point, "description"))
                    .unwrap_or_default(),
                order: record
                    .get("prototypeStartingPoint")
                    .and_then(|point| point.get("position"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            });
        }
    }
    let mut starts = if page_starts.is_empty() {
        node_starts.sort_by(|a, b| a.order.cmp(&b.order).then(a.node.cmp(&b.node)));
        node_starts
    } else {
        page_starts
    };
    let mut flows = Vec::new();
    let mut seen = BTreeMap::<String, ()>::new();
    let mut sequence = 1u32;
    starts.retain(|start| {
        if !is_flow_frame(doc, &start.node) {
            if !start.name.trim().is_empty() {
                notes.push(format!(
                    "FIG prototype start \"{}\" on {} is not a frame and was not restored",
                    start.name.trim(),
                    start.node
                ));
            }
            return false;
        }
        if seen.insert(start.node.clone(), ()).is_some() {
            notes.push(format!(
                "FIG prototype start on {} is duplicated and was kept once",
                start.node
            ));
            return false;
        }
        true
    });
    for start in &starts {
        let mut name = start.name.trim().to_string();
        if name.is_empty() {
            name = format!("Flow {sequence}");
        }
        sequence += 1;
        if name.chars().count() > 200 {
            notes.push(format!(
                "FIG prototype start on {} has a name longer than 200 characters and was not restored",
                start.node
            ));
            continue;
        }
        let desc = start.description.trim();
        let description = (!desc.is_empty()
            && desc.len() <= 2000
            && !desc
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r')))
        .then(|| desc.to_string());
        flows.push(Flow {
            id: format!("fig-flow-{}", start.node),
            name,
            start_node: start.node.clone(),
            description,
        });
    }

    let catalog = VariableCatalog::build(doc, records, &alias);
    let parents = build_parent_map(doc, records, &alias);
    let mut interactions: BTreeMap<String, Vec<Interaction>> = BTreeMap::new();
    let mut receipts: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for (id, record) in records {
        let Some(list) = record
            .get("prototypeInteractions")
            .and_then(Value::as_array)
        else {
            continue;
        };
        if !doc.nodes.contains_key(id) {
            continue;
        }
        let ctx = MapContext {
            doc,
            records,
            catalog: &catalog,
            parents: &parents,
            resolve: &resolve,
        };
        for interaction in list {
            if interaction.get("isDeleted").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            let trigger_name = interaction
                .get("event")
                .and_then(|event| event.get("interactionType"))
                .and_then(Value::as_str)
                .unwrap_or("ON_CLICK");
            let actions = interaction.get("actions").and_then(Value::as_array);
            let Some(actions) = actions.filter(|actions| !actions.is_empty()) else {
                continue;
            };
            match playable_interaction(Some(id.as_str()), interaction, trigger_name, actions, &ctx) {
                Ok(event) => interactions.entry(id.clone()).or_default().push(event),
                Err(reason) => {
                    remember_note(
                        &mut notes,
                        format!(
                            "FIG prototype interaction {trigger_name} on {id} was retained as prototypeFlow receipt ({reason})"
                        ),
                    );
                    let stored = receipts.entry(id.clone()).or_default();
                    for action in actions {
                        stored.push(receipt_action(trigger_name, action));
                    }
                }
            }
        }
    }
    let mut start_node = None;
    if flows.is_empty() {
        for record in records.values() {
            if let Some(id) = record.get("prototypeStartNodeID").and_then(&resolve)
                && is_flow_frame(doc, &id)
            {
                start_node = Some(id);
                break;
            }
        }
    }
    for (id, record) in records {
        if record.get("overlayPositionType").is_none()
            && record.get("overlayBackgroundInteraction").is_none()
            && record.get("overlayBackgroundAppearance").is_none()
        {
            continue;
        }
        if let Some(node) = doc.nodes.get_mut(id).filter(|n| n.kind == "frame") {
            let fields = fig_overlay_frame_fields(record);
            if !fields.is_empty() {
                node.bindings.insert(
                    FIG_OVERLAY_FRAME_SETTINGS.into(),
                    Value::Object(fields).to_string(),
                );
            }
        }
    }
    for (id, entries) in &receipts {
        if let Some(node) = doc.nodes.get_mut(id) {
            node.bindings.insert(
                "prototypeFlow".into(),
                serde_json::to_string(entries).unwrap_or_else(|_| "[]".into()),
            );
        }
    }
    let display_p3 = doc
        .color_management
        .is_some_and(|cm| cm.document_space == crate::color::ColorSpace::DisplayP3);
    let mut stored_canvas_devices = serde_json::Map::new();
    let mut stored_canvas_backgrounds = serde_json::Map::new();
    for (id, record) in records {
        if record.get("type").and_then(Value::as_str) != Some("CANVAS") {
            continue;
        }
        if let Some(raw_bg) = record.get("prototypeBackgroundColor")
            && let Some(bg_str) = read_canvas_prototype_background_color(raw_bg, display_p3)
        {
            stored_canvas_backgrounds.insert(id.clone(), Value::String(bg_str));
        }
        let Some(raw_device) = record.get("prototypeDevice") else {
            continue;
        };
        let Some(device) = read_canvas_prototype_device(raw_device) else {
            continue;
        };
        stored_canvas_devices.insert(id.clone(), device.clone());
        let preset = device_preset_from_figma(&device);
        let is_landscape = device.get("rotation").and_then(Value::as_str) == Some("CCW_90");
        if (preset.is_some() || is_landscape)
            && let Some(page) = doc.pages.iter().find(|page| page.id == *id)
        {
            let mut stack = page.children.clone();
            let mut visited = std::collections::HashSet::new();
            while let Some(frame_id) = stack.pop() {
                if !visited.insert(frame_id.clone()) {
                    continue;
                }
                if let Some(node) = doc.nodes.get_mut(&frame_id) {
                    if node.kind == "section" && node.instance_origin.is_none() {
                        stack.extend(node.children.iter().cloned());
                    } else if node.kind == "frame" && node.instance_origin.is_none() {
                        if let Some(preset) = preset {
                            node.bindings
                                .entry("prototypeDevicePreset".into())
                                .or_insert_with(|| preset.to_string());
                        }
                        if is_landscape {
                            node.bindings
                                .entry("prototypeDeviceOrientation".into())
                                .or_insert_with(|| "landscape".to_string());
                        }
                    }
                }
            }
        }
    }
    if !stored_canvas_devices.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .insert(
                "figCanvasPrototypeDevices".into(),
                Value::Object(stored_canvas_devices),
            );
    }
    if !stored_canvas_backgrounds.is_empty() {
        doc.design_system
            .get_or_insert_with(Default::default)
            .sketch_containers
            .insert(
                "figCanvasPrototypeBackgrounds".into(),
                Value::Object(stored_canvas_backgrounds),
            );
    }

    if !interactions.is_empty() || !flows.is_empty() || start_node.is_some() {
        let proto = Prototype {
            start_node,
            interactions,
            flows: (!flows.is_empty()).then_some(flows),
        };
        let schema_floor = prototype_schema_floor(&proto);
        doc.prototype = Some(proto);
        return FigPrototypeInstall {
            schema_floor,
            notes,
        };
    }
    FigPrototypeInstall {
        schema_floor: 1,
        notes,
    }
}

/// Convert raw FIG instance `prototypeInteractions` overrides into playable
/// interactions after component imports have materialized instance nodes.
pub(crate) fn install_fig_prototype_overrides(
    doc: &mut Document,
    records: &BTreeMap<String, Value>,
) -> Vec<String> {
    let has_overrides = doc.nodes.values().any(|node| {
        node.instance.as_ref().is_some_and(|instance| {
            instance
                .overrides
                .values()
                .any(|fields| fields.get("prototypeInteractions").is_some())
        })
    });
    if !has_overrides {
        return Vec::new();
    }
    let mut notes = Vec::new();
    let mut alias = BTreeMap::new();
    for (id, record) in records {
        alias.insert(id.clone(), id.clone());
        if let Some(key) = guid_text(record.get("guid").unwrap_or(&Value::Null)) {
            alias.insert(key, id.clone());
        }
    }
    let resolve = |value: &Value| -> Option<String> { resolve_node(doc, &alias, value) };
    let catalog = VariableCatalog::build(doc, records, &alias);
    let parents = build_parent_map(doc, records, &alias);
    let ctx = MapContext {
        doc,
        records,
        catalog: &catalog,
        parents: &parents,
        resolve: &resolve,
    };
    let mut conversions: Vec<(String, String, Result<Vec<Interaction>, &'static str>)> = Vec::new();
    for (node_id, node) in doc.nodes.iter() {
        let Some(instance) = &node.instance else {
            continue;
        };
        for (path, fields) in &instance.overrides {
            let Some(raw) = fields
                .get("prototypeInteractions")
                .and_then(Value::as_array)
            else {
                continue;
            };
            let source_node_id = resolve_override_source_node(doc, node_id, instance, path);
            let mut converted = Vec::new();
            let mut failure = None;
            for item in raw {
                if item.get("isDeleted").and_then(Value::as_bool) == Some(true) {
                    continue;
                }
                let event = item.get("event").unwrap_or(&Value::Null);
                let trigger_name = event
                    .get("interactionType")
                    .and_then(Value::as_str)
                    .unwrap_or("ON_CLICK");
                let actions = item
                    .get("actions")
                    .and_then(Value::as_array)
                    .filter(|actions| !actions.is_empty());
                let Some(actions) = actions else {
                    continue;
                };
                match playable_interaction(
                    source_node_id.as_deref(),
                    item,
                    trigger_name,
                    actions,
                    &ctx,
                ) {
                    Ok(interaction) => converted.push(interaction),
                    Err(reason) => {
                        failure = Some(reason);
                        break;
                    }
                }
            }
            conversions.push((
                node_id.clone(),
                path.clone(),
                match failure {
                    Some(reason) => Err(reason),
                    None => Ok(converted),
                },
            ));
        }
    }
    drop(ctx);
    for (node_id, path, result) in conversions {
        match result {
            Ok(interactions) => {
                if let Some(fields) = doc
                    .nodes
                    .get_mut(&node_id)
                    .and_then(|node| node.instance.as_mut())
                    .and_then(|instance| instance.overrides.get_mut(&path))
                    && let Ok(value) = serde_json::to_value(interactions)
                {
                    fields.insert("prototypeInteractions".into(), value);
                }
            }
            Err(reason) => remember_note(
                &mut notes,
                format!(
                    "FIG instance override prototypeInteractions on {node_id} was retained as raw data ({reason})"
                ),
            ),
        }
    }
    notes
}

pub(crate) fn prototype_schema_floor(proto: &Prototype) -> u32 {
    if proto.interactions.is_empty()
        && proto.flows.as_ref().is_none_or(Vec::is_empty)
        && proto.start_node.is_none()
    {
        return 1;
    }
    let mut floor = 4u32;
    if proto.flows.as_ref().is_some_and(|f| !f.is_empty()) {
        floor = floor.max(35);
    }
    for events in proto.interactions.values() {
        for event in events {
            if crate::prototype::extended_trigger(&event.trigger)
                || event.key.is_some()
                || event.end_actions.is_some()
            {
                floor = floor.max(37);
            }
            if matches!(event.trigger.as_str(), "on-media-hit" | "on-media-end") {
                floor = floor.max(38);
            }
            let mut stack: Vec<&Action> = event
                .actions
                .iter()
                .chain(event.end_actions.iter().flatten())
                .collect();
            while let Some(action) = stack.pop() {
                if let Some(branch) = &action.then_actions {
                    stack.extend(branch);
                }
                for branch in &action.else_if_branches {
                    stack.extend(&branch.actions);
                }
                if let Some(branch) = &action.else_actions {
                    stack.extend(branch);
                }
                if matches!(
                    action.kind.as_str(),
                    "media"
                        | "set-visibility"
                        | "swap-with"
                        | "play-animation"
                        | "pause-animation"
                        | "stop-animation"
                ) {
                    floor = floor.max(38);
                }
                if action.kind == "if"
                    || action.expression.is_some()
                    || action.then_actions.is_some()
                    || action.else_actions.is_some()
                    || !action.else_if_branches.is_empty()
                    || action.link_param.is_some()
                {
                    floor = floor.max(15);
                }
                if action.transition_style.is_some() {
                    floor = floor.max(20);
                }
                if action.easing_curve.is_some()
                    || action.spring_preset.is_some()
                    || action.spring_params.is_some()
                    || action.overlay_position.is_some()
                    || action.has_schema_extras()
                {
                    floor = floor.max(12);
                }
                // Overlay backdrop settings (dim color, opacity, click-outside
                // dismissal) are validated as schema-39 payloads.
                if action.overlay_position.as_ref().is_some_and(|p| {
                    p.background_color.is_some()
                        || p.background_opacity.is_some()
                        || p.close_on_outside_click.is_some()
                }) {
                    floor = floor.max(39);
                }
            }
        }
    }
    floor
}

struct Start {
    node: String,
    name: String,
    description: String,
    order: String,
}

struct MapContext<'a> {
    doc: &'a Document,
    records: &'a BTreeMap<String, Value>,
    catalog: &'a VariableCatalog,
    parents: &'a BTreeMap<String, String>,
    resolve: &'a dyn Fn(&Value) -> Option<String>,
}

struct VariableInfo {
    kind: String,
    collection: String,
}

#[derive(Default)]
struct VariableCatalog {
    variables: BTreeMap<String, VariableInfo>,
    key_to_var: BTreeMap<String, String>,
    set_to_collection: BTreeMap<String, String>,
    collection_modes: BTreeMap<String, Vec<String>>,
    mode_guid_to_name: BTreeMap<String, String>,
}

impl VariableCatalog {
    fn build(
        doc: &Document,
        records: &BTreeMap<String, Value>,
        alias: &BTreeMap<String, String>,
    ) -> Self {
        let mut out = Self::default();
        if let Some(system) = &doc.design_system {
            for (col_id, col) in &system.collections {
                out.set_to_collection.insert(col_id.clone(), col_id.clone());
                out.collection_modes
                    .insert(col_id.clone(), col.modes.clone());
            }
            for (var_id, var) in &system.variables {
                out.variables.insert(
                    var_id.clone(),
                    VariableInfo {
                        kind: var.kind.clone(),
                        collection: var.collection.clone(),
                    },
                );
            }
        }
        for (id, record) in records {
            if record.get("type").and_then(Value::as_str) != Some("VARIABLE_SET") {
                continue;
            }
            let collection_id = record
                .get("key")
                .and_then(Value::as_str)
                .filter(|k| !k.is_empty())
                .unwrap_or(id)
                .to_string();
            let mut modes = Vec::new();
            if let Some(list) = record.get("variableSetModes").and_then(Value::as_array) {
                for mode in list {
                    let name = mode
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|n| !n.is_empty())
                        .unwrap_or("Mode")
                        .to_string();
                    if let Some(mode_guid) = mode.get("id").and_then(guid_text) {
                        out.mode_guid_to_name.insert(mode_guid, name.clone());
                    }
                    if !modes.contains(&name) {
                        modes.push(name);
                    }
                }
            }
            if modes.is_empty() {
                modes.push("Default".into());
            }
            if modes.len() > MAX_DOCUMENT_VARIABLE_MODES {
                modes.truncate(MAX_DOCUMENT_VARIABLE_MODES);
            }
            out.set_to_collection
                .insert(id.clone(), collection_id.clone());
            if let Some(guid) = record.get("guid").and_then(guid_text) {
                out.set_to_collection.insert(guid, collection_id.clone());
            }
            if let Some(key) = record
                .get("key")
                .and_then(Value::as_str)
                .filter(|k| !k.is_empty())
            {
                out.set_to_collection
                    .insert(key.to_string(), collection_id.clone());
            }
            out.collection_modes.insert(collection_id, modes);
        }
        for (id, record) in records {
            if record.get("type").and_then(Value::as_str) != Some("VARIABLE") {
                continue;
            }
            let referenced = record
                .get("variableSetID")
                .and_then(|v| v.get("assetRef"))
                .and_then(|v| v.get("key"))
                .and_then(Value::as_str)
                .filter(|k| !k.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    record
                        .get("variableSetID")
                        .and_then(guid_text)
                        .filter(|g| g != "fig-0-0")
                });
            let collection = referenced
                .as_ref()
                .and_then(|r| out.set_to_collection.get(r).cloned())
                .or(referenced)
                .unwrap_or_else(|| id.clone());
            out.collection_modes
                .entry(collection.clone())
                .or_insert_with(|| vec!["Default".into()]);
            let kind = match record
                .get("variableResolvedType")
                .and_then(Value::as_str)
                .unwrap_or("")
            {
                "COLOR" => "color",
                "FLOAT" | "NUMBER" => "number",
                "BOOLEAN" => "boolean",
                "STRING" => "string",
                "TIMING" => "timing",
                "EASING" => "easing",
                _ => "string",
            };
            if let Some(key) = record
                .get("key")
                .and_then(Value::as_str)
                .filter(|k| !k.is_empty())
            {
                out.key_to_var.insert(key.to_string(), id.clone());
            }
            if let Some(guid) = record.get("guid").and_then(guid_text) {
                let mapped = alias.get(&guid).cloned().unwrap_or(id.clone());
                out.key_to_var.insert(guid, mapped);
            }
            out.variables.insert(
                id.clone(),
                VariableInfo {
                    kind: kind.into(),
                    collection,
                },
            );
        }
        out
    }

    fn resolve_variable(&self, mut value: &Value) -> Option<(String, &VariableInfo)> {
        loop {
            if let Some(s) = value.as_str() {
                if let Some(info) = self.variables.get(s) {
                    return Some((s.to_string(), info));
                }
                if let Some(mapped) = self.key_to_var.get(s)
                    && let Some(info) = self.variables.get(mapped)
                {
                    return Some((mapped.clone(), info));
                }
            }
            if let Some(key) = value
                .get("assetRef")
                .and_then(|a| a.get("key"))
                .and_then(Value::as_str)
                .filter(|k| !k.is_empty())
                && let Some(mapped) = self.key_to_var.get(key)
                && let Some(info) = self.variables.get(mapped)
            {
                return Some((mapped.clone(), info));
            }
            if let Some(guid) = guid_text(value) {
                if let Some(info) = self.variables.get(&guid) {
                    return Some((guid, info));
                }
                if let Some(mapped) = self.key_to_var.get(&guid)
                    && let Some(info) = self.variables.get(mapped)
                {
                    return Some((mapped.clone(), info));
                }
            }
            value = value.get("id")?;
        }
    }

    fn resolve_collection(&self, set_val: Option<&Value>, set_key: Option<&str>) -> Option<String> {
        if let Some(key) = set_key.filter(|k| !k.is_empty()) {
            if let Some(col) = self.set_to_collection.get(key) {
                return Some(col.clone());
            }
            if self.collection_modes.contains_key(key) {
                return Some(key.to_string());
            }
        }
        let val = set_val?;
        if let Some(s) = val.as_str().filter(|s| !s.is_empty()) {
            if let Some(col) = self.set_to_collection.get(s) {
                return Some(col.clone());
            }
            if self.collection_modes.contains_key(s) {
                return Some(s.to_string());
            }
        }
        if let Some(key) = val
            .get("assetRef")
            .and_then(|a| a.get("key"))
            .and_then(Value::as_str)
            .filter(|k| !k.is_empty())
            && let Some(col) = self.set_to_collection.get(key)
        {
            return Some(col.clone());
        }
        if let Some(guid) = guid_text(val) {
            if let Some(col) = self.set_to_collection.get(&guid) {
                return Some(col.clone());
            }
            if self.collection_modes.contains_key(&guid) {
                return Some(guid);
            }
        }
        None
    }

    fn resolve_mode(&self, collection_id: &str, mode_val: &Value) -> Option<String> {
        let modes = self.collection_modes.get(collection_id)?;
        if let Some(s) = mode_val.as_str().filter(|s| !s.is_empty()) {
            if modes.iter().any(|m| m == s) {
                return Some(s.to_string());
            }
            if let Some(named) = self.mode_guid_to_name.get(s)
                && modes.iter().any(|m| m == named)
            {
                return Some(named.clone());
            }
        }
        let guid = guid_text(mode_val)?;
        let named = self.mode_guid_to_name.get(&guid)?;
        modes.iter().any(|m| m == named).then(|| named.clone())
    }
}

fn build_parent_map(
    doc: &Document,
    records: &BTreeMap<String, Value>,
    alias: &BTreeMap<String, String>,
) -> BTreeMap<String, String> {
    let mut parents = BTreeMap::new();
    for (id, node) in &doc.nodes {
        for child in &node.children {
            parents.insert(child.clone(), id.clone());
        }
    }
    for (id, record) in records {
        if parents.contains_key(id) {
            continue;
        }
        if let Some(parent_guid) = record
            .get("parentIndex")
            .and_then(|p| p.get("guid"))
            .and_then(guid_text)
        {
            let parent_id = alias.get(&parent_guid).cloned().unwrap_or(parent_guid);
            if doc.nodes.contains_key(&parent_id) || records.contains_key(&parent_id) {
                parents.insert(id.clone(), parent_id);
            }
        }
    }
    parents
}

fn is_component_node(doc: &Document, records: &BTreeMap<String, Value>, id: &str) -> bool {
    doc.nodes.contains_key(id)
        && (doc.nodes.get(id).is_some_and(|n| n.component.is_some())
            || records
                .get(id)
                .and_then(|r| r.get("type"))
                .and_then(Value::as_str)
                == Some("SYMBOL"))
}

fn find_member_in_scope<'a>(
    doc: &'a Document,
    root_id: &str,
    key: &str,
) -> Option<&'a crate::scene::Node> {
    let root = doc.nodes.get(root_id)?;
    let mut stack: Vec<&str> = root.children.iter().map(String::as_str).collect();
    let mut visited = std::collections::HashSet::new();
    while let Some(cid) = stack.pop() {
        if !visited.insert(cid) {
            continue;
        }
        let Some(child) = doc.nodes.get(cid) else {
            continue;
        };
        if child.component_key.as_deref() == Some(key) || child.id == key {
            return Some(child);
        }
        if child.instance.is_none() {
            stack.extend(child.children.iter().map(String::as_str));
        }
    }
    None
}

fn find_materialized_override_target(
    doc: &Document,
    instance_node_id: &str,
    path: &str,
) -> Option<String> {
    let root = doc.nodes.get(instance_node_id)?;
    let mut stack: Vec<&str> = root.children.iter().map(String::as_str).collect();
    let mut visited = std::collections::HashSet::new();
    while let Some(cid) = stack.pop() {
        if !visited.insert(cid) {
            continue;
        }
        let Some(child) = doc.nodes.get(cid) else {
            continue;
        };
        if child
            .instance_origin
            .as_deref()
            .is_some_and(|origin| origin.owner == instance_node_id && origin.key == path)
        {
            return Some(child.id.clone());
        }
        stack.extend(child.children.iter().map(String::as_str));
    }
    let mut cur_id = instance_node_id;
    let mut resolved = None;
    for seg in path.split('/') {
        let member = find_member_in_scope(doc, cur_id, seg)?;
        cur_id = member.id.as_str();
        resolved = Some(member.id.clone());
    }
    resolved
}

fn resolve_override_source_node(
    doc: &Document,
    instance_node_id: &str,
    instance: &crate::components::Instance,
    path: &str,
) -> Option<String> {
    let swap_at = |target_path: &str| {
        instance
            .overrides
            .get(target_path)
            .and_then(|fields| fields.get("swapComponent"))
            .and_then(Value::as_str)
            .filter(|id| doc.nodes.contains_key(*id))
    };
    if path == "$root" {
        return Some(
            swap_at("$root")
                .map(str::to_string)
                .unwrap_or_else(|| instance_node_id.to_string()),
        );
    }
    if let Some(swapped) = swap_at(path) {
        return Some(swapped.to_string());
    }
    if let Some(materialized) = find_materialized_override_target(doc, instance_node_id, path) {
        return Some(materialized);
    }
    let segments: Vec<&str> = path.split('/').collect();
    let mut cur_comp = swap_at("$root").unwrap_or(instance.component_id.as_str());
    let mut resolved = None;
    for (idx, seg) in segments.iter().enumerate() {
        let Some(member) = find_member_in_scope(doc, cur_comp, seg) else {
            resolved = None;
            break;
        };
        if idx + 1 < segments.len() {
            let prefix = segments[..=idx].join("/");
            let Some(next_comp) = swap_at(&prefix)
                .or_else(|| member.instance.as_deref().map(|sub| sub.component_id.as_str()))
            else {
                resolved = None;
                break;
            };
            cur_comp = next_comp;
        } else {
            resolved = Some(
                member
                    .instance
                    .as_deref()
                    .map(|sub| sub.component_id.clone())
                    .unwrap_or_else(|| member.id.clone()),
            );
        }
    }
    resolved.or_else(|| doc.nodes.contains_key(path).then(|| path.to_string()))
}

fn owning_component_id(ctx: &MapContext<'_>, start_id: &str) -> Option<String> {
    let mut cur = Some(start_id);
    let mut guard = 0usize;
    while let Some(id) = cur {
        guard += 1;
        if guard > 64 {
            return None;
        }
        if is_component_node(ctx.doc, ctx.records, id) {
            return Some(id.to_string());
        }
        if let Some(comp_id) = ctx
            .doc
            .nodes
            .get(id)
            .and_then(|node| node.instance.as_deref())
            .map(|inst| inst.component_id.as_str())
            .filter(|comp_id| is_component_node(ctx.doc, ctx.records, comp_id))
        {
            return Some(comp_id.to_string());
        }
        cur = ctx.parents.get(id).map(String::as_str);
    }
    None
}

fn remember_note(notes: &mut Vec<String>, message: String) {
    if notes.len() < 32 && !notes.contains(&message) {
        notes.push(message);
    }
}

fn resolve_node(doc: &Document, alias: &BTreeMap<String, String>, value: &Value) -> Option<String> {
    if let Some(s) = value.as_str() {
        if let Some(id) = alias.get(s) {
            return Some(id.clone());
        }
        if doc.nodes.contains_key(s) {
            return Some(s.to_string());
        }
    }
    let key = guid_text(value)?;
    if let Some(id) = alias.get(&key) {
        return Some(id.clone());
    }
    // Native import uses the FIG guid as the document id.
    doc.nodes.contains_key(&key).then_some(key)
}

fn is_flow_frame(doc: &Document, id: &str) -> bool {
    doc.nodes
        .get(id)
        .is_some_and(|node| node.kind == "frame" && node.instance_origin.is_none())
}

fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn guid_text(value: &Value) -> Option<String> {
    let value = value.get("guid").unwrap_or(value);
    let session = value.get("sessionID").and_then(Value::as_f64)?;
    let local = value.get("localID").and_then(Value::as_f64)?;
    if !session.is_finite() || !local.is_finite() {
        return None;
    }
    Some(format!("fig-{session:.0}-{local:.0}"))
}

fn playable_interaction(
    source_node_id: Option<&str>,
    interaction: &Value,
    trigger_name: &str,
    actions: &[Value],
    ctx: &MapContext<'_>,
) -> Result<Interaction, &'static str> {
    let event = interaction.get("event").unwrap_or(&Value::Null);
    let maintained = event.get("interactionMaintained").and_then(Value::as_bool) == Some(true);
    let trigger = classify_trigger(trigger_name, maintained).ok_or("unsupported trigger")?;
    let mut action_nodes = 0usize;
    let mapped = playable_action_list(actions, ctx, 0, &mut action_nodes)?;
    if mapped.is_empty() {
        return Err("empty action list");
    }
    let key = if trigger == "key" {
        Some(prototype_key(event).ok_or("unsupported key trigger")?)
    } else {
        None
    };
    let delay_ms = if matches!(trigger, "after-delay" | "hover" | "leave") {
        match delay_ms(event) {
            Some(delay) => delay,
            None if event.get("transitionTimeout").is_none()
                && event.get("interactionDuration").is_none() =>
            {
                0
            }
            None => return Err("invalid after-delay timeout"),
        }
    } else if trigger == "on-media-hit" {
        match media_hit_time_ms(event) {
            Some(hit_ms) => hit_ms,
            None => return Err("invalid mediaHitTime"),
        }
    } else {
        0
    };
    let end_actions = if maintained && matches!(trigger, "while-hovering" | "while-pressing") {
        if mapped.iter().any(|action| action.kind == "overlay") {
            Some(vec![Action {
                kind: "close-overlay".into(),
                ..Action::default()
            }])
        } else if mapped.iter().any(|action| action.kind == "navigate") {
            Some(vec![Action {
                kind: "back".into(),
                ..Action::default()
            }])
        } else if let Some(change) = mapped.iter().find(|action| action.kind == "change-to")
            && let Some(source_id) = source_node_id
            && let Some(origin_variant) = owning_component_id(ctx, source_id)
            && change.target.as_deref() != Some(origin_variant.as_str())
        {
            Some(vec![Action {
                kind: "change-to".into(),
                target: Some(origin_variant),
                transition_style: change.transition_style.clone(),
                duration_ms: change.duration_ms,
                easing_curve: change.easing_curve.clone(),
                transition_should_smart_animate: change.transition_should_smart_animate,
                ..Action::default()
            }])
        } else {
            None
        }
    } else {
        None
    };
    Ok(Interaction {
        trigger: trigger.into(),
        actions: mapped,
        delay_ms,
        condition: None,
        key,
        end_actions,
    })
}

fn classify_trigger(trigger: &str, maintained: bool) -> Option<&'static str> {
    Some(match trigger {
        "ON_CLICK" => "click",
        "MOUSE_ENTER" | "MOUSE_IN" if maintained => "while-hovering",
        "MOUSE_ENTER" | "MOUSE_IN" => "hover",
        "MOUSE_LEAVE" | "MOUSE_OUT" => "leave",
        "MOUSE_DOWN" if maintained => "while-pressing",
        "MOUSE_DOWN" => "mouse-down",
        "MOUSE_UP" => "mouse-up",
        "TOUCH_DOWN" => "touch-down",
        "TOUCH_UP" => "touch-up",
        "DRAG" | "ON_DRAG" => "drag",
        "ON_HOVER" => "while-hovering",
        "ON_PRESS" => "while-pressing",
        "ON_KEY_DOWN" => "key",
        "AFTER_TIMEOUT" => "after-delay",
        "ON_MEDIA_HIT" => "on-media-hit",
        "ON_MEDIA_END" => "on-media-end",
        _ => return None,
    })
}

fn playable_action_list(
    actions: &[Value],
    ctx: &MapContext<'_>,
    depth: usize,
    action_nodes: &mut usize,
) -> Result<Vec<Action>, &'static str> {
    if actions.len() > 32 || depth > 16 {
        return Err("action list exceeds depth or count budget");
    }
    let mut out = Vec::with_capacity(actions.len());
    for raw in actions {
        *action_nodes += 1;
        if *action_nodes > 256 {
            return Err("action tree exceeds node budget");
        }
        out.push(playable_action(raw, ctx, depth, action_nodes)?);
    }
    Ok(out)
}

fn playable_action(
    action: &Value,
    ctx: &MapContext<'_>,
    depth: usize,
    action_nodes: &mut usize,
) -> Result<Action, &'static str> {
    let connection = action
        .get("connectionType")
        .or_else(|| action.get("connection"))
        .and_then(Value::as_str)
        .unwrap_or("INTERNAL_NODE");
    match connection {
        "BACK" => {
            return styled(
                Action {
                    kind: "back".into(),
                    ..Action::default()
                },
                action,
                ctx,
            );
        }
        "CLOSE" => {
            return Ok(Action {
                kind: "close-overlay".into(),
                ..Action::default()
            });
        }
        "URL" | "OPEN_URL" | "OPEN_LINK" => {
            let link_param = if let Some(raw_param) = action
                .get("linkParam")
                .filter(|v| !v.is_null())
            {
                let (expr, expr_kind) = map_variable_expr(raw_param, ctx, 0, action_nodes)?;
                if expr_kind != "string" {
                    return Err("linkParam expression must evaluate to string");
                }
                if let crate::prototype_logic::Expr::Literal { value } = &expr
                    && !value
                        .as_str()
                        .is_some_and(crate::prototype::valid_prototype_link_url)
                {
                    return Err("unsafe or unsupported URL scheme");
                }
                Some(expr)
            } else {
                None
            };
            let safe_url = match action
                .get("connectionURL")
                .or_else(|| action.get("url"))
                .or_else(|| action.get("destinationUrl"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                Some(raw_url) => Some(
                    crate::prototype::normalize_safe_prototype_url(raw_url)
                        .ok_or("unsafe or unsupported URL scheme")?,
                ),
                None => None,
            };
            if safe_url.is_none() && link_param.is_none() {
                return Err("missing connectionURL");
            }
            let open_in_new_tab = action
                .get("openUrlInNewTab")
                .or_else(|| action.get("openInNewTab"))
                .and_then(Value::as_bool);
            return Ok(Action {
                kind: "open-link".into(),
                url: safe_url,
                link_param,
                open_in_new_tab,
                ..Action::default()
            });
        }
        "SET_VARIABLE" => return playable_set_variable(action, ctx, action_nodes),
        "SET_VARIABLE_MODE" => return playable_set_variable_mode(action, ctx),
        "CONDITIONAL" => return playable_conditional(action, ctx, depth, action_nodes),
        "UPDATE_MEDIA_RUNTIME" => return playable_media_runtime(action, ctx),
        "OBJECT_ANIMATION" | "UPDATE_ANIMATION_TIMELINE_STATE" => {
            return playable_animation_bridge(action, ctx);
        }
        "INTERNAL_NODE" | "NONE" => {}
        _ => return Err("unsupported connectionType"),
    }
    let navigation = action
        .get("navigationType")
        .or_else(|| action.get("navigation"))
        .and_then(Value::as_str)
        .unwrap_or("NAVIGATE");
    let kind = match navigation {
        "NAVIGATE" => "navigate",
        "OVERLAY" => "overlay",
        "SWAP" | "SWAP_OVERLAY" => "swap-overlay",
        "SWAP_WITH" | "SWAP_SCREEN" | "REPLACE" => "swap-with",
        "SWAP_STATE" | "CHANGE_TO" => "change-to",
        "SCROLL_TO" => "scroll-to",
        _ => return Err("unsupported navigationType"),
    };
    let destination = action
        .get("transitionNodeID")
        .or_else(|| action.get("destinationId"))
        .or_else(|| action.get("destinationID"))
        .or_else(|| action.get("targetNodeId"))
        .ok_or("missing destination node")?;
    let target = (ctx.resolve)(destination).ok_or("unresolved destination node")?;
    if kind == "change-to" && !is_component_node(ctx.doc, ctx.records, &target) {
        return Err("change-to target is not a component variant");
    }
    let mut mapped = styled(
        Action {
            kind: kind.into(),
            target: Some(target),
            ..Action::default()
        },
        action,
        ctx,
    )?;
    if let Some(raw_offset) = action
        .get("extraScrollOffset")
        .filter(|value| !value.is_null())
    {
        if kind != "scroll-to" {
            return Err("extraScrollOffset requires SCROLL_TO");
        }
        let x = raw_offset.get("x").and_then(Value::as_f64);
        let y = raw_offset.get("y").and_then(Value::as_f64);
        let (Some(x), Some(y)) = (x, y) else {
            return Err("invalid extraScrollOffset");
        };
        if !x.is_finite() || !y.is_finite() || x.abs() > 1e7 || y.abs() > 1e7 {
            return Err("invalid extraScrollOffset");
        }
        mapped.scroll_offset = Some(crate::prototype::ScrollOffset { x, y });
    }
    if matches!(kind, "overlay" | "swap-overlay")
        && let Some(position) = action.get("overlayRelativePosition")
    {
        let x = position
            .get("x")
            .and_then(Value::as_f64)
            .ok_or("invalid overlay x")?;
        let y = position
            .get("y")
            .and_then(Value::as_f64)
            .ok_or("invalid overlay y")?;
        if !x.is_finite() || !y.is_finite() || x.abs() > 1e7 || y.abs() > 1e7 {
            return Err("overlay offset out of bounds");
        }
        let mut pos = OverlayPosition {
            origin: "manual".into(),
            x: Some(x),
            y: Some(y),
            padding: 0.,
            background: true,
            background_color: None,
            background_opacity: None,
            close_on_outside_click: None,
        };
        if kind == "overlay"
            && let Some(target_id) = mapped.target.as_deref()
            && let Some(target_rec) = ctx.records.get(target_id)
        {
            let fields = fig_overlay_frame_fields(target_rec);
            apply_overlay_frame_backdrop(&fields, &mut pos);
        }
        mapped.overlay_position = Some(pos);
    } else if kind == "overlay"
        && let Some(target_id) = mapped.target.as_deref()
        && let Some(target_rec) = ctx.records.get(target_id)
    {
        let fields = fig_overlay_frame_fields(target_rec);
        if !fields.is_empty() {
            let origin = match fields.get("overlayPositionType").and_then(Value::as_str) {
                Some("TOP_LEFT") => "top-left",
                Some("TOP_CENTER") => "top-center",
                Some("TOP_RIGHT") => "top-right",
                Some("BOTTOM_LEFT") => "bottom-left",
                Some("BOTTOM_CENTER") => "bottom-center",
                Some("BOTTOM_RIGHT") => "bottom-right",
                _ => "center",
            };
            let mut pos = OverlayPosition {
                origin: origin.into(),
                x: None,
                y: None,
                padding: 0.,
                background: true,
                background_color: None,
                background_opacity: None,
                close_on_outside_click: None,
            };
            apply_overlay_frame_backdrop(&fields, &mut pos);
            mapped.overlay_position = Some(pos);
        }
    }
    Ok(mapped)
}

fn playable_set_variable(
    action: &Value,
    ctx: &MapContext<'_>,
    action_nodes: &mut usize,
) -> Result<Action, &'static str> {
    let target_ref = action
        .get("targetVariable")
        .or_else(|| action.get("targetVariableID"))
        .or_else(|| action.get("variableId"))
        .or_else(|| action.get("target"))
        .ok_or("missing targetVariable")?;
    let (var_id, var_info) = ctx
        .catalog
        .resolve_variable(target_ref)
        .ok_or("unresolved targetVariable")?;
    let mode_id = if let Some(raw_mode) = action
        .get("targetVariableModeID")
        .or_else(|| action.get("targetVariableModeId"))
    {
        Some(
            ctx.catalog
                .resolve_mode(&var_info.collection, raw_mode)
                .ok_or("unresolved variable mode")?,
        )
    } else {
        None
    };
    let data = action
        .get("targetVariableData")
        .or_else(|| action.get("targetVariableValue"))
        .or_else(|| action.get("value"))
        .ok_or("missing variable value")?;

    // Expression or variable alias -> prototype_logic::Expr
    if is_expr_or_alias_data(data) {
        let (expr, expr_kind) = map_variable_expr(data, ctx, 0, action_nodes)?;
        if expr_kind != var_info.kind && !(var_info.kind == "color" && expr_kind == "string") {
            return Err("variable expression type mismatch");
        }
        return Ok(Action {
            kind: "set-variable".into(),
            target: Some(var_id.clone()),
            target_variable: mode_id.is_some().then_some(var_id),
            target_variable_mode_id: mode_id,
            expression: Some(expr),
            ..Action::default()
        });
    }

    // Concrete scalar literal assignment
    let literal = extract_literal_for_kind(data, &var_info.kind, ctx.doc.color_management)
        .ok_or("invalid or mismatched variable literal")?;
    Ok(Action {
        kind: "set-variable".into(),
        target: Some(var_id.clone()),
        target_variable: mode_id.is_some().then_some(var_id),
        target_variable_mode_id: mode_id,
        value: Some(literal),
        ..Action::default()
    })
}

fn playable_set_variable_mode(
    action: &Value,
    ctx: &MapContext<'_>,
) -> Result<Action, &'static str> {
    let set_val = action
        .get("targetVariableSetID")
        .or_else(|| action.get("targetVariableSetId"))
        .or_else(|| action.get("variableCollectionId"));
    let set_key = action.get("targetVariableSetKey").and_then(Value::as_str);
    let collection_id = ctx
        .catalog
        .resolve_collection(set_val, set_key)
        .ok_or("unresolved variable collection")?;
    let mode_val = action
        .get("targetVariableModeID")
        .or_else(|| action.get("targetVariableModeId"))
        .or_else(|| action.get("variableModeId"))
        .ok_or("missing targetVariableModeID")?;
    let mode_name = ctx
        .catalog
        .resolve_mode(&collection_id, mode_val)
        .ok_or("unresolved variable collection mode")?;
    let target_node_id = if let Some(raw_target) = action
        .get("transitionNodeID")
        .or_else(|| action.get("targetNodeId"))
        .or_else(|| action.get("targetNodeID"))
        .filter(|v| !v.is_null())
    {
        let is_null_guid = raw_target
            .get("sessionID")
            .and_then(Value::as_u64)
            == Some(u32::MAX as u64)
            && raw_target.get("localID").and_then(Value::as_u64) == Some(u32::MAX as u64);
        if is_null_guid {
            None
        } else {
            Some((ctx.resolve)(raw_target).ok_or("unresolved target node")?)
        }
    } else {
        None
    };
    Ok(Action {
        kind: "set-variable".into(),
        target_variable_set_id: Some(collection_id),
        target_variable_mode_id: Some(mode_name),
        target_node_id,
        ..Action::default()
    })
}

fn playable_conditional(
    action: &Value,
    ctx: &MapContext<'_>,
    depth: usize,
    action_nodes: &mut usize,
) -> Result<Action, &'static str> {
    let blocks = action
        .get("conditionalActions")
        .or_else(|| action.get("conditionalBlocks"))
        .and_then(Value::as_array)
        .filter(|b| !b.is_empty())
        .ok_or("missing conditionalActions")?;
    if depth + 1 > 16 || blocks.len() > 33 {
        return Err("conditional branch depth exceeded");
    }
    let mut conditional_arms: Vec<(crate::prototype_logic::Expr, Vec<Action>)> = Vec::new();
    let mut else_actions: Vec<Action> = Vec::new();
    for (idx, block) in blocks.iter().enumerate() {
        let raw_actions = block
            .get("actions")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let cond_val = block.get("condition").filter(|v| !v.is_null());
        if let Some(cond_data) = cond_val {
            let (expr, expr_kind) = map_variable_expr(cond_data, ctx, 0, action_nodes)?;
            if expr_kind != "boolean" {
                return Err("conditional expression must evaluate to boolean");
            }
            let branch = playable_action_list(raw_actions, ctx, depth + 1, action_nodes)?;
            conditional_arms.push((expr, branch));
        } else {
            if idx + 1 != blocks.len() || conditional_arms.is_empty() {
                return Err("invalid unconditional else placement");
            }
            else_actions = playable_action_list(raw_actions, ctx, depth + 1, action_nodes)?;
        }
    }
    if conditional_arms.is_empty() {
        return Err("conditional requires at least one condition");
    }
    let mut iter = conditional_arms.into_iter();
    let (primary_expr, primary_actions) = iter.next().ok_or("empty conditional")?;
    let else_if_branches = iter
        .map(|(condition, actions)| crate::prototype_logic::ConditionalBranch { condition, actions })
        .collect();
    Ok(Action {
        kind: "if".into(),
        expression: Some(primary_expr),
        then_actions: Some(primary_actions),
        else_if_branches,
        else_actions: Some(else_actions),
        ..Action::default()
    })
}

fn is_expr_or_alias_data(data: &Value) -> bool {
    let dt = data.get("dataType").and_then(Value::as_str);
    if matches!(dt, Some("EXPRESSION" | "ALIAS")) {
        return true;
    }
    let inner = data.get("value").unwrap_or(data);
    inner.get("expressionValue").is_some()
        || inner.get("alias").is_some()
        || inner.get("variableAlias").is_some()
}

fn map_variable_expr(
    data: &Value,
    ctx: &MapContext<'_>,
    depth: usize,
    nodes: &mut usize,
) -> Result<(crate::prototype_logic::Expr, &'static str), &'static str> {
    use crate::prototype_logic::Expr;
    *nodes += 1;
    if depth > 16 || *nodes > 256 {
        return Err("expression exceeds depth or node budget");
    }
    let dt = data.get("dataType").and_then(Value::as_str);
    let inner = data.get("value").unwrap_or(data);

    if dt == Some("ALIAS") || inner.get("alias").is_some() || inner.get("variableAlias").is_some() {
        let alias_ref = inner
            .get("alias")
            .or_else(|| inner.get("variableAlias"))
            .unwrap_or(inner);
        let (var_id, info) = ctx
            .catalog
            .resolve_variable(alias_ref)
            .ok_or("unresolved expression variable")?;
        let kind = match info.kind.as_str() {
            "number" => "number",
            "string" => "string",
            "boolean" => "boolean",
            "color" => "color",
            _ => return Err("unsupported variable kind in expression"),
        };
        return Ok((Expr::Variable { id: var_id }, kind));
    }

    if dt == Some("EXPRESSION") || inner.get("expressionValue").is_some() {
        let expr_obj = inner.get("expressionValue").unwrap_or(inner);
        let func = expr_obj
            .get("expressionFunction")
            .and_then(Value::as_str)
            .ok_or("missing expressionFunction")?;
        let args = expr_obj
            .get("expressionArguments")
            .and_then(Value::as_array)
            .ok_or("missing expressionArguments")?;
        return match func {
            "NOT" | "NEGATE" | "STRINGIFY" => {
                if args.len() != 1 {
                    return Err("unary expression arity mismatch");
                }
                let (arg, arg_kind) = map_variable_expr(&args[0], ctx, depth + 1, nodes)?;
                if func == "STRINGIFY" {
                    if !matches!(arg_kind, "number" | "string" | "boolean" | "color") {
                        return Err("unary expression type mismatch");
                    }
                    return Ok((
                        Expr::Unary {
                            op: "stringify".into(),
                            arg: Box::new(arg),
                        },
                        "string",
                    ));
                }
                let (op, expected) = if func == "NOT" {
                    ("not", "boolean")
                } else {
                    ("negate", "number")
                };
                if arg_kind != expected {
                    return Err("unary expression type mismatch");
                }
                Ok((
                    Expr::Unary {
                        op: op.into(),
                        arg: Box::new(arg),
                    },
                    expected,
                ))
            }
            "TERNARY" => {
                if args.len() != 3 {
                    return Err("ternary expression arity mismatch");
                }
                let (cond, cond_kind) = map_variable_expr(&args[0], ctx, depth + 1, nodes)?;
                if cond_kind != "boolean" {
                    return Err("ternary condition requires boolean");
                }
                let (then_expr, then_kind) = map_variable_expr(&args[1], ctx, depth + 1, nodes)?;
                let (else_expr, else_kind) = map_variable_expr(&args[2], ctx, depth + 1, nodes)?;
                let out_kind = if then_kind == else_kind {
                    then_kind
                } else if matches!(
                    (then_kind, else_kind),
                    ("color", "string") | ("string", "color")
                ) {
                    "color"
                } else {
                    return Err("ternary branch type mismatch");
                };
                Ok((
                    Expr::Ternary {
                        cond: Box::new(cond),
                        then_expr: Box::new(then_expr),
                        else_expr: Box::new(else_expr),
                    },
                    out_kind,
                ))
            }
            "ADDITION"
            | "SUBTRACTION"
            | "MULTIPLY"
            | "DIVIDE"
            | "EQUALS"
            | "NOT_EQUAL"
            | "LESS_THAN"
            | "LESS_THAN_OR_EQUAL"
            | "GREATER_THAN"
            | "GREATER_THAN_OR_EQUAL"
            | "AND"
            | "OR" => {
                if args.len() != 2 {
                    return Err("binary expression arity mismatch");
                }
                let (left, l_kind) = map_variable_expr(&args[0], ctx, depth + 1, nodes)?;
                let (right, r_kind) = map_variable_expr(&args[1], ctx, depth + 1, nodes)?;
                let color_string_eq = matches!(func, "EQUALS" | "NOT_EQUAL")
                    && matches!((l_kind, r_kind), ("color", "string") | ("string", "color"));
                if l_kind != r_kind && !color_string_eq {
                    return Err("binary expression operand type mismatch");
                }
                let (op, out_kind) = match func {
                    "ADDITION" if l_kind == "string" => ("concat", "string"),
                    "ADDITION" if l_kind == "number" => ("add", "number"),
                    "SUBTRACTION" if l_kind == "number" => ("subtract", "number"),
                    "MULTIPLY" if l_kind == "number" => ("multiply", "number"),
                    "DIVIDE" if l_kind == "number" => ("divide", "number"),
                    "LESS_THAN" if l_kind == "number" => ("lt", "boolean"),
                    "LESS_THAN_OR_EQUAL" if l_kind == "number" => ("lte", "boolean"),
                    "GREATER_THAN" if l_kind == "number" => ("gt", "boolean"),
                    "GREATER_THAN_OR_EQUAL" if l_kind == "number" => ("gte", "boolean"),
                    "AND" if l_kind == "boolean" => ("and", "boolean"),
                    "OR" if l_kind == "boolean" => ("or", "boolean"),
                    "EQUALS" => ("eq", "boolean"),
                    "NOT_EQUAL" => ("ne", "boolean"),
                    _ => return Err("binary expression operator/type mismatch"),
                };
                Ok((
                    Expr::Binary {
                        op: op.into(),
                        left: Box::new(left),
                        right: Box::new(right),
                    },
                    out_kind,
                ))
            }
            _ => Err("unsupported expressionFunction"),
        };
    }

    if let Some(b) = inner
        .as_bool()
        .or_else(|| inner.get("boolValue").and_then(Value::as_bool))
    {
        return Ok((Expr::Literal { value: json!(b) }, "boolean"));
    }
    if let Some(n) = inner
        .as_f64()
        .or_else(|| inner.get("floatValue").and_then(Value::as_f64))
        .or_else(|| inner.get("numberValue").and_then(Value::as_f64))
    {
        if !n.is_finite() || n.abs() > 1e12 {
            return Err("expression number out of finite bounds");
        }
        return Ok((Expr::Literal { value: json!(n) }, "number"));
    }
    if let Some(s) = extract_string_value(inner) {
        if s.len() > 4096 {
            return Err("expression string exceeds 4096 bytes");
        }
        return Ok((Expr::Literal { value: json!(s) }, "string"));
    }
    if dt == Some("COLOR") || inner.get("colorValue").is_some() {
        if let Some(color_lit) = extract_literal_for_kind(data, "color", ctx.doc.color_management) {
            return Ok((Expr::Literal { value: color_lit }, "color"));
        }
    }
    Err("unsupported expression operand")
}

fn extract_string_value(inner: &Value) -> Option<String> {
    inner
        .as_str()
        .or_else(|| inner.get("textValue").and_then(Value::as_str))
        .or_else(|| {
            inner
                .get("textValue")
                .and_then(|v| v.get("characters"))
                .and_then(Value::as_str)
        })
        .or_else(|| {
            inner
                .get("textDataValue")
                .and_then(|v| v.get("characters"))
                .and_then(Value::as_str)
        })
        .or_else(|| inner.get("stringValue").and_then(Value::as_str))
        .map(str::to_string)
}

fn apply_overlay_frame_backdrop(
    fields: &serde_json::Map<String, Value>,
    pos: &mut OverlayPosition,
) {
    if let Some(close) = fields
        .get("overlayBackgroundInteraction")
        .and_then(Value::as_str)
    {
        pos.close_on_outside_click = Some(close == "CLOSE_ON_CLICK_OUTSIDE");
    }
    if let Some(app) = fields.get("overlayBackgroundAppearance") {
        match app.get("backgroundType").and_then(Value::as_str) {
            Some("NONE") => {
                pos.background = false;
                pos.background_color = None;
                pos.background_opacity = None;
            }
            Some("SOLID_COLOR") => {
                pos.background = true;
                if let Some(c) = app.get("backgroundColor") {
                    let ch = |k: &str| {
                        (c.get(k).and_then(Value::as_f64).unwrap_or(0.).clamp(0., 1.) * 255.)
                            .round() as u8
                    };
                    pos.background_color =
                        Some(format!("#{:02x}{:02x}{:02x}", ch("r"), ch("g"), ch("b")));
                    pos.background_opacity =
                        c.get("a").and_then(Value::as_f64).map(|a| a.clamp(0., 1.));
                }
            }
            _ => {}
        }
    }
}

fn variable_easing_literal(curve: &str) -> Option<String> {
    if crate::prototype::valid_variable_easing(curve) {
        return Some(curve.to_string());
    }
    let mapped = easing_curve(curve)?;
    let normalized = match mapped {
        "gentle-spring" | "custom-spring" => "spring",
        other => other,
    };
    crate::prototype::valid_variable_easing(normalized).then(|| normalized.to_string())
}

fn extract_literal_for_kind(
    data: &Value,
    kind: &str,
    color_management: Option<crate::color::ColorSettings>,
) -> Option<Value> {
    let inner = data.get("value").unwrap_or(data);
    match kind {
        "boolean" => inner
            .as_bool()
            .or_else(|| inner.get("boolValue").and_then(Value::as_bool))
            .map(Value::Bool),
        "number" => inner
            .as_f64()
            .or_else(|| inner.get("floatValue").and_then(Value::as_f64))
            .or_else(|| inner.get("numberValue").and_then(Value::as_f64))
            .filter(|n| n.is_finite() && n.abs() <= 1e12)
            .map(|n| json!(n)),
        "timing" => {
            let raw = inner
                .as_f64()
                .or_else(|| inner.get("floatValue").and_then(Value::as_f64))
                .or_else(|| inner.get("numberValue").and_then(Value::as_f64))
                .or_else(|| inner.get("timingValue").and_then(Value::as_f64))?;
            if !raw.is_finite() || raw < 0. {
                return None;
            }
            let raw_ms = if inner.is_number() { raw } else { raw * 1000. };
            let rounded = raw_ms.round();
            let ms = if (raw_ms - rounded).abs() < 1e-3 {
                rounded
            } else {
                raw_ms
            };
            (0. ..=1e7).contains(&ms).then(|| json!(ms))
        }
        "easing" => {
            if let Some(ev) = inner.get("easingValue") {
                if let Some(et) = ev
                    .get("easingType")
                    .or_else(|| ev.get("type"))
                    .and_then(Value::as_str)
                {
                    if et == "CUSTOM_CUBIC" {
                        let nested = ev.get("easingValue").unwrap_or(ev);
                        if let Some(bez) = nested
                            .get("bezierEasing")
                            .or_else(|| nested.get("easingFunctionCubicBezier"))
                        {
                            let num = |a: &str, b: &str| {
                                bez.get(a)
                                    .or_else(|| bez.get(b))
                                    .and_then(Value::as_f64)
                                    .filter(|v| v.is_finite())
                            };
                            if let (Some(x1), Some(y1), Some(x2), Some(y2)) = (
                                num("p1x", "x1"),
                                num("p1y", "y1"),
                                num("p2x", "x2"),
                                num("p2y", "y2"),
                            ) && (0. ..=1.).contains(&x1)
                                && (0. ..=1.).contains(&x2)
                                && (-10. ..=10.).contains(&y1)
                                && (-10. ..=10.).contains(&y2)
                            {
                                let curve = format!(
                                    "cubic-bezier({}, {}, {}, {})",
                                    fig_float_text(x1),
                                    fig_float_text(y1),
                                    fig_float_text(x2),
                                    fig_float_text(y2)
                                );
                                if crate::prototype::valid_variable_easing(&curve) {
                                    return Some(Value::String(curve));
                                }
                            }
                        }
                    }
                    if let Some(curve) = easing_curve_for_source(et, ev)
                        && let Some(normalized) = variable_easing_literal(&curve)
                    {
                        return Some(Value::String(normalized));
                    }
                }
            }
            let text = extract_string_value(inner)?;
            variable_easing_literal(&text).map(Value::String)
        }
        "color" => {
            if let Some(s) = extract_string_value(inner) {
                return crate::color::pixel(color_management, &s, 1.)
                    .is_ok()
                    .then_some(Value::String(s));
            }
            let c = inner.get("colorValue").unwrap_or(inner);
            let r = c.get("r").and_then(Value::as_f64)?;
            let g = c.get("g").and_then(Value::as_f64)?;
            let b = c.get("b").and_then(Value::as_f64)?;
            let a = c.get("a").and_then(Value::as_f64).unwrap_or(1.);
            if [r, g, b, a]
                .iter()
                .any(|v| !v.is_finite() || !(0. ..=1.).contains(v))
            {
                return None;
            }
            let display_p3 = color_management
                .is_some_and(|cm| cm.document_space == crate::color::ColorSpace::DisplayP3);
            let formatted = if display_p3 {
                format!("color(display-p3 {r} {g} {b} / {a})")
            } else if (a - 1.).abs() < 1e-6 {
                let byte = |v: f64| (v * 255.).round() as u8;
                format!("#{:02x}{:02x}{:02x}", byte(r), byte(g), byte(b))
            } else {
                format!("color(srgb {r} {g} {b} / {a})")
            };
            Some(Value::String(formatted))
        }
        _ => extract_string_value(inner)
            .filter(|s| s.len() <= 4096)
            .map(Value::String),
    }
}

fn spring_preset_for_easing_type(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "GENTLE" | "GENTLE_SPRING" => "gentle",
        "QUICK" | "SPRING_PRESET_ONE" => "quick",
        "BOUNCY" | "SPRING_PRESET_TWO" => "bouncy",
        "SLOW" | "SPRING_PRESET_THREE" => "slow",
        "CUSTOM_SPRING" => "custom",
        _ => return None,
    })
}

fn spring_params_for_source(kind: &str, source: &Value) -> Option<crate::prototype::SpringParams> {
    if !matches!(
        kind,
        "SPRING"
            | "CUSTOM_SPRING"
            | "GENTLE"
            | "GENTLE_SPRING"
            | "QUICK"
            | "SPRING_PRESET_ONE"
            | "BOUNCY"
            | "SPRING_PRESET_TWO"
            | "SLOW"
            | "SPRING_PRESET_THREE"
    ) {
        return None;
    }
    let arr = source.get("easingFunction").and_then(Value::as_array)?;
    if arr.len() < 3 {
        return None;
    }
    let clean = |v: f64| fig_float_text(v).parse::<f64>().unwrap_or(v);
    let mass = clean(arr[0].as_f64()?);
    let stiffness = clean(arr[1].as_f64()?);
    let damping = clean(arr[2].as_f64()?);
    if !mass.is_finite()
        || !(0.01..=100.).contains(&mass)
        || !stiffness.is_finite()
        || !(1. ..=10_000.).contains(&stiffness)
        || !damping.is_finite()
        || !(0.1..=1000.).contains(&damping)
    {
        return None;
    }
    let initial_velocity = arr
        .get(3)
        .and_then(Value::as_f64)
        .map(clean)
        .filter(|v| v.is_finite() && v.abs() <= 1e6 && *v != 0.0);
    Some(crate::prototype::SpringParams {
        mass,
        stiffness,
        damping,
        initial_velocity,
    })
}

fn styled(mut action: Action, source: &Value, ctx: &MapContext<'_>) -> Result<Action, &'static str> {
    let transition = source
        .get("transitionType")
        .and_then(Value::as_str)
        .or_else(|| {
            source
                .get("transition")
                .and_then(|value| value.get("type"))
                .and_then(Value::as_str)
        })
        .or_else(|| source.get("transition").and_then(Value::as_str));
    let style = match transition {
        None | Some("SMART_ANIMATE" | "MAGIC_MOVE" | "SCROLL_ANIMATE") => None,
        Some("INSTANT_TRANSITION" | "INSTANT") => Some("none"),
        Some("DISSOLVE" | "FADE") => Some("dissolve"),
        Some("SLIDE_FROM_LEFT") => Some("slide-left"),
        Some("SLIDE_FROM_RIGHT") => Some("slide-right"),
        Some("SLIDE_FROM_TOP") => Some("slide-top"),
        Some("SLIDE_FROM_BOTTOM") => Some("slide-bottom"),
        Some("SLIDE_OUT_TO_LEFT") => Some("slide-out-left"),
        Some("SLIDE_OUT_TO_RIGHT") => Some("slide-out-right"),
        Some("SLIDE_OUT_TO_TOP") => Some("slide-out-top"),
        Some("SLIDE_OUT_TO_BOTTOM") => Some("slide-out-bottom"),
        Some("PUSH_FROM_LEFT") => Some("push-right"),
        Some("PUSH_FROM_RIGHT") => Some("push-left"),
        Some("PUSH_FROM_TOP") => Some("push-bottom"),
        Some("PUSH_FROM_BOTTOM") => Some("push-top"),
        Some("MOVE_FROM_LEFT") => Some("move-in-right"),
        Some("MOVE_FROM_RIGHT") => Some("move-in-left"),
        Some("MOVE_FROM_TOP") => Some("move-in-bottom"),
        Some("MOVE_FROM_BOTTOM") => Some("move-in-top"),
        Some("MOVE_OUT_TO_LEFT") => Some("move-out-left"),
        Some("MOVE_OUT_TO_RIGHT") => Some("move-out-right"),
        Some("MOVE_OUT_TO_TOP") => Some("move-out-top"),
        Some("MOVE_OUT_TO_BOTTOM") => Some("move-out-bottom"),
        Some(_) => return Err("unsupported transitionType"),
    };
    if action.kind == "change-to" && style.is_some_and(|s| !matches!(s, "none" | "dissolve")) {
        return Err("change-to only supports instant, dissolve, or smart animate");
    }
    let duration = source.get("transitionDuration").or_else(|| {
        source
            .get("transition")
            .and_then(|value| value.get("duration"))
    });
    let duration_ms = match duration.and_then(Value::as_f64) {
        None => 0,
        Some(seconds) => seconds_to_ms(seconds).ok_or("invalid transitionDuration")?,
    };
    action.transition_style = match action.kind.as_str() {
        "navigate" | "swap-with" | "back" | "swap-overlay" | "change-to" | "overlay" => {
            style.map(str::to_string)
        }
        _ => None,
    };
    action.duration_ms = if style == Some("none") {
        0
    } else {
        duration_ms
    };
    if style != Some("none")
        && let Some(kind) = source.get("easingType").and_then(Value::as_str)
    {
        action.easing_curve =
            Some(easing_curve_for_source(kind, source).ok_or("unsupported easingType")?);
        if let Some(preset) = spring_preset_for_easing_type(kind) {
            action.spring_preset = Some(preset.to_string());
        }
        if let Some(params) = spring_params_for_source(kind, source) {
            action.spring_params = Some(params);
        }
    }
    if let Some(var_ref) = source
        .get("transitionDurationVar")
        .filter(|v| !v.is_null())
    {
        let inner = var_ref.get("value").unwrap_or(var_ref);
        let alias = inner
            .get("alias")
            .or_else(|| inner.get("variableAlias"))
            .unwrap_or(inner);
        if let Some((var_id, info)) = ctx.catalog.resolve_variable(alias)
            && matches!(info.kind.as_str(), "number" | "timing")
        {
            action.transition_duration_var = Some(var_id);
        }
    }
    if let Some(var_ref) = source
        .get("transitionEasingVar")
        .filter(|v| !v.is_null())
    {
        let inner = var_ref.get("value").unwrap_or(var_ref);
        let alias = inner
            .get("alias")
            .or_else(|| inner.get("variableAlias"))
            .unwrap_or(inner);
        if let Some((var_id, _)) = ctx.catalog.resolve_variable(alias) {
            action.transition_easing_var = Some(var_id);
        }
    }
    if let Some(flag) = source
        .get("transitionShouldSmartAnimate")
        .and_then(Value::as_bool)
    {
        action.transition_should_smart_animate = Some(flag);
    }
    if let Some(flag) = source
        .get("transitionPreserveScroll")
        .and_then(Value::as_bool)
    {
        action.transition_preserve_scroll = Some(flag);
    }
    if let Some(flag) = source
        .get("transitionResetScrollPosition")
        .and_then(Value::as_bool)
    {
        action.transition_reset_scroll_position = Some(flag);
    }
    if let Some(flag) = source
        .get("transitionResetInteractiveComponents")
        .and_then(Value::as_bool)
    {
        action.transition_reset_interactive_components = Some(flag);
    }
    if let Some(flag) = source
        .get("transitionResetVideoPosition")
        .and_then(Value::as_bool)
    {
        action.transition_reset_video_position = Some(flag);
    }
    Ok(action)
}

fn playable_media_runtime(action: &Value, ctx: &MapContext<'_>) -> Result<Action, &'static str> {
    let raw_cmd = action
        .get("mediaAction")
        .and_then(Value::as_str)
        .unwrap_or("");
    let media_action = match raw_cmd {
        "PLAY" | "play" => Some("play".to_string()),
        "PAUSE" | "pause" => Some("pause".to_string()),
        "TOGGLE_PLAY_PAUSE" | "toggle" => Some("toggle".to_string()),
        "STOP" | "stop" => Some("stop".to_string()),
        "MUTE" | "mute" => Some("mute".to_string()),
        "UNMUTE" | "unmute" => Some("unmute".to_string()),
        "TOGGLE_MUTE_UNMUTE" | "toggle-mute" => Some("toggle-mute".to_string()),
        "SKIP_FORWARD" | "forward" => Some("forward".to_string()),
        "SKIP_BACKWARD" | "rewind" => Some("rewind".to_string()),
        "SKIP_TO" | "seek" => Some("seek".to_string()),
        "" => None,
        _ => return Err("media runtime action is unsupported"),
    };
    let dest_ref = action
        .get("transitionNodeID")
        .or_else(|| action.get("destinationId"))
        .or_else(|| action.get("destinationID"))
        .or_else(|| action.get("targetNodeId"));
    let target = if let Some(d) = dest_ref.filter(|v| !v.is_null()) {
        // Note: Figma encodes `{sessionID: 4294967295, localID: 4294967295}` when targeting self/none.
        let is_null_guid = d.get("sessionID").and_then(Value::as_u64) == Some(u32::MAX as u64)
            && d.get("localID").and_then(Value::as_u64) == Some(u32::MAX as u64);
        if is_null_guid {
            None
        } else {
            Some((ctx.resolve)(d).ok_or("unresolved destination node")?)
        }
    } else {
        None
    };
    let valid_sec = |v: Option<&Value>| -> Result<Option<f64>, &'static str> {
        let Some(v) = v.filter(|v| !v.is_null()) else {
            return Ok(None);
        };
        let sec = v.as_f64().ok_or("invalid media time")?;
        if !sec.is_finite() || !(0. ..=1e6).contains(&sec) {
            return Err("invalid media time");
        }
        Ok(Some(sec))
    };
    let media_skip_by_amount = valid_sec(
        action
            .get("mediaSkipByAmount")
            .or_else(|| action.get("amountToSkip")),
    )?;
    let media_skip_to_time = valid_sec(
        action
            .get("mediaSkipToTime")
            .or_else(|| action.get("newTimestamp")),
    )?;
    if media_action.is_none() && media_skip_by_amount.is_none() && media_skip_to_time.is_none() {
        return Err("media runtime action is unsupported");
    }
    Ok(Action {
        kind: "media".into(),
        target,
        media_action,
        media_skip_by_amount,
        media_skip_to_time,
        ..Action::default()
    })
}

fn playable_animation_bridge(action: &Value, ctx: &MapContext<'_>) -> Result<Action, &'static str> {
    let raw_clip = action
        .get("clipId")
        .or_else(|| action.get("animationClipId"))
        .or_else(|| action.get("timelineId"))
        .or_else(|| action.get("animationId"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.len() <= 128)
        .ok_or("timeline animation action is unsupported")?;
    if !ctx.doc.animations.iter().any(|c| c.id == raw_clip) {
        return Err("timeline animation action references unknown clip");
    }
    let raw_state = action
        .get("animationAction")
        .or_else(|| action.get("timelineState"))
        .or_else(|| action.get("state"))
        .and_then(Value::as_str)
        .unwrap_or("PLAY");
    let kind = match raw_state {
        "PLAY" | "play" | "PLAY_ANIMATION" | "play-animation" => "play-animation",
        "PAUSE" | "pause" | "PAUSE_ANIMATION" | "pause-animation" => "pause-animation",
        "STOP" | "stop" | "RESET" | "STOP_ANIMATION" | "stop-animation" => "stop-animation",
        _ => return Err("timeline animation action is unsupported"),
    };
    Ok(Action {
        kind: kind.into(),
        clip_id: Some(raw_clip.to_string()),
        ..Action::default()
    })
}

fn media_hit_time_ms(event: &Value) -> Option<u32> {
    if let Some(ms) = event.get("mediaHitTimeMs").and_then(Value::as_f64) {
        if !ms.is_finite() || !(0. ..=3_600_000.).contains(&ms) {
            return None;
        }
        return Some(ms.round() as u32);
    }
    let raw = event
        .get("mediaHitTime")
        .or_else(|| event.get("mediaHitTimeSeconds"))
        .and_then(Value::as_f64)?;
    if !raw.is_finite() || raw < 0. {
        return None;
    }
    let ms = (raw * 1000.).round();
    if !(0. ..=3_600_000.).contains(&ms) {
        return None;
    }
    Some(ms as u32)
}

fn seconds_to_ms(seconds: f64) -> Option<u32> {
    if !seconds.is_finite() || seconds < 0. {
        return None;
    }
    let ms = (seconds * 1000.).round();
    if !(0. ..=10000.).contains(&ms) {
        return None;
    }
    Some(ms as u32)
}

fn easing_curve(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "LINEAR" | "HOLD" => "linear",
        "EASE_IN" | "IN_CUBIC" => "ease-in",
        "OUT_CUBIC" | "EASE_OUT" => "ease-out",
        "INOUT_CUBIC" | "EASE_IN_AND_OUT" | "EASE_IN_OUT" => "ease-in-out",
        "SPRING" => "spring",
        "CUSTOM_SPRING" => "custom-spring",
        "GENTLE" | "GENTLE_SPRING" => "gentle-spring",
        "QUICK" | "SPRING_PRESET_ONE" => "quick-spring",
        "BOUNCY" | "SPRING_PRESET_TWO" => "bouncy-spring",
        "SLOW" | "SPRING_PRESET_THREE" => "slow-spring",
        "IN_BACK_CUBIC" => "cubic-bezier(0.3, -0.05, 0.7, -0.5)",
        "OUT_BACK_CUBIC" => "cubic-bezier(0.45, 1.45, 0.8, 1)",
        "INOUT_BACK_CUBIC" => "cubic-bezier(0.7, -0.4, 0.4, 1.4)",
        _ => return None,
    })
}

fn fig_float_text(value: f64) -> String {
    let f = value as f32;
    if f == 0. { "0".into() } else { format!("{f}") }
}

fn easing_curve_for_source(kind: &str, source: &Value) -> Option<String> {
    if let Some(named) = easing_curve(kind) {
        return Some(named.to_string());
    }
    if kind == "CUSTOM_CUBIC" {
        if let Some(arr) = source.get("easingFunction").and_then(Value::as_array)
            && arr.len() == 4
            && let (Some(x1), Some(y1), Some(x2), Some(y2)) = (
                arr[0].as_f64(),
                arr[1].as_f64(),
                arr[2].as_f64(),
                arr[3].as_f64(),
            )
            && [x1, y1, x2, y2].iter().all(|v| v.is_finite())
            && (0. ..=1.).contains(&x1)
            && (0. ..=1.).contains(&x2)
            && (-10. ..=10.).contains(&y1)
            && (-10. ..=10.).contains(&y2)
        {
            return Some(format!(
                "cubic-bezier({}, {}, {}, {})",
                fig_float_text(x1),
                fig_float_text(y1),
                fig_float_text(x2),
                fig_float_text(y2)
            ));
        }
        return Some("ease-in-out".into());
    }
    None
}

fn delay_ms(event: &Value) -> Option<u32> {
    let raw = event
        .get("transitionTimeout")
        .or_else(|| event.get("interactionDuration"))?
        .as_f64()?;
    if !raw.is_finite() || raw < 0. {
        return None;
    }
    let ms = raw * 1000.;
    if ms > 3_600_000. {
        return None;
    }
    Some(ms.round() as u32)
}

fn prototype_key(event: &Value) -> Option<String> {
    let trigger = event.get("keyTrigger")?;
    let device = trigger
        .get("triggerDevice")
        .and_then(Value::as_str)
        .unwrap_or("KEYBOARD");
    let codes = trigger
        .get("keyCodes")
        .and_then(Value::as_array)
        .map(|values| values.iter().filter_map(Value::as_i64).collect::<Vec<_>>())
        .unwrap_or_default();
    if device != "KEYBOARD" {
        let button = codes.first().copied().unwrap_or(0);
        return (0..=16)
            .contains(&button)
            .then(|| format!("Gamepad:{button}"));
    }
    let code = *codes.first()?;
    Some(match code {
        13 => "Enter".into(),
        8 => "Backspace".into(),
        9 => "Tab".into(),
        27 => "Escape".into(),
        32 => "Space".into(),
        37 => "ArrowLeft".into(),
        38 => "ArrowUp".into(),
        39 => "ArrowRight".into(),
        40 => "ArrowDown".into(),
        48..=57 | 65..=90 => char::from_u32(code as u32)?.to_string(),
        _ => return None,
    })
}

fn receipt_action(trigger: &str, action: &Value) -> Value {
    let mut entry = json!({
        "trigger": trigger,
        "destinationId": action.get("transitionNodeID").and_then(guid_text),
        "navigation": action.get("navigationType").and_then(Value::as_str),
        "transition": action.get("transitionType").and_then(Value::as_str),
        "duration": action.get("transitionDuration").and_then(Value::as_f64),
    });
    if let Some(connection) = action
        .get("connectionType")
        .or_else(|| action.get("connection"))
        .and_then(Value::as_str)
        .filter(|c| *c != "INTERNAL_NODE")
        && let Some(obj) = entry.as_object_mut()
    {
        obj.insert(
            "connectionType".into(),
            Value::String(connection.to_string()),
        );
    }
    entry
}

pub(crate) fn fig_transition_type(
    style: Option<&str>,
    duration_ms: u32,
    should_smart_animate: Option<bool>,
) -> Option<&'static str> {
    Some(match style {
        Some("none") => "INSTANT_TRANSITION",
        Some("dissolve") => "DISSOLVE",
        Some("slide-left") => "SLIDE_FROM_LEFT",
        Some("slide-right") => "SLIDE_FROM_RIGHT",
        Some("slide-top") => "SLIDE_FROM_TOP",
        Some("slide-bottom") => "SLIDE_FROM_BOTTOM",
        Some("slide-out-left") => "SLIDE_OUT_TO_LEFT",
        Some("slide-out-right") => "SLIDE_OUT_TO_RIGHT",
        Some("slide-out-top") => "SLIDE_OUT_TO_TOP",
        Some("slide-out-bottom") => "SLIDE_OUT_TO_BOTTOM",
        Some("push-left") => "PUSH_FROM_RIGHT",
        Some("push-right") => "PUSH_FROM_LEFT",
        Some("push-top") => "PUSH_FROM_BOTTOM",
        Some("push-bottom") => "PUSH_FROM_TOP",
        Some("move-in-left") => "MOVE_FROM_RIGHT",
        Some("move-in-right") => "MOVE_FROM_LEFT",
        Some("move-in-top") => "MOVE_FROM_BOTTOM",
        Some("move-in-bottom") => "MOVE_FROM_TOP",
        Some("move-out-left") => "MOVE_OUT_TO_LEFT",
        Some("move-out-right") => "MOVE_OUT_TO_RIGHT",
        Some("move-out-top") => "MOVE_OUT_TO_TOP",
        Some("move-out-bottom") => "MOVE_OUT_TO_BOTTOM",
        Some(_) => return None,
        None if duration_ms == 0 && should_smart_animate != Some(true) => "INSTANT_TRANSITION",
        None => "SMART_ANIMATE",
    })
}

pub(crate) fn fig_easing_type(
    easing_curve: Option<&str>,
    spring_preset: Option<&str>,
) -> Option<&'static str> {
    if let Some(curve) = easing_curve {
        if curve == "spring"
            && let Some(preset) = spring_preset
        {
            return Some(match preset {
                "gentle" => "GENTLE_SPRING",
                "quick" => "SPRING_PRESET_ONE",
                "bouncy" => "SPRING_PRESET_TWO",
                "slow" => "SPRING_PRESET_THREE",
                "custom" => "CUSTOM_SPRING",
                _ => "SPRING",
            });
        }
        return Some(match curve {
            "linear" | "linear()" => "LINEAR",
            "ease-in" => "IN_CUBIC",
            "ease-out" => "OUT_CUBIC",
            "ease-in-out" => "INOUT_CUBIC",
            "spring" => "SPRING",
            "gentle-spring" => "GENTLE_SPRING",
            "quick-spring" => "SPRING_PRESET_ONE",
            "bouncy-spring" => "SPRING_PRESET_TWO",
            "slow-spring" => "SPRING_PRESET_THREE",
            "custom-spring" => "CUSTOM_SPRING",
            "cubic-bezier(0.3, -0.05, 0.7, -0.5)" => "IN_BACK_CUBIC",
            "cubic-bezier(0.45, 1.45, 0.8, 1)" => "OUT_BACK_CUBIC",
            "cubic-bezier(0.7, -0.4, 0.4, 1.4)" => "INOUT_BACK_CUBIC",
            _ => return None,
        });
    }
    Some(match spring_preset {
        Some("gentle") => "GENTLE_SPRING",
        Some("quick") => "SPRING_PRESET_ONE",
        Some("bouncy") => "SPRING_PRESET_TWO",
        Some("slow") => "SPRING_PRESET_THREE",
        Some("custom") => "CUSTOM_SPRING",
        _ => "LINEAR",
    })
}

fn figma_flow_position(index: usize) -> String {
    if index < 90 {
        ((b'!' + index as u8) as char).to_string()
    } else {
        format!("{{{index:06x}}}")
    }
}

pub(crate) fn page_frame_set(
    doc: &Document,
    page: &crate::scene::Page,
) -> std::collections::HashSet<String> {
    let mut out = std::collections::HashSet::new();
    let mut stack = page.children.clone();
    while let Some(id) = stack.pop() {
        if out.insert(id.clone())
            && let Some(node) = doc.nodes.get(&id)
        {
            stack.extend(node.children.iter().cloned());
        }
    }
    out
}

pub(crate) fn prototype_starting_points(doc: &Document) -> BTreeMap<String, Value> {
    let Some(proto) = &doc.prototype else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    for page in &doc.pages {
        let nodes = page_frame_set(doc, page);
        let mut starts: Vec<(&str, &str, &str)> = Vec::new();
        if let Some(flows) = &proto.flows {
            for flow in flows {
                if nodes.contains(&flow.start_node) {
                    starts.push((
                        &flow.start_node,
                        &flow.name,
                        flow.description.as_deref().unwrap_or(""),
                    ));
                }
            }
        } else if let Some(start) = &proto.start_node
            && nodes.contains(start)
        {
            starts.push((start, "Flow 1", ""));
        }
        for (index, (node, name, flow_description)) in starts.into_iter().enumerate() {
            out.entry(node.to_string()).or_insert_with(|| {
                json!({
                    "name": name,
                    "description": flow_description,
                    "position": figma_flow_position(index),
                })
            });
        }
    }
    out
}

pub(crate) fn read_canvas_prototype_device(raw: &Value) -> Option<Value> {
    let source = raw.as_object()?;
    let mut out = serde_json::Map::new();
    if let Some(kind) = source.get("type").and_then(Value::as_str)
        && matches!(kind, "NONE" | "PRESET" | "CUSTOM" | "PRESENTATION")
    {
        out.insert("type".into(), Value::String(kind.to_string()));
    }
    if let Some(size) = source.get("size").and_then(Value::as_object)
        && let (Some(x), Some(y)) = (
            size.get("x").and_then(Value::as_f64),
            size.get("y").and_then(Value::as_f64),
        )
        && x.is_finite()
        && y.is_finite()
        && x.abs() <= 1e7
        && y.abs() <= 1e7
    {
        out.insert("size".into(), json!({"x": x, "y": y}));
    }
    if let Some(identifier) = source.get("presetIdentifier").and_then(Value::as_str)
        && identifier.len() <= 200
    {
        out.insert(
            "presetIdentifier".into(),
            Value::String(identifier.to_string()),
        );
    }
    if let Some(rotation) = source.get("rotation").and_then(Value::as_str)
        && matches!(rotation, "NONE" | "CCW_90")
    {
        out.insert("rotation".into(), Value::String(rotation.to_string()));
    }
    (!out.is_empty()).then_some(Value::Object(out))
}

fn device_preset_from_figma(device: &Value) -> Option<&'static str> {
    let kind = device
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("PRESET");
    if matches!(kind, "NONE" | "PRESENTATION") {
        return None;
    }
    let identifier = device
        .get("presetIdentifier")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_uppercase();
    if identifier.contains("WATCH") {
        if identifier.contains("38") {
            return Some("apple-watch-38mm");
        }
        if identifier.contains("40") {
            return Some("apple-watch-40mm");
        }
        if identifier.contains("41") {
            return Some("apple-watch-41mm");
        }
        if identifier.contains("42") {
            return Some("apple-watch-42mm");
        }
        if identifier.contains("44") {
            return Some("apple-watch-44mm");
        }
        if identifier.contains("45") {
            return Some("apple-watch-45mm");
        }
        if identifier.contains("46") {
            return Some("apple-watch-46mm");
        }
        return Some("apple-watch-ultra");
    }
    if identifier.contains("IPAD") {
        return Some(
            if identifier.contains("13")
                || identifier.contains("12_9")
                || identifier.contains("12.9")
            {
                "ipad-pro-13"
            } else {
                "ipad-pro-11"
            },
        );
    }
    if identifier.contains("MACBOOK") {
        return Some(if identifier.contains("16") {
            "macbook-pro-16"
        } else {
            "macbook-pro-14"
        });
    }
    if identifier.contains("PIXEL") {
        return Some("pixel-9");
    }
    if identifier.contains("GALAXY") || identifier.contains("SAMSUNG") {
        return Some("galaxy-s25");
    }
    if identifier.contains("DESKTOP") || identifier.contains("BROWSER") {
        return Some(if identifier.contains("1920") {
            "desktop-1920"
        } else {
            "desktop-1440"
        });
    }
    if identifier.contains("IPHONE") {
        if identifier.contains("_SE") {
            return Some("iphone-se");
        }
        if identifier.contains("18")
            && (identifier.contains("PRO_MAX") || identifier.contains("PROMAX"))
        {
            return Some("iphone-18-pro-max");
        }
        if identifier.contains("18") && identifier.contains("PRO") {
            return Some("iphone-18-pro");
        }
        if identifier.contains("17") && identifier.contains("AIR") {
            return Some("iphone-17-air");
        }
        if identifier.contains("17")
            && (identifier.contains("PRO_MAX")
                || identifier.contains("PROMAX")
                || identifier.contains("PLUS"))
        {
            return Some("iphone-17-pro-max");
        }
        if identifier.contains("17") && identifier.contains("PRO") {
            return Some("iphone-17-pro");
        }
        if identifier.contains("17") {
            return Some("iphone-17");
        }
        if identifier.contains("AIR") {
            return Some("iphone-17-air");
        }
        if identifier.contains("PRO_MAX")
            || identifier.contains("PROMAX")
            || identifier.contains("PLUS")
        {
            return Some("iphone-16-pro-max");
        }
        if identifier.contains("PRO") {
            return Some("iphone-16-pro");
        }
        if identifier.contains("16") {
            return Some("iphone-16");
        }
    }
    let size = device.get("size")?;
    let width = size.get("x").and_then(Value::as_f64)?;
    let height = size.get("y").and_then(Value::as_f64)?;
    let short = width.min(height);
    let long = width.max(height);
    if short == 420. && long == 912. {
        Some("iphone-17-air")
    } else if short == 393. && long == 852. {
        Some("iphone-16")
    } else if short == 402. && long == 874. {
        Some("iphone-16-pro")
    } else if short == 440. && long == 956. {
        Some("iphone-16-pro-max")
    } else if (400. ..=460.).contains(&short) && long >= 900. {
        Some("iphone-16-pro-max")
    } else if (360. ..=400.).contains(&short) && (780. ..=900.).contains(&long) {
        Some(if short <= 380. {
            "iphone-se"
        } else {
            "iphone-16-pro"
        })
    } else if (400. ..=430.).contains(&short) && (880. ..=940.).contains(&long) {
        Some("iphone-16-pro")
    } else if (800. ..=860.).contains(&short) && long >= 1150. {
        Some("ipad-pro-11")
    } else if (1000. ..=1060.).contains(&short) && long >= 1300. {
        Some("ipad-pro-13")
    } else {
        None
    }
}

fn device_from_preset_id(id: &str) -> Option<Value> {
    let (identifier, width, height) = match id {
        "iphone-16" => ("APPLE_IPHONE_16", 393., 852.),
        "iphone-16-pro" => ("APPLE_IPHONE_16_PRO", 402., 874.),
        "iphone-16-pro-max" => ("APPLE_IPHONE_16_PRO_MAX", 440., 956.),
        "iphone-17" => ("APPLE_IPHONE_17", 402., 874.),
        "iphone-17-air" => ("APPLE_IPHONE_17_AIR", 420., 912.),
        "iphone-17-pro" => ("APPLE_IPHONE_17_PRO", 402., 874.),
        "iphone-17-pro-max" => ("APPLE_IPHONE_17_PRO_MAX", 440., 956.),
        "iphone-18-pro" => ("APPLE_IPHONE_18_PRO", 402., 874.),
        "iphone-18-pro-max" => ("APPLE_IPHONE_18_PRO_MAX", 440., 956.),
        "iphone-se" => ("APPLE_IPHONE_SE", 375., 667.),
        "pixel-9" => ("GOOGLE_PIXEL_9", 412., 915.),
        "galaxy-s25" => ("SAMSUNG_GALAXY_S25", 412., 915.),
        "ipad-pro-11" => ("APPLE_IPAD_PRO_11", 834., 1194.),
        "ipad-pro-13" => ("APPLE_IPAD_PRO_13", 1032., 1376.),
        "apple-watch-38mm" => ("APPLE_WATCH_38MM", 136., 170.),
        "apple-watch-40mm" => ("APPLE_WATCH_40MM", 162., 197.),
        "apple-watch-41mm" => ("APPLE_WATCH_41MM", 176., 215.),
        "apple-watch-42mm" => ("APPLE_WATCH_42MM", 187., 223.),
        "apple-watch-44mm" => ("APPLE_WATCH_44MM", 184., 224.),
        "apple-watch-45mm" => ("APPLE_WATCH_45MM", 198., 242.),
        "apple-watch-46mm" => ("APPLE_WATCH_46MM", 208., 248.),
        "apple-watch-ultra" => ("APPLE_WATCH_ULTRA", 410., 502.),
        "macbook-pro-14" => ("APPLE_MACBOOK_PRO_14", 1512., 982.),
        "macbook-pro-16" => ("APPLE_MACBOOK_PRO_16", 1728., 1117.),
        "desktop-1440" => ("DESKTOP_1440", 1440., 900.),
        "desktop-1920" => ("DESKTOP_1920", 1920., 1080.),
        _ => return None,
    };
    Some(json!({
        "type": "PRESET",
        "size": {"x": width, "y": height},
        "presetIdentifier": identifier,
        "rotation": "NONE",
    }))
}

pub(crate) fn read_canvas_prototype_background_color(
    raw: &Value,
    display_p3: bool,
) -> Option<String> {
    let obj = raw.as_object()?;
    let channel = |key: &str| {
        obj.get(key)
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && (0.0..=1.0).contains(v))
    };
    let r = channel("r")?;
    let g = channel("g")?;
    let b = channel("b")?;
    let a = match obj.get("a") {
        None => 1.0,
        Some(v) => v
            .as_f64()
            .filter(|val| val.is_finite() && (0.0..=1.0).contains(val))?,
    };
    if !display_p3
        && (a - 1.0).abs() < 1e-6
        && [r, g, b]
            .iter()
            .all(|v| ((v * 255.0).round() / 255.0 - *v).abs() < 1e-6)
    {
        let [rb, gb, bb] = [r, g, b].map(|v| (v * 255.0).round() as u8);
        Some(format!("#{rb:02x}{gb:02x}{bb:02x}"))
    } else {
        let space = if display_p3 { "display-p3" } else { "srgb" };
        Some(format!("color({space} {r} {g} {b} / {a})"))
    }
}

pub(crate) fn canvas_prototype_background_color(
    doc: &Document,
    page: &crate::scene::Page,
) -> Option<Value> {
    let mut stack = page.children.clone();
    let mut authored_bg: Option<&str> = None;
    while let Some(id) = stack.pop() {
        let Some(node) = doc.nodes.get(&id) else {
            continue;
        };
        if node.instance_origin.is_none()
            && node.kind == "frame"
            && let Some(bg) = crate::interop::sketch_binding(doc, node, "prototypeBackgroundColor")
        {
            authored_bg = Some(bg);
            break;
        }
        stack.extend(node.children.iter().cloned());
    }
    let raw = authored_bg.or_else(|| {
        doc.design_system
            .as_ref()
            .and_then(|system| {
                system
                    .sketch_containers
                    .get("figCanvasPrototypeBackgrounds")
            })
            .and_then(|bgs| bgs.get(&page.id))
            .and_then(Value::as_str)
    })?;
    let settings = doc.color_management.unwrap_or_default();
    let (space, rgb, alpha) = crate::color::parse(raw, settings.document_space).ok()?;
    let target = if settings.document_space == crate::color::ColorSpace::DisplayP3 {
        crate::color::ColorSpace::DisplayP3
    } else {
        crate::color::ColorSpace::Srgb
    };
    let [r, g, b] = if space == target {
        rgb
    } else {
        settings.from_working(settings.to_working(rgb, space), target)
    };
    Some(json!({
        "r": r.clamp(0.0, 1.0),
        "g": g.clamp(0.0, 1.0),
        "b": b.clamp(0.0, 1.0),
        "a": alpha.clamp(0.0, 1.0),
    }))
}

pub(crate) fn canvas_prototype_device(doc: &Document, page: &crate::scene::Page) -> Option<Value> {
    let stored = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("figCanvasPrototypeDevices"))
        .and_then(|devices| devices.get(&page.id))
        .and_then(read_canvas_prototype_device);
    let stored_preset = stored.as_ref().and_then(device_preset_from_figma);
    let stored_rotation: Option<&'static str> = stored
        .as_ref()
        .and_then(|d| d.get("rotation"))
        .and_then(Value::as_str)
        .and_then(|r| match r {
            "CCW_90" => Some("CCW_90"),
            "NONE" => Some("NONE"),
            _ => None,
        });
    let mut presets: Vec<&str> = Vec::new();
    let mut explicit_rotation: Option<&str> = None;
    let mut stack = page.children.clone();
    while let Some(id) = stack.pop() {
        let Some(node) = doc.nodes.get(&id) else {
            continue;
        };
        if node.instance_origin.is_none() && node.kind == "frame" {
            if let Some(preset) = crate::interop::sketch_binding(doc, node, "prototypeDevicePreset")
            {
                presets.push(preset);
            }
            if explicit_rotation.is_none()
                && let Some(orient) =
                    crate::interop::sketch_binding(doc, node, "prototypeDeviceOrientation")
            {
                explicit_rotation = match orient {
                    "landscape" | "CCW_90" => Some("CCW_90"),
                    "portrait" | "NONE" => Some("NONE"),
                    _ => None,
                };
            }
        }
        stack.extend(node.children.iter().cloned());
    }
    let apply_rotation = |mut device: Value| -> Value {
        if let Some(rot) = explicit_rotation.or(stored_rotation)
            && let Some(obj) = device.as_object_mut()
        {
            obj.insert("rotation".into(), Value::String(rot.to_string()));
        }
        device
    };
    if let Some(&changed) = presets.iter().find(|&&p| Some(p) != stored_preset) {
        if let Some(device) = device_from_preset_id(changed) {
            return Some(apply_rotation(device));
        }
        if changed == "none" {
            return None;
        }
    }
    if let Some(stored) = stored {
        return Some(apply_rotation(stored));
    }
    presets
        .into_iter()
        .find_map(device_from_preset_id)
        .map(apply_rotation)
}

#[cfg(test)]
mod tests;
