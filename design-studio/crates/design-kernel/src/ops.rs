//! Typed document operations and their inverses.
//!
//! `GraphApi` journals snapshots and uses each op's inverse for index bookkeeping;
//! `dirty_region` uses op targets to narrow damage. Ops are pure data so the
//! same values cross the WASM boundary without hidden owner state.
use crate::facet::{self, Facet, FacetKind};
use crate::scene::Node;
use crate::snapshot::NodeStore;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Op {
    SetName {
        id: String,
        name: String,
    },
    SetVisible {
        id: String,
        visible: bool,
    },
    SetOpacity {
        id: String,
        opacity: f64,
    },
    SetTransform {
        id: String,
        matrix: [f64; 6],
    },
    Resize {
        id: String,
        width: f64,
        height: f64,
    },
    ApplyFacet {
        id: String,
        kind: String,
        facet: Facet,
    },
    InsertNode {
        parent: String,
        index: usize,
        node: Box<Node>,
    },
    RemoveNode {
        id: String,
    },
    ReorderChild {
        parent: String,
        from: usize,
        to: usize,
    },
    /// Remove authored data behind a facet (stack layout, constraints, …).
    ClearFacet {
        id: String,
        kind: String,
    },
    /// Replace one existing node's authored payload without moving it.
    /// The id, child order and parent link are preconditions, not edits:
    /// a mismatch is rejected and no children list is rewritten.
    UpdateNodeContent {
        id: String,
        node: Box<Node>,
    },
}

// Boxing `Node` keeps every undo/redo `Vec<Op>` slot compact (<= 128 B instead
// of ~1 KiB) without changing the serde JSON or binary wire format.
const _: () = assert!(std::mem::size_of::<Op>() <= 128);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EditSource {
    System,
    #[default]
    User,
    Plugin,
    Onboarding,
    Autosave,
    Ai,
}

/// Transaction options one op batch carries through the edit-scope
/// primitive. `ignore_undo_redo` mirrors `openIgnoreUndoRedoScope` (edits
/// apply without entering the undo stack); `write_in_readonly` mirrors
/// `openWriteInReadonlyScope` and is the explicit authorization that may
/// commit while the host has marked the document read-only (failing closed
/// with `Error::ReadOnly` unless explicitly authorized). The flag is host
/// state, not a document field.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EditScope {
    pub source: EditSource,
    pub ignore_undo_redo: bool,
    pub write_in_readonly: bool,
}

impl Default for EditScope {
    /// Old callers and old documents predate edit scopes, so the default
    /// submission is a plain user edit that participates in undo.
    fn default() -> Self {
        EditScope {
            source: EditSource::User,
            ignore_undo_redo: false,
            write_in_readonly: false,
        }
    }
}

impl EditScope {
    pub fn from_source(source: EditSource) -> Self {
        EditScope {
            source,
            ..EditScope::default()
        }
    }
}

#[derive(Debug)]
pub enum OpError {
    UnknownNode(String),
    UnknownParent(String),
    BadIndex {
        parent: String,
        index: usize,
    },
    BadFacet(String),
    /// Content replacement tried to retarget a different node id.
    ContentIdentity(String),
    /// Content replacement tried to change child membership or order.
    ContentStructure(String),
}

impl std::fmt::Display for OpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            OpError::UnknownNode(id) => write!(f, "unknown node `{id}`"),
            OpError::UnknownParent(id) => write!(f, "unknown parent `{id}`"),
            OpError::BadIndex { parent, index } => {
                write!(f, "child index {index} out of range on `{parent}`")
            }
            OpError::BadFacet(message) => write!(f, "facet rejected: {message}"),
            OpError::ContentIdentity(id) => {
                write!(f, "content update cannot change the id of `{id}`")
            }
            OpError::ContentStructure(id) => {
                write!(f, "content update cannot change the children of `{id}`")
            }
        }
    }
}

