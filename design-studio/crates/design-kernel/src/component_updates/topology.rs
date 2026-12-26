//! Incrementally maintained document topology and document-wide feature counts
//! owned by a resident `component_updates::State` receipt.
//!
//! Pulling parent-map maintenance, connector-subtree checks, and document-wide
//! feature predicates downward into one module lets interactive pose, reorder,
//! scoped, and nested-instance drag paths scale with the touched subtree
//! instead of rebuilding `BTreeMap<String, String>` over the full document on
//! every frame.
use crate::scene::{Document, Node};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub(super) trait ParentLookup {
    fn parent_of(&self, id: &str) -> Option<&str>;
}

impl ParentLookup for HashMap<String, String> {
    #[inline]
    fn parent_of(&self, id: &str) -> Option<&str> {
        self.get(id).map(String::as_str)
    }
}

impl ParentLookup for HashMap<&str, &str> {
    #[inline]
    fn parent_of(&self, id: &str) -> Option<&str> {
        self.get(id).copied()
    }
}

impl ParentLookup for TopologyIndex {
    #[inline]
    fn parent_of(&self, id: &str) -> Option<&str> {
        self.parents.get(id).map(String::as_str)
    }
}

#[inline]
fn is_code_block(node: &Node) -> bool {
    node.board
        .as_ref()
        .is_some_and(|board| board.kind == "code-block")
}

/// Zero-copy parent map for stateless callers that do not hold a resident
/// [`TopologyIndex`].
pub(super) fn borrowed_parents(doc: &Document) -> HashMap<&str, &str> {
    let mut parents = HashMap::with_capacity(doc.nodes.len());
    for (id, node) in &doc.nodes {
        for child in &node.children {
            parents.insert(child.as_str(), id.as_str());
        }
    }
    parents
}

/// Borrowed ancestor chain `[id, parent, grandparent, ...]` without cloning
/// node IDs. Cycle-safe without heap-allocating a visited set on ordinary trees.
pub(super) fn ancestors<'a>(id: &'a str, parents: &'a impl ParentLookup) -> Vec<&'a str> {
    let mut out = Vec::with_capacity(8);
    out.push(id);
    let mut current = id;
    let mut seen: Option<HashSet<&'a str>> = None;
    while let Some(parent) = parents.parent_of(current) {
        if let Some(set) = seen.as_mut() {
            if !set.insert(parent) {
                break;
            }
        } else if out.contains(&parent) {
            break;
        } else if out.len() == 32 {
            let mut set: HashSet<&'a str> = out.iter().copied().collect();
            if !set.insert(parent) {
                break;
            }
            seen = Some(set);
        }
        out.push(parent);
        current = parent;
    }
    out
}

fn endpoint_in_transformed_subtree(
    start: &str,
    patched: &BTreeSet<&str>,
    parents: &impl ParentLookup,
) -> bool {
    let mut current = start;
    let mut steps = 0usize;
    let mut trail = [""; 16];
    let mut seen: Option<HashSet<&str>> = None;
    loop {
        if patched.contains(current) {
            return true;
        }
        if let Some(set) = seen.as_mut() {
            if !set.insert(current) {
                return true;
            }
        } else if trail[..steps].contains(&current) {
            return true;
        } else if steps < trail.len() {
            trail[steps] = current;
            steps += 1;
        } else {
            let mut set: HashSet<&str> = trail.into_iter().collect();
            if !set.insert(current) {
                return true;
            }
            seen = Some(set);
        }
        match parents.parent_of(current) {
            Some(parent) => current = parent,
            None => return false,
        }
    }
}

fn connector_node_matches(
    node: &Node,
    patched: &BTreeSet<&str>,
    parents: &impl ParentLookup,
    include_connector_self: bool,
) -> bool {
    node.connector.as_ref().is_some_and(|connector| {
        (include_connector_self && endpoint_in_transformed_subtree(&node.id, patched, parents))
            || [
                connector.from.node_id.as_deref(),
                connector.to.node_id.as_deref(),
            ]
            .into_iter()
            .flatten()
            .any(|target| endpoint_in_transformed_subtree(target, patched, parents))
    })
}

pub(super) fn connector_targets_transformed_subtree_scan(
    doc: &Document,
    patched: &BTreeSet<&str>,
    parents: &impl ParentLookup,
    include_connector_self: bool,
) -> bool {
    if patched.is_empty() {
        return false;
    }
    doc.nodes
        .values()
        .any(|node| connector_node_matches(node, patched, parents, include_connector_self))
}

pub(super) struct TopologyIndex {
    parents: HashMap<String, String>,
    instances: HashMap<String, BTreeSet<String>>,
    connectors: HashSet<String>,
    code_blocks: HashSet<String>,
    auto_corners: usize,
    repeats: usize,
    spatials: usize,
}

#[inline]
fn topology_unchanged(old: &Node, next: &Node) -> bool {
    old.children == next.children
        && old.instance.as_ref().map(|i| &i.component_id) == next.instance.as_ref().map(|i| &i.component_id)
        && old.connector.is_some() == next.connector.is_some()
        && is_code_block(old) == is_code_block(next)
        && old.auto_corners == next.auto_corners
        && old.repeat.is_some() == next.repeat.is_some()
        && old.spatial.is_some() == next.spatial.is_some()
}

