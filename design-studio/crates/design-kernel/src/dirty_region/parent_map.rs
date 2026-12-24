//! Flat hash-based parent hierarchy index and zero-clone page-root overlay
//! for `dirty_region` derivation. Replaces `BTreeMap<&str, &str>` tree chasing
//! and eliminates full-document `parents.clone()` inside `DamageContext`.
use crate::scene::Document;
use foldhash::{HashMap, HashMapExt};
use std::collections::BTreeSet;

pub(super) type ParentMap<'a> = HashMap<&'a str, &'a str>;
pub(super) type BoundsCache = rustc_hash::FxHashMap<String, Option<[f64; 4]>>;

/// Zero-clone parent lookup view: either a single flat `ParentMap` or a
/// two-layer overlay checking the small page-root map before falling through
/// to the node-only `ParentMap`.
#[derive(Clone, Copy)]
pub(super) enum ParentView<'a> {
    Single(&'a ParentMap<'a>),
    Overlay {
        base: &'a ParentMap<'a>,
        roots: &'a ParentMap<'a>,
    },
}

impl<'a> ParentView<'a> {
    #[inline(always)]
    pub(super) fn get(&self, id: &str) -> Option<&&'a str> {
        match self {
            Self::Single(map) => map.get(id),
            Self::Overlay { base, roots } => roots.get(id).or_else(|| base.get(id)),
        }
    }
}

impl<'a> From<&'a ParentMap<'a>> for ParentView<'a> {
    #[inline(always)]
    fn from(map: &'a ParentMap<'a>) -> Self {
        Self::Single(map)
    }
}

/// Parent chain index for mask-chain checks: child id -> parent id (excludes
/// page sentinels).
pub(super) fn parent_index(doc: &Document) -> ParentMap<'_> {
    parent_index_pages(doc, None)
}

pub(super) fn parent_index_pages<'a>(
    doc: &'a Document,
    only: Option<&BTreeSet<&'a str>>,
) -> ParentMap<'a> {
    let cap = if only.is_none() { doc.nodes.len() } else { 0 };
    let mut parents = ParentMap::with_capacity(cap);
    for page in &doc.pages {
        if only.is_some_and(|pages| !pages.contains(page.id.as_str())) {
            continue;
        }
        let mut stack: Vec<&String> = page.children.iter().collect();
        while let Some(id) = stack.pop() {
            if let Some(node) = doc.nodes.get(id) {
                super::note_indexed();
                for child in &node.children {
                    parents.insert(child.as_str(), id.as_str());
                }
                stack.extend(node.children.iter());
            }
        }
    }
    parents
}

/// child id -> parent id, from page children lists and node children lists.
pub(super) fn parent_map_pages<'a>(
    doc: &'a Document,
    only: Option<&BTreeSet<&'a str>>,
) -> ParentMap<'a> {
    super::note_parent_map_construction();
    let cap = if only.is_none() { doc.nodes.len() } else { 0 };
    let mut map = ParentMap::with_capacity(cap);
    for page in &doc.pages {
        if only.is_some_and(|pages| !pages.contains(page.id.as_str())) {
            continue;
        }
        for child in &page.children {
            map.insert(child.as_str(), page.id.as_str());
        }
        if let Some(node) = doc.nodes.get(&page.id) {
            for child in &node.children {
                map.insert(child.as_str(), page.id.as_str());
            }
        }
        let mut stack: Vec<&str> = page.children.iter().map(String::as_str).collect();
        while let Some(id) = stack.pop() {
            let Some(node) = doc.nodes.get(id) else {
                continue;
            };
            super::note_indexed();
            for child in &node.children {
                map.insert(child.as_str(), id);
                stack.push(child.as_str());
            }
        }
    }
    map
}

pub(super) fn parent_map(doc: &Document) -> ParentMap<'_> {
    super::note_parent_map_construction();
    let mut map = ParentMap::with_capacity(doc.nodes.len());
    for page in &doc.pages {
        for child in &page.children {
            map.insert(child.as_str(), page.id.as_str());
        }
        if let Some(node) = doc.nodes.get(&page.id) {
            for child in &node.children {
                map.insert(child.as_str(), page.id.as_str());
            }
        }
    }
    for (id, node) in &doc.nodes {
        for child in &node.children {
            map.insert(child.as_str(), id.as_str());
        }
    }
    map
}

pub(super) struct DamageContext<'a> {
    document: &'a Document,
    pages: Option<BTreeSet<&'a str>>,
    pub(super) parents: ParentMap<'a>,
    /// `Ok(roots)` = zero-clone overlay containing only page-root edges;
    /// `Err(full)` = fallback full map for ambiguous raw graphs.
    with_pages: std::cell::OnceCell<Result<ParentMap<'a>, ParentMap<'a>>>,
}

impl<'a> DamageContext<'a> {
    pub(super) fn new(document: &'a Document, pages: Option<&BTreeSet<&'a str>>) -> Self {
        Self {
            document,
            pages: pages.cloned(),
            parents: parent_index_pages(document, pages),
            with_pages: std::cell::OnceCell::new(),
        }
    }

    pub(super) fn including_pages(&self) -> ParentView<'_> {
        let state = self.with_pages.get_or_init(|| {
            // The optical map includes page roots; the mask-chain map does not.
            // Preserve the original traversal for ambiguous raw graphs.
            let selected = |page: &&crate::scene::Page| {
                self.pages
                    .as_ref()
                    .is_none_or(|ids| ids.contains(page.id.as_str()))
            };
            if self.document.pages.iter().filter(selected).any(|page| {
                self.document.nodes.contains_key(&page.id)
                    || page
                        .children
                        .iter()
                        .any(|id| self.parents.contains_key(id.as_str()))
            }) {
                return Err(parent_map_pages(self.document, self.pages.as_ref()));
            }
            super::note_parent_map_construction();
            let root_count: usize = self
                .document
                .pages
                .iter()
                .filter(selected)
                .map(|p| p.children.len())
                .sum();
            let mut roots = ParentMap::with_capacity(root_count);
            for page in self.document.pages.iter().filter(selected) {
                for id in &page.children {
                    roots.insert(id.as_str(), page.id.as_str());
                }
            }
            Ok(roots)
        });
        match state {
            Ok(roots) => ParentView::Overlay {
                base: &self.parents,
                roots,
            },
            Err(full) => ParentView::Single(full),
        }
    }
}