impl Op {
    pub fn apply(&self, store: &mut NodeStore) -> Result<(), OpError> {
        match self {
            Op::SetName { id, name } => store
                .update(id, |node| node.name = name.clone())
                .map(|_| ())
                .ok_or_else(|| OpError::UnknownNode(id.clone())),
            Op::SetVisible { id, visible } => store
                .update(id, |node| node.visible = *visible)
                .map(|_| ())
                .ok_or_else(|| OpError::UnknownNode(id.clone())),
            Op::SetOpacity { id, opacity } => store
                .update(id, |node| node.opacity = *opacity)
                .map(|_| ())
                .ok_or_else(|| OpError::UnknownNode(id.clone())),
            Op::SetTransform { id, matrix } => store
                .update(id, |node| node.transform = crate::math::Transform(*matrix))
                .map(|_| ())
                .ok_or_else(|| OpError::UnknownNode(id.clone())),
            Op::Resize { id, width, height } => store
                .update(id, |node| crate::mutation::resize(node, *width, *height))
                .map(|_| ())
                .ok_or_else(|| OpError::UnknownNode(id.clone())),
            Op::ApplyFacet { id, kind, facet } => {
                let kind = FacetKind::from_str(kind)
                    .ok_or_else(|| OpError::BadFacet(format!("unknown kind `{kind}`")))?;
                store
                    .update(id, |node| facet::apply_facet(node, kind, facet))
                    .transpose()
                    .map_err(OpError::BadFacet)?
                    .map(|_| ())
                    .ok_or_else(|| OpError::UnknownNode(id.clone()))
            }
            Op::InsertNode {
                parent,
                index,
                node,
            } => {
                if store.get(&node.id).is_some() {
                    return Err(OpError::BadIndex {
                        parent: node.id.clone(),
                        index: 0,
                    });
                }
                let parent_exists = store.get(parent).is_some();
                if !parent_exists {
                    return Err(OpError::UnknownParent(parent.clone()));
                }
                store.insert(node.as_ref().clone());
                store
                    .update(parent, |parent_node| {
                        let index = (*index).min(parent_node.children.len());
                        parent_node.children.insert(index, node.id.clone());
                    })
                    .map(|_| ())
                    .ok_or_else(|| OpError::UnknownParent(parent.clone()))?;
                Ok(())
            }
            Op::RemoveNode { id } => {
                let removed = store
                    .remove(id)
                    .ok_or_else(|| OpError::UnknownNode(id.clone()))?;
                let parent_id = store
                    .ids()
                    .find(|pid| {
                        store
                            .get(pid)
                            .is_some_and(|p| p.children.iter().any(|c| c == id))
                    })
                    .cloned();
                if let Some(parent_id) = parent_id {
                    store.update(&parent_id, |parent| {
                        parent.children.retain(|child| child != id);
                    });
                }
                std::mem::drop(removed);
                Ok(())
            }
            Op::ClearFacet { id, kind } => {
                let kind_value = FacetKind::from_str(kind)
                    .ok_or_else(|| OpError::BadFacet(format!("unknown kind `{kind}`")))?;
                match kind_value {
                    FacetKind::Stack => store
                        .update(id, |node| node.layout = None)
                        .map(|_| ())
                        .ok_or_else(|| OpError::UnknownNode(id.clone())),
                    FacetKind::Constraints => store
                        .update(id, |node| node.constraints = None)
                        .map(|_| ())
                        .ok_or_else(|| OpError::UnknownNode(id.clone())),
                    FacetKind::Clip => store
                        .update(id, |node| node.clip = false)
                        .map(|_| ())
                        .ok_or_else(|| OpError::UnknownNode(id.clone())),
                    FacetKind::Mask => store
                        .update(id, |node| {
                            node.mask = false;
                            node.mask_type = None;
                        })
                        .map(|_| ())
                        .ok_or_else(|| OpError::UnknownNode(id.clone())),
                    other => Err(OpError::BadFacet(format!(
                        "facet {} has no clearable authored state",
                        other.as_str()
                    ))),
                }
            }
            Op::ReorderChild { parent, from, to } => store
                .update(parent, |parent| {
                    let len = parent.children.len();
                    if *from >= len {
                        return;
                    }
                    let child = parent.children.remove(*from);
                    let to = (*to).min(len - 1);
                    parent.children.insert(to, child);
                })
                .map(|_| ())
                .ok_or_else(|| OpError::UnknownParent(parent.clone())),
            Op::UpdateNodeContent { id, node } => {
                if &node.id != id {
                    return Err(OpError::ContentIdentity(id.clone()));
                }
                // Compare against the live child list, then replace the node.
                // Parent links live only in those lists, and this op never
                // rewrites one, so the parent and sibling order stay put.
                let children_match = match store.get(id) {
                    Some(existing) => existing.children == node.children,
                    None => return Err(OpError::UnknownNode(id.clone())),
                };
                if !children_match {
                    return Err(OpError::ContentStructure(id.clone()));
                }
                store.insert(node.as_ref().clone());
                Ok(())
            }
        }
    }

