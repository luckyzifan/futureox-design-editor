use super::Op;

/// Ops that can move siblings inside an autolayout parent.
pub(super) fn relayouts_siblings(op: &Op) -> bool {
    matches!(
        op,
        Op::ApplyFacet { .. } | Op::ClearFacet { .. } | Op::Resize { .. }
    )
}

pub(super) fn op_targets(op: &Op) -> Vec<&str> {
    match op {
        Op::SetName { .. } => Vec::new(), // names do not rasterize
        Op::SetVisible { id, .. }
        | Op::SetOpacity { id, .. }
        | Op::SetTransform { id, .. }
        | Op::Resize { id, .. }
        | Op::ApplyFacet { id, .. }
        | Op::ClearFacet { id, .. } => vec![id],
        Op::InsertNode { node, .. } => vec![node.id.as_str()],
        Op::RemoveNode { id } => vec![id],
        Op::ReorderChild { parent, .. } => vec![parent],
        // Same footprint as the node itself. Parent lists are not rewritten,
        // so this is not a structural reorder of siblings.
        Op::UpdateNodeContent { id, .. } => vec![id],
    }
}
