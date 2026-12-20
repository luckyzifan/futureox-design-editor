use crate::scene::Document;
use foldhash::quality::RandomState as FoldRandomState;
use std::collections::HashMap;
use std::sync::Arc;

/// Private derived topology only. Ordinals never leave this immutable index,
/// so a rebuilt revision cannot accidentally consume a recycled node handle.
pub(crate) struct Parents {
    ids: Vec<Arc<str>>,
    ordinals: HashMap<Arc<str>, usize, FoldRandomState>,
    parent: Box<[usize]>,
}
const ROOT: usize = usize::MAX;
impl Parents {
    pub(crate) fn new(document: &Document) -> Self {
        let len = document.nodes.len();
        let mut ids = Vec::with_capacity(len);
        let mut ordinals = HashMap::with_capacity_and_hasher(len, FoldRandomState::default());
        for (index, id) in document.nodes.keys().enumerate() {
            let shared: Arc<str> = Arc::from(id.as_str());
            ordinals.insert(Arc::clone(&shared), index);
            ids.push(shared);
        }
        let mut parent = vec![ROOT; len].into_boxed_slice();
        for (index, node) in document.nodes.values().enumerate() {
            for child in &node.children {
                if let Some(&child) = ordinals.get(child.as_str()) {
                    parent[child] = index;
                }
            }
        }
        Self {
            ids,
            ordinals,
            parent,
        }
    }
    pub(crate) fn ancestors(&self, id: &str) -> Ancestors<'_> {
        Ancestors {
            index: self,
            next: self.ordinals.get(id).map_or(ROOT, |&i| self.parent[i]),
        }
    }
}
pub(crate) struct Ancestors<'a> {
    index: &'a Parents,
    next: usize,
}
impl<'a> Iterator for Ancestors<'a> {
    type Item = &'a str;
    fn next(&mut self) -> Option<Self::Item> {
        if self.next == ROOT {
            return None;
        }
        let at = self.next;
        self.next = self.index.parent[at];
        Some(self.index.ids[at].as_ref())
    }
}
/// Camera invalidation also accepts a temporary map from other compilers.
/// Dense parent walks hash the starting ID once, then follow integer edges.
pub(crate) trait ParentLookup {
    fn for_each_ancestor(&self, id: &str, visit: impl FnMut(&str));
}
impl ParentLookup for Parents {
    fn for_each_ancestor(&self, id: &str, mut visit: impl FnMut(&str)) {
        for id in self.ancestors(id) {
            visit(id);
        }
    }
}
impl ParentLookup for HashMap<String, String> {
    fn for_each_ancestor(&self, id: &str, mut visit: impl FnMut(&str)) {
        let mut current = self.get(id);
        while let Some(id) = current {
            visit(id);
            current = self.get(id);
        }
    }
}