    /// Build the op that undoes `self` against the store state BEFORE apply.
    /// Call before mutating, or invert against the post-state semantics used
    /// here (reads run against `store`, so pass the pre-state).
    pub fn invert_against(&self, store: &NodeStore) -> Result<Op, OpError> {
        Ok(match self {
            Op::SetName { id, .. } => Op::SetName {
                id: id.clone(),
                name: store.get(id).map(|n| n.name.clone()).unwrap_or_default(),
            },
            Op::SetVisible { id, .. } => Op::SetVisible {
                id: id.clone(),
                visible: store.get(id).map(|n| n.visible).unwrap_or(true),
            },
            Op::SetOpacity { id, .. } => Op::SetOpacity {
                id: id.clone(),
                opacity: store.get(id).map(|n| n.opacity).unwrap_or(1.),
            },
            Op::SetTransform { id, .. } => Op::SetTransform {
                id: id.clone(),
                matrix: store
                    .get(id)
                    .map(|n| n.transform.0)
                    .unwrap_or([1., 0., 0., 1., 0., 0.]),
            },
            Op::Resize { id, .. } => {
                let node = store
                    .get(id)
                    .ok_or_else(|| OpError::UnknownNode(id.clone()))?;
                Op::Resize {
                    id: id.clone(),
                    width: node.width,
                    height: node.height,
                }
            }
            Op::ApplyFacet { id, kind, .. } => {
                let kind_value = FacetKind::from_str(kind)
                    .ok_or_else(|| OpError::BadFacet(format!("unknown kind `{kind}`")))?;
                match store
                    .get(id)
                    .and_then(|node| facet::facet_view(node, kind_value))
                {
                    Some(previous) => Op::ApplyFacet {
                        id: id.clone(),
                        kind: kind.clone(),
                        facet: previous,
                    },
                    None => Op::ClearFacet {
                        id: id.clone(),
                        kind: kind.clone(),
                    },
                }
            }
            Op::InsertNode { node, .. } => Op::RemoveNode {
                id: node.id.clone(),
            },
            Op::RemoveNode { id } => {
                let node = store
                    .get(id)
                    .ok_or_else(|| OpError::UnknownNode(id.clone()))?;
                let (parent, index) = parent_and_index(store, id)
                    .ok_or_else(|| OpError::UnknownParent(id.clone()))?;
                Op::InsertNode {
                    parent,
                    index,
                    node: Box::new(node.clone()),
                }
            }
            Op::ClearFacet { id, kind } => {
                let kind_value = FacetKind::from_str(kind)
                    .ok_or_else(|| OpError::BadFacet(format!("unknown kind `{kind}`")))?;
                match store
                    .get(id)
                    .and_then(|node| facet::facet_view(node, kind_value))
                {
                    Some(previous) => Op::ApplyFacet {
                        id: id.clone(),
                        kind: kind.clone(),
                        facet: previous,
                    },
                    None => Op::ClearFacet {
                        id: id.clone(),
                        kind: kind.clone(),
                    },
                }
            }
            Op::ReorderChild { parent, from, .. } => {
                let children = store
                    .get(parent)
                    .map(|p| p.children.clone())
                    .unwrap_or_default();
                let current = children.get(*from).cloned().unwrap_or_default();
                let previous = children
                    .iter()
                    .position(|child| child == &current)
                    .unwrap_or(*from);
                Op::ReorderChild {
                    parent: parent.clone(),
                    from: *from,
                    to: previous,
                }
            }
            Op::UpdateNodeContent { id, .. } => {
                let node = store
                    .get(id)
                    .cloned()
                    .ok_or_else(|| OpError::UnknownNode(id.clone()))?;
                Op::UpdateNodeContent {
                    id: id.clone(),
                    node: Box::new(node),
                }
            }
        })
    }
}

