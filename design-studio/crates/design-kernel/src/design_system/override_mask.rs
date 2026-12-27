//! Component override binding mask calculation.
//! Keeps unrelated leaf variable bindings live on compound overrides while
//! masking fields removed or superseded by structural and shared-style overrides.
use super::{DesignSystem, Modes, is_non_variable_binding_key, value_in_with_collection};
use crate::scene::Node;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

fn diff(base: &Value, next: &Value, path: &str, out: &mut BTreeSet<String>) {
    match (base, next) {
        (Value::Object(base), Value::Object(next)) => {
            for (key, value) in next {
                let child = format!("{path}.{key}");
                match base.get(key) {
                    Some(base_value) => diff(base_value, value, &child, out),
                    None => {
                        out.insert(child);
                    }
                }
            }
            for key in base.keys() {
                if !next.contains_key(key) {
                    out.insert(format!("{path}.{key}"));
                }
            }
        }
        (Value::Array(base), Value::Array(next)) => {
            if base.len() != next.len() {
                out.insert(path.to_owned());
            } else {
                for (index, (base_value, value)) in base.iter().zip(next).enumerate() {
                    diff(base_value, value, &format!("{path}.{index}"), out);
                }
            }
        }
        _ => {
            if base != next {
                out.insert(path.to_owned());
            }
        }
    }
}

fn paint_slot_exists(paints: &[crate::scene::Paint], tail_after_prefix: &str) -> bool {
    let mut parts = tail_after_prefix.split('.');
    let Some(index) = parts.next().and_then(|p| p.parse::<usize>().ok()) else {
        return false;
    };
    let Some(paint) = paints.get(index) else {
        return false;
    };
    match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some("color" | "opacity"), None, None, None) => true,
        (Some("stops"), Some(stop_idx), Some("color"), None) => {
            stop_idx.parse::<usize>().is_ok_and(|s| s < paint.stops.len())
        }
        _ => false,
    }
}

fn stroke_slot_exists(strokes: &[crate::scene::Stroke], tail_after_prefix: &str) -> bool {
    let mut parts = tail_after_prefix.split('.');
    let Some(index) = parts.next().and_then(|p| p.parse::<usize>().ok()) else {
        return false;
    };
    let Some(stroke) = strokes.get(index) else {
        return false;
    };
    match (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) {
        (Some("width"), None, None, None, None) => true,
        (Some("paint"), Some("color" | "opacity"), None, None, None) => true,
        (Some("paint"), Some("stops"), Some(stop_idx), Some("color"), None) => stop_idx
            .parse::<usize>()
            .is_ok_and(|s| s < stroke.paint.stops.len()),
        _ => false,
    }
}

fn effect_slot_exists(effects: &[crate::scene::Effect], tail_after_prefix: &str) -> bool {
    let Some((index, tail)) = tail_after_prefix.split_once('.') else {
        return false;
    };
    let Some(effect) = index.parse::<usize>().ok().and_then(|i| effects.get(i)) else {
        return false;
    };
    if tail.starts_with("glass.") {
        effect.glass.is_some()
    } else if tail.starts_with("noise.") || (tail == "amount" && effect.kind == "noise") {
        effect.noise.is_some()
    } else if tail.starts_with("texture.") {
        effect.texture.is_some()
    } else {
        true
    }
}

fn mask_style_ref_domains(
    n: &Node,
    refs: &serde_json::Map<String, Value>,
    system: Option<&DesignSystem>,
    out: &mut BTreeSet<String>,
) {
    let Some(system) = system else {
        return;
    };
    if let Some(id) = refs.get("fills").and_then(Value::as_str)
        && let Some(shared) = system.styles.get(id)
        && shared.kind == "paint"
    {
        if let Ok(paints) = serde_json::from_value::<Vec<crate::scene::Paint>>(shared.value.clone())
        {
            for path in n.bindings.keys() {
                if let Some(rest) = path.strip_prefix("fills.")
                    && !paint_slot_exists(&paints, rest)
                {
                    out.insert(path.clone());
                }
            }
        }
        if !shared.strokes.is_empty() {
            for path in n.bindings.keys() {
                if let Some(rest) = path.strip_prefix("strokes.")
                    && !stroke_slot_exists(&shared.strokes, rest)
                {
                    out.insert(path.clone());
                }
            }
        }
        if !shared.effects.is_empty() {
            for path in n.bindings.keys() {
                if let Some(rest) = path.strip_prefix("effects.")
                    && !effect_slot_exists(&shared.effects, rest)
                {
                    out.insert(path.clone());
                }
            }
        }
    }
    if let Some(id) = refs.get("strokes").and_then(Value::as_str)
        && let Some(shared) = system.styles.get(id)
        && shared.kind == "paint"
    {
        if !shared.strokes.is_empty() {
            for path in n.bindings.keys() {
                if let Some(rest) = path.strip_prefix("strokes.")
                    && !stroke_slot_exists(&shared.strokes, rest)
                {
                    out.insert(path.clone());
                }
            }
        } else if let Ok(paints) =
            serde_json::from_value::<Vec<crate::scene::Paint>>(shared.value.clone())
        {
            for path in n.bindings.keys() {
                if let Some(rest) = path.strip_prefix("strokes.") {
                    let mut parts = rest.split('.');
                    let Some(idx) = parts.next().and_then(|p| p.parse::<usize>().ok()) else {
                        out.insert(path.clone());
                        continue;
                    };
                    let valid = match (parts.next(), parts.next(), parts.next(), parts.next()) {
                        (Some("width"), None, None, None) => idx < paints.len(),
                        (Some("paint"), Some("color" | "opacity"), None, None) => {
                            idx < paints.len()
                        }
                        (Some("paint"), Some("stops"), Some(s), Some("color")) => paints
                            .get(idx)
                            .is_some_and(|p| s.parse::<usize>().is_ok_and(|si| si < p.stops.len())),
                        _ => false,
                    };
                    if !valid {
                        out.insert(path.clone());
                    }
                }
            }
        }
    }
    if let Some(id) = refs.get("effects").and_then(Value::as_str)
        && let Some(shared) = system.styles.get(id)
        && shared.kind == "effect"
        && let Ok(effects) =
            serde_json::from_value::<Vec<crate::scene::Effect>>(shared.value.clone())
    {
        for path in n.bindings.keys() {
            if let Some(rest) = path.strip_prefix("effects.")
                && !effect_slot_exists(&effects, rest)
            {
                out.insert(path.clone());
            }
        }
    }
    if let Some(id) = refs.get("layoutGrids").and_then(Value::as_str)
        && let Some(shared) = system.styles.get(id)
        && shared.kind == "grid"
        && let Ok(grids) =
            serde_json::from_value::<Vec<crate::scene::LayoutGrid>>(shared.value.clone())
    {
        for path in n.bindings.keys() {
            if let Some(rest) = path.strip_prefix("layoutGrids.")
                && !rest
                    .split('.')
                    .next()
                    .and_then(|p| p.parse::<usize>().ok())
                    .is_some_and(|i| i < grids.len())
            {
                out.insert(path.clone());
            }
        }
    }
    if let Some(id) = refs.get("textStyle").and_then(Value::as_str)
        && let Some(shared) = system.styles.get(id)
        && shared.kind == "text"
        && shared.value.get("includeColor").and_then(Value::as_bool) != Some(false)
        && shared
            .value
            .get("color")
            .and_then(Value::as_str)
            .is_some_and(|c| !c.is_empty())
    {
        // Shared text style replaces `n.fills` with a single solid paint (no stops).
        for path in n.bindings.keys() {
            if let Some(rest) = path.strip_prefix("fills.")
                && rest != "0.color"
                && rest != "0.opacity"
            {
                out.insert(path.clone());
            }
        }
    }
}

