//! Playable prototype restored from a decoded FIG node-change map.
//! Field names follow the kiwi schema embedded in Figma local copies:
//! `prototypeStartingPoint` on a frame, optional page `flowStartingPoints`,
//! and `prototypeInteractions` (`interactionType`, `navigationType`,
//! `transitionNodeID`, `transitionType`, `transitionDuration`).
use crate::prototype::{Action, Flow, Interaction, OverlayPosition, Prototype};
use crate::scene::Document;
use serde_json::{Value, json};
use std::collections::BTreeMap;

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
            match playable_interaction(interaction, trigger_name, actions, &resolve) {
                Ok(event) => interactions.entry(id.clone()).or_default().push(event),
                Err(()) => {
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
    for (id, entries) in &receipts {
        if let Some(node) = doc.nodes.get_mut(id) {
            node.bindings.insert(
                "prototypeFlow".into(),
                serde_json::to_string(entries).unwrap_or_else(|_| "[]".into()),
            );
        }
    }

    let schema_floor = if interactions.is_empty() && flows.is_empty() && start_node.is_none() {
        1
    } else {
        let mut floor = 4u32;
        if !flows.is_empty() {
            floor = floor.max(35);
        }
        for events in interactions.values() {
            for event in events {
                if crate::prototype::extended_trigger(&event.trigger)
                    || event.key.is_some()
                    || event.end_actions.is_some()
                {
                    floor = floor.max(37);
                }
                for action in event
                    .actions
                    .iter()
                    .chain(event.end_actions.iter().flatten())
                {
                    if action.transition_style.is_some() {
                        floor = floor.max(20);
                    }
                    if action.easing_curve.is_some() || action.overlay_position.is_some() {
                        floor = floor.max(12);
                    }
                }
            }
        }
        floor
    };
    if !interactions.is_empty() || !flows.is_empty() || start_node.is_some() {
        doc.prototype = Some(Prototype {
            start_node,
            interactions,
            flows: (!flows.is_empty()).then_some(flows),
        });
    }
    FigPrototypeInstall {
        schema_floor,
        notes,
    }
}

struct Start {
    node: String,
    name: String,
    order: String,
}

fn resolve_node(doc: &Document, alias: &BTreeMap<String, String>, value: &Value) -> Option<String> {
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
    interaction: &Value,
    trigger_name: &str,
    actions: &[Value],
    resolve: &dyn Fn(&Value) -> Option<String>,
) -> Result<Interaction, ()> {
    let event = interaction.get("event").unwrap_or(&Value::Null);
    let maintained = event.get("interactionMaintained").and_then(Value::as_bool) == Some(true);
    let trigger = classify_trigger(trigger_name, maintained).ok_or(())?;
    let mut mapped = Vec::with_capacity(actions.len());
    for action in actions {
        mapped.push(playable_action(action, resolve)?);
    }
    if mapped.is_empty() {
        return Err(());
    }
    let key = if trigger == "key" {
        Some(prototype_key(event).ok_or(())?)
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
            None => return Err(()),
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

fn playable_action(
    action: &Value,
    resolve: &dyn Fn(&Value) -> Option<String>,
) -> Result<Action, ()> {
    let connection = action
        .get("connectionType")
        .or_else(|| action.get("connection"))
        .and_then(Value::as_str)
        .unwrap_or("INTERNAL_NODE");
    if connection == "BACK" {
        return styled(
            Action {
                kind: "back".into(),
                ..Action::default()
            },
            action,
        );
    }
    if connection == "CLOSE" {
        return Ok(Action {
            kind: "close-overlay".into(),
            ..Action::default()
        });
    }
    if connection != "INTERNAL_NODE" && connection != "NONE" {
        return Err(());
    }
    let navigation = action
        .get("navigationType")
        .or_else(|| action.get("navigation"))
        .and_then(Value::as_str)
        .unwrap_or("NAVIGATE");
    let kind = match navigation {
        "NAVIGATE" => "navigate",
        "OVERLAY" => "overlay",
        "SCROLL_TO" => "scroll-to",
        _ => return Err(()),
    };
    let destination = action
        .get("transitionNodeID")
        .or_else(|| action.get("destinationId"))
        .or_else(|| action.get("destinationID"))
        .ok_or(())?;
    let target = resolve(destination).ok_or(())?;
    let mut mapped = styled(
        Action {
            kind: kind.into(),
            target: Some(target),
            ..Action::default()
        },
        action,
    )?;
    if kind == "overlay" {
        if let Some(position) = action.get("overlayRelativePosition") {
            let x = position.get("x").and_then(Value::as_f64).ok_or(())?;
            let y = position.get("y").and_then(Value::as_f64).ok_or(())?;
            if !x.is_finite() || !y.is_finite() || x.abs() > 1e7 || y.abs() > 1e7 {
                return Err(());
            }
            mapped.overlay_position = Some(OverlayPosition {
                origin: "manual".into(),
                x: Some(x),
                y: Some(y),
                padding: 0.,
                background: true,
            });
        }
    }
    Ok(mapped)
}

fn styled(mut action: Action, source: &Value) -> Result<Action, ()> {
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
        None | Some("SMART_ANIMATE" | "MAGIC_MOVE") => None,
        Some("INSTANT_TRANSITION" | "INSTANT") => Some("none"),
        Some("DISSOLVE" | "FADE") => Some("dissolve"),
        Some("SLIDE_FROM_LEFT") => Some("slide-left"),
        Some("SLIDE_FROM_RIGHT") => Some("slide-right"),
        Some("SLIDE_FROM_TOP") => Some("slide-top"),
        Some("SLIDE_FROM_BOTTOM") => Some("slide-bottom"),
        Some(_) => return Err(()),
    };
    let duration = source.get("transitionDuration").or_else(|| {
        source
            .get("transition")
            .and_then(|value| value.get("duration"))
    });
    let duration_ms = match duration.and_then(Value::as_f64) {
        None => 0,
        Some(seconds) => seconds_to_ms(seconds).ok_or(())?,
    };
    action.transition_style = matches!(action.kind.as_str(), "navigate" | "back")
        .then(|| style.map(str::to_string))
        .flatten();
    action.duration_ms = if style == Some("none") {
        0
    } else {
        duration_ms
    };
    if style != Some("none")
        && let Some(kind) = source.get("easingType").and_then(Value::as_str)
    {
        action.easing_curve = Some(easing_curve(kind).ok_or(())?.to_string());
    }
    Ok(action)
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
        "LINEAR" => "linear",
        "EASE_IN" | "IN_CUBIC" => "ease-in",
        "OUT_CUBIC" | "EASE_OUT" => "ease-out",
        "INOUT_CUBIC" | "EASE_IN_AND_OUT" | "EASE_IN_OUT" => "ease-in-out",
        "SPRING" | "GENTLE_SPRING" => "spring",
        _ => return None,
    })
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
    json!({
        "trigger": trigger,
        "destinationId": action.get("transitionNodeID").and_then(guid_text),
        "navigation": action.get("navigationType").and_then(Value::as_str),
        "transition": action.get("transitionType").and_then(Value::as_str),
        "duration": action.get("transitionDuration").and_then(Value::as_f64),
    })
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
}
