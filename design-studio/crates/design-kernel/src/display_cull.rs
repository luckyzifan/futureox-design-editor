//! Reject plain primitives before per-node geometry preparation.
//!
//! The predicate is the existing early leaf proof: a width/height box with no
//! effects, strokes, children, or generated paths, expanded by the same two
//! device pixels. Nodes that fail the proof are prepared exactly as before.
use crate::geometry_support::axis_box;
use crate::math::{Rect, Transform};
use crate::scene::{Document, Node};

#[derive(Clone, Copy)]
pub(crate) struct PlainBox {
    transform: Transform,
    width: f64,
    height: f64,
}

pub(crate) fn classify(doc: &Document, children: &[String]) -> Vec<Option<PlainBox>> {
    children
        .iter()
        .map(|id| doc.nodes.get(id).and_then(plain_box))
        .collect()
}

fn plain_box(node: &Node) -> Option<PlainBox> {
    // Generated geometry, effects and strokes can extend past the local box
    // or change the early-reject padding. Leave those on the ordinary walk.
    if !node.children.is_empty()
        || node.vector_brush.is_some()
        || node.dynamic_stroke.is_some()
        || node.path_offset != 0.
        || node.derived_path.is_some()
        || node.network.is_some()
        || node.vector_geometry.is_some()
        || node.arc.is_some()
        || node.effects.iter().any(|effect| effect.visible)
        || node.strokes.iter().any(|stroke| stroke.visible)
        || !matches!(
            node.kind.as_str(),
            "slice" | "frame" | "section" | "rectangle" | "ellipse" | "line"
        )
        || !node.width.is_finite()
        || !node.height.is_finite()
        || node.width < 0.
        || node.height < 0.
    {
        return None;
    }
    Some(PlainBox {
        transform: node.transform,
        width: node.width,
        height: node.height,
    })
}

/// `true` only when the ordinary early reject would also discard this leaf.
pub(crate) fn outside_guard(plain: &PlainBox, parent: Transform, guard: Rect) -> bool {
    let Some(bounds) = axis_box(parent.concat(plain.transform), plain.width, plain.height) else {
        return false;
    };
    bounds.expand(2).intersect(guard).empty()
}

/// A single paintless identity pass-through frame does not establish a new
/// analytic composition domain. Use its sole non-mask child as the paint root,
/// while retaining the frame in the authored scene and interaction hierarchy.
pub(crate) fn neutral_analytic_roots<'a>(doc: &'a Document, roots: &'a [String]) -> Option<&'a [String]> {
    let [id] = roots else { return None };
    let n = doc.nodes.get(id)?;
    let [child] = n.render_children() else { return None };
    if n.kind == "frame" && n.visible && n.opacity == 1.
        && n.blend == "pass-through" && n.transform.0 == Transform::default().0
        && !n.clip && !n.mask && n.mask_chain.is_none() && doc.mask_child(n).is_none()
        && !doc.nodes.get(child)?.mask && n.boolean_operation.is_none()
        && n.fills.is_empty() && n.strokes.is_empty() && n.effects.is_empty()
        && n.layout.is_none() && n.component.is_none() && n.instance.is_none()
        && n.spatial.is_none() && n.repeat.is_none() && n.paint_projection.is_none()
        && n.projected_inset_stroke.is_none() && n.bindings.is_empty()
        && n.style_refs.is_empty() && n.variable_modes.is_empty()
        && n.layout_grid.is_none() && n.layout_grids.is_empty()
    { Some(n.render_children()) } else { None }
}
