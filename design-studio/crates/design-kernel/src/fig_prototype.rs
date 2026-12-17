//! Playable prototype restored from a decoded FIG node-change map.
//! Field names follow the kiwi schema embedded in Figma local copies:
//! `prototypeStartingPoint` on a frame, optional page `flowStartingPoints`,
//! and `prototypeInteractions` (`interactionType`, `navigationType`,
//! `transitionNodeID`, `transitionType`, `transitionDuration`).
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
        flows.push(Flow {
            id: format!("fig-flow-{}", start.node),
            name,
            start_node: start.node.clone(),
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
            match playable_interaction(id, interaction, trigger_name, actions, &ctx) {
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
            let mut stack: Vec<&Action> = event
                .actions
                .iter()
                .chain(event.end_actions.iter().flatten())
                .collect();
            while let Some(action) = stack.pop() {
                if let Some(branch) = &action.then_actions {
                    stack.extend(branch);
                }
                if let Some(branch) = &action.else_actions {
                    stack.extend(branch);
                }
                if matches!(action.kind.as_str(), "media" | "set-visibility") {
                    floor = floor.max(38);
                }
                if action.kind == "if"
                    || action.expression.is_some()
                    || action.then_actions.is_some()
                    || action.else_actions.is_some()
                {
                    floor = floor.max(15);
                }
                if action.transition_style.is_some() {
                    floor = floor.max(20);
                }
                if action.easing_curve.is_some()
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
            if modes.len() > 32 {
                modes.truncate(32);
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
    source_node_id: &str,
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
    let delay_ms = if trigger == "after-delay" {
        match delay_ms(event) {
            Some(delay) => delay,
            None if event.get("transitionTimeout").is_none()
                && event.get("interactionDuration").is_none() =>
            {
                0
            }
            None => return Err("invalid after-delay timeout"),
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
            && let Some(origin_variant) = owning_component_id(ctx, source_node_id)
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
        "DRAG" | "ON_DRAG" => "drag",
        "ON_HOVER" => "while-hovering",
        "ON_PRESS" => "while-pressing",
        "ON_KEY_DOWN" => "key",
        "AFTER_TIMEOUT" => "after-delay",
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
            );
        }
        "CLOSE" => {
            return Ok(Action {
                kind: "close-overlay".into(),
                ..Action::default()
            });
        }
        "URL" | "OPEN_URL" | "OPEN_LINK" => {
            if action.get("linkParam").is_some_and(|v| !v.is_null())
                && action.get("connectionURL").is_none()
                && action.get("url").is_none()
            {
                return Err("dynamic linkParam URL is unsupported");
            }
            let raw_url = action
                .get("connectionURL")
                .or_else(|| action.get("url"))
                .or_else(|| action.get("destinationUrl"))
                .and_then(Value::as_str)
                .ok_or("missing connectionURL")?;
            let safe_url = crate::prototype::normalize_safe_prototype_url(raw_url)
                .ok_or("unsafe or unsupported URL scheme")?;
            let open_in_new_tab = action
                .get("openUrlInNewTab")
                .or_else(|| action.get("openInNewTab"))
                .and_then(Value::as_bool);
            return Ok(Action {
                kind: "open-link".into(),
                url: Some(safe_url),
                open_in_new_tab,
                ..Action::default()
            });
        }
        "SET_VARIABLE" => return playable_set_variable(action, ctx, action_nodes),
        "SET_VARIABLE_MODE" => return playable_set_variable_mode(action, ctx),
        "CONDITIONAL" => return playable_conditional(action, ctx, depth, action_nodes),
        "UPDATE_MEDIA_RUNTIME" => return playable_media_runtime(action, ctx),
        "OBJECT_ANIMATION" | "UPDATE_ANIMATION_TIMELINE_STATE" => {
            return Err("timeline animation action is unsupported");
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
    )?;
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
        mapped.overlay_position = Some(OverlayPosition {
            origin: "manual".into(),
            x: Some(x),
            y: Some(y),
            padding: 0.,
            background: true,
            background_color: None,
            background_opacity: None,
            close_on_outside_click: None,
        });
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
    let literal = extract_literal_for_kind(data, &var_info.kind)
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
    Ok(Action {
        kind: "set-variable".into(),
        target_variable_set_id: Some(collection_id),
        target_variable_mode_id: Some(mode_name),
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
    // Figma's final unconditional block shares the depth of the last then
    // branch. Only a condition introduces an if node in the native tree.
    let has_else = blocks
        .last()
        .is_some_and(|b| b.get("condition").is_none_or(Value::is_null));
    let arms = blocks.len() - usize::from(has_else);
    if depth + arms > 16 {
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
            let branch = playable_action_list(raw_actions, ctx, depth + 1 + idx, action_nodes)?;
            conditional_arms.push((expr, branch));
        } else {
            if idx + 1 != blocks.len() || conditional_arms.is_empty() {
                return Err("invalid unconditional else placement");
            }
            else_actions = playable_action_list(raw_actions, ctx, depth + idx, action_nodes)?;
        }
    }
    if conditional_arms.is_empty() {
        return Err("conditional requires at least one condition");
    }
    let mut current_else = else_actions;
    while let Some((expr, then_branch)) = conditional_arms.pop() {
        let folded = Action {
            kind: "if".into(),
            expression: Some(expr),
            then_actions: Some(then_branch),
            else_actions: Some(current_else),
            ..Action::default()
        };
        if conditional_arms.is_empty() {
            return Ok(folded);
        }
        *action_nodes += 1;
        if *action_nodes > 256 {
            return Err("action tree exceeds node budget");
        }
        current_else = vec![folded];
    }
    Err("empty conditional")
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
                if l_kind != r_kind {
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
        if let Some(color_lit) = extract_literal_for_kind(data, "color") {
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

fn extract_literal_for_kind(data: &Value, kind: &str) -> Option<Value> {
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
            let ms = if inner.is_number() { raw } else { raw * 1000. };
            (0. ..=1e7).contains(&ms).then(|| json!(ms))
        }
        "easing" => {
            let curve = inner
                .as_str()
                .and_then(|s| {
                    if crate::prototype::valid_variable_easing(s) {
                        Some(s)
                    } else {
                        easing_curve(s)
                    }
                })
                .or_else(|| {
                    inner
                        .get("easingValue")
                        .and_then(|e| e.get("easingType").or_else(|| e.get("type")))
                        .and_then(Value::as_str)
                        .and_then(easing_curve)
                })?;
            Some(Value::String(curve.to_string()))
        }
        "color" => {
            if let Some(s) = inner.as_str() {
                return crate::color::pixel(None, s, 1.)
                    .is_ok()
                    .then(|| Value::String(s.to_string()));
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
            let byte = |v: f64| (v * 255.).round() as u8;
            let formatted = if (a - 1.).abs() < 1e-6 {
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

fn styled(mut action: Action, source: &Value) -> Result<Action, &'static str> {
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
        Some(
            "SLIDE_FROM_LEFT" | "PUSH_FROM_LEFT" | "MOVE_FROM_LEFT" | "SLIDE_OUT_TO_RIGHT"
            | "MOVE_OUT_TO_RIGHT",
        ) => Some("slide-left"),
        Some(
            "SLIDE_FROM_RIGHT" | "PUSH_FROM_RIGHT" | "MOVE_FROM_RIGHT" | "SLIDE_OUT_TO_LEFT"
            | "MOVE_OUT_TO_LEFT",
        ) => Some("slide-right"),
        Some(
            "SLIDE_FROM_TOP"
            | "PUSH_FROM_TOP"
            | "MOVE_FROM_TOP"
            | "SLIDE_OUT_TO_BOTTOM"
            | "MOVE_OUT_TO_BOTTOM",
        ) => Some("slide-top"),
        Some(
            "SLIDE_FROM_BOTTOM" | "PUSH_FROM_BOTTOM" | "MOVE_FROM_BOTTOM" | "SLIDE_OUT_TO_TOP"
            | "MOVE_OUT_TO_TOP",
        ) => Some("slide-bottom"),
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
        "navigate" | "back" | "swap-overlay" | "change-to" => style.map(str::to_string),
        "overlay" => style
            .filter(|s| !matches!(*s, "none" | "dissolve"))
            .map(str::to_string),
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
        "SPRING"
        | "GENTLE_SPRING"
        | "CUSTOM_SPRING"
        | "SPRING_PRESET_ONE"
        | "SPRING_PRESET_TWO"
        | "SPRING_PRESET_THREE" => "spring",
        "IN_BACK_CUBIC" => "cubic-bezier(0.3, -0.05, 0.7, -0.5)",
        "OUT_BACK_CUBIC" => "cubic-bezier(0.45, 1.45, 0.8, 1)",
        "INOUT_BACK_CUBIC" => "cubic-bezier(0.7, -0.4, 0.4, 1.4)",
        _ => return None,
    })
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
            return Some(format!("cubic-bezier({x1}, {y1}, {x2}, {y2})"));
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
    let ms = if raw == 0. {
        0.
    } else if raw < 20. {
        raw * 1000.
    } else {
        raw
    };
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn frames() -> Document {
        serde_json::from_value(json!({
            "schemaVersion": 1,
            "id": "d",
            "name": "P",
            "pages": [{"id": "fig-0-1", "name": "Page", "background": "#ffffff", "children": ["fig-1-2", "fig-1-3"]}],
            "nodes": {
                "fig-1-2": {"id": "fig-1-2", "kind": "frame", "name": "Frame 2", "width": 125.0, "height": 100.0},
                "fig-1-3": {"id": "fig-1-3", "kind": "frame", "name": "Frame 3", "width": 100.0, "height": 80.0}
            }
        }))
        .unwrap()
    }

    #[test]
    fn two_named_starts_and_instant_click_become_playable() {
        let mut doc = frames();
        let mut records = BTreeMap::new();
        records.insert(
            "fig-0-1".into(),
            json!({"guid": {"sessionID": 0, "localID": 1}, "type": "CANVAS"}),
        );
        records.insert("fig-1-2".into(), json!({
            "guid": {"sessionID": 1, "localID": 2},
            "type": "FRAME",
            "prototypeStartingPoint": {"name": "Details QA", "description": "", "position": "!"},
            "prototypeInteractions": [{
                "event": {"interactionType": "ON_CLICK"},
                "actions": [{
                    "transitionNodeID": {"sessionID": 1, "localID": 3},
                    "connectionType": "INTERNAL_NODE",
                    "navigationType": "NAVIGATE",
                    "transitionType": "INSTANT_TRANSITION",
                    "transitionDuration": 0
                }]
            }]
        }));
        records.insert(
            "fig-1-3".into(),
            json!({
                "guid": {"sessionID": 1, "localID": 3},
                "type": "FRAME",
                "prototypeStartingPoint": {"name": "Flow 1", "description": "", "position": "\""}
            }),
        );
        let installed = install_fig_prototype(&mut doc, &records);
        doc.schema_version = doc.schema_version.max(installed.schema_floor);
        assert!(doc.validate().is_ok(), "{:?}", doc.validate());
        let prototype = doc.prototype.as_ref().unwrap();
        let flows = prototype.flows.as_ref().unwrap();
        assert_eq!(flows[0].name, "Details QA");
        assert_eq!(flows[0].start_node, "fig-1-2");
        assert_eq!(flows[1].name, "Flow 1");
        assert_eq!(flows[1].start_node, "fig-1-3");
        let click = &prototype.interactions["fig-1-2"][0];
        assert_eq!(click.trigger, "click");
        assert_eq!(click.actions[0].kind, "navigate");
        assert_eq!(click.actions[0].target.as_deref(), Some("fig-1-3"));
        assert_eq!(click.actions[0].transition_style.as_deref(), Some("none"));
        assert_eq!(click.actions[0].duration_ms, 0);
        assert!(doc.nodes["fig-1-2"].bindings.get("prototypeFlow").is_none());
        assert!(installed.schema_floor >= 35);
        let encoded =
            crate::binfmt::encode_authored_json(&serde_json::to_string(&doc).unwrap()).unwrap();
        let reopened = crate::binfmt::decode(&encoded).unwrap();
        assert_eq!(reopened.prototype, doc.prototype);
    }

    #[test]
    fn missing_destination_stays_a_source_receipt() {
        let mut doc = frames();
        let mut records = BTreeMap::new();
        records.insert("fig-1-2".into(), json!({
            "guid": {"sessionID": 1, "localID": 2},
            "prototypeInteractions": [
                {"event": {"interactionType": "ON_CLICK"}, "actions": [{
                    "transitionNodeID": {"sessionID": 1, "localID": 9},
                    "navigationType": "NAVIGATE", "transitionType": "DISSOLVE", "transitionDuration": 0.3
                }]},
                {"event": {"interactionType": "MOUSE_ENTER"}, "actions": [], "isDeleted": true}
            ]
        }));
        let installed = install_fig_prototype(&mut doc, &records);
        assert!(doc.prototype.is_none());
        assert_eq!(installed.schema_floor, 1);
        let stored: Vec<Value> =
            serde_json::from_str(doc.nodes["fig-1-2"].bindings.get("prototypeFlow").unwrap())
                .unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0]["trigger"], "ON_CLICK");
        assert_eq!(stored[0]["destinationId"], "fig-1-9");
        assert_eq!(stored[0]["navigation"], "NAVIGATE");
        assert_eq!(stored[0]["transition"], "DISSOLVE");
        assert!((stored[0]["duration"].as_f64().unwrap() - 0.3).abs() < 1e-6);
    }

    #[test]
    fn drag_key_pointer_and_maintained_hover_are_independent() {
        let mut doc = frames();
        let mut records = BTreeMap::new();
        records.insert("fig-1-2".into(), json!({
            "guid": {"sessionID": 1, "localID": 2},
            "prototypeInteractions": [
                {"event": {"interactionType": "DRAG"}, "actions": [{"navigationType": "NAVIGATE", "transitionType": "INSTANT_TRANSITION", "transitionNodeID": {"sessionID": 1, "localID": 3}}]},
                {"event": {"interactionType": "ON_KEY_DOWN", "keyTrigger": {"keyCodes": [13], "triggerDevice": "KEYBOARD"}}, "actions": [{"navigationType": "NAVIGATE", "transitionType": "INSTANT_TRANSITION", "transitionNodeID": {"sessionID": 1, "localID": 3}}]},
                {"event": {"interactionType": "MOUSE_DOWN"}, "actions": [{"connectionType": "BACK"}]},
                {"event": {"interactionType": "MOUSE_UP"}, "actions": [{"connectionType": "CLOSE"}]},
                {"event": {"interactionType": "ON_HOVER", "interactionMaintained": true}, "actions": [{"navigationType": "NAVIGATE", "transitionType": "INSTANT_TRANSITION", "transitionNodeID": {"sessionID": 1, "localID": 3}}]},
                {"event": {"interactionType": "ON_PRESS", "interactionMaintained": true}, "actions": [{"navigationType": "OVERLAY", "transitionType": "DISSOLVE", "transitionDuration": 0.2, "transitionNodeID": {"sessionID": 1, "localID": 3}}]},
                {"event": {"interactionType": "MOUSE_ENTER"}, "actions": [{"navigationType": "SCROLL_TO", "transitionNodeID": {"sessionID": 1, "localID": 3}}]},
                {"event": {"interactionType": "MOUSE_LEAVE"}, "actions": [{"connectionType": "BACK"}]},
                {"event": {"interactionType": "AFTER_TIMEOUT", "transitionTimeout": 0.4}, "actions": [{"navigationType": "NAVIGATE", "transitionType": "INSTANT_TRANSITION", "transitionNodeID": {"sessionID": 1, "localID": 3}}]}
            ]
        }));
        let installed = install_fig_prototype(&mut doc, &records);
        doc.schema_version = installed.schema_floor;
        assert!(
            doc.nodes["fig-1-2"].bindings.get("prototypeFlow").is_none(),
            "unplayable receipt {}",
            doc.nodes["fig-1-2"]
                .bindings
                .get("prototypeFlow")
                .unwrap_or(&String::new())
        );
        assert!(
            doc.validate().is_ok(),
            "{:?} notes={:?}",
            doc.validate(),
            installed.notes
        );
        let events = &doc.prototype.as_ref().unwrap().interactions["fig-1-2"];
        let triggers: Vec<_> = events.iter().map(|event| event.trigger.as_str()).collect();
        assert_eq!(
            triggers,
            [
                "drag",
                "key",
                "mouse-down",
                "mouse-up",
                "while-hovering",
                "while-pressing",
                "hover",
                "leave",
                "after-delay"
            ]
        );
        assert_eq!(events[1].key.as_deref(), Some("Enter"));
        assert_eq!(events[2].actions[0].kind, "back");
        assert_eq!(events[3].actions[0].kind, "close-overlay");
        assert_eq!(events[4].end_actions.as_ref().unwrap()[0].kind, "back");
        assert_eq!(events[5].actions[0].kind, "overlay");
        assert_eq!(
            events[5].end_actions.as_ref().unwrap()[0].kind,
            "close-overlay"
        );
        assert!(events[5].actions[0].transition_style.is_none());
        assert_eq!(events[5].actions[0].duration_ms, 200);
        assert_eq!(events[6].trigger, "hover");
        assert!(events[6].end_actions.is_none());
        assert_eq!(events[8].delay_ms, 400);
        assert!(doc.nodes["fig-1-2"].bindings.get("prototypeFlow").is_none());
    }

    #[test]
    fn change_to_swap_overlay_safe_url_variables_and_conditional_become_playable() {
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 1,
            "id": "d",
            "name": "FIG Prototype 1509",
            "pages": [{
                "id": "fig-0-1",
                "name": "Page",
                "background": "#ffffff",
                "children": ["fig-1-2", "fig-1-3", "fig-1-4", "fig-1-5", "fig-1-10"]
            }],
            "nodes": {
                "fig-1-2": {"id": "fig-1-2", "kind": "frame", "name": "Screen 1", "width": 320.0, "height": 240.0, "children": ["fig-1-20", "fig-1-21"]},
                "fig-1-20": {"id": "fig-1-20", "kind": "frame", "name": "CTA", "width": 100.0, "height": 40.0},
                "fig-1-21": {"id": "fig-1-21", "kind": "frame", "name": "LinkBtn", "width": 80.0, "height": 32.0},
                "fig-1-3": {"id": "fig-1-3", "kind": "frame", "name": "Screen 2", "width": 320.0, "height": 240.0},
                "fig-1-4": {"id": "fig-1-4", "kind": "frame", "name": "Overlay A", "width": 180.0, "height": 120.0},
                "fig-1-5": {"id": "fig-1-5", "kind": "frame", "name": "Overlay B", "width": 180.0, "height": 120.0},
                "fig-1-10": {"id": "fig-1-10", "kind": "frame", "name": "Toggle", "width": 200.0, "height": 80.0, "children": ["fig-1-11", "fig-1-12", "fig-1-13"]},
                "fig-1-11": {"id": "fig-1-11", "kind": "frame", "name": "State=Off", "width": 60.0, "height": 32.0},
                "fig-1-12": {"id": "fig-1-12", "kind": "frame", "name": "State=On", "width": 60.0, "height": 32.0},
                "fig-1-13": {"id": "fig-1-13", "kind": "frame", "name": "State=Hover", "width": 60.0, "height": 32.0}
            }
        }))
        .unwrap();

        let mut records = BTreeMap::new();
        records.insert(
            "fig-0-1".into(),
            json!({"guid": {"sessionID": 0, "localID": 1}, "type": "CANVAS"}),
        );
        // Variable Set & Variables (simulating pre-import_variables ordering in fig.rs)
        records.insert(
            "fig-9-1".into(),
            json!({
                "guid": {"sessionID": 9, "localID": 1},
                "type": "VARIABLE_SET",
                "key": "theme-set",
                "name": "Theme",
                "variableSetModes": [
                    {"id": {"sessionID": 9, "localID": 10}, "name": "Light"},
                    {"id": {"sessionID": 9, "localID": 11}, "name": "Dark"}
                ]
            }),
        );
        records.insert(
            "fig-9-2".into(),
            json!({
                "guid": {"sessionID": 9, "localID": 2},
                "type": "VARIABLE",
                "key": "var-count-key",
                "name": "Count",
                "variableResolvedType": "FLOAT",
                "variableSetID": {"sessionID": 9, "localID": 1}
            }),
        );
        records.insert(
            "fig-9-3".into(),
            json!({
                "guid": {"sessionID": 9, "localID": 3},
                "type": "VARIABLE",
                "name": "Unlocked",
                "variableResolvedType": "BOOLEAN",
                "variableSetID": {"sessionID": 9, "localID": 1}
            }),
        );
        records.insert(
            "fig-9-4".into(),
            json!({
                "guid": {"sessionID": 9, "localID": 4},
                "type": "VARIABLE",
                "name": "Label",
                "variableResolvedType": "STRING",
                "variableSetID": {"sessionID": 9, "localID": 1}
            }),
        );

        // Interactive Component Set variants (SYMBOL records before components::import runs)
        records.insert(
            "fig-1-10".into(),
            json!({"guid": {"sessionID": 1, "localID": 10}, "type": "FRAME", "isStateGroup": true}),
        );
        records.insert(
            "fig-1-11".into(),
            json!({
                "guid": {"sessionID": 1, "localID": 11},
                "type": "SYMBOL",
                "prototypeInteractions": [
                    {
                        "event": {"interactionType": "ON_CLICK"},
                        "actions": [{
                            "connectionType": "INTERNAL_NODE",
                            "navigationType": "SWAP_STATE",
                            "transitionNodeID": {"sessionID": 1, "localID": 12},
                            "transitionType": "SMART_ANIMATE",
                            "transitionDuration": 0.25,
                            "easingType": "EASE_OUT",
                            "transitionShouldSmartAnimate": true
                        }]
                    },
                    {
                        "event": {"interactionType": "ON_HOVER", "interactionMaintained": true},
                        "actions": [{
                            "connectionType": "INTERNAL_NODE",
                            "navigationType": "CHANGE_TO",
                            "transitionNodeID": {"sessionID": 1, "localID": 13},
                            "transitionType": "DISSOLVE",
                            "transitionDuration": 0.15
                        }]
                    }
                ]
            }),
        );
        records.insert(
            "fig-1-12".into(),
            json!({
                "guid": {"sessionID": 1, "localID": 12},
                "type": "SYMBOL",
                "prototypeInteractions": [{
                    "event": {"interactionType": "ON_CLICK"},
                    "actions": [{
                        "navigationType": "SWAP_STATE",
                        "transitionNodeID": {"sessionID": 1, "localID": 11},
                        "transitionType": "INSTANT_TRANSITION"
                    }]
                }]
            }),
        );
        records.insert(
            "fig-1-13".into(),
            json!({"guid": {"sessionID": 1, "localID": 13}, "type": "SYMBOL"}),
        );

        // Screen 1 flow + CTA with SET_VARIABLE + SET_VARIABLE_MODE + CONDITIONAL
        records.insert(
            "fig-1-2".into(),
            json!({
                "guid": {"sessionID": 1, "localID": 2},
                "type": "FRAME",
                "prototypeStartingPoint": {"name": "Main", "position": "!"}
            }),
        );
        records.insert("fig-1-20".into(), json!({
            "guid": {"sessionID": 1, "localID": 20},
            "type": "FRAME",
            "prototypeInteractions": [{
                "event": {"interactionType": "ON_CLICK"},
                "actions": [
                    {
                        "connectionType": "SET_VARIABLE",
                        "targetVariable": {"id": {"assetRef": {"key": "var-count-key"}}},
                        "targetVariableData": {
                            "dataType": "EXPRESSION",
                            "value": {
                                "expressionValue": {
                                    "expressionFunction": "ADDITION",
                                    "expressionArguments": [
                                        {"dataType": "ALIAS", "value": {"alias": {"guid": {"sessionID": 9, "localID": 2}}}},
                                        {"dataType": "FLOAT", "value": {"floatValue": 1.0}}
                                    ]
                                }
                            }
                        }
                    },
                    {
                        "connectionType": "SET_VARIABLE",
                        "targetVariableID": {"sessionID": 9, "localID": 4},
                        "targetVariableData": {
                            "dataType": "EXPRESSION",
                            "value": {
                                "expressionValue": {
                                    "expressionFunction": "ADDITION",
                                    "expressionArguments": [
                                        {"dataType": "STRING", "value": {"textValue": "Step: "}},
                                        {"dataType": "STRING", "value": {"textValue": "Ready"}}
                                    ]
                                }
                            }
                        }
                    },
                    {
                        "connectionType": "CONDITIONAL",
                        "conditionalActions": [
                            {
                                "condition": {
                                    "dataType": "EXPRESSION",
                                    "value": {
                                        "expressionValue": {
                                            "expressionFunction": "GREATER_THAN_OR_EQUAL",
                                            "expressionArguments": [
                                                {"dataType": "ALIAS", "value": {"alias": {"guid": {"sessionID": 9, "localID": 2}}}},
                                                {"dataType": "FLOAT", "value": {"floatValue": 2.0}}
                                            ]
                                        }
                                    }
                                },
                                "actions": [
                                    {
                                        "connectionType": "SET_VARIABLE",
                                        "targetVariableID": {"sessionID": 9, "localID": 3},
                                        "targetVariableData": {"dataType": "BOOLEAN", "value": {"boolValue": true}}
                                    },
                                    {
                                        "connectionType": "INTERNAL_NODE",
                                        "navigationType": "NAVIGATE",
                                        "transitionNodeID": {"sessionID": 1, "localID": 3},
                                        "transitionType": "INSTANT_TRANSITION",
                                        "transitionResetInteractiveComponents": true
                                    }
                                ]
                            },
                            {
                                "actions": [
                                    {
                                        "connectionType": "SET_VARIABLE_MODE",
                                        "targetVariableSetID": {"sessionID": 9, "localID": 1},
                                        "targetVariableModeID": {"sessionID": 9, "localID": 11}
                                    }
                                ]
                            }
                        ]
                    }
                ]
            }]
        }));

        // Overlay A swaps to Overlay B; LinkBtn opens safe external URL
        records.insert(
            "fig-1-4".into(),
            json!({
                "guid": {"sessionID": 1, "localID": 4},
                "type": "FRAME",
                "prototypeInteractions": [{
                    "event": {"interactionType": "ON_CLICK"},
                    "actions": [{
                        "connectionType": "INTERNAL_NODE",
                        "navigationType": "SWAP",
                        "transitionNodeID": {"sessionID": 1, "localID": 5},
                        "transitionType": "DISSOLVE",
                        "transitionDuration": 0.2,
                        "overlayRelativePosition": {"x": 16.0, "y": 24.0}
                    }]
                }]
            }),
        );
        records.insert(
            "fig-1-21".into(),
            json!({
                "guid": {"sessionID": 1, "localID": 21},
                "type": "FRAME",
                "prototypeInteractions": [{
                    "event": {"interactionType": "ON_CLICK"},
                    "actions": [{
                        "connectionType": "URL",
                        "connectionURL": "https://figma.com/proto/1509?node-id=1-2",
                        "openUrlInNewTab": true
                    }]
                }]
            }),
        );

        let installed = install_fig_prototype(&mut doc, &records);
        assert!(
            installed.notes.is_empty(),
            "unexpected fallback notes: {:?}",
            installed.notes
        );
        assert_eq!(installed.schema_floor, 37);

        // Populate component set + designSystem variables just as fig.rs does after install_fig_prototype
        doc.nodes.get_mut("fig-1-10").unwrap().component_set = true;
        for (vid, state_val) in [
            ("fig-1-11", "Off"),
            ("fig-1-12", "On"),
            ("fig-1-13", "Hover"),
        ] {
            doc.nodes.get_mut(vid).unwrap().component =
                Some(Box::new(crate::components::Component {
                    slots: Default::default(),
                    variants: BTreeMap::from([("State".into(), state_val.into())]),
                    properties: Default::default(),
                    ..Default::default()
                }));
        }
        doc.design_system = Some(serde_json::from_value(json!({
            "collections": {"theme-set": {"name": "Theme", "modes": ["Light", "Dark"], "defaultMode": "Light"}},
            "variables": {
                "fig-9-2": {"name": "Count", "collection": "theme-set", "kind": "number", "values": {"Light": 0.0, "Dark": 0.0}},
                "fig-9-3": {"name": "Unlocked", "collection": "theme-set", "kind": "boolean", "values": {"Light": false, "Dark": false}},
                "fig-9-4": {"name": "Label", "collection": "theme-set", "kind": "string", "values": {"Light": "", "Dark": ""}}
            }
        })).unwrap());
        doc.schema_version = installed.schema_floor;
        assert!(doc.validate().is_ok(), "{:?}", doc.validate());

        let proto = doc.prototype.as_ref().unwrap();
        let v1_events = &proto.interactions["fig-1-11"];
        assert_eq!(v1_events[0].actions[0].kind, "change-to");
        assert_eq!(v1_events[0].actions[0].target.as_deref(), Some("fig-1-12"));
        assert_eq!(
            v1_events[0].actions[0].transition_should_smart_animate,
            Some(true)
        );
        assert_eq!(v1_events[1].trigger, "while-hovering");
        assert_eq!(v1_events[1].actions[0].kind, "change-to");
        assert_eq!(v1_events[1].actions[0].target.as_deref(), Some("fig-1-13"));
        assert_eq!(
            v1_events[1].end_actions.as_ref().unwrap()[0].kind,
            "change-to"
        );
        assert_eq!(
            v1_events[1].end_actions.as_ref().unwrap()[0]
                .target
                .as_deref(),
            Some("fig-1-11")
        );

        let swap = &proto.interactions["fig-1-4"][0].actions[0];
        assert_eq!(swap.kind, "swap-overlay");
        assert_eq!(swap.target.as_deref(), Some("fig-1-5"));
        assert_eq!(swap.transition_style.as_deref(), Some("dissolve"));
        assert_eq!(swap.overlay_position.as_ref().unwrap().x, Some(16.0));

        let link = &proto.interactions["fig-1-21"][0].actions[0];
        assert_eq!(link.kind, "open-link");
        assert_eq!(
            link.url.as_deref(),
            Some("https://figma.com/proto/1509?node-id=1-2")
        );
        assert_eq!(link.open_in_new_tab, Some(true));

        let cta_actions = &proto.interactions["fig-1-20"][0].actions;
        assert_eq!(cta_actions[0].kind, "set-variable");
        assert!(cta_actions[0].expression.is_some());
        assert_eq!(cta_actions[2].kind, "if");
        let then_actions = cta_actions[2].then_actions.as_ref().unwrap();
        assert_eq!(then_actions[1].kind, "navigate");
        assert_eq!(
            then_actions[1].transition_reset_interactive_components,
            Some(true)
        );
        let else_actions = cta_actions[2].else_actions.as_ref().unwrap();
        assert_eq!(else_actions[0].kind, "set-variable");
        assert_eq!(
            else_actions[0].target_variable_set_id.as_deref(),
            Some("theme-set")
        );
        assert_eq!(
            else_actions[0].target_variable_mode_id.as_deref(),
            Some("Dark")
        );

        let encoded =
            crate::binfmt::encode_authored_json(&serde_json::to_string(&doc).unwrap()).unwrap();
        let reopened = crate::binfmt::decode(&encoded).unwrap();
        assert_eq!(reopened.prototype, doc.prototype);
    }

    #[test]
    fn unsafe_urls_and_unsupported_runtime_actions_stay_receipts_with_clear_notes() {
        let mut doc = frames();
        let mut records = BTreeMap::new();
        records.insert("fig-1-2".into(), json!({
            "guid": {"sessionID": 1, "localID": 2},
            "prototypeInteractions": [
                {"event": {"interactionType": "ON_CLICK"}, "actions": [{"connectionType": "URL", "connectionURL": "javascript:alert(1)"}]},
                {"event": {"interactionType": "ON_CLICK"}, "actions": [{"connectionType": "URL", "connectionURL": "data:text/html,<script>alert(1)</script>"}]},
                {"event": {"interactionType": "ON_CLICK"}, "actions": [{"connectionType": "URL", "connectionURL": "file:///etc/passwd"}]},
                {"event": {"interactionType": "ON_CLICK"}, "actions": [{"connectionType": "UPDATE_MEDIA_RUNTIME", "mediaAction": "SET_PLAYBACK_RATE", "mediaPlaybackRate": 2.0}]},
                {"event": {"interactionType": "ON_CLICK"}, "actions": [{"navigationType": "CHANGE_TO", "transitionNodeID": {"sessionID": 1, "localID": 3}}]}
            ]
        }));
        let installed = install_fig_prototype(&mut doc, &records);
        assert!(doc.prototype.is_none());
        assert_eq!(installed.schema_floor, 1);
        assert!(!installed.notes.is_empty());
        assert!(
            installed
                .notes
                .iter()
                .any(|n| n.contains("unsafe or unsupported URL scheme"))
        );
        assert!(
            installed
                .notes
                .iter()
                .any(|n| n.contains("media runtime action is unsupported"))
        );
        assert!(
            installed
                .notes
                .iter()
                .any(|n| n.contains("change-to target is not a component variant"))
        );
        let stored: Vec<Value> =
            serde_json::from_str(doc.nodes["fig-1-2"].bindings.get("prototypeFlow").unwrap())
                .unwrap();
        assert_eq!(stored.len(), 5);
        assert_eq!(stored[0]["connectionType"], "URL");
        assert_eq!(stored[3]["connectionType"], "UPDATE_MEDIA_RUNTIME");
    }
}
