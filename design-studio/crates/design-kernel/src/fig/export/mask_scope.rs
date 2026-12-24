use super::{Document, Node};

pub(super) fn fig_hidden_sketch_outline(node: &Node) -> bool {
    // A hidden Sketch shape mask still clips, without drawing its underpaint.
    // A visible FIG outline also clips without drawing the paint. Only convert
    // leaf shapes where the fill supplies exactly the same geometry.
    node.mask
        && node.mask_type.as_deref() == Some("shape")
        && !node.visible
        && node.opacity == 1.
        && node.children.is_empty()
        && node.boolean_operation.is_none()
        && node.component.is_none()
        && !node.component_set
        && node.instance.is_none()
        && matches!(
            node.kind.as_str(),
            "rectangle" | "ellipse" | "vector" | "polygon" | "star"
        )
        && node.fills.iter().any(|p| p.visible && p.opacity > 0.)
        && node
            .strokes
            .iter()
            .all(|s| !s.visible || s.width <= 0. || !s.paint.visible || s.paint.opacity <= 0.)
        && node.effects.iter().all(|e| !e.visible)
}

/// Only discard breaks proven inert throughout the validated hierarchy.
/// A page is a sibling scope too. Scanning each list once avoids walking the
/// same prefix for every flagged layer in a large imported document.
pub(super) fn has_active_mask_break(doc: &Document) -> bool {
    let mut unchecked = doc
        .nodes
        .values()
        .filter(|node| node.mask_chain == Some(crate::scene::MaskChain::Break))
        .count();
    if unchecked == 0 {
        return false;
    }
    let mut scopes: Vec<_> = doc
        .pages
        .iter()
        .map(|p| (p.children.as_slice(), false))
        .collect();
    while let Some((children, mut masked)) = scopes.pop() {
        for id in children {
            let Some(node) = doc.nodes.get(id) else {
                return true;
            };
            if node.mask_chain == Some(crate::scene::MaskChain::Break) {
                if node.mask || masked {
                    return true;
                }
                unchecked -= 1;
                if unchecked == 0 {
                    return false;
                }
            }
            if !node.children.is_empty() {
                scopes.push((node.children.as_slice(), masked));
            }
            masked |= node.mask;
        }
    }
    // No page witnessed the remaining breaks.
    true
}