fn override_leaf_value<'a>(fields: &'a BTreeMap<String, Value>, path: &str) -> Option<&'a Value> {
    let mut parts = path.split('.');
    let mut current = fields.get(parts.next()?)?;
    for part in parts {
        if let Ok(index) = part.parse::<usize>() {
            current = current.get(index)?;
        } else {
            current = current.get(part)?;
        }
    }
    Some(current)
}

/// Exact leaf paths explicitly changed by a component override map, relative
/// to the node before overrides are applied. Compound overrides keep unrelated
/// variable bindings live (for example overriding fill opacity must not freeze
/// a bound fill color), while structural and shared-style changes block the
/// superseded field.
pub(crate) fn override_binding_mask(
    n: &Node,
    fields: &BTreeMap<String, Value>,
    system: Option<&DesignSystem>,
    _modes: &Modes,
) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for (key, value) in fields {
        let base = match key.as_str() {
            "fills" => serde_json::to_value(&n.fills).ok(),
            "strokes" => serde_json::to_value(&n.strokes).ok(),
            "effects" => serde_json::to_value(&n.effects).ok(),
            "layout" => serde_json::to_value(&n.layout).ok(),
            "textStyle" => serde_json::to_value(&n.text_style).ok(),
            "sizing" => serde_json::to_value(&n.sizing).ok(),
            "radii" => serde_json::to_value(&n.radii).ok(),
            "strokeWeights" => serde_json::to_value(&n.stroke_weights).ok(),
            "textRuns" => serde_json::to_value(&n.text_runs).ok(),
            "styleRefs" => {
                if !fields.contains_key("bindings")
                    && let Some(refs) = value.as_object()
                {
                    mask_style_ref_domains(n, refs, system, &mut out);
                }
                continue;
            }
            "bindings" | "variableModes" | "swapComponent" | "propertyValues" => {
                continue;
            }
            _ => {
                out.insert(key.clone());
                continue;
            }
        };
        match base {
            Some(base) => diff(&base, value, key, &mut out),
            None => {
                out.insert(key.clone());
            }
        }
    }
    if let Some(system) = system {
        let override_bindings = match fields.get("bindings") {
            Some(value) => serde_json::from_value::<BTreeMap<String, String>>(value.clone()).ok(),
            None => None,
        };
        let bindings = override_bindings.as_ref().unwrap_or(&n.bindings);
        let stale: Vec<String> = out
            .iter()
            .filter(|path| {
                if is_non_variable_binding_key(path) {
                    return false;
                }
                let Some(var_id) = bindings.get(*path) else {
                    return false;
                };
                let Some(override_value) = override_leaf_value(fields, path) else {
                    return false;
                };
                let Some(variable) = system.variables.get(var_id) else {
                    return false;
                };
                let Some(collection) = system.collections.get(&variable.collection) else {
                    return false;
                };
                collection.modes.iter().any(|mode| {
                    let mut selection = BTreeMap::new();
                    selection.insert(variable.collection.clone(), mode.clone());
                    value_in_with_collection(
                        system,
                        Some(variable.collection.as_str()),
                        var_id,
                        &selection,
                    )
                    .is_ok_and(|resolved| &resolved == override_value)
                })
            })
            .cloned()
            .collect();
        for path in stale {
            out.remove(&path);
        }
    }
    out
}
