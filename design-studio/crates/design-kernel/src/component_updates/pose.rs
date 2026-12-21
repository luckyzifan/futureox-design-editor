//! A document-pose proof over the derivation owner's already validated model.
//! This does not authorize pixel/geometry cache reuse. Render invalidation and
//! fresh affine rasterization still consume the ordinary changed document.
use super::topology::{
    ParentLookup, TopologyIndex, ancestors, borrowed_parents,
    connector_targets_transformed_subtree_scan,
};
use crate::{
    editing::DocumentPatch,
    layout::{self, Flow, SizeMode},
    scene::{Document, Node},
};
use std::collections::BTreeSet;

const MAX_POSE_SCRATCH_BYTES: usize = 65_536;

fn has_active_bindings(n: &Node) -> bool {
    n.bindings
        .keys()
        .any(|k| crate::design_system::valid_property(k))
}
fn dependency_free(n: &Node) -> bool {
    n.component.is_none()
        && !n.component_set
        && n.component_key.is_none()
        && n.instance.is_none()
        && n.instance_origin.is_none()
        && n.boolean_operation.is_none()
        && !has_active_bindings(n)
        && n.style_refs.is_empty()
        && n.variable_modes.is_empty()
        && n.repeat.is_none()
        && n.text_path.is_none()
        && n.connector.is_none()
        && n.board.is_none()
        && n.spatial.is_none()
        && !n.auto_corners
        && n.path_offset == 0.
}
fn ordinary(doc: &Document, n: &Node) -> bool {
    dependency_free(n)
        && !crate::sketch_smart_layout::has_model(doc, n)
        && n.layout.as_ref().is_none_or(|l| l.mode == Flow::None)
        && n.sizing
            .as_ref()
            .is_none_or(|s| s.width == SizeMode::Fixed && s.height == SizeMode::Fixed)
}
/// Placement of a component, not a generated layer inside one. Child geometry
/// is already resident. A later rigid edit does not change the component id,
/// overrides, or child-local layout, and full resolution rebuilds those
/// children identically. Slots, nested layers, and definitions do not qualify.
fn top_level_instance(n: &Node) -> bool {
    n.instance
        .as_ref()
        .is_some_and(|spec| spec.slot_contents.is_empty())
        && n.instance_origin.is_none()
        && n.component.is_none()
        && !n.component_set
        && n.boolean_operation.is_none()
        && !has_active_bindings(n)
        && n.style_refs.is_empty()
        && n.variable_modes.is_empty()
        && n.repeat.is_none()
        && n.text_path.is_none()
        && n.connector.is_none()
        && n.board.is_none()
        && n.spatial.is_none()
        && !n.auto_corners
        && n.path_offset == 0.
}
/// The moved node may keep children, effects, masks and its own flow. Those do
/// not rewrite its transform when width and height stay put. Ancestors still
/// use `ordinary`: an auto-layout parent would reflow this node.
fn pose_subject(n: &Node) -> bool {
    dependency_free(n) || top_level_instance(n)
}
pub(super) fn transform_only_with(
    old: &Node,
    next: &Node,
    scratch: &mut (Vec<u8>, Vec<u8>),
) -> Result<bool, String> {
    if old.derived_path.is_some()
        || next.derived_path.is_some()
        || old.repeat_origin.is_some()
        || next.repeat_origin.is_some()
    {
        return Ok(false);
    }
    // Fast-reject common non-pose edits (resize, opacity, visibility, reparent)
    // before cloning `old` or serializing canonical JSON.
    if old.id != next.id
        || old.kind != next.kind
        || old.name != next.name
        || old.visible != next.visible
        || old.width.to_bits() != next.width.to_bits()
        || old.height.to_bits() != next.height.to_bits()
        || old.opacity.to_bits() != next.opacity.to_bits()
        || old.children != next.children
    {
        return Ok(false);
    }
    // These wire-skipped scalars can hide a signed-zero change. All other
    // authored values use their exact canonical JSON, including -0 and f64.
    if old.path_offset.to_bits() != next.path_offset.to_bits()
        || old.corner_radius.to_bits() != next.corner_radius.to_bits()
        || old.strokes.len() != next.strokes.len()
        || old.effects.len() != next.effects.len()
        || old
            .strokes
            .iter()
            .zip(&next.strokes)
            .any(|(a, b)| a.dash_offset.to_bits() != b.dash_offset.to_bits())
        || old
            .effects
            .iter()
            .zip(&next.effects)
            .any(|(a, b)| a.motion_angle.to_bits() != b.motion_angle.to_bits())
    {
        return Ok(false);
    }
    let mut candidate = old.clone();
    candidate.transform = next.transform;
    scratch.0.clear();
    scratch.1.clear();
    serde_json::to_writer(&mut scratch.0, &candidate).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut scratch.1, next).map_err(|e| e.to_string())?;
    let equal = scratch.0 == scratch.1;
    if scratch.0.capacity() > MAX_POSE_SCRATCH_BYTES {
        scratch.0 = Vec::new();
    }
    if scratch.1.capacity() > MAX_POSE_SCRATCH_BYTES {
        scratch.1 = Vec::new();
    }
    Ok(equal)
}

