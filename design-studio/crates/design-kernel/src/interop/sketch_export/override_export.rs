//! Flow/tint override export helpers split out of `sketch_export.rs` to stay
//! inside that file's recorded line budget (#6039).

use crate::scene::{Document, Node, Paint};
use serde_json::{Value, json};

/// Single native Sketch flow destination for an instance's
/// `prototypeInteractions` override. Empty interactions are the explicit
/// "None" target; richer multi-event overrides have no one-flow archive form.
fn sketch_flow_destination_override(value: &Value) -> Option<String> {
    let events = value.as_array()?;
    if events.is_empty() {
        return Some(String::new());
    }
    for event in events {
        if event.get("condition").is_some() {
            continue;
        }
        if !matches!(
            event.get("trigger").and_then(Value::as_str),
            Some("click" | "hover" | "mouse-down" | "while-hovering" | "while-pressing")
        ) {
            continue;
        }
        let actions = event.get("actions")?.as_array()?;
        if actions.len() != 1 {
            continue;
        }
        let action = &actions[0];
        match action.get("kind").and_then(Value::as_str) {
            Some("back") => return Some("back".into()),
            Some("navigate") | Some("overlay") => {
                let target = action.get("target").and_then(Value::as_str)?;
                if action.get("value").and_then(Value::as_str) == Some("sketch-auto-link-right") {
                    return Some("automatic".into());
                }
                return Some(super::sketch_id(target));
            }
            _ => {}
        }
    }
    None
}

pub(super) fn prototype_flow_override(
    doc: &Document,
    component_id: &str,
    path: &str,
    owner: &Node,
    value: &Value,
) -> Option<(String, Value)> {
    let destination = sketch_flow_destination_override(value)?;
    let native_path = super::exported_override_path(doc, component_id, path, Some(owner))?;
    Some((format!("{native_path}_flowDestination"), json!(destination)))
}

pub(super) fn fill_color_override(
    doc: &Document,
    component_id: &str,
    path: &str,
    owner: &Node,
    value: &Value,
    receipt: &Value,
    images: &super::ExportedImages,
) -> Option<(String, Value)> {
    let native_path = super::exported_override_path(doc, component_id, path, Some(owner))?;
    let tint_receipt = receipt
        .get("tintColor")
        .and_then(Value::as_bool)
        == Some(true);
    let paint = serde_json::from_value::<Vec<Paint>>(value.clone())
        .ok()
        .and_then(|mut paints| {
            if tint_receipt {
                let at = paints
                    .iter()
                    .position(|paint| paint.id == super::SKETCH_INSTANCE_TINT);
                at.map(|index| paints.swap_remove(index))
                    .or_else(|| paints.drain(..).find(|paint| paint.kind == "solid"))
            } else {
                paints.drain(..).find(|paint| paint.kind == "solid")
            }
        })?;
    let mut color = super::hex_to_rgba(
        &paint.color,
        paint.opacity,
        images.color_settings.unwrap_or_default(),
    )
    .ok()?;
    if let Some(swatch) = receipt.get("swatchID").and_then(Value::as_str) {
        color["swatchID"] = json!(swatch);
    }
    Some((
        format!(
            "{native_path}_{}",
            if tint_receipt { "tintColor" } else { "fillColor" }
        ),
        color,
    ))
}
