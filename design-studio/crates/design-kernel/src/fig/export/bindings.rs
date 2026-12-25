use super::{Error, color_json, guid_json, parse_color_rgba};
use crate::scene::{Document, Node, Paint};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};

pub(super) fn var_alias(guid: (u32, u32), resolved: &str) -> Value {
    json!({
        "dataType": "ALIAS",
        "resolvedDataType": resolved,
        "value": { "alias": { "guid": guid_json(guid) } },
    })
}

pub(super) fn attach_color_binding(
    bindings: &BTreeMap<String, String>,
    key: &str,
    var_guids: &HashMap<String, (u32, u32)>,
    encoded: &mut Value,
) {
    let Some(obj) = encoded.as_object_mut() else {
        return;
    };
    if let Some(var_id) = bindings.get(key)
        && let Some(&vgid) = var_guids.get(var_id)
    {
        obj.insert("colorVar".into(), var_alias(vgid, "COLOR"));
    }
}

/// Paint/effect bindings on an instance override are carried by the encoded
/// paints and effects themselves; only scalar bindings need a consumption map.
pub(super) fn override_bindings_attached(
    bindings: &BTreeMap<String, String>,
    fields: &BTreeMap<String, Value>,
) -> bool {
    !bindings.is_empty()
        && bindings.keys().all(|key| {
            (key.starts_with("effects.") && fields.contains_key("effects"))
                || (key.starts_with("fills.") && fields.contains_key("fills"))
                || (key.starts_with("strokes.")
                    && (fields.contains_key("strokes") || fields.contains_key("strokeWeights")))
        })
}

/// Attach paint-opacity and gradient-stop variables to an encoded FIG paint.
/// `prefix` is the authored binding path prefix (`fills.0`, `strokes.0.paint`).
pub(super) fn attach_paint_bindings(
    doc: &Document,
    bindings: &BTreeMap<String, String>,
    prefix: &str,
    paint: &Paint,
    var_guids: &HashMap<String, (u32, u32)>,
    encoded: &mut Value,
) -> Result<(), Error> {
    let Some(obj) = encoded.as_object_mut() else {
        return Ok(());
    };
    if let Some(op_var) = bindings.get(&format!("{prefix}.opacity"))
        && let Some(&vgid) = var_guids.get(op_var)
    {
        obj.insert("opacityVar".into(), var_alias(vgid, "FLOAT"));
    }
    if !paint.stops.is_empty() {
        let has_stop_var = (0..paint.stops.len())
            .any(|j| bindings.contains_key(&format!("{prefix}.stops.{j}.color")));
        if has_stop_var {
            let mut stops_var = Vec::with_capacity(paint.stops.len());
            for (j, stop) in paint.stops.iter().enumerate() {
                let mut entry = json!({
                    "position": stop.offset.clamp(0., 1.),
                    "color": color_json(parse_color_rgba(doc, &stop.color)?),
                });
                if let Some(sv) = bindings.get(&format!("{prefix}.stops.{j}.color"))
                    && let Some(&vgid) = var_guids.get(sv)
                {
                    entry
                        .as_object_mut()
                        .unwrap()
                        .insert("colorVar".into(), var_alias(vgid, "COLOR"));
                }
                stops_var.push(entry);
            }
            obj.insert("stopsVar".into(), Value::Array(stops_var));
        }
    }
    Ok(())
}

pub(super) fn attach_effect_bindings(
    bindings: &BTreeMap<String, String>,
    index: usize,
    var_guids: &HashMap<String, (u32, u32)>,
    encoded: &mut Value,
) {
    let Some(obj) = encoded.as_object_mut() else {
        return;
    };
    for (field, fig_key, resolved) in [
        ("color", "colorVar", "COLOR"),
        ("radius", "radiusVar", "FLOAT"),
        ("spread", "spreadVar", "FLOAT"),
        ("x", "xVar", "FLOAT"),
        ("y", "yVar", "FLOAT"),
        ("amount", "amountVar", "FLOAT"),
        ("opacity", "opacityVar", "FLOAT"),
        ("glass.depth", "refractionRadiusVar", "FLOAT"),
        ("glass.splay", "reflectionDistanceVar", "FLOAT"),
        ("glass.refraction", "refractionIntensityVar", "FLOAT"),
        ("glass.dispersion", "chromaticAberrationVar", "FLOAT"),
        ("glass.lightAngle", "specularAngleVar", "FLOAT"),
        ("glass.lightIntensity", "specularIntensityVar", "FLOAT"),
        ("glass.tintColor", "tintColorVar", "COLOR"),
        ("noise.density", "densityVar", "FLOAT"),
        ("noise.noiseSize", "noiseSizeVar", "FLOAT"),
        ("texture.noiseSize", "noiseSizeVar", "FLOAT"),
    ] {
        if let Some(v) = bindings.get(&format!("effects.{index}.{field}"))
            && let Some(&vgid) = var_guids.get(v)
        {
            obj.insert(fig_key.into(), var_alias(vgid, resolved));
        }
    }
}

fn stop_path(rest: &str) -> bool {
    let (stop, suffix) = rest.split_once('.').unwrap_or((rest, ""));
    suffix == "color" && !stop.is_empty() && stop.bytes().all(|b| b.is_ascii_digit())
}

fn numeric_path(rest: &str, fields: &[&str]) -> bool {
    let (index, tail) = rest.split_once('.').unwrap_or((rest, ""));
    if index.is_empty() || !index.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    if fields.iter().any(|field| tail == *field) {
        return true;
    }
    if fields.contains(&"color")
        && let Some(stops) = tail.strip_prefix("stops.")
    {
        return stop_path(stops);
    }
    fields.iter().any(|field| {
        tail.strip_prefix(field)
            .and_then(|rest| rest.strip_prefix(".stops."))
            .is_some_and(stop_path)
    })
}

fn effect_binding_path(rest: &str) -> bool {
    let Some((index, tail)) = rest.split_once('.') else {
        return false;
    };
    !index.is_empty()
        && index.bytes().all(|byte| byte.is_ascii_digit())
        && matches!(
            tail,
            "color"
                | "radius"
                | "spread"
                | "x"
                | "y"
                | "amount"
                | "opacity"
                | "glass.depth"
                | "glass.splay"
                | "glass.refraction"
                | "glass.dispersion"
                | "glass.lightAngle"
                | "glass.lightIntensity"
                | "glass.tintColor"
                | "noise.density"
                | "noise.noiseSize"
                | "texture.noiseSize"
        )
}

/// Paint/effect binding paths that the FIG record cannot represent. Scalar
/// node bindings and legacy Sketch metadata are handled elsewhere and ignored.
pub(super) fn has_unrepresentable_paint_binding(node: &Node) -> bool {
    node.bindings.keys().any(|prop| {
        if let Some(rest) = prop.strip_prefix("fills.") {
            return !numeric_path(rest, &["color", "opacity"]);
        }
        if let Some(rest) = prop.strip_prefix("strokes.") {
            return !numeric_path(
                rest,
                &["color", "width", "paint.color", "paint.opacity", "paint"],
            );
        }
        if let Some(rest) = prop.strip_prefix("effects.") {
            return !effect_binding_path(rest);
        }
        false
    })
}