fn ancestors_eligible(doc: &Document, patch: &DocumentPatch, parents: &impl ParentLookup) -> bool {
    let candidate = |id: &str| {
        patch
            .nodes
            .get(id)
            .and_then(Option::as_ref)
            .unwrap_or(&doc.nodes[id])
    };
    for id in patch.nodes.keys() {
        for (index, anc) in ancestors(id, parents).into_iter().enumerate() {
            let node = candidate(anc);
            let parent = parents.parent_of(anc).map(candidate);
            let fixed = layout::pose_constraint_fixed(node, parent, parent.is_none());
            // Ancestors with flow would recompute this node's local transform.
            // The moved node's own flow only places its children from its size.
            let allowed = if index == 0 {
                pose_subject(node)
            } else {
                ordinary(doc, node)
            };
            if !allowed || !fixed {
                return false;
            }
        }
    }
    true
}

#[cfg(test)]
pub(super) fn eligible(doc: &Document, patch: &DocumentPatch) -> Result<bool, String> {
    let mut scratch = (Vec::new(), Vec::new());
    eligible_with(doc, patch, None, &mut scratch)
}

pub(super) fn eligible_with(
    doc: &Document,
    patch: &DocumentPatch,
    topology: Option<&TopologyIndex>,
    scratch: &mut (Vec<u8>, Vec<u8>),
) -> Result<bool, String> {
    // New schemas must explicitly extend this proof. Changing dimensions,
    // topology, or a dependency that full resolution would rewrite still
    // retains the authoritative resolver. An unrelated connector, text path,
    // repeat, board, mask, prototype or slot does not.
    if doc.schema_version > 38
        || !patch.fields.is_empty()
        || patch.nodes.is_empty()
        || patch.nodes.len() > 16
        || !doc.animations.is_empty()
    {
        return Ok(false);
    }
    if doc.schema_version >= 38 {
        let has_auto = match topology {
            Some(index) => index.has_auto_corners(),
            None => doc.nodes.values().any(|n| n.auto_corners),
        };
        if has_auto {
            return Ok(false);
        }
    }
    for (id, next) in &patch.nodes {
        let (Some(old), Some(next)) = (doc.nodes.get(id), next) else {
            return Ok(false);
        };
        let linear_same = old.transform.0[..4]
            .iter()
            .zip(next.transform.0)
            .all(|(a, b)| a.to_bits() == b.to_bits());
        let hug_text = old
            .sizing
            .as_ref()
            .is_some_and(|s| matches!(s.width, SizeMode::Hug) || matches!(s.height, SizeMode::Hug));
        let rigid_text_leaf = old.kind == "text"
            && old.children.is_empty()
            && (!hug_text || linear_same)
            && old.layout.as_ref().is_none_or(|l| l.mode == Flow::None)
            && old.sizing.as_ref().is_none_or(|s| {
                !matches!(s.width, SizeMode::Fill | SizeMode::Relative)
                    && !matches!(s.height, SizeMode::Fill | SizeMode::Relative)
            })
            && layout::would_resize_noop(next, next.width, next.height);
        if (old.kind == "text" && !rigid_text_leaf)
            || !pose_subject(next)
            || !transform_only_with(old, next, scratch)?
        {
            return Ok(false);
        }
    }
    let patched: BTreeSet<&str> = patch.nodes.keys().map(String::as_str).collect();
    if let Some(index) = topology {
        // Patched ids are not the transformed subtree. A wire outside the frame can
        // name a descendant and still has to follow the parent's world transform.
        if index.connector_targets_transformed_subtree(doc, &patched, true)
            || index.code_block_targets_any(doc, &patched)
        {
            return Ok(false);
        }
        return Ok(ancestors_eligible(doc, patch, index));
    }
    let parents = borrowed_parents(doc);
    if connector_targets_transformed_subtree_scan(doc, &patched, &parents, true) {
        return Ok(false);
    }
    for node in doc.nodes.values() {
        // Highlighting rewrites text runs of a code block's children. A
        // transform of some other node does not.
        if node
            .board
            .as_ref()
            .is_some_and(|board| board.kind == "code-block")
            && node.children.iter().any(|id| patched.contains(id.as_str()))
        {
            return Ok(false);
        }
    }
    Ok(ancestors_eligible(doc, patch, &parents))
}

#[cfg(test)]
mod tests;