/// Authored topology for a validated document. Proven property-only patches
/// retain these edges; structural changes and unproven installs replace them.
pub(crate) struct RenderIndex {
    pub(crate) parents: Parents,
    pub(crate) has_connectors: bool,
    pub(crate) sketch_mask_owners: std::collections::HashSet<String>,
    pub(crate) has_instance_slots: bool,
    pub(crate) has_repeats: bool,
    pub(crate) has_spatial: bool,
    pub(crate) has_noise: bool,
    pub(crate) has_glass_backdrop: bool,
    pub(crate) background_blurs: Vec<String>,
    pub(crate) page_of_root: HashMap<String, String>,
    pub(crate) simple_page_tree: bool,
    pub(crate) page_roots: std::collections::HashSet<String>,
}
impl RenderIndex {
    pub(crate) fn in_sketch_mask_chain(&self, id: &str) -> bool {
        !self.sketch_mask_owners.is_empty()
            && (self.sketch_mask_owners.contains(id)
                || self
                    .parents
                    .ancestors(id)
                    .any(|p| self.sketch_mask_owners.contains(p)))
    }
    pub(crate) fn same_child_set(a: &[String], b: &[String]) -> bool {
        if a == b {
            return true;
        }
        if a.len() != b.len() {
            return false;
        }
        let set: std::collections::HashSet<&str> = a.iter().map(String::as_str).collect();
        set.len() == a.len() && b.iter().all(|id| set.contains(id.as_str()))
    }
    pub(crate) fn preserved_by(document: &Document, patch: &crate::editing::DocumentPatch) -> bool {
        let pages_preserved = match patch.fields.get("pages") {
            None => true,
            Some(value) => serde_json::from_value::<Vec<crate::scene::Page>>(value.clone())
                .is_ok_and(|next_pages| {
                    document.pages.len() == next_pages.len()
                        && document.pages.iter().zip(&next_pages).all(|(bp, ap)| {
                            bp.id == ap.id && Self::same_child_set(&bp.children, &ap.children)
                        })
                }),
        };
        pages_preserved
            && !patch.fields.contains_key("schemaVersion")
            && patch.nodes.iter().all(|(id, next)| {
                document
                    .nodes
                    .get(id)
                    .zip(next.as_ref())
                    .is_some_and(|(old, next)| {
                        old.id == next.id
                            && Self::same_child_set(&old.children, &next.children)
                            && old.connector.is_some() == next.connector.is_some()
                            && crate::sketch_masks::starts(old) == crate::sketch_masks::starts(next)
                            && crate::sketch_fade::active(old) == crate::sketch_fade::active(next)
                            && old.boolean_operation.is_some() == next.boolean_operation.is_some()
                            && old.repeat.is_some() == next.repeat.is_some()
                            && old.spatial.is_some() == next.spatial.is_some()
                            && old.effects.iter().any(|e| e.visible && e.kind == "noise")
                                == next.effects.iter().any(|e| e.visible && e.kind == "noise")
                            && old.backdrop_effect().map(|e| e.kind.as_str())
                                == next.backdrop_effect().map(|e| e.kind.as_str())
                            && old.passes_backdrop() == next.passes_backdrop()
                            && old
                                .instance
                                .as_ref()
                                .is_some_and(|i| !i.slot_contents.is_empty())
                                == next
                                    .instance
                                    .as_ref()
                                    .is_some_and(|i| !i.slot_contents.is_empty())
                    })
            })
    }
    pub(crate) fn new(document: &Document) -> Self {
        let len = document.nodes.len();
        let mut ids = Vec::with_capacity(len);
        let mut ordinals = HashMap::with_capacity_and_hasher(len, FoldRandomState::default());
        for (index, id) in document.nodes.keys().enumerate() {
            let shared: Arc<str> = Arc::from(id.as_str());
            ordinals.insert(Arc::clone(&shared), index);
            ids.push(shared);
        }
        let mut parent = vec![ROOT; len].into_boxed_slice();
        let mut has_noise = false;
        let mut has_glass_backdrop = false;
        let mut has_connectors = false;
        let mut has_instance_slots = false;
        let mut has_repeats = false;
        let mut has_spatial = false;
        let mut any_sketch_mask_or_fade = false;
        let check_spatial = document.schema_version >= 24;
        let mut background_blurs = Vec::new();
        for (index, (id, node)) in document.nodes.iter().enumerate() {
            for child in &node.children {
                if let Some(&child_idx) = ordinals.get(child.as_str()) {
                    parent[child_idx] = index;
                }
            }
            if !has_connectors && node.connector.is_some() {
                has_connectors = true;
            }
            if !has_instance_slots
                && node
                    .instance
                    .as_ref()
                    .is_some_and(|i| !i.slot_contents.is_empty())
            {
                has_instance_slots = true;
            }
            if !has_repeats && node.repeat.is_some() {
                has_repeats = true;
            }
            if check_spatial && !has_spatial && node.spatial.is_some() {
                has_spatial = true;
            }
            if !any_sketch_mask_or_fade
                && (crate::sketch_masks::starts(node)
                    || crate::sketch_masks::active(node)
                    || crate::sketch_fade::active(node))
            {
                any_sketch_mask_or_fade = true;
            }
            if !has_noise && node.effects.iter().any(|e| e.visible && e.kind == "noise") {
                has_noise = true;
            }
            if let Some(effect) = node.backdrop_effect() {
                if effect.kind == "background-blur" {
                    background_blurs.push(id.clone());
                } else {
                    has_glass_backdrop = true;
                }
            }
        }
        let parents = Parents {
            ids,
            ordinals,
            parent,
        };
        let mut page_of_root = HashMap::new();
        let mut simple_page_tree = true;
        for page in &document.pages {
            if document.nodes.contains_key(&page.id) {
                simple_page_tree = false;
            }
            for child in &page.children {
                if parents.ancestors(child).next().is_some()
                    || page_of_root
                        .insert(child.clone(), page.id.clone())
                        .is_some()
                {
                    simple_page_tree = false;
                }
            }
        }
        let sketch_mask_owners = if any_sketch_mask_or_fade {
            crate::sketch_masks::owners(document, &parents)
        } else {
            std::collections::HashSet::new()
        };
        Self {
            sketch_mask_owners,
            parents,
            has_connectors,
            has_instance_slots,
            has_repeats,
            has_spatial,
            has_noise,
            has_glass_backdrop,
            background_blurs,
            page_of_root,
            simple_page_tree,
            page_roots: document
                .pages
                .iter()
                .flat_map(|page| page.children.iter().cloned())
                .collect(),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn property_proof_does_not_retain_reparented_or_removed_edges() {
        let doc:Document=serde_json::from_value(json!({"schemaVersion":16,"id":"d","name":"index","pages":[{"id":"p","name":"p","background":"#ffffff","children":["r"]}],"nodes":{"r":{"id":"r","kind":"frame","width":100,"height":100,"children":["n"]},"n":{"id":"n","kind":"rectangle","width":20,"height":20}}})).unwrap();
        let mut changed = doc.clone();
        changed.nodes.get_mut("n").unwrap().width = 40.;
        let patch = crate::editing::DocumentPatch::between(&doc, &changed).unwrap();
        assert!(RenderIndex::preserved_by(&doc, &patch));
        changed.nodes.get_mut("r").unwrap().children.clear();
        assert!(!RenderIndex::preserved_by(
            &doc,
            &crate::editing::DocumentPatch::between(&doc, &changed).unwrap()
        ));
        let mut removed = doc.clone();
        removed.nodes.remove("n");
        assert!(!RenderIndex::preserved_by(
            &doc,
            &crate::editing::DocumentPatch::between(&doc, &removed).unwrap()
        ));
    }
}
