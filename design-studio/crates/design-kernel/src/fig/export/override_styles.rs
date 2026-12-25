//! FIG instance style-reference overrides, including Sketch composite layer
//! styles stored on `styleRefs.fills` that carry only stroke/effect parts.
use super::{StyleParts, guid_json};
use crate::fig::Error;
use crate::scene::Node;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashMap};

pub(super) fn encode(
    style_parts: &HashMap<String, StyleParts>,
    target: &Node,
    refs: &BTreeMap<String, String>,
    path: &str,
    out: &mut Map<String, Value>,
) -> Result<(), Error> {
    let unsupported = |field: &str| {
        Error::Unsupported(format!(
            "FIG cannot preserve component override {path}.{field} style"
        ))
    };
    let mut fill_link: Option<(u32, u32)> = None;
    let mut stroke_link: Option<(u32, u32)> = None;
    let mut effect_link: Option<(u32, u32)> = None;
    let mut text_link: Option<(u32, u32)> = None;
    let mut clear_fills = false;

    if let Some(id) = refs.get("fills") {
        let parts = style_parts.get(id).ok_or_else(|| unsupported("fills"))?;
        // Sketch stores its composite layer styles on `styleRefs.fills`
        // even when the shared style has no fills and only carries a
        // border (or effect). Export that as an explicit empty fill list
        // plus the stroke/effect part style links below instead of
        // rejecting the override.
        if let Some(gid) = parts.fill {
            fill_link = Some(gid);
        } else if parts.stroke.is_none() && parts.effect.is_none() {
            return Err(unsupported("fills"));
        }
        if !refs.contains_key("strokes")
            && let Some(gid) = parts.stroke
        {
            stroke_link = Some(gid);
        }
        if !refs.contains_key("effects")
            && let Some(gid) = parts.effect
        {
            effect_link = Some(gid);
        }
        if parts.fill.is_none() {
            clear_fills = true;
        }
    }
    if let Some(id) = refs.get("strokes") {
        let parts = style_parts.get(id).ok_or_else(|| unsupported("strokes"))?;
        stroke_link = Some(
            parts
                .stroke
                .or(parts.fill)
                .ok_or_else(|| unsupported("strokes"))?,
        );
    }
    if let Some(id) = refs.get("effects") {
        let parts = style_parts.get(id).ok_or_else(|| unsupported("effects"))?;
        effect_link = Some(parts.effect.ok_or_else(|| unsupported("effects"))?);
    }
    if let Some(id) = refs.get("textStyle") {
        let parts = style_parts
            .get(id)
            .ok_or_else(|| unsupported("textStyle"))?;
        text_link = Some(parts.text.ok_or_else(|| unsupported("textStyle"))?);
    }

    // A fills override whose shared style has no fill part clears the
    // template's own fills. Do not clobber an explicit `fills` override
    // encoded earlier for the same instance override record.
    if clear_fills && !out.contains_key("fillPaints") {
        out.insert("fillPaints".into(), Value::Array(Vec::new()));
    }

    for field in ["fills", "strokes", "effects", "textStyle"] {
        let link = match field {
            "fills" => fill_link,
            "strokes" => stroke_link,
            "effects" => effect_link,
            "textStyle" => text_link,
            _ => None,
        };
        if let Some(gid) = link {
            let (id_key, link_key) = match field {
                "fills" => ("styleIdForFill", "inheritFillStyleID"),
                "strokes" => ("styleIdForStrokeFill", "inheritStrokeStyleID"),
                "effects" => ("styleIdForEffect", "inheritEffectStyleID"),
                "textStyle" => ("styleIdForText", "inheritTextStyleID"),
                _ => unreachable!(),
            };
            out.insert(id_key.into(), json!({ "guid": guid_json(gid) }));
            out.insert(link_key.into(), guid_json(gid));
            if field == "strokes" {
                out.insert("inheritFillStyleIDForStroke".into(), guid_json(gid));
            }
        } else if target.style_refs.contains_key(field) {
            // A removed style reference detaches the template style.
            // `styleIdFor*` is a StyleId record; `inherit*` is a bare GUID.
            let (id_key, link_key) = match field {
                "fills" => ("styleIdForFill", "inheritFillStyleID"),
                "strokes" => ("styleIdForStrokeFill", "inheritStrokeStyleID"),
                "effects" => ("styleIdForEffect", "inheritEffectStyleID"),
                "textStyle" => ("styleIdForText", "inheritTextStyleID"),
                _ => unreachable!(),
            };
            out.insert(id_key.into(), json!({ "guid": guid_json((0, 0)) }));
            out.insert(link_key.into(), guid_json((0, 0)));
            if field == "strokes" {
                out.insert("inheritFillStyleIDForStroke".into(), guid_json((0, 0)));
            }
        }
    }
    Ok(())
}