impl TopologyIndex {
    pub(super) fn new(doc: &Document) -> Self {
        let mut index = Self {
            parents: HashMap::with_capacity(doc.nodes.len()),
            instances: HashMap::new(),
            connectors: HashSet::new(),
            code_blocks: HashSet::new(),
            auto_corners: 0,
            repeats: 0,
            spatials: 0,
        };
        for (id, node) in &doc.nodes {
            index.insert_node(id, node);
        }
        index
    }

    fn insert_node(&mut self, id: &str, node: &Node) {
        if let Some(instance) = &node.instance {
            self.instances.entry(instance.component_id.clone()).or_default().insert(id.to_owned());
        }
        for child in &node.children {
            self.parents.insert(child.clone(), id.to_owned());
        }
        if node.connector.is_some() {
            self.connectors.insert(id.to_owned());
        }
        if is_code_block(node) {
            self.code_blocks.insert(id.to_owned());
        }
        if node.auto_corners {
            self.auto_corners += 1;
        }
        if node.repeat.is_some() {
            self.repeats += 1;
        }
        if node.spatial.is_some() {
            self.spatials += 1;
        }
    }

    fn remove_node(&mut self, id: &str, node: &Node) {
        if let Some(instance) = &node.instance
            && let Some(ids) = self.instances.get_mut(&instance.component_id)
        {
            ids.remove(id);
            if ids.is_empty() {
                self.instances.remove(&instance.component_id);
            }
        }
        for child in &node.children {
            if self.parents.get(child).is_some_and(|parent| parent == id) {
                self.parents.remove(child);
            }
        }
        if node.connector.is_some() {
            self.connectors.remove(id);
        }
        if is_code_block(node) {
            self.code_blocks.remove(id);
        }
        if node.auto_corners {
            self.auto_corners = self.auto_corners.saturating_sub(1);
        }
        if node.repeat.is_some() {
            self.repeats = self.repeats.saturating_sub(1);
        }
        if node.spatial.is_some() {
            self.spatials = self.spatials.saturating_sub(1);
        }
    }

    pub(super) fn instances_of(&self, master: &str) -> impl Iterator<Item = &String> {
        self.instances.get(master).into_iter().flatten()
    }

    /// Update only the affected island after a validated scoped mutation.
    /// Skips nodes whose parent-child edges and tracked feature flags are
    /// unchanged, and removes all prior edges before inserting new edges so a
    /// reparent between two affected containers never drops the new parent link.
    pub(super) fn apply_scoped_diff(
        &mut self,
        backup: &BTreeMap<String, Node>,
        doc: &Document,
        affected: &BTreeSet<String>,
    ) {
        let mut changed_ids: Vec<&str> = Vec::new();
        for id in affected {
            let old = backup.get(id);
            let next = doc.nodes.get(id);
            if let (Some(old), Some(next)) = (old, next)
                && topology_unchanged(old, next)
            {
                continue;
            }
            if let Some(old) = old {
                self.remove_node(id, old);
            }
            if next.is_some() {
                changed_ids.push(id.as_str());
            }
        }
        for id in changed_ids {
            if let Some(next) = doc.nodes.get(id) {
                self.insert_node(id, next);
            }
        }
    }

    #[inline]
    pub(super) fn has_auto_corners(&self) -> bool {
        self.auto_corners > 0
    }

    #[inline]
    pub(super) fn has_repeats(&self) -> bool {
        self.repeats > 0
    }

    #[inline]
    pub(super) fn has_spatial(&self, doc: &Document) -> bool {
        doc.schema_version >= 24 && self.spatials > 0
    }

    pub(super) fn code_block_targets_any(&self, doc: &Document, patched: &BTreeSet<&str>) -> bool {
        if patched.is_empty() || self.code_blocks.is_empty() {
            return false;
        }
        self.code_blocks.iter().any(|id| {
            doc.nodes.get(id).is_some_and(|node| {
                node.children
                    .iter()
                    .any(|child| patched.contains(child.as_str()))
            })
        })
    }

    pub(super) fn connector_targets_transformed_subtree(
        &self,
        doc: &Document,
        patched: &BTreeSet<&str>,
        include_connector_self: bool,
    ) -> bool {
        if patched.is_empty() || self.connectors.is_empty() {
            return false;
        }
        self.connectors.iter().any(|id| {
            doc.nodes.get(id).is_some_and(|node| {
                connector_node_matches(node, patched, self, include_connector_self)
            })
        })
    }

    #[cfg(test)]
    pub(super) fn assert_matches(&self, doc: &Document) {
        let fresh = Self::new(doc);
        assert_eq!(self.parents, fresh.parents, "topology parents drifted");
        assert_eq!(self.instances, fresh.instances, "component targets drifted");
        assert_eq!(
            self.connectors, fresh.connectors,
            "topology connectors drifted"
        );
        assert_eq!(
            self.code_blocks, fresh.code_blocks,
            "topology code_blocks drifted"
        );
        assert_eq!(
            self.auto_corners, fresh.auto_corners,
            "topology auto_corners drifted"
        );
        assert_eq!(self.repeats, fresh.repeats, "topology repeats drifted");
        assert_eq!(self.spatials, fresh.spatials, "topology spatials drifted");
    }
}