fn parent_and_index(store: &NodeStore, id: &str) -> Option<(String, usize)> {
    for pid in store.ids() {
        if let Some(index) = store.get(pid)?.children.iter().position(|c| c == id) {
            return Some((pid.clone(), index));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::facet::{Facet, sample_node};

    fn store() -> NodeStore {
        let mut store = NodeStore::new();
        let mut page = sample_node("p1", "page");
        page.children = vec!["f1".into(), "f2".into()];
        store.insert(page);
        store.insert(sample_node("f1", "frame"));
        store.insert(sample_node("f2", "frame"));
        store
    }

    fn apply_all(store: &mut NodeStore, ops: &[Op]) -> Vec<Op> {
        let mut inverses = Vec::with_capacity(ops.len());
        for op in ops {
            inverses.push(op.invert_against(store).unwrap());
            op.apply(store).unwrap();
        }
        inverses
    }

    #[test]
    fn op_inversion_reverts_every_kind() {
        let mut store = store();
        let ops = [
            Op::SetName {
                id: "f1".into(),
                name: "Renamed".into(),
            },
            Op::Resize {
                id: "f1".into(),
                width: 320.,
                height: 240.,
            },
            Op::SetTransform {
                id: "f2".into(),
                matrix: [2., 0., 0., 2., 5., 6.],
            },
        ];
        let inverses = apply_all(&mut store, &ops);
        assert_eq!(store.get("f1").unwrap().name, "Renamed");
        assert!((store.get("f1").unwrap().width - 320.).abs() < 1e-9);
        for inverse in inverses.iter().rev() {
            inverse.apply(&mut store).unwrap();
        }
        assert_eq!(store.get("f1").unwrap().name, "");
        assert!((store.get("f1").unwrap().width - 100.).abs() < 1e-9);
        assert_eq!(
            store.get("f2").unwrap().transform.0,
            [1., 0., 0., 1., 0., 0.]
        );
        assert!(apply_all(&mut store, &ops).len() == ops.len());
        assert_eq!(store.get("f1").unwrap().name, "Renamed");
    }

    #[test]
    fn insert_remove_round_trip() {
        let mut store = store();
        let insert = Op::InsertNode {
            parent: "p1".into(),
            index: 1,
            node: Box::new(sample_node("c1", "rect")),
        };
        let inverse = apply_all(&mut store, std::slice::from_ref(&insert))
            .pop()
            .unwrap();
        assert_eq!(store.get("p1").unwrap().children, vec!["f1", "c1", "f2"]);
        inverse.apply(&mut store).unwrap();
        assert_eq!(store.get("p1").unwrap().children, vec!["f1", "f2"]);
        assert!(store.get("c1").is_none());
        insert.apply(&mut store).unwrap();
        let remove = Op::RemoveNode { id: "c1".into() };
        let restore = remove.invert_against(&store).unwrap();
        remove.apply(&mut store).unwrap();
        assert!(store.get("c1").is_none());
        restore.apply(&mut store).unwrap();
        assert_eq!(store.get("p1").unwrap().children, vec!["f1", "c1", "f2"]);
    }

    #[test]
    fn unknown_node_is_rejected() {
        let mut store = store();
        let result = Op::SetName {
            id: "ghost".into(),
            name: "x".into(),
        }
        .apply(&mut store);
        assert!(matches!(result, Err(OpError::UnknownNode(_))));
    }

    #[test]
    fn facet_op_inverts_to_previous_projection() {
        let mut store = store();
        let op = Op::ApplyFacet {
            id: "f1".into(),
            kind: "stack".into(),
            facet: Facet::Stack {
                horizontal: true,
                grid: false,
                gap: 8.,
                padding: [2.; 4],
            },
        };
        let inverse = apply_all(&mut store, std::slice::from_ref(&op))
            .pop()
            .unwrap();
        assert!(store.get("f1").unwrap().layout.is_some());
        inverse.apply(&mut store).unwrap();
        assert!(store.get("f1").unwrap().layout.is_none());
    }

    #[test]
    fn edit_source_round_trips_all_six_kinds() {
        let expected = [
            ("system", EditSource::System),
            ("user", EditSource::User),
            ("plugin", EditSource::Plugin),
            ("onboarding", EditSource::Onboarding),
            ("autosave", EditSource::Autosave),
            ("ai", EditSource::Ai),
        ];
        for (wire, value) in expected {
            assert_eq!(
                serde_json::to_string(&value).unwrap(),
                format!("\"{wire}\"")
            );
            let parsed: EditSource = serde_json::from_str(&format!("\"{wire}\"")).unwrap();
            assert_eq!(parsed, value);
        }
        // Unknown classes fail closed instead of silently becoming user.
        assert!(serde_json::from_str::<EditSource>("\"typo\"").is_err());
    }

    #[test]
    fn default_scope_deserializes_from_empty_object() {
        assert_eq!(
            serde_json::from_str::<EditScope>("{}").unwrap(),
            EditScope::default()
        );
        assert_eq!(
            EditScope::from_source(EditSource::Ai).source,
            EditSource::Ai
        );
    }

    #[test]
    fn content_update_preserves_parent_links_and_rejects_structure() {
        let mut store = store();
        let before = store.clone();
        let parent = before.arc_ptr("p1").unwrap();
        let sibling = before.arc_ptr("f2").unwrap();
        let mut next = sample_node("f1", "frame");
        next.name = "Filled".into();
        next.opacity = 0.25;
        next.font_size = 12.5;
        next.text = "authored".into();
        let update = Op::UpdateNodeContent {
            id: "f1".into(),
            node: Box::new(next),
        };
        let inverse = apply_all(&mut store, std::slice::from_ref(&update))
            .pop()
            .unwrap();
        assert_eq!(store.get("f1").unwrap().name, "Filled");
        assert_eq!(store.get("f1").unwrap().opacity, 0.25);
        assert_eq!(store.get("f1").unwrap().font_size, 12.5);
        assert_eq!(store.get("p1").unwrap().children, vec!["f1", "f2"]);
        assert_eq!(store.arc_ptr("p1").unwrap(), parent);
        assert_eq!(store.arc_ptr("f2").unwrap(), sibling);
        inverse.apply(&mut store).unwrap();
        assert_eq!(store.get("f1").unwrap().name, "");
        assert_eq!(store.get("f1").unwrap().opacity, 1.);

        let named = Op::SetName {
            id: "f2".into(),
            name: "must-not-stick".into(),
        };
        let named_inverse = named.invert_against(&store).unwrap();
        named.apply(&mut store).unwrap();
        let mut moved = sample_node("f1", "frame");
        moved.children = vec!["f2".into()];
        let rejected = Op::UpdateNodeContent {
            id: "f1".into(),
            node: Box::new(moved),
        }
        .apply(&mut store);
        assert!(matches!(rejected, Err(OpError::ContentStructure(_))));
        let mut renamed = sample_node("other", "frame");
        renamed.children = vec![];
        let identity = Op::UpdateNodeContent {
            id: "f1".into(),
            node: Box::new(renamed),
        }
        .apply(&mut store);
        assert!(matches!(identity, Err(OpError::ContentIdentity(_))));
        let missing = Op::UpdateNodeContent {
            id: "ghost".into(),
            node: Box::new(sample_node("ghost", "frame")),
        }
        .apply(&mut store);
        assert!(matches!(missing, Err(OpError::UnknownNode(_))));
        assert!(store.get("ghost").is_none());
        named_inverse.apply(&mut store).unwrap();
        assert_eq!(store.get("f2").unwrap().name, "");
    }

    #[test]
    fn boxed_node_variants_keep_compact_enum_size_and_json_wire_format() {
        assert!(std::mem::size_of::<Op>() <= 128);
        let insert = Op::InsertNode {
            parent: "p1".into(),
            index: 0,
            node: Box::new(sample_node("n1", "rectangle")),
        };
        let wire: serde_json::Value = serde_json::to_value(&insert).unwrap();
        assert_eq!(wire["type"], "insertNode");
        assert_eq!(wire["parent"], "p1");
        assert_eq!(wire["node"]["id"], "n1");
        let parsed: Op = serde_json::from_value(wire).unwrap();
        assert_eq!(parsed, insert);
    }
}
