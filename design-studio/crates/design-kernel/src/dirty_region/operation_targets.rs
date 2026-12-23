use super::Op;

/// Ops that can move siblings inside an autolayout parent.
pub(super) fn relayouts_siblings(op: &Op) -> bool {
    matches!(
        op,
        Op::ApplyFacet { .. } | Op::ClearFacet { .. } | Op::Resize { .. }
    )
}

pub(super) fn op_targets(op: &Op) -> std::option::IntoIter<&str> {
    match op {
        Op::SetName { .. } => None.into_iter(), // names do not rasterize
        Op::SetVisible { id, .. }
        | Op::SetOpacity { id, .. }
        | Op::SetTransform { id, .. }
        | Op::Resize { id, .. }
        | Op::ApplyFacet { id, .. }
        | Op::ClearFacet { id, .. } => Some(id.as_str()).into_iter(),
        Op::InsertNode { node, .. } => Some(node.id.as_str()).into_iter(),
        Op::RemoveNode { id } => Some(id.as_str()).into_iter(),
        Op::ReorderChild { parent, .. } => Some(parent.as_str()).into_iter(),
        // Same footprint as the node itself. Parent lists are not rewritten,
        // so this is not a structural reorder of siblings.
        Op::UpdateNodeContent { id, .. } => Some(id.as_str()).into_iter(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn op_targets_preserve_single_target_order_and_rename_is_empty() {
        let node = || {
            Box::new(
                serde_json::from_value(json!({
                    "id": "inserted", "kind": "rectangle", "width": 1., "height": 1.
                }))
                .unwrap(),
            )
        };
        let ops = vec![
            Op::SetName {
                id: "named".into(),
                name: "renamed".into(),
            },
            Op::SetVisible {
                id: "visible".into(),
                visible: false,
            },
            Op::SetOpacity {
                id: "opacity".into(),
                opacity: 0.5,
            },
            Op::SetTransform {
                id: "transform".into(),
                matrix: [1., 0., 0., 1., 0., 0.],
            },
            Op::Resize {
                id: "resize".into(),
                width: 2.,
                height: 3.,
            },
            Op::ApplyFacet {
                id: "facet".into(),
                kind: "clip".into(),
                facet: crate::facet::Facet::Clip { on: true },
            },
            Op::ClearFacet {
                id: "clear".into(),
                kind: "clip".into(),
            },
            Op::InsertNode {
                parent: "parent".into(),
                index: 0,
                node: node(),
            },
            Op::RemoveNode {
                id: "removed".into(),
            },
            Op::ReorderChild {
                parent: "reordered".into(),
                from: 0,
                to: 1,
            },
            Op::UpdateNodeContent {
                id: "content".into(),
                node: node(),
            },
        ];
        let targets: Vec<&str> = ops.iter().flat_map(op_targets).collect();
        assert_eq!(
            targets,
            vec![
                "visible",
                "opacity",
                "transform",
                "resize",
                "facet",
                "clear",
                "inserted",
                "removed",
                "reordered",
                "content"
            ]
        );
        let empty: std::option::IntoIter<&str> = op_targets(&ops[0]);
        assert_eq!(empty.len(), 0);
    }
}
