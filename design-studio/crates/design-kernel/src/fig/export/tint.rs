//! Preserve only a provably simple legacy Sketch instance tint as a native
//! Figma child fill override. Complex compositing must retain a loss receipt.
use crate::{color::{self, ColorSpace}, components::Overrides, interop, scene::{Document, Node, Paint}};
use serde_json::{Value, json};

fn opaque_normal_solid(paint: &Paint) -> bool {
    paint.visible && paint.kind == "solid" && paint.blend == "normal"
        && color::parse(&paint.color, ColorSpace::Srgb).is_ok_and(|(_, _, alpha)| alpha == 1.)
}

pub(super) fn simple_legacy_tint_override(
    document: &Document, placement: &Node, overrides: &Overrides,
) -> Option<(String, Value)> {
    // An opaque normal tint over a single unadorned solid shape changes only
    // its RGB, preserving coverage and original paint opacity. Do not guess
    // at blends, text runs, gradients, nested symbols or user overrides.
    let [tint] = placement.fills.as_slice() else { return None };
    let instance = placement.instance.as_ref()?;
    if tint.id != interop::SKETCH_INSTANCE_TINT || !opaque_normal_solid(tint) || tint.opacity != 1.
        || document.color_management.is_some()
        || !instance.property_values.is_empty() || !instance.slot_contents.is_empty()
        || interop::sketch_binding(document, placement, "instanceOf").is_none()
        || placement.opacity != 1. || placement.blend != "normal"
        || !placement.bindings.is_empty() || !placement.style_refs.is_empty()
        || placement.effects.iter().any(|effect| effect.visible)
        || !placement.strokes.is_empty() || placement.mask
    { return None; }
    let master = document.nodes.get(&instance.component_id)?;
    let [child_id] = master.render_children() else { return None };
    if !master.fills.is_empty() || !master.strokes.is_empty() || !master.effects.is_empty()
        || master.opacity != 1. || master.blend != "normal" || master.mask
        || !master.bindings.is_empty() || !master.style_refs.is_empty()
    { return None; }
    let child = document.nodes.get(child_id)?;
    let [fill] = child.fills.as_slice() else { return None };
    if !matches!(child.kind.as_str(), "vector" | "rectangle" | "ellipse")
        || !opaque_normal_solid(fill) || !child.render_children().is_empty()
        || child.instance.is_some() || child.mask || !child.visible
        || !child.strokes.is_empty() || !child.effects.is_empty()
        || child.opacity != 1. || child.blend != "normal"
        || !child.bindings.is_empty() || !child.style_refs.is_empty()
    { return None; }
    let mut fill = fill.clone();
    fill.color = tint.color.clone();
    let key = child.component_key.as_ref().unwrap_or(&child.id).clone();
    // Visibility/opacity overrides commute with opaque recolouring of one
    // solid child. Preserve them; all other existing override kinds are not
    // proven safe and must keep an explicit fidelity warning.
    if overrides.iter().any(|(path, fields)| {
        (path != "$root" && path != &key)
            || fields.keys().any(|field| !matches!(field.as_str(), "visible" | "opacity"))
    }) {
        return None;
    }
    Some((key, json!([fill])))
}
