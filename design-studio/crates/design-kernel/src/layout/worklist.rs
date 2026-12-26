use crate::{scene::Document, sketch_smart_layout::SmartLayoutCache};
use std::collections::BTreeSet;

/// Preserve page and child order without copying keys on every stack push.
/// Only the completed post-order list needs to outlive the immutable borrow.
pub(super) fn order_roots(doc: &Document, roots: Option<&BTreeSet<String>>, out: &mut Vec<String>) {
    let mut stack = Vec::new();
    for page in &doc.pages {
        for id in &page.children {
            if roots.is_some_and(|roots| !roots.contains(id)) {
                continue;
            }
            stack.push((id, false));
            while let Some((current, expanded)) = stack.pop() {
                if expanded {
                    out.push(current.clone());
                    continue;
                }
                stack.push((current, true));
                if let Some(node) = doc.nodes.get(current) {
                    stack.extend(node.children.iter().rev().map(|child| (child, false)));
                }
            }
        }
    }
}

/// Geometry and text metrics may change on every pass. Membership uses only
/// the fixed topology, node kind and available layout models for this solve.
/// Convergence is still checked over *all* nodes in the original scope.
pub(super) struct LayoutWork<'a> {
    pub parents: Vec<&'a String>,
    pub bottom_up: Vec<&'a String>,
}

impl<'a> LayoutWork<'a> {
    pub fn new(
        doc: &Document,
        ordered: &'a [String],
        smart: &SmartLayoutCache,
        reflow_smart: bool,
    ) -> Self {
        let mut parents = Vec::new();
        let mut bottom_up = Vec::new();
        for id in ordered {
            let node = &doc.nodes[id];
            if !node.children.is_empty() && node.kind != "section" {
                parents.push(id);
            }
            if node.kind == "text"
                || node.layout.is_some()
                || (reflow_smart && smart.active_axis(id).is_some())
            {
                bottom_up.push(id);
            }
        }
        Self { parents, bottom_up }
    }
}
