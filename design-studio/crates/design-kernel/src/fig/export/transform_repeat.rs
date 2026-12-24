use super::repeat_modifier::encode_repeat_modifier;
use super::{has_fig_node_binding, is_fig_source_doc};
use crate::math::{Point, Transform};
use crate::scene::{Document, Node};
use serde_json::Value;
use std::collections::BTreeMap;

pub(super) fn is_fig_source_text_path(doc: &Document, node: &Node) -> bool {
    node.text_path.as_deref().is_some_and(|tp| tp.normal == 0.0)
        && is_fig_source_doc(doc)
        && has_fig_node_binding(doc, node, "figTextPathStart")
}

pub(super) fn is_fig_source_repeat(doc: &Document, node: &Node) -> bool {
    node.repeat.is_some()
        && is_fig_source_doc(doc)
        && (has_fig_node_binding(doc, node, "figSourceTransformRepeat")
            || has_fig_node_binding(doc, node, "figTransformModifiers"))
}

fn parse_fig_transform_modifiers(raw: &str) -> Option<Vec<Value>> {
    if raw.len() > 32 * 1024 {
        return None;
    }
    let value: Value = serde_json::from_str(raw).ok()?;
    let array = value.as_array()?;
    if array.is_empty() || array.len() > 16 || array.iter().any(|item| !item.is_object()) {
        return None;
    }
    let mut modifiers = array.clone();
    for modifier in &mut modifiers {
        if modifier["type"] == "REPEAT"
            && modifier["repeatType"] == "LINEAR"
            && let Some((x, y)) = crate::fig::canvas_assembly::scalar_repeat_offset(modifier)
        {
            modifier["offset"] = serde_json::json!({ "x": x, "y": y });
        }
    }
    Some(modifiers)
}

/// Undo the parent-space lift applied to the outer repeat when a Figma
/// TRANSFORM host owns a second modifier. Offsets are vectors in the host's
/// local space, so only the linear part applies (pivot also subtracts the
/// host translation because it is a point).
fn localize_repeat(
    transform: Transform,
    repeat: &crate::repeat::Repeat,
) -> Option<crate::repeat::Repeat> {
    let [a, b, c, d, tx, ty] = transform.0;
    let det = a * d - b * c;
    if !det.is_finite() || det.abs() < 1e-12 {
        return None;
    }
    let apply_inverse =
        |x: f64, y: f64| -> (f64, f64) { ((d * x - c * y) / det, (-b * x + a * y) / det) };
    let (dx, dy) = apply_inverse(repeat.translation.x, repeat.translation.y);
    let (px, py) = apply_inverse(repeat.pivot.x - tx, repeat.pivot.y - ty);
    if ![dx, dy, px, py]
        .into_iter()
        .all(|v| v.is_finite() && v.abs() <= 1e7)
    {
        return None;
    }
    Some(crate::repeat::Repeat {
        translation: Point::new(dx, dy),
        pivot: Point::new(px, py),
        ..repeat.clone()
    })
}

/// Modifiers for a host group imported from Figma `TRANSFORM`. Prefer the
/// bounded source receipt so exact axes/order/units survive untouched; older
/// imports without the receipt reconstruct local-space modifiers from the
/// mapped repeat on the host and single child.
pub(super) fn fig_transform_modifiers(doc: &Document, node: &Node) -> Option<Vec<Value>> {
    if !is_fig_source_doc(doc)
        || node.kind != "group"
        || node.component.is_some()
        || node.instance.is_some()
        || node.component_set
        || node.boolean_operation.is_some()
    {
        return None;
    }
    if let Some(modifiers) = crate::interop::sketch_binding(doc, node, "figTransformModifiers")
        .and_then(parse_fig_transform_modifiers)
    {
        return Some(modifiers);
    }
    let mut modifiers = Vec::new();
    if node.children.len() == 1
        && let Some(child) = node.children.first().and_then(|id| doc.nodes.get(id))
        && has_fig_node_binding(doc, child, "figSourceTransformRepeat")
        && let Some(repeat) = child.repeat.as_deref()
    {
        modifiers.push(encode_repeat_modifier(repeat));
    }
    if has_fig_node_binding(doc, node, "figSourceTransformRepeat")
        && let Some(repeat) = node.repeat.as_deref()
        && let Some(local) = localize_repeat(node.transform, repeat)
    {
        modifiers.push(encode_repeat_modifier(&local));
    }
    (!modifiers.is_empty()).then_some(modifiers)
}

pub(super) fn is_fig_source_transform(doc: &Document, node: &Node) -> bool {
    fig_transform_modifiers(doc, node).is_some()
}

pub(super) fn fig_variant_order(
    doc: &Document,
    node: &Node,
    variants: &BTreeMap<String, String>,
) -> Vec<String> {
    let mut order = Vec::new();
    if let Some(raw) = crate::interop::sketch_binding(doc, node, "figVariantOrder")
        && raw.len() <= 32 * 1024
        && let Ok(keys) = serde_json::from_str::<Vec<String>>(raw)
    {
        for key in keys {
            if variants.contains_key(&key) && !order.contains(&key) {
                order.push(key);
            }
        }
    }
    for key in variants.keys() {
        if !order.contains(key) {
            order.push(key.clone());
        }
    }
    order
}
